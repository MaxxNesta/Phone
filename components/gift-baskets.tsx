"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown, Loader2, Minus, Plus, X } from "lucide-react";
import { basketPart, bundleAction, unbundleAction } from "@/lib/basket-actions";
import { KEEP_DAYS, enoughFor, freshUntil, mayGoIn, opensPacks, takeLayers } from "@/lib/basket-math";
import { shortDate } from "@/lib/format";
import type { Bundle, Part, RecipeLine } from "@/lib/gift-baskets";
import type { Place } from "@/lib/give-out-why";
import { Pic } from "./basket-inside";
import { Seg, TakeFrom } from "./give-out";
import { MoneyInput } from "./money-input";
import { SearchSelect } from "./search-select";
import { notify } from "./toast";
import closedArt from "../public/gift-basket-closed.svg";
import openArt from "../public/gift-basket-open.svg";

/**
 * Gift baskets (0303, owner's pictures 2026-12-31). What the panel says will
 * happen is worked out from the same layers the posting takes, so the figures
 * here are the ones the journal gets.
 */

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const kyat = (n: number) => Math.round(n).toLocaleString("en-US");

/** The page's name is the basket's, and choosing another is where the name is. */
export function BasketPick({ baskets, value, canAdd, view }: { baskets: { id: string; code: string; name: string }[]; value: string; canAdd: boolean; view: string }) {
  const t = useTranslations("giftBaskets");
  const router = useRouter();
  return <h1 className="gb-pick"><select value={value} aria-label={t("which")} onChange={(e) => router.push(`/inventory/baskets?item=${e.target.value}${e.target.value !== "new" && view !== "bundle" ? `&view=${view}` : ""}`)}>
    {baskets.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    {(canAdd || value === "new") && <option value="new">{t("newBasket")}</option>}
  </select><ChevronDown size={18} aria-hidden="true" /></h1>;
}

/** A number with a minus and a plus. Typing is left alone until the box is left. */
function Step({ n, set, name, min = 0, max = Infinity, whole = true, big, children }: {
  n: number; set: (n: number) => void; name: string; min?: number; max?: number; whole?: boolean; big?: boolean; children?: React.ReactNode;
}) {
  const t = useTranslations("giftBaskets");
  const [text, setText] = useState<string | null>(null);
  const put = (v: number) => { const x = Math.min(max, Math.max(min, whole ? Math.floor(v) : Math.round(v * 10000) / 10000)); if (Number.isFinite(x)) set(x); };
  return <span className={`gv-step${big ? " gb-big" : ""}`}>
    <button type="button" aria-label={t("less", { name })} disabled={n <= min} onClick={() => put(n - 1)}><Minus size={big ? 16 : 13} aria-hidden="true" /></button>
    <label><input inputMode={whole ? "numeric" : "decimal"} value={text ?? fmt(n)} aria-label={name} onFocus={(e) => e.target.select()} onBlur={() => setText(null)}
      onChange={(e) => { const v = e.target.value.replace(whole ? /\D/g : /[^\d.]/g, ""); setText(v); if (v && Number.isFinite(Number(v))) put(Number(v)); }} />{children}</label>
    <button type="button" aria-label={t("more", { name })} disabled={n >= max} onClick={() => put(n + 1)}><Plus size={big ? 16 : 13} aria-hidden="true" /></button>
  </span>;
}

function Art({ photo, closed }: { photo: string | null; closed?: boolean }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <div className="gb-art" aria-hidden="true"><img src={photo ?? (closed ? closedArt : openArt).src} alt="" /></div>;
}

const Go = ({ busy, off, onClick, children }: { busy: boolean; off: boolean; onClick: () => void; children: React.ReactNode }) =>
  <button type="button" className="gv-go" disabled={off || busy} onClick={onClick}>{busy && <Loader2 size={16} className="usp-spin" aria-hidden="true" />}{children}</button>;

export function BundleForm({ basket, nextCode, recipe, parts: read, goods, places, locationId, ready, today, seeCost, mayEdit, mayPrice }: {
  basket: { id: string; name: string; photo: string | null; price: number } | null; nextCode: string;
  recipe: { lines: RecipeLine[]; sellUntil: string | null; seen: string } | null; parts: Part[]; goods: { id: string; code: string; name: string }[];
  places: Place[]; locationId: string; /** Here and not reserved. */ ready: number; today: string; seeCost: boolean; mayEdit: boolean; mayPrice: boolean;
}) {
  const t = useTranslations("giftBaskets");
  const router = useRouter();
  const [saving, save] = useTransition();
  const [newId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(""), [code, setCode] = useState("");
  const [lines, setLines] = useState<RecipeLine[]>(recipe?.lines ?? []);
  const [sellUntil, setSellUntil] = useState(recipe?.sellUntil ?? "");
  const [price, setPrice] = useState(String(basket?.price || ""));
  const [want, setWant] = useState(1);
  const [added, setAdded] = useState<Part[]>([]);
  const [adding, add] = useTransition();
  const [round, setRound] = useState(0);
  // Things added here are read again where the goods are now taken from.
  useEffect(() => {
    if (added.length) add(async () => { const p = await Promise.all(added.map((x) => basketPart(x.itemId, locationId).catch(() => null))); setAdded(p.filter((x) => !!x)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the place changes
  }, [locationId]);

  const until = freshUntil(sellUntil || null, today);
  const rows = lines.map((l) => {
    const p = [...added, ...read].find((x) => x.itemId === l.itemId), u = p?.units.find((x) => x.uomId === l.uomId) ?? p?.units[0];
    const each = l.qty * (u?.factor ?? 1), may = p ? mayGoIn(p, until) : { free: 0, layers: [], soon: null };
    return { l, p, u, each, may, enough: each > 0 ? Math.floor(may.free / each + 1e-6) : 0 };
  });
  const most = enoughFor(rows.map((r) => ({ name: r.p?.name ?? "", each: r.each, free: r.may.free })));
  const n = Math.min(want, most.n), show = Math.max(1, n);
  const took = rows.map((r) => ({ ...r, ...takeLayers(r.may.layers, r.each * show) }));
  const costOf = (packing: boolean) => took.filter((r) => r.l.isPacking === packing).reduce((s, r) => s + (r.cost ?? 0), 0);
  const cost = (costOf(false) + costOf(true)) / show, sells = Number(price) || 0;
  const first = took.reduce<(typeof took)[number] | null>((m, r) => (r.expiry && (!m?.expiry || r.expiry < m.expiry) ? r : m), null);
  const oneByOne = rows.filter((r) => !r.l.isPacking).reduce((s, r) => s + r.each * (r.p?.price ?? 0), 0);
  const top = Math.max(1, ...rows.map((r) => r.enough));

  const patch = (id: string, over: Partial<RecipeLine>) => setLines((x) => x.map((l) => (l.itemId === id ? { ...l, ...over } : l)));
  const put = (id: string, isPacking: boolean) => {
    if (!id || lines.some((l) => l.itemId === id)) return;
    add(async () => {
      const p = read.find((x) => x.itemId === id) ?? await basketPart(id, locationId).catch(() => null);
      if (!p) { notify("error", t("notRead")); return; }
      if (!read.includes(p)) setAdded((x) => [...x.filter((y) => y.itemId !== id), p]);
      setLines((x) => (x.some((l) => l.itemId === id) ? x : [...x, { itemId: id, qty: 1, uomId: p.baseUomId, isPacking }]));
    });
  };

  const newPrice = mayPrice && price !== "" && sells !== (basket?.price ?? 0) ? sells : null;
  const change = { lines, sellUntil: sellUntil || null, price: newPrice, seen: recipe?.seen ?? null, fresh: basket ? null : { name, code } };
  const changed = !basket || newPrice !== null || sellUntil !== (recipe?.sellUntil ?? "") || JSON.stringify(lines) !== JSON.stringify(recipe?.lines ?? []);
  const input = { ...change, basketId: basket?.id ?? newId, locationId };
  const said = JSON.stringify([input, n, round]);
  // One number for one bundling: pressing twice, or again after a lost connection, bundles once.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new key for every change of what is saved
  const key = useMemo(() => crypto.randomUUID(), [said]);
  const complete = lines.some((l) => !l.isPacking) && (!!basket || name.trim() !== "");
  const send = (qty: number) => save(async () => {
    const r = await bundleAction({ ...input, key, qty }).catch((e) => ({ error: String(e?.message ?? e) }) as const);
    if ("error" in r) { notify("error", r.error); return; }
    notify("success", r.ok ? t("bundled", { n: qty, no: r.ok.no }) : t("saved"));
    setRound((x) => x + 1); setWant(1);
    if (basket) router.refresh(); else router.push(`/inventory/baskets?item=${newId}&at=${locationId}`);
  });

  const row = ({ l, p, u, may, enough }: (typeof rows)[number]) => {
    const short = enough === most.n && enough < top, opens = p ? opensPacks(p.shelf, p.packs, p.base, l.qty * (u?.factor ?? 1) * n) : [];
    const label = p?.name ?? "";
    return <div key={l.itemId} className="gb-row">
      <Pic src={p?.photo ?? null} />
      <span className="gv-name"><b>{label}</b><small>{[seeCost && may.layers.length ? t("each", { amount: kyat((takeLayers(may.layers, u?.factor ?? 1).cost ?? 0)) }) : null, p && p.reserved > 0 ? t("reservedN", { n: fmt(p.reserved) }) : null].filter(Boolean).join(" · ")}</small></span>
      {mayEdit ? <Step n={l.qty} name={t("inOneOf", { name: label })} min={u?.whole ? 1 : 0.0001} whole={!!u?.whole} set={(v) => patch(l.itemId, { qty: v })}>
        {(p?.units.length ?? 0) > 1 ? <select value={l.uomId} aria-label={t("unitOf", { name: label })} onChange={(e) => patch(l.itemId, { uomId: e.target.value })}>{p!.units.map((x) => <option key={x.uomId} value={x.uomId}>{x.code}</option>)}</select> : <small>{u?.code}</small>}
      </Step> : <span className="gb-qty"><b>{fmt(l.qty)}</b> {u?.code}</span>}
      <span className={`gb-enough${short ? " short" : ""}`}><small className="gb-m">{t("enoughFor")}</small><span><b>{fmt(enough)}</b><small>{opens.length ? t("opens", { what: opens.map((o) => `${o.n} ${o.code}`).join(", ") }) : ""}</small></span>
        <i aria-hidden="true"><em style={{ width: `${(enough / top) * 100}%` }} />{n > 0 && n <= top && <s style={{ left: `${(n / top) * 100}%` }} />}</i></span>
      {mayEdit && <button type="button" className="gb-x" aria-label={t("remove", { name: label })} onClick={() => setLines((x) => x.filter((y) => y.itemId !== l.itemId))}><X size={15} aria-hidden="true" /></button>}
    </div>;
  };
  const adder = (packing: boolean) => mayEdit && <span className="gv-add"><SearchSelect key={`${packing}${lines.length}`} value="" disabled={adding} aria-label={t(packing ? "addPacking" : "addItem")} placeholder={t("search")} onChange={(e) => put(e.target.value, packing)}>
    <option value="">{t(packing ? "addPacking" : "addItem")}</option>
    {goods.filter((g) => !lines.some((l) => l.itemId === g.id)).map((g) => <option key={g.id} value={g.id}>{g.code} · {g.name}</option>)}
  </SearchSelect><ChevronDown size={16} aria-hidden="true" /></span>;
  const packed = rows.filter((r) => r.l.isPacking), soon = rows.filter((r) => r.may.soon);

  return <div className="gv-two">
    <div className="gv-main">
      <section className="gv-card">
        <div className="gv-h"><h2>{t("whatGoes")}</h2><span className="gb-when">
          <TakeFrom places={places} value={locationId} onPick={(id) => router.push(`/inventory/baskets?item=${basket?.id ?? "new"}&at=${id}`, { scroll: false })} />
          <label>{t("sellUntil")}<input type="date" value={sellUntil} disabled={!mayEdit} onChange={(e) => setSellUntil(e.target.value)} /></label></span></div>
        {!basket && <div className="gv-body"><div className="gv-cols"><label>{t("name")}<input value={name} maxLength={200} autoFocus onChange={(e) => setName(e.target.value)} /></label>
          <label>{t("code")}<input value={code} maxLength={40} placeholder={nextCode} onChange={(e) => setCode(e.target.value)} /></label></div></div>}
        <div className="gb-body"><Art photo={basket?.photo ?? null} />
          <div className="gb-list">
            <div className="gb-row gb-cap"><small>{t("item")}</small><small>{t("inOne")}</small><small>{t("enoughFor")}</small></div>
            {rows.filter((r) => !r.l.isPacking).map(row)}
            {mayEdit && <div className="gb-add">{adder(false)}</div>}
            {(packed.length > 0 || mayEdit) && <div className="gb-row gb-cap"><small>{t("packing")}</small></div>}
            {packed.map(row)}
            {mayEdit && <div className="gb-add">{adder(true)}</div>}
          </div></div>
        {soon.length > 0 && <div className="gv-foot gb-notes">{soon.map((r) => <p key={r.l.itemId} className="gv-hint">{r.may.soon!.expiry <= today ? t("goneOff", { n: fmt(r.may.soon!.qty), unit: r.p!.base, name: r.p!.name })
          : t("tooSoon", { n: fmt(r.may.soon!.qty), unit: r.p!.base, name: r.p!.name, day: shortDate(r.may.soon!.expiry), days: KEEP_DAYS })}</p>)}</div>}
      </section>
      <section className="gv-card gb-price">
        <label>{t("price")}<MoneyInput value={price} disabled={!mayPrice} onChange={(e) => setPrice(e.target.value)} /></label>
        {seeCost && <div><small>{t("cost")}</small><b>{kyat(cost)}</b></div>}
        {seeCost && <div><small>{t("profit")}</small><b>{sells ? <>{kyat(sells - cost)}<span>{Math.round(((sells - cost) / sells) * 100)}%</span></> : "–"}</b></div>}
        <div><small>{t("oneByOne")}</small><b>{kyat(oneByOne)}</b></div>
      </section>
    </div>
    <aside className="gv-card gv-panel">
      <div className="gv-top gb-ask"><h2>{t("howMany")}</h2><button type="button" onClick={() => setWant(most.n)} disabled={most.n < 1}>{t("max")}</button></div>
      <Step big n={n} name={t("howMany")} max={most.n} set={setWant} />
      <p className="gv-hint" aria-live="polite">{!rows.length ? t("addFirst") : most.n > 0 ? t("enough", { n: most.n, name: most.first ?? "" }) : <>{t("noneYet", { name: most.first ?? "" })} <Link href="/purchases/receive">{t("receive")}</Link></>}</p>
      <hr />
      <small>{t("whenSave")}</small>
      <dl>
        <div><dt>{t("stock")}</dt><dd>{n ? t("goesFrom", { a: fmt(ready), b: fmt(ready + n) }) : t("staysAt", { a: fmt(ready) })}</dd></div>
        {n > 0 && first?.expiry && <div><dt>{t("good")}</dt><dd>{t("goodFrom", { day: shortDate(first.expiry), name: first.p?.name ?? "" })}</dd></div>}
        {n > 0 && seeCost && <><div><dt>{t("debit")}</dt><dd>{t("invBaskets")} {kyat(costOf(false) + costOf(true))}</dd></div>
          <div><dt>{t("credit")}</dt><dd>{t("invGoods")} {kyat(costOf(false))}</dd></div>
          {packed.length > 0 && <div><dt>{t("credit")}</dt><dd>{t("invPacking")} {kyat(costOf(true))}</dd></div>}</>}
        <div><dt>{t("sales")}</dt><dd>{t("notSale")}</dd></div>
      </dl>
      <Go busy={saving} off={!complete || n < 1} onClick={() => send(n)}>{t("bundleN", { n })}</Go>
      {changed && (mayEdit || newPrice !== null) && <button type="button" className="gb-second" disabled={saving || !complete} onClick={() => send(0)}>{t("saveOnly")}</button>}
    </aside>
  </div>;
}

export function UnbundleForm({ basket, bundles, places, locationId, reserved, unknown, today, seeCost, damage, packing }: {
  basket: { id: string; photo: string | null }; bundles: Bundle[]; places: Place[]; locationId: string;
  reserved: number; /** Here, but not bundled in the app. */ unknown: number; today: string; seeCost: boolean;
  /** The accounts broken goods and used-up packing are charged to. */ damage: string; packing: string;
}) {
  const t = useTranslations("giftBaskets");
  const router = useRouter();
  const [saving, save] = useTransition();
  const [batch, setBatch] = useState(bundles[0]?.batchNo ?? "");
  const [want, setWant] = useState(1);
  const [broken, setBroken] = useState<Record<string, number>>({});
  const [thrown, setThrown] = useState<Record<string, boolean>>({});
  const [round, setRound] = useState(0);
  const from = <TakeFrom places={places} value={locationId} onPick={(id) => router.push(`/inventory/baskets?item=${basket.id}&view=unbundle&at=${id}`, { scroll: false })} />;
  const b = bundles.find((x) => x.batchNo === batch) ?? bundles[0];

  const here = bundles.reduce((s, x) => s + x.qty, 0) + unknown, max = b ? Math.max(0, Math.min(b.qty, here - reserved)) : 0, n = Math.min(want, max);
  const rows = (b?.inside ?? []).map((l) => {
    const all = Math.round(l.pieces * n * 10000) / 10000, lost = l.isPacking ? (thrown[l.itemId] ? all : 0) : Math.min(broken[l.itemId] ?? 0, all);
    return { l, all, lost, value: 0 };
  });
  // The baskets' cost is shared by what each thing went in at, as the posting shares it.
  const worth = rows.reduce((s, r) => s + (r.l.value ?? 0), 0), total = (b?.cost ?? 0) * n;
  for (const r of rows) r.value = worth ? (total * (r.l.value ?? 0)) / worth : 0;
  const sum = (packing: boolean, gone: boolean) => rows.filter((r) => r.l.isPacking === packing).reduce((s, r) => s + (r.all ? (r.value * (gone ? r.lost : r.all - r.lost)) / r.all : 0), 0);
  const lost = rows.filter((r) => r.lost > 0).map((r) => ({ itemId: r.l.itemId, qty: r.lost }));
  const said = JSON.stringify([b?.batchNo, locationId, n, lost, round]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new key for every change of what is saved
  const key = useMemo(() => crypto.randomUUID(), [said]);
  const send = () => save(async () => {
    const r = await unbundleAction({ key, basketId: basket.id, locationId, qty: n, batchNo: b.batchNo, lost }).catch((e) => ({ error: String(e?.message ?? e) }) as const);
    if ("error" in r) { notify("error", r.error); return; }
    notify("success", t("unbundled", { n, no: r.ok?.no ?? "" }));
    setRound((x) => x + 1); setWant(1); setBroken({}); setThrown({});
    router.refresh();
  });

  if (!b) return <section className="gv-card"><div className="gv-h"><h2>{t("noneHere")}</h2>{from}</div>
    <div className="gv-body"><p className="gv-hint">{unknown > 0 ? t("unknown", { n: fmt(unknown) }) : <Link href={`/inventory/baskets?item=${basket.id}&at=${locationId}`}>{t("goBundle")}</Link>}</p></div></section>;
  return <div className="gv-two">
    <section className="gv-card">
      <div className="gv-h"><h2>{t("whatBack")}</h2><span className="gb-when">{from}
        {bundles.length > 1 && <label>{t("whichOnes")}<select value={b.batchNo} onChange={(e) => { setBatch(e.target.value); setWant(1); setBroken({}); setThrown({}); }}>
          {bundles.map((x) => <option key={x.batchNo} value={x.batchNo}>{x.expiry ? t("batchUntil", { day: shortDate(x.day), n: x.qty, until: shortDate(x.expiry) }) : t("batch", { day: shortDate(x.day), n: x.qty })}</option>)}</select></label>}</span></div>
      <div className="gb-body"><Art photo={basket.photo} closed />
        <div className="gb-list gb-back">
          <div className="gb-row gb-cap"><small>{t("item")}</small><small>{t("toShelf")}</small><small>{t("broken")}</small></div>
          {rows.map(({ l, all, lost: gone }) => <div key={l.itemId} className="gb-row">
            <Pic src={l.photo} />
            <span className="gv-name"><b>{l.name}</b><small>{l.isPacking ? t("packing") : l.expiry ? (l.expiry <= today ? t("expired", { day: shortDate(l.expiry) }) : t("goodUntil", { day: shortDate(l.expiry) })) : ""}</small></span>
            <span className="gb-qty"><b>{fmt(all - gone)}</b> {l.base}</span>
            {l.isPacking ? <Seg value={thrown[l.itemId] ? "throw" : "keep"} label={l.name} onPick={(v) => setThrown((x) => ({ ...x, [l.itemId]: v === "throw" }))} options={[{ value: "keep", label: t("keep") }, { value: "throw", label: t("throwAway") }]} />
              : <><small className="gb-m">{t("broken")}</small><Step n={gone} max={all} name={t("brokenOf", { name: l.name })} whole={Number.isInteger(l.pieces)} set={(v) => setBroken((x) => ({ ...x, [l.itemId]: v }))} /></>}
          </div>)}
        </div></div>
      <div className="gv-foot gb-notes"><p className="gv-hint">{t("backNote")}</p>{unknown > 0 && <p className="gv-hint">{t("unknown", { n: fmt(unknown) })}</p>}</div>
    </section>
    <aside className="gv-card gv-panel">
      <div className="gv-top gb-ask"><h2>{t("howManyOut")}</h2><button type="button" onClick={() => setWant(max)} disabled={max < 1}>{t("allN", { n: max })}</button></div>
      <Step big n={n} name={t("howManyOut")} max={max} set={setWant} />
      {reserved > 0 && <p className="gv-hint">{t("stayClosed", { n: fmt(reserved) })}</p>}
      {seeCost && <><small className="gb-lab">{t("valueBack")}</small><p className="gv-big" aria-live="polite">{kyat(sum(false, false) + sum(true, false))}<span>MMK</span></p></>}
      <hr />
      <small>{t("whenSave")}</small>
      <dl>
        <div><dt>{t("stock")}</dt><dd>{t("becomeGoods", { n })}</dd></div>
        {seeCost && n > 0 && <>
          <div><dt>{t("debit")}</dt><dd>{t("invGoods")} {kyat(sum(false, false))}</dd></div>
          {sum(true, false) > 0 && <div><dt>{t("debit")}</dt><dd>{t("invPacking")} {kyat(sum(true, false))}</dd></div>}
          {sum(true, true) > 0 && <div><dt>{t("debit")}</dt><dd>{packing} {kyat(sum(true, true))}</dd></div>}
          {sum(false, true) > 0 && <div><dt>{t("debit")}</dt><dd>{damage} {kyat(sum(false, true))}</dd></div>}
          <div><dt>{t("credit")}</dt><dd>{t("invBaskets")} {kyat(total)}</dd></div></>}
        <div><dt>{t("sales")}</dt><dd>{t("notSale")}</dd></div>
      </dl>
      <Go busy={saving} off={n < 1} onClick={send}>{t("unbundleN", { n })}</Go>
    </aside>
  </div>;
}
