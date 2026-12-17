import {
  fieldValueKind,
  groundedFieldValue,
  isListingRoom,
  LISTING_ROOMS,
  roomFromFilename,
  sortListingPhotos,
  type FieldSpec,
  type ListingRoom,
} from "@serviceprolink/shared";
import { chatRequestBody, getAiProvider } from "../services/ai/provider";
import type { AppDeps, SessionUser } from "../services/types";
import { completeForCompany, dealstewardDemoLive, dealstewardTokenBudget, demoAiLocked, textModelConfigured, type AiLabelMode } from "./modelGate";

type PhotoIn = { filename: string; contentType: string; dataBase64: string; index: number };

export type TaggedPhoto = { index: number; filename: string; room: ListingRoom; tags: string[]; caption: string };

function liveModelConfigured(companyId?: string): boolean {
  if (companyId && demoAiLocked(companyId)) return false;
  if (!companyId && process.env.DEMO_MODE === "1" && !dealstewardDemoLive()) return false;
  return textModelConfigured();
}

/**
 * Asks the configured OpenAI-compatible model to map intake text onto the template's own field names.
 * A proposed value is kept only when it already appears in the intake, so the model cannot invent a term.
 */
export async function extractFieldsWithModel(fields: FieldSpec[], corpus: string): Promise<Record<string, string>> {
  const provider = getAiProvider();
  if (!provider.live || fields.length === 0 || !corpus.trim()) return {};
  const names = fields.map((field) => field.name);
  const raw = await provider.complete({
    system: [
      "You extract real-estate contract fields from intake notes a Florida realtor typed.",
      "Reply with a JSON object whose keys are only the supplied field names.",
      "Copy values from the notes. If a value is not in the notes, omit the key.",
      "Do not invent names, prices, dates, or contract terms. Do not add legal language.",
    ].join(" "),
    user: `Field names: ${JSON.stringify(names)}\n\nNotes:\n${corpus.slice(0, 12_000)}`,
    maxTokens: dealstewardTokenBudget(800),
  });
  if (!raw) return {};
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const allowed = new Map(fields.map((field) => [field.name, field]));
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!allowed.has(key) || typeof value !== "string" || !value.trim()) continue;
    if (!groundedFieldValue(value, corpus, fieldValueKind(key))) continue;
    kept[key] = value.trim();
  }
  return kept;
}

export function tagPhotosFromNames(photos: { filename: string; index: number }[]): TaggedPhoto[] {
  const tagged = photos.map((photo) => {
    const room = roomFromFilename(photo.filename);
    return {
      index: photo.index,
      filename: photo.filename,
      room,
      tags: room === "Other" ? [] : [room.toLowerCase()],
      caption: room === "Other" ? "Photo — agent to assign a room." : `${room} photo.`,
    };
  });
  return sortListingPhotos(tagged);
}

/**
 * Vision pass through the same OpenAI-compatible provider used for Fortress (AI_PROVIDER, AI_API_KEY, AI_MODEL, AI_BASE_URL).
 * Falls back to filename rooms when no model is configured or the call fails. Never throws.
 */
export async function tagPhotosWithVision(photos: PhotoIn[], companyId?: string): Promise<TaggedPhoto[]> {
  const fallback = tagPhotosFromNames(photos);
  if (!liveModelConfigured(companyId) || photos.length === 0) return fallback;
  try {
    const model = process.env.AI_MODEL!.trim();
    const key = process.env.AI_API_KEY!.trim();
    const base = (process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
    const content: unknown[] = [
      {
        type: "text",
        text: `Sort these listing photos. Reply with JSON {"photos":[{"index":0,"room":"Kitchen","tags":["kitchen"],"caption":"..."}]}. Room must be one of: ${LISTING_ROOMS.join(", ")}. Caption only what is plainly a room type. Do not invent renovations, materials, or measurements. Indexes: ${photos.map((photo) => `${photo.index}:${photo.filename}`).join(", ")}`,
      },
      ...photos.slice(0, 8).map((photo) => ({
        type: "image_url",
        image_url: { url: `data:${photo.contentType};base64,${photo.dataBase64}` },
      })),
    ];
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(chatRequestBody(model, [
        { role: "system", content: "You tag real-estate photos. JSON only. Do not invent property features." },
        { role: "user", content },
      ], undefined, dealstewardTokenBudget(900))),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return fallback;
    const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content ?? "";
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return fallback;
    const parsed = JSON.parse(text.slice(start, end + 1)) as { photos?: { index?: number; room?: string; tags?: string[]; caption?: string }[] };
    if (!Array.isArray(parsed.photos)) return fallback;
    const byIndex = new Map(fallback.map((photo) => [photo.index, photo]));
    for (const item of parsed.photos) {
      if (typeof item.index !== "number" || !byIndex.has(item.index)) continue;
      const current = byIndex.get(item.index)!;
      const room = item.room && isListingRoom(item.room) ? item.room : current.room;
      const tags = Array.isArray(item.tags) ? item.tags.filter((tag) => typeof tag === "string").slice(0, 6).map((tag) => tag.slice(0, 40)) : current.tags;
      const caption = typeof item.caption === "string" && item.caption.trim() ? item.caption.trim().slice(0, 180) : current.caption;
      byIndex.set(item.index, { ...current, room, tags, caption });
    }
    return sortListingPhotos([...byIndex.values()]);
  } catch {
    return fallback;
  }
}

export async function phraseListingCopy(input: { tone: string; rules: string; draft: string; companyId?: string }): Promise<string> {
  const detailed = await phraseListingCopyDetailed({ ...input });
  return detailed.text;
}

export async function phraseListingCopyDetailed(input: { tone: string; rules: string; draft: string; companyId?: string; deps?: AppDeps; user?: SessionUser }): Promise<{ text: string; mode: AiLabelMode }> {
  if (input.companyId && demoAiLocked(input.companyId)) return { text: input.draft, mode: "demo" };
  if (!textModelConfigured()) return { text: input.draft, mode: "unconfigured" };
  if (input.deps && input.user) {
    const model = await completeForCompany(input.deps, input.user, {
      system: `You reword MLS remarks for a Florida brokerage. Tone: ${input.tone || "clear and specific"}. Keep every fact in the draft. Do not add rooms, renovations, prices, or claims that are not in the draft. ${input.rules.slice(0, 2000)}`,
      user: input.draft,
      maxTokens: 500,
    });
    return { text: model.text?.trim() || input.draft, mode: model.mode };
  }
  const provider = getAiProvider();
  if (!provider.live) return { text: input.draft, mode: "unconfigured" };
  const phrased = await provider.complete({
    system: `You reword MLS remarks for a Florida brokerage. Tone: ${input.tone || "clear and specific"}. Keep every fact in the draft. Do not add rooms, renovations, prices, or claims that are not in the draft. ${input.rules.slice(0, 2000)}`,
    user: input.draft,
    maxTokens: dealstewardTokenBudget(500),
  });
  return { text: phrased?.trim() || input.draft, mode: phrased ? "model" : "failed" };
}
