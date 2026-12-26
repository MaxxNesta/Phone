import { money } from "@/lib/format";

/** Beside a sales report: what went out at purchase price (0295) and is not in its figures. Nothing when there was none. */
export function AtCostNote({ invoices, amount }: { invoices: number; amount: number }) {
  if (!invoices && Math.abs(amount) < 0.5) return null;
  return (
    <p className="atcost-note">
      <span className="pill atcost-pill">Sold at purchase price</span>
      <span><b>{money(amount)}</b> on {invoices} {invoices === 1 ? "invoice" : "invoices"}, no profit. Not in the figures on this page.</span>
    </p>
  );
}
