/**
 * Depth-driven floor plane, perspective quad, and contact ambient occlusion.
 * Depth Anything V2 emits relative inverse depth (higher = closer).
 */
import type { FloorQuad } from "@serviceprolink/shared";

export type DepthFloorFit = {
  quad: FloorQuad;
  horizonY: number;
  contactAo: Float32Array;
  inlierRatio: number;
};

type Vec3 = { x: number; y: number; z: number };
type Plane = { nx: number; ny: number; nz: number; d: number };

const FOCAL_SCALE = 0.92;

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function disparityToDepth(disp: number): number {
  return 1 / Math.max(disp, 1e-3);
}

function unproject(x: number, y: number, disp: number, width: number, height: number): Vec3 {
  const z = disparityToDepth(disp);
  const f = FOCAL_SCALE * Math.max(width, height);
  return {
    x: ((x - width / 2) / f) * z,
    y: ((y - height / 2) / f) * z,
    z,
  };
}

function planeFromPoints(a: Vec3, b: Vec3, c: Vec3): Plane | null {
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const uz = b.z - a.z;
  const vx = c.x - a.x;
  const vy = c.y - a.y;
  const vz = c.z - a.z;
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const norm = Math.hypot(nx, ny, nz);
  if (norm < 1e-8) return null;
  nx /= norm;
  ny /= norm;
  nz /= norm;
  if (ny > 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  return { nx, ny, nz, d: -(nx * a.x + ny * a.y + nz * a.z) };
}

function planeDistance(plane: Plane, p: Vec3): number {
  return Math.abs(plane.nx * p.x + plane.ny * p.y + plane.nz * p.z + plane.d);
}

function sampleFloorPoints(
  mask: Float32Array,
  depth: Float32Array,
  width: number,
  height: number,
  limit: number,
): Vec3[] {
  const hits: number[] = [];
  for (let p = 0; p < mask.length; p += 1) {
    if (mask[p]! > 0.5 && depth[p]! > 1e-3) hits.push(p);
  }
  if (!hits.length) return [];
  const step = Math.max(1, Math.floor(hits.length / limit));
  const points: Vec3[] = [];
  for (let i = 0; i < hits.length; i += step) {
    const p = hits[i]!;
    points.push(unproject(p % width, (p / width) | 0, depth[p]!, width, height));
  }
  return points;
}

function ransacPlane(points: Vec3[], threshold: number): { plane: Plane; inliers: Vec3[] } | null {
  if (points.length < 24) return null;
  let best: Vec3[] = [];
  let bestPlane: Plane | null = null;
  const trials = Math.min(80, points.length * 2);
  for (let t = 0; t < trials; t += 1) {
    const i = (t * 17 + 3) % points.length;
    const j = (t * 31 + 11) % points.length;
    const k = (t * 47 + 19) % points.length;
    if (i === j || i === k || j === k) continue;
    const plane = planeFromPoints(points[i]!, points[j]!, points[k]!);
    if (!plane) continue;
    const inliers = points.filter((p) => planeDistance(plane, p) <= threshold);
    if (inliers.length > best.length) {
      best = inliers;
      bestPlane = plane;
    }
  }
  if (!bestPlane || best.length < Math.max(18, points.length * 0.28)) return null;
  return { plane: bestPlane, inliers: best };
}

function refitPlane(inliers: Vec3[]): Plane | null {
  if (inliers.length < 12) return null;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of inliers) {
    cx += p.x;
    cy += p.y;
    cz += p.z;
  }
  cx /= inliers.length;
  cy /= inliers.length;
  cz /= inliers.length;
  let xx = 0;
  let xy = 0;
  let xz = 0;
  let yy = 0;
  let yz = 0;
  let zz = 0;
  for (const p of inliers) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const dz = p.z - cz;
    xx += dx * dx;
    xy += dx * dy;
    xz += dx * dz;
    yy += dy * dy;
    yz += dy * dz;
    zz += dz * dz;
  }
  // Smallest-eigenvector via a few inverse-iteration steps on the covariance.
  let nx = 0;
  let ny = -1;
  let nz = 0.15;
  for (let iter = 0; iter < 12; iter += 1) {
    const ax = xx * nx + xy * ny + xz * nz;
    const ay = xy * nx + yy * ny + yz * nz;
    const az = xz * nx + yz * ny + zz * nz;
    // Shift so the smallest eigenvalue becomes dominant after inversion-like update.
    nx = nx - 0.35 * ax;
    ny = ny - 0.35 * ay;
    nz = nz - 0.35 * az;
    const n = Math.hypot(nx, ny, nz) || 1;
    nx /= n;
    ny /= n;
    nz /= n;
  }
  if (ny > 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  return { nx, ny, nz, d: -(nx * cx + ny * cy + nz * cz) };
}

export function horizonFromPlane(plane: Plane, width: number, height: number): number {
  const f = FOCAL_SCALE * Math.max(width, height);
  if (Math.abs(plane.ny) < 1e-4) return Math.floor(height * 0.42);
  // Camera Y points down, so a downward pitch puts the horizon above the image center.
  const y = height / 2 + (f * plane.nz) / plane.ny;
  return clamp(y, -height * 0.2, height * 0.72);
}

/** Inverse depth on a ground plane is nearly linear in image y. */
export function horizonFromDisparity(mask: Float32Array, depth: Float32Array, width: number, height: number): number | null {
  let sw = 0;
  let sy = 0;
  let sd = 0;
  let syy = 0;
  let syd = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const p = y * width + x;
      if (mask[p]! < 0.5) continue;
      const d = depth[p]!;
      sw += 1;
      sy += y;
      sd += d;
      syy += y * y;
      syd += y * d;
    }
  }
  if (sw < 24) return null;
  const denom = sw * syy - sy * sy;
  if (Math.abs(denom) < 1e-6) return null;
  const b = (sw * syd - sy * sd) / denom;
  const a = (sd - b * sy) / sw;
  if (b <= 1e-4) return null;
  const far = Math.max(0.08, a + b * 0);
  const y = (far * 0.35 - a) / b;
  if (!Number.isFinite(y)) return null;
  return clamp(y, -height * 0.15, height * 0.7);
}

function rowSpan(mask: Float32Array, width: number, y: number): { left: number; right: number; hits: number; span: number } {
  let left = width - 1;
  let right = 0;
  let hits = 0;
  const yy = clamp(Math.round(y), 0, Math.floor(mask.length / width) - 1);
  for (let x = 0; x < width; x += 1) {
    if (mask[yy * width + x]! > 0.45) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      hits += 1;
    }
  }
  return { left, right, hits, span: right > left ? right - left : 0 };
}

function firstFloorY(mask: Float32Array, width: number, height: number, x0: number, x1: number): number {
  for (let y = 0; y < height; y += 1) {
    let hits = 0;
    for (let x = x0; x < x1; x += 1) if (mask[y * width + x]! > 0.45) hits += 1;
    if (hits > Math.max(2, (x1 - x0) / 14)) return y;
  }
  return Math.floor(height * 0.55);
}

function lastFloorY(mask: Float32Array, width: number, height: number): number {
  for (let y = height - 1; y >= 0; y -= 1) {
    let hits = 0;
    for (let x = 0; x < width; x += 2) if (mask[y * width + x]! > 0.45) hits += 1;
    if (hits > width / 18) return y;
  }
  return height - 1;
}

function intersectLines(
  a1: [number, number],
  a2: [number, number],
  b1: [number, number],
  b2: [number, number],
): [number, number] | null {
  const d = (a1[0] - a2[0]) * (b1[1] - b2[1]) - (a1[1] - a2[1]) * (b1[0] - b2[0]);
  if (Math.abs(d) < 1e-6) return null;
  const t = ((a1[0] - b1[0]) * (b1[1] - b2[1]) - (a1[1] - b1[1]) * (b1[0] - b2[0])) / d;
  return [a1[0] + t * (a2[0] - a1[0]), a1[1] + t * (a2[1] - a1[1])];
}

function lineXAtY(p1: [number, number], p2: [number, number], y: number): number {
  const dy = p2[1] - p1[1];
  if (Math.abs(dy) < 1e-3) return (p1[0] + p2[0]) / 2;
  const t = (y - p1[1]) / dy;
  return p1[0] + t * (p2[0] - p1[0]);
}

export function fitFloorQuadFromDepth(
  mask: Float32Array,
  depth: Float32Array,
  width: number,
  height: number,
  fallback: FloorQuad,
): DepthFloorFit {
  const contactAo = buildContactAo(mask, depth, width, height);
  const zs: number[] = [];
  for (let p = 0; p < mask.length; p += 4) {
    if (mask[p]! > 0.5) zs.push(disparityToDepth(depth[p]!));
  }
  const zMed = Math.max(0.05, median(zs));
  const points = sampleFloorPoints(mask, depth, width, height, 1800);
  const ransac = ransacPlane(points, Math.max(0.018, zMed * 0.045));
  const plane = ransac ? refitPlane(ransac.inliers) ?? ransac.plane : null;
  const inlierRatio = ransac ? ransac.inliers.length / Math.max(1, points.length) : 0;
  const disparityHorizon = horizonFromDisparity(mask, depth, width, height);
  const planeHorizon = plane ? horizonFromPlane(plane, width, height) : null;
  const horizonY = disparityHorizon ?? planeHorizon ?? fallback.quadImage[0][1] - height * 0.08;

  const frontY = lastFloorY(mask, width, height);
  const leftBackY = firstFloorY(mask, width, height, 0, Math.floor(width / 2));
  const rightBackY = firstFloorY(mask, width, height, Math.floor(width / 2), width);
  let backY = Math.min(leftBackY, rightBackY);
  if (Number.isFinite(horizonY) && backY < horizonY) {
    backY = Math.round(horizonY + Math.max(3, height * 0.008));
  }
  backY = clamp(backY, 0, Math.max(0, frontY - 8));

  const back = rowSpan(mask, width, backY);
  const front = rowSpan(mask, width, frontY);
  const leftBack: [number, number] = [back.span >= 8 ? back.left : fallback.quadImage[0][0], leftBackY];
  const rightBack: [number, number] = [back.span >= 8 ? back.right : fallback.quadImage[1][0], rightBackY];
  const rightFront: [number, number] = [front.span >= 8 ? front.right : fallback.quadImage[2][0], frontY];
  const leftFront: [number, number] = [front.span >= 8 ? front.left : fallback.quadImage[3][0], frontY];

  const vp = intersectLines(leftFront, leftBack, rightFront, rightBack);
  let quad: FloorQuad;
  if (vp && vp[1] < backY - 2 && inlierRatio >= 0.28) {
    const yBack = backY;
    const leftX = lineXAtY(vp, leftFront, yBack);
    const rightX = lineXAtY(vp, rightFront, yBack);
    quad = {
      quadImage: [
        [clamp(leftX, -width * 0.35, width * 0.55), yBack],
        [clamp(rightX, width * 0.45, width * 1.35), yBack],
        [rightFront[0], frontY],
        [leftFront[0], frontY],
      ],
      worldInches: worldFromQuad(width, height, yBack, frontY, Math.max(40, rightX - leftX), Math.max(40, rightFront[0] - leftFront[0])),
    };
  } else {
    quad = {
      quadImage: [
        [leftBack[0], backY],
        [rightBack[0], backY],
        [rightFront[0], frontY],
        [leftFront[0], frontY],
      ],
      worldInches: worldFromQuad(width, height, backY, frontY, Math.max(40, rightBack[0] - leftBack[0]), Math.max(40, rightFront[0] - leftFront[0])),
    };
  }

  if (!quadLooksValid(quad, width, height)) {
    return { quad: fallback, horizonY: fallback.quadImage[0][1], contactAo, inlierRatio };
  }
  return { quad, horizonY, contactAo, inlierRatio };
}

function worldFromQuad(
  width: number,
  height: number,
  backY: number,
  frontY: number,
  backWidth: number,
  frontWidth: number,
): { width: number; depth: number } {
  const foreshorten = clamp(frontWidth / Math.max(backWidth, 1), 1.05, 3.4);
  const imageDepth = Math.max(24, frontY - backY);
  const depth = clamp(240 * (imageDepth / Math.max(backWidth, 1)) * 0.55 * Math.sqrt(foreshorten), 120, 420);
  void width;
  void height;
  return { width: 240, depth };
}

function quadLooksValid(quad: FloorQuad, width: number, height: number): boolean {
  const [bl, br, fr, fl] = quad.quadImage;
  if (br[0] - bl[0] < width * 0.12) return false;
  if (fr[0] - fl[0] < width * 0.18) return false;
  if (Math.min(fr[1], fl[1]) - Math.max(bl[1], br[1]) < height * 0.08) return false;
  if (bl[1] > height * 0.92 || br[1] > height * 0.92) return false;
  return true;
}

function distanceFromSeeds(seeds: Uint8Array, width: number, height: number): Float32Array {
  const dist = new Float32Array(width * height);
  dist.fill(1e6);
  for (let p = 0; p < seeds.length; p += 1) if (seeds[p]) dist[p] = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = y * width + x;
      if (x > 0) dist[p] = Math.min(dist[p]!, dist[p - 1]! + 1);
      if (y > 0) dist[p] = Math.min(dist[p]!, dist[p - width]! + 1);
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      const p = y * width + x;
      if (x + 1 < width) dist[p] = Math.min(dist[p]!, dist[p + 1]! + 1);
      if (y + 1 < height) dist[p] = Math.min(dist[p]!, dist[p + width]! + 1);
    }
  }
  return dist;
}

/** Soft contact AO in 0–1, where 1 is the darkest wall/object contact. */
export function buildContactAo(mask: Float32Array, depth: Float32Array | null, width: number, height: number): Float32Array {
  const seeds = new Uint8Array(width * height);
  const neighbors = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const p = y * width + x;
      if (mask[p]! < 0.45) continue;
      let edge = false;
      let closer = false;
      const here = depth ? depth[p]! : 0;
      for (const [ox, oy] of neighbors) {
        const np = (y + oy) * width + (x + ox);
        if (mask[np]! >= 0.45) continue;
        edge = true;
        if (depth && depth[np]! > here + 0.08) closer = true;
      }
      if (edge) seeds[p] = closer || !depth ? 2 : 1;
    }
  }
  const dist = distanceFromSeeds(seeds, width, height);
  const ao = new Float32Array(width * height);
  const sigma = Math.max(5, Math.round(Math.min(width, height) * 0.012));
  for (let p = 0; p < ao.length; p += 1) {
    if (mask[p]! < 0.08) continue;
    const falloff = Math.exp(-dist[p]! / sigma);
    ao[p] = clamp(falloff * (depth ? 0.92 : 0.7), 0, 1);
  }
  return ao;
}

export function upsampleDepth(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  if (sw === dw && sh === dh) return src;
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y += 1) {
    const fy = ((y + 0.5) * sh) / dh - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
    const y1 = Math.max(0, Math.min(sh - 1, y0 + 1));
    const wy = Math.max(0, Math.min(1, fy - y0));
    for (let x = 0; x < dw; x += 1) {
      const fx = ((x + 0.5) * sw) / dw - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx)));
      const x1 = Math.max(0, Math.min(sw - 1, x0 + 1));
      const wx = Math.max(0, Math.min(1, fx - x0));
      const v00 = src[y0 * sw + x0]!;
      const v01 = src[y0 * sw + x1]!;
      const v10 = src[y1 * sw + x0]!;
      const v11 = src[y1 * sw + x1]!;
      out[y * dw + x] = (v00 * (1 - wx) + v01 * wx) * (1 - wy) + (v10 * (1 - wx) + v11 * wx) * wy;
    }
  }
  return out;
}
