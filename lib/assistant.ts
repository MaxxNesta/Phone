import { can, type Permission, type SessionUser } from "./auth-core";
import { seenLocations, scopedBranch, seenBranches, reportBranches } from "./branch-scope";
import { getAdvanceBalances } from "./partner-ledger";
import { sql } from "./db";
import { agingReport } from "./aging";
import { inventorySummary, phoneSales, warrantyLookup } from "./phone";
import { getPartnerBalances, getIncomeStatement, getAccountTree, getTrialBalanceAsOf, getOpeningBranches, getOpeningDraft } from "./queries";
import { shapeIncome } from "../app/finance/income-statement/data";
import { todayLocal } from "./format";
import { planIncludes, type Feature, type Plan } from "./plans";
import { GUIDE, guideForScreen, guideIndex, guideName, noNames } from "./assistant-guide";
import { setupCheck } from "./setup-check";
import { getCompany } from "./queries";
import { hasModule } from "./plans";

/**
 * The AI assistant (add-on ai_assistant, 2026-12-04): a chat model that
 * answers from a fixed set of read-only lookups. Every lookup is one of the
 * queries the pages already run, called as the person asking: their
 * permissions, their branches (seenLocations), cost only with cost.view. The
 * model never writes SQL and nothing here posts, edits or deletes.
 *
 * The model is DeepSeek for now (the owner's key, DEV testing), through its
 * OpenAI-style chat completions endpoint with plain fetch.
 * ponytail: one provider; a Claude client goes here when the owner switches.
 */

export type AssistantEvent =
  // A step is a message key under assistant.step (messages/*.json), so it reads in the person's language.
  | { t: "step"; key: string; vars: Record<string, string | number>; href?: string }
  | { t: "text"; d: string }
  | { t: "error"; m: string }
  | { t: "done" };
export type ChatTurn = { role: "user" | "assistant"; content: string };
export type Step = { key: string; vars: Record<string, string | number> };
/** What a question used, for the question log (assistant_question). */
export type Usage = { lookups: Step[]; input: number; output: number };

/** menu: the sidebar as this person sees it, one line per page (route.ts builds it from lib/nav-tree.ts). */
type Ctx = { co: string; locs: string[] | null; cost: boolean; user: SessionUser; menu: string[] };
type Args = Record<string, unknown>;
type Tool = {
  /** No permission: open to everyone signed in (the manual). */
  name: string; description: string; parameters: object; perm?: Permission;
  /** The package feature whose page this lookup reads, when the page is not in every package. */
  feature?: Feature;
  step: (a: Args) => Step; href: (a: Args) => string;
  run: (a: Args, c: Ctx) => Promise<unknown>;
};

/** Arguments come from the model: anything may be missing or the wrong type. */
const text = (v: unknown, max = 80) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r0 = (v: unknown) => Math.round(Number(v) || 0);
const q = (s: string) => (s ? `?q=${encodeURIComponent(s)}` : "");
const like = (s: string) => (name: unknown) => !s || String(name ?? "").toLowerCase().includes(s.toLowerCase());
const GROUPS = ["model", "brand", "variant", "customer", "salesperson", "branch", "day", "region"] as const;

const TOOLS: Tool[] = [
  {
    name: "how_to",
    description: "Step-by-step instructions from the shop's own user manual (written in Myanmar), how-to sections in English for every other page (setup, POS, sales, orders, deliveries, buying, stock, money, reports, HR, users), what the app's refusals mean, and the app's rules. Use for any 'how do I', 'where do I', 'what should I do', 'why can't I' or 'why is this button grey' question. Ask for up to 3 sections by id:\n" + guideIndex(),
    parameters: { type: "object", properties: { sections: { type: "array", items: { type: "string" }, description: "Section ids, e.g. [\"s7\", \"r1\"]" } }, required: ["sections"] },
    step: (a) => ({ key: "manual", vars: { q: pickGuide(a).map(guideName).join(", ").slice(0, 120) } }),
    href: () => "",
    run: async (a) => {
      const hit = pickGuide(a);
      return hit.length ? { sections: hit.map((s) => ({ id: s.id, chapter: s.chapter, title: s.title, text: s.text })) }
        : { error: "No such section. Choose ids from the list in the lookup's description." };
    },
  },
  {
    name: "menu",
    description: "The app's menu (sidebar) as this person sees it: every page they can open, as Section > Group > Page with its address, in their language and in English, plus the quick 'new' actions. Use to tell someone where to click to reach a page.",
    parameters: { type: "object", properties: {} },
    step: () => ({ key: "menu", vars: {} }),
    href: () => "",
    run: async (_a, c) => ({ pages: c.menu }),
  },
  {
    name: "setup_check",
    description: "Checks the shop's master data for set-up mistakes: phones without IMEI tracking, an IMEI used as a product code or barcode, the shop's own furniture or equipment set up as a product for sale, junk product names, products with no price, not-for-sale categories with no account, fixed assets with a too-short life or missing from the books. Each problem comes with what is wrong, how to fix it, up to 8 examples and the manual sections (how_to ids) that explain the fix. Use for 'is anything wrong in my setup', 'check my products', 'what should I fix'.",
    parameters: { type: "object", properties: {} },
    perm: "inventory.view",
    step: () => ({ key: "setup", vars: {} }),
    href: () => "",
    run: async (_a, c) => {
      const r = await setupCheck(c.co, {
        products: true,
        assets: can(c.user, "accounting.view") && hasModule(await getCompany(), "fixed_assets"),
        locs: c.locs,
      });
      // Section names, not ids: the model quoted ids back ("see r1") when it had them.
      const named = (ids?: string[]) => (ids ?? []).map((id) => GUIDE.find((g) => g.id === id)).filter(Boolean).map((g) => g!.en ?? g!.title);
      return { ...r, problems: r.problems.map(({ manual, ...p }) => ({ ...p, manual_sections: named(manual) })) };
    },
  },
  {
    name: "stock_on_hand",
    description: "Units on hand, available, reserved and retail price for products matching a search (name, code or model, e.g. 'iPhone 16', 'AirPods'). Value at cost only if the user may see cost.",
    parameters: { type: "object", properties: { search: { type: "string", description: "Product name, code or model" } }, required: ["search"] },
    perm: "inventory.view",
    step: (a) => ({ key: "stock", vars: { q: text(a.search) } }),
    href: (a) => `/items/stock${q(text(a.search))}`,
    run: async (a, c) => {
      const { rows } = await inventorySummary(c.co, { q: text(a.search), locs: c.locs, combine: true });
      const held = (rows as any[]).filter((r) => Number(r.qty) > 0);
      return {
        products_matched: rows.length, products_in_stock: held.length,
        units_in_stock: held.reduce((t, r) => t + Number(r.qty), 0),
        ...(c.cost ? { value_at_cost: r0(held.reduce((t, r) => t + Number(r.value), 0)) } : {}),
        rows: (held.length ? held : rows as any[]).slice(0, 20).map((r) => ({
          code: r.code, product: r.name, category: r.top_category, on_hand: Number(r.qty), available: Number(r.available),
          reserved: Number(r.reserved), status: r.status, retail_price: r.price == null ? null : r0(r.price),
          ...(c.cost ? { value_at_cost: r0(r.value) } : {}),
        })),
      };
    },
  },
  {
    name: "stock_aging",
    description: "How long stock on hand has waited since it was first received, per product and branch, with units sold in the last 30 days. Use for 'old stock', 'slow movers', 'older than N days'.",
    parameters: { type: "object", properties: {
      min_days: { type: "number", description: "Only stock whose oldest unit is at least this many days old" },
      search: { type: "string", description: "Optional product filter, e.g. 'iPhone'" } } },
    perm: "inventory.view", feature: "inventory_aging",
    step: (a) => {
      const q = text(a.search), days = num(a.min_days);
      return { key: `aging${q ? "For" : ""}${days ? "Over" : ""}`, vars: { q, days } };
    },
    href: () => "/reports/phone-stock",
    run: async (a, c) => {
      const min = num(a.min_days);
      const { rows } = await agingReport(c.co, c.locs, { q: text(a.search) || undefined });
      const hit = rows.filter((r) => r.units > 0 && r.oldest >= min).sort((x, y) => y.oldest - x.oldest);
      return {
        lines: hit.length, units: hit.reduce((t, r) => t + r.units, 0),
        ...(c.cost ? { value_at_cost: r0(hit.reduce((t, r) => t + r.value, 0)) } : {}),
        rows: hit.slice(0, 25).map((r) => ({
          product: r.name, branch: r.branch, units: r.units, average_age_days: r.avgAge, oldest_days: r.oldest,
          sold_last_30_days: r.sold30, ...(c.cost ? { value_at_cost: r0(r.value) } : {}),
        })),
      };
    },
  },
  {
    name: "find_serial",
    description: "Look up a phone by IMEI, serial number, sales invoice number or customer name: status, who bought it and when, warranty.",
    parameters: { type: "object", properties: { query: { type: "string", description: "IMEI, serial, invoice number or customer name" } }, required: ["query"] },
    perm: "inventory.view",
    step: (a) => ({ key: "serial", vars: { q: text(a.query) } }),
    href: (a) => `/inventory/phones${q(text(a.query))}`,
    run: async (a, c) => {
      const rows = await warrantyLookup(c.co, text(a.query), c.locs);
      const buys = can(c.user, "purchase.view");
      return { found: rows.length, rows: (rows as any[]).slice(0, 10).map((r) => ({
        imei: r.imei, imei2: r.imei2, serial: r.device_serial, product: r.item_name, status: r.status,
        customer: r.customer_name, sold_on_invoice: r.out_doc_no, sold_date: r.out_date,
        warranty_until: r.warranty_expiry, warranty: r.warranty_state, received_date: r.received_date,
        ...(buys ? { supplier: r.supplier_name } : {}),
      })) };
    },
  },
  {
    name: "receivables",
    description: "What customers owe the shop, per customer and in total: unpaid invoices, money paid ahead (advance on account), net balance (unpaid less paid ahead; the Customer ledger's balance), overdue and due within 7 days, largest first. Optional customer name filter.",
    parameters: { type: "object", properties: { customer: { type: "string", description: "Optional customer name filter" } } },
    perm: "sales.view",
    step: (a) => ({ key: text(a.customer) ? "receivablesFor" : "receivables", vars: { q: text(a.customer) } }),
    href: () => "/receivables",
    run: (a, c) => balances(c, "SALES_INVOICE", text(a.customer)),
  },
  {
    name: "payables",
    description: "What the shop owes suppliers, per supplier and in total: unpaid bills, money paid ahead (advance), net balance (the Supplier ledger's balance), overdue and due within 7 days, largest first. Optional supplier name filter.",
    parameters: { type: "object", properties: { supplier: { type: "string", description: "Optional supplier name filter" } } },
    perm: "purchase.view",
    step: (a) => ({ key: text(a.supplier) ? "payablesFor" : "payables", vars: { q: text(a.supplier) } }),
    href: () => "/payables",
    run: (a, c) => balances(c, "PURCHASE_INVOICE", text(a.supplier)),
  },
  {
    name: "sales",
    description: "Sales customers have received (returns netted; invoiced but undelivered goods are not counted) between two dates inclusive, grouped by one dimension. Gross profit and margin only if the user may see cost.",
    parameters: { type: "object", properties: {
      from: { type: "string", description: "First day, YYYY-MM-DD" },
      to: { type: "string", description: "Last day, YYYY-MM-DD" },
      group_by: { type: "string", enum: GROUPS, description: "How to break the total down" } }, required: ["from", "to"] },
    perm: "sales.view",
    step: (a) => ({ key: "sales", vars: { from: day(a.from) || `${todayLocal().slice(0, 8)}01`, to: day(a.to) || todayLocal() } }),
    href: (a) => `/reports/phone-sales${day(a.from) && day(a.to) ? `?from=${day(a.from)}&to=${day(a.to)}` : ""}`,
    run: async (a, c) => {
      const today = todayLocal();
      const to = day(a.to) || today, from = day(a.from) || `${today.slice(0, 8)}01`;
      const by = (GROUPS as readonly string[]).includes(String(a.group_by)) ? (a.group_by as (typeof GROUPS)[number]) : "model";
      const rows = await phoneSales(c.co, from, to, by, false, c.locs) as any[];
      const sum = (k: string) => r0(rows.reduce((t, r) => t + Number(r[k] ?? 0), 0));
      const pick = (r: any) => ({ [by]: r.key, units: r.units, revenue: r0(r.revenue),
        ...(c.cost ? { gross_profit: r0(r.gross_profit), margin_pct: r.margin_pct } : {}) });
      return { from, to, group_by: by, units: sum("units"), revenue: sum("revenue"),
        ...(c.cost ? { gross_profit: sum("gross_profit") } : {}), groups: rows.length, rows: rows.slice(0, 15).map(pick) };
    },
  },
  {
    name: "income_statement",
    description: "The income statement (profit and loss) from the books between two dates inclusive: revenue, cost of goods sold, gross profit, operating expenses, operating profit, other income, non-operating expenses and net profit, with the largest expense accounts. Use for profit, net profit, expenses, P&L.",
    parameters: { type: "object", properties: {
      from: { type: "string", description: "First day, YYYY-MM-DD" },
      to: { type: "string", description: "Last day, YYYY-MM-DD" } }, required: ["from", "to"] },
    perm: "accounting.view", feature: "financial_statements",
    step: (a) => ({ key: "income", vars: { from: day(a.from) || `${todayLocal().slice(0, 5)}01-01`, to: day(a.to) || todayLocal() } }),
    href: (a) => `/finance/income-statement${day(a.from) && day(a.to) ? `?from=${day(a.from)}&to=${day(a.to)}` : ""}`,
    run: async (a, c) => {
      const today = todayLocal();
      const to = day(a.to) || today, from = day(a.from) || `${today.slice(0, 5)}01-01`;
      // The person's own branch if they see only theirs, else the whole company: as the page does.
      const [rows, chart] = await Promise.all([
        getIncomeStatement(c.co, from, to, await scopedBranch(null)) as Promise<any[]>, getAccountTree(c.co) as Promise<any[]>]);
      // The page's own arithmetic (shapeIncome): other income and non-operating costs below the operating line.
      const s = shapeIncome(chart, new Map(rows.map((r) => [r.id as string, Number(r.amount)])));
      return {
        from, to, revenue: r0(s.revenue), cost_of_goods_sold: r0(s.cogs), gross_profit: r0(s.grossProfit),
        operating_expenses: r0(s.expense), operating_profit: r0(s.operatingProfit), other_income: r0(s.otherIncome),
        non_operating_expenses: r0(s.nonOpExpense), net_profit: r0(s.netIncome),
        largest_expenses: rows.filter((r) => r.account_type === "EXPENSE").sort((x, y) => Number(y.amount) - Number(x.amount))
          .slice(0, 8).map((r) => ({ account: `${r.code} ${r.name}`, amount: r0(r.amount) })),
      };
    },
  },
  {
    name: "account_balances",
    description: "Balances from the books on a day: how much cash is in the tills, and in each bank and wallet (leave search empty), or any account by its name or code (e.g. 'salary', 'rent', 'capital', 'loan', '1240'). In total and for each branch. A debtor or supplier by name: use receivables or payables instead.",
    parameters: { type: "object", properties: {
      search: { type: "string", description: "One word of the account's English name, or its code. Empty: every cash, bank and wallet account" },
      as_of: { type: "string", description: "The day, YYYY-MM-DD; empty for today" },
      branch: { type: "string", description: "Optional branch name" } } },
    perm: "accounting.view",
    step: (a) => ({ key: text(a.search) ? "accountsFor" : "accounts", vars: { q: text(a.search) } }),
    href: (a) => (text(a.search) ? "/ledger" : "/finance/cash-detail"),
    run: async (a, c) => {
      const word = text(a.search), asOf = day(a.as_of) || todayLocal();
      const mine = await reportBranches(), chosen = mine.filter((b) => text(a.branch) && like(text(a.branch))(b.name));
      if (text(a.branch) && !chosen.length) return { error: `No such branch. The branches: ${mine.map((b) => b.name).join(", ")}.` };
      const [accounts, people] = await Promise.all([
        sql`select id, is_cash_account or is_bank_account as money, account_type from account where company_id = ${c.co}
             and ${word ? sql`(name ilike ${`%${word}%`} or name_my ilike ${`%${word}%`} or code = ${word})` : sql`(is_cash_account or is_bank_account)`}`,
        privateNames(c.co)]);
      if (!accounts.length) return { error: "No account with that name. Try one shorter word." };
      const wanted = new Set(accounts.map((x) => x.id as string));
      // Whole first, then branch by branch: the Trial Balance's own read each time.
      const places = [null, ...(chosen.length ? chosen : mine.length > 1 ? mine : [])].slice(0, 13);
      const reads = await Promise.all(places.map(async (b) => ({ branch: b?.name ?? null,
        rows: (await getTrialBalanceAsOf(c.co, { asOf, locationId: (await scopedBranch(b?.id)) ?? undefined }) as any[]).filter((r) => wanted.has(r.id)) })));
      const side = (r: any) => (["LIABILITY", "EQUITY", "REVENUE"].includes(r.account_type) ? -1 : 1) * Number(r.balance);
      const whole = chosen.length ? reads.slice(1) : reads.slice(0, 1);
      const found = [...new Map(whole.flatMap((p) => p.rows).map((r) => [r.id, r])).values()];
      const at = (p: (typeof reads)[number], id: string) => r0(side(p.rows.find((r) => r.id === id) ?? { balance: 0 }));
      return {
        as_of: asOf, ...(chosen.length ? { branches: chosen.map((b) => b.name) } : {}), accounts_matched: accounts.length,
        note: "An asset or expense is positive when the shop has or spent it; a liability, capital or income is positive when it is owed, put in or earned. An account not listed has no entries.",
        ...(word ? {} : { total: whole.reduce((t, p) => t + p.rows.reduce((s, r) => s + r0(side(r)), 0), 0) }),
        rows: found.slice(0, 25).map((r) => ({ account: `${r.code} ${noNames(r.name, people)}`, type: r.account_type,
          balance: whole.reduce((t, p) => t + at(p, r.id), 0),
          ...(reads.length > 2 || chosen.length ? { by_branch: Object.fromEntries(reads.slice(1).map((p) => [p.branch, at(p, r.id)]).filter(([, v]) => v)) } : {}) })),
      };
    },
  },
  {
    name: "prices",
    description: "Selling prices today of products matching a search, for every branch and every price level it uses (Retail, Wholesale...), for one base unit. Use for 'what is the wholesale price of', 'the price at the other branch', 'which products have no price'.",
    parameters: { type: "object", properties: { search: { type: "string", description: "Product name, code or barcode" } }, required: ["search"] },
    perm: "inventory.view",
    step: (a) => ({ key: "prices", vars: { q: text(a.search) } }),
    href: () => "/items/prices",
    run: async (a, c) => {
      const word = text(a.search);
      if (!word) return { error: "Say which product." };
      const items = await sql`
        select i.id, i.code, i.name, u.code as unit, count(*) over ()::int as n
          from item i join uom u on u.id = i.base_uom_id
         where i.company_id = ${c.co} and i.is_active
           and not exists (select 1 from item v where v.parent_item_id = i.id)
           and not exists (select 1 from item_group g where g.id = i.item_group_id and g.purchase_only)
           and (i.name ilike ${`%${word}%`} or i.code ilike ${`%${word}%`} or i.barcode = ${word})
         order by lower(i.code) = lower(${word}) desc, i.name, i.code limit 12`;
      if (!items.length) return { products_matched: 0 };
      // fn_price_at along fn_price_chain (0306): what the POS and the invoice charge.
      const at = await seenBranches(await sql`
        select b.id, b.name, l.name as level, i.id as item, fn_price_at(i.id, i.base_uom_id, fn_price_chain(${c.co}, b.id, l.id))::float as price
          from location b join price_level l on l.company_id = b.company_id and l.branch_id is null and not (b.id = any(coalesce(l.not_at, '{}')))
          join item i on i.id = any(${items.map((i) => i.id)})
         where b.company_id = ${c.co} and b.parent_id is null and b.is_active and not b.is_transit and not b.is_quarantine
         order by b.name, l.sort_order, l.code` as unknown as { id: string; name: string; level: string; item: string; price: number | null }[]);
      return { products_matched: items[0].n, rows: items.map((i) => ({ code: i.code, product: i.name, unit: i.unit,
        prices: at.filter((p) => p.item === i.id).map((p) => ({ branch: p.name, level: p.level, price: p.price })) })) };
    },
  },
  {
    name: "opening_status",
    description: "How far each branch's opening balances have got: stock and balances, each posted, saved as a draft or not started; what a saved balances draft holds and what is still missing from it; and what is left in Opening Balance Equity. Use for 'is the opening finished', 'what is still missing in the opening'.",
    parameters: { type: "object", properties: {} },
    perm: "accounting.view",
    step: () => ({ key: "opening", vars: {} }),
    href: () => "/finance/opening",
    run: async (_a, c) => {
      const branches = await seenBranches(await getOpeningBranches(c.co));
      const money = await sql`select a.id, a.is_cash_account or a.is_bank_account as money, a.account_type = 'EQUITY' as equity,
          exists (select 1 from system_account s where s.account_id = a.id and s.role = 'OPENING_BALANCE_EQUITY') as obe
        from account a where a.company_id = ${c.co}`;
      const is = (k: "money" | "equity") => new Set(money.filter((m) => m[k]).map((m) => m.id as string));
      const cash = is("money"), equity = is("equity"), obe = money.find((m) => m.obe)?.id;
      return { branches: await Promise.all(branches.map(async (b) => {
        const draft = b.balances_start ? null : (await getOpeningDraft(c.co, b.id, "BALANCES"))?.draft as Record<string, any> | null | undefined;
        const rows = (k: string, id = "partnerId") => (Array.isArray(draft?.[k]) ? draft[k] : []).filter((r: any) => r?.[id]);
        const figure = (v: unknown) => num(String(v ?? "").replace(/,/g, ""));
        const sum = (rs: any[]) => r0(rs.reduce((t, r) => t + figure(r.amount), 0));
        const ar = rows("receivables"), ap = rows("payables"), other = rows("nonTrade"), acc = rows("others", "accountId");
        const open = (await getTrialBalanceAsOf(c.co, { locationId: (await scopedBranch(b.id)) ?? undefined }) as any[]).find((r) => r.id === obe);
        const state = (start: string | null, saved: string | null) => (start ? `posted, starts ${start}` : saved ? `draft saved ${saved}, not posted` : "not started");
        return {
          branch: b.name, stock: state(b.stock_start, b.stock_draft), balances: state(b.balances_start, b.balances_draft),
          ...(draft ? { draft: {
            customers_owe: sum(ar.filter((r: any) => !r.advance)), customers_paid_ahead: sum(ar.filter((r: any) => r.advance)),
            owed_to_suppliers: sum(ap.filter((r: any) => !r.advance)), suppliers_paid_ahead: sum(ap.filter((r: any) => r.advance)),
            other_receivables: sum(other.filter((r: any) => !r.owe)), other_payables: sum(other.filter((r: any) => r.owe)), other_account_lines: acc.length,
          }, still_missing: [!ar.length && "customers", !ap.length && "suppliers", !acc.some((r: any) => cash.has(r.accountId)) && "cash and bank balances",
            !acc.some((r: any) => equity.has(r.accountId)) && "capital", !figure(draft.profit?.amount) && "this year's profit so far"].filter(Boolean) } : {}),
          opening_balance_equity_left: r0(-Number(open?.balance ?? 0)),
        };
      })), note: "Missing parts may simply be nil for that branch: ask. Opening Balance Equity should end at 0." };
    },
  },
];

/** People whose names never go to the AI service: staff, drivers, salespeople, shareholders, and people with a loan or advance. */
export const privateNames = async (co: string) => (await sql`
  select name from app_user where company_id = ${co} union select full_name from employee where company_id = ${co}
  union select name from driver where company_id = ${co} union select name_my from driver where company_id = ${co}
  union select name from salesman where company_id = ${co} union select name from shareholder where company_id = ${co}
  union select name from business_partner where company_id = ${co} and is_non_trade`).map((r) => r.name as string | null);

/** The manual sections a how_to call asked for, known ids only, at most 3. */
function pickGuide(a: Args) {
  const ids = Array.isArray(a.sections) ? a.sections.map((x) => text(x, 8)) : [];
  return GUIDE.filter((s) => ids.includes(s.id)).slice(0, 3);
}

/**
 * What partners owe (or are owed), from the Receivables / Payables page's own
 * two reads: open invoices (getPartnerBalances) and money paid ahead and not
 * yet applied (getAdvanceBalances). Unpaid invoices less money paid ahead is
 * the net balance, the figure the Customer and Supplier ledgers close on.
 */
async function balances(c: Ctx, doc: "SALES_INVOICE" | "PURCHASE_INVOICE", name: string) {
  const [open, adv] = await Promise.all([
    getPartnerBalances(c.co, doc, c.locs) as Promise<any[]>,
    scopedBranch(null).then((b) => getAdvanceBalances(c.co, doc === "SALES_INVOICE" ? "CUSTOMER" : "SUPPLIER", b)),
  ]);
  const byId = new Map(open.map((r) => [r.partner_id as string, r]));
  // A partner with only money on account still counts, as on the Receivables page.
  const onlyAdv = [...adv.keys()].filter((id) => !byId.has(id));
  const names = onlyAdv.length ? new Map((await sql`select id, code, name from business_partner where id = any(${onlyAdv})` as any[]).map((p) => [p.id as string, p])) : new Map();
  const all = [...byId.keys(), ...onlyAdv].map((id) => {
    const r = byId.get(id), a = adv.get(id) ?? 0, p = r ?? names.get(id);
    const unpaid = Number(r?.outstanding ?? 0);
    return { name: p?.partner_name ?? p?.name ?? "?", code: p?.partner_code ?? p?.code ?? null, open_invoices: Number(r?.open_invoices ?? 0),
      unpaid_invoices: r0(unpaid), paid_ahead: r0(a), net_balance: r0(unpaid - a),
      overdue: r0(r?.overdue ?? 0), due_within_7_days: r0(r?.due_soon ?? 0) };
  });
  const rows = all.filter((r) => like(name)(r.name)).sort((x, y) => y.net_balance - x.net_balance);
  const sum = (k: "unpaid_invoices" | "paid_ahead" | "net_balance" | "overdue" | "due_within_7_days") => rows.reduce((t, r) => t + r[k], 0);
  return {
    partners: rows.length, unpaid_invoices: sum("unpaid_invoices"), paid_ahead: sum("paid_ahead"), net_balance: sum("net_balance"),
    overdue: sum("overdue"), due_within_7_days: sum("due_within_7_days"),
    rows: rows.slice(0, 15),
  };
}

/**
 * Burglish: Myanmar typed in Latin letters ("bank reconcile bal lo lote ya ma lae").
 * Spelling is not standard, so this counts words that are Burglish and almost
 * never English; two or more make the question Myanmar. A miss is answered in
 * English, as before.
 */
// No names (Ko, Aung, Mya, Min, Nyi) and no units (kg, min): they appear in English questions too.
const BURGLISH = new Set(("lote lout loke lae lel lal bal bl bel nay nae naet tal tl shi shii mhar mhr kya kyar kyan kyay kyae phyit pyit " +
  "twat ywae yin myar ngwe pyan sone thone htwet pyaw pyar bae hote mhote pal lar dl ml ya ma par pr " +
  "ayin yaut yauk ywal kyi kyee hmar thwar thwr lr mae mel ngar tay ywr shar").split(" "));
export const isBurglish = (q: string) =>
  !/[\u1000-\u109F]/.test(q) && q.toLowerCase().split(/[^a-z]+/).filter((w) => BURGLISH.has(w)).length >= 2;

function systemPrompt(user: SessionUser, cost: boolean, company: string, barred: Tool[], plan: Plan, screen: string, lang: "my" | "en" | "burglish", off: string[], pageGuide: string[]) {
  return [
    `You are the assistant inside ${company}'s ERP, a shop or distributor in Myanmar. Today is ${todayLocal()}. Currency MMK.`,
    `The person asking has the role ${user.role}.${cost ? "" : " They may not see cost, margin or stock value: never estimate them."}`,
    "Answer only from the lookups' results. Never invent or estimate a figure, name or IMEI. If a lookup returns nothing, say so.",
    barred.length
      ? `This person may not use these lookups: ${barred.map((t) => `${t.name} (${t.feature && !planIncludes(plan, t.feature) ? "not in the shop's package" : "not in their role"})`).join(", ")}. Only when a question needs one of them, say why: their role, or a report that comes with a higher package; both are changed by the shop's provider.`
      : "This person may use every lookup.",
    "If no lookup covers a question, say plainly you cannot answer that yet. Name a menu, page, button or field only as the menu lookup, the manual (how_to) or the screen below names it; never make one up. To say where something is, give the menu path (Section > Page) in the person's language.",
    off.length ? `Not switched on for this shop: ${off.join("; ")}. Never give steps that need one of these: say it is not switched on and that the provider can turn it on.` : "",
    "For 'how do I' or 'why can't I' questions: read the screen below first, then how_to, and answer as numbered steps for what to do next on this screen. Sections are in Myanmar or English; answer in the person's language and keep the app's button names as the screen shows them.",
    "You can only read and guide. Only when asked to do something for them (create, change, delete), say you cannot do it yourself, then guide them to do it. Do not add that remark to other answers.",
    "In Myanmar, keep accounting terms (Invoice, Receivables, Payables, COGS, Revenue, Net profit, Brand, Unit), product names and numbers in English.",
    "Do not announce a lookup before making it: the person already sees each step.",
    "For what someone owes, lead with net_balance (it matches the Customer and Supplier ledgers). When paid_ahead is not zero, also give unpaid_invoices and paid_ahead so the two figures reconcile.",
    screen
      ? `The person's screen when they asked (read by the app, not typed by them; use it, never quote it back whole; it shows words only, not typed values or the rows of a list, so use a lookup for those):\n${screen}${pageGuide.length ? `\nSections of how_to that name this page: ${pageGuide.join(", ")}.` : ""}`
      : "The app did not send what is on the person's screen.",
    "Be brief: the answer first, in one or two sentences, then at most 8 short lines starting with '- ' if a list helps. Plain text only: no tables, no **bold**, no # headings. Amounts with thousands separators, e.g. 12,450,000 MMK; large totals may also be shown as 12.45M.",
    "Never show section ids (s1, r1), lookup or check names (how_to, menu, phone_not_tracked) or page addresses (/hr) to the person: they are for you. Describe a problem in plain words.",
    lang === "burglish"
      ? "The question is Myanmar typed in Latin letters (Burglish): read it as Myanmar. Common words: bal lo = ဘယ်လို (how); lote ya ma lae / ya ma lae = လုပ်ရမလဲ / ရမလဲ (how should I, what do I do: a how-to question, NOT 'cannot'); bal mhar = ဘယ်မှာ (where); bal lout = ဘယ်လောက် (how much); bal thu = ဘယ်သူ (who); ba / bar = ဘာ (what); bal nhal = ဘယ်နှ (how many); shi = ရှိ (have, is there); lar / lr = question (yes/no); lae / lal / l = question; ma ... bu = not (ma ya bu = cannot); pya par = ပြပါ (show me); kyay = ကြွေး (debt); a kyway = အကြွေး (credit, owed); yaung = ရောင်း (sell); waal / wel = ဝယ် (buy); lat kyan = လက်ကျန် (stock, balance); di nay = ဒီနေ့ (today); di la = ဒီလ (this month). Write this answer in Myanmar script, every line, NEXT: questions too, using the Myanmar menu names; never in Burglish or English."
      : lang === "my"
      ? "Write this answer in Myanmar, every line, using the Myanmar menu names."
      : "Write this answer in English, every line, even though the screen, menu or manual may be in Myanmar. Use the English menu names (the ones in [brackets]).",
    "For setup_check results: list each problem with its count and a few example codes and names, then its how_to_fix. how_to_fix is the authority: never replace or contradict it with other steps. Only when it lists manual_sections, read them with how_to for extra detail. If problems is empty, say the checks it ran found nothing.",
    "End every answer with one last line by itself: NEXT: then two short follow-up questions this person could ask next, separated by |, in the same language as the answer, each one the lookups here can answer. Write nothing after that line.",
    "Last and most important: for a task the manual (how_to) does not cover, the whole answer is two lines: where its page is (the menu path), and that the manual does not cover its steps yet. Add nothing else: no steps, no other pages, no vouchers or journals to try.",
  ].filter(Boolean).join("\n");
}

const BASE = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
const MODEL = process.env.DEEPSEEK_MODEL || "deepseek-flash";
const ROUNDS = 5;

type Call = { id: string; type: "function"; function: { name: string; arguments: string } };

/** One model reply, streamed: text deltas out as they come; tool calls gathered. */
async function* complete(messages: object[], tools: Tool[], last: boolean, signal: AbortSignal):
  AsyncGenerator<AssistantEvent, { content: string; calls: Call[]; input: number; output: number }> {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
    body: JSON.stringify({
      model: MODEL, messages, stream: true, stream_options: { include_usage: true }, max_tokens: 1500,
      // Thinking off: quicker, and tool calls then need no reasoning passed back.
      thinking: { type: "disabled" },
      tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })),
      tool_choice: last ? "none" : "auto",
    }),
  });
  if (!res.ok || !res.body) {
    // The provider's message, never the request: it carries the key.
    const why = await res.text().catch(() => "");
    throw new Error(`The AI service answered ${res.status}${res.status === 401 ? " (the API key was refused)" : res.status === 402 ? " (the account is out of credit)" : ""}. ${why.slice(0, 200)}`);
  }
  let content = "", buf = "", input = 0, output = 0;
  const calls: Call[] = [];
  const reader = res.body.getReader(), dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (!data || data === "[DONE]") continue;
      let chunk: any;
      try { chunk = JSON.parse(data); } catch { continue; }
      if (chunk.usage) { input = chunk.usage.prompt_tokens ?? 0; output = chunk.usage.completion_tokens ?? 0; }
      const delta = chunk.choices?.[0]?.delta ?? {};
      if (delta.content) { content += delta.content; yield { t: "text", d: delta.content }; }
      for (const tc of delta.tool_calls ?? []) {
        const c = (calls[tc.index ?? 0] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.function.name += tc.function.name;
        if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
      }
    }
  }
  return { content, calls: calls.filter(Boolean), input, output };
}

/**
 * One question: the model may call lookups up to ROUNDS times, then must
 * answer. Steps are reported as they run so the panel can show them.
 */
export async function* runAssistant(user: SessionUser, company: { name: string; plan: Plan; off?: string[] }, history: ChatTurn[], signal: AbortSignal, usage: Usage, screen = "", menu: string[] = []):
  AsyncGenerator<AssistantEvent> {
  const ctx: Ctx = { co: user.companyId, locs: await seenLocations(), cost: can(user, "cost.view"), user, menu };
  // What this person's role may read, within what the reader's package includes.
  const allowed = (t: Tool) => (!t.perm || can(user, t.perm)) && (!t.feature || planIncludes(company.plan, t.feature));
  const tools = TOOLS.filter(allowed);
  const barred = TOOLS.filter((t) => !allowed(t));
  const messages: object[] = [{ role: "system", content: systemPrompt(user, ctx.cost, company.name, barred, company.plan, screen,
    // The question's own script decides the answer's language: the model alone drifted to the screen's.
    // Burglish (Myanmar in Latin letters) is answered in Myanmar script (owner, 2026-12-13).
    /[\u1000-\u109F]/.test(history.at(-1)?.content ?? "") ? "my" : isBurglish(history.at(-1)?.content ?? "") ? "burglish" : "en", company.off ?? [], guideForScreen(screen, menu)) }, ...history];
  for (let round = 0; round < ROUNDS; round++) {
    const { content, calls, input, output } = yield* complete(messages, tools, round === ROUNDS - 1, signal);
    usage.input += input; usage.output += output;
    if (!calls.length) { yield { t: "done" }; return; }
    messages.push({ role: "assistant", content: content || null, tool_calls: calls });
    for (const call of calls) {
      const tool = tools.find((t) => t.name === call.function.name);
      let args: Args = {};
      try { args = JSON.parse(call.function.arguments || "{}") ?? {}; } catch { /* answered as a bad call below */ }
      let result: unknown;
      if (!tool) result = { error: "There is no such lookup, or this person's role may not use it." };
      else {
        const step = tool.step(args);
        usage.lookups.push(step);
        yield { t: "step", ...step, href: tool.href(args) };
        try { result = await tool.run(args, ctx); }
        catch (e) { result = { error: `The lookup failed: ${(e as Error).message.slice(0, 200)}` }; }
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  yield { t: "done" };
}
