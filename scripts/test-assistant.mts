// The AI assistant's loop (lib/assistant.ts) with the AI replaced by a
// scripted stream: no key, no cost. Reads DEV through the real lookups as the
// owner and as a cashier; writes nothing.
//   npx tsx --env-file=.env scripts/test-assistant.mts
import { runAssistant, privateNames, type AssistantEvent } from "../lib/assistant.ts";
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
/** The lookups the next question calls, when not the usual four. */
let script: [string, object][] | null = null;
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  sent.push({ headers: init.headers, body: JSON.parse(String(init.body)) });
  if (script) return sent.length % 2 ? sse(script.map(([name, args], i) => delta({ tool_calls: [{ index: i, id: `n${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }))) : sse([delta({ content: "Done." })]);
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
check("every lookup offered to the owner", a.tools.length === 13, a.tools.join(","));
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

console.log("Accounts, prices and the opening:");
const [named] = await sql`select i.code, i.name from item i join item_price p on p.item_id = i.id where i.company_id = ${owner.companyId} and i.is_active
  and not exists (select 1 from item v where v.parent_item_id = i.id) and not exists (select 1 from item_group g where g.id = i.item_group_id and g.purchase_only) order by i.code limit 1`;
script = [["account_balances", {}], ["account_balances", { search: "capital" }], ["account_balances", { branch: "no such place" }], ["prices", { search: named?.code }], ["opening_status", {}]];
const n = await ask(owner);
const [books] = await sql`select coalesce(sum(jl.base_amount), 0)::float as cash from journal_line jl join journal_entry je on je.id = jl.journal_entry_id join account a on a.id = jl.account_id
  where jl.company_id = ${owner.companyId} and (a.is_cash_account or a.is_bank_account) and je.entry_date <= fn_shop_today()`;
check("cash and bank = the ledger", Math.abs(n.results[0].total - books.cash) <= n.results[0].rows.length + 1, `${n.results[0].total} vs ${Math.round(books.cash)}`);
check("branches add up to the whole", n.results[0].rows.every((r: any) => !r.by_branch || Math.abs((Object.values(r.by_branch) as number[]).reduce((x, y) => x + y, 0) - r.balance) <= 12));
check("an account is found by a word", !n.results[1].error && n.results[1].rows.every((r: any) => /capital/i.test(r.account) || r.account.includes("[person]")), `${n.results[1].rows?.length} accounts`);
check("an unknown branch is refused, not ignored", /No such branch/.test(n.results[2].error ?? ""));
const price = n.results[3].rows?.[0];
check("prices at every branch and level", price?.code === named?.code && price.prices.length > 0 && price.prices.some((p: any) => p.price > 0), JSON.stringify(price?.prices?.slice(0, 2)));
check("the opening of every branch", n.results[4].branches?.length > 0 && n.results[4].branches.every((b: any) => b.stock && b.balances), JSON.stringify(n.results[4].branches?.[0]));
const people = (await privateNames(owner.companyId)).filter((x) => x && x.length > 5) as string[];
check("no staff or shareholder name in them", !people.some((p) => JSON.stringify([n.results[0], n.results[1], n.results[4]]).includes(p)));
const m = await ask(cashier);
check("a cashier has no account balances or opening", !m.tools.includes("account_balances") && !m.tools.includes("opening_status") && [0, 1, 2, 4].every((i) => /may not use/.test(m.results[i].error ?? "")));
script = null;

console.log("Essential package (owner):");
const c = await ask({ ...owner, plan: "STARTER" });
check("no income statement or aging lookup on Essential", !c.tools.includes("income_statement") && !c.tools.includes("stock_aging"), c.tools.join(","));
check("the model is told they are package reports", JSON.stringify(sent[0].body.messages[0]).includes("not in the shop's package"));

await sql.end({ timeout: 5 });
console.log(failed ? `\n${failed} FAILED` : "\nAll passed.");
process.exit(failed ? 1 : 0);
