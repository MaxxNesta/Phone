"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { plainName } from "@/components/delivery-ui";
import { TileMap, type LatLng, type MapPin } from "@/components/tile-map";
import { loopKm, optimize, roadKm, tripMinutes } from "@/lib/route-math";
import { saveTripPlan, setCustomerPin, setStartPin, type PlanItem } from "@/lib/logistics-actions";
import type { Trip, PlannerCustomer, PlannerDelivery } from "@/lib/logistics";

type Data = {
  trips: Trip[]; customers: PlannerCustomer[]; deliveries: PlannerDelivery[]; today: string;
  drivers: { id: string; code: string; name: string }[];
  vehicles: { id: string; code: string; plate_no: string }[];
  shops: { id: string; code: string; name: string; lat: number | null; lng: number | null }[];
};
type Item = { key: string; label: string; sub: string; lat: number | null; lng: number | null; status?: string; plan: PlanItem;
  /** Whose pin puts it on the map; a dropped pin has none. */
  customerId?: string | null };
type PinFor = { kind: "customer" | "start"; id: string; name: string };

const fmtKm = (k: number) => (k < 10 ? k.toFixed(1) : Math.round(k).toString());
const hm = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
let pinNo = 0;

function itemsOf(t: Trip | undefined): Item[] {
  return (t?.stops ?? []).map((s) => ({
    key: s.id, label: s.label, sub: [s.kind === "COD" ? "Cash on delivery" : s.kind === "DELIVERY" ? "Delivery" : s.kind === "VISIT" ? "Visit" : "Place", s.docNo].filter(Boolean).join(" · "),
    lat: s.lat, lng: s.lng, status: s.status, plan: { stopId: s.id }, customerId: s.partnerId,
  }));
}

const money = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/**
 * The route planner: an extension of Delivery (owner, 2026-12-30). Delivery
 * decides what goes with which driver; here a driver's deliveries are put in
 * the best order. Choose the driver and they are on the trip. Also: tap a
 * customer's pin or "+ Add" to put them on the trip, drop a pin for a place,
 * set a pin for a customer who has none, then Optimize finds the shortest
 * loop from where the truck starts (straight lines × 1.3, lib/route-math.ts) and Save
 * writes the trip in that order.
 */
export function RoutePlanner({ data, tripId }: { data: Data; tripId: string | null }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const first = data.trips.find((t) => t.id === tripId) ?? null;
  const [trip, setTrip] = useState<Trip | null>(first);
  const driver0 = first ? first.driverId ?? "" : data.drivers.find((d) => data.deliveries.some((x) => x.driverId === d.id))?.id ?? data.drivers[0]?.id ?? "";
  const itemOf = (d: PlannerDelivery, cs = data.customers): Item => {
    const c = cs.find((x) => x.id === d.customerId);
    return { key: `d:${d.id}`, label: d.customer, sub: [d.collect ? `Collect ${money(d.collect)}` : null, d.goods].filter(Boolean).join(" · "), lat: c?.lat ?? null, lng: c?.lng ?? null, plan: { documentId: d.id }, customerId: d.customerId };
  };
  const forDriver = (id: string) => data.deliveries.filter((d) => d.driverId === id);
  const [items, setItems] = useState<Item[]>(() => (first ? itemsOf(first) : forDriver(driver0).map((d) => itemOf(d))));
  const [date, setDate] = useState(first?.date ?? data.today);
  const [driverId, setDriverId] = useState(driver0);
  const [vehicleId, setVehicleId] = useState(first?.vehicleId ?? "");
  const [shops, setShops] = useState(data.shops);
  const [shopId, setShopId] = useState(first?.locationId ?? data.shops[0]?.id ?? "");
  const [tab, setTab] = useState<"deliveries" | "customers">("deliveries");
  const [mode, setMode] = useState<"pick" | "drop">("pick");
  const [pinFor, setPinFor] = useState<PinFor | null>(null);
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const [saved, setSaved] = useState(0);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  const [customers, setCustomers] = useState(data.customers);
  const [fitKey, setFitKey] = useState(`t${first?.id ?? "new"}`);

  const shop = shops.find((s) => s.id === shopId);
  const home: LatLng | null = shop?.lat != null && shop.lng != null ? { lat: shop.lat, lng: shop.lng } : null;
  const placed = items.filter((i): i is Item & LatLng => i.lat != null && i.lng != null);
  const origin = home ?? placed[0] ?? null;
  const km = origin ? loopKm(origin, placed, Boolean(home)) : 0;
  const mins = tripMinutes(km, items.length);
  const inPlan = new Set(items.flatMap((i) => ("partnerId" in i.plan ? [i.plan.partnerId] : [])));
  const carried = new Set(items.flatMap((i) => ("documentId" in i.plan ? [i.plan.documentId] : [])));
  const noPin = items.filter((i) => i.lat == null).length;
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
    change([...items, { key: `p:${c.id}`, label: c.name, sub: [c.township, c.city].filter(Boolean).join(", ") || c.code, lat: c.lat, lng: c.lng, plan: { partnerId: c.id }, customerId: c.id }]);
  };
  const pick = (p: LatLng) => {
    if (pinFor) {
      const c = pinFor; setPinFor(null);
      start(async () => {
        const r = await (c.kind === "start" ? setStartPin : setCustomerPin)(c.id, p.lat, p.lng);
        if ("error" in r) { setMsg({ err: r.error }); return; }
        if (c.kind === "start") { setShops((ss) => ss.map((x) => (x.id === c.id ? { ...x, lat: p.lat, lng: p.lng } : x))); setSaved(0); setMsg({ ok: `Trucks start from ${c.name}` }); return; }
        setCustomers((cs) => cs.map((x) => (x.id === c.id ? { ...x, lat: p.lat, lng: p.lng } : x)));
        setItems((its) => its.map((i) => (i.customerId === c.id ? { ...i, lat: p.lat, lng: p.lng } : i)));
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
    setTrip(t); setItems(t ? itemsOf(t) : forDriver(driverId).map((d) => itemOf(d, customers))); setSaved(0); setMsg(null);
    setDate(t?.date ?? data.today); if (t) { setDriverId(t.driverId ?? ""); setVehicleId(t.vehicleId ?? ""); if (t.locationId) setShopId(t.locationId); }
    setFitKey(`t${t?.id ?? "new"}${Date.now()}`);
  };
  // Another driver: a new trip takes that driver's deliveries, and keeps the visits and dropped pins.
  const chooseDriver = (id: string) => {
    setDriverId(id);
    if (!trip) { change([...forDriver(id).map((d) => itemOf(d, customers)), ...items.filter((i) => !("documentId" in i.plan))]); setFitKey(`d${id}${Date.now()}`); }
  };
  const askPin = (p: PinFor) => {
    setPinFor(p); setMode("pick"); window.scrollTo({ top: 0, behavior: "smooth" }); document.querySelector<HTMLElement>(".lgx-map")?.focus({ preventScroll: true });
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
          <div><b>{fmtKm(km)}<small style={{ fontSize: 22, color: "var(--hx-sub)", alignSelf: "flex-end", marginBottom: 6 }}> km</small>{saved > 0.05 && <em>−{fmtKm(saved)}</em>}</b><span>{home ? "Loop from the start" : "From the first stop"}</span></div>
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
            <label>Driver<select value={driverId} onChange={(e) => chooseDriver(e.target.value)}><option value="">—</option>{data.drivers.map((d) => <option key={d.id} value={d.id}>{plainName(d.name)}{forDriver(d.id).length ? ` · ${forDriver(d.id).length} to plan` : ""}</option>)}</select></label>
            <label>Van<select value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}><option value="">—</option>{data.vehicles.map((v) => <option key={v.id} value={v.id}>{v.plate_no || v.code}</option>)}</select></label>
            <label>Truck starts at<select value={shopId} onChange={(e) => setShopId(e.target.value)}>{shops.map((s) => <option key={s.id} value={s.id}>{s.name}{s.lat == null ? " (no pin)" : ""}</option>)}</select></label>
          </div>
          {shop && <div className={`lgx-start${home ? "" : " need"}`}>
            <span>{home ? `Starts from ${shop.name}` : `Show where ${shop.name} is. Once only.`}</span>
            <button type="button" className={`hrx-pill sm${home ? "" : " ink"}`} disabled={busy} onClick={() => askPin({ kind: "start", id: shop.id, name: shop.name })}>{home ? "Move pin" : "Set pin"}</button>
          </div>}
          <ol className="lgx-stops">
            {home && <li className="lgx-stop"><span className="lgx-n home">M</span><div><b>{shop?.name}</b><small>Start</small></div><span /></li>}
            {items.map((i, k) => {
              const leg = prev && i.lat != null && i.lng != null ? roadKm(prev, { lat: i.lat, lng: i.lng }) : null;
              if (i.lat != null && i.lng != null) prev = { lat: i.lat, lng: i.lng };
              const locked = Boolean(i.status && i.status !== "PENDING");
              return (
                <li key={i.key} className="lgx-stop">
                  <span className={`lgx-n${i.status === "DELIVERED" ? " done" : i.status === "FAILED" ? " failed" : ""}`}>{k + 1}</span>
                  <div><b>{i.label}</b><small>{leg != null ? `+${fmtKm(leg)} km · ` : ""}{i.sub}</small></div>
                  <span className="lgx-acts">
                    {i.lat == null && i.customerId && !locked && <button type="button" className="hrx-pill sm lgx-pin" onClick={() => askPin({ kind: "customer", id: i.customerId!, name: i.label })}>Set pin</button>}
                    <button type="button" className="hrx-round" disabled={k === 0} onClick={() => move(k, -1)} aria-label="Move up">↑</button>
                    <button type="button" className="hrx-round" disabled={locked} onClick={() => change(items.filter((_, j) => j !== k))} aria-label="Remove">×</button>
                  </span>
                </li>
              );
            })}
            {!items.length && <li className="lgx-stop"><span /><small>Nothing to plan for this driver. Send goods with them on Today&apos;s deliveries first, or add a visit below.</small><span /></li>}
          </ol>
          {noPin > 0 && <p className="lgx-note" role="status">{noPin} {noPin === 1 ? "stop has" : "stops have"} no pin. They stay on the trip, after the others. The driver can save the pin at the door.</p>}
          {msg?.err && <div className="lgx-err" role="alert">{msg.err}</div>}
          {msg?.ok && <div className="hrx-chip ok" role="status" style={{ alignSelf: "flex-start" }}>{msg.ok}</div>}
          <div className="lgx-btns">
            <button type="button" className="hrx-pill mint" disabled={placed.length < 2 || !origin} onClick={doOptimize}>Optimize route</button>
            <button type="button" className="hrx-pill ink" disabled={busy || !items.length} onClick={save}>{busy ? "Saving…" : trip ? "Save trip" : "Create trip"}</button>
          </div>
          <p className="lgx-note">Distance: straight lines × 1.3 for roads. Time: 18 km/h plus 8 minutes a stop.</p>
        </aside>
      </div>

      <article className="hrx-card flush">
        <div className="hrx-cardhead pad"><span className="lgx-seg" role="group" aria-label="What to add">
          <button type="button" aria-pressed={tab === "deliveries"} className={tab === "deliveries" ? "on" : ""} onClick={() => setTab("deliveries")}>Deliveries · {data.deliveries.length}</button>
          <button type="button" aria-pressed={tab === "customers"} className={tab === "customers" ? "on" : ""} onClick={() => setTab("customers")}>Visit a customer</button>
        </span><span className="hrx-sub">{tab === "deliveries" ? "Sent, and not on a trip yet" : <>{rows.length} · {customers.filter((c) => c.lat == null).length} still need a pin</>}</span></div>
        {tab === "deliveries" && <div className="hrx-scroll">
          <table className="hrx-table">
            <thead><tr><th>Customer</th><th>Goods</th><th>Driver</th><th className="r">To collect</th><th>Map</th><th className="r" /></tr></thead>
            <tbody>
              {data.deliveries.map((d) => {
                const c = customers.find((x) => x.id === d.customerId), theirs = data.drivers.find((x) => x.id === d.driverId);
                return (
                  <tr key={d.id}>
                    <td><b style={{ fontWeight: 500 }}>{d.customer}</b><div className="hrx-sub">{d.no}{c?.township ? ` · ${c.township}` : ""}</div></td>
                    <td>{d.goods}</td><td>{theirs ? plainName(theirs.name) : "—"}</td><td className="r">{d.collect ? money(d.collect) : "—"}</td>
                    <td>{c?.lat != null ? <span className="hrx-chip ok">On the map</span> : <button type="button" className="hrx-pill sm" onClick={() => askPin({ kind: "customer", id: d.customerId, name: d.customer })}>Set pin</button>}</td>
                    <td className="r">{carried.has(d.id)
                      ? <button type="button" className="hrx-pill sm" onClick={() => change(items.filter((i) => !("documentId" in i.plan && i.plan.documentId === d.id)))}>Added ✓</button>
                      : d.driverId && d.driverId !== driverId
                        ? <button type="button" className="hrx-pill sm" disabled={Boolean(trip)} onClick={() => chooseDriver(d.driverId!)}>Plan {theirs ? plainName(theirs.name) : "driver"}</button>
                        : <button type="button" className="hrx-pill sm ink" onClick={() => change([...items, itemOf(d, customers)])}>+ Add</button>}</td>
                  </tr>
                );
              })}
              {!data.deliveries.length && <tr><td colSpan={6} className="hrx-sub">Every delivery on the way is on a trip. To send more, open <Link href="/sales/deliver/parcels">Today&apos;s deliveries</Link>.</td></tr>}
            </tbody>
          </table>
        </div>}
        {tab === "customers" && <div className="hrx-scroll">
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
                      <button type="button" className="hrx-pill sm" onClick={() => askPin({ kind: "customer", id: c.id, name: c.name })}>{c.lat != null ? "Move pin" : "Set pin"}</button>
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
        </div>}
        {tab === "customers" && !q && rows.length > 10 && <div style={{ padding: "6px 22px 14px" }}><button type="button" className="hrx-pill sm" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length}`}</button></div>}
      </article>
    </div>
  );
}
