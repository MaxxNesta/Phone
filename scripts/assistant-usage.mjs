// The provider's view of the AI assistant (0252): questions and tokens per
// company per month, against its cap. Counts only: the questions themselves
// are the shop's, read by its admins under Reports -> Question log.
//
//   node --env-file=.env scripts/assistant-usage.mjs
//   DATABASE_URL="<pilot url>" node scripts/assistant-usage.mjs
//
// To change a shop's cap (null = none):
//   update company set assistant_monthly_cap = 1000;
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set.");
const local = url.includes("127.0.0.1") || url.includes("localhost");
const sql = postgres(url, { ssl: local ? false : "require", max: 1, onnotice: () => {} });

const rows = await sql`
  select c.name, c.assistant_monthly_cap as cap,
         to_char(q.asked_at at time zone 'Asia/Yangon', 'YYYY-MM') as month,
         count(*) filter (where not q.failed)::int as questions,
         count(*) filter (where q.failed)::int as failed,
         count(distinct q.user_id)::int as people,
         coalesce(sum(q.input_tokens), 0)::int as input_tokens,
         coalesce(sum(q.output_tokens), 0)::int as output_tokens
    from company c join assistant_question q on q.company_id = c.id
   group by c.name, c.assistant_monthly_cap, 3
   order by 3 desc, 1`;
if (!rows.length) console.log("No questions asked yet.");
for (const r of rows) {
  console.log(`${r.month}  ${r.name}: ${r.questions}${r.cap == null ? "" : ` of ${r.cap}`} questions, ${r.failed} failed, ${r.people} people, ${r.input_tokens.toLocaleString("en-US")} in / ${r.output_tokens.toLocaleString("en-US")} out tokens`);
}
await sql.end({ timeout: 5 });
