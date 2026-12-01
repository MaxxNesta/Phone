"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * A street map with no library (2026-12-01): OpenStreetMap's own tiles, turned
 * dark in CSS (app/logistics.css .tmap-tile), placed with Web Mercator maths, and an SVG layer on top for pins and
 * lines. Drag to move, wheel or +/− to zoom, tap empty map to pick a point.
 * Whole zoom steps only (no animation): enough for planning and watching a
 * day's trips, and about 150 lines instead of a 40 KB dependency.
 *
 * Tiles: © OpenStreetMap contributors, under OSM's tile usage policy, which
 * suits testing and light use. ponytail: a busy production site needs its own
 * tile plan (MapTiler, Stadia, or self-hosted): this one constant changes.
 */
const TILE = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const SIZE = 256, MIN_Z = 3, MAX_Z = 19;

export type LatLng = { lat: number; lng: number };
export type MapPin = LatLng & {
  id: string;
  kind: "shop" | "stop" | "done" | "failed" | "arrived" | "customer" | "match" | "driver" | "me" | "place";
  n?: number | string; title?: string; accuracy?: number | null;
};
export type MapLine = { id: string; pts: [number, number][]; kind: "route" | "trail" };

const world = (z: number) => SIZE * 2 ** z;
function project(p: LatLng, z: number) {
  const s = Math.sin((Math.max(-85, Math.min(85, p.lat)) * Math.PI) / 180);
  return { x: ((p.lng + 180) / 360) * world(z), y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world(z) };
}
function unproject(x: number, y: number, z: number): LatLng {
  const n = Math.PI - (2 * Math.PI * y) / world(z);
  return { lat: (180 / Math.PI) * Math.atan(Math.sinh(n)), lng: (x / world(z)) * 360 - 180 };
}

/** The zoom and centre that show every point, with some room around them. */
export function fitView(pts: LatLng[], w: number, h: number, pad = 60): { z: number; c: LatLng } {
  if (!pts.length) return { z: 12, c: { lat: 16.8, lng: 96.15 } };
  if (pts.length === 1) return { z: 14, c: pts[0] };
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
  const c = { lat: (Math.min(...lats) + Math.max(...lats)) / 2, lng: (Math.min(...lngs) + Math.max(...lngs)) / 2 };
  for (let z = 17; z > MIN_Z; z--) {
    const a = project({ lat: Math.max(...lats), lng: Math.min(...lngs) }, z), b = project({ lat: Math.min(...lats), lng: Math.max(...lngs) }, z);
    if (b.x - a.x <= w - 2 * pad && b.y - a.y <= h - 2 * pad) return { z, c };
  }
  return { z: MIN_Z, c };
}

export function TileMap({ pins, lines = [], fit, fitKey, onPick, onPin, follow, className, children, label = "Map", pickLabel }: {
  pins: MapPin[]; lines?: MapLine[];
  /** Points to fit the view to, whenever fitKey changes. */
  fit: LatLng[]; fitKey: string;
  onPick?: (p: LatLng) => void; onPin?: (id: string) => void;
  /** Keep this pin in view as it moves (the driver's own dot). */
  follow?: LatLng | null;
  className?: string; children?: React.ReactNode;
  /** What the map shows, for screen readers. */
  label?: string;
  /**
   * When a tap on the map would place something, the same can be done
   * without a pointer (WCAG 2.1.1): a crosshair marks the centre and this
   * button places it there. Move the map with the arrow keys first.
   */
  pickLabel?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<{ z: number; c: LatLng } | null>(null);
  const drag = useRef<{ x: number; y: number; c: { x: number; y: number }; moved: boolean } | null>(null);

  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const fitRef = useRef(fit); fitRef.current = fit;
  useEffect(() => { if (size.w) setView(fitView(fitRef.current, size.w, size.h)); }, [fitKey, size.w > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  // Following: pan when the followed point leaves the middle of the map.
  useEffect(() => {
    if (!follow || !view || !size.w) return;
    const c = project(view.c, view.z), f = project(follow, view.z);
    if (Math.abs(f.x - c.x) > size.w * 0.3 || Math.abs(f.y - c.y) > size.h * 0.3) setView({ z: view.z, c: follow });
  }, [follow?.lat, follow?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  const v = view ?? { z: 12, c: fit[0] ?? { lat: 16.8, lng: 96.15 } };
  const centre = project(v.c, v.z);
  const ox = centre.x - size.w / 2, oy = centre.y - size.h / 2;
  const at = useCallback((p: LatLng) => { const q = project(p, v.z); return { x: q.x - ox, y: q.y - oy }; }, [v.z, ox, oy]);

  const tiles = useMemo(() => {
    if (!size.w) return [];
    const n = 2 ** v.z, out: { k: string; x: number; y: number; src: string }[] = [];
    for (let ty = Math.floor(oy / SIZE); ty <= Math.floor((oy + size.h) / SIZE); ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = Math.floor(ox / SIZE); tx <= Math.floor((ox + size.w) / SIZE); tx++) {
        const wx = ((tx % n) + n) % n;
        out.push({ k: `${v.z}/${tx}/${ty}`, x: tx * SIZE - ox, y: ty * SIZE - oy, src: TILE(v.z, wx, ty) });
      }
    }
    return out;
  }, [v.z, ox, oy, size.w, size.h]);

  const zoomAt = (dz: number, sx = size.w / 2, sy = size.h / 2) => {
    const z = Math.max(MIN_Z, Math.min(MAX_Z, v.z + dz)); if (z === v.z) return;
    const under = unproject(ox + sx, oy + sy, v.z), u = project(under, z);
    setView({ z, c: unproject(u.x - sx + size.w / 2, u.y - sy + size.h / 2, z) });
  };
  useEffect(() => {
    const el = box.current; if (!el) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); zoomAt(e.deltaY > 0 ? -1 : 1, e.clientX - r.left, e.clientY - r.top); };
    el.addEventListener("wheel", wheel, { passive: false }); return () => el.removeEventListener("wheel", wheel);
  });

  const mpp = (156543.03392 * Math.cos((v.c.lat * Math.PI) / 180)) / 2 ** v.z; // metres per pixel
  return (
    <div ref={box} className={`tmap ${className ?? ""}`} tabIndex={0} role="group" aria-roledescription="map"
      aria-label={`${label}. Arrow keys move the map, plus and minus zoom.`}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        const step = 120, moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (moves[e.key]) {
          e.preventDefault(); const [dx, dy] = moves[e.key];
          // From the latest view, so quick repeated presses each move the map.
          setView((cur) => { const w = cur ?? v, c = project(w.c, w.z); return { z: w.z, c: unproject(c.x + dx, c.y + dy, w.z) }; });
        }
        else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomAt(1); }
        else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomAt(-1); }
      }}
      onPointerDown={(e) => { if ((e.target as Element).closest("button, a, .tmap-pin")) return; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, c: centre, moved: false }; }}
      onPointerMove={(e) => {
        const d = drag.current; if (!d) return;
        const dx = e.clientX - d.x, dy = e.clientY - d.y; if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
        if (d.moved) setView({ z: v.z, c: unproject(d.c.x - dx, d.c.y - dy, v.z) });
      }}
      onPointerUp={(e) => {
        const d = drag.current; drag.current = null; if (!d || d.moved || !onPick) return;
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        onPick(unproject(ox + e.clientX - r.left, oy + e.clientY - r.top, v.z));
      }}
      onDoubleClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); zoomAt(1, e.clientX - r.left, e.clientY - r.top); }}>
      {tiles.map((t) => <img key={t.k} src={t.src} alt="" draggable={false} className="tmap-tile" style={{ left: t.x, top: t.y }} />)}
      <svg className="tmap-svg" width={size.w} height={size.h} aria-hidden="true">
        {lines.map((l) => {
          const d = l.pts.map(([lat, lng], i) => { const q = at({ lat, lng }); return `${i ? "L" : "M"}${q.x.toFixed(1)},${q.y.toFixed(1)}`; }).join("");
          return <g key={l.id} className={`tmap-line ${l.kind}`}><path d={d} className="casing" /><path d={d} /></g>;
        })}
        {pins.filter((p) => p.accuracy && p.kind === "me").map((p) => { const q = at(p); return <circle key={`acc${p.id}`} cx={q.x} cy={q.y} r={Math.min(300, (p.accuracy ?? 0) / mpp)} className="tmap-acc" />; })}
      </svg>
      {pins.map((p) => {
        const q = at(p);
        if (q.x < -40 || q.y < -40 || q.x > size.w + 40 || q.y > size.h + 40) return null;
        return (
          <button key={p.id} type="button" className={`tmap-pin ${p.kind}`} style={{ left: q.x, top: q.y }} title={p.title}
            aria-label={p.title ?? String(p.n ?? p.kind)} onClick={(e) => { e.stopPropagation(); onPin?.(p.id); }} tabIndex={onPin ? 0 : -1}>
            {p.n != null ? <span>{p.n}</span> : null}
          </button>
        );
      })}
      <div className="tmap-zoom">
        <button type="button" onClick={() => zoomAt(1)} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => zoomAt(-1)} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => size.w && setView(fitView(fit, size.w, size.h))} aria-label="Fit everything" title="Fit everything">⤢</button>
      </div>
      {pickLabel && onPick && <>
        <span className="tmap-cross" aria-hidden="true" />
        <button type="button" className="tmap-pick" onClick={() => onPick(v.c)}>{pickLabel}</button>
      </>}
      {children}
      <div className="tmap-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors</div>
    </div>
  );
}
