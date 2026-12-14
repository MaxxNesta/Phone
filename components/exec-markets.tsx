"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { MM_VIEW, MM_REGIONS, MM_NAY_PYI_TAW } from "@/lib/myanmar-map";
import type { Markets, MarketFig } from "@/lib/markets";
import { useMapZoom, MapZoomControls } from "@/components/map-zoom";

/**
 * The Executive dashboard's Markets tab (2026-11-28): where the money came
 * from, on a big map in the page's own face. Hover a region and the
 * spotlight beside the map shows its figures (2026-11-29: a card chasing the
 * pointer covered the map); the ranked list and the map point at each other; click a region and the map flies into it, then its
 * townships (MIMU) fade in, loaded only then. Shading is the square root of
 * each place's share of the largest, so the regions after the biggest still
 * read apart.
 */
type Measure = keyof MarketFig;
const MEASURES: Record<Measure, string> = { sales: "Net sales", gp: "Gross profit", units: "Units", invoices: "Invoices" };
type TownFile = { region: string; view: { w: number; h: number }; townships: { name: string; d: string; cx: number; cy: number; my?: string }[]; dots: { name: string; x: number; y: number; my?: string; towns?: string[]; box?: { x: number; y: number; w: number; h: number } }[] };
const ZERO: MarketFig = { sales: 0, gp: 0, units: 0, invoices: 0 };
const plus = (a: MarketFig, b: MarketFig | undefined): MarketFig => (b ? { sales: a.sales + b.sales, gp: a.gp + b.gp, units: a.units + b.units, invoices: a.invoices + b.invoices } : a);
const ALL = [...MM_REGIONS.map((r) => r.name), MM_NAY_PYI_TAW.name];

const placeKey = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
const kyat = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const short = (n: number) => { const a = Math.abs(n), s = n < 0 ? "−" : "";
  return a >= 1e9 ? `${s}${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${s}${Math.round(a / 1e3)}K` : `${s}${Math.round(a)}`; };
const STEPS = ["var(--xh-1)", "var(--xh-2)", "var(--xh-3)", "var(--xh-4)", "var(--mk-top)"];
const shade = (v: number, max: number) => (v <= 0 || max <= 0 ? "var(--xh-0)" : STEPS[Math.min(4, Math.max(0, Math.ceil(Math.sqrt(v / max) * 5) - 1))]);
const files = new Map<string, Promise<TownFile>>();
const loadTowns = (region: string) => {
  const k = placeKey(region);
  if (!files.has(k)) files.set(k, import(`@/lib/mm-townships/${k}.json`).then((m) => m.default as TownFile).catch((e) => { files.delete(k); throw e; }));
  return files.get(k)!;
};

export function ExecMarkets({ data, period }: { data: Markets; period: string }) {
  const [measure, setMeasure] = useState<Measure>("sales");
  const [hover, setHover] = useState<string | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const [file, setFile] = useState<TownFile | null>(null);
  const [view, setView] = useState<{ x: number; y: number; w: number; h: number }>({ x: 0, y: 0, w: MM_VIEW.w, h: MM_VIEW.h });
  const [phase, setPhase] = useState<"country" | "flying" | "towns">("country");
  // A city whose townships are too small at the region's scale (Mandalay's are a
  // few units across) opens on its own from its dot, as on the sales report (2026-12-14).
  const [city, setCity] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const paths = useRef<Record<string, SVGGraphicsElement | null>>({});

  const R = data.regions;
  const ranked = useMemo(() => Object.entries(R).filter(([n]) => n !== "No region").sort((a, b) => b[1][measure] - a[1][measure]), [R, measure]);
  const total = ranked.reduce((t, [, f]) => t + f[measure], 0);
  const max = Math.max(0, ranked[0]?.[1][measure] ?? 0);
  const totals = Object.values(R).reduce((t, f) => ({ sales: t.sales + f.sales, gp: t.gp + f.gp, invoices: t.invoices + f.invoices }), { sales: 0, gp: 0, invoices: 0 });
  const bySales = Object.entries(R).filter(([n]) => n !== "No region").sort((a, b) => b[1].sales - a[1].sales);
  const unsold = ALL.filter((n) => !(R[n]?.sales > 0));
  const share = (n: number) => (totals.sales ? Math.round((n / totals.sales) * 100) : 0);

  // + / − and drag on top of the fly-in: at full extent the map is exactly `view`.
  const opensCity = (d: TownFile["dots"][number]) => !!(file && d.box && d.towns?.length && d.box.w < file.view.w / 2);
  const cityDot = city && file ? file.dots.find((d) => d.name === city && opensCity(d)) : undefined;
  const z = useMapZoom(phase === "towns" && file ? cityDot?.box ?? { x: 0, y: 0, w: file.view.w, h: file.view.h } : view, `${zoom}|${phase}|${cityDot?.name ?? ""}`);
  // Labels and dots keep their size on screen in the city view too.
  const zk = z.k * (file && cityDot?.box ? file.view.w / cityDot.box.w : 1);
  const fly = (to: typeof view, done: () => void, from: typeof view = view) => {
    const t0 = performance.now(), ms = 650;
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms), e = ease(t);
      setView({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e, h: from.h + (to.h - from.h) * e });
      if (t < 1) requestAnimationFrame(step); else done();
    };
    requestAnimationFrame(step);
  };
  const open = (name: string) => {
    const el = paths.current[name];
    if (!el || phase !== "country") return;
    const b = el.getBBox(), pad = 14, ratio = MM_VIEW.w / MM_VIEW.h;
    let w = b.width + pad * 2, h = b.height + pad * 2;
    if (w / h > ratio) h = w / ratio; else w = h * ratio;
    // Zoomed in by hand: fly on from what is on screen, not from the whole country.
    const [vx, vy, vw, vh] = z.viewBox.split(" ").map(Number);
    setZoom(name); setCity(null); setHover(null); setPhase("flying");
    const load = loadTowns(name).catch(() => null);
    fly({ x: b.x + b.width / 2 - w / 2, y: b.y + b.height / 2 - h / 2, w, h }, () => load.then((f) => { setFile(f); setPhase("towns"); }),
        { x: vx, y: vy, w: vw, h: vh });
  };
  // Pointing at a region starts fetching its townships, so the click rarely waits (2026-11-29).
  const peek = (name: string) => { setHover(name); loadTowns(name).catch(() => {}); };
  const back = () => {
    if (city) { setCity(null); setHover(null); return; }
    setPhase("flying"); setFile(null); setHover(null);
    fly({ x: 0, y: 0, w: MM_VIEW.w, h: MM_VIEW.h }, () => { setZoom(null); setPhase("country"); });
  };
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && phase === "towns") back(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  });

  /* Township labels never sit on one another (2026-12-02): neighbours such as
     Nyaung-U and Kyaukpadaung put their names in one place. After they draw,
     each label's real box is measured, biggest township first, and one that
     overlaps a label already shown is hidden (still shaded and listed beside
     the map). Measured again on zoom and on a new measure. */
  const townSvg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const svg = townSvg.current; if (!svg) return;
    const shown: DOMRect[] = [];
    for (const el of Array.from(svg.querySelectorAll<SVGTextElement>("text.mk-label"))) {
      el.style.visibility = "";
      const b = el.getBBox(), pad = b.height * 0.08;
      const hit = shown.some((s) => b.x < s.x + s.width + pad && s.x < b.x + b.width + pad && b.y < s.y + s.height + pad && s.y < b.y + b.height + pad);
      if (hit) el.style.visibility = "hidden"; else shown.push(b);
    }
  });

  // Shapes are shaded by their own figures; the list, labels and dots show this
  // level: in the region a city's dot is the whole city, in the city view only its townships.
  const raw = zoom ? data.towns[zoom] ?? {} : {};
  const rm = (k: string) => raw[k]?.[measure] ?? 0;
  const townMax = Math.max(0, ...Object.keys(raw).map(rm));
  const tv: Record<string, MarketFig> = {};
  let cityOnly: MarketFig | undefined;
  if (cityDot) {
    for (const m of cityDot.towns ?? []) if (raw[m]) tv[m] = raw[m];
    cityOnly = raw[`city:${cityDot.name}`];
  } else {
    Object.assign(tv, raw);
    for (const d of file?.dots.filter(opensCity) ?? []) {
      let f = tv[`city:${d.name}`];
      for (const m of d.towns ?? []) if (tv[m]) { f = plus(f ?? ZERO, tv[m]); delete tv[m]; }
      if (f) tv[`city:${d.name}`] = f;
    }
  }
  const tm = (k: string) => tv[k]?.[measure] ?? 0;
  const place = cityDot?.name ?? zoom;
  const placeFig = cityDot ? Object.values(tv).reduce(plus, plus(ZERO, cityOnly)) : zoom ? R[zoom] : undefined;
  const goCity = (n: string) => { setHover(null); setCity(n); };
  const keys = (e: React.KeyboardEvent, n: string) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(n); } };
  const isMoney = measure === "sales" || measure === "gp";

  if (totals.sales === 0 && !Object.keys(R).length) {
    return <p className="xd-quiet">No sales were posted in this period, so there is nowhere to show yet.</p>;
  }
  const [r1, r2, r3] = bySales;
  return (
    <>
      <section className="xd-hero">
        <p className="xd-headline">
          {r1 && <><strong>{r1[0]}</strong> brought in {share(r1[1].sales)}% of sales</>}
          {r2 && r3 ? <>; with <strong>{r2[0]}</strong> and <strong>{r3[0]}</strong> it is {share(r1[1].sales + r2[1].sales + r3[1].sales)}%.</> : "."}
        </p>
        <div className="xd-kpis">
          <div className="xd-kpi"><span className="xd-kpi-label">Net sales</span><span className="xd-kpi-value">{short(totals.sales)}</span><span className="xd-kpi-sub">MMK, {bySales.length} region{bySales.length === 1 ? "" : "s"}</span></div>
          <div className="xd-kpi"><span className="xd-kpi-label">Gross profit</span><span className="xd-kpi-value">{short(totals.gp)}</span><span className="xd-kpi-sub">{totals.sales ? ((totals.gp / totals.sales) * 100).toFixed(1) : "0.0"}% margin</span></div>
          <div className="xd-kpi"><span className="xd-kpi-label">Top region</span><span className="xd-kpi-value">{r1?.[0] ?? "—"}</span><span className="xd-kpi-sub">{r1 ? `${short(r1[1].sales)} · ${r1[1].invoices} invoices` : ""}</span></div>
          <div className="xd-kpi"><span className="xd-kpi-label">Not yet sold to</span><span className="xd-kpi-value">{unsold.length} region{unsold.length === 1 ? "" : "s"}</span><span className="xd-kpi-sub">{unsold.slice(0, 4).join(", ")}{unsold.length > 4 ? "…" : ""}</span></div>
        </div>
      </section>

      <section className="xd-sec mk">
        <header>
          <h2>{zoom ? `${cityDot ? `${place} city` : zoom}, by township` : "Where it sold"}</h2>
          <span>{cityDot ? `Esc to go back to ${zoom}` : zoom ? "Dots are cities of several townships; click one for its townships · Esc to go back" : `${period} · click a region to fly into its townships`}</span>
          <div className="mk-seg" role="radiogroup" aria-label="Measure"
               style={{ "--i": (Object.keys(MEASURES) as Measure[]).indexOf(measure) } as React.CSSProperties}>
            <i className="mk-seg-thumb" aria-hidden="true" />
            {(Object.keys(MEASURES) as Measure[]).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={m === measure} onClick={() => setMeasure(m)}>{MEASURES[m]}</button>
            ))}
          </div>
        </header>

        <div className="mk-body">
          <div className="mk-stage" ref={stage} onMouseLeave={() => setHover(null)}>
            {zoom && <button type="button" className="mk-back" onClick={back} disabled={phase !== "towns"}>← {cityDot ? zoom : "Myanmar"}</button>}

            {phase !== "flying" && <MapZoomControls z={z} className="mk-zoom" />}
            <svg className={`mk-svg${phase === "towns" ? " gone" : ""}${z.panning && phase === "country" ? " pan" : ""}`}
                 viewBox={phase === "country" ? z.viewBox : `${view.x} ${view.y} ${view.w} ${view.h}`} role="img" aria-label="Myanmar by region"
                 style={phase === "country" ? z.style : undefined} {...(phase === "country" ? z.handlers : {})}>
              {MM_REGIONS.map((r) => {
                const f = R[r.name];
                return (
                  <path key={r.name} ref={(el) => { paths.current[r.name] = el; }} d={r.d} fill={shade(f?.[measure] ?? 0, max)}
                        className={`${hover === r.name ? "on" : ""}${zoom && zoom !== r.name ? " dim" : ""}`}
                        tabIndex={phase === "country" ? 0 : -1} role="button" aria-label={`${r.name}: ${f ? kyat(f[measure]) : "no sales"}. Show its townships.`}
                        onMouseEnter={() => peek(r.name)} onFocus={() => peek(r.name)} onClick={() => open(r.name)} onKeyDown={(e) => keys(e, r.name)} />
                );
              })}
              <circle ref={(el) => { paths.current[MM_NAY_PYI_TAW.name] = el; }} cx={MM_NAY_PYI_TAW.x} cy={MM_NAY_PYI_TAW.y} r={7 / (phase === "country" ? z.k : 1)}
                      fill={shade(R[MM_NAY_PYI_TAW.name]?.[measure] ?? 0, max)} className={`mk-dot${hover === MM_NAY_PYI_TAW.name ? " on" : ""}`}
                      tabIndex={phase === "country" ? 0 : -1} role="button" aria-label={`Nay Pyi Taw. Show its townships.`}
                      onMouseEnter={() => peek(MM_NAY_PYI_TAW.name)} onClick={() => open(MM_NAY_PYI_TAW.name)} onKeyDown={(e) => keys(e, MM_NAY_PYI_TAW.name)} />
              {phase === "country" && ranked.slice(0, 3).map(([n]) => {
                const r = MM_REGIONS.find((x) => x.name === n);
                return r ? <text key={n} x={r.cx} y={r.cy} className="mk-label">{n}</text> : null;
              })}
            </svg>

            {phase === "towns" && file && (
              <svg ref={townSvg} className={`mk-svg mk-towns${z.panning ? " pan" : ""}`} viewBox={z.viewBox} role="img" aria-label={`${place} by township`} style={{ ...z.style, "--zk": zk } as React.CSSProperties} {...z.handlers}>
                {file.townships.map((t) => (
                  <path key={t.name} d={t.d} fill={shade(rm(t.name), townMax)} className={hover === t.name ? "on" : undefined} onMouseEnter={() => setHover(t.name)} />
                ))}
                {file.dots.filter((d) => d !== cityDot).map((d) => {
                  const opens = opensCity(d);
                  return (
                    <circle key={d.name} cx={d.x} cy={d.y} r={11 / zk} fill={shade(tm(`city:${d.name}`), townMax)} className={`mk-dot${hover === d.name ? " on" : ""}`}
                            onMouseEnter={() => setHover(d.name)} role={opens ? "button" : undefined} tabIndex={opens ? 0 : undefined}
                            aria-label={opens ? `${d.name} city. Show its townships.` : undefined}
                            onClick={opens ? () => goCity(d.name) : undefined}
                            onKeyDown={opens ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goCity(d.name); } } : undefined} />
                  );
                })}
                {Object.keys(tv).filter((n) => tm(n) > 0).sort((a, b) => tm(b) - tm(a)).slice(0, 4).map((n) => {
                  const nm = n.replace(/^city:/, "");
                  const t = file.townships.find((x) => x.name === nm), d = file.dots.find((x) => x.name === nm);
                  const at = t ? { x: t.cx, y: t.cy, my: t.my } : d ? { x: d.x, y: d.y - (d.my ? 34 : 18) / zk, my: d.my } : null;
                  return at ? (
                    <text key={n} x={at.x} y={at.y} className="mk-label">
                      <tspan x={at.x} dy={at.my ? "-0.4em" : 0}>{nm}</tspan>
                      {at.my && <tspan x={at.x} dy="1.45em" className="mk-label-my">{at.my}</tspan>}
                    </text>
                  ) : null;
                })}
              </svg>
            )}

            <div className="mk-legend" aria-hidden="true"><span>Less</span>{["var(--xh-0)", ...STEPS].map((c) => <i key={c} style={{ background: c }} />)}<span>More</span></div>
          </div>

          <div className="mk-side">
          <Spotlight data={data} measure={measure} hover={hover} zoom={zoom} place={place} placeFig={placeFig} level={tv} ranked={ranked} total={total}
                     my={file ? Object.fromEntries([...file.townships, ...file.dots].filter((x) => x.my).map((x) => [x.name, x.my!])) : {}} />
          <ol className="mk-rank">
            {(zoom ? Object.keys(tv).map((n) => [n.replace(/^city:/, ""), tm(n), n.startsWith("city:")] as const).sort((a, b) => b[1] - a[1])
                   : ranked.map(([n, f]) => [n, f[measure], false] as const)).map(([n, v, city], i, all) => (
              <li key={n} className={hover === n ? "on" : undefined} onMouseEnter={() => (zoom ? setHover(n) : peek(n))} onMouseLeave={() => setHover(null)} onClick={() => (!zoom ? open(n) : city && file?.dots.some((d) => d.name === n && opensCity(d)) ? goCity(n) : undefined)}>
                <span className="mk-rank-n">{i + 1}</span>
                <span className="mk-rank-name">{n}{city && <em> city</em>}</span>
                <span className="mk-rank-v">{isMoney ? short(v) : kyat(v)}</span>
                <span className="mk-rank-bar"><i style={{ width: `${Math.max(0, (v / (all[0]?.[1] || 1)) * 100)}%` }} /></span>
              </li>
            ))}
            {cityDot && cityOnly?.[measure] ? (
              <li className="mk-rank-none"><span className="mk-rank-n">·</span><span className="mk-rank-name">{cityDot.name}, no township</span><span className="mk-rank-v">{isMoney ? short(cityOnly[measure]) : kyat(cityOnly[measure])}</span></li>
            ) : null}
            {zoom && !cityDot && data.noTownship[zoom]?.[measure] ? (
              <li className="mk-rank-none"><span className="mk-rank-n">·</span><span className="mk-rank-name">No township on the customer</span><span className="mk-rank-v">{isMoney ? short(data.noTownship[zoom][measure]) : kyat(data.noTownship[zoom][measure])}</span></li>
            ) : null}
            {!zoom && R["No region"]?.sales ? (
              <li className="mk-rank-none"><span className="mk-rank-n">·</span><span className="mk-rank-name">No region on the customer</span><span className="mk-rank-v">{short(R["No region"][measure])}</span></li>
            ) : null}
          </ol>
          </div>
        </div>
        <p className="xd-note">Net sales by where each customer is, from posted invoices less returns. Shaded on a square-root scale. Boundaries: Natural Earth; townships: MIMU.</p>
      </section>
    </>
  );
}

/** A figure that counts to its new value rather than jumping (240 ms; at once when motion is reduced). */
function Count({ v, fmt }: { v: number; fmt: (n: number) => string }) {
  const [n, setN] = useState(v);
  const from = useRef(v);
  useEffect(() => {
    const a = from.current;
    if (a === v || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setN(v); from.current = v; return; }
    let raf = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / 240), e = 1 - Math.pow(1 - t, 3);
      setN(a + (v - a) * e);
      if (t < 1) raf = requestAnimationFrame(step); else from.current = v;
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); from.current = v; };
  }, [v]);
  return <>{fmt(n)}</>;
}

/**
 * The spotlight beside the map: the place under the pointer, or when nothing
 * is, the leading region (or, inside a region, the region itself). Its figure
 * in the chosen measure, its share and rank, the four numbers that matter,
 * and where inside it the money came from.
 */
function Spotlight({ data, measure, hover, zoom, place, placeFig, level, ranked, total, my }: {
  data: Markets; measure: Measure; hover: string | null; zoom: string | null;
  /** Inside a region: the place shown (the region or one of its cities), its figures and its places. */
  place: string | null; placeFig: MarketFig | undefined; level: Record<string, MarketFig>;
  ranked: [string, MarketFig][]; total: number; my: Record<string, string>;
}) {
  const R = data.regions;
  const isMoney = measure === "sales" || measure === "gp";
  const fmtM = (n: number) => (isMoney ? short(n) : kyat(n));
  const unit = `${isMoney ? "MMK " : ""}${MEASURES[measure].toLowerCase()}`;
  const towns = (region: string) => Object.entries(data.towns[region] ?? {})
    .map(([n, f]) => [n.replace(/^city:/, ""), f[measure]] as const).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);

  if (zoom) {
    const at = place ?? zoom;
    const list = Object.entries(level).map(([n, f]) => [n.replace(/^city:/, ""), f[measure]] as const).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const z = placeFig, regionV = z?.[measure] ?? 0;
    const i = hover ? list.findIndex(([n]) => n === hover) : -1;
    // Mandalay city shares its region's name: a place in the list is the place, not the region.
    const town = hover && (i >= 0 || hover !== at) ? { name: hover, v: i >= 0 ? list[i][1] : 0 } : null;
    const v = town ? town.v : regionV;
    const pct = regionV ? (v / regionV) * 100 : 0;
    return (
      <div className="mk-spot" aria-live="polite">
        <div className="mk-spot-in" key={town?.name ?? at}>
          <span className="mk-spot-eyebrow">{town ? (i >= 0 ? `#${i + 1} of ${list.length} places in ${at}` : `In ${at}`) : `${at} · all townships`}</span>
          <h3 className="mk-spot-name">{town?.name ?? at}</h3>
          {town && my[town.name] && <span className="mk-spot-my" lang="my">{my[town.name]}</span>}
          <p className="mk-spot-big"><Count v={v} fmt={(n) => kyat(Math.round(n))} /><small> {unit}</small></p>
          {town ? (
            <>
              <div className="mk-spot-share"><i style={{ width: `${Math.min(100, pct)}%` }} /></div>
              <p className="mk-spot-sub">{v ? `${pct.toFixed(1)}% of ${at}` : "No sales here yet"}</p>
            </>
          ) : (
            <>
              <Others f={z} measure={measure} />
              <p className="mk-spot-hint">Point at a township to see its share.</p>
            </>
          )}
        </div>
      </div>
    );
  }

  const name = hover ?? ranked[0]?.[0] ?? null;
  if (!name) return null;
  const f = R[name], rank = ranked.findIndex(([n]) => n === name);
  const v = f?.[measure] ?? 0, pct = total ? (v / total) * 100 : 0;
  const top = towns(name).slice(0, 3);
  return (
    <div className="mk-spot" aria-live="polite">
      <div className="mk-spot-in" key={name}>
        <span className="mk-spot-eyebrow">{f ? `#${rank + 1} of ${ranked.length} regions${hover ? "" : " · leading"}` : "No sales yet"}</span>
        <h3 className="mk-spot-name">{name}</h3>
        <p className="mk-spot-big"><Count v={v} fmt={(n) => kyat(Math.round(n))} /><small> {unit}</small></p>
        <div className="mk-spot-share"><i style={{ width: `${Math.min(100, pct)}%` }} /></div>
        <p className="mk-spot-sub">{pct.toFixed(1)}% of the total</p>
        <Others f={f} measure={measure} />
        {top.length > 0 && (
          <div className="mk-spot-towns">
            <span className="mk-spot-eyebrow">Where in {name}</span>
            {top.map(([n, t]) => (
              <div key={n} className="mk-spot-town">
                <span>{n}</span><b>{fmtM(t)}</b>
                <i style={{ width: `${(t / (top[0][1] || 1)) * 100}%` }} />
              </div>
            ))}
          </div>
        )}
        <p className="mk-spot-hint">Click the region to fly into its townships.</p>
      </div>
    </div>
  );
}

/** The four figures the big number is not: net sales, gross profit, margin, invoices, units, less the one shown. */
function Others({ f, measure }: { f: MarketFig | undefined; measure: Measure }) {
  const sales = f?.sales ?? 0, gp = f?.gp ?? 0;
  const all: [string, string, Measure | null][] = [
    ["Net sales", short(sales), "sales"], ["Gross profit", short(gp), "gp"],
    ["Margin", sales ? `${((gp / sales) * 100).toFixed(1)}%` : "—", null],
    ["Invoices", kyat(f?.invoices ?? 0), "invoices"], ["Units", kyat(f?.units ?? 0), "units"],
  ];
  return (
    <dl className="mk-spot-grid">
      {all.filter(([, , m]) => m !== measure).slice(0, 4).map(([l, v]) => <div key={l}><dt>{l}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}
