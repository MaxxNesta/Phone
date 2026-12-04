"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { money } from "@/lib/format";

/** One variant's units, as phoneStockGrouped (lib/phone.ts) returns them. */
export type ImeiGroupRow = {
  item_id: string; item_code: string; model_name: string; item_name: string;
  storage: string | null; colour: string | null;
  units: number; cost: number; avg_age: number; oldest: number;
  reserved: number; quarantine: number; used: number;
};

/** The aging ramp, so a unit's age reads the same colour as on Inventory aging. */
const ageColour = (d: number) => (d <= 30 ? "#7FBF9B" : d <= 60 ? "#F2D06B" : d <= 90 ? "#F0A868" : "#D9566B");

/**
 * IMEI inventory folded by model (2026-12-04): a model opens to its variants
 * in the same table, each with its count, average age and cost; a variant
 * opens the list of its units. All from one grouped query; nothing is fetched
 * on expand.
 */
export function ImeiGroups({ rows, showCost, listQuery }: {
  rows: ImeiGroupRow[];
  showCost: boolean;
  /** The list view's query string (filters kept); a variant adds its item code as q. */
  listQuery: string;
}) {
  const listHref = (code: string) => {
    const q = new URLSearchParams(listQuery);
    q.set("q", code);
    return `/inventory/phones?${q}`;
  };
  const models = [...rows.reduce((m, r) => {
    const g = m.get(r.model_name) ?? [];
    g.push(r);
    return m.set(r.model_name, g);
  }, new Map<string, ImeiGroupRow[]>())]
    .map(([model, vars]) => {
      const units = vars.reduce((t, v) => t + v.units, 0);
      return {
        model, vars, units,
        cost: vars.reduce((t, v) => t + v.cost, 0),
        avg: units ? Math.round(vars.reduce((t, v) => t + v.avg_age * v.units, 0) / units) : 0,
        oldest: Math.max(...vars.map((v) => v.oldest)),
      };
    })
    .sort((a, b) => b.units - a.units);
  const [open, setOpen] = useState<Set<string>>(() => new Set(models[0] ? [models[0].model] : []));
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const allOpen = models.length > 0 && models.every((m) => open.has(m.model));
  const units = models.reduce((t, m) => t + m.units, 0);
  const name = (v: ImeiGroupRow) => [v.storage, v.colour].filter(Boolean).join(" · ") || v.item_name;

  if (!models.length) return <div className="empty">No units match.</div>;
  return (
    <>
      <div className="imei-groups-bar">
        <span className="page-sub">{units.toLocaleString("en-US")} units in {models.length} model{models.length === 1 ? "" : "s"}</span>
        <button type="button" className="btn ghost" onClick={() => setOpen(allOpen ? new Set() : new Set(models.map((m) => m.model)))}>
          {allOpen ? "Collapse all" : "Expand all"}
        </button>
      </div>
      <div className="ax-wrap">
        <table className="ax-table">
          <thead>
            <tr>
              <th>Product</th>
              <th className="r">Units</th>
              <th className="r ax-band">Reserved</th>
              <th className="r ax-band">Age</th>
              {showCost && <th className="r">Cost</th>}
            </tr>
          </thead>
          <tbody>
            {models.map((m) => {
              const isOpen = open.has(m.model);
              return (
                <Fragment key={m.model}>
                  <tr className="ax-p" onClick={() => toggle(m.model)}>
                    <td>
                      <span className="ax-who">
                        <button type="button" className="ax-exp" aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} ${m.model}`}
                          onClick={(e) => { e.stopPropagation(); toggle(m.model); }}><ChevronRight size={14} aria-hidden="true" /></button>
                        <span><strong>{m.model}</strong><small>{m.vars.length} variant{m.vars.length === 1 ? "" : "s"}</small></span>
                      </span>
                    </td>
                    <td className="r ax-num ax-total">{m.units.toLocaleString("en-US")}</td>
                    <td className="r ax-band ax-num">{m.vars.reduce((t, v) => t + v.reserved, 0) || <span className="ax-nil">—</span>}</td>
                    <td className="r ax-band"><span className="imei-age"><i style={{ background: ageColour(m.avg) }} />avg {m.avg} d<small>oldest {m.oldest} d</small></span></td>
                    {showCost && <td className="r ax-num ax-total">{money(m.cost)}</td>}
                  </tr>
                  {isOpen && m.vars.map((v) => (
                    <tr key={v.item_id} className="ax-c">
                      <td>
                        <span className="ax-doc">
                          <Link href={listHref(v.item_code)}>{name(v)}</Link>
                          <small>{v.item_code}{v.used ? ` · ${v.used} secondhand` : ""}{v.quarantine ? ` · ${v.quarantine} in quarantine` : ""}</small>
                        </span>
                      </td>
                      <td className="r ax-num">{v.units.toLocaleString("en-US")}</td>
                      <td className="r ax-band ax-num">{v.reserved || <span className="ax-nil">—</span>}</td>
                      <td className="r ax-band"><span className="imei-age"><i style={{ background: ageColour(v.avg_age) }} />avg {v.avg_age} d<small>oldest {v.oldest} d</small></span></td>
                      {showCost && <td className="r ax-num">{money(v.cost)}</td>}
                    </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
