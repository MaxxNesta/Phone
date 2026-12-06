/**
 * A customer's credit, read the way the till enforces it: no limit set is
 * unlimited, a limit of nought is no credit at all, and a limit already
 * exceeded says by how much.
 */
export function creditState(p: { credit_limit: string | number | null; available?: string | number | null }) {
  if (p.credit_limit === null) return { kind: "UNLIMITED" as const };
  const limit = Number(p.credit_limit);
  if (limit === 0) return { kind: "NONE" as const };
  const left = Number(p.available ?? limit);
  const used = limit - left;
  return {
    kind: left < 0 ? ("OVER" as const) : ("LIMIT" as const),
    limit, left, used, pct: Math.min(100, Math.max(0, (used / limit) * 100)),
  };
}
