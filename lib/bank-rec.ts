import { sql as db } from "./db";

/**
 * Does the statement prove out, and do our books agree with the bank at its
 * last date? (2026-12-13)
 *
 * Two checks, both read-only:
 *
 * 1. Complete file: the bank's opening balance plus every line it printed
 *    (set-aside lines excluded: they are rows that are not money) equals the
 *    bank's closing balance. Without it a file missing a page reconciles.
 *
 * 2. Books against bank at the statement's last date:
 *      our book balance
 *    − what our books hold that the bank had not shown by then
 *    + what the bank shows that our books did not hold by then
 *    = the bank's closing balance.
 *    "Had not shown by then" is unmatched, or matched to a bank line dated
 *    after the statement; the same either way round. History before this
 *    account's first imported statement is taken as agreed: that is the
 *    starting point, as in every reconciliation.
 *
 * Signs as everywhere in bank reconciliation: money in is positive.
 */
type Sql = typeof db;
export type RecItem = {
  id: string; date: string; label: string; partner: string | null;
  memo: string | null; amount: number; document_id: string | null;
};

const ok = (x: number) => Math.abs(x) < 0.005;

export async function bankRecPosition(companyId: string, statementId: string, sql: Sql = db) {
  const [st] = await sql`
    select s.id, s.account_id, s.from_date::text as from_date, s.to_date::text as to_date,
           s.opening_balance::float8 as opening, s.closing_balance::float8 as closing,
           (select min(x.from_date)::text from bank_statement x
             where x.company_id = s.company_id and x.account_id = s.account_id) as start,
           (select coalesce(sum(l.amount), 0)::float8 from bank_statement_line l
             where l.statement_id = s.id and l.status <> 'IGNORED') as printed
      from bank_statement s
     where s.id = ${statementId} and s.company_id = ${companyId}`;
  if (!st) return null;

  const [{ book }] = await sql`
    select coalesce(sum(jl.base_amount), 0)::float8 as book
      from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
     where jl.company_id = ${companyId} and jl.account_id = ${st.account_id}
       and je.entry_date <= ${st.to_date}::date`;

  // In our books, not on the bank by the statement's last date.
  const booksOnly = (await sql`
    select v.journal_line_id as id, v.entry_date::text as date, coalesce(v.doc_no, v.entry_no) as label,
           v.partner_name as partner, v.memo, v.amount::float8 as amount, v.document_id
      from v_bank_ledger_line v
      left join bank_statement_line bl on bl.id = v.statement_line_id
     where v.company_id = ${companyId} and v.account_id = ${st.account_id}
       and v.entry_date between ${st.start}::date and ${st.to_date}::date
       and (v.match_id is null or bl.txn_date > ${st.to_date}::date)
       -- A void and what it voided, both booked by the last date and neither
       -- matched, never reached the bank: together they are nothing to clear.
       -- Either one matched (a bounced cheque) and both stay to be matched.
       and not exists (
         select 1 from document o
           join document r on r.id = o.reversed_by_document_id
           join journal_entry rje on rje.id = r.journal_entry_id
          where v.document_id in (o.id, r.id) and rje.entry_date <= ${st.to_date}::date
            and not exists (select 1 from v_bank_ledger_line x
                             where x.document_id in (o.id, r.id) and x.account_id = v.account_id and x.match_id is not null))
     order by v.entry_date, v.entry_no`) as unknown as RecItem[];

  // On the bank by then, not in our books by then.
  const bankOnly = (await sql`
    select l.id, l.txn_date::text as date, coalesce(nullif(l.description, ''), l.reference, '—') as label,
           null as partner, l.reference as memo, l.amount::float8 as amount, null as document_id
      from bank_statement_line l
      join bank_statement s on s.id = l.statement_id
      left join bank_reconciliation_match m on m.statement_line_id = l.id
      left join v_bank_ledger_line v on v.journal_line_id = m.journal_line_id
     where s.company_id = ${companyId} and s.account_id = ${st.account_id}
       and l.txn_date <= ${st.to_date}::date and l.status <> 'IGNORED'
       and (l.status = 'UNMATCHED' or v.entry_date > ${st.to_date}::date)
     order by l.txn_date, l.line_no`) as unknown as RecItem[];

  // The file's own running balance, when it has one: what the bank held
  // before its first row and after its last. Files run oldest or newest first.
  const ends = (await sql`
    (select txn_date::text as date, amount::float8 as amount, balance::float8 as balance from bank_statement_line
      where statement_id = ${statementId} and balance is not null order by line_no limit 1)
    union all
    (select txn_date::text, amount::float8, balance::float8 from bank_statement_line
      where statement_id = ${statementId} and balance is not null order by line_no desc limit 1)`) as unknown as { date: string; amount: number; balance: number }[];
  let fileBalances: { opening: number; closing: number } | null = null;
  if (ends.length === 2) {
    const [a, z] = ends;
    const [first, last] = a.date <= z.date ? [a, z] : [z, a];
    fileBalances = { opening: first.balance - first.amount, closing: last.balance };
  }

  const sum = (xs: RecItem[]) => xs.reduce((s, x) => s + x.amount, 0);
  const expected = book - sum(booksOnly) + sum(bankOnly);
  const closing = st.closing as number | null;
  const opening = st.opening as number | null;
  const printed = st.printed as number;
  return {
    toDate: st.to_date as string,
    start: st.start as string,
    opening, closing, printed, fileBalances,
    /** Opening + lines − closing; null when the bank's balances were not given. */
    fileGap: opening != null && closing != null ? opening + printed - closing : null,
    book, booksOnly, bankOnly, expected,
    /** Bank's closing − what our books say it should be; null without a closing balance. */
    difference: closing != null ? closing - expected : null,
  };
}
export type BankRecPosition = NonNullable<Awaited<ReturnType<typeof bankRecPosition>>>;

/** Why the statement cannot be called reconciled yet, or null. */
export function recRefusal(p: BankRecPosition) {
  if (p.closing == null) return "Type the bank's closing balance first: without it nothing proves the books agree with the bank.";
  if (p.fileGap != null && !ok(p.fileGap)) return "The statement's lines do not add up from its opening to its closing balance: a page or rows may be missing from the file.";
  if (p.difference != null && !ok(p.difference)) return "Our books and the bank still differ at the statement's last date. Find the difference before calling it reconciled.";
  return null;
}
