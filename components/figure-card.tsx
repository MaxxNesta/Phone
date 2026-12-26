import Link from "next/link";
import { HelpHint } from "./help-hint";

export type Tile = { href: string; label: string; n: string | number; on?: boolean; tone?: "warn" | "bad" };

/** The Stock page's opening card: one large figure, the facts beside it, and tiles that choose what the list shows. */
export function FigureCard({ label, hint, big, unit, facts, tiles, tilesLabel }: {
  label: string; hint?: string; big: string; unit?: string; facts: { label: string; value: string }[]; tiles?: Tile[]; tilesLabel: string;
}) {
  return (
    <section className="card ax-top">
      <div className="ax-sum">
        <div className="ax-sum-main">
          <span className="page-sub">{label}{hint && <> <HelpHint label={label}>{hint}</HelpHint></>}</span>
          <span className="ax-big">{big}{unit && <small>{unit}</small>}</span>
        </div>
        <div className="ax-facts">{facts.map((f) => <span key={f.label}><small>{f.label}</small><b>{f.value}</b></span>)}</div>
      </div>
      {tiles && tiles.length > 0 && (
        <nav className="stk-tiles" aria-label={tilesLabel}>
          {tiles.map((x) => (
            <Link key={x.href} scroll={false} href={x.href} aria-current={x.on || undefined}
              className={`stk-tile${x.on ? " on" : ""}${x.tone && x.n !== 0 ? ` ${x.tone}` : ""}`}>
              <span>{x.label}</span><b>{x.n}</b>
            </Link>
          ))}
        </nav>
      )}
    </section>
  );
}
