import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { id, many, one, run } from "../db";
import { ApiError } from "../services/errors";
import type { AppDeps, SessionUser } from "../services/types";
import { assertDeal } from "./access";

type TourRow = {
  id: string;
  company_id: string;
  deal_id: string;
  listing_pack_id: string | null;
  title: string;
  public_slug: string;
  external_embed_url: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type SceneRow = {
  id: string;
  tour_id: string;
  company_id: string;
  name: string;
  room_type: string;
  image_url: string;
  storage_path: string;
  content_type: string;
  mode: string;
  sort_order: number;
  initial_yaw: number;
  initial_pitch: number;
};

type HotspotRow = {
  id: string;
  scene_id: string;
  company_id: string;
  target_scene_id: string;
  label: string;
  x_pct: number;
  y_pct: number;
  yaw: number;
  pitch: number;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function slug(): string {
  return `tour_${randomBytes(9).toString("base64url").replace(/[^a-zA-Z0-9]/g, "").slice(0, 12).toLowerCase()}`;
}

function tourOrThrow(db: AppDeps["db"], user: SessionUser, tourId: string): TourRow {
  const tour = one<TourRow>(db, `SELECT * FROM virtual_tours WHERE id = ? AND company_id = ?`, tourId, user.companyId);
  if (!tour) throw new ApiError(404, "NOT_FOUND", "Tour not found.");
  assertDeal(db, user, tour.deal_id);
  return tour;
}

function presentScene(row: SceneRow, hotspots: HotspotRow[]) {
  return {
    id: row.id,
    name: row.name,
    roomType: row.room_type,
    imageUrl: row.image_url,
    mode: row.mode,
    sortOrder: row.sort_order,
    initialYaw: row.initial_yaw,
    initialPitch: row.initial_pitch,
    hotspots: hotspots.filter((item) => item.scene_id === row.id).map((item) => ({
      id: item.id,
      targetSceneId: item.target_scene_id,
      label: item.label,
      xPct: item.x_pct,
      yPct: item.y_pct,
      yaw: item.yaw,
      pitch: item.pitch,
    })),
  };
}

function presentTour(db: AppDeps["db"], tour: TourRow) {
  const scenes = many<SceneRow>(db, `SELECT * FROM virtual_tour_scenes WHERE tour_id = ? AND company_id = ? ORDER BY sort_order`, tour.id, tour.company_id);
  const hotspots = scenes.length
    ? many<HotspotRow>(db, `SELECT * FROM virtual_tour_hotspots WHERE company_id = ? AND scene_id IN (${scenes.map(() => "?").join(",")})`, tour.company_id, ...scenes.map((scene) => scene.id))
    : [];
  return {
    id: tour.id,
    companyId: tour.company_id,
    dealId: tour.deal_id,
    listingPackId: tour.listing_pack_id,
    title: tour.title,
    publicSlug: tour.public_slug,
    publicPath: `/tour/${tour.public_slug}`,
    externalEmbedUrl: tour.external_embed_url,
    status: tour.status,
    createdAt: tour.created_at,
    updatedAt: tour.updated_at,
    scenes: scenes.map((scene) => presentScene(scene, hotspots)),
  };
}

export function listTours(deps: AppDeps, user: SessionUser, dealId: string) {
  assertDeal(deps.db, user, dealId);
  const rows = many<TourRow>(deps.db, `SELECT * FROM virtual_tours WHERE deal_id = ? AND company_id = ? ORDER BY updated_at DESC`, dealId, user.companyId);
  return { tours: rows.map((row) => presentTour(deps.db, row)) };
}

export function createTour(deps: AppDeps, user: SessionUser, dealId: string, body: Record<string, unknown>) {
  assertDeal(deps.db, user, dealId);
  const title = text(body.title);
  if (!title) throw new ApiError(400, "BAD_REQUEST", "Tour title is required.");
  const packId = text(body.listingPackId) || null;
  if (packId && !one(deps.db, `SELECT id FROM listing_packs WHERE id = ? AND company_id = ? AND deal_id = ?`, packId, user.companyId, dealId)) {
    throw new ApiError(404, "NOT_FOUND", "Listing pack not found.");
  }
  const embed = text(body.externalEmbedUrl) || null;
  if (embed && !/^https:\/\//i.test(embed)) throw new ApiError(400, "BAD_REQUEST", "An embed URL must start with https://");
  const now = deps.now().toISOString();
  const tourId = id("vtour");
  run(
    deps.db,
    `INSERT INTO virtual_tours (id, company_id, deal_id, listing_pack_id, title, public_slug, external_embed_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    tourId,
    user.companyId,
    dealId,
    packId,
    title,
    slug(),
    embed,
    now,
    now,
  );
  return { tour: presentTour(deps.db, tourOrThrow(deps.db, user, tourId)) };
}

export function updateTour(deps: AppDeps, user: SessionUser, tourId: string, body: Record<string, unknown>) {
  const tour = tourOrThrow(deps.db, user, tourId);
  const status = body.status === undefined ? tour.status : text(body.status);
  if (status !== "draft" && status !== "published") throw new ApiError(400, "BAD_REQUEST", "Status must be draft or published.");
  if (status === "published") {
    const scenes = one<{ n: number }>(deps.db, `SELECT COUNT(*) AS n FROM virtual_tour_scenes WHERE tour_id = ? AND company_id = ?`, tourId, user.companyId);
    if ((scenes?.n ?? 0) === 0 && !text(body.externalEmbedUrl) && !tour.external_embed_url) {
      throw new ApiError(400, "BAD_REQUEST", "Add a scene or an embed URL before publishing.");
    }
  }
  const embed = body.externalEmbedUrl === undefined ? tour.external_embed_url : text(body.externalEmbedUrl) || null;
  if (embed && !/^https:\/\//i.test(embed)) throw new ApiError(400, "BAD_REQUEST", "An embed URL must start with https://");
  const now = deps.now().toISOString();
  run(
    deps.db,
    `UPDATE virtual_tours SET title = ?, external_embed_url = ?, status = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
    body.title === undefined ? tour.title : text(body.title) || tour.title,
    embed,
    status,
    now,
    tourId,
    user.companyId,
  );
  return { tour: presentTour(deps.db, tourOrThrow(deps.db, user, tourId)) };
}

export function addScene(deps: AppDeps, user: SessionUser, tourId: string, body: Record<string, unknown>) {
  const tour = tourOrThrow(deps.db, user, tourId);
  const mode = text(body.mode);
  if (mode !== "equirectangular_360" && mode !== "photo_2d") throw new ApiError(400, "BAD_REQUEST", "Mode must be equirectangular_360 or photo_2d.");
  const contentType = text(body.contentType);
  if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) throw new ApiError(400, "BAD_REQUEST", "Upload a JPEG, PNG, or WebP.");
  const bytes = Buffer.from(text(body.fileBase64), "base64");
  if (bytes.length < 32 || bytes.length > 12_000_000) throw new ApiError(400, "BAD_REQUEST", "That image is empty or over 12 MB.");
  const sceneId = id("vscn");
  const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
  const folder = path.join(deps.uploadDir, "dealsteward", user.companyId, "tours", tour.id);
  mkdirSync(folder, { recursive: true });
  const storage = path.join(folder, `${sceneId}.${ext}`);
  writeFileSync(storage, bytes);
  const sort = (one<{ n: number }>(deps.db, `SELECT COALESCE(MAX(sort_order), -1) AS n FROM virtual_tour_scenes WHERE tour_id = ?`, tour.id)?.n ?? -1) + 1;
  run(
    deps.db,
    `INSERT INTO virtual_tour_scenes (id, tour_id, company_id, name, room_type, image_url, storage_path, content_type, mode, sort_order, initial_yaw, initial_pitch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    sceneId,
    tour.id,
    user.companyId,
    text(body.name) || "Room",
    text(body.roomType) || "Other",
    `/dealsteward/tours/${tour.id}/scenes/${sceneId}/image`,
    storage,
    contentType,
    mode,
    sort,
    typeof body.initialYaw === "number" ? body.initialYaw : 0,
    typeof body.initialPitch === "number" ? body.initialPitch : 0,
  );
  run(deps.db, `UPDATE virtual_tours SET updated_at = ? WHERE id = ? AND company_id = ?`, deps.now().toISOString(), tour.id, user.companyId);
  return { tour: presentTour(deps.db, tourOrThrow(deps.db, user, tourId)) };
}

export function reorderScenes(deps: AppDeps, user: SessionUser, tourId: string, body: Record<string, unknown>) {
  tourOrThrow(deps.db, user, tourId);
  const order = Array.isArray(body.order) ? body.order.filter((item): item is string => typeof item === "string") : [];
  order.forEach((sceneId, index) => {
    run(deps.db, `UPDATE virtual_tour_scenes SET sort_order = ? WHERE id = ? AND tour_id = ? AND company_id = ?`, index, sceneId, tourId, user.companyId);
  });
  return { tour: presentTour(deps.db, tourOrThrow(deps.db, user, tourId)) };
}

export function addHotspot(deps: AppDeps, user: SessionUser, tourId: string, sceneId: string, body: Record<string, unknown>) {
  tourOrThrow(deps.db, user, tourId);
  const scene = one(deps.db, `SELECT id FROM virtual_tour_scenes WHERE id = ? AND tour_id = ? AND company_id = ?`, sceneId, tourId, user.companyId);
  const target = text(body.targetSceneId);
  const targetRow = one(deps.db, `SELECT id FROM virtual_tour_scenes WHERE id = ? AND tour_id = ? AND company_id = ?`, target, tourId, user.companyId);
  if (!scene || !targetRow || target === sceneId) throw new ApiError(400, "BAD_REQUEST", "Pick another room in this tour.");
  const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
  run(
    deps.db,
    `INSERT INTO virtual_tour_hotspots (id, scene_id, company_id, target_scene_id, label, x_pct, y_pct, yaw, pitch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("vhot"),
    sceneId,
    user.companyId,
    target,
    text(body.label) || "Door",
    num(body.xPct, 50),
    num(body.yPct, 50),
    num(body.yaw, 0),
    num(body.pitch, 0),
  );
  return { tour: presentTour(deps.db, tourOrThrow(deps.db, user, tourId)) };
}

export function readSceneImage(deps: AppDeps, user: SessionUser, tourId: string, sceneId: string) {
  tourOrThrow(deps.db, user, tourId);
  const scene = one<SceneRow>(deps.db, `SELECT * FROM virtual_tour_scenes WHERE id = ? AND tour_id = ? AND company_id = ?`, sceneId, tourId, user.companyId);
  if (!scene) throw new ApiError(404, "NOT_FOUND", "Scene not found.");
  return { bytes: readFileSync(scene.storage_path), contentType: scene.content_type };
}

export function publicTour(deps: AppDeps, slugValue: string) {
  const tour = one<TourRow>(deps.db, `SELECT * FROM virtual_tours WHERE public_slug = ? AND status = 'published'`, slugValue);
  if (!tour) throw new ApiError(404, "NOT_FOUND", "Tour not found.");
  const presented = presentTour(deps.db, tour);
  return {
    title: presented.title,
    externalEmbedUrl: presented.externalEmbedUrl,
    scenes: presented.scenes.map((scene) => ({ ...scene, imageUrl: `/tour/${tour.public_slug}/scenes/${scene.id}/image` })),
  };
}

export function publicSceneImage(deps: AppDeps, slugValue: string, sceneId: string) {
  const tour = one<TourRow>(deps.db, `SELECT * FROM virtual_tours WHERE public_slug = ? AND status = 'published'`, slugValue);
  if (!tour) throw new ApiError(404, "NOT_FOUND", "Tour not found.");
  const scene = one<SceneRow>(deps.db, `SELECT * FROM virtual_tour_scenes WHERE id = ? AND tour_id = ? AND company_id = ?`, sceneId, tour.id, tour.company_id);
  if (!scene) throw new ApiError(404, "NOT_FOUND", "Scene not found.");
  return { bytes: readFileSync(scene.storage_path), contentType: scene.content_type };
}
