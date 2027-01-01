import { levelSeen, seenLocations } from "./branch-scope";
import { sql } from "./db";
import { DISPLAY_TZ } from "./format";

/**
 * The audit trail (0253): one list read from the four records that only grow —
 * document_history (posted, voided, corrected), record_change (master data
 * and settings, field by field), user_sign_in and login_event (sign-ins,
 * failures, lockouts). Nothing is stored for this page; it is a view.
 */

export type AuditKind = "posted" | "changed" | "voided" | "created" | "removed" | "signin" | "access";
export const AUDIT_KINDS: AuditKind[] = ["posted", "changed", "voided", "created", "removed", "signin", "access"];

export type AuditEvent = {
  id: string;
  at: string;
  kind: AuditKind;
  /** POST / VOID / AMEND / … for documents; INSERT / UPDATE / DELETE for records; SIGN_IN / FAILED / LOCKED for sign-ins. */
  action: string;
  /** "Sales invoice", "Customer", "Product", "User"… */
  objKind: string;
  obj: string;
  /** Where "Open" goes, when there is a page for it. */
  href: string | null;
  who: string | null;
  role: string | null;
  initials: string | null;
  actorId: string | null;
  /** Field → [before, after]. */
  changes: [string, unknown, unknown][];
  note: string | null;
  related: string | null;
  ip: string | null;
  device: string | null;
  flag: string | null;
};

const TABLE: Record<string, [string, (id: string) => string | null]> = {
  business_partner: ["Customer or supplier", (id) => `/partners/${id}`],
  item: ["Product", (id) => `/items/${id}`],
  item_price: ["Product price", (id) => `/items/${id}`],
  price_level: ["Price level", () => "/items/prices"],
  account: ["Account", () => "/settings/accounts"],
  system_account: ["Posting account", () => "/settings/accounts"],
  account_determination: ["Posting rule", () => "/settings/accounts"],
  app_user: ["User", () => "/settings/users"],
  company: ["Company settings", () => null],
  payment_channel: ["Payment channel", () => "/settings/payment-methods"],
  location: ["Branch", () => "/warehouses"],
  tax_code: ["Tax code", () => "/settings/tax-codes"],
};

const titled = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase().replace(/_/g, " ");
/** credit_limit → Credit limit; branch_id → Branch. */
export const fieldLabel = (k: string) => titled(k.replace(/ price price$/i, " price").replace(/_id$/, "").replace(/_/g, " "));

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v)) ? Number(v) : null);

/** What deserves a second look, said in a few words. */
function flagOf(e: Omit<AuditEvent, "flag">, table: string | null): string | null {
  if (e.action === "LOCKED") return "Refused while locked out";
  if (e.action === "FAILED") return "Wrong password or unknown sign-in name";
  if (table === "system_account" || table === "account_determination") return "Posting setting changed";
  if (table === "app_user") {
    const role = e.changes.find(([k]) => k === "role");
    if (role && e.action === "UPDATE") return `Role ${String(role[1] ?? "—")} → ${String(role[2] ?? "—")}`;
    if (e.changes.some(([k]) => k === "password_hash") && e.action === "UPDATE") return "Password changed";
  }
  if (table === "business_partner") {
    const c = e.changes.find(([k]) => k === "credit_limit");
    const a = c ? num(c[1]) : null, b = c ? num(c[2]) : null;
    if (a && b && b >= a * 1.5) return `Credit limit raised ${Math.round((b / a - 1) * 100)}%`;
  }
  if (table === "item_price" && e.action === "UPDATE") {
    const [, a, b] = e.changes[0] ?? [];
    if (num(a) !== null && num(b) !== null && num(b)! < num(a)!) return "Price lowered";
  }
  return null;
}

export type AuditFilter = { from: string | null; to: string | null; kind: AuditKind | ""; who: string; q: string };

/** [from, to) as timestamps of the shop's days. */
function window(f: AuditFilter) {
  return { from: f.from ?? "1900-01-01", to: f.to ?? "2999-01-01" };
}

/** Every event in the period, before kind / person / search are applied. */
function eventsSql(companyId: string, f: AuditFilter) {
  const w = window(f);
  const from = sql`(${w.from}::date)::timestamp at time zone ${DISPLAY_TZ}`;
  const to = sql`(${w.to}::date)::timestamp at time zone ${DISPLAY_TZ}`;
  return sql`
    select 'd' || h.id as id, h.acted_at as at, h.acted_by as actor,
           case when h.action in ('VOID', 'REVERSE') then 'voided' when h.action = 'POST' then 'posted'
                when h.action = 'CREATE' then 'created' else 'changed' end as kind,
           h.action, d.doc_type as obj_kind, d.doc_no as obj, d.id::text as obj_id, null::text as tbl,
           h.reason as note, h.detail as changes, rel.doc_no as related, null::text as ip, null::text as device
      from document_history h
      join document d on d.id = h.document_id
      left join document rel on rel.id = h.related_id
     where h.company_id = ${companyId} and h.acted_at >= ${from} and h.acted_at < ${to}
    union all
    select 'c' || c.id, c.changed_at, c.actor_id,
           case when c.table_name = 'app_user' then 'access' when c.op = 'INSERT' then 'created'
                when c.op = 'DELETE' then 'removed' else 'changed' end,
           c.op, c.table_name, coalesce(c.label, '—'), c.record_id, c.table_name,
           null, c.changes, null, null, null
      from record_change c
     where (c.company_id = ${companyId} or c.company_id is null) and c.changed_at >= ${from} and c.changed_at < ${to}
    union all
    select 's' || s.id, s.signed_in_at, s.user_id, 'signin', 'SIGN_IN', 'USER', coalesce(u.email, u.name), s.user_id::text, null,
           null, null, null, s.ip, s.device
      from user_sign_in s join app_user u on u.id = s.user_id
     where s.company_id = ${companyId} and s.signed_in_at >= ${from} and s.signed_in_at < ${to}
    union all
    select 'l' || l.id, l.at, l.user_id, 'signin', l.kind, 'USER', l.email, l.user_id::text, null,
           null, null, null, l.ip, l.device
      from login_event l
     where (l.company_id = ${companyId} or l.company_id is null) and l.at >= ${from} and l.at < ${to}`;
}

function toEvent(r: Record<string, unknown>): AuditEvent {
  const tbl = (r.tbl as string | null) ?? null;
  const objId = r.obj_id as string | null;
  const isDoc = String(r.id).startsWith("d");
  const raw = r.changes as Record<string, unknown> | null;
  // Record changes are {field: [before, after]}; a document's detail is what it said before a void or a correction.
  const changes: [string, unknown, unknown][] = !raw || isDoc ? [] : Object.entries(raw).map(([k, v]) => {
    const [a, b] = Array.isArray(v) ? v : [null, v];
    return [k, a ?? null, b ?? null];
  });
  const [kindLabel, href] = tbl ? TABLE[tbl] ?? [titled(tbl), () => null] : [isDoc ? titled(String(r.obj_kind)) : "User", () => null];
  const e: Omit<AuditEvent, "flag"> = {
    id: String(r.id),
    at: new Date(r.at as string).toISOString(),
    kind: r.kind as AuditKind,
    action: String(r.action),
    objKind: kindLabel,
    obj: String(r.obj ?? "—"),
    href: isDoc && objId ? `/documents/${objId}` : tbl && objId ? href(objId) : null,
    who: (r.who as string | null) ?? null,
    role: (r.role as string | null) ?? null,
    initials: (r.initials as string | null) ?? null,
    actorId: (r.actor as string | null) ?? null,
    changes,
    note: (r.note as string | null) ?? null,
    related: (r.related as string | null) ?? null,
    ip: (r.ip as string | null) ?? null,
    device: (r.device as string | null) ?? null,
  };
  return { ...e, flag: flagOf(e, tbl) };
}

export const AUDIT_PAGE = 50;

export async function auditTrail(companyId: string, f: AuditFilter, page: number) {
  const ev = eventsSql(companyId, f);
  const needle = f.q.trim() ? `%${f.q.trim()}%` : null;
  const rest = sql`(${f.who} = '' or e.actor::text = ${f.who})
    and (${needle}::text is null or e.obj ilike ${needle} or coalesce(u.name, '') ilike ${needle} or coalesce(e.note, '') ilike ${needle})`;

  const [rows, counts, people, cards] = await Promise.all([
    sql`
      with e as (${ev})
      select e.*, u.name as who, u.role, u.initials
        from e left join app_user u on u.id = e.actor
       where (${f.kind} = '' or e.kind = ${f.kind}) and ${rest}
       order by e.at desc, e.id
       limit ${AUDIT_PAGE + 1} offset ${(page - 1) * AUDIT_PAGE}`,
    sql`
      with e as (${ev})
      select e.kind, count(*)::int as n
        from e left join app_user u on u.id = e.actor
       where ${rest}
       group by e.kind`,
    sql`
      with e as (${ev})
      select e.actor as id, u.name, u.initials, count(*)::int as n
        from e join app_user u on u.id = e.actor
       group by e.actor, u.name, u.initials
       order by n desc limit 6`,
    sql`
      with e as (${ev})
      select count(*)::int as events,
             count(*) filter (where e.at >= (fn_shop_today())::timestamp at time zone ${DISPLAY_TZ})::int as today,
             count(distinct e.tbl || e.obj_id) filter (where e.id like 'c%' and e.tbl <> 'app_user')::int as records,
             count(*) filter (where e.action in ('FAILED', 'LOCKED'))::int as failed,
             count(*) filter (where e.action = 'LOCKED')::int as locked,
             count(distinct e.ip) filter (where e.action in ('FAILED', 'LOCKED'))::int as failed_ips,
             count(*) filter (where e.kind = 'access')::int as access,
             count(*) filter (where e.kind = 'access' and e.action = 'INSERT')::int as users_added,
             count(*) filter (where e.kind = 'voided')::int as voided
        from e`,
  ]);

  const events = rows.slice(0, AUDIT_PAGE).map(toEvent);
  const byKind = Object.fromEntries(counts.map((c) => [c.kind as string, c.n as number])) as Record<string, number>;
  return {
    events,
    more: rows.length > AUDIT_PAGE,
    byKind,
    total: Object.values(byKind).reduce((s, n) => s + n, 0),
    people: people.map((p) => ({ id: p.id as string, name: p.name as string, initials: p.initials as string | null, n: p.n as number })),
    cards: cards[0] as { events: number; today: number; records: number; failed: number; locked: number; failed_ips: number; access: number; users_added: number; voided: number },
  };
}

/** What deserves a second look in the period, newest first: flagged changes, and emails with repeated failures. */
export async function auditWatch(companyId: string, f: AuditFilter) {
  const ev = eventsSql(companyId, f);
  const [flagged, failures] = await Promise.all([
    sql`
      with e as (${ev})
      select e.* from e
       where e.tbl in ('business_partner', 'item_price', 'system_account', 'account_determination', 'app_user')
          or e.action = 'LOCKED'
       order by e.at desc limit 300`,
    sql`
      with e as (${ev})
      select e.obj as email, count(*)::int as n, bool_or(e.action = 'LOCKED') as locked
        from e where e.action in ('FAILED', 'LOCKED')
       group by e.obj having count(*) >= 3
       order by n desc limit 5`,
  ]);
  const notes = flagged.map(toEvent).filter((e) => e.flag && e.action !== "LOCKED" && e.flag !== "Wrong password or unknown sign-in name")
    .slice(0, 5).map((e) => ({ text: `${e.flag} · ${e.obj}`, id: e.id }));
  return [
    ...failures.map((x) => ({ text: `${x.n} failed sign-ins for ${x.email}${x.locked ? ", then locked out" : ""}`, id: null as string | null })),
    ...notes,
  ].slice(0, 6);
}

/**
 * The History tab of one record: its own changes, newest first. A product's
 * includes its prices. Read wherever the record itself may be read.
 */
export async function recordHistory(tables: string[], recordId: string, limit = 30) {
  const seen = await seenLocations();
  const rows = await sql`
    select 'c' || c.id as id, c.changed_at as at, c.actor_id as actor,
           case when c.op = 'INSERT' then 'created' when c.op = 'DELETE' then 'removed' else 'changed' end as kind,
           c.op as action, c.table_name as obj_kind, coalesce(c.label, '—') as obj, c.record_id as obj_id, c.table_name as tbl,
           null as note, c.changes, null as related, null as ip, null as device,
           u.name as who, u.role, u.initials
      from record_change c left join app_user u on u.id = c.actor_id
     where c.table_name in ${sql(tables)} and c.record_id = ${recordId}
       -- A price change names only its level: someone kept to one branch gets those of the levels they see (0306).
       and (c.table_name <> 'item_price' or ${seen}::uuid[] is null
            or exists (select 1 from price_level pl where pl.company_id = c.company_id and c.changes ? (pl.name || ' price') and ${levelSeen(seen)}))
     order by c.changed_at desc limit ${limit}`;
  return rows.map(toEvent);
}
