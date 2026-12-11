// The AI assistant's loop (lib/assistant.ts) with the AI replaced by a
// scripted stream: no key, no cost. Reads DEV through the real lookups as the
// owner and as a cashier; writes nothing.
//   npx tsx --env-file=.env scripts/test-assistant.mts
import { runAssistant, type AssistantEvent } from "../lib/assistant.ts";
import { asUser } from "../lib/auth.ts";
import { ownerUser, can } from "../lib/auth-core.ts";
import { sql } from "../lib/db.ts";
import { getPartnerLedger } from "../lib/partner-ledger.ts";

process.env.DEEPSEEK_API_KEY = "test-key";
let failed = 0;
const check = (name: string, pass: boolean, more = "") => { if (!pass) failed++; console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${more ? `  (${more})` : ""}`); };

// Two rounds per question: the model calls two lookups, its arguments split
// across chunks as the API streams them, then answers.
const sse = (chunks: object[]) => new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n");
const delta = (d: object) => ({ choices: [{ delta: d }] });
let sent: any[] = [];
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  sent.push({ headers: init.headers, body: JSON.parse(String(init.body)) });
  return sent.length % 2 ? sse([
    delta({ content: "Let me check. " }),
    delta({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "stock_aging", arguments: "{\"min_days\":" } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: "90}" } }] }),
    delta({ tool_calls: [{ index: 1, id: "c2", type: "function", function: { name: "payables", arguments: "{}" } }] }),
    delta({ tool_calls: [{ index: 2, id: "c3", type: "function", function: { name: "receivables", arguments: "{}" } }] }),
    delta({ tool_calls: [{ index: 3, id: "c4", type: "function", function: { name: "how_to", arguments: "{\"sections\":[\"r1\",\"zz\",\"s7\"]}" } }] }),
  ]) : sse([delta({ content: "Done." })]);
}) as typeof fetch;

async function ask(user: any) {
  sent = [];
  const events: AssistantEvent[] = [];
  const usage = { lookups: [] as any[], input: 0, output: 0 };
  await asUser(user, async () => { for await (const e of runAssistant(user, { name: "Test shop", plan: user.plan ?? "ENTERPRISE" }, [{ role: "user", content: "old stock?" }], new AbortController().signal, usage)) events.push(e); });
  const results = sent[1]?.body.messages.filter((m: any) => m.role === "tool").map((m: any) => JSON.parse(m.content)) ?? [];
  return { events, results, tools: sent[0].body.tools.map((t: any) => t.function.name) as string[] };
}

const owner = await ownerUser();
if (!owner) throw new Error("No owner on this database.");

console.log("Owner:");
const a = await ask(owner);
check("text streams through, both rounds", a.events.filter((e) => e.t === "text").map((e: any) => e.d).join("") === "Let me check. Done.");
check("split tool arguments are joined", a.events.some((e) => e.t === "step" && e.key === "agingOver" && e.vars.days === 90));
check("the lookups ran and returned", a.results.length === 4 && a.results.every((r: any) => !r.error), JSON.stringify(a.results.map((r: any) => r.error ?? "ok")));
const ledger = await getPartnerLedger(owner.companyId, "CUSTOMER", {});
const ledgerTotal = Math.round(ledger.reduce((t, p) => t + p.closing, 0));
check("receivables net balance = the Customer ledger's total", a.results[2].net_balance === ledgerTotal, `${a.results[2].net_balance} vs ${ledgerTotal}`);
check("unpaid invoices less paid ahead = net", a.results[2].unpaid_invoices - a.results[2].paid_ahead === a.results[2].net_balance);
check("aging rows are all 90 days or older", a.results[0].rows.every((r: any) => r.oldest_days >= 90), `${a.results[0].lines} lines`);
check("the owner sees cost", "value_at_cost" in a.results[0]);
check("the key travels only in the header", !JSON.stringify(sent.map((s) => s.body)).includes("test-key"));
check("every lookup offered to the owner", a.tools.length === 10, a.tools.join(","));
check("how_to returns known sections only, from the manual and the rules", a.results[3].sections?.map((x: any) => x.id).join() === "s7,r1" && a.results[3].sections.every((x: any) => x.text.length > 100));
check("ends with done", a.events.at(-1)?.t === "done");

console.log("Cashier:");
const cashier = { ...owner, role: "CASHIER" as const };
const b = await ask(cashier);
check("payables not offered without purchase.view", !b.tools.includes("payables") && !can(cashier, "purchase.view"));
check("a lookup the role lacks is refused, not run", b.results[1]?.error?.includes("may not use") === true);
check("no cost for a role without cost.view", !JSON.stringify(b.results[0]).includes("value_at_cost"));
check("the cashier is told which lookups are barred", JSON.stringify(sent[0].body.messages[0]).includes("income_statement"));
check("no income statement for a cashier", !b.tools.includes("income_statement"));

console.log("Essential package (owner):");
const c = await ask({ ...owner, plan: "STARTER" });
check("no income statement or aging lookup on Essential", !c.tools.includes("income_statement") && !c.tools.includes("stock_aging"), c.tools.join(","));
check("the model is told they are package reports", JSON.stringify(sent[0].body.messages[0]).includes("not in the shop's package"));

await sql.end({ timeout: 5 });
console.log(failed ? `\n${failed} FAILED` : "\nAll passed.");
process.exit(failed ? 1 : 0);
