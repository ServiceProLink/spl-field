/** Clamp devicePixelRatio to 1..3 and keep the drawing buffer under ~9.4 megapixels. */
export const MAX_DRAWING_PIXELS = 9_400_000;

export function clampedPixelRatio(cssWidth: number, cssHeight: number, devicePixelRatio = 1): number {
  const width = Math.max(1, cssWidth);
  const height = Math.max(1, cssHeight);
  const dpr = Math.min(3, Math.max(1, devicePixelRatio || 1));
  const pixels = width * height * dpr * dpr;
  if (pixels <= MAX_DRAWING_PIXELS) return dpr;
  return Math.max(1, Math.sqrt(MAX_DRAWING_PIXELS / (width * height)));
}

export function drawingBufferSize(cssWidth: number, cssHeight: number, devicePixelRatio = 1): { width: number; height: number; pixelRatio: number } {
  const pixelRatio = clampedPixelRatio(cssWidth, cssHeight, devicePixelRatio);
  return {
    pixelRatio,
    width: Math.max(1, Math.round(cssWidth * pixelRatio)),
    height: Math.max(1, Math.round(cssHeight * pixelRatio)),
  };
}
