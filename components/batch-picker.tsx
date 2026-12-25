"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarClock, Check, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { ExpiryPill } from "./expiry-pill";
import { shortDate } from "@/lib/format";
import { packSplit, type PackSize } from "@/lib/pack-split";
import { allocate, type Batch, type BatchPick } from "@/lib/batch-pick";

/**
 * Which batches a line takes, under the line itself: the batch, its expiry
 * date and how much of it. Left alone the earliest expiry goes first; Change
 * opens the shelf to choose from. `free` is what the other lines leave.
 */
export function BatchLine({ name, need, batches, takes, missing, chosen, free, packs, base, onChoose }: {
  name: string; need: number;
  batches: Batch[]; takes: Batch[]; missing: number;
  chosen?: string[]; free: (key: string) => number;
  packs: PackSize[]; base: string;
  onChoose: (keys: string[] | undefined) => void;
}) {
  const t = useTranslations("batchPicker");
  const [open, setOpen] = useState(false);
  const say = (n: number) => packSplit(n, packs, base) ?? `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${base}`;
  const manual = !!chosen?.length;
  if (!batches.length) return <span className="bp-line"><CalendarClock size={14} aria-hidden="true" /> {t("none")}</span>;
  return (
    <span className="bp-line">
      <CalendarClock size={14} aria-hidden="true" />
      {takes.map((b) => (
        <span key={b.key} className={`bp-chip${b.days !== null && b.days < 0 ? " bad" : b.days !== null && b.days <= 30 ? " near" : ""}`}>
          <b>{b.batchNo ?? t("noBatch")}</b> {say(b.qty)}
          {b.expiryDate && <> · {b.days !== null && b.days < 0 ? t("expiredOn", { date: shortDate(b.expiryDate) }) : t("exp", { date: shortDate(b.expiryDate) })}</>}
        </span>
      ))}
      {missing > 0 && manual && <span className="bp-short">{t("more", { qty: say(missing) })}</span>}
      <span className="bp-how">{manual ? t("chosen") : t("auto")}</span>
      <button type="button" className="linkish" onClick={() => setOpen(true)}>{t("change")}</button>
      {open && <Shelf {...{ name, need, batches, takes, missing, chosen, free, say, onChoose }} onClose={() => setOpen(false)} />}
    </span>
  );
}

function Shelf({ name, need, batches, takes, missing, chosen, free, say, onChoose, onClose }: {
  name: string; need: number; batches: Batch[]; takes: Batch[]; missing: number; chosen?: string[];
  free: (key: string) => number; say: (n: number) => string;
  onChoose: (keys: string[] | undefined) => void; onClose: () => void;
}) {
  const t = useTranslations("batchPicker");
  const c = useTranslations("common");
  const box = useRef<HTMLDivElement>(null);
  const manual = !!chosen?.length;
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => back?.focus();
  }, []);
  const toggle = (key: string) => {
    if (!manual) return onChoose([key]);
    const next = chosen!.includes(key) ? chosen!.filter((k) => k !== key) : [...chosen!, key];
    onChoose(next.length ? next : undefined);
  };
  return createPortal(
    <div className="le-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="le" role="dialog" aria-modal="true" aria-labelledby="bp-title" tabIndex={-1} ref={box}
        onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <header className="le-head">
          <div>
            <span className="le-eyebrow">{t("title")}</span>
            <h2 id="bp-title">{name}</h2>
          </div>
          <button type="button" className="le-x" aria-label={c("close")} onClick={onClose}><X size={18} /></button>
        </header>
        <div className="le-body bp-body">
          <button type="button" className={`bp-row${manual ? "" : " on"}`} aria-pressed={!manual} onClick={() => onChoose(undefined)}>
            <span className="bp-tick round">{!manual && <Check size={13} aria-hidden="true" />}</span>
            <span className="bp-main"><strong>{t("autoTitle")}</strong><small>{t("autoSub")}</small></span>
          </button>
          <div className="bp-or">{t("or")}</div>
          {batches.map((b) => {
            const on = manual && chosen!.includes(b.key);
            const take = takes.find((x) => x.key === b.key)?.qty ?? 0;
            const here = free(b.key);
            return (
              <button type="button" key={b.key} className={`bp-row${on ? " on" : ""}`} aria-pressed={on}
                disabled={!on && here <= 0} onClick={() => toggle(b.key)}>
                <span className="bp-tick">{on && <Check size={13} aria-hidden="true" />}</span>
                <span className="bp-main">
                  <strong>{b.batchNo ?? t("noBatch")}</strong>
                  <small>{here > 0 ? t("left", { qty: say(here) }) : t("usedByOthers")}</small>
                </span>
                {b.expiryDate && b.days !== null && <ExpiryPill days={b.days} date={b.expiryDate} />}
                <span className="bp-take">{take > 0 && <><small>{t("takes")}</small><b>{say(take)}</b></>}</span>
              </button>
            );
          })}
        </div>
        <footer className="le-foot">
          <span className={missing > 0 ? "bp-short" : "bp-ok"} role="status">
            {missing > 0 ? (manual ? t("pickMore", { qty: say(missing) }) : t("notEnough", { qty: say(missing) })) : t("covered", { qty: say(need) })}
          </span>
          <button type="button" className="btn" onClick={onClose}>{t("done")}</button>
        </footer>
      </div>
    </div>, document.body);
}

type PickLine = { key: number; itemId: string; need: number; chosen?: string[] };

/**
 * The batches of every line on a form. Once somebody chooses for an item, all
 * its lines are named, so an automatic line cannot take what another was
 * promised; an item nobody touched is left to the engine.
 */
export function batchPlan(all: PickLine[], shelf: (itemId: string) => Batch[]) {
  // A batch chosen before the warehouse was changed is not on this shelf, so it is no longer a choice.
  const lines = all.map((l) => ({ ...l, chosen: l.chosen?.filter((k) => shelf(l.itemId).some((b) => b.key === k)) }));
  const plans = new Map<string, { batches: Batch[]; got: ReturnType<typeof allocate>; named: boolean }>();
  for (const id of new Set(lines.map((l) => l.itemId))) {
    const mine = lines.filter((l) => l.itemId === id);
    const batches = shelf(id);
    plans.set(id, { batches, got: allocate(mine, batches), named: mine.some((l) => l.chosen?.length) });
  }
  const of = (key: number) => {
    const l = lines.find((x) => x.key === key);
    const p = l && plans.get(l.itemId);
    if (!l || !p) return null;
    const { takes, missing } = p.got.get(key)!;
    /** On the shelf, less what the other lines chose. */
    const free = (k: string) => (p.batches.find((b) => b.key === k)?.qty ?? 0)
      - lines.filter((x) => x.itemId === l.itemId && x.key !== key && x.chosen?.length)
        .reduce((n, x) => n + (p.got.get(x.key)!.takes.find((b) => b.key === k)?.qty ?? 0), 0);
    return { batches: p.batches, takes, missing, free, named: p.named, chosen: l.chosen };
  };
  /** What a line posts: its batches by name, or nothing where the engine is to decide. */
  const picks = (key: number): BatchPick[] => { const x = of(key); return x?.named ? x.takes.map(({ batchNo, expiryDate, qty }) => ({ batchNo, expiryDate, qty })) : []; };
  return { of, picks, short: lines.filter((l) => { const x = of(l.key); return !!x && x.named && x.missing > 0; }) };
}
