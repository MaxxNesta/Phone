"use client";
import { useEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";

type Box = { x: number; y: number; w: number; h: number };

/**
 * Zoom and pan for an SVG map (2026-11-29): + and − change the scale about
 * the centre, dragging moves the map once it is zoomed in, and a drag never
 * counts as a click on the region under it. The wheel is left to the page,
 * so scrolling past the map still scrolls. `resetKey` puts the map back at
 * its whole extent, e.g. when another region is opened.
 */
export function useMapZoom(base: Box, resetKey: unknown) {
  const [k, setK] = useState(1);
  const [c, setC] = useState({ x: base.x + base.w / 2, y: base.y + base.h / 2 });
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean; scale: number } | null>(null);
  const moved = useRef(false);

  useEffect(() => { setK(1); setC({ x: base.x + base.w / 2, y: base.y + base.h / 2 }); }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // At full extent the map is exactly the base box, which may itself be moving (a fly-in).
  const w = base.w / k, h = base.h / k;
  const cx = k === 1 ? base.x + base.w / 2 : Math.min(base.x + base.w - w / 2, Math.max(base.x + w / 2, c.x));
  const cy = k === 1 ? base.y + base.h / 2 : Math.min(base.y + base.h - h / 2, Math.max(base.y + h / 2, c.y));
  const viewBox = `${cx - w / 2} ${cy - h / 2} ${w} ${h}`;

  const zoomTo = (next: number) => {
    const n = Math.min(8, Math.max(1, next));
    if (k === 1) setC({ x: cx, y: cy });
    setK(n);
  };
  const handlers = {
    onPointerDown: (e: React.PointerEvent<SVGSVGElement>) => {
      moved.current = false;
      if (k === 1 || e.button !== 0) return;
      const r = e.currentTarget.getBoundingClientRect();
      // SVG units per screen pixel; the map keeps its aspect, so the larger ratio is the one in use.
      drag.current = { x: e.clientX, y: e.clientY, cx, cy, moved: false, scale: Math.max(w / r.width, h / r.height) };
    },
    onPointerMove: (e: React.PointerEvent<SVGSVGElement>) => {
      const d = drag.current;
      if (!d) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      if (!d.moved) { d.moved = true; e.currentTarget.setPointerCapture(e.pointerId); }
      setC({ x: d.cx - dx * d.scale, y: d.cy - dy * d.scale });
    },
    onPointerUp: () => { moved.current = !!drag.current?.moved; drag.current = null; },
    onPointerCancel: () => { drag.current = null; },
    // A drag that ends over a region is not a click on it.
    onClickCapture: (e: React.MouseEvent) => { if (moved.current) { e.stopPropagation(); e.preventDefault(); moved.current = false; } },
  };
  // Labels keep their size on screen however far in: their CSS divides by --zk.
  const style = { "--zk": k } as React.CSSProperties;
  return { viewBox, k, style, zoomIn: () => zoomTo(k * 1.6), zoomOut: () => zoomTo(k / 1.6), reset: () => zoomTo(1), handlers, panning: k > 1 };
}

/** The + / − buttons over a map, and a reset once zoomed in. */
export function MapZoomControls({ z, className = "" }: { z: ReturnType<typeof useMapZoom>; className?: string }) {
  return (
    <div className={`mapzoom ${className}`} role="group" aria-label="Zoom the map">
      <button type="button" onClick={z.zoomIn} disabled={z.k >= 8} aria-label="Zoom in" title="Zoom in"><Plus size={13} strokeWidth={2.25} aria-hidden="true" /></button>
      <button type="button" onClick={z.zoomOut} disabled={z.k <= 1} aria-label="Zoom out" title="Zoom out"><Minus size={13} strokeWidth={2.25} aria-hidden="true" /></button>
      {z.k > 1 && <button type="button" onClick={z.reset} aria-label="Show the whole map" title="Show the whole map"><RotateCcw size={11} strokeWidth={2.25} aria-hidden="true" /></button>}
    </div>
  );
}
