"use client";

import { useMemo, useState } from "react";

/**
 * Search with suggestions while typing, as the product catalogue has it
 * (components/product-catalogue.tsx): codes that start with the text first,
 * then codes that contain it, then names; arrow keys, Enter and Escape. Shared
 * by report lists so every search box behaves the same.
 */
export type Suggestion = { c: string; n: string };

export function rankSuggestions(text: string, items: Suggestion[], max = 8): Suggestion[] {
  const t = text.trim().toLowerCase();
  if (!t) return [];
  const rank = (x: Suggestion) => {
    const c = x.c.toLowerCase(), n = x.n.toLowerCase();
    return c === t || n === t ? 0 : c.startsWith(t) ? 1 : c.includes(t) ? 2 : n.startsWith(t) ? 3 : n.includes(t) ? 4 : 9;
  };
  const seen = new Set<string>();
  return items.map((x) => ({ x, r: rank(x) })).filter((y) => y.r < 9)
    .sort((a, b) => a.r - b.r || a.x.c.localeCompare(b.x.c) || a.x.n.localeCompare(b.x.n))
    .map((y) => y.x).filter((x) => { const k = `${x.c}|${x.n}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, max);
}

/** The input's keyboard and the list under it; the page draws the input's own box. */
export function useSuggest(text: string, items: Suggestion[], onPick: (s: Suggestion) => void) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const list = useMemo(() => rankSuggestions(text, items), [text, items]);
  const show = open && list.length > 0 && !(list.length === 1 && (list[0].c || list[0].n).toLowerCase() === text.trim().toLowerCase());
  const pick = (s: Suggestion) => { setOpen(false); onPick(s); };
  const inputProps = {
    role: "combobox" as const, "aria-expanded": show, "aria-autocomplete": "list" as const,
    onFocus: () => setOpen(true), onBlur: () => setTimeout(() => setOpen(false), 120),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (!show) return;
      if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(list.length - 1, h + 1)); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
      else if (e.key === "Enter") { e.preventDefault(); pick(list[hi]); }
      else if (e.key === "Escape") setOpen(false);
    },
  };
  const typed = () => { setOpen(true); setHi(0); };
  const listbox = show ? (
    <ul className="pc-sug" role="listbox">
      {list.map((x, i) => (
        <li key={`${x.c}|${x.n}`} role="option" aria-selected={i === hi}
          onMouseDown={(e) => { e.preventDefault(); pick(x); }} onMouseEnter={() => setHi(i)}>
          {x.c && <code>{x.c}</code>}<span>{x.n}</span>
        </li>
      ))}
    </ul>
  ) : null;
  return { inputProps, typed, listbox };
}
