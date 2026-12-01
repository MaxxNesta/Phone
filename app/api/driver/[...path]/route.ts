import { reply, refuse, CORS, peekDriver, pairDriver, driverPhoneFrom } from "@/lib/driver-api";
import { driverDay, startTrip, finishTrip, recordPings, answerStop, pinFromDriver, type Ping } from "@/lib/logistics";

/**
 * The driver phone's API (2026-12-01), shaped like /api/staff. Every call but
 * peek and pair carries the phone's key and acts as its driver only.
 *
 *   POST peek    { code }                         → { company, name }
 *   POST pair    { code, name, platform }         → { key, company, driver }
 *   GET  me                                       → today's trips with stops, cash held
 *   POST start   { tripId }                       → trip on the road
 *   POST finish  { tripId }                       → trip closed (every stop answered)
 *   POST ping    { tripId?, points: [{ at, lat, lng, accuracy, speed, heading }] }
 *   POST stop    { stopId, outcome: DONE|NOT_HOME|REFUSED, reason?, key? }
 *   POST pin     { stopId, lat, lng }             → the customer's map pin, if it has none
 */

type Ctx = { params: Promise<{ path: string[] }> };
const body = async (req: Request) => { try { return (await req.json()) as Record<string, unknown>; } catch { return {}; } };
const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
const ip = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
const NOT_CONNECTED = "This phone is not connected. Scan a new code from the office.";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function GET(req: Request, ctx: Ctx) {
  const route = (await ctx.params).path.join("/");
  const p = await driverPhoneFrom(req);
  if (!p) return refuse(NOT_CONNECTED, 401);
  try {
    if (route === "me") return reply(await driverDay(p));
    return refuse("Not found", 404);
  } catch (e) { return refuse(e instanceof Error ? e.message : String(e)); }
}

export async function POST(req: Request, ctx: Ctx) {
  const route = (await ctx.params).path.join("/");
  const b = await body(req);
  try {
    if (route === "peek") return reply(await peekDriver(s(b.code), ip(req)));
    if (route === "pair") {
      const key = await pairDriver(s(b.code), s(b.name) || "Phone", s(b.platform) || null, ip(req));
      const p = await driverPhoneFrom(new Request(req.url, { headers: { authorization: `Bearer ${key}` } }));
      return reply({ key, company: p?.companyName, driver: p?.driver.name });
    }
    const p = await driverPhoneFrom(req);
    if (!p) return refuse(NOT_CONNECTED, 401);
    if (route === "start") { await startTrip(p, s(b.tripId)); return reply({ ok: true }); }
    if (route === "finish") { await finishTrip(p, s(b.tripId)); return reply({ ok: true }); }
    if (route === "ping") {
      const pts = Array.isArray(b.points) ? (b.points as Record<string, unknown>[]) : [];
      const points: Ping[] = pts.map((x) => ({ at: n(x.at), lat: n(x.lat), lng: n(x.lng), accuracy: n(x.accuracy), speed: n(x.speed), heading: n(x.heading) }));
      return reply(await recordPings(p, s(b.tripId) || null, points));
    }
    if (route === "stop") {
      const outcome = (["DONE", "NOT_HOME", "REFUSED"] as const).find((o) => o === s(b.outcome));
      if (!outcome) return refuse("Say what happened: handed over, not home or refused.");
      return reply(await answerStop(p, { stopId: s(b.stopId), outcome, reason: s(b.reason), key: s(b.key).slice(0, 80) || null }));
    }
    if (route === "pin") { await pinFromDriver(p, s(b.stopId), n(b.lat), n(b.lng)); return reply({ ok: true }); }
    return refuse("Not found", 404);
  } catch (e) { return refuse(e instanceof Error ? e.message : String(e)); }
}
