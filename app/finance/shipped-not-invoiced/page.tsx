import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import Link from "next/link";
import { money, sql } from "@/lib/db";
import { DataTable, type DataRow } from "@/components/data-table";
import { HelpHint } from "@/components/help-hint";
import { SHIPPED_BANDS } from "@/components/aging-bands";
import { BranchFilter } from "@/components/branch-filter";
import { BranchScope } from "@/components/branch-scope";
import { PartnerCell } from "@/components/balance-hero";
import { OpenLinesRow } from "@/components/open-lines-row";
import {
  getCompany, getBranches, getShippedNotInvoiced,
  getShippedNotInvoicedBalance, UNASSIGNED_BRANCH,
} from "@/lib/queries";

const qty = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 4 });

/* Where the worry starts. Inside a week nothing is wrong — somebody is
   writing the invoice. After a month it is no longer a backlog, it is a
   sale nobody remembers making. */
const STALE_DAYS = 30;

export default async function ShippedNotInvoiced({
  searchParams,
}: {
  searchParams: Promise<{ branch?: string; band?: string }>;
}) {
  const p = await searchParams;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  const branches = (await seenBranches((await getBranches(company.id)) as unknown as { id: string }[])) as unknown as Array<{
    id: string; code: string; name: string;
  }>;
  // Someone who sees only their own branch gets it, whatever the link asks for.
  const branchId = await scopedBranch(
    p.branch === UNASSIGNED_BRANCH ? UNASSIGNED_BRANCH
    : p.branch && branches.some((b) => b.id === p.branch) ? p.branch
    : null);

  /* The date the bands are measured against, read from the database rather
     than this server's clock — the ages were computed there, and a page
     printing its own idea of today could name a different one. */
  const [asOfRow] = await sql`select to_char(fn_shop_today(), 'DD Mon YYYY') as d`;
  const asOf = String(asOfRow?.d ?? "");

  const [report, account] = await Promise.all([
    getShippedNotInvoiced(company.id, branchId),
    getShippedNotInvoicedBalance(company.id),
  ]);
  /* The account is only expected to agree with the report once cost of sales
     is recognised on the invoice. Until then it is empty by design, and the
     page says which of the two situations it is in rather than asserting the
     one that was true when it was written. */
  const held = account?.balance ?? 0;
  // Invoices raised ahead of their goods credit the same account (0178).
  const ahead = account?.ahead ?? 0;
  const gap = Math.round((held - report.total + ahead) * 10000) / 10000;

  const band = SHIPPED_BANDS.find((b) => b.bucket === p.band)?.bucket ?? null;
  const shown = band ? report.rows.filter((r) => r.bucket === band) : report.rows;

  const stale = report.rows.filter((r) => r.days > STALE_DAYS);
  const staleValue = stale.reduce((t, r) => t + r.value, 0);

  const ages = SHIPPED_BANDS.map((b) => ({ ...b, value: 0, deliveries: 0, ...report.buckets.find((x) => x.bucket === b.bucket) }));

  const link = (over: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    const all = { branch: branchId ?? undefined, band: band ?? undefined, ...over };
    for (const [k, v] of Object.entries(all)) if (v) q.set(k, String(v));
    const s = q.toString();
    return `/finance/shipped-not-invoiced${s ? `?${s}` : ""}`;
  };

  const table: DataRow[] = shown.map((r) => ({
    key: r.deliveryId,
    searchText: `${r.docNo} ${r.partnerCode ?? ""} ${r.partnerName ?? ""}`.toLowerCase(),
    sort: {
      doc_no: r.docNo, date: r.postingDate, days: r.days,
      partner: (r.partnerName ?? "").toLowerCase(),
      items: r.items, qty: r.qty, value: r.value,
    },
    csv: {
      doc_no: r.docNo, posting_date: r.postingDate, days: r.days,
      partner_code: r.partnerCode ?? "", partner: r.partnerName ?? "",
      band: r.bucket, lines: r.items, qty: r.qty, cost_value: r.value,
    },
    node: (
      <OpenLinesRow what={`what left on ${r.docNo}`} lines={r.lines.map((l) => (
        <tr key={l.itemCode} className="bal-c">
          <td />
          <td colSpan={5}><span className="code">{l.itemCode}</span> · {l.itemName}</td>
          <td className="r">{qty(l.qty)}</td>
          <td className="r">{money(String(l.value))}</td>
          <td />
        </tr>
      ))}>
        <td className="code"><Link href={`/documents/${r.deliveryId}`}>{r.docNo}</Link></td>
        <td className="wrap">{r.partnerName ? <PartnerCell id={r.partnerCode ?? r.partnerName} name={r.partnerName} code={r.partnerCode} /> : "—"}</td>
        <td>{r.postingDate}</td>
        <td className="r">
          <span style={{ color: r.days > STALE_DAYS ? "var(--bad)" : undefined }}>{r.days}</span>
          <div className="subline">
            <span className="agingdot" style={{ marginRight: 6, background: SHIPPED_BANDS.find((b) => b.bucket === r.bucket)?.band }} aria-hidden="true" />
            {SHIPPED_BANDS.find((b) => b.bucket === r.bucket)?.label}
          </div>
        </td>
        <td className="r">{r.items}</td>
        <td className="r">{qty(r.qty)}</td>
        <td className="r"><strong>{money(String(r.value))}</strong></td>
        <td className="tight"><Link href={`/sales/new?delivery_id=${r.deliveryId}`} className="btn ghost tiny">Invoice</Link></td>
      </OpenLinesRow>
    ),
  }));

  const n = report.deliveries;

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{n} {n === 1 ? "delivery" : "deliveries"} with no invoice{stale.length ? ` · ${stale.length} older than ${STALE_DAYS} days` : ""}</span>
          <h1>Goods shipped not invoiced</h1>
          <BranchScope />
          <HelpHint label="What this counts">
            Goods that have left the building with no sales invoice behind them,
            aged by how long ago they left. Valued at what the goods cost, not
            at what they would sell for, because that is the figure the books
            carry.
            <br /><br />
            A delivery and an invoice find each other four ways and all four are
            followed, so a sale billed on a separate document is not reported as
            unbilled. Deliveries are drawn down oldest first and each invoice
            takes its turn in posting order, so one delivery billed across two
            invoices is not counted twice.
            <br /><br />
            Free-of-charge lines and consignment lines are left out. Neither is
            waiting for an invoice: a giveaway was never going to be billed and
            its cost went to promotion expense, and consigned goods belong to
            somebody else.
            <br /><br />
            Ages are measured against {asOf}.
          </HelpHint>
        </div>
      </div>

      <div className="pl-strip-bar">
        <BranchFilter branches={branches} value={branchId} />
        <div className="pl-seg"><small>As at</small><b>{asOf}</b></div>
        <span className="pl-seg pl-exp" style={{ marginLeft: "auto" }}><Link href="/sales/deliver?open=uninvoiced" className="pl-export">Deliveries to invoice</Link></span>
      </div>

      <section className="bh" aria-label="Goods shipped not invoiced">
        <div className="bh-main">
          <div className="bh-top"><div><span className="bh-k">Shipped, not invoiced, at cost</span>
            <span className="bh-big">{money(String(report.total))}<small>MMK</small></span></div>
            <div className="bh-hint">By how long ago the goods left.</div></div>
          {report.total > 0 && (
            <div className="tw-bar" role="img" aria-label={ages.map((b) => `${b.label}: ${money(String(b.value))}`).join(", ")}>
              {ages.filter((b) => b.value > 0).map((b) => <i key={b.key} style={{ flexGrow: b.value, background: b.band }} title={`${b.label} · ${money(String(b.value))}`} />)}
            </div>
          )}
          <div className="tw-legend">
            {ages.map((b) => <span key={b.key}><i style={{ background: b.band }} />{b.label} <b>{money(String(b.value))}</b> · {b.deliveries}</span>)}
          </div>
        </div>
        <div className="bh-side">
          <div className="bh-card"><small>Units out there</small><b>{qty(report.qty)}</b><span>Gone from stock, not yet billed</span></div>
          <div className="bh-card"><small>Older than {STALE_DAYS} days</small><b className={staleValue > 0 ? "bad" : undefined}>{money(String(staleValue))}</b>
            <span>{stale.length === 0 ? "Nothing has been sitting" : `${stale.length} ${stale.length === 1 ? "delivery" : "deliveries"} to chase`}</span></div>
          <div className="bh-card"><small>Oldest</small><b>{report.oldestDays === 0 ? "—" : `${report.oldestDays} ${report.oldestDays === 1 ? "day" : "days"}`}</b>
            <span>{n === 0 ? "Nothing outstanding" : report.oldestDays === 0 ? "All left today" : "Since the goods left"}</span></div>
        </div>
      </section>

      <section className="pl-main bal2">
        <div className="pl-head">
          <div><h2>Deliveries</h2><p>{shown.length} with no invoice · open a row for its goods</p></div>
          <nav className="bal2-chips" aria-label="Show by age">
            <Link href={link({ band: undefined })} className={band === null ? "on" : ""} aria-current={band === null ? "page" : undefined}>All<small>{n}</small></Link>
            {ages.map((b) => (
              <Link key={b.key} href={link({ band: b.bucket })} className={band === b.bucket ? "on" : ""} aria-current={band === b.bucket ? "page" : undefined}>
                {b.label}<small>{b.deliveries}</small>
              </Link>
            ))}
          </nav>
        </div>
        <DataTable
          tableClassName="pl-table"
          rows={table}
          emptyLabel="Everything that has shipped has been invoiced."
          searchPlaceholder="Search deliveries…"
          defaultSort={{ key: "days", dir: "desc" }}
          defaultPageSize={25}
          columns={[
            { key: "expand", label: "" },
            { key: "doc_no", label: "Delivery", sortable: true },
            { key: "partner", label: "Customer", sortable: true },
            { key: "date", label: "Shipped", sortable: true },
            { key: "days", label: "Days", sortable: true, align: "r" },
            { key: "items", label: "Lines", sortable: true, align: "r" },
            { key: "qty", label: "Qty", sortable: true, align: "r" },
            { key: "value", label: "Cost value", sortable: true, align: "r" },
            { key: "act", label: "" },
          ]}
          footer={shown.length === 0 ? undefined : (
            <tr>
              <td />
              <td colSpan={5}>Total</td>
              <td className="r">{qty(shown.reduce((t, r) => t + r.qty, 0))}</td>
              <td className="r">{money(String(shown.reduce((t, r) => t + r.value, 0)))}</td>
              <td />
            </tr>
          )}
        />
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Why this matters</h2>
          <span className="page-sub">{account ? `${account.code} ${account.name}` : "Goods Shipped Not Invoiced"}</span>
        </div>
        <div className="card-body">
          <p className="page-sub" style={{ margin: 0, lineHeight: 1.6 }}>
            Every row here is a sale that has happened physically and not
            financially: the stock is gone, the customer has the goods, and
            nobody has been asked to pay. The older a row is, the less
            likely anyone still remembers the arrangement.
          </p>
          {held === 0 ? (
            <p className="page-sub" style={{ marginBottom: 0, lineHeight: 1.6 }}>
              Cost of sales is recognised when the invoice bills the goods.
              Until then their cost waits in {account?.code ?? "the holding account"} {account?.name ?? ""}, which
              holds <strong>nothing</strong> today: every delivered item has been invoiced.
            </p>
          ) : (
            <p className="page-sub" style={{ marginBottom: 0, lineHeight: 1.6 }}>
              {account?.code ?? "The holding account"} holds <strong style={{ color: "var(--ink)" }}>{money(String(held))}</strong>,
              and this report accounts for{" "}
              <strong style={{ color: "var(--ink)" }}>{money(String(report.total))}</strong>
              {ahead !== 0 && <>{" "}less <strong style={{ color: "var(--ink)" }}>{money(String(ahead))}</strong> booked by invoices whose goods have not left yet</>}
              {gap === 0 ? (
                <> — they agree.</>
              ) : (
                <>, a difference of{" "}
                  <strong style={{ color: "var(--bad)" }}>{money(String(gap))}</strong>{" "}
                  that belongs to neither. Something relieved the account
                  without billing the goods, or billed goods it never held.
                </>
              )}
            </p>
          )}
          <p className="page-sub" style={{ marginBottom: 0 }}>
            <Link href="/sales/deliver?open=uninvoiced">
              The deliveries screen
            </Link>{" "}
            lists the same goods flat and at selling price, next to the
            button that bills them.
          </p>
        </div>
      </section>
    </>
  );
}
