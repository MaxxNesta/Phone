"use server";

import QRCode from "qrcode";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requirePermission } from "./auth";
import { sql } from "./db";
import { issueDriverCode } from "./driver-api";
import { liveBoard } from "./logistics";
import type { PhoneCode } from "./hr-actions";
import type { ActionResult } from "./actions";

/**
 * The office side of Logistics on the map (2026-12-01): connect a driver's
 * phone, pin customers, save a planned trip, and the live map's refresh.
 * Logistics pages need settings.manage (PAGE_PERMISSIONS "/logistics").
 */

const fin = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const geo = (lat: number, lng: number) => {
  if (!fin(lat) || !fin(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error("That is not a place on the map.");
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
};

/** A ten-minute code and QR that connect a phone to this driver (the staff app's pairing, 0245/0247). */
export async function issueDriverPhoneCode(driverId: string): Promise<PhoneCode> {
  const user = await requirePermission("settings.manage");
  try {
    const [d] = await sql`select is_active from driver where id = ${driverId} and company_id = ${user.companyId}`;
    if (!d?.is_active) return { error: "Only an active driver can connect a phone." };
    const code = await issueDriverCode(user.companyId, driverId, user.id);
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
    const proto = h.get("x-forwarded-proto") ?? (host.startsWith("127.0.0.1") || host.startsWith("localhost") ? "http" : "https");
    // The code rides after "#": browsers never send it to the server.
    const payload = `${proto}://${host}/driver#code=${code}`;
    const qr = await QRCode.toString(payload, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return { ok: true, code, qr, payload };
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

export async function revokeDriverPhone(deviceId: string): Promise<ActionResult> {
  const user = await requirePermission("settings.manage");
  const [d] = await sql`update driver_device set revoked_at = now(), revoked_by = ${user.id}
                         where id = ${deviceId} and company_id = ${user.companyId} and revoked_at is null returning driver_id`;
  if (!d) return { error: "That phone is already disconnected." };
  revalidatePath(`/logistics/drivers/${d.driver_id}`);
  return { ok: true };
}

/** Where a truck sets off from: a branch or warehouse's own pin for trips, apart from the one staff clock in at. */
export async function setStartPin(locationId: string, lat: number, lng: number): Promise<ActionResult> {
  const user = await requirePermission("settings.manage");
  try {
    const g = geo(lat, lng);
    const [l] = await sql`update location set truck_lat = ${g.lat}, truck_lng = ${g.lng}
                           where id = ${locationId} and company_id = ${user.companyId} and not is_transit and not is_quarantine returning id`;
    if (!l) return { error: "That branch or warehouse no longer exists." };
    return { ok: true };
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

/** Where a customer is, set from the office map. null clears it. */
export async function setCustomerPin(partnerId: string, lat: number | null, lng: number | null): Promise<ActionResult> {
  const user = await requirePermission("settings.manage");
  try {
    const g = lat == null || lng == null ? null : geo(lat, lng);
    const [p] = await sql`update business_partner
                             set geo_lat = ${g?.lat ?? null}, geo_lng = ${g?.lng ?? null}, geo_source = ${g ? "OFFICE" : null}, geo_at = ${g ? sql`now()` : null}
                           where id = ${partnerId} and company_id = ${user.companyId} returning id`;
    if (!p) return { error: "That customer no longer exists." };
    return { ok: true };
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

export type PlanItem =
  | { stopId: string }
  | { partnerId: string }
  | { documentId: string }
  | { place: string; lat: number; lng: number };

/**
 * Save a trip from the planner: a new trip, or an open one rewritten in the
 * new order. A stop already answered stays a record of the journey and may
 * not be dropped; unanswered stops left off the plan are removed.
 */
export async function saveTripPlan(input: {
  tripId: string | null; date: string; driverId: string | null; vehicleId: string | null; locationId: string | null; items: PlanItem[];
}): Promise<{ ok: true; tripId: string; tripNo: string } | { error: string }> {
  const user = await requirePermission("settings.manage");
  const co = user.companyId;
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { error: "Choose the trip's date." };
    if (!input.items.length) return { error: "Add at least one stop." };
    const out = await sql.begin(async (tx) => {
      let id = input.tripId, no = "";
      if (input.locationId) {
        const [l] = await tx`select id from location where id = ${input.locationId} and company_id = ${co}`;
        if (!l) throw new Error("Choose where the truck starts.");
      }
      if (id) {
        const [t] = await tx`select trip_no, status from delivery_trip where id = ${id} and company_id = ${co} for update`;
        if (!t) throw new Error("That trip no longer exists.");
        if (t.status === "CLOSED" || t.status === "CANCELLED") throw new Error(`A ${String(t.status).toLowerCase()} trip cannot be planned again.`);
        no = t.trip_no;
        await tx`update delivery_trip set trip_date = ${input.date}::date, driver_id = ${input.driverId}, vehicle_id = ${input.vehicleId},
                        location_id = coalesce(${input.locationId}, location_id) where id = ${id}`;
      } else {
        const [{ n }] = await tx`select fn_next_document_no(${co}, 'DELIVERY_TRIP', ${input.date}::date) as n`;
        const [t] = await tx`insert into delivery_trip (company_id, trip_no, trip_date, location_id, vehicle_id, driver_id, note)
                             values (${co}, ${n}, ${input.date}::date, ${input.locationId}, ${input.vehicleId}, ${input.driverId}, 'Planned on the map')
                             returning id`;
        id = t.id as string; no = n as string;
      }
      const keep = input.items.flatMap((i) => ("stopId" in i ? [i.stopId] : []));
      const [answered] = await tx`select count(*)::int as n from delivery_trip_stop
                                   where trip_id = ${id} and status <> 'PENDING' and not (id = any(${keep}::uuid[]))`;
      if (answered.n > 0) throw new Error("A stop that already has an answer stays on the trip.");
      await tx`delete from delivery_trip_stop where trip_id = ${id} and status = 'PENDING' and not (id = any(${keep}::uuid[]))`;
      // The deferred unique on (trip_id, seq) lets the numbers swap inside this transaction.
      for (const [i, it] of input.items.entries()) {
        const seq = i + 1;
        if ("stopId" in it) {
          const r = await tx`update delivery_trip_stop set seq = ${seq} where id = ${it.stopId} and trip_id = ${id} returning id`;
          if (!r.length) throw new Error("A stop on the plan is no longer on this trip. Reload the planner.");
        } else if ("partnerId" in it) {
          const [p] = await tx`select id from business_partner where id = ${it.partnerId} and company_id = ${co}`;
          if (!p) throw new Error("A customer on the plan no longer exists.");
          await tx`insert into delivery_trip_stop (trip_id, seq, partner_id) values (${id}, ${seq}, ${it.partnerId})`;
        } else if ("documentId" in it) {
          const [d] = await tx`select id from document where id = ${it.documentId} and company_id = ${co} and status = 'POSTED'`;
          if (!d) throw new Error("A delivery on the plan is no longer posted.");
          await tx`insert into delivery_trip_stop (trip_id, seq, document_id) values (${id}, ${seq}, ${it.documentId})`;
        } else {
          const g = geo(it.lat, it.lng);
          const name = it.place.trim().slice(0, 80) || `Pin ${seq}`;
          await tx`insert into delivery_trip_stop (trip_id, seq, place_name, geo_lat, geo_lng) values (${id}, ${seq}, ${name}, ${g.lat}, ${g.lng})`;
        }
      }
      // The cash goes to the driver the delivery was sent with, so the trip must be that driver's.
      const [other] = await tx`
        select d.doc_no, dr.name from delivery_trip_stop s join document d on d.id = s.document_id join driver dr on dr.id = d.driver_id
         where s.trip_id = ${id} and s.status = 'PENDING' and d.driver_id is distinct from ${input.driverId}::uuid limit 1`;
      if (other) throw new Error(`${other.doc_no} was sent with ${other.name}. Choose ${other.name} for this trip, or take it off.`);
      return { id: id!, no };
    });
    revalidatePath("/logistics/trips");
    revalidatePath(`/logistics/trips/${out.id}`);
    return { ok: true, tripId: out.id, tripNo: out.no };
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

/** The live map's refresh, every few seconds while it is open. */
export async function liveBoardAction() {
  const user = await requirePermission("settings.manage");
  return liveBoard(user.companyId);
}
