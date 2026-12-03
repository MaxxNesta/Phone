import { sql } from "@/lib/db";

/**
 * For an uptime monitor hosted somewhere else (the status page must not live
 * on the infrastructure it reports on). 200 when the app can reach its
 * database within five seconds, 503 when it cannot. Says nothing else: no
 * versions, no hostnames, no error text.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  try {
    await Promise.race([
      sql`select 1`,
      new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 5000)),
    ]);
    return Response.json({ ok: true, ms: Date.now() - started }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
