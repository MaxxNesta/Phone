"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Printer, X } from "lucide-react";

export type ExtraBarcode = { barcode: string; note: string };
type Row = ExtraBarcode & { key: number };

/**
 * Every barcode a product answers to (0272): the first is its own (the
 * maker's, usually), the rest a second supplier's or new packaging. A scan
 * of any of them finds the product. Laid out wide: barcodes are long and are
 * read digit by digit. Enter after a scan opens the next row, so a pile of
 * boxes can be scanned in one go.
 */
export function BarcodeList({ first, extras, code, itemId, onFirst }: {
  first: string; extras: ExtraBarcode[]; code: string; itemId: string;
  onFirst: (v: string) => void;
}) {
  const [rows, setRows] = useState<Row[]>(extras.map((x, i) => ({ ...x, key: i + 1 })));
  const refs = useRef(new Map<number, HTMLInputElement>());
  const set = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const add = () => {
    const key = Date.now();
    setRows((rs) => [...rs, { key, barcode: "", note: "" }]);
    requestAnimationFrame(() => refs.current.get(key)?.focus());
  };
  // Scanners end with Enter: open the next row rather than submit the form.
  const next = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if ((e.currentTarget.value ?? "").trim()) add();
  };
  const payload = JSON.stringify(rows.filter((r) => r.barcode.trim())
    .map((r) => ({ barcode: r.barcode.trim(), note: r.note.trim() })));

  return (
    <div className="bcl">
      <input type="hidden" name="barcodes" value={payload} />
      <div className="bcl-row">
        <span className="bcl-tag">Main</span>
        <input className="mono bcl-code" value={first} inputMode="numeric" aria-label="Main barcode"
          placeholder="Scan the barcode on the box" onKeyDown={next} onChange={(e) => onFirst(e.target.value)} />
        <span className="bcl-note-ro">The maker&rsquo;s, usually</span>
        <span />
      </div>
      {rows.map((r, i) => (
        <div key={r.key} className="bcl-row">
          <span className="bcl-tag">{i + 2}</span>
          <input ref={(el) => { if (el) refs.current.set(r.key, el); else refs.current.delete(r.key); }}
            className="mono bcl-code" value={r.barcode} inputMode="numeric" aria-label={`Barcode ${i + 2}`}
            placeholder="Scan or type" onKeyDown={next} onChange={(e) => set(r.key, { barcode: e.target.value })} />
          <input value={r.note} maxLength={60} aria-label={`Where barcode ${i + 2} comes from`}
            placeholder="Where from — e.g. Supplier 01-004, new box" onChange={(e) => set(r.key, { note: e.target.value })} />
          <button type="button" className="bcl-x" aria-label={`Remove barcode ${i + 2}`}
            onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}><X size={16} aria-hidden="true" /></button>
        </div>
      ))}
      <div className="bcl-foot">
        <button type="button" className="ghost tiny" onClick={add}>+ Another barcode</button>
        <span className="bcl-own">
          Shop label prints <b className="mono">{code}</b>
          <Link href={`/items/labels?add=${itemId}`} className="bcl-print"><Printer size={15} aria-hidden="true" /> Print labels</Link>
        </span>
      </div>
    </div>
  );
}
