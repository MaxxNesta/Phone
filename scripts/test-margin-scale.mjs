/** The margin chart's scale. Needs no database: npx tsx scripts/test-margin-scale.mjs */
const { marginTop } = await import("../lib/margin-scale.ts");
let failures = 0;
const check = (what, ok, got) => { if (!ok) failures++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `  (got ${got})`}`); };

check("phones keep the 8% scale", marginTop([1, 2, 2.5, 3, 6]) === 8, marginTop([1, 2, 2.5, 3, 6]));
check("a few covers at 40% do not squash the phones", marginTop([1, 2, 2.5, 3, 40]) === 8, marginTop([1, 2, 2.5, 3, 40]));
check("a wholesaler's margins all fit", marginTop([24, 31, 45, 52]) === 60, marginTop([24, 31, 45, 52]));
check("all at a loss still has a scale", marginTop([-5, -2, -1]) === 8, marginTop([-5, -2, -1]));
check("nothing to draw still has a scale", marginTop([]) === 8, marginTop([]));

console.log(failures ? `\n${failures} FAILED` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
