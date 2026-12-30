import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { todayLocal } from "./format";
import { near } from "./route-math";
import { carriedMany } from "./delivery-slip";
import { boardParcels, confirmHandover, confirmReceived, notHome, refused, driversCash } from "./cod";
import { postOnce } from "./idempotency";
import type { DriverPhone } from "./driver-api";

/**
 * Logistics on the map (2026-12-01, 0247): the driver phone's day, its GPS
 * points, what happened at each stop, and what the office's live map and
 * route planner read. Money and stock move only through lib/cod.ts (cash on
 * delivery) or the trip-stop rule the office already uses; a stop that is a
 * customer visit or a place posts nothing.
 */

const num = (v: unknown) => (v == null ? null : Number(v));

export type StopKind = "COD" | "DELIVERY" | "VISIT" | "PLACE";
export type TripStop = {
  id: string; seq: number; status: "PENDING" | "DELIVERED" | "FAILED"; arrivedAt: string | null; deliveredAt: string | null;
  reason: string | null; kind: StopKind; label: string; address: string | null; phone: string | null;
  lat: number | null; lng: number | null; partnerId: string | null; pinned: boolean;
  docId: string | null; docNo: string | null; instruction: string | null; collect: number;
};
export type Trip = {
  id: string; no: string; date: string; status: "PLANNED" | "DISPATCHED" | "CLOSED" | "CANCELLED";
  driverId: string | null; driver: string | null; vehicleId: string | null; vehicle: string | null; locationId: string | null;
  start: { name: string; lat: number; lng: number } | null; departedAt: string | null; stops: TripStop[];
};

/** Trips with their stops, where each stop is, and what the driver is told there. */
export async function tripsWithStops(co: string, where: ReturnType<typeof sql>): Promise<Trip[]> {
  const trips = await sql`
    select t.id, t.trip_no, t.trip_date::text as date, t.status, t.driver_id, t.vehicle_id, t.location_id, t.departed_at,
           d.name as driver, coalesce(v.plate_no, v.code) as vehicle,
           l.name as start_name, l.truck_lat as start_lat, l.truck_lng as start_lng
      from delivery_trip t
      left join driver d on d.id = t.driver_id
      left join vehicle v on v.id = t.vehicle_id
      left join location l on l.id = coalesce(t.location_id, (select id from location where company_id = ${co} and truck_lat is not null order by code limit 1))
     where t.company_id = ${co} and ${where}
     order by t.status = 'DISPATCHED' desc, t.trip_date, t.trip_no`;
  if (!trips.length) return [];
  const stops = await sql`
    select s.id, s.trip_id, s.seq, s.status, s.arrived_at, s.delivered_at, s.failure_reason, s.place_name,
           s.document_id, doc.doc_no, doc.doc_type,
           coalesce((select i.ar_on_handover from document i join location b on b.id = doc.to_location_id and b.transit_for = 'CUSTOMER' where i.id = doc.source_document_id), false) as cod,
           p.id as partner_id, coalesce(doc.recipient, p.name) as partner, p.phone,
           coalesce(doc.ship_to, concat_ws(', ', nullif(p.address, ''), nullif(p.township, ''), nullif(p.city, ''))) as address,
           coalesce(s.geo_lat, p.geo_lat) as lat, coalesce(s.geo_lng, p.geo_lng) as lng, p.geo_lat is not null as pinned
      from delivery_trip_stop s
      left join document doc on doc.id = s.document_id
      left join business_partner p on p.id = coalesce(s.partner_id, doc.partner_id)
     where s.trip_id = any(${trips.map((t) => t.id)}::uuid[])
     order by s.seq`;
  const told = await carriedMany(co, stops.flatMap((s) => (s.document_id ? [String(s.document_id)] : [])));
  return trips.map((t) => ({
    id: t.id, no: t.trip_no, date: t.date, status: t.status, driverId: t.driver_id, driver: t.driver, vehicleId: t.vehicle_id, vehicle: t.vehicle, locationId: t.location_id,
    departedAt: t.departed_at ? new Date(t.departed_at).toISOString() : null,
    start: t.start_lat != null ? { name: t.start_name, lat: Number(t.start_lat), lng: Number(t.start_lng) } : null,
    stops: stops.filter((s) => s.trip_id === t.id).map((s) => {
      const c = s.document_id ? told.get(String(s.document_id)) : undefined;
      const kind: StopKind = s.document_id ? (s.cod ? "COD" : "DELIVERY") : s.partner_id ? "VISIT" : "PLACE";
      return {
        id: s.id, seq: s.seq, status: s.status, reason: s.failure_reason,
        arrivedAt: s.arrived_at ? new Date(s.arrived_at).toISOString() : null,
        deliveredAt: s.delivered_at ? new Date(s.delivered_at).toISOString() : null,
        kind, label: s.partner ?? s.place_name ?? "Stop", address: s.address || null, phone: s.phone ?? null,
        lat: num(s.lat), lng: num(s.lng), partnerId: s.partner_id ?? null, pinned: Boolean(s.pinned),
        docId: s.document_id ?? null, docNo: s.doc_no ?? null,
        instruction: c?.instruction ?? (kind === "VISIT" ? "Visit · nothing to collect" : kind === "PLACE" ? "Stop here" : null),
        collect: c?.parcel && c.state !== "DONE" && c.state !== "REFUSED" ? Number(c.parcel.collectNow ?? 0) : 0,
      };
    }),
  }));
}

/** The driver phone's day: open trips up to today (and today's closed ones), and the cash the driver holds. */
export async function driverDay(p: DriverPhone) {
  const today = todayLocal();
  const trips = await tripsWithStops(p.co, sql`t.driver_id = ${p.driver.id}
    and ((t.status in ('PLANNED', 'DISPATCHED') and t.trip_date <= ${today}::date + 1) or (t.status = 'CLOSED' and t.trip_date = ${today}::date))`);
  const cash = (await driversCash(p.co)).find((d) => d.driverId === p.driver.id);
  return { today, company: p.companyName, driver: p.driver, trips, cashHeld: cash ? Number(cash.held) : 0 };
}

async function ownTrip(p: DriverPhone, tripId: string) {
  const [t] = await sql`select id, status from delivery_trip where id = ${tripId} and company_id = ${p.co} and driver_id = ${p.driver.id}`;
  if (!t) throw new Error("That trip is not yours.");
  return t as { id: string; status: string };
}

/** On the road: a planned trip becomes dispatched when its driver sets off. */
export async function startTrip(p: DriverPhone, tripId: string) {
  const t = await ownTrip(p, tripId);
  if (t.status === "CLOSED" || t.status === "CANCELLED") throw new Error(`This trip is ${t.status.toLowerCase()}.`);
  await sql`update delivery_trip set status = 'DISPATCHED', departed_at = coalesce(departed_at, now()) where id = ${tripId} and status in ('PLANNED', 'DISPATCHED')`;
}

/** Back at the shop: refused while a stop is unanswered, as in the office. */
export async function finishTrip(p: DriverPhone, tripId: string) {
  await ownTrip(p, tripId);
  const [{ n }] = await sql`select count(*)::int as n from delivery_trip_stop where trip_id = ${tripId} and status = 'PENDING'`;
  if (n > 0) throw new Error(`${n} stop${n === 1 ? " is" : "s are"} still open. Answer each one first.`);
  await sql`update delivery_trip set status = 'CLOSED', closed_at = now() where id = ${tripId} and status = 'DISPATCHED'`;
}

export type Ping = { at: number; lat: number; lng: number; accuracy?: number | null; speed?: number | null; heading?: number | null };

/**
 * GPS points from the phone, oldest first, up to 300 a call (a phone that was
 * offline sends what it kept). Points older than a day or from the future are
 * dropped. A pending stop the phone came within reach of is marked arrived.
 */
export async function recordPings(p: DriverPhone, tripId: string | null, points: Ping[]) {
  if (tripId) await ownTrip(p, tripId);
  const now = Date.now();
  const ok = points.slice(0, 300).filter((x) =>
    Number.isFinite(x.lat) && Number.isFinite(x.lng) && Math.abs(x.lat) <= 90 && Math.abs(x.lng) <= 180
    && Number.isFinite(x.at) && x.at > now - 86_400_000 && x.at < now + 300_000);
  if (!ok.length) return { saved: 0, arrived: [] as string[] };
  const fin = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  await sql`insert into driver_ping ${sql(ok.map((x) => ({
    company_id: p.co, driver_id: p.driver.id, device_id: p.deviceId || null, trip_id: tripId,
    at: new Date(x.at), lat: Math.round(x.lat * 1e6) / 1e6, lng: Math.round(x.lng * 1e6) / 1e6,
    accuracy_m: fin(x.accuracy), speed_mps: fin(x.speed), heading: fin(x.heading),
  })))}`;
  const arrived: string[] = [];
  if (tripId) {
    const open = await sql`
      select s.id, coalesce(s.geo_lat, bp.geo_lat)::float as lat, coalesce(s.geo_lng, bp.geo_lng)::float as lng
        from delivery_trip_stop s left join document d on d.id = s.document_id
        left join business_partner bp on bp.id = coalesce(s.partner_id, d.partner_id)
       where s.trip_id = ${tripId} and s.status = 'PENDING' and s.arrived_at is null and coalesce(s.geo_lat, bp.geo_lat) is not null`;
    for (const s of open) {
      const hit = ok.find((x) => near({ lat: x.lat, lng: x.lng }, { lat: s.lat, lng: s.lng }, x.accuracy ?? 0));
      if (hit) { await sql`update delivery_trip_stop set arrived_at = ${new Date(hit.at)} where id = ${s.id} and arrived_at is null`; arrived.push(s.id); }
    }
  }
  return { saved: ok.length, arrived };
}

/**
 * What happened at a stop, from the driver's phone. Cash on delivery goes
 * through the same rule as the invoice screen: handed over means the amount
 * shown was collected in cash and is now with this driver. A parcel on credit,
 * paid or free is received by the customer as the driver presses it, and its
 * sale posts then (0300). A visit or a place is answered like the trip sheet.
 */
export async function answerStop(p: DriverPhone, input: { stopId: string; outcome: "DONE" | "NOT_HOME" | "REFUSED"; reason?: string; key?: string | null }) {
  const [s] = await sql`
    select s.id, s.status, s.document_id, t.status as trip_status, d.doc_type, d.source_document_id, d.driver_id, d.courier_id,
           exists (select 1 from location b where b.id = d.to_location_id and b.transit_for = 'CUSTOMER') as parcel,
           coalesce((select i.ar_on_handover from document i where i.id = d.source_document_id), false) as cod
      from delivery_trip_stop s join delivery_trip t on t.id = s.trip_id left join document d on d.id = s.document_id
     where s.id = ${input.stopId} and t.company_id = ${p.co} and t.driver_id = ${p.driver.id}`;
  if (!s) throw new Error("That stop is not on your trips.");
  if (s.trip_status === "CLOSED" || s.trip_status === "CANCELLED") throw new Error("This trip is finished.");
  if (s.status !== "PENDING" && input.outcome === "DONE" && s.status === "DELIVERED") return { already: true };
  const reason = (input.reason ?? "").trim() || (input.outcome === "NOT_HOME" ? "Nobody there" : input.outcome === "REFUSED" ? "Customer refused" : "");

  if (s.parcel) {
    if (s.courier_id || (s.driver_id && s.driver_id !== p.driver.id)) throw new Error("These goods were sent with someone else. Ask the office.");
    if (input.outcome === "DONE") {
      await postOnce(p.co, input.key ? `drv:${input.key}` : null, async (tx) => {
        if (!s.cod) return confirmReceived(tx, { companyId: p.co, parcelId: s.document_id, docDate: todayLocal() });
        const r = await confirmHandover(tx, { companyId: p.co, parcelId: s.document_id, docDate: todayLocal(), payment: { to: "DRIVER", amount: "DUE" } });
        return { id: r.delivery.id, docNo: r.delivery.docNo };
      });
    } else await sql.begin((tx) => (input.outcome === "NOT_HOME" ? notHome : refused)(tx, { companyId: p.co, parcelId: s.document_id, reason }));
    return { ok: true };
  }
  if (input.outcome === "DONE" && s.doc_type === "DELIVERY") {
    await sql`insert into dispatch_event (company_id, parcel_id, invoice_id, kind)
              select ${p.co}, ${s.document_id}, ${s.source_document_id}, 'DELIVERED'
               where not exists (select 1 from dispatch_event where parcel_id = ${s.document_id} and kind = 'DELIVERED')`;
  }
  const failed = input.outcome !== "DONE";
  await sql`update delivery_trip_stop
               set status = ${failed ? "FAILED" : "DELIVERED"}, delivered_at = ${failed ? null : sql`now()`},
                   failure_reason = ${failed ? (input.outcome === "REFUSED" ? `Refused: ${reason}` : reason) : null}
             where id = ${s.id}`;
  return { ok: true };
}

/**
 * What waits on a trip must be this company's, and sent with the trip's own
 * driver: the cash goes to whoever the goods were sent with. Every way of
 * putting goods on a trip calls this before its transaction ends.
 */
export async function checkTripGoods(tx: TransactionSql, tripId: string) {
  const [bad] = await tx`
    select d.doc_no, d.company_id <> t.company_id as foreign, coalesce(dr.name, c.name) as name, d.courier_id is not null as courier
      from delivery_trip t join delivery_trip_stop s on s.trip_id = t.id join document d on d.id = s.document_id
      left join driver dr on dr.id = d.driver_id left join business_partner c on c.id = d.courier_id
     where t.id = ${tripId} and s.status = 'PENDING'
       and (d.company_id <> t.company_id or d.courier_id is not null or (d.driver_id is not null and d.driver_id is distinct from t.driver_id))
     limit 1`;
  if (!bad) return;
  if (bad.foreign) throw new Error("That delivery no longer exists.");
  throw new Error(bad.courier ? `${bad.doc_no} was sent with the courier ${bad.name}. Take it off this trip.`
    : `${bad.doc_no} was sent with ${bad.name}. Choose ${bad.name} for this trip, or take it off.`);
}

/** The driver at the door pins a customer who has no pin yet. */
export async function pinFromDriver(p: DriverPhone, stopId: string, lat: number, lng: number) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error("No GPS fix yet.");
  const [s] = await sql`
    select bp.id, bp.geo_lat from delivery_trip_stop s join delivery_trip t on t.id = s.trip_id
      left join document d on d.id = s.document_id left join business_partner bp on bp.id = coalesce(s.partner_id, d.partner_id)
     where s.id = ${stopId} and t.company_id = ${p.co} and t.driver_id = ${p.driver.id}`;
  if (!s?.id) throw new Error("This stop is not a customer.");
  if (s.geo_lat != null) throw new Error("This customer already has a pin. The office can move it.");
  await sql`update business_partner set geo_lat = ${Math.round(lat * 1e6) / 1e6}, geo_lng = ${Math.round(lng * 1e6) / 1e6},
                   geo_source = 'DRIVER', geo_at = now() where id = ${s.id} and geo_lat is null`;
}

// --------------------------------------------------------------- office --

/** The live map: each driver's last position today, open trips, and their trails. */
export async function liveBoard(co: string) {
  const today = todayLocal();
  const [drivers, trips] = await Promise.all([
    sql`select distinct on (pg.driver_id) pg.driver_id, d.name, pg.lat::float, pg.lng::float, pg.at, pg.accuracy_m, pg.speed_mps, pg.trip_id
          from driver_ping pg join driver d on d.id = pg.driver_id
         where pg.company_id = ${co} and pg.at > now() - interval '12 hours'
         order by pg.driver_id, pg.at desc`,
    tripsWithStops(co, sql`(t.status = 'DISPATCHED' or t.trip_date = ${today}::date) and t.status <> 'CANCELLED'`),
  ]);
  const ids = trips.filter((t) => t.status !== "PLANNED").map((t) => t.id);
  // Trails thinned to at most ~400 points a trip, always keeping the latest.
  const trail = ids.length ? await sql`
    select trip_id, lat::float, lng::float from (
      select trip_id, lat, lng, at, row_number() over w as i, count(*) over (partition by trip_id) as n
        from driver_ping where trip_id = any(${ids}::uuid[]) window w as (partition by trip_id order by at)) x
     where (i - 1) % greatest(1, n / 400) = 0 or i = n order by trip_id, at` : [];
  return {
    today,
    drivers: drivers.map((d) => ({ id: d.driver_id as string, name: d.name as string, lat: d.lat as number, lng: d.lng as number,
      at: new Date(d.at).toISOString(), accuracy: num(d.accuracy_m), speed: num(d.speed_mps), tripId: (d.trip_id as string) ?? null })),
    trips,
    trails: Object.fromEntries(ids.map((id) => [id, trail.filter((r) => r.trip_id === id).map((r) => [r.lat as number, r.lng as number] as [number, number])])),
  };
}

/** What the route planner needs: open trips, customers with or without pins, drivers, vans, shops. */
export async function plannerData(co: string) {
  const today = todayLocal();
  const [trips, customers, drivers, vehicles, shops, board] = await Promise.all([
    tripsWithStops(co, sql`t.status in ('PLANNED', 'DISPATCHED')`),
    sql`select id, code, name, township, city, address, phone, geo_lat::float as lat, geo_lng::float as lng
          from business_partner where company_id = ${co} and is_customer and is_active and not is_courier order by name`,
    sql`select id, code, name from driver where company_id = ${co} and is_active order by name`,
    sql`select id, code, plate_no from vehicle where company_id = ${co} and is_active order by code`,
    // A truck leaves from a branch or a warehouse, never from a bin that only holds goods on their way or set aside.
    sql`select id, code, name, truck_lat::float as lat, truck_lng::float as lng from location
         where company_id = ${co} and is_active and not is_transit and not is_quarantine order by truck_lat is null, code`,
    boardParcels(co, today),
  ]);
  // Delivery decides who carries what; the planner only puts it in order. Not a courier's, and not on another open trip.
  const planned = new Set(trips.flatMap((t) => t.stops.flatMap((s) => (s.docId ? [s.docId] : []))));
  const deliveries: PlannerDelivery[] = board
    .filter((p) => (p.state === "OUT" || p.state === "NOT_HOME") && p.collector?.kind !== "COURIER" && !planned.has(p.id))
    .map((p) => ({ id: p.id, no: p.no, date: p.date, driverId: p.collector?.id ?? null, customerId: p.customerId, customer: p.customer,
      goods: p.lines.map((l) => `${l.counted} ${l.name}`).join(", "), collect: p.cod ? p.collectNow : 0 }));
  return { trips, customers: customers as unknown as PlannerCustomer[], drivers, vehicles, shops, deliveries, today };
}
export type PlannerDelivery = { id: string; no: string; date: string; driverId: string | null; customerId: string; customer: string; goods: string; collect: number };
export type PlannerCustomer = { id: string; code: string; name: string; township: string | null; city: string | null; address: string | null; phone: string | null; lat: number | null; lng: number | null };
