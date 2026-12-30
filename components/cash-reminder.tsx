import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { money, shortDate } from "@/lib/format";
import type { CashLate, CashWaiting } from "@/lib/cash-waiting";
import { Face } from "./delivery-ui";
import { RollNumber } from "./roll-number";

/** On the dashboard: cash on delivery that should have been received by now. Nothing late, nothing shown. */
export async function CashReminder({ waiting }: { waiting: CashWaiting }) {
  const t = await getTranslations("cashReminder");
  const line = (rows: CashLate[], kind: "drivers" | "couriers") => rows.length > 0 && (
    <Link href={`/receivables/${kind}`} className="cashrem-row">
      <span className="cashrem-faces">{rows.slice(0, 3).map((r) => <Face key={r.id} name={r.name} courier={kind === "couriers"} />)}</span>
      <span className="cashrem-text"><b>{t(kind, { n: rows.length })}</b><small>{t("since", { date: shortDate(rows[0].since) })}</small></span>
      <strong><RollNumber value={money(rows.reduce((s, r) => s + r.amount, 0))} /></strong>
      <ArrowRight size={16} aria-hidden="true" />
    </Link>
  );
  if (!waiting.drivers.length && !waiting.couriers.length) return null;
  return <section className="cashrem" aria-label={t("title")}>{line(waiting.drivers, "drivers")}{line(waiting.couriers, "couriers")}</section>;
}
