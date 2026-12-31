export type SignedMediaResponse = {
  urls: { path: string; url: string; expiresAt: number }[];
};

type Waiter = { resolve: (url: string) => void; reject: (error: unknown) => void };
type Entry = { promise: Promise<string>; refreshAt: number };

/** Batches and briefly caches signed media URLs. Cache entries belong to one API server and one session. */
export function createMediaUrlClient(options: {
  session: () => Promise<{ base: string; token: string } | null> | { base: string; token: string } | null;
  request: (paths: string[], session: { base: string; token: string }) => Promise<SignedMediaResponse>;
  now?: () => number;
}) {
  const now = options.now ?? (() => Date.now());
  let activeKey = "";
  let cache = new Map<string, Entry>();
  let queued: { session: { base: string; token: string }; key: string; items: Map<string, Waiter> } | null = null;

  async function flush() {
    const batch = queued;
    queued = null;
    if (!batch) return;
    const paths = [...batch.items.keys()];
    for (let start = 0; start < paths.length; start += 100) {
      const chunk = paths.slice(start, start + 100);
      try {
        const response = await options.request(chunk, batch.session);
        const current = await options.session();
        if (!current || current.base + "|" + current.token !== batch.key) throw new Error("The signed-in session changed.");
        for (const path of chunk) {
          const item = response.urls.find((entry) => entry.path === path);
          const waiter = batch.items.get(path)!;
          if (!item || !item.url.startsWith(path + "?media_sig=")) {
            waiter.reject(new Error("The server did not return a signed media link."));
          } else {
            waiter.resolve(batch.session.base + item.url);
          }
        }
      } catch (error) {
        for (const path of chunk) batch.items.get(path)!.reject(error);
      }
    }
  }

  async function get(path: string, force = false): Promise<string> {
    const session = await options.session();
    if (!session || !session.token) {
      cache = new Map();
      activeKey = "";
      throw new Error("Sign in required.");
    }
    const key = session.base + "|" + session.token;
    if (key !== activeKey) {
      if (queued) void flush();
      cache = new Map();
      activeKey = key;
    }
    const existing = cache.get(path);
    if (existing && !force && existing.refreshAt > now()) return existing.promise;
    if (cache.size >= 500) cache.delete(cache.keys().next().value as string);

    const store = cache;
    const promise = new Promise<string>((resolve, reject) => {
      if (!queued || queued.key !== key) {
        if (queued) void flush();
        queued = { session, key, items: new Map() };
        setTimeout(() => void flush(), 0);
      }
      if (queued.items.has(path)) {
        void flush();
        queued = { session, key, items: new Map() };
        setTimeout(() => void flush(), 0);
      }
      queued.items.set(path, { resolve, reject });
    });
    const entry: Entry = { promise, refreshAt: now() + 8 * 60_000 };
    store.set(path, entry);
    promise.catch(() => {
      if (store.get(path) === entry) store.delete(path);
    });
    return promise;
  }

  return {
    get,
    clear() {
      cache = new Map();
      activeKey = "";
    },
  };
}

/** Satellite tiles share one short-lived signature that only permits reading map tiles. */
export function mapTileTemplate(base: string, signedMapUrl: string, layer: "tile" | "labels"): string {
  const query = signedMapUrl.indexOf("?");
  if (query < 0) throw new Error("Signed map link is missing its signature.");
  return base + "/maps/esri/" + layer + "/{z}/{y}/{x}" + signedMapUrl.slice(query);
}
