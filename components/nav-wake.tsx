"use client";

import { startTransition, useEffect, useReducer } from "react";

/**
 * Wakes React after every answer from the server. Next.js 15.5 carries a React
 * that can lose the "ready" signal of a page still arriving, so a sorted table
 * stayed on its loading rows until something else on the page changed
 * (react/react#36134, vercel/next.js#86055). Any update frees it; this one draws
 * nothing. A big page can lose the signal more than once, so it wakes a few times.
 * shortcut: a way round the fault, delete it once the app is on Next.js 16.3 or later.
 */
export function NavWake() {
  const [, wake] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (typeof PerformanceObserver === "undefined") return;
    let timers: number[] = [];
    const seen = new PerformanceObserver((list) => {
      if (!(list.getEntries() as PerformanceResourceTiming[]).some((e) => e.initiatorType === "fetch" || e.initiatorType === "script")) return;
      timers.forEach(clearTimeout);
      timers = [0, 80, 250, 700, 2000].map((ms) => window.setTimeout(() => startTransition(wake), ms));
    });
    seen.observe({ type: "resource" });
    return () => { seen.disconnect(); timers.forEach(clearTimeout); };
  }, []);
  return null;
}
