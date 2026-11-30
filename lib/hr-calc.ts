/**
 * Payroll arithmetic, on exact ten-thousandths (bigint units from
 * lib/fa-engine), with no database: what a payslip comes to, what an advance
 * suggests recovering, and the journal a run posts. lib/hr.ts feeds it.
 */

export const EARNINGS = ["BASIC", "ALLOWANCE", "OVERTIME", "COMMISSION", "BONUS", "OTHER_EARNING"] as const;
export const DEDUCTIONS = ["ADVANCE", "TAX", "STATUTORY", "OTHER_DEDUCTION"] as const;
/** The employer's own cost, carried on the payslip for the record: neither earned nor deducted. */
export const EMPLOYER = ["EMPLOYER_SSB"] as const;
export type Kind = (typeof EARNINGS)[number] | (typeof DEDUCTIONS)[number] | (typeof EMPLOYER)[number];
export const KINDS: Kind[] = [...EARNINGS, ...DEDUCTIONS, ...EMPLOYER];

export const KIND_LABEL: Record<Kind, string> = {
  BASIC: "Basic salary", ALLOWANCE: "Allowance", OVERTIME: "Overtime", COMMISSION: "Commission", BONUS: "Bonus",
  OTHER_EARNING: "Other earning", ADVANCE: "Advance recovery", TAX: "Income tax", STATUTORY: "Employee contribution",
  OTHER_DEDUCTION: "Other deduction", EMPLOYER_SSB: "Employer SSB",
};

/** The settings column holding each kind's account. */
export const KIND_ACCOUNT: Record<Kind, string> = {
  BASIC: "basic_account_id", ALLOWANCE: "allowance_account_id", OVERTIME: "overtime_account_id",
  COMMISSION: "commission_account_id", BONUS: "bonus_account_id", OTHER_EARNING: "other_earning_account_id",
  ADVANCE: "advance_account_id", TAX: "tax_account_id", STATUTORY: "statutory_account_id",
  OTHER_DEDUCTION: "other_deduction_account_id", EMPLOYER_SSB: "employer_ssb_account_id",
};

export const isEarning = (k: string) => (EARNINGS as readonly string[]).includes(k);
export const isEmployerCost = (k: string) => (EMPLOYER as readonly string[]).includes(k);

export type Line = { kind: Kind; amount: bigint; advanceId?: string | null };

/** Gross, deductions and net of one payslip. */
export function slipTotals(lines: Line[]) {
  let gross = 0n, deductions = 0n;
  for (const l of lines) {
    if (l.amount <= 0n) throw new Error("Every payslip line must be more than zero");
    if (isEmployerCost(l.kind)) continue;
    if (isEarning(l.kind)) gross += l.amount; else deductions += l.amount;
  }
  return { gross, deductions, net: gross - deductions };
}

export type OpenAdvance = { id: string; outstanding: bigint; method: "FULL" | "FIXED" | "MANUAL"; fixed: bigint | null; firstPeriod: string };

/**
 * What to take back from each open advance this period, oldest first: all of
 * it (FULL), the fixed amount (FIXED) or nothing (MANUAL), never more than is
 * outstanding and never more than leaves net pay at zero. Only a suggestion:
 * the draft payslip can change it before posting.
 */
export function suggestRecovery(advances: OpenAdvance[], periodStart: string, room: bigint): { id: string; amount: bigint }[] {
  const out: { id: string; amount: bigint }[] = [];
  let left = room > 0n ? room : 0n;
  for (const a of advances) {
    if (a.firstPeriod > periodStart || a.outstanding <= 0n || a.method === "MANUAL") continue;
    let want = a.method === "FULL" ? a.outstanding : (a.fixed! < a.outstanding ? a.fixed! : a.outstanding);
    if (want > left) want = left;
    if (want > 0n) { out.push({ id: a.id, amount: want }); left -= want; }
  }
  return out;
}

/**
 * A run's journal: one line per account, never per person. Earnings debit
 * their expense accounts, deductions credit theirs, and net pay credits
 * salary payable, so it balances by construction. Missing accounts are
 * returned rather than guessed.
 */
export function runJournal(lines: Line[], accounts: Record<string, string | null>, payableAccountId: string | null) {
  const by = new Map<string, bigint>();
  const missing = new Set<string>();
  let net = 0n;
  for (const l of lines) {
    // The employer's SSB: its cost debited, owed with the employee's share; net pay untouched.
    if (isEmployerCost(l.kind)) {
      const cost = accounts.employer_ssb_account_id, owed = accounts.statutory_account_id;
      if (!cost) missing.add("Employer SSB cost");
      if (!owed) missing.add(KIND_LABEL.STATUTORY);
      if (cost && owed) { by.set(cost, (by.get(cost) ?? 0n) + l.amount); by.set(owed, (by.get(owed) ?? 0n) - l.amount); }
      continue;
    }
    const acct = accounts[KIND_ACCOUNT[l.kind]];
    if (!acct) { missing.add(KIND_LABEL[l.kind]); continue; }
    const signed = isEarning(l.kind) ? l.amount : -l.amount;
    by.set(acct, (by.get(acct) ?? 0n) + signed);
    net += signed;
  }
  if (!payableAccountId) missing.add("Salary payable");
  if (missing.size) return { missing: [...missing], lines: [] as { accountId: string; amount: bigint }[] };
  if (net !== 0n) by.set(payableAccountId!, (by.get(payableAccountId!) ?? 0n) - net);
  return { missing: [], lines: [...by].filter(([, a]) => a !== 0n).map(([accountId, amount]) => ({ accountId, amount })) };
}

/**
 * What attendance does to a month's pay (2026-11-30), in whole kyat.
 * Day rate: basic / 30, or basic / the person's working days in the period.
 * Hour rate: day rate / the shift's hours. Unpaid days come off basic (never
 * below zero); approved overtime is paid at the multiple.
 */
export function attendancePay(o: {
  basic: number; basis: "MONTH_30" | "WORKING_DAYS"; workDays: number; hoursPerDay: number;
  unpaidDays: number; overtimeMinutes: number; multiplier: number;
}) {
  const dayRate = o.basis === "WORKING_DAYS" ? (o.workDays > 0 ? o.basic / o.workDays : 0) : o.basic / 30;
  const hourRate = o.hoursPerDay > 0 ? dayRate / o.hoursPerDay : 0;
  const deduction = Math.min(o.basic, Math.round(dayRate * o.unpaidDays));
  const overtime = Math.round(hourRate * o.multiplier * (o.overtimeMinutes / 60));
  return { dayRate, hourRate, deduction, basicAfter: o.basic - deduction, overtime };
}

/** SSB on a wage: each share is its percentage of the wage up to the cap, in whole kyat. */
export function ssbShares(wage: number, employeePct: number, employerPct: number, cap: number | null) {
  const base = cap != null && wage > cap ? cap : wage;
  return { base, employee: Math.round((base * employeePct) / 100), employer: Math.round((base * employerPct) / 100) };
}

/** Kyat as the pages show them. */
export const kyat = (v: string | number | null | undefined) => Number(v ?? 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
