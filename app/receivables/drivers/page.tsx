import Link from "next/link";
import { todayLocal } from "@/lib/format";
import { requirePermission } from "@/lib/auth";
import { onlyMyLocations } from "@/lib/branch-scope";
import { getBranches } from "@/lib/queries";
import { moneyAccounts } from "@/lib/courier-payables";
import { driversCash } from "@/lib/cod";
import { receiveFromDriverAction } from "@/lib/cod-actions";
import { money } from "@/lib/db";
import { FigureCard } from "@/components/figure-card";
import { HelpHint } from "@/components/help-hint";
import { DriverHandinForm } from "@/components/driver-handin-form";

export const metadata = { title: "Receive from driver" };

export default async function ReceiveFromDriver({ searchParams }: { searchParams: Promise<{ driver?: string }> }) {
  const user = await requirePermission("sales.post");
  const { driver } = await searchParams;
  const [drivers, branches, accounts] = await Promise.all([
    driversCash(user.companyId),
    getBranches(user.companyId).then((b) => onlyMyLocations(b as unknown as { id: string; code: string; name: string }[])),
    moneyAccounts(user.companyId),
  ]);

  const chosen = drivers.find((d) => d.driverId === driver) ?? drivers[0];
  return (
    <>
      <div className="page-head">
        <h1>Driver cash</h1>
        <HelpHint>
          Cash on delivery a driver collected at the door sits in Cash with Drivers under that driver until it is handed in.
          Tick what is being handed in and enter the cash counted: it moves to the till. Counted short, the difference stays
          against the driver.
        </HelpHint>
        {/* The driver list is shared with Logistics trips, but COD needs it without that add-on. */}
        <span className="actions"><Link href="/logistics/drivers" className="btn ghost">Manage drivers</Link></span>
      </div>

      <FigureCard label="Cash with drivers" big={money(drivers.reduce((s, d) => s + d.held, 0))} unit="MMK" tilesLabel="Drivers"
        facts={[
          { label: "Drivers holding cash", value: String(drivers.length) },
          { label: "Collections not handed in", value: String(drivers.reduce((s, d) => s + d.collections.length, 0)) },
        ]}
        tiles={drivers.map((d) => ({ href: `/receivables/drivers?driver=${d.driverId}`, label: d.driver, n: money(d.held), on: d.driverId === chosen?.driverId }))} />

      {!chosen ? (
        <div className="card"><div className="empty">No driver is holding cash on delivery.</div></div>
      ) : (
        <DriverHandinForm
          key={chosen.driverId}
          action={receiveFromDriverAction}
          driver={chosen}
          branches={branches.map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` }))}
          // Tills first; a driver who transfers the money in hands it in to the bank or wallet instead.
          tills={[...accounts.filter((a) => !a.is_bank_account), ...accounts.filter((a) => a.is_bank_account)]
            .map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }))}
          today={todayLocal()}
        />
      )}
    </>
  );
}
