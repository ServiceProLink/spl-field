import { normalizePhone } from "@serviceprolink/shared";
import type { InboundEmail } from "./inboundEmail";
import { classifyService } from "./serviceTypes";

/**
 * Lead-marketplace emails (Angi / HomeAdvisor and Thumbtack), Dec 12 2026.
 *
 * These arrive from no-reply senders and carry SendGrid marketing headers, so the normal inbound-email filters
 * drop them. When an email is RECOGNIZED as a marketplace lead notification (sender domain + subject + body
 * marker), it is parsed here instead. Everything else from those senders (Angi "New Opportunity" invites that have
 * no customer details, reminders, messages, statements, newsletters) keeps going through the normal filters.
 */

export type MarketplaceSource = "Angi" | "Thumbtack";

export type MarketplaceLead = {
  source: MarketplaceSource;
  kind: "lead" | "message";
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  email: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  serviceType: string | null;
  externalId: string | null;
  notes: string;
};

const ANGI_DOMAIN = /(^|\.)(angi\.com|homeadvisor\.com|angieslist\.com)$/i;
const THUMBTACK_DOMAIN = /(^|\.)thumbtack\.com$/i;
// Angi's own support lines and HQ, never the customer's.
const ANGI_SUPPORT_PHONES = new Set(["+18779473639", "+18778003177"]);

export function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c === 173 ? "" : c > 0 && c < 0x110000 ? String.fromCodePoint(c) : _; })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => { const c = parseInt(n, 16); return c === 0xad ? "" : c > 0 && c < 0x110000 ? String.fromCodePoint(c) : _; })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

const domainOf = (email: string | null) => (email ?? "").split("@")[1]?.toLowerCase() ?? "";
const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
const lines = (text: string) => text.replace(/\r\n/g, "\n").split("\n").map((line) => line.replace(/\u00a0/g, " ").trim());

function splitPerson(full: string | null): { firstName: string | null; lastName: string | null } {
  const name = clean(full).replace(/["']/g, "");
  if (!name || name.includes("@") || /\d/.test(name) || name.split(" ").length > 5) return { firstName: null, lastName: null };
  const parts = name.split(" ");
  const firstName = parts.shift() ?? null;
  return { firstName: firstName || null, lastName: parts.join(" ") || null };
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

function bodyOf(email: InboundEmail): string {
  return decodeEntities(email.text || email.reply || "");
}

/* ---------------- Angi ---------------- */

function parseAngiAddress(value: string): { address1: string | null; city: string | null; state: string | null; postalCode: string | null } {
  const text = clean(value);
  const full = text.match(/^(.+?),\s*([^,]+?),\s*([A-Z]{2})\s+(\d{5})(?:-\d{4})?$/);
  if (full && /\d/.test(full[1])) return { address1: clean(full[1]), city: clean(full[2]), state: full[3], postalCode: full[4] };
  const csz = text.match(/^([^,]+?),\s*([A-Z]{2})\s+(\d{5})(?:-\d{4})?$/);
  if (csz) return { address1: null, city: clean(csz[1]), state: csz[2], postalCode: csz[3] };
  return { address1: null, city: null, state: null, postalCode: null };
}

function angiLabeled(body: string, label: string): string | null {
  const found = body.match(new RegExp("^\\s*" + label + "\\s*:\\s*(.+)$", "im"));
  return found ? clean(found[1]) || null : null;
}

function parseAngi(email: InboundEmail): MarketplaceLead | null {
  const subject = email.subject;
  const isMatch = /^new customer match\b/i.test(subject);
  const isNewLead = /^new lead\b/i.test(subject);
  if (!isMatch && !isNewLead) return null;
  const body = bodyOf(email);
  if (!/customer information|customer name/i.test(body)) return null;
  const all = lines(body);

  let fullName: string | null = null;
  let phoneRaw: string | null = null;
  let customerEmail: string | null = null;
  let addressRaw: string | null = null;
  let service: string | null = null;
  let jobNumber: string | null = null;
  let comments: string | null = null;

  if (isMatch) {
    fullName = angiLabeled(body, "Customer Name");
    phoneRaw = angiLabeled(body, "(?:Daytime |Evening |Home |Mobile |Cell )?Phone(?: number)?");
    customerEmail = angiLabeled(body, "Email(?: address)?")?.match(EMAIL_RE)?.[0] ?? null;
    const addresses = [...body.matchAll(/^\s*Address\s*:\s*(.+)$/gim)].map((m) => clean(m[1]));
    addressRaw = addresses.find((a) => parseAngiAddress(a).address1) ?? addresses[0] ?? null;
    service = angiLabeled(body, "Description");
    jobNumber = angiLabeled(body, "Job Number")?.match(/\d{5,}/)?.[0] ?? subject.match(/#\s*(\d{5,})/)?.[1] ?? null;
    const at = all.findIndex((line) => /^Comments\s*:/i.test(line));
    if (at >= 0) {
      const collected = [all[at].replace(/^Comments\s*:\s*/i, "")];
      for (let i = at + 1; i < all.length && all[i] && !/^(are you creating|thank you|pro customer care)/i.test(all[i]); i += 1) collected.push(all[i]);
      comments = clean(collected.join(" ")) || null;
    }
    if (!service) service = body.match(/matched to an? (.+?) Lead!/i)?.[1] ?? null;
  } else {
    const infoAt = all.findIndex((line) => /^Customer Information$/i.test(line));
    const jobAt = all.findIndex((line) => /^Job information$/i.test(line));
    const section = all.slice(infoAt + 1, jobAt > infoAt ? jobAt : all.length).filter(Boolean)
      .map((line) => line.replace(/\s*\((?:tel:|mailto:)[^)]*\)\s*/gi, "").trim()).filter(Boolean);
    fullName = section.find((line) => !EMAIL_RE.test(line) && !/\d/.test(line) && !/^view /i.test(line)) ?? null;
    customerEmail = section.map((line) => line.match(EMAIL_RE)?.[0]).find(Boolean) ?? null;
    phoneRaw = section.find((line) => { const p = normalizePhone(line.replace(/[^\d+]/g, "")); return p && !ANGI_SUPPORT_PHONES.has(p); }) ?? null;
    addressRaw = section.find((line) => parseAngiAddress(line).address1) ?? section.find((line) => parseAngiAddress(line).city) ?? null;
    // The service title sits between "You have a new lead!" and "Customer Information".
    const headAt = all.findIndex((line) => /you have a new lead/i.test(line));
    service = all.slice(headAt + 1, infoAt > 0 ? infoAt : all.length).find(Boolean) ?? null;
    jobNumber = body.match(/Job\s*#\s*:?\s*(\d{5,})/i)?.[1] ?? null;
    const cAt = all.findIndex((line) => /^Comments\s*:/i.test(line));
    if (cAt >= 0) {
      const collected: string[] = [all[cAt].replace(/^Comments\s*:\s*/i, "")];
      let started = Boolean(clean(collected[0]));
      for (let i = cAt + 1; i < all.length && !/^(view lead details|tips from angi|thank you|need help)/i.test(all[i]); i += 1) {
        if (!all[i]) { if (started) break; continue; }
        started = true;
        collected.push(all[i]);
      }
      comments = clean(collected.join(" ")) || null;
    }
  }

  const phone = normalizePhone(phoneRaw);
  const address = parseAngiAddress(addressRaw ?? "");
  const name = splitPerson(fullName);
  const noteLines = ["Angi lead" + (jobNumber ? " #" + jobNumber : "") + (service ? " · " + service : "")];
  if (comments) noteLines.push("Customer comments: " + comments);
  return {
    source: "Angi",
    kind: "lead",
    ...name,
    phone: phone && !ANGI_SUPPORT_PHONES.has(phone) ? phone : null,
    email: customerEmail ? customerEmail.toLowerCase() : null,
    ...address,
    serviceType: service || comments ? classifyService([service, comments].filter(Boolean).join("\n")) : null,
    externalId: jobNumber ? "angi:" + jobNumber : null,
    notes: noteLines.join("\n"),
  };
}

/* ---------------- Thumbtack ---------------- */

const CITY_STATE_ZIP = /^([A-Za-z][A-Za-z .'-]{1,40}),\s*([A-Z]{2})\s+(\d{5})(?:-\d{4})?$/;

function parseThumbtack(email: InboundEmail): MarketplaceLead | null {
  const subject = clean(email.subject);
  const leadSubject = subject.match(/new (?:direct )?lead!\s*(.+)$/i);
  const messageSubject = subject.match(/^(?:you have a message from|(.+?) messaged you about)\s*(.*)$/i);
  if (!leadSubject && !messageSubject) return null;
  const body = bodyOf(email);
  const all = lines(body);

  let fullName: string | null = null;
  if (leadSubject) fullName = clean(leadSubject[1]);
  else {
    const fromBody = body.match(/You have a message from (.+?)\./i)?.[1];
    fullName = clean(fromBody || messageSubject?.[1] || "") || null;
  }

  const cszAt = all.findIndex((line) => CITY_STATE_ZIP.test(line));
  const csz = cszAt >= 0 ? all[cszAt].match(CITY_STATE_ZIP) : null;
  let service: string | null = null;
  if (cszAt > 0) {
    for (let i = cszAt - 1; i >= 0; i -= 1) {
      const line = all[i];
      if (!line || /^direct lead$/i.test(line) || line === clean(fullName) || /^[A-Z]{1,3}$/.test(line) || /^thumbtack$/i.test(line)) continue;
      service = line;
      break;
    }
  }
  if (!service && messageSubject?.[2]) service = clean(messageSubject[2]) || null;
  if (!service && messageSubject && !messageSubject[1]) {
    const about = subject.match(/about (.+)$/i)?.[1];
    if (about) service = clean(about);
  }

  // Details after the location line, up to Thumbtack's footer / links.
  const details: string[] = [];
  if (cszAt >= 0) {
    for (let i = cszAt + 1; i < all.length; i += 1) {
      const line = all[i];
      if (/^(view direct lead|reply\s*:?$|reply\s*:|why did i get this|learn more|message\b|view message|view or share phone number|©|unsubscribe)/i.test(line)) break;
      if (/^you can call this customer after you reply\.?$/i.test(line)) continue;
      if (line) details.push(line);
    }
  }
  const quote = body.match(/You have a message from .+?\.\s*\n+\s*"([\s\S]*?)"/i)?.[1];
  if (quote && !details.includes(clean(quote))) details.unshift('"' + clean(quote) + '"');

  const bid = (body + "\n" + (email.html ?? "")).match(/[?&]bid(?:_pk|Pk|_id)=(\d{6,})/i)?.[1] ?? null;
  const name = splitPerson(fullName);
  const kind = leadSubject ? "lead" : "message";
  const noteLines = ["Thumbtack " + (kind === "lead" ? "direct lead" : "message") + (service ? " · " + service : "")];
  if (details.length) noteLines.push(...details);
  if (kind === "lead") noteLines.push("Thumbtack doesn't include the customer's phone or email in this email. Open the lead in Thumbtack to reply.");
  return {
    source: "Thumbtack",
    kind,
    ...name,
    phone: null,
    email: null,
    address1: null,
    city: csz ? clean(csz[1]) : null,
    state: csz ? csz[2] : null,
    postalCode: csz ? csz[3] : null,
    serviceType: service || details.length ? classifyService([service, ...details].filter(Boolean).join("\n")) : null,
    externalId: bid ? "thumbtack:" + bid : null,
    notes: noteLines.join("\n"),
  };
}

/** Returns the parsed marketplace lead, or null when this email isn't a recognized Angi / Thumbtack lead notification. */
export function parseMarketplaceLead(email: InboundEmail): MarketplaceLead | null {
  const domain = domainOf(email.fromEmail);
  if (ANGI_DOMAIN.test(domain)) return parseAngi(email);
  if (THUMBTACK_DOMAIN.test(domain)) return parseThumbtack(email);
  return null;
}
