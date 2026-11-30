"use client";

import { useEffect, useState, useTransition } from "react";
import { Smartphone, QrCode, X } from "lucide-react";
import type { PhoneCode } from "@/lib/hr-actions";
import type { ActionResult } from "@/lib/actions";

const ago = (iso: string | null) => {
  if (!iso) return "not used yet";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 2 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/**
 * Connect the staff app to this employee (2026-11-30): a ten-minute code shown
 * as a QR for the app to scan, and the phones already connected, each with a
 * way to disconnect it (a lost phone, a phone handed on).
 */
export function PhonePairing({ issue, revoke, employeeId, devices, active }: {
  issue: (employeeId: string) => Promise<PhoneCode>;
  revoke: (deviceId: string) => Promise<ActionResult>;
  employeeId: string; active: boolean;
  devices: { id: string; name: string; platform: string | null; created_at: string; last_seen_at: string | null }[];
}) {
  const [code, setCode] = useState<PhoneCode | null>(null);
  const [left, setLeft] = useState(0);
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!code || !("ok" in code)) return;
    setLeft(600);
    const t = setInterval(() => setLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [code]);
  return (
    <section className="card fa-panel phone-pair">
      <div className="fa-panel-head"><h2><Smartphone size={15} aria-hidden="true" /> Staff app</h2></div>
      {devices.length === 0 && !code && <p className="fa-muted">No phone connected. Connect one so they can clock in with GPS and ask for leave from their phone.</p>}
      {devices.map((d) => (
        <div key={d.id} className="phone-row">
          <div><b>{d.name}</b><span className="fa-muted">{d.platform ? `${d.platform} · ` : ""}last seen {ago(d.last_seen_at)}</span></div>
          <button type="button" className="ie-btn sm" disabled={busy}
            onClick={() => { if (confirm(`Disconnect ${d.name}? It will need a new code to connect again.`)) start(async () => { const r = await revoke(d.id); setMsg("error" in r ? r.error : null); }); }}>
            <X size={13} aria-hidden="true" /> Disconnect</button>
        </div>
      ))}
      {code && "ok" in code && left > 0 ? (
        <div className="phone-qr">
          <div className="phone-qr-img" dangerouslySetInnerHTML={{ __html: code.qr }} />
          <div>
            <b className="phone-code">{code.code}</b>
            <span className="fa-muted">Open the staff app and scan this, or type the code. It works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} more.</span>
          </div>
        </div>
      ) : code && "ok" in code ? <p className="fa-muted">That code has expired.</p> : null}
      {code && "error" in code && <div className="alert" role="alert">{code.error}</div>}
      {msg && <div className="alert" role="alert">{msg}</div>}
      {active && (
        <button type="button" className="ie-btn" disabled={busy} onClick={() => start(async () => setCode(await issue(employeeId)))}>
          <QrCode size={14} aria-hidden="true" /> {code && "ok" in code && left > 0 ? "New code" : devices.length ? "Connect another phone" : "Connect a phone"}
        </button>
      )}
    </section>
  );
}
