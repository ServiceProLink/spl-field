export type SnapshotBrand = {
  companyName: string;
  phone: string | null;
  blendLabel: string;
  logoUrl?: string | null;
};

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) current = next;
    else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [text];
}

export function footerHeightForWidth(width: number): number {
  return width < 520 ? 92 : 72;
}

/** Stamp a Fortress footer onto a snapshot without cropping text on narrow exports. */
export function stampBrandedFooter(source: HTMLCanvasElement, brand: SnapshotBrand): HTMLCanvasElement {
  const width = source.width;
  const height = source.height;
  const footer = footerHeightForWidth(width);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height + footer;
  const ctx = canvas.getContext("2d");
  if (!ctx) return source;
  ctx.drawImage(source, 0, 0);
  ctx.fillStyle = "#1b2026";
  ctx.fillRect(0, height, width, footer);
  ctx.fillStyle = "#ff7a1a";
  ctx.fillRect(0, height, width, 4);

  const pad = Math.max(12, Math.round(width * 0.02));
  const maxText = width - pad * 2;
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 ${width < 520 ? 15 : 18}px Barlow, Inter, sans-serif`;
  const name = brand.companyName || "Fortress Floor Coatings";
  ctx.fillText(name, pad, height + (width < 520 ? 28 : 30), maxText);

  ctx.font = `500 ${width < 520 ? 12 : 13}px Inter, sans-serif`;
  ctx.fillStyle = "#d5dbe1";
  const phone = brand.phone || "";
  if (phone) ctx.fillText(phone, pad, height + (width < 520 ? 48 : 50), maxText);

  ctx.fillStyle = "#f4f1ea";
  const blendLines = wrapText(ctx, brand.blendLabel, maxText);
  const blendY = height + (width < 520 ? 68 : 50);
  const blendX = phone && width >= 520 ? Math.min(width - pad, pad + ctx.measureText(phone).width + 24) : pad;
  blendLines.slice(0, 2).forEach((line, index) => {
    ctx.fillText(line, width < 520 ? pad : blendX, blendY + index * 16, maxText);
  });
  return canvas;
}

export function canvasToPng(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/png");
}
