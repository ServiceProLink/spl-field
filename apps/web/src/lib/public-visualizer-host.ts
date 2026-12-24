/** Hostnames that always serve the ServiceProLink app, never a company visualizer. */
const APP_HOSTS = new Set(["localhost", "127.0.0.1"]);

export const PUBLIC_VISUALIZER_HEADER = "x-spl-public-visualizer";

export function hostnameFromHostHeader(hostHeader: string | null | undefined): string {
  return (hostHeader || "").split(",")[0]?.trim().split(":")[0]?.toLowerCase() || "";
}

/** Custom visualizer domains such as visualizer.fortress-flooring.com. */
export function isCustomVisualizerHostname(hostHeader: string | null | undefined): boolean {
  const host = hostnameFromHostHeader(hostHeader);
  if (!host || APP_HOSTS.has(host)) return false;
  if (host.endsWith(".fly.dev") || host.endsWith(".serviceprolink.io") || host === "serviceprolink.io") return false;
  return true;
}

export function isVisualizerStaticPath(pathname: string): boolean {
  return (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/visualizer/") ||
    pathname.startsWith("/flake/") ||
    pathname === "/favicon.ico" ||
    /\.[a-zA-Z0-9]+$/.test(pathname)
  );
}
