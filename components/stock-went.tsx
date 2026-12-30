"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight, X } from "lucide-react";
import { money } from "@/lib/format";

export type WentRow = { label: string; value: number; href?: string };
export type WentPart = {
  key: string; label: string; sub?: string; value: number; tone: "stock" | "cost" | "wait" | "free" | "alert" | "other"; attention?: boolean;
  rows: WentRow[]; note?: string; link?: { href: string; label: string };
};
export type WentTask = { key: string; title: string; note: string; action?: { href: string; label: string } };

const FULL = 250, SLOT = 72;

/**
 * Where the stock went: everything there was on the left, each way it went on
 * the right, bands drawn to scale. Choosing one shows what it is made of beside
 * the picture. The bands stretch to the card's width; heights are pixels.
 */
export function StockWent({ sources, parts, total, tasks, small, children }: {
  sources: WentRow[]; parts: WentPart[]; total: number; tasks: WentTask[]; small?: string; children?: React.ReactNode;
}) {
  const t = useTranslations("stockWent"), c = useTranslations("common");
  const [on, setOn] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  // On a phone the details open below the picture, out of sight.
  useEffect(() => { if (on) panel.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [on]);
  const thick = (v: number) => Math.max(2, (v / total) * FULL);
  let y = 0, from = 0;
  const slots = parts.map((p) => {
    const h = thick(p.value), slot = Math.max(h, SLOT), at = { p, h, slot, top: y, y: y + (slot - h) / 2, a: from };
    y += slot + 6; from += (p.value / total) * FULL;
    return at;
  });
  const H = Math.max(y - 6, FULL), left = (H - FULL) / 2;
  const open = parts.find((p) => p.key === on);
  const share = (v: number) => (v / total < 0.001 ? t("under") : `${Math.round((v / total) * 1000) / 10}%`);
  return (
    <div className="wf">
      <section className="pl-main wf-card" aria-label={t("where")}>
        <div className="pl-head"><h2>{t("where")}</h2><p>{t("costIn")}</p></div>
        <div className="wf-pic">
          <div className="wf-src">{sources.map((s, i) => <span key={s.label} className={i ? undefined : "big"}><b>{money(s.value)}</b>{s.label}</span>)}</div>
          <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" style={{ height: H }} aria-hidden="true">
            <defs>{slots.map(({ p }) => <linearGradient key={p.key} id={`wf-${p.key}`} data-tone={p.tone}><stop offset="0" className="a" /><stop offset="1" className="b" /></linearGradient>)}</defs>
            {slots.map(({ p, h, y: b, a: a0 }) => {
              const a = left + a0, th = Math.max(0.6, (p.value / total) * FULL);
              return (
                <g key={p.key} className={on && on !== p.key ? "dim" : undefined} data-tone={p.tone} onClick={() => setOn(on === p.key ? null : p.key)}>
                  <path fill={`url(#wf-${p.key})`} d={`M2,${a} C50,${a} 50,${b} 98,${b} L98,${b + h} C50,${b + h} 50,${a + th} 2,${a + th} Z`} />
                  <rect className="end" x="98" y={b} width="2" height={h} />
                </g>
              );
            })}
            <rect className="start" x="0" y={left} width="2" height={FULL} />
          </svg>
          <div className="wf-out">
            {slots.map(({ p, slot }) => (
              <button key={p.key} type="button" data-tone={p.tone} style={{ height: slot }} className={on === p.key ? "on" : undefined} aria-pressed={on === p.key} onClick={() => setOn(on === p.key ? null : p.key)}>
                <span><b>{money(p.value)}</b> <small>{share(p.value)}</small><em>{p.label}</em>{p.sub && <em className="sub">{p.sub}</em>}</span>
                {p.attention && <i title={t("look")} />}<ChevronRight size={16} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
        {small && <p className="wf-small">{small}</p>}
      </section>
      <aside className="wf-side">
        {open ? (
          <section ref={panel} className="pl-main wf-panel" key={open.key} data-tone={open.tone} aria-live="polite">
            <div className="pl-head"><h2><i aria-hidden="true" />{open.label}</h2><button type="button" className="wf-x" aria-label={c("close")} onClick={() => setOn(null)}><X size={16} /></button></div>
            <span className="bh-big">{money(open.value)}</span><p className="wf-small">{t("ofAll", { share: share(open.value) })}</p>
            {open.rows.map((r) => (
              <div className="wf-row" key={r.label}><span>{r.href ? <Link href={r.href}>{r.label}</Link> : r.label}</span><b>{r.value < 0 ? `(${money(-r.value)})` : money(r.value)}</b>
                <i><u style={{ width: `${Math.min(100, Math.max(1.5, (Math.abs(r.value) / open.value) * 100))}%` }} /></i></div>
            ))}
            {open.note && <p className="wf-small">{open.note}</p>}
            {open.link && <Link className="btn ghost wf-go" href={open.link.href}>{open.link.label}</Link>}
          </section>
        ) : (
          <section className="pl-main wf-panel">
            <div className="pl-head"><h2>{t("look")} {tasks.length > 0 && <small>{tasks.length}</small>}</h2></div>
            {tasks.length === 0 && <p className="wf-small">{t("lookNone")}</p>}
            {tasks.map((k) => (
              <div className="wf-task" key={k.key} data-tone={parts.find((p) => p.key === k.key)?.tone}><b><i aria-hidden="true" />{k.title}</b><p>{k.note}</p>
                <span>{k.action && <Link className="pl-export" href={k.action.href}>{k.action.label}</Link>}
                  {parts.some((p) => p.key === k.key) && <button type="button" className="wf-see" onClick={() => setOn(k.key)}>{t("see")}</button>}</span></div>
            ))}
          </section>
        )}
        {children}
      </aside>
    </div>
  );
}
