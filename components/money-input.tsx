"use client";

import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ChangeEvent, type InputHTMLAttributes } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "step" | "inputMode" | "value" | "defaultValue"> & {
  value?: string | number | null; defaultValue?: string | number | null;
  /** The currency's sign, for an amount not in kyat: ¥10,000. */
  prefix?: string;
};

const plain = (v: string | number | null | undefined) => String(v ?? "").replace(/,/g, "");
/** 1234567.5 → 1,234,567.5, keeping what is half typed ("12.", "-"). Anything that is no number is shown as it is. */
export const withCommas = (v: string) => (/^-?\d*\.?\d*$/.test(v) ? v.replace(/^(-?)(\d+)/, (_, s, n) => s + n.replace(/\B(?=(\d{3})+$)/g, ",")) : v);
/** What was typed or pasted, as a plain number: one point, and a minus only where one is allowed. */
export const typedNumber = (v: string, minus = true) => {
  const s = v.replace(/[^\d.]/g, ""), dot = s.indexOf(".");
  return (minus && /^\D*[-−]/.test(v) ? "-" : "") + (dot < 0 ? s : s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, "")).replace(/^0+(?=\d)/, "");
};

/**
 * A money box that writes its own thousands commas while it is typed in. A
 * drop-in for <input type="number">: onChange and the form both get the plain
 * number, and min, max and required are still checked when the form is sent.
 */
export function MoneyInput({ value, defaultValue, onChange, onKeyDown, onBlur, name, min, max, prefix = "", className, ...rest }: Props) {
  const own = value === undefined;
  /** What the person typed: the value itself where nobody else holds it, else only how they wrote it ("1500.", or nothing for 0). */
  const [typed, setTyped] = useState<string | null>(own ? plain(defaultValue) : null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const raw = own ? typed ?? "" : plain(value);
  const text = typed !== null && Number(typed) === Number(raw) ? typed : raw;
  const box = useRef<HTMLInputElement>(null), sent = useRef<HTMLInputElement>(null);
  /** How many figures stand before the cursor, so it stays by its figure when a comma appears. */
  const caret = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || caret.current === null) return;
    let at = prefix.length;
    for (let left = caret.current; at < el.value.length && left > 0; at++) if (el.value[at] !== ",") left--;
    caret.current = null;
    if (document.activeElement === el) el.setSelectionRange(at, at);
  });
  useEffect(() => {
    const n = Number(raw), empty = raw === "";
    box.current?.setCustomValidity(empty ? "" : Number.isNaN(n) ? "Type a number."
      : min !== undefined && n < Number(min) ? `Must be ${withCommas(String(min))} or more.` : max !== undefined && n > Number(max) ? `Must be ${withCommas(String(max))} or less.` : "");
  }, [raw, min, max]);
  // A form that empties itself after saving puts this back to where it began.
  useEffect(() => {
    const form = box.current?.form;
    if (!own || !form) return;
    const back = () => setTyped(plain(defaultValue));
    form.addEventListener("reset", back);
    return () => form.removeEventListener("reset", back);
  }, [own, defaultValue]);

  return <>
    {name && <input ref={sent} type="hidden" name={name} value={raw} disabled={rest.disabled} />}
    <input {...rest} ref={box} type="text" inputMode="decimal" autoComplete="off" className={`money-in${className ? ` ${className}` : ""}`} value={text === "" ? "" : prefix + withCommas(text)}
      onKeyDown={(e) => {
        // Deleting beside a comma takes the figure on its other side, not the comma.
        const el = e.currentTarget, at = el.selectionStart ?? 0;
        if (at === el.selectionEnd && e.key === "Backspace" && el.value[at - 1] === ",") el.setSelectionRange(at - 1, at - 1);
        if (at === el.selectionEnd && e.key === "Delete" && el.value[at] === ",") el.setSelectionRange(at + 1, at + 1);
        onKeyDown?.(e);
      }}
      onBlur={(e) => { if (!own) setTyped(null); onBlur?.(e); }}
      onChange={(e) => {
        const minus = min === undefined || Number(min) < 0, next = typedNumber(e.target.value, minus);
        caret.current = typedNumber(e.target.value.slice(0, e.target.selectionStart ?? undefined), minus).length;
        setTyped(next);
        redraw(); // a letter typed changes nothing, and the box must still drop it
        if (sent.current) sent.current.value = next; // before the form's own onChange reads it
        onChange?.({ ...e, target: { value: next, name }, currentTarget: { value: next, name } } as unknown as ChangeEvent<HTMLInputElement>);
      }} />
  </>;
}
