import { Fragment } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Check, ChevronRight, TriangleAlert } from "lucide-react";
import { money, shortDate } from "@/lib/db";
import { todayLocal } from "@/lib/format";
import { getShippedNotInvoiced, UNASSIGNED_BRANCH } from "@/lib/queries";
import { realGap, type Reason } from "@/lib/stock-reasons";
import { BranchFilter } from "@/components/branch-filter";
import { OpenLinesRow } from "@/components/open-lines-row";
import { PrintButton } from "@/components/print-button";
import { StockWent, type WentPart, type WentTask } from "@/components/stock-went";
import { getInventoryCogsData, type Params } from "./data";

const r2 = (v: number) => Math.round(v * 100) / 100;
const TABS = [["", "overview"], ["statement", "statement"], ["checks", "checks"]] as const;

export default async function InventoryCogs({ searchParams }: { searchParams: Promise<Params & { view?: string }> }) {
  const [sp, t, dates, period] = [await searchParams, await getTranslations("stockWent"), await getTranslations("dates.preset"), await getTranslations("salesReports")];
  const common = await getTranslations("common"), shell = await getTranslations("shell"), printLabel = await getTranslations("pos");
  // Everyday words for why stock moved (lib/stock-reasons has the rule); a reason without any keeps its own label.
  const nameOf = (r: Reason) => (t.has(`reason.${r.key}`) ? t(`reason.${r.key}`, { n: r.entries }) : r.label);
  const noteOf = (r: Reason) => { const k = `note.${r.key.replace(/^(void|journal)-.*/, "$1")}`; return t.has(k) ? t(k) : r.detail; };
  const d = await getInventoryCogsData(sp);
  if (!d || d.missing) return <div className="empty">{t("noAccount")}</div>;
  const { range, branches, branchId } = d;
  const view = TABS.some(([v]) => v === sp.view) ? sp.view! : "";
  const href = (over: Record<string, string>) => {
    const q = new URLSearchParams(Object.entries({ view, from: sp.from ?? "", to: sp.to ?? "", branch: branchId ?? "", ...over }).filter(([, v]) => v));
    return `/finance/inventory-cogs${q.size ? `?${q}` : ""}`;
  };
  const scope = { from: range.from, to: range.to, ...(branchId ? { branch: branchId } : {}) };
  const moves = `/inventory/movements?${new URLSearchParams(scope)}`;

  const left = d.releases.filter((r) => !r.isCogs);
  const had = r2(d.opening + d.addedTotal), waiting = r2(d.heldIn - d.heldOut);
  const gap = r2(realGap(d.cogsGl - (d.soldCost - d.cogsCredits - waiting), d.pieces));

  /* The periods people ask for, then any two dates. */
  const today = todayLocal(), yr = Number(today.slice(0, 4)), mo = Number(today.slice(5, 7));
  const iso = (y: number, m: number, day: number) => new Date(Date.UTC(y, m - 1, day)).toISOString().slice(0, 10);
  const spans = [["month", iso(yr, mo, 1), today], ["lastmonth", iso(yr, mo - 1, 1), iso(yr, mo, 0)],
    ["year", iso(yr, 1, 1), today], ["lastyear", iso(yr - 1, 1, 1), iso(yr - 1, 12, 31)]] as const;
  const span = spans.find(([, a, b]) => a === range.from && b === range.to);
  const when = span ? dates(span[0]) : `${shortDate(range.from)} – ${shortDate(range.to)}`;

  /* Two sides of one fact each: what the stock records say and what the accounts say. The shelf is
     always today's, so it is held against the account as it stands now, whatever period is shown. */
  const journalNet = r2(d.journals.reduce((t, j) => t + j.net, 0)), shelfGap = r2(realGap(d.fifoValue - d.closingNow, d.pieces));
  const same = t("same"), ledger = { href: "/finance/general-ledger", link: t("openLedger") };
  const checks = [
    { name: t("shelf"), a: d.fifoValue, b: d.closingNow, gap: shelfGap, sides: [t("shelfA"), t("shelfB")], known: false,
      why: shelfGap ? d.journals.slice(0, 8).map((j) => ({ label: t("typed", { no: j.doc_no, date: shortDate(j.date) }), value: -j.net, href: `/documents/${j.id}` })) : [],
      note: `${!shelfGap ? same : !realGap(shelfGap + journalNet, d.pieces) ? t("typedNote") : t("shelfNote")}${d.negativeQty ? ` ${t("early", { amount: money(d.negativeValue), n: d.negativeQty })}` : ""}`, ...ledger },
    { name: t("went"), a: d.shippedCost, b: d.heldIn, gap: d.shippedGap, sides: [t("wentA"), t("addedTo", { code: d.heldCode })],
      known: d.shippedUnexplained === 0, why: d.shippedGap ? [[t("voidedDlv"), d.voidedDeliveries] as const, [t("freeDlv"), d.freeOnDeliveries] as const].filter(([, v]) => v).map(([label, value]) => ({ label, value, href: undefined })) : [],
      note: d.shippedGap === 0 ? same : d.shippedUnexplained === 0 ? t("wentNote", { code: d.heldCode }) : t("wentPart"), ...ledger },
    { name: t("billed"), a: d.calculatedCogs, b: d.postedCogs, gap: d.cogsGap, sides: [t("billedA"), t("addedTo", { code: d.cogsCode })], known: false, why: [],
      note: d.cogsGap ? t("lookLedger") : same, ...ledger },
    { name: t("wait"), a: d.heldUnclaimed, b: d.heldClosing, gap: d.heldGap, sides: [t("waitA"), t("balanceOf", { code: d.heldCode })], known: false, why: [],
      note: d.heldGap ? t("lookList") : same, href: "/finance/shipped-not-invoiced", link: t("seeDeliveries") },
    { name: t("cos"), a: r2(d.cogsGl - gap), b: d.cogsGl, gap: gap ? -gap : 0, sides: [t("fromMoves"), t("account", { code: d.cogsCode })], known: false, why: [],
      note: gap ? t("lookLedger") : same, ...ledger },
    // Opening, plus in, less closing is always what left; said only if it ever is not.
    ...(!realGap(d.formula - d.releasedTotal, d.pieces) ? [] : [{ name: t("left"), a: d.releasedTotal, b: d.formula, gap: r2(d.releasedTotal - d.formula), sides: [t("fromMoves"), t("shelfB")], known: false, why: [], note: t("lookLedger"), ...ledger }]),
  ];
  const bad = checks.filter((c) => c.gap !== 0 && !c.known), explained = checks.filter((c) => c.gap !== 0 && c.known);

  const head = (
    <header className="mv-head">
      <div className="mv-title"><h1><small className="wf-co">{d.company.name}</small>{t("title")}</h1>
        <nav className="mv-chips noprint" aria-label={t("views")}>{TABS.map(([v, label]) => (
          <Link key={v} href={href({ view: v })} className={view === v ? "on" : ""} aria-current={view === v ? "page" : undefined}>{t(label)}</Link>))}</nav></div>
      <div className="mv-headr noprint">
        <BranchFilter branches={d.unassignedLines.lines > 0 && branches.length > 1 ? [...branches, { id: UNASSIGNED_BRANCH, name: t("noBranch", { n: d.unassignedLines.lines }) }] : branches} value={branchId} allLabel={shell("allBranches")} className="mv-branch" />
        <details className="mv-when" key={`${range.from}${range.to}`}>
          <summary><small>{period("when")}</small>{when}</summary>
          <div className="mv-whenpop">
            {spans.map(([label, a, b]) => <Link key={label} href={href({ from: a, to: b })} className={span?.[0] === label ? "on" : ""}>{dates(label)}</Link>)}
            <form method="get" className="mv-range">
              {view && <input type="hidden" name="view" value={view} />}{branchId && <input type="hidden" name="branch" value={branchId} />}
              <label><span>{common("from")}</span><input type="date" name="from" defaultValue={range.from} /></label>
              <label><span>{common("to")}</span><input type="date" name="to" defaultValue={range.to} /></label>
              <button type="submit" className="btn">{period("show")}</button>
            </form>
          </div>
        </details>
      </div>
    </header>
  );

  if (view === "statement") {
    let run = 0;
    const bar = (v: number, less = false): [number, number] => { const a = less ? run - v : run; run = less ? a : run + v; return [Math.min(a, a + v), Math.abs(v)]; };
    type Row = { name: string; v: number; at: [number, number]; tone: string; less?: boolean; add?: boolean; sum?: boolean };
    const less = (name: string, v: number, tone: string): Row => ({ name, v, at: bar(v, true), tone, less: true });
    const sum = (name: string, v: number, tone: string): Row => ({ name, v, at: [0, Math.max(0, v)], tone, sum: true });
    const rows: Row[] = [
      { name: t("opening"), v: d.opening, at: bar(d.opening), tone: "in" },
      ...d.additions.map((r) => ({ name: nameOf(r), v: r.value, at: bar(r.value), tone: "in", add: true })),
      less(t("closing"), d.closing, "stock"), sum(t("left"), d.releasedTotal, "sum"),
      ...left.map((r) => less(nameOf(r), r.value, r.key === "giveaway" ? "free" : r.attention ? "alert" : "other")), sum(t("soldCost"), d.soldCost, "sum"),
      ...(d.cogsCredits ? [less(t("returns"), d.cogsCredits, "other")] : []),
      ...(waiting ? [less(waiting > 0 ? t("wait") : t("before"), waiting, "wait")] : []),
      ...(gap ? [{ name: t("notExplained"), v: gap, at: bar(gap), tone: "alert", add: true }] : []),
      sum(t("cosAccount", { code: d.cogsCode }), d.cogsGl, "cost"),
    ];
    return (
      <div className="mv wf-page">{head}
        <section className="pl-main bal2">
          <div className="pl-head"><div><h2>{t("how")}</h2><p>{t("scope", { branch: branchId ? d.branchName : shell("allBranches"), from: shortDate(range.from), to: shortDate(range.to) })}</p></div><span className="noprint"><PrintButton className="btn ghost" label={printLabel("print")} /></span></div>
          <div className="tablewrap"><table className="pl-table wf-t">
            <thead className="sr-only"><tr><th>{t("line")}</th><th>{t("size")}</th><th>{t("amount")}</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.name} className={r.sum ? r.tone === "cost" ? "sum end" : "sum" : r.add || r.less ? "in" : undefined}>
                <td className="wrap">{(r.add || r.less) && <small>{r.add ? t("add") : t("less")} </small>}{r.name}</td>
                <td className="wf-bar" aria-hidden="true"><i data-tone={r.tone} style={{ marginLeft: `${had ? (r.at[0] / had) * 100 : 0}%`, width: `${had ? (r.at[1] / had) * 100 : 0}%` }} hidden={!r.at[1]} /></td>
                <td className="r">{(r.less ? r.v > 0 : r.v < 0) ? `(${money(Math.abs(r.v))})` : money(Math.abs(r.v))}</td>
              </tr>))}</tbody>
          </table></div>
          {d.otherCost !== 0 && <p className="wf-small">{t("alsoAdds", { amount: money(d.otherCost) })}</p>}
          {!!d.carriage?.net && <p className="wf-small">{t("freight", { amount: money(d.carriage.net), code: d.carriage.code })}</p>}
        </section>
      </div>
    );
  }

  if (view === "checks") return (
    <div className="mv wf-page">{head}
      <section className="pl-main bal2">
        <div className="pl-head"><div><h2 className={bad.length ? "wf-bad" : undefined}>{bad.length ? t("someAgree", { n: checks.length - bad.length, all: checks.length }) : t("allAgree", { n: checks.length })}</h2>
          <p>{bad.length ? t("fixRed") : explained.length ? t("oneExplained", { amount: money(explained[0].gap) }) : t("sameAll")}</p></div></div>
        <div className="tablewrap"><table className="pl-table wf-checks">
          <thead><tr><th /><th>{t("what")}</th><th className="r wf-w">{t("records")}</th><th className="r wf-w">{t("ledger")}</th><th className="r">{t("difference")}</th></tr></thead>
          <tbody>{checks.map((c) => {
            const ok = c.gap === 0 || c.known;
            const red = ok ? "" : " wf-bad";
            const line = (label: React.ReactNode, v?: number, why?: boolean) => <tr className={why ? "bal-c why" : "bal-c"}><td /><td className={`wrap${why ? red : ""}`}>{label}</td><td className="wf-w" /><td className="wf-w" /><td className={`r${why ? red : ""}`}>{v === undefined ? "" : money(v)}</td></tr>;
            return (
              <OpenLinesRow key={c.name} what={c.name} lines={<>
                {line(c.sides[0], c.a)}{line(c.sides[1], c.b)}
                {c.why.map((w) => <Fragment key={w.label}>{line(w.href ? <Link href={w.href}>{w.label}</Link> : w.label, w.value, true)}</Fragment>)}
                {line(<>{c.note} <Link href={c.href}>{c.link}</Link></>)}
              </>}>
                <td className="wrap"><span className="wf-ck"><i className={ok ? "ok" : "no"}>{ok ? <Check size={13} strokeWidth={3} aria-hidden="true" /> : <TriangleAlert size={13} aria-hidden="true" />}</i>
                  <span><b>{c.name}</b><small className={ok ? undefined : "wf-bad"}>{c.gap === 0 ? t("agrees") : c.known ? t("explained") : t("not")}</small></span></span></td>
                <td className="r wf-w">{money(c.a)}</td><td className="r wf-w">{money(c.b)}</td><td className={`r${ok ? "" : " wf-bad"}`}>{money(c.gap)}</td>
              </OpenLinesRow>
            );
          })}</tbody>
        </table></div>
      </section>
    </div>
  );

  /* Overview. The bands add up to everything there was, so sales are drawn before returns;
     the panel takes them off to reach the account's figure. */
  const unbilled = d.heldClosing && branchId !== UNASSIGNED_BRANCH ? (await getShippedNotInvoiced(d.company.id, branchId)).rows.filter((r) => r.postingDate <= range.to) : [];
  const wait = Math.max(0, waiting), cost = r2(d.soldCost - wait), plain = cost === d.cogsGl;
  const all: WentPart[] = [
    { key: "stock", label: t("still"), value: d.closing, tone: "stock" as const, rows: d.places.map((p) => ({ label: p.name, value: p.closing })),
      note: t("stockNote", { date: shortDate(range.to) }), link: { href: "/items/stock", label: t("openStock") } },
    { key: "cost", label: plain ? t("cos") : t("sold"), sub: plain ? undefined : `${t("cos")} ${money(d.cogsGl)}`, value: cost, tone: "cost" as const,
      rows: [{ label: t("onInvoices"), value: r2(d.cogsGl + d.cogsCredits - d.freeWithSales - gap) }, ...(d.freeWithSales ? [{ label: t("freeSale"), value: d.freeWithSales }] : []),
        ...(d.cogsCredits ? [{ label: t("returns"), value: -d.cogsCredits }] : []), ...(plain ? [] : [{ label: t("cos"), value: d.cogsGl }])],
      note: `${t("cosNote", { code: d.cogsCode })}${d.otherCost ? ` ${t("alsoAdds", { amount: money(d.otherCost) })}` : ""}`, link: { href: ledger.href, label: ledger.link } },
    ...(wait ? [{ key: "wait", label: t("wait"), value: wait, tone: "wait" as const, attention: true,
      rows: unbilled.slice(0, 6).map((u) => ({ label: `${u.docNo}${u.partnerName ? ` · ${u.partnerName}` : ""}`, value: u.value, href: `/documents/${u.deliveryId}` })),
      note: t("waitNote"), link: { href: "/finance/shipped-not-invoiced", label: t("allDeliveries") } }] : []),
    ...left.map((r): WentPart => ({ key: r.key, label: nameOf(r), value: r.value, tone: r.key === "giveaway" ? "free" : r.attention ? "alert" : "other", attention: r.attention,
      rows: r.key === "giveaway" ? d.givenTo.map((g) => ({ label: g.name, value: g.value }))
        : r.key === "writeoff" ? d.writeOffs.slice(0, 6).map((w) => ({ label: `${w.doc_no} · ${shortDate(w.date)}`, value: w.out, href: `/documents/${w.id}` })) : [],
      note: noteOf(r), link: { href: moves, label: t("moves") } })),
  ].filter((p) => p.value > 0);
  // Hairlines nobody can point at, and more ways than the picture has room for, are named under it.
  const parts = all.filter((p, i) => p.value >= had / 10000 && i < 7), tiny = all.filter((p) => !parts.includes(p));
  const tasks: WentTask[] = [
    ...(unbilled.length ? [{ key: "wait", title: t("waitTitle", { amount: money(d.heldClosing) }),
      note: unbilled.length === 1 ? t("waitOne", { name: unbilled[0].partnerName ?? t("theCustomer") }) : t("waitMany", { n: unbilled.length }),
      action: unbilled.length === 1 ? { href: `/sales/new?delivery_id=${unbilled[0].deliveryId}`, label: t("makeOne") } : { href: "/finance/shipped-not-invoiced", label: t("makeMany") } }] : []),
    ...left.filter((r) => r.attention).map((r) => ({ key: r.key, title: t("taskTitle", { amount: money(r.value), what: nameOf(r) }),
      note: r.key === "writeoff" ? t("writeoffTask", { n: r.entries }) : noteOf(r) })),
  ];

  return (
    <div className="mv wf-page">{head}
      {had <= 0 ? <div className="empty">{t("noStock")}</div> : (
        <StockWent total={had} parts={parts} tasks={tasks}
          sources={[...d.additions.map((r) => ({ label: r.key === "received" ? t("received") : nameOf(r), value: r.value })), { label: t("opening"), value: d.opening }].sort((a, b) => b.value - a.value)}
          small={tiny.length ? t("tiny", { list: tiny.map((p) => `${p.label} ${money(p.value)}`).join(", ") }) : undefined}>
          <Link href={href({ view: "checks" })} className="pl-main wf-books"><span><b className={bad.length ? "wf-bad" : undefined}>{bad.length ? t("booksNot") : t("booksAgree")}</b><small>{t("fine", { n: checks.length - bad.length, all: checks.length })}</small></span>
            <span className="wf-ticks" aria-hidden="true">{checks.map((c) => <i key={c.name} className={bad.includes(c) ? "no" : undefined} />)}</span><ChevronRight size={16} aria-hidden="true" /></Link>
        </StockWent>
      )}
    </div>
  );
}
