"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExecMainSkeleton } from "@/components/exec-skeleton";

/**
 * The Executive space's header and tabs (2026-12-02), drawn like HR and
 * Logistics: the mark, a pill menu, the period, Back.
 *
 * Every tab is a view of the same figures for the same period, so asking the
 * server again on each click re-ran every query for nothing and the page sat
 * still until it answered. All panes arrive with the page; a click shows one
 * and writes the tab into the address, so a reload or a shared link opens on
 * it. The period still goes to the server: that is new data.
 */
export function ExecTabs({ brand, right, tabs, spans, period, initial }: {
  brand: React.ReactNode;
  /** Back to the ERP and the user menu, server-rendered. */
  right: React.ReactNode;
  tabs: { id: string; label: string; content: React.ReactNode }[];
  spans: { key: string; label: string }[];
  period: string;
  initial: string;
}) {
  const [tab, setTab] = useState(tabs.some((t) => t.id === initial) ? initial : tabs[0].id);
  /* A pane under display:none is never laid out, so its first showing paid
     for it. Once the page is idle the other panes are laid out in a
     zero-height box instead (out of sight, out of the tab order and out of
     the accessibility tree), so a click only swaps which one is visible. */
  const [warm, setWarm] = useState(false);
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 300));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const id = idle(() => setWarm(true));
    return () => cancel(id);
  }, []);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [loading, setLoading] = useState<string | null>(null);
  useEffect(() => { if (!pending) setLoading(null); }, [pending]);
  const href = (t: string, p: string) => `/reports/executive?${new URLSearchParams({ tab: t, p })}`;
  const periods = (cls: string) => (
    <nav className={cls} aria-label="Period">
      {spans.map((s) => (
        <Link key={s.key} href={href(tab, s.key)} className={s.key === (loading ?? period) ? "on" : undefined}
          aria-current={s.key === period ? "true" : undefined}
          onClick={(e) => {
            // A new period is new data: the skeleton shows while the server answers.
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || s.key === period) return;
            e.preventDefault();
            setLoading(s.key);
            start(() => router.push(href(tab, s.key), { scroll: false }));
          }}>{s.label}</Link>
      ))}
    </nav>
  );
  return (
    <>
      <header className="hrx-top noprint">
        {brand}
        <nav className="hrx-nav" aria-label="Executive">
          {tabs.map((t) => (
            <a key={t.id} href={href(t.id, period)} className={t.id === tab ? "on" : undefined} aria-current={t.id === tab ? "page" : undefined}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                setTab(t.id);
                window.history.replaceState(window.history.state, "", href(t.id, period));
              }}>{t.label}</a>
          ))}
        </nav>
        <div className="hrx-right">
          {periods("ex-spans")}
          {right}
        </div>
      </header>
      <main className="hrx-main">
        {/* On a phone the header has no room: the period sits at the top of the page. */}
        {periods("ex-spans ex-spans-m")}
        {pending && <ExecMainSkeleton />}
        {tabs.map((t) => t.id === tab && !pending
          ? <div key={t.id}>{t.content}</div>
          : warm
            ? <div key={t.id} className="ex-pane-off" inert aria-hidden="true">{t.content}</div>
            : <div key={t.id} hidden>{t.content}</div>)}
      </main>
    </>
  );
}
