"use client";

import { useEffect, useRef, useState } from "react";
import { useActionState } from "react";
import { Pencil, TriangleAlert, ArrowRight } from "lucide-react";
import { money, qty } from "@/lib/format";
import type { ActionResult } from "@/lib/actions";
import { Portal } from "@/components/portal";
import { useNotice } from "@/components/toast";
import { MoneyInput } from "./money-input";
import { PerUnit, UnitSteps, UnitToggle } from "./unit-toggle";
import type { LineUnits } from "@/lib/item-packs";

export type CorrectableLine = {
  /**
   * The stored line this row edits. Sent back with the edit so the correction
   * changes that line rather than rebuilding one from the item and the price —
   * everything else the line carries (a discount, a free-goods reason, which
   * receipt line it bills) has to survive being corrected, and can only do so
   * if the correction knows which line it is looking at.
   */
  lineId: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  uomCode: string | null;
  ordered: number;
  /** Already received or delivered. The floor the quantity cannot go under. */
  fulfilled: number;
  unitPrice: number;
  /**
   * Quantity fixed, price open. Set on an invoice line that bills a receipt
   * or a delivery: those goods moved, and a correction is about what was
   * agreed for them, never about how many there were.
   */
  lockQty?: boolean;
  /** The unit the line is in, and the ones its item can be counted in. */
  units?: LineUnits;
  /** The goods moved in this unit: shown, not offered. */
  lockUnit?: boolean;
};

/** One document a correction would touch, as the confirmation shows it. */
type Affected = {
  id: string;
  docNo: string;
  docType: string;
  version: number;
  totalBefore: number;
  totalAfter: number;
  blocked: string | null;
};

type Plan = { order: Affected; affected: Affected[]; paid?: { kind: "in" | "out"; before: number; after: number } };
type PreviewState = { error: string } | { ok: true; plan: Plan; fingerprint: string };
/** The confirmation either posts, refuses, or hands back a changed plan. */
type ConfirmState =
  | ActionResult
  | { stale: true; plan: Plan; fingerprint: string };

const TYPE_WORD: Record<string, string> = {
  SALES_INVOICE: "Sales invoice",
  PURCHASE_INVOICE: "Purchase invoice",
  SALES_ORDER: "Sales order",
  PURCHASE_ORDER: "Purchase order",
};

/**
 * Correct the order, and let what was built on it follow.
 *
 * The tester's rule, given a screen: an order-based transaction is edited
 * through the order, never by opening the invoice underneath it and typing a
 * different number. So this is the only place the agreed price changes, and
 * the invoices that inherited it change with it.
 *
 * Deliberately three steps rather than one. Correcting an order that has
 * already been invoiced re-posts documents the customer has seen and moves
 * the money in the accounts, and nobody should discover that from the result.
 * So: say what it should have been, see exactly which documents that touches
 * and what each becomes, then confirm. The middle step is not decoration — it
 * is where a blocked invoice surfaces, before anything has moved rather than
 * as a failure afterwards.
 *
 * Quantities may only go up. What has arrived, arrived: an order cut below
 * what was received leaves goods on the shelf answering a line that no longer
 * holds them, so the floor is enforced here in the form and again in the
 * engine, which is the one that counts.
 */
export function CorrectOrder({
  preview, confirm, documentId, docNo, version, sales, lines, noun = "order", currency, blockers: known = [],
}: {
  /** The document's own currency, where it is not kyat: prices are in it. */
  currency?: string | null;
  preview: (prev: unknown, fd: FormData) => Promise<PreviewState>;
  confirm: (prev: unknown, fd: FormData) => Promise<ConfirmState>;
  documentId: string;
  docNo: string;
  version: number;
  sales: boolean;
  lines: CorrectableLine[];
  /** What stands in the way of voiding it, with the button that clears each: shown where one blocks the correction. */
  blockers?: { reason: string; fix?: { label: string; href: string } }[];
  /** What this document is called in the sentences below. */
  noun?: "order" | "invoice";
}) {
  const [previewState, previewAction, previewing] =
    useActionState<PreviewState | null, FormData>(preview as never, null);
  // Only a refusal pops: a preview saves nothing, and "Saved" here read as if it had.
  useNotice(previewState && "error" in previewState ? previewState : null);
  const [confirmState, confirmAction, confirming] =
    useActionState<ConfirmState | null, FormData>(confirm as never, null);
  useNotice(confirmState);

  /**
   * One correction per opening of this dialog. A resent confirmation — the
   * button pressed twice, the request retried — must not correct the order a
   * second time, chaining v3 onto v2 for no reason anybody asked for.
   */
  const [attemptKey] = useState(() => crypto.randomUUID());

  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [reason, setReason] = useState("");
  const [draft, setDraft] = useState(() =>
    lines.map((l) => ({ qty: String(l.ordered), unitPrice: String(l.unitPrice), uomId: l.units?.uomId ?? null, typed: false })));

  // A plan is only ever shown for the numbers it was made from. Typing in the
  // form after previewing sends it back to the edit step, so nobody confirms
  // a consequence calculated from figures they have since changed.
  useEffect(() => {
    if (previewState && "ok" in previewState) setStep("review");
  }, [previewState]);

  // And the confirmation can come back saying the world moved — somebody paid
  // one of these invoices, or shipped the rest of the order, between the
  // preview being drawn and the button being pressed. Nothing is posted in
  // that case; the revised plan is shown instead, and the reader decides
  // again knowing what it says now.
  useEffect(() => {
    if (confirmState && "stale" in confirmState) setStep("review");
  }, [confirmState]);

  if (lines.length === 0) return null;

  /** Pieces in one of a unit; the line's own unit as it was then, should its pack have changed size since. */
  const pieces = (l: CorrectableLine, uomId: string | null) =>
    uomId === (l.units?.uomId ?? null) ? l.units?.factor ?? 1 : l.units?.packs.find((p) => p.uomId === uomId)?.factor ?? 1;

  const payload = lines.map((l, i) => ({
    lineId: l.lineId,
    itemId: l.itemId,
    uomId: draft[i]?.uomId ?? null,
    qty: Number(draft[i]?.qty ?? l.ordered),
    unitPrice: Number(draft[i]?.unitPrice ?? l.unitPrice),
  }));

  const edited = payload.some((p, i) =>
    p.uomId !== (lines[i].units?.uomId ?? null)
    || Math.abs(p.qty - lines[i].ordered) > 0.0001
    || Math.abs(p.unitPrice - lines[i].unitPrice) > 0.0001);
  const belowFulfilled = payload.some((p, i) => p.qty * pieces(lines[i], p.uomId) + 0.0001 < lines[i].fulfilled * pieces(lines[i], lines[i].units?.uomId ?? null));
  const totalNow = lines.reduce((t, l) => t + l.ordered * l.unitPrice, 0);
  const totalAfter = payload.reduce((t, p) => t + p.qty * p.unitPrice, 0);

  const change = (i: number, field: "qty" | "unitPrice", value: string) => {
    setStep("edit");
    setDraft((d) => d.map((row, j) => (j === i ? { ...row, [field]: value, typed: row.typed || field === "unitPrice" } : row)));
  };
  // The same price a piece, in the new unit. From the agreed price while nobody has typed one, so going back gives it back exactly.
  const changeUnit = (i: number, uomId: string | null) => {
    setStep("edit");
    setDraft((d) => d.map((row, j) => {
      if (j !== i) return row;
      const l = lines[i], own = l.units?.uomId ?? null;
      const [price, from] = row.typed ? [Number(row.unitPrice) || 0, row.uomId] : [l.unitPrice, own];
      const next = uomId === from ? price : Math.round((price / pieces(l, from)) * pieces(l, uomId) * 100) / 100;
      return { ...row, uomId, unitPrice: String(next) };
    }));
  };

  const codeOf = (l: CorrectableLine, uomId: string | null) => (uomId ? l.units?.packs.find((x) => x.uomId === uomId)?.code : l.units?.base.code) ?? l.uomCode ?? "";
  /** Quantities and units that differ, said plainly: the plan below only has totals. */
  const counted = lines.flatMap((l, i) => {
    const p = payload[i], own = l.units?.uomId ?? null;
    if (p.uomId === own && Math.abs(p.qty - l.ordered) <= 0.0001) return [];
    return [{ key: l.lineId, name: `${l.itemCode} · ${l.itemName}`, was: `${qty(String(l.ordered))} ${codeOf(l, own)}`, now: `${qty(String(p.qty))} ${codeOf(l, p.uomId)}` }];
  });

  // The revised plan wins when the confirmation returned one: it is the newer
  // account of the same question.
  const stale = confirmState && "stale" in confirmState ? confirmState : null;
  const plan = stale
    ? stale.plan
    : previewState && "ok" in previewState ? previewState.plan : null;
  const fingerprint = stale
    ? stale.fingerprint
    : previewState && "ok" in previewState ? previewState.fingerprint : "";
  const blockers = plan
    ? [plan.order, ...plan.affected].filter((a) => a.blocked)
    : [];

  const close = () => { setOpen(false); setStep("edit"); };

  return (
    <>
      {/* .btn is the class that makes an <a> look like a button; on a real
          button it adds nothing, and carrying it here implied a difference
          from the one beside it that does not exist. */}
      {/* `btn ghost`, not `ghost`. The overflow menu restyles its children
          with `.erp-more-menu > * > .btn`, so a trigger without the class
          keeps its own border and renders as a box inside a box. */}
      <button type="button" className="btn ghost" onClick={() => setOpen(true)}>
        <Pencil size={14} aria-hidden="true" /> Correct {noun}
      </button>

      <Dialog open={open} onClose={close}>
        <div className="card-head">
          <h2>Correct {docNo}</h2>
          <span className="page-sub">
            {step === "edit"
              ? `What the ${noun} should have said. It keeps its number and becomes
                 v${version + 1}; v${version} stays readable.`
              : "What confirming would do. Nothing has changed yet."}
          </span>
        </div>

        {previewState && "error" in previewState && (
          <div className="alert">{previewState.error}</div>
        )}
        {confirmState && "error" in confirmState && (
          <div className="alert">{confirmState.error}</div>
        )}
        {stale && (
          <div className="alert">
            <TriangleAlert size={14} aria-hidden="true" />{" "}
            This changed while you were looking at it — nothing has been posted.
            What it would do now is below.
          </div>
        )}

        {step === "edit" ? (
          <>
            <div className="tablewrap">
              <table className="linetable cx-lines">
                <thead>
                  <tr>
                    <th>Item</th>
                    {noun === "order" && (
                      <th className="r">{sales ? "Delivered" : "Received"}</th>
                    )}
                    <th>Quantity</th>
                    <th className="r">Unit price{currency ? ` (${currency})` : ""}</th>
                    <th className="r">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => {
                    const q = Number(draft[i]?.qty ?? l.ordered);
                    const p = Number(draft[i]?.unitPrice ?? l.unitPrice);
                    const uomId = draft[i]?.uomId ?? null, own = l.units?.uomId ?? null;
                    const least = (l.fulfilled * pieces(l, own)) / pieces(l, uomId);
                    const low = q + 0.0001 < least;
                    return (
                      <tr key={l.itemId + i}>
                        <td className="wrap">
                          <span className="code">{l.itemCode}</span> · {l.itemName}
                          {l.units && !l.lockUnit && <UnitSteps packs={l.units.packs} base={l.units.base.code} />}
                        </td>
                        {noun === "order" && (
                          <td className="r cx-moved" data-label={sales ? "Delivered" : "Received"}>
                            {l.fulfilled > 0 ? <>{qty(String(l.fulfilled))} <span className="line-unit">{codeOf(l, own)}</span></> : "—"}
                          </td>
                        )}
                        <td className="cx-qty">
                          <span className="rtn-qty">
                          <input
                            type="number" min={least || 0} step="any"
                            value={draft[i]?.qty ?? ""}
                            aria-label={`Quantity of ${l.itemCode}`}
                            aria-invalid={low || undefined}
                            readOnly={l.lockQty}
                            title={l.lockQty
                              ? "The goods this bills already moved — only the price is corrected here"
                              : undefined}
                            style={l.lockQty
                              ? { background: "var(--line-soft)", cursor: "not-allowed" }
                              : undefined}
                            onChange={(e) => change(i, "qty", e.target.value)}
                          />
                          {l.units?.packs.length && !l.lockUnit
                            ? <UnitToggle dropdown base={l.units.base} packs={l.units.packs.map((x) => ({ ...x, factor: pieces(l, x.uomId) }))}
                                value={uomId} label={`Unit of ${l.itemCode}`} onChange={(id) => changeUnit(i, id)} />
                            : codeOf(l, own) && <span className="line-unit">{codeOf(l, own)}</span>}
                          </span>
                        </td>
                        <td className="narrow">
                          <MoneyInput min="0"
                            value={draft[i]?.unitPrice ?? ""}
                            aria-label={`Unit price of ${l.itemCode}`}
                            onChange={(e) => change(i, "unitPrice", e.target.value)}
                          />
                          {l.units && <PerUnit item={{ packs: l.units.packs, uom_code: l.units.base.code }} uomId={uomId} />}
                        </td>
                        <td className="r">{money(q * p)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {lines.some((l) => l.lockQty) && (
              <p className="page-sub" style={{ margin: "0.6rem 1rem 0" }}>
                {sales ? (
                  <>The quantity and unit stay: these goods have already gone out. Sold more?{" "}
                    <a href="/sales/new">Make another invoice</a>. Some came back, or fewer were taken?{" "}
                    <a href={`/sales/returns/new?source=${documentId}`}>Make a sales return</a>.</>
                ) : (
                  <>The quantity and unit stay: these goods have already come in. More arrived?{" "}
                    <a href="/purchases/new">Enter another bill</a>. Fewer?{" "}
                    <a href={`/purchases/returns/new?source=${documentId}`}>Make a supplier return</a>.</>
                )}
              </p>
            )}

            {belowFulfilled && (
              <div className="alert">
                <TriangleAlert size={14} aria-hidden="true" />{" "}
                A quantity is below what has already {sales ? "gone out" : "arrived"}.
                Those goods have moved and are in the books; correcting the order
                below them would leave them answering nothing. Return them first,
                or correct to at least that much.
              </div>
            )}

            <div className="card-body">
              <div className="field">
                <label htmlFor="correct_reason">Why</label>
                <input
                  id="correct_reason" type="text" required value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={sales
                    ? "e.g. agreed price with the customer was 1,200"
                    : "e.g. supplier confirmed 1,300 a box, not 1,000"}
                />
                <span className="hint">
                  Kept on both versions, with who made the correction and when.
                </span>
              </div>
            </div>

            <form action={previewAction} className="actions">
              <input type="hidden" name="document_id" value={documentId} />
              <input type="hidden" name="lines" value={JSON.stringify(payload)} />
              <button type="submit" disabled={previewing || !edited || belowFulfilled || !reason.trim()}>
                {previewing ? "Checking…" : "Preview the change"}
              </button>
              <button type="button" className="ghost" onClick={close}>Cancel</button>
              {!edited
                ? <span className="hint">Nothing has been changed yet.</span>
                : !reason.trim() && <span className="hint">Write why above first, then preview.</span>}
            </form>
          </>
        ) : (
          <>
            <div className="tablewrap">
              <table className="linetable">
                <thead>
                  <tr>
                    <th>Document</th>
                    <th className="r">Now</th>
                    <th />
                    <th className="r">Becomes</th>
                    <th>Version</th>
                  </tr>
                </thead>
                <tbody>
                  {plan && [plan.order, ...plan.affected].map((a) => (
                    <tr key={a.id} className={a.blocked ? "cx-blocked" : undefined}>
                      <td className="wrap">
                        <strong>{a.docNo}</strong>
                        <span className="page-sub"> {TYPE_WORD[a.docType] ?? a.docType}</span>
                        {a.blocked && <div className="cx-why">{a.blocked}</div>}
                        {known.filter((k) => k.fix && a.blocked?.includes(k.reason)).map((k) => (
                          <a key={k.fix!.href} className="btn tiny" href={k.fix!.href}>{k.fix!.label}</a>
                        ))}
                      </td>
                      <td className="r">{money(a.totalBefore)}</td>
                      <td className="cx-arrow">
                        <ArrowRight size={13} aria-hidden="true" />
                      </td>
                      <td className="r">
                        <strong>{money(a.totalAfter)}</strong>
                      </td>
                      <td>v{a.version} → v{a.version + 1}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card-body">
              {counted.map((x) => (
                <p key={x.key} style={{ margin: "0 0 0.4rem" }}>
                  {x.name}: <strong>{x.was}</strong> <ArrowRight size={12} aria-hidden="true" /> <strong>{x.now}</strong>
                </p>
              ))}
              {plan?.paid && !blockers.length && (
                <p style={{ marginTop: 0 }}>
                  {plan.paid.kind === "in" ? "Paid when it was saved" : "Paid to the supplier when it was saved"}:{" "}
                  <strong>{money(plan.paid.before)}</strong> <ArrowRight size={12} aria-hidden="true" />{" "}
                  <strong>{money(plan.paid.after)}</strong>, same account.{" "}
                  {plan.paid.after < plan.paid.before
                    ? plan.paid.kind === "in"
                      ? `Hand ${money(plan.paid.before - plan.paid.after)} back to the customer.`
                      : `The supplier owes ${money(plan.paid.before - plan.paid.after)} back.`
                    : plan.order.totalAfter > plan.paid.after
                      ? plan.paid.kind === "in"
                        ? `${money(plan.order.totalAfter - plan.paid.after)} more is owed: take a receipt for it after.`
                        : `${money(plan.order.totalAfter - plan.paid.after)} more to pay: make a payment for it after.`
                      : null}
                </p>
              )}
              {blockers.length > 0 ? (
                <div className="alert">
                  <TriangleAlert size={14} aria-hidden="true" />{" "}
                  {blockers.length === 1
                    ? `${blockers[0].docNo} cannot be corrected, so none of this can be applied.`
                    : `${blockers.length} of these cannot be corrected, so none of this
                       can be applied.`}{" "}
                  A correction is all of it or none of it — half of it applied would
                  leave the order saying one price and the bill another.
                </div>
              ) : (
                <p className="page-sub" style={{ margin: 0 }}>
                  {plan && plan.affected.length === 0
                    ? noun === "invoice"
                      ? "Only this invoice changes. What it bills, and the goods behind it, stay as they are."
                      : "Nothing has been billed against this order yet, so only the order changes."
                    : `Each document keeps its number and gains a version. The quantities
                       and costs of goods already ${sales ? "delivered" : "received"} do not
                       move — only what was agreed for them.`}
                </p>
              )}
              <p className="page-sub" style={{ marginBottom: 0 }}>
                Reason: <strong>{reason || "—"}</strong>
              </p>
            </div>

            <form action={confirmAction} className="actions">
              <input type="hidden" name="document_id" value={documentId} />
              <input type="hidden" name="idempotency_key" value={attemptKey} />
              <input type="hidden" name="lines" value={JSON.stringify(payload)} />
              <input type="hidden" name="reason" value={reason} />
              {/* What was shown, sent back so the server can tell whether it
                  is still true before acting on it. */}
              <input type="hidden" name="fingerprint" value={fingerprint} />
              <button type="submit" disabled={confirming || blockers.length > 0 || !reason.trim()}>
                {confirming
                  ? "Correcting…"
                  : `Confirm — ${money(totalNow)} becomes ${money(totalAfter)}`}
              </button>
              <button type="button" className="ghost" onClick={() => setStep("edit")}>
                Back
              </button>
            </form>
          </>
        )}
      </Dialog>
    </>
  );
}

export function Dialog({
  open, onClose, children,
}: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  // Portalled for the same reason as the closure drawer: the trigger can sit
  // inside the overflow menu, and the menu unmounting must not take this with
  // it.
  return (
    <Portal>
      <dialog
        // Mounted already open (the void questions): the portal attaches a
        // tick after the effect above ran, so open it as it arrives.
        ref={(d) => { ref.current = d; if (d && open && !d.open) d.showModal(); }}
        className="confirm confirm-wide"
        onCancel={(e) => { e.preventDefault(); onClose(); }}
        onClick={(e) => { if (e.target === ref.current) onClose(); }}
      >
        <div className="confirm-panel linkpanel">{children}</div>
      </dialog>
    </Portal>
  );
}
