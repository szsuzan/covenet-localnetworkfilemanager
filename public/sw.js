self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Network-only service worker: installability without caching private pages.
self.addEventListener("fetch", () => {});
