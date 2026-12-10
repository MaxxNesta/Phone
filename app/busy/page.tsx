import { AlertTriangle } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { BusyActions } from "@/components/busy-actions";

/** Where a report or a download lands when it has been asked for too often (lib/heavy.ts). */
export default async function Busy({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams;
  const t = await getTranslations("busy");
  return (
    <div className="busy-scrim">
      <div className="busy-card" role="alertdialog" aria-labelledby="busy-title" aria-describedby="busy-text">
        <span className="notice-icon busy-icon" aria-hidden="true"><AlertTriangle size={22} strokeWidth={2.2} /></span>
        <h2 id="busy-title">{t("title")}</h2>
        <p id="busy-text">{m ?? t("text")}</p>
        <BusyActions />
      </div>
    </div>
  );
}
