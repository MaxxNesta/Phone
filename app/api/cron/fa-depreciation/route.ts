import { timingSafeEqual } from "node:crypto";
import { runAutoDepreciation } from "@/lib/fa-auto";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Called by Vercel's scheduler (vercel.json "fa-auto-depreciation"), which
 * sends "Authorization: Bearer <CRON_SECRET>". Without the secret set, or
 * with the wrong one, nothing runs. Posting is idempotent: a month already
 * posted is skipped, so a repeated call does no harm.
 */
async function run(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (secret.length < 16 || got.length !== want.length || !timingSafeEqual(got, want)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const res = await runAutoDepreciation();
  console.log("fa-auto-depreciation", JSON.stringify(res));
  return Response.json(res);
}

export const GET = run;
export const POST = run;
