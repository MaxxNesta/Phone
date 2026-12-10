import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { searchRecords } from "@/lib/search";
import { money, shortDate } from "@/lib/format";
import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("search");
  return { title: t("title") };
}

/**
 * The top bar's search. An exact IMEI or document number goes straight to
 * it; anything else lists handsets, documents and customers that match.
 */
export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await requireUser();
  const t = await getTranslations("search");
  const q = ((await searchParams).q ?? "").trim();
  if (!q) redirect("/");
  const { units, docs, partners, imported } = await searchRecords(user, q);
  const exactUnit = units.find((u: any) => u.imei === q);
  if (exactUnit) redirect(`/imei/${exactUnit.serial_id}`);
  const exactDoc = docs.find((d: any) => d.doc_no.toLowerCase() === q.toLowerCase());
  if (exactDoc) redirect(`/documents/${exactDoc.id}`);

  return (
    <>
      <div className="page-head hero"><h1>{t("title")}</h1><p className="page-sub">“{q}”</p></div>
      {units.length + docs.length + partners.length + imported.length === 0 && <p className="page-sub">{t("nothing")}</p>}
      {units.length > 0 && (
        <div className="card" style={{ marginBottom: "var(--s3)" }}>
          <div className="card-head"><h2>{t("handsets")}</h2></div>
          <table><tbody>
            {units.map((u: any) => (
              <tr key={u.serial_id}>
                <td className="m"><Link href={`/imei/${u.serial_id}`}>{u.imei}</Link></td>
                <td>{u.item_name}</td><td>{u.status.replace(/_/g, " ").toLowerCase()}</td><td>{u.customer_name ?? ""}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
      )}
      {docs.length > 0 && (
        <div className="card" style={{ marginBottom: "var(--s3)" }}>
          <div className="card-head"><h2>{t("documents")}</h2></div>
          <table><tbody>
            {docs.map((d: any) => (
              <tr key={d.id}>
                <td className="m"><Link href={`/documents/${d.id}`}>{d.doc_no}</Link></td>
                <td>{d.doc_type.replace(/_/g, " ").toLowerCase()}</td>
                <td>{shortDate(d.posting_date)}</td><td className="num">{money(d.total)}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
      )}
      {imported.length > 0 && (
        <div className="card" style={{ marginBottom: "var(--s3)" }}>
          <div className="card-head"><h2>{t("imported")}</h2></div>
          <table><tbody>
            {imported.map((h: any) => (
              <tr key={h.invoice_no}>
                <td className="m"><Link href={`/purchases/invoices/imported?q=${encodeURIComponent(h.invoice_no)}`}>{h.invoice_no}</Link></td>
                <td className="m">{h.old_ref}</td><td>{h.supplier}</td>
                <td>{shortDate(h.doc_date)}</td><td className="num">{money(h.total)}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
      )}
      {partners.length > 0 && (
        <div className="card">
          <div className="card-head"><h2>{t("partners")}</h2></div>
          <table><tbody>
            {partners.map((p: any) => (
              <tr key={p.id}>
                <td><Link href={`/partners/${p.id}`}>{p.name}</Link></td>
                <td className="m">{p.code}</td>
                <td>{p.is_customer ? t("customer") : t("supplier")}</td>
                <td><Link href={`/inventory/warranty?q=${encodeURIComponent(p.name)}`}>{t("warranties")}</Link></td>
              </tr>
            ))}
          </tbody></table>
        </div>
      )}
    </>
  );
}
