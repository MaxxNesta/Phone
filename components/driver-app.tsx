"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { TileMap, type MapLine, type MapPin } from "@/components/tile-map";
import type { Trip, TripStop } from "@/lib/logistics";

/**
 * The driver phone (2026-12-01). Pair once from the office's QR (a link to
 * /driver#code=…, the staff app's pairing); then the day's trips, each stop's
 * customer, what to collect, and one tap for what happened. While a trip is
 * on the road the phone sends its GPS every ~15 s or 30 m, keeps the screen
 * awake, and queues points while offline. A browser stops GPS when the
 * screen locks or the tab is closed: the installed app (later) will not.
 */

type Me = { today: string; company: string; driver: { id: string; name: string }; trips: Trip[]; cashHeld: number };
type Fix = { lat: number; lng: number; accuracy: number | null; at: number; speed: number | null; heading: number | null };

const KEY = "drv-key", QUEUE = "drv-queue";
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};
const money = (n: number) => Math.round(n).toLocaleString("en-US");
const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const r = Math.PI / 180, x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371000;
};

async function api<T>(path: string, key: string | null, body?: unknown): Promise<T> {
  const r = await fetch(`/api/driver/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store",
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? `Error ${r.status}`), { status: r.status });
  return j as T;
}

function Pairing({ onPaired }: { onPaired: (key: string) => void }) {
  const [code, setCode] = useState("");
  const [who, setWho] = useState<{ company: string; name: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = useCallback(async (c: string) => {
    setBusy(true); setErr(null);
    try { setWho(await api("peek", null, { code: c })); } catch (e) { setErr((e as Error).message); setWho(null); }
    setBusy(false);
  }, []);
  useEffect(() => {
    const m = /code=([A-Za-z0-9-]+)/.exec(location.hash);
    if (m) { setCode(m[1]); history.replaceState(null, "", location.pathname); void check(m[1]); }
  }, [check]);
  const connect = async () => {
    setBusy(true); setErr(null);
    try {
      const name = /iPhone|iPad/.test(navigator.userAgent) ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android phone" : "Browser";
      const r = await api<{ key: string }>("pair", null, { code, name, platform: "web" });
      onPaired(r.key);
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  return (
    <div className="drv">
      <h1>Driver app</h1>
      <div className="drv-card">
        {who ? <>
          <span className="sub">Connect this phone as</span>
          <h2>{who.name}</h2><span className="sub">{who.company}</span>
          <button type="button" className="drv-btn mint" disabled={busy} onClick={connect}>{busy ? "Connecting…" : "Connect"}</button>
        </> : <>
          <span className="sub">Scan the QR on your page in the office (Logistics → Drivers), or type its code.</span>
          <input className="drv-input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH" autoCapitalize="characters" aria-label="Code" />
          <button type="button" className="drv-btn" disabled={busy || code.replace(/[^A-Za-z0-9]/g, "").length < 8} onClick={() => check(code)}>Next</button>
        </>}
        {err && <div className="drv-err" role="alert">{err}</div>}
      </div>
    </div>
  );
}

export function DriverApp() {
  const [key, setKey] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [tab, setTab] = useState<"today" | "map" | "cash">("today");
  const [tripId, setTripId] = useState<string | null>(null);
  const [stopId, setStopId] = useState<string | null>(null);
  const [fix, setFix] = useState<Fix | null>(null);
  const [gps, setGps] = useState<"off" | "on" | "denied" | "error">("off");
  const [queued, setQueued] = useState(0);
  const [busy, setBusy] = useState(false);
  const watch = useRef<number | null>(null);
  const lastSent = useRef<{ at: number; lat: number; lng: number } | null>(null);
  const wake = useRef<{ release: () => Promise<void> } | null>(null);

  useEffect(() => { setKey(store.get(KEY)); setReady(true); }, []);
  const load = useCallback(async (k = key) => {
    if (!k) return;
    try {
      const m = await api<Me>("me", k);
      setMe(m); setErr(null);
      setTripId((t) => t && m.trips.some((x) => x.id === t) ? t : (m.trips.find((x) => x.status === "DISPATCHED") ?? m.trips[0])?.id ?? null);
    } catch (e) {
      if ((e as { status?: number }).status === 401) { store.del(KEY); setKey(null); setMe(null); }
      else setErr((e as Error).message);
    }
  }, [key]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30000); return () => clearInterval(t); }, [load]);

  const trip = me?.trips.find((t) => t.id === tripId) ?? null;
  const tracking = gps === "on" && trip?.status === "DISPATCHED";

  // GPS points: kept in a queue (saved, so a lost signal loses nothing), sent in batches.
  const flush = useCallback(async () => {
    if (!key) return;
    let q: (Fix & { tripId: string | null })[] = [];
    try { q = JSON.parse(store.get(QUEUE) ?? "[]"); } catch { q = []; }
    if (!q.length) return;
    const byTrip = q[0].tripId, batch = q.filter((p) => p.tripId === byTrip).slice(0, 300);
    try {
      const r = await api<{ arrived: string[] }>("ping", key, { tripId: byTrip, points: batch });
      const rest = q.slice(batch.length);
      store.set(QUEUE, JSON.stringify(rest)); setQueued(rest.length);
      if (r.arrived?.length) void load();
    } catch { setQueued(q.length); }
  }, [key, load]);
  const startGps = useCallback((forTrip: string | null) => {
    if (!("geolocation" in navigator)) { setGps("error"); return; }
    if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
    watch.current = navigator.geolocation.watchPosition((p) => {
      const f: Fix = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy ?? null, at: p.timestamp || Date.now(),
        speed: p.coords.speed ?? null, heading: p.coords.heading ?? null };
      setFix(f); setGps("on");
      const l = lastSent.current;
      if (!l || f.at - l.at > 15000 || metres(l, f) > 30) {
        lastSent.current = { at: f.at, lat: f.lat, lng: f.lng };
        let q: unknown[] = []; try { q = JSON.parse(store.get(QUEUE) ?? "[]"); } catch { q = []; }
        q.push({ ...f, tripId: forTrip }); store.set(QUEUE, JSON.stringify(q.slice(-2000))); setQueued(q.length);
        void flush();
      }
    }, (e) => setGps(e.code === 1 ? "denied" : "error"), { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
    // Keep the screen on while driving: a locked phone stops a web page's GPS.
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    nav.wakeLock?.request("screen").then((w) => { wake.current = w; }).catch(() => {});
  }, [flush]);
  const stopGps = () => {
    if (watch.current != null) navigator.geolocation.clearWatch(watch.current);
    watch.current = null; setGps("off"); void wake.current?.release(); wake.current = null;
  };
  // A trip already on the road picks GPS back up when the app is reopened.
  useEffect(() => { if (trip?.status === "DISPATCHED" && watch.current == null) startGps(trip.id); }, [trip?.id, trip?.status, startGps]);
  useEffect(() => { const t = setInterval(() => void flush(), 20000); return () => clearInterval(t); }, [flush]);
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible" && watch.current != null && !wake.current) startGps(tripId); };
    document.addEventListener("visibilitychange", again); return () => document.removeEventListener("visibilitychange", again);
  }, [startGps, tripId]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true); setErr(null); setOk(null);
    try { await fn(); if (done) setOk(done); await load(); } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };

  if (!ready) return <div className="drv" />;
  if (!key) return <Pairing onPaired={(k) => { store.set(KEY, k); setKey(k); void load(k); }} />;
  if (!me) return <div className="drv"><span className="sub">{err ?? "Loading…"}</span></div>;

  const stop = trip?.stops.find((s) => s.id === stopId) ?? null;
  const next = trip?.stops.find((s) => s.status === "PENDING") ?? null;
  const doneN = trip ? trip.stops.filter((s) => s.status !== "PENDING").length : 0;
  const toCollect = trip ? trip.stops.filter((s) => s.status === "PENDING").reduce((a, s) => a + s.collect, 0) : 0;
  const gpsChip = <span className={`drv-gps${gps === "on" ? " on" : gps === "denied" || gps === "error" ? " bad" : ""}`}><i />{gps === "on" ? `GPS on${fix?.accuracy ? ` ±${Math.round(fix.accuracy)} m` : ""}${queued > 1 ? ` · ${queued} waiting` : ""}` : gps === "denied" ? "Location blocked: allow it in the browser" : gps === "error" ? "No GPS signal" : "GPS off"}</span>;

  const pins: MapPin[] = [
    ...(trip?.stops ?? []).flatMap((s) => (s.lat != null && s.lng != null ? [{ id: s.id, lat: s.lat, lng: s.lng, n: s.seq, title: s.label,
      kind: (s.status === "DELIVERED" ? "done" : s.status === "FAILED" ? "failed" : s.arrivedAt ? "arrived" : "stop") as MapPin["kind"] }] : [])),
    ...(trip?.start ? [{ id: "shop", lat: trip.start.lat, lng: trip.start.lng, kind: "shop" as const, n: "M", title: trip.start.name }] : []),
    ...(fix ? [{ id: "me", lat: fix.lat, lng: fix.lng, kind: "me" as const, accuracy: fix.accuracy, title: "You" }] : []),
  ];
  const ahead = (trip?.stops ?? []).filter((s) => s.status === "PENDING" && s.lat != null).map((s) => [s.lat!, s.lng!] as [number, number]);
  const lines: MapLine[] = ahead.length ? [{ id: "ahead", kind: "route", pts: [...(fix ? [[fix.lat, fix.lng] as [number, number]] : []), ...ahead] }] : [];

  const stopView = (s: TripStop) => (
    <>
      <button type="button" className="drv-btn ghost" onClick={() => { setStopId(null); setOk(null); setErr(null); }}>‹ All stops</button>
      <div className="drv-card">
        <div className="drv-row"><span className="sub drv-grow">Stop {s.seq} of {trip!.stops.length}{s.docNo ? ` · ${s.docNo}` : ""}</span>
          <span className={`drv-chip${s.status === "DELIVERED" ? " ok" : s.status === "FAILED" ? " wait" : s.arrivedAt ? " live" : ""}`}>{s.status === "DELIVERED" ? "Done" : s.status === "FAILED" ? "Not done" : s.arrivedAt ? "You're here" : "To go"}</span></div>
        <h2>{s.label}</h2>
        {s.address && <span className="sub">{s.address}</span>}
        <div className="drv-row" style={{ flexWrap: "wrap" }}>
          {s.phone && <a className="drv-chip" href={`tel:${s.phone}`}>Call {s.phone}</a>}
          {s.lat != null && <a className="drv-chip" href={`https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}`} target="_blank" rel="noreferrer">Directions</a>}
        </div>
      </div>
      {s.collect > 0 ? <div className="drv-due"><span>Collect at the door</span><div className="drv-big">{money(s.collect)}</div><span className="sub" style={{ color: "inherit" }}>{s.instruction}</span></div>
        : s.instruction && <div className="drv-card"><span>{s.instruction}</span></div>}
      {s.status === "PENDING" && trip!.status === "DISPATCHED" && <>
        <button type="button" className="drv-btn mint" disabled={busy}
          onClick={() => act(() => api("stop", key, { stopId: s.id, outcome: "DONE", key: `${s.id}:done` }), s.collect > 0 ? `Handed over. ${money(s.collect)} is in your cash.` : "Done.")}>
          {s.collect > 0 ? `Handed over · ${money(s.collect)} received` : s.kind === "VISIT" || s.kind === "PLACE" ? "Done here" : "Handed over"}</button>
        <div className="drv-alt">
          <button type="button" style={{ background: "var(--d-honey)", color: "var(--d-honey-ink)" }} disabled={busy}
            onClick={() => act(() => api("stop", key, { stopId: s.id, outcome: "NOT_HOME", reason: prompt("What happened? (optional)", "Nobody there") ?? "" }), "Not home. It stays with you for another try.")}>Not home</button>
          <button type="button" style={{ background: "var(--d-pink)", color: "var(--d-pink-ink)" }} disabled={busy}
            onClick={() => { const r = prompt("Why did they refuse?"); if (r !== null) void act(() => api("stop", key, { stopId: s.id, outcome: "REFUSED", reason: r }), "Refused. Bring it back to the shop."); }}>Refused</button>
        </div>
      </>}
      {s.status === "PENDING" && trip!.status === "PLANNED" && <div className="drv-card"><span className="sub">Start the trip first (Today).</span></div>}
      {s.partnerId && !s.pinned && fix && (
        <button type="button" className="drv-btn ghost" disabled={busy} onClick={() => act(() => api("pin", key, { stopId: s.id, lat: fix.lat, lng: fix.lng }), "Pinned. The office now sees this customer on the map.")}>
          Pin this customer here (±{Math.round(fix.accuracy ?? 0)} m)</button>
      )}
    </>
  );

  return (
    <div className="drv">
      <div className="drv-row"><div className="drv-grow"><h1>Hello, {me.driver.name.split(/\s+/)[0]}</h1><span className="sub">{me.company} · {new Date(`${me.today}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}</span></div>{gpsChip}</div>
      {err && <div className="drv-err" role="alert">{err}</div>}
      {ok && <div className="drv-ok" role="status">{ok}</div>}

      {tab === "today" && (stop && trip ? stopView(stop) : <>
        {me.trips.length > 1 && <div className="drv-row" style={{ flexWrap: "wrap" }}>{me.trips.map((t) => <button key={t.id} type="button" aria-pressed={t.id === tripId} className={`drv-chip${t.id === tripId ? " live" : ""}`} style={{ border: 0, height: 34 }} onClick={() => setTripId(t.id)}>{t.no} · {t.stops.length}</button>)}</div>}
        {!trip ? <div className="drv-card"><h2>No trip today</h2><span className="sub">The office plans trips on the map. Pull down or come back later.</span><button type="button" className="drv-btn ghost" onClick={() => load()}>Check again</button></div> : <>
          <div className="drv-card drv-hero">
            <div className="drv-row"><b className="drv-grow">{trip.no}{trip.vehicle ? ` · ${trip.vehicle}` : ""}</b><span className="sub">{trip.status === "DISPATCHED" ? "On the road" : trip.status === "CLOSED" ? "Finished" : "Planned"}</span></div>
            <div className="drv-big">{doneN}<small> / {trip.stops.length} stops</small></div>
            {trip.status === "PLANNED" && <button type="button" className="drv-btn mint" disabled={busy} onClick={() => act(async () => { await api("start", key, { tripId: trip.id }); startGps(trip.id); }, "On the road. Keep this screen open: the office sees where you are.")}>Start trip</button>}
            {trip.status === "DISPATCHED" && gps !== "on" && <button type="button" className="drv-btn mint" onClick={() => startGps(trip.id)}>Turn on GPS</button>}
            {trip.status === "DISPATCHED" && !next && <button type="button" className="drv-btn mint" disabled={busy} onClick={() => act(async () => { await api("finish", key, { tripId: trip.id }); stopGps(); }, "Trip finished. Hand in your cash at the shop.")}>Finish trip</button>}
          </div>
          <div className="drv-pair">
            <div className="drv-k" style={{ background: "var(--d-honey)", color: "var(--d-honey-ink)" }}><div className="sub" style={{ color: "inherit" }}>Still to collect</div><div className="num">{money(toCollect)}</div></div>
            <div className="drv-k" style={{ background: "var(--d-sage)", color: "var(--d-sage-ink)" }}><div className="sub" style={{ color: "inherit" }}>Cash with you</div><div className="num">{money(me.cashHeld)}</div></div>
          </div>
          <div className="drv-card" style={{ gap: 0 }}>
            <div className="drv-row" style={{ marginBottom: 6 }}><b className="drv-grow">Stops</b><span className="sub">tap to open</span></div>
            {trip.stops.map((s) => (
              <button key={s.id} type="button" className="drv-stop" onClick={() => { setStopId(s.id); setOk(null); setErr(null); }}>
                <span className={`drv-n ${s.status}${next?.id === s.id ? " next" : ""}`}>{s.seq}</span>
                <span style={{ minWidth: 0 }}><b style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.label}</b>
                  <span className="sub">{s.status === "DELIVERED" ? "Done" : s.status === "FAILED" ? "Not done" : s.arrivedAt ? "You're here" : s.lat == null ? "No pin" : fix ? `${(metres(fix, { lat: s.lat, lng: s.lng! }) / 1000).toFixed(1)} km away` : "To go"}</span></span>
                <span className="sub">{s.collect ? money(s.collect) : ""}</span>
              </button>
            ))}
          </div>
        </>}
      </>)}

      {tab === "map" && <TileMap className="drv-map" label="Your stops and position" pins={pins} lines={lines} follow={tracking && fix ? fix : null}
        fit={pins.map((p) => ({ lat: p.lat, lng: p.lng }))} fitKey={`${tripId}${pins.length > 0}`} onPin={(id) => { if (id !== "me" && id !== "shop") { setStopId(id); setTab("today"); } }} />}

      {tab === "cash" && <>
        <div className="drv-card drv-hero"><span className="sub">Cash with you now</span><div className="drv-big">{money(me.cashHeld)}</div><span className="sub">Hand it in at the shop; the cashier receives it from Driver cash.</span></div>
        <div className="drv-card" style={{ gap: 0 }}>
          {me.trips.flatMap((t) => t.stops.filter((s) => s.status === "DELIVERED" && s.kind === "COD")).length === 0 && <span className="sub">No cash collected today.</span>}
          {me.trips.flatMap((t) => t.stops.filter((s) => s.status === "DELIVERED" && s.kind === "COD").map((s) => (
            <div key={s.id} className="drv-row" style={{ padding: "8px 0", borderTop: "1px solid var(--d-line)" }}><span className="drv-grow">{s.label}<br /><span className="sub">{s.docNo}</span></span></div>
          )))}
        </div>
        <button type="button" className="drv-btn ghost" onClick={() => { if (confirm("Disconnect this phone? The office will need to give you a new code.")) { stopGps(); store.del(KEY); setKey(null); setMe(null); } }}>Disconnect this phone</button>
      </>}

      <nav className="drv-tabs" aria-label="Driver app">
        {(["today", "map", "cash"] as const).map((t) => <button key={t} type="button" aria-current={tab === t ? "page" : undefined} className={tab === t ? "on" : ""} onClick={() => { setTab(t); if (t !== "today") setStopId(null); }}>{t === "today" ? "Today" : t === "map" ? "Map" : "Cash"}</button>)}
      </nav>
    </div>
  );
}
