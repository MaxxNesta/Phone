"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Smartphone, QrCode, X, Check } from "lucide-react";
import type { PhoneCode } from "@/lib/hr-actions";
import type { ActionResult } from "@/lib/actions";

const ago = (iso: string | null) => {
  if (!iso) return "not used yet";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 2 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/**
 * Connect the staff app to this employee (2026-11-30): a ten-minute code shown
 * as a QR (a link to /staff with the code after "#", 2026-12-01: the phone's
 * own camera opens it, or the app scans it), and the phones already connected,
 * each with a way to disconnect it (a lost phone, a phone handed on). While
 * the QR shows, the page refreshes every few seconds so a phone that connects
 * turns up at once and the QR closes.
 */
export function PhonePairing({ issue, revoke, employeeId, devices, active, title = "Staff app", blurb = "No phone yet. Connect one so they can clock in with GPS and ask for leave from their phone.", app = "the staff app" }: {
  issue: (employeeId: string) => Promise<PhoneCode>;
  revoke: (deviceId: string) => Promise<ActionResult>;
  employeeId: string; active: boolean;
  /** The driver app reuses this panel (2026-12-01): its own heading and words. */
  title?: string; blurb?: string; app?: string;
  devices: { id: string; name: string; platform: string | null; created_at: string; last_seen_at: string | null }[];
}) {
  const router = useRouter();
  const [code, setCode] = useState<PhoneCode | null>(null);
  const [left, setLeft] = useState(0);
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [joined, setJoined] = useState<string | null>(null);
  const had = useRef(devices.length);
  const showing = Boolean(code && "ok" in code && left > 0);

  useEffect(() => {
    if (!code || !("ok" in code)) return;
    setLeft(600);
    const t = setInterval(() => setLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [code]);
  // While the QR is up, look for the phone every few seconds.
  useEffect(() => {
    if (!showing) return;
    const t = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(t);
  }, [showing, router]);
  // A new phone arrived: close the QR and say so.
  useEffect(() => {
    if (devices.length > had.current && code) { setJoined(devices[0]?.name ?? "A phone"); setCode(null); }
    had.current = devices.length;
  }, [devices, code]);

  const connected = devices.length > 0;
  return (
    <section className="card fa-panel phone-pair">
      <div className="fa-panel-head">
        <h2><Smartphone size={15} aria-hidden="true" /> {title}</h2>
        <span className={`phone-state${connected ? " on" : ""}`}>{connected ? (devices.length > 1 ? `${devices.length} phones connected` : "Connected") : "Not connected"}</span>
      </div>
      {joined && <div className="phone-joined" role="status"><Check size={15} aria-hidden="true" /> {joined} is connected.</div>}
      {!connected && !showing && <p className="fa-muted">{blurb}</p>}
      {devices.map((d) => (
        <div key={d.id} className="phone-row">
          <span className="phone-dot" aria-hidden="true" />
          <div><b>{d.name}</b><span className="fa-muted">{d.platform === "web" ? "Web" : d.platform === "android" ? "Android" : d.platform === "ios" ? "iPhone" : "Phone"} · last seen {ago(d.last_seen_at)}</span></div>
          <button type="button" className="phone-off" disabled={busy}
            onClick={() => { if (confirm(`Disconnect ${d.name}? It will need a new code to connect again.`)) start(async () => { const r = await revoke(d.id); setMsg("error" in r ? r.error : null); setJoined(null); }); }}>
            <X size={13} aria-hidden="true" /> Disconnect</button>
        </div>
      ))}
      {code && "ok" in code && left > 0 ? (
        <div className="phone-qr">
          <div className="phone-qr-img" dangerouslySetInnerHTML={{ __html: code.qr }} />
          <div>
            <span className="fa-muted">Scan with the phone&apos;s camera or {app}, or type</span>
            <b className="phone-code">{code.code}</b>
            <span className="phone-timer">Works once · {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} left</span>
            <span className="fa-muted">Waiting for the phone…</span>
          </div>
        </div>
      ) : code && "ok" in code ? <p className="fa-muted">That code has expired. Make a new one.</p> : null}
      {code && "error" in code && <div className="alert" role="alert">{code.error}</div>}
      {msg && <div className="alert" role="alert">{msg}</div>}
      {active && (
        <button type="button" className="ie-btn" disabled={busy} onClick={() => start(async () => { setJoined(null); setCode(await issue(employeeId)); })}>
          <QrCode size={14} aria-hidden="true" /> {showing ? "New code" : connected ? "Connect another phone" : "Connect a phone"}
        </button>
      )}
    </section>
  );
}
