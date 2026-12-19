"use client";

import { useActionState, useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Camera, Check, ChevronDown, ChevronRight, CloudOff, LoaderCircle, RotateCcw, Minus, Plus, AlertTriangle, Cloud } from "lucide-react";
import { lookupKeys } from "@/lib/imei";
import { notify } from "@/components/toast";
import { CameraScan } from "@/components/camera-scan";
import { startCount, sendScans, readCount, sendCount, setReason, markHandled, reopenCount, closeCount, type ScanIn } from "@/lib/stock-count-actions";
import type { ScanKind } from "@/lib/stock-count";
import { SearchSelect } from "@/components/search-select";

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
  const t = useTranslations("stockCount");
  const [state, action, pending] = useActionState(startCount, null);
  const [group, setGroup] = useState("");
  useEffect(() => { if (state?.error) notify("error", state.error); }, [state]);
  return (
    <form action={action} className="stc-card stc-start">
      <div className="stc-card-h"><b>{t("startTitle")}</b></div>
      <label className="stc-f"><span>{t("where")}</span>
        <select name="location_id" defaultValue={locations[0]?.id} required>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label className="stc-f"><span>{t("whatToCount")}</span>
        {/* Hundreds of categories: a search box, not a wall of buttons (owner 2026-12-19). */}
        <SearchSelect name="item_group_id" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="">{t("everythingHere")}</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </SearchSelect></label>
      {canManage ? (
        <label className="stc-toggle"><input type="checkbox" name="blind" />
          <span><b>{t("blindCount")}</b><small>{t("blindHint")}</small></span></label>
      ) : <p className="stc-fine">{t("youBlind")}</p>}
      <button className="stc-btn wide" disabled={pending}>{pending ? t("starting") : t("startBtn")}</button>
      <p className="stc-fine">{t("salesKeep")}</p>
    </form>
  );
}

/* ------------------------------------------------------------ counting --- */

export function CountScreen({ count, items, expected, initial, hideSystem, me }: {
  count: { id: string; count_no: string; location_name: string; scope: string };
  items: Item[]; expected: { serial: string; item_id: string }[]; initial: State; hideSystem: boolean; me: string;
}) {
  const t = useTranslations("stockCount");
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
    if (kind === "ELSEWHERE") return { tone: "warn", title: note ?? t("bookedElsewhere"), sub: t("elsewhereSub", { item: item ?? t("phoneWord") }), code: serial ?? undefined };
    if (kind === "UNKNOWN") return { tone: "bad", title: t("notInBooksHere"), sub: t("unknownSub", { what: `${note ?? ""}${item ? ` · ${item}` : ""}` }), code: serial ?? undefined };
    return { tone: "ok", title: item ?? t("counted"), sub: "" };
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
      setLast({ tone: "ok", title: it?.model ?? t("counted"), sub: `${it?.name ?? ""}${hideSystem ? "" : ` · ${found.size + 1} of ${expected.length}`}`, code: hit });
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
    if (server.extra.some((x) => keys.includes(x.serial))) { setLast({ tone: "again", title: t("alreadyScanned"), sub: t("setAside"), code: v }); return; }
    const waitId = uid();
    save([...queue, { clientId: waitId, value: v, at: new Date().toISOString() }]);
    setLast({ tone: "wait", title: online ? t("checking") : t("savedOnPhone"), sub: online ? t("lookingUp") : t("checkedLater"), code: v, waitId });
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

  const cloud = !online ? <span className="stc-cloud off"><CloudOff size={14} /> {t("onPhone", { n: queue.length })}</span>
    : queue.length || sending ? <span className="stc-cloud"><LoaderCircle size={14} className="spin" /> {t("sending")}</span>
    : <span className="stc-cloud ok"><Cloud size={14} /> {t("saved")}</span>;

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
                enterKeyHint="done" placeholder={t("scanPlaceholder")} aria-label={t("scanPlaceholder")} />
              <button type="button" className="stc-cam" aria-label={t("scanCamera")} onClick={() => setCam(true)}><Camera size={20} /></button>
            </form>
            {cam && <CameraScan pairs={false} onClose={() => setCam(false)} onAdd={(f) => { setCam(false); for (const x of f) scan(x.imei); }} />}
            {last ? (
              <div className={`stc-last ${last.tone}`} key={`${last.code}-${counted}-${queue.length}`} role="status" aria-live="polite">
                <span className="stc-last-i">{last.tone === "ok" ? <Check size={20} /> : last.tone === "again" ? <RotateCcw size={18} /> : last.tone === "wait" ? <LoaderCircle size={18} className="spin" /> : <AlertTriangle size={18} />}</span>
                <span><b>{last.title}</b>{last.sub && <small>{last.sub}</small>}{last.code && <code>{last.code}</code>}</span>
              </div>
            ) : <p className="stc-fine c">{t("pointScanner")}</p>}
            {server.people.length > 1 && <p className="stc-fine c">{server.people.map((p) => `${p.name} ${p.n}`).join(" · ")}</p>}
          </section>
        </div>
        <div className="stc-right">
          <section className="stc-card stc-lists">
            <div className="stc-tabs" role="tablist">
              {([["book", hideSystem ? t("counted") : t("tabBook"), counted], ...(hideSystem ? [] : [["missing", t("tabMissing"), missing.length]]),
                 ["extra", t("tabExtra"), server.extra.length], ["qty", t("tabAccessories"), qtyRows.length]] as [typeof tab, string, number][])
                .map(([k, l, n]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}<i className={k === "extra" && n ? "warn" : ""}>{n}</i></button>)}
            </div>
            {tab === "book" && (
              <div className="stc-tablewrap"><table className="stc-table">
                <thead><tr><th>{t("colProduct")}</th>{!hideSystem && <th className="n"><span className="lg">{t("inSystem")}</span><span className="sm">{t("system")}</span></th>}<th className="n">{t("counted")}</th>{!hideSystem && <th className="n"><span className="lg">{t("difference")}</span><span className="sm">{t("diff")}</span></th>}</tr></thead>
                <tbody>
                  {rows.length === 0 && qtyRows.length === 0 && <tr><td colSpan={4} className="stc-empty">{t("nothingYet")}</td></tr>}
                  {rows.map((g) => [
                    <tr key={g.model}>
                      <td><button className="stc-tw" aria-expanded={open.includes(g.model)} onClick={() => setOpen((o) => o.includes(g.model) ? o.filter((x) => x !== g.model) : [...o, g.model])}>
                        {open.includes(g.model) ? <ChevronDown size={14} /> : <ChevronRight size={14} />} <b>{g.model}</b></button></td>
                      {!hideSystem && <td className="n">{g.system}</td>}<td className="n"><b>{g.counted}</b></td>{!hideSystem && <Diff d={g.counted - g.system} />}
                    </tr>,
                    ...(open.includes(g.model) ? g.kids.map((k) => <tr key={g.model + k.name} className="kid"><td><span className="stc-tk">{k.name}</span></td>
                      {!hideSystem && <td className="n">{k.system}</td>}<td className="n">{k.counted}</td>{!hideSystem && <Diff d={k.counted - k.system} />}</tr>) : []),
                  ])}
                  {unknown > 0 && <tr><td><b>{t("notInBooks")}</b><small>{t("noPurchase")}</small></td>{!hideSystem && <td className="n">0</td>}<td className="n"><b>{unknown}</b></td>{!hideSystem && <Diff d={unknown} />}</tr>}
                  {qtyRows.length > 0 && <tr className="sep"><td colSpan={4}>{t("tabAccessories")}</td></tr>}
                  {qtyRows.map((r) => <tr key={r.id}><td><b>{r.name}</b></td>{!hideSystem && <td className="n">{n0(r.system)}</td>}<td className="n"><b>{n0(r.counted)}</b></td>{!hideSystem && <Diff d={r.counted - r.system} />}</tr>)}
                </tbody>
              </table></div>)}
            {tab === "missing" && (missing.length === 0 ? <p className="stc-empty">{t("allCounted")}</p> :
              groupBy(missing, (e) => byId.get(e.item_id)?.model ?? "Other").map(([model, us]) => (
                <div key={model} className="stc-group">
                  <button className="stc-group-h" aria-expanded={open.includes("m:" + model)} onClick={() => setOpen((o) => o.includes("m:" + model) ? o.filter((x) => x !== "m:" + model) : [...o, "m:" + model])}>
                    <span><b>{model}</b><small>{groupBy(us, (e) => byId.get(e.item_id)?.name ?? "").map(([n, xs]) => `${xs.length} × ${n}`).join(" · ")}</small></span>
                    <em>{us.length}</em>{open.includes("m:" + model) ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  {open.includes("m:" + model) && us.map((u) => <div key={u.serial} className="stc-unit"><span><small>{byId.get(u.item_id)?.name}</small><code>{u.serial}</code></span></div>)}
                </div>)))}
            {tab === "extra" && (server.extra.length === 0 ? <p className="stc-empty">{t("nothingUnexpected")}</p> : server.extra.map((x) => (
              <div key={x.serial} className="stc-unit"><span><b>{x.item ?? t("unknownPhone")}</b><small>{x.kind === "ELSEWHERE" ? t("stockElsewhere") : t("notInStock")}</small><code>{x.serial}</code></span>
                <em className="stc-pill warn">{t("putAside")}</em></div>)))}
            {tab === "qty" && <QtyList items={qtyItems} qtyOf={qtyOf} bump={bump} hideSystem={hideSystem} />}
          </section>
        </div>
      </div>
      <footer className="stc-foot">
        <span>{t.rich("footTotals", { p: n0(found.size), a: n0(qtyRows.reduce((a, r) => a + r.counted, 0)), b: (c) => <b>{c}</b> })}</span>
        <button className="stc-btn" onClick={() => setFinishing(true)}>{t("finishSend")}</button>
      </footer>
      {finishing && (
        <div className="stc-sheet" role="dialog" aria-modal="true" aria-label={t("sendAria")}>
          <div className="stc-sheet-b">
            <h2>{t("sendQ", { no: count.count_no })}</h2>
            <p className="stc-fine">{t("sendBody")}{hideSystem ? "" : ` ${t("sendSoFar", { m: missing.length, e: server.extra.length })}`}</p>
            <label className="stc-f"><span>{t("noteLabel")}</span><textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("notePlaceholder")} /></label>
            <div className="stc-sheet-f"><button className="stc-btn ghost" onClick={() => setFinishing(false)}>{t("keepCounting")}</button>
              <button className="stc-btn" disabled={busy} onClick={finish}>{busy ? t("sendingDots") : t("send")}</button></div>
          </div>
        </div>)}
    </div>
  );
}

function Diff({ d }: { d: number }) {
  return <td className={`n stc-d ${d < 0 ? "bad" : d > 0 ? "warn" : "ok"}`}>{d === 0 ? "0" : d > 0 ? `+${n0(d)}` : `−${n0(-d)}`}</td>;
}

function QtyList({ items, qtyOf, bump, hideSystem }: { items: Item[]; qtyOf: (id: string) => number; bump: (id: string, d: number) => void; hideSystem: boolean }) {
  const t = useTranslations("stockCount");
  const [f, setF] = useState("");
  const shown = items.filter((i) => (f ? (i.name + " " + i.codes.join(" ")).toLowerCase().includes(f.toLowerCase()) : i.system || qtyOf(i.id))).slice(0, 60);
  return (
    <>
      <input className="stc-filter" value={f} onChange={(e) => setF(e.target.value)} placeholder={t("findAccessoryPh")} aria-label={t("findAccessoryAria")} />
      {shown.length === 0 && <p className="stc-empty">{f ? t("noAccessoryMatch") : t("scanAccessory")}</p>}
      {shown.map((i) => {
        const v = qtyOf(i.id);
        return (
          <div key={i.id} className="stc-acc">
            <span><b>{i.name}</b><small>{hideSystem ? "" : `${n0(i.system)} in system`}</small></span>
            <span className="stc-step">
              <button type="button" onClick={() => v > 0 && bump(i.id, -1)} aria-label={`One less ${i.name}`}><Minus size={16} /></button>
              <input inputMode="numeric" value={v} aria-label={`${i.name} counted`} onChange={(e) => { const nv = Number(e.target.value.replace(/\D/g, "")) || 0; if (nv !== v) bump(i.id, nv - v); }} />
              <button type="button" onClick={() => bump(i.id, 1)} aria-label={`One more ${i.name}`}><Plus size={16} /></button>
            </span>
          </div>);
      })}
    </>
  );
}

/* --------------------------------------------------------- settling --- */

export function ReasonPick({ countId, lineId, value, options, labels, disabled }: { countId: string; lineId: string; value: string; options: string[]; labels: Record<string, string>; disabled?: boolean }) {
  const t = useTranslations("stockCount");
  const router = useRouter();
  const [v, setV] = useState(value);
  const [busy, start] = useTransition();
  return (
    <select className="stc-reason" value={v} disabled={disabled || busy} aria-label={t("whatHappened")}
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
