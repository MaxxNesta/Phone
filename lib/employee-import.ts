/**
 * Employees pasted from Excel (2026-11-30): find the columns by their
 * headings, read each row, and say what is wrong before anything is saved.
 * Pure: the page reviews as you paste, and the server reviews again.
 */

export type ImportRefs = {
  branches: { id: string; code: string; name: string }[];
  shifts: { id: string; code: string; name: string }[];
  existing: { code: string; full_name: string }[];
};

export type EmployeeDraft = {
  line: number; code: string; full_name: string; phone: string; branch: string; department: string; position: string;
  joined: string; basic: string; paid_by: string; bank_name: string; bank_account_name: string; bank_account_no: string;
  manager: string; shift: string; clock_in: string; ssb: string; ssb_no: string; born: string;
};

export type ReviewedEmployee = EmployeeDraft & {
  branch_id: string | null; shift_id: string | null; joined_on: string | null; birth_date: string | null; basic_amount: number | null;
  pay_method: "CASH" | "BANK"; clock: "SITE" | "ANYWHERE" | "NONE"; ssb_enrolled: boolean;
  errors: string[]; warnings: string[];
};

/** Headings each field answers to, lower-case with spaces and punctuation removed. */
const FIELDS: Record<keyof Omit<EmployeeDraft, "line">, string[]> = {
  code: ["id", "employeeid", "code", "staffid", "empid", "no"],
  full_name: ["name", "fullname", "employee", "employeename", "staffname"],
  phone: ["phone", "mobile", "phoneno", "tel"],
  branch: ["branch", "location", "shop", "store"],
  department: ["department", "dept"],
  position: ["position", "title", "jobtitle", "role", "designation"],
  joined: ["joined", "joiningdate", "joindate", "startdate", "datejoined", "joinedon"],
  born: ["birthday", "birthdate", "dob", "dateofbirth", "born"],
  basic: ["basic", "basicsalary", "salary", "monthlysalary"],
  paid_by: ["paidby", "paymethod", "payment"],
  bank_name: ["bank", "bankname"],
  bank_account_name: ["accountname", "bankaccountname"],
  bank_account_no: ["accountno", "accountnumber", "bankaccount", "bankaccountno"],
  manager: ["manager", "linemanager", "reportsto"],
  shift: ["shift"],
  clock_in: ["clockin", "attendance"],
  ssb: ["ssb", "socialsecurity"],
  ssb_no: ["ssbno", "ssbnumber", "ssbcard", "ssbcardno"],
};
const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Splits pasted cells (tabs, with Excel's quotes for cells holding line breaks). */
export function splitPaste(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && cell === "") quoted = true;
    else if (c === "\t") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** The heading row (the first with a name column) and the drafts below it; null with no name column. */
export function readSheet(text: string): { drafts: EmployeeDraft[]; found: string[] } | null {
  const rows = splitPaste(text);
  const at = rows.findIndex((r) => r.some((c) => FIELDS.full_name.includes(norm(c))));
  if (at < 0) return null;
  const head = rows[at].map(norm);
  const col = {} as Record<keyof typeof FIELDS, number>;
  for (const [f, names] of Object.entries(FIELDS)) col[f as keyof typeof FIELDS] = head.findIndex((h) => names.includes(h));
  const found = Object.entries(col).filter(([, i]) => i >= 0).map(([f]) => f);
  const drafts = rows.slice(at + 1).map((r, i) => {
    const d = { line: at + i + 2 } as EmployeeDraft;
    for (const f of Object.keys(FIELDS) as (keyof typeof FIELDS)[]) d[f] = col[f] >= 0 ? (r[col[f]] ?? "").trim() : "";
    return d;
  }).filter((d) => d.full_name || d.code);
  return { drafts, found };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** 2024-03-05, 05/03/2024, 5.3.2024, 5-Mar-2024, 5 March 2024 → 2024-03-05 (day first, the Myanmar way). */
export function readDate(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  let y: number, m: number, d: number;
  let r = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (r) { y = +r[1]; m = +r[2]; d = +r[3]; }
  else if ((r = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) { d = +r[1]; m = +r[2]; y = +r[3]; }
  else if ((r = s.match(/^(\d{1,2})[-\s]([a-z]+)[-\s,]*(\d{2,4})$/i))) { d = +r[1]; m = MONTHS.indexOf(r[2].slice(0, 3).toLowerCase()) + 1; y = +r[3]; }
  else return null;
  if (y < 100) y += 2000;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (!m || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}

const no = (v: string) => /^(n|no|false|0|out|မဟုတ်)$/i.test(v.trim());

export function reviewEmployees(drafts: EmployeeDraft[], refs: ImportRefs, opts: { defaultBranchId: string | null }): ReviewedEmployee[] {
  const byCode = new Map(refs.existing.map((e) => [e.code.toUpperCase(), e]));
  const findBranch = (v: string) => refs.branches.find((b) => b.code.toLowerCase() === v.toLowerCase() || b.name.toLowerCase() === v.toLowerCase());
  const sheetCodes = drafts.map((d) => d.code.toUpperCase()).filter(Boolean);
  const names = new Set(drafts.map((d) => d.full_name.toLowerCase()));
  return drafts.map((d) => {
    const errors: string[] = [], warnings: string[] = [];
    if (!d.full_name) errors.push("No name");
    const code = d.code.toUpperCase();
    if (code && byCode.has(code)) errors.push(`ID ${code} is already ${byCode.get(code)!.full_name}`);
    if (code && sheetCodes.filter((c) => c === code).length > 1) errors.push(`ID ${code} is used twice in the sheet`);
    if (!code) warnings.push("No ID: one will be given");
    const branch = d.branch ? findBranch(d.branch) : null;
    const branch_id = branch?.id ?? (d.branch ? null : opts.defaultBranchId);
    if (d.branch && !branch) errors.push(`No branch "${d.branch}"`);
    else if (!branch_id) errors.push("Choose a branch for rows without one");
    const joined_on = readDate(d.joined);
    if (d.joined && !joined_on) errors.push(`"${d.joined}" is not a date`);
    const birth_date = d.born ? readDate(d.born) : null;
    if (d.born && !birth_date) errors.push(`"${d.born}" is not a birthday`);
    const basicText = d.basic.replace(/[,\s]|MMK|Ks/gi, "");
    const basic_amount = basicText === "" ? null : Number(basicText);
    if (basicText !== "" && (!Number.isFinite(basic_amount) || basic_amount! < 0)) errors.push(`"${d.basic}" is not an amount`);
    if (basic_amount == null) warnings.push("No basic salary: add it on their page");
    const shift = d.shift ? refs.shifts.find((s) => s.code.toLowerCase() === d.shift.toLowerCase() || s.name.toLowerCase() === d.shift.toLowerCase()) : null;
    if (d.shift && !shift) warnings.push(`No shift "${d.shift}": the default shift`);
    const pay_method = /bank/i.test(d.paid_by) || (!d.paid_by && !!d.bank_account_no) ? "BANK" : "CASH";
    const clock = /any/i.test(d.clock_in) ? "ANYWHERE" : /none|no|not/i.test(d.clock_in) ? "NONE" : "SITE";
    const ssb_enrolled = !no(d.ssb);
    if (d.manager && !names.has(d.manager.toLowerCase()) && !refs.existing.some((e) => e.full_name.toLowerCase() === d.manager.toLowerCase() || e.code.toUpperCase() === d.manager.toUpperCase())
        && !sheetCodes.includes(d.manager.toUpperCase())) warnings.push(`No one called "${d.manager}" to report to`);
    return { ...d, code, branch_id, shift_id: shift?.id ?? null, joined_on, birth_date, basic_amount, pay_method, clock, ssb_enrolled, errors, warnings };
  });
}
