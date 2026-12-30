/** One of an item's packs: how many pieces it holds. */
export type PackSize = { code: string; factor: number };

/**
 * A count of pieces as the shelf reads: 1 box = 5 packs = 30 pieces makes 100
 * pieces "3 BOX · 1 PKT · 4 PCS". Biggest pack first. Null when it makes no
 * whole pack, or the stock is below zero: the piece count already says it.
 */
export function packSplit(qty: number, packs: PackSize[], base: string): string | null {
  let left = qty;
  const parts: string[] = [];
  for (const p of [...packs].sort((a, b) => b.factor - a.factor)) {
    if (!(p.factor > 1)) continue;
    const n = Math.floor(left / p.factor + 1e-9);
    if (n <= 0) continue;
    parts.push(`${n.toLocaleString("en-US")} ${p.code}`);
    left = Math.round((left - n * p.factor) * 10000) / 10000;
  }
  if (!parts.length) return null;
  if (left > 0) parts.push(`${left.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${base}`);
  return parts.join(" · ");
}

/**
 * What the biggest pack holds, step by step: "1 BOX = 5 PKT = 30 PCS". A pack
 * that does not divide the biggest one evenly is left out of the line. Null
 * for an item with no packs.
 */
export function packSteps(packs: PackSize[], base: string): string | null {
  const [top, ...rest] = [...packs].filter((p) => p.factor > 1).sort((a, b) => b.factor - a.factor);
  if (!top) return null;
  const n = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const steps = rest.map((p) => ({ code: p.code, per: top.factor / p.factor }))
    .filter((p) => p.per > 1 && Math.abs(p.per - Math.round(p.per)) < 1e-9);
  return [`1 ${top.code}`, ...steps.map((p) => `${n(p.per)} ${p.code}`), `${n(top.factor)} ${base}`].join(" = ");
}

/**
 * One thing that happened to a shelf, oldest first. MOVE: pieces in or out, in
 * the pack they were counted in: 1 is by the piece, null is nobody said. OPEN:
 * packs opened into a smaller unit. PACK: packs made from what was smaller.
 */
export type ShelfEvent =
  | { kind: "MOVE"; qty: number; factor: number | null }
  | { kind: "OPEN"; qty: number; factor: number; into: number }
  | { kind: "PACK"; qty: number; factor: number };

const EPS = 1e-6;
const round = (n: number) => Math.round(n * 10000) / 10000;

/**
 * How the stock stands on the shelf, one figure per unit. Goods arrive in the
 * unit they were counted in. Goods leave from that unit and what is smaller;
 * when that is not enough the next pack up is opened one step: 3 pieces out of
 * 5 boxes leave 4 boxes, 5 packs and 2 pieces. Loose stock always goes before
 * a pack is opened. The figures add up to the pieces, whatever happened.
 * `onStep` is given the shelf before and after each event.
 */
export function shelfUnits<E extends ShelfEvent>(events: E[], packs: PackSize[], base: string,
  onStep?: (e: E, before: Record<string, number>, after: Record<string, number>) => void): Record<string, number> {
  // Biggest first; the piece is last.
  const units = [...packs.filter((p) => p.factor > 1).sort((a, b) => b.factor - a.factor), { code: base, factor: 1 }];
  const last = units.length - 1;
  const have = units.map(() => 0);
  const at = (factor: number | null) => {
    if (factor === null) return 0;
    const i = units.findIndex((u) => Math.abs(u.factor - factor) < EPS);
    return i < 0 ? 0 : i;
  };
  /** Puts pieces down as whole packs from unit `from` on, the rest loose. */
  const put = (pieces: number, from: number) => {
    let left = pieces;
    for (let i = from; i < last; i++) {
      const n = Math.max(0, Math.floor(left / units[i].factor + EPS));
      have[i] += n;
      left = round(left - n * units[i].factor);
    }
    have[last] = round(have[last] + left);
  };
  /** Takes pieces from unit `from` and smaller, opening the next pack up when they run out. */
  const take = (pieces: number, from: number) => {
    let need = pieces;
    for (;;) {
      for (let i = from; i <= last && need > EPS; i++) {
        const n = i === last ? Math.min(Math.max(have[i], 0), need) : Math.min(have[i], Math.floor(need / units[i].factor + EPS));
        have[i] = round(have[i] - n);
        need = round(need - n * units[i].factor);
      }
      if (need <= EPS) return;
      let open = last - 1;
      while (open >= 0 && have[open] < 1) open--;
      // Sold ahead of its receipt: below zero stays in pieces.
      if (open < 0) { have[last] = round(have[last] - need); return; }
      const n = Math.min(have[open], Math.max(1, Math.floor(need / units[open].factor + EPS)));
      have[open] -= n;
      put(n * units[open].factor, open + 1);
    }
  };
  const counts = () => Object.fromEntries(units.map((u, k) => [u.code, have[k]] as const).filter(([, n]) => n !== 0));
  const apply = (e: ShelfEvent) => {
    const i = at(e.factor);
    if (e.kind === "MOVE") {
      if (e.qty < 0) return take(-e.qty, i);
      // A receipt settles what was sold ahead of it first.
      const owed = Math.min(e.qty, Math.max(0, -have[last]));
      have[last] = round(have[last] + owed);
      put(round(e.qty - owed), i);
    } else if (Math.abs(units[i].factor - e.factor) > EPS || i === last) {
      return; // The pack has been resized or removed since.
    } else if (e.kind === "OPEN") {
      const n = Math.min(have[i], e.qty);
      const into = Math.max(i + 1, at(e.into));
      have[i] -= n;
      for (let k = 0; k < n; k++) put(units[i].factor, into);
    } else {
      const loose = have.slice(i + 1).reduce((sum, h, k) => sum + Math.max(h, 0) * units[i + 1 + k].factor, 0);
      const n = Math.min(e.qty, Math.floor(loose / units[i].factor + EPS));
      if (n > 0) { take(n * units[i].factor, i + 1); have[i] += n; }
    }
  };
  for (const e of events) {
    const before = onStep && counts();
    apply(e);
    if (onStep) onStep(e, before!, counts());
  }
  return counts();
}

/** One line of goods as a person reads it: "MAMA instant noodle", "2 PKT". */
export type Goods = { item: string; counted: string };

/** Pieces in the unit they were sold in: 60 sold by the packet of 30 is "2 PKT". A part pack is said in pieces. */
export function soldAs(pieces: number, line: { pack?: string | null; factor?: number | null; base: string }): string {
  const n = pieces / (line.factor || 1);
  const whole = Math.abs(n - Math.round(n)) < EPS;
  return `${(whole ? Math.round(n) : pieces).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${whole && line.pack ? line.pack : line.base}`;
}

/** Counts per unit in words, biggest first: "4 BOX · 7 PKT". */
export function unitsText(counts: Record<string, number>, packs: PackSize[], base: string): string {
  const order = [...packs].sort((a, b) => b.factor - a.factor).map((p) => p.code);
  return [...order, base].filter((u) => counts[u])
    .map((u) => `${counts[u].toLocaleString("en-US", { maximumFractionDigits: 2 })} ${u}`).join(" · ") || `0 ${base}`;
}

/** The shelf after one more step, from what it holds now: the preview, and what saving it will do. */
export function convertUnits(now: Record<string, number>, step: Exclude<ShelfEvent, { kind: "MOVE" }>, packs: PackSize[], base: string) {
  const stock: ShelfEvent[] = [...packs.map((p) => ({ code: p.code, factor: p.factor })), { code: base, factor: 1 }]
    .filter((u) => now[u.code]).map((u) => ({ kind: "MOVE", qty: now[u.code] * u.factor, factor: u.factor }));
  return shelfUnits([...stock, step], packs, base);
}

/** How many of a pack could be made from what is smaller than it. */
export function canPack(now: Record<string, number>, factor: number, packs: PackSize[], base: string): number {
  const loose = packs.filter((p) => p.factor < factor).reduce((n, p) => n + Math.max(0, now[p.code] ?? 0) * p.factor, Math.max(0, now[base] ?? 0));
  return Math.floor(loose / factor + EPS);
}

export type PickPlan = { short: number; open: { code: string; into: string } | null; take: { code: string; qty: number }[] | null };

/**
 * How to hand over so many pieces from what stands on the shelf: whole units
 * as they are, or the one pack to open first. `take` is null when one more
 * pack has to be opened after that. `short` is what the shelf lacks.
 * shortcut: takes the biggest units first, so odd sizes (24 beside 10) may open a pack another mix would spare.
 */
export function pickPlan(pieces: number, now: Record<string, number>, packs: PackSize[], base: string): PickPlan {
  const units = [...packs.filter((p) => p.factor > 1).sort((a, b) => b.factor - a.factor), { code: base, factor: 1 }];
  const pick = (have: Record<string, number>) => {
    let left = pieces;
    const take: { code: string; qty: number }[] = [];
    const rest: PackSize[] = [];
    for (const u of units) {
      const n = Math.max(0, u.code === base ? Math.min(left, have[base] ?? 0) : Math.min(have[u.code] ?? 0, Math.floor(left / u.factor + EPS)));
      if (n > 0) take.push({ code: u.code, qty: round(n) });
      if (u.factor > 1 && (have[u.code] ?? 0) > n) rest.push(u);
      left = round(left - n * u.factor);
    }
    return { left, take, rest };
  };
  const total = units.reduce((s, u) => s + (now[u.code] ?? 0) * u.factor, 0);
  if (total < pieces - EPS) return { short: round(pieces - total), open: null, take: null };
  const { left, take, rest } = pick(now);
  if (left <= EPS || !rest.length) return { short: 0, open: null, take };
  const from = rest[rest.length - 1];
  const smaller = units.filter((u) => u.factor < from.factor);
  const into = smaller.find((u) => u.factor <= left + EPS) ?? smaller[smaller.length - 1];
  const then = pick(convertUnits(now, { kind: "OPEN", qty: 1, factor: from.factor, into: into.factor }, packs, base));
  return { short: 0, open: { code: from.code, into: into.code }, take: then.left <= EPS ? then.take : null };
}

/**
 * Which of the units on the shelf so many held pieces take up, biggest first:
 * 311 of 3 boxes, 8 packets and 22 pieces is 1 box, 4 packets and 11 pieces.
 * When what is left fits no whole unit, `part` is the pack it comes out of.
 */
export function heldUnits(held: number, now: Record<string, number>, packs: PackSize[], base: string): { units: Record<string, number>; part: string | null } {
  const all = [...packs.filter((p) => p.factor > 1).sort((a, b) => b.factor - a.factor), { code: base, factor: 1 }];
  const units: Record<string, number> = {};
  let left = Math.max(0, held);
  for (const u of all) {
    const have = Math.max(0, now[u.code] ?? 0);
    const k = u.code === base ? Math.min(have, left) : Math.min(have, Math.floor(left / u.factor + EPS));
    if (k > 0) units[u.code] = round(k);
    left = round(left - k * u.factor);
  }
  const spare = left > EPS ? all.filter((u) => u.factor > 1 && (now[u.code] ?? 0) - (units[u.code] ?? 0) >= 1).pop() : undefined;
  return { units, part: spare?.code ?? null };
}

/** What a courier carried of one product: pieces, and the packs it is counted in. */
export type Carried = { itemId: string; qty: number; base?: string | null; packs: { uomId: string; code: string; factor: number }[] };

/**
 * The units a fixed carriage charge can be per: every pack that all the
 * products have and at least one full one of arrived, biggest first, then the
 * piece (uomId ""). A carton of 72 and a carton of 24 are both one carton, so
 * each product counts by its own. `whole`: no product has part of one.
 */
export function carriageUnits(goods: Carried[]): { uomId: string; code: string | null; count: number; whole: boolean }[] {
  const [first, ...rest] = goods;
  const bases = new Set(goods.map((g) => g.base ?? null));
  const shared = (first?.packs ?? []).filter((p) => p.factor > 1 && rest.every((g) => g.packs.some((x) => x.uomId === p.uomId))
      && goods.every((g) => packsIn(g, p.uomId) > 1 - EPS))
    .sort((a, b) => b.factor - a.factor);
  return [
    ...shared.map((p) => ({ uomId: p.uomId, code: p.code, count: round(goods.reduce((n, g) => n + packsIn(g, p.uomId), 0)),
      whole: goods.every((g) => Math.abs(packsIn(g, p.uomId) - Math.round(packsIn(g, p.uomId))) < EPS) })),
    { uomId: "", code: bases.size === 1 ? [...bases][0] : null, count: round(goods.reduce((n, g) => n + g.qty, 0)), whole: true },
  ];
}

const packsIn = (g: Carried, uomId: string) => g.qty / g.packs.find((p) => p.uomId === uomId)!.factor;

/** Each product's part of a charge of `amount` for one of `uomId`, to the money's last digit. */
export function perUnitShares(goods: Carried[], uomId: string, amount: number, dp: number): { itemId: string; amount: number }[] {
  const by = new Map<string, number>();
  for (const g of goods) by.set(g.itemId, (by.get(g.itemId) ?? 0) + packsIn(g, uomId));
  return [...by].map(([itemId, n]) => ({ itemId, amount: Number((amount * n).toFixed(dp)) }));
}

/** One line of goods: pieces, and the unit it was sold in. */
export type SoldLine = { qty: number; base: string; pack: string | null; factor: number };

/**
 * One product's lines added up by the unit each was sold in, biggest first:
 * 2 cartons and 3 cartons are 5, and 10 loose pieces stay 10 pieces. A line
 * that is no longer whole packs, because some went, is counted by the piece.
 */
export function soldUnits(lines: SoldLine[]): { unit: string; n: number; factor: number }[] {
  const units = new Map<string, { n: number; factor: number }>();
  for (const l of lines) {
    const n = l.qty / (l.factor || 1);
    const whole = l.pack && l.factor > 1 && Math.abs(n - Math.round(n)) < 1e-6;
    const unit = whole ? l.pack! : l.factor > 1 ? l.base : l.pack ?? l.base;
    const u = units.get(unit) ?? { n: 0, factor: whole ? l.factor : 1 };
    u.n = round(u.n + (whole ? Math.round(n) : l.qty)); units.set(unit, u);
  }
  return [...units].map(([unit, u]) => ({ unit, ...u })).sort((a, b) => b.factor - a.factor);
}

/**
 * A count of pieces as whole packs, biggest first, and the rest by the piece:
 * 84 with a box of 30 and a packet of 6 is 2 boxes and 4 packets. `from` is
 * the biggest pack to use: goods that came in packets are not called boxes.
 */
export function unitParts<P extends { factor: number }>(pieces: number, packs: P[], from = Infinity): { pack: P | null; qty: number }[] {
  let left = round(pieces);
  const parts: { pack: P | null; qty: number }[] = [];
  for (const pack of packs.filter((p) => p.factor > 1 && p.factor <= from + EPS).sort((a, b) => b.factor - a.factor)) {
    const qty = Math.floor(left / pack.factor + EPS);
    if (qty <= 0) continue;
    parts.push({ pack, qty });
    left = round(left - qty * pack.factor);
  }
  if (left > EPS) parts.push({ pack: null, qty: left });
  return parts;
}

/**
 * A corrected line as it is posted. `uomId` is the unit the form was left in
 * (null is the piece; undefined, the form did not say). A line left in its own
 * unit whose pack has since changed size is restated in pieces; one moved to
 * another unit is taken as typed, because its price was typed for that unit.
 */
export function correctedUnit(
  was: { uomId: string | null; baseUomId: string; factor: number; samePack: boolean } | undefined,
  e: { qty: number; unitPrice: number; uomId?: string | null },
): { qty: number; unitPrice: number; uomId: string | null } {
  if (!was) return { qty: e.qty, unitPrice: e.unitPrice, uomId: e.uomId ?? null };
  const own = (id: string | null) => (id === was.baseUomId ? null : id);
  if (e.uomId !== undefined && own(e.uomId) !== own(was.uomId)) return { qty: e.qty, unitPrice: e.unitPrice, uomId: own(e.uomId) };
  const into = was.samePack ? 1 : was.factor;
  return { qty: e.qty * into, unitPrice: e.unitPrice / into, uomId: was.samePack ? was.uomId : null };
}
