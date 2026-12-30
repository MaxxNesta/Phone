"use client";

import { useActionState, useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Printer, Plus } from "lucide-react";
import {
  PAPERS, PAPER_LABEL, WIDTH, SAMPLE_RECEIPT, SAMPLE_GOODS_RECEIPT, SAMPLE_IDENTITY, TEXT_LIMITS, sanitizeConfig, cleanBanner, isSheet,
  PAD_LABELS, PAD_LABEL_PRESETS, BANNER_MAX_CHARS,
  type Paper, type ReceiptConfig, type ReceiptData, type ReceiptIdentity,
} from "@/lib/receipt-config";
import {
  createReceiptTemplate, saveReceiptDraft, publishReceiptTemplate, setDefaultReceiptTemplate,
  setReceiptTemplateActive, saveCompanyContact, uploadCompanyLogo, removeCompanyLogo, previewSaleData,
} from "@/lib/receipt-template-actions";
import { money, shortDate } from "@/lib/format";
import { HelpHint } from "./help-hint";
import { ReceiptSlip } from "./receipt-slip";
import { ReceiptPrintHost } from "./receipt-print";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";

export type TemplateRow = {
  id: string; name: string; paper: Paper; branchId: string | null; branchName: string | null;
  isActive: boolean; isDefault: boolean;
  publishedVersion: number | null; publishedAt: string | null; publishedBy: string | null;
  draft: ReceiptConfig; dirty: boolean; canEdit: boolean;
  versions: Array<{ version: number; paper: Paper; publishedAt: string; publishedBy: string | null }>;
  audit: Array<{ action: string; at: string; by: string | null; detail: unknown }>;
};
type Branch = { id: string; name: string; address: string | null; phone: string | null };
type Company = { name: string; address: string | null; phone: string | null; hasLogo: boolean; serials: boolean };
type Sale = { id: string; docNo: string; date: string; total: number };
type Result = { error?: string; ok?: string; id?: string; version?: number } | null;
type Tab = "general" | "design" | "preview";


const when = (s: string) => new Date(s).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * Settings → POS Settings → Receipt Templates. A list of templates beside the
 * one being edited, its settings beside a live preview. Edits stay a draft
 * until published; sales print the published version only.
 */
export function ReceiptTemplateEditor({ templates, isAdmin, myBranchId, branches, company, sales }: {
  templates: TemplateRow[]; isAdmin: boolean; myBranchId: string | null;
  branches: Branch[]; company: Company; sales: Sale[];
}) {
  const tx = useTranslations("receiptTemplateEditor");
  const [selId, setSelId] = useState<string | null>(templates[0]?.id ?? null);
  const [adding, setAdding] = useState(templates.length === 0);
  const sel = templates.find((t) => t.id === selId) ?? null;

  const groups = useMemo(() => {
    const m = new Map<string, { label: string; rows: TemplateRow[] }>();
    for (const t of templates) {
      const k = t.branchId ?? "";
      if (!m.has(k)) m.set(k, { label: t.branchName ?? tx("companyWide"), rows: [] });
      m.get(k)!.rows.push(t);
    }
    return [...m.values()];
  }, [templates, tx]);

  return (
    <div className="rt">
      <div className="page-head">
        <h1>{tx("title")}</h1>
        <HelpHint label={tx("aboutLabel")}>
          {tx("about")}
        </HelpHint>
      </div>

      <div className="rt-layout">
        <aside className="card rt-list" aria-label={tx("templates")}>
          {groups.map((g) => (
            <section key={g.label}>
              <h2 className="rt-group">{g.label}</h2>
              <ul>
                {g.rows.map((t) => (
                  <li key={t.id}>
                    <button type="button" className={`rt-item${t.id === selId && !adding ? " on" : ""}`}
                      aria-current={t.id === selId && !adding ? "true" : undefined}
                      onClick={() => { setSelId(t.id); setAdding(false); }}>
                      <span className="rt-item-name">{t.name}</span>
                      <span className="rt-item-meta">
                        {PAPER_LABEL[t.paper]}
                        {t.isDefault && <span className="pill ok">{tx("default")}</span>}
                        {!t.isActive && <span className="pill">{tx("off")}</span>}
                        {!t.publishedVersion && <span className="pill draft">{tx("draft")}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {templates.length === 0 && <p className="hint rt-empty">{tx("noTemplates")}</p>}
          <button type="button" className="btn ghost rt-new" onClick={() => setAdding(true)} aria-pressed={adding}>
            <Plus size={16} aria-hidden="true" /> {tx("newTemplate")}
          </button>
        </aside>

        <div className="rt-main">
          {adding ? (
            <NewTemplate templates={templates} branches={branches} isAdmin={isAdmin} myBranchId={myBranchId}
              onCreated={(id) => { setSelId(id); setAdding(false); }} onCancel={templates.length ? () => setAdding(false) : undefined} />
          ) : sel ? (
            <TemplateEditor key={sel.id + (sel.publishedVersion ?? 0)} t={sel} branches={branches} company={company} sales={sales} />
          ) : null}
          {isAdmin && <CompanyDetails company={company} />}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- creating --

function NewTemplate({ templates, branches, isAdmin, myBranchId, onCreated, onCancel }: {
  templates: TemplateRow[]; branches: Branch[]; isAdmin: boolean; myBranchId: string | null;
  onCreated: (id: string) => void; onCancel?: () => void;
}) {
  const tx = useTranslations("receiptTemplateEditor");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [res, setRes] = useState<Result>(null);
  const scopes = isAdmin ? [{ id: "", name: tx("companyWide") }, ...branches] : branches.filter((b) => b.id === myBranchId);
  const [form, setForm] = useState({ name: "", paper: "80" as Paper, branchId: scopes[0]?.id ?? "", copyFrom: "" });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await createReceiptTemplate({ ...form, branchId: form.branchId || null, copyFrom: form.copyFrom || null });
      setRes(r);
      if (r?.id) { router.refresh(); onCreated(r.id); }
    });
  };

  if (scopes.length === 0) {
    return <div className="card"><div className="card-body hint">{tx("onlyAdmin")}</div></div>;
  }
  return (
    <form className="card" onSubmit={submit}>
      <div className="card-head"><h2>{tx("newTemplate")}</h2></div>
      <div className="card-body">
        <div className="row">
          <div className="field">
            <label htmlFor="rt-new-name">{tx("name")}</label>
            <input id="rt-new-name" required maxLength={80} value={form.name} autoFocus
              onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={tx("namePh")} />
          </div>
          <div className="field">
            <label htmlFor="rt-new-scope">{tx("usedBy")}</label>
            <select id="rt-new-scope" value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
              {scopes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="rt-new-copy">{tx("startFrom")}</label>
            <select id="rt-new-copy" value={form.copyFrom} onChange={(e) => setForm({ ...form, copyFrom: e.target.value })}>
              <option value="">{tx("standardReceipt")}</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{tx("copyOf", { name: t.name })}</option>)}
            </select>
          </div>
        </div>
        <div className="field rt-paper-field">
          <span className="rt-label" id="rt-new-paper">{tx("paper")}</span>
          <PaperPicker value={form.paper} onChange={(paper) => setForm({ ...form, paper })} labelledBy="rt-new-paper" />
        </div>
        {res?.error && <div className="alert" role="alert">{res.error}</div>}
      </div>
      <div className="rt-bar">
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>{tx("cancel")}</button>}
        <button type="submit" className="btn" disabled={pending}>{pending ? tx("creating") : tx("createDraft")}</button>
      </div>
    </form>
  );
}

function PaperPicker({ value, onChange, labelledBy, disabled }: {
  value: Paper; onChange: (p: Paper) => void; labelledBy: string; disabled?: boolean;
}) {
  return (
    <div className="rt-seg" role="radiogroup" aria-labelledby={labelledBy}>
      {PAPERS.map((p) => (
        <button key={p} type="button" role="radio" aria-checked={value === p} disabled={disabled}
          className={value === p ? "on" : ""} onClick={() => onChange(p)}>{PAPER_LABEL[p]}</button>
      ))}
    </div>
  );
}

// -------------------------------------------------------------- editing --

function TemplateEditor({ t, branches, company, sales }: {
  t: TemplateRow; branches: Branch[]; company: Company; sales: Sale[];
}) {
  const tx = useTranslations("receiptTemplateEditor");
  const ACTION_LABEL: Record<string, string> = {
    CREATE: tx("actCreate"), SAVE_DRAFT: tx("actSaveDraft"), PUBLISH: tx("actPublish"), SET_DEFAULT: tx("actSetDefault"),
    ACTIVATE: tx("actActivate"), DEACTIVATE: tx("actDeactivate"),
  };
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("general");
  const [name, setName] = useState(t.name);
  const [paper, setPaper] = useState<Paper>(t.paper);
  const [cfg, setCfg] = useState<ReceiptConfig>(t.draft);
  const [res, setRes] = useState<Result>(null);
  const [pending, start] = useTransition();
  const [saleId, setSaleId] = useState("");
  const [sale, setSale] = useState<ReceiptData | null>(null);
  const ro = !t.canEdit;

  const changed = name !== t.name || paper !== t.paper || JSON.stringify(cfg) !== JSON.stringify(t.draft);

  // A change of paper keeps every choice but the width, which is the paper's.
  const changePaper = (p: Paper) => { setPaper(p); setCfg((c) => sanitizeConfig({ ...c, general: { ...c.general, printableWidthMm: isSheet(p) ? 0 : WIDTH[p].def } }, p)); };
  const set = <K extends keyof ReceiptConfig>(k: K, patch: Partial<ReceiptConfig[K]>) =>
    setCfg((c) => ({ ...c, [k]: { ...c[k], ...patch } }));

  useEffect(() => {
    if (!saleId) { setSale(null); return; }
    let live = true;
    previewSaleData(saleId).then((d) => { if (live) setSale(d); });
    return () => { live = false; };
  }, [saleId]);

  const run = (fn: () => Promise<Result>) => start(async () => {
    const r = await fn();
    setRes(r);
    if (r?.ok) router.refresh();
  });
  const save = () => run(() => saveReceiptDraft({ id: t.id, name, paper, config: cfg }));
  // Publishing publishes what is on screen: unsaved edits are saved first.
  const publish = () => run(async () => {
    if (changed) {
      const s = await saveReceiptDraft({ id: t.id, name, paper, config: cfg });
      if (s?.error) return s;
    }
    return publishReceiptTemplate({ id: t.id });
  });

  const branch = branches.find((b) => b.id === t.branchId);
  const identity: ReceiptIdentity = {
    ...SAMPLE_IDENTITY,
    companyName: company.name,
    branchName: branch?.name ?? SAMPLE_IDENTITY.branchName,
    address: branch?.address ?? company.address ?? SAMPLE_IDENTITY.address,
    phone: branch?.phone ?? company.phone ?? SAMPLE_IDENTITY.phone,
    hasLogo: company.hasLogo,
  };
  const live = sanitizeConfig(cfg, paper);
  const slip = (
    <ReceiptSlip data={sale ?? (company.serials ? SAMPLE_RECEIPT : SAMPLE_GOODS_RECEIPT)} config={live} identity={identity} paper={paper}
      logoUrl={company.hasLogo ? "/api/company-logo" : null} sample={!sale} />
  );

  const status = !t.publishedVersion ? tx("neverPublished")
    : t.dirty || changed ? tx("liveUnpublished", { v: t.publishedVersion })
    : tx("live", { v: t.publishedVersion });

  return (
    <section className="card rt-editor" aria-labelledby="rt-title">
      <div className="rt-top">
        <div className="rt-title-row">
          <h2 id="rt-title">{t.name}</h2>
          <span className="rt-scope">{t.branchName ?? tx("companyWide")}</span>
          {t.isDefault && <span className="pill ok">{tx("default")}</span>}
          {!t.isActive && <span className="pill">{tx("off")}</span>}
        </div>
        <p className="hint">{status}{t.publishedAt && `${tx("publishedAt", { when: when(t.publishedAt) })}${t.publishedBy ? tx("publishedBy", { who: t.publishedBy }) : ""}`}</p>
        {ro && <p className="hint">{tx("readOnly")}</p>}
        <div className="rt-tabs" role="tablist" aria-label={tx("settingsTabs")}>
          {([["general", tx("tabGeneral")], ["design", tx("tabDesign")], ["preview", tx("tabPreview")]] as const).map(([k, l]) => (
            <button key={k} type="button" role="tab" id={`rt-tab-${k}`} aria-selected={tab === k}
              aria-controls="rt-panel" className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
      </div>

      <div className="rt-body" role="tabpanel" id="rt-panel" aria-labelledby={`rt-tab-${tab}`}>
        {tab !== "preview" && <fieldset className="rt-form" disabled={ro}>
          {tab === "general" && (
            <>
              <Group title={tx("grpTemplate")}>
                <div className="field">
                  <label htmlFor="rt-name">{tx("name")}</label>
                  <input id="rt-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="field">
                  <span className="rt-label" id="rt-paper">{tx("paper")}</span>
                  <PaperPicker value={paper} onChange={changePaper} labelledBy="rt-paper" disabled={ro} />
                  {!isSheet(paper) && <span className="hint">{tx("sheetOnlyHint")}</span>}
                </div>
                {!isSheet(paper) && (
                  <div className="field">
                    <label htmlFor="rt-width">{tx("width")}</label>
                    <input id="rt-width" type="number" min={WIDTH[paper].min} max={WIDTH[paper].max} step={1}
                      value={cfg.general.printableWidthMm}
                      onChange={(e) => set("general", { printableWidthMm: Number(e.target.value) })} />
                    <span className="hint">
                      {tx("widthHint", { paper, def: WIDTH[paper].def, min: WIDTH[paper].min, max: WIDTH[paper].max })}
                    </span>
                  </div>
                )}
              </Group>
              <Group title={tx("grpAfterSale")}>
                <Switch label={tx("swShowAfter")} v={cfg.general.showAfterSale} on={(v) => set("general", { showAfterSale: v })} />
                <Switch label={tx("swAutoPrint")} v={cfg.general.autoPrint} on={(v) => set("general", { autoPrint: v })}
                  hint={tx("swAutoPrintHint")} />
                <Switch label={tx("swPrintButton")} v={cfg.general.showPrintButton} on={(v) => set("general", { showPrintButton: v })} />
                <Switch label={tx("swPdf")} v={cfg.general.allowPdf} on={(v) => set("general", { allowPdf: v })}
                  hint={tx("swPdfHint")} />
                <Switch label={tx("swReprint")} v={cfg.general.allowReprint} on={(v) => set("general", { allowReprint: v })}
                  hint={tx("swReprintHint")} />
              </Group>
              <Group title={tx("grpPrinting")}>
                <div className="field">
                  <label htmlFor="rt-lang">{tx("language")}</label>
                  <select id="rt-lang" value="en" disabled><option value="en">{tx("english")}</option></select>
                </div>
                <p className="hint">
                  {tx("printingHint")}
                </p>
              </Group>
            </>
          )}

          {tab === "design" && (
            <>
              {/* The look a shop is most likely here for, first; on thermal paper, where it is not offered, say how to get it. */}
              {!isSheet(paper) && <p className="hint rt-sheet-hint">{tx("sheetOnlyHint")}</p>}
              {isSheet(paper) && (
                <Group title={tx("grpPad")} note={tx("grpPadNote")}>
                  <div className="field"><span className="rt-label" id="rt-layout">{tx("layout")}</span>
                    <Seg labelledBy="rt-layout" value={cfg.style.layout} on={(v) => set("style", { layout: v })}
                      options={[["standard", tx("layoutStandard")], ["pad", tx("layoutPad")]]} /></div>
                  {cfg.style.layout === "pad" && (
                    <PadSettings pad={cfg.pad} on={(patch) => set("pad", patch)} />
                  )}
                </Group>
              )}
              {isSheet(paper) && (
                <Group title={tx("grpWatermark")} note={tx("grpWatermarkNote")}>
                  <WatermarkSettings wm={cfg.watermark} on={(patch) => set("watermark", patch)} />
                </Group>
              )}
              <Group title={tx("grpIdentity")}>
                <p className="hint">
                  {t.branchId ? tx("identityHintBranch") : tx("identityHintCompany")}
                </p>
                <Switch label={tx("logo")} v={cfg.identity.showLogo} on={(v) => set("identity", { showLogo: v })}
                  hint={company.hasLogo ? undefined : tx("noLogo")} />
                <Text k="name-printed-on-the-receipt" label={tx("namePrinted")} v={cfg.identity.displayName} max={TEXT_LIMITS.displayName}
                  placeholder={company.name} on={(v) => set("identity", { displayName: v })} />
                <Switch label={tx("branchName")} v={cfg.identity.showBranchName} on={(v) => set("identity", { showBranchName: v })} />
                <Switch label={tx("address")} v={cfg.identity.showAddress} on={(v) => set("identity", { showAddress: v })} />
                <Switch label={tx("phone")} v={cfg.identity.showPhone} on={(v) => set("identity", { showPhone: v })} />
                <Text k="other-contact-email-viber-website-" label={tx("otherContact")} v={cfg.identity.extraContact} max={TEXT_LIMITS.extraContact} area
                  on={(v) => set("identity", { extraContact: v })} />
              </Group>
              <Group title={tx("grpSale")} note={tx("grpSaleNote")}>
                <Switch label={tx("cashier")} v={cfg.transaction.showCashier} on={(v) => set("transaction", { showCashier: v })} />
                <Switch label={tx("salesperson")} v={cfg.transaction.showSalesman} on={(v) => set("transaction", { showSalesman: v })} />
                <Switch label={tx("customer")} v={cfg.transaction.showCustomer} on={(v) => set("transaction", { showCustomer: v })} />
                <Switch label={tx("paymentMethod")} v={cfg.transaction.showPaymentMethod} on={(v) => set("transaction", { showPaymentMethod: v })} />
                <Switch label={tx("paymentBreakdown")} v={cfg.transaction.showPaymentBreakdown} on={(v) => set("transaction", { showPaymentBreakdown: v })} />
                <Switch label={tx("subtotal")} v={cfg.transaction.showSubtotal} on={(v) => set("transaction", { showSubtotal: v })} />
                <Switch label={tx("discounts")} v={cfg.transaction.showDiscounts} on={(v) => set("transaction", { showDiscounts: v })} />
                <Switch label={tx("taxZero")} v={cfg.transaction.showTaxWhenZero} on={(v) => set("transaction", { showTaxWhenZero: v })}
                  hint={tx("taxZeroHint")} />
              </Group>
              <Group title={tx("grpItems")}>
                <Switch label={tx("variant")} v={cfg.product.showVariant} on={(v) => set("product", { showVariant: v })} />
                <Switch label={tx("quantity")} v={cfg.product.showQuantity} on={(v) => set("product", { showQuantity: v })} />
                <Switch label={tx("unitPrice")} v={cfg.product.showUnitPrice} on={(v) => set("product", { showUnitPrice: v })} />
                <Switch label={tx("lineDiscount")} v={cfg.product.showDiscount} on={(v) => set("product", { showDiscount: v })} />
                <Switch label={tx("lineTotal")} v={cfg.product.showLineTotal} on={(v) => set("product", { showLineTotal: v })} />
                <Switch label={tx("imeis")} v={cfg.product.showImei} on={(v) => set("product", { showImei: v })} />
                {cfg.product.showImei && (
                  <div className="field">
                    <span className="rt-label" id="rt-imei">{tx("imeiShownAs")}</span>
                    <Seg labelledBy="rt-imei" value={cfg.product.imeiMode} on={(v) => set("product", { imeiMode: v })}
                      options={[["full", tx("imeiFull")], ["masked", tx("imeiMasked")]]} />
                  </div>
                )}
              </Group>
              <Group title={tx("grpWarranty")} note={tx("grpWarrantyNote")}>
                <Switch label={tx("grpWarranty")} v={cfg.warranty.show} on={(v) => set("warranty", { show: v })} />
                {cfg.warranty.show && (
                  <>
                    <Switch label={tx("warrantyPeriod")} v={cfg.warranty.showPeriod} on={(v) => set("warranty", { showPeriod: v })} />
                    <Switch label={tx("warrantyDates")} v={cfg.warranty.showDates} on={(v) => set("warranty", { showDates: v })} />
                    <Text k="warranty-terms" label={tx("warrantyTerms")} v={cfg.warranty.policyText} max={TEXT_LIMITS.policyText} area
                      on={(v) => set("warranty", { policyText: v })} />
                  </>
                )}
              </Group>
              <Group title={tx("grpText")} note={tx("grpTextNote")}>
                <Text k="header-message" label={tx("headerMsg")} v={cfg.custom.headerText} max={TEXT_LIMITS.headerText} area on={(v) => set("custom", { headerText: v })} />
                <Text k="thank-you-message" label={tx("thankYou")} v={cfg.custom.thankYou} max={TEXT_LIMITS.thankYou} area on={(v) => set("custom", { thankYou: v })} />
                <Text k="return-and-exchange-policy" label={tx("returnPolicy")} v={cfg.custom.returnPolicy} max={TEXT_LIMITS.returnPolicy} area on={(v) => set("custom", { returnPolicy: v })} />
                <Text k="footer" label={tx("footer")} v={cfg.custom.footerText} max={TEXT_LIMITS.footerText} area on={(v) => set("custom", { footerText: v })} />
              </Group>
              <Group title={tx("grpStyle")}>
                <div className="field"><span className="rt-label" id="rt-fs">{tx("textSize")}</span>
                  <Seg labelledBy="rt-fs" value={cfg.style.fontSize} on={(v) => set("style", { fontSize: v })}
                    options={[["small", tx("small")], ["normal", tx("normal")], ["large", tx("large")]]} /></div>
                <div className="field"><span className="rt-label" id="rt-al">{tx("header")}</span>
                  <Seg labelledBy="rt-al" value={cfg.style.headerAlign} on={(v) => set("style", { headerAlign: v })}
                    options={[["center", tx("centered")], ["left", tx("left")]]} /></div>
                <div className="field"><span className="rt-label" id="rt-ls">{tx("dividers")}</span>
                  <Seg labelledBy="rt-ls" value={cfg.style.lineStyle} on={(v) => set("style", { lineStyle: v })}
                    options={[["dashed", tx("dashed")], ["solid", tx("solid")]]} /></div>
                <div className="field"><span className="rt-label" id="rt-dn">{tx("spacing")}</span>
                  <Seg labelledBy="rt-dn" value={cfg.style.density} on={(v) => set("style", { density: v })}
                    options={[["normal", tx("normal")], ["compact", tx("compact")]]} /></div>
              </Group>
            </>
          )}
        </fieldset>}

        {tab === "preview" && (
          <div className="rt-form">
            <Group title={tx("grpPreviewWith")}>
              <div className="field">
                <label htmlFor="rt-sale">{tx("data")}</label>
                <select id="rt-sale" value={saleId} onChange={(e) => setSaleId(e.target.value)}>
                  <option value="">{tx("sampleSale")}</option>
                  {sales.map((s) => <option key={s.id} value={s.id}>{s.docNo} · {shortDate(s.date)} · {money(s.total)}</option>)}
                </select>
                <span className="hint">{tx("realSaleHint")}</span>
              </div>
              <button type="button" className="btn ghost" onClick={() => window.print()}>
                <Printer size={16} aria-hidden="true" /> {tx("testPrint")}
              </button>
              <p className="hint">{tx("testPrintHint", { paper: PAPER_LABEL[paper] })}</p>
            </Group>
            <Group title={tx("grpVersions")}>
              {t.versions.length === 0 ? <p className="hint">{tx("notPublished")}</p> : (
                <ul className="rt-log">
                  {t.versions.map((v) => (
                    <li key={v.version}><b>{tx("version", { v: v.version })}</b> · {PAPER_LABEL[v.paper]} · {when(v.publishedAt)}{v.publishedBy ? ` · ${v.publishedBy}` : ""}</li>
                  ))}
                </ul>
              )}
            </Group>
            <Group title={tx("grpHistory")}>
              {t.audit.length === 0 ? <p className="hint">{tx("nothingYet")}</p> : (
                <ul className="rt-log">
                  {t.audit.map((a, i) => (
                    <li key={i}>{ACTION_LABEL[a.action] ?? a.action} · {when(a.at)}{a.by ? ` · ${a.by}` : ""}</li>
                  ))}
                </ul>
              )}
            </Group>
          </div>
        )}

        <div className="rt-preview-col">
          <div className="rt-preview-label">{sale ? tx("previewSale", { doc: sale.docNo }) : tx("previewSample")} · {PAPER_LABEL[paper]}</div>
          <div className={`rc-preview rc-preview-${paper}`} aria-label={tx("receiptPreview")}>{slip}</div>
        </div>
      </div>

      {res?.error && <div className="alert rt-msg" role="alert">{res.error}</div>}
      {res?.ok && <div className="alert ok rt-msg" role="status">{res.ok}</div>}

      {!ro && (
        <div className="rt-bar">
          <label className="rt-active">
            <input type="checkbox" name="active" role="switch" checked={t.isActive} disabled={pending}
              onChange={(e) => run(() => setReceiptTemplateActive({ id: t.id, active: e.target.checked }))} />
            {t.isActive ? tx("on") : tx("off")}
          </label>
          {!t.isDefault && (
            <button type="button" className="btn ghost" disabled={pending || !t.publishedVersion || !t.isActive}
              title={!t.publishedVersion ? tx("publishFirst") : !t.isActive ? tx("turnOnFirst") : undefined}
              onClick={() => run(() => setDefaultReceiptTemplate({ id: t.id }))}>
              {t.branchName ? tx("makeDefaultFor", { branch: t.branchName }) : tx("makeDefault")}
            </button>
          )}
          <span className="rt-spacer" />
          <button type="button" className="btn ghost" disabled={pending || !changed} onClick={save}>{tx("saveDraft")}</button>
          <button type="button" className="btn" disabled={pending || (!changed && !t.dirty)} onClick={publish}>
            {pending ? tx("working") : tx("publish")}
          </button>
        </div>
      )}

      <ReceiptPrintHost paper={paper}>{slip}</ReceiptPrintHost>
    </section>
  );
}

/** A word or a picture printed faintly behind an A4/A5 sale. */
function WatermarkSettings({ wm, on }: { wm: ReceiptConfig["watermark"]; on: (patch: Partial<ReceiptConfig["watermark"]>) => void }) {
  const tx = useTranslations("receiptTemplateEditor");
  const [err, setErr] = useState("");
  const pick = (file: File | undefined) => {
    setErr("");
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      if (url.length > BANNER_MAX_CHARS) { setErr(tx("bannerTooBig")); return; }
      const ok = cleanBanner(url);
      if (!ok) { setErr(tx("bannerType")); return; }
      on({ image: ok });
    };
    reader.readAsDataURL(file);
  };
  return (
    <>
      <div className="field"><span className="rt-label" id="rt-wm-kind">{tx("watermark")}</span>
        <Seg labelledBy="rt-wm-kind" value={wm.kind} on={(v) => on({ kind: v })}
          options={[["none", tx("wmNone")], ["text", tx("wmText")], ["image", tx("wmImage")]]} /></div>
      {wm.kind === "text" && (
        <>
          <Text k="wm-text" label={tx("wmWords")} v={wm.text} max={40} placeholder={tx("wmWordsPlaceholder")} on={(v) => on({ text: v })} />
          <div className="field">
            <label htmlFor="rt-wm-color">{tx("wmColor")}</label>
            <input id="rt-wm-color" type="color" value={wm.color} onChange={(e) => on({ color: e.target.value })} />
          </div>
        </>
      )}
      {wm.kind === "image" && (
        <div className="field">
          <label htmlFor="rt-wm-image">{tx("wmPicture")}</label>
          {wm.image && <img src={wm.image} alt="" className="rt-banner-img" />}
          <input id="rt-wm-image" type="file" accept="image/png,image/jpeg" onChange={(e) => pick(e.target.files?.[0])} />
          <span className="hint">{tx("wmPictureHint")}</span>
          {err && <span className="alert" role="alert">{err}</span>}
        </div>
      )}
      {wm.kind !== "none" && (
        <div className="field">
          <label htmlFor="rt-wm-opacity">{tx("wmStrength", { pct: wm.opacity })}</label>
          <input id="rt-wm-opacity" type="range" min={3} max={30} step={1} value={wm.opacity}
            onChange={(e) => on({ opacity: Number(e.target.value) })} />
        </div>
      )}
    </>
  );
}

/** The voucher pad's own look: banner, colour, the shop's words, blank rows. */
function PadSettings({ pad, on }: { pad: ReceiptConfig["pad"]; on: (patch: Partial<ReceiptConfig["pad"]>) => void }) {
  const tx = useTranslations("receiptTemplateEditor");
  const [err, setErr] = useState("");
  const pickBanner = (file: File | undefined) => {
    setErr("");
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      if (url.length > BANNER_MAX_CHARS) { setErr(tx("bannerTooBig")); return; }
      // The same check the server makes: PNG or JPEG by its bytes.
      const ok = cleanBanner(url);
      if (!ok) { setErr(tx("bannerType")); return; }
      on({ banner: ok });
    };
    reader.readAsDataURL(file);
  };
  return (
    <>
      <div className="field">
        <label htmlFor="rt-banner">{tx("banner")}</label>
        {pad.banner && <img src={pad.banner} alt="" className="rt-banner-img" />}
        <input id="rt-banner" type="file" accept="image/png,image/jpeg" onChange={(e) => pickBanner(e.target.files?.[0])} />
        <span className="hint">{tx("bannerHint")}</span>
        {err && <span className="alert" role="alert">{err}</span>}
        {pad.banner && <button type="button" className="btn ghost" onClick={() => on({ banner: "" })}>{tx("removeBanner")}</button>}
      </div>
      <div className="field">
        <label htmlFor="rt-accent">{tx("accent")}</label>
        <input id="rt-accent" type="color" value={pad.accent} onChange={(e) => on({ accent: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="rt-label-color">{tx("labelColor")}</label>
        <input id="rt-label-color" type="color" value={pad.labelColor} onChange={(e) => on({ labelColor: e.target.value })} />
      </div>
      <div className="field">
        <span className="rt-label" id="rt-pad-words">{tx("padWords")}</span>
        <div className="rt-inline" role="group" aria-labelledby="rt-pad-words">
          <button type="button" className="btn ghost" onClick={() => on({ labels: { ...PAD_LABEL_PRESETS.my } })}>{tx("presetMy")}</button>
          <button type="button" className="btn ghost" onClick={() => on({ labels: { ...PAD_LABEL_PRESETS.en } })}>{tx("presetEn")}</button>
        </div>
      </div>
      {PAD_LABELS.map((k) => (
        <Text key={k} k={`pad-${k}`} label={tx(`padL_${k}`)} v={pad.labels[k]} max={40}
          on={(v) => on({ labels: { ...pad.labels, [k]: v } })} />
      ))}
      <div className="field">
        <label htmlFor="rt-min-rows">{tx("minRows")}</label>
        <input id="rt-min-rows" type="number" min={0} max={20} step={1} value={pad.minRows}
          onChange={(e) => on({ minRows: Number(e.target.value) })} />
        <span className="hint">{tx("minRowsHint")}</span>
      </div>
      <Switch label={tx("customerPhone")} v={pad.showCustomerPhone} on={(v) => on({ showCustomerPhone: v })} />
      <Switch label={tx("customerAddress")} v={pad.showCustomerAddress} on={(v) => on({ showCustomerAddress: v })} />
      <Switch label={tx("signatureLine")} v={pad.showSignature} on={(v) => on({ showSignature: v })} />
    </>
  );
}

function Group({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="rt-group-box">
      <h3>{title}</h3>
      {note && <p className="hint">{note}</p>}
      <div className="rt-rows">{children}</div>
    </div>
  );
}

function Switch({ label, v, on, hint }: { label: string; v: boolean; on: (v: boolean) => void; hint?: string }) {
  return (
    <label className="rt-switch">
      <span><span>{label}</span>{hint && <span className="hint">{hint}</span>}</span>
      <input type="checkbox" name="opt" role="switch" checked={v} onChange={(e) => on(e.target.checked)} />
    </label>
  );
}

function Text({ k, label, v, on, max, area, placeholder }: {
  /** Stable id part: the label is translated, so it cannot name the field. */
  k: string;
  label: string; v: string; on: (v: string) => void; max: number; area?: boolean; placeholder?: string;
}) {
  const id = `rt-${k}`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {area
        ? <textarea id={id} rows={2} maxLength={max} value={v} placeholder={placeholder} onChange={(e) => on(e.target.value)} />
        : <input id={id} maxLength={max} value={v} placeholder={placeholder} onChange={(e) => on(e.target.value)} />}
    </div>
  );
}

function Seg<T extends string>({ value, on, options, labelledBy }: {
  value: T; on: (v: T) => void; options: Array<[T, string]>; labelledBy: string;
}) {
  return (
    <div className="rt-seg" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map(([k, l]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} className={value === k ? "on" : ""} onClick={() => on(k)}>{l}</button>
      ))}
    </div>
  );
}

// ------------------------------------------------------ company details --

function CompanyDetails({ company }: { company: Company }) {
  const tx = useTranslations("receiptTemplateEditor");
  const router = useRouter();
  const [address, setAddress] = useState(company.address ?? "");
  const [phone, setPhone] = useState(company.phone ?? "");
  const [res, setRes] = useState<Result>(null);
  const [pending, start] = useTransition();
  const [logoState, upload, uploading] = useActionState(uploadCompanyLogo, null);
  useNotice(logoState);
  useEffect(() => { if (logoState?.ok) router.refresh(); }, [logoState, router]);

  return (
    <section className="card rt-company" aria-labelledby="rt-company">
      <div className="card-head"><h2 id="rt-company">{tx("companyDetails")}</h2></div>
      <div className="card-body">
        <p className="hint">{tx("companyHint")}</p>
        <div className="row">
          <div className="field">
            <label htmlFor="rt-co-addr">{tx("address")}</label>
            <textarea id="rt-co-addr" rows={2} maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="rt-co-phone">{tx("phone")}</label>
            <input id="rt-co-phone" type="tel" maxLength={60} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
        </div>
        <div className="rt-inline">
          <button type="button" className="btn ghost" disabled={pending} onClick={() => start(async () => {
            const r = await saveCompanyContact({ address, phone }); setRes(r); if (r?.ok) router.refresh();
          })}>{tx("saveDetails")}</button>
          {res?.error && <span className="alert" role="alert">{res.error}</span>}
          {res?.ok && <span className="hint" role="status">{res.ok}</span>}
        </div>

        <form action={upload} className="rt-logo">
          {company.hasLogo && <img src="/api/company-logo" alt={tx("companyLogo")} className="rt-logo-img" />}
          <div className="field">
            <label htmlFor="rt-logo">{tx("logo")}</label>
            <input id="rt-logo" name="logo" type="file" accept="image/png,image/jpeg" required />
            <span className="hint">{tx("logoHint")}</span>
          </div>
          <div className="rt-inline">
            <button type="submit" className="btn ghost" disabled={uploading}>{uploading ? tx("uploading") : tx("uploadLogo")}</button>
            {company.hasLogo && (
              <button type="button" className="btn danger" disabled={pending}
                onClick={() => start(async () => { const r = await removeCompanyLogo(); setRes(r); if (r?.ok) router.refresh(); })}>
                {tx("removeLogo")}
              </button>
            )}
            {logoState?.error && <span className="alert" role="alert">{logoState.error}</span>}
            {logoState?.ok && <span className="hint" role="status">{logoState.ok}</span>}
          </div>
        </form>
      </div>
    </section>
  );
}
