// Minimal service worker so Chrome (desktop and mobile) can install the
// console as an app. It deliberately does not cache: every request goes to the
// network, so Google status, sitemap reads and pushes are never stale.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {
  // Presence of a fetch handler is what makes the app installable. No caching.
});
