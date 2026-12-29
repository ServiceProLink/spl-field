import type { LightningFlash, NwsStormAlert } from "@serviceprolink/shared";
import { fetchGlmFlashes, type GlmFetch } from "./glm";
import { fetchNwsStormAlerts } from "./nws";

export type StormSnapshot = {
  provider: string;
  flashes: LightningFlash[];
  nwsAlerts: NwsStormAlert[];
  fetchedAt: string;
  glmKeys: string[];
};

export type StormDataProvider = {
  id: string;
  fetchSnapshot: (input: { now: Date; since: Date; seenKeys?: Set<string> }) => Promise<StormSnapshot>;
};

let testProvider: StormDataProvider | null = null;
let mockState: { flashes: LightningFlash[]; nwsAlerts: NwsStormAlert[] } = { flashes: [], nwsAlerts: [] };

export function setLightningTestProvider(provider: StormDataProvider | null): void {
  testProvider = provider;
}

export function setMockStormData(data: { flashes?: LightningFlash[]; nwsAlerts?: NwsStormAlert[] }): void {
  mockState = { flashes: data.flashes ?? mockState.flashes, nwsAlerts: data.nwsAlerts ?? mockState.nwsAlerts };
}

export function resetMockStormData(): void {
  mockState = { flashes: [], nwsAlerts: [] };
}

export function lightningProviderId(): string {
  const configured = process.env.LIGHTNING_PROVIDER?.trim().toLowerCase();
  if (configured) return configured;
  if (process.env.NODE_ENV === "test" || process.env.DEMO_MODE === "1") return "mock";
  return "noaa";
}

function mockProvider(): StormDataProvider {
  return {
    id: "mock",
    async fetchSnapshot({ now }) {
      const flashes = [...mockState.flashes];
      if (process.env.LIGHTNING_DEMO_STRIKE === "1") {
        flashes.push({
          id: `demo-strike-${now.toISOString()}`,
          lat: 30.372,
          lng: -87.164,
          observedAt: new Date(now.getTime() - 4 * 60_000).toISOString(),
          source: "demo",
        });
      }
      return { provider: "mock", flashes, nwsAlerts: mockState.nwsAlerts, fetchedAt: now.toISOString(), glmKeys: [] };
    },
  };
}

function noaaProvider(fetchImpl?: GlmFetch): StormDataProvider {
  return {
    id: "noaa",
    async fetchSnapshot({ now, since, seenKeys }) {
      const glm = await fetchGlmFlashes({ now, since, fetchImpl, seenKeys });
      const nwsAlerts = await fetchNwsStormAlerts(fetchImpl as typeof fetch | undefined);
      return { provider: "noaa", flashes: glm.flashes, nwsAlerts, fetchedAt: now.toISOString(), glmKeys: glm.keys };
    },
  };
}

/** Paid feeds plug in here later (Xweather, Vaisala). v1 refuses to call them until keys exist. */
function paidStub(id: string): StormDataProvider {
  return {
    id,
    async fetchSnapshot() {
      throw new Error(`${id} is not configured. Keep LIGHTNING_PROVIDER=noaa for the free NOAA GLM + NWS feed.`);
    },
  };
}

export function stormDataProvider(): StormDataProvider {
  if (testProvider) return testProvider;
  const id = lightningProviderId();
  if (id === "mock") return mockProvider();
  if (id === "xweather" || id === "vaisala") return paidStub(id);
  return noaaProvider();
}
