/**
 * The till's offline worker, served from /pos so it only looks after the
 * till. The till page loads from the network when there is a line (and a copy
 * is kept); without a line the last copy opens. Build files and product
 * photos are kept on first use. Nothing is posted from here: the products and
 * IMEIs the till sells from offline are kept by the till itself
 * (lib/till-store.ts).
 */
const WORKER = `
const PAGES = "pos-pages-v1", FILES = "pos-files-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  // Only the till's own old copies: the CRM keeps its own in the same storage.
  for (const k of await caches.keys()) if (k.startsWith("pos-") && k !== PAGES && k !== FILES) await caches.delete(k);
  await self.clients.claim();
})()));
const kept = (r) => caches.open(FILES).then(async (c) => (await c.match(r)) || fetch(r).then((res) => { if (res.ok) c.put(r, res.clone()); return res; }));
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.method !== "GET") return;
  const u = new URL(r.url);
  if (u.origin !== location.origin) return;
  // Build files never change under one name; photos carry their version (?v=).
  if (u.pathname.startsWith("/_next/static/") || (u.pathname.startsWith("/items/") && u.pathname.endsWith("/photo") && u.search)) {
    e.respondWith(kept(r));
    return;
  }
  if (r.mode === "navigate" && u.pathname === "/pos") {
    e.respondWith((async () => {
      const c = await caches.open(PAGES);
      try {
        const res = await fetch(r);
        if (res.ok && !res.redirected) c.put("/pos", res.clone());
        return res;
      } catch {
        return (await c.match("/pos")) || Response.error();
      }
    })());
  }
});
`;

export function GET() {
  return new Response(WORKER, {
    headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "Service-Worker-Allowed": "/pos" },
  });
}
