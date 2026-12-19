"use client";

import { useEffect, useLayoutEffect, useRef, useState, type SelectHTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { belowField } from "@/lib/ui-zoom";

type Opt = { value: string; label: string; group: string; disabled: boolean };

/**
 * A <select> you can type into, for lists of tens to hundreds (categories,
 * sub categories). A drop-in: the same props and <option>/<optgroup>
 * children. The real select stays in the form, invisible, carrying name,
 * value, onChange and required, so forms, auto-submitting filters and
 * controlled state work unchanged; picking sets it and fires its change.
 */
export function SearchSelect({
  id, className, style, autoFocus, onBlur, placeholder = "Type to search…", children, disabled, ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { placeholder?: string }) {
  const sel = useRef<HTMLSelectElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLUListElement>(null);
  const [label, setLabel] = useState("");
  const [opts, setOpts] = useState<Opt[]>([]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [rect, setRect] = useState<{ top: number; left: number; width: number } | null>(null);

  // The shown text follows the real select after every render (controlled value, reset form, new options).
  useLayoutEffect(() => {
    const s = sel.current;
    if (!s) return;
    const now = s.selectedOptions[0]?.text ?? "";
    if (now !== label) setLabel(now);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- every render on purpose; settles once the text matches
  });

  const read = () => Array.from(sel.current?.options ?? []).map((o) => ({
    value: o.value, label: o.text, disabled: o.disabled,
    group: o.parentElement instanceof HTMLOptGroupElement ? o.parentElement.label : "",
  }));
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = opts.filter((o) => words.every((w) => `${o.group} ${o.label}`.toLowerCase().includes(w)));
  const picks = shown.filter((o) => !o.disabled);

  useLayoutEffect(() => {
    if (!open || !input.current) return;
    let frame = 0, last = "";
    const update = () => {
      if (input.current) {
        const at = belowField(input.current, 240);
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
      const t = e.target as Node;
      if (input.current?.contains(t) || panel.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  useEffect(() => {
    if (open) panel.current?.querySelector("li.on")?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const start = () => {
    const all = read();
    setOpts(all); setQuery(""); setOpen(true);
    setActive(Math.max(0, all.filter((o) => !o.disabled).findIndex((o) => o.value === sel.current?.value)));
  };
  const choose = (value: string) => {
    const s = sel.current;
    setOpen(false); setQuery("");
    if (!s || s.value === value) return;
    s.value = value;
    // React's onChange on a select listens for the native change event; forms listening for it hear it too.
    s.dispatchEvent(new Event("change", { bubbles: true }));
    setLabel(s.selectedOptions[0]?.text ?? "");
  };
  const listId = `${id ?? rest.name ?? "ssel"}-list`;
  const longest = Math.max(10, ...Array.from(sel.current?.options ?? []).map((o) => o.text.length));

  return (
    <>
      <input
        ref={input} id={id} type="text" autoComplete="off" role="combobox" className={`ssel-input${className ? ` ${className}` : ""}`}
        style={style} autoFocus={autoFocus} disabled={disabled} size={Math.min(longest + 2, 32)}
        aria-label={rest["aria-label"]} aria-expanded={open} aria-controls={listId}
        placeholder={open ? placeholder : undefined}
        value={open ? query : label}
        onFocus={(e) => { start(); e.target.select(); }}
        onClick={() => { if (!open) start(); }}
        onBlur={(e) => { if (!panel.current?.contains(e.relatedTarget as Node)) { setOpen(false); onBlur?.(e as never); } }}
        onChange={(e) => { if (!open) start(); setQuery(e.target.value); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); if (!open) start(); else setActive((a) => Math.min(a + 1, picks.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === "Enter" && open) { e.preventDefault(); if (picks[active]) choose(picks[active].value); }
          else if (e.key === "Tab" && open && query && picks[active]) choose(picks[active].value);
          else if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); }
        }}
      />
      <select ref={sel} {...rest} disabled={disabled} tabIndex={-1} aria-hidden="true" className="ssel-native">
        {children}
      </select>
      {open && rect && createPortal(
        <ul ref={panel} className="ppick-list acombo-list" id={listId} role="listbox"
            style={{ position: "fixed", top: rect.top, left: rect.left, width: rect.width }}>
          {picks.length === 0 ? <li className="ppick-none">Nothing matches “{query}”</li> : shown.map((o, k) => {
            const head = o.group && o.group !== shown[k - 1]?.group
              ? <li key={`g:${o.group}`} className="acombo-head d0" role="presentation">{o.group}</li> : null;
            const i = picks.indexOf(o);
            return [head, (
              <li key={`o:${o.value}`} role="option" aria-selected={i === active} aria-disabled={o.disabled || undefined}
                  className={`${i === active ? "on" : ""}${o.value === sel.current?.value ? " picked" : ""}${o.disabled ? " ssel-off" : ""}`}
                  onMouseEnter={() => i >= 0 && setActive(i)}
                  onMouseDown={(e) => { e.preventDefault(); if (!o.disabled) choose(o.value); }}>
                {o.label}
              </li>
            )];
          })}
        </ul>,
        // Inside a modal <dialog> the body is under the top layer: drawn in the dialog instead.
        input.current?.closest("dialog") ?? document.body,
      )}
    </>
  );
}
