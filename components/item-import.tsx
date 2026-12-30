"use client";

import { useActionState, useMemo, useRef, useState, useTransition } from "react";
import { ChevronRight, ClipboardPaste, Sparkles } from "lucide-react";
import { previewItemImport, itemImportTemplate, createMissingMasterData } from "@/lib/actions";
import { splitTsv } from "@/lib/import-purchase-invoices";
import { AI_FIELDS, PASTE_MAX } from "@/lib/import-items";
import type { ActionResult } from "@/lib/actions";
import { useTranslations } from "next-intl";
import { useNotice } from "@/components/toast";

import { SearchSelect } from "@/components/search-select";
type Issue = { row: number; column?: string; message: string; readAs?: string; repeats?: boolean; register?: boolean };
type Registrable = {
  kind: "brand" | "category" | "subcategory" | "option";
  name: string;
  identity?: "IMEI" | "SERIAL" | "NONE";
  parent?: string;
  similarTo?: string;
  rows: number[];
};
type PlannedRow = {
  row: number; barcode: string; name: string; itemId: string | null; isNew: boolean; hidden?: boolean; counted?: boolean; otherCodes?: string[];
  serial: string; code: string; serialAssigned: boolean; salePrice: number | null; shortName?: string | null;
  unitName: string; categoryName: string; subCategoryName: string | null;
  brandName: string | null;
  model?: { name: string; parentId: string | null };
};
/** A category or sub category the sheet names that is added when the import runs. */
/** A category already here that the paste uses, and how its products are tracked. */
type UsedCategory = { id: string; name: string; rows: number; identity: string; was: string; guess: string; auto: boolean };
type NewGroup = { kind: "category" | "subcategory" | "option"; name: string; parent?: string; identity?: "IMEI" | "SERIAL" | "NONE"; existingParent?: boolean };

type Plan = {
  rows: PlannedRow[];
  missing: Registrable[];
  errors: Issue[];
  warnings: Issue[];
  summary: { rows: number; newItems: number; existingItems: number; samePhones?: number };
};

type Source = { content: string; format: "csv" | "xlsx" | "tsv"; name: string; looks?: [string, string][] };

/**
 * A paste's one-cell rows with their look (Excel's style class, or inline style), in order.
 * Text alone loses the old report's formatting: bold black category, blue sub category.
 */
function headingLooksOf(html: string): [string, string][] {
  if (!html) return [];
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.querySelectorAll("tr")].flatMap((tr): [string, string][] => {
    const cells = [...tr.querySelectorAll("td, th")].filter((c) => c.textContent?.trim());
    if (cells.length !== 1) return [];
    const c = cells[0], inner = c.querySelector("[style], [class], font, b, u");
    return [[(c.textContent ?? "").replace(/\s+/g, " ").trim(),
      `${c.className}|${c.getAttribute("style") ?? ""}|${inner ? inner.outerHTML.replace(/>[\s\S]*$/, ">") : ""}`]];
  });
}
type AiField = (typeof AI_FIELDS)[number];
type Target = { name: string; known: Record<string, string> };

/** The sheet as tab-separated text, the way the server reads a paste back. */
const toTsv = (rows: string[][]) => rows.map((r) => r.map((c) => {
  const v = String(c ?? "").replace(/[\t\r\n]+/g, " ");
  return v.includes('"') ? `"${v.replace(/"/g, '""')}"` : v;
}).join("\t")).join("\n");

/** The heading row of the last paste, kept in this browser (owner 2026-12-17: paste one category at a time). */
const LAST_HEADER = "item-import.last-header";
const lastHeader = (): string[] | undefined => {
  try { const v = JSON.parse(localStorage.getItem(LAST_HEADER) ?? "null"); return Array.isArray(v) ? v : undefined; } catch { return undefined; }
};

/** Names per AI request, and requests at once: a 4,000-row list moves in small steps with a bar, never one long wait. */
const AI_BATCH = 40;
const AI_LANES = 6;

/** The request never got an answer: the internet dropped. Chrome says "Failed to fetch", Safari "Load failed". */
const noAnswer = (e: unknown) => e instanceof TypeError && /fetch|load failed|network/i.test(e.message);

/** Checking only reads, so a lost connection is asked once more before anybody is told. */
const preview: typeof previewItemImport = (...a) => previewItemImport(...a).catch(async (e) => {
  if (!noAnswer(e)) throw e;
  await new Promise((r) => setTimeout(r, 2000));
  return previewItemImport(...a);
});

export function ItemImport({ action, serials }: {
  /** Off: nothing here is tracked by IMEI or serial number, so nothing is asked. */ serials: boolean;
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
}) {
  const t = useTranslations("itemImport");
  const c = useTranslations("common");
  const [state, formAction, posting] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state);
  /** What was uploaded or pasted, kept for "Undo AI guesses". */
  const [source, setSource] = useState<Source | null>(null);
  const filename = source?.name ?? "";
  /** The sheet as the server read it, with any AI guesses and changes since: what is checked and imported. */
  const [sheet, setSheetState] = useState<string[][] | null>(null);
  /** The same sheet, for the AI, which finishes later and must write onto the sheet as it is by then (a "Use …" clicked meanwhile included). */
  const sheetRef = useRef<string[][] | null>(null);
  const setSheet = (next: string[][] | null) => { sheetRef.current = next; setSheetState(next); };
  /** Which read the AI's answers belong to: a new file or Undo makes older answers stale. */
  const runRef = useRef(0);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [newGroups, setNewGroups] = useState<NewGroup[]>([]);
  const [usedCats, setUsedCats] = useState<UsedCategory[]>([]);
  const [choices, setChoices] = useState<Record<AiField, string[]> | null>(null);
  /** Cells the AI filled, as "row|field" (row counted as the preview counts it). */
  const [aiCells, setAiCells] = useState<Set<string>>(new Set());
  const [aiProgress, setAiProgress] = useState<{ done: number; total: number } | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [picked, setPicked] = useState(false);
  const [gettingTemplate, startTemplate] = useTransition();
  // Counters, not transitions: React keeps every async transition pending while
  // any is, so the AI's calls would hold "Checking…" and these buttons until it ends.
  const [adding, setAdding] = useState(0);
  const [checks, setChecks] = useState(0);
  const addingBrands = adding > 0, checking = checks > 0;
  const showError = (e: unknown) => setReadError(noAnswer(e) ? t("noAnswer") : e instanceof Error ? e.message : String(e));
  const startBrands = (fn: () => Promise<void>) => { setAdding((n) => n + 1); void fn().catch(showError).finally(() => setAdding((n) => n - 1)); };
  const startChecking = (fn: () => Promise<void>) => { setChecks((n) => n + 1); void fn().catch(showError).finally(() => setChecks((n) => n - 1)); };
  const [pendingName, setPendingName] = useState<string | null>(null);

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
        const { base64 } = await itemImportTemplate(undefined, "xlsx");
        const bytes = Uint8Array.from(atob(base64 ?? ""), (c) => c.charCodeAt(0));
        save(
          new Blob([bytes], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
          "item-import-template.xlsx"
        );
      } catch (e) {
        showError(e);
      }
    });
  }

  /** Read and checked by the server; `ask` lets the AI fill what the sheet left blank, once per upload. */
  function read(u: Source, ask: boolean) {
    const run = ++runRef.current;
    setAiProgress(null);
    setPlan(null);
    setSheet(null);
    setAiCells(new Set());
    setAiError(null);
    setReadError(null);
    startChecking(async () => {
      try {
        const res = await preview(u.content, u.name, u.format, undefined, u.looks, lastHeader(), track);
        // Remembered on this computer: the next category, copied without its heading row, reads the same way.
        if (res.pastedHeader) try { localStorage.setItem(LAST_HEADER, JSON.stringify(res.pastedHeader)); } catch { /* private mode */ }
        setPlan(res.plan as unknown as Plan);
        setNewGroups(res.newGroups);
        setUsedCats(res.used);
        setSheet(res.sheet);
        setChoices(res.choices);
        // Not awaited: the AI works with its own bar while the buttons stay usable.
        if (ask && res.ai.length) void fillWithAi(res.ai, run);
      } catch (e) {
        showError(e);
      }
    });
  }

  function onPick(u: Source) {
    setSource(u);
    setPicked(true);
    read(u, true);
  }

  /** The sheet checked again after a change on this screen. Its headings are already settled, so the column matcher is not asked again. */
  function recheck(next = sheet, tr = track) {
    if (!next) return;
    setSheet(next);
    startChecking(async () => {
      try {
        const res = await preview(toTsv(next), filename, "tsv", next[0], undefined, undefined, tr);
        setPlan(res.plan as unknown as Plan);
        setNewGroups(res.newGroups);
        setUsedCats(res.used);
        setSheet(res.sheet);
      } catch (e) {
        showError(e);
      }
    });
  }

  /**
   * The AI's category, sub category and brand for every name the sheet left
   * them blank on, in batches, then written into blank cells only, each
   * marked so a person sees which values are guesses.
   */
  async function fillWithAi(targets: Target[], run: number) {
    const queue: Target[][] = [];
    for (let i = 0; i < targets.length; i += AI_BATCH) queue.push(targets.slice(i, i + AI_BATCH));
    const guesses = new Map<string, string[]>();
    let done = 0, failed = 0, lastError = "";
    setAiProgress({ done, total: targets.length });
    await Promise.all(Array.from({ length: AI_LANES }, async () => {
      for (let batch = queue.shift(); batch && run === runRef.current; batch = queue.shift()) {
        try {
          const ask = async () => {
            const res = await fetch("/api/items/ai-guess", {
              method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: batch }),
            });
            const body = await res.json().catch(() => ({ error: `The AI is not answering (${res.status}).` }));
            if (!res.ok) throw new Error(body.error);
            return body.rows as string[][];
          };
          // Once more on a failed answer: the model now and then returns broken JSON for a batch.
          const g = await ask().catch(ask);
          batch.forEach((it, k) => guesses.set(it.name, g[k]));
        } catch (e) {
          failed += batch.length;
          lastError = e instanceof Error ? e.message : String(e);
        }
        done += batch.length;
        setAiProgress({ done, total: targets.length });
      }
    }));
    if (run !== runRef.current) return;
    setAiProgress(null);
    if (failed) setAiError(t("aiFailed", { n: failed, error: lastError }));
    const base = sheetRef.current;
    if (!base) return;

    const head = [...base[0]];
    for (const f of AI_FIELDS) if (!head.includes(f)) head.push(f);
    const nameAt = head.indexOf("Stock Name");
    const marks = new Set<string>();
    const next = [head, ...base.slice(1).map((r, i) => {
      const row = head.map((_, k) => r[k] ?? "");
      const g = guesses.get(row[nameAt]?.trim() ?? "");
      if (g) AI_FIELDS.forEach((f, k) => {
        const at = head.indexOf(f);
        if (!row[at].trim() && g[k]) { row[at] = g[k]; marks.add(`${i + 2}|${f}`); }
      });
      return row;
    })];
    setAiCells(marks);
    if (!marks.size && !failed) setAiError(t("aiNothing"));
    if (marks.size) recheck(next);
  }

  /** One cell changed by hand: no longer a guess. */
  function setCell(row: number, field: AiField, value: string) {
    if (!sheet) return;
    const at = sheet[0].indexOf(field);
    const next = sheet.map((r, i) => (i === row - 1 ? r.map((c, k) => (k === at ? value : c)) : r));
    setAiCells((m) => { const n = new Set(m); n.delete(`${row}|${field}`); return n; });
    setEditing(null);
    recheck(next);
  }

  /** A name that is a near miss of one already here, swapped for that one wherever the sheet uses it. */
  function swapToExisting(m: Registrable) {
    if (!sheet || !m.similarTo) return;
    const field = m.kind === "category" ? "Category" : m.kind === "subcategory" ? "Sub Category" : "Brand";
    const at = sheet[0].indexOf(field), catAt = sheet[0].indexOf("Category");
    const same = (a = "", b = "") => a.trim().toLowerCase() === b.trim().toLowerCase();
    recheck(sheet.map((r, i) => i === 0 || !same(r[at], m.name) || (m.parent && !same(r[catAt], m.parent))
      ? r : r.map((c, k) => (k === at ? m.similarTo! : c))));
  }

  /** A new category's tracking: the guess from its name until someone picks another. */
  type Track = "IMEI" | "SERIAL" | "NONE";
  const [track, setTrack] = useState<Record<string, Track>>({});
  const trackOf = (m: { name: string; identity?: Track }): Track => track[m.name] ?? m.identity ?? "NONE";
  /** Tracking decides how a phone row is read (IMEI model + variants), so the sheet is checked again. */
  const retrack = (name: string, v: Track | null) => {
    const { [name]: _, ...rest } = track;
    const tr = v ? { ...rest, [name]: v } : rest;
    setTrack(tr); recheck(sheet, tr);
  };
  /** A phone category set to be counted: its phones would come in and be sold with no IMEI asked. */
  const uncounted = (u: UsedCategory) => u.identity === "NONE" && u.guess !== "NONE";
  /** New names by the category they sit in: new categories first, then existing ones gaining a sub category. */
  const newByParent = useMemo(() => {
    const out = new Map<string, { group?: NewGroup; subs: string[] }>();
    for (const g of newGroups.filter((x) => x.kind !== "option")) {
      const k = g.kind === "category" ? g.name : g.parent!;
      const e = out.get(k) ?? { subs: [] };
      if (g.kind === "category") e.group = g; else e.subs.push(g.name);
      out.set(k, e);
    }
    return [...out];
  }, [newGroups]);
  /** New RAM / storage sizes by attribute: Memory → 6 GB, 12 GB. */
  const newOptions = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const g of newGroups) if (g.kind === "option") out.set(g.parent!, [...(out.get(g.parent!) ?? []), g.name]);
    return [...out];
  }, [newGroups]);

  function register(entries: Registrable[]) {
    setPendingName(entries.length === 1 ? entries[0].name : "*all*");
    startBrands(async () => {
      setReadError(null);
      const res = await createMissingMasterData(
        entries.map((e) => ({ kind: e.kind, name: e.name, parent: e.parent, identity: e.kind === "category" ? trackOf(e) : undefined }))
      );
      setPendingName(null);
      if (!res.ok) { setReadError(res.error); return; }
      recheck();
    });
  }

  /** Problems in the rows themselves; a name still to register is listed further down instead. */
  const fixErrors = useMemo(() => plan?.errors.filter((e) => !e.register) ?? [], [plan]);
  const fixRows = useMemo(() => new Set(fixErrors.map((e) => e.row).filter((r) => r > 1)), [fixErrors]);
  /** An old list's broken rows (no name, a code with a stray dot) left out, so the rest can go in now. */
  function leaveOut() {
    if (!sheet || !fixRows.size) return;
    const keep = sheet.map((_, i) => i).filter((i) => i === 0 || !fixRows.has(i + 1));
    const rowNo = new Map(keep.map((i, k) => [i + 1, k + 1]));
    setAiCells((prev) => new Set([...prev].flatMap((key) => {
      const [r, f] = key.split("|"); const n = rowNo.get(Number(r));
      return n ? [`${n}|${f}`] : [];
    })));
    recheck(keep.map((i) => sheet[i]));
  }

  const blocked = !plan || plan.errors.length > 0 || plan.rows.length === 0 || aiProgress !== null;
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
            {picked && (
              <div className="pimp-pasted-bar">
                <ClipboardPaste size={16} aria-hidden="true" />
                <strong>{filename}</strong>
                <button type="button" className="ghost tiny" disabled={checking}
                  onClick={() => { runRef.current++; setAiProgress(null); setPicked(false); setPlan(null); setNewGroups([]); setUsedCats([]); setSource(null); setSheet(null); setAiCells(new Set()); setAiError(null); setReadError(null); }}>
                  {t("pasteAgain")}
                </button>
              </div>
            )}
            {!picked && <PasteBox busy={checking} onRead={(text, looks) => onPick({ content: text, format: "tsv", name: t("pastedName"), looks })} />}
            {!picked && (
              <p className="page-sub" style={{ marginTop: "0.75rem" }}>
                {t("templateLine")}{" "}
                <button type="button" className="linkish" onClick={downloadTemplate} disabled={gettingTemplate}>
                  {gettingTemplate ? t("preparing") : t("downloadExcel")}
                </button>
              </p>
            )}
            {checking && <p className="page-sub">{t("checking")}</p>}
            {readError && (
              <div className="alert">
                {readError}{" "}
                {source && !checking && <button type="button" className="linkish" onClick={() => (sheet ? recheck() : read(source, true))}>{t("tryAgain")}</button>}
              </div>
            )}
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
                {plan.summary.samePhones ? ` ${t("samePhones", { n: plan.summary.samePhones })}` : ""}
              </span>
            </div>

            {/* First, always (owner, 2026-12-23): IMEI or counted decides what every later screen asks for. */}
            {usedCats.length > 0 && (
              <div className="card-body">
                <details className="pimp-panel" data-tone={usedCats.some(uncounted) ? "warn" : "ok"} open={usedCats.length <= FOLD_AT || usedCats.some(uncounted)}>
                  <summary className="pimp-panel-head">
                    <ChevronRight size={16} className="pimp-fold" aria-hidden="true" />
                    <span className="pimp-panel-dot" aria-hidden="true" />
                    <strong>{t("trackTitle")}</strong>
                  </summary>
                  <ul className="pimp-panel-list">
                    {usedCats.map((u) => (
                      <li key={u.id} className="pimp-panel-row">
                        <div className="pimp-panel-main">
                          <span className="pimp-panel-name">{u.name}</span>
                          <span className="pimp-panel-meta">{t("trackRows", { n: u.rows })}</span>
                          {uncounted(u) && <span className="pimp-track-note" role="alert">{u.guess === "IMEI" ? t("trackWarnImei") : t("trackWarnSerial")}</span>}
                          {u.identity !== u.was && <span className="pimp-track-note ok">{u.auto && `${u.identity === "IMEI" ? t("trackAutoImei") : t("trackAutoSerial")} `}{t("trackChanged", { name: u.name })}</span>}
                        </div>
                        <div className="pimp-panel-side">
                          <label className="pimp-track">
                            {t("trackedBy")}
                            <select value={u.identity} disabled={checking || posting || aiProgress !== null}
                                    onChange={(e) => retrack(u.name, e.target.value === "OPTIONAL" ? null : e.target.value as Track)}>
                              <option value="IMEI">{t("trackImei")}</option>
                              <option value="SERIAL">{t("trackSerial")}</option>
                              {u.was === "OPTIONAL" && <option value="OPTIONAL">{t("trackOptional")}</option>}
                              <option value="NONE">{t("trackQty")}</option>
                            </select>
                          </label>
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
              </div>
            )}

            {(aiProgress || aiCells.size > 0 || aiError) && (
              <div className="card-body ai-bar" role="status">
                <Sparkles size={16} aria-hidden="true" />
                {aiProgress ? (
                  <>
                    <span>{t("aiFilling", { done: aiProgress.done.toLocaleString("en-US"), total: aiProgress.total.toLocaleString("en-US") })}</span>
                    <progress value={aiProgress.done} max={aiProgress.total} aria-label={t("aiFillingShort")} />
                  </>
                ) : (
                  <>
                    {aiCells.size > 0 && <span>{t("aiDone", { n: aiCells.size.toLocaleString("en-US") })}</span>}
                    {aiError && <span style={{ color: "var(--warn)" }}>{aiError}</span>}
                    {source && <button type="button" className="ghost tiny" disabled={checking} onClick={() => read(source, false)}>{t("aiUndo")}</button>}
                  </>
                )}
              </div>
            )}

            {/* Three calm panels, one look: a dot says how much it matters (2026-12-17, owner: the red box was scary). */}
            {(fixErrors.length > 0 || plan.missing.length > 0 || newGroups.length > 0) && (
              <div className="card-body">
                {fixErrors.length > 0 && (
                  <details className="pimp-panel" data-tone="bad" open={fixErrors.length <= FOLD_AT}>
                    <summary className="pimp-panel-head">
                      <ChevronRight size={16} className="pimp-fold" aria-hidden="true" />
                      <span className="pimp-panel-dot" aria-hidden="true" />
                      <strong>{t("toFix", { n: fixErrors.length })}</strong>
                      {fixRows.size > 0 && (
                        <span className="pimp-panel-act">
                          <button type="button" className="ghost tiny" onClick={(e) => { e.preventDefault(); leaveOut(); }} disabled={checking}>
                            {t("leaveOut", { n: fixRows.size })}
                          </button>
                        </span>
                      )}
                    </summary>
                    <ul className="pimp-panel-list">
                      {fixErrors.slice(0, 200).map((e, i) => (
                        <li key={i} className="pimp-panel-row">
                          <div className="pimp-panel-main">
                            <span className="pimp-panel-name">{e.message}</span>
                            <span className="pimp-panel-meta">{t("rowOne", { n: e.row })}</span>
                          </div>
                        </li>
                      ))}
                      {fixErrors.length > 200 && (
                        <li className="pimp-panel-row pimp-panel-meta">{t("andMoreFix", { n: fixErrors.length - 200 })}</li>
                      )}
                    </ul>
                  </details>
                )}

                {plan.missing.length > 0 && (
                  <details className="pimp-panel" data-tone="warn" open={plan.missing.length <= FOLD_AT}>
                    <summary className="pimp-panel-head">
                      <ChevronRight size={16} className="pimp-fold" aria-hidden="true" />
                      <span className="pimp-panel-dot" aria-hidden="true" />
                      <strong>{t("missingTitle", { n: plan.missing.length })}</strong>
                      {/* One name: its own Add is the only button. */}
                      {plan.missing.length > 1 && (
                        <span className="pimp-panel-act">
                          <button type="button" className="tiny" onClick={(e) => { e.preventDefault(); register(plan.missing); }} disabled={addingBrands || checking}>
                            {addingBrands && pendingName === "*all*" ? t("adding") : t("addAll", { n: plan.missing.length })}
                          </button>
                        </span>
                      )}
                    </summary>
                    <ul className="pimp-panel-list">
                      {(["category", "subcategory", "brand", "option"] as const).flatMap((kind) => {
                        const group = plan.missing.filter((m) => m.kind === kind);
                        if (group.length === 0) return [];
                        const label = kind === "category" ? t("kindCategory") : kind === "subcategory" ? t("kindSub")
                          : kind === "brand" ? t("kindBrand") : t("kindOption");
                        return [
                          <li key={`l-${kind}`} className="pimp-panel-label">{label}</li>,
                          ...group.map((m) => (
                            <li key={`${m.kind}-${m.parent ?? ""}-${m.name}`} className="pimp-panel-row">
                              <div className="pimp-panel-main">
                                <span className="pimp-panel-name">{m.name}</span>
                                {m.parent && <span className="pimp-panel-muted">{t("underParent", { parent: m.parent })}</span>}
                                <span className="pimp-panel-meta">
                                  {m.rows.length === 1
                                    ? t("rowOne", { n: m.rows[0] })
                                    : t("rowsMany", { n: m.rows.length, list: `${m.rows.slice(0, 6).join(", ")}${m.rows.length > 6 ? "…" : ""}` })}
                                </span>
                              </div>
                              <div className="pimp-panel-side">
                                {/* The case worth stopping on: a name a keystroke away from one already here is usually the same thing. */}
                                {m.similarTo && <span className="pimp-similar">{t("looksLike", { name: m.similarTo })}</span>}
                                {serials && m.kind === "category" && (
                                  <label className="pimp-track">
                                    {t("trackedBy")}
                                    <select value={trackOf(m)} disabled={addingBrands || checking}
                                            onChange={(e) => setTrack((p) => ({ ...p, [m.name]: e.target.value as Track }))}>
                                      <option value="IMEI">{t("trackImei")}</option>
                                      <option value="SERIAL">{t("trackSerial")}</option>
                                      <option value="NONE">{t("trackQty")}</option>
                                    </select>
                                  </label>
                                )}
                                {m.similarTo && (
                                  <button type="button" className="tiny" onClick={() => swapToExisting(m)} disabled={addingBrands || checking}>
                                    {t("useExisting", { name: m.similarTo })}
                                  </button>
                                )}
                                <button type="button" className={m.similarTo ? "ghost tiny" : "tiny"} onClick={() => register([m])} disabled={addingBrands || checking}>
                                  {addingBrands && pendingName === m.name ? t("adding") : t("add")}
                                </button>
                              </div>
                            </li>
                          )),
                        ];
                      })}
                    </ul>
                  </details>
                )}

                {newGroups.length > 0 && (
                  <details className="pimp-panel" data-tone="ok" open={newByParent.length + newOptions.length <= FOLD_AT}>
                    <summary className="pimp-panel-head">
                      <ChevronRight size={16} className="pimp-fold" aria-hidden="true" />
                      <span className="pimp-panel-dot" aria-hidden="true" />
                      <strong>{t("newOnImport", { n: newGroups.length })}</strong>
                    </summary>
                    <ul className="pimp-panel-list">
                      {newByParent.map(([name, e]) => (
                        <li key={name} className="pimp-panel-row">
                          <div className="pimp-panel-main">
                            {e.subs.length > 0 ? (
                              <details className="pimp-sub">
                                <summary>
                                  <ChevronRight size={14} className="pimp-fold" aria-hidden="true" />
                                  <span className="pimp-panel-name">{name}</span>
                                  {!e.group && <span className="pimp-panel-muted"> · {t("existingCat")}</span>}
                                  <span className="pimp-panel-muted"> · {t("subsCount", { n: e.subs.length })}</span>
                                </summary>
                                <div className="pimp-chips">{e.subs.map((x) => <span key={x} className="pimp-chip">{x}</span>)}</div>
                              </details>
                            ) : (
                              <span className="pimp-panel-name">{name}</span>
                            )}
                          </div>
                          {serials && e.group && (
                            <div className="pimp-panel-side">
                              <label className="pimp-track">
                                {t("trackedBy")}
                                <select value={trackOf(e.group)} disabled={checking || posting}
                                        onChange={(ev) => retrack(name, ev.target.value as Track)}>
                                  <option value="IMEI">{t("trackImei")}</option>
                                  <option value="SERIAL">{t("trackSerial")}</option>
                                  <option value="NONE">{t("trackQty")}</option>
                                </select>
                              </label>
                            </div>
                          )}
                        </li>
                      ))}
                      {newOptions.map(([attr, list]) => (
                        <li key={`o-${attr}`} className="pimp-panel-row">
                          <div className="pimp-panel-main">
                            <span className="pimp-panel-name">{attr}</span>
                            <span className="pimp-panel-meta">{list.join(", ")}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}

            {plan.rows.length > 0 && (
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t("colRow")}</th>
                      <th>{t("colCode")}</th>
                      {used((r) => r.barcode) && <th>{t("colBarcode")}</th>}
                      <th>{t("colStockName")}</th>
                      {used((r) => r.shortName) && <th>{t("colShort")}</th>}
                      <th>{t("colCategory")}</th>
                      {used((r) => r.subCategoryName) && <th>{t("colSub")}</th>}
                      {used((r) => r.brandName) && <th>{t("colBrand")}</th>}
                      <th>{t("colUnit")}</th>
                      {used((r) => r.salePrice !== null) && <th className="r">{t("colPrice")}</th>}
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {plan.rows.map((r) => {
                      // A guessed cell: marked, and a click turns it into a choice of this shop's names.
                      const mark = (field: AiField, value: string | null) => {
                        const key = `${r.row}|${field}`;
                        if (!aiCells.has(key)) return null;
                        if (editing === key && choices) {
                          const list = choices[field].includes(value ?? "") || !value ? choices[field] : [value, ...choices[field]];
                          return (
                            <SearchSelect autoFocus aria-label={t("aiChange", { field })} value={value ?? ""} style={{ width: "auto", display: "inline-block" }}
                                    onChange={(e) => setCell(r.row, field, e.target.value)} onBlur={() => setEditing(null)}>
                              {field !== "Category" && <option value="">—</option>}
                              {list.map((v) => <option key={v} value={v}>{v}</option>)}
                            </SearchSelect>
                          );
                        }
                        return (
                          <button type="button" className="ai-mark" title={t("aiMark")} aria-label={t("aiChange", { field })}
                                  onClick={() => setEditing(key)} disabled={checking}>
                            <Sparkles size={12} aria-hidden="true" />
                          </button>
                        );
                      };
                      return (
                      <tr key={r.row}>
                        <td className="code">{r.row}</td>
                        <td className="code">
                          <strong>{r.code}</strong>
                          {r.serialAssigned && <div className="subline" style={{ color: "var(--muted)" }}>{t("assigned")}</div>}
                          {r.otherCodes && <div className="subline" style={{ color: "var(--muted)" }}>{t("alsoCodes", { codes: r.otherCodes.join(", ") })}</div>}
                        </td>
                        {used((x) => x.barcode) && <td className="code">{r.barcode || "—"}</td>}
                        <td className="wrap">{r.name}{r.model && <div className="subline">{t("variantOf", { model: r.model.name })}</div>}
                          {r.counted && <div className="subline">{t("countedRow")}</div>}</td>
                        {used((x) => x.shortName) && <td className="wrap" style={{ color: "var(--muted)" }}>{r.shortName ?? "—"}</td>}
                        <td style={{ color: "var(--muted)" }}>
                          {r.categoryName}{mark("Category", r.categoryName)}
                        </td>
                        {used((x) => x.subCategoryName) && (
                          <td style={{ color: "var(--muted)" }}>{r.subCategoryName ?? "—"}{mark("Sub Category", r.subCategoryName)}</td>
                        )}
                        {used((x) => x.brandName) && <td style={{ color: "var(--muted)" }}>{r.brandName ?? "—"}{mark("Brand", r.brandName)}</td>}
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
                            {r.isNew ? t("pillNew") : r.hidden ? t("pillBack") : t("pillExisting")}
                          </span>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {(notes.length > 0 || readAs.length > 0) && (
              <div className="card-body" style={{ paddingTop: 0 }}>
                {/* Folded: nothing here stops the import (2026-12-17, owner: less to read). */}
                <details className="moredetails">
                  <summary>{t("notes", { n: notes.length + (readAs.length ? 1 : 0) })}</summary>
                  <ul className="page-sub" style={{ margin: "0.5rem 0 0", paddingLeft: "1.1rem" }}>
                    {readAs.length > 0 && <li>{t("readAs")}: {readAs.map((w) => `${w.column} → ${w.readAs}`).join(", ")}</li>}
                    {notes.slice(0, 50).map((w, i) => (
                      <li key={i}>{w.row > 1 && <>{t("colRow")} {w.row}: </>}{w.message}</li>
                    ))}
                    {notes.length > 50 && <li>{t("andMore", { n: notes.length - 50 })}</li>}
                  </ul>
                </details>
              </div>
            )}

            <form action={formAction} className="form">
              {/* The sheet exactly as previewed, guesses and changes included; the server checks it again before writing. */}
              <input type="hidden" name="csv" value={sheet ? toTsv(sheet) : ""} />
              <input type="hidden" name="format" value="tsv" />
              <input type="hidden" name="tracking" value={JSON.stringify(Object.fromEntries([
                ...newGroups.filter((g) => g.kind === "category").map((g) => [g.name, trackOf(g)]),
                ...usedCats.filter((u) => u.identity !== "OPTIONAL").map((u) => [u.name, u.identity])]))} />
              <input type="hidden" name="filename" value={filename} />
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

const COLS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** A panel with more rows than this starts folded. */
const FOLD_AT = 5;
const SHOW = 200;

/**
 * Cells pasted from Excel, shown as the sheet they came from before anything
 * is read, as the invoice import does. A row with one cell filled is a
 * report's category or sub category heading, and is shown as one.
 */
function PasteBox({ busy, onRead }: { busy: boolean; onRead: (text: string, looks: [string, string][]) => void }) {
  const t = useTranslations("itemImport");
  const [text, setText] = useState("");
  const [looks, setLooks] = useState<[string, string][]>([]);
  const rows = useMemo(() => splitTsv(text).filter((r) => r.some((c) => c.trim())), [text]);
  // Rows with more than one cell filled, less a heading row: about the products the paste carries.
  const products = useMemo(() => Math.max(0, rows.filter((r) => r.filter((c) => c.trim()).length > 1).length - 1), [rows]);
  const tooMany = products > PASTE_MAX;
  const width = Math.min(COLS.length, Math.max(0, ...rows.slice(0, SHOW).map((r) => {
    let w = r.length; while (w > 0 && !r[w - 1].trim()) w--; return w;
  })));

  if (!text) {
    return (
      <label className="pimp-paste" style={{ marginTop: "0.75rem" }}>
        <ClipboardPaste size={26} aria-hidden="true" />
        <span className="pimp-paste-t">{t("pasteTitle")}</span>
        <span className="hint">{t("pasteHint")}</span>
        <span className="hint">{t("columnsGuide")}</span>
        <textarea aria-label={t("pasteTitle")} value="" onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            e.preventDefault();
            setText(e.clipboardData.getData("text/plain"));
            setLooks(headingLooksOf(e.clipboardData.getData("text/html")));
          }} />
      </label>
    );
  }

  return (
    <div className="pimp-pasted" style={{ marginTop: "0.75rem" }}>
      <div className="pimp-pasted-bar">
        <strong>{t("pastedRows", { n: rows.length.toLocaleString("en-US") })}</strong>
        {rows.length > SHOW && <span className="subline">{t("shownFirst", { n: SHOW })}</span>}
        <button type="button" className="ghost tiny" onClick={() => { setText(""); setLooks([]); }} disabled={busy}>{t("clear")}</button>
      </div>
      <div className="pimp-sheet-wrap">
        <table className="pimp-sheet">
          <thead><tr><th />{COLS.slice(0, width).split("").map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>
            {rows.slice(0, SHOW).map((r, i) => r.filter((c) => c.trim()).length === 1 && i > 0 ? (
              <tr key={i} className="pimp-band"><th>{i + 1}</th><td colSpan={width}>{r.find((c) => c.trim())}</td></tr>
            ) : (
              <tr key={i}>
                <th>{i + 1}</th>
                {Array.from({ length: width }, (_, k) => <td key={k}>{(r[k] ?? "").trim()}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="pimp-pasted-foot">
        {tooMany && <p className="alert">{t("tooMany", { n: products.toLocaleString("en-US"), max: PASTE_MAX.toLocaleString("en-US") })}</p>}
        <button type="button" onClick={() => onRead(text, looks)} disabled={busy || rows.length < 2 || tooMany}>
          {busy ? t("reading") : t("readRows", { n: Math.max(0, rows.length - 1).toLocaleString("en-US") })}
        </button>
      </div>
    </div>
  );
}
