import { LiveGhlClient } from "./live";
import { MockGhlClient } from "./mock";
import type { GhlClient } from "./types";

export function createGhlClient(customFieldIds?: Record<string, string>): GhlClient {
  const mode = (process.env.GHL_MODE || "mock").toLowerCase();
  if (mode !== "live") return new MockGhlClient();
  if (process.env.NODE_ENV === "test" && process.env.GHL_ALLOW_LIVE_TEST_DOUBLE !== "1") {
    throw new Error("Refusing to create a live GHL client during tests. Leave GHL_MODE unset or set it to mock.");
  }
  const token = process.env.GHL_PIT || "";
  const locationId = process.env.GHL_LOCATION_ID || "";
  if (!token || !locationId) {
    throw new Error("GHL_MODE=live requires GHL_PIT and GHL_LOCATION_ID. The API stays on the mock client until both are set.");
  }
  return new LiveGhlClient({ token, locationId, customFieldIds });
}

export function ghlMode(): "mock" | "live" {
  return (process.env.GHL_MODE || "mock").toLowerCase() === "live" ? "live" : "mock";
}
