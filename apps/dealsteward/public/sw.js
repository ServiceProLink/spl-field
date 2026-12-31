/* DealSteward service worker: offline shell + lead alert push notifications.
   Registered only when DEALSTEWARD_PWA=1 (see PwaManager). It never caches API responses,
   so lead names and phone numbers are not stored in the cache. */
const VERSION = "ds-pwa-v3";
const SHELL_CACHE = VERSION + "-shell";
const ASSET_CACHE = VERSION + "-assets";
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // API calls go straight to the network.
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        // Pages are never cached: a stale page paired with newer scripts breaks hydration,
        // and cached pages could show an old signed-in view. Offline shows the offline page.
        .catch(async () => (await caches.match(OFFLINE_URL)) || Response.error()),
    );
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(ASSET_CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: "DealSteward", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "New seller lead";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "Open DealSteward to see the lead.",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      tag: data.tag || "dealsteward-lead",
      renotify: true,
      data: { url: data.url || "/m/leads" },
    }),
  );
});

// If the browser replaces this phone's push subscription, subscribe again with the same key and tell
// open pages so they can save the new one. With no page open, the next app open saves it.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      let next = event.newSubscription || null;
      if (!next) {
        const old = event.oldSubscription;
        const options = old && old.options && old.options.applicationServerKey
          ? { userVisibleOnly: true, applicationServerKey: old.options.applicationServerKey }
          : { userVisibleOnly: true };
        try {
          next = await self.registration.pushManager.subscribe(options);
        } catch (e) {
          next = null;
        }
      }
      const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of list) client.postMessage({ type: "dealsteward-push-subscription-changed" });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/m/leads", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) {
          if ("navigate" in client) {
            return client.navigate(target).then((c) => (c ? c.focus() : client.focus())).catch(() => self.clients.openWindow(target));
          }
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
