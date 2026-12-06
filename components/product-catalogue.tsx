"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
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
const GAP: Record<string, string> = { price: "Price", barcode: "Barcode", photo: "Photo" };

type Props = {
  models: CatalogueModel[]; levels: string[]; matched: number; page: number; pages: number;
  totals: { products: number; models: number; tracked: number; byQty: number; needSetup: number; hidden: number };
  categories: { id: string; name: string; n: number }[]; brands: { name: string; n: number }[];
  sp: Record<string, string | undefined>; photosOn: boolean;
  /** Every code and name, for suggestions while typing. */
  index: { c: string; n: string; m: string; v: string | null; a: boolean }[];
  /** Export and Delete, drawn by the page (they keep their own logic). */
  tools: React.ReactNode;
};

export function ProductCatalogue({ models, levels, matched, page, pages, totals, categories, brands, sp, photosOn, tools, index }: Props) {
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
  const range = (x: CatalogueModel) => {
    const p = x.variants.filter((v) => v.active).map((v) => v.prices[0]).filter((v): v is number => v != null);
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

  return (
    <div className={`pc${busy ? " pc-busy" : ""}`}>
      <div className="pc-line">
        <span><b>{totals.products.toLocaleString("en-US")}</b> products</span><i />
        <span><b>{totals.models.toLocaleString("en-US")}</b> models</span><i />
        <span><b>{totals.tracked.toLocaleString("en-US")}</b> by IMEI or serial</span><i />
        <span><b>{totals.byQty.toLocaleString("en-US")}</b> by quantity</span>
        {totals.needSetup > 0 && (
          <button type="button" className={`pc-need${sp.setup === "1" ? " on" : ""}`} onClick={() => nav({ setup: sp.setup === "1" ? null : "1" })}>
            {totals.needSetup} {totals.needSetup === 1 ? "model needs" : "models need"} setting up
          </button>
        )}
      </div>

      <div className="pc-grid">
        <aside className="pc-rail" aria-label="Categories">
          <span className="pc-rail-h">Categories</span>
          <button type="button" className={!sp.category ? "on" : undefined} onClick={() => nav({ category: null })}>All products<em>{totals.products}</em></button>
          {categories.map((c) => (
            <button key={c.id} type="button" className={sp.category === c.id ? "on" : undefined} onClick={() => nav({ category: c.id })}>{c.name}<em>{c.n}</em></button>
          ))}
          {brands.length > 1 && <>
            <span className="pc-rail-h">Brands</span>
            {[...brands].sort((x, y) => y.n - x.n).slice(0, allBrands ? undefined : 8).map((b) => (
              <button key={b.name} type="button" className={text === b.name ? "on" : undefined} onClick={() => setText(text === b.name ? "" : b.name)}>{b.name}<em>{b.n}</em></button>
            ))}
            {brands.length > 8 && <button type="button" className="pc-more" onClick={() => setAllBrands(!allBrands)}>{allBrands ? "Fewer" : `${brands.length - 8} more`}</button>}
          </>}
          {totals.hidden > 0 && <>
            <span className="pc-rail-h">Hidden</span>
            <button type="button" className={sp.show === "hidden" ? "on" : undefined} onClick={() => nav({ show: sp.show === "hidden" ? null : "hidden" })}>Hidden products<em>{totals.hidden}</em></button>
          </>}
          <Link href="/items/categories" className="pc-rail-link">Categories, brands and units are set up in Settings › Catalogue</Link>
        </aside>

        <section className="pc-main">
          <div className="pc-bar">
            <div className="pc-searchwrap">
              <label className="pc-search"><span aria-hidden="true">⌕</span>
                <input value={text} placeholder="Code, name, storage, colour…" aria-label="Search products"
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
                      <code>{x.c}</code><span>{x.n}</span>{!x.a && <em>Hidden</em>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <span className="pc-chips" role="group" aria-label="Tracking">
              {[["", "Any tracking"], ["IMEI", "IMEI"], ["SERIAL", "Serial"], ["OPTIONAL", "Optional"], ["NONE", "Quantity"]].map(([v, l]) => (
                <button key={v} type="button" className={(sp.tracking ?? "") === v ? "on" : undefined} onClick={() => nav({ tracking: v || null })}>{l}</button>
              ))}
            </span>
            <span className="pc-chips" role="group" aria-label="View">
              <button type="button" className={view === "list" ? "on" : undefined} onClick={() => nav({ view: null })}>List</button>
              <button type="button" className={view === "cards" ? "on" : undefined} onClick={() => nav({ view: "cards" })}>Cards</button>
            </span>
            <span className="pc-tools">{tools}</span>
          </div>

          {view === "list" ? (
            <div className="pc-list">
              <div className="pc-cols"><span>Model</span><span>Tracking</span><span className="r">Selling price · {levels[0] ?? "—"}</span><span>Set up</span></div>
              {models.map((x) => {
                const many = x.isModel && x.variants.length > 0;
                const isOpen = !!open[x.id];
                const [tl, tc] = TRACK[x.tracking] ?? [x.tracking, "t-qty"];
                const firstCode = x.variants[0]?.code ?? x.code;
                return (
                  <div key={x.id} className={`pc-fam${pick === x.id ? " on" : ""}`}>
                    <div className="pc-row" role="button" tabIndex={0} onClick={() => choose(x.id)} onKeyDown={(e) => { if (e.key === "Enter") choose(x.id); }}>
                      <span className="pc-name">
                        {many ? (
                          <button type="button" className="pc-fold" aria-expanded={isOpen} aria-label={isOpen ? "Fold variants" : "Show variants"}
                            onClick={(e) => { e.stopPropagation(); setOpen({ ...open, [x.id]: !isOpen }); }}>{isOpen ? "▾" : "▸"}</button>
                        ) : <input type="checkbox" className="bulk-pick pc-pick" value={x.variants[0]?.id ?? x.id} aria-label={`Select ${x.name}`} onClick={(e) => e.stopPropagation()} />}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <span className="pc-thumb">{x.photo ? <img src={x.photo} alt="" /> : null}</span>
                        <span className="pc-nm"><b>{x.name}</b><small>{[x.brand, x.category, many ? `${x.variants.length} variants` : x.code].filter(Boolean).join(" · ")}</small></span>
                      </span>
                      <span><span className={`pc-trk ${tc}`}>{tl}</span></span>
                      <span className="r num">{range(x) ?? <Link className="pc-miss" href={priceHref(firstCode)} onClick={(e) => e.stopPropagation()}>Set price →</Link>}</span>
                      <span className="pc-gaps">{x.gaps.length ? x.gaps.map((g) => g === "price"
                        ? <Link key={g} className="pc-gap" href={priceHref(firstCode)} onClick={(e) => e.stopPropagation()}>Price →</Link>
                        : <span key={g} className="pc-gap">{GAP[g]}</span>) : <span className="pc-ok">Ready</span>}</span>
                    </div>
                    {many && isOpen && x.variants.map((v) => (
                      <div key={v.id} id={`pv-${v.id}`} className={`pc-var${v.active ? "" : " off"}${hit === v.id ? " hit" : ""}`}>
                        <span className="pc-vname">
                          <input type="checkbox" className="bulk-pick pc-pick" value={v.id} aria-label={`Select ${v.name}`} />
                          <Link href={`/items/${v.id}/edit`}><code>{v.code}</code></Link>
                          {v.options.map((o) => <span key={o} className="pc-tag">{o}</span>)}
                          {!v.active && <span className="pc-hidden">Hidden</span>}
                        </span>
                        <span className="r num">{v.prices[0] != null ? full(v.prices[0]) : <Link className="pc-miss" href={priceHref(v.code)}>Set price →</Link>}</span>
                        <span className="pc-gaps">{!v.barcode && v.active && <span className="pc-gap">Barcode</span>}</span>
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
                  <span className="pc-pic">{x.photo ? <img src={x.photo} alt="" /> : <small>{photosOn ? "No photo yet" : ""}</small>}</span>
                  <b>{x.name}</b>
                  <small>{x.isModel ? `${x.variants.length} variants` : x.code} · {(TRACK[x.tracking] ?? [x.tracking])[0]}</small>
                  <span className="pc-card-p">{range(x) ? `from ${range(x)!.split(" –")[0]}` : <em className="pc-miss">No price</em>}</span>
                </button>
              ))}
            </div>
          )}
          {models.length === 0 && <p className="pc-none">Nothing matches.</p>}
          {pages > 1 && (
            <div className="pc-pager">
              {page > 1 && <button type="button" className="pl-ghost" onClick={() => nav({ page: page > 2 ? String(page - 1) : null })}>Previous</button>}
              <span>Page {page} of {pages} · {matched} models</span>
              {page < pages && <button type="button" className="pl-ghost" onClick={() => nav({ page: String(page + 1) })}>Next</button>}
            </div>
          )}
        </section>

        <aside className="pc-side">
          {sheet && <button type="button" className="pc-scrim" aria-label="Close" onClick={() => setSheet(false)} />}
          {m && (
            <section className={`pc-panel${sheet ? " up" : ""}`} aria-label={m.name}>
              <button type="button" className="pc-grab" aria-label="Close" onClick={() => setSheet(false)}><i /></button>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {(m.photo || photosOn) && <span className="pc-pic lg">{m.photo ? <img src={m.photo} alt="" /> : <small>No photo yet</small>}</span>}
              <div><h2>{m.name}</h2><p className="pc-sub">{[m.brand, m.category, (TRACK[m.tracking] ?? [m.tracking])[0]].filter(Boolean).join(" · ")}</p></div>
              <div className="pc-check">
                {([["Category", true, null],
                  [m.isModel ? "Selling price on every variant" : "Selling price", !m.gaps.includes("price"), priceHref(m.variants[0]?.code ?? m.code)],
                  ...(photosOn ? [["Photo", !m.gaps.includes("photo"), null]] : []),
                  [m.isModel ? "Barcode on every variant" : "Barcode", !m.gaps.includes("barcode"), null]] as [string, boolean, string | null][]).map(([l, ok, href]) => (
                  <span key={l} className={ok ? "ok" : "no"}><i aria-hidden="true">{ok ? "✓" : "!"}</i>{l}{!ok && href && <Link href={href}>Set in Price levels →</Link>}</span>
                ))}
              </div>
              <div className="pc-ph"><b>Prices today</b><Link href={priceHref(m.isModel ? m.code : m.variants[0]?.code ?? m.code)}>Set in Price levels →</Link></div>
              <table className="pc-tbl">
                <thead><tr><th>{m.isModel ? "Variant" : "Unit"}</th>{levels.map((l) => <th key={l} className="r">{l}</th>)}</tr></thead>
                <tbody>{m.variants.filter((v) => v.active).slice(0, 8).map((v) => (
                  <tr key={v.id}><td>{m.isModel ? <><code>{v.code}</code> {v.options.slice(0, 3).join(" · ")}</> : "Base unit"}</td>
                    {v.prices.map((p, i) => <td key={i} className="r num">{p != null ? short(p) : <em className="pc-miss">—</em>}</td>)}</tr>
                ))}</tbody>
              </table>
              {m.isModel && m.variants.filter((v) => v.active).length > 8 && <p className="pc-only">The first 8 of {m.variants.filter((v) => v.active).length} variants; every one is in the editor.</p>}
              <p className="pc-only">Prices change only in Price levels, so every price keeps its date and history.</p>
              <div className="pc-acts">
                <Link href={editHref(m)} className="pc-black">Edit {m.isModel ? "model" : "product"}</Link>
                <Link href={`/items/stock?q=${encodeURIComponent(m.isModel ? m.name : m.code)}`} className="pl-ghost pc-ghost">Stock &amp; IMEIs →</Link>
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
