import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

function apiOrigin(): string {
  return (process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:4310").replace(/\/$/, "");
}

/** Custom visualizer hostnames rewrite onto the company's public /v/<slug> page. */
export async function proxy(request: NextRequest) {
  const host = (request.headers.get("host") || "").split(":")[0]?.toLowerCase() || "";
  if (!host || LOCAL_HOSTS.has(host) || host.endsWith(".fly.dev") || host.endsWith("serviceprolink.io")) {
    return NextResponse.next();
  }
  if (request.nextUrl.pathname.startsWith("/_next") || request.nextUrl.pathname.startsWith("/visualizer/") || request.nextUrl.pathname.startsWith("/flake/")) {
    return NextResponse.next();
  }
  try {
    const response = await fetch(`${apiOrigin()}/public/visualizer/resolve?host=${encodeURIComponent(host)}`, { cache: "no-store" });
    if (!response.ok) return NextResponse.next();
    const data = (await response.json()) as { slug?: string };
    if (!data.slug) return NextResponse.next();
    if (request.nextUrl.pathname === "/" || request.nextUrl.pathname === "") {
      const url = request.nextUrl.clone();
      url.pathname = `/v/${data.slug}`;
      return NextResponse.rewrite(url);
    }
  } catch {
    return NextResponse.next();
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
