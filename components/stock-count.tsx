"use client";

import { useActionState, useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Camera, Check, ChevronDown, ChevronRight, CloudOff, LoaderCircle, RotateCcw, Minus, Plus, AlertTriangle, Cloud } from "lucide-react";
import { lookupKeys } from "@/lib/imei";
import { notify } from "@/components/toast";
import { CameraScan } from "@/components/camera-scan";
import { startCount, sendScans, readCount, sendCount, setReason, markHandled, reopenCount, closeCount, type ScanIn } from "@/lib/stock-count-actions";
import type { ScanKind } from "@/lib/stock-count";

/**
 * Stock counts (0261), from the approved preview: phone first, a Bluetooth
 * scanner (or the camera) reads each box, the screen says at once whether it
 * is expected, already counted, booked somewhere else or unknown. Scans are
 * kept on the phone and sent in batches, so a warehouse without signal loses
 * nothing; several phones count the same shelf and see each other's scans.
 */

type Item = { id: string; name: string; model: string; serial: boolean; system: number; codes: string[] };
type State = { found: string[]; qty: Record<string, number>; extra: { serial: string; kind: ScanKind; item: string | null }[]; people: { name: string; n: number }[] };
type Last = { tone: "ok" | "again" | "warn" | "bad" | "wait"; title: string; sub: string; code?: string; waitId?: string };
const groupBy = <T,>(xs: T[], k: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of xs) m.set(k(x), [...(m.get(k(x)) ?? []), x]); return [...m.entries()]; };

const n0 = (v: number) => Math.round(v).toLocaleString("en-US");
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

/* ------------------------------------------------------------- start --- */

export function StartCount({ locations, groups, canManage }: { locations: { id: string; name: string }[]; groups: { id: string; name: string }[]; canManage: boolean }) {
  const [state, action, pending] = useActionState(startCount, null);
  const [group, setGroup] = useState("");
  useEffect(() => { if (state?.error) notify("error", state.error); }, [state]);
  return (
    <form action={action} className="stc-card stc-start">
      <div className="stc-card-h"><b>Start a count</b></div>
      <label className="stc-f"><span>Where</span>
        <select name="location_id" defaultValue={locations[0]?.id} required>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <div className="stc-f"><span>What to count</span>
        <input type="hidden" name="item_group_id" value={group} />
        <div className="stc-chips">
          <button type="button" className={group === "" ? "on" : ""} onClick={() => setGroup("")}>Everything here</button>
          {groups.map((g) => <button type="button" key={g.id} className={group === g.id ? "on" : ""} onClick={() => setGroup(g.id)}>{g.name}</button>)}
        </div></div>
      {canManage ? (
        <label className="stc-toggle"><input type="checkbox" name="blind" />
          <span><b>Blind count</b><small>Staff counting do not see what the books expect, only what they scanned. Staff who start a count always count blind.</small></span></label>
      ) : <p className="stc-fine">You count blind: the screen shows what you scanned, and the manager sees the difference.</p>}
      <button className="stc-btn wide" disabled={pending}>{pending ? "Starting…" : "Start counting"}</button>
      <p className="stc-fine">Sales keep working while you count. A phone sold during the count drops off by itself when the count is sent.</p>
    </form>
  );
}

/* ------------------------------------------------------------ counting --- */

export function CountScreen({ count, items, expected, initial, hideSystem, me }: {
  count: { id: string; count_no: string; location_name: string; scope: string };
  items: Item[]; expected: { serial: string; item_id: string }[]; initial: State; hideSystem: boolean; me: string;
}) {
  const router = useRouter();
  const key = `stc-queue-${count.id}`;
  const [server, setServer] = useState<State>(initial);
  const [queue, setQueue] = useState<ScanIn[]>([]);
  const [online, setOnline] = useState(true);
  const [sending, setSending] = useState(false);
  const [last, setLast] = useState<Last | null>(null);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<"book" | "missing" | "found" | "extra" | "qty">("book");
  const [open, setOpen] = useState<string[]>([]);
  const [cam, setCam] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [note, setNote] = useState("");
  const [busy, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const exp = useMemo(() => new Map(expected.map((e) => [e.serial, e])), [expected]);
  const codes = useMemo(() => {
    const m = new Map<string, { id: string; f: number }>();
    for (const it of items) if (!it.serial) for (const c of it.codes) { const [code, f] = c.split("*"); m.set(code.toLowerCase(), { id: it.id, f: Number(f) || 1 }); }
    return m;
  }, [items]);

  // What is on screen: everything the server has, plus what waits on this phone.
  const found = useMemo(() => {
    const s = new Set(server.found);
    for (const x of queue) if (!x.itemId) for (const k of lookupKeys(x.value)) if (exp.has(k)) s.add(k);
    return s;
  }, [server.found, queue, exp]);
  const qtyOf = useCallback((id: string) => {
    let v = server.qty[id] ?? 0;
    for (const x of queue) {
      if (x.itemId === id) v += x.qty ?? 0;
      else if (!x.itemId) { const c = codes.get(x.value.toLowerCase()); if (c?.id === id) v += c.f; }
    }
    return v;
  }, [server.qty, queue, codes]);

  // The waiting list survives a reload and a lost signal.
  useEffect(() => {
    try { setQueue(JSON.parse(localStorage.getItem(key) ?? "[]")); } catch { /* none */ }
    setOnline(navigator.onLine);
    const up = () => setOnline(true), down = () => setOnline(false);
    addEventListener("online", up); addEventListener("offline", down);
    return () => { removeEventListener("online", up); removeEventListener("offline", down); };
  }, [key]);
  const save = (qq: ScanIn[]) => { setQueue(qq); try { localStorage.setItem(key, JSON.stringify(qq)); } catch { /* full */ } };
  const queueRef = useRef(queue); queueRef.current = queue;

  const flush = useCallback(async () => {
    const batch = queueRef.current.slice(0, 200);
    if (!batch.length || sending) return;
    setSending(true);
    try {
      const r = await sendScans(count.id, batch);
      if ("error" in r) { notify("error", r.error); if (/already sent/.test(r.error)) { save([]); router.refresh(); } return; }
      const sent = new Set(batch.map((b) => b.clientId));
      save(queueRef.current.filter((x) => !sent.has(x.clientId)));
      setServer(r.state);
      // A scan the phone could not judge gets its answer now.
      setLast((l) => {
        if (l?.tone !== "wait") return l;
        const res = r.results.find((x) => x.clientId === l.waitId);
        return res ? judged(res.kind, res.note, res.serial, res.itemId ? byId.get(res.itemId)?.name ?? null : null) : l;
      });
      setOnline(true);
    } catch { setOnline(false); } finally { setSending(false); }
  }, [count.id, sending, byId, router]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (queue.length && online) { const t = setTimeout(flush, 600); return () => clearTimeout(t); } }, [queue, online, flush]);
  // Other phones' scans arrive every few seconds.
  useEffect(() => {
    const t = setInterval(async () => {
      if (queueRef.current.length || document.hidden) return;
      try { const r = await readCount(count.id); if ("state" in r) setServer(r.state); } catch { /* offline */ }
    }, 8000);
    return () => clearInterval(t);
  }, [count.id]);
  useEffect(() => { input.current?.focus(); }, []);

  function judged(kind: ScanKind, note: string | null, serial: string | null, item: string | null): Last {
    if (kind === "ELSEWHERE") return { tone: "warn", title: note ?? "Booked somewhere else", sub: `${item ?? "Phone"}. Put it aside: a transfer fixes it.`, code: serial ?? undefined };
    if (kind === "UNKNOWN") return { tone: "bad", title: "Not in the books here", sub: `${note ?? ""}${item ? ` · ${item}` : ""}. Put it aside for the manager.`, code: serial ?? undefined };
    return { tone: "ok", title: item ?? "Counted", sub: "" };
  }

  const scan = (raw: string) => {
    const v = raw.trim();
    if (!v) return;
    setQ("");
    const keys = lookupKeys(v);
    const hit = keys.find((k) => exp.has(k));
    if (hit) {
      const it = byId.get(exp.get(hit)!.item_id);
      if (found.has(hit)) { setLast({ tone: "again", title: "Already counted", sub: it?.name ?? "", code: hit }); navigator.vibrate?.([50, 40, 50]); return; }
      save([...queue, { clientId: uid(), value: hit, at: new Date().toISOString() }]);
      setLast({ tone: "ok", title: it?.model ?? "Counted", sub: `${it?.name ?? ""}${hideSystem ? "" : ` · ${found.size + 1} of ${expected.length}`}`, code: hit });
      navigator.vibrate?.(30);
      return;
    }
    const c = codes.get(v.toLowerCase());
    if (c) {
      const it = byId.get(c.id)!;
      save([...queue, { clientId: uid(), value: v, at: new Date().toISOString() }]);
      setLast({ tone: "ok", title: it.name, sub: `+${c.f} · ${n0(qtyOf(c.id) + c.f)} counted` });
      navigator.vibrate?.(30);
      return;
    }
    if (server.extra.some((x) => keys.includes(x.serial))) { setLast({ tone: "again", title: "Already scanned", sub: "Set aside earlier for the manager.", code: v }); return; }
    const waitId = uid();
    save([...queue, { clientId: waitId, value: v, at: new Date().toISOString() }]);
    setLast({ tone: "wait", title: online ? "Checking…" : "Saved on this phone", sub: online ? "Looking this up in the books." : "It is checked when the signal is back.", code: v, waitId });
    navigator.vibrate?.([60, 40, 60]);
  };
  const bump = (id: string, d: number) => save([...queue, { clientId: uid(), value: "", itemId: id, qty: d, at: new Date().toISOString() }]);

  const serialItems = items.filter((i) => i.serial);
  const qtyItems = items.filter((i) => !i.serial);
  const missing = expected.filter((e) => !found.has(e.serial));
  const counted = found.size + server.extra.length;
  const pct = expected.length ? Math.round((found.size / expected.length) * 100) : 0;
  const rows = useMemo(() => {
    const m = new Map<string, { model: string; system: number; counted: number; kids: { name: string; system: number; counted: number }[] }>();
    for (const it of serialItems) {
      const system = expected.filter((e) => e.item_id === it.id).length;
      const c = expected.filter((e) => e.item_id === it.id && found.has(e.serial)).length + server.extra.filter((x) => x.item === it.name).length;
      if (!system && !c) continue;
      const g = m.get(it.model) ?? { model: it.model, system: 0, counted: 0, kids: [] };
      g.system += system; g.counted += c; g.kids.push({ name: it.name, system, counted: c }); m.set(it.model, g);
    }
    return [...m.values()];
  }, [serialItems, expected, found, server.extra]);
  const qtyRows = qtyItems.filter((i) => i.system || qtyOf(i.id)).map((i) => ({ name: i.name, system: i.system, counted: qtyOf(i.id), id: i.id }));
  const unknown = server.extra.filter((x) => !x.item).length;

  const finish = () => start(async () => {
    await flush();
    if (queueRef.current.length) { notify("error", "Some scans are still on this phone. Wait for the signal, then send."); return; }
    const r = await sendCount(count.id, note);
    if ("error" in r) { notify("error", r.error); return; }
    try { localStorage.removeItem(key); } catch { /* none */ }
    notify("success", `${count.count_no} sent`);
    location.reload();
  });

  const cloud = !online ? <span className="stc-cloud off"><CloudOff size={14} /> {queue.length} on this phone</span>
    : queue.length || sending ? <span className="stc-cloud"><LoaderCircle size={14} className="spin" /> Sending</span>
    : <span className="stc-cloud ok"><Cloud size={14} /> Saved</span>;

  return (
    <div className="stc count">
      <header className="stc-bar">
        <span className="stc-bar-t"><b>{count.count_no} · {count.scope}</b><small>{count.location_name} · counting as {me}</small></span>
        {cloud}
      </header>
      <div className="stc-grid">
        <div className="stc-left">
          <section className="stc-card stc-scan">
            <div className="stc-ring" style={{ ["--p" as string]: hideSystem ? 0 : pct }}>
              <div><b>{n0(hideSystem ? counted : found.size)}</b><small>{hideSystem ? "counted" : `of ${n0(expected.length)}`}</small></div>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); scan(q); }} className="stc-input">
              <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false}
                enterKeyHint="done" placeholder="Scan an IMEI or barcode" aria-label="Scan an IMEI or barcode" />
              <button type="button" className="stc-cam" aria-label="Scan with the camera" onClick={() => setCam(true)}><Camera size={20} /></button>
            </form>
            {cam && <CameraScan pairs={false} onClose={() => setCam(false)} onAdd={(f) => { setCam(false); for (const x of f) scan(x.imei); }} />}
            {last ? (
              <div className={`stc-last ${last.tone}`} key={`${last.code}-${counted}-${queue.length}`} role="status" aria-live="polite">
                <span className="stc-last-i">{last.tone === "ok" ? <Check size={20} /> : last.tone === "again" ? <RotateCcw size={18} /> : last.tone === "wait" ? <LoaderCircle size={18} className="spin" /> : <AlertTriangle size={18} />}</span>
                <span><b>{last.title}</b>{last.sub && <small>{last.sub}</small>}{last.code && <code>{last.code}</code>}</span>
              </div>
            ) : <p className="stc-fine c">Point the scanner at the IMEI barcode on the box. Every scan shows here.</p>}
            {server.people.length > 1 && <p className="stc-fine c">{server.people.map((p) => `${p.name} ${p.n}`).join(" · ")}</p>}
          </section>
        </div>
        <div className="stc-right">
          <section className="stc-card stc-lists">
            <div className="stc-tabs" role="tablist">
              {([["book", hideSystem ? "Counted" : "System vs counted", counted], ...(hideSystem ? [] : [["missing", "Missing", missing.length]]),
                 ["extra", "Extra", server.extra.length], ["qty", "Accessories", qtyRows.length]] as [typeof tab, string, number][])
                .map(([k, l, n]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}<i className={k === "extra" && n ? "warn" : ""}>{n}</i></button>)}
            </div>
            {tab === "book" && (
              <div className="stc-tablewrap"><table className="stc-table">
                <thead><tr><th>Product</th>{!hideSystem && <th className="n"><span className="lg">In system</span><span className="sm">System</span></th>}<th className="n">Counted</th>{!hideSystem && <th className="n"><span className="lg">Difference</span><span className="sm">Diff</span></th>}</tr></thead>
                <tbody>
                  {rows.length === 0 && qtyRows.length === 0 && <tr><td colSpan={4} className="stc-empty">Nothing here yet.</td></tr>}
                  {rows.map((g) => [
                    <tr key={g.model}>
                      <td><button className="stc-tw" aria-expanded={open.includes(g.model)} onClick={() => setOpen((o) => o.includes(g.model) ? o.filter((x) => x !== g.model) : [...o, g.model])}>
                        {open.includes(g.model) ? <ChevronDown size={14} /> : <ChevronRight size={14} />} <b>{g.model}</b></button></td>
                      {!hideSystem && <td className="n">{g.system}</td>}<td className="n"><b>{g.counted}</b></td>{!hideSystem && <Diff d={g.counted - g.system} />}
                    </tr>,
                    ...(open.includes(g.model) ? g.kids.map((k) => <tr key={g.model + k.name} className="kid"><td><span className="stc-tk">{k.name}</span></td>
                      {!hideSystem && <td className="n">{k.system}</td>}<td className="n">{k.counted}</td>{!hideSystem && <Diff d={k.counted - k.system} />}</tr>) : []),
                  ])}
                  {unknown > 0 && <tr><td><b>Not in the books</b><small>IMEIs no purchase recorded</small></td>{!hideSystem && <td className="n">0</td>}<td className="n"><b>{unknown}</b></td>{!hideSystem && <Diff d={unknown} />}</tr>}
                  {qtyRows.length > 0 && <tr className="sep"><td colSpan={4}>Accessories</td></tr>}
                  {qtyRows.map((r) => <tr key={r.id}><td><b>{r.name}</b></td>{!hideSystem && <td className="n">{n0(r.system)}</td>}<td className="n"><b>{n0(r.counted)}</b></td>{!hideSystem && <Diff d={r.counted - r.system} />}</tr>)}
                </tbody>
              </table></div>)}
            {tab === "missing" && (missing.length === 0 ? <p className="stc-empty">Everything the books expect here is counted.</p> :
              groupBy(missing, (e) => byId.get(e.item_id)?.model ?? "Other").map(([model, us]) => (
                <div key={model} className="stc-group">
                  <button className="stc-group-h" aria-expanded={open.includes("m:" + model)} onClick={() => setOpen((o) => o.includes("m:" + model) ? o.filter((x) => x !== "m:" + model) : [...o, "m:" + model])}>
                    <span><b>{model}</b><small>{groupBy(us, (e) => byId.get(e.item_id)?.name ?? "").map(([n, xs]) => `${xs.length} × ${n}`).join(" · ")}</small></span>
                    <em>{us.length}</em>{open.includes("m:" + model) ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  {open.includes("m:" + model) && us.map((u) => <div key={u.serial} className="stc-unit"><span><small>{byId.get(u.item_id)?.name}</small><code>{u.serial}</code></span></div>)}
                </div>)))}
            {tab === "extra" && (server.extra.length === 0 ? <p className="stc-empty">Nothing unexpected so far.</p> : server.extra.map((x) => (
              <div key={x.serial} className="stc-unit"><span><b>{x.item ?? "Unknown phone"}</b><small>{x.kind === "ELSEWHERE" ? "In stock at another place" : "Not in stock in the books"}</small><code>{x.serial}</code></span>
                <em className="stc-pill warn">Put aside</em></div>)))}
            {tab === "qty" && <QtyList items={qtyItems} qtyOf={qtyOf} bump={bump} hideSystem={hideSystem} />}
          </section>
        </div>
      </div>
      <footer className="stc-foot">
        <span><b>{n0(found.size)}</b> phones · <b>{n0(qtyRows.reduce((a, r) => a + r.counted, 0))}</b> accessories</span>
        <button className="stc-btn" onClick={() => setFinishing(true)}>Finish & send</button>
      </footer>
      {finishing && (
        <div className="stc-sheet" role="dialog" aria-modal="true" aria-label="Send the count">
          <div className="stc-sheet-b">
            <h2>Send {count.count_no}?</h2>
            <p className="stc-fine">Scanning stops for everyone. The books are compared with everything counted, and the manager settles the difference.{hideSystem ? "" : ` ${missing.length} missing, ${server.extra.length} extra so far.`}</p>
            <label className="stc-f"><span>Note for the manager</span><textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Two boxes at the shop window, recounted" /></label>
            <div className="stc-sheet-f"><button className="stc-btn ghost" onClick={() => setFinishing(false)}>Keep counting</button>
              <button className="stc-btn" disabled={busy} onClick={finish}>{busy ? "Sending…" : "Send"}</button></div>
          </div>
        </div>)}
    </div>
  );
}

function Diff({ d }: { d: number }) {
  return <td className={`n stc-d ${d < 0 ? "bad" : d > 0 ? "warn" : "ok"}`}>{d === 0 ? "0" : d > 0 ? `+${n0(d)}` : `−${n0(-d)}`}</td>;
}

function QtyList({ items, qtyOf, bump, hideSystem }: { items: Item[]; qtyOf: (id: string) => number; bump: (id: string, d: number) => void; hideSystem: boolean }) {
  const [f, setF] = useState("");
  const shown = items.filter((i) => (f ? (i.name + " " + i.codes.join(" ")).toLowerCase().includes(f.toLowerCase()) : i.system || qtyOf(i.id))).slice(0, 60);
  return (
    <>
      <input className="stc-filter" value={f} onChange={(e) => setF(e.target.value)} placeholder="Find an accessory to count by hand" aria-label="Find an accessory" />
      {shown.length === 0 && <p className="stc-empty">{f ? "No accessory matches." : "Scan an accessory's barcode, or find it above."}</p>}
      {shown.map((i) => {
        const v = qtyOf(i.id);
        return (
          <div key={i.id} className="stc-acc">
            <span><b>{i.name}</b><small>{hideSystem ? "" : `${n0(i.system)} in system`}</small></span>
            <span className="stc-step">
              <button type="button" onClick={() => v > 0 && bump(i.id, -1)} aria-label={`One less ${i.name}`}><Minus size={16} /></button>
              <input inputMode="numeric" value={v} aria-label={`${i.name} counted`} onChange={(e) => { const t = Number(e.target.value.replace(/\D/g, "")) || 0; if (t !== v) bump(i.id, t - v); }} />
              <button type="button" onClick={() => bump(i.id, 1)} aria-label={`One more ${i.name}`}><Plus size={16} /></button>
            </span>
          </div>);
      })}
    </>
  );
}

/* --------------------------------------------------------- settling --- */

export function ReasonPick({ countId, lineId, value, options, labels, disabled }: { countId: string; lineId: string; value: string; options: string[]; labels: Record<string, string>; disabled?: boolean }) {
  const router = useRouter();
  const [v, setV] = useState(value);
  const [busy, start] = useTransition();
  return (
    <select className="stc-reason" value={v} disabled={disabled || busy} aria-label="What happened"
      onChange={(e) => { const nv = e.target.value; setV(nv); start(async () => { const r = await setReason(countId, lineId, nv); if ("error" in r) { notify("error", r.error); setV(value); } else router.refresh(); }); }}>
      {options.map((o) => <option key={o} value={o}>{labels[o]}</option>)}
    </select>
  );
}

export function CountButton({ kind, countId, lineIds, label, tone }: { kind: "handled" | "reopen" | "close"; countId: string; lineIds?: string[]; label: string; tone?: "ghost" }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const go = () => start(async () => {
    if (kind === "reopen" && !confirm("Count this again? The differences are dropped and scanning goes on.")) return;
    if (kind === "close" && !confirm("Close this count? Differences not settled stay as they are in the books.")) return;
    const r = kind === "handled" ? await markHandled(countId, lineIds ?? []) : kind === "reopen" ? await reopenCount(countId) : await closeCount(countId);
    if ("error" in r) notify("error", r.error); else { notify("success", kind === "handled" ? "Marked handled" : kind === "reopen" ? "Counting again" : "Count closed"); router.refresh(); }
  });
  return <button type="button" className={`stc-btn${tone ? " " + tone : ""}`} disabled={busy} onClick={go}>{busy ? "…" : label}</button>;
}
