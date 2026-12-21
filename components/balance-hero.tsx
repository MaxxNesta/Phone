"use client";

import Link from "next/link";
import { useState } from "react";
import { money } from "@/lib/format";

/**
 * The top of Receivables and Payables (2026-12-05, after the owner's
 * reference): the total as one big figure, one bar a partner by what is owed
 * (largest first, the top three dark), and the page's other headline figures
 * as cards beside it. No age groups: that is AR/AP aging's job (owner). Every
 * figure arrives from the page; nothing is fetched here.
 */
export type HeroBar = { id: string; name: string; code: string | null; v: number; n: number };
export type HeroCard = { label: string; value: number; tone?: "bad" | "warn" | "plain"; note?: string; href?: string; noteIsLink?: boolean };

const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};

export function BalanceHero({ label, total, bars, cards, noun, nouns = `${noun}s`, counted = true }: {
  label: string; total: number; bars: HeroBar[]; cards: HeroCard[];
  /** "customer" or "supplier". */
  noun: string;
  /** The plural, where adding "s" is wrong ("people"). */
  nouns?: string;
  /** False where a bar has no open invoices to count (other receivables and payables). */
  counted?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const list = bars.filter((b) => b.v > 0.005).sort((a, b) => b.v - a.v);
  const vmax = Math.max(1, ...list.map((b) => b.v));
  const top3 = list.slice(0, 3).reduce((t, b) => t + b.v, 0);
  const owing = list.reduce((t, b) => t + b.v, 0);
  const hb = hover === null ? null : list[hover];
  return (
    <section className="bh" aria-label={label}>
      <div className="bh-main">
        <div className="bh-top">
          <div><span className="bh-k">{label}</span><span className="bh-big">{money(total)}<small>MMK</small></span></div>
          <div className="bh-hint" aria-live="polite">
            {hb ? <><b>{hb.name}</b>{hb.code ? ` · ${hb.code}` : ""}<br />{money(hb.v)}{counted ? ` · ${hb.n} open ${hb.n === 1 ? "invoice" : "invoices"}` : ""}</>
              : <>Each bar is a {noun}, by what is owed: largest on the left.</>}
          </div>
        </div>
        {list.length > 0 && (
          <div className="bh-bars" onPointerLeave={() => setHover(null)} role="img" aria-label={`What each ${noun} owes, largest first`}>
            {list.slice(0, 60).map((b, i) => (
              <i key={b.id} className={`${i < 3 ? "top" : "rest"}${hover === i ? " on" : ""}`}
                style={{ height: `${Math.max(5, (b.v / vmax) * 100)}%` }} onPointerEnter={() => setHover(i)} />
            ))}
          </div>
        )}
        <div className="bh-foot">
          <span><b>{list.length.toLocaleString("en-US")}</b> {list.length === 1 ? noun : nouns} with money owed{list.length > 60 ? ` · the largest 60 drawn` : ""}</span>
          {list.length >= 3 && <span>Top three hold <b>{Math.round((top3 / Math.max(1, owing)) * 100)}%</b> · {short(top3)}</span>}
        </div>
      </div>
      <div className="bh-side">
        {cards.map((c) => (
          <div key={c.label} className="bh-card">
            <small>{c.label}</small>
            <b className={c.tone && c.tone !== "plain" && c.value > 0.005 ? c.tone : undefined}>{money(c.value)}</b>
            {c.href ? <Link href={c.href}>{c.note}</Link> : c.note && <span>{c.note}</span>}
          </div>
        ))}
      </div>
    </section>
  );
}

const HUE = ["#DCD7FA", "#F8D9C2", "#CDE7D8", "#F6DCE4", "#D6E2F4"];
const initials = (name: string) => name.replace(/\(.*?\)/g, " ").split(/\s+/).filter((w) => /\p{L}|\d/u.test(w[0] ?? "")).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "·";

/** Initials, name and code: the ledger's partner cell. The tint follows the id, so it holds under any sort. */
export function PartnerCell({ id, name, code }: { id: string; name: string; code: string | null }) {
  const hue = HUE[[...id].reduce((t, c) => t + c.charCodeAt(0), 0) % HUE.length];
  return (
    <span className="pl-who">
      <span className="pl-av" style={{ background: hue }} aria-hidden="true">{initials(name ?? "")}</span>
      <span><b>{name}</b>{code && <small>{code}</small>}</span>
    </span>
  );
}
