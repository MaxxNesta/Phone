"use client";

import { useActionState, useState, useTransition } from "react";
import Link from "next/link";
import { money, qty } from "@/lib/format";
import { createItemInline, type ActionResult } from "@/lib/actions";
import { PartnerPicker } from "./partner-picker";
import { useTranslations } from "next-intl";
import { useNotice } from "@/components/toast";

import { SearchSelect } from "@/components/search-select";
import { MoneyInput } from "./money-input";
type AgreementLine = {
  lineId: string; itemId: string; itemCode: string; itemName: string;
  pricingMethod: "PERCENTAGE" | "FIXED"; pricingValue: number;
  isActive: boolean; onHand: number;
};
type Agreement = {
  id: string; memo: string | null; partnerId: string; partnerCode: string;
  partnerName: string; lines: AgreementLine[];
};
type ConsignedStockRow = {
  item_id: string; item_code: string; item_name: string;
  location_code: string; location_name: string;
  consignor_code: string; consignor_name: string;
  pricing_method: "PERCENTAGE" | "FIXED"; pricing_value: string;
  on_hand: string;
};
type OwnedRow = { item_id: string; location_id: string; qty_on_hand: string };


export function ConsignmentHub({
  agreements, consignedStock, ownedStock, suppliers, items,
  categories, uoms, createAgreementAction, addLineAction, agreementsOnly = false,
}: {
  /** Inside the consignment space (2026-12-08): only the agreements, the space draws the rest. */
  agreementsOnly?: boolean;
  agreements: Agreement[];
  consignedStock: ConsignedStockRow[];
  ownedStock: OwnedRow[];
  suppliers: { id: string; code: string; name: string }[];
  items: { id: string; code: string; name: string }[];
  categories: { id: string; code: string; name: string; parent_id: string | null }[];
  uoms: { id: string; code: string; name: string }[];
  createAgreementAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  addLineAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
}) {
  const t = useTranslations("inventory");
  const c = useTranslations("common");
  const basis = (method: string, value: number | string) =>
    method === "PERCENTAGE" ? t("cons.basisPercent", { n: Number(value) }) : t("cons.basisFixed", { amount: money(value) });
  const [agState, agAction] = useActionState<ActionResult | null, FormData>(
    createAgreementAction as never, null);
  useNotice(agState);
  const [lineState, lineAction] = useActionState<ActionResult | null, FormData>(
    addLineAction as never, null);
  useNotice(lineState);
  const [newAgreementOpen, setNewAgreementOpen] = useState(false);
  const [newAgreementPartner, setNewAgreementPartner] = useState("");

  // Items created from here are appended locally so the select can show the
  // new product straight away, without a round trip that would lose the
  // half-filled agreement line around it.
  const [extraItems, setExtraItems] = useState<{ id: string; code: string; name: string }[]>([]);
  const [creatingItem, setCreatingItem] = useState(false);
  const [newItemId, setNewItemId] = useState("");
  const [itemName, setItemName] = useState("");
  const [itemGroupId, setItemGroupId] = useState("");
  const [itemUomId, setItemUomId] = useState("");
  const [itemError, setItemError] = useState<string | null>(null);
  const [savingItem, startSaveItem] = useTransition();

  const allItems = [...items, ...extraItems];

  function submitNewItem() {
    setItemError(null);
    startSaveItem(async () => {
      const res = await createItemInline({
        name: itemName, groupId: itemGroupId, uomId: itemUomId, isStocked: true,
      });
      if (!res.ok) { setItemError(res.error); return; }
      setExtraItems((xs) => [...xs, { id: res.item.id, code: res.item.code, name: res.item.name }]);
      setNewItemId(res.item.id);
      setCreatingItem(false);
      setItemName(""); setItemGroupId(""); setItemUomId("");
    });
  }
  const [addingLineTo, setAddingLineTo] = useState<string | null>(null);
  const [method, setMethod] = useState<"PERCENTAGE" | "FIXED">("PERCENTAGE");

  const ownedFor = (itemId: string) =>
    ownedStock.filter((r) => r.item_id === itemId).reduce((s, r) => s + Number(r.qty_on_hand), 0);

  // Ownership made visible, not folded into one on-hand number: the whole
  // point of separate pools is defeated if the screen that reports stock
  // hides which pool it came from.
  const byItem = new Map<string, ConsignedStockRow[]>();
  for (const r of consignedStock) {
    const list = byItem.get(r.item_id) ?? [];
    list.push(r);
    byItem.set(r.item_id, list);
  }

  return (
    <div data-density="odoo">
      {!agreementsOnly && <>
      <div className="erp-panel">
        <h1 style={{ fontSize: "var(--t-lg)", fontWeight: 600, margin: 0 }}>{t("cons.title")}</h1>
        <span style={{ marginLeft: "auto", display: "flex", gap: "0.5rem" }}>
          <Link href="/inventory/consignment/receive" className="erp-btn erp-btn-primary"
                style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
            {t("cons.receive")}
          </Link>
          <Link href="/sales/consignment" className="erp-btn"
                style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
            {t("cons.sale")}
          </Link>
        </span>
      </div>

      {/* ---- ownership: what is on the shelf, and whose it is ---- */}
      <div className="erp-sheet" style={{ margin: "1rem", borderRadius: "var(--erp-radius)" }}>
        <div style={{ padding: "0.6rem 0.9rem", borderBottom: "1px solid var(--erp-border)", fontWeight: 600 }}>
          {t("cons.onHandTitle")}
        </div>
        {consignedStock.length === 0 ? (
          <div style={{ padding: "1rem", color: "var(--erp-fg-muted)" }}>
            {t("cons.noneOnHand")}
          </div>
        ) : (
          <div className="erp-scroll">
            <table className="erp-table">
              <thead>
                <tr>
                  <th className="erp-th">{t("item")}</th>
                  <th className="erp-th erp-num">{t("onHand")}</th>
                  <th className="erp-th erp-num">{t("cons.owned")}</th>
                  <th className="erp-th erp-num">{t("cons.consigned")}</th>
                  <th className="erp-th">{t("cons.consignor")}</th>
                  <th className="erp-th">{c("warehouse")}</th>
                  <th className="erp-th">{t("cons.settlement")}</th>
                </tr>
              </thead>
              <tbody>
                {[...byItem.entries()].map(([itemId, rows]) =>
                  rows.map((r, i) => {
                    const owned = i === 0 ? ownedFor(itemId) : null;
                    const totalConsigned = rows.reduce((s, x) => s + Number(x.on_hand), 0);
                    return (
                      <tr key={r.item_id + r.consignor_code + r.location_code} className="erp-tr">
                        <td className="erp-td">
                          {i === 0 ? <><span className="erp-item-code">{r.item_code}</span>{r.item_name}</> : ""}
                        </td>
                        <td className="erp-td erp-num">
                          {i === 0 ? qty((owned ?? 0) + totalConsigned) : ""}
                        </td>
                        <td className="erp-td erp-num">{i === 0 ? qty(owned ?? 0) : ""}</td>
                        <td className="erp-td erp-num"><strong>{qty(Number(r.on_hand))}</strong></td>
                        <td className="erp-td">{r.consignor_name}</td>
                        <td className="erp-td" style={{ color: "var(--erp-fg-muted)" }}>{r.location_name}</td>
                        <td className="erp-td" style={{ color: "var(--erp-fg-muted)" }}>
                          {basis(r.pricing_method, r.pricing_value)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>}

      {/* ---- agreements ---- */}
      <div className="erp-sheet" style={{ margin: "1rem", borderRadius: "var(--erp-radius)" }}>
        <div style={{ padding: "0.6rem 0.9rem", borderBottom: "1px solid var(--erp-border)",
                      display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontWeight: 600 }}>{t("cons.agreements")}</span>
          <button type="button" className="erp-btn" onClick={() => setNewAgreementOpen((v) => !v)}>
            {newAgreementOpen ? c("cancel") : t("cons.newAgreement")}
          </button>
        </div>

        {newAgreementOpen && (
          <form action={agAction} style={{ padding: "0.75rem 0.9rem", borderBottom: "1px solid var(--erp-border)",
                                            display: "flex", gap: "0.6rem", alignItems: "flex-end", flexWrap: "wrap" }}>
            <div>
              <label style={{ display: "block", fontSize: "var(--erp-text-xs)", color: "var(--erp-fg-muted)" }}>
                {t("cons.consignorSupplier")}
              </label>
              <PartnerPicker
                partners={suppliers as never}
                value={newAgreementPartner}
                placeholder={t("cons.typeSupplier")}
                disabled={suppliers.length === 0}
                onPick={setNewAgreementPartner}
              />
              {suppliers.length === 0 && (
                <div style={{ fontSize: "var(--erp-text-xs)", color: "var(--warn)", marginTop: "0.25rem", maxWidth: 260 }}>
                  {t("cons.everySupplierHas")}{" "}
                  <Link href="/partners?role=supplier" style={{ color: "var(--link)" }}>{t("cons.masterSuppliers")}</Link>{" "}
                  {t("cons.toMakeAnother")}
                </div>
              )}
            </div>
            <div style={{ flex: 1, minWidth: 180 }}>
              <label style={{ display: "block", fontSize: "var(--erp-text-xs)", color: "var(--erp-fg-muted)" }}>
                {t("cons.memoOptional")}
              </label>
              <input name="memo" type="text" placeholder={t("cons.standardTerms")} style={{ width: "100%" }} />
            </div>
            <button type="submit" className="erp-btn erp-btn-primary">{t("cons.createAgreement")}</button>
          </form>
        )}

        {agreements.length === 0 ? (
          <div style={{ padding: "1rem", color: "var(--erp-fg-muted)" }}>
            {t("cons.noAgreements")}
          </div>
        ) : (
          agreements.map((ag) => (
            <div key={ag.id} style={{ borderBottom: "1px solid var(--erp-border)" }}>
              <div style={{ padding: "0.6rem 0.9rem", display: "flex", justifyContent: "space-between",
                            alignItems: "center", background: "var(--erp-surface-sunken)" }}>
                <span>
                  <strong>{ag.partnerName}</strong>
                  {ag.memo && <span style={{ color: "var(--erp-fg-muted)" }}> — {ag.memo}</span>}
                </span>
                <button type="button" className="erp-btn"
                        onClick={() => setAddingLineTo(addingLineTo === ag.id ? null : ag.id)}>
                  {addingLineTo === ag.id ? c("cancel") : t("cons.addItem")}
                </button>
              </div>

              {addingLineTo === ag.id && (
                <form action={lineAction} style={{ padding: "0.6rem 0.9rem", display: "flex",
                                                     gap: "0.6rem", alignItems: "flex-end", flexWrap: "wrap" }}>
                  <input type="hidden" name="agreement_id" value={ag.id} />
                  <div>
                    <label style={{ display: "block", fontSize: "var(--erp-text-xs)", color: "var(--erp-fg-muted)" }}>{t("item")}</label>
                    <select name="item_id" required value={newItemId}
                            onChange={(e) => setNewItemId(e.target.value)}>
                      <option value="" data-hint>{t("cons.choose")}</option>
                      {allItems.map((it) => <option key={it.id} value={it.id}>{it.code} · {it.name}</option>)}
                    </select>
                    <button type="button" className="erp-btn"
                            style={{ marginTop: "0.3rem", fontSize: "var(--erp-text-xs)" }}
                            onClick={() => { setCreatingItem((v) => !v); setItemError(null); }}>
                      {creatingItem ? t("cons.cancelNewItem") : t("cons.createNewItem")}
                    </button>
                  </div>
                  <div>
                    <label style={{ display: "block", fontSize: "var(--erp-text-xs)", color: "var(--erp-fg-muted)" }}>{t("cons.settlement")}</label>
                    <select name="pricing_method" value={method} onChange={(e) => setMethod(e.target.value as never)}>
                      <option value="PERCENTAGE">{t("cons.pct")}</option>
                      <option value="FIXED">{t("cons.fixed")}</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: "block", fontSize: "var(--erp-text-xs)", color: "var(--erp-fg-muted)" }}>
                      {method === "PERCENTAGE" ? t("cons.percent") : t("cons.amountUnit")}
                    </label>
                    <MoneyInput name="pricing_value" min="0"
                           max={method === "PERCENTAGE" ? 100 : undefined} required style={{ width: 110 }} />
                  </div>
                  <button type="submit" className="erp-btn erp-btn-primary">{t("cons.add")}</button>
                </form>
              )}

              {addingLineTo === ag.id && creatingItem && (
                <div style={{ padding: "0.6rem 0.9rem", margin: "0 0.9rem 0.6rem",
                              border: "1px solid var(--erp-border)", borderRadius: "var(--erp-radius)",
                              background: "var(--erp-surface-sunken)" }}>
                  <div style={{ fontSize: "var(--erp-text-xs)", color: "var(--erp-fg-muted)", marginBottom: "0.4rem" }}>
                    {t("cons.newItemNote")}
                  </div>
                  <div style={{ display: "flex", gap: "0.6rem", alignItems: "flex-end", flexWrap: "wrap" }}>
                    <div style={{ flex: 2, minWidth: 180 }}>
                      <label style={{ display: "block", fontSize: "var(--erp-text-xs)", color: "var(--erp-fg-muted)" }}>{c("name")}</label>
                      <input type="text" value={itemName} placeholder={t("cons.namePlaceholder")}
                             onChange={(e) => setItemName(e.target.value)} style={{ width: "100%" }} />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: "var(--erp-text-xs)", color: "var(--erp-fg-muted)" }}>{c("category")}</label>
                      <SearchSelect value={itemGroupId} onChange={(e) => setItemGroupId(e.target.value)}>
                        <option value="" data-hint>{t("cons.choose")}</option>
                        {categories.map((g) => <option key={g.id} value={g.id}>{g.code} · {g.name}</option>)}
                      </SearchSelect>
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: "var(--erp-text-xs)", color: "var(--erp-fg-muted)" }}>{c("unit")}</label>
                      <select value={itemUomId} onChange={(e) => setItemUomId(e.target.value)}>
                        <option value="" data-hint>{t("cons.choose")}</option>
                        {uoms.map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
                      </select>
                    </div>
                    <button type="button" className="erp-btn erp-btn-primary"
                            disabled={savingItem || !itemName.trim() || !itemGroupId || !itemUomId}
                            onClick={submitNewItem}>
                      {savingItem ? t("cons.creating") : t("cons.createItem")}
                    </button>
                  </div>
                  {categories.length === 0 && (
                    <div style={{ color: "var(--warn)", fontSize: "var(--erp-text-xs)", marginTop: "0.4rem" }}>
                      {t("cons.noCategories")}
                    </div>
                  )}
                  {itemError && <div style={{ color: "var(--bad)", fontSize: "var(--erp-text-sm)", marginTop: "0.4rem" }}>{itemError}</div>}
                </div>
              )}

              {ag.lines.length > 0 && (
                <table className="erp-table">
                  <tbody>
                    {ag.lines.map((l) => (
                      <tr key={l.lineId} className="erp-tr">
                        <td className="erp-td" style={{ paddingLeft: "1.5rem" }}>
                          <span className="erp-item-code">{l.itemCode}</span>{l.itemName}
                        </td>
                        <td className="erp-td" style={{ color: "var(--erp-fg-muted)" }}>
                          {basis(l.pricingMethod, l.pricingValue)}
                        </td>
                        <td className="erp-td erp-num">
                          {l.onHand > 0 ? t("cons.nOnHand", { n: qty(l.onHand) }) : t("cons.noneOnHandShort")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
