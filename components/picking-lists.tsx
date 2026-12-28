"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { Printer, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { dateTime, money, shortDate } from "@/lib/format";
import { cancelPickList, printPickList } from "@/lib/pick-actions";
import type { PickBoard, PickInvoice } from "@/lib/pick-list";
import { packSize, pickRows, type PaperLang, type PickItem } from "@/lib/pick-rows";
import { DeleteButton } from "./confirm-delete";

type View = "all" | "customer" | "invoice";
type Words = Record<"title" | "code" | "name" | "size" | "qty" | "unit" | "taken" | "invoices", string>;
const PAGE = "/sales/deliver/picking";
const n = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** What waits to be picked, or one printed list; the paper beside it is what comes out of the printer. */
export function PickingLists({ board, company, words, first, canPrint: mayPost, mine, printNow }: {
  board: PickBoard; company: string; words: Record<PaperLang, Words>; first: PaperLang; canPrint: boolean; printNow: boolean;
  /** The locations this person may post at; null = all. */
  mine: string[] | null;
}) {
  const t = useTranslations("pickLists");
  const router = useRouter();
  const { toPick, lists, shown, warehouses } = board;
  const [view, setView] = useState<View>("all");
  const [lang, setLang] = useState<PaperLang>(first);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [find, setFind] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const places = [...new Set(toPick.map((d) => d.warehouseId))];
  const [place, setPlace] = useState("");
  const at = places.includes(place) ? place : places[0];
  const canPrint = mayPost && (!mine || mine.includes(shown?.warehouseId ?? at));

  useEffect(() => {
    if (!printNow || !shown) return;
    const id = window.setTimeout(() => { window.print(); router.replace(`${PAGE}?list=${shown.id}`, { scroll: false }); }, 400);
    return () => window.clearTimeout(id);
  }, [printNow, shown, router]);

  const here = toPick.filter((d) => d.warehouseId === at);
  const q = find.trim().toLowerCase();
  const listed = here.filter((d) => !q || `${d.customer} ${d.no}`.toLowerCase().includes(q));
  const picked = here.filter((d) => chosen.has(d.id));
  const allOn = listed.length > 0 && listed.every((d) => chosen.has(d.id));
  const flip = (ids: string[], on: boolean) => setChosen((was) => { const s = new Set(was); for (const id of ids) if (on) s.add(id); else s.delete(id); return s; });
  const live = lists.filter((l) => l.id === shown?.id || (!l.cancelled && l.sent < l.invoices));
  const past = lists.filter((l) => !live.includes(l));
  const onPaper = shown ? shown.of.filter((d) => d.state !== "VOIDED") : picked;
  const voided = shown?.cancelled ? [] : shown?.of.filter((d) => d.state === "VOIDED") ?? [];

  const print = () => start(async () => {
    setError(null);
    const r = await printPickList(picked.map((d) => d.id)).catch((e) => ({ error: String(e?.message ?? e) }));
    if ("error" in r) { setError(r.error); router.refresh(); return; }
    setChosen(new Set());
    router.push(`${PAGE}?list=${r.id}&print=1`, { scroll: false });
  });

  return (
    <>
      <nav className="pk-tabs noprint" aria-label={t("title")}>
        <div className="bal2-chips">
          <Link href={PAGE} className={shown ? "" : "on"} aria-current={shown ? undefined : "page"}>{t("toPick", { n: toPick.length })}</Link>
          {live.map((l) => (
            <Link key={l.id} href={`${PAGE}?list=${l.id}`} className={shown?.id === l.id ? "on" : ""} aria-current={shown?.id === l.id ? "page" : undefined}>
              {l.no}{l.date !== board.today && `, ${shortDate(l.date)}`}{!l.cancelled && <small>{t("sentOf", { sent: l.sent, n: l.invoices })}</small>}
            </Link>
          ))}
        </div>
        {past.length > 0 && (
          <select className="pk-past" aria-label={t("earlier")} value="" onChange={(e) => router.push(`${PAGE}?list=${e.target.value}`)}>
            <option value="" disabled>{t("earlier")}</option>
            {past.map((l) => <option key={l.id} value={l.id}>{l.no}, {shortDate(l.date)}</option>)}
          </select>
        )}
      </nav>

      <div className="pk">
        <section className="dv-card pk-left noprint">
          {shown ? (
            <>
              <div className="pk-head">
                <div>
                  <h2>{shown.no}</h2>
                  <p>{shown.by ? t("printedBy", { when: dateTime(shown.at), who: shown.by }) : t("printedAt", { when: dateTime(shown.at) })}</p>
                </div>
                {!shown.cancelled && shown.sent < shown.invoices && canPrint && (
                  <DeleteButton action={cancelPickList} className="dv-soft" label={t("cancel")} pendingLabel={t("cancelling")} confirmLabel={t("cancel")}
                    confirmClassName="" title={t("cancelTitle", { no: shown.no })} detail={t("cancelDetail")} failTitle={t("cancelFail")}>
                    <input type="hidden" name="id" value={shown.id} />
                  </DeleteButton>
                )}
              </div>
              {shown.cancelled && <div className="alert info">{t("cancelled")}</div>}
              {voided.length > 0 && <div className="alert">{t("voided", { nos: voided.map((d) => d.no).join(", ") })}</div>}
              <ul className="pk-rows">
                {shown.of.map((d) => (
                  <li key={d.id} className="pk-row" data-state={d.state}>
                    <span className="pk-who"><strong>{d.customer}</strong><Link href={`/documents/${d.id}`}>{d.no}</Link></span>
                    <span className="pk-terms">{t(`state.${d.state}`)}</span>
                    <span className="pk-amt">{money(d.amount)}</span>
                  </li>
                ))}
              </ul>
              {!shown.cancelled && shown.sent < shown.invoices && <Link href="/sales/deliver/parcels?tab=waiting" className="dv-soft pk-go">{t("goSend")}</Link>}
            </>
          ) : (
            <>
              <div className="pk-head">
                <div>
                  <h2 aria-live="polite">{t("chosen", { n: picked.length })}</h2>
                  <p>{money(picked.reduce((s, d) => s + d.amount, 0))}</p>
                </div>
                {listed.length > 0 && <button type="button" className="dv-soft" onClick={() => flip(listed.map((d) => d.id), !allOn)}>{allOn ? t("clearAll") : t("chooseAll")}</button>}
              </div>
              {here.length > 0 && (
                <div className="pk-find">
                  <span><Search size={15} aria-hidden="true" /><input type="search" placeholder={t("find")} aria-label={t("find")} value={find} onChange={(e) => setFind(e.target.value)} /></span>
                  {places.length > 1 && (
                    <select aria-label={t("warehouse")} value={at} onChange={(e) => { setPlace(e.target.value); setChosen(new Set()); }}>
                      {places.map((id) => <option key={id} value={id}>{warehouses[id]}</option>)}
                    </select>
                  )}
                </div>
              )}
              {listed.length === 0 && <p className="dv-empty pk-none">{here.length ? t("noMatch") : t("none")}</p>}
              <ul className="pk-rows">
                {listed.map((d) => (
                  <li key={d.id}>
                    <label className={`pk-row${chosen.has(d.id) ? " on" : ""}`}>
                      <input type="checkbox" checked={chosen.has(d.id)} onChange={(e) => flip([d.id], e.target.checked)} />
                      <span className="pk-who"><strong>{d.customer}</strong><small>{d.no}</small></span>
                      <span className="pk-terms">{t(`terms.${d.terms}`)}</span>
                      <span className="pk-amt">{money(d.amount)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="pk-right">
          <div className="pk-bar noprint">
            <div className="segmented" role="group" aria-label={t("view")}>
              {(["all", "customer", "invoice"] as const).map((v) => <button key={v} type="button" className={`seg${view === v ? " on" : ""}`} aria-pressed={view === v} onClick={() => setView(v)}>{t(v)}</button>)}
            </div>
            <div className="segmented" role="group" aria-label={t("paperLang")}>
              {(["en", "my"] as const).map((l) => <button key={l} type="button" lang={l} className={`seg${lang === l ? " on" : ""}`} aria-pressed={lang === l} onClick={() => setLang(l)}>{l === "en" ? "English" : "မြန်မာ"}</button>)}
            </div>
            {shown
              ? !shown.cancelled && onPaper.length > 0 && <button type="button" className="dv-send" onClick={() => window.print()}><Printer size={15} aria-hidden="true" />{t("printAgain")}</button>
              : canPrint && <button type="button" className="dv-send" disabled={!picked.length || pending} onClick={print}><Printer size={15} aria-hidden="true" />{pending ? t("printing") : t("print")}</button>}
          </div>
          {error && <div className="alert noprint" role="alert">{error}</div>}
          <Paper invoices={onPaper} items={board.items} view={view} lang={lang} words={words[lang]} hint={shown ? "" : t("hint")}
            no={shown?.no ?? board.next} date={shown?.date ?? board.today} place={[company, warehouses[shown?.warehouseId ?? at ?? ""]].filter(Boolean).join(", ")} />
          {!shown && picked.length > 0 && <p className="pk-note noprint">{t("fixed")}</p>}
        </section>
      </div>
    </>
  );
}

function Paper({ invoices, items, view, lang, words, hint, no, date, place }: {
  invoices: PickInvoice[]; items: Record<string, PickItem>; view: View; lang: PaperLang; words: Words; hint: string; no: string; date: string; place: string;
}) {
  const parts = useMemo(() => {
    const by = new Map<string, { title: string; sub: string; of: PickInvoice[] }>();
    for (const d of invoices) {
      const key = view === "all" ? "" : view === "customer" ? d.customerId : d.id;
      const p = by.get(key) ?? { title: view === "all" ? "" : d.customer, sub: "", of: [] };
      p.of.push(d); p.sub = view === "all" ? "" : p.of.map((x) => x.no).join(", "); by.set(key, p);
    }
    return [...by.values()].map((p) => ({ ...p, rows: pickRows(p.of.flatMap((d) => d.lines), items) }));
  }, [invoices, items, view]);
  return (
    <article className="pk-paper" lang={lang}>
      <header>
        <div><h2>{words.title}</h2><p>{place}</p></div>
        <div><strong>{no}</strong><p>{date.split("-").reverse().join("-")}</p></div>
      </header>
      {invoices.length === 0 ? <p className="pk-hint">{hint}</p> : parts.map((p, i) => (
        <section key={i}>
          {p.title && <h3>{p.title}<small>{p.sub}</small></h3>}
          <table>
            <thead><tr><th aria-label={words.taken} /><th>{words.code}</th><th>{words.name}</th><th>{words.size}</th><th className="r">{words.qty}</th><th>{words.unit}</th><th>{words.taken}</th></tr></thead>
            <tbody>
              {p.rows.map((r) => (
                <tr key={r.item.id} className={r.first ? "pk-cat" : undefined}>
                  <td><i /></td>
                  <td>{r.item.code}</td>
                  <td>{r.item[lang]}{r.units.filter((u) => u.whole.length).map((u) => (
                    <small key={u.unit.code}>{n(u.n)} {u.unit[lang]} = {u.whole.map((w) => `${n(w.n)} ${w.unit[lang]}`).join(" + ")}</small>))}</td>
                  <td>{packSize(r.item.packs)}</td>
                  <td className="r">{r.units.map((u) => <b key={u.unit.code}>{n(u.n)}</b>)}</td>
                  <td>{r.units.map((u) => <span key={u.unit.code}>{u.unit[lang]}</span>)}</td>
                  <td>{r.units.map((u) => <u key={u.unit.code} />)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {invoices.length > 0 && <footer>{words.invoices}: {invoices.map((d) => d.no).join(", ")}</footer>}
    </article>
  );
}
