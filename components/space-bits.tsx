/**
 * The pieces every "space" screen in the owner's reference style shares
 * (consignment.css): the icon ring, the dial, and the way money is shortened.
 * Server-safe: no state.
 */
export const TONES = ["#F2D98B", "#BFD2EE", "#E8A27F", "#B9DCC4", "#D9C3EC", "#F3C1C9"];
export const money = (v: number) => Math.round(v).toLocaleString("en-US");
export const short = (v: number) => (Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)}K` : String(Math.round(v)));

export function Ring({ children }: { children: React.ReactNode }) {
  return <span className="csg-ic" aria-hidden="true">{children}</span>;
}

export function Dial({ pct, color }: { pct: number; color: string }) {
  return (
    <div className="csg-dial" style={{ ["--p" as string]: Math.max(0, Math.min(100, pct)), ["--c" as string]: color }} aria-hidden="true">
      <i className="t1" /><i className="t2" /><i className="t3" /><i className="t4" /><i className="t5" /><i className="t6" />
      <div className="csg-dial-face"><span className="csg-dial-needle" /></div>
    </div>
  );
}

/** The half-ring gauge of the blue cards: `part` of `whole`, with the figure in the middle. */
export function Arc({ part, whole, figure, label }: { part: number; whole: number; figure: string; label: string }) {
  const p = whole > 0 ? Math.max(0, Math.min(1, part / whole)) : 0;
  return (
    <div className="csg-arc">
      <svg viewBox="0 0 220 120" aria-hidden="true">
        <path d="M20 110 A90 90 0 0 1 200 110" className="a0" />
        {p > 0 && <path d="M20 110 A90 90 0 0 1 200 110" className="a1" strokeDasharray={`${p * 283} 283`} />}
      </svg>
      <div><b>{figure}</b><small>{label}</small></div>
    </div>
  );
}

/** Weekly or monthly bars, the last few dotted. */
export function Bars({ values, label, dotted = 3 }: { values: { key: string; value: number; title: string }[]; label: string; dotted?: number }) {
  const top = Math.max(1, ...values.map((v) => v.value));
  return (
    <div className="csg-bars" role="img" aria-label={label}>
      {values.map((v, i) => <span key={v.key} title={v.title} style={{ height: `${Math.max(4, (v.value / top) * 100)}%` }} className={i >= values.length - dotted ? "dots" : ""} />)}
    </div>
  );
}
