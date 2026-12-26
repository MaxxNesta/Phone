"use client";

import { Fragment, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeftRight, Barcode, Check, History, Layers, Loader2, Minus, Package, Plus, Tag } from "lucide-react";
import { canPack, convertUnits, pickPlan, unitsText } from "@/lib/pack-split";
import { convertUnitsAction, type unitShelves } from "@/lib/unit-actions";
import type { Conversion } from "@/lib/unit-history";
import type { PackProduct } from "@/lib/item-packs";
import { rankSuggestions, useSuggest } from "./search-suggest";
import { Arc, Ring } from "./space-bits";
import { notify } from "./toast";

type Data = Awaited<ReturnType<typeof unitShelves>>;
type Unit = { code: string; factor: number };
type Kind = "OPEN" | "PACK";

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
/** Tiles drawn in a column before the rest is said as a number. */
const TILES = 12, DOTS = 24, RAIL = 6;

/**
 * Open and repack one product's units (owner, 2026-12-26): the shelf in the
 * middle, the step beside it, a converter above. It was a popup on the Stock
 * page. Saving is the same as it was: pieces, cost and batches never change.
 */
export function UnitSpace({ products, item, data, recent, canEdit }: {
  products: PackProduct[]; item: PackProduct; data: Data; recent: Conversion[]; canEdit: boolean;
}) {
  const t = useTranslations("openPack");
  const router = useRouter();
  const [going, go] = useTransition();
  const [find, setFind] = useState("");
  // The row keeps its order while the page is open; saving would move the product to the front.
  const [first] = useState(() => products.slice(0, RAIL).map((p) => p.id));
  const rail = [...(first.includes(item.id) ? [] : [item]), ...first.flatMap((id) => products.find((p) => p.id === id) ?? [])].slice(0, RAIL);
  const open = (id: string) => { setFind(""); if (id !== item.id) go(() => router.push(`/inventory/open-pack?item=${id}`, { scroll: false })); };
  const names = products.map((p) => ({ c: p.code, n: p.name }));
  const sug = useSuggest(find, names, (s) => { const p = products.find((x) => x.code === s.c); if (p) open(p.id); });
  const search = (e: React.FormEvent) => {
    e.preventDefault();
    const text = find.trim();
    const best = products.find((p) => p.barcodes.includes(text)) ?? products.find((p) => p.code === rankSuggestions(text, names, 1)[0]?.c);
    if (best) open(best.id); else if (text) notify("error", t("notFound", { text }));
  };

  return (
    <div className={`csg usp${going ? " going" : ""}`}>
      <header className="csg-head">
        <div><h1>{t("title")}</h1><p>{t("sub")}</p></div>
        <form className="usp-find" onSubmit={search} role="search">
          <Barcode size={18} aria-hidden="true" />
          <input {...sug.inputProps} value={find} placeholder={t("findPh")} aria-label={t("findPh")} onChange={(e) => { setFind(e.target.value); sug.typed(); }} />
          {sug.listbox}
        </form>
      </header>

      <nav className="usp-rail" aria-label={t("chooseProduct")}>
        {rail.map((p) => (
          <button key={p.id} type="button" className={p.id === item.id ? "on" : ""} aria-pressed={p.id === item.id} onClick={() => open(p.id)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <span className="usp-pic">{p.photo ? <img src={p.photo} alt="" loading="lazy" /> : <Package size={20} strokeWidth={1.5} aria-hidden="true" />}</span>
            <span><b title={p.name}>{p.name}</b><small>{fmt(p.qty)} {p.unit}</small></span>
          </button>
        ))}
      </nav>

      {data.shelves.length ? <Bench key={item.id} item={item} data={data} recent={recent} canEdit={canEdit} />
        : <section className="csg-card csg-empty"><b>{item.name}</b><p>{t("nothing")}</p></section>}
    </div>
  );
}

function Bench({ item, data, recent, canEdit }: { item: PackProduct; data: Data; recent: Conversion[]; canEdit: boolean }) {
  const t = useTranslations("openPack");
  const en = useLocale() === "en";
  const router = useRouter();
  const [saving, save] = useTransition();
  const [done, setDone] = useState(false);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [loc, setLoc] = useState("");
  const [kindPick, setKind] = useState<Kind>("OPEN");
  const [unitPick, setUnit] = useState("");
  const [intoPick, setInto] = useState("");
  const [typed, setTyped] = useState("1");

  const packs = [...data.packs].sort((a, b) => b.factor - a.factor);
  const base = data.base;
  const units: Unit[] = [...packs, { code: base, factor: 1 }];
  const shelf = data.shelves.find((s) => s.locationId === loc) ?? data.shelves[0];
  const now = shelf.units;
  /** "box", "3 boxes": the unit's name as it is read in a sentence. */
  const word = (code: string, n = 1) => {
    const name = data.names[code] ?? code;
    if (!en) return name;
    const w = /^[A-Z][a-z]/.test(name) ? name.toLowerCase() : name;
    return n === 1 || !/[a-z]$/.test(w) ? w : /(x|ch|sh|s)$/.test(w) ? `${w}es` : `${w}s`;
  };
  const say = (code: string, n: number) => `${fmt(n)} ${word(code, n)}`;

  const most = (p: Unit, k: Kind) => k === "OPEN" ? Math.max(0, now[p.code] ?? 0) : canPack(now, p.factor, packs, base);
  const can = (k: Kind) => packs.filter((p) => most(p, k) >= 1);
  const kind = can(kindPick).length || !can(kindPick === "OPEN" ? "PACK" : "OPEN").length ? kindPick : kindPick === "OPEN" ? "PACK" : "OPEN";
  const choices = can(kind);
  // With nothing asked for yet, the smallest pack: that is the one a counter opens.
  const unit = choices.find((p) => p.code === unitPick) ?? choices[choices.length - 1];
  const smaller = unit ? units.filter((p) => p.factor < unit.factor) : [];
  const into = smaller.find((p) => p.code === intoPick) ?? smaller[0];
  const max = unit ? Math.floor(most(unit, kind)) : 0;
  const n = Number(typed);
  const good = !!unit && Number.isInteger(n) && n >= 1 && n <= max;
  const after = good && !done ? convertUnits(now, kind === "OPEN" ? { kind, qty: n, factor: unit.factor, into: into.factor } : { kind, qty: n, factor: unit.factor }, packs, base) : now;
  const total = units.reduce((s, p) => s + (now[p.code] ?? 0) * p.factor, 0);
  const change = (code: string) => (after[code] ?? 0) - (now[code] ?? 0);
  const other = units.filter((p) => p.code !== unit?.code && change(p.code) !== 0).map((p) => say(p.code, Math.abs(change(p.code)))).join(" + ");
  const value = units.reduce((s, p) => s + (now[p.code] ?? 0) * (data.prices[p.code] ?? 0), 0);

  const set = (k: Kind, code: string, to = "", qty = "1") => { setKind(k); setUnit(code); setInto(to); setTyped(qty); setId(crypto.randomUUID()); };
  const qtyTo = (v: string) => { setTyped(v); setId(crypto.randomUUID()); };
  const step = (d: number) => qtyTo(String(Math.min(max, Math.max(1, (Number.isInteger(n) ? n : 1) + d))));

  const submit = () => save(async () => {
    const r = await convertUnitsAction({
      id, itemId: item.id, locationId: shelf.locationId, kind, unit: unit!.code, into: kind === "OPEN" ? into.code : null, qty: n,
      before: unitsText(now, packs, base),
    }).catch((e) => ({ ok: undefined, error: String(e?.message ?? e) }));
    setId(crypto.randomUUID());
    if (r.ok) { setDone(true); setTyped("1"); setTimeout(() => setDone(false), 1400); }
    else notify("error", r.error ?? t("notSaved"));
    router.refresh();
  });

  return <>
    <Converter units={units} packs={packs} base={base} now={now} word={word} say={say} canEdit={canEdit}
      onSetUp={(code, to) => set("OPEN", code, to)} />

    <div className="usp-pair">
      <section className="csg-card usp-shelf">
        <div className="csg-card-h">
          <span className="csg-card-t"><Ring><Layers size={17} /></Ring>{item.name}</span>
          <span className="usp-total"><Roll value={total} /><small>{word(base, total)}</small></span>
          {value > 0 && <span className="usp-value"><small>{t("atPrice")}</small>{fmt(Math.round(value))} MMK</span>}
        </div>
        {data.shelves.length > 1 && (
          <label className="usp-where">{t("where")}
            <select value={shelf.locationId} onChange={(e) => { setLoc(e.target.value); qtyTo("1"); }}>
              {data.shelves.map((s) => <option key={s.locationId} value={s.locationId}>{s.name} · {unitsText(s.units, packs, base)}</option>)}
            </select>
          </label>
        )}
        <div className="usp-cols">
          {units.map((p, i) => {
            const next = units[i + 1], ratio = next && p.factor / next.factor;
            const even = !!ratio && Math.abs(ratio - Math.round(ratio)) < 1e-6;
            const is = (k: Kind) => unit?.code === p.code && kind === k && (k === "PACK" || into?.code === next?.code);
            return <Fragment key={p.code}>
              <div className="usp-col">
                <span className="usp-name">{data.names[p.code] ?? p.code}</span>
                <span className="usp-count"><Roll value={now[p.code] ?? 0} />{change(p.code) !== 0 && <em>→ {fmt(after[p.code] ?? 0)}</em>}</span>
                <Tiles now={now[p.code] ?? 0} after={after[p.code] ?? 0} cells={even ? Math.round(ratio) : 0} level={i} dot={!next} />
                <small className="usp-holds">{!next ? t("smallest") : t("holds", { qty: say(even ? next.code : base, even ? ratio : p.factor) })}</small>
              </div>
              {next && (
                <div className="usp-link">
                  {canEdit && <button type="button" className={`usp-step${is("OPEN") ? " on" : ""}`} aria-pressed={is("OPEN")} disabled={most(p, "OPEN") < 1 || saving}
                    onClick={() => set("OPEN", p.code, next.code)}>{t("doOpen", { what: word(p.code) })}</button>}
                  <i>{even ? `1 = ${fmt(ratio)}` : ""}</i>
                  {canEdit && <button type="button" className={`usp-step${is("PACK") ? " on" : ""}`} aria-pressed={is("PACK")} disabled={most(p, "PACK") < 1 || saving}
                    onClick={() => set("PACK", p.code)}>{t("doPack", { what: word(p.code) })}</button>}
                </div>
              )}
            </Fragment>;
          })}
        </div>
        {canEdit && <p className="csg-fine">{t("dashed")}</p>}
      </section>

      {canEdit && <section className="csg-card blue usp-move">
        <div className="csg-card-h">
          <span className="csg-card-t"><Ring><ArrowLeftRight size={17} /></Ring>{t("move")}</span>
          <span className="usp-seg" style={{ ["--i" as string]: kind === "OPEN" ? 0 : 1 }} role="group" aria-label={t("move")}>
            {(["OPEN", "PACK"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} disabled={!can(k).length || saving} onClick={() => set(k, can(k).some((p) => p.code === unit?.code) ? unit!.code : "")}>
                {t(k === "OPEN" ? "open" : "pack")}
              </button>
            ))}
          </span>
        </div>
        {!unit ? <p className="csg-fine">{t("noOpen")}</p> : <>
          <div className="usp-form">
            <div className="usp-picks">
              <Picks label={t(kind === "OPEN" ? "which" : "make")} units={choices} on={unit.code} name={(c) => data.names[c] ?? c} pick={(c) => set(kind, c)} />
              {kind === "OPEN" && <Picks label={t("into")} units={smaller} on={into.code} name={(c) => data.names[c] ?? c} pick={(c) => { setInto(c); setId(crypto.randomUUID()); }} />}
              <div className="usp-pick" role="group" aria-label={t("howMany")}><small>{t("howMany")}
                <button type="button" className="usp-all" onClick={() => qtyTo(String(max))}>{t("all", { n: fmt(max) })}</button></small>
                <span>
                  <button type="button" className="usp-round" aria-label={t("less")} disabled={n <= 1} onClick={() => step(-1)}><Minus size={16} aria-hidden="true" /></button>
                  <input type="number" min={1} max={max} step={1} inputMode="numeric" aria-label={t("howMany")} value={typed} onChange={(e) => qtyTo(e.target.value)} />
                  <button type="button" className="usp-round" aria-label={t("more")} disabled={n >= max} onClick={() => step(1)}><Plus size={16} aria-hidden="true" /></button>
                </span>
              </div>
            </div>
            <div className="usp-gauge" aria-live="polite">
              <Arc part={good ? n : 0} whole={max} figure={good ? fmt(n) : "…"} label={t("ofMax", { what: say(unit.code, max) })} />
              <b>{good ? t(kind === "OPEN" ? "becomes" : "madeFrom", { from: say(unit.code, n), to: other }) : t("between", { n: fmt(max), unit: word(unit.code, max) })}</b>
              <small>{t("same", { qty: say(base, total) })}</small>
            </div>
          </div>
          <div className="usp-after">
            {units.map((p) => <div key={p.code} className={change(p.code) ? "moves" : ""}>
              <Roll value={after[p.code] ?? 0} />
              <small><i />{data.names[p.code] ?? p.code}{change(p.code) !== 0 && <span>{t("from", { n: fmt(now[p.code] ?? 0) })}</span>}</small>
            </div>)}
          </div>
          <button type="button" className={`csg-pill wide usp-go${done ? " done" : ""}`} onClick={submit} disabled={!good || saving || done}>
            {done ? <><Check size={18} aria-hidden="true" /> {t("doneIt")}</> : saving ? <><Loader2 size={18} className="usp-spin" aria-hidden="true" /> {t("saving")}</>
              : t(kind === "OPEN" ? "doOpen" : "doPack", { what: good ? say(unit.code, n) : word(unit.code) })}
          </button>
        </>}
      </section>}
    </div>

    <div className="usp-pair">
      <section className="csg-card">
        <div className="csg-card-h">
          <span className="csg-card-t"><Ring><Tag size={17} /></Ring>{t("unitsPrices")}</span>
          {data.canEditItem && <Link href={`/items/${item.id}/edit`} className="csg-pill sm">{t("editUnits")}</Link>}
        </div>
        <div className="csg-tablewrap"><table className="csg-table">
          <thead><tr><th>{t("unit")}</th><th>{t("contents")}</th><th>{t("barcode")}</th><th className="n">{t("priceHead")}</th><th className="n">{t("perOne", { unit: word(base) })}</th></tr></thead>
          <tbody>{units.map((p, i) => {
            const next = units[i + 1], r = next ? p.factor / next.factor : 0, price = data.prices[p.code] ?? 0;
            return <tr key={p.code}>
              <td><b>{data.names[p.code] ?? p.code}</b></td>
              <td>{!next ? "—" : <>{Number.isInteger(r) ? say(next.code, r) : say(base, p.factor)}{Number.isInteger(r) && next.factor > 1 && <small>{say(base, p.factor)}</small>}</>}</td>
              <td>{data.barcodes[p.code] || "—"}</td>
              <td className="n">{price ? fmt(price) : "—"}</td>
              <td className="n">{price ? fmt(price / p.factor) : "—"}</td>
            </tr>;
          })}</tbody>
        </table></div>
      </section>
      <section className="csg-card">
        <div className="csg-card-h">
          <span className="csg-card-t"><Ring><History size={17} /></Ring>{t("history")}</span>
          <Link href="/inventory/open-pack?view=history" className="csg-pill sm ghost">{t("allHistory")}</Link>
        </div>
        {!recent.length ? <p className="csg-fine">{t("noneYet")}</p> : <div className="csg-hist">{recent.map((r) => (
          <div key={r.id} className="csg-hrow usp-hrow">
            <time dateTime={`${r.day}T${r.at}`}>{r.day.slice(8)}/{r.day.slice(5, 7)}<br />{r.at}</time>
            <span className={`csg-tag ${r.kind === "OPEN" ? "in" : "rs-off"}`}>{t(r.kind === "OPEN" ? "opened" : "packed")}</span>
            <span>{r.from}{r.from && " → "}{r.to}<small>{[r.location, r.who].filter(Boolean).join(" · ")}</small></span>
          </div>
        ))}</div>}
      </section>
    </div>
  </>;
}

/** "65 pieces is 2 boxes and 5 pieces", and what to open so the shelf can give it. */
function Converter({ units, packs, base, now, word, say, canEdit, onSetUp }: {
  units: Unit[]; packs: Unit[]; base: string; now: Record<string, number>; canEdit: boolean;
  word: (code: string, n?: number) => string; say: (code: string, n: number) => string; onSetUp: (code: string, into: string) => void;
}) {
  const t = useTranslations("openPack");
  const [typed, setTyped] = useState("");
  const [code, setCode] = useState(base);
  const unit = units.find((u) => u.code === code) ?? units[units.length - 1];
  const n = Number(typed), good = typed.trim() !== "" && Number.isFinite(n) && n > 0 && n < 1e9;
  const pieces = good ? Math.round(n * unit.factor * 1e4) / 1e4 : 0;
  let left = pieces;
  const parts = units.map((u) => {
    const q = u.factor > 1 ? Math.floor(left / u.factor + 1e-6) : left;
    left = Math.round((left - q * u.factor) * 1e4) / 1e4;
    return { ...u, q };
  });
  const plan = good ? pickPlan(pieces, now, packs, base) : null;
  const list = (take: { code: string; qty: number }[]) => take.map((x) => say(x.code, x.qty)).join(", ");
  const total = units.reduce((s, u) => s + (now[u.code] ?? 0) * u.factor, 0);
  return (
    <section className="csg-band usp-conv">
      <div className="usp-q">
        <small>{t("converter")}</small>
        <span>
          <input type="number" min={0} step="any" inputMode="decimal" placeholder="65" value={typed} aria-label={t("howMany")} onChange={(e) => setTyped(e.target.value)} />
          <span className="csg-chips" role="group" aria-label={t("unit")}>{units.map((u) => (
            <button key={u.code} type="button" className={u.code === unit.code ? "on" : ""} aria-pressed={u.code === unit.code} onClick={() => setCode(u.code)}>{word(u.code)}</button>
          ))}</span>
        </span>
      </div>
      <div className="usp-a" aria-live="polite">
        <small>{t("sameAs")}</small>
        <span>{parts.map((p) => <span key={p.code} className={p.q ? "" : "zero"}><Roll value={p.q} /> {word(p.code, p.q)}</span>)}</span>
      </div>
      <div className="usp-tip">
        {!plan ? <p>{t("tip")}</p> : plan.short ? <p><b>{t("shortBy", { what: say(base, plan.short) })}</b>{t("youHave", { what: say(base, total) })}</p>
          : plan.open ? <><p><b>{t("openFirst", { what: say(plan.open.code, 1) })}</b>{plan.take ? t("thenTake", { what: list(plan.take) }) : t("thenMore")}</p>
            {canEdit && <button type="button" className="csg-pill sm light" onClick={() => onSetUp(plan.open!.code, plan.open!.into)}>{t("setUp")}</button>}</>
            : <p><b>{t("ready")}</b>{t("take", { what: list(plan.take ?? []) })}</p>}
      </div>
    </section>
  );
}

function Picks({ label, units, on, name, pick }: { label: string; units: Unit[]; on: string; name: (code: string) => string; pick: (code: string) => void }) {
  return <div className="usp-pick" role="group" aria-label={label}><small>{label}</small>
    <span>{units.map((p) => <button key={p.code} type="button" className={p.code === on ? "on" : ""} aria-pressed={p.code === on} onClick={() => pick(p.code)}>{name(p.code)}</button>)}</span>
  </div>;
}

/** The units as they stand: solid stays, a dashed solid one leaves, a dashed pale one arrives. */
function Tiles({ now, after, cells, level, dot }: { now: number; after: number; cells: number; level: number; dot: boolean }) {
  const cap = dot ? DOTS : TILES;
  const stay = Math.max(0, Math.floor(Math.min(now, after))), goes = Math.max(0, Math.ceil(now - after)), comes = Math.max(0, Math.ceil(after - now));
  const moving = Math.min(goes || comes, Math.max(cap / 2, cap - stay)), still = Math.min(stay, cap - moving);
  const more = stay + (goes || comes) - moving - still;
  const inside = Math.min(cells, 12), wide = inside > 6 ? 4 : inside > 4 ? 3 : 2;
  return (
    <div className={`usp-tiles l${level}${dot ? " dots" : ""}`} aria-hidden="true">
      {Array.from({ length: still + moving }, (_, i) => (
        <i key={`${i}${i >= still ? (goes ? "g" : "c") : ""}`} className={i < still ? "" : goes ? "goes" : "comes"} style={{ ["--d" as string]: `${Math.min(i, 16) * 14}ms`, ["--w" as string]: wide }}>
          {!dot && Array.from({ length: inside }, (_, k) => <s key={k} />)}
        </i>
      ))}
      {more > 0 && <em>+{fmt(more)}</em>}
    </div>
  );
}

/** A figure whose digits roll to the next one. Read out whole. */
function Roll({ value }: { value: number }) {
  const text = fmt(value);
  return (
    <span className="usp-roll">
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">{[...text].map((ch, i) => {
        const k = text.length - i;
        return /\d/.test(ch) ? <span key={k} className="d"><span style={{ transform: `translateY(${-Number(ch) * 10}%)` }}>{"0123456789".split("").map((d) => <b key={d}>{d}</b>)}</span></span> : <span key={`s${k}`}>{ch}</span>;
      })}</span>
    </span>
  );
}
