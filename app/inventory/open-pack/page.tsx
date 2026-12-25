import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Boxes, PackageOpen, PackagePlus } from "lucide-react";
import { BranchFilter } from "@/components/branch-filter";
import { BranchScope } from "@/components/branch-scope";
import { DetailsCloser } from "@/components/details-closer";
import { can, requirePermission } from "@/lib/auth";
import { branchLocations, reportBranches } from "@/lib/branch-scope";
import { unitPacksOn } from "@/lib/features";
import { shortDate, todayLocal } from "@/lib/format";
import { isUuid } from "@/lib/input";
import { getCompany } from "@/lib/queries";
import { conversionList, conversionTotals, type Conversion, type ConversionFilter } from "@/lib/unit-history";

export const metadata = { title: "Open & pack" };

type Search = { from?: string; to?: string; kind?: string; q?: string; page?: string; branch?: string };
const PAGE = 100;
const asDate = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

/**
 * Units opened and packed by hand: which product, which unit into which, when
 * and by whom, with the shelf before and after. Boxes a sale opened by itself
 * are not here; the sale is.
 */
export default async function OpenPackHistory({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePermission("inventory.view");
  if (!unitPacksOn(await getCompany())) notFound();
  const sp = await searchParams;
  const t = await getTranslations("openPack");
  const m = await getTranslations("inventoryMovements");
  const c = await getTranslations("common");
  const branchId = isUuid(sp.branch) ? sp.branch! : null;
  const [locs, branches] = await Promise.all([branchLocations(branchId), reportBranches()]);
  const today = todayLocal();
  const from = asDate(sp.from), to = asDate(sp.to);
  const kind = sp.kind === "OPEN" || sp.kind === "PACK" ? sp.kind : null;
  const q = sp.q?.trim().slice(0, 80) || null;
  const f: ConversionFilter = { kind, q, locs, from: from ?? "2000-01-01", to: to ?? today };
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const [totals, rows] = await Promise.all([
    conversionTotals(user.companyId, f), conversionList(user.companyId, f, PAGE, (page - 1) * PAGE),
  ]);
  const total = kind === "OPEN" ? totals.opened : kind === "PACK" ? totals.packed : totals.opened + totals.packed;
  const n = (x: number) => x.toLocaleString("en-US");
  const href = (over: Partial<Record<keyof Search, string | null>>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ branch: branchId, from, to, kind, q, ...over })) if (v) p.set(k, v);
    return `/inventory/open-pack${p.size ? `?${p}` : ""}`;
  };
  const hidden = (names: Record<string, string | null>) => Object.entries(names).filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v!} />);
  const cards = [
    { k: null, Icon: Boxes, label: t("cardAll"), count: totals.opened + totals.packed, note: t("products", { n: totals.products }) },
    { k: "OPEN", Icon: PackageOpen, label: t("cardOpened"), count: totals.opened, note: t("openedNote") },
    { k: "PACK", Icon: PackagePlus, label: t("cardPacked"), count: totals.packed, note: t("packedNote") },
  ];
  const days: { day: string; rows: Conversion[] }[] = [];
  for (const r of rows) {
    const last = days[days.length - 1];
    if (last?.day === r.day) last.rows.push(r); else days.push({ day: r.day, rows: [r] });
  }

  return (
    <div className="mv">
      <DetailsCloser selector="details.mv-when" />
      <header className="mv-head">
        <div><h1>{t("title")}</h1><p>{t("sub")}</p></div>
        <div className="mv-headr">
          <BranchScope />
          <details className="mv-when">
            <summary><small>{m("when")}</small>{from || to ? `${from ? shortDate(from) : "…"} – ${shortDate(to ?? today)}` : m("allTime")}</summary>
            <div className="mv-whenpop">
              <Link href={href({ from: null, to: null })} className={from || to ? "" : "on"}>{m("allTime")}</Link>
              <Link href={href({ from: today, to: today })} className={from === today && to === today ? "on" : ""}>{t("today")}</Link>
              <Link href={href({ from: `${today.slice(0, 7)}-01`, to: today })} className={from === `${today.slice(0, 7)}-01` && to === today ? "on" : ""}>{t("thisMonth")}</Link>
              <form method="get" action="/inventory/open-pack" className="mv-range">
                {hidden({ branch: branchId, kind, q })}
                <label><span>{m("from")}</span><input type="date" name="from" defaultValue={from ?? ""} /></label>
                <label><span>{m("to")}</span><input type="date" name="to" defaultValue={to ?? ""} /></label>
                <button type="submit" className="btn">{m("show")}</button>
              </form>
            </div>
          </details>
          {can(user, "inventory.manage") && <Link href="/items/stock" className="btn">{t("goStock")}</Link>}
        </div>
      </header>

      <nav className="uc-cards" aria-label={t("title")}>
        {cards.map(({ k, Icon, label, count, note }) => (
          <Link key={label} href={href({ kind: k })} scroll={false} className={`uc-card${kind === k ? " on" : ""}`} aria-current={kind === k || undefined}>
            <span className={`uc-icon ${k === "OPEN" ? "open" : k === "PACK" ? "pack" : ""}`}><Icon size={26} aria-hidden="true" /></span>
            <span><small>{label}</small><b>{n(count)}</b><em>{note}</em></span>
          </Link>
        ))}
      </nav>

      <section className="mv-list">
        <div className="mv-bar">
          <form method="get" action="/inventory/open-pack" className="mv-search">
            {hidden({ branch: branchId, from, to, kind })}
            <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="6" /><path d="M14 14l4 4" /></svg>
            <input name="q" type="search" defaultValue={q ?? ""} placeholder={t("searchPh")} aria-label={t("searchPh")} />
          </form>
          <BranchFilter branches={branches} value={branchId} className="mv-branch" />
          {(kind || q || from || to) && <Link href={href({ kind: null, q: null, from: null, to: null })} className="mv-clear">{c("clearFilters")}</Link>}
          <span className="mv-count">{t("count", { n: total })}</span>
        </div>
        {!days.length ? <div className="mv-empty">{kind || q || from || to ? t("noMatch") : t("empty")}</div> : days.map((d) => (
          <div key={d.day} className="mv-dayg">
            <div className="mv-dayh">{shortDate(d.day)}</div>
            {d.rows.map((r) => (
              <div key={r.id} className="mv-row uc-line">
                <span className={`mv-kind ${r.kind === "OPEN" ? "k-ret" : "k-tr"}`}>{t(r.kind === "OPEN" ? "opened" : "packed")}</span>
                <span className="mv-item"><b title={r.item_name}>{r.item_name}</b><small><code>{r.item_code}</code> · {r.location}</small></span>
                <span className="uc-change"><b>{r.from}{r.from && " → "}{r.to}</b>{r.before && <small>{t("stock")}: {r.before} → {r.after}</small>}</span>
                <span className="uc-who">{r.at}{r.who && <small>{r.who}</small>}</span>
              </div>
            ))}
          </div>
        ))}
        {total > PAGE && (
          <nav className="mv-pager" aria-label={c("pages")}>
            {page > 1 ? <Link href={href({ page: String(page - 1) })}>← {m("newer")}</Link> : <span />}
            <span>{c("pageRange", { from: n((page - 1) * PAGE + 1), to: n(Math.min(total, page * PAGE)), total: n(total) })}</span>
            {page * PAGE < total ? <Link href={href({ page: String(page + 1) })}>{m("older")} →</Link> : <span />}
          </nav>
        )}
      </section>
    </div>
  );
}
