"use client";

import { Fragment, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { csvCell } from "@/lib/csv";
import { useRouter } from "next/navigation";
import { Columns3, ChevronDown, ChevronLeft, ChevronRight, Search, Download, SlidersHorizontal, X } from "lucide-react";
import { DateFilter, dateWindow, ANY_DATE, type DateRange } from "./date-filter";
import { useTranslations } from "next-intl";
import { useSuggest, type Suggestion } from "./search-suggest";

export type Column = {
  key: string;
  label: string;
  sortable?: boolean;
  align?: "r";
  /** A heading shared with the columns beside it: "On hand" over CTN, BOX and loose. */
  group?: string;
};

/** One dropdown above the table: pick a value and only rows carrying it stay. */
export type Filter = {
  key: string;
  /** What the "everything" option says — "All warehouses", "All statuses". */
  allLabel: string;
  options: { value: string; label: string }[];
  /** What the active-filter chip calls it — "Region". Defaults to allLabel. */
  label?: string;
  /** Kept under "More filters" rather than on the bar. */
  more?: boolean;
  /** Several values at once (2026-11-25): a searchable checklist, the values
   *  joined by commas in f_<key>. Values must not hold a comma (ids do not). */
  multi?: boolean;
};

/** A row's facet against a filter's value: equal, or one of a multi filter's comma-joined values. */
export const facetMatches = (want: string, have: string | undefined) =>
  want === have || (want.includes(",") && have !== undefined && want.split(",").includes(have));

/** A field that exists only in the export — never on screen, never hideable. */
export type CsvExtra = { key: string; label: string };

export type DataRow = {
  key: string;
  /** Combined lowercase-searchable text for this row. */
  searchText: string;
  /** Value per filter key, matched against the dropdown selection. */
  facet?: Record<string, string>;
  /** Sort value per sortable column key. */
  sort?: Record<string, string | number>;
  /**
   * This row's exportable values, keyed by column key — not a positional
   * array. Keyed, because the export follows the columns that are on screen,
   * and a hidden column has to be able to drop out of the file without every
   * value after it shifting one place left. Keys with no matching column are
   * export-only fields; declare them in `csvExtra` to give them a heading.
   */
  csv?: Record<string, string | number | null>;
  /** The row already rendered as a <tr> — a Server Component page renders
   *  its own markup exactly as before; this component never touches it. */
  node: React.ReactNode;
};

const PAGE_SIZES = [10, 20, 50, 100];


/**
 * Search, sort, choose columns and page for an already-fetched list, entirely
 * client-side — these pages are small master-data/document lists, not paged
 * reports, so there's nothing worth a server round trip for.
 *
 * Rows arrive pre-rendered (DataRow.node) with plain searchText/sort data
 * alongside, rather than as callbacks — a Server Component page can hand a
 * Client Component already-rendered JSX and plain data, but not a function;
 * React has no way to serialize a closure across that boundary (only a
 * "use server" action gets special handling), so renderRow/getSearchText/
 * getSortValue callbacks would crash in production even though they type-
 * check fine locally with no DATABASE_URL to actually exercise the render.
 *
 * That same opacity is why hiding a column is done in CSS rather than by not
 * rendering a cell: this component owns the headings and knows nothing about
 * what is inside a row, so it hides the nth cell of every row instead of
 * dropping one. A generated rule, scoped to this table alone.
 */
export function DataTable({
  rows,
  columns,
  searchPlaceholder,
  suggest,
  initialQuery,
  defaultSort,
  emptyLabel,
  footer,
  footerCells,
  csvHeader,
  csvFilename,
  csvExtra = [],
  filters = [],
  tableClassName,
  storageKey,
  defaultPageSize = 10,
  dateKey = "posting_date",
  defaultHidden = [],
  initialFilters = {},
  toolbarStart,
  toolbarEnd,
  server,
}: {
  /**
   * The rows are one page the server already searched, filtered, sorted and
   * cut — for a list too long to send whole. The controls look the same and
   * write their state to the URL (q, f_<key>, sort, dir, page, size) instead
   * of filtering here; the page reads it back and sends the next page.
   */
  server?: {
    total: number; page: number; pageSize: number; q: string;
    sort: { key: string; dir: "asc" | "desc" } | null; filters: Record<string, string>;
    /** The date window in force, read back from dp, dfrom and dto. */
    dates?: DateRange;
  };
  /** Controls of the page's own, placed in this table's bar: after the search
   *  (a warehouse, a scope) and at its far end (a view switch). */
  toolbarStart?: React.ReactNode;
  toolbarEnd?: React.ReactNode;
  /** Filter values to start from, for a link that means "only these". */
  initialFilters?: Record<string, string>;
  /** Columns hidden until someone shows them; a saved choice wins. */
  defaultHidden?: string[];
  rows: DataRow[];
  columns: Column[];
  searchPlaceholder?: string;
  /** Codes and names offered while typing, as the product search does; picking one searches for it. */
  suggest?: Suggestion[];
  /** Pre-fills the search box, for a link that means one row. */
  initialQuery?: string;
  /** Narrowing by a column's value, beside the search box. A filter whose
   *  options are all one value is not offered — a dropdown with nothing to
   *  choose is furniture. */
  filters?: Filter[];
  defaultSort?: { key: string; dir: "asc" | "desc" };
  emptyLabel?: string;
  /** Unused now the header comes from the column labels; kept so a caller
   *  passing it is not silently ignored. */
  csvHeader?: string[];
  csvFilename?: string;
  /** Export-only fields, appended after the visible columns. */
  csvExtra?: CsvExtra[];
  /**
   * Rendered as <tfoot>, on the unfiltered/unsorted totals — a search that
   * hides rows shouldn't change a grand total. A table using this cannot also
   * offer a column picker: the row's colSpans are written for every column,
   * and JSX handed over from a Server Component arrives here as something
   * React will render but `isValidElement` rejects — so it cannot be measured
   * or re-spanned once a column goes. Use `footerCells` for a table that
   * should have the picker.
   */
  footer?: React.ReactNode;
  /**
   * The same totals row, as data rather than markup: one spanning cell on the
   * left, then a value under whichever columns carry one. Said this way the
   * row is rebuilt from whatever is visible, so hiding a column moves the
   * total with it instead of leaving it a column adrift.
   */
  footerCells?: { span: React.ReactNode; cells: Record<string, React.ReactNode> };
  /** For a table whose rows are not all the same kind — one whose rows expand,
   *  say, where the zebra striping has to be turned off because the extra
   *  <tr> shifts every stripe below it. */
  tableClassName?: string;
  /** Where this table's column choices are remembered. Without one they last
   *  until the page reloads, which is the right default for a table nobody
   *  has said belongs to a particular screen. */
  storageKey?: string;
  defaultPageSize?: number;
  /**
   * The sort key holding each row's date (milliseconds). Every document list
   * already sorts by posting_date, so the date filter appears on those by
   * itself and stays away from lists that have no dates.
   */
  dateKey?: string;
}) {
  // Seeded when a link arrives pointing at one row — "edit this item" from
  // the item's own page should land on that item, not on a list to search
  // through again. Still an ordinary search afterwards: it can be cleared.
  const dt = useTranslations("dataTable");
  const [q, setQ] = useState(server?.q ?? initialQuery ?? "");
  // Suggestions while typing (search-suggest.tsx); picking one searches for its code, or its name.
  const sug = useSuggest(q, suggest ?? [], (x) => {
    const v = x.c || x.n;
    setQ(v);
    if (server) nav({ q: v });
  });
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(server ? server.sort : defaultSort ?? null);
  const [picked, setPicked] = useState<Record<string, string>>(server?.filters ?? initialFilters);
  const router = useRouter();
  const [navigating, startNav] = useTransition();
  const typing = useRef<number | undefined>(undefined);
  /** Server mode: change the URL, keeping every other parameter; page 1 unless paging. */
  const nav = (patch: Record<string, string | null>) => {
    const u = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(patch)) { if (v) u.set(k, v); else u.delete(k); }
    if (!("page" in patch)) u.delete("page");
    const qs = u.toString();
    startNav(() => router.replace(`${window.location.pathname}${qs ? `?${qs}` : ""}`, { scroll: false }));
  };
  const [moreOpen, setMoreOpen] = useState(false);
  const [dates, setDates] = useState<DateRange>(server?.dates ?? ANY_DATE);
  // A link elsewhere on the page can set the window (the month chips, 2026-12-02): follow the address.
  const serverDates = server ? `${server.dates?.preset ?? ""}|${server.dates?.from ?? ""}|${server.dates?.to ?? ""}` : null;
  useEffect(() => { if (server) setDates(server.dates ?? ANY_DATE); }, [serverDates]); // eslint-disable-line react-hooks/exhaustive-deps
  // A server list keeps its date filter while a window is set, even one that
  // left nothing on the page: the control must stay to be widened again.
  const hasDates = useMemo(
    () => Boolean(server?.dates?.preset || server?.dates?.from || server?.dates?.to)
      || rows.some((r) => typeof r.sort?.[dateKey] === "number" && (r.sort[dateKey] as number) > 0),
    [rows, dateKey, server]);
  const [hidden, setHidden] = useState<string[]>(defaultHidden);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [page, setPageHere] = useState(1);
  const [pageSize, setSizeHere] = useState(server?.pageSize ?? defaultPageSize);
  const setPage = (n: number) => (server ? nav({ page: n > 1 ? String(n) : null }) : setPageHere(n));
  const setPageSize = (n: number) => { setSizeHere(n); if (server) nav({ size: String(n) }); };

  // A column with no heading is a control — the expand chevron, the row menu,
  // a thumbnail. There is nothing to name it by in a menu, and hiding it
  // would take a row's actions away.
  const canHideColumns = !footer || Boolean(footerCells);
  const hideable = useMemo(
    () => (canHideColumns ? columns.filter((c) => c.label.trim() !== "") : []),
    [columns, canHideColumns]);

  const rawId = useId();
  const scope = `dt-${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;

  // Read after mount, not during render: the server has no localStorage, and
  // a first render that disagreed with the HTML it hydrates is a mismatch.
  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = localStorage.getItem(`cols:${storageKey}`);
      if (saved) setHidden(JSON.parse(saved) as string[]);
    } catch {
      // Storage refused, or the value is no longer JSON. Every column shows,
      // which is the state this started in.
    }
  }, [storageKey]);

  function toggleColumn(key: string) {
    setHidden((h) => {
      const next = h.includes(key) ? h.filter((k) => k !== key) : [...h, key];
      if (storageKey) {
        try {
          localStorage.setItem(`cols:${storageKey}`, JSON.stringify(next));
        } catch {
          // The choice still applies; it just will not survive the page.
        }
      }
      return next;
    });
  }

  const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
  const visibleColumns = columns.filter((c) => !hiddenSet.has(c.key));

  /** 1-based cell positions to hide, which is what nth-child counts. */
  const hiddenPositions = columns
    .map((c, i) => (hiddenSet.has(c.key) ? i + 1 : 0))
    .filter(Boolean);

  // Everything up to the first column that carries a figure.
  const spanWidth = footerCells
    ? (() => {
        const at = visibleColumns.findIndex((c) => c.key in footerCells.cells);
        return at === -1 ? visibleColumns.length : at;
      })()
    : 0;

  const filtered = useMemo(() => {
    if (server) return rows;
    const needle = q.trim().toLowerCase();
    const chosen = Object.entries(picked).filter(([, v]) => v);
    const window = hasDates ? dateWindow(dates) : null;
    return rows.filter((r) => {
      if (needle && !r.searchText.toLowerCase().includes(needle)) return false;
      if (window) {
        // A row with no date (a draft not yet dated) is outside any window.
        const t = r.sort?.[dateKey];
        if (typeof t !== "number" || t <= 0 || t < window[0] || t >= window[1]) return false;
      }
      return chosen.every(([k, v]) => facetMatches(v, r.facet?.[k]));
    });
  }, [rows, q, picked, hasDates, dates, dateKey, server]);

  const sorted = useMemo(() => {
    if (!sort || server) return filtered;
    const copy = [...filtered];
    copy.sort((a, b) => {
      const av = a.sort?.[sort.key] ?? "";
      const bv = b.sort?.[sort.key] ?? "";
      const cmp =
        typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
      return sort.dir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [filtered, sort, server]);

  const total = server ? server.total : sorted.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  // Searching down to two results while sitting on page 7 would otherwise show
  // an empty table and no clue why.
  const current = server ? Math.min(server.page, pageCount) : Math.min(page, pageCount);
  const start = (current - 1) * pageSize;
  const shown = server ? sorted : sorted.slice(start, start + pageSize);

  useEffect(() => { if (!server) setPageHere(1); }, [q, picked, pageSize, sort, server]);

  /**
   * Exports what is on screen — search applied, in the order displayed, and
   * now in the columns displayed too — rather than the rows and fields the
   * page started with. A file that disagrees with the table above it is worse
   * than no export at all, because the difference is invisible until someone
   * acts on the wrong list.
   *
   * Every matching row, though, not merely the current page: paging is how
   * much fits on a screen, and nobody exporting a list means "the ten I can
   * see".
   */
  function exportCsv() {
    const quote = csvCell;
    const fields = [
      ...visibleColumns.filter((c) => c.label.trim() !== ""),
      ...csvExtra,
    ];
    const lines = [
      fields.map((f) => quote(f.label)).join(","),
      ...sorted.map((r) => fields.map((f) => quote(r.csv?.[f.key])).join(",")),
    ];
    // A BOM, so Excel opens Burmese names as UTF-8 instead of mojibake.
    const blob = new Blob(["﻿" + lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = csvFilename ?? "export.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // An export of one page is not the list; a server-paged table has none.
  const canExport = !server && Boolean(csvFilename && rows.some((r) => r.csv));

  const offered = filters.filter((f) => f.options.length > 1);
  const active = offered.filter((f) => picked[f.key]);
  const moreActive = active.filter((f) => f.more).length;
  const setFilter = (key: string, value: string) => {
    setPicked((p) => ({ ...p, [key]: value }));
    if (server) nav({ [`f_${key}`]: value || null });
  };
  const filterSelect = (f: Filter) => f.multi ? (
    <MultiFilter key={f.key} filter={f} value={picked[f.key] ?? ""} onApply={(v) => setFilter(f.key, v)} />
  ) : (
    <select
      key={f.key}
      aria-label={f.allLabel}
      value={picked[f.key] ?? ""}
      onChange={(e) => setFilter(f.key, e.target.value)}
      className={`dt-filter${picked[f.key] ? " dt-filter-on" : ""}`}
    >
      <option value="">{f.allLabel}</option>
      {f.options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );

  // Figures sort biggest first on the first click — "which has the most"
  // is the question — and words A to Z.
  function toggleSort(key: string) {
    const first = columns.find((c) => c.key === key)?.align === "r" ? "desc" : "asc";
    const next = !sort || sort.key !== key ? { key, dir: first as "asc" | "desc" }
      : sort.dir === first ? { key, dir: (first === "asc" ? "desc" : "asc") as "asc" | "desc" } : null;
    setSort(next);
    if (server) nav({ sort: next?.key ?? null, dir: next?.dir ?? null });
  }

  return (
    <>
      {/* Scoped to this table by a generated class, so two tables on one page
          hide different columns without touching each other. */}
      {hiddenPositions.length > 0 && (
        <style>{
          hiddenPositions
            .map((p) =>
              `.${scope} > thead > tr > th:nth-child(${p}),`
              + `.${scope} > tbody > tr > td:nth-child(${p}){display:none}`)
            .join("")
        }</style>
      )}

      <div className="dt-bar">
        <label className="dt-search dt-suggest">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={q}
            {...(suggest ? sug.inputProps : {})}
            onChange={(e) => {
              setQ(e.target.value);
              if (suggest) sug.typed();
              if (server) {
                // One request per pause in typing, not one per key.
                const v = e.target.value;
                window.clearTimeout(typing.current);
                typing.current = window.setTimeout(() => nav({ q: v.trim() || null }), 350);
              }
            }}
            placeholder={searchPlaceholder ?? dt("search")}
            aria-label={dt("searchLabel")}
          />
          {suggest && sug.listbox}
        </label>
        {toolbarStart}
        {offered.filter((f) => !f.more).map(filterSelect)}

        {offered.some((f) => f.more) && (
          <div className="dt-cols">
            <button type="button" className="dt-tool" aria-expanded={moreOpen}
                    onClick={() => setMoreOpen(!moreOpen)}>
              <SlidersHorizontal size={15} aria-hidden="true" /> {dt("moreFilters")}
              {moreActive > 0 && <span className="dt-cols-n">{moreActive}</span>}
            </button>
            {moreOpen && (
              <>
                <div className="dt-cols-scrim" onClick={() => setMoreOpen(false)} aria-hidden="true" />
                <div className="dt-cols-menu dt-more-menu" role="group" aria-label={dt("moreFilters")}>
                  {offered.filter((f) => f.more).map((f) => (
                    <label key={f.key} className="dt-more-item">
                      <span>{f.label ?? f.allLabel}</span>
                      {filterSelect(f)}
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {hasDates && <DateFilter value={dates} onChange={server
          ? (d) => { setDates(d); nav({ dp: d.preset || null, dfrom: d.from || null, dto: d.to || null }); }
          : setDates} />}

        <span className="dt-spacer" />
        {toolbarEnd}

        {canExport && (
          <button type="button" className="dt-tool" onClick={exportCsv} disabled={sorted.length === 0}>
            <Download size={15} aria-hidden="true" />
            {sorted.length !== rows.length ? dt("exportSome", { shown: sorted.length, total: rows.length }) : dt("export")}
          </button>
        )}

        {hideable.length > 1 && (
          <div className="dt-cols">
            <button
              type="button"
              className="dt-tool"
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen(!pickerOpen)}
            >
              <Columns3 size={15} aria-hidden="true" /> {dt("columns")}
              {hidden.length > 0 && <span className="dt-cols-n">{dt("hidden", { n: hidden.length })}</span>}
            </button>
            {pickerOpen && (
              <>
                {/* Closes on any click outside, including one that lands on
                    something else useful — a menu you have to dismiss twice
                    is a menu in the way. */}
                <div className="dt-cols-scrim" onClick={() => setPickerOpen(false)} aria-hidden="true" />
                <div className="dt-cols-menu" role="group" aria-label={dt("columnsShown")}>
                  {hideable.map((c) => (
                    <label key={c.key} className="dt-cols-item">
                      <input
                        type="checkbox"
                        checked={!hiddenSet.has(c.key)}
                        onChange={() => toggleColumn(c.key)}
                      />
                      {c.label}
                    </label>
                  ))}
                  {hidden.length > 0 && (
                    <button type="button" className="ghost tiny dt-cols-reset"
                            onClick={() => { setHidden([]); if (storageKey) { try { localStorage.removeItem(`cols:${storageKey}`); } catch { /* nothing to clear */ } } }}>
                      {dt("showAll")}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {active.length > 0 && (
        <div className="dt-chips">
          {active.map((f) => (
            <span key={f.key} className="dt-chip">
              {f.label ?? f.allLabel}: {picked[f.key].split(f.multi ? "," : " ")
                .map((v) => f.options.find((o) => o.value === v)?.label ?? v).join(", ")}
              <button type="button" aria-label={dt("removeFilter")} onClick={() => setFilter(f.key, "")}>
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ))}
          <button type="button" className="ghost tiny" onClick={() => {
            setPicked({});
            // A server list keeps its filters in the address: clearing them is clearing those too.
            if (server) nav(Object.fromEntries(active.map((f) => [`f_${f.key}`, null])));
          }}>{dt("clearAll")}</button>
        </div>
      )}

      <div className="tablewrap">
        <table className={[tableClassName, scope].filter(Boolean).join(" ")} style={navigating && !server ? { opacity: 0.55 } : undefined} aria-busy={navigating || undefined}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} className={[c.align === "r" && "r", c.group && "th-grp"].filter(Boolean).join(" ") || undefined}>
                  {c.group && <span className="th-grp-name">{visibleColumns.find((v) => v.group === c.group) === c ? c.group : <span className="sr-only">{c.group}</span>}</span>}
                  {c.sortable ? (
                    <button type="button" className="sortbtn" onClick={() => toggleSort(c.key)}>
                      {c.label}
                      {sort?.key === c.key
                        ? <span className="sortmark on" aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span>
                        : <span className="sortmark" aria-hidden="true">↕</span>}
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {/* Server mode, while the next page is on its way: rows in the
                table's own columns, so nothing jumps when it lands. One cell
                per column, as the column-hiding rule counts them. */}
            {navigating && server
              ? Array.from({ length: Math.max(3, Math.min(shown.length || pageSize, pageSize)) }, (_, i) => (
                  <tr key={`skel-${i}`} className="dt-skel" aria-hidden="true">
                    {columns.map((c) => <td key={c.key}><span className="skel skel-row" /></td>)}
                  </tr>
                ))
              : shown.map((r) => (
                  <Fragment key={r.key}>{r.node}</Fragment>
                ))}
            {!navigating && sorted.length === 0 && (
              <tr>
                <td colSpan={visibleColumns.length} className="empty">
                  {q ? dt("noMatches") : emptyLabel ?? dt("empty")}
                </td>
              </tr>
            )}
          </tbody>
          {footerCells ? (
            <tfoot>
              <tr>
                <td colSpan={spanWidth > 1 ? spanWidth : undefined}>{footerCells.span}</td>
                {visibleColumns.slice(spanWidth).map((c) => (
                  <td key={c.key} className={c.align === "r" ? "r" : undefined}>
                    {footerCells.cells[c.key] ?? null}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : footer ? (
            <tfoot>{footer}</tfoot>
          ) : null}
        </table>
      </div>

      {total > 0 && (
        <div className="dt-pager">
          <span className="dt-pager-count">
            {total <= pageSize
              ? dt("rows", { n: total })
              : dt("range", { from: start + 1, to: Math.min(start + pageSize, total), total })}
          </span>

          <span className="dt-spacer" />

          <label className="dt-pager-size">
            <select
              aria-label={dt("rowsPerPage")}
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>{dt("perPage", { n })}</option>
              ))}
            </select>
          </label>

          {pageCount > 1 && (
            <span className="dt-pager-nav">
              <button type="button" className="dt-step" aria-label={dt("prevPage")}
                      disabled={current === 1} onClick={() => setPage(current - 1)}>
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <span className="dt-pager-page">{current} / {pageCount}</span>
              <button type="button" className="dt-step" aria-label={dt("nextPage")}
                      disabled={current === pageCount} onClick={() => setPage(current + 1)}>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </span>
          )}
        </div>
      )}
    </>
  );
}

/**
 * A filter that takes several values: a button saying what is chosen, and a
 * checklist with a search box (a shop has hundreds of customers). The choice
 * is applied when the list closes, so ticking five names is one reload.
 */
export function MultiFilter({ filter, value, onApply }: { filter: Filter; value: string; onApply: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const [chosen, setChosen] = useState<string[]>(value ? value.split(",") : []);
  useEffect(() => { setChosen(value ? value.split(",") : []); }, [value]);
  const close = () => {
    setOpen(false); setFind("");
    const next = chosen.join(",");
    if (next !== value) onApply(next);
  };
  const label = chosen.length === 0 ? filter.allLabel
    : chosen.length === 1 ? (filter.options.find((o) => o.value === chosen[0])?.label ?? "1 chosen")
    : `${chosen.length} ${(filter.label ?? filter.allLabel.replace(/^All /, "")).toLowerCase()}`;
  const shown = filter.options.filter((o) => !find || o.label.toLowerCase().includes(find.toLowerCase()));
  // What is ticked first, so a long list does not hide the choice.
  shown.sort((a, b) => Number(chosen.includes(b.value)) - Number(chosen.includes(a.value)));
  return (
    <div className="dt-cols dt-multi">
      <button type="button" className={`dt-filter dt-multi-btn${chosen.length ? " dt-filter-on" : ""}`}
              aria-expanded={open} aria-label={filter.allLabel} onClick={() => (open ? close() : setOpen(true))}>
        <span>{label}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && (
        <>
          <div className="dt-cols-scrim" onClick={close} aria-hidden="true" />
          <div className="dt-cols-menu dt-multi-menu" role="group" aria-label={filter.allLabel}>
            <div className="dt-multi-findbox">
              <Search size={15} aria-hidden="true" />
              <input type="search" className="dt-multi-find" placeholder="Type to search" value={find} autoFocus
                     onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" || e.key === "Enter") close(); }} />
            </div>
            <div className="dt-multi-list">
              {shown.map((o) => (
                <label key={o.value} className="dt-cols-item">
                  <input type="checkbox" checked={chosen.includes(o.value)}
                         onChange={() => setChosen((c) => (c.includes(o.value) ? c.filter((x) => x !== o.value) : [...c, o.value]))} />
                  <span>{o.label}</span>
                </label>
              ))}
              {shown.length === 0 && <span className="dt-multi-none">Nothing matches.</span>}
            </div>
            <div className="dt-multi-foot">
              <button type="button" className="btn ghost tiny" onClick={() => setChosen([])} disabled={chosen.length === 0}>Clear</button>
              <button type="button" className="btn tiny" onClick={close}>Done</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
