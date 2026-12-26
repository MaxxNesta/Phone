"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { CatalogueModel } from "@/lib/catalogue";

/**
 * Products as a catalogue (2026-12-06, owner-approved preview): categories
 * down the side, models with their variants folded under them, today's
 * price, and a Set up column saying what is missing (a price, a barcode, a
 * photo) — never stock. Clicking a model opens it beside the list (a sheet on
 * a phone); Edit opens its form directly. Prices are only ever set in Price
 * levels: every price gap links there.
 */

const TRACK: Record<string, [string, string]> = {
  IMEI: ["IMEI", "t-imei"], SERIAL: ["Serial", "t-serial"], OPTIONAL: ["Optional serial", "t-opt"], NONE: ["Quantity", "t-qty"],
};
const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2).replace(/\.?0+$/, "")}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
const full = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const priceHref = (code: string) => `/items/prices?q=${encodeURIComponent(code)}`;

type Props = {
  models: CatalogueModel[]; levels: string[]; matched: number; page: number; pages: number;
  /** The user's branch price list, an index into levels (0286); null sells at the sale price. */
  own?: number | null;
  totals: { products: number; models: number; tracked: number; byQty: number; needSetup: number; hidden: number; bought: number };
  categories: { id: string; name: string; n: number }[]; brands: { name: string; n: number }[];
  sp: Record<string, string | undefined>; photosOn: boolean;
  /** Every code and name, for suggestions while typing. */
  index: { c: string; n: string; m: string; v: string | null; a: boolean }[];
  /** Export and Delete, drawn by the page (they keep their own logic). */
  tools: React.ReactNode;
};

export function ProductCatalogue({ models, levels, own = null, matched, page, pages, totals, categories, brands, sp, photosOn, tools, index }: Props) {
  const t = useTranslations("productCatalogue");
  const trackName = (k: string) => (k === "SERIAL" ? t("trackSerial") : k === "Serial" ? t("trackSerial") : k === "Optional serial" ? t("trackOptionalSerial") : k === "Quantity" ? t("trackQty") : k);
  const gapName = (g: string) => (g === "price" ? t("priceGap") : g === "barcode" ? t("gapBarcode") : g === "photo" ? t("gapPhoto") : g);
  const router = useRouter();
  const [busy, start] = useTransition();
  const [pick, setPick] = useState<string | null>(models[0]?.id ?? null);
  const [sheet, setSheet] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [text, setText] = useState(sp.q ?? "");
  const [allBrands, setAllBrands] = useState(false);
  // Suggestions while typing: codes that start with it first, then codes and names that contain it.
  const [sugOpen, setSugOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const lastQ = useRef(sp.q ?? "");
  const want = useRef<{ m: string; v: string | null } | null>(null);
  const [hit, setHit] = useState<string | null>(null);
  const suggestions = useMemo(() => {
    const t = text.trim().toLowerCase();
    if (!t) return [];
    const rank = (x: (typeof index)[number]) => {
      const c = x.c.toLowerCase();
      return c === t ? 0 : c.startsWith(t) ? 1 : c.includes(t) ? 2 : x.n.toLowerCase().includes(t) ? 3 : 9;
    };
    return index.map((x) => ({ x, r: rank(x) + (x.a ? 0 : 4) })).filter((y) => y.r < 9)
      .sort((p, q) => p.r - q.r || p.x.c.localeCompare(q.x.c)).slice(0, 8).map((y) => y.x);
  }, [text, index]);
  const view = sp.view === "cards" ? "cards" : "list";
  useEffect(() => {
    // A suggestion picked: open that model (and its variant row) once the list has it.
    const w = want.current;
    if (w && models.some((m) => m.id === w.m)) {
      want.current = null;
      setPick(w.m);
      if (w.v) {
        setOpen((o) => ({ ...o, [w.m]: true }));
        setHit(w.v);
        setTimeout(() => document.getElementById(`pv-${w.v}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 80);
      }
      return;
    }
    setPick((p) => (models.some((m) => m.id === p) ? p : models[0]?.id ?? null));
  }, [models]);

  const nav = (patch: Record<string, string | null>) => {
    const u = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(patch)) { if (v) u.set(k, v); else u.delete(k); }
    if (!("page" in patch)) u.delete("page");
    const qs = u.toString();
    start(() => router.replace(`/products${qs ? `?${qs}` : ""}`, { scroll: false }));
  };
  useEffect(() => {
    if (text.trim() === lastQ.current.trim()) return;
    const t = setTimeout(() => { lastQ.current = text.trim(); nav({ q: text.trim() || null }); }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const m = models.find((x) => x.id === pick) ?? null;
  // What the user's branch sells it at (0286): its own list where priced, else the sale price.
  const priceOf = (v: CatalogueModel["variants"][number]) => (own != null ? v.prices[own] ?? v.prices[0] : v.prices[0]);
  const atSale = (v: CatalogueModel["variants"][number]) => own != null && v.prices[own] == null && v.prices[0] != null;
  const allAtSale = (x: CatalogueModel) => { const live = x.variants.filter((v) => v.active); return live.length > 0 && live.every(atSale); };
  const range = (x: CatalogueModel) => {
    const p = x.variants.filter((v) => v.active).map(priceOf).filter((v): v is number => v != null);
    if (!p.length) return null;
    const lo = Math.min(...p), hi = Math.max(...p);
    return lo === hi ? (x.isModel ? short(lo) : full(lo)) : `${short(lo)} – ${short(hi)}`;
  };
  const choose = (id: string) => { setPick(id); setSheet(true); };
  const takeSuggestion = (x: (typeof index)[number]) => {
    setText(x.c); setSugOpen(false); lastQ.current = x.c;
    want.current = { m: x.m, v: x.v };
    nav({ q: x.c, show: x.a ? null : "all" });
  };
  const editHref = (x: CatalogueModel) => `/items/${x.id}/edit`;
  /** A shop that only counts its goods has nothing to filter by number. */
  const numbered = totals.tracked > 0 || Boolean(sp.tracking);

  return (
    <div className={`pc${busy ? " pc-busy" : ""}`}>
      <div className="pc-line">
        <span>{t.rich("lineProducts", { n: totals.products.toLocaleString("en-US"), b: (c) => <b>{c}</b> })}</span><i />
        <span>{t.rich("lineModels", { n: totals.models.toLocaleString("en-US"), b: (c) => <b>{c}</b> })}</span><i />
        {numbered && <><span>{t.rich("lineTracked", { n: totals.tracked.toLocaleString("en-US"), b: (c) => <b>{c}</b> })}</span><i /></>}
        <span>{t.rich("lineQty", { n: totals.byQty.toLocaleString("en-US"), b: (c) => <b>{c}</b> })}</span>
        {totals.needSetup > 0 && (
          <button type="button" className={`pc-need${sp.setup === "1" ? " on" : ""}`} onClick={() => nav({ setup: sp.setup === "1" ? null : "1" })}>
            {t("needSetup", { n: totals.needSetup })}
          </button>
        )}
      </div>

      <div className="pc-grid">
        <aside className="pc-rail" aria-label={t("categories")}>
          <span className="pc-rail-h">{t("categories")}</span>
          <button type="button" className={!sp.category ? "on" : ""} onClick={() => nav({ category: null })}>{t("allProducts")}<em>{totals.products}</em></button>
          {categories.map((c) => (
            <button key={c.id} type="button" className={sp.category === c.id ? "on" : ""} onClick={() => nav({ category: c.id })}>{c.name}<em>{c.n}</em></button>
          ))}
          {brands.length > 1 && <>
            <span className="pc-rail-h">{t("brands")}</span>
            {[...brands].sort((x, y) => y.n - x.n).slice(0, allBrands ? undefined : 8).map((b) => (
              <button key={b.name} type="button" className={text === b.name ? "on" : ""} onClick={() => setText(text === b.name ? "" : b.name)}>{b.name}<em>{b.n}</em></button>
            ))}
            {brands.length > 8 && <button type="button" className="pc-more" onClick={() => setAllBrands(!allBrands)}>{allBrands ? t("fewer") : t("more", { n: brands.length - 8 })}</button>}
          </>}
          {totals.hidden > 0 && <>
            <span className="pc-rail-h">{t("hidden")}</span>
            <button type="button" className={sp.show === "hidden" ? "on" : ""} onClick={() => nav({ show: sp.show === "hidden" ? null : "hidden" })}>{t("hiddenProducts")}<em>{totals.hidden}</em></button>
            {(totals.bought > 0 || sp.kind === "bought") && <>
              <span className="pc-rail-h">{t("notForSale")}</span>
              <button type="button" className={sp.kind === "bought" ? "on" : ""} onClick={() => nav({ kind: sp.kind === "bought" ? null : "bought", category: null })}>{t("boughtForBusiness")}<em>{totals.bought}</em></button>
            </>}
          </>}
          <Link href="/items/categories" className="pc-rail-link">{t("railLink")}</Link>
        </aside>

        <section className="pc-main">
          <div className="pc-bar">
            <div className="pc-searchwrap">
              <label className="pc-search"><span aria-hidden="true">⌕</span>
                <input value={text} placeholder={t("searchPlaceholder")} aria-label={t("searchAria")}
                  role="combobox" aria-expanded={sugOpen && suggestions.length > 0} aria-controls="pc-sug" aria-autocomplete="list"
                  onChange={(e) => { setText(e.target.value); setSugOpen(true); setHi(0); }}
                  onFocus={() => setSugOpen(true)} onBlur={() => setTimeout(() => setSugOpen(false), 120)}
                  onKeyDown={(e) => {
                    if (!sugOpen || suggestions.length === 0) return;
                    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(suggestions.length - 1, h + 1)); }
                    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
                    else if (e.key === "Enter") { e.preventDefault(); takeSuggestion(suggestions[hi]); }
                    else if (e.key === "Escape") setSugOpen(false);
                  }} />
              </label>
              {sugOpen && suggestions.length > 0 && (
                <ul className="pc-sug" id="pc-sug" role="listbox">
                  {suggestions.map((x, i) => (
                    <li key={`${x.c}-${x.v ?? x.m}`} role="option" aria-selected={i === hi}
                      onMouseDown={(e) => { e.preventDefault(); takeSuggestion(x); }} onMouseEnter={() => setHi(i)}>
                      <code>{x.c}</code><span>{x.n}</span>{!x.a && <em>{t("hidden")}</em>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {numbered && <span className="pc-chips" role="group" aria-label={t("trackingAria")}>
              {[["", t("anyTracking")], ["IMEI", "IMEI"], ["SERIAL", t("trackSerial")], ["OPTIONAL", t("trackOptional")], ["NONE", t("trackQty")]].map(([v, l]) => (
                <button key={v} type="button" className={(sp.tracking ?? "") === v ? "on" : ""} onClick={() => nav({ tracking: v || null })}>{l}</button>
              ))}
            </span>}
            <span className="pc-chips" role="group" aria-label={t("viewAria")}>
              <button type="button" className={view === "list" ? "on" : ""} onClick={() => nav({ view: null })}>{t("viewList")}</button>
              <button type="button" className={view === "cards" ? "on" : ""} onClick={() => nav({ view: "cards" })}>{t("viewCards")}</button>
            </span>
            <span className="pc-tools">{tools}</span>
          </div>

          {view === "list" ? (
            <div className="pc-list">
              <div className="pc-cols"><span>{t("colModel")}</span><span>{t("colTracking")}</span><span className="r">{t("colPrice", { level: levels[own ?? 0] ?? "—" })}</span><span>{t("colSetup")}</span></div>
              {models.map((x) => {
                const many = x.isModel && x.variants.length > 0;
                const isOpen = !!open[x.id];
                const [tk, tc] = TRACK[x.tracking] ?? [x.tracking, "t-qty"];
                const tl = trackName(tk);
                const firstCode = x.variants[0]?.code ?? x.code;
                return (
                  <div key={x.id} className={`pc-fam${pick === x.id ? " on" : ""}`}>
                    <div className="pc-row" role="button" tabIndex={0} onClick={() => choose(x.id)} onKeyDown={(e) => { if (e.key === "Enter") choose(x.id); }}>
                      <span className="pc-name">
                        {many ? (
                          <button type="button" className="pc-fold" aria-expanded={isOpen} aria-label={isOpen ? t("foldVariants") : t("showVariants")}
                            onClick={(e) => { e.stopPropagation(); setOpen({ ...open, [x.id]: !isOpen }); }}>{isOpen ? "▾" : "▸"}</button>
                        ) : <input type="checkbox" className="bulk-pick pc-pick" value={x.variants[0]?.id ?? x.id} aria-label={t("selectRow", { name: x.name })} onClick={(e) => e.stopPropagation()} />}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <span className="pc-thumb">{x.photo ? <img src={x.photo} alt="" /> : null}</span>
                        <span className="pc-nm"><b>{x.name}</b><small>{[x.brand, x.category, many ? t("variantsN", { n: x.variants.length }) : x.code].filter(Boolean).join(" · ")}</small></span>
                      </span>
                      <span><span className={`pc-trk ${tc}`}>{tl}</span></span>
                      <span className="r num">{x.bought ? <span className="pc-only">{t("notSold")}</span> : range(x) ?? <Link className="pc-miss" href={priceHref(firstCode)} onClick={(e) => e.stopPropagation()}>{t("setPrice")}</Link>}
                        {!x.bought && allAtSale(x) && <small className="pc-atsale">{t("atSalePrice")}</small>}</span>
                      <span className="pc-gaps">{x.gaps.length ? x.gaps.map((g) => g === "price"
                        ? <Link key={g} className="pc-gap" href={priceHref(firstCode)} onClick={(e) => e.stopPropagation()}>{t("priceGap")}</Link>
                        : <span key={g} className="pc-gap">{gapName(g)}</span>) : <span className="pc-ok">{t("ready")}</span>}</span>
                    </div>
                    {many && isOpen && x.variants.map((v) => (
                      <div key={v.id} id={`pv-${v.id}`} className={`pc-var${v.active ? "" : " off"}${hit === v.id ? " hit" : ""}`}>
                        <span className="pc-vname">
                          <input type="checkbox" className="bulk-pick pc-pick" value={v.id} aria-label={t("selectRow", { name: v.name })} />
                          <Link href={`/items/${v.id}/edit`}><code>{v.code}</code></Link>
                          {v.options.map((o) => <span key={o} className="pc-tag">{o}</span>)}
                          {!v.active && <span className="pc-hidden">{t("hidden")}</span>}
                        </span>
                        <span className="r num">{x.bought ? null : priceOf(v) != null ? full(priceOf(v)!) : <Link className="pc-miss" href={priceHref(v.code)}>{t("setPrice")}</Link>}
                          {!x.bought && atSale(v) && !allAtSale(x) && <small className="pc-atsale">{t("atSalePrice")}</small>}</span>
                        <span className="pc-gaps">{!v.barcode && v.active && <span className="pc-gap">{t("gapBarcode")}</span>}</span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="pc-cards">
              {models.map((x) => (
                <button key={x.id} type="button" className={`pc-card${pick === x.id ? " on" : ""}`} onClick={() => choose(x.id)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <span className="pc-pic">{x.photo ? <img src={x.photo} alt="" /> : <small>{photosOn ? t("noPhoto") : ""}</small>}</span>
                  <b>{x.name}</b>
                  <small>{x.isModel ? t("variantsN", { n: x.variants.length }) : x.code} · {trackName((TRACK[x.tracking] ?? [x.tracking])[0])}</small>
                  <span className="pc-card-p">{x.bought ? <em>{t("notSold")}</em> : range(x) ? t("fromPrice", { price: range(x)!.split(" –")[0] }) : <em className="pc-miss">{t("noPrice")}</em>}</span>
                </button>
              ))}
            </div>
          )}
          {models.length === 0 && <p className="pc-none">{t("nothing")}</p>}
          {pages > 1 && (
            <div className="pc-pager">
              {page > 1 && <button type="button" className="pl-ghost" onClick={() => nav({ page: page > 2 ? String(page - 1) : null })}>{t("previous")}</button>}
              <span>{t("pageOf", { page, pages, matched })}</span>
              {page < pages && <button type="button" className="pl-ghost" onClick={() => nav({ page: String(page + 1) })}>{t("next")}</button>}
            </div>
          )}
        </section>

        <aside className="pc-side">
          {sheet && <button type="button" className="pc-scrim" aria-label={t("close")} onClick={() => setSheet(false)} />}
          {m && (
            <section className={`pc-panel${sheet ? " up" : ""}`} aria-label={m.name}>
              <button type="button" className="pc-grab" aria-label={t("close")} onClick={() => setSheet(false)}><i /></button>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {(m.photo || photosOn) && <span className="pc-pic lg">{m.photo ? <img src={m.photo} alt="" /> : <small>{t("noPhoto")}</small>}</span>}
              <div><h2>{m.name}</h2><p className="pc-sub">{[m.brand, m.category, trackName((TRACK[m.tracking] ?? [m.tracking])[0])].filter(Boolean).join(" · ")}</p></div>
              {m.bought ? <p className="pc-only">{t("boughtNote")}</p> : <>
              <div className="pc-check">
                {([[t("checkCategory"), true, null],
                  [m.isModel ? t("checkPriceModel") : t("checkPrice"), !m.gaps.includes("price"), priceHref(m.isModel ? m.name : m.variants[0]?.code ?? m.code)],
                  ...(photosOn ? [[t("gapPhoto"), !m.gaps.includes("photo"), null]] : []),
                  [m.isModel ? t("checkBarcodeModel") : t("checkBarcode"), !m.gaps.includes("barcode"), null]] as [string, boolean, string | null][]).map(([l, ok, href]) => (
                  <span key={l} className={ok ? "ok" : "no"}><i aria-hidden="true">{ok ? "✓" : "!"}</i>{l}{!ok && href && <Link href={href}>{t("setInLevels")}</Link>}</span>
                ))}
              </div>
              <div className="pc-ph"><b>{t("pricesToday")}</b><Link href={priceHref(m.isModel ? m.name : m.variants[0]?.code ?? m.code)}>{m.isModel ? t("setAllInLevels") : t("setInLevels")}</Link></div>
              <table className="pc-tbl">
                <colgroup><col />{levels.map((l) => <col key={l} className="pc-tbl-p" />)}</colgroup>
                <thead><tr><th>{m.isModel ? t("thVariant") : t("thUnit")}</th>{levels.map((l, i) => <th key={l} className={`r${i === own ? " own" : ""}`} title={l}>{l}</th>)}</tr></thead>
                <tbody>{m.variants.filter((v) => v.active).slice(0, 8).map((v) => (
                  <tr key={v.id}><td>{m.isModel
                    ? <Link className="pc-tbl-v" href={priceHref(v.code)} title={t("setVariantPrice")}><code>{v.code}</code><b>{m.name}</b><small>{v.options.join(" · ")}</small></Link>
                    : t("baseUnit")}</td>
                    {v.prices.map((p, i) => <td key={i} className={`r num${i === own ? " own" : ""}`}>{p != null ? short(p) : i === own ? <span className="pc-atsale" title={t("atSalePrice")}>—</span> : <em className="pc-miss">—</em>}</td>)}</tr>
                ))}</tbody>
              </table>
              {m.isModel && m.variants.filter((v) => v.active).length > 8 && <p className="pc-only">{t("firstN", { n: m.variants.filter((v) => v.active).length })}</p>}
              <p className="pc-only">{t("pricesOnly")}</p>
              </>}
              <div className="pc-acts">
                <Link href={editHref(m)} className="pc-black">{m.isModel ? t("editModel") : t("editProduct")}</Link>
                {!m.bought && <Link href={`/items/stock?q=${encodeURIComponent(m.isModel ? m.name : m.code)}`} className="pl-ghost pc-ghost">{t("stockImeis")}</Link>}
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
