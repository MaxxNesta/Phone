import { requireUser, canSeeDocument, hidesTotal } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import Link from "next/link";
import { redirect } from "next/navigation";
import { money, shortDate } from "@/lib/db";
import { dateWindow, type DateRange } from "@/lib/date-range";
import { getCompany, getDocumentPage, getDocumentTypes, isDocumentSort, type DocumentFilter } from "@/lib/queries";
import { BranchScope } from "@/components/branch-scope";
import { DataTable, type DataRow } from "@/components/data-table";
import { PartnerCell } from "@/components/balance-hero";
import { getMessages, getTranslations } from "next-intl/server";

const DEFAULT_SORT = { key: "posting_date", dir: "desc" } as const;
const dayOf = (ms: number) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null);

/** Every document in the shop, a page at a time: the database searches, filters and sorts (2026-12-30). */
export default async function DocumentsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  // The address this page used to answer to.
  if (sp.type) redirect(`/documents?f_type=${encodeURIComponent(sp.type)}`);
  const [t, td, tc, messages, user, company, locs] = await Promise.all([
    getTranslations("documents"), getTranslations("documentsId"), getTranslations("common"), getMessages(), requireUser(), getCompany(), seenLocations()]);
  if (!company) return <div className="empty">{tc("noCompany")}</div>;

  const nameOf = (x: string) => td.has(`docType.${x}`) ? td(`docType.${x}`) : x.charAt(0) + x.slice(1).toLowerCase().replace(/_/g, " ");
  const listOf = (x: string) => td.has(`plural.${x}`) ? td(`plural.${x}`) : nameOf(x);
  const q = (sp.q ?? "").trim().slice(0, 80);
  const dates = { preset: sp.dp ?? "", from: sp.dfrom ?? "", to: sp.dto ?? "" } as DateRange;
  const win = dateWindow(dates);
  const f: DocumentFilter = {
    locs, q, from: win && dayOf(win[0]), until: win && dayOf(win[1]),
    named: q ? Object.keys((messages.documentsId as { docType: object }).docType).filter((x) => nameOf(x).toLowerCase().includes(q.toLowerCase())) : [],
  };

  // Only the document types this person may open: a cashier lists sales, not purchases or vouchers.
  const found = (await getDocumentTypes(company.id, f)).filter((r) => canSeeDocument(user, r.type));
  const picked = (sp.f_type ?? "").split(",").filter(Boolean);
  const inPick = found.filter((r) => !picked.length || picked.includes(r.type));
  // What an invoice made by itself stays out of the plain list; a search or a chosen type brings it back.
  const hideComposed = !q && !picked.length;
  const shown = inPick.filter((r) => !hideComposed || !r.composed);
  const total = shown.reduce((s, r) => s + r.n, 0);
  const hidden = hideComposed ? inPick.reduce((s, r) => s + (r.composed ? r.n : 0), 0) : 0;
  const types = [...new Set(shown.map((r) => r.type))];

  const pageSize = [10, 20, 50, 100].includes(Number(sp.size)) ? Number(sp.size) : 20;
  const page = Math.min(Math.max(1, Math.ceil(total / pageSize)), Math.max(1, Math.floor(Number(sp.page)) || 1));
  const sort = isDocumentSort(sp.sort) ? { key: sp.sort, dir: sp.dir === "desc" ? "desc" as const : "asc" as const } : null;
  const docs = total ? await getDocumentPage(company.id, {
    ...f, types, hideComposed, sort: sort?.key ?? DEFAULT_SORT.key, desc: (sort ?? DEFAULT_SORT).dir === "desc", limit: pageSize, offset: (page - 1) * pageSize, unranked: types.filter((x) => hidesTotal(user, x)) }) : [];

  const rows: DataRow[] = docs.map((d) => ({
    key: d.id, searchText: "",
    sort: { posting_date: d.posting_date ? new Date(d.posting_date).getTime() : 0 },
    node: (
      <tr className="link">
        <td className="code"><Link href={`/documents/${d.id}`} style={{ color: "var(--link)" }}>{d.doc_no ?? t("draft")}</Link></td>
        <td className="code">{d.posting_date ? shortDate(d.posting_date) : "—"}</td>
        <td>{nameOf(d.doc_type)}</td>
        <td className="wrap">{d.partner_id ? <PartnerCell id={d.partner_id} name={d.partner_name} code={d.partner_code} /> : "—"}</td>
        <td className="code">{d.source_id ? <Link href={`/documents/${d.source_id}`} style={{ color: "var(--link)" }}>{d.source_doc_no ?? t("draft")}</Link> : "—"}</td>
        <td><span className={`pill ${String(d.status).toLowerCase()}`}>{td.has(`status.${d.status}`) ? td(`status.${d.status}`) : d.status}</span></td>
        <td className="r">{hidesTotal(user, d.doc_type) ? "—" : money(d.gross_total)}</td>
      </tr>
    ),
  }));
  const byType = new Map<string, number>();
  for (const r of found) if (!hideComposed || !r.composed || picked.includes(r.type)) byType.set(r.type, (byType.get(r.type) ?? 0) + r.n);
  // Offered even when all of them are hidden ones: choosing the type is how they are seen.
  for (const r of found) if (!byType.has(r.type)) byType.set(r.type, r.n);

  return (
    <section className="pl-main bal2">
      <div className="pl-head">
        <div>
          <h2>{t("title")}</h2>
          <p>{t("count", { n: total })}{hidden > 0 && <> · {t("hidden", { n: hidden })}</>}</p>
        </div>
        <BranchScope />
      </div>
      <DataTable
        tableClassName="pl-table"
        rows={rows}
        server={{ total, page, pageSize, q: sp.q ?? "", sort, filters: picked.length ? { type: picked.join(",") } : {}, dates }}
        emptyLabel={q || win || picked.length ? t("noMatch") : t("none")}
        searchPlaceholder={t("search")}
        defaultSort={DEFAULT_SORT}
        filters={[{ key: "type", allLabel: t("allTypes"), label: t("colType"), multi: true,
          options: [...byType].map(([value, n]) => ({ value, label: `${listOf(value)} (${n.toLocaleString("en-US")})` })).sort((a, b) => a.label.localeCompare(b.label)) }]}
        columns={[
          { key: "doc_no", label: t("colNumber"), sortable: true },
          { key: "posting_date", label: t("colDate"), sortable: true },
          { key: "doc_type", label: t("colType"), sortable: true },
          { key: "partner_name", label: t("colPartner"), sortable: true },
          { key: "source", label: t("colFrom") },
          { key: "status", label: t("colStatus") },
          { key: "gross_total", label: t("colAmount"), sortable: true, align: "r" },
        ]}
        // One kind adds up to something; sales, payments and deliveries added together do not.
        footerCells={types.length === 1 && total && !hidesTotal(user, types[0]) ? { span: t("totalOf", { type: listOf(types[0]) }), cells: { gross_total: money(shown.reduce((s, r) => s + r.total, 0)) } } : undefined}
      />
    </section>
  );
}
