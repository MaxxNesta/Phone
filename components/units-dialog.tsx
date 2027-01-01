"use client";

import { Pencil, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { linesOfItem, unitQty } from "@/lib/unit-lines";
import { PackLadder } from "./pack-sizes";
import { UnitSteppers, UnitToggle, type Pack } from "./unit-toggle";

type Line = { key: number; itemId: string; qty: string | number; uomId?: string | null };
type Item = { name: string; code: string; uom_code: string; base_uom_id?: string | null };
type Fields<L extends Line> = {
  line: L; lines: L[]; item: Item; packs: Pack[];
  /** The lines whose units may be typed side by side. Any other keeps one unit, chosen with onPick. */
  plain: (l: L) => boolean;
  onSet: (itemId: string, uomId: string, qty: string, done: boolean) => void;
  onPick: (line: L, uomId: string | null) => void;
};

/** A product's units: every one with its own quantity, and how they fit together. */
export function UnitsFields<L extends Line>({ line, lines, item, packs, plain, onSet, onPick }: Fields<L>) {
  const t = useTranslations("receiptForm");
  const own = plain(line) ? linesOfItem(lines, line.itemId, plain) : [];
  return (
    <>
      <div className="le-field">{t(own.length > 0 ? "qtyByUnit" : "unit")}
        {own.length > 0
          ? <UnitSteppers base={{ code: item.uom_code }} packs={packs} label={item.name} qty={(u) => unitQty(own, u)}
              onSet={(u, q, done) => onSet(line.itemId, u, q, done)} />
          : <UnitToggle base={{ uomId: item.base_uom_id ?? "", code: item.uom_code }} packs={packs} value={line.uomId ?? ""}
              label={t("unitFor", { code: item.code })} qty={Number(line.qty) || 0} onChange={(id) => onPick(line, id)} />}
      </div>
      <div className="le-field">{t("unitsOfItem")}
        <PackLadder base={item.uom_code} packs={packs.map((p) => ({ code: p.code, factor: p.factor }))} />
      </div>
    </>
  );
}

/** The pencil on a line, as the invoices have it. */
export function UnitsPencil({ n, onClick }: { n: number; onClick: () => void }) {
  const t = useTranslations("receiptForm");
  return <button type="button" className="vicon line-edit" aria-label={t("editLineN", { n })} title={t("editLine")} onClick={onClick}><Pencil size={15} /></button>;
}

/** The pencil's popup on the forms whose lines have nothing else to edit. */
export function UnitsDialog<L extends Line>({ at, lines, itemOf, packsOf, onRemove, onClose, children, ...rest }: Omit<Fields<L>, "line" | "item" | "packs"> & {
  at: { key: number; itemId: string } | null;
  itemOf: (id: string) => Item | undefined;
  packsOf: (itemId: string) => Pack[];
  onRemove: (key: number) => void;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const t = useTranslations("receiptForm");
  // The unit it was opened on may have been emptied away: the product's next line stands in.
  const line = at && (lines.find((l) => l.key === at.key) ?? lines.find((l) => l.itemId === at.itemId && rest.plain(l)));
  const item = line && itemOf(line.itemId);
  if (!line || !item) return null;
  return (
    <div className="le-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="le" role="dialog" aria-modal="true" aria-labelledby="le-title"
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          // Inside the document's form: Enter here must not post it.
          if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); onClose(); }
        }}>
        <header className="le-head">
          <div>
            <span className="le-eyebrow">{t("lineN", { n: lines.indexOf(line) + 1 })}</span>
            <h2 id="le-title">{item.name}</h2>
            <span className="vcode">{item.code}</span>
          </div>
          <button type="button" className="le-x" aria-label={t("close")} onClick={onClose}><X size={18} /></button>
        </header>
        <div className="le-body">
          <UnitsFields line={line} lines={lines} item={item} packs={packsOf(line.itemId)} {...rest} />
          {children}
        </div>
        <footer className="le-foot">
          <button type="button" className="btn ghost danger" onClick={() => { onRemove(line.key); onClose(); }}>{t("removeLine")}</button>
          <button type="button" className="btn" onClick={onClose}>{t("done")}</button>
        </footer>
      </div>
    </div>
  );
}
