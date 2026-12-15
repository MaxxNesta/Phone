import { posPostSale, type PosSale } from "@/lib/pos-actions";

/**
 * Where a till sends the sales it kept while offline. A fixed address, not a
 * server action: an action's id changes with every release, and a till that
 * opened from its offline copy of an older release would call one that no
 * longer exists. The sale goes through the same checks as one sold online
 * (posPostSale), with the same attempt key, so sending it twice posts it once.
 */
export async function POST(req: Request) {
  // Same site only: the session cookie is lax, and this says so outright.
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== req.headers.get("host")) return Response.json({ ok: false, error: "Not allowed." }, { status: 403 });
  const sale = (await req.json().catch(() => null)) as PosSale | null;
  if (!sale || typeof sale !== "object" || !sale.offline) return Response.json({ ok: false, error: "Not an offline sale." }, { status: 400 });
  return Response.json(await posPostSale(sale), { headers: { "cache-control": "no-store" } });
}
