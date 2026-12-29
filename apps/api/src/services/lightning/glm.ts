/**
 * NOAA GOES GLM-L2-LCFA flash reader. Files are public NetCDF-4 on the NOAA Open Data buckets
 * (noaa-goes19 East, noaa-goes18 West). No Blitzortung / LightningMaps data is used.
 */
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LightningFlash } from "@serviceprolink/shared";

const GOES_EPOCH_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
const SATELLITES = [
  { id: "19", bucket: "noaa-goes19" },
  { id: "18", bucket: "noaa-goes18" },
] as const;

export type GlmFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

function utcParts(date: Date) {
  const year = date.getUTCFullYear();
  const start = Date.UTC(year, 0, 0);
  const doy = Math.floor((Date.UTC(year, date.getUTCMonth(), date.getUTCDate()) - start) / 86_400_000);
  return { year, doy: String(doy).padStart(3, "0"), hour: String(date.getUTCHours()).padStart(2, "0") };
}

function keysFromListXml(xml: string): { keys: string[]; next: string | null } {
  const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((match) => match[1]!).filter((key) => key.endsWith(".nc"));
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const token = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] ?? null;
  return { keys, next: truncated ? token : null };
}

function fileStartMs(key: string): number | null {
  const match = key.match(/_s(\d{4})(\d{3})(\d{2})(\d{2})(\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const doy = Number(match[2]);
  const hour = Number(match[3]);
  const minute = Number(match[4]);
  const second = Number(match[5]);
  return Date.UTC(year, 0, doy, hour, minute, second);
}

async function listHour(fetchImpl: GlmFetch, bucket: string, when: Date): Promise<string[]> {
  const { year, doy, hour } = utcParts(when);
  const prefix = `GLM-L2-LCFA/${year}/${doy}/${hour}/`;
  const keys: string[] = [];
  let token: string | null = null;
  for (let page = 0; page < 8; page++) {
    const url = new URL(`https://${bucket}.s3.amazonaws.com/`);
    url.searchParams.set("list-type", "2");
    url.searchParams.set("prefix", prefix);
    url.searchParams.set("max-keys", "200");
    if (token) url.searchParams.set("continuation-token", token);
    const response = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) break;
    const parsed = keysFromListXml(await response.text());
    keys.push(...parsed.keys);
    token = parsed.next;
    if (!token) break;
  }
  return keys;
}

function asNumbers(value: unknown): number[] {
  if (!value) return [];
  if (ArrayBuffer.isView(value)) return Array.from(value as unknown as ArrayLike<number>);
  if (Array.isArray(value)) return value.map(Number);
  if (typeof value === "number") return [value];
  return [];
}

export async function parseGlmFile(bytes: Uint8Array, source: string): Promise<LightningFlash[]> {
  const h5wasm = await import("h5wasm/node");
  await h5wasm.ready;
  const dir = mkdtempSync(path.join(tmpdir(), "spl-glm-"));
  const filePath = path.join(dir, "glm.nc");
  try {
    writeFileSync(filePath, bytes);
    const file = new h5wasm.File(filePath, "r");
    try {
      const lats = asNumbers(file.get("flash_lat")?.value);
      const lngs = asNumbers(file.get("flash_lon")?.value);
      const offsets = asNumbers(file.get("flash_time_offset_of_first_event")?.value);
      const energy = asNumbers(file.get("flash_energy")?.value);
      const quality = asNumbers(file.get("flash_quality_flag")?.value);
      const product = asNumbers(file.get("product_time")?.value)[0];
      if (!Number.isFinite(product) || !lats.length) return [];
      const flashes: LightningFlash[] = [];
      for (let i = 0; i < lats.length; i++) {
        const lat = lats[i]!;
        const lng = lngs[i]!;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        if (quality[i] != null && quality[i] !== 0) continue;
        const observed = GOES_EPOCH_MS + product * 1000 + (offsets[i] ?? 0);
        flashes.push({
          id: `${source}:${observed}:${lat.toFixed(4)}:${lng.toFixed(4)}`,
          lat,
          lng,
          observedAt: new Date(observed).toISOString(),
          energy: energy[i] ?? null,
          source,
        });
      }
      return flashes;
    } finally {
      file.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function fetchGlmFlashes(options: {
  now: Date;
  since: Date;
  fetchImpl?: GlmFetch;
  seenKeys?: Set<string>;
}): Promise<{ flashes: LightningFlash[]; keys: string[] }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const hours = [new Date(options.now.getTime() - 3_600_000), options.now];
  const flashes: LightningFlash[] = [];
  const keys: string[] = [];
  for (const sat of SATELLITES) {
    const listed = new Set<string>();
    for (const hour of hours) {
      for (const key of await listHour(fetchImpl, sat.bucket, hour)) listed.add(key);
    }
    for (const key of listed) {
      const start = fileStartMs(key);
      if (start != null && start < options.since.getTime() - 20_000) continue;
      if (options.seenKeys?.has(key)) continue;
      const response = await fetchImpl(`https://${sat.bucket}.s3.amazonaws.com/${key}`, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) continue;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const parsed = await parseGlmFile(bytes, `glm-g${sat.id}`);
      flashes.push(...parsed);
      keys.push(key);
    }
  }
  return { flashes, keys };
}
