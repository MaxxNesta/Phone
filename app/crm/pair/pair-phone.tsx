"use client";

import { useEffect, useState, useTransition } from "react";
import { peekPhoneCode, connectPhone } from "@/lib/crm-pair-actions";

/**
 * The phone's camera opens /crm/pair#code=XXXX-XXXX. The code stays after
 * "#" (never sent in a request line); the page asks before it signs in, and
 * clears the code from the address once used.
 */
export function PairPhone() {
  const [code, setCode] = useState("");
  const [who, setWho] = useState<{ company: string; name: string } | null>(null);
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const look = (c: string) => start(async () => {
    setErr("");
    const r = await peekPhoneCode(c);
    if ("error" in r) { setErr(r.error); setWho(null); } else setWho(r);
  });
  useEffect(() => {
    const m = /code=([A-Za-z0-9-]+)/.exec(location.hash);
    if (m) { setCode(m[1]); look(m[1]); history.replaceState(null, "", location.pathname); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const go = () => start(async () => {
    const r = await connectPhone(code);
    if ("error" in r) setErr(r.error); else location.replace("/crm/today");
  });
  return (
    <div className="crx-pair">
      <span className="crx-mark" style={{ margin: "0 auto" }} aria-hidden="true"><i /><i /><i /></span>
      {who ? (<>
        <h1>Sign in as {who.name}?</h1>
        <p>{who.company} · Customer follow-up. This phone stays signed in until a manager disconnects it.</p>
        <button type="button" className="crx-btn" disabled={pending} onClick={go}>{pending ? "Signing in…" : "Sign in"}</button>
      </>) : (<>
        <h1>Connect this phone</h1>
        <p>Scan the code your manager shows, or type it here.</p>
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX" maxLength={12} autoCapitalize="characters" aria-label="Code" />
        <button type="button" className="crx-btn" disabled={pending || code.replace(/[^A-Za-z0-9]/g, "").length < 8} onClick={() => look(code)}>Next</button>
      </>)}
      {err && <p className="bad">{err}</p>}
    </div>
  );
}
