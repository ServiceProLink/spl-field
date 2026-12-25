import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isPublicPath } from "./api";
import { hostnameFromHostHeader, isCustomVisualizerHostname, isVisualizerStaticPath } from "./public-visualizer-host";

test("app paths stay public or signed-in the same way on ServiceProLink hosts", () => {
  assert.equal(isPublicPath("/login"), true);
  assert.equal(isPublicPath("/demo"), true);
  assert.equal(isPublicPath("/v/fortress"), true);
  assert.equal(isPublicPath("/v/fortress/quote"), true);
  assert.equal(isPublicPath("/m/abc"), true);
  assert.equal(isPublicPath("/co/abc"), true);
  assert.equal(isPublicPath("/unsubscribe/abc"), true);
  assert.equal(isPublicPath("/"), false);
  assert.equal(isPublicPath("/", "serviceprolink-web.fly.dev"), false);
  assert.equal(isPublicPath("/", "localhost"), false);
  assert.equal(isPublicPath("/schedule", "serviceprolink-web.fly.dev"), false);
});

test("custom visualizer hosts treat / as a public visualizer path", () => {
  assert.equal(isCustomVisualizerHostname("visualizer.fortress-flooring.com"), true);
  assert.equal(isCustomVisualizerHostname("visualizer.fortress-flooring.com:443"), true);
  assert.equal(hostnameFromHostHeader("Visualizer.Fortress-Flooring.com:443"), "visualizer.fortress-flooring.com");
  assert.equal(isPublicPath("/", "visualizer.fortress-flooring.com"), true);
  assert.equal(isPublicPath("/?embed=1", "visualizer.fortress-flooring.com"), true);
  assert.equal(isPublicPath("/v/fortress", "visualizer.fortress-flooring.com"), true);
  assert.equal(isPublicPath("/login", "visualizer.fortress-flooring.com"), true);
  assert.equal(isVisualizerStaticPath("/visualizer/rooms/2car-garage.jpg"), true);
  assert.equal(isVisualizerStaticPath("/flake/granite.jpg"), true);
  assert.equal(isVisualizerStaticPath("/"), false);
});

test("root layout never wraps a custom visualizer host in the ServiceProLink shell", () => {
  const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
  const shell = readFileSync(new URL("../components/shell.tsx", import.meta.url), "utf8");
  const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  assert.match(layout, /isCustomVisualizerHostname/);
  assert.match(layout, /publicVisualizer \? children : <Shell/);
  assert.match(shell, /isPublicPath\(path, publicHost\)/);
  assert.match(shell, /isCustomVisualizerHostname\(publicHost\)/);
  assert.match(proxy, /NextResponse\.rewrite/);
  assert.match(proxy, /PUBLIC_VISUALIZER_HEADER/);
});
