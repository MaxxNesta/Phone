import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { liveBoard, type Trip } from "@/lib/logistics";
import { driversCash } from "@/lib/cod";

export const metadata = { title: "Logistics" };

const money = (n: number) => Math.round(n).toLocaleString("en-US");
const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : money(n));
const greeting = (h: number) => (h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening");
const initials = (s: string) => s.replace(/^(Ko|Ma|U|Daw) /, "").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const ago = (iso: string) => { const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000); return m < 1 ? "now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
const FILL: Record<string, string> = { DELIVERED: "var(--hx-lime)", FAILED: "#F0C77E", PENDING: "url(#lgxh)" };

/** The van, side on: its cargo box holds one cell per stop, coloured by what happened there. */
function Van({ trip }: { trip: Trip }) {
  const n = Math.max(trip.stops.length, 1), cols = n > 9 ? 6 : n > 6 ? 5 : 4, rows = Math.ceil(n / cols);
  const bx = 214, by = 30, bw = 380, bh = 176, cw = (bw - 24) / cols, ch = (bh - 24) / rows;
  const soft = (a: number) => `color-mix(in srgb, var(--hx-forest-ink) ${a}%, transparent)`;
  const wheel = (x: number) => <g key={x} transform={`translate(${x} 232)`}><circle r="27" fill="#050606" /><circle r="12" fill="var(--hx-forest-sub)" opacity=".55" /></g>;
  return (
    <svg className="lgx-van" viewBox="0 0 620 268" role="img" aria-label={`${trip.vehicle ?? "Van"}: ${trip.stops.length} stops`}>
      <defs><pattern id="lgxh" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill={soft(6)} /><rect width="2.2" height="7" fill={soft(30)} /></pattern></defs>
      <rect x={bx} y={by} width={bw} height={bh} rx="18" fill={soft(7)} stroke={soft(28)} strokeWidth="2" />
      {trip.stops.map((s, i) => (
        <rect key={s.id} x={bx + 12 + (i % cols) * cw + 3} y={by + 12 + Math.floor(i / cols) * ch + 3} width={cw - 6} height={ch - 6} rx="8" fill={FILL[s.status]} stroke={s.status === "PENDING" ? soft(55) : "none"} strokeWidth="2">
          <title>{`${s.seq}. ${s.label}`}</title>
        </rect>
      ))}
      <path d="M44 214 L44 140 Q46 110 74 96 L150 66 Q168 60 186 62 L204 64 L204 214 Z" fill={soft(7)} stroke={soft(28)} strokeWidth="2" />
      <path d="M68 136 L78 108 Q84 96 98 92 L150 78 Q160 76 168 78 L168 136 Z" fill={soft(14)} />
      <rect x="32" y="204" width="570" height="18" rx="9" fill={soft(12)} />
      <rect x="36" y="168" width="14" height="10" rx="3" fill="var(--hx-lime)" />
      {[114, 476, 540].map(wheel)}
    </svg>
  );
}

/**
 * The Logistics dashboard (2026-12-01): today's trips, the van of the chosen
 * trip, how far the day has gone, the cash drivers hold, and where each
 * driver's phone was last seen.
 */
export default async function LogisticsHome({ searchParams }: { searchParams: Promise<{ trip?: string }> }) {
  const user = await requirePermission("settings.manage");
  const company = await getCompany();
  const withModule = company ? hasModule(company, "logistics") : false;
  const [board, cash, sp] = await Promise.all([liveBoard(user.companyId), driversCash(user.companyId), searchParams]);
  const trips = board.trips;
  const stops = trips.flatMap((t) => t.stops);
  const done = stops.filter((s) => s.status === "DELIVERED").length;
  const back = stops.filter((s) => s.status === "FAILED").length;
  const onRoad = trips.filter((t) => t.status === "DISPATCHED").length;
  const held = cash.reduce((a, d) => a + Number(d.held), 0);
  const toCollect = stops.filter((s) => s.status === "PENDING").reduce((a, s) => a + s.collect, 0);
  const pct = stops.length ? done / stops.length : 0;
  const trip = trips.find((t) => t.id === sp.trip) ?? trips.find((t) => t.status === "DISPATCHED") ?? trips[0];
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: process.env.DISPLAY_TZ ?? "Asia/Yangon" }).format(new Date()));

  return (
    <div className="hrx">
      <section className="hrx-hello">
        <div>
          <h1>{greeting(hour)}, {user.name.split(/\s+/)[0]}</h1>
          <div className="hrx-row">
            <span className="hrx-pill">{new Date(`${board.today}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</span>
            {withModule && <Link className="hrx-pill ink" href="/logistics/plan">Plan a route</Link>}
            {withModule && <Link className="hrx-pill" href="/logistics/live">Live map</Link>}
            <Link className="hrx-pill" href="/logistics/drivers">Drivers</Link>
          </div>
        </div>
        <div className="hrx-heads">
          <div><b>{stops.length}</b><span>Stops today</span></div>
          <div><b>{done}{stops.length > 0 && <em>{Math.round(pct * 100)}%</em>}</b><span>Done</span></div>
          <div><b>{onRoad}</b><span>On the road</span></div>
          <div><b>{back}</b><span>Not done</span></div>
        </div>
      </section>

      {!withModule && <div className="hrx-card"><span>Trips, the route planner and the live map come with the Logistics module (Standard and Advanced). Drivers and their cash work without it.</span></div>}

      <section className="lgx-grid">
        <article className="hrx-card forest span2">
          {trip ? <>
            <div className="hrx-cardhead"><span>{trip.no} · {trip.status === "DISPATCHED" ? "On the road" : trip.status === "CLOSED" ? "Back" : "Planned"}</span>
              <Link href={`/logistics/trips/${trip.id}`} className="hrx-go" aria-label="Open the trip">↗</Link></div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
              <div className="hrx-hero">{trip.stops.filter((s) => s.status !== "PENDING").length}<small> / {trip.stops.length} stops</small></div>
              <div className="hrx-foot" style={{ textAlign: "right" }}>{trip.driver ?? "No driver"}{trip.vehicle ? ` · ${trip.vehicle}` : ""}<br />{trip.departedAt ? `left ${new Date(trip.departedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: process.env.DISPLAY_TZ ?? "Asia/Yangon" })}` : "not left yet"}</div>
            </div>
            <Van trip={trip} />
            <div className="lgx-key"><span><i style={{ background: "var(--hx-lime)" }} />Done</span><span><i className="lgx-hatch" />To go</span><span><i style={{ background: "#F0C77E" }} />Not done</span></div>
            <nav className="lgx-trips" aria-label="Today's trips">
              {trips.map((t) => <Link key={t.id} href={`/logistics?trip=${t.id}`} className={t.id === trip.id ? "on" : undefined} aria-current={t.id === trip.id ? "true" : undefined}>{t.no} · {t.stops.filter((s) => s.status !== "PENDING").length}/{t.stops.length}</Link>)}
            </nav>
          </> : <>
            <div className="hrx-cardhead"><span>No trip today</span></div>
            <div className="hrx-hero">0<small> trips</small></div>
            <span className="hrx-foot">Plan one on the map: pick customers or drop pins, optimize, save. Then connect the driver&apos;s phone from Drivers.</span>
            {withModule && <Link className="hrx-pill" href="/logistics/plan" style={{ alignSelf: "flex-start" }}>Plan a route</Link>}
          </>}
        </article>

        <article className="hrx-card center">
          <div className="hrx-cardhead"><span>Today&apos;s stops</span>{withModule && <Link href="/logistics/live" className="hrx-go" aria-label="Open the live map">↗</Link>}</div>
          <div className="hrx-ring" style={{ ["--p" as string]: pct }}>
            <svg viewBox="0 0 170 170" aria-hidden="true"><circle cx="85" cy="85" r="70" className="t" pathLength={100} />{pct > 0 && <circle cx="85" cy="85" r="70" className="f" pathLength={100} />}</svg>
            <div><b>{Math.round(pct * 100)}%</b><span>done</span></div>
          </div>
          <span className="hrx-sub">{toCollect > 0 ? `${short(toCollect)} still to collect` : "Nothing left to collect"}</span>
        </article>

        <article className="hrx-card">
          <div className="hrx-cardhead"><span>Cash with drivers</span>{held > 0 && <span className="hrx-chip lime">{short(held)}</span>}</div>
          <div className="hrx-list">
            {cash.length === 0 && <span className="hrx-sub">No driver holds cash.</span>}
            {cash.slice(0, 5).map((d, i) => (
              <div key={d.driverId} className="hrx-person">
                <span className={`hrx-av ${["honey", "peri", "sage"][i % 3]}`}>{initials(d.driver)}</span>
                <span><b>{d.driver}</b><small>{d.collections.length} receipt{d.collections.length === 1 ? "" : "s"}</small></span>
                <b>{money(Number(d.held))}</b>
              </div>
            ))}
          </div>
          <Link href="/receivables/drivers" className="hrx-more">Receive cash</Link>
        </article>
      </section>

      <section className="hrx-split">
        <article className="hrx-card flush wide">
          <div className="hrx-cardhead pad"><span className="hrx-h2">Today&apos;s stops</span>{withModule && <Link className="hrx-pill sm" href="/logistics/trips">All trips</Link>}</div>
          <div className="hrx-scroll">
            <table className="hrx-table">
              <thead><tr><th>Trip</th><th>Stop</th><th>Customer or place</th><th>Driver</th><th className="r">To collect</th><th className="r">Status</th></tr></thead>
              <tbody>
                {stops.length === 0 && <tr><td colSpan={6} className="hrx-sub">No stops today.</td></tr>}
                {trips.flatMap((t) => t.stops.map((s) => (
                  <tr key={s.id}>
                    <td><Link href={`/logistics/trips/${t.id}`}>{t.no}</Link></td><td>{s.seq}</td>
                    <td>{s.label}{s.docNo ? <span className="hrx-sub"> · {s.docNo}</span> : null}</td><td>{t.driver ?? "—"}</td>
                    <td className="r">{s.collect ? money(s.collect) : "—"}</td>
                    <td className="r"><span className={`hrx-chip ${s.status === "DELIVERED" ? "ok" : s.status === "FAILED" ? "wait" : s.arrivedAt ? "lime" : "past"}`}>
                      {s.status === "DELIVERED" ? "Done" : s.status === "FAILED" ? "Not done" : s.arrivedAt ? "Arrived" : "To go"}</span></td>
                  </tr>
                )))}
              </tbody>
            </table>
          </div>
        </article>
        <div className="hrx-col">
          <article className="hrx-card">
            <div className="hrx-cardhead"><span>Phones</span>{withModule && <Link href="/logistics/live" className="hrx-go" aria-label="Open the live map">↗</Link>}</div>
            <div className="hrx-list">
              {board.drivers.length === 0 && <span className="hrx-sub">No driver phone has sent a position today.</span>}
              {board.drivers.map((d) => (
                <div key={d.id} className="hrx-person">
                  <span className={`lgx-dot${Date.now() - new Date(d.at).getTime() < 120_000 ? "" : " stale"}`} aria-hidden="true" />
                  <span><b>{d.name}</b><small>{ago(d.at)}{d.speed != null ? ` · ${Math.round(d.speed * 3.6)} km/h` : ""}</small></span>
                </div>
              ))}
            </div>
          </article>
        </div>
      </section>
    </div>
  );
}
