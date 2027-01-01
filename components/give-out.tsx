"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown, Loader2, Minus, Package, Plus } from "lucide-react";
import { giveFree, outCost, outShelf, rewardInvoices, saveReasonAccount, takeOut, type OutCost, type OutLine, type OutShelf } from "@/lib/give-out-actions";
import { GIVE_START, GIVE_WHY, OUT_WHY, type GiveStart, type OutWhy, type Place, type Who } from "@/lib/give-out-why";
import type { PackProduct } from "@/lib/item-packs";
import { unitsText } from "@/lib/pack-split";
import { SearchSelect } from "./search-select";
import { SerialEntry } from "./serial-entry";
import { notify } from "./toast";

/**
 * Give free and Stock adjustment (owner's four pictures, 2026-12-28): goods
 * that leave with no sale. The panel is the journal the server will post, at
 * stock cost, asked for again whenever the goods or the reason change.
 */

type Row = { itemId: string; qty: Record<string, number>; serials: string[] };
type Shelves = Record<string, OutShelf | null | undefined>;
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function Seg<T extends string>({ value, options, onPick, label }: { value: T; options: { value: T; label: string }[]; onPick: (v: T) => void; label: string }) {
  return <span className="gv-seg" role="group" aria-label={label}>
    {options.map((o) => <button key={o.value} type="button" aria-pressed={o.value === value} className={o.value === value ? "on" : ""} onClick={() => onPick(o.value)}>{o.label}</button>)}
  </span>;
}

/** Buttons for up to three, a list for more. */
function PickOne({ value, options, onPick, label }: { value: string; options: { value: string; label: string }[]; onPick: (v: string) => void; label: string }) {
  return options.length <= 3 ? <Seg value={value} onPick={onPick} label={label} options={options} />
    : <select value={value} aria-label={label} onChange={(e) => onPick(e.target.value)}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
}

/** The branch, then its warehouse, as Branches & warehouses has them. A shop with one of each is asked nothing. */
export function TakeFrom({ places, value, onPick }: { places: Place[]; value: string; onPick: (id: string) => void }) {
  const t = useTranslations("giveOut");
  const now = places.find((p) => p.id === value);
  if (places.length < 2 || !now) return null;
  const branches = [...new Map(places.map((p) => [p.branchId, p.branch]))].map(([id, name]) => ({ value: id, label: name }));
  const here = places.filter((p) => p.branchId === now.branchId);
  return <span className="gv-from"><small>{t("takeFrom")}</small>
    {branches.length > 1 && <PickOne label={t("branch")} value={now.branchId} options={branches} onPick={(b) => onPick(places.find((p) => p.branchId === b)!.id)} />}
    {here.length > 1 ? <PickOne label={t("warehouse")} value={value} options={here.map((p) => ({ value: p.id, label: p.name }))} onPick={onPick} /> : now.name !== now.branch && <span>{now.name}</span>}
  </span>;
}

function Choices<T extends string>({ value, options, onPick, label }: { value: T | ""; options: { value: T; label: string; note: string }[]; onPick: (v: T) => void; label: string }) {
  return <div className="gv-cards" role="group" aria-label={label} style={{ ["--n" as string]: Math.max(3, options.length) }}>
    {options.map((o) => <button key={o.value} type="button" aria-pressed={o.value === value} className={o.value === value ? "on" : ""} onClick={() => onPick(o.value)}><b>{o.label}</b><small>{o.note}</small></button>)}
  </div>;
}

/** The goods chosen, what stands on the shelf for them, and what they post. */
function useGoods(products: PackProduct[], locationId: string, why: string, reserved: boolean, noSerials: boolean) {
  const [rows, setRows] = useState<Row[]>([]);
  const [shelves, setShelves] = useState<Shelves>({});
  const [cost, setCost] = useState<OutCost | null>(null);
  const [counting, count] = useTransition();
  const asked = useRef(0);

  const at = (id: string) => shelves[id]?.at[locationId];
  const has = (id: string) => (reserved ? at(id)?.free : at(id)?.all) ?? {};
  const units = (id: string) => { const s = shelves[id]; return s ? [...s.packs.filter((p) => p.factor > 1), { code: s.base, factor: 1, uomId: "" }] : []; };
  const named = (id: string) => !!shelves[id]?.serial && !noSerials;
  // A warehouse with less than was asked for gives what it has.
  const taken = (r: Row, code: string) => named(r.itemId) ? (code === shelves[r.itemId]!.base ? r.serials.length : 0) : Math.min(r.qty[code] ?? 0, has(r.itemId)[code] ?? 0);
  const lines: OutLine[] = rows.flatMap((r) => units(r.itemId).map((u) => ({ itemId: r.itemId, uomId: u.uomId || null, qty: taken(r, u.code), ...(named(r.itemId) ? { serials: r.serials } : {}) }))).filter((l) => l.qty > 0);
  const text = (r: Row) => units(r.itemId).filter((u) => taken(r, u.code) > 0).map((u) => `${fmt(taken(r, u.code))} ${u.code}`).join(", ");
  const said = rows.filter((r) => text(r)).map((r) => `${text(r)} ${products.find((p) => p.id === r.itemId)?.name ?? ""}`).join(", ");

  const load = (id: string) => outShelf(id).then((s) => setShelves((x) => ({ ...x, [id]: s })), () => setShelves((x) => ({ ...x, [id]: null })));
  const add = (id: string) => { if (id && !rows.some((r) => r.itemId === id)) { setRows([...rows, { itemId: id, qty: {}, serials: [] }]); if (!shelves[id]) void load(id); } };
  const fill = (goods: GiveStart["goods"]) => {
    const all = new Map<string, Row>();
    for (const x of goods.filter((y) => products.some((p) => p.id === y.itemId))) {
      const r = all.get(x.itemId) ?? { itemId: x.itemId, qty: {}, serials: [] };
      all.set(x.itemId, { ...r, qty: { ...r.qty, [x.unit]: (r.qty[x.unit] ?? 0) + x.qty }, serials: [...r.serials, ...x.serials] });
    }
    setRows([...all.values()]); for (const id of all.keys()) void load(id);
  };
  const patch = (id: string, over: Partial<Row>) => setRows((x) => x.map((r) => r.itemId === id ? { ...r, ...over } : r));
  const remove = (id: string) => setRows((x) => x.filter((r) => r.itemId !== id));
  const clear = () => { setRows([]); setShelves({}); setCost(null); };

  const ask = JSON.stringify({ why, locationId, lines });
  useEffect(() => {
    const mine = ++asked.current, input = JSON.parse(ask) as { why: string; locationId: string; lines: OutLine[] };
    if (!input.why || !input.locationId) return;
    const wait = setTimeout(() => count(async () => {
      const c = await outCost(input).catch(() => null);
      if (mine === asked.current) setCost(c);
    }), 200);
    return () => clearTimeout(wait);
  }, [ask]);

  return { rows, shelves, cost, counting, lines, said, products, reserved, at, has, units, named, taken, add, fill, patch, remove, clear };
}
type Goods = ReturnType<typeof useGoods>;

function Stepper({ code, n, max, name, onSet }: { code: string; n: number; max: number; name: string; onSet: (n: number) => void }) {
  const t = useTranslations("giveOut");
  const whole = Math.floor(max + 1e-6);
  const set = (v: number) => onSet(Math.min(whole, Math.max(0, Math.floor(Number.isFinite(v) ? v : 0))));
  return <span className="gv-step">
    <button type="button" aria-label={t("less", { unit: code, item: name })} disabled={n <= 0} onClick={() => set(n - 1)}><Minus size={13} aria-hidden="true" /></button>
    <label><input inputMode="numeric" value={n} aria-label={`${name}, ${code}`} disabled={whole < 1} onFocus={(e) => e.target.select()} onChange={(e) => set(Number(e.target.value.replace(/\D/g, "")))} /><small>{code}</small></label>
    <button type="button" aria-label={t("more", { unit: code, item: name })} disabled={n >= whole} onClick={() => set(n + 1)}><Plus size={13} aria-hidden="true" /></button>
  </span>;
}

function GoodsCard({ goods: g, title, head, foot }: { goods: Goods; title: string; head?: React.ReactNode; foot?: React.ReactNode }) {
  const t = useTranslations("giveOut");
  const left = g.products.filter((p) => !g.rows.some((r) => r.itemId === p.id));
  return <section className="gv-card">
    <div className="gv-h"><h2>{title}</h2>{head}</div>
    {g.rows.map((r) => {
      const p = g.products.find((x) => x.id === r.itemId), s = g.shelves[r.itemId], name = p?.name ?? "";
      const units = g.units(r.itemId), has = g.has(r.itemId), packs = s ? s.packs : [], all = g.at(r.itemId)?.all ?? {};
      const none = !!s && !units.some((u) => (has[u.code] ?? 0) >= 1);
      const stays = Object.fromEntries(units.map((u) => [u.code, (all[u.code] ?? 0) - g.taken(r, u.code)]));
      const cost = g.cost?.costs[r.itemId];
      return <div key={r.itemId} className="gv-row">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <span className="gv-pic">{p?.photo ? <img src={p.photo} alt="" loading="lazy" /> : <Package size={18} strokeWidth={1.5} aria-hidden="true" />}</span>
        <span className="gv-name"><b>{name}</b><small className={none || s === null ? "bad" : ""}>
          {s === undefined ? t("loading") : s === null ? t("notRead") : none ? t(Object.values(all).some((n) => n >= 1) ? "allReserved" : "noneHere")
            : g.reserved && !g.named(r.itemId) ? t("canGive", { what: unitsText(has, packs, s.base) })
              : t("leaves", { what: Object.values(stays).some((n) => n > 0) ? unitsText(stays, packs, s.base) : t("nothing") })}</small></span>
        <span className="gv-steps">{s && !g.named(r.itemId) && units.map((u) => <Stepper key={u.code} code={u.code} name={name} n={g.taken(r, u.code)} max={has[u.code] ?? 0}
          onSet={(n) => g.patch(r.itemId, { qty: { ...r.qty, [u.code]: n } })} />)}</span>
        <span className="gv-cost">{cost ? fmt(Math.round(cost)) : ""}</span>
        <button type="button" className="gv-link" onClick={() => g.remove(r.itemId)}>{t("remove")}</button>
        {s && g.named(r.itemId) && !none && <div className="gv-serial"><SerialEntry label={name} qty={Math.max(1, r.serials.length)} value={r.serials.map((x) => ({ serial: x }))}
          onChange={(v) => g.patch(r.itemId, { serials: v.map((x) => x.serial) })} suggestions={g.at(r.itemId)?.serials ?? []} /></div>}
      </div>;
    })}
    <div className="gv-foot">
      <span className="gv-add"><SearchSelect key={g.rows.length} value="" aria-label={t("addItem")} placeholder={t("searchItem")} onChange={(e) => g.add(e.target.value)}>
        <option value="">{t("addItem")}</option>
        {left.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
      </SearchSelect><ChevronDown size={16} aria-hidden="true" /></span>
      {foot}
    </div>
  </section>;
}

/** What saving does, line by line: the journal is the server's own. */
function Panel({ goods: g, no, costLabel, under, seeCost, facts, later, tail, button, busy, off, onSave }: {
  goods: Goods; no: string; costLabel: string; under?: string; seeCost: boolean; facts: [string, string][]; later: boolean; tail: [string, string][];
  button: string; busy: boolean; off: boolean; onSave: () => void;
}) {
  const t = useTranslations("giveOut");
  const c = g.cost, any = g.lines.length > 0;
  const entry = (a: { code: string; name: string; amount: number | null }) => {
    const what = `${a.code} ${a.name}${any && a.amount !== null ? ` ${fmt(Math.round(a.amount))}` : ""}`;
    return later ? t("whenLeaves", { what }) : what;
  };
  const rows: [string, string][] = [
    ...facts, ...(c ? [[t("debit"), entry(c.debit)] as [string, string], ...(any ? c.credit : []).map((x) => [t("credit"), entry(x)] as [string, string])] : []), ...tail,
  ];
  return <aside className="gv-card gv-panel">
    <div className="gv-top"><small>{seeCost ? costLabel : t("number")}</small><small>{no}</small></div>
    {seeCost && <p className={`gv-big${g.counting ? " wait" : ""}`} aria-live="polite">{fmt(Math.round(any ? c?.total ?? 0 : 0))}<span>MMK</span></p>}
    {under && <p className="gv-under">{under}</p>}
    <hr />
    <small>{t("whenSave")}</small>
    <dl>{rows.map(([k, v], i) => <div key={`${k}${i}`}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    <button type="button" className="gv-go" disabled={off || busy} onClick={onSave}>{busy && <Loader2 size={16} className="usp-spin" aria-hidden="true" />}{button}</button>
  </aside>;
}

export type Customer = { id: string; code: string; name: string; phone: string | null; address: string | null };

export function GiveFreeForm({ products, customers, places, no, seeCost, canSend, canAdd, today }: {
  products: PackProduct[]; customers: Customer[]; places: Place[]; no: string; seeCost: boolean; canSend: boolean; canAdd: boolean; today: string;
}) {
  const t = useTranslations("giveOut");
  const router = useRouter();
  const [saving, save] = useTransition();
  const [who, setWho] = useState<Who>("CUSTOMER");
  const [partnerId, setPartner] = useState("");
  const [fresh, setFresh] = useState<{ name: string; phone: string } | null>(null);
  const [recipient, setRecipient] = useState("");
  const [whyPick, setWhy] = useState("SAMPLE");
  const [invoiceNo, setInvoice] = useState("");
  const [invoices, setInvoices] = useState<{ no: string; date: string; amount: number | null }[]>([]);
  const [send, setSend] = useState(false);
  const [address, setAddress] = useState("");
  const [locationId, setLocation] = useState(places[0]?.id ?? "");
  const [use, setUse] = useState<{ id: string; name: string } | null>(null);

  const customer = who === "CUSTOMER" && !fresh ? customers.find((c) => c.id === partnerId) : undefined;
  // A reward is for something already bought, so only someone who has bought can have one.
  const whys = (GIVE_WHY[who] as readonly string[]).filter((w) => w !== "REWARD" || (customer && invoices.length > 0));
  const why = whys.includes(whyPick) ? whyPick : whys[0];
  const g = useGoods(products, locationId, why, true, send);

  const choose = (id: string) => {
    setPartner(id); setFresh(null); setUse(null); setInvoice(""); setInvoices([]);
    setAddress(customers.find((c) => c.id === id)?.address ?? "");
    if (id) void rewardInvoices(id).then(setInvoices, () => setInvoices([]));
  };
  // Sent here by a sales invoice with nothing sold on it: what was typed there, once.
  useEffect(() => {
    const raw = sessionStorage.getItem(GIVE_START);
    if (!raw) return;
    sessionStorage.removeItem(GIVE_START);
    const s = JSON.parse(raw) as GiveStart;
    if (customers.some((c) => c.id === s.customerId)) choose(s.customerId);
    if (places.some((p) => p.id === s.locationId)) setLocation(s.locationId);
    if (s.why) setWhy(s.why);
    setSend(s.send && canSend); g.fill(s.goods);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- read once, as the page opens
  }, []);
  const input = { who, partnerId: customer?.id ?? null, customer: who === "CUSTOMER" ? fresh : null, recipient, why, invoiceNo: why === "REWARD" ? invoiceNo : null, send, address, locationId, lines: g.lines };
  const said = JSON.stringify(input);
  // One number for one set of goods: pressing twice, or again after a lost connection, saves once.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new key for every change of what is saved
  const key = useMemo(() => crypto.randomUUID(), [said]);
  const name = who === "CUSTOMER" ? fresh?.name.trim() || customer?.name || "" : recipient.trim();
  const ready = g.lines.length > 0 && !!name && (!fresh || fresh.phone.trim() !== "") && (!send || address.trim() !== "") && (why !== "REWARD" || !!invoiceNo);

  const submit = () => save(async () => {
    const r = await giveFree({ key, ...input }).catch((e) => ({ error: String(e?.message ?? e) }) as const);
    if ("error" in r) { setUse(("use" in r && r.use) || null); notify("error", r.error); return; }
    notify("success", t(send ? "savedSend" : "savedGive", { no: r.no, name }));
    g.clear(); choose(""); setRecipient(""); setAddress("");
    router.refresh();
  });

  return <div className="gv-two">
    <div className="gv-main">
      <section className="gv-card">
        <div className="gv-h"><h2>{t("whoGets")}</h2><Seg value={who} label={t("whoGets")} onPick={(w) => { setWho(w); setUse(null); }}
          options={[{ value: "CUSTOMER", label: t("customer") }, { value: "EVENT", label: t("why.EVENT") }, { value: "DONATION", label: t("why.DONATION") }]} /></div>
        <div className="gv-body">
          {who !== "CUSTOMER" ? <div className="gv-box"><label>{t(who === "EVENT" ? "eventName" : "donationTo")}<input value={recipient} maxLength={160} onChange={(e) => setRecipient(e.target.value)} /></label></div>
            : fresh ? <div className="gv-box">
              <div className="gv-boxh"><b>{t("newCustomer")}</b><button type="button" className="gv-link" onClick={() => { setFresh(null); setUse(null); }}>{t("change")}</button></div>
              <div className="gv-cols"><label>{t("name")}<input value={fresh.name} maxLength={120} autoFocus onChange={(e) => setFresh({ ...fresh, name: e.target.value })} /></label>
                <label>{t("phone")}<input type="tel" value={fresh.phone} maxLength={40} onChange={(e) => { setFresh({ ...fresh, phone: e.target.value }); setUse(null); }} /></label></div>
              {use && <p className="gv-use">{t("phoneTaken", { name: use.name })} <button type="button" className="gv-link" onClick={() => choose(use.id)}>{t("useThem", { name: use.name })}</button></p>}
            </div>
            : <div className="gv-box">
              <div className="gv-boxh"><b>{customer?.name ?? t("whichCustomer")}</b>
                {customer ? <button type="button" className="gv-link" onClick={() => choose("")}>{t("change")}</button>
                  : canAdd && <button type="button" className="gv-link" onClick={() => setFresh({ name: "", phone: "" })}>{t("newCustomer")}</button>}</div>
              {customer ? <small>{[customer.code, customer.phone].filter(Boolean).join(" · ")}</small>
                : <SearchSelect value="" aria-label={t("whichCustomer")} placeholder={t("searchCustomer")} onChange={(e) => choose(e.target.value)}>
                  <option value="" data-hint>{t("chooseCustomer")}</option>
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · ${c.phone}` : ""}</option>)}
                </SearchSelect>}
            </div>}
          {who === "CUSTOMER" && <div><small className="gv-lab">{t("whyLabel")}</small>
            <Choices value={why} label={t("whyLabel")} onPick={setWhy} options={whys.map((w) => ({ value: w, label: t(`why.${w}`), note: t(`note.${w}`) }))} /></div>}
          {why === "REWARD" && <label className="gv-field">{t("rewardFor")}<select value={invoiceNo} onChange={(e) => setInvoice(e.target.value)}>
            <option value="" data-hint>{t("chooseInvoice")}</option>
            {invoices.map((i) => <option key={i.no} value={i.no}>{i.no} · {i.date === today ? t("today") : `${i.date.slice(8)}/${i.date.slice(5, 7)}/${i.date.slice(0, 4)}`}{i.amount === null ? "" : ` · ${fmt(i.amount)} MMK`}</option>)}
          </select></label>}
          {canSend && <div className="gv-how">
            <div><small className="gv-lab">{t("how")}</small><Seg value={send ? "send" : "now"} label={t("how")} onPick={(v) => setSend(v === "send")} options={[{ value: "now", label: t("takeNow") }, { value: "send", label: t("byDriver") }]} /></div>
            {send && <label className="gv-field">{t("address")}<input value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} /></label>}
          </div>}
        </div>
      </section>
      <GoodsCard goods={g} title={t("whatGive")} head={<TakeFrom places={places} value={locationId} onPick={setLocation} />} foot={<OpenPack goods={g} />} />
    </div>
    <Panel goods={g} no={no} seeCost={seeCost} costLabel={t("costYou")} under={t("pays0")} later={send} busy={saving} off={!ready} onSave={submit} button={t(send ? "reserveSend" : "giveNow")}
      facts={[[t("stock"), !g.said ? t("chooseGoods") : t(send ? "staysReserved" : "leavesNow", { what: g.said })], ...(send ? [[t("delivery"), t("nextList")] as [string, string]] : [])]}
      tail={[[t("sales"), t("salesZero")], ...(fresh && fresh.name.trim() ? [[t("customer"), t("isSaved", { name: fresh.name.trim() })] as [string, string]] : [])]} />
  </div>;
}

/** Shown once a product here comes in packs: loose pieces run out before packs do. */
function OpenPack({ goods: g }: { goods: Goods }) {
  const t = useTranslations("giveOut");
  const first = g.rows.find((r) => g.shelves[r.itemId]?.packs.length);
  return first ? <span className="gv-hint">{t("noLoose")} <Link href={`/inventory/open-pack?item=${first.itemId}`}>{t("openPack")}</Link></span> : null;
}

export function TakeOutForm({ products, places, no, seeCost }: { products: PackProduct[]; places: Place[]; no: string; seeCost: boolean }) {
  const t = useTranslations("giveOut");
  const router = useRouter();
  const [saving, save] = useTransition();
  const [why, setWhy] = useState<OutWhy>("OFFICE");
  const [who, setWho] = useState("");
  const [note, setNote] = useState("");
  const [locationId, setLocation] = useState(places[0]?.id ?? "");
  // Broken goods leave whoever they were kept for.
  const g = useGoods(products, locationId, why, why !== "DAMAGED", false);
  const input = { why, who, note, locationId, lines: g.lines };
  const said = JSON.stringify(input);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new key for every change of what is saved
  const key = useMemo(() => crypto.randomUUID(), [said]);
  const submit = () => save(async () => {
    const r = await takeOut({ key, ...input }).catch((e) => ({ error: String(e?.message ?? e) }) as const);
    if ("error" in r) { notify("error", r.error); return; }
    notify("success", t("savedOut", { no: r.no }));
    g.clear(); setWho(""); setNote("");
    router.refresh();
  });
  return <div className="gv-two">
    <div className="gv-main">
      <section className="gv-card">
        <div className="gv-h"><h2>{t("whyOut")}</h2><TakeFrom places={places} value={locationId} onPick={setLocation} /></div>
        <div className="gv-body">
          <Choices value={why} label={t("whyOut")} onPick={setWhy} options={OUT_WHY.map((w) => ({ value: w, label: t(`why.${w}`), note: t(`out.${w}`) }))} />
          <div className="gv-cols"><label>{t(`ask.${why}`)}<input value={who} maxLength={160} onChange={(e) => setWho(e.target.value)} /></label>
            <label>{t("noteLabel")}<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label></div>
          <p className="gv-hint">{t("forCustomer")} <Link href="/inventory/give-free">{t("useGiveFree")}</Link>{" "}
            {t("countDiffers")} <Link href="/inventory/adjustments/new">{t("useCount")}</Link></p>
        </div>
      </section>
      <GoodsCard goods={g} title={t("whatOut")} foot={<OpenPack goods={g} />} />
    </div>
    <Panel goods={g} no={no} seeCost={seeCost} costLabel={t("costGoods")} later={false} busy={saving} off={!g.lines.length || !who.trim()} onSave={submit} button={t("takeOut")}
      facts={[[t("stock"), g.said ? t("leavesNow", { what: g.said }) : t("chooseGoods")]]} tail={[[t("sales"), t("notSale")]]} />
  </div>;
}

export function ReasonAccounts({ reasons, accounts }: { reasons: { id: string; code: string; accountId: string; used: string }[]; accounts: { id: string; code: string; name: string }[] }) {
  const t = useTranslations("giveOut");
  const router = useRouter();
  const [saving, save] = useTransition();
  const set = (id: string, accountId: string) => save(async () => {
    const r = await saveReasonAccount(id, accountId).catch((e) => ({ error: String(e?.message ?? e) }) as const);
    if ("error" in r) notify("error", r.error); else notify("success", t("setupSaved"));
    router.refresh();
  });
  return <section className="gv-card">
    <div className="gv-h"><h2>{t("setupTitle")}</h2></div>
    <div className="gv-body"><p className="gv-hint">{t("setupHint")}</p>
      {reasons.map((r) => <div key={r.id} className="gv-set">
        <span className="gv-name"><b>{t(`why.${r.code}`)}</b><small>{r.used}</small></span>
        <SearchSelect value={r.accountId} disabled={saving} aria-label={t("chargedTo", { why: t(`why.${r.code}`) })} onChange={(e) => set(r.id, e.target.value)}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
        </SearchSelect>
      </div>)}
    </div>
  </section>;
}
