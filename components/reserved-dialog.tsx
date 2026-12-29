"use client";

import { useEffect, useRef } from "react";
import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";

export type Shortfall = {
  itemCode: string;
  itemName: string;
  uomCode: string;
  required: number;
  /** What nobody holds. */
  recorded: number;
  /** The orders holding the goods, by number. */
  holders?: string[];
};

const qty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });

/** The goods are here but held for an order or an invoice waiting to go out: which, by how much, and what to do. */
export function ReservedDialog({ open, shortfalls, onCancel }: { open: boolean; shortfalls: Shortfall[]; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = useTranslations("inventory");

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="confirm"
      onCancel={(e) => { e.preventDefault(); onCancel(); }}
      onClick={(e) => { if (e.target === ref.current) onCancel(); }}
    >
      <div className="confirm-panel">
        <div className="confirm-icon" aria-hidden="true">
          <AlertTriangle size={19} strokeWidth={2.25} />
        </div>
        <h2 className="confirm-title">{t("neg.promisedTitle")}</h2>
        <p className="confirm-detail">{t("neg.promisedBody")}</p>

        <div className="tablewrap" style={{ marginTop: "0.6rem" }}>
          <table>
            <thead>
              <tr>
                <th>{t("item")}</th>
                <th className="r">{t("neg.required")}</th>
                <th className="r">{t("neg.availableStock")}</th>
                <th className="r">{t("neg.shortBy")}</th>
              </tr>
            </thead>
            <tbody>
              {shortfalls.map((s) => (
                <tr key={s.itemCode}>
                  <td className="wrap">
                    {s.itemName}
                    <div className="subline code">{s.itemCode}</div>
                    {!!s.holders?.length && <div className="subline">{t("neg.heldFor", { docs: s.holders.slice(0, 5).join(", ") })}</div>}
                  </td>
                  <td className="r">{qty(s.required)} {s.uomCode}</td>
                  <td className="r">{qty(s.recorded)} {s.uomCode}</td>
                  <td className="r" style={{ color: "var(--bad)" }}><strong>{qty(s.required - s.recorded)}</strong> {s.uomCode}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="confirm-actions">
          <button type="button" onClick={onCancel}>{t("neg.goBack")}</button>
        </div>
      </div>
    </dialog>
  );
}
