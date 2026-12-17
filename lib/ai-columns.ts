/**
 * Which column of someone's sheet is which of ours (2026-12-16, owner: "file
 * uploads reasonably correct, not user-adjusted columns").
 *
 * The model sees only the heading row and five sample rows, with every run of
 * five or more digits turned to zeros (phones, NRC and IMEI numbers keep their
 * shape, not their value). It answers with column numbers; it never reads or
 * writes the figures. Our own code moves the cells into our order, and the
 * screen's usual paste checks then read every row, so a wrong guess shows as
 * rows that do not add, never as a wrong posting.
 *
 * DeepSeek for now, through the same endpoint as the assistant (lib/assistant.ts).
 * shortcut: no usage log or cap; one small call per upload. Add them if this spreads past the opening screen.
 */

export type ColumnMatch = {
  /** The first row is headings, not data. */
  headerRow: boolean;
  /** For each of our columns, the sheet's column index, or null when it has none. */
  pick: (number | null)[];
};

const BASE = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
const MODEL = process.env.DEEPSEEK_MODEL || "deepseek-flash";
export const MAX_COLUMNS = 40;

/** 09-123456789 → 09-000000000; amounts under five digits stay as they are. */
export const mask = (v: string) => v.replace(/\d{5,}/g, (d) => "0".repeat(d.length)).slice(0, 40);

/** The model's answer, checked: whole numbers inside the sheet, none used twice. Anything else is refused. */
export function readReply(raw: unknown, targets: number, width: number): ColumnMatch {
  const r = raw as { header_row?: unknown; match?: unknown };
  if (!r || !Array.isArray(r.match) || r.match.length !== targets) throw new Error("The column matcher gave an answer that does not fit. Try again.");
  const seen = new Set<number>();
  const pick = r.match.map((v) => {
    if (v === null || v === undefined || v === -1) return null;
    const i = Number(v);
    if (!Number.isInteger(i) || i < 0 || i >= width || seen.has(i)) throw new Error("The column matcher gave an answer that does not fit. Try again.");
    seen.add(i);
    return i;
  });
  return { headerRow: r.header_row === true, pick };
}

/** The sheet's rows in our column order, as the tab-separated text the paste box reads. */
export function applyMatch(rows: string[][], m: ColumnMatch): string {
  const clean = (v = "") => v.replace(/[\t\r\n]+/g, " ").trim();
  return (m.headerRow ? rows.slice(1) : rows)
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => m.pick.map((i) => (i === null ? "" : clean(r[i]))).join("\t"))
    .join("\n");
}

/** Ask the model which sheet column is each of `targets` (our column names, in our order). */
export async function matchColumns(targets: string[], rows: string[][]): Promise<ColumnMatch> {
  const width = Math.max(0, ...rows.slice(0, 6).map((r) => r.length));
  if (!width) throw new Error("The sheet has no columns.");
  // Bounds what one upload sends the model (and costs): an opening sheet has a handful of columns.
  if (width > MAX_COLUMNS) throw new Error(`The sheet has ${width} columns; at most ${MAX_COLUMNS} can be read. Delete the columns you do not need and upload again.`);
  if (!process.env.DEEPSEEK_API_KEY) {
    // No key on this server: read the columns in the order they are, as a paste would.
    return { headerRow: false, pick: targets.map((_, i) => (i < width ? i : null)) };
  }
  const columns = Array.from({ length: width }, (_, i) => ({
    column: i, first_row: mask(rows[0]?.[i] ?? ""), next_rows: rows.slice(1, 6).map((r) => mask(r[i] ?? "")),
  }));
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      // The model reasons before it answers, and the reasoning counts here: 300 cut it off now and then.
      model: MODEL, temperature: 0, max_tokens: 2000, response_format: { type: "json_object" },
      messages: [
        { role: "system", content:
          "You match spreadsheet columns to the fields a shop's accounting system expects. Headings may be in English, " +
          "Myanmar or abbreviations, or missing. Digits in samples are masked to 0. Reply with JSON only: " +
          '{"header_row": true|false, "match": [one entry per field, in order: the column number, or null if no column fits]}. ' +
          "header_row is true when the first row holds headings rather than data. Never use one column for two fields. " +
          "A field that says negative for something means one signed amount column; do not pick a separate debit or credit column for it unless that is the only amount." },
        { role: "user", content: JSON.stringify({ fields: targets, columns }) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`The column matcher is not answering (${res.status}). Put the columns in the order shown and paste instead.`);
  const body = await res.json();
  let parsed: unknown;
  try { parsed = JSON.parse(body?.choices?.[0]?.message?.content ?? ""); } catch { parsed = null; }
  return readReply(parsed, targets.length, width);
}

/**
 * Category, sub category and brand for product names a sheet left them blank
 * on (2026-12-17, owner: "make it smooth with AI"). The model picks from this
 * shop's own lists where one fits; a new name it offers lands in the
 * preview's "not registered yet" list like any other, and every guess shows
 * marked for a person to change before anything is imported.
 * Capped by its caller (guessItemFieldsForImport: 60 a minute per person, 600 a day per company).
 */
export async function guessItemFields(
  items: { name: string; known: Record<string, string> }[],
  lists: { categories: { name: string; subs: string[] }[]; brands: string[] },
): Promise<string[][]> {
  if (!process.env.DEEPSEEK_API_KEY) throw new Error("No AI key is set on this server.");
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model: MODEL, temperature: 0, max_tokens: 8000, response_format: { type: "json_object" },
      messages: [
        { role: "system", content:
          "You file products for a retail shop in Myanmar (phones, electronics, accessories). Names may mix English and Myanmar. " +
          "For each product give its category, sub category and brand. Use the shop's own categories, the sub categories listed " +
          "under that category, and its brands, spelled exactly as listed, whenever one fits. Only when no category fits, give a short " +
          "new name in English; leave sub category empty when none fits. The brand is the maker the name shows or plainly implies " +
          "(Anker, Samsung, Apple for an iPhone…): the shop's spelling if listed, else as the maker writes it. Leave brand empty " +
          "only when no maker can be told from the name. " +
          "Where `known` gives a value, keep it exactly and fit the others to it. " +
          'Reply with JSON only: {"rows": [[i, category, sub category, brand], ...]}, one entry per product, i being the product\'s own i.' },
        { role: "user", content: JSON.stringify({ ...lists, products: items.map((it, i) => ({ i, ...it })) }) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`The AI is not answering (${res.status}).`);
  const body = await res.json();
  let parsed: { rows?: unknown } | null;
  try { parsed = JSON.parse(body?.choices?.[0]?.message?.content ?? ""); } catch { parsed = null; }
  const rows = parsed?.rows;
  if (!Array.isArray(rows) || !rows.length) throw new Error("The AI gave an answer that does not fit. Try again.");
  // Matched by the number each product was sent with: a row the model drops or adds costs that one guess, not the batch.
  const out = items.map(() => ["", "", ""]);
  for (const r of rows) {
    if (!Array.isArray(r) || !Number.isInteger(r[0]) || !out[r[0]]) continue;
    out[r[0]] = [1, 2, 3].map((k) => (typeof r[k] === "string" ? r[k].trim().slice(0, 80) : ""));
  }
  return out;
}
