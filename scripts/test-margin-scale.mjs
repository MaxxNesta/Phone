/** The margin chart's scale and its margin on delivered goods. Needs no database: npx tsx scripts/test-margin-scale.mjs */
const { marginTop, deliveredMargin } = await import("../lib/margin-scale.ts");
let failures = 0;
const check = (what, ok, got) => { if (!ok) failures++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `  (got ${got})`}`); };

check("phones keep the 8% scale", marginTop([1, 2, 2.5, 3, 6]) === 8, marginTop([1, 2, 2.5, 3, 6]));
check("a few covers at 40% do not squash the phones", marginTop([1, 2, 2.5, 3, 40]) === 8, marginTop([1, 2, 2.5, 3, 40]));
check("a wholesaler's margins all fit", marginTop([24, 31, 45, 52]) === 60, marginTop([24, 31, 45, 52]));
check("all at a loss still has a scale", marginTop([-5, -2, -1]) === 8, marginTop([-5, -2, -1]));
check("nothing to draw still has a scale", marginTop([]) === 8, marginTop([]));

const m = (revenue, cost, unmatched) => deliveredMargin({ revenue, cost, unmatched, marginPct: ((revenue - cost) / revenue) * 100 });
check("all delivered: the ordinary margin", m(100, 70, 0) === 30, m(100, 70, 0));
check("half delivered: judged on the half", m(200, 70, 100) === 30, m(200, 70, 100));
check("nothing delivered: no margin yet, not 100%", m(100, 0, 100) === null, m(100, 0, 100));

console.log(failures ? `\n${failures} FAILED` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
