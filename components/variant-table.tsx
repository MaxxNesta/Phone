"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { RotateCcw } from "lucide-react";
import type { ActionResult } from "@/lib/actions";
import { optionLabel } from "@/lib/item-code";
import { PartNumbers } from "./part-numbers";
import { ItemPhotoRow } from "./item-photo-row";
import { useNotice } from "@/components/toast";
import type { EditorVariant } from "./item-editor";

const money = (v: string) => (v === "" ? null : Number(v) >= 1e6
  ? `${(Number(v) / 1e6).toFixed(2).replace(/\.?0+$/, "")}M` : Number(v).toLocaleString("en-US", { maximumFractionDigits: 0 }));

/**
 * A model's variants (2026-12-06): one table — options, barcode, today's
 * prices, status — and photos by colour above it. A row opens into its own
 * form, saved on its own (saveItemEdit); prices stay read only (Price levels).
 */
export function VariantTable({ variants, levels, open: initialOpen, action, photosOn, modelName }: {
  variants: EditorVariant[]; levels: string[]; open: string | null;
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>; photosOn: boolean; modelName: string;
}) {
  const [open, setOpen] = useState<string | null>(initialOpen);
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const shown = useMemo(() => variants.filter((v) => !q
    || `${v.code} ${v.name} ${v.parts.map((p) => p.o).join(" ")} ${v.barcode}`.toLowerCase().includes(q.toLowerCase())), [variants, q]);
  const LIMIT = 25;
  const rows = all || q || shown.length <= LIMIT ? shown : shown.slice(0, LIMIT);
  const optionNames = variants[0]?.parts.map((p) => p.a) ?? [];
  // Bring the variant this page was opened for into view (and keep it in the list).
  useEffect(() => {
    if (!initialOpen) return;
    if (variants.findIndex((v) => v.id === initialOpen) >= LIMIT) setAll(true);
    setTimeout(() => document.getElementById(`v-${initialOpen}`)?.scrollIntoView({ block: "center" }), 80);
  }, [initialOpen, variants]);

  // One tile per colour: its photo, or the model's default.
  const colours = useMemo(() => {
    const m = new Map<string, EditorVariant>();
    for (const v of variants) if (v.colour && !m.has(v.colour.id)) m.set(v.colour.id, variants.find((x) => x.colour?.id === v.colour!.id && !x.photoInfo.inherits) ?? v);
    return [...m.values()];
  }, [variants]);
  const go = (id: string) => { setOpen(id); setQ(""); setAll(true); setTimeout(() => document.getElementById(`v-${id}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 60); };

  return (
    <>
      {photosOn && colours.length > 0 && (
        <section className="ie4-sec">
          <h2>Photos by colour<small>A colour&apos;s photo shows on every variant of that colour; the default fills the rest.</small></h2>
          <div className="ie4-colours">
            {colours.map((v) => (
              <button key={v.colour!.id} type="button" className="ie4-col" onClick={() => go(v.id)} title={`Change ${v.colour!.name}'s photo`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <span className={`ie4-ph${v.photoInfo.inherits ? " inherit" : ""}`}>{v.photo ? <img src={v.photo} alt="" /> : "+"}</span>
                <b>{v.colour!.name}</b>
                <small>{v.photoInfo.inherits ? "Add own photo" : "Change"}</small>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="ie4-sec">
        <div className="ie4-vhead">
          <h2>Variants<small>{variants.length} · each sold, stocked and priced on its own</small></h2>
          <input type="search" className="ie4-vsearch" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Storage, region, colour, SKU…" aria-label="Search variants" />
        </div>
        <div className="ie4-vt" role="table" aria-label="Variants">
          <div className="ie4-vr ie4-vth" role="row" style={{ gridTemplateColumns: cols(optionNames.length, levels.length) }}>
            <span /><span>Item code</span>{optionNames.map((a) => <span key={a}>{a.charAt(0).toUpperCase() + a.slice(1)}</span>)}
            <span>Barcode</span>{levels.map((l) => <span key={l} className="r">{l}</span>)}<span>Status</span>
          </div>
          {rows.map((v) => (
            <div key={v.id} id={`v-${v.id}`} className={`ie4-vbox${open === v.id ? " open" : ""}${v.isActive ? "" : " off"}`}>
              <button type="button" className="ie4-vr" role="row" aria-expanded={open === v.id}
                style={{ gridTemplateColumns: cols(optionNames.length, levels.length) }}
                onClick={() => setOpen(open === v.id ? null : v.id)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <span className="ie4-vthumb">{v.photo ? <img src={v.photo} alt="" /> : null}</span>
                <code>{v.code}</code>
                {optionNames.map((a) => <span key={a}>{v.parts.find((p) => p.a === a)?.o ?? "—"}</span>)}
                <span>{v.barcode || <em className="ie4-miss">Add barcode</em>}</span>
                {v.prices.map((p, i) => <span key={i} className="r num">{money(p) ?? <em className="ie4-miss">—</em>}</span>)}
                <span><span className={`ie4-st${v.isActive ? " on" : ""}`}>{v.isActive ? "Active" : "Hidden"}</span></span>
              </button>
              {open === v.id && <VariantForm v={v} action={action} photosOn={photosOn} modelName={modelName} />}
            </div>
          ))}
          {rows.length === 0 && <p className="ie3-hint ie4-pad">No variant matches.</p>}
          {rows.length < shown.length && (
            <p className="ie3-hint ie4-pad">Showing {rows.length} of {shown.length} · <button type="button" className="linkish" onClick={() => setAll(true)}>show all</button></p>
          )}
        </div>
      </section>
    </>
  );
}

/** Columns: photo, SKU, each option, barcode, each price level, status. */
const cols = (options: number, levels: number) =>
  `32px 84px ${"minmax(60px, 1fr) ".repeat(options)}minmax(110px, 1.1fr) ${"80px ".repeat(levels)}76px`;

/** One variant's own fields, saved on their own; the model's stay as they are. */
function VariantForm({ v, action, photosOn, modelName }: {
  v: EditorVariant; action: (prev: unknown, fd: FormData) => Promise<ActionResult>; photosOn: boolean; modelName: string;
}) {
  const router = useRouter();
  const tc = useTranslations("productCatalogue");
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state);
  const defaultName = `${modelName} ${v.parts.map((p) => optionLabel(p.a, p.o)).join(" / ")}`.trim();
  const start = () => ({ name: v.name, nameCustom: v.nameCustom, code: v.code, barcode: v.barcode, weightKg: v.weightKg, active: v.isActive });
  const [f, setF] = useState(start);
  const [touched, setTouched] = useState(false);
  const [rk, setRk] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => { setF(start()); setTouched(false); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [v]);
  useEffect(() => { if (state && "ok" in state) router.refresh(); }, [state, router]);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const dirty = touched || JSON.stringify(f) !== JSON.stringify(start());

  return (
    <form ref={formRef} action={formAction} className="ie4-vedit ie3-body" onChange={() => setTouched(true)}>
      <input type="hidden" name="id" value={v.id} />
      <input type="hidden" name="name" value={f.name} />
      <input type="hidden" name="name_custom" value={f.nameCustom ? "1" : "0"} />
      <input type="hidden" name="code" value={f.code} />
      <input type="hidden" name="barcode" value={f.barcode} />
      <input type="hidden" name="weight_kg" value={f.weightKg} />
      <input type="hidden" name="is_active" value={f.active ? "1" : "0"} />
      <div className="ie3-grid">
        <label className="ie3-field wide">
          <span>Full name</span>
          <span className="ie3-name">
            <input value={f.name} maxLength={200} onChange={(e) => set({ name: e.target.value, nameCustom: e.target.value.trim() !== defaultName })} />
            {f.nameCustom && (
              <button type="button" className="ie3-reset" title="Back to the name made from the options" aria-label="Reset name"
                onClick={() => set({ name: defaultName, nameCustom: false })}><RotateCcw size={13} aria-hidden="true" /></button>
            )}
          </span>
        </label>
        <label className="ie3-field"><span>Variant item code</span>
          <input value={f.code} className="mono" style={{ textTransform: "uppercase" }} onChange={(e) => set({ code: e.target.value })} /></label>
        <label className="ie3-field"><span>Barcode</span>
          <input value={f.barcode} inputMode="numeric" className="mono" placeholder="Scan or type" onChange={(e) => set({ barcode: e.target.value })} /></label>
        <label className="ie3-field"><span>Weight (kg)</span>
          <input value={f.weightKg} type="number" inputMode="decimal" min="0" step="any" placeholder="e.g. 0.2" onChange={(e) => set({ weightKg: e.target.value })} /></label>
        <label className="ie3-field"><span>Status</span>
          <select value={f.active ? "1" : "0"} onChange={(e) => set({ active: e.target.value === "1" })}>
            <option value="1">Active</option><option value="0">Hidden</option>
          </select></label>
      </div>
      {photosOn && v.photoInfo.scope && (
        <ItemPhotoRow key={`p${rk}`} mode="variant" shown={v.photo} own={v.photoInfo.inherits ? null : v.photo} info={v.photoInfo} variants={0} onChange={() => setTouched(true)} />
      )}
      {v.partNumbers && <PartNumbers key={`n${rk}`} initial={v.partNumbers} />}
      <div className="ie4-vfoot">
        <span className="ie3-hint">
          Prices for {v.code}: <Link href={`/items/prices?q=${encodeURIComponent(v.code)}`}>set in Price levels →</Link>
          {" · "}<Link href={`/items/stock?q=${encodeURIComponent(v.code)}`}>{tc("stockImeis")}</Link>
        </span>
        <button type="button" className="ie3-btn" disabled={!dirty} onClick={() => { setF(start()); setTouched(false); setRk((k) => k + 1); }}>Cancel</button>
        <button type="submit" className="ie3-btn primary" disabled={pending || !dirty || !f.name.trim() || !f.code.trim()}>{pending ? "Saving…" : "Save variant"}</button>
      </div>
    </form>
  );
}
