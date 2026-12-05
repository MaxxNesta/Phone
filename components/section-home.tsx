import Link from "next/link";
import { ArrowUpRight, ChevronRight } from "lucide-react";

/**
 * A section's home page (Sales, Purchases; 2026-12-05, owner): not a second
 * dashboard — that is the main dashboard's job — but what to start, what is
 * waiting (each opening its list already filtered), the section's cobalt card
 * (today at the till, or this month's buying), and every page of the section
 * with where it stands.
 */
export type HomeAction = { icon: React.ReactNode; label: string; sub: string; href: string; main?: boolean };
export type HomeWaiting = { icon: React.ReactNode; label: string; n: number; v?: string; note: string; tone?: "warn" | "bad"; href: string };
export type HomePage = { icon: React.ReactNode; label: string; sub?: string; figure?: string; href: string };

export function SectionHome({ eyebrow, title, sub, actions, waiting, side, pages, headLinks }: {
  eyebrow: string; title: string; sub: string;
  actions: HomeAction[]; waiting: HomeWaiting[]; side: React.ReactNode; pages: HomePage[];
  headLinks?: React.ReactNode;
}) {
  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{eyebrow}</span>
          <h1>{title}</h1>
          <p className="page-sub hb-sub">{sub}</p>
        </div>
        {headLinks && <span className="iv-head-acts">{headLinks}</span>}
      </div>

      {actions.length > 0 && (
        <nav className="hb-start" aria-label="Start">
          {actions.map((a) => (
            <Link key={a.href} href={a.href} className={`hb-act${a.main ? " main" : ""}`}>
              <span className="hb-ic" aria-hidden="true">{a.icon}</span>
              <span><b>{a.label}</b><small>{a.sub}</small></span>
            </Link>
          ))}
        </nav>
      )}

      <div className="hb-mid">
        <section className="pl-main hb-wait">
          <div className="pl-head"><div><h2>Waiting for you</h2><p>Each one opens its list already filtered</p></div></div>
          {waiting.length === 0 ? <p className="pl-muted hb-none">Nothing is waiting.</p> : (
            <div className="hb-wait-grid">
              {waiting.map((w) => (
                <Link key={w.label} href={w.href} className={`hb-w${w.tone ? ` ${w.tone}` : ""}${w.n === 0 ? " zero" : ""}`}>
                  <span className="hb-w-top"><span className="hb-ic sm" aria-hidden="true">{w.icon}</span><ArrowUpRight size={14} className="hb-arrow" aria-hidden="true" /></span>
                  <span className="hb-w-n"><b>{w.n.toLocaleString("en-US")}</b>{w.v && <em>{w.v}</em>}</span>
                  <span className="hb-w-t">{w.label}</span>
                  <small>{w.note}</small>
                </Link>
              ))}
            </div>
          )}
        </section>
        {side}
      </div>

      <section className="pl-main hb-all">
        <div className="pl-head"><div><h2>Everything in {title}</h2><p>Every page of the section, with where it stands</p></div></div>
        <div className="hb-pages">
          {pages.map((p) => (
            <Link key={p.href} href={p.href} className="hb-page">
              <span className="hb-ic sm" aria-hidden="true">{p.icon}</span>
              <span className="hb-page-t"><b>{p.label}</b>{p.sub && <small>{p.sub}</small>}</span>
              {p.figure && <em>{p.figure}</em>}
              <ChevronRight size={15} className="hb-arrow" aria-hidden="true" />
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}
