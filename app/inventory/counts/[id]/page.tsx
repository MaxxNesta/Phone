import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth";
import { assertMyBranch } from "@/lib/branch-scope";
import { getCount, countItems, expectedUnits, countState, countLines, scanLog, REASONS, REASON_LABEL, type SummaryRow } from "@/lib/stock-count";
import { CountScreen, ReasonPick, CountButton } from "@/components/stock-count";
import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("inventoryCountsId");
  return { title: t("metaTitle") };
}

/**
 * One count (0261). Open: the counting screen. Sent: what the books said
 * against what was counted, each difference with what happened to it and the
 * document that settles it, and every scan with who and when. Closed: the
 * same, read only.
 */
const when = (d: string | Date | null) => (d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const n0 = (v: number) => Math.round(v).toLocaleString("en-US");
const mm = (v: number) => (Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)}K` : n0(v));
const signed = (v: number) => (v === 0 ? "" : `${v < 0 ? "−" : "+"}${mm(Math.abs(v))}`);

type Ln = { id: string; kind: "MISSING" | "EXTRA" | "SHORT" | "OVER"; serial: string | null; qty: number; cost: number | null; reason: string; item: string | null; model: string | null;
  booked_at: string | null; resolved_document_id: string | null; resolved_no: string | null; handled_at: string | null; handled_by: string | null };

export default async function StockCountPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("inventory.count");
  const t = await getTranslations("inventoryCountsId");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const c = await getCount(user.companyId, id);
  if (!c) notFound();
  await assertMyBranch(c.location_id);
  const manage = can(user, "inventory.manage");
  const seeCost = can(user, "cost.view");

  if (c.status === "OPEN") {
    const [items, expected, state] = await Promise.all([
      countItems(user.companyId, c.location_id, c.item_group_id),
      expectedUnits(user.companyId, c.location_id, c.item_group_id),
      countState(c.id),
    ]);
    return (
      <CountScreen count={{ id: c.id, count_no: c.count_no, location_name: c.location_name, scope: c.scope }}
        items={items.map(({ cost: _c, ...i }) => i)} expected={expected.map((e) => ({ serial: e.serial, item_id: e.item_id }))}
        initial={state} hideSystem={c.blind && !manage} me={user.name} />
    );
  }

  const [lines, log] = await Promise.all([countLines(c.id) as unknown as Promise<Ln[]>, scanLog(c.id) as unknown as Promise<any[]>]);
  const summary = (c.summary ?? []) as SummaryRow[];
  const models = new Map<string, { system: number; counted: number; value: number; kids: SummaryRow[] }>();
  for (const r of summary.filter((x) => x.serial)) {
    const g = models.get(r.model) ?? { system: 0, counted: 0, value: 0, kids: [] };
    g.system += r.system; g.counted += r.counted; g.value += (r.counted - r.system) * r.cost; g.kids.push(r); models.set(r.model, g);
  }
  const qtyRows = summary.filter((x) => !x.serial);
  const tot = summary.reduce((a, r) => ({ system: a.system + r.system, counted: a.counted + r.counted }), { system: 0, counted: 0 });
  const value = lines.reduce((a, l) => a + l.qty * (l.cost ?? 0), 0);
  const people = [...new Set(log.map((s) => s.by as string))];
  const open = c.status === "SENT";
  const settled = (l: Ln) => !!(l.resolved_document_id || l.handled_at);
  const adjust = lines.filter((l) => !settled(l) && (l.reason === "LOST" || l.reason === "FOUND"));
  const damage = lines.filter((l) => !settled(l) && l.reason === "DAMAGED");
  const other = (r: string) => lines.filter((l) => !settled(l) && l.reason === r);
  const notChecked = lines.filter((l) => l.reason === "NOT_CHECKED" && !settled(l));
  const missing = lines.filter((l) => l.kind === "MISSING" || l.kind === "SHORT").reduce((a, l) => a - l.qty, 0);
  const extra = lines.filter((l) => l.kind === "EXTRA" || l.kind === "OVER").reduce((a, l) => a + l.qty, 0);
  const reasonLabel: Record<string, string> = {
    NOT_CHECKED: t("reasonNotChecked"), LOST: t("reasonLost"), DAMAGED: t("reasonDamaged"), SOLD: t("reasonSold"),
    MOVED: t("reasonMoved"), REPAIR: t("reasonRepair"), FOUND: t("reasonFound"), PURCHASE: t("reasonPurchase"),
  };
  const options = (l: Ln) => (l.kind === "EXTRA" ? (l.booked_at ? REASONS.EXTRA_ELSEWHERE : REASONS.EXTRA_HERE) : REASONS[l.kind]);

  return (
    <div className="stc stc-page wide">
      <header className="stc-head">
        <div>
          <Link href="/inventory/counts" className="stc-crumb">{t("crumb")}</Link>
          <h1>{c.count_no} · {c.scope} <em className={`stc-pill ${open ? "warn" : "ok"}`}>{open ? t("toSettle") : t("closed")}</em></h1>
          <p>{t("headLine", { location: c.location_name, started: when(c.started_at), startedBy: c.started_by ?? "—", sent: when(c.sent_at), sentBy: c.sent_by ?? "—" })}
            {c.closed_at && t("closedLine", { when: when(c.closed_at), by: c.closed_by ?? "—" })}{c.blind ? t("countedBlind") : ""}</p>
          {people.length > 0 && <p>{t("countedBy", { people: people.join(", ") })}</p>}
          {c.note && <p className="stc-note">“{c.note}”</p>}
        </div>
        {open && manage && <div className="stc-acts"><CountButton kind="reopen" countId={c.id} label={t("countAgain")} tone="ghost" /><CountButton kind="close" countId={c.id} label={t("closeCount")} /></div>}
      </header>

      <section className="stc-card stc-sum">
        <div><b>{n0(tot.counted)}</b><small>{t("countedInSystem", { n: n0(tot.system) })}</small></div>
        <div className={missing ? "bad" : ""}><b>{n0(missing)}</b><small>{t("missing")}</small></div>
        <div className={extra ? "warn" : ""}><b>{n0(extra)}</b><small>{t("notExpected")}</small></div>
        {seeCost ? <div className={value < 0 ? "bad" : ""}><b>{signed(value) || "0"}</b><small>{t("mmkAtCost")}</small></div>
          : <div><b>{lines.filter(settled).length}/{lines.length}</b><small>{t("settled")}</small></div>}
      </section>

      <div className="stc-two">
        <section className="stc-card stc-col">
          <div className="stc-card-h"><b>{t("systemVsCounted")}</b><small>{t("systemVsCountedSub")}</small></div>
          <div className="stc-tablewrap"><table className="stc-table">
            <thead><tr><th>{t("colProduct")}</th><th className="n"><span className="lg">{t("colInSystem")}</span><span className="sm">{t("colSystem")}</span></th><th className="n">{t("colCounted")}</th><th className="n"><span className="lg">{t("colDifference")}</span><span className="sm">{t("colDiff")}</span></th>{seeCost && <th className="n">MMK</th>}</tr></thead>
            <tbody>
              {summary.length === 0 && <tr><td colSpan={5} className="stc-empty">{t("nothingInScope")}</td></tr>}
              {[...models.entries()].map(([m, g]) => [
                <tr key={m}><td><b>{m}</b></td><td className="n">{g.system}</td><td className="n"><b>{g.counted}</b></td><Diff d={g.counted - g.system} />{seeCost && <td className="n stc-v">{signed(g.value)}</td>}</tr>,
                ...(g.kids.length > 1 || g.kids[0]?.name !== m ? g.kids.filter((k) => k.system !== k.counted).map((k) => (
                  <tr key={m + k.item_id} className="kid"><td><span className="stc-tk">{k.name}</span></td><td className="n">{k.system}</td><td className="n">{k.counted}</td><Diff d={k.counted - k.system} />{seeCost && <td className="n stc-v">{signed((k.counted - k.system) * k.cost)}</td>}</tr>)) : []),
              ])}
              {qtyRows.length > 0 && <tr className="sep"><td colSpan={5}>{t("accessories")}</td></tr>}
              {qtyRows.map((r) => <tr key={r.item_id}><td><b>{r.name}</b></td><td className="n">{n0(r.system)}</td><td className="n"><b>{n0(r.counted)}</b></td><Diff d={r.counted - r.system} />{seeCost && <td className="n stc-v">{signed((r.counted - r.system) * r.cost)}</td>}</tr>)}
            </tbody>
            <tfoot><tr><td>{t("total")}</td><td className="n">{n0(tot.system)}</td><td className="n">{n0(tot.counted)}</td><Diff d={tot.counted - tot.system} />{seeCost && <td className="n stc-v">{signed(value)}</td>}</tr></tfoot>
          </table></div>
        </section>

        <div className="stc-col">
          {lines.length === 0 ? (
            <section className="stc-card stc-done"><span className="stc-done-i">✓</span><h2>{t("allMatch")}</h2><p>{t("allMatchSub")}</p></section>
          ) : (
            <section className="stc-card">
              <div className="stc-card-h"><b>{t("differences")}</b><small>{t("differencesSub")}</small></div>
              {lines.map((l) => (
                <div key={l.id} className={`stc-rv${settled(l) ? " done" : ""}`}>
                  <span><b>{l.item ?? t("unknownPhone")}</b>
                    <small>{l.kind === "MISSING" ? t("notOnShelf") : l.kind === "EXTRA" ? (l.booked_at ? t("bookedAt", { where: l.booked_at }) : t("notInBooks")) : l.kind === "SHORT" ? t("short", { n: n0(-l.qty) }) : t("over", { n: n0(l.qty) })}
                      {seeCost && l.cost ? ` · ${signed(l.qty * l.cost)} MMK` : ""}</small>
                    {l.serial && <code>{l.serial}</code>}</span>
                  {settled(l)
                    ? <em className="stc-pill ok">{l.resolved_no ? <Link href={`/documents/${l.resolved_document_id}`}>{t("settledNo", { no: l.resolved_no })}</Link> : t("handledBy", { by: l.handled_by ?? "" })}</em>
                    : open ? <ReasonPick countId={c.id} lineId={l.id} value={l.reason} options={options(l)} labels={reasonLabel} />
                    : <em className="stc-pill">{reasonLabel[l.reason] ?? REASON_LABEL[l.reason]}</em>}
                </div>))}
            </section>)}

          {open && lines.length > 0 && (
            <section className="stc-card">
              <div className="stc-card-h"><b>{t("settle")}</b><small>{manage ? t("settleSub") : t("managerSettles")}</small></div>
              <Settle show={adjust.length > 0} title={t("countAdjustment")} sub={t("countAdjustmentSub", { n: adjust.length })}
                href={manage ? `/inventory/adjustments/new?count=${c.id}&kind=count` : null} label={t("makeAdjustment")} />
              <Settle show={damage.length > 0} title={t("writeOff")} sub={t("writeOffSub", { n: damage.length })}
                href={manage ? `/inventory/adjustments/new?count=${c.id}&kind=damage` : null} label={t("makeWriteOff")} />
              {([["SOLD", t("soldTitle"), t("soldSub"), "/sales/new"],
                 ["MOVED", t("movedTitle"), t("movedSub"), "/inventory/transfer"],
                 ["REPAIR", t("repairTitle"), t("repairSub"), "/inventory/transfer"],
                 ["PURCHASE", t("purchaseTitle"), t("purchaseSub"), "/purchases/receive/new"]] as const).map(([r, title, sub, href]) => {
                const ls = other(r);
                if (!ls.length) return null;
                return (
                  <div key={r} className="stc-settle">
                    <span><b>{title}</b><small>{sub}</small><code>{ls.map((l) => l.serial ?? l.item).join(", ")}</code></span>
                    {manage && <span className="stc-settle-b"><Link href={href} className="stc-btn ghost">{t("open")}</Link><CountButton kind="handled" countId={c.id} lineIds={ls.map((l) => l.id)} label={t("markHandled")} /></span>}
                  </div>);
              })}
              {notChecked.length > 0 && <p className="stc-fine">{t("notCheckedYet", { n: notChecked.length })}</p>}
            </section>)}

          <details className="stc-card stc-log">
            <summary><b>{t("scanLog")}</b><small>{t("scanLogSub", { n: log.length })}</small></summary>
            {log.map((s, i) => (
              <div key={i} className="stc-logrow">
                <time>{new Date(s.scanned_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
                <span><b>{s.item ?? s.value}</b><small>{s.by} · {s.kind === "FOUND" ? t("scanFound") : s.kind === "QTY" ? `${s.qty > 0 ? "+" : ""}${s.qty}` : s.kind === "ELSEWHERE" ? t("scanElsewhere") : t("scanNotInBooks")}</small></span>
                {s.kind !== "QTY" && <code>{s.value}</code>}
              </div>))}
          </details>
        </div>
      </div>
    </div>
  );
}

function Diff({ d }: { d: number }) {
  return <td className={`n stc-d ${d < 0 ? "bad" : d > 0 ? "warn" : "ok"}`}>{d === 0 ? "0" : d > 0 ? `+${n0(d)}` : `−${n0(-d)}`}</td>;
}

function Settle({ show, title, sub, href, label }: { show: boolean; title: string; sub: string; href: string | null; label: string }) {
  if (!show) return null;
  return (
    <div className="stc-settle">
      <span><b>{title}</b><small>{sub}</small></span>
      {href && <Link href={href} className="stc-btn">{label}</Link>}
    </div>
  );
}
