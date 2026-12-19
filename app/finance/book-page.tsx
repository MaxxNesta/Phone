import { getFinanceData, getAccountLedger, getAccountsLedger, getAccountsDaily, getAccountsByType } from "@/lib/actions";
import { todayLocal } from "@/lib/format";
import { CashBook, type BookLine } from "@/components/cash-book";
import { branchLocations, reportBranches } from "@/lib/branch-scope";

/**
 * The cash book and the bank book (2026-12-05): one loader for both, so the two
 * pages cannot drift. One account at a time by default, because its running
 * balance is the figure somebody checks the till or the statement against;
 * "all" is a real choice and drops the running balance, as a balance running
 * across two accounts is the sum of things nobody holds together.
 */
export async function BookPage({ kind, account, month, branch }: { kind: "cash" | "bank"; account?: string; month?: string; branch?: string }) {
  // A branch-limited reader sees their own branch's lines whatever the address says.
  const [data, locs, branches] = await Promise.all([getFinanceData(), branchLocations(branch), reportBranches()]);
  const list = (kind === "cash" ? data.cashAccounts : data.bankAccounts) as never as { id: string; code: string; name: string }[];
  if (list.length === 0) return <div className="alert">No {kind} account is set up.</div>;

  const selected = account === "all" ? null : (list.find((a) => a.id === account) ?? list[0]);
  const ids = selected ? [selected.id] : list.map((a) => a.id);
  const daily = await getAccountsDaily(list.map((a) => a.id), locs);
  // The month asked for, else the one with the latest movement on what is shown, else this month.
  const mine = daily.filter((r) => ids.includes(r.account_id));
  const ym = /^\d{4}-\d{2}$/.test(month ?? "") ? month! : (mine.at(-1)?.d ?? todayLocal()).slice(0, 7);
  const from = `${ym}-01`;
  const end = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0));
  const to = end.toISOString().slice(0, 10);

  const [rows, types] = await Promise.all([
    selected ? getAccountLedger(selected.id, from, to, locs) : getAccountsLedger(ids, from, to, locs),
    getAccountsByType(ids, from, to, locs),
  ]);
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
  const lines: BookLine[] = (rows as any[]).map((r) => ({
    date: iso(r.entry_date), entry_no: r.entry_no, journal_entry_id: r.journal_entry_id ?? null,
    doc_no: r.doc_no ?? null, source_id: r.source_id ?? null, memo: r.memo ?? null, partner: r.partner_name ?? null,
    inn: Number(r.debit), out: Number(r.credit),
    balance: r.running_balance != null ? Number(r.running_balance) : null,
    account_code: r.account_code ?? null, account_name: r.account_name ?? null,
    type: r.doc_type ?? r.source_type ?? "OTHER",
  }));

  return (
    <CashBook kind={kind} accounts={list.map((a) => ({ id: a.id, code: a.code, name: a.name }))} selected={selected?.id ?? "all"}
      month={ym} daily={daily} lines={lines} types={types} branches={branches} branch={branch && locs ? branch : ""} />
  );
}
