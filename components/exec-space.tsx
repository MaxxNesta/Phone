/**
 * Drawing pieces for the Executive space (2026-12-02): the HR / Logistics
 * shapes in the owner's cobalt (app/executive.css). Server-rendered, no
 * state: rings and grids scale by viewBox, bars by percentage, so nothing
 * here needs the browser to measure anything.
 */

/** A ring of ticks, the share filled: HR's time-tracking dial. */
export function TickRing({ value, max, ticks = 60, children, small }: {
  value: number; max: number; ticks?: number; children?: React.ReactNode; small?: boolean;
}) {
  const on = max > 0 ? Math.round(ticks * Math.max(0, Math.min(1, value / max))) : 0;
  const lines = Array.from({ length: ticks }, (_, i) => {
    const a = (i / ticks) * Math.PI * 2 - Math.PI / 2, r1 = small ? 64 : 66, r2 = 80;
    return <line key={i} x1={85 + Math.cos(a) * r1} y1={85 + Math.sin(a) * r1} x2={85 + Math.cos(a) * r2} y2={85 + Math.sin(a) * r2}
      className={i < on ? "on" : undefined} />;
  });
  return (
    <div className={`ex-ring${small ? " sm" : ""}`}>
      <svg viewBox="0 0 170 170" aria-hidden="true">{lines}</svg>
      <div className="ex-ring-c">{children}</div>
    </div>
  );
}

/** Of every 100 kyat sold, 200 half-kyat dots: what paid for the goods, the running costs, what was kept. */
export function DotGrid({ cost, exp, kept }: { cost: number; exp: number; kept: number }) {
  return (
    <div className="ex-dots" aria-hidden="true">
      {Array.from({ length: cost + exp + kept }, (_, i) => (
        <i key={i} className={i >= cost + exp ? "keep" : i >= cost ? "exp" : undefined} />
      ))}
    </div>
  );
}

/** Columns by month, two series side by side; months with nothing are hatched, like HR's empty tracks. */
export function MonthColumns({ months }: { months: { label: string; a: number; b: number; title: string }[] }) {
  const max = Math.max(0, ...months.map((m) => Math.max(m.a, m.b)));
  return (
    <>
      <div className="ex-cols">
        {months.map((m) => (
          <div key={m.title} title={m.title}>
            {m.a <= 0 && m.b <= 0 ? <i className="none" />
              : <><i style={{ height: `${max ? (Math.max(0, m.a) / max) * 100 : 0}%` }} />
                 <i className="b" style={{ height: `${max ? Math.max(1.5, (Math.max(0, m.b) / max) * 100) : 0}%` }} /></>}
          </div>
        ))}
      </div>
      <div className="ex-axis">{months.map((m) => <span key={m.title}>{m.label}</span>)}</div>
    </>
  );
}

/** One figure per month as a strip on the dark card; this period's months in the accent, a loss in salmon. */
export function MonthStrip({ months }: { months: { label: string; v: number; now: boolean; title: string }[] }) {
  const max = Math.max(0, ...months.map((m) => Math.abs(m.v)));
  return (
    <>
      <div className="ex-strip" aria-hidden="true">
        {months.map((m) => (
          <i key={m.title} title={m.title} className={m.v === 0 ? undefined : m.v < 0 ? "neg" : m.now ? "on" : "past"}
            style={m.v === 0 ? undefined : { height: `${Math.max(12, (Math.abs(m.v) / max) * 100)}%` }} />
        ))}
      </div>
      <div className="ex-strip-axis">{months.filter((_, i) => i % 3 === 2 || i === months.length - 1).map((m) => <span key={m.title}>{m.label}</span>)}</div>
    </>
  );
}

const DAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hourLabel = (h: number) => (h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`);

/** Sales by weekday and hour, one round cell each; four shades by share of the busiest hour. */
export function BusyDots({ cells }: { cells: { dow: number; hour: number; sales: number }[] }) {
  const top = Math.max(0, ...cells.map((c) => c.sales));
  const at = new Map(cells.map((c) => [`${c.dow}-${c.hour}`, c.sales]));
  const level = (n: number) => (!n || !top ? "" : n / top > 0.66 ? "l3" : n / top > 0.33 ? "l2" : "l1");
  return (
    <div className="ex-heat-wrap">
      <div className="ex-heat" role="img" aria-label="Sales by weekday and hour">
        <span />
        {Array.from({ length: 24 }, (_, h) => <span key={h} className="h">{h % 3 === 0 ? hourLabel(h) : ""}</span>)}
        {DAY.map((d, di) => (
          <Row key={d} day={d}>
            {Array.from({ length: 24 }, (_, h) => {
              const n = at.get(`${di + 1}-${h}`) ?? 0;
              return <i key={h} className={level(n)} title={`${d} ${hourLabel(h)}: ${n} sale${n === 1 ? "" : "s"}`} />;
            })}
          </Row>
        ))}
      </div>
    </div>
  );
}
function Row({ day, children }: { day: string; children: React.ReactNode }) {
  return <><span>{day}</span>{children}</>;
}

/** A label, its figure, and a hatched track filled to the share. */
export function TrackBar({ label, value, share, tone }: { label: React.ReactNode; value: string; share: number; tone?: "bad" }) {
  return (
    <div className="ex-bar">
      <span>{label}</span><b>{value}</b>
      <div className="ex-track"><i className={tone} style={{ width: `${Math.max(0, Math.min(100, share * 100))}%` }} /></div>
    </div>
  );
}

/**
 * The cash cycle on one day scale: stock sits, then the customer pays; the
 * supplier is paid from day 0; what is left between is cash tied up (or, below
 * zero, days the suppliers carry). The axis grows with the longest lane.
 */
export function CashCycle({ dio, dso, dpo }: { dio: number; dso: number; dpo: number }) {
  const end = dio + dso, ccc = end - dpo;
  const max = Math.max(30, Math.ceil((Math.max(end, dpo) * 1.1) / 10) * 10);
  const at = (d: number) => `${(Math.max(0, d) / max) * 100}%`;
  const lane = (label: React.ReactNode, from: number, to: number, cls: string, text: string, strong?: boolean) => (
    <div className={`ex-lane${strong ? " strong" : ""}`}>
      <span>{label}</span>
      <div className="ex-lane-track">
        <div className={`ex-seg ${cls}`} style={{ left: at(from), width: at(to - from) }}><b>{text}</b></div>
      </div>
    </div>
  );
  const r = (n: number) => Math.round(n);
  const ticks = [0, max / 3, (2 * max) / 3, max].map(r);
  return (
    <div className="ex-cycle">
      {lane("Stock sits", 0, dio, "a", `${r(dio)} d`)}
      {lane("Customers pay", dio, end, "b", `${r(dso)} d`)}
      {lane("We pay suppliers", 0, dpo, "c", `${r(dpo)} d`)}
      {ccc >= 0
        ? lane("Cash tied up", dpo, end, "d", `${r(ccc)} d`, true)
        : lane("Suppliers carry", end, dpo, "d", `${r(-ccc)} d`, true)}
      <div className="ex-days"><span />{<div>{ticks.map((t, i) => <span key={i}>{i === ticks.length - 1 ? `${t} d` : t}</span>)}</div>}</div>
    </div>
  );
}

/** The shared scale for rings that compare days: the longest × 1.25, up to the next 30, never under 60. */
export const dayScale = (...days: (number | null)[]) =>
  Math.max(60, Math.ceil((Math.max(0, ...days.map((d) => d ?? 0)) * 1.25) / 30) * 30);
