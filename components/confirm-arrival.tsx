"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { DateField, Step } from "./cod-step";
import { GoodsLines } from "./send-goods";
import { cameBackAction, confirmArrivalAction, lostOnWayAction } from "@/lib/transfer-actions";
import type { Way } from "@/lib/transfers";

type Props = { w: Pick<Way, "id" | "no" | "date" | "from" | "to" | "open">; today: string; className?: string };

/** The receiving branch counts in what arrived: every line starts at what was sent, and is ticked once counted. */
export function ConfirmArrival({ w, today, className }: Props) {
  const t = useTranslations("transferWay");
  const c = useTranslations("codPanel");
  const [part, setPart] = useState(false);
  return (
    <Step action={confirmArrivalAction} className={className} label={t("confirm")} pendingLabel={c("posting")}
      title={t("countTitle", { no: w.no })} detail={t("countDetail", { from: w.from })} confirmLabel={part ? t("confirmPart") : t("confirm")}>
      <input type="hidden" name="transfer_id" value={w.id} />
      <DateField today={today} min={w.date} label={t("arrivedOn")} />
      <GoodsLines lines={w.open.map((l) => ({ ...l, serial: l.serials.length > 0 }))} note={(n) => t("sent", { n })} scan={t("scan")} onPart={setPart} tick />
      {part && <p className="hint cod-wide">{t("restWaits")}</p>}
    </Step>
  );
}

/** The sending branch settles what never arrived: it came back, or it is lost. */
export function SettleWay({ w, today, className, lost }: Props & { lost?: boolean }) {
  const t = useTranslations("transferWay");
  const c = useTranslations("codPanel");
  const k = lost ? "lost" : "back";
  return (
    <Step action={lost ? lostOnWayAction : cameBackAction} className={className} label={t(k)} pendingLabel={c("posting")}
      title={t(`${k}Title`, { no: w.no })} detail={t(`${k}Detail`, { from: w.from, to: w.to })} confirmLabel={t(`${k}Confirm`)}>
      <input type="hidden" name="transfer_id" value={w.id} />
      <DateField today={today} min={w.date} />
      <div className="field"><label>{t("why")}</label><input name="reason" required maxLength={200} placeholder={t(`${k}Why`)} /></div>
    </Step>
  );
}
