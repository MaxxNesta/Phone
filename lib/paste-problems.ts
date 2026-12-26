/**
 * What went wrong with pasted rows, said once per kind with what to do about
 * it (owner 2026-12-26: a popup with possible solutions, not a red list).
 */
export type Grow = "given" | "blank";
export type PasteProblem = { what: string; fix?: string; link?: { href: string; label: string };
  /** The products or rows it is about, each once. */
  rows: string[]; count: number;
  /** One press puts them on the list, raising the quantity: numbers the sheet gives, or phones whose number is still to be typed. */
  grow?: Grow };

/** The first that matches the row's message; a message none matches is shown in its own words. */
const KNOWN: [RegExp, Omit<PasteProblem, "rows" | "count">][] = [
  [/not in Products yet/i, { what: "Not in Products yet", fix: "Import these products first, then add the rows again. If a product is there under another code, correct the code in the box.", link: { href: "/items/import", label: "Import products" } }],
  [/below zero/i, { what: "Your Excel has less than zero", fix: "Count them in the shop. If there are some, add the product under Rows with the real quantity. If there are none, leave it out." }],
  [/no IMEI or serial number on this row/i, { what: "No IMEI or serial number in your Excel", grow: "blank", fix: "If the shop has them, add them and type the numbers here. If not, take the rows out of the Excel." }],
  [/no empty place left/i, { what: "More numbers than the quantity", grow: "given", fix: "If the shop has them, add them here: the quantity goes up with them. If not, take them out of the Excel." }],
  [/not on the stock list yet/i, { what: "Not on the stock list yet", fix: "Upload the whole Excel, or add the stock sheet before the IMEI list." }],
  [/serial number, not an IMEI/i, { what: "Has a serial number, but is tracked by IMEI", fix: "Add the rows again and choose Serial number when asked." }],
  [/not tracked by IMEI/i, { what: "Counted by quantity, so it takes no numbers", fix: "Leave the numbers out, or open the product and choose IMEI or Serial number.", link: { href: "/products", label: "Products" } }],
  [/already on the list under/i, { what: "The same number is under two products", fix: "Check the number on the box and keep it under the right product only." }],
  [/heading row is missing/i, { what: "The heading row is missing", fix: "Upload the Excel file, or copy the sheet again starting from its heading row (No, Code, Description …)." }],
  [/columns are in another order/i, { what: "The columns are in another order", fix: "Press Match columns, or upload the Excel file." }],
  [/quantity .* but \d+ IMEI/i, { what: "The quantity and the numbers do not agree", fix: "Correct the quantity, or add the missing numbers." }],
  [/is tracked by IMEI: give/i, { what: "No quantity and no numbers", fix: "Give the quantity, or list the IMEIs under the row." }],
  [/IMEIs? .*item row above/i, { what: "Numbers without a product above them", fix: "Put the product's row above its numbers." }],
  [/is the name of \d+/i, { what: "Several have this name", fix: "Use the code instead of the name." }],
  [/^no customer or supplier/i, { what: "No customer or supplier by this name", fix: "Check the spelling, or add them first, then add the rows again.", link: { href: "/partners", label: "Partners" } }],
  [/^no account/i, { what: "No account you can open here", fix: "Check the account code against the chart of accounts.", link: { href: "/settings/accounts", label: "Chart of accounts" } }],
  [/debit or a credit, not both/i, { what: "Needs a debit or a credit", fix: "Fill one of the two columns, not both." }],
  [/is not a date/i, { what: "A date could not be read", fix: "Write it as day/month/year, like 30/11/2026." }],
  [/is not a number/i, { what: "A quantity or amount could not be read", fix: "Correct the cell so it holds only a number." }],
];

export function pasteProblems(errors: { line: number; text: string }[]): PasteProblem[] {
  const by = new Map<string, PasteProblem>();
  for (const { line, text } of errors) {
    const code = /^([^:\s“”]{1,40}):\s/.exec(text)?.[1] ?? /^“([^”]{1,60})”/.exec(text)?.[1] ?? /^(?:no [^“]{1,40})?“([^”]{1,60})”/.exec(text)?.[1]
      ?? /^(\S{1,40}) is (?:not )?(?:tracked|already)/.exec(text)?.[1];
    const known = KNOWN.find(([re]) => re.test(text))?.[1];
    // An unknown message keeps its words, without the code it starts with, so the same one groups.
    const said = known ?? { what: text.replace(/^[^:\s“”]{1,40}:\s*/, "") };
    const p = by.get(said.what) ?? { ...said, rows: [], count: 0 };
    p.count++;
    const label = code ?? `Row ${line}`;
    if (!p.rows.includes(label)) p.rows.push(label);
    by.set(said.what, p);
  }
  return [...by.values()].sort((a, b) => b.count - a.count);
}
