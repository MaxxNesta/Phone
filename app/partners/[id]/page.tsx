import { TrailEnd } from "@/components/top-crumb";
import { seenLocations } from "@/lib/branch-scope";
import { serialTrackingOn } from "@/lib/features";
import { getCompany, getPartners } from "@/lib/queries";
import { payHabits } from "@/lib/pay-rhythm";
import { updatePartner } from "@/lib/actions";
import { HowTheyPay, RhythmChart } from "@/components/pay-rhythm";
import { CustomerPageTabs } from "@/components/customer-page-tabs";
import { creditState } from "@/lib/credit-state";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RecordHistory } from "@/components/record-history";
import { requirePermission } from "@/lib/auth";
import { sql } from "@/lib/db";
import { money, shortDate } from "@/lib/format";
import { paginate } from "@/lib/paging";
import { Pager } from "@/components/pager";
import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  return { title: (await getTranslations("partnerDetail"))("title") };
}

/** What happened to a phone between us, by stock-ledger event. */
const EVENTS = new Set(["RECEIVED", "SOLD", "CUSTOMER_RETURN", "SUPPLIER_RETURN", "TRANSFER", "RESTORED", "WRITTEN_OFF"]);

/** One customer or supplier: their documents, and every phone that passed between us. */
export default async function Partner({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const user = await requirePermission("sales.view");
  const { id } = await params;
  const [p] = await sql`
    select id, code, name, is_customer, is_supplier, phone, address
      from business_partner where id = ${id} and company_id = ${user.companyId}`;
  if (!p) notFound();

  // A customer's dealings at other branches stay out of view for someone who sees only their own.
  const locs = await seenLocations();
  const serials = serialTrackingOn(await getCompany());
  const [phones, docs] = await Promise.all([
    sql`
      select s.id as serial_id, s.serial_no as imei, i.name as item_name, e.event,
             d.id as document_id, d.doc_no, d.posting_date, v.status
        from stock_serial_event e
        join document d on d.id = e.document_id and d.partner_id = ${id}
        join stock_serial s on s.id = e.serial_id
        join item i on i.id = s.item_id
        join v_stock_serial v on v.serial_id = s.id
       where e.company_id = ${user.companyId} ${locs ? sql`and d.location_id = any(${locs})` : sql``}
       order by e.created_at desc limit 300`,
    sql`
      select id, doc_no, doc_type, status, posting_date, gross_total
        from document where partner_id = ${id} and company_id = ${user.companyId}
         ${locs ? sql`and location_id = any(${locs})` : sql``}
       order by posting_date desc nulls last, created_at desc limit 100`,
  ]);

  const t = await getTranslations("partnerDetail");
  const c = await getTranslations("common");
  const pt = await getTranslations("partners");
  const pgUnits = paginate((phones as any[]), sp.units);
  const pgDocs = paginate((docs as any[]), sp.docs);

  const phonesTable = (
    <div className="tablewrap">
      <table>
        <thead><tr><th>IMEI</th><th>{t("model")}</th><th>{t("what")}</th><th>{c("document")}</th><th>{c("date")}</th><th>{t("now")}</th></tr></thead>
        <tbody>
          {pgUnits.rows.map((r, i) => (
            <tr key={i}>
              <td className="m"><Link href={`/imei/${r.serial_id}`}>{r.imei}</Link></td>
              <td>{r.item_name}</td>
              <td>{EVENTS.has(r.event) ? t(`event.${r.event}`) : r.event}</td>
              <td><Link href={`/documents/${r.document_id}`}>{r.doc_no ?? "—"}</Link></td>
              <td>{r.posting_date ? shortDate(r.posting_date) : "—"}</td>
              <td>{String(r.status).replace(/_/g, " ").toLowerCase()}</td>
            </tr>
          ))}
          {phones.length === 0 && <tr><td colSpan={6} className="page-sub">{t("noPhones")}</td></tr>}
        </tbody>
      </table>
      <Pager p={pgUnits} params={sp} name="units" />
    </div>
  );

  /* A customer (2026-12-06, owner-approved preview): who they are, how they
     pay, what they owe, then the panel's tabs at full width. A supplier keeps
     the plain page below. */
  if (p.is_customer) {
    const [[full], habits, levels, cats, [bought], open] = await Promise.all([
      getPartners(user.companyId, id) as Promise<any[]>,
      payHabits(user.companyId, [id]),
      sql`select id, name from price_level where company_id = ${user.companyId} order by sort_order` as unknown as Promise<{ id: string; name: string }[]>,
      sql`select id, name from partner_category where company_id = ${user.companyId} and is_active and kind = 'CUSTOMER' order by sort_order, name` as unknown as Promise<{ id: string; name: string }[]>,
      sql`select coalesce(sum(gross_total), 0)::float as total, count(*)::int as n, min(posting_date)::text as first
            from document where company_id = ${user.companyId} and partner_id = ${id} and doc_type = 'SALES_INVOICE'
             and status = 'POSTED' and reverses_document_id is null and reversed_by_document_id is null`,
      sql`select d.id, d.doc_no, d.posting_date::text as date, greatest(d.due_date, d.posting_date + coalesce(bp.payment_terms_days, 0))::text as due, oi.outstanding::float as owed
            from v_open_item oi join document d on d.id = oi.document_id join business_partner bp on bp.id = d.partner_id
           where oi.partner_id = ${id} and d.company_id = ${user.companyId} and d.doc_type = 'SALES_INVOICE' and oi.outstanding > 0.005
           order by d.posting_date limit 6`,
    ]);
    const habit = habits.get(id);
    const terms = Number(full.payment_terms_days);
    const cs = creditState(full);
    const owes = Number(full.outstanding);
    const today = new Date().toISOString().slice(0, 10);
    const initials = String(p.name).split(/\s+/).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
    return (
      <div className="cpage">
        <TrailEnd parent="/partners?role=customer" steps={[{ label: p.name }]} />
        <header className="cpage-head">
          <span className="cpage-av">{initials}</span>
          <div>
            <h1>{p.name}</h1>
            <p className="page-sub">{[full.code, bought.first ? `Customer since ${shortDate(bought.first)}` : "No sales yet",
              terms ? `${terms} days credit` : "Cash only", [full.township, full.region].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</p>
            <div className="cpage-chips">
              {full.phone && <span>☎ {full.phone}</span>}
              <span>{full.category_name ?? "No group"} · {full.price_level_name ?? "Default price"}</span>
              {open.length > 0 && <span className="warn">● {open.length} open {open.length === 1 ? "invoice" : "invoices"}</span>}
              {!full.is_active && <span className="warn">Inactive</span>}
            </div>
          </div>
          <div className="cpage-acts">
            <Link href={`/receivables/ledger?partner=${id}`} className="pl-ghost ci-btn">Statement</Link>
            <Link href={`/receivables/receive?partner=${id}`} className="btn">Receive payment</Link>
          </div>
        </header>

        <section className="cpage-stats">
          <div><small>Days to pay, on average</small><b>{habit?.avgDays ?? "—"}</b><span>{terms ? `terms are ${terms}` : "cash customer"}</span></div>
          <div><small>Paid on time</small><b>{habit ? `${habit.onTimePct}%` : "—"}</b><span>{habit ? `${habit.lateCount} of the last ${habit.sticks.length} were late` : "no credit invoice paid off yet"}</span></div>
          <div><small>Owes now</small><b>{money(owes)}</b>
            <span>{cs.kind === "LIMIT" || cs.kind === "OVER" ? `of a ${money(cs.limit)} limit` : cs.kind === "UNLIMITED" ? "no limit set" : "no credit"}</span>
            {(cs.kind === "LIMIT" || cs.kind === "OVER") && <i className="cpage-limit"><i className={cs.kind === "OVER" ? "over" : undefined} style={{ width: `${cs.pct}%` }} /></i>}</div>
          <div><small>Bought, all time</small><b>{money(bought.total)}</b><span>{bought.n} {bought.n === 1 ? "invoice" : "invoices"}</span></div>
        </section>

        <div className="cpage-grid">
          <section className="cpage-card">
            <div className="cpage-cardhead">
              <div><h2>Payment rhythm</h2><p>Days from invoice to paid, last {habit?.sticks.length ?? 0} credit invoices</p></div>
              <div className="cpage-legend"><span><i className="on" />On time</span><span><i className="late" />Late</span>{terms > 0 && <span><i className="terms" />{terms}-day terms</span>}</div>
            </div>
            <RhythmChart habit={habit} terms={terms} />
          </section>
          <aside className="cpage-side">
            <HowTheyPay habit={habit} terms={terms} />
            <section className="cpage-card">
              <h2 className="cpage-h">Open invoices</h2>
              {open.length === 0 ? <p className="page-sub">Nothing owed.</p> : open.map((o: any) => {
                const left = o.due ? Math.round((Date.parse(o.due) - Date.parse(today)) / 86_400_000) : null;
                return (
                  <div key={o.id} className="cpage-open">
                    <span><Link href={`/documents/${o.id}`}>{o.doc_no}</Link><small>{shortDate(o.date)}</small></span>
                    <span className="num">{money(o.owed)}</span>
                    <span className={`cpage-due${left !== null && left < 0 ? " late" : ""}`}>{left === null ? "" : left < 0 ? `${-left} days late` : left === 0 ? "due today" : `${left} days left`}</span>
                  </div>
                );
              })}
              <Link href={`/receivables/ledger?partner=${id}`} className="cpanel-link">Full statement →</Link>
            </section>
          </aside>
        </div>

        <CustomerPageTabs partner={full} priceLevels={levels} categories={cats} updateAction={updatePartner}
          phones={serials ? phonesTable : null} history={<RecordHistory tables={["business_partner"]} id={id} />} />
      </div>
    );
  }

  return (
    <>
      <div className="page-head">
        <TrailEnd parent={p.is_customer ? "/partners?role=customer" : "/partners?role=supplier"} steps={[{ label: p.name }]} />
        <h1>{p.name}</h1>
        <p className="page-sub">
          {[p.code, p.is_customer && t("customer"), p.is_supplier && t("supplier"), p.phone, p.address]
            .filter(Boolean).join(" · ")}
        </p>
      </div>

      {/* The IMEI units this customer bought or returned: only where serial numbers are on. */}
      {serials && <div className="card">
        <div className="card-head"><h2>{t("phones")}</h2><span className="page-sub">{phones.length}</span></div>
        <div className="tablewrap">
          <table>
            <thead><tr><th>IMEI</th><th>{t("model")}</th><th>{t("what")}</th><th>{c("document")}</th><th>{c("date")}</th><th>{t("now")}</th></tr></thead>
            <tbody>
              {pgUnits.rows.map((r, i) => (
                <tr key={i}>
                  <td className="m"><Link href={`/imei/${r.serial_id}`}>{r.imei}</Link></td>
                  <td>{r.item_name}</td>
                  <td>{EVENTS.has(r.event) ? t(`event.${r.event}`) : r.event}</td>
                  <td><Link href={`/documents/${r.document_id}`}>{r.doc_no ?? "—"}</Link></td>
                  <td>{r.posting_date ? shortDate(r.posting_date) : "—"}</td>
                  <td>{String(r.status).replace(/_/g, " ").toLowerCase()}</td>
                </tr>
              ))}
              {phones.length === 0 && <tr><td colSpan={6} className="page-sub">{t("noPhones")}</td></tr>}
            </tbody>
          </table>
          <Pager p={pgUnits} params={sp} name="units" />
        </div>
      </div>}

      <div className="card">
        <div className="card-head"><h2>{t("documents")}</h2></div>
        <div className="tablewrap">
          <table>
            <thead><tr><th>{t("no")}</th><th>{t("type")}</th><th>{c("date")}</th><th>{c("status")}</th><th className="r">{t("total")}</th></tr></thead>
            <tbody>
              {pgDocs.rows.map((d) => (
                <tr key={d.id}>
                  <td><Link href={`/documents/${d.id}`}>{d.doc_no ?? t("draft")}</Link></td>
                  <td>{String(d.doc_type).replace(/_/g, " ").toLowerCase()}</td>
                  <td>{d.posting_date ? shortDate(d.posting_date) : "—"}</td>
                  <td>{String(d.status).toLowerCase()}</td>
                  <td className="r">{money(d.gross_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager p={pgDocs} params={sp} name="docs" />
        </div>
      </div>

      <RecordHistory tables={["business_partner"]} id={p.id} />
    </>
  );
}
