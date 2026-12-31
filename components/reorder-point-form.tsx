"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import type { ActionResult } from "@/lib/actions";
import { reorderChoices } from "@/lib/stock-detail";
import { useTranslations } from "next-intl";
import { useNotice } from "@/components/toast";

import { SearchSelect } from "@/components/search-select";
/** A model and the variants on its shelves; a plain item has none. */
type Model = { id: string; name: string; category: string; variants: { id: string; parts: { a: string; o: string }[] }[] };
type Location = { id: string; code: string; name: string };

/**
 * "+ Reorder point" and the dialog it opens. A small form asked in place,
 * rather than one that unfolds into the page and pushes the stock list down.
 * Closes itself once the point is saved: the page comes back with one more.
 */
export function AddReorderPointForm({
  action,
  locations,
  count,
}: {
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  locations: Location[];
  /** Reorder points already set: when it changes, the save went through. */
  count: number;
}) {
  const t = useTranslations("inventory");
  const c = useTranslations("common");
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never,
    null
  );
  useNotice(state);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  // The catalogue to choose from, fetched the first time the form opens.
  const [items, setItems] = useState<Model[] | null>(null);
  const nothingToChooseFrom = locations.length === 0 || (items !== null && items.length === 0);
  useEffect(() => {
    if (!open || items) return;
    reorderChoices().then((list) => {
      setItems(list);
      const first = [...new Set(list.map((m) => m.category))].sort()[0] ?? "";
      setCategory(first);
      setModelId(list.find((m) => m.category === first)?.id ?? "");
    }).catch(() => setItems([]));
  }, [open, items]);
  const all = items ?? [];

  // Model, then each option in turn — storage, colour, SIM — offering only
  // what that model actually comes in, down to the one variant.
  const categories = [...new Set(all.map((m) => m.category))].sort();
  const [category, setCategory] = useState("");
  const models = all.filter((m) => m.category === category);
  const [modelId, setModelId] = useState("");
  const [picked, setPicked] = useState<Record<string, string>>({});
  const model = models.find((m) => m.id === modelId);
  const attrs = model ? [...new Set(model.variants.flatMap((v) => v.parts.map((p) => p.a)))] : [];
  const matching = (upTo: number) => (model?.variants ?? []).filter((v) =>
    attrs.slice(0, upTo).every((a) => !picked[a] || v.parts.some((p) => p.a === a && p.o === picked[a])));
  const variant = model && model.variants.length > 0
    ? (() => { const m = matching(attrs.length); return m.length === 1 ? m[0] : null; })()
    : null;
  const itemId = model ? (model.variants.length === 0 ? model.id : variant?.id ?? "") : "";

  useEffect(() => { setOpen(false); }, [count]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)} disabled={nothingToChooseFrom}
        title={nothingToChooseFrom ? t("rp.needs") : undefined}>
        {t("rp.new")}
      </button>
      <dialog ref={ref} className="confirm sheetish"
        onCancel={(e) => { e.preventDefault(); setOpen(false); }}
        onClick={(e) => { if (e.target === ref.current) setOpen(false); }}>
        <form action={formAction} className="confirm-panel">
          <h2 className="confirm-title">{t("rp.newTitle")}</h2>
          <p className="confirm-detail">{t("rp.newDetail")}</p>
          {state && "error" in state && <div className="alert" style={{ marginTop: 10 }}>{state.error}</div>}
          {items === null && <p className="confirm-detail" aria-busy="true">Loading…</p>}

          <div className="sheet-fields">
            <input type="hidden" name="item_id" value={itemId} />
            <div className="sheet-row">
              <div className="field">
                <label htmlFor="rp-cat">{c("category")}</label>
                <SearchSelect id="rp-cat" value={category} onChange={(e) => {
                  setCategory(e.target.value);
                  setModelId(all.find((m) => m.category === e.target.value)?.id ?? "");
                  setPicked({});
                }}>
                  {categories.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
                </SearchSelect>
              </div>
              <div className="field">
                <label htmlFor="rp-item">{category ? c("model", { category }) : t("rp.model")}</label>
                <select id="rp-item" value={modelId} onChange={(e) => { setModelId(e.target.value); setPicked({}); }}>
                  {models.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
              </div>
            </div>
            {attrs.length > 0 && (
              <div className="sheet-row">
                {attrs.map((a, n) => {
                  const opts = [...new Set(matching(n).flatMap((v) => v.parts.filter((p) => p.a === a).map((p) => p.o)))];
                  return (
                    <div className="field" key={a}>
                      <label htmlFor={`rp-${a}`}>{a}</label>
                      <select id={`rp-${a}`} value={picked[a] ?? ""}
                        onChange={(e) => {
                          // A change here may rule out what is chosen after it.
                          const next: Record<string, string> = {};
                          for (const x of attrs.slice(0, n)) if (picked[x]) next[x] = picked[x];
                          if (e.target.value) next[a] = e.target.value;
                          setPicked(next);
                        }}>
                        <option value="" data-hint>{t("rp.choose")}</option>
                        {opts.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    </div>
                  );
                })}
              </div>
            )}
            {locations.length === 1 ? (
              <input type="hidden" name="location_id" value={locations[0].id} />
            ) : (
              <div className="field">
                <label htmlFor="rp-loc">{c("warehouse")}</label>
                <select id="rp-loc" name="location_id" required>
                  {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </div>
            )}
            <div className="sheet-row">
              <div className="field">
                <label htmlFor="rp-min">{t("stk.minQty")}</label>
                <input id="rp-min" name="min_qty" type="number" min="0" step="any" required placeholder="2" />
              </div>
              <div className="field">
                <label htmlFor="rp-max">{t("stk.maxQty")}</label>
                <input id="rp-max" name="max_qty" type="number" min="0" step="any" placeholder={t("rp.maxEmpty")} />
              </div>
            </div>
            <p className="confirm-detail" style={{ margin: 0 }}>{t("rp.maxHint")}</p>
          </div>

          <div className="confirm-actions">
            <button type="button" className="ghost" onClick={() => setOpen(false)}>{c("cancel")}</button>
            <button type="submit" disabled={pending || !itemId}>{pending ? c("saving") : c("save")}</button>
          </div>
        </form>
      </dialog>
    </>
  );
}
