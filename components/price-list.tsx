"use client";

import { useActionState, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionResult } from "@/lib/actions";
import { useNotice } from "@/components/toast";
import { ChangePrices } from "@/components/change-prices";
import { useTranslations } from "next-intl";
import { MoneyInput } from "./money-input";
import { moveWith, pieceBefore } from "@/lib/price-levels";

type Saved = { price: number | null; old?: number | null; from: string; note?: string | null; at?: string; who?: string | null };
type Cell = { price: number | null; validFrom: string | null; history: Saved[] };
export type PriceUnit = { uomId: string; code: string; isBase: boolean; factor: number; per: string | null; cells: Record<string, Cell> };
/** A variant carries its model (T-shirt) so a price can be set for all its colours and sizes at once. */
export type PriceProduct = { itemId: string; code: string; name: string; modelId?: string | null; modelName?: string | null; units: PriceUnit[] };
/**
 * A price level at a branch (0306). ownId: the list its own prices are in,
 * null until it has one. behind: the lists its price comes from otherwise.
 * branch null: a shop with one branch, a column per level. editable: this
 * person may change it (a company-wide admin every one, a branch admin their branch's).
 */
export type PriceColumn = { key: string; levelId: string; ownId: string | null; name: string; isDefault: boolean; branchId: string | null; branch: string | null; behind: string[]; editable: boolean };
/** Whose prices a list holds, and at which level, to say where a grey price comes from. */
type Named = Record<string, { branchId: string | null; branch?: string; level: string }>;
type Branch = { id: string; name: string };
type Act = (prev: unknown, fd: FormData) => Promise<ActionResult>;
type Pick = { itemId: string; uomId: string; col: string };

/** What a unit sells for with no price of its own in a column: the first list behind it that prices the unit, or its pieces. */
function behind(p: PriceProduct, u: PriceUnit, c: PriceColumn): { price: number; list: string } | null {
  const base = p.units.find((x) => x.isBase);
  for (const list of c.branch == null ? [] : [...(c.ownId ? [c.ownId] : []), ...c.behind]) {
    const own = list === c.ownId ? null : u.cells[list]?.price;
    if (own != null) return { price: own, list };
    const piece = u.isBase ? null : base?.cells[list]?.price;
    if (piece != null) return { price: piece * u.factor, list };
  }
  return null;
}

/** A pack priced before its piece last moved, in a column: the piece's price then and now. Packs with no price of their own follow by themselves. */
function leftBehind(p: PriceProduct, u: PriceUnit, c: PriceColumn, today: string): { was: number; now: number } | null {
  if (u.isBase || !c.ownId || u.cells[c.ownId]?.price == null) return null;
  const piece = p.units.find((x) => x.isBase)?.cells[c.ownId];
  const was = piece?.price ? pieceBefore(piece.history, u.cells[c.ownId].history, today) : null;
  return was && piece?.price ? { was, now: piece.price } : null;
}
const pct = (was: number, now: number) => (Math.abs(now / was - 1) * 100).toLocaleString("en-US", { maximumFractionDigits: 1 });

const mmk = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const nice = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const PAGE = 40;

/**
 * Price levels, laid out as the Astryx preview (2026-11-24): products down
 * with their units beneath, a column per level; a price opens the Set price
 * panel over the right of the list; the levels are managed in a dialog.
 */
export function PriceList({ products, columns, named, branches, startView, today, openLevels, initialQ = "", setAction, clearAction, changeAction, manage, canManage }: {
  products: PriceProduct[]; columns: PriceColumn[]; named: Named; branches: Branch[]; startView: string; today: string; openLevels: boolean; initialQ?: string;
  setAction: Act; clearAction: Act; changeAction: Act; manage: ReactNode; canManage: boolean;
}) {
  const t = useTranslations("priceList");
  const many = branches.length > 0;
  const [view, setView] = useState(startView);
  const one = many && view !== "all";
  const levels = useMemo(() => (one ? columns.filter((l) => l.branchId === view) : columns), [columns, one, view]);
  const mine = levels.filter((l) => l.editable);
  /** "same as Sale price" at the branch itself, else "from Main", with the level when it is another one. */
  const source = (list: string, c: PriceColumn) => {
    const from = named[list], branch = from?.branch;
    return from?.branchId === c.branchId && from?.branchId ? (from.level === c.name ? t("fromPieces") : t("sameAs", { level: from.level }))
      : branch ? (from.level === c.name ? t("fromSame", { branch }) : t("fromBranch", { branch, level: from.level })) : t("fromCompany", { level: from?.level ?? "" });
  };
  const showView = (v: string) => {
    setView(v); setPick(null); setShown(PAGE);
    if (v === "all" && (only === "own" || only === "none")) setOnly("all");
    // Kept in the address, so a refresh or a shared link opens the same branch.
    const u = new URL(window.location.href); u.searchParams.set("branch", v); u.searchParams.delete("levels");
    window.history.replaceState(null, "", u);
  };
  const [q, setQ] = useState(initialQ);
  const [only, setOnly] = useState("all");
  const [shown, setShown] = useState(PAGE);
  const [pick, setPick] = useState<Pick | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => { if (openLevels) dialog.current?.showModal(); }, [openLevels]);

  const behindIds = useMemo(() => new Set(products.filter((p) => p.units.length > 1 && p.units.some((u) => levels.some((c) => leftBehind(p, u, c, today)))).map((p) => p.itemId)), [products, levels, today]);
  // The last one put right: back to the whole list, not an empty one.
  useEffect(() => { if (only === "behind" && behindIds.size === 0) setOnly("all"); }, [only, behindIds]);

  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return products.filter((p) => !n || `${p.code} ${p.name} ${p.modelName ?? ""}`.toLowerCase().includes(n))
      .filter((p) => only === "all" || (only === "behind" ? behindIds.has(p.itemId) : only === "own" || only === "none" ? (only === "own") === hasOwn(p, levels) : (only === "packs") === (p.units.length > 1)));
  }, [products, q, only, levels, behindIds]);
  const priced = products.filter((p) => (one ? hasOwn(p, levels) : p.units.some((u) => u.isBase && Object.values(u.cells).some((c) => c.price != null)))).length;
  const product = pick ? products.find((p) => p.itemId === pick.itemId) : undefined;

  return (
    <div className="pl3-page">
      <div className="pl3-head">
        <div>
          <span className="pl3-eyebrow">{t("eyebrow")}</span>
          <h1>{t("title")}</h1>
          <p>{many ? t("subBranches") : t("sub")}</p>
        </div>
        {canManage && <button type="button" className="pl3-btn" onClick={() => dialog.current?.showModal()}>{t("manage")}</button>}
        {mine.length > 0 && <button type="button" className="pl3-btn primary" onClick={() => { setPick(null); setBulk(true); }}><span aria-hidden="true">⇅</span> {t("changePrices")}</button>}
      </div>

      <div className="pl3-bar">
        {branches.length > 1 && (
          <label className="pl-seg bf pl3-branch">
            <small>{t("branch")}</small>
            <select value={view} onChange={(e) => showView(e.target.value)}>
              <option value="all">{t("allPrices")}</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        {sel.size > 0 ? (
          <span className="pl3-count cp-selbar">
            <span className="pl3-badge info">{t("selected", { n: sel.size })}</span>
            {mine.length > 0 && <button type="button" className="pl3-btn" onClick={() => { setPick(null); setBulk(true); }}><span aria-hidden="true">⇅</span> {t("changeSelected")}</button>}
            <button type="button" className="pl3-btn ghost" onClick={() => setSel(new Set())}>{t("clear")}</button>
          </span>
        ) : <span className="pl3-count">{one ? t("countOwn", { priced, total: products.length })
          : many ? t("countBranches", { n: branches.length, priced, total: products.length }) : t("countLine", { levels: levels.length, priced, total: products.length })}</span>}
        {behindIds.size > 0 && (
          <button type="button" className="pl3-behind" aria-pressed={only === "behind"} title={t("behindWhy")}
            onClick={() => { setOnly(only === "behind" ? "all" : "behind"); setShown(PAGE); }}>
            {t("behindCount", { n: behindIds.size })}{only === "behind" && <span aria-hidden="true"> ×</span>}
          </button>
        )}
        <input type="search" className="pl3-search" placeholder={t("searchPh")} aria-label={t("searchLabel")} value={q}
          onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} />
        <select className="pl3-select" aria-label={t("show")} value={only === "behind" ? "all" : only} onChange={(e) => { setOnly(e.target.value); setShown(PAGE); }}>
          <option value="all">{t("allProducts")}</option>
          {products.some((p) => p.units.length > 1) && <><option value="packs">{t("soldInPacks")}</option><option value="single">{t("oneUnitOnly")}</option></>}
          {one && <><option value="own">{t("hasOwn")}</option><option value="none">{t("noOwn")}</option></>}
        </select>
      </div>

      <div className="pl3-tablewrap">
        {/* Every price column holds a nine-digit kyat figure; past what fits, the table scrolls rather than squeezing. */}
        <table className="pl3-table" style={{ width: `max(100%, ${44 + 180 + 140 + levels.length * 160}px)` }}>
          <colgroup><col style={{ width: 44 }} /><col /><col style={{ width: 140 }} />{levels.map((l) => <col key={l.key} style={{ width: 160 }} />)}</colgroup>
          <thead>
            <tr>
              <th className="cp-tick">
                <input type="checkbox" aria-label={t("selectAll")}
                  checked={list.length > 0 && list.every((p) => sel.has(p.itemId))}
                  ref={(el) => { if (el) el.indeterminate = list.some((p) => sel.has(p.itemId)) && !list.every((p) => sel.has(p.itemId)); }}
                  onChange={(e) => setSel((s) => { const n = new Set(s); for (const p of list) if (e.target.checked) n.add(p.itemId); else n.delete(p.itemId); return n; })} />
              </th>
              <th>{t("colProduct")}</th><th>{t("colUnit")}</th>
              {levels.map((l, i) => <th key={l.key} className={`r${l.editable ? "" : " pl3-ro"}${starts(levels, i)}`}>{l.branch && <small className="pl3-at">{l.branch}</small>}{l.name} <small>{l.editable ? "MMK" : t("viewOnly")}</small></th>)}
            </tr>
          </thead>
          <tbody>
            {list.slice(0, shown).map((p) => p.units.map((u, i) => (
              <tr key={`${p.itemId}-${u.uomId}`} className={i === p.units.length - 1 ? "pl3-last" : undefined}>
                {i === 0 && (
                  <td rowSpan={p.units.length} className="pl3-prod cp-tick">
                    <input type="checkbox" aria-label={t("selectName", { name: p.name })} checked={sel.has(p.itemId)}
                      onChange={(e) => setSel((s) => { const n = new Set(s); if (e.target.checked) n.add(p.itemId); else n.delete(p.itemId); return n; })} />
                  </td>
                )}
                {i === 0 && (
                  <td rowSpan={p.units.length} className="pl3-prod">
                    <strong>{p.name}</strong>
                    <span>{p.code}</span>
                  </td>
                )}
                <td className="pl3-unit">
                  {u.code}
                  {u.per && <span>{u.per}</span>}
                </td>
                {levels.map((l, at) => {
                  const own = l.ownId ? u.cells[l.ownId]?.price ?? null : null;
                  const from = own == null ? behind(p, u, l) : null;
                  const on = pick?.itemId === p.itemId && pick.uomId === u.uomId && pick.col === l.key;
                  const late = leftBehind(p, u, l, today), base = p.units.find((x) => x.isBase)?.code ?? "";
                  const since = late && t(late.now > late.was ? "pieceUp" : "pieceDown", { unit: base, pct: pct(late.was, late.now) });
                  const shows = own != null ? <>{mmk(own)}{since && <small className="pl3-late">{since}</small>}</> : from ? <span className="pl3-from">{mmk(from.price)}<small>{source(from.list, l)}</small></span> : <span className="pl3-none">—</span>;
                  return (
                    <td key={l.key} className={`r${l.editable ? "" : " pl3-ro"}${starts(levels, at)}`}>
                      {!l.editable ? <span className="pl3-cell">{shows}</span> :
                      <button type="button" className={`pl3-cell${on ? " on" : ""}`}
                        aria-label={`${p.name}, ${u.code}, ${l.branch ? `${l.branch}, ` : ""}${l.name}: ${own != null ? `${mmk(own)}${since ? `, ${since}` : ""}` : from ? `${mmk(from.price)}, ${source(from.list, l)}` : t("noPrice")}`}
                        onClick={() => setPick({ itemId: p.itemId, uomId: u.uomId, col: l.key })}>
                        {shows}
                      </button>}
                    </td>
                  );
                })}
              </tr>
            )))}
          </tbody>
        </table>
        {list.length === 0 && <div className="pl3-empty">{t("noMatch")}</div>}
        {list.length > shown && (
          <div className="pl3-more">
            <button type="button" className="pl3-btn" onClick={() => setShown((n) => n + PAGE)}>
              {t("showMore", { n: list.length - shown })}
            </button>
          </div>
        )}
      </div>

      {many && <p className="pl3-hint pl3-greynote">{t("greyNote")}</p>}

      {pick && product && (
        <SetPrice key={`${pick.itemId}|${pick.uomId}|${pick.col}`} product={product} pick={pick} columns={columns} branches={branches} source={source} today={today}
          siblings={product.modelId ? products.filter((x) => x.modelId === product.modelId && x.units.some((u) => u.code === product.units.find((y) => y.uomId === pick.uomId)?.code)).length : 1}
          setAction={setAction} clearAction={clearAction} onPick={setPick} onClose={() => setPick(null)} />
      )}

      <ChangePrices open={bulk} onClose={() => setBulk(false)} products={products} selected={sel} matching={list} q={q}
        levels={mine.flatMap((l) => (l.ownId ? [{ id: l.ownId, name: l.branch && !one ? `${l.branch}, ${l.name}` : l.name }] : []))} today={today} action={async (prev, fd) => { const r = await changeAction(prev, fd); if ("ok" in r) setSel(new Set()); return r; }} />

      <dialog ref={dialog} className="pl3-dialog" aria-labelledby="pl3-dialog-title"
        onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div className="pl3-dialog-head">
          <div>
            <h2 id="pl3-dialog-title">{t("manage")}</h2>
            <p>{many ? t("manageTick") : t("manageSub")}</p>
          </div>
          <button type="button" className="pl3-x" aria-label={t("close")} onClick={() => dialog.current?.close()}>×</button>
        </div>
        <div className="pl3-dialog-body">{manage}</div>
        <div className="pl3-dialog-foot">
          <button type="button" className="pl3-btn" onClick={() => dialog.current?.close()}>{t("close")}</button>
        </div>
      </dialog>
    </div>
  );
}

/** The products with a price of their own in any of these columns. */
const hasOwn = (p: PriceProduct, cols: PriceColumn[]) => p.units.some((u) => cols.some((c) => c.ownId != null && u.cells[c.ownId]?.price != null));
/** A line where the next branch's columns begin. */
const starts = (cols: PriceColumn[], i: number) => (i > 0 && cols[i].branch !== cols[i - 1].branch ? " pl3-next" : "");

/** The side panel: one price of one unit at one level of one branch, from a date; every price before it below. */
function SetPrice({ product, pick, columns, branches, source, today, siblings, setAction, clearAction, onPick, onClose }: {
  product: PriceProduct; pick: Pick; columns: PriceColumn[]; branches: Branch[]; source: (list: string, c: PriceColumn) => string; today: string; siblings: number;
  setAction: Act; clearAction: Act; onPick: (p: Pick) => void; onClose: () => void;
}) {
  const t = useTranslations("priceList");
  const router = useRouter();
  const unit = product.units.find((u) => u.uomId === pick.uomId) ?? product.units[0];
  const col = columns.find((c) => c.key === pick.col) ?? columns[0];
  const mine = columns.filter((c) => c.editable);
  const from = behind(product, unit, col);
  const cell = col.ownId ? unit.cells[col.ownId] : undefined;
  const rows = cell?.history ?? [];
  const now = rows.find((r) => r.from <= today);
  const [open, setOpen] = useState(true);
  const [typed, setTyped] = useState(String(now?.price ?? ""));
  const price = Number(typed) || 0, base = product.units.find((u) => u.isBase);
  // A pack: what it comes to for each piece, beside the piece's own price.
  const late = leftBehind(product, unit, col, today), piece = !unit.isBase && col.ownId ? base?.cells[col.ownId]?.price ?? null : null;
  // The piece: packs with a price of their own here, which do not follow it. Ticked, one moves by the same share unless typed over.
  const own = unit.isBase && col.ownId && now?.price && price > 0 && price !== now.price
    ? product.units.flatMap((u) => { const at = u.cells[col.ownId!]?.price; return !u.isBase && at ? [{ u, at, next: moveWith(at, now.price!, price) }] : []; }) : [];
  const [also, setAlso] = useState<Record<string, string | null>>({});   // ticked packs; null = the same share
  const ticked = own.filter((x) => x.u.uomId in also).length;
  const [saveState, save, saving] = useActionState<ActionResult | null, FormData>(setAction as never, null);
  const [clearState, clear, clearing] = useActionState<ActionResult | null, FormData>(clearAction as never, null);
  useNotice(saveState, { ok: t("priceSaved") });
  useNotice(clearState, { ok: t("priceRemoved") });
  useEffect(() => {
    if ((saveState && "ok" in saveState) || (clearState && "ok" in clearState)) { router.refresh(); onClose(); }
  }, [saveState, clearState]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const error = (saveState && "error" in saveState && saveState.error) || (clearState && "error" in clearState && clearState.error);
  const hidden = (
    <>
      <input type="hidden" name="item_id" value={product.itemId} />
      <input type="hidden" name="uom_id" value={pick.uomId} />
      <input type="hidden" name="stay" value="1" />
    </>
  );

  return (
    <aside className="pl3-panel" role="dialog" aria-label={t("setPrice")}>
      <div className="pl3-panel-head">
        <div>
          <h2>{t("setPrice")}</h2>
          <p>{product.name} · {product.code}</p>
        </div>
        <button type="button" className="pl3-x" aria-label={t("close")} onClick={onClose}>×</button>
      </div>
      <form action={save} className="pl3-panel-body" id="pl3-set">
        {hidden}
        <input type="hidden" name="price_level_id" value={col.levelId} />
        {col.branch != null && col.branchId && <input type="hidden" name="branch_id" value={col.branchId} />}
        {error && <div className="alert">{error}</div>}
        {product.units.length > 1 && <label className="pl3-field">{t("unit")}
          <select value={pick.uomId} onChange={(e) => onPick({ ...pick, uomId: e.target.value })}>
            {product.units.map((u) => <option key={u.uomId} value={u.uomId}>{u.per ? `${u.code} · ${u.per}` : u.code}</option>)}
          </select>
        </label>}
        {branches.length > 0 && (
          <label className="pl3-field">{t("branch")}
            <select value={col.branchId ?? ""} onChange={(e) => {
              const there = mine.filter((c) => (c.branchId ?? "") === e.target.value);
              onPick({ ...pick, col: (there.find((c) => c.levelId === col.levelId) ?? there[0]).key });
            }}>
              {[...new Map(mine.map((c) => [c.branchId ?? "", c.branch])).entries()].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        )}
        <label className="pl3-field">{t("priceLevel")}
          <select value={col.key} onChange={(e) => onPick({ ...pick, col: e.target.value })}>
            {mine.filter((c) => c.branchId === col.branchId).map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
          </select>
        </label>
        <label className="pl3-field">{t("priceMmk")}
          <MoneyInput name="price" min="0" required={!(from && col.branchId)} autoFocus
            value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={now?.price == null ? t(col.branch == null ? "noPricePh" : "noOwnPh") : undefined} />
          {piece != null && price > 0 && <span className={`pl3-hint${price > piece * unit.factor ? " pl3-dear" : ""}`}>
            {t("perPiece", { price: mmk(Math.round(price / unit.factor)), unit: base?.code ?? "" })}{" "}
            {price > piece * unit.factor ? t("dearer", { n: mmk(unit.factor), unit: base?.code ?? "", price: mmk(piece * unit.factor) })
              : price === piece * unit.factor ? t("samePiece") : t("cheaper", { price: mmk(piece), pct: pct(piece * unit.factor, price) })}
          </span>}
          {col.branch != null && <span className="pl3-hint">{from && col.branchId ? t("leaveEmpty", { price: mmk(from.price), from: source(from.list, col) }) : t("othersUse")}</span>}
        </label>
        {late && now?.price && price === now.price && (
          <div className="pl3-latebox" role="note">
            <strong>{t(late.now > late.was ? "lateUp" : "lateDown", { unit: base?.code ?? "", was: mmk(late.was), now: mmk(late.now) })}</strong>
            <p>{t("lateStays", { unit: unit.code, price: mmk(now.price) })}</p>
            <div>
              <button type="button" className="pl3-btn primary" onClick={() => setTyped(String(moveWith(now.price!, late.was, late.now)))}>{t("lateChange", { price: mmk(moveWith(now.price, late.was, late.now)) })}</button>
              <button type="submit" form="pl3-keep" className="pl3-btn" disabled={saving}>{t("lateKeep", { price: mmk(now.price) })}</button>
            </div>
          </div>
        )}
        {own.length > 0 && (
          <fieldset className="pl3-also">
            <legend>{t("alsoTitle")}</legend>
            <p className="pl3-hint">{t("alsoHint", { dir: price > now!.price! ? "up" : "down", pct: pct(now!.price!, price) })}</p>
            {own.map(({ u, at, next }) => {
              const on = u.uomId in also, value = also[u.uomId] ?? String(next);
              return (
                <div key={u.uomId} className="pl3-also-row">
                  <label className="pl3-check">
                    <input type="checkbox" checked={on} onChange={(e) => setAlso((a) => { const n = { ...a }; if (e.target.checked) n[u.uomId] = null; else delete n[u.uomId]; return n; })} />
                    <span>{u.code}<small>{t("alsoNow", { n: mmk(u.factor), unit: base?.code ?? "", price: mmk(at) })}</small></span>
                  </label>
                  {on ? <><input type="hidden" name="also_uom" value={u.uomId} />
                    <MoneyInput name="also_price" min="1" required aria-label={t("alsoPrice", { unit: u.code })} value={value} onChange={(e) => setAlso((a) => ({ ...a, [u.uomId]: e.target.value }))} /></>
                    : <span className="pl3-also-stay">{t("alsoStays", { price: mmk(at) })}</span>}
                </div>
              );
            })}
          </fieldset>
        )}
        {siblings > 1 && (
          <label className="pl3-check">
            <input type="checkbox" name="all_variants" value="1" />
            <span>{t("samePrice", { n: siblings, model: product.modelName ?? "" })}<small>{t("samePriceHint", { unit: unit.code, level: col.name })}</small></span>
          </label>
        )}
        <label className="pl3-field">{t("effectiveFrom")}
          <span className="pl3-hint">{t("effectiveHint")}</span>
          <input name="valid_from" type="date" defaultValue={today} required />
        </label>
        <label className="pl3-field">{t("note")} <span className="pl3-hint">{t("noteHint")}</span>
          <input name="note" maxLength={200} placeholder={t("notePh")} />
        </label>
        <hr />
        <button type="button" className="pl3-hist-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span className={`pl3-caret${open ? " open" : ""}`} aria-hidden="true">›</span>
          <strong>{t("history")}</strong>
          <span className="pl3-badge">{rows.length}</span>
        </button>
        {open && (rows.length === 0 ? <p className="pl3-hint">{t("neverPriced")}</p> : (
          <ul className="pl3-hist">
            {rows.map((r, i) => {
              // A later save for the same day replaced this one: it never applied.
              const replaced = rows.slice(0, i).some((x) => x.from === r.from);
              return (
                <li key={`${r.from}-${r.at ?? i}`} className={replaced ? "pl3-hist-old" : undefined}>
                  <span>{nice(r.from)}
                    {(r.at || r.who) && <small className="cp-note">{t("savedAt", { when: r.at ? when(r.at) : "" })}{r.who ? ` · ${r.who}` : ""}</small>}
                    {r.old != null && <small className="cp-note">{t("wasForDay", { price: mmk(r.old) })}</small>}
                    {r.note && <small className="cp-note">{r.note}</small>}</span>
                  <span className="pl3-hist-r">
                    {r.from > today && <span className="pl3-badge info">{t("startsLater")}</span>}
                    {r === now && <span className="pl3-badge">{t("current")}</span>}
                    {replaced && <span className="pl3-badge muted">{t("replaced")}</span>}
                    {r.price == null ? <span className="pl3-none">{t("removed")}</span>
                      : r === now ? <strong>MMK {mmk(r.price)}</strong> : <span>MMK {mmk(r.price)}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        ))}
      </form>
      {late && now?.price && (
        <form action={save} id="pl3-keep" hidden>
          {hidden}
          <input type="hidden" name="price_level_id" value={col.levelId} />
          {col.branch != null && col.branchId && <input type="hidden" name="branch_id" value={col.branchId} />}
          <input type="hidden" name="price" value={now.price} />
          <input type="hidden" name="valid_from" value={today} />
          <input type="hidden" name="note" value={t("lateNote", { price: mmk(late.now) })} />
        </form>
      )}
      <div className="pl3-panel-foot">
        {now?.price != null && (
          <form action={clear}>
            {hidden}
            <input type="hidden" name="price_level_id" value={col.ownId ?? ""} />
            <button type="submit" className="pl3-btn ghost" disabled={clearing}>{t("removeToday")}</button>
          </form>
        )}
        <span style={{ flex: 1 }} />
        <button type="button" className="pl3-btn" onClick={onClose}>{t("cancel")}</button>
        <button type="submit" form="pl3-set" className="pl3-btn primary" disabled={saving}>{saving ? t("saving") : ticked ? t("savePrices", { n: ticked + 1 }) : t("savePrice")}</button>
      </div>
    </aside>
  );
}
