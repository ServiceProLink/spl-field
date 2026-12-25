/**
 * Public white-label floor visualizer.
 * Unauthenticated visitors only see one company's branding and catalog.
 * Leads created here belong strictly to that company.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  FLAKE_CHIP_SIZES,
  FLOOR_SYSTEMS,
  PUBLIC_VISUALIZER_SOURCE,
  SAMPLE_ROOMS,
  customBlendLabel,
  defaultFloorCatalog,
  isFloorSystemId,
  normalizeCustomBlend,
  stockedFlakesHeading,
  normalizePhone,
  type CustomBlendRecipe,
  type FloorBlend,
} from "@serviceprolink/shared";
import { id, many, one, run, type DB } from "../db";
import { ApiError } from "./errors";
import { featureOn } from "./features";
import { mockAfterPng, sniffImage, visualizerLiveEnabled, openAiCoatFloor } from "./floorVisualizerImage";
import { ensureLeadSetup, nextLeadNumber, rememberSource } from "./leads";
import { requireDispatch } from "./access";
import { publicWebUrl } from "./payments";
import type { AppDeps, SessionUser } from "./types";
import { applyConsentCapture, parseConsentFields } from "./consentRecords";

const MAX_BYTES = 8_000_000;
const hits = new Map<string, number[]>();

type CompanyPublic = {
  id: string;
  name: string;
  slug: string;
  shop_phone: string | null;
  logo_data_url: string | null;
  status: string;
  visualizer_host: string | null;
};

type SwatchRow = { id: string; name: string; colors_json: string; system: string | null };

function rateLimit(key: string, max: number, windowMs: number, now: Date): void {
  const list = (hits.get(key) ?? []).filter((at) => now.getTime() - at < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    throw new ApiError(429, "SLOW_DOWN", "Too many visualizer requests. Please wait a few minutes and try again.");
  }
  list.push(now.getTime());
  hits.set(key, list);
}

export function resetPublicVisualizerRateLimits(): void {
  hits.clear();
}

function unavailable(): never {
  throw new ApiError(404, "NOT_FOUND", "This visualizer isn't available.");
}

function cleanHost(value: unknown): string | null {
  const raw = String(value ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
  if (!raw) return null;
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(raw)) {
    throw new ApiError(400, "BAD_HOST", "Enter a hostname like visualizer.yourcompany.com.");
  }
  return raw;
}

function loadCompanyBySlug(db: DB, slug: string): CompanyPublic {
  const row = one<CompanyPublic>(db, `SELECT id, name, slug, shop_phone, logo_data_url, status, visualizer_host FROM companies WHERE slug = ?`, slug);
  if (!row || row.status === "closed" || !featureOn(db, row.id, "publicFloorVisualizer")) unavailable();
  return row;
}

export function requirePublicVisualizerCompany(db: DB, slug: string): CompanyPublic {
  return loadCompanyBySlug(db, slug);
}

export function limitPublicVisualizerSegment(ip: string, now: Date): void {
  rateLimit(`viz-segment:${ip}`, process.env.NODE_ENV === "test" ? 1000 : 30, 60 * 60_000, now);
}

function loadCompanyByHost(db: DB, host: string): CompanyPublic {
  const clean = cleanHost(host);
  if (!clean) unavailable();
  const row = one<CompanyPublic>(db, `SELECT id, name, slug, shop_phone, logo_data_url, status, visualizer_host FROM companies WHERE visualizer_host = ?`, clean);
  if (!row || row.status === "closed" || !featureOn(db, row.id, "publicFloorVisualizer")) unavailable();
  return row;
}

function parseColors(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return ["#888888", "#CCCCCC"];
    return parsed.map((item) => String(item)).filter((item) => /^#[0-9a-fA-F]{6}$/.test(item)).slice(0, 8);
  } catch {
    return ["#888888", "#CCCCCC"];
  }
}

function companyCatalog(db: DB, companyId: string): FloorBlend[] {
  const custom = many<SwatchRow>(db, `SELECT id, name, colors_json, system FROM floor_swatches WHERE company_id = ? AND archived = 0 ORDER BY position, name`, companyId).map((row) => {
    const system = isFloorSystemId(row.system) ? row.system : "flake";
    return {
      id: row.id,
      name: row.name,
      system,
      colors: parseColors(row.colors_json),
      filters: ["Neutral"] as FloorBlend["filters"],
      preset: false,
      tier: system === "flake" ? "stocked" as const : undefined,
    };
  });
  return [...defaultFloorCatalog(), ...custom];
}

function presentCompany(deps: AppDeps, row: CompanyPublic) {
  const logoUrl = row.logo_data_url && /^data:image\/[\w+.-]+[;,]/.test(row.logo_data_url)
    ? `${deps.publicApiUrl.replace(/\/$/, "")}/public/companies/${row.slug}/logo`
    : null;
  return {
    name: row.name,
    slug: row.slug,
    phone: row.shop_phone,
    logoUrl,
    accent: "#ff7a1a",
  };
}

export function publicVisualizerConfig(deps: AppDeps, slug: string) {
  const company = loadCompanyBySlug(deps.db, slug);
  return {
    company: presentCompany(deps, company),
    systems: FLOOR_SYSTEMS,
    blends: companyCatalog(deps.db, company.id),
    rooms: SAMPLE_ROOMS,
    chipSizes: [...FLAKE_CHIP_SIZES],
    stockedHeading: stockedFlakesHeading(company.name, company.slug),
    mode: visualizerLiveEnabled() ? "openai" : "mock",
  };
}

export function resolvePublicVisualizerHost(deps: AppDeps, host: string) {
  const company = loadCompanyByHost(deps.db, host);
  return { slug: company.slug, name: company.name };
}

export function visualizerSettings(db: DB, user: SessionUser, webUrl: string) {
  requireDispatch(user);
  const row = one<{ slug: string; visualizer_host: string | null }>(db, `SELECT slug, visualizer_host FROM companies WHERE id = ?`, user.companyId);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Company not found.");
  const base = webUrl.replace(/\/$/, "");
  const publicPath = `/v/${row.slug}`;
  return {
    enabled: featureOn(db, user.companyId, "publicFloorVisualizer"),
    slug: row.slug,
    publicPath,
    publicUrl: `${base}${publicPath}`,
    embedSnippet: `<iframe src="${base}${publicPath}?embed=1" title="${"Floor visualizer"}" style="width:100%;min-height:720px;border:0;" loading="lazy" allow="camera"></iframe>`,
    quotePath: `${publicPath}/quote`,
    quoteUrl: `${base}${publicPath}/quote`,
    quoteEmbedSnippet: `<iframe src="${base}${publicPath}/quote?embed=1" title="${"Instant quote"}" style="width:100%;min-height:760px;border:0;" loading="lazy"></iframe>`,
    customHost: row.visualizer_host,
    canEdit: user.role === "owner",
  };
}

export function updateVisualizerSettings(deps: AppDeps, user: SessionUser, input: Record<string, unknown>) {
  if (user.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only the owner can change visualizer settings.");
  const host = input.customHost === undefined ? undefined : cleanHost(input.customHost);
  if (host) {
    const taken = one<{ id: string }>(deps.db, `SELECT id FROM companies WHERE visualizer_host = ? AND id <> ?`, host, user.companyId);
    if (taken) throw new ApiError(409, "HOST_TAKEN", "That hostname is already used by another company.");
  }
  if (input.customHost !== undefined) {
    run(deps.db, `UPDATE companies SET visualizer_host = ? WHERE id = ?`, host ?? null, user.companyId);
  }
  return visualizerSettings(deps.db, user, publicWebUrl(deps));
}

function decodeImage(input: Record<string, unknown>, field = "dataBase64"): { bytes: Buffer; contentType: string; ext: string } {
  const bytes = Buffer.from(String(input[field] ?? "").replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!bytes.length) throw new ApiError(400, "BAD_FILE", "Add a photo of the bare concrete.");
  if (bytes.length > MAX_BYTES) throw new ApiError(413, "FILE_TOO_LARGE", "Photos need to be under 8 MB.");
  const sniffed = sniffImage(bytes);
  if (!sniffed) throw new ApiError(400, "BAD_FILE", "Use a JPEG, PNG, or WebP photo of the bare concrete.");
  return { bytes, ...sniffed };
}

export function publicFloorCoatPrompt(blend: { name: string; colors: string[] }): string {
  return [
    "Edit this photo of bare concrete.",
    "Keep the same camera angle, walls, garage doors, baseboards, shelving, vehicles, and other objects.",
    `Coat only the concrete floor slab with a true full-broadcast 1/4 inch Torginol vinyl flake polyurea/polyaspartic floor in the ${blend.name} blend (${blend.colors.join(", ")}).`,
    "Broadcast fine, crisp, organically irregular 1/4 inch vinyl chips to 100% rejection. Never use large blocky pixels, stretched chips, or a flat painted color.",
    "Match camera perspective: chips foreshorten and become finer toward the back garage door and walls, and stay naturally scaled 1/4 inch chips in the foreground.",
    "Keep clean, smooth, anti-aliased boundaries along garage doors, walls, baseboards, and stem walls. Do not leave jagged or stair-stepped mask edges.",
    "Finish with a realistic satin-to-semi-gloss polyaspartic clear topcoat sheen. Preserve natural room shadows, reflections, and existing expansion joints and control joints. Do not fill, hide, or imply that control joints are filled.",
    "Never paint walls, garage doors, baseboards, columns, shelving, vehicles, ceilings, or anything that is not the floor slab.",
    "Photorealistic. Do not add people, text, or logos.",
  ].join(" ");
}

function resolveBlend(db: DB, companyId: string, input: Record<string, unknown>): { blend: FloorBlend; recipe: CustomBlendRecipe | null } {
  const recipe = input.customBlend != null ? normalizeCustomBlend(input.customBlend) : null;
  if (input.customBlend != null && !recipe) throw new ApiError(400, "BAD_BLEND", "Custom blends need a chip size and at least one named color with a hex value.");
  if (recipe) {
    return {
      recipe,
      blend: {
        id: "custom",
        name: customBlendLabel(recipe),
        system: "flake",
        colors: recipe.chips.map((chip) => chip.hex),
        filters: ["Neutral"],
        preset: false,
      },
    };
  }
  const blendId = String(input.blendId ?? input.swatchId ?? "");
  const catalog = companyCatalog(db, companyId);
  const blend = catalog.find((item) => item.id === blendId);
  if (!blend) throw new ApiError(404, "NOT_FOUND", "That floor blend isn't in this company's catalog.");
  return { blend, recipe: null };
}

export async function publicVisualizerPreview(deps: AppDeps, slug: string, input: Record<string, unknown>, ip: string) {
  const company = loadCompanyBySlug(deps.db, slug);
  rateLimit(`viz-preview:${ip}`, process.env.NODE_ENV === "test" ? 1000 : 20, 60 * 60_000, deps.now());
  const { blend } = resolveBlend(deps.db, company.id, input);
  const upload = decodeImage(input);
  let afterBytes: Buffer;
  let mode: "openai" | "mock" = "mock";
  if (visualizerLiveEnabled()) {
    try {
      afterBytes = await openAiCoatFloor({
        bytes: upload.bytes,
        contentType: upload.contentType,
        prompt: publicFloorCoatPrompt(blend),
      });
      mode = "openai";
    } catch {
      afterBytes = mockAfterPng(upload.bytes, upload.contentType, blend.colors, `${blend.id}:public`);
    }
  } else {
    afterBytes = mockAfterPng(upload.bytes, upload.contentType, blend.colors, `${blend.id}:public`);
  }
  return {
    mode,
    contentType: "image/png",
    dataBase64: afterBytes.toString("base64"),
    blendName: blend.name,
  };
}

function splitName(value: unknown): { first: string; last: string } {
  const name = String(value ?? "").replace(/\s+/g, " ").trim();
  if (name.length < 2) throw new ApiError(400, "NAME_REQUIRED", "Enter your name.");
  const parts = name.split(" ");
  return { first: parts[0]!, last: parts.slice(1).join(" ") };
}

function saveBytes(dir: string, filename: string, bytes: Buffer): string {
  mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, filename);
  writeFileSync(filePath, bytes);
  return filePath;
}

export function submitPublicVisualizerLead(deps: AppDeps, slug: string, input: Record<string, unknown>, ip: string) {
  const company = loadCompanyBySlug(deps.db, slug);
  rateLimit(`viz-lead:${ip}`, process.env.NODE_ENV === "test" ? 1000 : 8, 60 * 60_000, deps.now());
  const { first, last } = splitName(input.name ?? `${input.firstName ?? ""} ${input.lastName ?? ""}`);
  const phone = normalizePhone(typeof input.phone === "string" ? input.phone : "");
  if (!phone) throw new ApiError(400, "PHONE_REQUIRED", "Enter a phone number.");
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "EMAIL_REQUIRED", "Enter an email address.");
  const { blend, recipe } = resolveBlend(deps.db, company.id, input);
  const system = isFloorSystemId(input.floorSystem) ? input.floorSystem : blend.system;
  const roomId = typeof input.roomId === "string" ? input.roomId.slice(0, 40) : null;
  const room = SAMPLE_ROOMS.find((item) => item.id === roomId);
  const roomType = typeof input.roomType === "string" ? input.roomType.trim().slice(0, 60) : "";
  const roomLabel = room?.label ?? (roomType || (typeof input.roomLabel === "string" ? input.roomLabel.trim().slice(0, 60) : "Uploaded floor"));
  const address1 = typeof input.address1 === "string" && input.address1.trim() ? input.address1.trim().slice(0, 120) : null;
  const city = typeof input.city === "string" && input.city.trim() ? input.city.trim().slice(0, 80) : null;
  const sqft = Number(input.squareFeet);
  const sharePhoto = input.sharePhoto === true;
  const now = deps.now().toISOString();
  ensureLeadSetup(deps.db, company.id);
  rememberSource(deps.db, company.id, PUBLIC_VISUALIZER_SOURCE);

  const customerId = id("cus");
  const leadId = id("lead");
  const designId = id("pviz");
  const dir = path.join(deps.uploadDir, company.id, "public-visualizer");
  let photoPath: string | null = null;
  let previewPath: string | null = null;
  let previewType = "image/png";
  if (sharePhoto && input.photoBase64) {
    const photo = decodeImage({ dataBase64: input.photoBase64 });
    photoPath = saveBytes(dir, `${designId}-photo.${photo.ext}`, photo.bytes);
  }
  if (input.previewBase64) {
    const preview = decodeImage({ dataBase64: input.previewBase64 });
    previewPath = saveBytes(dir, `${designId}-preview.${preview.ext}`, preview.bytes);
    previewType = preview.contentType;
  }

  const notes = [
    `Public Floor Visualizer design`,
    `Room: ${roomLabel}`,
    `Floor system: ${FLOOR_SYSTEMS.find((item) => item.id === system)?.label ?? system}`,
    `Blend: ${blend.name}`,
    recipe ? `Custom recipe: ${customBlendLabel(recipe)}` : null,
    Number.isFinite(sqft) && sqft > 0 ? `Approximate sq ft: ${Math.round(sqft)}` : null,
    sharePhoto ? "Homeowner agreed to share the floor photo for estimate prep." : "Homeowner did not share a floor photo.",
  ].filter(Boolean).join("\n");

  run(
    deps.db,
    `INSERT INTO customers (id, company_id, ghl_contact_id, first_name, last_name, phone, email, address1, city, state, postal_code, sms_opted_out, phone_type, updated_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 'mobile', ?)`,
    customerId, company.id, first, last, phone, email, address1, city, now,
  );
  applyConsentCapture(deps.db, company.id, parseConsentFields(input), {
    source: "public_visualizer",
    ip,
    customerId,
    leadId,
    phone,
    email,
  }, now);
  const number = nextLeadNumber(deps.db, company.id);
  run(
    deps.db,
    `INSERT INTO leads (
      id, company_id, number, customer_id, first_name, last_name, phone, email, address1, city, state, postal_code,
      source, notes, status, value, assignee_user_id, tags, archived, external_id, created_at, updated_at, last_activity_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 'New Lead', 0, NULL, NULL, 0, NULL, ?, ?, ?)`,
    leadId, company.id, number, customerId, first, last, phone, email, address1, city, PUBLIC_VISUALIZER_SOURCE, notes, now, now, now,
  );
  if (Number.isFinite(sqft) && sqft > 0) run(deps.db, `UPDATE leads SET service_type = ? WHERE id = ?`, roomLabel, leadId);

  run(
    deps.db,
    `INSERT INTO public_visualizer_designs (id, company_id, lead_id, room_id, room_label, floor_system, blend_id, blend_name, custom_recipe_json, share_photo, photo_path, preview_path, preview_type, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    designId, company.id, leadId, roomId, roomLabel, system, blend.id, blend.name, recipe ? JSON.stringify(recipe) : null, sharePhoto ? 1 : 0, photoPath, previewPath, previewType, now,
  );

  if (previewPath) {
    run(
      deps.db,
      `INSERT INTO lead_attachments (id, company_id, lead_id, caption, storage_path, content_type, taken_by, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      id("latt"), company.id, leadId, `Visualizer preview · ${blend.name}`, previewPath, previewType, now,
    );
  }
  if (photoPath) {
    const photoType = photoPath.endsWith(".png") ? "image/png" : photoPath.endsWith(".webp") ? "image/webp" : "image/jpeg";
    run(
      deps.db,
      `INSERT INTO lead_attachments (id, company_id, lead_id, caption, storage_path, content_type, taken_by, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      id("latt"), company.id, leadId, "Homeowner floor photo", photoPath, photoType, now,
    );
  }

  return {
    ok: true,
    leadNumber: number,
    design: {
      roomLabel,
      floorSystem: system,
      blendName: blend.name,
      customRecipe: recipe,
    },
  };
}

export function leadVisualizerDesign(db: DB, user: SessionUser, leadId: string) {
  const lead = one<{ id: string }>(db, `SELECT id FROM leads WHERE id = ? AND company_id = ?`, leadId, user.companyId);
  if (!lead) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  const row = one<{
    id: string; room_label: string | null; floor_system: string; blend_name: string; custom_recipe_json: string | null; preview_path: string | null; preview_type: string | null; share_photo: number;
  }>(db, `SELECT id, room_label, floor_system, blend_name, custom_recipe_json, preview_path, preview_type, share_photo FROM public_visualizer_designs WHERE lead_id = ? AND company_id = ?`, leadId, user.companyId);
  if (!row) return { design: null };
  return {
    design: {
      id: row.id,
      roomLabel: row.room_label,
      floorSystem: row.floor_system,
      blendName: row.blend_name,
      customRecipe: row.custom_recipe_json ? JSON.parse(row.custom_recipe_json) : null,
      sharePhoto: row.share_photo === 1,
      previewUrl: row.preview_path ? `/leads/${leadId}/visualizer-design/preview` : null,
    },
  };
}

export function readLeadVisualizerPreview(db: DB, user: SessionUser, leadId: string): { path: string; contentType: string } {
  const row = one<{ preview_path: string | null; preview_type: string | null }>(
    db,
    `SELECT preview_path, preview_type FROM public_visualizer_designs WHERE lead_id = ? AND company_id = ?`,
    leadId,
    user.companyId,
  );
  if (!row?.preview_path) throw new ApiError(404, "NOT_FOUND", "Preview not found.");
  return { path: row.preview_path, contentType: row.preview_type || "image/png" };
}
