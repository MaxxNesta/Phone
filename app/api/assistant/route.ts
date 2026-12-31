import { currentUser } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { switchedOff } from "@/lib/features";
import { hasModule } from "@/lib/plans";
import { sql } from "@/lib/db";
import { noContacts, noNames } from "@/lib/assistant-guide";
import { runAssistant, type ChatTurn, type Usage } from "@/lib/assistant";
import { getTranslations } from "next-intl/server";
import { buildNav } from "@/lib/nav-tree";
import { linkedEmployee } from "@/lib/hr-shell";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_TURNS = 12, MAX_CHARS = 2000, MAX_SCREEN = 5000;

/**
 * The assistant panel's one call (components/assistant.tsx): the chat so far
 * in, the answer out as one JSON event per line (lib/assistant.ts). Signed
 * in (middleware), the add-on bought, under the company's monthly cap
 * (0252), and every lookup checked again as this person inside runAssistant.
 * Each question is logged with its lookups and tokens; the answer is not.
 */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return Response.json({ error: "Your session has ended. Sign in again." }, { status: 401 });
  const company = await getCompany();
  if (!hasModule(company, "ai_assistant")) {
    return Response.json({ error: "The AI assistant is not in this company's package (add-on ai_assistant)." }, { status: 403 });
  }
  if (!process.env.DEEPSEEK_API_KEY) {
    return Response.json({ error: "Not configured", code: "not_configured" }, { status: 503 });
  }
  const body = await req.json().catch(() => null);
  const history: ChatTurn[] = (Array.isArray(body?.messages) ? body.messages : [])
    .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-MAX_TURNS)
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }));
  if (history.at(-1)?.role !== "user") return Response.json({ error: "Nothing was asked." }, { status: 400 });
  // What the panel read off the page (components/assistant.tsx screenText): plain text, capped.
  // Staff, drivers, shareholders and people with a loan or advance are taken out by name, whichever page showed them.
  let screen = typeof body?.screen === "string" ? noContacts(body.screen.slice(0, MAX_SCREEN)) : "";
  if (screen) {
    const co = user.companyId;
    screen = noNames(screen, (await sql`
      select name from app_user where company_id = ${co} union select full_name from employee where company_id = ${co}
      union select name from driver where company_id = ${co} union select name_my from driver where company_id = ${co}
      union select name from salesman where company_id = ${co} union select name from shareholder where company_id = ${co}
      union select name from business_partner where company_id = ${co} and is_non_trade`).map((r) => r.name as string | null));
  }

  // The month is the shop's (fn_shop_today), not the server's. Questions the
  // service failed to answer do not count.
  // ponytail: count, then insert; two questions in the same instant can pass the cap by one.
  const [cap] = await sql`
    select c.assistant_monthly_cap as cap,
           (select count(*)::int from assistant_question q
             where q.company_id = c.id and not q.failed
               and q.asked_at >= (date_trunc('month', fn_shop_today())::timestamp at time zone 'Asia/Yangon')) as used
      from company c where c.id = ${user.companyId}`;
  if (cap?.cap != null && cap.used >= cap.cap) {
    return Response.json({ code: "limit", cap: cap.cap, error: `This shop has used its ${cap.cap} questions for this month.` }, { status: 429 });
  }
  const [row] = await sql`
    insert into assistant_question (company_id, user_id, question)
    values (${user.companyId}, ${user.id}, ${history.at(-1)!.content}) returning id`;
  const usage: Usage = { lookups: [], input: 0, output: 0 };
  const menu = await menuLines(user, company);

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctl) {
      const send = (e: object) => ctl.enqueue(enc.encode(JSON.stringify(e) + "\n"));
      let failed = false;
      try {
        for await (const e of runAssistant(user, { name: company?.name ?? "the shop", plan: company?.plan ?? "ENTERPRISE", off: switchedOff(company) }, history, req.signal, usage, screen, menu)) send(e);
      } catch (e) {
        // Stopped by the person is still a question asked; the service failing is not.
        failed = !req.signal.aborted;
        if (failed) send({ t: "error", m: (e as Error).message || "The assistant could not answer." });
      }
      await sql`update assistant_question
                   set lookups = ${sql.json(usage.lookups)}, input_tokens = ${usage.input},
                       output_tokens = ${usage.output}, failed = ${failed}
                 where id = ${row.id}`.catch(() => {});
      try { ctl.close(); } catch { /* the reader already went */ }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}

/**
 * The sidebar as this person sees it (the same buildNav as app/layout.tsx:
 * their role, package and switches), flattened for the assistant's menu
 * lookup: "Purchases > Payables > Supplier advances (/path)", with the
 * English name too when the screen is in Myanmar.
 */
async function menuLines(user: NonNullable<Awaited<ReturnType<typeof currentUser>>>, company: Awaited<ReturnType<typeof getCompany>>) {
  const [n, nEn] = await Promise.all([getTranslations("nav"), getTranslations({ locale: "en", namespace: "nav" })]);
  const linked = hasModule(company, "hr") ? await linkedEmployee(user.id).catch(() => null) : null;
  const nav = buildNav({ company, user, linked: Boolean(linked), t: (k) => n(k as never), en: (k) => nEn(k as never) });
  const both = (label: string, en?: string) => (en && en !== label ? `${label} [${en}]` : label);
  const lines: string[] = [];
  for (const s of nav.sections) {
    if (s.href && !s.groups.some((g) => g.items.length)) { lines.push(`${both(s.label, s.en)} (${s.href})`); continue; }
    for (const g of s.groups) for (const i of g.items) {
      lines.push(`${[both(s.label, s.en), g.label ? both(g.label, g.en) : "", both(i.label, i.en)].filter(Boolean).join(" > ")} (${i.href})`);
    }
  }
  for (const a of nav.actions) lines.push(`New: ${both(a.label, a.en)} (${a.href})`);
  return lines;
}
