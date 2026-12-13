"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { Printer, X } from "lucide-react";
import type { PickerItem } from "@/lib/actions";
import { AddItemsBar, type Pick } from "./add-items-bar";
import { asVariant } from "./variant-tags";
import { code128 } from "@/lib/barcode";
import { LABEL_SIZES, labelPrice, type LabelConfig, type LabelSize } from "@/lib/label-config";
import { saveLabelConfig } from "@/lib/label-actions";

export type LabelItem = PickerItem & { name_my: string | null };
type Cat = { id: string; name: string; parent_id: string | null };

/** Most stickers one print run makes: past this, print in batches. */
const MAX = 2000;

/** The item code as Code 128 bars, stretched to the width it is given. */
function Bars({ value }: { value: string }) {
  const { rects, total } = useMemo(() => {
    let x = 10; // quiet zone, in modules
    const out: { x: number; w: number }[] = [];
    let widths: number[] = [];
    try { widths = code128(value); } catch { /* a code with letters a barcode cannot hold: no bars */ }
    widths.forEach((w, i) => { if (i % 2 === 0) out.push({ x, w }); x += w; });
    return { rects: out, total: x + 10 };
  }, [value]);
  return (
    <svg className="lbl-bars" viewBox={`0 0 ${total} 10`} preserveAspectRatio="none" shapeRendering="crispEdges"
      role="img" aria-label={`Barcode ${value}`}>
      {rects.map((r) => <rect key={r.x} x={r.x} y={0} width={r.w} height={10} />)}
    </svg>
  );
}

function Sticker({ it, cfg, shop }: { it: LabelItem; cfg: LabelConfig; shop: string }) {
  const s = LABEL_SIZES[cfg.size];
  const opts = (asVariant(it.variant) ?? []).map((x) => x.o).join(" · ");
  const price = Number(it.sale_price) || 0;
  return (
    <div className={`lbl lbl-${cfg.size}`} style={{ width: `${s.w}mm`, height: `${s.h}mm` }}>
      {cfg.shop && <div className="lbl-shop">{shop}</div>}
      {cfg.nameMy && it.name_my && <div className="lbl-my">{it.name_my}</div>}
      {cfg.name && <div className="lbl-name">{it.model && opts ? it.model : it.name}</div>}
      {cfg.variant && opts && <div className="lbl-var">{opts}</div>}
      <Bars value={it.code} />
      {(cfg.code || (cfg.price && price > 0)) && (
        <div className="lbl-foot">
          <span>{cfg.code ? it.code : ""}</span>
          {cfg.price && price > 0 && <b>{labelPrice(price, cfg.digits)}</b>}
        </div>
      )}
    </div>
  );
}

/** The stickers that print: hidden on screen, the only thing a printer sees. */
function PrintHost({ cfg, children }: { cfg: LabelConfig; children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
    document.documentElement.setAttribute("data-label-print", "");
    return () => document.documentElement.removeAttribute("data-label-print");
  }, []);
  if (!ready) return null;
  const s = LABEL_SIZES[cfg.size];
  // A4: the 65-label sheet's own margins (10.7 mm top, 4.65 mm sides).
  const page = cfg.size === "A4" ? "@page { size: A4; margin: 10.7mm 4.65mm 0; }" : `@page { size: ${s.w}mm ${s.h}mm; margin: 0; }`;
  return createPortal(
    <div className="label-print-host" data-size={cfg.size}>
      {/* Not inside @media print: Chrome ignores a page size there. @page only ever affects printing. */}
      <style>{page}</style>
      {children}
    </div>,
    document.body,
  );
}

/**
 * Products → Print labels. The products and how many of each on the left,
 * one sticker at its real proportions on the right, the way the receipt
 * templates show a slip beside its settings.
 */
export function LabelPrinter({ items, categories, shop, config, canSave, initial }: {
  items: LabelItem[]; categories: Cat[]; shop: string; config: LabelConfig; canSave: boolean;
  initial: { id: string; qty: number }[];
}) {
  const [cfg, setCfg] = useState<LabelConfig>(config);
  const [rows, setRows] = useState(initial);
  const [skip, setSkip] = useState(0);
  const [note, setNote] = useState<{ ok?: string; error?: string } | null>(null);
  const [saving, start] = useTransition();
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const set = (patch: Partial<LabelConfig>) => setCfg((c) => ({ ...c, ...patch }));

  const add = (picks: Pick[]) => setRows((rs) => {
    const next = [...rs];
    for (const p of picks) {
      const at = next.findIndex((r) => r.id === p.itemId);
      if (at >= 0) next[at] = { ...next[at], qty: next[at].qty + p.qty };
      else next.push({ id: p.itemId, qty: p.qty });
    }
    return next;
  });
  const total = rows.reduce((s, r) => s + r.qty, 0);
  const sample = byId.get(rows[0]?.id ?? "") ?? items[0];
  const stickers = rows.flatMap((r) => {
    const it = byId.get(r.id);
    return it ? Array.from({ length: r.qty }, () => it) : [];
  }).slice(0, MAX);
  const changed = JSON.stringify(cfg) !== JSON.stringify(config);
  const SW: [keyof LabelConfig, string][] = [
    ["shop", "Shop name"], ["nameMy", "Myanmar name"], ["name", "Name"], ["variant", "Colour, storage"],
    ["price", "Price"], ["code", "Item code under the bars"],
  ];

  return (
    <div className="lp">
      <div className="page-head"><h1>Print labels</h1></div>

      <div className="lp-layout">
        <div className="lp-main">
          <section className="card lp-card">
            <AddItemsBar title="Products" items={items} categories={categories} onAdd={add}
              empty="No product matches." />
            {rows.length === 0 ? (
              <p className="hint lp-empty">Search or scan a product above. From a goods receipt, its lines come in here with one sticker per unit.</p>
            ) : (
              <div className="tablewrap">
                <table className="lp-table">
                  <thead><tr><th>Product</th><th className="r">Price</th><th className="r">Stickers</th><th /></tr></thead>
                  <tbody>
                    {rows.map((r) => {
                      const it = byId.get(r.id);
                      if (!it) return null;
                      const opts = (asVariant(it.variant) ?? []).map((x) => x.o).join(" · ");
                      return (
                        <tr key={r.id}>
                          <td><b>{it.model && opts ? `${it.model} · ${opts}` : it.name}</b><small className="mono">{it.code}</small></td>
                          <td className="r">{Number(it.sale_price) > 0 ? labelPrice(Number(it.sale_price), "en") : <span className="hint">No price</span>}</td>
                          <td className="r">
                            <input type="number" min={1} max={MAX} value={r.qty} aria-label={`Stickers of ${it.code}`}
                              onChange={(e) => setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, qty: Math.max(1, Math.min(MAX, Math.floor(Number(e.target.value) || 1))) } : x)))} />
                          </td>
                          <td><button type="button" className="lp-x" aria-label={`Remove ${it.code}`}
                            onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}><X size={16} aria-hidden="true" /></button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot><tr><td colSpan={2}>{rows.length} product{rows.length === 1 ? "" : "s"}</td><td className="r"><b>{total.toLocaleString("en-US")}</b></td><td /></tr></tfoot>
                </table>
              </div>
            )}
          </section>

          <section className="card lp-card">
            <div className="rt-group-box">
              <h3 id="lp-size">Sticker size</h3>
              <div className="lp-sizes" role="radiogroup" aria-labelledby="lp-size">
                {(Object.keys(LABEL_SIZES) as LabelSize[]).map((k) => (
                  <button key={k} type="button" role="radio" aria-checked={cfg.size === k}
                    className={`lp-size${cfg.size === k ? " on" : ""}`} onClick={() => set({ size: k })}>
                    <b>{LABEL_SIZES[k].name}</b><small>{LABEL_SIZES[k].use}</small>
                  </button>
                ))}
              </div>
              {cfg.size === "A4" && (
                <div className="field lp-skip">
                  <label htmlFor="lp-skip">Start at label</label>
                  <input id="lp-skip" type="number" min={1} max={65} value={skip + 1}
                    onChange={(e) => setSkip(Math.max(0, Math.min(64, (Number(e.target.value) || 1) - 1)))} />
                  <span className="hint">On a sheet already partly used: 1 is top left, counting across.</span>
                </div>
              )}
            </div>
            <div className="rt-group-box">
              <h3>On the sticker</h3>
              <div className="lp-switches">
                {SW.map(([k, label]) => (
                  <label key={k} className="rt-switch">
                    <span><span>{label}</span></span>
                    <input type="checkbox" role="switch" checked={cfg[k] as boolean} onChange={(e) => set({ [k]: e.target.checked })} />
                  </label>
                ))}
              </div>
              <div className="field">
                <span className="rt-label" id="lp-digits">Price digits</span>
                <div className="rt-seg" role="radiogroup" aria-labelledby="lp-digits">
                  {([["en", "25,000 Ks"], ["my", "၂၅,၀၀၀ ကျပ်"]] as const).map(([k, l]) => (
                    <button key={k} type="button" role="radio" aria-checked={cfg.digits === k}
                      className={cfg.digits === k ? "on" : ""} onClick={() => set({ digits: k })}>{l}</button>
                  ))}
                </div>
              </div>
              <p className="hint">The bars always carry the item code, so every product can be scanned, with or without a maker&rsquo;s barcode.</p>
            </div>
          </section>
        </div>

        <aside className="lp-side">
          <div className="card lp-preview-card">
            <div className="rt-preview-label">Preview · {LABEL_SIZES[cfg.size].name}</div>
            <div className="lp-preview">
              {sample ? <Sticker it={sample} cfg={cfg} shop={shop} /> : <p className="hint">No products yet.</p>}
            </div>
            <button type="button" className="btn lp-print" disabled={total === 0} onClick={() => window.print()}>
              <Printer size={17} aria-hidden="true" /> Print {Math.min(total, MAX).toLocaleString("en-US")} label{total === 1 ? "" : "s"}
            </button>
            {total > MAX && <p className="hint">Prints the first {MAX.toLocaleString("en-US")}; print the rest after.</p>}
            {canSave && (
              <button type="button" className="btn ghost" disabled={!changed || saving}
                onClick={() => start(async () => setNote(await saveLabelConfig(cfg)))}>
                {saving ? "Saving…" : "Keep as the shop's label"}
              </button>
            )}
            {note?.ok && !changed && <p className="hint" role="status">{note.ok}</p>}
            {note?.error && <p className="alert" role="alert">{note.error}</p>}
            <p className="hint">In the print dialog choose the label printer, paper size {LABEL_SIZES[cfg.size].name.replace(" · 65", "")}, margins none, scale 100%.</p>
          </div>
        </aside>
      </div>

      <PrintHost cfg={cfg}>
        <div className={cfg.size === "A4" ? "lbl-sheet" : "lbl-roll"}>
          {cfg.size === "A4" && Array.from({ length: skip }, (_, i) => <div key={`s${i}`} className="lbl-blank" />)}
          {stickers.map((it, i) => <Sticker key={i} it={it} cfg={cfg} shop={shop} />)}
        </div>
      </PrintHost>
    </div>
  );
}
