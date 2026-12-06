"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { AuditEvent, AuditKind } from "@/lib/audit";

/**
 * The audit trail page's body (0253; preview approved 2026-12-06): cards,
 * kind chips, person and search, the events by day, and the picked event's
 * detail — beside the list on a computer, a sheet from the bottom on a phone.
 * The open row is a soft grey fill, no coloured edge (owner).
 */

const KIND: Record<AuditKind, [string, string]> = {
  posted: ["Posted", "k-post"], changed: ["Changed", "k-chg"], voided: ["Voided", "k-void"], created: ["Created", "k-new"],
  removed: ["Removed", "k-void"], signin: ["Sign-in", "k-sign"], access: ["Access", "k-acc"],
};
const ORDER: AuditKind[] = ["posted", "changed", "voided", "created", "removed", "signin", "access"];
const TZ = "Asia/Yangon";
const HUES = ["#DCD7FA", "#F8D9C2", "#CDE7D8", "#F6DCE4", "#D6E2F4", "#F3E6BF"];
const hue = (id: string | null) => (id ? HUES[[...id].reduce((s, c) => s + c.charCodeAt(0), 0) % HUES.length] : "#E5E5EA");
const initialsOf = (e: { initials: string | null; who: string | null }) =>
  e.initials || (e.who ? e.who.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() : "—");

const fieldLabel = (k: string) => { const s = k.replace(/_id$/, "").replace(/_/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };
function shown(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return v.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (typeof v === "string") {
    if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(v)) return "(another record)";
    return v.length > 80 ? `${v.slice(0, 80)}…` : v;
  }
  const j = JSON.stringify(v);
  return j.length > 80 ? `${j.slice(0, 80)}…` : j;
}

/** "posted Sales invoice", "changed Customer or supplier", "failed to sign in as" — the sentence's verb. */
function verb(e: AuditEvent): string {
  switch (e.action) {
    case "POST": return `posted ${e.objKind.toLowerCase()}`;
    case "VOID": case "REVERSE": return `voided ${e.objKind.toLowerCase()}`;
    case "AMEND": return `corrected ${e.objKind.toLowerCase()}`;
    case "SIGN_IN": return "signed in";
    case "FAILED": return "failed sign-in for";
    case "LOCKED": return "refused, locked out:";
    case "INSERT": return e.kind === "access" ? "added user" : `added ${e.objKind.toLowerCase()}`;
    case "DELETE": return `removed ${e.objKind.toLowerCase()}`;
    case "UPDATE": {
      const f = e.changes.length === 1 ? e.changes[0][0] : null;
      return f ? `changed the ${fieldLabel(f).toLowerCase()} of` : `changed ${e.objKind.toLowerCase()}`;
    }
    default: return `${e.action.toLowerCase()} ${e.objKind.toLowerCase()}`;
  }
}

const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dayName = (key: string) => {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  const yest = new Date(Date.now() - 86_400_000).toLocaleDateString("en-CA", { timeZone: TZ });
  const d = new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return key === today ? `Today · ${d}` : key === yest ? `Yesterday · ${d}` : d;
};

type Cards = { events: number; today: number; records: number; failed: number; locked: number; failed_ips: number; access: number; users_added: number; voided: number };

export function AuditTrailView({ period, cards, events, byKind, total, more, page, kind, who, q, users, people, watch }: {
  period: string; cards: Cards; events: AuditEvent[]; byKind: Record<string, number>; total: number; more: boolean; page: number;
  kind: AuditKind | ""; who: string; q: string; users: { id: string; name: string }[];
  people: { id: string; name: string; initials: string | null; n: number }[]; watch: { text: string; id: string | null }[];
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState<string | null>(events[0]?.id ?? null);
  const [sheet, setSheet] = useState(false);
  const [text, setText] = useState(q);
  useEffect(() => { setOpen((o) => (events.some((e) => e.id === o) ? o : events[0]?.id ?? null)); }, [events]);

  const nav = (patch: Record<string, string | null>) => {
    const u = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(patch)) { if (v) u.set(k, v); else u.delete(k); }
    if (!("page" in patch)) u.delete("page");
    const qs = u.toString();
    start(() => router.replace(`${window.location.pathname}${qs ? `?${qs}` : ""}`, { scroll: false }));
  };
  // The search waits for the typing to stop.
  useEffect(() => {
    if (text === q) return;
    const t = setTimeout(() => nav({ q: text.trim() || null }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  useEffect(() => {
    if (!sheet) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setSheet(false); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [sheet]);

  const ev = events.find((e) => e.id === open) ?? null;
  const days = [...new Set(events.map((e) => dayKey(e.at)))];
  const top = people[0]?.n || 1;

  return (
    <div className={`au${busy ? " au-busy" : ""}`}>
      <section className="au-cards">
        <div className="au-card"><small>Events</small><b>{cards.events.toLocaleString("en-US")}</b><span>{period.toLowerCase()}{period !== "Today" ? ` · ${cards.today.toLocaleString("en-US")} today` : ""}</span></div>
        <div className="au-card"><small>Records changed</small><b>{cards.records.toLocaleString("en-US")}</b><span>customers, products, prices, settings</span></div>
        <div className={`au-card${cards.failed ? " warn" : ""}`}><small>Failed sign-ins</small><b>{cards.failed.toLocaleString("en-US")}</b>
          <span>{cards.locked ? `${cards.locked} while locked out · ` : ""}{cards.failed_ips} {cards.failed_ips === 1 ? "address" : "addresses"}</span></div>
        <div className="au-card"><small>Access changes</small><b>{cards.access.toLocaleString("en-US")}</b>
          <span>{cards.users_added} {cards.users_added === 1 ? "user" : "users"} added · {cards.access - cards.users_added} changed</span></div>
      </section>

      <div className="au-grid">
        <section className="au-main">
          <div className="au-bar">
            <span className="au-chips" role="group" aria-label="Kind">
              <button type="button" className={!kind ? "on" : undefined} onClick={() => nav({ kind: null })}>All<em>{total.toLocaleString("en-US")}</em></button>
              {ORDER.filter((k) => byKind[k] || kind === k).map((k) => (
                <button key={k} type="button" className={kind === k ? "on" : undefined} onClick={() => nav({ kind: k })}>{KIND[k][0]}<em>{(byKind[k] ?? 0).toLocaleString("en-US")}</em></button>
              ))}
            </span>
            <select className="au-sel" value={who} onChange={(e) => nav({ who: e.target.value || null })} aria-label="Person">
              <option value="">Everyone</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
            <label className="au-search"><span aria-hidden="true">⌕</span>
              <input placeholder="Search records" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search" />
            </label>
          </div>

          {days.map((d) => (
            <div key={d} className="au-day">
              <span className="au-dayh">{dayName(d)}</span>
              {events.filter((e) => dayKey(e.at) === d).map((e) => (
                <button key={e.id} type="button" className={`au-row${open === e.id ? " on" : ""}`} onClick={() => { setOpen(e.id); setSheet(true); }}>
                  <span className="au-time">{time(e.at)}</span>
                  <span className="au-av" style={{ background: hue(e.actorId) }}>{initialsOf(e)}</span>
                  <span className="au-txt">
                    <b>{e.who ?? "Not recorded"}</b> {verb(e)}{e.action !== "SIGN_IN" && <> <u>{e.obj}</u></>}
                    <small>{e.action === "SIGN_IN" ? e.obj : e.objKind}{e.ip ? ` · ${e.ip}` : ""}{e.device ? ` · ${e.device}` : ""}{e.note ? ` · ${e.note}` : ""}</small>
                    {e.changes.length > 0 && e.action === "UPDATE" && (
                      <span className="au-diffs">{e.changes.slice(0, 2).map(([f, a, b]) => (
                        <span key={f}>{fieldLabel(f)}: <s>{shown(a)}</s> → <ins>{shown(b)}</ins></span>
                      ))}{e.changes.length > 2 && <span>+{e.changes.length - 2} more</span>}</span>
                    )}
                  </span>
                  <span className="au-tags">
                    <span className={`au-kind ${KIND[e.kind][1]}`}>{KIND[e.kind][0]}</span>
                    {e.flag ? <span className="au-flag" title={e.flag}>!</span> : <span className="au-flag au-flag-none" aria-hidden="true" />}
                  </span>
                </button>
              ))}
            </div>
          ))}
          {events.length === 0 && <p className="au-none">Nothing happened that matches, in this period.</p>}
          {(page > 1 || more) && (
            <div className="au-pager">
              {page > 1 && <button type="button" className="pl-ghost" onClick={() => nav({ page: page > 2 ? String(page - 1) : null })}>Newer</button>}
              <span>Page {page}</span>
              {more && <button type="button" className="pl-ghost" onClick={() => nav({ page: String(page + 1) })}>Older</button>}
            </div>
          )}
        </section>

        <aside className="au-side">
          {sheet && <button type="button" className="au-scrim" aria-label="Close" onClick={() => setSheet(false)} />}
          {ev ? (
            <section className={`au-detail${sheet ? " up" : ""}`} aria-label="Event detail">
              <button type="button" className="au-grab" aria-label="Close" onClick={() => setSheet(false)}><i /></button>
              <span className={`au-kind ${KIND[ev.kind][1]}`}>{KIND[ev.kind][0]}</span>
              <h2>{ev.objKind}: {ev.obj}</h2>
              <p className="au-who">
                <span className="au-av" style={{ background: hue(ev.actorId) }}>{initialsOf(ev)}</span>
                <span><b>{ev.who ?? "Not recorded"}</b><small>{ev.role ? `${ev.role.charAt(0)}${ev.role.slice(1).toLowerCase()} · ` : ""}{dayKey(ev.at)} {time(ev.at)}</small></span>
              </p>
              {ev.flag && <div className="au-warnbox">! {ev.flag}</div>}
              {ev.changes.length > 0 && (
                <table className="au-tbl">
                  <thead><tr><th>Field</th>{ev.action !== "INSERT" && <th>Before</th>}<th>{ev.action === "DELETE" ? "Was" : ev.action === "INSERT" ? "Set to" : "After"}</th></tr></thead>
                  <tbody>{ev.changes.map(([f, a, b]) => (
                    <tr key={f}><td>{fieldLabel(f)}</td>{ev.action !== "INSERT" && <td className="b">{shown(a)}</td>}<td className="a">{shown(ev.action === "DELETE" ? a : b)}</td></tr>
                  ))}</tbody>
                </table>
              )}
              <dl className="au-dl">
                {ev.note && <><dt>Reason</dt><dd>{ev.note}</dd></>}
                {ev.related && <><dt>{ev.action === "AMEND" ? "Replaced by" : "Reversal"}</dt><dd>{ev.related}</dd></>}
                {ev.ip && <><dt>Address</dt><dd>{ev.ip}</dd></>}
                {ev.device && <><dt>Device</dt><dd>{ev.device}</dd></>}
                <dt>Kept</dt><dd>For good · cannot be edited</dd>
              </dl>
              {ev.href && <div className="au-acts"><Link href={ev.href} className="au-black">Open {ev.objKind.toLowerCase()}</Link></div>}
            </section>
          ) : <p className="au-none au-detail-empty">Pick an event to see its detail.</p>}

          {watch.length > 0 && (
            <section className="au-box">
              <b>Worth a look</b>
              {watch.map((w, i) => <span key={i} className="au-watch">! {w.text}</span>)}
            </section>
          )}
          {people.length > 0 && (
            <section className="au-box">
              <b>Who did what · {period.toLowerCase()}</b>
              {people.map((p) => (
                <button key={p.id} type="button" className="au-whorow" onClick={() => nav({ who: who === p.id ? null : p.id })} aria-pressed={who === p.id}>
                  <span className="au-av sm" style={{ background: hue(p.id) }}>{p.initials || p.name.slice(0, 2).toUpperCase()}</span>
                  <span className="au-whoname">{p.name}</span>
                  <i><b style={{ width: `${(p.n / top) * 100}%` }} /></i>
                  <em>{p.n.toLocaleString("en-US")}</em>
                </button>
              ))}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
