/**
 * Distances and stop order for the route planner (2026-12-01). Pure, so the
 * planner page, the server and scripts/check-route-math.mts share it.
 *
 * ponytail: straight-line (haversine) distance × ROAD_FACTOR, and nearest
 * neighbour + 2-opt. Good for a day's 5–40 stops; real road distances need a
 * routing service (OSRM, GraphHopper, Google), which the owner has not chosen.
 */
export type Pt = { lat: number; lng: number };

/** Roads are longer than the straight line; Yangon and Bangkok grids run about 1.3×. */
export const ROAD_FACTOR = 1.3;
/** Average city speed, km/h, and minutes spent at each stop. */
export const CITY_KMH = 18;
export const STOP_MIN = 8;

const R = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

/** Straight-line kilometres between two points. */
export function km(a: Pt, b: Pt) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Road kilometres, estimated. */
export const roadKm = (a: Pt, b: Pt) => km(a, b) * ROAD_FACTOR;

/** The whole loop: start, every stop in order, back to start (when `back`). */
export function loopKm(start: Pt, stops: Pt[], back = true) {
  let d = 0, at = start;
  for (const s of stops) { d += roadKm(at, s); at = s; }
  return stops.length && back ? d + roadKm(at, start) : d;
}

/** Minutes on the road: driving at CITY_KMH plus STOP_MIN at each stop. */
export const tripMinutes = (kmTotal: number, stops: number) => Math.round((kmTotal / CITY_KMH) * 60 + stops * STOP_MIN);

/**
 * The shortest order found: nearest neighbour from the start, then 2-opt
 * (reverse any stretch that makes the loop shorter) until nothing improves.
 * Stops without a point keep their place at the end, in their old order.
 */
export function optimize<T extends { lat?: number | null; lng?: number | null }>(start: Pt, stops: T[], back = true): T[] {
  const placed = stops.filter((s): s is T & Pt => s.lat != null && s.lng != null);
  const rest = stops.filter((s) => s.lat == null || s.lng == null);
  const left = [...placed];
  let out: (T & Pt)[] = [], at: Pt = start;
  while (left.length) {
    let bi = 0, bd = Infinity;
    left.forEach((s, i) => { const d = km(at, s); if (d < bd) { bd = d; bi = i; } });
    at = left.splice(bi, 1)[0];
    out.push(at as T & Pt);
  }
  for (let better = true; better;) {
    better = false;
    for (let i = 0; i < out.length - 1; i++) for (let j = i + 1; j < out.length; j++) {
      const t = [...out.slice(0, i), ...out.slice(i, j + 1).reverse(), ...out.slice(j + 1)];
      if (loopKm(start, t, back) < loopKm(start, out, back) - 1e-9) { out = t; better = true; }
    }
  }
  return [...out, ...rest];
}

/** Within reach of a stop: the phone is this close (metres), allowing for its own accuracy up to 100 m. */
export const ARRIVE_M = 120;
export const near = (a: Pt, b: Pt, accuracyM = 0) => km(a, b) * 1000 <= ARRIVE_M + Math.min(Math.max(accuracyM, 0), 100);
