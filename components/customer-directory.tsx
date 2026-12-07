"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Partner } from "./partner-edit-form";
import type { PayHabit } from "@/lib/pay-rhythm";
import { HowTheyPay, PaySticks } from "./pay-rhythm";
import { creditState } from "@/lib/credit-state";
import { hueFor, initials } from "@/lib/initials";
import { money } from "@/lib/format";
import { customerTag, agoText, LATE } from "@/lib/customer-tag";

/**
 * Customers as master data (2026-12-06, owner-approved preview): a calm list
 * that switches between rows and cards, saved views with counts, and a side
 * panel for a quick look. "Open customer" goes to the full record
 * (/partners/[id]); transactions live in the reports linked from there.
 */

type Bought = { last: string; total: number };
type Props = {
  customers: Partner[];
  habits: Record<string, PayHabit>;
  bought: Record<string, Bought>;
  groups: { id: string; name: string }[];
  levels: { id: string; name: string }[];
  /** Today in the shop's calendar, for "4 days ago". */
  today: string;
  /** Which doors this user may open, decided on the server (lib/nav-tree opensPath). */
  can: { receive: boolean; sale: boolean; create: boolean };
  initialGroup?: string;
};

const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};

export function CustomerTile({ id, name, size = 40 }: { id: string; name: string; size?: number }) {
  return <span className="cd-tile" style={{ background: hueFor(id), width: size, height: size, fontSize: size * 0.33 }} aria-hidden="true">{initials(name)}</span>;
}

export function TagPill({ tag }: { tag: ReturnType<typeof customerTag> }) {
  return tag ? <span className={`cd-tag ${tag[0]}`}>{tag[1]}</span> : null;
}


function Owes({ p }: { p: Partner }) {
  const owes = Number(p.outstanding);
  if (owes <= 0.005) return <span className="cd-zero">Nothing owed</span>;
  const cs = creditState(p);
  const limited = cs.kind === "LIMIT" || cs.kind === "OVER";
  return (
    <span className="cd-owes">
      <b className={cs.kind === "OVER" ? "bad" : undefined}>{money(owes)}</b>
      {limited && <i className="cd-bar"><i className={cs.kind === "OVER" ? "bad" : cs.pct >= 80 ? "warn" : undefined} style={{ width: `${Math.min(100, cs.pct)}%` }} /></i>}
      <small>{cs.kind === "OVER" ? `over ${short(cs.limit)} limit` : limited ? `of ${short(cs.limit)}` : `${Number(p.payment_terms_days)}-day terms`}</small>
    </span>
  );
}

const VIEWS: [string, string, (p: Partner, h: PayHabit | undefined, d: number | null) => boolean][] = [
  ["all", "All", (p) => p.is_active],
  ["owe", "Owe you", (p) => p.is_active && Number(p.outstanding) > 0.005],
  ["late", "Pay late", (p, h) => p.is_active && !!h && h.sticks.length > 0 && (h.onTimePct ?? 100) < LATE],
  ["over", "Over limit", (p) => p.is_active && creditState(p).kind === "OVER"],
  ["quiet", "Quiet 90+ days", (p, _h, d) => p.is_active && (d === null || d > 90)],
  ["off", "Inactive", (p) => !p.is_active],
];
const PAGE = 60;

/** How the list can be ordered; the choice is remembered on this device. */
const SORTS: [string, string][] = [
  ["code", "Code"], ["name", "Name A–Z"], ["name-desc", "Name Z–A"], ["newest", "Newest first"], ["oldest", "Oldest first"],
  ["owes", "Owes most"], ["bought", "Bought most"], ["recent", "Bought most recently"],
];

const at = (v: unknown) => (v ? Date.parse(String(v)) || 0 : 0);
/** The order for a sort key; the code breaks ties so the order is stable. */
function cmp(sort: string, bought: Record<string, Bought>) {
  const by: Record<string, (a: Partner, b: Partner) => number> = {
    name: (a, b) => a.name.localeCompare(b.name),
    "name-desc": (a, b) => b.name.localeCompare(a.name),
    newest: (a, b) => at(b.created_at) - at(a.created_at),
    oldest: (a, b) => at(a.created_at) - at(b.created_at),
    owes: (a, b) => Number(b.outstanding) - Number(a.outstanding),
    bought: (a, b) => (bought[b.id]?.total ?? 0) - (bought[a.id]?.total ?? 0),
    recent: (a, b) => (bought[b.id]?.last ?? "").localeCompare(bought[a.id]?.last ?? ""),
  };
  const f = by[sort];
  return (a: Partner, b: Partner) => (f ? f(a, b) : 0) || a.code.localeCompare(b.code);
}

export function CustomerDirectory({ customers, habits, bought, groups, levels, today, can, initialGroup }: Props) {
  const router = useRouter();
  const [view, setView] = useState("all");
  const [q, setQ] = useState("");
  const [group, setGroup] = useState(initialGroup ?? "");
  const [region, setRegion] = useState("");
  const [level, setLevel] = useState("");
  const [layout, setLayout] = useState<"rows" | "cards">("rows");
  const [sort, setSort] = useState("code");
  const [sel, setSel] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      if (localStorage.getItem("customers:layout") === "cards") setLayout("cards");
      const s = localStorage.getItem("customers:sort"); if (s && SORTS.some(([k]) => k === s)) setSort(s);
    } catch { /* private mode */ }
    // "/" jumps to the search, as on the catalogue.
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === "/" && !/input|textarea|select/i.test(el.tagName) && !el.isContentEditable) { e.preventDefault(); search.current?.focus(); }
      if (e.key === "Escape") setSel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const pickLayout = (l: "rows" | "cards") => { setLayout(l); try { localStorage.setItem("customers:layout", l); } catch { /* ignore */ } };
  const pickSort = (s: string) => { setSort(s); try { localStorage.setItem("customers:sort", s); } catch { /* ignore */ } };

  const dayMs = Date.parse(`${today}T00:00:00Z`);
  const since = (id: string) => { const b = bought[id]; return b ? Math.round((dayMs - Date.parse(`${b.last}T00:00:00Z`)) / 86_400_000) : null; };
  const regions = useMemo(() => [...new Set(customers.map((p) => p.region).filter((r): r is string => !!r))].sort(), [customers]);

  const counts = useMemo(() => Object.fromEntries(VIEWS.map(([k, , f]) => [k, customers.filter((p) => f(p, habits[p.id], since(p.id))).length])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [customers, habits, bought]);
  const list = useMemo(() => {
    const f = VIEWS.find((v) => v[0] === view)![2];
    const s = q.trim().toLowerCase();
    return customers.filter((p) => f(p, habits[p.id], since(p.id))
      && (!group || (group === "none" ? !p.category_id : p.category_id === group))
      && (!region || p.region === region)
      && (!level || (level === "default" ? !p.price_level_id : p.price_level_id === level))
      && (!s || [p.code, p.name, p.name_my, p.company_name, p.member_card_id, p.phone, p.township, p.region, p.contact_person]
        .some((v) => v && String(v).toLowerCase().includes(s))))
      .sort(cmp(sort, bought));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customers, habits, bought, view, q, group, region, level, sort]);
  useEffect(() => setShown(PAGE), [view, q, group, region, level, sort]);
  const cur = sel ? customers.find((p) => p.id === sel) ?? null : null;
  const owing = customers.filter((p) => p.is_active && Number(p.outstanding) > 0.005);
  const filtersOn = Boolean(group || region || level);

  return (
    <div className="cd">
      <header className="cd-head">
        <div>
          <h1>Customers</h1>
          <p>{counts.all.toLocaleString("en-US")} customers · {owing.length} owe you {short(owing.reduce((s, p) => s + Number(p.outstanding), 0))} · {counts.late} pay late</p>
        </div>
        <div className="cd-headr">
          <label className="cd-search">
            <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="6" /><path d="M14 14l4 4" /></svg>
            <input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, code, phone or township" aria-label="Search customers" />
            <kbd aria-hidden="true">/</kbd>
          </label>
          {can.create && <Link href="/partners/new?role=customer" className="btn">+ New customer</Link>}
        </div>
      </header>

      <nav className="cd-views" aria-label="Views">
        {VIEWS.map(([k, l]) => (
          <button key={k} type="button" className={view === k ? "on" : "off"} aria-pressed={view === k} onClick={() => setView(k)}>
            {l}<span>{counts[k].toLocaleString("en-US")}</span>
          </button>
        ))}
        <span className="cd-filters">
          {groups.length > 0 && (
            <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Group" className={group ? "on" : "off"}>
              <option value="">Any group</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              <option value="none">No group</option>
            </select>
          )}
          {regions.length > 1 && (
            <select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region" className={region ? "on" : "off"}>
              <option value="">Any region</option>
              {regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          )}
          {levels.length > 1 && (
            <select value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Price level" className={level ? "on" : "off"}>
              <option value="">Any price level</option>
              <option value="default">Default price</option>
              {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          )}
          <select value={sort} onChange={(e) => pickSort(e.target.value)} aria-label="Sort by" className="cd-sort">
            {SORTS.map(([k, l]) => <option key={k} value={k}>{k === "code" ? "Sort: Code" : l}</option>)}
          </select>
          {filtersOn && <button type="button" className="cd-clear" onClick={() => { setGroup(""); setRegion(""); setLevel(""); }}>Clear</button>}
        </span>
        <span className="cd-lay" role="group" aria-label="Layout">
          <button type="button" className={layout === "rows" ? "on" : "off"} aria-pressed={layout === "rows"} onClick={() => pickLayout("rows")} aria-label="Rows" title="Rows">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4h12M2 8h12M2 12h12" /></svg></button>
          <button type="button" className={layout === "cards" ? "on" : "off"} aria-pressed={layout === "cards"} onClick={() => pickLayout("cards")} aria-label="Cards" title="Cards">
            <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></svg></button>
        </span>
      </nav>

      <div className={`cd-split${cur ? "" : " solo"}`}>
        <div className="cd-main">
          {list.length === 0 ? <div className="cd-empty">No customers here{q ? ` match “${q}”` : ""}.</div>
            : layout === "rows" ? (
              <ul className="cd-rows" aria-label="Customers">
                {list.slice(0, shown).map((p) => {
                  const d = since(p.id);
                  const over = creditState(p).kind === "OVER";
                  const owes = Number(p.outstanding);
                  return (
                    <li key={p.id}>
                      <button type="button" className={sel === p.id ? "on" : "off"} aria-current={sel === p.id || undefined}
                        onClick={() => setSel(p.id)} onDoubleClick={() => router.push(`/partners/${p.id}`)}>
                        <CustomerTile id={p.id} name={p.name} />
                        <span className="cd-who"><b>{p.name}</b><small>{[p.code, p.township ?? p.region].filter(Boolean).join(" · ")}</small></span>
                        <span className="cd-pay"><PaySticks habit={habits[p.id]} terms={Number(p.payment_terms_days)} /></span>
                        <span className="cd-r"><b className={owes > 0.005 ? (over ? "bad" : undefined) : "zero"}>{owes > 0.005 ? short(owes) : "—"}</b><small>{agoText(d)}</small></span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="cd-grid">
                {list.slice(0, shown).map((p) => (
                  <button key={p.id} type="button" className={`cd-card${sel === p.id ? " on" : ""}`} aria-current={sel === p.id || undefined}
                    onClick={() => setSel(p.id)} onDoubleClick={() => router.push(`/partners/${p.id}`)}>
                    <span className="cd-ctop"><CustomerTile id={p.id} name={p.name} size={44} /><TagPill tag={customerTag(p, habits[p.id], since(p.id))} /></span>
                    <b className="cd-cname">{p.name}</b>
                    <small className="cd-csub">{[p.code, [p.township, p.region].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</small>
                    <span className="cd-cmid"><PaySticks habit={habits[p.id]} terms={Number(p.payment_terms_days)} /></span>
                    <span className="cd-cfoot"><Owes p={p} /><small>{agoText(since(p.id))}</small></span>
                  </button>
                ))}
              </div>
            )}
          {list.length > shown && (
            <button type="button" className="cd-more" onClick={() => setShown((n) => n + PAGE * 2)}>
              Show more · {(list.length - shown).toLocaleString("en-US")} left
            </button>
          )}
        </div>
        {cur && <Pane p={cur} habit={habits[cur.id]} bought={bought[cur.id]} days={since(cur.id)} can={can} close={() => setSel(null)} />}
      </div>
    </div>
  );
}

function Pane({ p, habit, bought, days, can, close }: {
  p: Partner; habit: PayHabit | undefined; bought: Bought | undefined; days: number | null; can: Props["can"]; close: () => void;
}) {
  const terms = Number(p.payment_terms_days);
  const cs = creditState(p);
  return (
    <aside className="cd-pane" aria-label={p.name}>
      <header>
        <CustomerTile id={p.id} name={p.name} size={56} />
        <div><h2>{p.name}</h2><p>{[p.code, p.category_name, p.price_level_name ? `${p.price_level_name} price` : "Default price"].filter(Boolean).join(" · ")}</p></div>
        <button type="button" className="cd-x" onClick={close} aria-label="Close">×</button>
      </header>
      <TagPill tag={customerTag(p, habit, days)} />
      <div className="cd-acts">
        <Link href={`/partners/${p.id}`} className="btn">Open customer</Link>
        {can.receive && Number(p.outstanding) > 0.005 && <Link href={`/receivables/receive?partner=${p.id}`} className="pl-ghost ci-btn">Receive payment</Link>}
        {can.sale && p.is_active && <Link href={`/sales/new?customer=${p.id}`} className="pl-ghost ci-btn">New sale</Link>}
      </div>
      <div className="cd-kpis">
        <div><small>Owes now</small><Owes p={p} /></div>
        <div><small>Bought, all time</small><b>{bought ? short(bought.total) : "—"}</b><small>last {agoText(days).toLowerCase()}</small></div>
      </div>
      {habit && habit.sticks.length > 0
        ? <HowTheyPay habit={habit} terms={terms} compact />
        : <p className="cd-quiet">{cs.kind === "NONE" ? "Cash customer: pays on the day." : "No credit invoice paid off yet."}</p>}
      <dl className="cd-dl">
        <dt>Phone</dt><dd>{p.phone || "—"}</dd>
        {p.contact_person && <><dt>Contact</dt><dd>{p.contact_person}</dd></>}
        <dt>Where</dt><dd>{[p.township, p.region].filter(Boolean).join(", ") || "—"}{p.address && <small>{p.address}</small>}</dd>
        <dt>Terms</dt><dd>{cs.kind === "NONE" ? "Cash only" : `${terms} days · ${cs.kind === "UNLIMITED" ? "no limit" : `limit ${money(cs.limit)}`}`}</dd>
      </dl>
    </aside>
  );
}
