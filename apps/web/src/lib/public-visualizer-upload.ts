export const MAX_VISUALIZER_PHOTO_BYTES = 8_000_000;

const ALLOWED_MIME = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const ALLOWED_EXT = /\.(jpe?g|png|webp)$/i;

export type VisualizerPhotoLike = {
  name?: string;
  type?: string;
  size: number;
};

/** Client-side upload checks for the public visualizer photo picker. */
export function validateVisualizerPhoto(file: VisualizerPhotoLike): string | null {
  if (file.size > MAX_VISUALIZER_PHOTO_BYTES) return "Photos need to be under 8 MB.";
  const mime = String(file.type ?? "").trim().toLowerCase();
  const name = String(file.name ?? "").trim();
  const mimeOk = mime ? ALLOWED_MIME.has(mime) : false;
  const extOk = name ? ALLOWED_EXT.test(name) : false;
  if (mime && !mimeOk) return "Use a JPEG, PNG, or WebP photo.";
  if (name && !extOk) return "Use a JPEG, PNG, or WebP photo.";
  if (!mimeOk && !extOk) return "Use a JPEG, PNG, or WebP photo.";
  return null;
}

export function publicPreviewRequestBody(input: {
  dataBase64: string;
  blendId?: string;
  floorSystem: string;
  customBlend?: unknown;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    dataBase64: input.dataBase64,
    blendId: input.blendId,
    floorSystem: input.floorSystem,
  };
  if (input.customBlend) body.customBlend = input.customBlend;
  return body;
}
