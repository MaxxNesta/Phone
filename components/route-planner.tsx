"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { TileMap, type LatLng, type MapPin } from "@/components/tile-map";
import { loopKm, optimize, roadKm, tripMinutes } from "@/lib/route-math";
import { saveTripPlan, setCustomerPin, type PlanItem } from "@/lib/logistics-actions";
import type { Trip, PlannerCustomer } from "@/lib/logistics";

type Data = {
  trips: Trip[]; customers: PlannerCustomer[]; today: string;
  drivers: { id: string; code: string; name: string }[];
  vehicles: { id: string; code: string; plate_no: string }[];
  shops: { id: string; code: string; name: string; lat: number | null; lng: number | null }[];
};
type Item = { key: string; label: string; sub: string; lat: number | null; lng: number | null; status?: string; plan: PlanItem };

const fmtKm = (k: number) => (k < 10 ? k.toFixed(1) : Math.round(k).toString());
const hm = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
let pinNo = 0;

function itemsOf(t: Trip | undefined): Item[] {
  return (t?.stops ?? []).map((s) => ({
    key: s.id, label: s.label, sub: [s.kind === "COD" ? "Cash on delivery" : s.kind === "DELIVERY" ? "Delivery" : s.kind === "VISIT" ? "Visit" : "Place", s.docNo].filter(Boolean).join(" · "),
    lat: s.lat, lng: s.lng, status: s.status, plan: { stopId: s.id },
  }));
}

/**
 * The route planner (2026-12-01): the owner's preview made real. Tap a
 * customer's pin or "+ Add" to put them on the trip, drop a pin for a place,
 * set a pin for a customer who has none, then Optimize finds the shortest
 * loop from the shop (straight lines × 1.3, lib/route-math.ts) and Save
 * writes the trip in that order.
 */
export function RoutePlanner({ data, tripId }: { data: Data; tripId: string | null }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const first = data.trips.find((t) => t.id === tripId) ?? null;
  const [trip, setTrip] = useState<Trip | null>(first);
  const [items, setItems] = useState<Item[]>(itemsOf(first ?? undefined));
  const [date, setDate] = useState(first?.date ?? data.today);
  const [driverId, setDriverId] = useState(first?.driverId ?? data.drivers[0]?.id ?? "");
  const [vehicleId, setVehicleId] = useState("");
  const shop0 = data.shops.find((s) => s.lat != null) ?? data.shops[0];
  const [shopId, setShopId] = useState(shop0?.id ?? "");
  const [mode, setMode] = useState<"pick" | "drop">("pick");
  const [pinFor, setPinFor] = useState<PlannerCustomer | null>(null);
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const [saved, setSaved] = useState(0);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  const [customers, setCustomers] = useState(data.customers);
  const [fitKey, setFitKey] = useState(`t${first?.id ?? "new"}`);

  const shop = data.shops.find((s) => s.id === shopId);
  const home: LatLng | null = shop?.lat != null && shop.lng != null ? { lat: shop.lat, lng: shop.lng } : null;
  const placed = items.filter((i): i is Item & LatLng => i.lat != null && i.lng != null);
  const origin = home ?? placed[0] ?? null;
  const km = origin ? loopKm(origin, placed, Boolean(home)) : 0;
  const mins = tripMinutes(km, items.length);
  const inPlan = new Set(items.flatMap((i) => ("partnerId" in i.plan ? [i.plan.partnerId] : [])));
  const hit = (c: PlannerCustomer) => !q || `${c.name} ${c.code} ${c.township ?? ""} ${c.city ?? ""} ${c.address ?? ""}`.toLowerCase().includes(q.toLowerCase());

  const pins: MapPin[] = useMemo(() => [
    ...customers.filter((c) => c.lat != null && c.lng != null && !inPlan.has(c.id))
      .map((c) => ({ id: `c:${c.id}`, lat: c.lat!, lng: c.lng!, kind: (q && hit(c) ? "match" : "customer") as MapPin["kind"], title: `${c.name} · tap to add` })),
    ...items.flatMap((i, k) => (i.lat != null && i.lng != null ? [{ id: `s:${i.key}`, lat: i.lat, lng: i.lng, n: k + 1, title: i.label,
      kind: (i.status === "DELIVERED" ? "done" : i.status === "FAILED" ? "failed" : "stop") as MapPin["kind"] }] : [])),
    ...(home ? [{ id: "shop", ...home, kind: "shop" as const, n: "M", title: shop?.name }] : []),
  ], [customers, items, home, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const line = origin && placed.length ? [{ id: "route", kind: "route" as const, pts: [origin, ...placed, ...(home ? [home] : [])].map((p) => [p.lat, p.lng] as [number, number]) }] : [];
  const fit = [...(home ? [home] : []), ...placed, ...(placed.length ? [] : customers.filter((c) => c.lat != null).map((c) => ({ lat: c.lat!, lng: c.lng! })))];

  const change = (next: Item[]) => { setItems(next); setSaved(0); setMsg(null); };
  const add = (c: PlannerCustomer) => {
    if (inPlan.has(c.id)) return;
    change([...items, { key: `p:${c.id}`, label: c.name, sub: [c.township, c.city].filter(Boolean).join(", ") || c.code, lat: c.lat, lng: c.lng, plan: { partnerId: c.id } }]);
  };
  const pick = (p: LatLng) => {
    if (pinFor) {
      const c = pinFor; setPinFor(null);
      start(async () => {
        const r = await setCustomerPin(c.id, p.lat, p.lng);
        if ("error" in r) { setMsg({ err: r.error }); return; }
        setCustomers((cs) => cs.map((x) => (x.id === c.id ? { ...x, lat: p.lat, lng: p.lng } : x)));
        setItems((its) => its.map((i) => ("partnerId" in i.plan && i.plan.partnerId === c.id ? { ...i, lat: p.lat, lng: p.lng } : i)));
        setMsg({ ok: `${c.name} is on the map` });
      });
      return;
    }
    if (mode !== "drop") return;
    const name = `Pin ${++pinNo}`;
    change([...items, { key: `x:${Date.now()}`, label: name, sub: `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`, lat: p.lat, lng: p.lng, plan: { place: name, lat: p.lat, lng: p.lng } }]);
  };
  const onPin = (id: string) => {
    if (id.startsWith("c:")) { const c = customers.find((x) => x.id === id.slice(2)); if (c) add(c); }
  };
  const chooseTrip = (t: Trip | null) => {
    setTrip(t); setItems(itemsOf(t ?? undefined)); setSaved(0); setMsg(null);
    setDate(t?.date ?? data.today); if (t?.driverId) setDriverId(t.driverId);
    setFitKey(`t${t?.id ?? "new"}${Date.now()}`);
  };
  const doOptimize = () => {
    if (!origin) return;
    const before = km;
    const done = items.filter((i) => i.status && i.status !== "PENDING");
    const open = items.filter((i) => !i.status || i.status === "PENDING");
    const next = [...done, ...optimize(origin, open, Boolean(home))];
    setItems(next);
    const after = loopKm(origin, next.filter((i): i is Item & LatLng => i.lat != null && i.lng != null), Boolean(home));
    setSaved(before - after);
    setMsg({ ok: before - after > 0.05 ? `Shorter by ${fmtKm(before - after)} km` : "Already the shortest order" });
  };
  const save = () => start(async () => {
    const r = await saveTripPlan({ tripId: trip?.id ?? null, date, driverId: driverId || null, vehicleId: vehicleId || null, locationId: shopId || null, items: items.map((i) => i.plan) });
    if ("error" in r) { setMsg({ err: r.error }); return; }
    setMsg({ ok: `${r.tripNo} saved · ${items.length} stops` });
    router.replace(`/logistics/plan?trip=${r.tripId}`);
    router.refresh();
  });
  const move = (k: number, d: number) => { const n = [...items]; [n[k], n[k + d]] = [n[k + d], n[k]]; change(n); };

  const rows = customers.filter(hit);
  let prev: LatLng | null = origin;
  return (
    <div className="hrx">
      <section className="hrx-hello">
        <div>
          <h1>Route planner</h1>
          <div className="hrx-row">
            <button type="button" aria-pressed={!trip} className={`hrx-pill${!trip ? " ink" : ""}`} onClick={() => chooseTrip(null)}>+ New trip</button>
            {data.trips.map((t) => (
              <button key={t.id} type="button" aria-pressed={trip?.id === t.id} className={`hrx-pill${trip?.id === t.id ? " ink" : ""}`} onClick={() => chooseTrip(t)}>
                {t.no} · {t.driver ?? "no driver"} · {t.stops.length}
              </button>
            ))}
          </div>
        </div>
        <div className="hrx-heads">
          <div><b>{items.length}</b><span>Stops</span></div>
          <div><b>{fmtKm(km)}<small style={{ fontSize: 22, color: "var(--hx-sub)", alignSelf: "flex-end", marginBottom: 6 }}> km</small>{saved > 0.05 && <em>−{fmtKm(saved)}</em>}</b><span>{home ? "Loop from the shop" : "From the first stop"}</span></div>
          <div><b>{items.length ? hm(mins) : "—"}</b><span>On the road</span></div>
        </div>
      </section>

      <div className="lgx-map-wrap">
        <TileMap className="lgx-map" pins={pins} lines={line} fit={fit.length ? fit : home ? [home] : []} fitKey={fitKey} onPick={pick} onPin={onPin} label="Planning map"
          pickLabel={pinFor ? `Pin ${pinFor.name} at the crosshair` : mode === "drop" ? "Add a stop at the crosshair" : undefined}>
          <div className="lgx-over">
            <label className="lgx-search">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Customer, township or street" aria-label="Find a customer" />
            </label>
            <div className="lgx-seg" role="group" aria-label="What a tap on the map does">
              <button type="button" aria-pressed={mode === "pick"} className={mode === "pick" ? "on" : ""} onClick={() => { setMode("pick"); setPinFor(null); }}>Pick customers</button>
              <button type="button" aria-pressed={mode === "drop"} className={mode === "drop" ? "on" : ""} onClick={() => { setMode("drop"); setPinFor(null); }}>Drop a pin</button>
            </div>
          </div>
          {(pinFor || mode === "drop") && (
            <div className="lgx-banner" role="status">
              {pinFor ? `Tap the map where ${pinFor.name} is` : "Tap the map to add a stop"} (or arrow keys, then the button)
              <button type="button" onClick={() => { setPinFor(null); setMode("pick"); }}>Done</button>
            </div>
          )}
        </TileMap>

        <aside className="hrx-card lgx-side">
          <div className="hrx-cardhead"><span className="hrx-h2">{trip ? trip.no : "New trip"}</span><span className={`hrx-chip ${saved > 0.05 ? "ok" : "past"}`}>{trip ? trip.status.toLowerCase() : "draft"}</span></div>
          <div className="lgx-form">
            <label>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label>Driver<select value={driverId} onChange={(e) => setDriverId(e.target.value)}><option value="">—</option>{data.drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
            <label>Van<select value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}><option value="">—</option>{data.vehicles.map((v) => <option key={v.id} value={v.id}>{v.plate_no || v.code}</option>)}</select></label>
            <label>Starts at<select value={shopId} onChange={(e) => setShopId(e.target.value)}>{data.shops.map((s) => <option key={s.id} value={s.id}>{s.name}{s.lat == null ? " (no pin)" : ""}</option>)}</select></label>
          </div>
          <ol className="lgx-stops">
            {home && <li className="lgx-stop"><span className="lgx-n home">M</span><div><b>{shop?.name}</b><small>Start</small></div><span /></li>}
            {items.map((i, k) => {
              const leg = prev && i.lat != null && i.lng != null ? roadKm(prev, { lat: i.lat, lng: i.lng }) : null;
              if (i.lat != null && i.lng != null) prev = { lat: i.lat, lng: i.lng };
              const locked = Boolean(i.status && i.status !== "PENDING");
              return (
                <li key={i.key} className="lgx-stop">
                  <span className={`lgx-n${i.status === "DELIVERED" ? " done" : i.status === "FAILED" ? " failed" : ""}`}>{k + 1}</span>
                  <div><b>{i.label}</b><small>{i.lat == null ? "No pin yet · " : leg != null ? `+${fmtKm(leg)} km · ` : ""}{i.sub}</small></div>
                  <span className="lgx-acts">
                    <button type="button" className="hrx-round" disabled={k === 0} onClick={() => move(k, -1)} aria-label="Move up">↑</button>
                    <button type="button" className="hrx-round" disabled={locked} onClick={() => change(items.filter((_, j) => j !== k))} aria-label="Remove">×</button>
                  </span>
                </li>
              );
            })}
            {!items.length && <li className="lgx-stop"><span /><small>No stops yet. Tap a customer&apos;s pin, use + Add below, or Drop a pin.</small><span /></li>}
          </ol>
          {msg?.err && <div className="lgx-err" role="alert">{msg.err}</div>}
          {msg?.ok && <div className="hrx-chip ok" role="status" style={{ alignSelf: "flex-start" }}>{msg.ok}</div>}
          <div className="lgx-btns">
            <button type="button" className="hrx-pill mint" disabled={placed.length < 2 || !origin} onClick={doOptimize}>Optimize route</button>
            <button type="button" className="hrx-pill ink" disabled={busy || !items.length} onClick={save}>{busy ? "Saving…" : trip ? "Save trip" : "Create trip"}</button>
          </div>
          <p className="lgx-note">Distance: straight lines × 1.3 for roads. Time: 18 km/h plus 8 minutes a stop.{!home && " Pin the shop (HR → Attendance setup) to count the loop from it."}</p>
        </aside>
      </div>

      <article className="hrx-card flush">
        <div className="hrx-cardhead pad"><span className="hrx-h2">Customers</span><span className="hrx-sub">{rows.length} · {customers.filter((c) => c.lat == null).length} still need a pin</span></div>
        <div className="hrx-scroll">
          <table className="hrx-table">
            <thead><tr><th>Customer</th><th>Address</th><th>Township</th><th>Map</th><th className="r" /></tr></thead>
            <tbody>
              {rows.slice(0, all || q ? 200 : 10).map((c) => (
                <tr key={c.id}>
                  <td><b style={{ fontWeight: 500 }}>{c.name}</b><div className="hrx-sub">{c.code}{c.phone ? ` · ${c.phone}` : ""}</div></td>
                  <td>{c.address || "—"}</td>
                  <td>{[c.township, c.city].filter(Boolean).join(", ") || "—"}</td>
                  <td>{c.lat != null ? <span className="hrx-chip ok">On the map</span> : <span className="hrx-chip wait">No pin yet</span>}</td>
                  <td className="r">
                    <span style={{ display: "inline-flex", gap: 6 }}>
                      <button type="button" className="hrx-pill sm" onClick={() => { setPinFor(c); setMode("pick"); window.scrollTo({ top: 0, behavior: "smooth" }); document.querySelector<HTMLElement>(".lgx-map")?.focus({ preventScroll: true }); }}>{c.lat != null ? "Move pin" : "Set pin"}</button>
                      {inPlan.has(c.id)
                        ? <button type="button" className="hrx-pill sm" onClick={() => change(items.filter((i) => !("partnerId" in i.plan && i.plan.partnerId === c.id)))}>Added ✓</button>
                        : <button type="button" className="hrx-pill sm ink" onClick={() => add(c)}>+ Add</button>}
                    </span>
                  </td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={5} className="hrx-sub">No customer matches.</td></tr>}
            </tbody>
          </table>
        </div>
        {!q && rows.length > 10 && <div style={{ padding: "6px 22px 14px" }}><button type="button" className="hrx-pill sm" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length}`}</button></div>}
      </article>
    </div>
  );
}
