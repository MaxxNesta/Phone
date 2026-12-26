"use client";

import { useRef, useState } from "react";
import { Dialog } from "@/components/correct-order";
import { openingImeisTaken } from "@/lib/actions";
import { imeiProblem } from "@/lib/imei";

/** One empty place on the opening's stock list: which line, and which phone of it. */
export type EmptyPlace = { row: number; index: number; itemId: string; code: string; name: string;
  /** Tracked by IMEI; otherwise by the maker's serial number. */
  imei: boolean; cost: string;
  /** No phone of this product has a number, so it may be one that is only counted. */
  none: boolean };
export type FilledPlace = { row: number; index: number; serial: string };

/** More boxes than this at once are slow to draw; the next ones follow a save. */
const AT_ONCE = 100;

/**
 * The numbers still missing, typed or scanned in one place (owner 2026-12-26:
 * sending people back to Excel to paste again lost them). A scanner's Enter
 * goes to the next empty box; leaving keeps what was typed.
 */
export function MissingNumbers({ places, used, onSave, onNone, onClose }: {
  places: EmptyPlace[];
  /** Numbers on the list already, and the products they are under. */
  used: Map<string, string[]>;
  /** `more`: saved to go on with what is left, not to leave. */
  onSave: (filled: FilledPlace[], more: boolean) => void;
  /** Counts a product by quantity instead; its message when it cannot. */
  onNone: (itemId: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const id = (p: EmptyPlace) => `${p.row}:${p.index}`;
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [taken, setTaken] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const shown = places.slice(0, AT_ONCE);
  const groups = [...new Set(shown.map((p) => p.itemId))].map((item) => shown.filter((p) => p.itemId === item));
  const times = new Map<string, number>();
  for (const p of shown) { const v = typed[id(p)]; if (v) times.set(v, (times.get(v) ?? 0) + 1); }
  const problem = (p: EmptyPlace) => {
    const v = typed[id(p)];
    if (!v) return null;
    if (times.get(v)! > 1) return "Typed twice here";
    if (used.has(v)) return `Already on the list under ${used.get(v)![0]}`;
    if (taken.has(v)) return "Already recorded in the system";
    return p.imei ? imeiProblem(v) : null;
  };
  const filled = shown.filter((p) => typed[id(p)]), wrong = filled.filter(problem).length;
  const values = () => filled.map((p) => ({ row: p.row, index: p.index, serial: typed[id(p)] }));
  const next = (from: HTMLInputElement) => {
    const boxes = [...(panel.current?.querySelectorAll<HTMLInputElement>("input") ?? [])];
    const at = boxes.indexOf(from), to = [...boxes.slice(at + 1), ...boxes.slice(0, at)].find((b) => !b.value);
    (to ?? panel.current?.querySelector<HTMLButtonElement>(".mn-save"))?.focus();
  };
  const save = async () => {
    setBusy(true); setRefused(null);
    // Asked again when the opening posts, so no connection here does not stop the typing.
    const clash = new Set(await openingImeisTaken(filled.map((p) => typed[id(p)])).catch(() => []));
    setBusy(false);
    if (clash.size) setTaken(clash); else onSave(values(), true);
  };
  const countOnly = async (itemId: string) => {
    setBusy(true); setRefused(null);
    try { setRefused(await onNone(itemId)); }
    catch (e) { setRefused(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const leave = () => { if (busy) return; if (filled.length) onSave(values(), false); else onClose(); };
  return (
    <Dialog open onClose={leave}>
      <div className="ir nc mn" ref={panel}>
        <div>
          <h2>Fill in the missing numbers</h2>
          <p className="mn-hint">Type or scan the number on the box or the device. Enter goes to the next one. On a phone, dial *#06# to see its IMEI.</p>
          {places.length > AT_ONCE && <p className="mn-hint">Showing the first {AT_ONCE} of {places.length.toLocaleString("en-US")}. The next ones follow when you save these.</p>}
        </div>
        {groups.map((g) => {
          const p0 = g[0], word = p0.imei ? "IMEI" : "Serial number", costs = new Set(g.map((p) => p.cost)).size > 1;
          return (
            <section key={p0.itemId} className="nc-group">
              <div className="nc-head">
                <div><h3>{p0.code}</h3><p>{p0.name} · {g.length} {word}{g.length === 1 ? "" : "s"} missing</p></div>
                {p0.none && <button type="button" className="ghost tiny" disabled={busy} onClick={() => countOnly(p0.itemId)}>No number on {g.length === 1 ? "it" : "these"}: count by quantity</button>}
              </div>
              <div className="mn-boxes">
                {g.map((p, i) => {
                  const why = problem(p);
                  return (
                    <label key={id(p)}>
                      <span className="mn-n" aria-hidden="true">{i + 1}</span>
                      <input value={typed[id(p)] ?? ""} inputMode={p.imei ? "numeric" : "text"} placeholder={word} aria-label={`${p.code} ${word} ${i + 1}`} aria-invalid={Boolean(why) || undefined}
                        autoComplete="off" autoFocus={p === shown[0]} disabled={busy}
                        onChange={(e) => { const v = e.target.value.replace(/\s/g, ""); setTyped((t) => ({ ...t, [id(p)]: v })); }}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); next(e.currentTarget); } }}
                        onPaste={(e) => {
                          const list = e.clipboardData.getData("text").split(/[\r\n\t]+/).map((x) => x.replace(/\s/g, "")).filter(Boolean);
                          if (list.length < 2) return;
                          e.preventDefault();
                          // A copied column fills this product's empty boxes from here down.
                          const free = g.slice(i).filter((q) => q === p || !typed[id(q)]);
                          setTyped((t) => ({ ...t, ...Object.fromEntries(free.slice(0, list.length).map((q, j) => [id(q), list[j]])) }));
                          if (list.length > free.length) setRefused(`${p.code}: ${list.length} numbers were pasted for ${free.length} empty box${free.length === 1 ? "" : "es"}, so the last ${list.length - free.length} were left out.`);
                        }} />
                      {costs && <span className="mn-cost m">{Number(p.cost || 0).toLocaleString("en-US")}</span>}
                      {why && <span className="mn-why">{why}</span>}
                    </label>
                  );
                })}
              </div>
            </section>
          );
        })}
        {refused && <p className="alert">{refused}</p>}
        <div className="ir-acts">
          <button type="button" className="ghost" disabled={busy} onClick={leave}>{filled.length ? "Keep these, finish later" : "Later"}</button>
          <button type="button" className="mn-save" disabled={busy || !filled.length || wrong > 0} onClick={save}>
            {busy ? "Working…" : wrong ? `${wrong} to check` : !filled.length ? "Save" : `Save ${filled.length} number${filled.length === 1 ? "" : "s"}`}</button>
        </div>
      </div>
    </Dialog>
  );
}
