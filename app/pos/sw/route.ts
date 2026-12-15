/**
 * The till's offline worker, served from /pos so it only looks after the
 * till. The till page loads from the network when there is a line (and a copy
 * is kept); without a line the last copy opens. Build files and product
 * photos are kept on first use.
 *
 * It also sends the sales the till kept offline (lib/till-store.ts) when the
 * browser says the line is back, even with the till closed (Background Sync:
 * Chrome and Edge). Same address, same rules as the till page's own sender
 * (components/till-net.tsx): a refusal the server kept for a manager is dropped, one it did not is marked, a sale waiting
 * for its own cashier stays waiting, no answer leaves it for the next round.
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
const db = () => new Promise((ok, no) => {
  const r = indexedDB.open("till", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const step = (d, mode, f) => new Promise((ok, no) => {
  const t = d.transaction("kv", mode); const out = f(t.objectStore("kv"));
  t.oncomplete = () => ok(out && out.result); t.onerror = t.onabort = () => no(t.error);
});
async function sendKept() {
  const d = await db();
  try {
    const all = await step(d, "readonly", (s) => s.getAll(IDBKeyRange.bound("outbox:", "outbox:\uffff")));
    const waiting = (all || []).filter((x) => x.state === "waiting").sort((a, b) => a.at - b.at);
    for (const x of waiting) {
      // A network failure throws: the browser tries again later by itself.
      const res = await fetch("/api/pos/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(x.sale), redirect: "manual" });
      if (res.type === "opaqueredirect") return; // signed out: they wait for the next sign-in
      const r = await res.json().catch(() => null);
      if (!r) throw new Error("no answer");
      if (r.ok || r.kept) await step(d, "readwrite", (s) => s.delete(x.key)); // kept: on the manager's list
      else if (!r.wait) await step(d, "readwrite", (s) => { const g = s.get(x.key); g.onsuccess = () => { if (g.result) s.put(Object.assign({}, g.result, { state: "failed", error: r.error || "" }), x.key); }; });
    }
  } finally {
    d.close();
    for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage({ type: "till-outbox" });
  }
}
self.addEventListener("sync", (e) => { if (e.tag === "till-outbox") e.waitUntil(sendKept()); });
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
  // The shop's logo for receipts printed offline: the newest when there is a line.
  if (u.pathname === "/api/company-logo") {
    e.respondWith(caches.open(FILES).then(async (c) => {
      try { const res = await fetch(r); if (res.ok) c.put(r, res.clone()); return res; }
      catch { return (await c.match(r)) || Response.error(); }
    }));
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
