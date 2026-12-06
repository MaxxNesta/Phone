"use client";

import Link from "next/link";
import { useState } from "react";
import type { PayHabit } from "@/lib/pay-rhythm";

/**
 * How a customer pays, drawn (2026-12-06, owner-approved preview): one stick
 * per settled credit invoice, its height the days it took, orange when it was
 * late; a dashed line at the terms. Small in the Customers list, full on the
 * customer's page. Data from lib/pay-rhythm.ts.
 */

const top = (h: PayHabit, terms: number) => Math.max(terms * 2, ...h.sticks.map((s) => s.days), 10);

export function PaySticks({ habit, terms, tall }: { habit: PayHabit | undefined; terms: number; tall?: boolean }) {
  if (!habit || habit.sticks.length === 0) return <span className="py-none">No credit history</span>;
  const max = top(habit, terms);
  const sticks = tall ? habit.sticks : habit.sticks.slice(-10);
  return (
    <span className={`py-mini${tall ? " tall" : ""}`} aria-hidden="true">
      {terms > 0 && <i className="py-mini-terms" style={{ bottom: `${(terms / max) * 100}%` }} />}
      {sticks.map((s) => <i key={s.id} className={s.late ? "late" : undefined} style={{ height: `${Math.max(4, (s.days / max) * 100)}%` }} />)}
    </span>
  );
}

/** "12 days · 92% on time", or why there is nothing to say. */
export function payLine(habit: PayHabit | undefined) {
  if (!habit || habit.sticks.length === 0) return null;
  return `${habit.avgDays} ${habit.avgDays === 1 ? "day" : "days"} · ${habit.onTimePct}% on time`;
}

/** The cobalt card: the habit in a word, the average, the sticks. */
export function HowTheyPay({ habit, terms, compact }: { habit: PayHabit | undefined; terms: number; compact?: boolean }) {
  const n = habit?.sticks.length ?? 0;
  const word = !habit || n === 0 ? "No history yet"
    : habit.onTimePct! >= 90 ? "Reliable" : habit.onTimePct! >= 70 ? "Mostly on time" : habit.onTimePct! >= 40 ? "Often late" : "Usually late";
  return (
    <section className={`pl-dark py-card${compact ? " compact" : ""}`}>
      <div className="py-card-top"><span className="pl-dark-k">How they pay</span>{n > 0 && <span className="pl-dark-k">{habit!.onTimePct}% on time</span>}</div>
      <span className="py-word">{n > 0 ? <>{habit!.avgDays}<small>{habit!.avgDays === 1 ? "day" : "days"} on average · terms {terms}</small></> : <small>{word}</small>}</span>
      {n > 0 && <span className="pl-dark-s">{word}. Late on {habit!.lateCount} of the last {n}{habit!.lastPaid ? ` · last paid ${habit!.lastPaid}` : ""}.</span>}
      {n > 0 && <PaySticks habit={habit} terms={terms} tall />}
    </section>
  );
}

/** The full chart on the customer's page: hover a stick for its invoice, click to open it. */
export function RhythmChart({ habit, terms }: { habit: PayHabit | undefined; terms: number }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!habit || habit.sticks.length === 0) return <p className="py-none">No credit invoice has been paid off yet, so there is no rhythm to show.</p>;
  const max = top(habit, terms);
  const h = hover !== null ? habit.sticks[hover] : null;
  return (
    <>
      <div className="py-chart" onMouseLeave={() => setHover(null)} style={{ gridTemplateColumns: `repeat(${habit.sticks.length}, 1fr)` }}>
        {terms > 0 && <span className="py-terms" style={{ bottom: `${(terms / max) * 100}%` }}><em>{terms} days</em></span>}
        {habit.sticks.map((s, i) => (
          <Link key={s.id} href={`/documents/${s.id}`} className={`py-stick${s.late ? " late" : ""}${hover === i ? " on" : ""}`}
            onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} aria-label={`${s.no}: paid in ${s.days} days`}>
            <i style={{ height: `${Math.max(3, (s.days / max) * 100)}%` }}><b /></i>
          </Link>
        ))}
        {h && <div className="py-tip" style={{ left: `${((hover! + 0.5) / habit.sticks.length) * 100}%` }}>{h.no} · {h.days} {h.days === 1 ? "day" : "days"}</div>}
      </div>
      <div className="py-axis"><span>{habit.sticks[0].on}</span><span>{habit.sticks[habit.sticks.length - 1].on}</span></div>
    </>
  );
}
