/**
 * Branded PNG snapshots for the public floor visualizer.
 * The After photo stays fully visible; company and finish details sit in a
 * dedicated footer strip underneath so downloads never cover the floor.
 */

export type SnapshotCompany = {
  name: string;
  slug: string;
  phone?: string | null;
  logoUrl?: string | null;
  accent?: string | null;
  accentColor?: string | null;
  brandColor?: string | null;
};

export type SnapshotChip = {
  name: string;
  hex: string;
  percent: number;
};

export type SnapshotFinish = {
  kind: "preset" | "custom";
  blendName: string;
  blendId?: string | null;
  system: string;
  chipSize?: string | null;
  chips?: SnapshotChip[] | null;
};

export type RecipeToken = {
  hex: string;
  label: string;
};

const DEFAULT_ACCENT = "#ff7a1a";
const MAX_RECIPE_CHIPS = 12;
const SYSTEM_FINISH_LABEL: Record<string, string> = {
  flake: "Flake",
  quartz: "Quartz",
  metallic: "Metallic",
  solid: "Solid Color",
  stain: "Concrete Stain",
};

export function kebabCase(value: string, fallback = "floor"): string {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

export function snapshotBlendSlug(finish: SnapshotFinish): string {
  if (finish.kind === "custom") return "custom";
  const fromName = finish.blendName ? kebabCase(finish.blendName, "") : "";
  return fromName || kebabCase(finish.blendId || "blend", "blend");
}

export function snapshotFilename(companySlug: string, finish: SnapshotFinish): string {
  const company = kebabCase(companySlug || "floor", "floor");
  return `${company}-${snapshotBlendSlug(finish)}-preview.png`;
}

export function companyInitials(name: string): string {
  const words = name.replace(/[^A-Za-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
  const compact = name.replace(/[^A-Za-z0-9]/g, "");
  return (compact.slice(0, 2) || "FL").toUpperCase();
}

export function snapshotAccent(company: SnapshotCompany): string {
  const raw = company.accentColor || company.brandColor || company.accent || DEFAULT_ACCENT;
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : DEFAULT_ACCENT;
}

export function finishSystemLabel(system: string): string {
  return SYSTEM_FINISH_LABEL[system] ?? (system ? system.replace(/^\w/, (letter) => letter.toUpperCase()) : "Floor");
}

export function formatChipPercent(percent: number): string {
  if (!Number.isFinite(percent)) return "0%";
  const rounded = Math.round(percent * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

export function formatPresetFinish(finish: SnapshotFinish): string {
  const name = (finish.blendName || "Floor").replace(/\s+/g, " ").trim();
  const system = finishSystemLabel(finish.system);
  if (finish.system === "flake") {
    const size = finish.chipSize || '1/4"';
    return `${name} • ${size} Flake`;
  }
  return `${name} • ${system}`;
}

export function formatCustomFinishTitle(chipSize?: string | null): string {
  return `Custom Blend • ${chipSize || '1/4"'} Flake`;
}

export function customRecipeTokens(chips: SnapshotChip[] | null | undefined): RecipeToken[] {
  return (chips ?? []).slice(0, MAX_RECIPE_CHIPS).map((chip) => ({
    hex: /^#[0-9a-fA-F]{6}$/.test(chip.hex) ? chip.hex : "#888888",
    label: `${chip.name.replace(/\s+/g, " ").trim()} ${formatChipPercent(chip.percent)}`.trim(),
  }));
}

export function formatCustomRecipe(chips: SnapshotChip[] | null | undefined): string {
  return customRecipeTokens(chips).map((token) => token.label).join(" · ");
}

export function snapshotFinishLines(finish: SnapshotFinish): { title: string; recipe: string } {
  if (finish.kind === "custom") {
    return { title: formatCustomFinishTitle(finish.chipSize), recipe: formatCustomRecipe(finish.chips) };
  }
  return { title: formatPresetFinish(finish), recipe: "" };
}

export function wrapRecipeTokens(
  tokens: RecipeToken[],
  maxWidth: number,
  measure: (text: string) => number,
  options?: { dot?: number; gap?: number; separator?: number },
): RecipeToken[][] {
  const dot = options?.dot ?? 10;
  const gap = options?.gap ?? 6;
  const separator = options?.separator ?? 10;
  const lines: RecipeToken[][] = [];
  let current: RecipeToken[] = [];
  let used = 0;
  for (const token of tokens) {
    const width = dot + gap + measure(token.label);
    const extra = current.length ? separator + width : width;
    if (current.length && used + extra > maxWidth) {
      lines.push(current);
      current = [token];
      used = width;
    } else {
      current.push(token);
      used += extra;
    }
  }
  if (current.length) lines.push(current);
  return lines;
}

function loadHtmlImage(src: string, cors: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (cors) image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("logo"));
    image.src = src;
  });
}

function isInlineImageSrc(src: string): boolean {
  return src.startsWith("data:") || src.startsWith("blob:");
}

function isSameOriginSrc(src: string): boolean {
  if (src.startsWith("/") && !src.startsWith("//")) return true;
  if (typeof window === "undefined") return false;
  try {
    return new URL(src, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** Load a logo without tainting the canvas. Cross-origin files are fetched as blobs first. */
export async function loadSnapshotLogo(logoUrl: string | null | undefined): Promise<HTMLImageElement | null> {
  const src = (logoUrl ?? "").trim();
  if (!src) return null;
  try {
    if (isInlineImageSrc(src) || isSameOriginSrc(src)) {
      return await loadHtmlImage(src, !isInlineImageSrc(src));
    }
    const response = await fetch(src, { mode: "cors", credentials: "omit" });
    if (!response.ok) throw new Error("logo");
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      return await loadHtmlImage(objectUrl, false);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    try {
      return await loadHtmlImage(src, true);
    } catch {
      return null;
    }
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return `${text.slice(0, Math.max(1, low))}${ellipsis}`;
}

function footerMetrics(photoWidth: number) {
  const scale = Math.max(0.72, Math.min(1.35, photoWidth / 1280));
  return {
    scale,
    padX: Math.round(28 * scale),
    padY: Math.round(18 * scale),
    logo: Math.round(56 * scale),
    accentBar: Math.max(4, Math.round(5 * scale)),
    nameSize: Math.max(16, Math.round(22 * scale)),
    phoneSize: Math.max(12, Math.round(15 * scale)),
    titleSize: Math.max(15, Math.round(20 * scale)),
    recipeSize: Math.max(11, Math.round(13 * scale)),
    dot: Math.max(8, Math.round(10 * scale)),
    gap: Math.max(10, Math.round(16 * scale)),
  };
}

function drawInitialsBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  initials: string,
  accent: string,
) {
  roundRect(ctx, x, y, size, size, Math.round(size * 0.18));
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 ${Math.round(size * 0.38)}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(initials, x + size / 2, y + size / 2 + 1);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

function drawLogo(
  ctx: CanvasRenderingContext2D,
  logo: HTMLImageElement | null,
  x: number,
  y: number,
  size: number,
  initials: string,
  accent: string,
) {
  roundRect(ctx, x, y, size, size, Math.round(size * 0.18));
  ctx.save();
  ctx.clip();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x, y, size, size);
  if (logo && logo.naturalWidth && logo.naturalHeight) {
    const inset = Math.round(size * 0.08);
    const box = size - inset * 2;
    const scale = Math.min(box / logo.naturalWidth, box / logo.naturalHeight);
    const width = logo.naturalWidth * scale;
    const height = logo.naturalHeight * scale;
    ctx.drawImage(logo, x + (size - width) / 2, y + (size - height) / 2, width, height);
  } else {
    ctx.restore();
    drawInitialsBadge(ctx, x, y, size, initials, accent);
    return;
  }
  ctx.restore();
  ctx.strokeStyle = "rgba(16, 20, 24, 0.12)";
  ctx.lineWidth = 1;
  roundRect(ctx, x + 0.5, y + 0.5, size - 1, size - 1, Math.round(size * 0.18));
  ctx.stroke();
}

function recipeBlockHeight(lineCount: number, recipeSize: number, scale: number): number {
  if (lineCount <= 0) return 0;
  return Math.round(8 * scale) + lineCount * Math.round(recipeSize + 6 * scale);
}

export async function composeBrandedSnapshot(options: {
  source: HTMLCanvasElement;
  company: SnapshotCompany;
  finish: SnapshotFinish;
  logo?: HTMLImageElement | null;
}): Promise<HTMLCanvasElement> {
  const photoWidth = options.source.width;
  const photoHeight = options.source.height;
  if (!photoWidth || !photoHeight) throw new Error("The floor preview isn't ready yet.");

  const metrics = footerMetrics(photoWidth);
  const accent = snapshotAccent(options.company);
  const lines = snapshotFinishLines(options.finish);
  const tokens = options.finish.kind === "custom" ? customRecipeTokens(options.finish.chips) : [];
  const logo = options.logo === undefined ? await loadSnapshotLogo(options.company.logoUrl) : options.logo;

  const measureCanvas = document.createElement("canvas");
  const measureCtx = measureCanvas.getContext("2d");
  if (!measureCtx) throw new Error("Couldn't prepare the snapshot.");
  measureCtx.font = `500 ${metrics.recipeSize}px ui-sans-serif, system-ui, sans-serif`;

  const leftWidth = Math.round(photoWidth * 0.46);
  const rightWidth = photoWidth - leftWidth - metrics.padX * 2;
  const recipeLines = wrapRecipeTokens(tokens, Math.max(120, rightWidth), (text) => measureCtx.measureText(text).width, {
    dot: metrics.dot,
    gap: Math.round(6 * metrics.scale),
    separator: Math.round(12 * metrics.scale),
  });

  const textBlock = metrics.nameSize + Math.round(8 * metrics.scale) + metrics.phoneSize;
  const rightBlock = metrics.titleSize + recipeBlockHeight(recipeLines.length, metrics.recipeSize, metrics.scale);
  const footerHeight = metrics.accentBar + metrics.padY * 2 + Math.max(metrics.logo, textBlock, rightBlock);

  const canvas = document.createElement("canvas");
  canvas.width = photoWidth;
  canvas.height = photoHeight + footerHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Couldn't prepare the snapshot.");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(options.source, 0, 0);

  const footerTop = photoHeight;
  ctx.fillStyle = accent;
  ctx.fillRect(0, footerTop, photoWidth, metrics.accentBar);
  ctx.fillStyle = "#f6f7f9";
  ctx.fillRect(0, footerTop + metrics.accentBar, photoWidth, footerHeight - metrics.accentBar);

  const contentTop = footerTop + metrics.accentBar + metrics.padY;
  const logoY = contentTop + Math.round((Math.max(metrics.logo, textBlock, rightBlock) - metrics.logo) / 2);
  drawLogo(ctx, logo, metrics.padX, logoY, metrics.logo, companyInitials(options.company.name), accent);

  const textX = metrics.padX + metrics.logo + metrics.gap;
  const textMax = leftWidth - textX;
  ctx.fillStyle = "#14181d";
  ctx.font = `700 ${metrics.nameSize}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textBaseline = "top";
  const nameY = contentTop + Math.round((Math.max(metrics.logo, textBlock) - textBlock) / 2);
  ctx.fillText(fitText(ctx, options.company.name || "Floor Visualizer", Math.max(40, textMax)), textX, nameY);
  ctx.fillStyle = "#5c6570";
  ctx.font = `500 ${metrics.phoneSize}px ui-sans-serif, system-ui, sans-serif`;
  const contact = options.company.phone?.trim() || "Floor visualizer";
  ctx.fillText(fitText(ctx, contact, Math.max(40, textMax)), textX, nameY + metrics.nameSize + Math.round(6 * metrics.scale));

  const rightX = photoWidth - metrics.padX;
  ctx.textAlign = "right";
  ctx.fillStyle = "#14181d";
  ctx.font = `700 ${metrics.titleSize}px ui-sans-serif, system-ui, sans-serif`;
  const titleY = contentTop + Math.round((Math.max(metrics.logo, rightBlock) - rightBlock) / 2);
  ctx.fillText(fitText(ctx, lines.title, Math.max(80, rightWidth)), rightX, titleY);

  if (recipeLines.length) {
    ctx.font = `500 ${metrics.recipeSize}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    let lineY = titleY + metrics.titleSize + Math.round(14 * metrics.scale);
    for (const line of recipeLines) {
      const pieces = line.map((token) => ({
        token,
        width: metrics.dot + Math.round(6 * metrics.scale) + ctx.measureText(token.label).width,
      }));
      const total = pieces.reduce((sum, piece) => sum + piece.width, 0) + Math.max(0, pieces.length - 1) * Math.round(12 * metrics.scale);
      let cursor = rightX - total;
      pieces.forEach((piece, index) => {
        ctx.beginPath();
        ctx.fillStyle = piece.token.hex;
        ctx.arc(cursor + metrics.dot / 2, lineY, metrics.dot / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(16, 20, 24, 0.18)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#3d4650";
        ctx.textAlign = "left";
        ctx.fillText(piece.token.label, cursor + metrics.dot + Math.round(6 * metrics.scale), lineY);
        cursor += piece.width;
        if (index < pieces.length - 1) {
          ctx.fillStyle = "#8a929b";
          ctx.fillText("·", cursor + Math.round(3 * metrics.scale), lineY);
          cursor += Math.round(12 * metrics.scale);
        }
      });
      lineY += Math.round(metrics.recipeSize + 6 * metrics.scale);
    }
  }

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  return canvas;
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Couldn't export the snapshot."));
      }, "image/png");
    } catch (error) {
      reject(error instanceof Error ? error : new Error("Couldn't export the snapshot."));
    }
  });
}

export function triggerPngDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function downloadBrandedSnapshot(options: {
  source: HTMLCanvasElement;
  company: SnapshotCompany;
  finish: SnapshotFinish;
}): Promise<string> {
  const filename = snapshotFilename(options.company.slug, options.finish);
  try {
    const canvas = await composeBrandedSnapshot(options);
    const blob = await canvasToPngBlob(canvas);
    triggerPngDownload(blob, filename);
    return filename;
  } catch {
    const fallback = await composeBrandedSnapshot({ ...options, logo: null });
    const blob = await canvasToPngBlob(fallback);
    triggerPngDownload(blob, filename);
    return filename;
  }
}
