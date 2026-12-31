import assert from "node:assert/strict";
import test, { before, mock } from "node:test";

const store = new Map<string, string>();
const files = new Set<string>();
const requests: string[] = [];
let offline = false;
let signing = 0;

let apiMod: typeof import("./api");
let media: typeof import("./media");

before(async () => {
  mock.module("@react-native-async-storage/async-storage", {
    exports: {
      default: {
        getItem: async (k: string) => store.get(k) ?? null,
        setItem: async (k: string, v: string) => { store.set(k, v); },
        removeItem: async (k: string) => { store.delete(k); },
        getAllKeys: async () => [...store.keys()],
        multiRemove: async (keys: string[]) => { for (const k of keys) store.delete(k); },
        clear: async () => { store.clear(); },
      },
    },
  });
  mock.module("react-native", { exports: { Platform: { OS: "ios" } } });
  mock.module("expo-file-system/legacy", {
    exports: {
      cacheDirectory: "file:///cache/",
      getInfoAsync: async (uri: string) => ({ exists: files.has(uri), uri }),
      makeDirectoryAsync: async () => undefined,
      deleteAsync: async (uri: string) => {
        for (const file of [...files]) if (file === uri || (uri.endsWith("/") && file.startsWith(uri))) files.delete(file);
      },
      downloadAsync: async (url: string, uri: string) => {
        requests.push(url);
        if (offline) throw new Error("offline");
        files.add(uri);
        return { status: 200, uri };
      },
      moveAsync: async ({ from, to }: { from: string; to: string }) => {
        files.delete(from);
        files.add(to);
      },
    },
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (offline) throw new TypeError("network down");
    const url = String(input);
    assert.ok(url.endsWith("/media/signed-urls"));
    const { paths } = JSON.parse(String(init?.body)) as { paths: string[] };
    signing += 1;
    return new Response(JSON.stringify({
      urls: paths.map((path) => ({ path, url: path + "?media_sig=s" + signing, expiresAt: Date.now() + 600_000 })),
    }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  apiMod = await import("./api");
  media = await import("./media");
});

function token(sub: string, n = 0): string {
  return Buffer.from(JSON.stringify({ sub, exp: 9999999999, n })).toString("base64url") + ".signature";
}

test("mobile photos use signed links, stay available offline, and are cleared on sign-out", async () => {
  const first = token("usr_one");
  await apiMod.setToken(first);
  const path = "/photos/p1/content";
  const loaded = await media.loadMedia(path);
  assert.ok(loaded?.uri.startsWith("file:///cache/spl-media-cache/"));
  assert.equal(requests.length, 1);
  assert.ok(requests[0]!.includes("?media_sig="));
  assert.equal(requests[0]!.includes(first), false);
  await media.savePhotoList("job", "j1", [{ id: "p1" }]);

  // A refreshed session for the same user keeps the same cached photo.
  await apiMod.setToken(token("usr_one", 1));
  offline = true;
  assert.deepEqual(await media.loadMedia(path), loaded);
  assert.deepEqual(await media.readPhotoList("job", "j1"), [{ id: "p1" }]);

  // Another user on the same phone cannot see the first user's cached photo.
  await apiMod.setToken(token("usr_two"));
  await assert.rejects(media.loadMedia(path));
  assert.equal(await media.readPhotoList("job", "j1"), null);

  offline = false;
  await apiMod.setToken(null);
  assert.equal(files.size, 0);
  assert.equal(await media.loadMedia(path), null);
});
