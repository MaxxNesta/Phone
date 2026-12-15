import Link from "next/link";
import { CloudOff } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { sql } from "@/lib/db";
import { requirePermission } from "@/lib/auth";
import { seenRows } from "@/lib/branch-scope";
import { offlineSalePostAction, offlineSaleDoneAction } from "@/lib/pos-actions";
import { Ring, money } from "@/components/space-bits";

export async function generateMetadata() {
  return { title: (await getTranslations("offlineSales"))("title") };
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Yangon", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Offline till sales a manager should look at (0279): posted with a flag
 * (short stock, a price under the guard) or refused by the server and kept
 * here whole. Managers and owners: the people who may correct a posted sale.
 */
export default async function OfflineSales({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const user = await requirePermission("documents.void");
  const t = await getTranslations("offlineSales");
  const checked = (await searchParams).show === "checked";
  const rows = await seenRows(await sql`
    select s.id, s.till_no, s.location_id, s.sold_at, s.total::float as total, s.problem, s.flags, s.price_note,
           s.handled_at, s.handled_note, s.document_id, d.doc_no, u.name as cashier, h.name as handled_by,
           coalesce(b.name, l.name) as branch, jsonb_array_length(coalesce(s.sale->'lines', '[]')) as lines
      from till_offline_sale s
      join location l on l.id = s.location_id
      left join location b on b.id = l.parent_id
      left join document d on d.id = s.document_id
      left join app_user u on u.id = s.cashier_id
      left join app_user h on h.id = s.handled_by_id
     where s.company_id = ${user.companyId}
       and ${checked ? sql`s.handled_at is not null and s.handled_at > now() - interval '90 days'` : sql`s.handled_at is null`}
     order by ${checked ? sql`s.handled_at desc` : sql`s.sold_at`}
     limit 300` as unknown as Record<string, unknown>[]);

  return (
    <div className="csg">
      <header className="csg-head">
        <div><h1>{t("title")}</h1><p>{t("sub")}</p></div>
        <div className="csg-acts">
          <Link href="/sales/offline-sales" className={`csg-pill${checked ? " ghost" : ""}`} aria-current={!checked ? "page" : undefined}>{t("toCheck")}</Link>
          <Link href="/sales/offline-sales?show=checked" className={`csg-pill${checked ? "" : " ghost"}`} aria-current={checked ? "page" : undefined}>{t("checked")}</Link>
        </div>
      </header>
      <section className="csg-card">
        <div className="csg-card-h"><span className="csg-card-t"><Ring><CloudOff size={17} /></Ring>{checked ? t("checked") : t("toCheck")}</span>
          {!checked && <span className="csg-sub">{t("postHint")}</span>}</div>
        {rows.length === 0 ? <p className="csg-fine">{t("empty")}</p> : (
          <div className="csg-tablewrap"><table className="csg-table">
            <thead><tr><th>{t("colReceipt")}</th><th>{t("colSold")}</th><th>{t("colCashier")}</th><th>{t("colBranch")}</th>
              <th className="n">{t("colAmount")}</th><th>{t("colWhat")}</th><th /></tr></thead>
            <tbody>{rows.map((r) => {
              const flags = r.flags as string[];
              return (
                <tr key={r.id as string}>
                  <td><b>{r.till_no as string}</b><br /><small>{t("items", { n: r.lines as number })}</small></td>
                  <td>{when(String(r.sold_at))}</td>
                  <td>{(r.cashier as string) ?? "—"}</td>
                  <td>{r.branch as string}</td>
                  <td className="n">{money(r.total as number)}</td>
                  <td>
                    {r.document_id
                      ? <span className="csg-tag rs-ok">{t("posted")}</span>
                      : <span className="csg-tag rs-short">{t("refused")}</span>}
                    {flags.includes("short") && <> <span className="csg-tag rs-kind">{t("short")}</span></>}
                    {flags.includes("price") && <> <span className="csg-tag rs-kind">{t("price")}</span></>}
                    {Boolean(r.problem || r.price_note) && <><br /><small>{(r.problem ?? r.price_note) as string}</small></>}
                    {checked && <><br /><small>{t("by", { name: (r.handled_by as string) ?? "—", when: when(String(r.handled_at)) })}{r.handled_note ? ` · ${r.handled_note}` : ""}</small></>}
                  </td>
                  <td>
                    {Boolean(r.document_id) && <Link className="csg-pill ghost sm" href={`/documents/${r.document_id}`}>{t("open", { doc: r.doc_no as string })}</Link>}
                    {!checked && (
                      <div className="rs-offline-acts">
                        {!r.document_id && <form action={offlineSalePostAction}><input type="hidden" name="id" value={r.id as string} /><button className="csg-pill sm">{t("post")}</button></form>}
                        <form action={offlineSaleDoneAction}>
                          <input type="hidden" name="id" value={r.id as string} />
                          <input name="note" maxLength={300} required={!r.document_id} placeholder={t("noteHint")} aria-label={t("note")} />
                          <button className="csg-pill ghost sm">{t("done")}</button>
                        </form>
                      </div>
                    )}
                  </td>
                </tr>);
            })}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
