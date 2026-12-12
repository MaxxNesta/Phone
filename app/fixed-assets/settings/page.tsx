import { requirePermission, can } from "@/lib/auth";
import { HelpHint } from "@/components/help-hint";
import { sql } from "@/lib/db";
import { saveFaSettings, saveFaCategory } from "@/lib/fa-actions";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { FaSettingsForm, FaCategoryForm } from "@/components/fa-settings-forms";

export const metadata = { title: "Fixed Asset Settings" };

/**
 * How depreciation posts, when it starts, where disposals land, and which
 * accounts each category moves. Postings read these; nothing here rewrites
 * a posted journal.
 */
export default async function FaSettings() {
  const user = await requirePermission("accounting.view");
  const co = user.companyId;
  const canEdit = can(user, "settings.manage");
  const [[s], cats, accts, unset, other] = await Promise.all([
    sql`select posting_mode, start_convention, gain_account_id, loss_account_id from fa_setting where company_id = ${co}`,
    sql`select c.*, a.code as a_code, x.code as x_code, e.code as e_code,
               (select h.name from account h where h.id = a.parent_id) as heading,
               exists (select 1 from fa_depreciation d join fixed_asset f on f.id = d.asset_id where f.category_id = c.id and d.journal_line_id is not null)
            or exists (select 1 from fa_journal_link k join fixed_asset f on f.id = k.asset_id where f.category_id = c.id) as used,
               (select count(*)::int from fixed_asset f where f.category_id = c.id) as assets
          from fa_category c join account a on a.id = c.asset_account_id join account x on x.id = c.accum_account_id
          join account e on e.id = c.expense_account_id
         where c.company_id = ${co} order by a.code`,
    sql`select id, code, name, account_type from account
         where company_id = ${co} and is_postable and is_active and not is_cash_account and not is_bank_account and not is_control
           and account_type in ('ASSET', 'EXPENSE', 'REVENUE') order by code`,
    // Accounts added to the chart under a category title that no subcategory
    // uses yet (owner, 2026-12-11: a new 1631 did not show up here).
    sql`select a.id, a.code, a.name, h.name as heading
          from account a join account h on h.id = a.parent_id
         where a.company_id = ${co} and a.is_postable and a.is_active and a.account_type = 'ASSET'
           and a.parent_id in (select p.parent_id from fa_category c join account p on p.id = c.asset_account_id where c.company_id = ${co})
           and not exists (select 1 from fa_category c where c.company_id = ${co}
                            and a.id in (c.asset_account_id, c.accum_account_id))
         order by a.code`,
    // Accounts under Other Income: the only place a disposal gain belongs (IAS 16.68).
    sql`with recursive t as (select id from account where company_id = ${co} and code in ('4-OI', '7')
                             union all select a.id from account a join t on a.parent_id = t.id)
        select id from t`,
  ]);
  const otherIds = new Set((other as any[]).map((o) => o.id));
  // Subcategories under their chart heading, in chart order.
  const groups = new Map<string, any[]>();
  for (const c of cats as any[]) groups.set(c.heading ?? "Other", [...(groups.get(c.heading ?? "Other") ?? []), c]);
  const list = (t: string) => (accts as any[]).filter((a) => a.account_type === t);
  // A chart that books every subcategory to one accumulated (or one expense)
  // account: a new subcategory starts on that account, not on a new one.
  const shared = (cls: string, k: "accum_account_id" | "expense_account_id") => {
    const ids = new Set((cats as any[]).filter((c) => c.asset_class === cls).map((c) => c[k]));
    return ids.size === 1 && (cats as any[]).filter((c) => c.asset_class === cls).length > 1 ? [...ids][0] as string : "";
  };
  // A chart account with no subcategory yet sits in its own heading's group,
  // with the accumulated and expense accounts the chart already has for it.
  const taken = new Set((cats as any[]).flatMap((c) => [c.accum_account_id, c.expense_account_id]));
  const code = (id: string) => (accts as any[]).find((x) => x.id === id)?.code;
  const unsetRow = (a: any) => {
    const tail = a.code.slice(2);
    const cls = a.code.startsWith("18") ? "INTANGIBLE" : "TANGIBLE";
    const by = (t: string, c: string) => list(t).find((x) => x.code === c && !taken.has(x.id))?.id ?? "";
    const accum = shared(cls, "accum_account_id") || by("ASSET", `17${tail}`);
    const expense = shared(cls, "expense_account_id") || by("EXPENSE", `64${tail}`);
    return (
      <details key={a.id} className="fas-row fas-unset">
        <summary><strong>{a.name}</strong>
          <span className="mono">{[a.code, code(accum) ?? "new", code(expense) ?? "new"].join(" · ")}</span>
          <span>Not set up yet · open to finish</span></summary>
        <FaCategoryForm action={saveFaCategory} used={false} assets={list("ASSET")} expenses={list("EXPENSE")}
          value={{ code: a.code, name: a.name, asset_class: cls, asset_account_id: a.id, accum_account_id: accum,
                   expense_account_id: expense, default_life_months: null, is_active: true }} />
      </details>
    );
  };
  const setting = s ?? { posting_mode: "REVIEW", start_convention: "SAME_MONTH", gain_account_id: null, loss_account_id: null };

  return (
    <div className="ie">
      <Breadcrumbs trail={[{ label: "Fixed Assets", href: "/fixed-assets" }, { label: "Settings" }]} />
      <header className="ie-title">
        <h1>Fixed Asset Settings <HelpHint label="About Fixed Asset Settings">How depreciation posts, and which accounts each category moves in the ledger.</HelpHint></h1>
      </header>
      <div className="fas">
        <section className="ie-card">
          <h3>Depreciation &amp; posting</h3>
          {canEdit ? <FaSettingsForm action={saveFaSettings} value={setting as never} revenue={otherIds.size ? list("REVENUE").filter((a) => otherIds.has(a.id)) : list("REVENUE")} expense={list("EXPENSE")} />
            : <p className="fa-muted">Only someone who manages settings can change these.</p>}
        </section>

        <section className="ie-card">
          <h3>Categories and their accounts <HelpHint label="About categories">A category is a title in the chart of accounts; each subcategory under it has its own accounts. Depreciation is a debit to the subcategory&apos;s expense account and a credit to its accumulated-depreciation account; its assets sit on the asset account.</HelpHint></h3>
          <div className="fas-cats">
            {[...groups].map(([heading, subs]) => {
              const loose = canEdit ? (unset as any[]).filter((a) => a.heading === heading) : [];
              return (
              <details key={heading} className="fas-group" open>
                <summary>
                  <strong>{heading}</strong>
                  <span>{subs.length} subcategor{subs.length === 1 ? "y" : "ies"}{loose.length ? ` · ${loose.length} not set up` : ""} · {subs.reduce((n, c) => n + c.assets, 0)} asset{subs.reduce((n, c) => n + c.assets, 0) === 1 ? "" : "s"}</span>
                </summary>
            {subs.map((c) => (
              <details key={c.id} className="fas-row">
                <summary>
                  <strong>{c.name}</strong>
                  <span className="mono">{c.a_code} · {c.x_code} · {c.e_code}</span>
                  <span>{c.asset_class === "INTANGIBLE" ? "Amortised" : "Depreciated"} · {c.assets} asset{c.assets === 1 ? "" : "s"}{c.is_active ? "" : " · inactive"}</span>
                </summary>
                {canEdit && <FaCategoryForm action={saveFaCategory} used={c.used} assets={list("ASSET")} expenses={list("EXPENSE")}
                  value={{ id: c.id, code: c.code, name: c.name, asset_class: c.asset_class, asset_account_id: c.asset_account_id,
                           accum_account_id: c.accum_account_id, expense_account_id: c.expense_account_id,
                           default_life_months: c.default_life_months, is_active: c.is_active }} />}
              </details>
            ))}
            {loose.map(unsetRow)}
              </details>
              );
            })}
            {canEdit && (
              <details className="fas-row">
                <summary><strong>Add a subcategory</strong><span /><span>Makes its three accounts in the chart, or uses ones you pick</span></summary>
                <FaCategoryForm action={saveFaCategory} used={false} assets={list("ASSET")} expenses={list("EXPENSE")}
                  value={{ code: "", name: "", asset_class: "TANGIBLE", asset_account_id: "", accum_account_id: shared("TANGIBLE", "accum_account_id"),
                           expense_account_id: shared("TANGIBLE", "expense_account_id"), default_life_months: null, is_active: true }} />
              </details>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
