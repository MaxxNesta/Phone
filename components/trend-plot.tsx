"use client";

/**
 * The trend line itself (from the Inventory summary's stock value trend,
 * 2026-12-04), for any page: one strong line with dots, others behind it, and
 * a cobalt bubble with a dashed drop to its date under the pointer. The page
 * owns which point is held, so its own figures can follow it.
 */
export type TrendLine = { name: string; v: number[]; c: string };

const smooth = (pts: [number, number][]) => pts.map(([px, py], i) => {
  if (!i) return `M${px} ${py}`;
  const [qx, qy] = pts[i - 1]; const c = (px - qx) / 2;
  return `C${qx + c} ${qy} ${px - c} ${py} ${px} ${py}`;
}).join(" ");

export function TrendPlot({ lines, sel, strong, labels, fmt, hover, setHover, aria, height = 280, left = 56, right = 110, dots, ends = true, whole }: {
  lines: TrendLine[]; sel: TrendLine; strong: string; labels: string[]; fmt: (n: number) => string;
  hover: number | null; setHover: (i: number | null) => void; aria: string;
  height?: number; left?: number; right?: number;
  /** Which points carry a dot; all of them when not given. */
  dots?: boolean[];
  /** Names at the end of the lines. */
  ends?: boolean;
  /** Counts things: the scale steps in whole numbers. */
  whole?: boolean;
}) {
  const W = 1000, H = height, top = 40, bot = 34;
  const n = labels.length, cur = sel.v, hi = hover ?? n - 1;
  const peak = Math.max(1, ...lines.flatMap((l) => l.v)) * 1.15;
  const max = whole ? Math.ceil(peak / 4) * 4 : peak;
  const x = (i: number) => (n < 2 ? W - right : left + (i * (W - left - right)) / (n - 1));
  const y = (v: number) => top + (1 - v / max) * (H - top - bot);
  const ticks = [0, 1, 2, 3, 4].map((k) => (max * k) / 4);
  const pct = (v: number, d: number) => `${(v / d) * 100}%`;
  // Line-end labels, lowest first, each nudged up clear of the one below.
  const marks = ends ? lines.map((l) => ({ name: l.name, y: y(l.v[n - 1]) })).sort((a, b) => b.y - a.y) : [];
  for (let i = 1; i < marks.length; i++) if (marks[i - 1].y - marks[i].y < 16) marks[i].y = marks[i - 1].y - 16;
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - left) / (W - left - right)) * (n - 1)))));
  };
  return (
    <div className="st-plot" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" role="img" aria-label={aria}>
        {ticks.map((t) => <line key={t} x1={left} x2={W - right} y1={y(t)} y2={y(t)} className="st-grid" vectorEffect="non-scaling-stroke" />)}
        {lines.filter((l) => l !== sel).map((l) => (
          <path key={l.name} d={smooth(l.v.map((v, i) => [x(i), y(v)]))} fill="none" stroke={l.c} strokeWidth="1.4" strokeOpacity={0.85} vectorEffect="non-scaling-stroke" />
        ))}
        <path d={smooth(cur.map((v, i) => [x(i), y(v)]))} fill="none" stroke={strong} strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <line x1={x(hi)} x2={x(hi)} y1={y(cur[hi]) + 30} y2={H - bot + 4} className="st-drop" vectorEffect="non-scaling-stroke" />
      </svg>
      {ticks.map((t) => <span key={t} className="st-yl" style={{ top: pct(y(t), H) }}>{fmt(t)}</span>)}
      {marks.filter((e) => !(e.name === sel.name && hi === n - 1)).map((e) => (
        <span key={e.name} className={`st-end${e.name === sel.name ? " on" : ""}`} style={{ top: pct(e.y, H), left: pct(x(n - 1) + 12, W) }}>{e.name}</span>
      ))}
      {cur.map((v, i) => i !== hi && (!dots || dots[i]) && <span key={i} className="st-pt" style={{ left: pct(x(i), W), top: pct(y(v), H), background: strong }} />)}
      <span className="st-bub" style={{ left: pct(x(hi), W), top: pct(y(cur[hi]), H) }}>{fmt(cur[hi])}</span>
      <span className="st-tri" style={{ left: pct(x(hi), W), top: pct(H - bot + 4, H) }} />
      <span className="st-ml" style={{ left: pct(x(hi), W) }}>{labels[hi]}</span>
    </div>
  );
}
