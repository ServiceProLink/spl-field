/** Harbor Navy (Dec 5, 2026): deep navy + safety orange. High contrast for outdoor use. */
export const colors = {
  ink: "#0e1c33",
  muted: "#4d5d73",
  paper: "#f3f5f8",
  panel: "#ffffff",
  line: "#d5dce6",
  navy: "#0e1c33",
  navyMuted: "#9aacc4",
  navySoft: "#1b2c48",
  accent: "#ff7a1a",
  /** Orange text on white/paper (darker so it stays readable in sun). */
  accentText: "#b34f00",
  /** Text and icons on an orange fill. */
  onAccent: "#0e1c33",
  tint: "#fff1e6",
  white: "#ffffff",
  attention: "#c81e1e",
  complete: "#0f7a4a",
};

/** Barlow for titles, Inter for everything else. Loaded in App.tsx with expo-font. */
export const fonts = {
  display: "Barlow_800ExtraBold",
  displayBold: "Barlow_700Bold",
  body: "Inter_400Regular",
  medium: "Inter_500Medium",
  semibold: "Inter_600SemiBold",
  bold: "Inter_700Bold",
};

/** Content never stretches wider than this on iPad / tablets. */
export const MAX_CONTENT_WIDTH = 760;

/**
 * Layout for list screens: phones get one column, iPad portrait two, iPad landscape three
 * (content capped and centered so nothing stretches edge to edge).
 */
export function listLayout(width: number): { maxWidth: number; columns: number } {
  if (width >= 1200) return { maxWidth: 1100, columns: 3 };
  if (width >= 700) return { maxWidth: MAX_CONTENT_WIDTH, columns: 2 };
  return { maxWidth: MAX_CONTENT_WIDTH, columns: 1 };
}
