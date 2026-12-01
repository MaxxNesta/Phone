"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { TileMap, type MapLine, type MapPin } from "@/components/tile-map";
import { liveBoardAction } from "@/lib/logistics-actions";
import type { liveBoard } from "@/lib/logistics";

type Board = Awaited<ReturnType<typeof liveBoard>>;
const ago = (iso: string) => {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};
const kmh = (mps: number | null) => (mps != null && mps >= 0 ? `${Math.round(mps * 3.6)} km/h` : null);

/**
 * The live map (2026-12-01): each driver's latest GPS point, the trail of
 * every trip on the road, and its stops coloured by what happened. Refreshes
 * every five seconds while the page is open and visible.
 */
export function LiveMap({ initial }: { initial: Board }) {
  const [b, setB] = useState(initial);
  const [sel, setSel] = useState<string | null>(initial.trips.find((t) => t.status === "DISPATCHED")?.id ?? null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      try { setB(await liveBoardAction()); } catch { /* keep the last board */ }
      tick((x) => x + 1);
    }, 5000);
    return () => clearInterval(t);
  }, []);

  const trips = b.trips;
  const shown = sel ? trips.filter((t) => t.id === sel) : trips;
  const pins: MapPin[] = useMemo(() => [
    ...shown.flatMap((t) => t.stops.flatMap((s) => (s.lat != null && s.lng != null ? [{
      id: `s:${s.id}`, lat: s.lat, lng: s.lng, n: s.seq, title: `${t.no} · ${s.seq}. ${s.label}`,
      kind: (s.status === "DELIVERED" ? "done" : s.status === "FAILED" ? "failed" : s.arrivedAt ? "arrived" : "stop") as MapPin["kind"],
    }] : []))),
    ...shown.flatMap((t) => (t.start ? [{ id: `h:${t.id}`, lat: t.start.lat, lng: t.start.lng, kind: "shop" as const, n: "M", title: t.start.name }] : [])),
    ...b.drivers.map((d) => ({ id: `d:${d.id}`, lat: d.lat, lng: d.lng, kind: "driver" as const, n: d.name.slice(0, 1), title: `${d.name} · ${ago(d.at)}` })),
  ], [b, sel]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines: MapLine[] = shown.flatMap((t) => {
    const out: MapLine[] = [];
    const plan = t.stops.filter((s) => s.lat != null && s.status === "PENDING").map((s) => [s.lat!, s.lng!] as [number, number]);
    if (plan.length) out.push({ id: `p:${t.id}`, kind: "route", pts: plan });
    const trail = b.trails[t.id];
    if (trail?.length > 1) out.push({ id: `t:${t.id}`, kind: "trail", pts: trail });
    return out;
  });
  const fit = [...pins.map((p) => ({ lat: p.lat, lng: p.lng })), ...lines.flatMap((l) => l.pts.map(([lat, lng]) => ({ lat, lng })))];
  const onRoad = trips.filter((t) => t.status === "DISPATCHED").length;
  const done = trips.flatMap((t) => t.stops).filter((s) => s.status === "DELIVERED").length;
  const all = trips.flatMap((t) => t.stops).length;
  const fresh = b.drivers.filter((d) => Date.now() - new Date(d.at).getTime() < 120_000).length;

  return (
    <div className="hrx">
      <section className="hrx-hello">
        <div>
          <h1>Live map</h1>
          <div className="hrx-row">
            <button type="button" aria-pressed={!sel} className={`hrx-pill${!sel ? " ink" : ""}`} onClick={() => setSel(null)}>All trips</button>
            {trips.map((t) => <button key={t.id} type="button" aria-pressed={sel === t.id} className={`hrx-pill${sel === t.id ? " ink" : ""}`} onClick={() => setSel(t.id)}>{t.no} · {t.driver ?? "—"}</button>)}
          </div>
        </div>
        <div className="hrx-heads">
          <div><b>{fresh}</b><span>Phones live</span></div>
          <div><b>{onRoad}</b><span>On the road</span></div>
          <div><b>{done}<em>{all ? Math.round((done / all) * 100) : 0}%</em></b><span>Stops done</span></div>
        </div>
      </section>
      <div className="lgx-map-wrap">
        <TileMap className="lgx-map" label="Live map of drivers and stops" pins={pins} lines={lines} fit={fit} fitKey={`${sel ?? "all"}`} onPin={(id) => { if (id.startsWith("d:")) { const d = b.drivers.find((x) => x.id === id.slice(2)); if (d?.tripId) setSel(d.tripId); } }} />
        <aside className="hrx-card lgx-side">
          <div className="hrx-cardhead"><span className="hrx-h2">Drivers</span><span className="hrx-sub">updates every 5 s</span></div>
          <div className="hrx-list">
            {b.drivers.length === 0 && <span className="hrx-sub">No phone has sent a position today. A driver taps Start trip in the driver app.</span>}
            {b.drivers.map((d) => {
              const live = Date.now() - new Date(d.at).getTime() < 120_000;
              const t = trips.find((x) => x.id === d.tripId);
              return (
                <button key={d.id} type="button" className="hrx-person" style={{ background: "none", border: 0, textAlign: "left", cursor: "pointer", font: "inherit", color: "inherit" }} onClick={() => t && setSel(t.id)}>
                  <span className={`lgx-dot${live ? "" : " stale"}`} aria-hidden="true" />
                  <span><b>{d.name}</b><small>{t ? `${t.no} · ` : ""}{ago(d.at)}{kmh(d.speed) ? ` · ${kmh(d.speed)}` : ""}{d.accuracy ? ` · ±${Math.round(d.accuracy)} m` : ""}</small></span>
                </button>
              );
            })}
          </div>
          {shown.map((t) => (
            <div key={t.id} className="hrx-list">
              <div className="hrx-cardhead"><span><Link href={`/logistics/trips/${t.id}`}>{t.no}</Link> · {t.driver ?? "no driver"}</span><span className={`hrx-chip ${t.status === "DISPATCHED" ? "lime" : t.status === "CLOSED" ? "ok" : "past"}`}>{t.status === "DISPATCHED" ? "On the road" : t.status.toLowerCase()}</span></div>
              <ol className="lgx-stops" style={{ maxHeight: 260 }}>
                {t.stops.map((s) => (
                  <li key={s.id} className="lgx-stop">
                    <span className={`lgx-n${s.status === "DELIVERED" ? " done" : s.status === "FAILED" ? " failed" : ""}`}>{s.seq}</span>
                    <div><b>{s.label}</b><small>{s.status === "DELIVERED" ? "Done" : s.status === "FAILED" ? (s.reason ?? "Failed") : s.arrivedAt ? `Arrived ${ago(s.arrivedAt)}` : s.lat == null ? "No pin" : "To go"}</small></div>
                    <span />
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}
