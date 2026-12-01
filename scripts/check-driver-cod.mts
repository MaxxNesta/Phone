// The driver phone answering cash-on-delivery stops (lib/logistics.ts answerStop)
// goes through the same rule as the invoice screen (lib/cod.ts).
//
// It COMMITS (the driver path opens its own transactions), so it runs only
// against a local database: the test copy (scripts/local-test-db.sh).
//
//   npx tsx --env-file=.env.test scripts/check-driver-cod.mts
import assert from "node:assert/strict";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) { console.error("Refusing: this check commits; point DATABASE_URL at the local test database."); process.exit(1); }

const { sql } = await import("../lib/db.ts");
const P = await import("../lib/posting.ts");
const C = await import("../lib/cod.ts");
const L = await import("../lib/logistics.ts");

const one = async <T = Record<string, unknown>>(q: Promise<unknown>) => ((await q) as T[])[0];
const co = await one<{ id: string; name: string }>(sql`select id, name from company order by created_at limit 1`);
const wh = await one<{ id: string }>(sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit
                         and is_active and parent_id is not null order by code limit 1`);
const day = new Date().toISOString().slice(0, 10), tag = Date.now() % 1000000;
const grp = await one<{ id: string }>(sql`select id from item_group where company_id = ${co.id} limit 1`);
const uom = await one<{ id: string }>(sql`select id from uom where company_id = ${co.id} limit 1`);
const item = await one<{ id: string }>(sql`insert into item (company_id, item_group_id, code, serial, name, base_uom_id, is_stocked, tracks_serial)
  values (${co.id}, ${grp.id}, ${"DRVP" + tag}, ${"DRVP" + tag}, 'Driver app test phone', ${uom.id}, true, true) returning id`);
const sup = await one<{ id: string }>(sql`insert into business_partner (company_id, code, name, is_supplier) values (${co.id}, ${"DS" + tag}, 'Driver test supplier', true) returning id`);
const cust = await one<{ id: string }>(sql`insert into business_partner (company_id, code, name, is_customer, phone) values (${co.id}, ${"DC" + tag}, 'Driver test customer', true, '09 111') returning id`);
const drv = await one<{ id: string; code: string; name: string }>(sql`insert into driver (company_id, code, name) values (${co.id}, ${"DT" + tag}, 'Ko Test') returning id, code, name`);
const imei = [1, 2].map((i) => `35${String(tag).padStart(6, "0")}000000${i}`.slice(0, 15));
await sql.begin((tx) => P.postGoodsReceipt({ companyId: co.id, partnerId: sup.id, locationId: wh.id, docDate: day, lines: [{ itemId: item.id, qty: 2, unitCost: 800000, serials: imei }] }, tx));

const parcelFor = async (sn: string) => sql.begin(async (tx) => {
  const inv = await P.postSalesInvoice({ companyId: co.id, partnerId: cust.id, locationId: wh.id, docDate: day, dueDate: day, paymentType: "COD",
    codOnHandover: true, toDeliver: true, deliveryFee: 5000, driverId: drv.id, lines: [{ itemId: item.id, qty: 1, unitPrice: 1000000 }] }, tx);
  const [line] = await tx`select id from document_line where document_id = ${inv.id}`;
  return C.codDispatch(tx, { companyId: co.id, invoiceId: inv.id, docDate: day, driverId: drv.id, lines: [{ lineId: line.id, qty: 1, serials: [sn] }] });
});
const a = await parcelFor(imei[0]), b = await parcelFor(imei[1]);

const [{ n }] = await sql`select fn_next_document_no(${co.id}, 'DELIVERY_TRIP', ${day}::date) as n`;
const [trip] = await sql`insert into delivery_trip (company_id, trip_no, trip_date, driver_id, status, departed_at)
                         values (${co.id}, ${n}, ${day}::date, ${drv.id}, 'DISPATCHED', now()) returning id`;
const [sa] = await sql`insert into delivery_trip_stop (trip_id, seq, document_id) values (${trip.id}, 1, ${a.id}) returning id`;
const [sb] = await sql`insert into delivery_trip_stop (trip_id, seq, document_id) values (${trip.id}, 2, ${b.id}) returning id`;
const phone = { deviceId: "", co: co.id, companyName: co.name, driver: { id: drv.id, code: drv.code, name: drv.name, phone: null } };

const day1 = await L.driverDay(phone);
const t = day1.trips.find((x) => x.id === trip.id)!;
assert.equal(t.stops[0].kind, "COD");
assert.equal(t.stops[0].collect, 1005000, "the phone shows 1,005,000 to collect");
console.log("  PASS  the phone sees the COD stop and 1,005,000 to collect");

const holds = async () => Number((await C.driversCash(co.id)).find((d) => d.driverId === drv.id)?.held ?? 0);
await L.answerStop(phone, { stopId: sa.id, outcome: "DONE", key: `${sa.id}:done` });
assert.equal((await C.parcel(a.id))!.state, "HANDED_OVER");
assert.equal(await holds(), 1005000);
const [st] = await sql`select status from delivery_trip_stop where id = ${sa.id}`;
assert.equal(st.status, "DELIVERED");
console.log("  PASS  Handed over: parcel handed over, stop delivered, driver holds 1,005,000");

await L.answerStop(phone, { stopId: sa.id, outcome: "DONE", key: `${sa.id}:done` });
assert.equal(await holds(), 1005000, "a second tap posts nothing more");
console.log("  PASS  a repeated tap (offline retry) posts nothing twice");

await L.answerStop(phone, { stopId: sb.id, outcome: "NOT_HOME", reason: "Shop closed" });
assert.equal((await C.parcel(b.id))!.state, "NOT_HOME");
assert.equal(await holds(), 1005000);
console.log("  PASS  Not home: parcel kept for another try, no cash");

const other = { ...phone, driver: { ...phone.driver, id: "00000000-0000-0000-0000-000000000000" } };
await assert.rejects(() => L.answerStop(other, { stopId: sb.id, outcome: "DONE" }), /not on your trips/);
console.log("  PASS  another driver's phone cannot answer this stop");

const r = await L.recordPings(phone, trip.id, [{ at: Date.now(), lat: 13.69, lng: 100.61, accuracy: 8 }, { at: Date.now() - 2 * 86_400_000, lat: 1, lng: 1 }]);
assert.equal(r.saved, 1, "a point older than a day is dropped");
console.log("  PASS  GPS points saved, stale ones dropped");
await sql.end();
console.log("driver COD ok");
