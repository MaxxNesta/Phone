import { DISPLAY_TZ } from "@/lib/format";
import Link from "next/link";
import { getCompany, getImportBatches } from "@/lib/queries";
import { runItemImport } from "@/lib/actions";
import { serialTrackingOn } from "@/lib/features";
import { ItemImport } from "@/components/item-import";
import { ImportDone } from "@/components/import-result";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";

export default async function ImportItems({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const t = await getTranslations("itemImport");
  const c = await getTranslations("common");
  const company = await getCompany();
  if (!company) return <div className="empty">{c("noCompany")}</div>;

  const batches = (await getImportBatches(company.id)) as unknown as Array<{
    id: string; ref: string; filename: string; row_count: number;
    status: string; created_at: string; items_created: number; documents: number;
  }>;
  // Item imports no longer make stock documents; the column stays only for old ones that did.
  const docs = batches.some((b) => Number(b.documents) > 0);

  return (
    <>
      <div className="page-head">
        <h1>{t("title")}</h1>
        <HelpHint>
          {t("help")}
        </HelpHint>
        <Link href="/products" className="btn ghost">{t("backToItems")}</Link>
      </div>

      {sp.imported && <ImportDone reference={sp.imported.slice(0, 40)} created={Number(sp.created) || 0} existed={Number(sp.existed) || 0} />}
      <ItemImport action={runItemImport} serials={serialTrackingOn(company)} />

      {batches.length > 0 && (
        <section>
          {/* Folded: looking back is the rare visit, choosing a file the usual one. */}
          <details className="moredetails">
            <summary>{t("showPast", { n: batches.length })}</summary>
            <div className="card" style={{ marginTop: "0.5rem" }}>
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t("reference")}</th><th>{t("file")}</th><th>{t("when")}</th>
                      <th className="r">{t("itemsCreated")}</th>
                      {docs && <th className="r">{t("documents")}</th>}
                      <th>{c("status")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batches.slice(0, 10).map((b) => (
                      <tr key={b.id}>
                        <td className="code">{b.ref}</td>
                        <td className="wrap">{b.filename}</td>
                        <td>{new Date(b.created_at).toLocaleString("en-GB", { timeZone: DISPLAY_TZ,
                              day: "2-digit", month: "short", year: "numeric",
                              hour: "2-digit", minute: "2-digit" })}</td>
                        <td className="r">{b.items_created}</td>
                        {docs && <td className="r">{b.documents}</td>}
                        <td>
                          <span className={`pill ${b.status === "COMPLETED" ? "ok" : "overdue"}`}>
                            {t.has(`status.${b.status}`) ? t(`status.${b.status}`) : b.status.toLowerCase()}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </details>
        </section>
      )}
    </>
  );
}
