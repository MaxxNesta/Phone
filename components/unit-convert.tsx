"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowRight, Minus, Package, PackageOpen, PackagePlus, Plus, X } from "lucide-react";
import { canPack, convertUnits, unitsText } from "@/lib/pack-split";
import { convertUnitsAction, unitShelves } from "@/lib/unit-actions";

/** Opens the dialog that opens or packs one product's units. */
export function UnitConvertButton({ itemId, name }: { itemId: string; name: string }) {
  const t = useTranslations("openPack");
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn uc-open" onClick={() => setOpen(true)}><PackageOpen size={15} aria-hidden="true" /> {t("button")}</button>
    {open && <Convert itemId={itemId} name={name} onClose={() => setOpen(false)} />}
  </>;
}

/** Tiles drawn before the rest is said as a number. */
const TILES = 30;
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

function Convert({ itemId, name, onClose }: { itemId: string; name: string; onClose: () => void }) {
  const t = useTranslations("openPack");
  const c = useTranslations("common");
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<Awaited<ReturnType<typeof unitShelves>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, save] = useTransition();
  const [id, setId] = useState(() => crypto.randomUUID());
  const [loc, setLoc] = useState("");
  const [kind, setKind] = useState<"OPEN" | "PACK">("OPEN");
  const [unitPick, setUnit] = useState("");
  const [intoPick, setInto] = useState("");
  const [typed, setTyped] = useState("1");

  const load = () => unitShelves(itemId).then(setData).catch((e) => setError(String(e?.message ?? e)));
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.focus();
    void load();
    return () => back?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shelf = data?.shelves.find((s) => s.locationId === loc) ?? data?.shelves[0];
  const packs = [...(data?.packs ?? [])].sort((a, b) => b.factor - a.factor);
  const base = data?.base ?? "";
  const now = shelf?.units ?? {};
  const most = (code: string, factor: number, k = kind) => k === "OPEN" ? Math.max(0, now[code] ?? 0) : canPack(now, factor, packs, base);
  const can = (k: "OPEN" | "PACK") => packs.filter((p) => most(p.code, p.factor, k) > 0);
  const choices = can(kind);
  const unit = choices.find((p) => p.code === unitPick) ?? choices[0];
  const smaller = unit ? [...packs.filter((p) => p.factor < unit.factor), { code: base, factor: 1 }] : [];
  const into = smaller.find((p) => p.code === intoPick) ?? smaller[0];
  const max = unit ? most(unit.code, unit.factor) : 0;
  const n = Number(typed);
  const good = !!unit && Number.isInteger(n) && n >= 1 && n <= max;
  const after = good ? convertUnits(now, kind === "OPEN" ? { kind, qty: n, factor: unit.factor, into: into.factor } : { kind, qty: n, factor: unit.factor }, packs, base) : now;
  const total = [...packs, { code: base, factor: 1 }].reduce((s, p) => s + (now[p.code] ?? 0) * p.factor, 0);
  const fresh = () => { setError(null); setId(crypto.randomUUID()); };

  const submit = () => save(async () => {
    const r = await convertUnitsAction({
      id, itemId, locationId: shelf!.locationId, kind, unit: unit!.code, into: kind === "OPEN" ? into.code : null, qty: n,
      before: unitsText(now, packs, base),
    }).catch((e) => ({ ok: undefined, error: String(e?.message ?? e) }));
    if (r.ok) { router.refresh(); onClose(); return; }
    setError(r.error ?? null);
    await load();
  });

  const order = [...packs, { code: base, factor: 1 }];
  const price = (code: string) => data?.prices[code] ? t("price", { price: fmt(data.prices[code]) }) : t("noPrice");
  const change = (code: string) => (after[code] ?? 0) - (now[code] ?? 0);
  // What comes out of the box, or goes into it.
  const inside = order.map((p) => ({ ...p, n: p.code === unit?.code ? 0 : Math.abs(change(p.code)) })).filter((p) => p.n > 0);
  const step = (d: number) => { setTyped(String(Math.min(max, Math.max(1, (Number.isInteger(n) ? n : 1) + d)))); fresh(); };

  return createPortal(
    <div className="le-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div className="le" role="dialog" aria-modal="true" aria-labelledby="uc-title" tabIndex={-1} ref={box}
        onKeyDown={(e) => { if (e.key === "Escape" && !saving) onClose(); }}>
        <header className="le-head">
          <div><span className="le-eyebrow">{t("title")}</span><h2 id="uc-title">{name}</h2></div>
          <button type="button" className="le-x" aria-label={c("close")} onClick={onClose}><X size={18} /></button>
        </header>
        <div className="le-body">
          {!data ? <p className="hint">{error ?? t("loading")}</p> : !shelf ? <p className="hint">{t("nothing")}</p> : <>
            <div className="uc-kinds">
              {([["OPEN", PackageOpen], ["PACK", PackagePlus]] as const).map(([k, Icon]) => (
                <button key={k} type="button" className={`uc-kind${kind === k ? " on" : ""}`} aria-pressed={kind === k}
                  disabled={!can(k).length} onClick={() => { setKind(k); setTyped("1"); fresh(); }}>
                  <Icon size={22} aria-hidden="true" />
                  <span><strong>{t(k === "OPEN" ? "open" : "pack")}</strong><small>{can(k).length ? t(k === "OPEN" ? "openSub" : "packSub") : t(k === "OPEN" ? "noOpen" : "noPack")}</small></span>
                </button>
              ))}
            </div>
            {data.shelves.length > 1 && (
              <label className="le-field">{t("where")}
                <select value={shelf.locationId} onChange={(e) => { setLoc(e.target.value); setTyped("1"); fresh(); }}>
                  {data.shelves.map((s) => <option key={s.locationId} value={s.locationId}>{s.name} · {unitsText(s.units, packs, base)}</option>)}
                </select>
              </label>
            )}
            {unit && <>
              {(choices.length > 1 || (kind === "OPEN" && smaller.length > 1)) && (
                <div className="uc-picks">
                  {choices.length > 1 && <div role="group" aria-label={t(kind === "OPEN" ? "which" : "make")}><span>{t(kind === "OPEN" ? "which" : "make")}</span>
                    {choices.map((p) => <button key={p.code} type="button" className={p.code === unit.code ? "on" : ""} aria-pressed={p.code === unit.code}
                      onClick={() => { setUnit(p.code); setTyped("1"); fresh(); }}>{p.code}</button>)}
                  </div>}
                  {kind === "OPEN" && smaller.length > 1 && <div role="group" aria-label={t("into")}><span>{t("into")}</span>
                    {smaller.map((p, i) => <button key={p.code} type="button" className={p.code === into.code ? "on" : ""} aria-pressed={p.code === into.code}
                      onClick={() => { setInto(p.code); fresh(); }}>{p.code} <small>{t(i === 0 ? "oneStep" : i === smaller.length - 1 ? "allTheWay" : "steps", { n: i + 1 })}</small></button>)}
                  </div>}
                </div>
              )}
              <div className={`uc-bench${kind === "PACK" ? " pack" : ""}`}>
                <div className="uc-box">
                  <span className="uc-carton"><Package size={44} strokeWidth={1.25} aria-hidden="true" />{good && n > 1 && <i>×{fmt(n)}</i>}</span>
                  <strong>{good ? fmt(n) : "…"} {unit.code}</strong>
                  <small>{price(unit.code)}</small>
                </div>
                <ArrowRight className="uc-arrow" size={22} aria-hidden="true" />
                <div className="uc-inside">
                  {inside.map((p) => (
                    <div key={p.code} className="uc-content">
                      <div className="uc-tiles" aria-hidden="true">
                        {Array.from({ length: Math.min(TILES, Math.ceil(p.n)) }, (_, i) => <i key={i} className={p.factor > 1 ? "big" : ""} />)}
                        {p.n > TILES && <em>+{fmt(p.n - TILES)}</em>}
                      </div>
                      <strong>{fmt(p.n)} {p.code}</strong> <small>{price(p.code)}</small>
                    </div>
                  ))}
                </div>
              </div>
              <div className="uc-qty">
                <span>{t("howMany")}</span>
                <button type="button" aria-label={t("less")} disabled={n <= 1} onClick={() => step(-1)}><Minus size={16} aria-hidden="true" /></button>
                <input type="number" min={1} max={max} step={1} inputMode="numeric" aria-label={t("howMany")} value={typed} onChange={(e) => { setTyped(e.target.value); fresh(); }} />
                <button type="button" aria-label={t("more")} disabled={n >= max} onClick={() => step(1)}><Plus size={16} aria-hidden="true" /></button>
                <button type="button" className="linkish" onClick={() => { setTyped(String(max)); fresh(); }}>{t("all", { n: fmt(max) })}</button>
              </div>
              <table className="uc-stock" aria-live="polite">
                <thead><tr><th>{t("stock")}</th><th>{t("before")}</th><th aria-hidden="true" /><th>{t("after")}</th><th /></tr></thead>
                <tbody>
                  {order.map((p) => {
                    const d = change(p.code);
                    return <tr key={p.code} className={d > 0 ? "up" : d < 0 ? "down" : ""}>
                      <td>{p.code}{p.factor > 1 && <small>{t("holds", { qty: `${fmt(p.factor)} ${base}` })}</small>}</td>
                      <td>{fmt(now[p.code] ?? 0)}</td><td aria-hidden="true">→</td><td><b>{fmt(after[p.code] ?? 0)}</b></td>
                      <td>{d !== 0 && <em>{d > 0 ? "+" : "−"}{fmt(Math.abs(d))}</em>}</td>
                    </tr>;
                  })}
                </tbody>
              </table>
              <p className="hint uc-same">{good ? t("same", { qty: `${fmt(total)} ${base}` }) : t("between", { n: fmt(max), unit: unit.code })}</p>
            </>}
            {error && <p className="uc-error" role="alert">{error}</p>}
          </>}
        </div>
        <footer className="le-foot">
          <button type="button" className="btn ghost" onClick={onClose} disabled={saving}>{c("cancel")}</button>
          <button type="button" className="btn" onClick={submit} disabled={!good || saving}>
            {saving ? t("saving") : unit ? t(kind === "OPEN" ? "doOpen" : "doPack", { what: `${good ? fmt(n) : "…"} ${unit.code}` }) : t("open")}
          </button>
        </footer>
      </div>
    </div>, document.body);
}
