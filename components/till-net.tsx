"use client";

import { useEffect, useState } from "react";
import { CloudCheck, CloudOff } from "lucide-react";

/** Fired by the till when a request to the server gets no answer. */
export const TILL_NET_FAIL = "till-net-fail";

/** Whether the server answers: the browser's own flag says only that a network
 *  is there, not that the internet is, so it is checked against /api/health. */
async function reachable(): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    const r = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(6000) });
    return r.ok;
  } catch { return false; }
}

/**
 * The till's line status, in the middle of its top bar: green with a ticked
 * cloud while the server answers, red with a crossed-out cloud when it does
 * not. Checked every 30 seconds, every 5 while down, and at once when the
 * browser reports a change or a sale gets no answer.
 */
export function TillNet({ labels }: { labels: { online: string; offline: string; offlineHint: string } }) {
  const [up, setUp] = useState(true);

  useEffect(() => {
    let live = true, timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      clearTimeout(timer);
      const ok = await reachable();
      if (!live) return;
      setUp(ok);
      timer = setTimeout(check, ok ? 30_000 : 5_000);
    };
    const down = () => { setUp(false); check(); };
    check();
    // Keeps the till page and its files, so it opens without internet (app/pos/sw).
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") navigator.serviceWorker.register("/pos/sw", { scope: "/pos" }).catch(() => {});
    addEventListener("online", check); addEventListener("offline", down); addEventListener(TILL_NET_FAIL, down);
    return () => {
      live = false; clearTimeout(timer);
      removeEventListener("online", check); removeEventListener("offline", down); removeEventListener(TILL_NET_FAIL, down);
    };
  }, []);

  const Icon = up ? CloudCheck : CloudOff;
  return (
    <span className={`till-net ${up ? "on" : "off"}`} role="status" aria-live="polite" title={up ? labels.online : labels.offlineHint}>
      <Icon size={17} aria-hidden="true" />
      <span>{up ? labels.online : labels.offline}</span>
    </span>
  );
}
