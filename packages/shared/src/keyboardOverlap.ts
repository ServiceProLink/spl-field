/**
 * How many points of the bottom of a container the on-screen keyboard covers (Dec 10 2026 team chat fix).
 * containerY / containerHeight are in window coordinates, keyboardTop is where the keyboard starts (its screenY).
 * 0 when the container already ends above the keyboard (the window was resized), so padding is never added twice.
 */
export function keyboardOverlap(containerY: number, containerHeight: number, keyboardTop: number): number {
  if (![containerY, containerHeight, keyboardTop].every(Number.isFinite)) return 0;
  return Math.max(0, Math.round(containerY + containerHeight - keyboardTop));
}
