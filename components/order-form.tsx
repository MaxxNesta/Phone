"use client";
import { DraftDelete } from "@/components/draft-delete";
import { WarehouseSelect } from "@/components/warehouse-select";

import { useActionState, useEffect, useMemo, useState } from "react";
import type { ActionResult, PickerItem } from "@/lib/actions";
import type { AwaitingLine } from "@/lib/queries";
import { linesOfItem, together, unitQty, withUnitQty } from "@/lib/unit-lines";
import { LineUnit, UnitSteppers, UnitToggle, AddPackInline, PerUnit, UnitSteps, startLine, priceInUnit } from "@/components/unit-toggle";
import { chainPrice, priceChain, type PriceLevel } from "@/lib/price-levels";
import { addItemPack } from "@/lib/actions";
import { ItemPicker } from "./item-picker";
import { AddItemsBar, type Pick } from "./add-items-bar";
import { availableAt, type ReservedRow } from "@/lib/available";
import { Package, Plus, Building2, CalendarClock, CalendarDays, StickyNote, User, Warehouse } from "lucide-react";
import { CurrencyRate, useFxSwitch, convertPrice, type FxOption } from "./currency-rate";
import { PartnerPicker } from "./partner-picker";
import { AwaitingOrders, AlreadyAwaited } from "./awaiting-orders";
import { LineRemove } from "./line-remove";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";
import { MoneyInput } from "./money-input";

type Item = PickerItem;
type Node = { id: string; code: string; segment: string; name: string; parent_id: string | null };
type Partner = {
  id: string; code: string; name: string; payment_terms_days: number;
  /** A supplier's own currency, which their order defaults to. */
  currency?: string | null;
  /** Which column of the price list this customer is quoted from.
   *  Absent on a supplier, who is not quoted at all. */
  price_level_id?: string | null;
};
type ItemPrice = { item_id: string; price_level_id: string; price: string };
type Location = { id: string; code: string; name: string; branch_id?: string | null };
type Line = {
  key: number; itemId: string; qty: string; unitPrice: string;
  /** "" is the item's own unit. A pack's uom id otherwise. */
  uomId?: string;
};

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

function addDays(iso: string, days: number) {
  const d = new Date(iso);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * A commitment, not a posting: no stock check, no cost column, nothing to
 * balance. Orders exist to be fulfilled later, so this is just "what, how
 * much, roughly what price" for the record.
 */
export function OrderForm({
  kind,
  action, saveDraft, draft,
  partners,
  itemPrices = [],
  priceLevels = [],
  items: initialItems,
  locations,
  today,
  categories,
  uoms,
  awaiting = [],
  stockByLocation = [], reserved = [],
  fx,
}: {
  /** Selling: stock and what is held of it, so the form shows what can still be promised. */
  stockByLocation?: { item_id: string; location_id: string; qty_on_hand: string }[];
  reserved?: ReservedRow[];
  /** Currencies and their latest rates: a purchase order can be placed in the supplier's. */
  fx?: { base: string; options: FxOption[] };
  kind: "sales" | "purchase";
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** Keeps the order without saving it as a real one. */
  saveDraft?: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** A draft being resumed: its row id, and the editor state it held. */
  draft?: { id: string; state: string } | null;
  partners: Partner[];
  /** The price list, and the levels it is organised by. Sales only — a
   *  purchase order suggests the last cost paid, not a list price. */
  itemPrices?: ItemPrice[];
  priceLevels?: PriceLevel[];
  items: Item[];
  locations: Location[];
  today: string;
  categories: Node[];
  uoms: { id: string; code: string; name: string }[];
  /** Open orders to this partner that nothing has happened to yet. */
  awaiting?: AwaitingLine[];
}) {
  const t = useTranslations("orderForm");
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never,
    null
  );
  useNotice(state);

  /** See the hidden field below. */
  const [attemptKey] = useState(() => crypto.randomUUID());

  // A resumed draft, as the editor last held it. Unparseable means a blank
  // form rather than a crash.
  const restored = useMemo(() => {
    if (!draft?.state) return null;
    try {
      const v = JSON.parse(draft.state);
      return v && typeof v === "object" ? v as Record<string, any> : null;
    } catch { return null; }
  }, [draft]);

  const [items, setItems] = useState<Item[]>(initialItems);
  const addItem = (i: Item) => setItems((xs) => [...xs, i]);

  const [lines, setLines] = useState<Line[]>(
    Array.isArray(restored?.lines) && restored!.lines.length > 0
      ? restored!.lines as Line[]
      : [],
  );
  // The line whose pack builder is open, and the packs added in this
  // session — the item list came from the server and will not know about
  // them until the page reloads, which must not be mid-order.
  const [addingPack, setAddingPack] = useState<number | null>(null);
  const [packPending, setPackPending] = useState(false);
  const [extraPacks, setExtraPacks] = useState<Record<string, { uomId: string; code: string; factor: number }[]>>({});
  const [partnerId, setPartnerId] = useState(restored?.partnerId ?? "");
  const [docDate, setDocDate] = useState(restored?.docDate ?? today);
  const base = fx?.base ?? "MMK";
  const [currency, setCurrency] = useState<string>(restored?.currency ?? base);
  const [rate, setRate] = useState<string>(restored?.rate ?? "");
  const fxSwitch = useFxSwitch(base, currency, rate, (c, r) => { setCurrency(c); setRate(r); },
    (f) => setLines((ls) => ls.map((l) => ({ ...l, unitPrice: convertPrice(l.unitPrice, f) }))));
  const [dueDate, setDueDate] = useState(restored?.dueDate ?? "");

  const isSales = kind === "sales";
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const free = useMemo(() => availableAt(stockByLocation, reserved, locationId), [stockByLocation, reserved, locationId]);
  const availHere = (itemId: string) => Math.max(0, free.get(itemId) ?? 0);

  /**
   * Saving a draft, and remembering which row it became, so pressing Save
   * twice updates one draft rather than leaving a trail of copies.
   */
  const [draftId, setDraftId] = useState(draft?.id ?? "");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [draftResult, draftFormAction, savingDraft] =
    useActionState<ActionResult | null, FormData>(
      (saveDraft ?? (async () => ({ ok: true } as ActionResult))) as never, null);
  useNotice(draftResult);

  useEffect(() => {
    if (!draftResult || !("ok" in draftResult)) return;
    if (draftResult.draftId) setDraftId(draftResult.draftId);
    setSavedAt(new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }));
  }, [draftResult]);

  const draftState = JSON.stringify({ lines, partnerId, docDate, dueDate, currency, rate });
  const byId = (id: string) => items.find((i) => i.id === id);

  // Everything already awaited from whoever is chosen. Held for the whole
  // form so the banner and the line flags cannot disagree: same rows, read
  // twice, once as a list of orders and once per item.
  const awaited = useMemo(
    () => (partnerId ? awaiting.filter((a) => a.partner_id === partnerId) : []),
    [awaiting, partnerId]
  );

  /** An item's packs, including any defined on this page since it loaded. */
  function packsFor(item: Item) {
    const fromServer = (item.packs ?? []).map((p) => ({
      uomId: p.uomId, code: p.code, factor: Number(p.factor),
    }));
    const added = (extraPacks[item.id] ?? []).filter(
      (a) => !fromServer.some((f) => f.uomId === a.uomId));
    return [...fromServer, ...added];
  }

  function setLine(key: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  /* Master data supplies the suggestion; the line stores what was agreed.
     Lifted from the sales voucher deliberately — an order and the invoice
     that follows it quoting different prices for the same customer is the
     kind of difference nobody can explain to a buyer. */
  const defaultLevelId = priceLevels[0]?.id ?? null;
  const activeLevelId =
    partners.find((x) => x.id === partnerId)?.price_level_id ?? defaultLevelId;
  const branchOf = (loc: string) => locations.find((l) => l.id === loc)?.branch_id ?? null;

  /** The list price of one unit at a level, at the branch the order goes out from: the customer's, unless another is given (0236, 0306). */
  function priceFor(itemId: string, uomId?: string | null, levelId: string | null = activeLevelId, loc: string = locationId): number {
    const item = byId(itemId);
    return chainPrice(itemPrices, item, priceLevels, priceChain(priceLevels, branchOf(loc), levelId), uomId,
      item && packsFor(item).find((p) => p.uomId === uomId)?.factor);
  }

  /** Another warehouse: when its branch prices differently, suggested prices follow, typed ones stay. */
  function changeLocation(id: string) {
    setLocationId(id);
    if (!isSales || branchOf(id) === branchOf(locationId)) return;
    setLines((ls) => ls.map((l) => {
      if (!l.itemId || (l.unitPrice && Number(l.unitPrice) !== priceFor(l.itemId, l.uomId))) return l;
      const p = priceFor(l.itemId, l.uomId, activeLevelId, id);
      return { ...l, unitPrice: p > 0 ? String(p) : l.unitPrice };
    }));
  }

  function pickItem(key: number, itemId: string) {
    const item = byId(itemId);
    // A sale is quoted from the price list at the customer's level; a
    // purchase suggests what the goods last cost.
    const st = startLine(item, !item ? 0 : isSales ? priceFor(itemId) : Number(item.next_cost) || 0, { buying: !isSales });
    setLine(key, {
      itemId, unitPrice: st.price > 0 ? String(st.price) : "",
      // A carton of the old item is not a carton of the new one; a purchase
      // starts in the product's buying unit.
      uomId: st.uomId ?? "",
    });
  }

  function pickPartner(id: string) {
    setPartnerId(id);
    const p = partners.find((x) => x.id === id);
    if (p && p.payment_terms_days > 0) setDueDate(addDays(docDate, p.payment_terms_days));
    // A supplier who bills in yuan is ordered from in yuan, at the rate on file.
    if (!isSales && fx && p) {
      const cur = p.currency || base;
      fxSwitch.change(cur, cur === base ? "" : String(fx.options.find((o) => o.code === cur)?.rate ?? ""));
    }

    // Re-quote lines already entered, since this customer's level may
    // differ from the one they were quoted at. A price somebody typed
    // over is theirs and is left alone.
    if (!isSales || !p) return;
    const level = p.price_level_id ?? defaultLevelId;
    setLines((ls) =>
      ls.map((l) => {
        if (!l.itemId) return l;
        const wasSuggested = Number(l.unitPrice) === priceFor(l.itemId, l.uomId) || !l.unitPrice;
        if (!wasSuggested) return l;
        const pr = priceFor(l.itemId, l.uomId, level);
        return { ...l, unitPrice: pr > 0 ? String(pr) : l.unitPrice };
      }),
    );
  }


  /** From the search or the catalogue: one more of a line already there, else
   *  the first empty line, else a new one — priced as picking it would. */
  function addPicks(picks: Pick[]) {
    setLines((ls) => {
      let next = [...ls];
      for (const p of picks) {
        const item = byId(p.itemId);
        const st0 = startLine(item, !item ? 0 : isSales ? priceFor(p.itemId) : Number(item.next_cost) || 0, { uomId: p.uomId, buying: !isSales });
        const st = isSales && st0.uomId ? { ...st0, price: priceFor(p.itemId, st0.uomId) } : st0;
        const at = next.find((l) => l.itemId === p.itemId && (l.uomId || null) === st.uomId);
        if (at) { next = next.map((l) => l === at ? { ...l, qty: String((Number(l.qty) || 0) + p.qty) } : l); continue; }
        const fill = { itemId: p.itemId, qty: String(p.qty), unitPrice: st.price > 0 ? String(st.price) : "", uomId: st.uomId ?? "" };
        const blank = next.find((l) => !l.itemId);
        next = blank ? next.map((l) => l === blank ? { ...l, ...fill } : l)
          : [...next, { key: Math.max(0, ...next.map((l) => l.key)) + 1, ...fill }];
      }
      return next;
    });
  }

  const plain = (l: Line) => !byId(l.itemId)?.tracks_serial;
  /** A product's units are typed side by side on its first line; each unit is still a line of its own. */
  const setUnits = (itemId: string, uomId: string, qty: string, done: boolean) => {
    const next = withUnitQty(lines, linesOfItem(lines, itemId, plain), uomId, qty, done);
    if (next) { setLines(next); return; }
    addPicks([{ itemId, qty: Number(qty), uomId: uomId || (isSales ? null : byId(itemId)?.base_uom_id ?? null) }]);
    setLines((ls) => together(ls, itemId, plain));
  };

  const removeLine = (key: number) =>
    setLines((ls) => ls.filter((l) => l.key !== key));

  const amount = (l: Line) => (Number(l.qty) || 0) * (Number(l.unitPrice) || 0);
  const total = lines.reduce((s, l) => s + amount(l), 0);

  const payload = JSON.stringify(
    lines
      .filter((l) => l.itemId && Number(l.qty) > 0)
      .map((l) => ({
        itemId: l.itemId, qty: Number(l.qty), unitPrice: Number(l.unitPrice) || 0,
        uomId: l.uomId || null,
      }))
  );

  return (
    <form action={formAction} className="form wide docsheet waved">
      {/* One submission, one posting. Generated when this form mounts, so a
          double-click or a resent request carries the same key and is handed
          the document the first one posted; a new form is a new key. */}
      <input type="hidden" name="idempotency_key" value={attemptKey} />

      {/* What the editor holds, for a draft to put back. */}
      {saveDraft && (
        <>
          <input type="hidden" name="draft_id" value={draftId} />
          <input type="hidden" name="draft_doc_type"
                 value={isSales ? "SALES_ORDER" : "PURCHASE_ORDER"} />
          <input type="hidden" name="draft_state" value={draftState} />
        </>
      )}
      {draftResult && "error" in draftResult && (
        <div className="alert">{draftResult.error}</div>
      )}

      {state && "error" in state && <div className="alert">{state.error}</div>}

      <input type="hidden" name="lines" value={payload} />

      <div className="card doc-info">
        <div className="card-head"><h2>{t("orderDetails")}</h2></div>
        <div className="card-body">
          <div className="doc-fields">
            <div className="field">
              <label htmlFor="partner_id">{isSales ? <User size={13} aria-hidden="true" /> : <Building2 size={13} aria-hidden="true" />}{isSales ? t("customer") : t("supplier")}</label>
              <PartnerPicker
                partners={partners as never}
                value={partnerId}
                onPick={pickPartner}
              />
            </div>

            <div className="field">
              <label htmlFor="location_id"><Warehouse size={13} aria-hidden="true" />{t("warehouse")}</label>
              <WarehouseSelect locations={locations} id="location_id" name="location_id" value={locationId} onChange={(e) => changeLocation(e.target.value)} required />
            </div>

            <div className="field">
              <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />{t("orderDate")}</label>
              <input id="doc_date" name="doc_date" type="date" value={docDate}
                onChange={(e) => setDocDate(e.target.value)} required />
            </div>

            <div className="field">
              <label htmlFor="due_date"><CalendarClock size={13} aria-hidden="true" />{t("neededBy")}</label>
              <input id="due_date" name="due_date" type="date" value={dueDate}
                onChange={(e) => setDueDate(e.target.value)} />
              <span className="hint">{t("optional")}</span>
            </div>
            {!isSales && fx && (
              <CurrencyRate options={fx.options} base={base} currency={currency} rate={rate}
                date={docDate} pricesIn={fxSwitch.pricesIn} onChange={fxSwitch.change} />
            )}
          </div>
          <div className="doc-info-foot">
          <details className="moredetails">
            <summary>{t("additional")} <span className="page-sub">{t("additionalSub")}</span></summary>
            <div className="row">
              <div className="field span-2">
                <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />{t("note")}</label>
                <input id="memo" name="memo" type="text" placeholder={t("notePh")} />
              </div>
            </div>
          </details>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2><Package size={18} aria-hidden="true" /> {t("items")}</h2>
          <button type="button" className="ghost tiny" onClick={() => document.getElementById("add-items-search")?.focus()}><Plus size={15} aria-hidden="true" /> {t("addItem")}</button>
        </div>
        <AwaitingOrders lines={awaited} sales={isSales} backTo={isSales ? "/sales/orders/new" : "/purchases/orders/new"} />
        <AddItemsBar items={items} categories={categories} onAdd={addPicks} units={isSales ? "line" : "buying"} available={isSales ? availHere : undefined}
          title={isSales ? t("addBarSales") : t("addBarPurchase")}
          sub={t("addBarSub")} />

        <div className="tablewrap">
          <table className="linetable vgrid">
            <thead>
              <tr>
                <th className="vc-no">{t("colNo")}</th>
                <th>{t("colItem")}</th><th className="r vc-qty">{t("colQty")}</th><th>{t("colUnit")}</th>
                <th className="r vc-price">{t("colExpectedPrice")}</th>
                <th className="r">{t("colAmount")}</th><th />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr><td colSpan={7} className="page-sub" style={{ padding: "18px 12px", textAlign: "center" }}>
                  {t("noItems")}
                </td></tr>
              )}
              {lines.map((l, i) => {
                const item = byId(l.itemId);
                const side = item && packsFor(item).length > 0 && addingPack !== l.key && plain(l) ? linesOfItem(lines, l.itemId, plain) : [];
                return (
                  <tr key={l.key}>
                    <td className="vc-no">{i + 1}</td>
                    <td className="vc-item">
                      <ItemPicker
                        mode={kind}
                        available={isSales ? availHere : undefined}
                        items={items}
                        categories={categories}
                        uoms={uoms}
                        value={l.itemId}
                        onPick={(id) => pickItem(l.key, id)}
                        onCreated={addItem}
                      />
                      {isSales && item?.is_stocked && (
                        <span className={`vavail${(Number(l.qty) || 0) * (packsFor(item).find((x) => x.uomId === l.uomId)?.factor ?? 1) > availHere(item.id) ? " short" : ""}`}>
                          {t("nAvailable", { n: fmt(availHere(item.id)) })}
                        </span>
                      )}
                      <AlreadyAwaited
                        lines={awaited.filter((a) => a.item_id === l.itemId)}
                        sales={isSales}
                        backTo={isSales ? "/sales/orders/new" : "/purchases/orders/new"}
                      />
                    </td>
                    {side.length > 0 ? <td colSpan={2} className="ust-cell">
                      {side[0] === l ? <><UnitSteppers base={{ code: item!.uom_code }} packs={packsFor(item!)} label={item!.name} qty={(u) => unitQty(side, u)}
                          onSet={(u, q, done) => setUnits(l.itemId, u, q, done)} />
                          <button type="button" className="ghost tiny ust-add" title={t("newUnit")} aria-label={t("newUnit")} onClick={() => setAddingPack(l.key)}><Plus size={13} aria-hidden="true" /></button></>
                        : <span className="ust-more">{l.qty} <LineUnit item={{ packs: packsFor(item!), uom_code: item!.uom_code }} uomId={l.uomId} /></span>}
                    </td> : <>
                    <td className="narrow qtycell">
                      <input type="number" min="0" step="any" value={l.qty}
                        onChange={(e) => setLine(l.key, { qty: e.target.value })}
                        aria-label={t("quantity")} />
                    </td>
                    {/* "10" is not an order until the unit beside it says
                        whether it means pieces or cartons. Shown even for an
                        item with no packs, because the buyer still needs to
                        know what they are promising. */}
                    <td className="narrow unitcell">
                      {!item ? (
                        <span className="code" style={{ color: "var(--muted)" }}>&mdash;</span>
                      ) : addingPack === l.key ? (
                        <AddPackInline
                          base={{ uomId: item.base_uom_id ?? "", code: item.uom_code }}
                          uoms={uoms}
                          taken={[
                            item.base_uom_id ?? "",
                            ...packsFor(item).map((x) => x.uomId),
                          ]}
                          pending={packPending}
                          onCancel={() => setAddingPack(null)}
                          onSave={async (uomId, factor) => {
                            setPackPending(true);
                            const r = await addItemPack(l.itemId, uomId, factor);
                            setPackPending(false);
                            if ("pack" in r) {
                              setExtraPacks((m) => ({
                                ...m,
                                [l.itemId]: [...(m[l.itemId] ?? []),
                                             { uomId: r.uomId, code: r.code, factor: r.factor }],
                              }));
                              setLine(l.key, { uomId: r.uomId, ...(l.unitPrice ? { unitPrice: String(
                                priceInUnit([...packsFor(item), { uomId: r.uomId, code: r.code, factor: r.factor }], l.uomId, r.uomId, Number(l.unitPrice) || 0)) } : {}) });
                              setAddingPack(null);
                            } else if ("error" in r) {
                              alert(r.error);
                            }
                          }}
                        />
                      ) : (
                        <UnitToggle
                          base={{ uomId: item.base_uom_id ?? "", code: item.uom_code }}
                          packs={packsFor(item)}
                          value={l.uomId ?? ""}
                          onChange={(id) => setLine(l.key, {
                            uomId: id ?? "",
                            // The list price of the new unit; a price typed over, or a cost, is scaled to it.
                            ...(isSales && (Number(l.unitPrice) === priceFor(l.itemId, l.uomId) || !l.unitPrice)
                              ? { unitPrice: String(priceFor(l.itemId, id) || "") }
                              : l.unitPrice ? { unitPrice: String(priceInUnit(packsFor(item), l.uomId, id, Number(l.unitPrice) || 0)) } : {}),
                          })}
                          onAddPack={() => setAddingPack(l.key)}
                          label={t("unitFor", { code: item.code })}
                          qty={Number(l.qty) || 0}
                        />
                      )}
                      {item && addingPack !== l.key && <UnitSteps packs={packsFor(item)} base={item.uom_code} />}
                    </td></>}
                    <td className="narrow pricecell">
                      <MoneyInput min="0" value={l.unitPrice}
                        onChange={(e) => setLine(l.key, { unitPrice: e.target.value })}
                        aria-label={t("colExpectedPrice")} />
                      <PerUnit item={item && { ...item, packs: packsFor(item) }} uomId={l.uomId} />
                    </td>
                    <td className="r">{fmt(amount(l))}</td>
                    <td className="tight">
                      <LineRemove onClick={() => removeLine(l.key)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="totalbar">
          <span style={{ color: "var(--muted)" }}>{t("expectedTotal")}</span>
          <span className="big">{fmt(total)} {isSales ? base : currency}</span>
        </div>
      </div>


      {/* The document's commands, at the foot and kept in view — the same
          place on every purchase document. */}
      <div className="actions form-commit">
        <button type="submit" disabled={pending || total === 0}>
          {pending ? t("saving") : isSales ? t("saveSalesOrder") : t("savePurchaseOrder")}
        </button>
        {saveDraft && (
          <button type="submit" formAction={draftFormAction} className="btn ghost"
                  formNoValidate disabled={savingDraft || pending}>
            {savingDraft ? t("saving") : draftId ? t("updateDraft") : t("saveAsDraft")}
          </button>
        )}
        {saveDraft && draftId && <DraftDelete draftId={draftId} />}
        {savedAt && <span className="page-sub" style={{ color: "var(--ok)" }}>{t("draftSavedAt", { time: savedAt })}</span>}
      </div>
    </form>
  );
}
