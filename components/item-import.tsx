"use client";

import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { previewItemImport, itemImportTemplate, createMissingMasterData } from "@/lib/actions";
import { FileDrop, type Upload } from "./file-drop";
import type { ActionResult } from "@/lib/actions";
import { useTranslations } from "next-intl";
import { useNotice } from "@/components/toast";

type Issue = { row: number; column?: string; message: string; readAs?: string; repeats?: boolean };
type Registrable = {
  kind: "brand" | "category" | "subcategory";
  name: string;
  parent?: string;
  similarTo?: string;
  rows: number[];
};
type PlannedRow = {
  row: number; barcode: string; name: string; itemId: string | null; isNew: boolean;
  serial: string; code: string; serialAssigned: boolean; salePrice: number | null;
  unitName: string; categoryName: string; subCategoryName: string | null;
  brandName: string | null;
  model?: { name: string; parentId: string | null };
};
type Plan = {
  rows: PlannedRow[];
  missing: Registrable[];
  errors: Issue[];
  warnings: Issue[];
  summary: { rows: number; newItems: number; existingItems: number };
};

/** Kinds of shop the template's example rows can be drawn for; "" lets this shop's own switches decide. */
const INDUSTRIES = ["", "phone", "apparel", "optical", "parts", "general"] as const;

export function ItemImport({ action }: {
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
}) {
  const t = useTranslations("itemImport");
  const c = useTranslations("common");
  const [state, formAction, posting] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state);
  const [csv, setCsv] = useState("");
  const [format, setFormat] = useState<"csv" | "xlsx">("csv");
  const [filename, setFilename] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  /** The headings the preview read the sheet by, when the column matcher renamed any. */
  const [headings, setHeadings] = useState<string[] | undefined>();
  const [readError, setReadError] = useState<string | null>(null);
  const [picked, setPicked] = useState(false);
  const [gettingTemplate, startTemplate] = useTransition();
  const [industry, setIndustry] = useState("");
  const [addingBrands, startBrands] = useTransition();
  const [pendingName, setPendingName] = useState<string | null>(null);
  const [checking, startChecking] = useTransition();

  function save(blob: Blob, name: string) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  /** The Excel template, built on the server so the Barcode column can arrive
   *  already formatted as Text — which is what stops the barcode being
   *  mangled before the file ever gets back here. */
  function downloadTemplate() {
    startTemplate(async () => {
      setReadError(null);
      try {
        const { base64 } = await itemImportTemplate(industry || undefined, "xlsx");
        const bytes = Uint8Array.from(atob(base64 ?? ""), (c) => c.charCodeAt(0));
        save(
          new Blob([bytes], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
          "item-import-template.xlsx"
        );
      } catch (e) {
        setReadError(e instanceof Error ? e.message : String(e));
      }
    });
  }

  function downloadCsvTemplate() {
    startTemplate(async () => {
      const { csv: text } = await itemImportTemplate(industry || undefined, "csv");
      save(new Blob([text ?? ""], { type: "text/csv;charset=utf-8" }), "item-import-template.csv");
    });
  }

  function onPick(u: Upload) {
    setPlan(null);
    setHeadings(undefined);
    setReadError(null);
    setCsv(u.content);
    setFormat(u.format);
    setFilename(u.name);
    setPicked(true);
    startChecking(async () => {
      try {
        const res = await previewItemImport(u.content, u.name, u.format);
        setPlan(res.plan as unknown as Plan);
        setHeadings(res.headings);
      } catch (e) {
        setReadError(e instanceof Error ? e.message : String(e));
      }
    });
  }

  function recheck() {
    startChecking(async () => {
      try {
        const res = await previewItemImport(csv, filename, format, headings);
        setPlan(res.plan as unknown as Plan);
      } catch (e) {
        setReadError(e instanceof Error ? e.message : String(e));
      }
    });
  }

  function register(entries: Registrable[]) {
    setPendingName(entries.length === 1 ? entries[0].name : "*all*");
    startBrands(async () => {
      setReadError(null);
      const res = await createMissingMasterData(
        entries.map((e) => ({ kind: e.kind, name: e.name, parent: e.parent }))
      );
      setPendingName(null);
      if (!res.ok) { setReadError(res.error); return; }
      recheck();
    });
  }

  const blocked = !plan || plan.errors.length > 0 || plan.rows.length === 0;
  // Only what this sheet uses (2026-12-16, owner: less to read): empty columns
  // stay out, headings read as ours are one line, and notes the row's own mark
  // already says are not listed again.
  const used = (f: (r: PlannedRow) => unknown) => plan?.rows.some(f) ?? false;
  const readAs = plan?.warnings.filter((w) => w.readAs) ?? [];
  const notes = plan?.warnings.filter((w) => !w.readAs && !w.repeats) ?? [];

  return (
    <>
      <section>
        <div className="card">
          <div className="card-head">
            <h2>{t("step1")}</h2>
            <span className="page-sub">{t("step1Sub")}</span>
          </div>
          <div className="card-body">
            <FileDrop
              onPick={onPick}
              onClear={() => { setPicked(false); setPlan(null); setCsv(""); setFilename(""); setHeadings(undefined); }}
              picked={picked ? filename : null}
              busy={checking}
            />
            {!picked && (
              <p className="page-sub" style={{ marginTop: "0.75rem" }}>
                {t("templateLine")}{" "}
                <button type="button" className="linkish" onClick={downloadTemplate} disabled={gettingTemplate}>
                  {gettingTemplate ? t("preparing") : t("downloadExcel")}
                </button>
                {" · "}
                <button type="button" className="linkish" onClick={downloadCsvTemplate}>{t("csvInstead")}</button>
                {" · "}
                <label htmlFor="tpl-industry">{t("templateFor")}</label>{" "}
                <select id="tpl-industry" value={industry} onChange={(e) => setIndustry(e.target.value)} style={{ width: "auto", display: "inline-block" }}>
                  {INDUSTRIES.map((v) => <option key={v} value={v}>{t(v ? `industry_${v}` : "industryThisShop")}</option>)}
                </select>
                <br />{t("barcodeShort")}
              </p>
            )}
            {/* The one barcode risk left once a file is here: a CSV may already have lost digits. */}
            {picked && format === "csv" && <div className="alert" style={{ marginTop: "0.75rem" }}>{t("barcodeCsv")}</div>}
            {checking && <p className="page-sub">{t("checking")}</p>}
            {readError && <div className="alert">{readError}</div>}
          </div>
        </div>
      </section>

      {plan && (
        <section>
          <div className="card">
            <div className="card-head">
              <h2>{t("step2")}</h2>
              <span className="page-sub">
                {t("summary", { rows: plan.summary.rows, fresh: plan.summary.newItems, here: plan.summary.existingItems })}
              </span>
            </div>

            {plan.errors.length > 0 && (
              <div className="card-body">
                <div className="alert"><strong>{t("toFix", { n: plan.errors.length })}</strong></div>
                <div className="tablewrap">
                  <table>
                    <thead>
                      <tr><th>{t("colRow")}</th><th>{t("colColumn")}</th><th>{t("mustFix")}</th></tr>
                    </thead>
                    <tbody>
                      {plan.errors.slice(0, 200).map((e, i) => (
                        <tr key={i}>
                          <td className="code">{e.row}</td>
                          <td className="code" style={{ color: "var(--muted)" }}>{e.column ?? "—"}</td>
                          <td className="wrap" style={{ color: "var(--bad)" }}>{e.message}</td>
                        </tr>
                      ))}
                      {plan.errors.length > 200 && (
                        <tr><td colSpan={3} className="empty">{t("andMoreFix", { n: plan.errors.length - 200 })}</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {plan.missing.length > 0 && (
              <div className="card-body">
                <div className="alert">
                  <strong>
                    {t("missingTitle", { n: plan.missing.length })}
                  </strong>{" "}
                  {t("missingBody")}

                  <div style={{ margin: "0.75rem 0 0.5rem" }}>
                    {(["category", "subcategory", "brand"] as const).map((kind) => {
                      const group = plan.missing.filter((m) => m.kind === kind);
                      if (group.length === 0) return null;
                      const label =
                        kind === "category" ? t("kindCategory")
                        : kind === "subcategory" ? t("kindSub")
                        : t("kindBrand");
                      return (
                        <div key={kind} style={{ marginBottom: "0.6rem" }}>
                          <div className="page-sub" style={{ marginBottom: "0.25rem" }}>
                            {label} ({group.length})
                            {kind === "subcategory" && t("createdUnder")}
                          </div>
                          <div className="tablewrap">
                            <table>
                              <tbody>
                                {group.map((m) => (
                                  <tr key={`${m.kind}-${m.parent ?? ""}-${m.name}`}>
                                    <td className="wrap">
                                      <strong>{m.name}</strong>
                                      {m.parent && (
                                        <span style={{ color: "var(--muted)" }}>{t("underParent", { parent: m.parent })}</span>
                                      )}
                                      <div className="subline" style={{ color: "var(--muted)" }}>
                                        {m.rows.length === 1
                                          ? t("rowOne", { n: m.rows[0] })
                                          : t("rowsMany", { n: m.rows.length, list: `${m.rows.slice(0, 6).join(", ")}${m.rows.length > 6 ? "…" : ""}` })}
                                      </div>
                                    </td>
                                    <td className="wrap">
                                      {/* The case worth stopping on: a name a
                                          keystroke away from one already here
                                          is usually the same thing, and adding
                                          it makes two. */}
                                      {m.similarTo && (
                                        <span style={{ color: "var(--warn)" }}>
                                          {t("looksLike", { name: m.similarTo })}
                                        </span>
                                      )}
                                    </td>
                                    <td style={{ width: "1%", whiteSpace: "nowrap" }}>
                                      <button
                                        type="button"
                                        className={m.similarTo ? "ghost tiny" : "tiny"}
                                        onClick={() => register([m])}
                                        disabled={addingBrands || checking}
                                      >
                                        {addingBrands && pendingName === m.name ? t("adding") : t("add")}
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <button type="button" onClick={() => register(plan.missing)}
                          disabled={addingBrands || checking}>
                    {addingBrands && pendingName === "*all*"
                      ? t("adding")
                      : t("addAll", { n: plan.missing.length })}
                  </button>
                  <Link href="/items/categories" className="btn ghost" style={{ marginLeft: "0.4rem" }}>
                    {t("manageCategories")}
                  </Link>
                  <Link href="/items/brands" className="btn ghost" style={{ marginLeft: "0.4rem" }}>
                    {t("manageBrands")}
                  </Link>
                </div>
              </div>
            )}

            {readAs.length > 0 && (
              <div className="card-body" style={{ paddingBottom: 0 }}>
                <span className="page-sub">{t("readAs")}:</span>{" "}
                {readAs.map((w) => (
                  <span key={w.column} className="chip" style={{ cursor: "default", marginRight: "0.35rem" }}>
                    {w.column} → {w.readAs}
                  </span>
                ))}
              </div>
            )}

            {plan.rows.length > 0 && (
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t("colRow")}</th>
                      {used((r) => r.barcode) && <th>{t("colBarcode")}</th>}
                      <th>{t("colCode")}</th>
                      <th>{t("colStockName")}</th><th>{t("colCategory")}</th>
                      {used((r) => r.brandName) && <th>{t("colBrand")}</th>}
                      <th>{t("colUnit")}</th>
                      {used((r) => r.salePrice !== null) && <th className="r">{t("colPrice")}</th>}
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {plan.rows.map((r) => (
                      <tr key={r.row}>
                        <td className="code">{r.row}</td>
                        {used((x) => x.barcode) && <td className="code">{r.barcode || "—"}</td>}
                        <td className="code">
                          <strong>{r.code}</strong>
                          {r.serialAssigned && <div className="subline" style={{ color: "var(--muted)" }}>{t("assigned")}</div>}
                        </td>
                        <td className="wrap">{r.name}{r.model && <div className="subline">{t("variantOf", { model: r.model.name })}</div>}</td>
                        <td style={{ color: "var(--muted)" }}>{r.categoryName}{r.subCategoryName && ` › ${r.subCategoryName}`}</td>
                        {used((x) => x.brandName) && <td style={{ color: "var(--muted)" }}>{r.brandName ?? "—"}</td>}
                        <td className="code">{r.unitName}</td>
                        {/* Shown because it is the one column that becomes
                            money later, and the preview is the last chance
                            to notice a price that reads wrong. */}
                        {used((x) => x.salePrice !== null) && (
                          <td className="r">
                            {r.salePrice === null
                              ? <span style={{ color: "var(--muted)" }}>—</span>
                              : r.salePrice.toLocaleString("en-US")}
                          </td>
                        )}
                        <td>
                          <span className={`pill ${r.isNew ? "" : "ok"}`}>
                            {r.isNew ? t("pillNew") : t("pillExisting")}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {notes.length > 0 && (
              <div className="card-body" style={{ paddingTop: 0 }}>
                {/* Open when short enough to read at a glance; folded when it would bury the table. */}
                <details className="moredetails" open={notes.length <= 3}>
                  <summary style={{ color: "var(--warn)" }}>{t("notes", { n: notes.length })}</summary>
                  <ul className="page-sub" style={{ margin: "0.5rem 0 0", paddingLeft: "1.1rem" }}>
                    {notes.slice(0, 50).map((w, i) => (
                      <li key={i}>{w.row > 1 && <>{t("colRow")} {w.row}: </>}{w.message}</li>
                    ))}
                    {notes.length > 50 && <li>{t("andMore", { n: notes.length - 50 })}</li>}
                  </ul>
                </details>
              </div>
            )}

            <form action={formAction} className="form">
              <input type="hidden" name="csv" value={csv} />
              <input type="hidden" name="format" value={format} />
              <input type="hidden" name="filename" value={filename} />
              {headings && <input type="hidden" name="headings" value={JSON.stringify(headings)} />}
              <div className="card-body" style={{ borderTop: "1px solid var(--line)", display: "flex", gap: "1rem", alignItems: "center", flexWrap: "wrap" }}>
                <button type="submit" disabled={blocked || posting || checking}>
                  {posting ? t("importing") : t("confirmImport")}
                </button>
                <span className="page-sub">
                  {blocked ? t("uploadFirst") : t("importNote")}
                </span>
                {state && "error" in state && <div className="alert" style={{ flexBasis: "100%" }}>{state.error}</div>}
              </div>
            </form>
          </div>
        </section>
      )}
    </>
  );
}
