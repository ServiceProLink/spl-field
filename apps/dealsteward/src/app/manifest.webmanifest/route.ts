/**
 * Web app manifest for the installable DealSteward app.
 * Served only when DEALSTEWARD_PWA=1 on the DealSteward web server; otherwise 404.
 */
export const dynamic = "force-dynamic";

export function GET() {
  if (process.env.DEALSTEWARD_PWA !== "1") {
    return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const manifest = {
    id: "/",
    name: "DealSteward",
    short_name: "DealSteward",
    description: "Seller leads, deals, and client messages for Florida real estate agents.",
    start_url: "/m/leads",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f4f5f7",
    theme_color: "#0f6e62",
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Lead inbox", url: "/m/leads", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Lead alerts", url: "/m/notifications", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-cache" },
  });
}
