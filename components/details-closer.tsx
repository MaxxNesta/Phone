"use client";

import { useEffect } from "react";

/** Closes open <details> menus matching `selector` on a click outside them or Escape, and others when one opens. */
export function DetailsCloser({ selector }: { selector: string }) {
  useEffect(() => {
    const all = () => [...document.querySelectorAll<HTMLDetailsElement>(selector)].filter((d) => d.open);
    // composedPath, not contains(target): an icon that swaps on click has left the page by now and would count as outside.
    const click = (e: MouseEvent) => all().forEach((d) => { if (!e.composedPath().includes(d)) d.open = false; });
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") all().forEach((d) => { d.open = false; d.querySelector("summary")?.focus(); }); };
    document.addEventListener("click", click);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("click", click); document.removeEventListener("keydown", key); };
  }, [selector]);
  return null;
}
