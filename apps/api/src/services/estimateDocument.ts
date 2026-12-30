/**
 * Customer-facing estimate documents: the online estimate page (what the text/email link opens), the estimate email,
 * the short text message, and the PDF copy.
 *
 * Everything here is built only from the customer-safe estimate (toPublicEstimate) and the public company profile.
 * These renderers never receive unit cost, cost totals, profit, private notes, lead source or activity, so they
 * cannot print them. There is no signature line: approving online is the customer's acceptance of the terms.
 */
import { estimateContactNotice } from "@serviceprolink/shared";
import { priceOption, type OptionPricing } from "./estimatePricing";

export type DocCompany = {
  name: string;
  slug: string;
  timezone: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  footerMessage: string | null;
  logoDataUrl: string | null;
  estimatePaymentTerms?: string | null;
  estimateCareNote?: string | null;
  /** Accepted methods and processing-fee rates (customer-safe; from publicPaymentOptions). */
  payment?: {
    enabled: boolean;
    acceptCard: boolean;
    acceptAch: boolean;
    acceptCash?: boolean;
    acceptCheck?: boolean;
    fees?: { passFees: boolean; card: { text: string }; ach: { text: string } };
  } | null;
};

/**
 * Short "how to pay" lines for the Payment section: accepted methods, the card/ACH processing fee rates, and that
 * cash and check have no fee. No fee dollar amounts here: the fee is added only when the customer picks a method.
 */
export function paymentMethodLines(company: DocCompany): string[] {
  const p = company.payment;
  if (!p) return [];
  const online = p.enabled;
  const names = [
    online && p.acceptCard ? "credit card" : "",
    online && p.acceptAch ? "ACH bank transfer" : "",
    p.acceptCash ? "cash" : "",
    p.acceptCheck ? "check" : "",
  ].filter(Boolean);
  if (!names.length) return [];
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0]!;
  const lines = [`We accept ${list}.`];
  const fees = p.fees;
  if (fees?.passFees && online) {
    const parts = [p.acceptCard ? `credit card ${fees.card.text}` : "", p.acceptAch ? `ACH ${fees.ach.text}` : ""].filter(Boolean);
    if (parts.length) lines.push(`A processing fee applies to ${parts.length > 1 ? "credit card and ACH" : p.acceptCard ? "credit card" : "ACH"} payments: ${parts.join("; ")} of the amount paid.`);
  }
  if (p.acceptCash || p.acceptCheck) lines.push(`${[p.acceptCash ? "Cash" : "", p.acceptCheck ? "check" : ""].filter(Boolean).join(" and ")} ${p.acceptCash && p.acceptCheck ? "have" : "has"} no fee.`);
  return lines;
}

export type DocLine = { id: string; name: string; description: string | null; color?: string | null; notes?: string | null; unit: string | null; qty: number; unitPrice: number; total: number; optional?: boolean };
export type DocOption = { id: string; position: number; name: string; description: string | null; subtotal: number; lines: DocLine[]; totals?: OptionPricing & { monthly?: number | null }; recommended?: boolean; highlights?: string[] };

export type DocEstimate = {
  number: string;
  status: string;
  createdAt?: string | null;
  expirationDate: string | null;
  summary: string | null;
  /** "Garage, Patio, Misc / Other: Basement floor" (chosen when the estimate was set up). */
  jobTypeLabel?: string | null;
  taxRate: number;
  discountName: string | null;
  discountAmount: number;
  discountPercent?: number | null;
  discountCap?: number | null;
  depositAmount?: number;
  depositPercent?: number | null;
  customer: { firstName: string; lastName: string; address1: string | null; city: string | null; state: string | null; postalCode: string | null } | null;
  options: DocOption[];
  deposit: { amount: number; paid: number; balance: number; status: string };
  termsVersion?: { version: number; newer: boolean } | null;
  approvedTermsVersion?: { version: number; newer: boolean } | null;
  approval: { signerName: string | null; signedAt: string; timezone: string; optionId?: string | null; consentText?: string | null; flakeColor?: string | null; approvedTotal?: number | null } | null;
  decline: { signerName: string | null; reason: string | null; declinedAt: string; timezone: string } | null;
  packageMode?: string;
  offerFlakePicker?: boolean;
  flakeSwatches?: { id: string; name: string; hex: string }[];
  selectedFlakeColor?: string | null;
  financing?: {
    enabled: boolean;
    apr: number;
    termMonths: number;
    applyUrl: string | null;
    url?: string | null;
    disclosure: string;
    heading?: string;
    body?: string;
    cta?: string;
    extraNote?: string | null;
  } | null;
  visualizations?: { id: string; swatchName: string; surfaceType: string; caption: string }[];
};

export type DocLinks = {
  /** Where the customer approves (the web page /e/:token). */
  approveUrl: string;
  /** Same page, opened on the deposit box (only when this company can take the deposit online and the estimate has one). */
  depositUrl?: string | null;
  termsUrl: string;
  pdfUrl: string;
  /** Absolute logo URL for email (many inboxes block data: images). */
  logoUrl?: string | null;
  /** Public before/after image base for attached floor previews. */
  visualizerBase?: string | null;
};

export type OptionTotals = OptionPricing & { monthly?: number | null };

type TotalsEstimate = Pick<DocEstimate, "discountAmount" | "discountName" | "taxRate" | "discountPercent" | "discountCap" | "depositAmount" | "depositPercent">;

/** Per-option money. Uses the server-computed totals when present (same rules as deposits and invoices). */
export function optionTotals(estimate: TotalsEstimate, option: Pick<DocOption, "subtotal" | "totals">): OptionTotals {
  if (option.totals) return option.totals;
  return priceOption(
    {
      taxRate: estimate.taxRate,
      discountName: estimate.discountName,
      discountAmount: estimate.discountAmount,
      discountPercent: estimate.discountPercent ?? null,
      discountCap: estimate.discountCap ?? null,
      depositAmount: estimate.depositAmount ?? 0,
      depositPercent: estimate.depositPercent ?? null,
    },
    option.subtotal,
  );
}

/** "Military / First responder discount (10%)". */
export function discountLabel(totals: OptionTotals): string {
  return totals.discountPercent ? `${totals.discountName} (${trimNumber(totals.discountPercent)}%)` : totals.discountName;
}

/** Payment terms typed in Settings, minus owner placeholders like "[Placeholder ...]" so customers never see them. */
export function customerPaymentTerms(value: string | null | undefined): string {
  return String(value ?? "")
    .split("\n")
    .filter((line) => !/^\s*\[[^\]]*\]\s*$/.test(line))
    .join("\n")
    .trim();
}

/** Deposit wording: "Deposit due at approval (50%)". */
export function depositLabel(totals: OptionTotals): string {
  return totals.depositPercent !== null ? `Deposit due at approval (${trimNumber(totals.depositPercent)}%)` : "Deposit due at approval";
}

export function usd(value: number): string {
  const n = Number(value || 0);
  const text = `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return n < 0 ? `-${text}` : text;
}

function esc(value: string | null | undefined): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

function trimNumber(value: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0";
  return Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

const PLURAL: Record<string, string> = { hour: "hours", day: "days", crack: "cracks", step: "steps", bag: "bags", box: "boxes", gallon: "gallons", kit: "kits", trip: "trips" };

/** "400 sq ft", "3 cracks", "2" (for "each"). */
export function qtyWithUnit(qty: number, unit: string | null): string {
  const u = (unit ?? "").trim();
  if (!u || /^(each|ea|item|unit|job|flat|lump sum)$/i.test(u)) return trimNumber(qty);
  const label = Number(qty) === 1 ? u : PLURAL[u.toLowerCase()] ?? u;
  return `${trimNumber(qty)} ${label}`;
}

/** "$6.50 / sq ft", "$150.00 each". */
export function unitPriceWithUnit(price: number, unit: string | null): string {
  const u = (unit ?? "").trim();
  if (!u) return usd(price);
  if (/^(each|ea)$/i.test(u)) return `${usd(price)} each`;
  return `${usd(price)} / ${u}`;
}

function dayKeyDate(key: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(key)) return null;
  const [year, month, day] = key.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12));
}

/** Calendar dates (expiration) are stored as YYYY-MM-DD; timestamps are shown in the company's zone. */
export function prettyDate(value: string | null | undefined, timezone = "America/Chicago"): string {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = dayKeyDate(value);
    return date ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date) : value;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: timezone }).format(date);
}

export function prettyDateTime(value: string | null | undefined, timezone = "America/Chicago"): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const text = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: timezone }).format(date);
  const zone = timezone === "America/Chicago" ? "CT" : timezone === "America/New_York" ? "ET" : timezone === "America/Denver" ? "MT" : timezone === "America/Los_Angeles" ? "PT" : timezone;
  return `${text} ${zone}`;
}

export function companyAddress(company: DocCompany): string {
  const cityLine = [company.city, [company.state, company.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [company.address1, cityLine].filter(Boolean).join(", ");
}

export function customerName(estimate: DocEstimate): string {
  return `${estimate.customer?.firstName ?? ""} ${estimate.customer?.lastName ?? ""}`.trim();
}

export function jobAddressLines(estimate: DocEstimate): string[] {
  const c = estimate.customer;
  if (!c) return [];
  const cityLine = [c.city, [c.state, c.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [c.address1 ?? "", cityLine].filter((line) => line.trim());
}

function websiteLabel(url: string | null): string {
  return (url ?? "").replace(/^https?:\/\//, "").replace(/\/$/, "");
}

function telHref(phone: string | null): string {
  const digits = (phone ?? "").replace(/[^\d+]/g, "");
  return digits ? `tel:${digits}` : "";
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "E";
}

function todayKey(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function floorPreviewHtml(estimate: DocEstimate, visualizerBase?: string | null): string {
  const items = estimate.visualizations ?? [];
  if (!items.length || !visualizerBase) return "";
  const cards = items
    .map((item, index) => {
      const before = `${visualizerBase}/${encodeURIComponent(item.id)}/before`;
      const after = `${visualizerBase}/${encodeURIComponent(item.id)}/after`;
      return `<div class="ba" data-ba="${index}">
        <img class="after" alt="After: ${esc(item.swatchName)} coated floor" src="${esc(after)}" />
        <div class="before-wrap"><img alt="Before: bare concrete" src="${esc(before)}" /></div>
        <span class="ba-label b">Before</span><span class="ba-label a">After</span>
        <input type="range" min="0" max="100" value="50" aria-label="Compare before and after floor preview" />
        <script>(function(){var root=document.currentScript&&document.currentScript.parentElement;if(!root)return;var wrap=root.querySelector(".before-wrap");var img=wrap&&wrap.querySelector("img");var range=root.querySelector("input");function fit(){if(img)img.style.width=root.clientWidth+"px"}function set(v){if(wrap)wrap.style.width=v+"%"}fit();set(range?range.value:50);if(range)range.addEventListener("input",function(){set(range.value)});addEventListener("resize",fit);if(img)img.addEventListener("load",fit)})();</script>
      </div>
      <p class="fine" style="color:#344252;font-size:13px">${esc(item.caption || "Illustrative preview")} · ${esc(item.swatchName)}. Existing expansion and control joints stay visible. Colors can vary from the finished floor.</p>`;
    })
    .join("");
  return `<section class="block" data-testid="floor-preview"><h3>Your floor preview</h3>${cards}</section>`;
}

export type DocState = "open" | "approved" | "declined" | "expired";

export function documentState(estimate: DocEstimate, timezone: string, now = new Date()): DocState {
  if (estimate.decline || estimate.status === "declined") return "declined";
  if (estimate.approval || estimate.status === "customer_approved" || estimate.status === "pro_approved") return "approved";
  if (estimate.expirationDate && /^\d{4}-\d{2}-\d{2}$/.test(estimate.expirationDate) && estimate.expirationDate < todayKey(now, timezone)) return "expired";
  return "open";
}

function priceHeader(option: DocOption): string {
  return option.lines.length > 0 && option.lines.every((line) => line.unit === "sq ft") ? "Price per sq ft" : "Unit price";
}

/* ------------------------------------------------------------------ */
/* Online estimate page                                                */
/* ------------------------------------------------------------------ */

export function renderEstimateDocument(
  company: DocCompany,
  estimate: DocEstimate,
  links: DocLinks & { termsHref: string },
  options: { embed?: boolean; layout?: string; now?: Date } = {},
): string {
  const tz = company.timezone || "America/Chicago";
  const state = documentState(estimate, tz, options.now);
  const name = customerName(estimate);
  const address = companyAddress(company);
  const jobLines = jobAddressLines(estimate);
  const multi = estimate.options.length > 1;
  const layout = options.layout === "side" ? "side" : options.layout === "stacked" ? "stacked" : "simple";
  const chosenId = estimate.approval?.optionId ?? null;
  const termsVersion = estimate.approvedTermsVersion ?? estimate.termsVersion;

  const optionHtml = estimate.options
    .map((option, index) => {
      const totals = optionTotals(estimate, option);
      const rows = option.lines
        .map((line) => {
          return `<div class="line${line.optional ? " optional" : ""}" role="row">
            <div class="d" role="cell"><div class="n">${esc(line.name)}${line.optional ? ` <span class="pill">Optional add-on</span>` : ""}</div>${line.description ? `<div class="sub">${esc(line.description)}</div>` : ""}${line.color ? `<div class="sub">Color: <strong>${esc(line.color)}</strong></div>` : ""}${line.notes ? `<div class="sub">Notes: ${esc(line.notes)}</div>` : ""}
              <div class="m">${esc(qtyWithUnit(line.qty, line.unit))} × ${esc(unitPriceWithUnit(line.unitPrice, line.unit))}</div></div>
            <div class="q" role="cell">${esc(qtyWithUnit(line.qty, line.unit))}</div>
            <div class="p" role="cell">${esc(usd(line.unitPrice))}</div>
            <div class="a" role="cell">${esc(usd(line.total))}</div>
          </div>`;
        })
        .join("");
      const chosen = chosenId === option.id;
      const highlights = (option.highlights ?? []).map((item) => `<li>${esc(item)}</li>`).join("");
      return `<section class="option${chosen ? " chosen" : ""}${option.recommended ? " recommended" : ""}" aria-label="${esc(option.name)}">
        <div class="opt-head"><div>${multi ? `<div class="eyebrow">Option ${index + 1} of ${estimate.options.length}</div>` : ""}<h2>${esc(option.name)}</h2>
        ${option.recommended ? `<span class="pill rec">Recommended</span>` : ""}
        ${option.description ? `<p class="desc">${esc(option.description)}</p>` : ""}${highlights ? `<ul class="highlights">${highlights}</ul>` : ""}</div>${chosen ? `<span class="pill ok">Approved</span>` : ""}</div>
        <div class="lines" role="table">
          <div class="line head" role="row"><div role="columnheader">Description</div><div class="q" role="columnheader">Qty</div><div class="p" role="columnheader">${priceHeader(option)}</div><div class="a" role="columnheader">Amount</div></div>
          ${rows || `<div class="line"><div class="d"><div class="sub">No line items yet.</div></div></div>`}
        </div>
        <table class="totals">
          <tr><td>Subtotal</td><td>${usd(totals.subtotal)}</td></tr>
          ${totals.discount > 0 ? `<tr class="disc"><td>${esc(discountLabel(totals))}</td><td>-${usd(totals.discount)}</td></tr>` : ""}
          <tr><td>Tax${totals.taxRate ? ` (${trimNumber(totals.taxRate)}%)` : ""}</td><td>${usd(totals.tax)}</td></tr>
          <tr class="grand"><td>${multi ? "Option total" : "Total"}</td><td>${usd(totals.total)}</td></tr>
          ${multi && totals.depositPercent !== null && totals.deposit > 0 ? `<tr class="dep"><td>${esc(depositLabel(totals))}</td><td>${usd(totals.deposit)}</td></tr>` : ""}
        </table>
      </section>`;
    })
    .join("");

  const deposit = estimate.deposit;
  const chosenOption = estimate.options.find((option) => option.id === chosenId) ?? estimate.options[0];
  const chosenTotals = chosenOption ? optionTotals(estimate, chosenOption) : null;
  // Before approval with several options and a percent deposit, the deposit depends on the option, so say so plainly.
  const perOption = multi && !chosenId && chosenTotals?.depositPercent !== null && chosenTotals?.depositPercent !== undefined;
  const paymentRows = [
    perOption && chosenTotals
      ? `<tr><td>Deposit due at approval</td><td>${esc(trimNumber(chosenTotals.depositPercent ?? 0))}% of the option you choose</td></tr>`
      : deposit.amount > 0
        ? `<tr><td>${esc(chosenTotals ? depositLabel(chosenTotals) : "Deposit due at approval")}</td><td>${usd(deposit.amount)}</td></tr>`
        : "",
    deposit.amount > 0 && deposit.paid > 0 ? `<tr><td>Deposit paid</td><td>${usd(deposit.paid)}</td></tr>` : "",
    deposit.amount > 0 && !perOption && chosenTotals && (!multi || chosenId) ? `<tr><td>Balance after deposit</td><td>${usd(Math.max(chosenTotals.total - deposit.amount, 0))}</td></tr>` : "",
  ].join("");
  const paymentTerms = customerPaymentTerms(company.estimatePaymentTerms);
  const methods = paymentMethodLines(company);
  const payment = paymentRows || paymentTerms || methods.length
    ? `<section class="block"><h3>Payment</h3>${paymentRows ? `<table class="kv">${paymentRows}</table>` : ""}${methods.length ? `<p class="note" data-payment-methods>${methods.map(esc).join("<br>")}</p>` : ""}${paymentTerms ? `<p class="note">${esc(paymentTerms).replace(/\n/g, "<br>")}</p>` : ""}</section>`
    : "";
  const care = company.estimateCareNote?.trim()
    ? `<section class="block"><h3>After your install</h3><p class="note">${esc(company.estimateCareNote!.trim()).replace(/\n/g, "<br>")}</p></section>`
    : "";
  const flake = estimate.offerFlakePicker
    ? `<section class="block"><h3>Flake color</h3>${estimate.selectedFlakeColor ? `<p class="note">Chosen color: <strong>${esc(estimate.selectedFlakeColor)}</strong></p>` : `<p class="note">Pick your flake color on the approval page before you approve.</p>`}<div class="swatches">${(estimate.flakeSwatches ?? []).map((item) => `<span class="swatch"><i style="background:${esc(item.hex)}"></i>${esc(item.name)}</span>`).join("")}</div></section>`
    : "";
  const financeNote = financingCalloutHtml(estimate, Boolean(options.embed));

  const banner =
    state === "approved"
      ? `<div class="banner ok"><strong>Approved</strong> ${estimate.approval ? `on ${esc(prettyDateTime(estimate.approval.signedAt, estimate.approval.timezone || tz))}${estimate.approval.signerName ? ` by ${esc(estimate.approval.signerName)}` : ""}` : ""}. Thank you! ${esc(company.name)} will be in touch to schedule.</div>`
      : state === "declined"
        ? `<div class="banner muted"><strong>Declined</strong>${estimate.decline ? ` on ${esc(prettyDateTime(estimate.decline.declinedAt, estimate.decline.timezone || tz))}` : ""}.${estimate.decline?.reason ? ` Reason: ${esc(estimate.decline.reason)}` : ""} Changed your mind? Call ${esc(company.phone ?? company.name)}.</div>`
        : state === "expired"
          ? `<div class="banner warn">This estimate was valid until ${esc(prettyDate(estimate.expirationDate, tz))}. Please call ${esc(company.phone ?? company.name)} for an updated quote.</div>`
          : "";

  const cta =
    !options.embed && state === "open"
      ? `<section class="cta"><a class="btn" href="${esc(links.approveUrl)}">Review &amp; approve estimate</a><p class="fine">Approving takes one click and means you agree to our <a href="${esc(links.termsHref)}" target="_blank" rel="noopener">Terms and Conditions</a>. No signature needed.</p></section>`
      : "";

  const contact = [
    company.phone ? `<a href="${telHref(company.phone)}">${esc(company.phone)}</a>` : "",
    company.email ? `<a href="mailto:${esc(company.email)}">${esc(company.email)}</a>` : "",
    company.website ? `<a href="${esc(company.website)}" target="_blank" rel="noopener">${esc(websiteLabel(company.website))}</a>` : "",
  ].filter(Boolean).join('<span class="dot">·</span>');

  const logo = company.logoDataUrl
    ? `<img class="logo" alt="${esc(company.name)} logo" src="${company.logoDataUrl}" />`
    : `<div class="logo mono" aria-hidden="true">${esc(initials(company.name))}</div>`;

  const embedScript = options.embed
    ? `<script>(function(){function s(force){try{var d=document.querySelector(".doc");var h=d?Math.ceil(d.getBoundingClientRect().bottom+window.scrollY+parseFloat(getComputedStyle(d).marginBottom||"0")):document.body.scrollHeight;if(force===true||h!==window.__splH){window.__splH=h;parent.postMessage({type:"spl-estimate-height",height:h},"*")}}catch(e){}}addEventListener("load",s);addEventListener("resize",s);addEventListener("message",function(e){if(e.data&&e.data.type==="spl-estimate-ping")s(true)});if(window.ResizeObserver){new ResizeObserver(s).observe(document.body)}setTimeout(s,50);setTimeout(s,400)})();</script>`
    : "";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Estimate ${esc(estimate.number)} from ${esc(company.name)}</title>
<style>
:root{--ink:#16202c;--muted:#5d6b7b;--line:#e3e8ef;--soft:#f5f7fa;--brand:#0d2b4e;--accent:#0057ff;--ok:#1b6e3a}
*{box-sizing:border-box}
body{margin:0;background:${options.embed ? "#fff" : "#eef1f5"};color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Manrope,Inter,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}
.doc{max-width:820px;margin:${options.embed ? "0 auto" : "24px auto"};background:#fff;${options.embed ? "" : "border:1px solid var(--line);border-radius:14px;box-shadow:0 8px 30px rgba(13,43,78,.06);"}overflow:hidden}
.top{display:flex;justify-content:space-between;gap:24px;padding:28px 32px 22px;border-bottom:4px solid var(--brand)}
.brand{display:flex;gap:14px;align-items:flex-start;min-width:0}
.logo{width:64px;height:64px;border-radius:12px;object-fit:contain;flex:none;background:#fff}
.logo.mono{display:grid;place-items:center;background:var(--brand);color:#fff;font-weight:700;font-size:22px}
.co{font-size:19px;font-weight:700;letter-spacing:-.01em;line-height:1.25}
.contact{margin-top:4px;font-size:13px;color:var(--muted)}
.contact a{color:var(--ink);font-weight:600;white-space:nowrap}
.dot{margin:0 6px;color:#b7c0cc}
.addr{font-size:12.5px;color:var(--muted)}
.meta{text-align:right;flex:none}
.kicker{font-size:12px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--brand)}
.num{font-size:22px;font-weight:700;margin:2px 0 6px}
.meta dl{margin:0;display:grid;grid-template-columns:auto auto;gap:2px 12px;font-size:13px}
.meta dt{color:var(--muted)}.meta dd{margin:0;font-weight:600;text-align:right}
.body{padding:24px 32px 8px}
.parties{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:18px}
.card{background:var(--soft);border-radius:10px;padding:14px 16px}
.label{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-bottom:4px}
.card .big{font-weight:700;font-size:15px}
.overview{margin:0 0 20px}
.overview p{margin:0;white-space:pre-wrap}
.banner{border-radius:10px;padding:12px 16px;margin:0 0 18px;font-size:14px}
.banner.ok{background:#e7f4ec;color:var(--ok)}.banner.muted{background:#f0f2f5;color:#3d4a59}.banner.warn{background:#fff4e0;color:#7a4b00}
.options{display:${layout === "side" ? "grid" : "block"};grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px}
.options .line{grid-template-columns:${layout === "side" ? "1fr auto" : "1fr 110px 120px 110px"}}
${layout === "side" ? ".options .line .q,.options .line .p,.options .line.head .q,.options .line.head .p{display:none}.options .line.head{display:none}.options .m{display:block;font-size:12.5px;color:var(--muted);margin-top:2px}.options .totals{width:100%}" : ""}
.option{border:1px solid var(--line);border-radius:12px;padding:18px 18px 10px;margin-bottom:16px}
.option.chosen{border-color:#8cc8a2;box-shadow:0 0 0 3px #e7f4ec}
.option.recommended{border-color:#9bb7ff}
.highlights{margin:8px 0 0;padding-left:18px;color:var(--muted);font-size:13px}
.pill.rec{background:#e8f0ff;color:var(--accent);margin-left:8px}
.line.optional .n{font-weight:600}
.financing{border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:8px 0 16px;background:#f7f9fc}
.financing h3{margin:0 0 6px;font-size:16px}
.financing p{margin:0 0 10px;color:#344252;font-size:13.5px}
.financing .btn{margin-top:4px}
.financing .fine{margin-top:10px}
.swatches{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.swatch{display:flex;align-items:center;gap:6px;border:1px solid var(--line);border-radius:999px;padding:4px 10px 4px 4px;font-size:12.5px}
.swatch i{width:18px;height:18px;border-radius:50%;display:inline-block;border:1px solid rgba(0,0,0,.12)}
.opt-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}
.eyebrow{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--accent)}
.option h2{font-size:17px;margin:0;font-weight:700}
.desc{margin:2px 0 0;color:var(--muted);font-size:13.5px}
.pill{font-size:12px;font-weight:700;border-radius:999px;padding:3px 10px}.pill.ok{background:#e7f4ec;color:var(--ok)}
.lines{margin-top:12px}
.line{display:grid;grid-template-columns:1fr 110px 120px 110px;gap:10px;padding:11px 0;border-bottom:1px solid #edf0f4;align-items:start}
.line.head{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);padding:6px 0;border-bottom:1px solid var(--line)}
.line .q,.line .p,.line .a{text-align:right;font-variant-numeric:tabular-nums}
.line .a{font-weight:600}
.n{font-weight:600}.sub{font-size:12.5px;color:var(--muted)}.m{display:none}
.totals{width:300px;max-width:100%;margin:12px 0 6px auto;border-collapse:collapse;font-variant-numeric:tabular-nums}
.totals td{padding:4px 0}.totals td:last-child{text-align:right}
.totals .disc td{color:var(--ok)}
.totals .grand td{border-top:2px solid var(--ink);padding-top:9px;font-size:18px;font-weight:800}
.totals .dep td{color:var(--muted);font-size:13.5px;padding-top:6px}.totals .dep td:last-child{color:var(--ink);font-weight:700}
.block{border-top:1px solid var(--line);padding:16px 0 4px}
.block h3{margin:0 0 6px;font-size:14px;font-weight:700}
.kv{border-collapse:collapse;font-variant-numeric:tabular-nums}.kv td{padding:2px 24px 2px 0}.kv td:last-child{font-weight:700}
.note{margin:6px 0 0;color:#344252;font-size:13.5px}
.ba{position:relative;overflow:hidden;border-radius:12px;border:1px solid var(--line);background:#111;aspect-ratio:4/3;margin-top:8px}
.ba img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.ba .after{z-index:1}.ba .before-wrap{position:absolute;inset:0 auto 0 0;width:50%;overflow:hidden;z-index:2;border-right:2px solid #fff}
.ba .before-wrap img{width:100%;max-width:none;height:100%;object-fit:cover}
.ba input{position:absolute;left:0;right:0;bottom:10px;z-index:3;width:calc(100% - 24px);margin:0 12px}
.ba-label{position:absolute;top:10px;z-index:3;background:rgba(13,43,78,.72);color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px}
.ba-label.b{left:10px}.ba-label.a{right:10px}
.cta{text-align:center;padding:22px 0 8px}
.btn{display:inline-block;background:var(--accent);color:#fff;font-weight:700;font-size:16px;border-radius:999px;padding:14px 28px}
.fine{font-size:12.5px;color:var(--muted);margin:10px 0 0}
.terms{font-size:12.5px;color:var(--muted);padding:14px 0}
.foot{background:var(--brand);color:#dfe7f1;text-align:center;padding:18px 24px;font-size:13px}
.foot strong{color:#fff;display:block;font-size:15px;margin-bottom:2px}
.foot a{color:#fff;font-weight:600}
@media (max-width:640px){
  .doc{margin:0;border-radius:0;border:0}
  .top{flex-direction:column;padding:20px 18px 16px;gap:14px}
  .logo{width:52px;height:52px}
  .contact a{display:block;white-space:normal;overflow-wrap:anywhere}.contact .dot{display:none}
  .meta{text-align:left}.meta dl{grid-template-columns:auto 1fr}.meta dd{text-align:left}
  .body{padding:18px 16px 4px}
  .parties{grid-template-columns:1fr}
  .option{padding:14px 14px 8px}
  .line{grid-template-columns:1fr auto}
  .line .q,.line .p,.line.head .q,.line.head .p{display:none}
  .line.head{display:none}
  .m{display:block;font-size:12.5px;color:var(--muted);margin-top:2px}
  .totals{width:100%}
  .btn{display:block}
}
@media print{body{background:#fff}.doc{margin:0;border:0;box-shadow:none}.cta{display:none}}
</style></head><body>
<main class="doc">
  <header class="top">
    <div class="brand">${logo}<div><div class="co">${esc(company.name)}</div>${contact ? `<div class="contact">${contact}</div>` : ""}${address ? `<div class="addr">${esc(address)}</div>` : ""}</div></div>
    <div class="meta"><div class="kicker">Estimate</div><div class="num">${esc(estimate.number)}</div>
      <dl>${estimate.createdAt ? `<dt>Date</dt><dd>${esc(prettyDate(estimate.createdAt, tz))}</dd>` : ""}${estimate.expirationDate ? `<dt>Valid until</dt><dd>${esc(prettyDate(estimate.expirationDate, tz))}</dd>` : ""}</dl></div>
  </header>
  <div class="body">
    ${banner}
    <div class="parties">
      <div class="card"><div class="label">Prepared for</div><div class="big">${esc(name || "Customer")}</div></div>
      <div class="card"><div class="label">Job address</div>${jobLines.length ? jobLines.map((line) => `<div>${esc(line)}</div>`).join("") : `<div class="sub">To be confirmed</div>`}</div>
    </div>
    ${estimate.jobTypeLabel?.trim() ? `<section class="overview" data-testid="job-type"><div class="label">Project type</div><p><b>${esc(estimate.jobTypeLabel.trim())}</b></p></section>` : ""}
    ${estimate.summary?.trim() ? `<section class="overview"><div class="label">Project overview</div><p>${esc(estimate.summary.trim())}</p></section>` : ""}
    ${floorPreviewHtml(estimate, links.visualizerBase)}
    ${multi && state === "open" ? `<p class="sub" style="margin:0 0 10px">Choose one option when you approve.</p>` : ""}
    <div class="options">${optionHtml}</div>
    ${flake}
    ${financeNote}
    ${payment}
    ${care}
    ${cta}
    <p class="terms">Approving this estimate online means you agree to the ${esc(company.name)} <a href="${esc(links.termsHref)}" target="_blank" rel="noopener">Terms and Conditions</a>${termsVersion ? ` (version ${termsVersion.version})` : ""}.${termsVersion?.newer ? " A newer version of these terms exists." : ""}</p>
    <p class="terms" data-testid="estimate-contact-notice">${esc(estimateContactNotice(company.name))}</p>
  </div>
  <footer class="foot"><strong>${esc(company.footerMessage?.trim() || `Thank you for choosing ${company.name}!`)}</strong>Questions? ${company.phone ? `Call or text <a href="${telHref(company.phone)}">${esc(company.phone)}</a>` : `Reply to this message`}${company.email ? ` or email <a href="mailto:${esc(company.email)}">${esc(company.email)}</a>` : ""}.</footer>
</main>${embedScript}</body></html>`;
}

/* ------------------------------------------------------------------ */
/* Email                                                               */
/* ------------------------------------------------------------------ */

export function renderEstimateEmail(company: DocCompany, estimate: DocEstimate, message: string, links: DocLinks): string {
  const tz = company.timezone || "America/Chicago";
  const font = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
  const logoSrc = links.logoUrl || company.logoDataUrl || "";
  const logo = logoSrc
    ? `<img alt="${esc(company.name)}" src="${esc(logoSrc)}" width="52" height="52" style="display:block;width:52px;height:52px;border-radius:10px;border:0" />`
    : `<div style="width:52px;height:52px;border-radius:10px;background:#0d2b4e;color:#fff;font:700 20px/52px ${font};text-align:center">${esc(initials(company.name))}</div>`;
  const multi = estimate.options.length > 1;
  const cell = `font-family:${font};font-size:14px;color:#16202c`;
  const optionsHtml = estimate.options
    .map((option, index) => {
      const totals = optionTotals(estimate, option);
      const rows = option.lines
        .map(
          (line) => `<tr>
            <td style="${cell};padding:10px 0;border-bottom:1px solid #edf0f4"><strong>${esc(line.name)}</strong><br><span style="font-size:12.5px;color:#5d6b7b">${esc(qtyWithUnit(line.qty, line.unit))} × ${esc(unitPriceWithUnit(line.unitPrice, line.unit))}${line.color ? ` · Color: ${esc(line.color)}` : ""}${line.notes ? ` · Notes: ${esc(line.notes)}` : ""}</span></td>
            <td align="right" style="${cell};padding:10px 0;border-bottom:1px solid #edf0f4;font-weight:600;white-space:nowrap">${usd(line.total)}</td></tr>`,
        )
        .join("");
      return `<tr><td colspan="2" style="${cell};padding:${index ? "22px" : "4px"} 0 2px;font-size:15px;font-weight:700">${multi ? `Option ${index + 1}: ` : ""}${esc(option.name)}${option.description ? `<div style="font-weight:400;font-size:13px;color:#5d6b7b">${esc(option.description)}</div>` : ""}</td></tr>
        ${rows}
        <tr><td style="${cell};padding:8px 0 2px;color:#5d6b7b">Subtotal</td><td align="right" style="${cell};padding:8px 0 2px">${usd(totals.subtotal)}</td></tr>
        ${totals.discount > 0 ? `<tr><td style="${cell};padding:2px 0;color:#1b6e3a">${esc(discountLabel(totals))}</td><td align="right" style="${cell};padding:2px 0;color:#1b6e3a">-${usd(totals.discount)}</td></tr>` : ""}
        <tr><td style="${cell};padding:2px 0;color:#5d6b7b">Tax${totals.taxRate ? ` (${trimNumber(totals.taxRate)}%)` : ""}</td><td align="right" style="${cell};padding:2px 0">${usd(totals.tax)}</td></tr>
        <tr><td style="${cell};padding:10px 0 0;border-top:2px solid #16202c;font-size:17px;font-weight:800">${multi ? "Option total" : "Total"}</td><td align="right" style="${cell};padding:10px 0 0;border-top:2px solid #16202c;font-size:17px;font-weight:800">${usd(totals.total)}</td></tr>
        ${totals.depositPercent !== null && totals.deposit > 0 ? `<tr><td style="${cell};padding:6px 0 0;color:#5d6b7b">${esc(depositLabel(totals))}</td><td align="right" style="${cell};padding:6px 0 0;font-weight:700">${usd(totals.deposit)}</td></tr>` : ""}`;
    })
    .join("");
  const percentDeposit = estimate.options.some((option) => optionTotals(estimate, option).depositPercent !== null);
  const deposit = !percentDeposit && estimate.deposit.amount > 0
    ? `<tr><td style="${cell};padding:6px 0 0;color:#5d6b7b">Deposit due at approval</td><td align="right" style="${cell};padding:6px 0 0;font-weight:700">${usd(estimate.deposit.amount)}</td></tr>`
    : "";
  const job = jobAddressLines(estimate).join(", ");
  const paragraphs = message
    .trim()
    .split(/\n{2,}/)
    .map((part) => `<p style="margin:0 0 12px;${cell};line-height:1.55">${esc(part).replace(/\n/g, "<br>")}</p>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Estimate ${esc(estimate.number)} from ${esc(company.name)}</title></head>
<body style="margin:0;padding:0;background:#eef1f5">
<div style="display:none;max-height:0;overflow:hidden">Your estimate ${esc(estimate.number)} from ${esc(company.name)} is ready to review and approve online.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1f5"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e3e8ef">
  <tr><td style="padding:22px 28px;border-bottom:4px solid #0d2b4e">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td width="64" valign="middle">${logo}</td>
      <td valign="middle" style="font-family:${font};padding-left:10px"><div style="font-size:18px;font-weight:700;color:#16202c">${esc(company.name)}</div>${company.phone ? `<div style="font-size:13px;color:#5d6b7b"><a href="${telHref(company.phone)}" style="color:#16202c;font-weight:600;text-decoration:none">${esc(company.phone)}</a></div>` : ""}</td>
      <td align="right" valign="middle" style="font-family:${font}"><div style="font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#0d2b4e">Estimate</div><div style="font-size:16px;font-weight:700;color:#16202c">${esc(estimate.number)}</div></td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:26px 28px 6px">
    <div style="font-family:${font};font-size:22px;font-weight:800;color:#16202c;margin:0 0 14px">Your estimate is ready</div>
    ${paragraphs}
  </td></tr>
  <tr><td style="padding:4px 28px 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f7fa;border-radius:10px"><tr><td style="padding:12px 16px;font-family:${font};font-size:13px;color:#344252;line-height:1.6">
      <strong style="color:#16202c">Prepared for:</strong> ${esc(customerName(estimate) || "Customer")}${job ? `<br><strong style="color:#16202c">Job address:</strong> ${esc(job)}` : ""}
      ${estimate.createdAt ? `<br><strong style="color:#16202c">Date:</strong> ${esc(prettyDate(estimate.createdAt, tz))}` : ""}${estimate.expirationDate ? ` &nbsp;·&nbsp; <strong style="color:#16202c">Valid until:</strong> ${esc(prettyDate(estimate.expirationDate, tz))}` : ""}
    </td></tr></table>
  </td></tr>
  <tr><td style="padding:16px 28px 4px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${optionsHtml}${deposit}</table></td></tr>
  ${financingEmailHtml(estimate, font)}
  ${paymentMethodLines(company).length ? `<tr><td style="padding:14px 28px 0"><div style="font-family:${font};font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#5d6b7b">Payment</div><div style="font-family:${font};font-size:13.5px;line-height:1.5;color:#344252;padding-top:4px">${paymentMethodLines(company).map(esc).join("<br>")}</div></td></tr>` : ""}
  <tr><td align="center" style="padding:24px 28px 6px">
    <a href="${esc(links.approveUrl)}" style="display:inline-block;background:#0057ff;color:#ffffff;font-family:${font};font-size:16px;font-weight:700;text-decoration:none;border-radius:999px;padding:14px 30px">Review &amp; approve estimate</a>
    ${links.depositUrl ? `<div style="padding-top:12px"><a href="${esc(links.depositUrl)}" data-testid="email-deposit-link" style="display:inline-block;border:2px solid #0057ff;color:#0057ff;font-family:${font};font-size:14px;font-weight:700;text-decoration:none;border-radius:999px;padding:10px 22px">Approve &amp; pay your deposit</a></div>` : ""}
    <div style="font-family:${font};font-size:13px;color:#5d6b7b;padding-top:12px"><a href="${esc(links.pdfUrl)}" style="color:#0057ff;text-decoration:none">Download a PDF copy</a></div>
  </td></tr>
  <tr><td style="padding:10px 28px 22px;font-family:${font};font-size:12.5px;color:#5d6b7b;line-height:1.5" align="center">
    Approving online means you agree to the ${esc(company.name)} <a href="${esc(links.termsUrl)}" style="color:#0057ff">Terms and Conditions</a>. No signature needed.
  </td></tr>
  <tr><td align="center" style="background:#0d2b4e;padding:18px 24px;font-family:${font};font-size:13px;color:#dfe7f1;line-height:1.55">
    <strong style="color:#ffffff;font-size:15px">${esc(company.footerMessage?.trim() || `Thank you for choosing ${company.name}!`)}</strong><br>
    ${esc(company.name)}${company.phone ? ` · <a href="${telHref(company.phone)}" style="color:#ffffff;text-decoration:none">${esc(company.phone)}</a>` : ""}${company.email ? ` · <a href="mailto:${esc(company.email)}" style="color:#ffffff;text-decoration:none">${esc(company.email)}</a>` : ""}
    ${companyAddress(company) ? `<br>${esc(companyAddress(company))}` : ""}
  </td></tr>
</table>
</td></tr></table></body></html>`;
}

/* ------------------------------------------------------------------ */
/* Text message                                                        */
/* ------------------------------------------------------------------ */

/** The old defaults are swapped for the new wording when a company never edited them. */
export const LEGACY_ESTIMATE_TEXT = "Click to view your estimate from {Company Name}.";
export const LEGACY_ESTIMATE_EMAIL = "Hi {Customer First Name}, Attached please find estimate {Estimate Number} from {Company Name}. Thank you.";
export const ESTIMATE_TEXT_DEFAULT = "Hi {Customer First Name}, your estimate {Estimate Number} from {Company Name} is ready. Review and approve it here:";
export const ESTIMATE_EMAIL_DEFAULT =
  "Hi {Customer First Name},\n\nThank you for the opportunity to quote your project. Your estimate {Estimate Number} is below. You can review it and approve it online with one click, and a PDF copy is linked at the bottom.";

/**
 * Short, professional text: greeting, the estimate link and a callback number. No prices and no separate terms link:
 * the customer reaches the Terms and Conditions through the estimate itself. The STOP footer is added by the caller.
 */
export function composeEstimateText(body: string, links: { approveUrl: string; depositUrl?: string | null; financingUrl?: string | null }, phone: string | null): string {
  const parts = [`${body.trim()}\n${links.approveUrl}`];
  if (links.depositUrl) parts.push(`To hold your spot, you can pay the deposit right after you approve:\n${links.depositUrl}`);
  if (links.financingUrl) parts.push(`Monthly payments available: ${links.financingUrl}`);
  if (phone) parts.push(`Questions? Call ${phone}.`);
  return parts.join("\n\n");
}

/** Plain-text email body (the HTML part carries the full estimate). */
export function composeEstimateEmailText(body: string, links: { approveUrl: string; depositUrl?: string | null; termsUrl: string; pdfUrl: string; financingUrl?: string | null }): string {
  const financing = links.financingUrl ? `\nMonthly payments available: ${links.financingUrl}` : "";
  return `${body.trim()}\n\nReview and approve your estimate: ${links.approveUrl}${links.depositUrl ? `\nApprove and pay your deposit online: ${links.depositUrl}` : ""}\nPDF copy: ${links.pdfUrl}${financing}\nPlease make sure to read our Terms and Conditions: ${links.termsUrl}`;
}

function financingUrl(estimate: DocEstimate): string | null {
  if (!estimate.financing?.enabled) return null;
  return estimate.financing.url?.trim() || estimate.financing.applyUrl?.trim() || null;
}

function financingCalloutHtml(estimate: DocEstimate, embed: boolean): string {
  const url = financingUrl(estimate);
  if (!url || embed) return "";
  const heading = estimate.financing?.heading || "Monthly Payments Available";
  const body = estimate.financing?.body || "Check your financing options in about 60 seconds with no impact to your credit score, or ask us about our 3-month 0% APR option.";
  const cta = estimate.financing?.cta || "Check Financing Options";
  const disclaimer = estimate.financing?.disclosure || "All financing is subject to credit approval. Terms may vary.";
  const note = estimate.financing?.extraNote?.trim();
  return `<section class="financing" data-testid="financing-callout"><h3>${esc(heading)}</h3><p>${esc(body)}</p>${note ? `<p>${esc(note)}</p>` : ""}<a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(cta)}</a><p class="fine">${esc(disclaimer)}</p><p class="fine"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a></p></section>`;
}

function financingEmailHtml(estimate: DocEstimate, font: string): string {
  const url = financingUrl(estimate);
  if (!url) return "";
  const heading = estimate.financing?.heading || "Monthly Payments Available";
  const body = estimate.financing?.body || "Check your financing options in about 60 seconds with no impact to your credit score, or ask us about our 3-month 0% APR option.";
  const cta = estimate.financing?.cta || "Check Financing Options";
  const disclaimer = estimate.financing?.disclosure || "All financing is subject to credit approval. Terms may vary.";
  const note = estimate.financing?.extraNote?.trim();
  return `<tr><td style="padding:16px 28px 0"><div style="border:1px solid #e3e8ef;border-radius:10px;padding:16px 18px;background:#f7f9fc">
    <div style="font-family:${font};font-size:16px;font-weight:700;color:#16202c">${esc(heading)}</div>
    <div style="font-family:${font};font-size:13.5px;line-height:1.5;color:#344252;padding-top:6px">${esc(body)}</div>
    ${note ? `<div style="font-family:${font};font-size:13px;line-height:1.5;color:#344252;padding-top:6px">${esc(note)}</div>` : ""}
    <div style="padding-top:12px"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#0057ff;color:#ffffff;font-family:${font};font-size:14px;font-weight:700;text-decoration:none;border-radius:999px;padding:10px 20px">${esc(cta)}</a></div>
    <div style="font-family:${font};font-size:12px;color:#5d6b7b;padding-top:10px">${esc(disclaimer)}</div>
    <div style="font-family:${font};font-size:12px;padding-top:4px"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer" style="color:#0057ff">${esc(url)}</a></div>
  </div></td></tr>`;
}

/* ------------------------------------------------------------------ */
/* PDF                                                                 */
/* ------------------------------------------------------------------ */

// Helvetica / Helvetica-Bold advance widths (per 1000 em) for ASCII 32..126, from the standard AFM files.
const HELV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const HELV_B = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const WIN: Record<string, [number, number]> = { "–": [0x96, 556], "—": [0x97, 1000], "×": [0xd7, 584], "·": [0xb7, 278], "’": [0x92, 222], "‘": [0x91, 222], "“": [0x93, 333], "”": [0x94, 333], "•": [0x95, 350], "é": [0xe9, 556], "ñ": [0xf1, 556] };

export function pdfBytes(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code >= 32 && code <= 126) out += char;
    else if (WIN[char]) out += String.fromCharCode(WIN[char][0]);
    else out += "?";
  }
  return out.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

export function textWidth(text: string, size: number, bold = false): number {
  const table = bold ? HELV_B : HELV;
  let width = 0;
  for (const char of text) {
    const code = char.charCodeAt(0);
    width += code >= 32 && code <= 126 ? table[code - 32]! : WIN[char]?.[1] ?? 556;
  }
  return (width * size) / 1000;
}

export function wrap(text: string, size: number, max: number, bold = false): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= max || !line) line = next;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

type Rgb = [number, number, number];
const INK: Rgb = [0.086, 0.125, 0.173];
const MUTED: Rgb = [0.365, 0.42, 0.482];
const BRAND: Rgb = [0.051, 0.169, 0.306];
const OK: Rgb = [0.106, 0.431, 0.227];

export function renderEstimatePdfDocument(
  company: DocCompany,
  estimate: DocEstimate,
  links: DocLinks,
  image?: { width: number; height: number; rgb: Buffer } | null,
  now = new Date(),
): Uint8Array {
  const W = 612, H = 792, L = 48, R = 564;
  const tz = company.timezone || "America/Chicago";
  const pages: string[][] = [[]];
  const pdfLinks: { page: number; x1: number; y1: number; x2: number; y2: number; url: string }[] = [];
  let y = H - 48;
  const page = () => pages[pages.length - 1]!;
  const color = (c: Rgb) => `${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)}`;
  const text = (x: number, yy: number, value: string, size = 10, bold = false, c: Rgb = INK) => {
    page().push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${color(c)} rg ${x.toFixed(2)} ${yy.toFixed(2)} Td (${pdfBytes(value)}) Tj ET`);
  };
  const right = (xr: number, yy: number, value: string, size = 10, bold = false, c: Rgb = INK) => text(xr - textWidth(value, size, bold), yy, value, size, bold, c);
  const rule = (yy: number, c: Rgb = [0.89, 0.91, 0.937], w = 0.75, x1 = L, x2 = R) => page().push(`${color(c)} RG ${w} w ${x1} ${yy.toFixed(2)} m ${x2} ${yy.toFixed(2)} l S`);
  const rect = (x: number, yy: number, w: number, h: number, c: Rgb) => page().push(`${color(c)} rg ${x} ${yy.toFixed(2)} ${w} ${h.toFixed(2)} re f`);
  const footer = () => {
    rule(54, [0.89, 0.91, 0.937]);
    text(L, 40, `${company.name}${company.phone ? ` · ${company.phone}` : ""}${company.email ? ` · ${company.email}` : ""}`, 8.5, false, MUTED);
  };
  const ensure = (needed: number) => {
    if (y - needed < 72) {
      footer();
      pages.push([]);
      y = H - 56;
      text(L, y, `${company.name} · Estimate ${estimate.number} (continued)`, 9, true, MUTED);
      y -= 22;
    }
  };

  // Header
  rect(0, H - 6, W, 6, BRAND);
  let nameX = L + 64;
  if (image) {
    page().push(`q 52 0 0 52 ${L} ${H - 100} cm /Im1 Do Q`);
  } else {
    // No PNG logo (e.g. an SVG upload): a brand-colored initials badge.
    rect(L, H - 100, 52, 52, BRAND);
    const mark = initials(company.name);
    text(L + 26 - textWidth(mark, 18, true) / 2, H - 80, mark, 18, true, [1, 1, 1]);
  }
  text(nameX, H - 62, company.name, 16, true);
  const contact = [company.phone, company.email, websiteLabel(company.website)].filter(Boolean).join("  ·  ");
  if (contact) text(nameX, H - 77, contact, 9, false, MUTED);
  const address = companyAddress(company);
  if (address) text(nameX, H - 89, address, 9, false, MUTED);
  right(R, H - 52, "ESTIMATE", 10, true, BRAND);
  right(R, H - 72, estimate.number, 18, true);
  let metaY = H - 88;
  if (estimate.createdAt) { right(R, metaY, `Date: ${prettyDate(estimate.createdAt, tz)}`, 9, false, MUTED); metaY -= 12; }
  if (estimate.expirationDate) right(R, metaY, `Valid until: ${prettyDate(estimate.expirationDate, tz)}`, 9, false, MUTED);
  y = H - 116;
  rule(y, BRAND, 2);
  y -= 22;

  // Parties
  text(L, y, "PREPARED FOR", 8, true, MUTED);
  text(320, y, "JOB ADDRESS", 8, true, MUTED);
  y -= 14;
  text(L, y, customerName(estimate) || "Customer", 11, true);
  const job = jobAddressLines(estimate);
  job.forEach((line, index) => text(320, y - index * 13, line, 10));
  if (!job.length) text(320, y, "To be confirmed", 10, false, MUTED);
  y -= Math.max(job.length, 1) * 13 + 12;

  const state = documentState(estimate, tz, now);
  if (state === "approved" && estimate.approval) {
    rect(L, y - 8, R - L, 22, [0.906, 0.957, 0.925]);
    text(L + 10, y - 1, `Approved online ${prettyDateTime(estimate.approval.signedAt, estimate.approval.timezone || tz)}${estimate.approval.signerName ? ` by ${estimate.approval.signerName}` : ""} · Agreed to the Terms and Conditions${estimate.approvedTermsVersion ? ` (version ${estimate.approvedTermsVersion.version})` : ""}`, 9.5, true, OK);
    y -= 32;
  } else if (state === "declined" && estimate.decline) {
    rect(L, y - 8, R - L, 22, [0.94, 0.95, 0.96]);
    text(L + 10, y - 1, `Declined ${prettyDateTime(estimate.decline.declinedAt, estimate.decline.timezone || tz)}${estimate.decline.reason ? ` · Reason: ${estimate.decline.reason}` : ""}`.slice(0, 120), 9.5, true, MUTED);
    y -= 32;
  }

  if (estimate.jobTypeLabel?.trim()) {
    text(L, y, "PROJECT TYPE", 8, true, MUTED);
    y -= 14;
    for (const line of wrap(estimate.jobTypeLabel.trim(), 10, R - L)) { ensure(14); text(L, y, line, 10, true); y -= 13; }
    y -= 8;
  }

  if (estimate.summary?.trim()) {
    text(L, y, "PROJECT OVERVIEW", 8, true, MUTED);
    y -= 14;
    for (const line of wrap(estimate.summary.trim(), 10, R - L)) { ensure(14); text(L, y, line, 10); y -= 13; }
    y -= 8;
  }

  const multi = estimate.options.length > 1;
  const cQty = 380, cPrice = 470, cAmt = R;
  estimate.options.forEach((option, index) => {
    ensure(70);
    text(L, y, `${multi ? `Option ${index + 1}: ` : ""}${option.name}`, 12.5, true);
    if (estimate.approval?.optionId === option.id) right(R, y, "APPROVED", 9, true, OK);
    y -= 14;
    if (option.description) { for (const line of wrap(option.description, 9.5, R - L)) { text(L, y, line, 9.5, false, MUTED); y -= 12; } }
    y -= 4;
    rect(L, y - 6, R - L, 18, [0.961, 0.969, 0.98]);
    text(L + 6, y, "DESCRIPTION", 8, true, MUTED);
    right(cQty, y, "QTY", 8, true, MUTED);
    right(cPrice, y, option.lines.every((line) => line.unit === "sq ft") && option.lines.length ? "PRICE / SQ FT" : "UNIT PRICE", 8, true, MUTED);
    right(cAmt - 6, y, "AMOUNT", 8, true, MUTED);
    y -= 22;
    for (const line of option.lines) {
      const nameLines = wrap(line.name, 10, 250, true);
      const detailLines = [...(line.optional ? ["Optional add-on"] : []), ...(line.description ? wrap(line.description, 8.5, 250) : []), ...(line.color ? [`Color: ${line.color}`] : []), ...(line.notes ? wrap(`Notes: ${line.notes}`, 8.5, 250) : [])];
      ensure(nameLines.length * 12 + detailLines.length * 10 + 10);
      right(cQty, y, qtyWithUnit(line.qty, line.unit), 10);
      right(cPrice, y, usd(line.unitPrice), 10);
      right(cAmt - 6, y, usd(line.total), 10, true);
      nameLines.forEach((part) => { text(L + 6, y, part, 10, true); y -= 12; });
      detailLines.forEach((part) => { text(L + 6, y, part, 8.5, false, MUTED); y -= 10; });
      y -= 4;
      rule(y + 2, [0.93, 0.94, 0.957], 0.5);
      y -= 10;
    }
    const totals = optionTotals(estimate, option);
    ensure(80);
    // Labels start at x=380 but move left when a long label (e.g. "Military / First responder discount (10%)") would hit the amount.
    const labels = [discountLabel(totals), depositLabel(totals)];
    const widest = Math.max(...labels.map((label) => textWidth(label, 10) + textWidth("$00,000.00", 10, true) + 16));
    const tl = Math.min(380, cAmt - 6 - widest);
    const row = (label: string, value: string, c: Rgb = INK) => { text(tl, y, label, 10, false, c === INK ? MUTED : c); right(cAmt - 6, y, value, 10, false, c); y -= 14; };
    row("Subtotal", usd(totals.subtotal));
    if (totals.discount > 0) row(discountLabel(totals), `-${usd(totals.discount)}`, OK);
    row(`Tax${totals.taxRate ? ` (${trimNumber(totals.taxRate)}%)` : ""}`, usd(totals.tax));
    rule(y + 8, INK, 1.25, tl, cAmt - 6);
    y -= 6;
    text(tl, y, multi ? "Option total" : "Total", 13, true);
    right(cAmt - 6, y, usd(totals.total), 13, true);
    y -= 18;
    if (totals.depositPercent !== null && totals.deposit > 0) {
      text(tl, y, depositLabel(totals), 10, false, MUTED);
      right(cAmt - 6, y, usd(totals.deposit), 10, true);
      y -= 14;
    }
    y -= 8;
  });

  const deposit = estimate.deposit;
  const paymentTerms = customerPaymentTerms(company.estimatePaymentTerms);
  const pdfChosen = estimate.options.find((option) => option.id === estimate.approval?.optionId) ?? estimate.options[0];
  const pdfTotals = pdfChosen ? optionTotals(estimate, pdfChosen) : null;
  const pdfPerOption = estimate.options.length > 1 && !estimate.approval?.optionId && pdfTotals?.depositPercent != null;
  const methodLines = paymentMethodLines(company);
  if (deposit.amount > 0 || paymentTerms || methodLines.length) {
    ensure(50);
    text(L, y, "PAYMENT", 8, true, MUTED);
    y -= 14;
    if (deposit.amount > 0) {
      const depositText = pdfPerOption && pdfTotals
        ? `Deposit due at approval: ${trimNumber(pdfTotals.depositPercent ?? 0)}% of the option you choose`
        : `${pdfTotals ? depositLabel(pdfTotals) : "Deposit due at approval"}: ${usd(deposit.amount)}${deposit.paid > 0 ? `  ·  Paid: ${usd(deposit.paid)}` : ""}`;
      text(L, y, depositText, 10, true);
      y -= 13;
    }
    for (const methodLine of methodLines) for (const line of wrap(methodLine, 9.5, R - L)) { ensure(13); text(L, y, line, 9.5); y -= 12; }
    if (paymentTerms) for (const line of wrap(paymentTerms, 9.5, R - L)) { ensure(13); text(L, y, line, 9.5); y -= 12; }
    y -= 8;
  }
  if (company.estimateCareNote?.trim()) {
    ensure(50);
    text(L, y, "AFTER YOUR INSTALL", 8, true, MUTED);
    y -= 14;
    for (const line of wrap(company.estimateCareNote.trim(), 9.5, R - L)) { ensure(13); text(L, y, line, 9.5); y -= 12; }
    y -= 8;
  }
  const pdfFinanceUrl = financingUrl(estimate);
  if (pdfFinanceUrl) {
    const heading = estimate.financing?.heading || "Monthly Payments Available";
    const body = estimate.financing?.body || "Check your financing options in about 60 seconds with no impact to your credit score, or ask us about our 3-month 0% APR option.";
    const cta = estimate.financing?.cta || "Check Financing Options";
    const disclaimer = estimate.financing?.disclosure || "All financing is subject to credit approval. Terms may vary.";
    ensure(90);
    text(L, y, heading.toUpperCase(), 8, true, MUTED);
    y -= 14;
    for (const line of wrap(body, 9.5, R - L)) { ensure(13); text(L, y, line, 9.5); y -= 12; }
    if (estimate.financing?.extraNote?.trim()) {
      for (const line of wrap(estimate.financing.extraNote.trim(), 9.5, R - L)) { ensure(13); text(L, y, line, 9.5); y -= 12; }
    }
    ensure(16);
    text(L, y, cta, 10, true, BRAND);
    const ctaWidth = textWidth(cta, 10, true);
    pdfLinks.push({ page: pages.length - 1, x1: L, y1: y - 2, x2: L + ctaWidth, y2: y + 10, url: pdfFinanceUrl });
    y -= 14;
    for (const line of wrap(pdfFinanceUrl, 9, R - L)) {
      ensure(13);
      text(L, y, line, 9, false, BRAND);
      pdfLinks.push({ page: pages.length - 1, x1: L, y1: y - 2, x2: Math.min(R, L + textWidth(line, 9)), y2: y + 10, url: pdfFinanceUrl });
      y -= 12;
    }
    for (const line of wrap(disclaimer, 8.5, R - L)) { ensure(12); text(L, y, line, 8.5, false, MUTED); y -= 11; }
    y -= 8;
  }
  ensure(70);
  rule(y + 4);
  y -= 12;
  for (const line of wrap(`Approve this estimate online at ${links.approveUrl}. Approving online means you agree to the ${company.name} Terms and Conditions. No signature needed.`, 9, R - L)) { text(L, y, line, 9, false, MUTED); y -= 11; }
  text(L, y, `Please make sure to read our Terms and Conditions: ${links.termsUrl}`, 9, false, MUTED);
  y -= 22;
  ensure(30);
  const thanks = company.footerMessage?.trim() || `Thank you for choosing ${company.name}!`;
  text((W - textWidth(thanks, 12, true)) / 2, y, thanks, 12, true, BRAND);
  footer();

  // Assemble: catalog, pages tree, fonts, optional image, then page + content per page.
  const objects: Buffer[] = [];
  const total = pages.length;
  const fontF1 = 3, fontF2 = 4, img = 5, firstPage = image ? 6 : 5;
  const kids = pages.map((_, index) => `${firstPage + index * 2} 0 R`).join(" ");
  objects.push(Buffer.from(`1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n`));
  objects.push(Buffer.from(`2 0 obj<< /Type /Pages /Count ${total} /Kids [${kids}] >>endobj\n`));
  objects.push(Buffer.from(`${fontF1} 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>endobj\n`));
  objects.push(Buffer.from(`${fontF2} 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>endobj\n`));
  if (image) {
    objects.push(Buffer.concat([
      Buffer.from(`${img} 0 obj<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${image.rgb.length} >>stream\n`),
      image.rgb,
      Buffer.from("\nendstream endobj\n"),
    ]));
  }
  const annotStart = firstPage + pages.length * 2;
  pages.forEach((commands, index) => {
    const pageId = firstPage + index * 2;
    const contentId = pageId + 1;
    if (total > 1) commands.push(`BT /F1 8.5 Tf ${color(MUTED)} rg ${(R - textWidth(`Page ${index + 1} of ${total}`, 8.5)).toFixed(2)} 40 Td (Page ${index + 1} of ${total}) Tj ET`);
    const stream = Buffer.from(commands.join("\n"), "latin1");
    const resources = `/Resources<< /Font<< /F1 ${fontF1} 0 R /F2 ${fontF2} 0 R >>${image ? ` /XObject<< /Im1 ${img} 0 R >>` : ""} >>`;
    const pageLinks = pdfLinks.filter((item) => item.page === index);
    const annots = pageLinks.length
      ? ` /Annots [${pageLinks.map((_, linkIndex) => `${annotStart + pdfLinks.filter((item) => item.page < index).length + linkIndex} 0 R`).join(" ")}]`
      : "";
    objects.push(Buffer.from(`${pageId} 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${contentId} 0 R ${resources}${annots} >>endobj\n`));
    objects.push(Buffer.concat([Buffer.from(`${contentId} 0 obj<< /Length ${stream.length} >>stream\n`), stream, Buffer.from("\nendstream endobj\n")]));
  });
  pdfLinks.forEach((item, index) => {
    objects.push(Buffer.from(`${annotStart + index} 0 obj<< /Type /Annot /Subtype /Link /Rect [${item.x1.toFixed(2)} ${item.y1.toFixed(2)} ${item.x2.toFixed(2)} ${item.y2.toFixed(2)}] /Border [0 0 0] /A << /S /URI /URI (${pdfBytes(item.url)}) >> >>endobj\n`));
  });
  let body = Buffer.from("%PDF-1.4\n");
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(body.length);
    body = Buffer.concat([body, object]);
  }
  const xref = body.length;
  let trailer = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) trailer += `${String(offset).padStart(10, "0")} 00000 n \n`;
  trailer += `trailer<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.concat([body, Buffer.from(trailer)]);
}
