"use server";
import { requirePermission } from "./auth";
import { str } from "./input";
import { xlsxToRows } from "./read-spreadsheet";
import { parseCsv } from "./import-items";
import { checkRowCount } from "./upload-limits";
import { applyMatch, matchColumns } from "./ai-columns";

/** sources: for each of our columns, the sheet heading it came from (null when the sheet has none); unused: the sheet's other headings. */
type Result = { text?: string; sources?: (string | null)[]; unused?: string[]; error?: string };

/**
 * A sheet (an uploaded .xlsx/.csv, or rows pasted with their headings) turned
 * into the opening screen's paste text, columns in the order the screen asks
 * for. Nothing is saved: the screen's own paste checks read the result.
 */
export async function matchPasteColumns(fd: FormData): Promise<Result> {
  await requirePermission("accounting.post");
  try {
    const targets = JSON.parse(str(fd, "columns") || "[]");
    if (!Array.isArray(targets) || !targets.length || targets.length > 12 || !targets.every((t) => typeof t === "string" && t.length < 80)) {
      return { error: "The screen sent no column list." };
    }
    const file = fd.get("file");
    let rows: string[][];
    if (file instanceof File && file.size > 0) {
      const buf = Buffer.from(await file.arrayBuffer());
      rows = /\.xlsx$/i.test(file.name) ? await xlsxToRows(buf.toString("base64"))
        : /\.csv$/i.test(file.name) ? parseCsv(buf.toString("utf8").replace(/^﻿/, ""))
        : (() => { throw new Error("Upload a .xlsx or .csv file."); })();
    } else {
      rows = str(fd, "text").split(/\r?\n/).filter((l) => l.trim())
        .map((l) => (l.includes("\t") ? l.split("\t") : l.split(",")).map((c) => c.trim()));
    }
    rows = rows.filter((r) => r.some((c) => String(c ?? "").trim()));
    if (!rows.length) return { error: "The sheet is empty." };
    checkRowCount(rows);

    const m = await matchColumns(targets, rows);
    const head = m.headerRow ? rows[0] : [];
    const letter = (i: number) => String.fromCharCode(65 + (i % 26));
    const used = new Set(m.pick.filter((i): i is number => i !== null));
    const width = Math.max(...rows.slice(0, 6).map((r) => r.length));
    const ignored = Array.from({ length: width }, (_, i) => i).filter((i) => !used.has(i))
      .map((i) => head[i]?.trim() || `column ${letter(i)}`);
    const sources = m.pick.map((i) => (i === null ? null : head[i]?.trim() || `column ${letter(i)}`));
    return { text: applyMatch(rows, m), sources, unused: ignored };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
