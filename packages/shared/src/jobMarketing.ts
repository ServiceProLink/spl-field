/** Before/After photo checklist, contractor-style post drafts, and copy guards for SPL Field marketing. */

export type PhotoCompleteness = {
  hasBefore: boolean;
  hasPrep: boolean;
  hasAfter: boolean;
  missing: string[];
  complete: boolean;
  warning: string | null;
};

export function photoCompleteness(categories: Iterable<string>): PhotoCompleteness {
  const set = new Set([...categories].map((item) => String(item)));
  const hasBefore = set.has("before");
  const hasAfter = set.has("after");
  const hasPrep = set.has("prep") || set.has("during");
  const missing: string[] = [];
  if (!hasBefore) missing.push("Before");
  if (!hasAfter) missing.push("After");
  const warning = missing.length
    ? `Missing ${missing.join(" and ")} photo${missing.length === 1 ? "" : "s"}. You can still close the job.`
    : null;
  return { hasBefore, hasPrep, hasAfter, missing, complete: missing.length === 0, warning };
}

export type MarketingJobFacts = {
  companyName: string;
  city?: string | null;
  areaType?: string | null;
  serviceType?: string | null;
  title?: string | null;
  color?: string | null;
  lineColors?: (string | null | undefined)[];
};

const AREA_PHRASE: Record<string, string> = {
  garage: "garage floor",
  patio: "patio",
  pool_deck: "pool deck",
  driveway: "driveway",
  basement: "basement floor",
  other: "floor",
};

export function surfacePhrase(facts: MarketingJobFacts): string {
  const area = String(facts.areaType ?? "").trim().toLowerCase();
  if (area && AREA_PHRASE[area]) return AREA_PHRASE[area];
  const service = String(facts.serviceType ?? "").toLowerCase();
  if (service.includes("pool")) return "pool deck";
  if (service.includes("patio")) return "patio";
  if (service.includes("garage")) return "garage floor";
  if (service.includes("driveway")) return "driveway";
  const title = String(facts.title ?? "").toLowerCase();
  if (title.includes("pool")) return "pool deck";
  if (title.includes("patio")) return "patio";
  if (title.includes("garage")) return "garage floor";
  return "floor";
}

export function flakePhrase(facts: MarketingJobFacts): string | null {
  const fromJob = String(facts.color ?? "").trim();
  if (fromJob) return fromJob;
  for (const color of facts.lineColors ?? []) {
    const value = String(color ?? "").trim();
    if (value) return value;
  }
  return null;
}

export function placePhrase(facts: MarketingJobFacts): string {
  const city = String(facts.city ?? "").trim();
  return city || "this job";
}

const BANNED = [
  /\bfranchise\b/i,
  /\bexpansion joints?\b.{0,40}\b(fill|filled|filling)\b/i,
  /\b(fill|filled|filling)\b.{0,40}\bexpansion joints?\b/i,
  /\b(24|48)\s*(hours?|hrs?)\b.{0,40}\b(walk|drive|return|ready|use)\b/i,
  /\b(walk|drive|return).{0,20}\b(24|48)\s*(hours?|hrs?)\b/i,
  /\bthrilled to\b/i,
  /\blook no further\b/i,
  /\btransform your\b/i,
  /\bgame[- ]changer\b/i,
  /\bnestled\b/i,
  /\bdelve\b/i,
  /\bleverage\b/i,
  /\bunlock\b/i,
  /\brevolutionary\b/i,
  /\belevate your\b/i,
  /\bstunning transformation\b/i,
];

export function marketingCopyIssues(text: string): string[] {
  return BANNED.filter((pattern) => pattern.test(text)).map((pattern) => pattern.source);
}

export function assertCleanMarketingCopy(text: string): string {
  const issues = marketingCopyIssues(text);
  if (issues.length) throw new Error(`Marketing copy failed a wording check: ${issues[0]}`);
  return text;
}

export function draftGoogleBusinessPost(facts: MarketingJobFacts): string {
  const surface = surfacePhrase(facts);
  const place = placePhrase(facts);
  const flake = flakePhrase(facts);
  const company = facts.companyName.trim() || "our crew";
  const flakeBit = flake ? ` in ${flake} flake` : " with a full flake coat";
  const where = place === "this job" ? "" : ` in ${place}`;
  const text = [
    `Wrapped a ${surface}${where} this week.`,
    `We prepped the slab, checked moisture, and coated it${flakeBit}. The finished floor photo is ready for the listing.`,
    `If you want the same work on a garage, patio, or pool deck, call ${company}.`,
  ].join(" ");
  return assertCleanMarketingCopy(text);
}

export function draftFacebookPost(facts: MarketingJobFacts): string {
  const surface = surfacePhrase(facts);
  const place = placePhrase(facts);
  const flake = flakePhrase(facts);
  const company = facts.companyName.trim() || "our crew";
  const flakeBit = flake ? `${flake} flake` : "a flake coat";
  const where = place === "this job" ? "this week" : `in ${place} this week`;
  const text = [
    `Before and after from a ${surface} we finished ${where}.`,
    "",
    `The old slab was worn. We ground it, checked moisture, and put down ${flakeBit}. Same crew from prep through the topcoat.`,
    "",
    `Want this on your garage, patio, or pool deck? Message ${company} or give us a call.`,
  ].join("\n");
  return assertCleanMarketingCopy(text);
}

export function draftMarketingPosts(facts: MarketingJobFacts): { google: string; facebook: string } {
  return { google: draftGoogleBusinessPost(facts), facebook: draftFacebookPost(facts) };
}

export const AFTER_PHOTO_REVIEW_NOTE =
  "If you'd like, you can save this finished-floor photo and attach it to your Google review. Google only lets the customer add photos; a business reply can only be text.";

export function reviewPhotoNote(downloadUrl: string): string {
  return `${AFTER_PHOTO_REVIEW_NOTE}\nSave the photo: ${downloadUrl}`;
}
