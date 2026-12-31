// Sign-in fails closed once the developer switch is on (lib/features.ts).
//   npx tsx --env-file=.env scripts/test-sign-in-rule.mjs
import assert from "node:assert/strict";
const { signInRule } = await import("../lib/auth-core.ts");

// Switch off (testing period): off, unless a test asks for it on.
assert.equal(signInRule(false, {}), false);
assert.equal(signInRule(false, { AUTH_REQUIRED: "true" }), true);
// Switch on: on whatever is missing or mistyped.
assert.equal(signInRule(true, {}), true);
assert.equal(signInRule(true, { AUTH_REQUIRED: "false" }), true);
assert.equal(signInRule(true, { AUTH_REQUIRED: "" }), true);
assert.equal(signInRule(true, { AUTH_DISABLED: "1" }), true);
assert.equal(signInRule(true, { AUTH_DISABLED: "TRUE" }), true);
// Production can never switch it off.
assert.equal(signInRule(true, { AUTH_DISABLED: "true", VERCEL_ENV: "production" }), true);
// Outside production, only on purpose.
assert.equal(signInRule(true, { AUTH_DISABLED: "true", VERCEL_ENV: "preview" }), false);
assert.equal(signInRule(true, { AUTH_DISABLED: "true" }), false);
// A sign-in name: a plain name or an email, always in small letters.
const { signInName } = await import("../lib/input.ts");
for (const [typed, kept] of [["Cashier1", "cashier1"], ["  KO.AUNG  ", "ko.aung"], ["Aye@Shop.com", "aye@shop.com"], ["pos-2_nantaw", "pos-2_nantaw"]])
  assert.deepEqual(signInName(typed), { login: kept });
for (const bad of ["", "ab", "cashier 1", "aye @shop.com", "@", "user:1", "ကောင်တာ", "a".repeat(41)]) assert.ok("error" in signInName(bad), bad);
console.log("PASS sign-in rule: 22 checks");
