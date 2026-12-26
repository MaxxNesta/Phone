"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { ArrowRight, Minus, Package, PackageX, Plus, Truck, X } from "lucide-react";
import { unitParts } from "@/lib/pack-split";
import type { Pack } from "./unit-toggle";

/** What arrived bad on one line: how many pieces, or which serials. */
export type Bad = { qty: number; serials: string[]; reason: string; outcome: "REPLACE" | "CREDIT" };

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
/** "2 BOX · 4 PKT" */
export const partsText = (pieces: number, packs: Pack[], base: string, from?: number) =>
  unitParts(pieces, packs, from).map((p) => `${fmt(p.qty)} ${p.pack?.code ?? base}`).join(" · ") || `0 ${base}`;
/** The factor of a line's unit; 1 for the item's own. */
export const factorOf = (packs: Pack[], uomId?: string | null) => packs.find((p) => p.uomId === uomId)?.factor ?? 1;

const TILES = 24;

/**
 * Some arrived bad (0224, docs/06 D-P7), in the look of Open / pack: how many,
 * in any mix of units, what is wrong, and what happens to them. Either all are
 * accepted and the bad ones wait in quarantine to go back, or the supplier
 * takes them back now and only the good ones are on the paper.
 */
export function BadGoods({ name, arrived, unit, packs, base, serials, value, billed, onSave, onTakenBack, onClose }: {
  name: string;
  /** Pieces on the line, and the pack it is counted in (1 for pieces). */
  arrived: number; unit: number;
  packs: Pack[]; base: string;
  /** The IMEIs or serials typed on the line, for an item that has them. */
  serials: string[] | null;
  value?: Bad | null;
  /** On a purchase bill: the words speak of the bill too. */
  billed?: boolean;
  /** Accept all, send the bad ones back later. Null: nothing was bad after all. */
  onSave: (bad: Bad | null) => void;
  /** The supplier takes the bad ones back now. */
  onTakenBack: (bad: Bad) => void;
  onClose: () => void;
}) {
  const t = useTranslations("badGoods");
  const box = useRef<HTMLDivElement>(null);
  const units = [...packs.filter((p) => p.factor > 1 && p.factor <= unit).sort((a, b) => b.factor - a.factor),
    { uomId: "", code: base, factor: 1 } as Pack];
  const [counts, setCounts] = useState<Record<string, string>>(() => value && !serials
    ? Object.fromEntries(unitParts(Number(value.qty) || 0, packs, unit).map((p) => [p.pack?.uomId ?? "", String(p.qty)])) : {});
  const [picked, setPicked] = useState<string[]>(() => (value?.serials ?? []).filter((s) => serials?.includes(s)));
  const [reason, setReason] = useState(value?.reason ?? "");
  const [way, setWay] = useState<"KEEP" | "BACK">("KEEP");
  const [outcome, setOutcome] = useState<"REPLACE" | "CREDIT">(value?.outcome ?? "CREDIT");
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => back?.focus();
  }, []);

  const n = (id: string) => Number(counts[id]) || 0;
  const bad = serials ? picked.length : Math.round(units.reduce((s, u) => s + Math.max(0, n(u.uomId)) * u.factor, 0) * 10000) / 10000;
  const good = Math.round((arrived - bad) * 10000) / 10000;
  const enough = bad > 0 && good >= 0;
  const ready = enough && !!reason.trim();
  const say = (pieces: number) => partsText(pieces, packs, base, unit);
  const step = (u: Pack, d: number) => setCounts((c) => ({ ...c, [u.uomId]: String(Math.max(0, n(u.uomId) + d)) }));
  const done = () => {
    if (!ready) return;
    const out: Bad = { qty: bad, serials: picked, reason: reason.trim(), outcome };
    if (way === "BACK") onTakenBack(out); else onSave(out);
    onClose();
  };
  const tiles = (pieces: number) => {
    const all = unitParts(pieces, packs, unit).flatMap((p) => Array.from({ length: Math.min(TILES + 1, Math.ceil(p.qty)) }, () => !!p.pack));
    return <div className="uc-tiles" aria-hidden="true">{all.slice(0, TILES).map((big, i) => <i key={i} className={big ? "big" : ""} />)}{all.length > TILES && <em>+</em>}</div>;
  };

  return createPortal(
    <div className="le-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="le bg" role="dialog" aria-modal="true" aria-labelledby="bg-title" tabIndex={-1} ref={box}
        onKeyDown={(e) => {
          // Opened from inside a form: its keys stay here.
          e.stopPropagation();
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); done(); }
        }}>
        <header className="le-head">
          <div><span className="le-eyebrow">{t("title")}</span><h2 id="bg-title">{name}</h2></div>
          <button type="button" className="le-x" aria-label={t("close")} onClick={onClose}><X size={18} /></button>
        </header>
        <div className="le-body">
          {serials ? (
            <div className="bg-block">
              <span className="bg-label">{t("which")}</span>
              {serials.length === 0 ? <p className="hint">{t("serialsFirst")}</p> : (
                <div className="uc-picks"><div>
                  {serials.map((s) => (
                    <button key={s} type="button" aria-pressed={picked.includes(s)} className={picked.includes(s) ? "on" : ""}
                      onClick={() => setPicked((ps) => ps.includes(s) ? ps.filter((x) => x !== s) : [...ps, s])}>{s}</button>
                  ))}
                </div></div>
              )}
            </div>
          ) : (
            <div className="bg-block">
              <span className="bg-label">{t("howMany")}</span>
              {units.map((u) => (
                <div key={u.uomId || "base"} className="uc-qty bg-step">
                  <span>{u.code}{u.factor > 1 && <small>{fmt(u.factor)} {base}</small>}</span>
                  <button type="button" aria-label={t("less", { unit: u.code })} disabled={n(u.uomId) <= 0} onClick={() => step(u, -1)}><Minus size={16} aria-hidden="true" /></button>
                  <input type="number" min={0} step="any" inputMode="decimal" placeholder="0" aria-label={t("badOf", { unit: u.code })}
                    value={counts[u.uomId] ?? ""} onChange={(e) => setCounts((c) => ({ ...c, [u.uomId]: e.target.value }))} />
                  <button type="button" aria-label={t("more", { unit: u.code })} disabled={good < u.factor} onClick={() => step(u, 1)}><Plus size={16} aria-hidden="true" /></button>
                </div>
              ))}
            </div>
          )}

          <div className="uc-bench" aria-live="polite">
            <div className="uc-box">
              <span className="uc-carton"><Package size={44} strokeWidth={1.25} aria-hidden="true" /></span>
              <strong>{say(arrived)}</strong><small>{t("arrived")}</small>
            </div>
            <ArrowRight className="uc-arrow" size={22} aria-hidden="true" />
            <div className="uc-inside">
              {good < 0 ? <p className="uc-error" role="alert">{t("tooMany", { qty: say(arrived) })}</p> : <>
                <div className="uc-content bg-good">{tiles(good)}<strong>{say(good)}</strong> <small>{t("good")}</small></div>
                {bad > 0 && <div className="uc-content bg-bad">{tiles(bad)}<strong>{say(bad)}</strong> <small>{t("bad")}</small></div>}
              </>}
            </div>
          </div>

          <div className="bg-block">
            <label className="bg-label" htmlFor="bg-reason">{t("wrong")}</label>
            <div className="uc-picks"><div>
              {(["broken", "expired", "wrongItem", "missing"] as const).map((k) => (
                <button key={k} type="button" className={reason === t(k) ? "on" : ""} aria-pressed={reason === t(k)} onClick={() => setReason(t(k))}>{t(k)}</button>
              ))}
            </div></div>
            <input id="bg-reason" type="text" value={reason} placeholder={t("wrongPh")} onChange={(e) => setReason(e.target.value)} />
          </div>

          <div className="bg-block">
            <span className="bg-label">{t("then")}</span>
            <div className="uc-kinds">
              {([["KEEP", PackageX], ["BACK", Truck]] as const).map(([k, Icon]) => (
                <button key={k} type="button" className={`uc-kind${way === k ? " on" : ""}`} aria-pressed={way === k} onClick={() => setWay(k)}>
                  <Icon size={22} aria-hidden="true" />
                  <span><strong>{t(k === "KEEP" ? "keep" : "back")}</strong>
                    <small>{t(`${k === "KEEP" ? "keepSub" : "backSub"}${billed ? "Bill" : ""}`)}</small></span>
                </button>
              ))}
            </div>
            {way === "KEEP" && (
              <div className="uc-picks"><div role="group" aria-label={t("supplier")}><span>{t("supplier")}</span>
                {(["CREDIT", "REPLACE"] as const).map((o) => (
                  <button key={o} type="button" className={outcome === o ? "on" : ""} aria-pressed={outcome === o} onClick={() => setOutcome(o)}>{t(o === "CREDIT" ? "credit" : "replace")}</button>
                ))}
              </div></div>
            )}
          </div>
        </div>
        <footer className="le-foot">
          {value ? <button type="button" className="btn ghost danger" onClick={() => { onSave(null); onClose(); }}>{t("none")}</button>
            : <button type="button" className="btn ghost" onClick={onClose}>{t("cancel")}</button>}
          <button type="button" className="btn" disabled={!ready} onClick={done}>
            {!enough ? t("chooseHow") : !reason.trim() ? t("sayWrong") : t(way === "KEEP" ? "doKeep" : "doBack", { qty: say(bad) })}
          </button>
        </footer>
      </div>
    </div>, document.body);
}

/** The small button under a line, and what it already says is bad. */
export function BadGoodsTag({ text, stale, onClick }: { text: string | null; stale?: boolean; onClick: () => void }) {
  const t = useTranslations("badGoods");
  return (
    <button type="button" className={`bg-tag${text ? " on" : ""}`} onClick={onClick}>
      <PackageX size={13} aria-hidden="true" /> {stale ? t("checkAgain") : text ? t("tag", { qty: text }) : t("some")}
    </button>
  );
}
