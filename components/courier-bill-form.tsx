"use client";

import { Fragment, useActionState, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { CalendarDays, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Eye, FileText, Hash, Layers, Package, Smartphone, StickyNote, Wallet, X } from "lucide-react";
import type { PreviewShare } from "@/lib/courier-payables";
import { packSplit, type Carried } from "@/lib/pack-split";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";
import { PerUnitField, SpreadField, SPREAD, perUnit, perUnitTotal, postedSpread, type Spread } from "./spread-field";
import { MoneyInput } from "./money-input";

type Opt = { id: string; label: string };
type Receipt = { id: string; no: string; date: string; supplier: string | null; warehouse: string | null; units: number; landed: number;
  /** By product with its packs; null where nothing on it has packs. */
  goods?: Carried[] | null };

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

export function CourierBillForm({ action, preview, couriers, receipts, types, carriageAccount, payableAccount, clearingAccount, initialPartnerId, initialReceiptId, today, paidFrom = [] }: {
  action: (prev: { error?: string } | null, fd: FormData) => Promise<{ error?: string } | null>;
  /** Works out every phone's share without posting anything. */
  preview: (fd: FormData) => Promise<{ error?: string; shares?: PreviewShare[] }>;
  couriers: Opt[]; receipts: Receipt[]; types: (Opt & { code: string; method: string })[];
  carriageAccount: string | null; payableAccount: string | null;
  /** Where any cost but carriage waits when paid now: Landed Cost Clearing. */
  clearingAccount?: string | null;
  initialPartnerId?: string; initialReceiptId?: string; today: string;
  /** Cash and bank accounts, for a bill paid when it is recorded. */
  paidFrom?: Opt[];
}) {
  const t = useTranslations("courierBillForm");
  const [state, formAction, pending] = useActionState(action, null);
  useNotice(state);
  const formRef = useRef<HTMLFormElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [previewing, startPreview] = useTransition();
  const [shown, setShown] = useState<{ shares: PreviewShare[]; date: string; reference: string; note: string } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const openPreview = () => {
    const form = formRef.current;
    if (!form || !form.reportValidity()) return;
    const fd = new FormData(form);
    setPreviewError(null);
    startPreview(async () => {
      const r = await preview(fd);
      if (r.error) { setPreviewError(r.error); return; }
      setShown({ shares: r.shares ?? [], date: String(fd.get("doc_date") ?? ""),
                 reference: String(fd.get("reference") ?? ""), note: String(fd.get("memo") ?? "") });
      dialogRef.current?.showModal();
    });
  };
  const [chosen, setChosen] = useState<string[]>(initialReceiptId ? [initialReceiptId] : []);
  const [method, setMethod] = useState<Spread>("EQUAL");
  // "" = owed to the courier, paid later; otherwise the account it is paid from now.
  const [payment, setPayment] = useState("");
  const paidNow = payment !== "";
  const paidLabel = paidFrom.find((a) => a.id === payment)?.label;
  const goods: Carried[] = receipts.filter((r) => chosen.includes(r.id))
    .flatMap((r) => r.goods ?? [{ itemId: r.id, qty: r.units, packs: [] }]);
  const [unit, setUnit] = useState<string | null>(null);
  const per = perUnit(goods, unit);
  const packed = goods.some((g) => g.packs.length > 0);
  const each1 = packed ? per.code ?? t("piece") : null;
  const phones = receipts.filter((r) => chosen.includes(r.id)).reduce((s, r) => s + r.units, 0);
  const defaultType = types.find((t) => t.code === "CARRIAGE") ?? types[0];
  // One bill may carry several costs (carriage and insurance, 2026-12-14): each
  // type picked keeps its own amount, and all of them spread together.
  const [picked, setPicked] = useState<string[]>(defaultType ? [defaultType.id] : []);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? (p.length > 1 ? p.filter((x) => x !== id) : p) : types.filter((x) => x.id === id || p.includes(x.id)).map((x) => x.id)));
  const lines = types.filter((x) => picked.includes(x.id)).map((x) => {
    const v = Number(amounts[x.id]) || 0;
    return { ...x, entered: amounts[x.id] ?? "", value: v, total: method === "PER" ? perUnitTotal(goods, per.uomId, v) : v, carriage: x.code === "CARRIAGE" };
  });
  const value = lines.reduce((t, l) => t + l.value, 0);
  const total = lines.reduce((t, l) => t + l.total, 0);
  const each = phones > 0 && value > 0 ? (method === "PER" ? value : value / phones) : 0;
  const type = lines.length === 1 ? lines[0] : undefined;
  const carriage = lines.length === 1 && lines[0].carriage;
  const costName = type ? type.label.toLowerCase() : lines.map((l) => l.label.toLowerCase()).join(" + ");
  // What the debit side is called: carriage reads as the shop's books do,
  // anything else waits in clearing when paid now, or goes straight on when owed.
  const viaOf = (c: boolean) => (c ? (carriageAccount ?? "Carriage Inward") : (clearingAccount ?? "Landed Cost Clearing"));
  const credit = paidNow ? t("paidNowSuffix", { label: String(paidLabel) }) : t("owedSuffix", { label: payableAccount ?? "Payable (Other)" });

  return (
    <form ref={formRef} action={formAction} className="form wide docsheet">
      {(previewError || state?.error) && <div className="alert">{previewError ?? state?.error}</div>}
      {lines.filter((l) => l.total > 0).map((l) => (
        <span key={l.id} hidden><input type="hidden" name="charge_type_id" value={l.id} /><input type="hidden" name="charge_amount" value={String(method === "PER" && per.uomId ? l.value : l.total)} /></span>
      ))}
      <div className="card doc-info">
        {/* With more than carriage in use, the first question is what the cost is. */}
        {types.length > 1 && (
          <div className="receive-row cost-type-row">
            <span className="receive-q" id="cost-type-q">{t("whatCost")} <span className="page-sub">{t("pickMore")}</span></span>
            <div className="segmented" role="group" aria-labelledby="cost-type-q">
              {types.map((t) => (
                <button key={t.id} type="button" aria-pressed={picked.includes(t.id)}
                  className={`seg${picked.includes(t.id) ? " on" : ""}`} onClick={() => toggle(t.id)}>{t.label}</button>
              ))}
            </div>
          </div>
        )}
        {/* A heading first, as on the adjustment and return forms, so the fields do not sit on the edge. */}
        <div className="card-head"><h2>{carriage ? t("courierBill") : t("theBill")}</h2></div>
        <div className="card-body">
          <div className="doc-fields">
            <div className="field">
              <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />{t("billDate")}</label>
              <input id="doc_date" name="doc_date" type="date" defaultValue={today} max={today} required />
            </div>
            {lines.map((l) => (
              <div className="field" key={l.id}>
                <label htmlFor={`amount-${l.id}`}><Hash size={13} aria-hidden="true" />{lines.length > 1 || types.length > 1 ? `${l.label} · ` : ""}{method !== "PER" ? t("totalCharge") : each1 ? t("perUnit", { unit: each1 }) : t("perItem")}</label>
                <MoneyInput id={`amount-${l.id}`} min="0" value={l.entered}
                  onChange={(e) => setAmounts((a) => ({ ...a, [l.id]: e.target.value }))} placeholder={method === "PER" ? t("egPer") : t("egTotal")} required />
              </div>
            ))}
            <input type="hidden" name="amount" value={total > 0 ? String(total) : ""} />
            <div className="field">
              <label htmlFor="payment"><Wallet size={13} aria-hidden="true" />{t("payment")}</label>
              <select id="payment" value={payment} onChange={(e) => setPayment(e.target.value)}>
                <option value="">{lines.some((l) => l.carriage) ? t("payLaterCourier") : t("payLaterOwed")}</option>
                {paidFrom.map((a) => <option key={a.id} value={a.id}>{t("paidNow", { label: a.label })}</option>)}
              </select>
              <input type="hidden" name="paid_from" value={payment} />
            </div>
            <SpreadField id="method" value={method} onChange={setMethod} />
            {method === "PER" && <PerUnitField id="per_unit" goods={goods} value={per.uomId} onChange={setUnit} />}
            <input type="hidden" name="per_uom" value={method === "PER" ? per.uomId : ""} />
            <input type="hidden" name="method" value={postedSpread(method)} />
          </div>
          <div className="doc-info-foot">
            <details className="moredetails">
              <summary>{t("additional")} <span className="page-sub">{t("refNote")}</span></summary>
              <div className="row">
                <div className="field">
                  <label htmlFor="reference"><Hash size={13} aria-hidden="true" />{t("reference")}</label>
                  <input id="reference" name="reference" type="text" placeholder={t("refPlaceholder")} />
                </div>
                <div className="field span-2">
                  <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />{t("note")}</label>
                  <input id="memo" name="memo" type="text" placeholder={t("notePlaceholder")} />
                </div>
              </div>
            </details>
          </div>
        </div>
      </div>

      <section className="card">
        <div className="card-head"><h2><Package size={15} aria-hidden="true" style={{ verticalAlign: "-2px" }} /> {carriage ? t("whichGoodsCarried") : t("whichGoodsFor", { cost: costName || t("cost") })}</h2>
          <span className="page-sub">{chosen.length ? t("unitsChosen", { n: phones }) : t("chooseReceipts")}</span></div>
        <div className="tablewrap" style={{ maxHeight: 340, overflow: "auto" }}>
          <table>
            <thead><tr><th className="tight" /><th>{t("colReceipt")}</th><th>{t("colDate")}</th><th>{t("colSupplier")}</th><th>{t("colWarehouse")}</th><th className="r">{t("colPhones")}</th><th>{t("colLanded")}</th></tr></thead>
            <tbody>
              {receipts.map((r) => (
                <tr key={r.id}>
                  <td className="tight"><input type="checkbox" name="receipt_id" value={r.id} checked={chosen.includes(r.id)} aria-label={t("spreadOnto", { no: r.no })}
                    onChange={(e) => setChosen((c) => e.target.checked ? [...c, r.id] : c.filter((x) => x !== r.id))} /></td>
                  <td className="code"><Link href={`/documents/${r.id}`} target="_blank" style={{ color: "var(--link)" }}>{r.no}</Link></td>
                  <td>{r.date}</td>
                  <td>{r.supplier ?? "—"}</td>
                  <td>{r.warehouse ?? "—"}</td>
                  <td className="r">{r.units.toLocaleString("en-US")}</td>
                  <td>{r.landed > 0 ? t("alreadyN", { n: String(r.landed) }) : "—"}</td>
                </tr>
              ))}
              {receipts.length === 0 && <tr><td colSpan={7} className="empty">{t("noReceipts")}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {/* What posting writes, said before it is written. */}
      {total > 0 && (
        <section className="card">
          <div className="card-head"><h2>{t("whatPosts")}</h2>
            {(method === "EQUAL" || method === "PER") && each > 0 && <span className="page-sub">{method === "PER" && each1 ? t("onEachUnit", { amount: fmt(each), unit: each1 }) : t("onEach", { amount: fmt(each) })}{method === "PER" ? (each1 ? t("perCalcUnit", { n: String(per.count), unit: each1, total: fmt(total) }) : t("perCalc", { n: String(phones), total: fmt(total) })) : ""}</span>}</div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>{t("colEntry")}</th><th>{t("colAccount")}</th><th className="r">{t("colDebit")}</th><th className="r">{t("colCredit")}</th></tr></thead>
              <tbody>
                {lines.filter((l) => l.total > 0).map((l) => l.carriage || paidNow ? (
                  <Fragment key={l.id}>
                    <tr><td>{l.label}</td><td>{viaOf(l.carriage)}</td><td className="r">{fmt(l.total)}</td><td /></tr>
                    <tr><td /><td>{credit}</td><td /><td className="r">{fmt(l.total)}</td></tr>
                    <tr><td>{t("spreadOntoGoods")}</td><td>{phones ? t("inventoryUnits", { n: phones }) : t("inventoryChosen")}</td><td className="r">{fmt(l.total)}</td><td /></tr>
                    <tr><td /><td>{viaOf(l.carriage)}</td><td /><td className="r">{fmt(l.total)}</td></tr>
                  </Fragment>
                ) : (
                  <Fragment key={l.id}>
                    <tr><td>{t("ontoGoods", { label: l.label })}</td><td>{phones ? t("inventoryUnits", { n: phones }) : t("inventoryChosen")}</td><td className="r">{fmt(l.total)}</td><td /></tr>
                    <tr><td /><td>{credit}</td><td /><td className="r">{fmt(l.total)}</td></tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <div className="actions form-commit">
        {/* Nothing posts from here: Preview shows every phone's share first,
            and Record and spread lives in that sheet. */}
        <button type="button" onClick={openPreview} disabled={previewing || pending || chosen.length === 0 || !(total > 0)}>
          <Eye size={15} aria-hidden="true" /> {previewing ? t("working") : t("preview")}
        </button>
        <span className="page-sub">{t("cosNote")}</span>
      </div>

      <dialog ref={dialogRef} className="cbp" aria-labelledby="cbp-title" onClose={() => setShown(null)}>
        {shown && (
          <CarriagePreview
            shares={shown.shares} title={carriage ? t("previewCarriage") : t("previewOf", { cost: costName || t("cost") })}
            costLabel={carriage ? t("carriage") : (type?.label ?? t("costLabel"))}
            details={[
              { icon: CalendarDays, label: t("billDate"), value: shown.date ? new Date(shown.date).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }) : "—" },
              { icon: Hash, label: t("amount"), value: lines.length > 1 ? `${lines.map((l) => `${l.label} ${fmt(l.total)}`).join(" + ")} = ${fmt(total)} MMK` : `${fmt(total)} MMK` },
              { icon: Wallet, label: t("payment"), value: paidNow ? t("paidNow", { label: String(paidLabel) }) : t("payLater") },
              { icon: Layers, label: t("spread"), value: method === "PER" && each1 ? t("fixedPer", { unit: each1 }) : SPREAD[method].label },
              { icon: FileText, label: t("reference"), value: shown.reference || "—" },
            ]}
            note={shown.note}
            posting={pending}
            onBack={() => dialogRef.current?.close()}
            onRecord={() => { dialogRef.current?.close(); formRef.current?.requestSubmit(); }}
          />
        )}
      </dialog>
    </form>
  );
}

/**
 * The sheet Preview opens: the bill as entered, read-only, and below it every
 * phone it lands on, grouped by goods receipt. Built from the same
 * calculation the posting runs, so what it shows is what Record and spread
 * writes — not an estimate of it.
 *
 * Once posted, the same sheet shows what was applied (`applied`): a charge
 * entered on the receipt or bill and one recorded later read alike.
 */
export function CarriagePreview({ shares, title, costLabel, details, note, posting = false, onBack, onRecord, applied }: {
  shares: PreviewShare[]; title: string; costLabel: string;
  details: { icon: typeof Hash; label: string; value: string }[]; note: string;
  posting?: boolean; onBack: () => void; onRecord?: () => void;
  /** Posted: the landed cost it was posted as. */
  applied?: { docNo: string };
}) {
  const t = useTranslations("courierBillForm");
  const groups = [...shares.reduce((m, s) => m.set(s.receiptNo, [...(m.get(s.receiptNo) ?? []), s]), new Map<string, PreviewShare[]>())];
  const [open, setOpen] = useState<Set<string>>(() => new Set(groups.slice(0, 1).map(([no]) => no)));
  const allOpen = open.size === groups.length;
  const [tab, setTab] = useState<"items" | "voucher">("items");
  const total = shares.reduce((s, x) => s + x.amount, 0);
  /** "+10,000" when every unit gets the same, otherwise the range. */
  const each = (list: PreviewShare[]) => {
    const per = list.map((x) => x.amount / (x.qty || 1));
    const lo = Math.min(...per), hi = Math.max(...per);
    return fmt(lo) === fmt(hi) ? `+${fmt(lo)}` : `+${fmt(lo)} – ${fmt(hi)}`;
  };
  const units = (list: PreviewShare[]) => list.reduce((s, x) => s + (x.qty || 1), 0);
  // Goods counted in boxes are said in boxes, with the pieces under them; a phone is its IMEI.
  const boxed = shares.some((x) => x.packs?.length);
  // Only goods with a number of their own are named by it; the rest are receipt lines.
  const numbered = shares.some((x) => !/^Line \d+$/.test(x.serial));

  return (
    <div className="cbp-body">
      <header className="cbp-head">
        <div>
          <h2 id="cbp-title">{title}</h2>
          <p className="page-sub">{applied
            ? t("postedAs", { no: applied.docNo })
            : t("checkWhere")}</p>
        </div>
        {applied
          ? <span className="cbp-badge cbp-badge-done"><CheckCircle2 size={14} aria-hidden="true" /> {t("appliedPosted")}</span>
          : <span className="cbp-badge"><Eye size={14} aria-hidden="true" /> {t("previewOnly")}</span>}
        <button type="button" className="cbp-x" onClick={onBack} aria-label={t("close")}><X size={18} aria-hidden="true" /></button>
      </header>

      {/* The figures in one quiet line, then two tabs: where it lands, and the voucher as entered. */}
      <dl className="cbp-facts" aria-label={t("summary")}>
        {[
          { value: String(groups.length), label: groups.length === 1 ? t("receiptOne") : t("receiptMany") },
          { value: units(shares).toLocaleString("en-US"), label: t("units") },
          { value: shares.length ? `${each(shares)} MMK` : "—", label: t("perUnitLabel", { cost: costLabel }) },
          { value: `${fmt(total)} MMK`, label: t("totalSpread") },
        ].map(({ value, label }) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <nav className="dl-tabs cbp-tabs" role="tablist" aria-label={t("preview")}>
        {([["items", t("items")], ["voucher", t("voucher")]] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} id={`cbp-tab-${id}`} aria-controls={`cbp-pane-${id}`}
            className={tab === id ? "dl-tab on" : "dl-tab"} onClick={() => setTab(id)}>{label}</button>
        ))}
      </nav>

      <div className="cbp-scroll">
        <section id="cbp-pane-voucher" role="tabpanel" aria-labelledby="cbp-tab-voucher" hidden={tab !== "voucher"}>
          <dl className="cbp-details">
            {details.map(({ icon: Icon, label, value }) => (
              <div key={label}><dt><Icon size={13} aria-hidden="true" />{label}</dt><dd title={value}>{value}</dd></div>
            ))}
            <div className="cbp-note"><dt><StickyNote size={13} aria-hidden="true" />{t("note")}</dt><dd title={note || undefined}>{note || "—"}</dd></div>
          </dl>
        </section>

        <section id="cbp-pane-items" role="tabpanel" aria-labelledby="cbp-tab-items" hidden={tab !== "items"}>
          <div className="cbp-groups-head">
            <p className="page-sub">{applied ? t("beforeShareNow") : t("nowShareAfter")}</p>
            {groups.length > 1 && (
              <button type="button" className="ghost tiny" onClick={() => setOpen(allOpen ? new Set() : new Set(groups.map(([no]) => no)))}>
                <ChevronDown size={14} aria-hidden="true" style={{ transform: allOpen ? "rotate(180deg)" : undefined }} />
                {allOpen ? t("collapseAll") : t("expandAll")}
              </button>
            )}
          </div>
          {groups.map(([no, list]) => {
            const isOpen = open.has(no);
            const sum = list.reduce((s, x) => s + x.amount, 0);
            return (
              <div key={no} className="cbp-group" data-open={isOpen || undefined}>
                <button type="button" className="cbp-group-row" aria-expanded={isOpen}
                  onClick={() => setOpen((o) => { const n = new Set(o); if (n.has(no)) n.delete(no); else n.add(no); return n; })}>
                  {isOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                  <strong>{no}</strong>
                  <span className="page-sub">{t("nUnits", { n: units(list) })}</span>
                  <span className="cbp-pill">{t("perUnit", { each: each(list) })}</span>
                  <strong className="cbp-sum">{fmt(sum)} MMK</strong>
                </button>
                {isOpen && (
                  <div className="tablewrap">
                    <table>
                      <thead><tr><th className="tight">#</th><th>{t(numbered ? "colImeiLine" : "colLine")}</th><th>{t("colProduct")}</th>{boxed && <th className="r">{t("colQty")}</th>}<th className="r">{applied ? t("costBefore") : t("costNow")}</th><th className="r">{costLabel}</th><th className="r">{applied ? t("costNow") : t("costAfter")}</th></tr></thead>
                      <tbody>
                        {list.map((x, i) => (
                          <tr key={x.serial}>
                            <td className="tight">{i + 1}</td>
                            <td className="code">{x.serial}</td>
                            <td className="cbp-item" title={x.item}>{x.item}</td>
                            {boxed && <td className="r cbp-qty">{packSplit(x.qty, x.packs ?? [], x.base ?? "") ?? `${fmt(x.qty)} ${x.base ?? ""}`}
                              {!!x.packs?.length && <span className="subline">{fmt(x.qty)} {x.base}</span>}</td>}
                            <td className="r">{fmt(x.before)}</td>
                            <td className="r cbp-add">+{fmt(x.amount)}{boxed && !!x.packs?.length && <span className="subline">{t("eachPack", {
                              amount: fmt((x.amount / (x.qty || 1)) * x.packs[0].factor), unit: x.packs[0].code })}</span>}</td>
                            <td className="r"><strong>{fmt(x.before + x.amount)}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      </div>

      <footer className="cbp-foot">
        {applied ? <span /> : <button type="button" className="ghost" onClick={onBack}><ChevronLeft size={16} aria-hidden="true" /> {t("backToEdit")}</button>}
        <span className="cbp-total"><span className="page-sub">{t("totalCostSpread", { cost: costLabel.toLowerCase() })}</span><strong>{fmt(total)} MMK</strong></span>
        {applied
          ? <button type="button" onClick={onBack}>{t("close")}</button>
          : <button type="button" onClick={onRecord} disabled={posting}>
              <FileText size={16} aria-hidden="true" /> {posting ? t("posting") : t("record")}
            </button>}
      </footer>
    </div>
  );
}
