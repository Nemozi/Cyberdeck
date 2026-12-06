// Cyberdeck – Service Worker
// Macht die Website als App installierbar und startet sie auch ohne Netz
// (die Daten selbst kommen immer live von Supabase und werden nie zwischengespeichert).
//
// Bei jeder Änderung an index.html, app.js oder style.css VERSION hochzählen,
// dann holen sich installierte Apps die neue Fassung beim nächsten Start.
const VERSION = "v1";
const CACHE = `cyberdeck-${VERSION}`;

// App-Gerüst: alles, was zum Starten nötig ist (Pfade relativ zum Ordner der Seite)
const SHELL = [
  "./",
  "./index.html",
  "./app.js",
  "./style.css",
  "./manifest.json",
  "./assets/fonts/Gambetta-Regular.woff2",
  "./assets/fonts/PTMono-Regular.woff2",
  "./assets/fonts/Satoshi-Regular.woff2",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/apple-touch-icon.png",
];
// Die Supabase-Bibliothek kommt vom CDN; auch sie wird für den Offline-Start gespeichert.
const CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    try { await cache.add(new Request(CDN, { mode: "no-cors" })); } catch { /* beim nächsten Laden */ }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Seite selbst: immer zuerst aus dem Netz (damit Änderungen sofort da sind), offline aus dem Speicher
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (fresh.ok) (await caches.open(CACHE)).put("./index.html", fresh.clone());
        return fresh;
      } catch {
        return (await caches.match("./index.html")) || Response.error();
      }
    })());
    return;
  }

  // Eigene Dateien und die Supabase-Bibliothek: genau diese Fassung (z. B. app.js?v=9) sofort aus
  // dem Speicher und im Hintergrund auffrischen; eine neue Fassung kommt aus dem Netz.
  // Offline notfalls irgendeine gespeicherte Fassung derselben Datei.
  const own = url.origin === self.location.origin;
  if (own || req.url === CDN) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const exact = await cache.match(req);
      const update = fetch(req).then((res) => {
        if (res.ok || res.type === "opaque") cache.put(req, res.clone());
        return res;
      }).catch(() => null);
      if (exact) { event.waitUntil(update); return exact; }
      return (await update) || (await cache.match(req, { ignoreSearch: true })) || Response.error();
    })());
  }
  // Alles andere (Supabase-API, Anmeldung, Bilder) geht unverändert ins Netz.
});
