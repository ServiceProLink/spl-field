import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { PUBLIC_VISUALIZER_HEADER, isCustomVisualizerHostname, isVisualizerStaticPath } from "@/lib/public-visualizer-host";

function apiOrigin(): string {
  return (process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:4310").replace(/\/$/, "");
}

function requestHost(request: NextRequest): string {
  return request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
}

function withVisualizerHeader(request: NextRequest, slug: string) {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(PUBLIC_VISUALIZER_HEADER, slug);
  return { request: { headers: requestHeaders } };
}

/** Custom visualizer hostnames rewrite onto the company's public /v/<slug> page. */
export async function proxy(request: NextRequest) {
  const hostHeader = requestHost(request);
  if (!isCustomVisualizerHostname(hostHeader)) {
    return NextResponse.next();
  }
  const pathname = request.nextUrl.pathname;
  if (isVisualizerStaticPath(pathname)) {
    return NextResponse.next();
  }
  try {
    const host = hostHeader.split(",")[0]?.trim().split(":")[0]?.toLowerCase() || "";
    const response = await fetch(`${apiOrigin()}/public/visualizer/resolve?host=${encodeURIComponent(host)}`, { cache: "no-store" });
    if (!response.ok) return NextResponse.next();
    const data = (await response.json()) as { slug?: string };
    if (!data.slug) return NextResponse.next();
    const init = withVisualizerHeader(request, data.slug);
    if (pathname === "/" || pathname === "") {
      const url = request.nextUrl.clone();
      url.pathname = `/v/${data.slug}`;
      return NextResponse.rewrite(url, init);
    }
    if (pathname === `/v/${data.slug}` || pathname.startsWith(`/v/${data.slug}/`)) {
      return NextResponse.next(init);
    }
    // Keep the white-label host on this company's visualizer, including /login and /demo.
    const home = request.nextUrl.clone();
    home.pathname = "/";
    home.search = "";
    return NextResponse.redirect(home);
  } catch {
    return NextResponse.next();
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
