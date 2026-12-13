// Code 128 self-check: the pattern table and a known check digit. No DB.
import assert from "node:assert/strict";
import { code128, CODE128_PATTERNS as P, scans } from "../lib/barcode.ts";

assert.equal(P.length, 107);
P.slice(0, 106).forEach((p, i) => assert.equal([...p].reduce((s, d) => s + Number(d), 0), 11, `pattern ${i}`));
assert.equal([...P[106]].reduce((s, d) => s + Number(d), 0), 13);
assert.equal(new Set(P).size, 107, "patterns are distinct");
// "PJJ123C": 104 + 48·1 + 42·2 + 42·3 + 17·4 + 18·5 + 19·6 + 35·7 = 879, 879 % 103 = 55.
const w = code128("PJJ123C");
assert.equal(w.length, 9 * 6 + 7);
assert.equal(w.slice(-13, -7).join(""), P[55]);
assert.equal(w.slice(0, 6).join(""), P[104]);
assert.throws(() => code128("ဖုန်း"));
assert.ok(scans({ barcode: "1", barcodes: ["2"] }, "2"));
assert.ok(!scans({ barcode: null, barcodes: null }, ""));
console.log("code128 ok");
