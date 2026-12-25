/** Original organic vinyl-flake silhouettes generated from seeded irregular polygons. */

export type FlakePoint = [number, number];

function hash32(n: number): number {
  let h = Math.imul(n | 0, 374761393) + 668265263;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function unit(seed: number): number {
  return (hash32(seed) % 10000) / 10000;
}

/** Build one jagged closed chip outline in local -1..1 space. */
export function buildFlakeSilhouette(index: number): FlakePoint[] {
  const verts = 8 + (hash32(index * 17 + 3) % 7);
  const points: FlakePoint[] = [];
  for (let i = 0; i < verts; i += 1) {
    const angle = (i / verts) * Math.PI * 2 + (unit(index * 91 + i) - 0.5) * 0.38;
    const jag = 0.58 + unit(index * 53 + i * 7) * 0.42;
    const dent = unit(index * 19 + i * 13) > 0.78 ? 0.72 : 1;
    const stretchX = 0.82 + unit(index * 29) * 0.36;
    const stretchY = 0.78 + unit(index * 41) * 0.4;
    points.push([Math.cos(angle) * jag * dent * stretchX, Math.sin(angle) * jag * dent * stretchY]);
  }
  return points;
}

export function buildFlakeSilhouettes(count = 18): FlakePoint[][] {
  const n = Math.max(15, Math.min(20, count));
  return Array.from({ length: n }, (_, index) => buildFlakeSilhouette(index + 1));
}

export function rotateScalePoint(point: FlakePoint, angle: number, scaleX: number, scaleY: number): FlakePoint {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const x = point[0] * scaleX;
  const y = point[1] * scaleY;
  return [x * c - y * s, x * s + y * c];
}
