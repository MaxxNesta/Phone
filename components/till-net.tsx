"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Cloud, CloudAlert, CloudCheck, CloudOff, LoaderCircle, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { money } from "@/lib/format";
import { tillQueue, tillDrop, tillSet, QUEUE_EVENT, type Queued } from "@/lib/till-store";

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
 * The till's line status, in the middle of its top bar, and the sender of the
 * sales kept on this computer while it was offline (lib/till-store.ts).
 * Green with a ticked cloud while the server answers and nothing waits; red
 * with a crossed-out cloud when it does not; blue while sales are on their
 * way. Sales go oldest first to /api/pos/sync, one at a time: a refusal is
 * kept and shown for a person, never dropped; no answer stops the round and
 * waits for the next. Tapping the status lists what is waiting.
 */
export function TillNet() {
  const t = useTranslations("pos.net");
  const [up, setUp] = useState(true);
  const [q, setQ] = useState<Queued[]>([]);
  const [syncing, setSyncing] = useState(0);
  const [done, setDone] = useState(false);
  const [signIn, setSignIn] = useState(false);
  const [open, setOpen] = useState(false);
  const busy = useRef(false);

  const reload = useCallback(async () => setQ(await tillQueue()), []);

  const sync = useCallback(async () => {
    if (busy.current) return;
    const waiting = (await tillQueue()).filter((x) => x.state === "waiting");
    if (!waiting.length) return;
    busy.current = true; setSyncing(waiting.length);
    const started = Date.now();
    let sent = 0;
    for (const x of waiting) {
      let res: Response;
      try {
        res = await fetch("/api/pos/sync", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(x.sale),
          redirect: "manual", signal: AbortSignal.timeout(30_000),
        });
      } catch { setUp(false); break; }
      // Sent to the sign-in page: the session ended. The sales wait for the next one.
      if (res.type === "opaqueredirect") { setSignIn(true); break; }
      setSignIn(false);
      const r = (await res.json().catch(() => null)) as { ok: boolean; error?: string } | null;
      if (!r) break;
      if (r.ok) { await tillDrop(x.key); sent++; }
      else await tillSet(x.key, { ...x, state: "failed", error: r.error ?? "" });
      await reload();
    }
    // Long enough to be seen, so the spinner is not a flicker.
    await new Promise((res) => setTimeout(res, Math.max(0, 900 - (Date.now() - started))));
    busy.current = false; setSyncing(0);
    await reload();
    if (sent) { setDone(true); setTimeout(() => setDone(false), 3500); }
  }, [reload]);

  useEffect(() => {
    let live = true, timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      clearTimeout(timer);
      const ok = await reachable();
      if (!live) return;
      setUp(ok);
      if (ok) void sync();
      timer = setTimeout(check, ok ? 30_000 : 5_000);
    };
    const down = () => { setUp(false); check(); };
    const queued = () => { void reload(); };
    void reload();
    check();
    // Keeps the till page and its files, so it opens without internet (app/pos/sw).
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") navigator.serviceWorker.register("/pos/sw", { scope: "/pos" }).catch(() => {});
    addEventListener("online", check); addEventListener("offline", down);
    addEventListener(TILL_NET_FAIL, down); addEventListener(QUEUE_EVENT, queued);
    return () => {
      live = false; clearTimeout(timer);
      removeEventListener("online", check); removeEventListener("offline", down);
      removeEventListener(TILL_NET_FAIL, down); removeEventListener(QUEUE_EVENT, queued);
    };
  }, [sync, reload]);

  const waiting = q.filter((x) => x.state === "waiting").length;
  const failed = q.length - waiting;
  const state = !up ? "off" : syncing ? "sync" : signIn && waiting ? "sign" : failed ? "fail" : waiting ? "wait" : done ? "done" : "on";
  const label = {
    off: waiting ? t("offlineWaiting", { n: waiting }) : t("offline"),
    sync: t("sending", { n: syncing }), sign: t("signIn", { n: waiting }), fail: t("notSent", { n: failed }),
    wait: t("waiting", { n: waiting }), done: t("synced"), on: t("online"),
  }[state];
  const Icon = { off: CloudOff, sync: Cloud, sign: CloudAlert, fail: CloudAlert, wait: Cloud, done: CloudCheck, on: CloudCheck }[state];
  const time = (at: number) => new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <>
      <button type="button" className={`till-net ${state}`} onClick={() => { void reload(); setOpen(true); }}
        aria-live="polite" aria-haspopup="dialog" title={state === "off" ? t("offlineHint") : label}>
        <span className="till-net-ic"><Icon size={17} aria-hidden="true" />{state === "sync" && <LoaderCircle size={11} className="till-net-spin" aria-hidden="true" />}</span>
        <span>{label}</span>
      </button>
      {open && (
        <div className="till-net-scrim" onClick={() => setOpen(false)}>
          <div className="till-net-sheet" role="dialog" aria-modal="true" aria-label={t("sheetTitle")} onClick={(e) => e.stopPropagation()}>
            <header>
              <span><b>{t("sheetTitle")}</b><small>{up ? t("sheetOnline") : t("offlineHint")}</small></span>
              <button type="button" className="till-net-x" onClick={() => setOpen(false)} aria-label={t("close")}><X size={16} /></button>
            </header>
            {q.length === 0 ? <p className="till-net-empty">{t("sheetEmpty")}</p> : (
              <ul>
                {q.map((x) => (
                  <li key={x.key} className={x.state}>
                    <span><b>{x.no}</b><small>{time(x.at)} · {x.customer}</small>
                      {x.error && <small className="till-net-err">{x.error}</small>}</span>
                    <span className="till-net-amt">{money(x.total)}</span>
                    {x.state === "failed"
                      ? <button type="button" className="btn tiny" onClick={async () => { await tillSet(x.key, { ...x, state: "waiting", error: undefined }); await reload(); void sync(); }}>{t("tryAgain")}</button>
                      : <em>{t("stateWaiting")}</em>}
                  </li>
                ))}
              </ul>
            )}
            {up && waiting > 0 && !syncing && <button type="button" className="btn primary" onClick={() => void sync()}>{t("sendNow")}</button>}
          </div>
        </div>
      )}
    </>
  );
}
