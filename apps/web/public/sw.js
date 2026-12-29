// Offline support for Donwinne: keeps the app's files so it opens without a network.
// The build fills in VERSION and PRECACHE (see vite.config.ts); a new build means a new cache.
const VERSION = "__SW_VERSION__";
const PRECACHE = /*__SW_PRECACHE__*/ [];
const CACHE = `donwinne-${VERSION}`;
const SHELL = "index.html";
/** How long a page load waits for the network before using the saved copy. */
const NETWORK_TIMEOUT_MS = 4000;

const abs = (p) => new URL(p, self.registration.scope).href;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE.map(abs))));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith("donwinne-") && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

// The page asks a waiting new version to take over when the user agrees to reload.
self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") self.skipWaiting();
});

async function fromNetwork(request, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    // Pages: the network first, so a new version shows up when online. Offline a saved file opens by
    // its own address, and any other address opens the app. Its page stays the one saved with the
    // other files of this version, since a newer page asks for scripts that are not here yet.
    event.respondWith(
      (async () => {
        try {
          return await fromNetwork(request, NETWORK_TIMEOUT_MS);
        } catch {
          return (await caches.match(request)) ?? (await caches.match(abs(SHELL))) ?? Response.error();
        }
      })(),
    );
    return;
  }

  // Everything else: file names carry a content hash, so a saved copy is always right.
  event.respondWith(
    (async () => {
      const saved = await caches.match(request, { ignoreSearch: url.pathname.endsWith(".webmanifest") });
      if (saved) return saved;
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        const cache = await caches.open(CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    })(),
  );
});
