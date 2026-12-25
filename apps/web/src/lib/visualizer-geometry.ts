/** Perspective helpers matching the approved OpenCV floor pipeline. */

export type Point = [number, number];
export type Quad = [Point, Point, Point, Point];
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export function lineY(p: Point, q: Point, x: number): number {
  return p[1] + ((q[1] - p[1]) * (x - p[0])) / (q[0] - p[0]);
}

export function lineX(p: Point, q: Point, y: number): number {
  return p[0] + ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]);
}

/** Homography that maps src quad to dst quad. Order is consistent around the quad. */
export function getPerspectiveTransform(src: Quad, dst: Quad): Mat3 {
  const a: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = src[i]!;
    const [u, v] = dst[i]!;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve8(a, b);
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
}

export function invertMat3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = c * h - b * i;
  const C = b * f - c * e;
  const D = f * g - d * i;
  const E = a * i - c * g;
  const F = c * d - a * f;
  const G = d * h - e * g;
  const H = b * g - a * h;
  const I = a * e - b * d;
  const det = a * A + b * D + c * G;
  if (Math.abs(det) < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const inv = 1 / det;
  return [A * inv, B * inv, C * inv, D * inv, E * inv, F * inv, G * inv, H * inv, I * inv];
}

export function applyHomography(m: Mat3, x: number, y: number): Point {
  const w = m[6]! * x + m[7]! * y + m[8]!;
  const iw = Math.abs(w) < 1e-12 ? 0 : 1 / w;
  return [(m[0]! * x + m[1]! * y + m[2]!) * iw, (m[3]! * x + m[4]! * y + m[5]!) * iw];
}

function solve8(matrix: number[][], rhs: number[]): number[] {
  const n = 8;
  const m = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    }
    [m[col], m[pivot]] = [m[pivot]!, m[col]!];
    const diag = m[col]![col]!;
    if (Math.abs(diag) < 1e-12) continue;
    for (let j = col; j <= n; j += 1) m[col]![j]! /= diag;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = m[row]![col]!;
      for (let j = col; j <= n; j += 1) m[row]![j]! -= factor * m[col]![j]!;
    }
  }
  return m.map((row) => row[n]!);
}

export const GARAGE_WALLS = {
  LT: [[0, 507.7], [146, 466.0]] as [Point, Point],
  LB: [[0, 561.0], [146, 503.0]] as [Point, Point],
  LT2: [[219, 444.0], [250, 435.5]] as [Point, Point],
  LB2: [[219, 477.5], [250, 472.0]] as [Point, Point],
  RT: [[1054, 438.0], [1279, 510.0]] as [Point, Point],
  RB: [[1054, 469.0], [1279, 558.0]] as [Point, Point],
  BACK_L: 250,
  BACK_R: 1054,
  BACK_TOP: 435.3,
  BACK_BOT: 470.5,
  STEM_IN: 5,
};

export const GARAGE_STEM_POLYGONS = {
  left: [
    [
      [0, 507.7],
      [145.5, 466.14],
      [145.5, 503.2],
      [0, 561.0],
    ],
    [
      [219.0, 444.0],
      [250.0, 435.5],
      [250.0, 472.0],
      [219.0, 477.5],
    ],
  ] as Point[][],
  back: [
    [
      [250.0, 435.3],
      [303.0, 435.3],
      [303.0, 470.5],
      [250.0, 470.5],
    ],
    [
      [989.0, 435.3],
      [1054.0, 435.3],
      [1054.0, 470.5],
      [989.0, 470.5],
    ],
  ] as Point[][],
  right: [
    [
      [1054.0, 438.0],
      [1279.0, 510.0],
      [1279.0, 558.0],
      [1054.0, 469.0],
    ],
  ] as Point[][],
};
