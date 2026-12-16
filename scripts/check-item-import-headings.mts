// Which product-import headings go to the column matcher, and the check on
// what comes back.  npx tsx scripts/check-item-import-headings.mts
import assert from "node:assert/strict";
import { openHeadings, withHeadings } from "../lib/import-items.ts";

// The template's own headings: nothing open, no call.
assert.equal(openHeadings(["No", "Barcode", "Stock ID", "Stock Name", "Category", "Sub Category", "Brand", "Unit", "Selling price", "Model", "Model Code"]), null);
// Aliases count as present; a variant column (Storage) is never offered.
const o = openHeadings(["Item Code", "ပစ္စည်းအမည်", "Group", "UOM", "Storage", "ရောင်းဈေး"], [{ name: "Storage", code: "STO" }])!;
assert.deepEqual(o.spare, [1, 5]);
assert.ok(o.wanted.includes("Stock Name") && o.wanted.includes("Selling price"));
assert.ok(!o.wanted.includes("Stock ID") && !o.wanted.includes("Category") && !o.wanted.includes("Unit"));

const rows = [["Code", "အမည်", "Unit"], ["A1", "Case", "PCS"]];
assert.deepEqual(withHeadings(rows, ["Code", "Stock Name", "Unit"])[0], ["Code", "Stock Name", "Unit"]);
assert.throws(() => withHeadings(rows, ["Code", "Made up", "Unit"]));          // not ours, not the sheet's
assert.throws(() => withHeadings(rows, ["Stock Name", "Stock Name", "Unit"])); // one of ours twice
assert.throws(() => withHeadings(rows, ["Code", "Stock Name"]));               // a column short
console.log("item import headings: ok");
