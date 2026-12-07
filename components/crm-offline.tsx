"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Cloud, CloudOff, CloudCheck, CloudAlert, LoaderCircle, X } from "lucide-react";
import { readQueue, flushQueue, dropQueued, QUEUE_EVENT, type Queued } from "@/lib/crm-queue";

/**
 * The follow-up space's line status (0258), in its top bar: a crossed-out
 * cloud with what is saved on this phone while there is no internet; a cloud
 * with a spinning wheel while it syncs when the line is back; a cloud with a
 * tick when everything has gone. Tapping it lists what is waiting. Also
 * registers the space's offline worker (/crm/sw.js), so pages already opened
 * still show without internet, marked with the time of that copy.
 */
export function CrmOffline() {
  const router = useRouter();
  const [online, setOnline] = useState(true);
  const [q, setQ] = useState<Queued[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [done, setDone] = useState(false);
  const [open, setOpen] = useState(false);
  const [asOf, setAsOf] = useState<string | null>(null);
  const busy = useRef(false);

  const sync = useCallback(async () => {
    if (busy.current || !navigator.onLine || !readQueue().some((x) => x.state !== "failed")) return;
    busy.current = true; setSyncing(true);
    const started = Date.now();
    const r = await flushQueue();
    // Long enough to be seen, so the spinner is not a flicker.
    await new Promise((res) => setTimeout(res, Math.max(0, 900 - (Date.now() - started))));
    busy.current = false; setSyncing(false);
    if (r.sent > 0) { setDone(true); router.refresh(); setTimeout(() => setDone(false), 3500); }
  }, [router]);

  useEffect(() => {
    const load = () => setQ(readQueue());
    const up = () => { setOnline(true); sync(); };
    const down = () => setOnline(false);
    load(); setOnline(navigator.onLine);
    addEventListener(QUEUE_EVENT, load); addEventListener("storage", load);
    addEventListener("online", up); addEventListener("offline", down);
    sync();
    const t = setInterval(sync, 30_000);
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") navigator.serviceWorker.register("/crm/sw.js", { scope: "/crm/" }).catch(() => {});
    return () => {
      removeEventListener(QUEUE_EVENT, load); removeEventListener("storage", load);
      removeEventListener("online", up); removeEventListener("offline", down); clearInterval(t);
    };
  }, [sync]);

  // The time this page's figures were made (app/crm/template.tsx); shown when offline.
  useEffect(() => {
    if (online) { setAsOf(null); return; }
    const t = Number(document.querySelector<HTMLElement>("[data-crm-asof]")?.dataset.crmAsof);
    setAsOf(Number.isFinite(t) ? new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : null);
  }, [online]);

  const waiting = q.filter((x) => x.state !== "failed").length;
  const failed = q.filter((x) => x.state === "failed").length;
  let state: "off" | "sync" | "done" | "fail" | "wait" | null = null;
  if (!online) state = "off";
  else if (syncing) state = "sync";
  else if (failed) state = "fail";
  else if (waiting) state = "wait";
  else if (done) state = "done";
  if (!state) return null;
  const label = {
    off: `Offline${q.length ? ` · ${q.length} saved on this phone` : ""}${asOf ? ` · copy from ${asOf}` : ""}`,
    sync: `Syncing ${waiting}…`, done: "Synced", fail: `${failed} not sent`, wait: `${waiting} waiting`,
  }[state];
  const Icon = { off: CloudOff, sync: Cloud, done: CloudCheck, fail: CloudAlert, wait: Cloud }[state];
  return (
    <>
      <button type="button" className={`crx-net ${state}`} onClick={() => setOpen(true)} aria-live="polite" title={label}>
        <span className="crx-net-ic"><Icon size={17} />{state === "sync" && <LoaderCircle size={12} className="crx-spin" />}</span>
        <span className="crx-net-t">{label}</span>
      </button>
      {open && (
        <div className="crx-scrim" onClick={() => setOpen(false)}>
          <div className="crx-sheet" role="dialog" aria-label="Saved on this phone" onClick={(e) => e.stopPropagation()}>
            <span className="crx-grab" aria-hidden="true" />
            <div className="crx-form">
              <header className="crx-sh-h"><span className={`crx-net-big ${state}`}><Icon size={20} /></span>
                <span><b>{online ? (syncing ? "Syncing" : q.length ? "Saved on this phone" : "All sent") : "No internet"}</b>
                  <small>{online ? "Everything goes up by itself while the line is on." : "Calls, visits, promises and money you log are kept here and go up by themselves when the line is back."}</small></span>
                <button type="button" className="crx-x" onClick={() => setOpen(false)} aria-label="Close"><X size={16} /></button></header>
              {q.length === 0 && <p className="crx-empty">Nothing waiting.</p>}
              {q.map((x) => (
                <div key={x.id} className="crx-q">
                  <span className={`crx-q-s ${x.state}`}>{x.state === "sending" ? <LoaderCircle size={13} className="crx-spin" /> : x.state === "failed" ? "!" : "•"}</span>
                  <span className="crx-q-t"><b>{x.label}</b><small>{x.sub} · {new Date(x.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</small>
                    {x.error && <small className="bad">{x.error}</small>}</span>
                  {x.state === "failed" ? <button type="button" className="crx-link" onClick={() => dropQueued(x.id)}>Remove</button> : <em>{x.state === "sending" ? "Sending" : "Waiting"}</em>}
                </div>
              ))}
              {online && waiting > 0 && !syncing && <button type="button" className="crx-btn" onClick={sync}>Send now</button>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
