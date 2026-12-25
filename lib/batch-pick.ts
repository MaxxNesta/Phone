/** So much of one batch, in the item's base unit: what a sale or delivery line takes from the shelf. */
export type BatchPick = { batchNo: string | null; expiryDate: string | null; qty: number };

/** One batch on the shelf here. `days` is what is left of its life; null when it has no expiry date. */
export type Batch = BatchPick & { key: string; days: number | null };

/** An open layer as getPickOrder reads it, already in the engine's order. */
export type PickLayer = { item_id: string; location_id: string; batch_no: string | null; expiry_date: string | null; qty: string };
const round = (n: number) => Math.round(n * 10000) / 10000;

/** One item's batches at one warehouse, in the order the engine takes them: earliest expiry first. */
export function batchesHere(layers: PickLayer[], itemId: string, locationId: string, today: string): Batch[] {
  const out = new Map<string, Batch>();
  for (const l of layers) {
    if (l.item_id !== itemId || l.location_id !== locationId) continue;
    const key = `${l.batch_no ?? ""}|${l.expiry_date ?? ""}`;
    const at = out.get(key);
    if (at) { at.qty = round(at.qty + Number(l.qty)); continue; }
    out.set(key, { key, batchNo: l.batch_no, expiryDate: l.expiry_date, qty: Number(l.qty),
      days: l.expiry_date ? Math.round((Date.parse(l.expiry_date) - Date.parse(today)) / 864e5) : null });
  }
  return [...out.values()];
}

/**
 * What each line of one item takes. A line whose batches were chosen is served
 * first, from those in the order chosen; the others take what is then left,
 * earliest expiry first. `missing` is what a line still has nothing for.
 */
export function allocate(lines: { key: number; need: number; chosen?: string[] }[], batches: Batch[]) {
  const left = new Map(batches.map((b) => [b.key, b.qty]));
  const out = new Map<number, { takes: Batch[]; missing: number }>();
  const chosen = (l: { chosen?: string[] }) => (l.chosen?.length ? 0 : 1);
  for (const l of [...lines].sort((a, b) => chosen(a) - chosen(b))) {
    let need = round(l.need);
    const takes: Batch[] = [];
    const from = l.chosen?.length ? l.chosen.map((k) => batches.find((b) => b.key === k)).filter((b): b is Batch => !!b) : batches;
    for (const b of from) {
      const take = round(Math.min(need, left.get(b.key) ?? 0));
      if (take <= 0) continue;
      takes.push({ ...b, qty: take });
      left.set(b.key, round((left.get(b.key) ?? 0) - take));
      need = round(need - take);
    }
    out.set(l.key, { takes, missing: need });
  }
  return out;
}

/** Takes the first `qty` off a list of picks, for a line posted in parts: the units billed, then the free ones. */
export function takePicks(picks: BatchPick[], qty: number): BatchPick[] {
  const out: BatchPick[] = [];
  let need = round(qty);
  while (need > 0 && picks.length) {
    const p = picks[0];
    const n = Math.min(need, p.qty);
    out.push({ batchNo: p.batchNo, expiryDate: p.expiryDate, qty: round(n) });
    need = round(need - n);
    if (n >= p.qty) picks.shift(); else picks[0] = { ...p, qty: round(p.qty - n) };
  }
  return out;
}
