"use client";

import { useRef, useState } from "react";
import { ScanLine, ClipboardPaste, FileUp, Trash2, CheckCircle2 } from "lucide-react";
import { useTranslations } from "next-intl";

export type UnitRow = { serial: string; imei2?: string | null; deviceSerial?: string | null };

/** Luhn and the IMEISV rule live in lib/imei.ts, shared with every lookup. */
import { imeiCheckOk, imeiFromImeisv } from "@/lib/imei";
export { imeiCheckOk, imeiFromImeisv };

/** `fix`: the value to put in instead, offered as one click. */
type Status = { ok: boolean; label: string; fix?: string };
export type UnitMode = "IMEI" | "SERIAL";

/**
 * What one row says about itself. A fifteen-digit number whose check digit
 * is wrong is a typo and stops the receipt; anything that is not fifteen
 * digits is taken as a serial number — an iPad without cellular has a serial
 * and no IMEI, and it is still one unit with one name.
 */
/** IMEIs and serials already on file, with where each stands. */
export type OnFile = Record<string, string>;

type Tr = (key: string, values?: Record<string, string | number>) => string;
function statusOf(row: UnitRow, all: UnitRow[], mode: UnitMode = "IMEI", onFile: OnFile = {}, tr: Tr = (k) => k): Status | null {
  const v = row.serial.trim();
  if (!v) return null;
  // Already in the books: a second receipt of the same phone is refused.
  const seen = [v, row.imei2?.trim(), row.deviceSerial?.trim()].find((x) => x && onFile[x]);
  if (seen) return { ok: false, label: `${onFile[seen]}${seen !== v ? ` (${seen})` : ""}` };
  const twice = all.filter((r) => r.serial.trim() === v || r.imei2?.trim() === v).length > 1;
  if (twice) return { ok: false, label: tr("repeated") };
  // A Mac or AirPods: the serial is the identity, and has no check digit.
  if (mode === "SERIAL") return { ok: true, label: tr("valid") };
  if (/^\d{15}$/.test(v)) return imeiCheckOk(v) ? { ok: true, label: tr("valid") } : { ok: false, label: tr("checkDigitWrong") };
  // A 16-digit number is the IMEISV (software version), not the IMEI: say which IMEI it means.
  const fromSv = imeiFromImeisv(v);
  if (fromSv) return { ok: false, label: tr("imeisv", { imei: fromSv }), fix: fromSv };
  if (/^\d+$/.test(v)) return { ok: false, label: tr("digits", { n: v.length }) };
  return { ok: true, label: tr("serial") };
}

export function rowsProblem(rows: UnitRow[], mode: UnitMode = "IMEI", onFile: OnFile = {}) {
  return rows.some((r) => statusOf(r, rows, mode, onFile)?.ok === false)
    || rows.some((r) => r.imei2 && /^\d{15}$/.test(r.imei2.trim()) && !imeiCheckOk(r.imei2.trim()));
}

/**
 * The units on one receipt line, one row each: IMEI 1, IMEI 2, the maker's
 * serial. Three ways in: Scan mode (a barcode scanner types and presses
 * Enter, which moves to the next empty row), Paste list (one phone per line,
 * "IMEI1 IMEI2 serial") and a CSV in the same column order.
 */
export function ImeiPanel({ title, qty, rows, onChange, mode = "IMEI", onFile = {} }: {
  /** Units already recorded, checked as they are typed. */
  onFile?: OnFile;
  /** IMEI: IMEI 1, IMEI 2 and serial per unit. SERIAL: the serial alone. */
  mode?: UnitMode;
  title: string;
  qty: number;
  rows: UnitRow[];
  onChange: (rows: UnitRow[]) => void;
}) {
  const t = useTranslations("imeiPanel");
  const [pasting, setPasting] = useState(false);
  const [paste, setPaste] = useState("");
  const table = useRef<HTMLTableSectionElement>(null);
  const filled = rows.filter((r) => r.serial.trim()).length;
  const allGood = filled === qty && qty > 0 && !rowsProblem(rows, mode, onFile);

  // Always one row per unit received, keeping what is typed.
  const padded: UnitRow[] = Array.from({ length: Math.max(qty, 0) },
    (_, i) => rows[i] ?? { serial: "", imei2: "", deviceSerial: "" });

  const set = (i: number, patch: Partial<UnitRow>) =>
    onChange(padded.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const focusCell = (i: number) => {
    const el = table.current?.querySelector<HTMLInputElement>(`input[data-row="${i}"][data-col="0"]`);
    el?.focus();
  };
  const scanMode = () => {
    const i = padded.findIndex((r) => !r.serial.trim());
    focusCell(i === -1 ? 0 : i);
  };

  // Fills empty rows first, in order; a list longer than the quantity stops.
  const take = (text: string) => {
    const parsed = text.split(/\r?\n/)
      .map((r) => r.split(/[,;\t]|\s+/).map((c) => c.trim().replace(/^"|"$/g, "")).filter(Boolean))
      .filter((c) => c.length && /\d/.test(c[0]));
    const next = [...padded];
    let at = 0;
    for (const c of parsed) {
      while (at < next.length && next[at].serial.trim()) at++;
      if (at >= next.length) break;
      next[at] = mode === "SERIAL" ? { serial: c[0], imei2: "", deviceSerial: "" }
        : { serial: c[0], imei2: c[1] ?? "", deviceSerial: c[2] ?? "" };
    }
    onChange(next);
  };

  return (
    <div className="imeipanel">
      <div className="imeipanel-head">
        <div>
          <h3>{mode === "SERIAL" ? t("serialNumbers") : t("imeiEntry")} — {title}</h3>
          <span className="subline">
            {t("receiveQty")} <strong className={allGood ? "ok-qty" : "low"}>{t("entered", { filled, qty })}</strong>
            {allGood && <CheckCircle2 size={15} className="ok-qty" aria-hidden="true" />}
          </span>
        </div>
        <div className="imeipanel-tools">
          <button type="button" className="dt-tool" onClick={scanMode}><ScanLine size={15} aria-hidden="true" /> {t("scanMode")}</button>
          <button type="button" className="dt-tool" onClick={() => setPasting((v) => !v)} aria-expanded={pasting}>
            <ClipboardPaste size={15} aria-hidden="true" /> {t("pasteList")}
          </button>
          <label className="dt-tool">
            <FileUp size={15} aria-hidden="true" /> {t("importCsv")}
            <input type="file" accept=".csv,.txt,text/csv,text/plain" hidden
              onChange={async (e) => { const f = e.target.files?.[0]; if (f) take(await f.text()); e.target.value = ""; }} />
          </label>
        </div>
      </div>

      {pasting && (
        <div className="imeipanel-paste">
          <textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={4}
            placeholder={mode === "SERIAL" ? `${t("pasteSerialPh")}\nC02XG2JHJGH5`
              : `${t("pasteImeiPh")}\n356789123456789 356789123456797 C6KJ2A1234`} />
          <div className="actions">
            <button type="button" onClick={() => { take(paste); setPaste(""); setPasting(false); }}>{t("addToList")}</button>
            <button type="button" className="ghost" onClick={() => setPasting(false)}>{t("cancel")}</button>
          </div>
        </div>
      )}

      {qty > 0 ? (
        <div className="tablewrap">
          <table className="imeitable">
            <thead>
              {mode === "SERIAL"
                ? <tr><th className="r">#</th><th>{t("serialNo")}</th><th>{t("status")}</th><th /></tr>
                : <tr><th className="r">#</th><th>IMEI 1</th><th>IMEI 2</th><th>{t("serialNo")}</th><th>{t("status")}</th><th /></tr>}
            </thead>
            <tbody ref={table}>
              {padded.map((r, i) => {
                const st = statusOf(r, padded, mode, onFile, t);
                const imei2Bad = !!r.imei2 && /^\d{15}$/.test(r.imei2.trim()) && !imeiCheckOk(r.imei2.trim());
                return (
                  <tr key={i}>
                    <td className="r subline">{i + 1}</td>
                    <td>
                      <input type="text" inputMode={mode === "SERIAL" ? "text" : "numeric"} value={r.serial}
                        data-row={i} data-col={0} autoComplete="off"
                        placeholder={mode === "SERIAL" ? t("serialNumber") : t("imeiRequired")}
                        aria-label={mode === "SERIAL" ? t("serialUnit", { n: i + 1 }) : t("imei1Unit", { n: i + 1 })}
                        onChange={(e) => set(i, { serial: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); focusCell(i + 1); } }} />
                    </td>
                    {mode === "IMEI" && (
                      <>
                        <td>
                          <input type="text" inputMode="numeric" value={r.imei2 ?? ""} aria-label={t("imei2Unit", { n: i + 1 })}
                            placeholder={t("optional")} autoComplete="off" onChange={(e) => set(i, { imei2: e.target.value })}
                            style={imei2Bad ? { borderColor: "var(--bad)" } : undefined} />
                        </td>
                        <td>
                          <input type="text" value={r.deviceSerial ?? ""} aria-label={t("serialUnit", { n: i + 1 })}
                            placeholder={t("optional")} autoComplete="off" onChange={(e) => set(i, { deviceSerial: e.target.value })} />
                        </td>
                      </>
                    )}
                    <td>
                      {st ? <span className={`pill ${st.ok && !imei2Bad ? "ok" : "overdue"}`}>{imei2Bad ? t("imei2CheckDigit") : st.label}</span>
                        : <span className="subline">—</span>}
                      {st?.fix && (
                        <button type="button" className="ghost tiny" style={{ marginLeft: 8 }}
                          onClick={() => set(i, { serial: st.fix! })}>{t("use", { v: st.fix })}</button>
                      )}
                    </td>
                    <td className="tight">
                      <button type="button" className="danger tiny" aria-label={t("clearUnit", { n: i + 1 })}
                        onClick={() => set(i, { serial: "", imei2: "", deviceSerial: "" })}>
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="subline" style={{ padding: "0 16px 16px" }}>{t("qtyFirst")}</p>
      )}
    </div>
  );
}

/**
 * The units of one receiving line, in a row of their own beneath it — where
 * the sales invoice puts the IMEIs it sells. Open while any are still to be
 * named; folded to a one-line list with Edit once every unit is, so a long
 * delivery reads as its lines rather than as a wall of entry panels.
 */
export function UnitsRow({ colSpan, title, qty, rows, onChange, mode = "IMEI", onFile = {} }: {
  colSpan: number; title: string; qty: number; rows: UnitRow[];
  onChange: (rows: UnitRow[]) => void; mode?: UnitMode; onFile?: OnFile;
}) {
  const t = useTranslations("imeiPanel");
  const named = rows.filter((r) => r.serial.trim());
  const done = qty > 0 && named.length === qty && !rowsProblem(rows, mode, onFile);
  const [open, setOpen] = useState(false);
  if (qty <= 0) return null;
  return (
    <tr className="vline-sub units-row">
      <td className="vc-no" />
      <td colSpan={colSpan - 1}>
        {done && !open ? (
          <button type="button" className="vimei-sum ok" aria-expanded={false} onClick={() => setOpen(true)}>
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{mode === "SERIAL" ? t("serials") : "IMEIs"}:</span>
            <span className="m vimei-list">{named.map((r) => r.serial.trim()).join(", ")}</span>
            <span className="linkish">{t("edit")}</span>
          </button>
        ) : (
          <div className="units-row-panel">
            <ImeiPanel title={title} qty={qty} rows={rows} onChange={onChange} mode={mode} onFile={onFile} />
            {done && <button type="button" className="ghost tiny" onClick={() => setOpen(false)}>{t("done")}</button>}
          </div>
        )}
      </td>
    </tr>
  );
}
