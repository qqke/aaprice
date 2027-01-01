// Refresh the cached standalone glass page on worker installation.
const cacheName = "lowprice-offline-v2-" + self.registration.scope
self.addEventListener("activate", event => {
  event.waitUntil(caches.delete("lowprice-offline-v1-" + self.registration.scope))
})
const offlineUrl = new URL("offline.html", self.registration.scope).href
const assetsRoot = new URL("_astro/", self.registration.scope).href

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.add(offlineUrl)))
})

self.addEventListener("fetch", event => {
  const { request } = event
  if (request.method !== "GET") return
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () =>
      (await caches.match(offlineUrl, { cacheName })) || Response.error()
    ))
  } else if (request.url.startsWith(assetsRoot) && ["script", "style", "font"].includes(request.destination)) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName)
      const cached = await cache.match(request)
      if (cached) return cached
      const response = await fetch(request)
      if (response.ok) {
        try { await cache.put(request, response.clone()) } catch {}
      }
      return response
    })())
  }
})
