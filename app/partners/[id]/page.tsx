import { TrailEnd } from "@/components/top-crumb";
import { seenLocations } from "@/lib/branch-scope";
import { hundiOn, serialTrackingOn } from "@/lib/features";
import { getCompany, getPartners } from "@/lib/queries";
import { payHabits, lastBought } from "@/lib/pay-rhythm";
import { updatePartner, deletePartner } from "@/lib/actions";
import { RhythmChart } from "@/components/pay-rhythm";
import { CustomerDetails, CustomerMenu } from "@/components/customer-details";
import { CustomerTile, TagPill } from "@/components/customer-directory";
import { customerTag, agoText } from "@/lib/customer-tag";
import { opensPath } from "@/lib/nav-tree";
import { planIncludes, type Plan } from "@/lib/plans";
import { creditState } from "@/lib/credit-state";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { RecordHistory } from "@/components/record-history";
import { requirePermission, can, canSeeDocument, hidesTotal } from "@/lib/auth";
import { sql } from "@/lib/db";
import { money, shortDate, todayLocal } from "@/lib/format";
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
    select id, code, name, is_customer, is_supplier, is_non_trade, phone, address
      from business_partner where id = ${id} and company_id = ${user.companyId}`;
  if (!p) notFound();
  // Outside trade: no sales, purchases or phones to show. Their record is their ledger.
  if (p.is_non_trade) redirect(`/receivables/other?partner=${id}`);

  /* A customer is master data (2026-12-06, owner-approved preview): who they
     are, how they pay, their details edited card by card. Their invoices,
     payments, sales and phones live in the reports, linked here already
     filtered to them. A supplier keeps the page below. */
  if (p.is_customer) {
    const company = await getCompany();
    const [[full], habits, levels, cats, boughtMap, currencies] = await Promise.all([
      getPartners(user.companyId, id) as Promise<any[]>,
      payHabits(user.companyId, [id]),
      sql`select id, name from price_level where company_id = ${user.companyId} and branch_id is null order by id = fn_default_price_level(${user.companyId}) desc, sort_order` as unknown as Promise<{ id: string; name: string }[]>,
      sql`select id, name from partner_category where company_id = ${user.companyId} and is_active and kind = 'CUSTOMER' order by sort_order, name` as unknown as Promise<{ id: string; name: string }[]>,
      lastBought(user.companyId, id),
      sql`select code, name from currency order by code`,
    ]);
    const habit = habits.get(id);
    const bought = boughtMap.get(id);
    const terms = Number(full.payment_terms_days);
    const cs = creditState(full);
    const owes = Number(full.outstanding);
    const today = todayLocal();
    const days = bought ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${bought.last}T00:00:00Z`)) / 86_400_000) : null;
    const tag = customerTag(full, habit, days);
    const reports = [
      { href: `/receivables/ledger?partner=${id}`, title: "Statement", sub: "Every invoice, payment and the running balance", where: "Customer ledger" },
      { href: `/sales/invoices?customer=${id}`, title: "Invoices", sub: owes > 0.005 ? `${money(owes)} still owed` : bought ? `${bought.n} ${bought.n === 1 ? "invoice" : "invoices"}, all settled` : "None yet", where: "Sales invoices" },
      { href: `/sales/reports?customer=${id}&by=item&from=${bought?.first ?? today}`, title: "What they bought", sub: `By item, ${serialTrackingOn(company) ? "model" : "product"}, brand or category`, where: "Sales report" },
      ...(serialTrackingOn(company) ? [{ href: `/inventory/phones?customer=${id}&status=ALL&view=list`, title: "Phones bought", sub: "Every IMEI sold to them", where: "IMEI inventory" }] : []),
    ].filter((r) => opensPath(r.href, user, company));
    const canEdit = can(user, "partners.manage");
    /* The reports card is a Standard-package feature (owner, 2026-12-07): it is the way from a customer into
       the detailed sales report, which Essential does not have. Same switch as the report itself. */
    const showReports = Boolean(company && planIncludes(company.plan as Plan, "sales_report")) && reports.length > 0;
    return (
      <div className="cd cd-page">
        <TrailEnd parent="/partners?role=customer" steps={[{ label: p.name }]} />
        <datalist id="currency-codes">{(currencies as any[]).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</datalist>
        <header className="cd-phead">
          <CustomerTile id={id} name={full.name} size={72} />
          <div>
            <h1>{full.name}</h1>
            <p>{[full.code, full.name_my, [full.category_name, full.price_level_name ? `${full.price_level_name} price` : "Default price"].filter(Boolean).join(" · "),
              [full.township, full.region].filter(Boolean).join(", "), bought ? `customer since ${shortDate(bought.first)}` : null].filter(Boolean).join(" · ")}</p>
            <div className="cd-chips">
              <TagPill tag={tag} />
              {full.phone && <span>☎ {full.phone}</span>}
              <span>{cs.kind === "NONE" ? "Cash only" : `${terms}-day credit`}</span>
            </div>
          </div>
          <div className="cd-pacts">
            {full.is_active && opensPath("/sales/new", user, company) && <Link href={`/sales/new?customer=${id}`} className="pl-ghost ci-btn">New sale</Link>}
            {owes > 0.005 && opensPath("/receivables/receive", user, company) && <Link href={`/receivables/receive?partner=${id}`} className="btn">Receive payment</Link>}
            {canEdit && <CustomerMenu partner={full} deleteAction={deletePartner} />}
          </div>
        </header>

        <section className="cd-stats">
          <div><small>Owes now</small><b className={cs.kind === "OVER" ? "bad" : undefined}>{money(owes)}</b>
            {(cs.kind === "LIMIT" || cs.kind === "OVER")
              ? <><i className="cd-bar"><i className={cs.kind === "OVER" ? "bad" : cs.pct >= 80 ? "warn" : undefined} style={{ width: `${Math.min(100, cs.pct)}%` }} /></i><span>of {money(cs.limit)} limit</span></>
              : <span>{cs.kind === "UNLIMITED" ? "no limit set" : "cash customer"}</span>}</div>
          <div><small>Days to pay, on average</small><b>{habit?.avgDays ?? "—"}</b><span>{cs.kind === "NONE" ? "pays on the day" : `terms are ${terms}`}</span></div>
          <div><small>Paid on time</small><b>{habit ? `${habit.onTimePct}%` : "—"}</b><span>{habit ? `${habit.lateCount} of the last ${habit.sticks.length} late` : "no credit history"}</span></div>
          <div><small>Bought, all time</small><b>{bought ? money(bought.total) : "—"}</b><span>{bought ? `${bought.n} ${bought.n === 1 ? "invoice" : "invoices"} · last ${agoText(days).toLowerCase()}` : "nothing yet"}</span></div>
        </section>

        <div className="cd-pgrid">
          <section className="cd-box">
            <div className="cd-cardhead">
              <div><h2>Payment rhythm</h2><p>Days from invoice to paid, last {habit?.sticks.length ?? 0} credit invoices</p></div>
              <div className="cpage-legend"><span><i className="on" />On time</span><span><i className="late" />Late</span>{terms > 0 && <span><i className="terms" />{terms}-day terms</span>}</div>
            </div>
            <RhythmChart habit={habit} terms={terms} />
          </section>
          {showReports && <section className="cd-box">
            <h2>Reports for this customer</h2>
            <p className="cd-sub">Transactions live in the reports, opened already filtered to {full.name}.</p>
            {reports.map((r) => (
              <Link key={r.title} href={r.href} className="cd-rep"><span><b>{r.title}</b><small>{r.sub}</small></span><em>{r.where} →</em></Link>
            ))}
          </section>}
        </div>

        <h2 className="cd-h">Details</h2>
        <CustomerDetails key={JSON.stringify(full)} partner={full} levels={levels} groups={cats} canEdit={canEdit} updateAction={updatePartner} mayAtCost={can(user, "discount.unlimited")} hundi={hundiOn(await getCompany())} />
        <RecordHistory tables={["business_partner"]} id={id} />
      </div>
    );
  }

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
    // Only the kinds this person may open, chosen before the newest 100 are.
    sql`select distinct doc_type from document where partner_id = ${id} and company_id = ${user.companyId}`.then((kinds) => sql`
      select id, doc_no, doc_type, status, posting_date, gross_total
        from document where partner_id = ${id} and company_id = ${user.companyId} and doc_type = any(${kinds.map((k) => k.doc_type as string).filter((k) => canSeeDocument(user, k))})
         ${locs ? sql`and location_id = any(${locs})` : sql``}
       order by posting_date desc nulls last, created_at desc limit 100`),
  ]);

  const t = await getTranslations("partnerDetail");
  const c = await getTranslations("common");
  const pt = await getTranslations("partners");
  const pgUnits = paginate((phones as any[]), sp.units);
  const pgDocs = paginate((docs as any[]), sp.docs);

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
                  <td className="r">{hidesTotal(user, d.doc_type) ? "—" : money(d.gross_total)}</td>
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
