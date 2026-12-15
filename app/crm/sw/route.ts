/**
 * The follow-up space's offline worker (0258), served from /crm so it only
 * looks after /crm pages. Pages load from the network when there is a line
 * (and a copy is kept); without a line the last copy shows, marked with its
 * time by the page itself. The app's own build files are kept on first use.
 * Nothing is posted from here: saving offline is lib/crm-queue.ts.
 */
const WORKER = `
const PAGES = "crm-pages-v1", FILES = "crm-files-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("crm-") && k !== PAGES && k !== FILES) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.method !== "GET") return;
  const u = new URL(r.url);
  if (u.origin !== location.origin) return;
  if (u.pathname.startsWith("/_next/static/")) {
    e.respondWith(caches.open(FILES).then(async (c) => (await c.match(r)) || fetch(r).then((res) => { if (res.ok) c.put(r, res.clone()); return res; })));
    return;
  }
  if (r.mode === "navigate" && u.pathname.startsWith("/crm") && !u.pathname.startsWith("/crm/pair")) {
    e.respondWith((async () => {
      const c = await caches.open(PAGES);
      try {
        const res = await fetch(r);
        if (res.ok && !res.redirected) c.put(r, res.clone());
        return res;
      } catch {
        return (await c.match(r)) || (await c.match("/crm/today")) || (await c.match("/crm")) || Response.error();
      }
    })());
  }
});
`;

export function GET() {
  return new Response(WORKER, {
    headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "Service-Worker-Allowed": "/crm" },
  });
}
