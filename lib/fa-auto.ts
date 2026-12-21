import { sql } from "./db";
import { hasModule, type Plan } from "./plans";
import { draftRun, postRun, readyToPost, currentMonth } from "./fa-post";
import type { Month } from "./fa-engine";

/**
 * Automatic depreciation (owner, 2026-12-21). A shop whose Fixed Assets
 * setting is Automatic has each finished month posted by the scheduled job
 * (vercel.json, daily at 01:30 Myanmar time), branch by branch and oldest
 * month first, through the same draftRun and postRun as the Post button, so
 * the figures and checks are the button's. The month still running is never
 * posted. A month it cannot post (a manual journal to link, a closed period)
 * is left for a person: the popup shows it, and the job tries again the next
 * day. A branch stops at its first failure, since months post in order.
 *
 * The first month after a branch's opening is held for a person (owner,
 * 2026-12-21): posting it makes the opening impossible to undo, so someone
 * checks the opening and posts that month with the button. From the next
 * month on the job carries on. A branch with no opening is not held.
 */
export type AutoResult = {
  skipped?: string;
  posted: { branch: string; month: Month; docNo: string }[];
  failed: { branch: string; month: Month; error: string }[];
  /** First month after the branch's opening: waits for a person to post it. */
  held: { branch: string; month: Month }[];
};

export async function runAutoDepreciation(now: Month = currentMonth()): Promise<AutoResult> {
  const out: AutoResult = { posted: [], failed: [], held: [] };
  // One company per database, the same one getCompany() reads.
  const [co] = await sql`
    select c.id, c.modules, c.plan, c.features, c.access_status, s.posting_mode
      from company c left join fa_setting s on s.company_id = c.id order by c.created_at limit 1`;
  if (!co) return { ...out, skipped: "no company" };
  if (co.posting_mode !== "AUTO") return { ...out, skipped: "posting is not set to Automatic" };
  if (co.access_status === "read_only" || co.access_status === "suspended") return { ...out, skipped: `shop is ${co.access_status}` };
  if (!hasModule({ modules: co.modules, plan: co.plan as Plan, features: co.features }, "fixed_assets")) return { ...out, skipped: "no Fixed Assets in the package" };

  // Per branch: its opening's start month (own or company-wide, as 0288 reads
  // it) and whether a month from then on has been posted by anyone yet.
  const openings = new Map((await sql`
    select l.id, to_char(o.start, 'YYYY-MM') as start,
           exists (select 1 from fa_run r where r.branch_id = l.id and r.status = 'POSTED'
                     and r.period_month >= date_trunc('month', o.start)) as started
      from location l
      cross join lateral (select max(b.cutover_date) as start from opening_batch b
                           where b.company_id = ${co.id} and b.status = 'POSTED'
                             and (b.location_id is null or b.location_id = l.id)) o
     where l.company_id = ${co.id} and l.parent_id is null and o.start is not null`).map((b: any) => [b.id as string, b]));

  const stopped = new Set<string>();
  for (const r of (await readyToPost(co.id, null, now)).filter((x) => x.month < now)) {
    if (stopped.has(r.branchId)) continue;
    const o = openings.get(r.branchId);
    if (o && !o.started && r.month >= o.start) {
      out.held.push({ branch: r.branch, month: r.month });
      stopped.add(r.branchId);
      continue;
    }
    let runId: string | null = null, ours = false;
    try {
      const d = await draftRun(co.id, r.branchId, r.month, null, "AUTO", now);
      if (d.status === "POSTED") continue;
      runId = d.id; ours = !d.existing;
      const p = await postRun(co.id, d.id, null, now);
      out.posted.push({ branch: r.branch, month: r.month, docNo: p.docNo });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      out.failed.push({ branch: r.branch, month: r.month, error });
      stopped.add(r.branchId);
      // A draft this job made and could not post is kept as FAILED with its
      // reason, rows removed, so it blocks nothing; a person's draft is left alone.
      if (runId && ours) {
        await sql.begin(async (tx) => {
          await tx`delete from fa_depreciation where run_id = ${runId} and journal_line_id is null`;
          await tx`update fa_run set status = 'FAILED', error = ${error} where id = ${runId} and status = 'DRAFT'`;
        });
      }
    }
  }
  return out;
}
