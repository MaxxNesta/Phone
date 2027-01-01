import { sql } from "@/lib/db";
import { branchOfLocations } from "@/lib/branch-sql";
import { todayLocal } from "@/lib/format";
import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import {
  getCompany, getBranches, getUnassignedBranchActivity,
  getInventoryCogsReconciliation, branchFilterOn, UNASSIGNED_BRANCH,
} from "@/lib/queries";
import { realGap, stockReasons, type Reason } from "@/lib/stock-reasons";

export type Params = { from?: string; to?: string; branch?: string };

const defaultFrom = () => `${new Date().getFullYear()}-01-01`;
const today = () => todayLocal();
const n = (v: unknown) => Number(v ?? 0);
const r4 = (v: number) => Math.round(v * 10000) / 10000;

/** A movement of stock, named by why it happened. */
export type Release = Reason;

export async function getInventoryCogsData({ from, to, branch }: Params) {
  const company = await getCompany();
  if (!company) return null;

  const range = { from: from || defaultFrom(), to: to || today() };

  const branches = (await seenBranches((await getBranches(company.id)) as unknown as { id: string }[])) as unknown as Array<{
    id: string; code: string; name: string; warehouse_count: number;
  }>;
  const unassignedLines = await getUnassignedBranchActivity(company.id);
  // Someone who sees only their own branch gets it, whatever the link asks for.
  const branchId = await scopedBranch(
    branch === UNASSIGNED_BRANCH ? UNASSIGNED_BRANCH
    : branch && branches.some((b) => b.id === branch) ? branch
    : null);
  const branchName =
    branchId === UNASSIGNED_BRANCH ? "No branch"
    : branches.find((b) => b.id === branchId)?.name ?? "All branches";

  const recon = await getInventoryCogsReconciliation(
    company.id, range.from, range.to, branchId);
  if (!recon) {
    return {
      company, branches, unassignedLines, branchId, branchName, range,
      missing: true as const,
    };
  }

  // Where the closing stock is (and what the account holds now, which is what today's shelf can be
  // compared with), and the documents behind write-offs and hand-typed journals.
  const [places, papers] = await Promise.all([
    sql`select coalesce(b.branch_name, 'No branch') as name,
               coalesce(sum(jl.base_amount) filter (where je.entry_date <= ${range.to}::date), 0)::float as closing,
               coalesce(sum(jl.base_amount), 0)::float as now
          from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
          left join ${branchOfLocations(company.id)} b on b.id = jl.location_id
         where jl.company_id = ${company.id} and jl.account_id = any(${recon.inventoryIds}::uuid[]) ${branchFilterOn(sql`jl`, branchId)}
         group by 1 order by 2 desc`,
    sql`select d.id, d.doc_no, je.entry_date::text as date, je.source_type <> 'STOCK_ADJUSTMENT' as manual,
               (d.status = 'REVERSED' or d.reverses_document_id is not null) as undone, d.reverses_document_id is not null as mirror,
               sum(jl.base_amount)::float as net, coalesce(-sum(jl.base_amount) filter (where jl.base_amount < 0), 0)::float as out
          from journal_line jl join journal_entry je on je.id = jl.journal_entry_id join document d on d.id = je.source_id
         where jl.company_id = ${company.id} and jl.account_id = any(${recon.inventoryIds}::uuid[]) ${branchFilterOn(sql`jl`, branchId)}
           and (je.source_type in ('JOURNAL_VOUCHER', 'CASH_VOUCHER', 'BANK_VOUCHER')
                or (je.source_type = 'STOCK_ADJUSTMENT' and je.entry_date between ${range.from}::date and ${range.to}::date
                    -- charged to an expense: given free, not written off (lib/stock-reasons)
                    and not exists (select 1 from journal_line x join account a on a.id = x.account_id where x.journal_entry_id = je.id and a.account_type = 'EXPENSE')))
         group by d.id, je.entry_date, je.source_type order by je.entry_date desc, d.doc_no desc`,
  ]) as unknown as [{ name: string; closing: number; now: number }[],
    { id: string; doc_no: string; date: string; manual: boolean; undone: boolean; mirror: boolean; net: number; out: number }[]];

  const opening = n(recon.bal.opening);
  const closing = n(recon.bal.closing);

  /* Every movement named by why it happened — a voided receipt, a customer
     return, a counter sale — rather than by the account on the other side,
     which told a reader nothing they could act on (lib/stock-reasons). */
  const roles = { cogsId: recon.cogsId, heldId: recon.heldId };
  const { additions, releases } = stockReasons(recon.movement, roles);

  const addedTotal = r4(additions.reduce((s, a) => s + a.value, 0));
  const releasedTotal = r4(releases.reduce((s, a) => s + a.value, 0));
  const soldCost = r4(releases.filter((x) => x.isCogs).reduce((s, x) => s + x.value, 0));

  /* The identity the tester checks the books with. It holds — and what it
     equals is everything that left the shelf, not cost of sales, whenever
     stock left for a reason that was not a sale. */
  const formula = r4(opening + addedTotal - closing);

  // What rounding may leave between pieces times cost and the exact ledger.
  const pieces = n(recon.fifo.pieces) + recon.consumption.reduce((t, c) => t + n(c.pieces), 0);
  const even = (v: number) => realGap(v, pieces);

  /* Two checks that owe each other nothing: the stock ledger's own valuation
     against the account, and the cost it recorded against the cost posted. */
  const fifoValue = r4(n(recon.fifo.value) - n(recon.negative.value));

  /* Stock no longer becomes cost of sales in one move. It leaves inventory
     for 1090 when the goods go, and reaches 5000 when the invoice bills
     them, so there are three accounts and two steps to check rather than
     two accounts and one. */
  const shippedCost = r4(
    recon.consumption
      .filter((c) => c.account_id != null && c.account_id === recon.cogsId && c.doc_type === "DELIVERY")
      .reduce((s, c) => s + n(c.value), 0));

  const held = recon.held;
  const heldIn = r4(n(held?.shipped_in));
  const heldOut = r4(n(held?.invoiced_out));
  const heldClosing = r4(n(held?.closing));
  const heldUnclaimed = r4(n(held?.unclaimed));
  /* What the account holds against what the claims say is unclaimed. The
     two are the same fact counted from opposite ends — the ledger and the
     allocation rows — so a gap means cost reached 1090 by a route nothing
     claimed, or a claim exists for cost that never arrived. */
  const heldGap = even(heldClosing - heldUnclaimed);
  /* Goods shipped in the period against what the holding account received.
     Both are the delivery's own doing, so they tie unless a delivery moved
     stock without posting, or posted without moving it. */
  const shippedGap = even(shippedCost - heldIn);

  /* What the claims released, against what cost of sales actually received
     from selling. A customer return credits 5000 as well and is not a claim
     being undone, so it is left out of the right-hand side rather than
     quietly spoiling the comparison. */
  const postedCogs = r4(n(recon.held?.cogs_from_sales));
  const calculatedCogs = heldOut;
  const cogsGap = even(calculatedCogs - postedCogs);

  const mv = recon.movement;
  // Stock drawn by deliveries that were later undone (on their own, or with the sale they were made for).
  const voidedDeliveries = r4(recon.consumption
    .filter((c) => c.doc_type === "DELIVERY" && c.reversed && c.account_id === recon.cogsId)
    .reduce((t, c) => t + n(c.value), 0));
  // Free items given with a delivery (FOC lines): cost straight to cost of sales, never through the holding account.
  const freeOnDeliveries = r4(recon.consumption
    .filter((c) => c.doc_type === "DELIVERY" && c.free && !c.reversed && c.account_id === recon.cogsId)
    .reduce((t, c) => t + n(c.value), 0));
  // What voided deliveries and free items leave of that gap: nothing, unless something is wrong.
  const shippedUnexplained = even(shippedGap - voidedDeliveries - freeOnDeliveries);

  return {
    company, branches, unassignedLines, branchId, branchName, range,
    missing: false as const,
    places: places.filter((x) => r4(x.closing) !== 0), closingNow: r4(places.reduce((t, x) => t + x.now, 0)),
    voidedDeliveries, freeOnDeliveries,
    writeOffs: papers.filter((x) => !x.manual && !x.mirror && x.out > 0), journals: papers.filter((x) => x.manual && !x.undone && r4(x.net) !== 0),
    // Free items that went out with a sale, and what giveaways were charged to.
    freeWithSales: r4(recon.consumption.filter((c) => c.free && !c.reversed && c.account_id === recon.cogsId).reduce((t, c) => t + n(c.value), 0)),
    givenTo: mv.filter((m) => m.account_type === "EXPENSE" && m.source_type !== "BASKET_OPENED" && !m.voided && n(m.out_of_stock) > 0).map((m) => ({ name: m.name ?? "", value: n(m.out_of_stock) })),
    // Write-offs charged to a cost account of their own: the Income Statement adds them to cost of sales.
    otherCost: r4(mv.filter((m) => m.account_type === "COGS" && m.account_id !== recon.cogsId && ["STOCK_ADJUSTMENT", "BASKET_OPENED"].includes(m.source_type)).reduce((t, m) => t + n(m.out_of_stock) - n(m.into_stock), 0)),
    // Carriage inward still sitting in expense for the period, not spread onto any goods.
    carriage: recon.carriage ? { code: recon.carriage.code, name: recon.carriage.name, net: r4(n(recon.carriage.net)) } : null,
    // Cost of sales as the general ledger has it, for the reconciliation line.
    cogsGl: r4(n(recon.postedCogs?.value)),
    // Credits to cost of sales in the period: customer returns, voided sales,
    // and supplier price corrections or discounts on goods already sold.
    cogsCredits: r4(n(recon.returnedToCogs?.value)),
    opening, closing, additions, releases,
    addedTotal, releasedTotal, soldCost, formula,
    fifoValue, pieces,
    negativeValue: r4(n(recon.negative.value)), negativeQty: r4(n(recon.negative.qty)),
    calculatedCogs, postedCogs, cogsGap,
    shippedCost, heldIn, heldOut, heldClosing, heldUnclaimed, heldGap, shippedGap, shippedUnexplained,
    heldCode: recon.heldCode, cogsCode: recon.cogsCode,
  };
}
