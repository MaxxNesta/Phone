import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requireUser, can } from "@/lib/auth";
import { sql } from "@/lib/db";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { dateTime, todayLocal } from "@/lib/format";
import { DataTable, type DataRow } from "@/components/data-table";
import type { Step } from "@/lib/assistant";

export const metadata = { title: "Question log" };

const n0 = (v: number) => Math.round(v).toLocaleString("en-US");
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const shift = (month: string, by: number) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * What was asked of the AI assistant (0252), month by month: who, when, the
 * question and the lookups that answered it. The answers are not kept. The
 * shop's admins (users.manage) see everyone's; anyone else sees their own,
 * which is why this page opens to every signed-in person (auth-core).
 */
export default async function QuestionLog({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser();
  const company = await getCompany();
  if (!hasModule(company, "ai_assistant")) {
    return <div className="empty">The AI assistant is not in this company&apos;s package.</div>;
  }
  const t = await getTranslations("assistant");
  const everyone = can(user, "users.manage");
  const sp = await searchParams;
  const now = todayLocal().slice(0, 7);
  const month = MONTH.test(sp.month ?? "") && sp.month! <= now ? sp.month! : now;
  // The month in the shop's zone, as the cap counts it (app/api/assistant).
  const from = sql`(${`${month}-01`}::date::timestamp at time zone 'Asia/Yangon')`;
  const to = sql`((${`${month}-01`}::date + interval '1 month')::timestamp at time zone 'Asia/Yangon')`;

  const [rows, [cap]] = await Promise.all([
    sql`
      select q.id, q.asked_at, q.question, q.lookups, q.input_tokens, q.output_tokens, q.failed, q.user_id, u.name as who
        from assistant_question q left join app_user u on u.id = q.user_id
       where q.company_id = ${user.companyId} and q.asked_at >= ${from} and q.asked_at < ${to}
         ${everyone ? sql`` : sql`and q.user_id = ${user.id}`}
       order by q.asked_at desc
       limit 5000` as unknown as Promise<Array<{
         id: string; asked_at: string; question: string; lookups: Step[]; input_tokens: number;
         output_tokens: number; failed: boolean; user_id: string | null; who: string | null }>>,
    sql`select assistant_monthly_cap as cap from company where id = ${user.companyId}`,
  ]);

  const counted = rows.filter((r) => !r.failed);
  const people = new Set(rows.map((r) => r.user_id)).size;
  const lookups = rows.reduce((s, r) => s + r.lookups.length, 0);
  const tokens = rows.reduce((s, r) => s + r.input_tokens + r.output_tokens, 0);
  const step = (s: Step) => (t.has(`step.${s.key}`) ? t(`step.${s.key}`, s.vars) : s.key);

  const data: DataRow[] = rows.map((r) => {
    const used = r.lookups.map(step);
    return {
      key: r.id,
      searchText: [r.question, r.who, ...used].join(" ").toLowerCase(),
      facet: { who: r.user_id ?? "" },
      sort: { asked_at: new Date(r.asked_at).getTime(), who: r.who ?? "", tokens: r.input_tokens + r.output_tokens },
      csv: {
        asked_at: dateTime(r.asked_at), who: r.who ?? "Removed user", question: r.question, lookups: used.join("; "),
        tokens: r.input_tokens + r.output_tokens, result: r.failed ? "Not answered" : "Answered",
      },
      node: (
        <tr key={r.id}>
          <td className="nowrap">{dateTime(r.asked_at)}</td>
          {everyone && <td>{r.who ?? <span className="subline">Removed user</span>}</td>}
          <td className="wrap">{r.question}{r.failed && <div className="subline bad">Not answered: the AI service failed</div>}</td>
          <td className="wrap">{used.length ? used.map((u, i) => <div key={i} className="subline">{u}</div>) : <span className="subline">None</span>}</td>
          <td className="r">{n0(r.input_tokens + r.output_tokens)}</td>
        </tr>
      ),
    };
  });
  const askers = [...new Map(rows.filter((r) => r.user_id).map((r) => [r.user_id!, r.who ?? "Removed user"])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label }));

  return (
    <>
      <div className="page-head hero">
        <h1>Question log</h1>
        <p className="page-sub">
          {everyone ? "Every question asked of the AI assistant in this shop" : "The questions you asked the AI assistant"}: who, when, and what it looked up to answer.
          The answers are not kept.
        </p>
      </div>
      <div className="segmented" role="group" aria-label="Month" style={{ marginBottom: "var(--s3)" }}>
        <Link className="seg" href={`/reports/assistant?month=${shift(month, -1)}`}>← {monthName(shift(month, -1))}</Link>
        <span className="seg on" aria-current="page">{monthName(month)}</span>
        {month < now && <Link className="seg" href={`/reports/assistant?month=${shift(month, 1)}`}>{monthName(shift(month, 1))} →</Link>}
      </div>
      <section className="card ax-top">
        <div className="ax-sum">
          <div className="ax-sum-main">
            <span className="page-sub">{everyone ? "Questions this month" : "Your questions this month"}</span>
            <span className="ax-big">{n0(counted.length)}{everyone && cap?.cap != null && <small>of {n0(cap.cap)}</small>}</span>
          </div>
          <div className="ax-facts">
            {everyone && <span><small>People asking</small><b>{n0(people)}</b></span>}
            <span><small>Lookups run</small><b>{n0(lookups)}</b></span>
            <span><small>Tokens</small><b>{n0(tokens)}</b></span>
            <span><small>Not answered</small><b className={rows.length - counted.length ? "bad" : undefined}>{n0(rows.length - counted.length)}</b></span>
          </div>
        </div>
      </section>
      <section>
        <div className="card">
          <div className="card-head"><h2>Questions</h2><span className="page-sub">{n0(rows.length)} in {monthName(month)}</span></div>
          <DataTable
            rows={data}
            emptyLabel={`No questions in ${monthName(month)}`}
            searchPlaceholder="Search question, person, lookup…"
            defaultSort={{ key: "asked_at", dir: "desc" }}
            filters={everyone && askers.length > 1 ? [{ key: "who", allLabel: "Everyone", options: askers }] : []}
            columns={[
              { key: "asked_at", label: "When", sortable: true },
              ...(everyone ? [{ key: "who", label: "Who", sortable: true }] : []),
              { key: "question", label: "Question" },
              { key: "lookups", label: "Looked up" },
              { key: "tokens", label: "Tokens", sortable: true, align: "r" as const },
            ]}
          />
        </div>
      </section>
    </>
  );
}
