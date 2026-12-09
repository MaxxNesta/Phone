"use client";

import { useActionState, useState } from "react";
import { ScanBarcode } from "lucide-react";
import { addReceiptSerialsAction } from "@/lib/serial-actions";
import { useTranslations } from "next-intl";

export type SerialLine = {
  lineId: string; itemCode: string; itemName: string;
  /** Units of this line still on the shelf without a serial. */
  room: number;
  /** Serials this line's units already carry. */
  existing: string[];
};

const split = (s: string) => s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);

/** Type or scan a serial for each unit that came in without one (2026-11-29). */
export function ReceiptSerialsForm({ receiptId, lines }: { receiptId: string; lines: SerialLine[] }) {
  const t = useTranslations("receiptSerialsForm");
  const [state, action, pending] = useActionState(addReceiptSerialsAction, null);
  const [text, setText] = useState<Record<string, string>>({});
  const counts = Object.fromEntries(lines.map((l) => [l.lineId, split(text[l.lineId] ?? "").length]));
  const over = lines.some((l) => counts[l.lineId] > l.room);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (
    <form action={action}>
      <input type="hidden" name="receipt_id" value={receiptId} />
      {state?.error && <div className="alert">{state.error}</div>}
      <div className="card">
        <div className="card-head"><h2>{t("serials")}</h2></div>
        <div className="card-body" style={{ display: "grid", gap: "var(--s4)" }}>
          {lines.map((l) => {
            const n = counts[l.lineId];
            return (
              <div key={l.lineId} className="field" style={{ margin: 0 }}>
                <input type="hidden" name="line_id" value={l.lineId} />
                <label htmlFor={`serials_${l.lineId}`}>
                  {l.itemName} <span className="subline" style={{ display: "inline" }}>{l.itemCode}</span>
                </label>
                <textarea id={`serials_${l.lineId}`} name={`serials_${l.lineId}`} rows={Math.min(8, Math.max(3, l.room))}
                  placeholder={t("placeholder")} spellCheck={false} autoComplete="off"
                  value={text[l.lineId] ?? ""} onChange={(e) => setText({ ...text, [l.lineId]: e.target.value })}
                  style={{ fontFamily: "var(--font-mono, ui-monospace, monospace)", maxWidth: 420 }} />
                <span className="hint" style={{ color: n > l.room ? "var(--bad)" : undefined }}>
                  {t("stillOnShelf", { n, room: l.room })}
                  {l.existing.length > 0 && <>{t("alreadyRecorded", { list: l.existing.join(", ") })}</>}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <div style={{ display: "flex", gap: "var(--s2)", margin: "var(--s3) 0" }}>
        <button type="submit" className="btn primary" disabled={pending || over || total === 0}>
          <ScanBarcode size={14} aria-hidden="true" /> {pending ? t("adding") : t("addSerials", { n: total })}
        </button>
      </div>
    </form>
  );
}
