import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth";
import { sql } from "@/lib/db";
import { driverDevicesOf } from "@/lib/driver-api";
import { issueDriverPhoneCode, revokeDriverPhone } from "@/lib/logistics-actions";
import { PhonePairing } from "@/components/phone-pairing";

export const metadata = { title: "Driver" };

/** One driver: connect their phone to the driver app, see their last trips and where the phone was last. */
export default async function DriverPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("settings.manage");
  const { id } = await params;
  const [d] = await sql`select id, code, name, name_my, phone, licence_no, is_active from driver where id = ${id} and company_id = ${user.companyId}`;
  if (!d) notFound();
  const [devices, trips, [last]] = await Promise.all([
    driverDevicesOf(id),
    sql`select id, trip_no, trip_date::text as date, status, stops, delivered, failed from v_delivery_trip
         where driver_id = ${id} order by trip_date desc, trip_no desc limit 8`,
    sql`select at, lat::float, lng::float, accuracy_m from driver_ping where driver_id = ${id} order by at desc limit 1`,
  ]);
  return (
    <div className="hrx">
      <section className="hrx-hello">
        <div>
          <Link href="/logistics/drivers" className="hrx-sub">← Drivers</Link>
          <h1>{d.name}</h1>
          <div className="hrx-row">
            <span className="hrx-pill">{d.code}</span>
            {d.phone && <a className="hrx-pill" href={`tel:${d.phone}`}>{d.phone}</a>}
            <span className={`hrx-pill${d.is_active ? "" : " ink"}`}>{d.is_active ? "Active" : "Retired"}</span>
          </div>
        </div>
        <div className="hrx-heads">
          <div><b>{trips.length}</b><span>Recent trips</span></div>
          <div><b>{devices.length}</b><span>Phones</span></div>
        </div>
      </section>
      <section className="hrx-split">
        <div className="hrx-col">
          <PhonePairing issue={issueDriverPhoneCode} revoke={revokeDriverPhone} employeeId={id} devices={devices} active={Boolean(d.is_active)}
            title="Driver app" app="the driver app"
            blurb="No phone yet. Connect one: the driver sees today's stops, the cash to collect, and the office sees where the van is." />
          <article className="hrx-card">
            <div className="hrx-cardhead"><span>Last position</span>{last && <Link className="hrx-pill sm" href="/logistics/live">Live map</Link>}</div>
            {last ? <span>{new Date(last.at).toLocaleString("en-GB", { timeZone: process.env.DISPLAY_TZ ?? "Asia/Yangon" })} · {Number(last.lat).toFixed(5)}, {Number(last.lng).toFixed(5)}{last.accuracy_m ? ` · ±${Math.round(Number(last.accuracy_m))} m` : ""}</span>
              : <span className="hrx-sub">No GPS yet. Positions arrive once the driver starts a trip in the app.</span>}
          </article>
        </div>
        <article className="hrx-card flush wide">
          <div className="hrx-cardhead pad"><span className="hrx-h2">Trips</span><Link className="hrx-pill sm" href="/logistics/plan">Plan a trip</Link></div>
          <div className="hrx-scroll">
            <table className="hrx-table">
              <thead><tr><th>Trip</th><th>Date</th><th>Stops</th><th>Done</th><th className="r">Status</th></tr></thead>
              <tbody>
                {trips.length === 0 && <tr><td colSpan={5} className="hrx-sub">No trips yet.</td></tr>}
                {trips.map((t) => (
                  <tr key={t.id}>
                    <td><Link href={`/logistics/trips/${t.id}`}>{t.trip_no}</Link></td><td>{t.date}</td><td>{t.stops}</td>
                    <td>{t.delivered}{Number(t.failed) ? ` · ${t.failed} failed` : ""}</td>
                    <td className="r"><span className={`hrx-chip ${t.status === "CLOSED" ? "ok" : t.status === "DISPATCHED" ? "lime" : "past"}`}>{t.status === "DISPATCHED" ? "on the way" : String(t.status).toLowerCase()}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>
      </section>
    </div>
  );
}
