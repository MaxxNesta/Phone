import { recordHistory, fieldLabel } from "@/lib/audit";
import { dateTime } from "@/lib/format";

const shown = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v))) return Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (typeof v === "string") return /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(v) ? "(another record)" : v.length > 60 ? `${v.slice(0, 60)}…` : v;
  return JSON.stringify(v).slice(0, 60);
};

/**
 * The History card on a customer, supplier or product (0253): every change to
 * it, who made it, before and after; a product's includes its prices. Shown
 * wherever the record itself is shown — the page has already checked that.
 * `hide` drops fields this person may not see (a product's cost).
 */
export async function RecordHistory({ tables, id, hide }: { tables: string[]; id: string; hide?: RegExp }) {
  const rows = (await recordHistory(tables, id)).map((e) => ({ ...e, changes: hide ? e.changes.filter(([k]) => !hide.test(k)) : e.changes }))
    .filter((e) => e.changes.length > 0 || e.action !== "UPDATE");
  return (
    <div className="card">
      <div className="card-head"><h2>History</h2><span className="page-sub">who changed what, and when · kept for good</span></div>
      <div className="card-body">
      {rows.length === 0 ? <p className="page-sub rh-none">No changes recorded yet. Changes are kept from 6 December 2026.</p> : (
        <ol className="rh">
          {rows.map((e) => (
            <li key={e.id} className={`rh-${e.kind}`}>
              <span className="rh-dot" aria-hidden="true" />
              <span className="rh-what">
                <b>{e.objKind === "Product price" ? { INSERT: "Price set", UPDATE: "Price changed", DELETE: "Price removed" }[e.action]
                  : e.action === "INSERT" ? "Created" : e.action === "DELETE" ? "Removed" : "Changed"}</b>
                {" "}by {e.who ?? "someone not recorded"}
                <small>{dateTime(e.at)}{e.flag ? ` · ${e.flag}` : ""}</small>
              </span>
              {(e.action === "UPDATE" || e.objKind === "Product price") && (
                <span className="rh-diffs">{e.changes.map(([f, a, b]) => (
                  <span key={f}>{fieldLabel(f)}: {e.action !== "INSERT" && <><s>{shown(a)}</s> → </>}<ins>{shown(e.action === "DELETE" ? a : b)}</ins></span>
                ))}</span>
              )}
            </li>
          ))}
        </ol>
      )}
      </div>
    </div>
  );
}
