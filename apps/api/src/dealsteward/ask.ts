import { addDaysKey, canSeeEveryDeal } from "@serviceprolink/shared";
import { many, one, type DB } from "../db";
import type { AppDeps, SessionUser } from "../services/types";
import { dealsClosingThisMonth, missingOnDeal } from "./aiFeatures";
import { completeForCompany } from "./modelGate";
import { brokerageZone, todayKey } from "./clock";
import { humanDate } from "./humanDate";

type Guide = { id: string; title: string; href: string; keywords: string[]; steps: string[] };

const GUIDE: Guide[] = [
  { id: "listings", title: "Work a listing from the Listings tab", href: "/listings", keywords: ["listing", "listings", "coming soon", "days on market", "dom", "list price", "seller update", "expired", "withdrawn"], steps: ["Open \"Listings\". That tab is separate from \"Deals\".", "Filter by All, Coming Soon, Active, Pending / Under Contract, Closed, or Expired / Withdrawn.", "Each listing shows the address, status, list price and price history, days on market, seller, listing agent, showing count, and the latest showing feedback.", "\"Log seller update\" saves a note on that listing. Nothing is texted or emailed.", "\"Open deal\" goes to the linked file. \"Add listing\" or \"+\" then \"Seller\" starts a new listing."] },
  { id: "onboarding", title: "Send a brokerage onboarding form", href: "/settings/onboarding", keywords: ["onboarding", "intake", "roster", "mls board", "brokerage license"], steps: ["A managing broker opens \"More\", then \"Brokerage onboarding\".", "\"Create onboarding link\" makes a private form at /onboarding and a token.", "The form asks for the brokerage, license, MLS board, managing broker, transaction coordinator, agent roster, branding, lead sources, e-sign preference, and SMS or email notes.", "Submitted forms stay in that brokerage. The Harbor & Pine demo preview is /onboarding/harbor-pine-onboarding-demo."] },
  { id: "deals", title: "Move a deal on the board", href: "/pipeline", keywords: ["pipeline", "board", "stage", "deal", "deals", "drag"], steps: ["Open \"Deals\".", "Drag a card to another stage, or use the Move menu on the card.", "The arrow at the edge of the board scrolls the later stages."] },
  { id: "calendar", title: "Use the calendar", href: "/calendar", keywords: ["calendar", "showing", "deadline", "drag", "week"], steps: ["Open \"Calendar\".", "Drag a showing or task to another day. A contract deadline asks you to confirm first.", "Click an empty day to add a showing, task, or deadline.", "\"Undo\" puts a move back."] },
  { id: "people", title: "People and vendors", href: "/people", keywords: ["people", "client", "vendor", "inspector", "preferred"], steps: ["Open \"People\".", "\"Clients\" is the people on your files.", "\"Vendors\" is the preferred professionals. The broker manages the brokerage list. An agent's personal favorite stays with that agent.", "Use \"+ New\" and choose \"Vendor\" to add one."] },
  { id: "messages", title: "Message drafts", href: "/messages", keywords: ["message", "text", "email", "draft", "approve", "sms"], steps: ["Open \"Messages\" and the person.", "Drafts sit above the composer and are marked \"Draft, not sent\".", "\"Approve\" is what sends. \"Edit\" and \"Discard\" do not send.", "Nothing goes out until you approve it."] },
  { id: "forms", title: "Forms library", href: "/forms", keywords: ["form", "forms", "library", "disclosure", "sample", "far", "bar"], steps: ["Open \"More\", then \"Forms library\".", "\"View official sample\" opens the publisher's file in a new tab. It is not stored here.", "\"Attach sample\" saves a sample sheet on the file and opens it. Licensed forms are a cover page, not the official text.", "Upload the PDF your brokerage is licensed to use. \"Fill from this deal\" writes the deal's names and address into that PDF when it has fillable fields. A flat PDF gets a field summary instead.", "Open the filled draft from the card or the vault and review it before anyone signs."] },
  { id: "dates", title: "Contract dates", href: "/deals", keywords: ["date", "deadline", "effective", "inspection period", "autopilot", "calendar days"], steps: ["Open the deal, then \"Contract\".", "Enter the effective date and the periods, then \"Preview dates\".", "The note says to verify the dates against your contract.", "\"Save these dates\" puts them on the timeline, checklist, and calendar. \"Undo\" restores the previous dates."] },
  { id: "sign", title: "Send a document for signature", href: "/deals", keywords: ["sign", "signature", "docusign", "dotloop", "esign"], steps: ["Open the deal, then \"Vault\".", "\"Send with built-in signing\" uses a typed or drawn signature and a signer link.", "DocuSign and Dotloop appear only after this server is configured and the broker connects that brokerage's own account.", "Completed envelopes copy back as Signed. The original stays in that account."] },
  { id: "review", title: "File review before Closed", href: "/deals", keywords: ["review", "compliance", "closed", "approve", "missing"], steps: ["On the vault, \"Submit for review\" sends the file to the broker.", "The broker approves or returns it with a comment.", "The deal cannot move to Closed until it is approved, unless the broker overrides with a reason."] },
  { id: "commission", title: "Commission and the disbursement PDF", href: "/deals", keywords: ["commission", "cda", "split", "fee"], steps: ["On the vault, enter the split and \"Save\".", "You only see commission numbers on your own files. The broker sees the office.", "The broker approves before \"the disbursement PDF\" can be created."] },
  { id: "share", title: "Client status link", href: "/deals", keywords: ["client", "share", "link", "status page", "wire"], steps: ["On the vault, \"Create link\" makes a private page for the buyer or seller.", "They see the stage, next steps, dates, you, and documents you mark shared.", "They do not see notes or other people's private details.", "The page includes the wire-fraud warning."] },
  { id: "feedback", title: "Send feedback about the app", href: "/more", keywords: ["feedback", "bug", "idea", "question"], steps: ["Use \"Feedback\" in the header, or open \"More\".", "Pick Bug, Idea, or Question, write the note, and add a screenshot if you have one.", "It is saved for the broker and emailed to admin@serviceprolink.io when this office is not the sample brokerage."] },
];

const ADMIN_EMAIL = "admin@serviceprolink.io";

function addressLabel(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim().toLowerCase();
  if (!trimmed || trimmed === "address not set yet" || trimmed === "address tbd" || trimmed === "buy" || trimmed === "sell" || trimmed === "both") return "Address TBD";
  return (value ?? "").trim();
}

type DealRow = { id: string; property_address: string; stage: string; purchase_price: number | null; effective_date: string | null; closing_date: string | null; side: string };
type ListingAskRow = { id: string; deal_id: string | null; property_address: string; status: string; list_price: number | null; listed_at: string | null; seller_name: string | null; agent_id: string };
type DeadlineRow = { deal_id: string; type: string; due_date: string; status: string };
type PartyRow = { deal_id: string; role: string; name: string };

function visibleDeals(db: DB, user: SessionUser): DealRow[] {
  const mine = canSeeEveryDeal(user.role) ? "" : " AND agent_id = ?";
  const params = canSeeEveryDeal(user.role) ? [user.companyId] : [user.companyId, user.id];
  return many<DealRow>(db, `SELECT id, property_address, stage, purchase_price, effective_date, closing_date, side FROM deals WHERE company_id = ? AND status = 'active'${mine}`, ...params);
}

function visibleListings(db: DB, user: SessionUser): ListingAskRow[] {
  const mine = canSeeEveryDeal(user.role) ? "" : " AND agent_id = ?";
  const params = canSeeEveryDeal(user.role) ? [user.companyId] : [user.companyId, user.id];
  return many<ListingAskRow>(db, `SELECT id, deal_id, property_address, status, list_price, listed_at, seller_name, agent_id FROM listings WHERE company_id = ?${mine}`, ...params);
}

function matchListing(question: string, listings: ListingAskRow[]): ListingAskRow | null {
  const q = question.toLowerCase();
  let best: { listing: ListingAskRow; score: number } | null = null;
  for (const listing of listings) {
    const tokens = listing.property_address.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length >= 5 && !["lane", "street", "drive", "avenue", "court", "florida", "jacksonville"].includes(token));
    const score = tokens.reduce((sum, token) => sum + (q.includes(token) ? token.length : 0), 0);
    if (score > 0 && (!best || score > best.score)) best = { listing, score };
  }
  return best?.listing ?? null;
}

function matchDeal(question: string, deals: DealRow[]): DealRow | null {
  const q = question.toLowerCase();
  let best: { deal: DealRow; score: number } | null = null;
  for (const deal of deals) {
    const tokens = deal.property_address.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length >= 5 && !["lane", "street", "drive", "avenue", "court", "florida", "jacksonville"].includes(token));
    const score = tokens.reduce((sum, token) => sum + (q.includes(token) ? token.length : 0), 0);
    if (score > 0 && (!best || score > best.score)) best = { deal, score };
  }
  return best?.deal ?? null;
}

function mentionsHiddenFile(question: string, visible: DealRow[], db: DB, user: SessionUser): boolean {
  if (canSeeEveryDeal(user.role)) return false;
  const all = many<DealRow>(db, `SELECT id, property_address, stage, purchase_price, effective_date, closing_date, side FROM deals WHERE company_id = ?`, user.companyId);
  const hidden = all.filter((deal) => !visible.some((row) => row.id === deal.id));
  return matchDeal(question, hidden) != null && matchDeal(question, visible) == null;
}

export async function askDealSteward(deps: AppDeps, user: SessionUser, questionRaw: string) {
  const question = questionRaw.trim();
  if (question.length < 2) return { question, answer: "Ask a question about the app or about one of your files.", citations: [], actions: [], known: false, provider: "rules" as const };
  const deals = visibleDeals(deps.db, user);
  const listings = visibleListings(deps.db, user);
  const today = todayKey(deps.now(), brokerageZone(deps.db, user.companyId, user.id));
  const weekEnd = addDaysKey(today, 7);
  const dealIds = deals.map((deal) => deal.id);
  const deadlines = dealIds.length === 0 ? [] : many<DeadlineRow>(deps.db, `SELECT deal_id, type, due_date, status FROM deal_deadlines WHERE company_id = ? AND deal_id IN (${dealIds.map(() => "?").join(",")}) AND status = 'pending'`, user.companyId, ...dealIds);
  const parties = dealIds.length === 0 ? [] : many<PartyRow>(deps.db, `SELECT deal_id, role, name FROM deal_parties WHERE company_id = ? AND deal_id IN (${dealIds.map(() => "?").join(",")})`, user.companyId, ...dealIds);
  const hidden = mentionsHiddenFile(question, deals, deps.db, user);
  const matched = matchDeal(question, deals);
  const matchedListing = matchListing(question, listings);
  const howTo = /how|where|what button|show me/i.test(question);
  const aboutDates = /due|deadline|this week|closing|inspection|date/i.test(question);
  const aboutListings = /listing|listings|coming soon|days on market|\bdom\b|list price|seller update|expired|withdrawn/i.test(question);

  if (hidden && !matched) {
    return { question, answer: "I don't see a file matching that on your deals. I only answer from files assigned to you.", citations: [], actions: [{ label: "Your deals", href: "/pipeline" }], known: false, provider: "rules" as const };
  }

  if (aboutListings && /which|what|show|list|active|coming soon|pending|closed|expired/i.test(question) && !matchedListing) {
    const wanted = /coming soon/i.test(question) ? "coming_soon" : /pending|under contract/i.test(question) ? "pending" : /closed/i.test(question) ? "closed" : /expired|withdrawn/i.test(question) ? "expired" : /active/i.test(question) ? "active" : "";
    const rows = listings.filter((row) => !wanted || row.status === wanted || (wanted === "expired" && (row.status === "expired" || row.status === "withdrawn")));
    if (rows.length === 0) {
      return { question, answer: "I don't see a listing matching that on your Listings tab.", citations: [], actions: [{ label: "Listings", href: "/listings" }], known: true, provider: "rules" as const };
    }
    const citations = rows.slice(0, 6).map((row) => ({ label: addressLabel(row.property_address), href: `/listings/${row.id}`, detail: `${row.status.replaceAll("_", " ")}${row.list_price ? ` · $${row.list_price.toLocaleString("en-US")}` : ""}` }));
    return { question, answer: rows.slice(0, 6).map((row) => `${addressLabel(row.property_address)} is ${row.status.replaceAll("_", " ")}${row.list_price ? ` at $${row.list_price.toLocaleString("en-US")}` : ""}.`).join(" "), citations, actions: citations.slice(0, 4).map((item) => ({ label: item.label, href: item.href })), known: true, provider: "rules" as const };
  }

  if (matchedListing && (aboutListings || /price|seller|showing|feedback|agent/i.test(question))) {
    const agent = one<{ name: string }>(deps.db, `SELECT name FROM users WHERE id = ? AND company_id = ?`, matchedListing.agent_id, user.companyId)?.name ?? "the listing agent";
    const history = many<{ price: number; changed_at: string }>(deps.db, `SELECT price, changed_at FROM listing_price_history WHERE company_id = ? AND listing_id = ? ORDER BY changed_at ASC`, user.companyId, matchedListing.id);
    const showingCount = matchedListing.deal_id
      ? one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM deal_events WHERE company_id = ? AND deal_id = ? AND event_type IN ('showing', 'open_house')`, user.companyId, matchedListing.deal_id)?.n ?? 0
      : 0;
    const latest = matchedListing.deal_id
      ? one<{ notes: string | null; interest_level: string | null }>(deps.db, `SELECT notes, interest_level FROM showing_feedback WHERE company_id = ? AND deal_id = ? ORDER BY recorded_at DESC LIMIT 1`, user.companyId, matchedListing.deal_id)
      : undefined;
    const listed = matchedListing.listed_at?.slice(0, 10);
    const dom = listed ? Math.max(0, Math.round((Date.parse(`${today}T12:00:00.000Z`) - Date.parse(`${listed}T12:00:00.000Z`)) / 86_400_000)) : 0;
    const lines = [
      `${addressLabel(matchedListing.property_address)} is ${matchedListing.status.replaceAll("_", " ")}.`,
      matchedListing.list_price ? `List price: $${matchedListing.list_price.toLocaleString("en-US")}.` : "No list price is on that listing yet.",
      history.length > 1 ? `Price history: ${history.map((row) => `$${row.price.toLocaleString("en-US")}`).join(" then ")}.` : "",
      `Days on market: ${dom}.`,
      matchedListing.seller_name ? `Seller: ${matchedListing.seller_name}.` : "",
      `Listing agent: ${agent}.`,
      `Showings: ${showingCount}.`,
      latest ? `Latest showing feedback: ${latest.interest_level || "noted"}${latest.notes ? ` — ${latest.notes.replace(/\.+$/, "")}` : ""}.` : "No showing feedback is on that listing yet.",
    ].filter(Boolean);
    const citations = [{ label: addressLabel(matchedListing.property_address), href: `/listings/${matchedListing.id}`, detail: "Listing" }];
    if (matchedListing.deal_id) citations.push({ label: addressLabel(matchedListing.property_address), href: `/deals/${matchedListing.deal_id}`, detail: "Linked deal" });
    return { question, answer: lines.join(" "), citations, actions: citations.map((item) => ({ label: item.detail === "Linked deal" ? "Open deal" : item.label, href: item.href })), known: true, provider: "rules" as const };
  }

  if (/which of my deals close|clos(?:e|ing) this month/i.test(question)) {
    const closing = dealsClosingThisMonth(deps, user);
    if (closing.length === 0) {
      return { question, answer: "None of your files have a closing date this month.", citations: [], actions: [{ label: "Your deals", href: "/pipeline" }], known: true, provider: "rules" as const };
    }
    const citations = closing.map((deal) => ({ label: addressLabel(deal.property_address), href: `/deals/${deal.id}`, detail: `Closes ${humanDate(deal.closing_date || "")}` }));
    return { question, answer: closing.map((deal) => `${addressLabel(deal.property_address)} closes ${humanDate(deal.closing_date || "")}.`).join(" "), citations, actions: citations.slice(0, 4).map((item) => ({ label: item.label, href: item.href })), known: true, provider: "rules" as const };
  }

  if (/missing/i.test(question) && matched) {
    const missing = missingOnDeal(deps, user, matched.id);
    const docLine = missing && missing.documents.length ? `Still missing: ${missing.documents.join(", ")}.` : "I don't have a missing-document list on that file.";
    const taskLine = missing && missing.tasks.length ? `Open tasks: ${missing.tasks.slice(0, 6).join(", ")}.` : "";
    return {
      question,
      answer: `${addressLabel(matched.property_address)}. ${docLine} ${taskLine}`.trim(),
      citations: [{ label: addressLabel(matched.property_address), href: `/deals/${matched.id}`, detail: "Missing items" }],
      actions: [{ label: addressLabel(matched.property_address), href: `/deals/${matched.id}` }],
      known: true,
      provider: "rules" as const,
    };
  }

  const citations: { label: string; href: string; detail: string }[] = [];
  const lines: string[] = [];
  if (matched && (aboutDates || !howTo)) {
    const mine = deadlines.filter((row) => row.deal_id === matched.id);
    const thisWeek = mine.filter((row) => row.due_date.slice(0, 10) >= today && row.due_date.slice(0, 10) <= weekEnd);
    const people = parties.filter((row) => row.deal_id === matched.id).map((row) => `${row.role} ${row.name}`).join(", ");
    lines.push(`${addressLabel(matched.property_address)} is in ${matched.stage.replaceAll("_", " ")}.`);
    if (matched.purchase_price) lines.push(`Price on the file: $${matched.purchase_price.toLocaleString("en-US")}.`);
    if (people) lines.push(`People on the file: ${people}.`);
    if (thisWeek.length) lines.push(`Due between ${humanDate(today)} and ${humanDate(weekEnd)}: ${thisWeek.map((row) => `${row.type.replaceAll("_", " ")} on ${humanDate(row.due_date)}`).join("; ")}.`);
    else {
      const next = mine.map((row) => row.due_date.slice(0, 10)).sort()[0];
      lines.push(next ? `Nothing on that file is due in the next 7 days. The next date I have is ${humanDate(next)}.` : "I don't have any pending dates on that file.");
    }
    for (const row of (thisWeek.length ? thisWeek : mine).slice(0, 6)) {
      citations.push({ label: addressLabel(matched.property_address), href: `/deals/${matched.id}`, detail: `${row.type.replaceAll("_", " ")} · ${humanDate(row.due_date)}` });
    }
  } else if (aboutDates && !matched) {
    const thisWeek = deadlines.filter((row) => row.due_date.slice(0, 10) >= today && row.due_date.slice(0, 10) <= weekEnd);
    if (thisWeek.length === 0) lines.push("Nothing on your files is due in the next 7 days.");
    else {
      lines.push(`Due on your files between ${humanDate(today)} and ${humanDate(weekEnd)}:`);
      for (const row of thisWeek.slice(0, 8)) {
        const deal = deals.find((item) => item.id === row.deal_id);
        lines.push(`${deal ? addressLabel(deal.property_address) : "A file"}: ${row.type.replaceAll("_", " ")} on ${humanDate(row.due_date)}.`);
        if (deal) citations.push({ label: addressLabel(deal.property_address), href: `/deals/${deal.id}`, detail: `${row.type.replaceAll("_", " ")} · ${humanDate(row.due_date)}` });
      }
    }
  }

  const q = question.toLowerCase();
  const guide = GUIDE.map((article) => ({ article, score: article.keywords.reduce((sum, word) => sum + (q.includes(word) ? word.length : 0), 0) })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score)[0]?.article;
  if (guide && (howTo || lines.length === 0)) {
    lines.push(guide.title + ".");
    lines.push(...guide.steps);
    citations.push({ label: guide.title, href: guide.href, detail: "App guide" });
  }

  if (lines.length === 0) {
    return { question, answer: "I don't know that from your files or the app guide. I can explain a screen, or look up dates on a file you can see.", citations: [], actions: GUIDE.slice(0, 4).map((article) => ({ label: article.title, href: article.href })), known: false, provider: "rules" as const };
  }

  let answer = lines.join(" ");
  let provider: "rules" | "model" = "rules";
  const model = await completeForCompany(deps, user, {
    system: `Rewrite the FACTS in plain sentences. Do not add dates, prices, names, or steps that are not in the FACTS. If you cannot, repeat the FACTS. Never say a message was sent. The product contact is ${ADMIN_EMAIL}.`,
    user: `FACTS:\n${lines.join("\n")}`,
    maxTokens: 400,
  });
  const factsBlob = lines.join(" ").toLowerCase();
  const inventedDate = model.text ? (model.text.match(/\d{4}-\d{2}-\d{2}/g) ?? []).some((date) => !factsBlob.includes(date)) : false;
  if (model.mode === "model" && model.text && !inventedDate) {
    answer = model.text;
    provider = "model";
  }
  const actions = citations.filter((item, index, list) => list.findIndex((other) => other.href === item.href) === index).slice(0, 4).map((item) => ({ label: item.label, href: item.href }));
  return { question, answer, citations, actions, known: true, provider };
}

export function askSuggestions(): string[] {
  return ["What's due this week on Seagrape?", "Which of my deals close this month?", "What's the list price on Oleander?", "Which listings are active?", "How do I log a seller update?"];
}
