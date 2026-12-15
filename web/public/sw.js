// Minimal service worker so the app can be installed (needs HTTPS). It caches nothing from the API: the page must
// never show an old world as if it were live. Static files are simply fetched from the network.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
