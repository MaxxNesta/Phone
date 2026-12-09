import Link from "next/link";
import { getCompany, getDocumentHistory } from "@/lib/queries";
import { money, shortDate, dateTime } from "@/lib/format";
import { HelpHint } from "@/components/help-hint";
import { paginate } from "@/lib/paging";
import { Pager } from "@/components/pager";
import { getTranslations } from "next-intl/server";

/** Same shape the document pages use — a local one-liner rather than a
 *  shared import, which is how the other pages here do it too. */
const label = (t: string) => t.replace(/_/g, " ").toLowerCase();

type Row = {
  id: string; action: "VOID" | "AMEND"; reason: string | null;
  detail: Record<string, unknown> | null;
  acted_by: string | null; acted_at: string;
  document_id: string; document_no: string; doc_type: string; status: string;
  doc_date: string; gross_total: string; partner_name: string | null;
  related_document_id: string | null; related_no: string | null; related_type: string | null;
};

export default async function DocumentHistory({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const t = await getTranslations("documentsHistory");
  const tc = await getTranslations("common");
  const td = await getTranslations("documentsId");
  const company = await getCompany();
  if (!company) return <div className="empty">{tc("noCompany")}</div>;

  const rows = (await getDocumentHistory(company.id)) as unknown as Row[];
  const voids = rows.filter((r) => r.action === "VOID").length;
  const edits = rows.filter((r) => r.action === "AMEND").length;

  const pg = paginate(rows, sp.page);
  return (
    <>
      <div className="page-head">
        <h1>{t("title")}</h1>
        <HelpHint>
          {t("help")}
        </HelpHint>
      </div>

      <section>
        <div className="card">
          <div className="card-head">
            <h2>{t("whatWasDone")}</h2>
            <span className="page-sub">
              {rows.length === 0 ? t("nothingYet") : t("counts", { voids, edits })}
            </span>
          </div>

          {rows.length === 0 ? (
            <div className="empty">
              {t("empty")}
            </div>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>{t("colWhen")}</th><th>{t("colAction")}</th><th>{t("colDocument")}</th><th>{t("colPartner")}</th>
                    <th className="r">{t("colAmount")}</th><th>{t("colReplacedBy")}</th>
                    <th>{t("colReason")}</th><th>{t("colBy")}</th>
                  </tr>
                </thead>
                <tbody>
                  {pg.rows.map((r) => (
                    <tr key={r.id}>
                      <td style={{ whiteSpace: "nowrap" }}>{dateTime(r.acted_at)}</td>
                      <td>
                        <span className={`pill ${r.action === "VOID" ? "warn" : ""}`}>
                          {r.action === "VOID" ? t("voided") : t("edited")}
                        </span>
                      </td>
                      <td className="code">
                        <Link href={`/documents/${r.document_id}`} style={{ color: "var(--link)" }}>
                          {r.document_no}
                        </Link>
                        <div className="subline" style={{ color: "var(--muted)" }}>
                          {td.has(`docType.${r.doc_type}`) ? td(`docType.${r.doc_type}`) : label(r.doc_type)} · {shortDate(r.doc_date)}
                        </div>
                      </td>
                      <td className="wrap">{r.partner_name ?? "—"}</td>
                      <td className="r">{money(r.gross_total)}</td>
                      <td className="code">
                        {r.related_document_id ? (
                          <Link href={`/documents/${r.related_document_id}`} style={{ color: "var(--link)" }}>
                            {r.related_no}
                          </Link>
                        ) : "—"}
                      </td>
                      <td className="wrap" style={{ color: "var(--muted)" }}>{r.reason || "—"}</td>
                      {/* Null until there is such a thing as a logged-in user.
                          Shown rather than hidden, so the gap is visible
                          instead of being mistaken for an empty audit trail. */}
                      <td style={{ color: "var(--muted)" }}>{r.acted_by ?? t("notRecorded")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Pager p={pg} params={sp} />
            </div>
          )}

          <div className="card-body" style={{ paddingTop: 0 }}>
            <span className="page-sub">
              {t.rich("byNote", { b: (c) => <strong>{c}</strong> })}
            </span>
          </div>
        </div>
      </section>
    </>
  );
}
