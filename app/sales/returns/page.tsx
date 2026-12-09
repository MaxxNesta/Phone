import { seenLocations } from "@/lib/branch-scope";
import Link from "next/link";
import { money, shortDate } from "@/lib/db";
import { getCompany, getDocuments } from "@/lib/queries";
import { DataTable, type DataRow } from "@/components/data-table";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";

const toTime = (v: unknown) => (v ? new Date(v as string).getTime() : 0);

export default async function CustomerReturns() {
  const t = await getTranslations("salesReturns");
  const tc = await getTranslations("common");
  const company = await getCompany();
  if (!company) return <div className="empty">{tc("noCompany")}</div>;

  const returns = (await getDocuments(company.id, "SALES_RETURN", undefined, undefined, await seenLocations())) as any[];
  const total = returns.reduce((s, r) => s + Number(r.gross_total), 0);

  const rows: DataRow[] = returns.map((r) => ({
    key: r.id,
    searchText: [r.doc_no, r.partner_name, r.source_doc_no].filter(Boolean).join(" "),
    sort: {
      doc_no: r.doc_no ?? "",
      posting_date: toTime(r.posting_date),
      partner_name: r.partner_name ?? "",
      gross_total: Number(r.gross_total),
    },
    node: (
      <tr className="link">
        <td className="code">
          <Link href={`/documents/${r.id}`} style={{ color: "var(--link)" }}>{r.doc_no ?? t("draft")}</Link>
        </td>
        <td className="code">{shortDate(r.posting_date)}</td>
        <td className="wrap">{r.partner_name}</td>
        <td className="code">{r.source_doc_no ?? "—"}</td>
        <td className="r">{money(r.gross_total)}</td>
        <td><span className={`pill ${r.status.toLowerCase()}`}>{t.has(`status.${r.status}`) ? t(`status.${r.status}`) : r.status}</span></td>
      </tr>
    ),
  }));

  return (
    <>
      <div className="page-head">
        <h1>{t("title")}</h1>
        <HelpHint>
          {t("help")}
        </HelpHint>
      </div>

      <div className="actions">
        <span className="head-actions"><Link href="/sales/refunds/new" className="btn ghost">{t("refund")}</Link> <Link href="/sales/returns/new" className="btn">{t("newReturn")}</Link></span>
      </div>

      <section>
        <div className="card">
          <div className="card-head">
            <h2>{t("returns")}</h2>
            <span className="page-sub">{t("nReturns", { n: returns.length })}</span>
          </div>
          <DataTable
            rows={rows}
            emptyLabel={t("empty")}
            searchPlaceholder={t("search")}
            defaultSort={{ key: "posting_date", dir: "desc" }}
            columns={[
              { key: "doc_no", label: t("colNo"), sortable: true },
              { key: "posting_date", label: t("colDate"), sortable: true },
              { key: "partner_name", label: t("colCustomer"), sortable: true },
              { key: "source_doc_no", label: t("colAgainst") },
              { key: "gross_total", label: t("colAmount"), sortable: true, align: "r" },
              { key: "status", label: t("colStatus") },
            ]}
            footer={<tr><td colSpan={4}>{t("total")}</td><td className="r">{money(total)}</td><td /></tr>}
          />
        </div>
      </section>
    </>
  );
}
