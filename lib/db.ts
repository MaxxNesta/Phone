import postgres from "postgres";

declare global {
  // eslint-disable-next-line no-var
  var __sql: ReturnType<typeof postgres> | undefined;
}

function connect() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  const isLocal = url.includes("localhost") || url.includes("127.0.0.1");

  // Neon's pooled endpoint is PgBouncer in transaction mode, which does not
  // support prepared statements. postgres.js prepares by default, so every
  // query would fail against a pooled URL unless this is turned off.
  const isPooled = url.includes("-pooler.") || url.includes("pgbouncer=true");

  return postgres(url, {
    // A single connection serialises everything: a page firing six queries
    // through Promise.all would wait for six sequential round trips rather
    // than one. Pooled endpoints sit behind PgBouncer and handle far more
    // than this, so the small pool only ever cost latency.
    max: isPooled ? 8 : process.env.VERCEL ? 3 : 5,
    idle_timeout: 20,
    connect_timeout: 10,
    ssl: isLocal ? false : "require",
    prepare: !isPooled,
    onnotice: () => {},
    transform: { undefined: null },
    types: {
      // postgres.js turns every value bound to a date or timestamp into
      // new Date(x).toISOString(), which throws on a date like "ZAP" from a
      // link. Thrown there, mid-way through the server's replies, it drops the
      // rest of them and the connection reads every later answer as the wrong
      // query's (found by the ZAP scan, 2026-11-28: other pages got another
      // query's rows, then the pool hung). An invalid date goes to Postgres as
      // typed instead, which refuses it with an ordinary error. Parsing is the
      // library's own.
      date: {
        to: 1184,
        from: [1082, 1114, 1184],
        serialize: (x: unknown) => {
          const d = x instanceof Date ? x : new Date(x as string);
          return Number.isNaN(d.getTime()) ? String(x) : d.toISOString();
        },
        parse: (x: string) => new Date(x),
      },
    },
  });
}

/**
 * Who is acting, told to the database (0253, the audit trail). Every
 * transaction starts with set_config('app.actor', <user>, true), so the
 * triggers that fill posted_by and write record_change know the person
 * without any action passing them along. A write to a master-data table made
 * outside a transaction is put in one for the same reason. Scripts and imports
 * have nobody, and are recorded as nobody.
 */
const AUDITED = /\b(?:insert\s+into|update|delete\s+from)\s+(?:business_partner|item|item_price|price_level|account|system_account|account_determination|app_user|company|payment_channel|location|tax_code)\b/i;

async function actor(): Promise<string | null> {
  try { return await (await import("./auth")).auditActorId(); } catch { return null; }
}

type Sql = ReturnType<typeof postgres>;
function withActor(raw: Sql): Sql {
  const begin = raw.begin.bind(raw) as (...a: unknown[]) => Promise<unknown>;
  (raw as unknown as { begin: unknown }).begin = (...args: unknown[]) => {
    const fn = args.pop() as (tx: Sql) => unknown;
    return begin(...args, async (tx: Sql) => {
      const who = await actor();
      // Not awaited: it goes down the same connection ahead of the first statement.
      if (who) tx`select set_config('app.actor', ${who}, true)`.catch(() => {});
      return fn(tx);
    });
  };
  return new Proxy(raw, {
    apply(target, self, args: unknown[]) {
      const strings = args[0] as TemplateStringsArray | undefined;
      if (!Array.isArray(strings) || !("raw" in strings) || !AUDITED.test(strings.join(" "))) return Reflect.apply(target, self, args);
      return (async () => {
        if (!(await actor())) return Reflect.apply(target, self, args);
        return target.begin((tx) => (tx as unknown as (...a: unknown[]) => unknown)(...args));
      })();
    },
  });
}

// Reuse across hot reloads in development.
export const sql = global.__sql ?? withActor(connect());
if (process.env.NODE_ENV !== "production") global.__sql = sql;

// Re-exported so the many pages importing these from "@/lib/db" keep working.
// New code should import from "@/lib/format" directly.
export { money, moneyOrTrace, qty, shortDate, dateTime, timeOfDay, timeAgo, DISPLAY_TZ } from "./format";
