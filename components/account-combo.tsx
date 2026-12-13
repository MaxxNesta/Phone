"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { belowField } from "@/lib/ui-zoom";

export type ComboAccount = { id: string; code: string; name: string; name_my?: string | null; parent_id?: string | null };
type Node = { id: string; code: string; name: string; parent_id: string | null; is_postable?: boolean };
type Row = { kind: "head" | "acct"; id: string; code: string; name: string; depth: number; path: string };

/**
 * Type to find an account; empty, the whole chart indented the way Master
 * data draws it (Assets › Current Assets › Cash and Bank › 1110). Headings
 * are shown, never picked. The same behaviour as PartnerPicker: the list is
 * drawn at the body so no card clips it, and it follows the field on scroll.
 */
export function AccountCombo({
  accounts, tree = [], value, onPick, exclude, id, placeholder = "Type a code or name…", ariaLabel, required,
}: {
  accounts: ComboAccount[];
  tree?: Node[];
  value: string;
  onPick: (id: string) => void;
  exclude?: string;
  id?: string;
  placeholder?: string;
  ariaLabel?: string;
  required?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLUListElement>(null);
  const [rect, setRect] = useState<{ top: number; left: number; width: number } | null>(null);

  // The chart once, depth-first by code: a heading only where an account of
  // this list sits under it. Without a tree the list stays flat.
  const rows = useMemo<Row[]>(() => {
    const allowed = new Set(accounts.filter((a) => a.id !== exclude).map((a) => a.id));
    if (!tree.length) return accounts.filter((a) => allowed.has(a.id))
      .map((a) => ({ kind: "acct", id: a.id, code: a.code, name: a.name, depth: 0, path: `${a.code} ${a.name} ${a.name_my ?? ""}`.toLowerCase() }));
    const kids = new Map<string | null, Node[]>();
    for (const n of tree) kids.set(n.parent_id, [...(kids.get(n.parent_id) ?? []), n]);
    for (const k of kids.values()) k.sort((a, b) => a.code.localeCompare(b.code));
    const my = new Map(accounts.map((a) => [a.id, a.name_my ?? ""]));
    const out: Row[] = [];
    const walk = (n: Node, depth: number, path: string): boolean => {
      const p = `${path} ${n.name}`;
      if (allowed.has(n.id)) {
        out.push({ kind: "acct", id: n.id, code: n.code, name: n.name, depth, path: `${p} ${n.code} ${my.get(n.id)}`.toLowerCase() });
        return true;
      }
      const at = out.length;
      out.push({ kind: "head", id: n.id, code: n.code, name: n.name, depth, path: p.toLowerCase() });
      let any = false;
      for (const c of kids.get(n.id) ?? []) any = walk(c, depth + 1, p) || any;
      if (!any) out.splice(at);
      return any;
    };
    for (const r of kids.get(null) ?? []) walk(r, 0, "");
    return out;
  }, [accounts, tree, exclude]);

  // A match on an account's code, name, Myanmar name or any heading above it;
  // the headings of what matched stay, so the answer keeps its place.
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    const words = q.split(/\s+/);
    // A number is the start of a code (63 → 6301…), never digits inside one.
    const byCode = /^\d+$/.test(q);
    const hit = (r: Row) => r.kind === "acct" && (byCode ? r.code.startsWith(q) : words.every((w) => r.path.includes(w)));
    const keep = new Set<number>();
    rows.forEach((r, i) => {
      if (!hit(r)) return;
      keep.add(i);
      let d = r.depth;
      for (let j = i - 1; j >= 0 && d > 0; j--) if (rows[j].kind === "head" && rows[j].depth < d) { keep.add(j); d = rows[j].depth; }
    });
    return rows.filter((_, i) => keep.has(i));
  }, [rows, query]);
  const picks = shown.filter((r) => r.kind === "acct");

  // Follows the field every frame while open: scrolling, resizing, and a row
  // added or a hint appearing above it all move the field without an event.
  useLayoutEffect(() => {
    if (!open || !box.current) return;
    let frame = 0;
    let last = "";
    const update = () => {
      if (box.current) {
        const at = belowField(box.current, 320);
        const key = `${at.top}|${at.left}|${at.width}`;
        if (key !== last) { last = key; setRect(at); }
      }
      frame = requestAnimationFrame(update);
    };
    update();
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const t = e.target as globalThis.Node;
      if (box.current?.contains(t) || panel.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  // Keep the highlighted account in view while arrowing through a long chart.
  useEffect(() => {
    if (open) panel.current?.querySelector("li.on")?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const chosen = accounts.find((a) => a.id === value) ?? null;
  const choose = (accountId: string) => { onPick(accountId); setQuery(""); setOpen(false); };
  const listId = `${id ?? "acct"}-list`;

  return (
    <div className="ppick acombo" ref={box}>
      <input
        id={id}
        type="text"
        autoComplete="off"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={listId}
        placeholder={placeholder}
        value={open ? query : chosen ? `${chosen.code} · ${chosen.name}` : ""}
        onFocus={(e) => { setOpen(true); setQuery(""); setActive(Math.max(0, picks.findIndex((p) => p.id === value))); e.target.select(); }}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, picks.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === "Enter" && open && picks[active]) { e.preventDefault(); choose(picks[active].id); }
          else if (e.key === "Tab" && open && query && picks[active]) choose(picks[active].id);
          else if (e.key === "Escape") setOpen(false);
        }}
      />
      {required && !value && <input className="ppick-guard" tabIndex={-1} required aria-hidden="true" value="" onChange={() => {}} />}
      {open && rect && createPortal(
        <ul ref={panel} className="ppick-list acombo-list" id={listId} role="listbox"
            style={{ position: "fixed", top: rect.top, left: rect.left, width: rect.width }}>
          {picks.length === 0 ? <li className="ppick-none">No account matches “{query}”</li> : shown.map((r) => {
            if (r.kind === "head") {
              return <li key={r.id} className={`acombo-head d${Math.min(r.depth, 3)}`} role="presentation"
                         style={{ paddingLeft: `${0.45 + r.depth * 0.9}rem` }}>{r.name}</li>;
            }
            const i = picks.indexOf(r);
            return (
              <li key={r.id} role="option" aria-selected={i === active}
                  className={`${i === active ? "on" : ""}${r.id === value ? " picked" : ""}`}
                  style={{ paddingLeft: `${0.45 + r.depth * 0.9}rem` }}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => { e.preventDefault(); choose(r.id); }}>
                <span className="code">{r.code}</span> {r.name}
              </li>
            );
          })}
        </ul>,
        document.body,
      )}
    </div>
  );
}
