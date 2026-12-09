"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { PickOption } from "./price-picker";
import { useTranslations } from "next-intl";

/**
 * The Price history search (2026-12-06): codes and names suggested as you
 * type, from the products in the period. Picking one opens its chart; Enter
 * without a pick searches the list as before (?q=).
 */
export function PriceSearch({ options, value, base, current }: {
  options: PickOption[]; value: string;
  /** The page's query without the search and the product, so both keep every other filter. */
  base: string;
  /** The product open now, shown in the box. */
  current?: { code: string; item: string } | null;
}) {
  const t = useTranslations("priceSearch");
  const router = useRouter();
  const [q, setQ] = useState(current ? `${current.code} · ${current.item}` : value);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const typed = useRef(false);
  const hits = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t || !typed.current) return [];
    const rank = (o: PickOption) => (o.code.toLowerCase().startsWith(t) ? 0 : o.code.toLowerCase().includes(t) ? 1 : o.item.toLowerCase().includes(t) ? 2 : 9);
    return options.map((o) => ({ o, r: rank(o) })).filter((x) => x.r < 9).sort((a, b) => a.r - b.r || b.o.lines - a.o.lines).slice(0, 8).map((x) => x.o);
  }, [q, options]);
  const sep = base.length > 1 ? "&" : "";
  const go = (extra: string) => router.push(`${base}${extra ? sep + extra : ""}`, { scroll: false });
  const pick = (o: PickOption) => { setOpen(false); setQ(`${o.code} · ${o.item}`); typed.current = false; go(`item=${encodeURIComponent(o.key)}`); };

  return (
    <form className="ph-search" role="search" onSubmit={(e) => { e.preventDefault(); if (open && hits[at]) pick(hits[at]); else { setOpen(false); go(q.trim() ? `q=${encodeURIComponent(q.trim())}` : ""); } }}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="6" /><path d="M14 14l4 4" /></svg>
      <input value={q} placeholder={t("placeholder")} aria-label={t("label")} autoComplete="off"
        role="combobox" aria-expanded={open && hits.length > 0} aria-controls="ph-sug"
        onChange={(e) => { typed.current = true; setQ(e.target.value); setOpen(true); setAt(0); }}
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(i + 1, hits.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          if (e.key === "Escape") setOpen(false);
        }} />
      {(q || current) && <button type="button" className="ph-sx" aria-label={t("clear")} onClick={() => { setQ(""); typed.current = false; go(""); }}>×</button>}
      {open && hits.length > 0 && (
        <ul id="ph-sug" className="ph-sug" role="listbox">
          {hits.map((o, i) => (
            <li key={o.key} role="option" aria-selected={i === at} className={i === at ? "on" : undefined}
              onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setAt(i)}>
              <code>{o.code}</code><span>{o.item}</span><small>{o.lines} {o.lines === 1 ? "line" : "lines"}</small>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
