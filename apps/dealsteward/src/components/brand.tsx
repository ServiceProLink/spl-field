export function pushToast(message: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("ds-toast", { detail: message }));
}

export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="8" fill="#0f6e62" />
      <path d="M8 18.5 16 9.5l8 9" fill="none" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
      <path d="M12.5 18.5h7V23h-7z" fill="#fff" />
    </svg>
  );
}

/** Illustrated marks for the five sample people. Not photographs. */
export function PersonaFace({ name, size = 32 }: { name: string; size?: number }) {
  const key = name.toLowerCase();
  const palette = key.includes("maya")
    ? ["#0f6e62", "#f3d2b5", "#1c2430"]
    : key.includes("taylor")
      ? ["#1c4b86", "#f0c9a0", "#2a2118"]
      : key.includes("jordan")
        ? ["#7a5410", "#e8b892", "#3a2a1a"]
        : key.includes("priya")
          ? ["#5a3d84", "#f0c2a0", "#241828"]
          : key.includes("luis")
            ? ["#0d6b3c", "#e7b48a", "#1c2418"]
            : null;
  if (!palette) {
    const letter = name.trim().slice(0, 1).toUpperCase() || "?";
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
        <rect width="32" height="32" rx="16" fill="#e7eeec" />
        <text x="16" y="21" textAnchor="middle" fontSize="13" fontFamily="sans-serif" fill="#0c5c52">{letter}</text>
      </svg>
    );
  }
  const [coat, skin, hair] = palette;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="16" fill={coat} />
      <circle cx="16" cy="14" r="6" fill={skin} />
      <path d="M10 13c1-4 4-6 6-6s5 2 6 6" fill={hair} />
      <path d="M8 28c1.5-5 4.5-7 8-7s6.5 2 8 7" fill={skin} />
    </svg>
  );
}
