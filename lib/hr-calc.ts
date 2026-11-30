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

export type PaySetup = {
  basis: "MONTH_30" | "WORKING_DAYS"; multiplier: number; deductAbsence: boolean; deductUnpaid: boolean;
  ssb: { employeePct: number; employerPct: number; cap: number | null } | null;
};
export type PayAttendanceIn = { workDays: number; hoursPerDay: number; absent: number; unpaidLeave: number; overtimeMinutes: number };
const k = (n: number) => Math.round(n).toLocaleString("en-US");
const hm = (m: number) => (m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);

/**
 * One regular payslip as payroll suggests it (2026-11-30): the lines, and the
 * steps that explain them ("Day rate: 300,000 ÷ 30 = 10,000"). createRuns
 * writes the lines; the payslip page shows the steps beside them, so the two
 * cannot disagree. att is undefined for staff not on attendance.
 */
export function planSlip(o: { basic: number; allowances: { name: string; amount: number }[]; att?: PayAttendanceIn; set: PaySetup; ssbEnrolled: boolean }) {
  const lines: { kind: Kind; label: string; amount: string }[] = [];
  const steps: [string, string][] = [["Basic salary", k(o.basic)]];
  const a = o.att;
  const absent = a && o.set.deductAbsence ? a.absent : 0, unpaid = a && o.set.deductUnpaid ? a.unpaidLeave : 0;
  const days = absent + unpaid;
  const pay = attendancePay({ basic: o.basic, basis: o.set.basis, workDays: a?.workDays ?? 0, hoursPerDay: a?.hoursPerDay ?? 8,
    unpaidDays: days, overtimeMinutes: a?.overtimeMinutes ?? 0, multiplier: o.set.multiplier });
  if (a) {
    steps.push(["Day rate", o.set.basis === "WORKING_DAYS" ? `${k(o.basic)} ÷ ${a.workDays} working days = ${k(pay.dayRate)}` : `${k(o.basic)} ÷ 30 = ${k(pay.dayRate)}`]);
    steps.push(["Hour rate", `${k(pay.dayRate)} ÷ ${+a.hoursPerDay.toFixed(2)} h = ${k(pay.hourRate)}`]);
    const why = [absent ? `${absent} absent` : "", unpaid ? `${unpaid} unpaid leave` : ""].filter(Boolean).join(", ");
    steps.push(["Unpaid days", days ? why : "None"]);
    if (days) steps.push(["Taken off", `${days} × ${k(pay.dayRate)} = ${k(pay.deduction)}`]);
  } else steps.push(["Attendance", "Not on attendance: basic paid in full"]);
  if (pay.basicAfter > 0) lines.push({ kind: "BASIC", label: pay.deduction ? `${KIND_LABEL.BASIC} · less ${days} day${days === 1 ? "" : "s"} (${[absent ? `${absent} absent` : "", unpaid ? `${unpaid} unpaid leave` : ""].filter(Boolean).join(", ")})` : KIND_LABEL.BASIC, amount: String(pay.basicAfter) });
  for (const al of o.allowances) lines.push({ kind: "ALLOWANCE", label: al.name, amount: String(al.amount) });
  if (o.allowances.length) steps.push(["Allowances", k(o.allowances.reduce((t, x) => t + x.amount, 0))]);
  if (pay.overtime > 0) {
    lines.push({ kind: "OVERTIME", label: `Overtime ${hm(a!.overtimeMinutes)} × ${o.set.multiplier}`, amount: String(pay.overtime) });
    steps.push(["Overtime", `${hm(a!.overtimeMinutes)} × ${k(pay.hourRate)} × ${o.set.multiplier} = ${k(pay.overtime)}`]);
  }
  if (o.set.ssb && o.ssbEnrolled) {
    const wage = lines.reduce((t, l) => t + Number(l.amount), 0);
    const s = ssbShares(wage, o.set.ssb.employeePct, o.set.ssb.employerPct, o.set.ssb.cap);
    steps.push(["SSB base", o.set.ssb.cap != null && wage > o.set.ssb.cap ? `${k(s.base)} (wage ${k(wage)} over the cap)` : `${k(s.base)}${o.set.ssb.cap != null ? ` (under the ${k(o.set.ssb.cap)} cap)` : ""}`]);
    steps.push([`Employee ${o.set.ssb.employeePct}%`, k(s.employee)], [`Employer ${o.set.ssb.employerPct}%`, k(s.employer)]);
    if (s.employee > 0) lines.push({ kind: "STATUTORY", label: `SSB ${o.set.ssb.employeePct}%`, amount: String(s.employee) });
    if (s.employer > 0) lines.push({ kind: "EMPLOYER_SSB", label: `Employer SSB ${o.set.ssb.employerPct}%`, amount: String(s.employer) });
  } else if (o.set.ssb) steps.push(["SSB", "Not enrolled"]);
  return { lines, steps };
}

/** hr_setting as planSlip reads it. */
export function paySetup(s: Record<string, unknown>): PaySetup {
  return {
    basis: s.day_rate_basis === "WORKING_DAYS" ? "WORKING_DAYS" : "MONTH_30",
    multiplier: Number(s.overtime_multiplier ?? 2),
    deductAbsence: s.deduct_absence !== false, deductUnpaid: s.deduct_unpaid_leave !== false,
    ssb: s.ssb_enabled ? { employeePct: Number(s.ssb_employee_pct ?? 2), employerPct: Number(s.ssb_employer_pct ?? 3), cap: s.ssb_wage_cap == null ? null : Number(s.ssb_wage_cap) } : null,
  };
}
