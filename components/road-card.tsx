import type { useTranslations } from "next-intl";
import type { BoardRow } from "@/lib/delivery-board";
import { shortDate } from "@/lib/format";
import { Face, plainName, tookWords } from "./delivery-ui";

type Dot = { tone: "out" | "done" | "retry"; min: number; label: string; tip: string; n: number };
const clock = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;

/**
 * The day on the road: a line for each driver and courier, with when each
 * parcel left (blue), was delivered (black) or found nobody home (red), as
 * they happened. No arrival time is guessed.
 */
export function RoadCard({ rows, today, nowMin, t }: { rows: BoardRow[]; today: string; nowMin: number; t: ReturnType<typeof useTranslations> }) {
  const nameOf = (r: BoardRow) => r.carrier?.name ?? t("noName");
  const live = rows.filter((r) => r.when && (r.stage === "ROAD" || r.stage === "RETRY" || (r.stage === "DELIVERED" && r.when.date === today)));
  const road = rows.filter((r) => r.stage === "ROAD");
  const oldest = road.filter((r) => r.when).sort((a, b) => a.when!.iso.localeCompare(b.when!.iso))[0];
  const outFor = oldest ? (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${oldest.when!.date}T00:00:00Z`)) / 60000 + nowMin - oldest.when!.min : 0;
  const mins = [...live.filter((r) => r.when!.date === today).map((r) => r.when!.min), nowMin];
  const from = Math.min(9, Math.floor(Math.min(...mins) / 60)) * 60, to = Math.max(18, Math.ceil((Math.max(...mins) + 1) / 60)) * 60;
  const at = (m: number) => ((Math.min(Math.max(m, from), to) - from) / (to - from)) * 100;
  const names = [...new Set(live.map(nameOf))].sort((a, b) =>
    live.filter((r) => nameOf(r) === b && r.stage === "ROAD").length - live.filter((r) => nameOf(r) === a && r.stage === "ROAD").length || a.localeCompare(b));
  return (
    <section className="dv-card dv-road">
      <h2>{t("roadN", { n: road.length })}</h2>
      <p>{oldest ? t("longestOut", { name: oldest.customer, took: tookWords(t, Math.max(1, outFor)) }) : t("allLeft")}</p>
      {!names.length ? <p className="dv-empty">{t("roadEmpty")}</p> : (
        <>
          <div className="dv-lanes">
            {names.map((name) => {
              const own = live.filter((r) => nameOf(r) === name);
              const left = own.filter((r) => r.stage === "ROAD").length;
              return (
                <div key={name} className="dv-lane">
                  <div><Face name={name} courier={own[0].carrier?.kind === "COURIER"} /><b>{plainName(name)}</b><span>{left ? t("stopsLeft", { n: left }) : t("carrierDone")}</span></div>
                  <div className="dv-track">
                    {spread(own.map((r): Dot => {
                      const old = r.when!.date !== today;
                      return { tone: r.stage === "ROAD" ? "out" : r.stage === "RETRY" ? "retry" : "done", min: old ? from : r.when!.min, n: 1,
                        label: old ? shortDate(r.when!.date).replace(/ \d{4}$/, "") : r.when!.time, tip: `${r.customer}, ${r.no}` };
                    }), at).map((d, i) => (
                      <span key={i} className={`dv-dot ${d.tone}`} style={{ left: `clamp(0px, calc(${d.x}% - 31px), calc(100% - 62px))` }} title={d.tip}>{d.label}{d.n > 1 && <sup>×{d.n}</sup>}</span>
                    ))}
                    <i className="dv-now" style={{ left: `${at(nowMin)}%` }} aria-hidden="true" />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="dv-axis" aria-hidden="true">{[0, 1, 2, 3].map((i) => <span key={i}>{clock(Math.round((from + ((to - from) * i) / 3) / 30) * 30)}</span>)}</div>
          <div className="dv-key"><span className="out">{t("keyOut")}</span><span className="done">{t("keyDone")}</span><span className="retry">{t("keyRetry")}</span></div>
        </>
      )}
    </section>
  );
}

/** Dots of one kind that fall on each other become one with a count; different kinds stand beside each other. */
function spread(dots: Dot[], at: (m: number) => number): (Dot & { x: number })[] {
  const WIDE = 15;
  const out: (Dot & { x: number })[] = [];
  for (const d of [...dots].sort((a, b) => a.min - b.min)) {
    const x = at(d.min), same = out.find((o) => o.tone === d.tone && Math.abs(o.x - x) < WIDE);
    if (same) { same.n++; same.tip += `\n${d.tip}`; continue; }
    out.push({ ...d, x });
  }
  out.sort((a, b) => a.x - b.x);
  for (let i = 1; i < out.length; i++) if (out[i].x - out[i - 1].x < WIDE) out[i].x = out[i - 1].x + WIDE;
  // Pushed past the end of the day: move everything back so the last one still fits.
  for (let i = out.length - 1, end = 100; i >= 0 && out[i].x > end; i--, end -= WIDE) out[i].x = end;
  return out;
}
