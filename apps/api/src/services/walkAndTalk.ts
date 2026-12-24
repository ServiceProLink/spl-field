import { ARMORCOAT_FLAKE_COLORS, canDispatch, formatOtherFlake } from "@serviceprolink/shared";
import { many, one, type DB } from "../db";
import { ApiError } from "./errors";
import { convertLead } from "./leadConvert";
import { assertPermission, createEstimate, getEstimate, permissionsFor, updateEstimate } from "./office";
import { ensurePriceBook } from "./priceBook";
import type { AppDeps, SessionUser } from "./types";

/**
 * Walk & Talk voice-to-estimate for SPL Field.
 * Audio is transcribed when OPENAI_API_KEY (or AI_API_KEY) is set. Parsing always
 * matches this company's own price book. When no key is configured, a deterministic
 * local parser runs so tests and demo mode work without a live model.
 * Nothing here texts or emails the customer.
 */

export const WALK_AND_TALK_SAMPLE =
  "440 square foot two-car garage, two stem walls, minor pitting near the apron, add moisture barrier, Cappuccino flake, give them a good better best quote.";

const AUDIO_BYTE_LIMIT = 24 * 1024 * 1024;
const MAX_TRANSCRIPT = 8_000;
const round2 = (value: number) => Math.round((value + 1e-9) * 100) / 100;

export type WalkConfidence = "high" | "medium" | "low";
export type WalkLine = {
  itemId: string | null;
  name: string;
  qty: number;
  unit: string;
  unitPrice: number;
  total: number;
  kind: "service" | "material";
  color: string | null;
  notes: string | null;
  confidence: WalkConfidence;
  matched: boolean;
  why: string;
};
export type WalkOption = { name: string; lines: WalkLine[]; subtotal: number; total: number };
export type WalkProposal = {
  transcript: string;
  source: "transcript" | "audio" | "paste";
  transcribed: boolean;
  usedModel: boolean;
  parser: "model" | "rules";
  jobDescription: string;
  surface: string | null;
  sqFt: number | null;
  flakeColor: string | null;
  notes: string;
  options: WalkOption[];
  unmatched: { name: string; qty: number; unit: string; note: string }[];
  flags: string[];
  needsTranscript: boolean;
  audio: WalkAudioStatus;
  note: string;
};
export type WalkAudioStatus = {
  configured: boolean;
  model: string | null;
  label: string;
};

type BookItem = {
  id: string;
  kind: string;
  category: string;
  name: string;
  description: string | null;
  unit: string;
  unit_price: number;
  options_json: string;
};

const WORD_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  a: 1, an: 1,
};

const SYNONYMS: { re: RegExp; keys: string[] }[] = [
  { re: /moisture|vapor\s*barrier|vapour\s*barrier|moisture\s*barrier/i, keys: ["moisture", "vapor", "vapour"] },
  { re: /stem\s*walls?/i, keys: ["stem"] },
  { re: /pit(?:ting)?|spall/i, keys: ["crack", "spall", "pit"] },
  { re: /flake|chip/i, keys: ["flake", "garage", "broadcast"] },
  { re: /cove/i, keys: ["cove"] },
  { re: /stair|steps?\b/i, keys: ["stair"] },
  { re: /grind|prep/i, keys: ["grind", "prep"] },
];

export function walkAndTalkKey(): string {
  return process.env.OPENAI_API_KEY?.trim() || process.env.AI_API_KEY?.trim() || "";
}

export function walkAndTalkAudioModel(): string {
  return process.env.OPENAI_TRANSCRIBE_MODEL?.trim() || process.env.AI_AUDIO_MODEL?.trim() || "gpt-4o-mini-transcribe";
}

export function walkAndTalkChatModel(): string {
  return process.env.OPENAI_MODEL?.trim() || process.env.AI_MODEL?.trim() || "gpt-4o-mini";
}

export function walkAndTalkBaseUrl(): string {
  return (process.env.OPENAI_BASE_URL?.trim() || process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
}

export function walkAndTalkAudioStatus(): WalkAudioStatus {
  const key = walkAndTalkKey();
  if (!key) {
    return { configured: false, model: null, label: "Audio transcription is off. Paste or dictate the walkthrough, or set OPENAI_API_KEY." };
  }
  const model = walkAndTalkAudioModel();
  return { configured: true, model, label: `Audio transcription is available (${model}). Record on site, or paste a transcript.` };
}

export function assertCanWalkAndTalk(deps: AppDeps, user: SessionUser) {
  if (!canDispatch(user.role)) throw new ApiError(403, "FORBIDDEN", "Only the office can build a Walk & Talk estimate.");
  const row = one<{ permissions_json: string | null }>(deps.db, `SELECT permissions_json FROM users WHERE id = ?`, user.id);
  const perms = permissionsFor(user.role, row?.permissions_json ?? null);
  if (!perms.add_edit_jobs) throw new ApiError(403, "FORBIDDEN", "Your account can't create estimates.");
  if (!perms.see_prices) throw new ApiError(403, "FORBIDDEN", "Prices are turned off for your account.");
}

function companyBook(db: DB, companyId: string): BookItem[] {
  ensurePriceBook(db, companyId);
  return many<BookItem>(
    db,
    `SELECT id, kind, category, name, description, unit, unit_price, options_json FROM price_book_items WHERE company_id = ? AND archived = 0 ORDER BY kind DESC, position`,
    companyId,
  );
}

function itemOptions(item: BookItem): string[] {
  try {
    const parsed = JSON.parse(item.options_json || "[]");
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function isArea(item: { unit: string }) {
  return /sq/.test(item.unit.toLowerCase());
}

function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[_/]+/g, " ").split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
}

function numberFrom(raw: string | undefined): number | null {
  if (!raw) return null;
  const word = WORD_NUM[raw.toLowerCase()];
  if (word) return word;
  const n = Number(raw.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function parseWalkSqft(text: string): number | null {
  const q = text.toLowerCase();
  const direct = q.match(/(\d[\d,]*(?:\.\d+)?)\s*(?:sq\.?\s*ft|sqft|sq\s*feet|square\s*f(?:ee|oo)t|sf\b)/);
  if (direct) return Number(direct[1].replace(/,/g, ""));
  const dims = q.match(/(\d{1,3})\s*(?:'|ft|feet)?\s*(?:x|by|×)\s*(\d{1,3})\s*(?:'|ft|feet)?/);
  if (dims) return Number(dims[1]) * Number(dims[2]);
  return null;
}

function carCountSqft(text: string): number | null {
  const car = text.toLowerCase().match(/\b(1|2|3|4|one|two|three|four)[\s-]*car\b/);
  if (!car) return null;
  const n = numberFrom(car[1]) ?? 2;
  return [0, 280, 480, 720, 960][n] ?? null;
}

function counted(text: string, noun: RegExp): number | null {
  const match = text.toLowerCase().match(new RegExp(`\\b(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:${noun.source})`));
  return match ? numberFrom(match[1]) : null;
}

function surfaceFrom(text: string): string | null {
  const q = text.toLowerCase();
  if (/two[\s-]*car|2[\s-]*car/.test(q) && /garage/.test(q)) return "Two-car garage";
  if (/three[\s-]*car|3[\s-]*car/.test(q) && /garage/.test(q)) return "Three-car garage";
  if (/one[\s-]*car|1[\s-]*car|single[\s-]*car/.test(q) && /garage/.test(q)) return "One-car garage";
  if (/garage/.test(q)) return "Garage";
  if (/patio/.test(q)) return "Patio";
  if (/pool\s*deck/.test(q)) return "Pool deck";
  if (/driveway/.test(q)) return "Driveway";
  if (/basement/.test(q)) return "Basement";
  return null;
}

function flakeColorFrom(text: string, book: BookItem[]): string | null {
  const colors = new Set<string>([...ARMORCOAT_FLAKE_COLORS]);
  for (const item of book) for (const option of itemOptions(item)) colors.add(option);
  const lower = text.toLowerCase();
  const ranked = [...colors].sort((a, b) => b.length - a.length);
  for (const color of ranked) {
    if (lower.includes(color.toLowerCase())) return color;
  }
  const named = text.match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+flake\b/) || text.match(/\bflake(?:\s+color)?\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/);
  if (named?.[1] && !/^(the|a|an|full|with|and|add)$/i.test(named[1])) {
    const hit = ranked.find((color) => color.toLowerCase() === named[1].toLowerCase());
    return hit ?? formatOtherFlake(named[1]);
  }
  const loose = text.match(/\b([A-Za-z][A-Za-z]+)\s+flake\b/i);
  if (loose?.[1] && !/^(the|a|an|full|with|and|add|garage|patio|floor)$/i.test(loose[1])) {
    const hit = ranked.find((color) => color.toLowerCase() === loose[1].toLowerCase());
    return hit ?? formatOtherFlake(loose[1][0].toUpperCase() + loose[1].slice(1));
  }
  return null;
}

function scoreItem(item: BookItem, text: string): number {
  const hay = `${item.name} ${item.category} ${item.description ?? ""}`.toLowerCase();
  const said = text.toLowerCase();
  let score = 0;
  for (const word of tokens(item.name)) if (said.includes(word)) score += 2;
  for (const word of tokens(item.category.replace(/_/g, " "))) if (said.includes(word)) score += 1;
  for (const syn of SYNONYMS) {
    if (syn.re.test(said) && syn.keys.some((key) => hay.includes(key))) score += 3;
  }
  if (/garage/.test(said) && /garage/.test(hay)) score += 2;
  if (/patio/.test(said) && /patio/.test(hay)) score += 2;
  if (/pool/.test(said) && /pool/.test(hay)) score += 2;
  return score;
}

function qtyFor(item: BookItem, text: string, sqFt: number | null): number {
  const unit = item.unit.toLowerCase();
  if (isArea(item)) return sqFt && sqFt > 0 ? sqFt : 1;
  if (/linear/.test(unit)) {
    const lf = text.toLowerCase().match(/(\d+(?:\.\d+)?)\s*(?:lf|lin(?:ear)?\.?\s*f(?:ee)?t)/);
    return lf ? Number(lf[1]) : 1;
  }
  if (/stem/.test(`${item.name} ${item.category}`.toLowerCase())) return counted(text, /stem\s*walls?/) ?? 1;
  if (/crack|spall|pit/.test(`${item.name} ${item.category}`.toLowerCase())) return counted(text, /(?:cracks?|spalls?|pits?)/) ?? 1;
  if (/stair/.test(item.name.toLowerCase())) return counted(text, /(?:stairs?|steps?|treads?)/) ?? 1;
  return 1;
}

function lineFrom(item: BookItem, qty: number, why: string, confidence: WalkConfidence, color: string | null, notes: string | null): WalkLine {
  const unitPrice = Number(item.unit_price) || 0;
  return {
    itemId: item.id,
    name: item.name,
    qty: round2(qty),
    unit: item.unit,
    unitPrice,
    total: round2(qty * unitPrice),
    kind: item.kind === "material" ? "material" : "service",
    color,
    notes,
    confidence,
    matched: true,
    why,
  };
}

function customLine(name: string, qty: number, unit: string, why: string, notes: string | null): WalkLine {
  return {
    itemId: null,
    name,
    qty: round2(qty),
    unit,
    unitPrice: 0,
    total: 0,
    kind: "service",
    color: null,
    notes,
    confidence: "low",
    matched: false,
    why,
  };
}

function optionTotals(lines: WalkLine[]): { subtotal: number; total: number } {
  const subtotal = round2(lines.reduce((sum, line) => sum + line.total, 0));
  return { subtotal, total: subtotal };
}

const GOOD_BETTER_BEST = /good[\s,/&-]*(?:and\s*)?better[\s,/&-]*(?:and\s*)?best|three options|3 options|good\/better/i;

export function parseWalkTranscript(db: DB, companyId: string, transcript: string): Omit<WalkProposal, "source" | "transcribed" | "needsTranscript" | "audio" | "note"> {
  const text = transcript.trim().slice(0, MAX_TRANSCRIPT);
  const book = companyBook(db, companyId);
  const flags: string[] = [];
  const fromText = parseWalkSqft(text);
  const carGuess = fromText ? null : carCountSqft(text);
  const sqFt = fromText ?? carGuess;
  if (!fromText && carGuess) flags.push(`Square footage was estimated from the car count (${carGuess} sq ft). Measure the floor to confirm.`);
  if (!sqFt) flags.push("No square footage was heard. Add the size before you send the estimate.");

  const surface = surfaceFrom(text);
  const flakeColor = flakeColorFrom(text, book);
  const coatingNotes = [
    surface,
    sqFt ? `${sqFt} sq ft` : null,
    /apron/i.test(text) ? "Apron noted on the walkthrough." : null,
    /pit/i.test(text) ? "Minor pitting noted." : null,
  ].filter(Boolean).join(". ");

  const ranked = book
    .map((item) => ({ item, score: scoreItem(item, text) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));

  const lines: WalkLine[] = [];
  const used = new Set<string>();
  const usedCategories = new Set<string>();

  const areaHits = ranked.filter((entry) => entry.item.kind === "service" && isArea(entry.item) && !/moisture|vapor|grind|prep|topcoat/.test(`${entry.item.name} ${entry.item.category}`.toLowerCase()));
  let main: BookItem | undefined = areaHits[0]?.item;
  if (!main && (sqFt || /garage|flake|coat|floor/.test(text.toLowerCase()))) {
    main = book.find((item) => item.kind === "service" && isArea(item) && /garage|flake/.test(`${item.name} ${item.category}`.toLowerCase()))
      ?? book.find((item) => item.kind === "service" && isArea(item));
  }
  if (main && sqFt) {
    const score = scoreItem(main, text);
    const confidence: WalkConfidence = score >= 4 ? "high" : score >= 2 ? "medium" : "low";
    lines.push(lineFrom(main, sqFt, confidence === "low" ? `Closest area coating in this company's price book for ${sqFt} sq ft.` : `Matched "${main.name}" from this company's price book at ${sqFt} sq ft.`, confidence, flakeColor, coatingNotes || null));
    used.add(main.id);
    usedCategories.add(main.category);
  } else if (main && !sqFt) {
    flags.push(`Heard a coating match for "${main.name}", but no square footage, so it was not priced yet.`);
  }

  for (const entry of ranked) {
    const item = entry.item;
    if (used.has(item.id)) continue;
    if (item.kind === "material" && !text.toLowerCase().includes(item.name.toLowerCase())) continue;
    if (isArea(item) && item.kind === "service" && main && item.id !== main.id && !/moisture|vapor|grind|prep/.test(`${item.name} ${item.category}`.toLowerCase())) continue;
    if (usedCategories.has(item.category) && item.category !== "other") continue;
    if (entry.score < 3 && !text.toLowerCase().includes(item.name.toLowerCase())) continue;
    const qty = qtyFor(item, text, sqFt);
    if (!(qty > 0)) continue;
    const confidence: WalkConfidence = entry.score >= 5 ? "high" : entry.score >= 3 ? "medium" : "low";
    lines.push(lineFrom(item, qty, `Mentioned on the walkthrough. Price book: ${item.name} at $${Number(item.unit_price).toFixed(2)} per ${item.unit}.`, confidence, null, null));
    used.add(item.id);
    usedCategories.add(item.category);
  }

  const unmatched: WalkProposal["unmatched"] = [];
  const mentioned: { re: RegExp; name: string; qty: number; unit: string }[] = [
    { re: /stem\s*walls?/i, name: "Stem wall coating", qty: counted(text, /stem\s*walls?/) ?? 1, unit: "each" },
    { re: /moisture|vapor\s*barrier/i, name: "Moisture barrier", qty: sqFt ?? 1, unit: sqFt ? "sq ft" : "each" },
    { re: /pit(?:ting)?|spall/i, name: "Pitting / spall repair", qty: 1, unit: "each" },
    { re: /\bcove\b/i, name: "Cove base", qty: 1, unit: "linear ft" },
  ];
  const covered = lines.map((line) => `${line.name} ${line.why}`).join(" | ").toLowerCase();
  for (const topic of mentioned) {
    if (!topic.re.test(text)) continue;
    if (topic.re.test(covered) || lines.some((line) => topic.re.test(line.name))) continue;
    unmatched.push({ name: topic.name, qty: topic.qty, unit: topic.unit, note: `Heard "${topic.name}" but this company's price book has no match. Add a price if you want it on the estimate.` });
    lines.push(customLine(topic.name, topic.qty, topic.unit, "Not in this company's price book. Set a price or remove the line before you populate.", topic.name));
    flags.push(`"${topic.name}" is not in this company's price book, so it was added as a custom line at $0 for you to price.`);
  }

  if (flakeColor) flags.push(`Flake color heard: ${flakeColor.replace(/^Other \(special flake\):\s*/i, "")}.`);
  if (lines.some((line) => line.confidence === "low")) flags.unshift("Some matches are low confidence. Check them before you populate.");

  const notes = [
    "Walk & Talk notes:",
    text,
    surface ? `Surface: ${surface}` : null,
    sqFt ? `Size: ${sqFt} sq ft` : null,
    flakeColor ? `Flake: ${flakeColor}` : null,
  ].filter(Boolean).join("\n");

  const options: WalkOption[] = [];
  const mainLine = lines.find((line) => line.matched && isArea({ unit: line.unit }) && line.itemId === main?.id);
  if (GOOD_BETTER_BEST.test(text) && mainLine) {
    const tiers = book.filter((item) => item.kind === "service" && isArea(item) && item.unit_price > 0 && !/moisture|vapor|grind|prep|topcoat/.test(`${item.name} ${item.category}`.toLowerCase()))
      .sort((a, b) => a.unit_price - b.unit_price || a.name.localeCompare(b.name));
    const at = Math.max(0, tiers.findIndex((item) => item.id === mainLine.itemId));
    const start = Math.min(at, Math.max(0, tiers.length - 3));
    const chosen = tiers.slice(start, start + 3);
    const names = ["Good", "Better", "Best"];
    if (chosen.length < 3) flags.push(`This price book has ${chosen.length} area coating${chosen.length === 1 ? "" : "s"}, so there ${chosen.length === 1 ? "is one option" : `are ${chosen.length} options`} instead of three.`);
    chosen.forEach((tier, index) => {
      const tierLines = lines.map((line) => (line.itemId === mainLine.itemId
        ? lineFrom(tier, mainLine.qty, `${names[index]} tier: "${tier.name}" at $${Number(tier.unit_price).toFixed(2)} per ${tier.unit} from this company's price book.`, tier.id === mainLine.itemId ? mainLine.confidence : "medium", flakeColor, coatingNotes || null)
        : line));
      options.push({ name: names[index] ?? `Option #${index + 1}`, lines: tierLines, ...optionTotals(tierLines) });
    });
  }
  if (!options.length) options.push({ name: "Option #1", lines, ...optionTotals(lines) });

  const flakeLabel = flakeColor ? flakeColor.replace(/^Other \(special flake\):\s*/i, "") : null;
  const jobDescription = [surface, sqFt ? `${sqFt} sq ft` : null, flakeLabel ? `${flakeLabel} flake` : null].filter(Boolean).join(", ") || text.slice(0, 160);

  return {
    transcript: text,
    usedModel: false,
    parser: "rules",
    jobDescription,
    surface,
    sqFt,
    flakeColor,
    notes,
    options,
    unmatched,
    flags,
  };
}

async function transcribeAudio(bytes: Buffer, contentType: string): Promise<string | null> {
  const key = walkAndTalkKey();
  if (!key) return null;
  if (bytes.length === 0 || bytes.length > AUDIO_BYTE_LIMIT) return null;
  const mime = contentType.split(";")[0].trim() || "audio/webm";
  const filename = mime.includes("mp4") || mime.includes("m4a") ? "walk.m4a" : mime.includes("mpeg") ? "walk.mp3" : mime.includes("wav") ? "walk.wav" : "walk.webm";
  const tryModel = async (model: string) => {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), filename);
    form.append("model", model);
    const response = await fetch(`${walkAndTalkBaseUrl()}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { text?: string };
    return data.text?.trim() || null;
  };
  try {
    const primary = walkAndTalkAudioModel();
    return (await tryModel(primary)) ?? (primary === "whisper-1" ? null : await tryModel("whisper-1"));
  } catch {
    return null;
  }
}

async function modelParse(db: DB, companyId: string, transcript: string): Promise<ReturnType<typeof parseWalkTranscript> | null> {
  const key = walkAndTalkKey();
  if (!key) return null;
  const book = companyBook(db, companyId);
  const list = book.map((item) => `${item.id} | ${item.kind} | ${item.category} | ${item.name} | per ${item.unit} | $${Number(item.unit_price).toFixed(2)}`).join("\n");
  try {
    const response = await fetch(`${walkAndTalkBaseUrl()}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: walkAndTalkChatModel(),
        temperature: 0,
        max_tokens: 700,
        messages: [
          {
            role: "system",
            content: "You extract a floor-coating walkthrough into JSON for SPL Field. Use ONLY item ids from the price book list. Never invent prices. Reply with JSON only: {\"sqFt\":number|null,\"surface\":string|null,\"flakeColor\":string|null,\"notes\":string,\"lines\":[{\"itemId\":string|null,\"name\":string,\"qty\":number,\"unmatched\":boolean}],\"goodBetterBest\":boolean}. Unmatched requests get itemId null and unmatched true.",
          },
          { role: "user", content: `Price book:\n${list}\n\nTranscript:\n${transcript}` },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = data.choices?.[0]?.message?.content?.trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw.replace(/^```(?:json)?|```$/g, "").trim()) as {
      sqFt?: number | null;
      surface?: string | null;
      flakeColor?: string | null;
      notes?: string;
      goodBetterBest?: boolean;
      lines?: { itemId?: string | null; name?: string; qty?: number; unmatched?: boolean }[];
    };
    const fallback = parseWalkTranscript(db, companyId, transcript);
    const byId = new Map(book.map((item) => [item.id, item]));
    const flakeColor = typeof parsed.flakeColor === "string" && parsed.flakeColor.trim() ? parsed.flakeColor.trim() : fallback.flakeColor;
    const sqFt = Number(parsed.sqFt) > 0 ? Number(parsed.sqFt) : fallback.sqFt;
    const lines: WalkLine[] = [];
    for (const row of parsed.lines ?? []) {
      const qty = Number(row.qty);
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const item = row.itemId ? byId.get(String(row.itemId)) : undefined;
      if (item) {
        lines.push(lineFrom(item, qty, `Picked from this company's price book for the walkthrough.`, "high", isArea(item) ? flakeColor : null, null));
      } else if (row.name) {
        lines.push(customLine(String(row.name).slice(0, 80), qty, "each", "Not in this company's price book. Set a price or remove the line.", null));
      }
    }
    if (!lines.length) return { ...fallback, usedModel: true, parser: "model" };
    const unmatched = lines.filter((line) => !line.matched).map((line) => ({ name: line.name, qty: line.qty, unit: line.unit, note: "Custom line. This company's price book had no match." }));
    const notes = [
      "Walk & Talk notes:",
      transcript,
      parsed.surface ? `Surface: ${parsed.surface}` : fallback.surface ? `Surface: ${fallback.surface}` : null,
      sqFt ? `Size: ${sqFt} sq ft` : null,
      flakeColor ? `Flake: ${flakeColor}` : null,
      parsed.notes ? String(parsed.notes).slice(0, 500) : null,
    ].filter(Boolean).join("\n");
    let options: WalkOption[] = [{ name: "Option #1", lines, ...optionTotals(lines) }];
    if (parsed.goodBetterBest || GOOD_BETTER_BEST.test(transcript)) {
      const rebuilt = parseWalkTranscript(db, companyId, `${transcript} good better best`);
      if (rebuilt.options.length > 1) options = rebuilt.options.map((option) => ({ ...option, lines: option.lines.map((line) => ({ ...line, color: line.color ?? flakeColor })) }));
    }
    return {
      transcript,
      usedModel: true,
      parser: "model",
      jobDescription: [parsed.surface || fallback.surface, sqFt ? `${sqFt} sq ft` : null, flakeColor ? `${flakeColor} flake` : null].filter(Boolean).join(", ") || fallback.jobDescription,
      surface: (typeof parsed.surface === "string" && parsed.surface.trim()) || fallback.surface,
      sqFt,
      flakeColor,
      notes,
      options,
      unmatched,
      flags: unmatched.length ? ["Some items were not in this company's price book. They are custom lines at $0 until you price them."] : [],
    };
  } catch {
    return null;
  }
}

function decodeAudio(input: Record<string, unknown>): { bytes: Buffer; contentType: string } | null {
  const raw = typeof input.audioBase64 === "string" ? input.audioBase64 : typeof input.audio === "string" ? input.audio : "";
  if (!raw.trim()) return null;
  const cleaned = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
  const bytes = Buffer.from(cleaned, "base64");
  if (!bytes.length) throw new ApiError(400, "EMPTY_AUDIO", "The audio upload was empty.");
  if (bytes.length > AUDIO_BYTE_LIMIT) throw new ApiError(400, "AUDIO_TOO_LARGE", "That recording is too large. Keep it under 24 MB.");
  return { bytes, contentType: String(input.contentType ?? input.mimeType ?? "audio/webm") };
}

export async function parseWalkAndTalk(deps: AppDeps, user: SessionUser, input: Record<string, unknown>): Promise<WalkProposal> {
  assertCanWalkAndTalk(deps, user);
  const audioStatus = walkAndTalkAudioStatus();
  let transcript = String(input.transcript ?? input.text ?? "").trim().slice(0, MAX_TRANSCRIPT);
  let source: WalkProposal["source"] = transcript ? (input.pasted === true ? "paste" : "transcript") : "audio";
  let transcribed = false;
  const audio = decodeAudio(input);
  if (!transcript && audio) {
    if (!audioStatus.configured) {
      return {
        transcript: "",
        source: "audio",
        transcribed: false,
        usedModel: false,
        parser: "rules",
        jobDescription: "",
        surface: null,
        sqFt: null,
        flakeColor: null,
        notes: "",
        options: [],
        unmatched: [],
        flags: ["Audio transcription needs OPENAI_API_KEY. Paste the walkthrough instead."],
        needsTranscript: true,
        audio: audioStatus,
        note: "Paste or dictate the walkthrough. Nothing was saved.",
      };
    }
    const heard = await transcribeAudio(audio.bytes, audio.contentType);
    if (!heard) throw new ApiError(502, "TRANSCRIBE_FAILED", "The recording could not be transcribed. Paste the walkthrough instead.");
    transcript = heard.slice(0, MAX_TRANSCRIPT);
    transcribed = true;
    source = "audio";
  }
  if (!transcript) throw new ApiError(400, "EMPTY", "Record the walkthrough, or paste what was said.");
  if (typeof input.estimateId === "string" && input.estimateId) {
    if (!one(deps.db, `SELECT id FROM estimates WHERE id = ? AND company_id = ?`, input.estimateId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
  }
  if (typeof input.leadId === "string" && input.leadId) {
    if (!one(deps.db, `SELECT id FROM leads WHERE id = ? AND company_id = ?`, input.leadId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  }
  if (typeof input.jobId === "string" && input.jobId) {
    if (!one(deps.db, `SELECT id FROM jobs WHERE id = ? AND company_id = ?`, input.jobId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Job not found.");
  }

  const fromModel = await modelParse(deps.db, user.companyId, transcript);
  const parsed = fromModel ?? parseWalkTranscript(deps.db, user.companyId, transcript);
  return {
    ...parsed,
    source,
    transcribed,
    needsTranscript: false,
    audio: audioStatus,
    note: "Review the lines, then populate the estimate. Nothing is sent to the customer.",
  };
}

function sanitizeApplyLines(db: DB, companyId: string, raw: unknown): WalkLine[] {
  const rows = Array.isArray(raw) ? raw as Record<string, unknown>[] : [];
  if (!rows.length || rows.length > 40) throw new ApiError(400, "BAD_LINES", "Populate needs 1 to 40 lines.");
  const book = new Map(companyBook(db, companyId).map((item) => [item.id, item]));
  return rows.map((row) => {
    const qty = Number(row.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 100_000) throw new ApiError(400, "BAD_QTY", "Quantities must be above 0.");
    const itemId = typeof row.itemId === "string" && row.itemId ? row.itemId : null;
    if (itemId) {
      const item = book.get(itemId);
      if (!item) throw new ApiError(400, "NOT_IN_PRICE_BOOK", "Matched lines have to come from this company's price book.");
      return lineFrom(item, qty, "Reviewed Walk & Talk line.", "high", typeof row.color === "string" ? row.color.slice(0, 100) : null, typeof row.notes === "string" ? row.notes.slice(0, 400) : null);
    }
    const name = String(row.name ?? "").trim().slice(0, 80);
    if (!name) throw new ApiError(400, "BAD_LINE", "Custom lines need a name.");
    const unitPrice = Number(row.unitPrice);
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 1_000_000) throw new ApiError(400, "BAD_PRICE", "Custom line prices must be 0 or more.");
    return {
      itemId: null,
      name,
      qty: round2(qty),
      unit: String(row.unit ?? "each").slice(0, 40) || "each",
      unitPrice: round2(unitPrice),
      total: round2(qty * unitPrice),
      kind: row.kind === "material" ? "material" : "service",
      color: typeof row.color === "string" ? row.color.slice(0, 100) : null,
      notes: typeof row.notes === "string" ? row.notes.slice(0, 400) : null,
      confidence: "low",
      matched: false,
      why: "Custom line added from the walkthrough.",
    };
  });
}

function estimateLinesPayload(lines: WalkLine[]) {
  return lines.map((line) => ({
    itemId: line.itemId,
    name: line.name,
    qty: line.qty,
    unitPrice: line.unitPrice,
    unit: line.unit,
    kind: line.kind,
    color: line.color,
    notes: line.notes,
    description: line.why,
  }));
}

async function resolveEstimateId(deps: AppDeps, user: SessionUser, input: Record<string, unknown>): Promise<string> {
  if (typeof input.estimateId === "string" && input.estimateId) {
    if (!one(deps.db, `SELECT id FROM estimates WHERE id = ? AND company_id = ?`, input.estimateId, user.companyId)) throw new ApiError(404, "NOT_FOUND", "Estimate not found.");
    return input.estimateId;
  }
  if (typeof input.leadId === "string" && input.leadId) {
    const converted = await convertLead(deps, user, input.leadId, "estimate") as { estimateId?: string };
    if (!converted.estimateId) throw new ApiError(500, "CONVERT_FAILED", "The lead could not be turned into an estimate.");
    return converted.estimateId;
  }
  if (typeof input.jobId === "string" && input.jobId) {
    const job = one<{ customer_id: string; title: string }>(deps.db, `SELECT customer_id, title FROM jobs WHERE id = ? AND company_id = ?`, input.jobId, user.companyId);
    if (!job) throw new ApiError(404, "NOT_FOUND", "Job not found.");
    const customer = one<{ first_name: string; last_name: string }>(deps.db, `SELECT first_name, last_name FROM customers WHERE id = ? AND company_id = ?`, job.customer_id, user.companyId);
    if (!customer) throw new ApiError(404, "NOT_FOUND", "Customer not found.");
    const created = createEstimate(deps, user, { customerId: job.customer_id, firstName: customer.first_name, lastName: customer.last_name, summary: job.title, leadSource: "Walk & Talk" }) as { id: string };
    return created.id;
  }
  const customerId = typeof input.customerId === "string" && input.customerId ? input.customerId : null;
  const created = createEstimate(deps, user, {
    ...(customerId ? { customerId } : {}),
    firstName: input.firstName ?? "Customer",
    lastName: input.lastName,
    phone: input.phone,
    email: input.email,
    address1: input.address1,
    city: input.city,
    state: input.state,
    postalCode: input.postalCode,
    summary: typeof input.jobDescription === "string" ? input.jobDescription.slice(0, 200) : undefined,
    leadSource: "Walk & Talk",
  }) as { id: string };
  return created.id;
}

export async function applyWalkAndTalk(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  assertCanWalkAndTalk(deps, user);
  assertPermission(user, deps.db, "add_edit_jobs");
  const optionsIn = Array.isArray(input.options) ? input.options as { name?: unknown; lines?: unknown }[] : [];
  const fallbackLines = input.lines;
  const options = (optionsIn.length ? optionsIn : [{ name: "Option #1", lines: fallbackLines }]).slice(0, 3).map((option, index) => ({
    name: String(option.name ?? "").trim().slice(0, 80) || `Option #${index + 1}`,
    lines: sanitizeApplyLines(deps.db, user.companyId, option.lines),
  }));
  const estimateId = await resolveEstimateId(deps, user, input);
  let estimate = getEstimate(deps.db, user, estimateId) as { id: string; privateNotes: string | null; summary: string | null; options: { id: string; lines: unknown[] }[] };
  const notes = String(input.notes ?? "").trim().slice(0, 4000);
  const summary = String(input.jobDescription ?? input.summary ?? "").trim().slice(0, 200);
  const existingNotes = estimate.privateNotes?.trim() ?? "";
  updateEstimate(deps.db, user, estimateId, {
    ...(summary ? { summary } : {}),
    privateNotes: [existingNotes, notes].filter(Boolean).join("\n\n").slice(0, 4000),
  });
  estimate = getEstimate(deps.db, user, estimateId) as typeof estimate;
  for (let index = 0; index < options.length; index += 1) {
    if (index >= estimate.options.length) {
      updateEstimate(deps.db, user, estimateId, { addOption: true });
      estimate = getEstimate(deps.db, user, estimateId) as typeof estimate;
    }
    const option = estimate.options[index];
    updateEstimate(deps.db, user, estimateId, {
      optionId: option.id,
      lines: estimateLinesPayload(options[index].lines),
      renameOption: { id: option.id, name: options[index].name },
    });
  }
  return {
    estimate: getEstimate(deps.db, user, estimateId),
    message: "Walk & Talk lines and notes are on the estimate. Nothing was sent to the customer.",
  };
}

export async function readWalkAndTalkAudio(c: { req: { parseBody: () => Promise<Record<string, unknown>> } }): Promise<Record<string, unknown>> {
  const body = await c.req.parseBody();
  const file = body.audio ?? body.file;
  if (!file || typeof file === "string") throw new ApiError(400, "EMPTY_AUDIO", "Attach an audio file from the phone or browser.");
  const blob = file as File;
  const bytes = Buffer.from(await blob.arrayBuffer());
  if (!bytes.length) throw new ApiError(400, "EMPTY_AUDIO", "The audio upload was empty.");
  if (bytes.length > AUDIO_BYTE_LIMIT) throw new ApiError(400, "AUDIO_TOO_LARGE", "That recording is too large. Keep it under 24 MB.");
  return {
    audioBase64: bytes.toString("base64"),
    contentType: blob.type || "audio/webm",
    transcript: typeof body.transcript === "string" ? body.transcript : undefined,
    estimateId: typeof body.estimateId === "string" ? body.estimateId : undefined,
    leadId: typeof body.leadId === "string" ? body.leadId : undefined,
    jobId: typeof body.jobId === "string" ? body.jobId : undefined,
  };
}
