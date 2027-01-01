"use client";

import { useTranslations } from "next-intl";

/** One line with a discount and free goods on top: said plainly, and either one can go (owner, 2027-01-01). */
export function BothNote({ paid, off, free, onNoDiscount, onNoFree }: { paid: string; off: string; free: string; onNoDiscount: () => void; onNoFree: () => void }) {
  const t = useTranslations("invoiceForm");
  return (
    <div className="both-note" role="status">
      <p><strong>{t("bothTitle")}</strong> {t("bothText", { paid, off, free })}</p>
      <div>
        <button type="button" className="ghost tiny" onClick={onNoDiscount}>{t("bothNoDiscount")}</button>
        <button type="button" className="ghost tiny" onClick={onNoFree}>{t("bothNoFree")}</button>
      </div>
    </div>
  );
}
