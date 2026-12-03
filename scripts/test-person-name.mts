// The name rule account creation uses (lib/input.ts personName). No database.
//   npx tsx scripts/test-person-name.mts
import { personName } from "../lib/input.ts";

let failed = 0;
const ok = (v: unknown, want: string) => {
  const r = personName(v);
  const pass = "name" in r && r.name === want;
  if (!pass) failed++;
  console.log(`  ${pass ? "PASS" : "FAIL"}  ${JSON.stringify(v)} → ${JSON.stringify(r)}`);
};
const no = (v: unknown) => {
  const r = personName(v);
  const pass = "error" in r;
  if (!pass) failed++;
  console.log(`  ${pass ? "PASS" : "FAIL"}  ${JSON.stringify(v)} refused${pass ? `: ${(r as { error: string }).error}` : ""}`);
};

for (const v of [null, undefined, "", "   ", "null", "NULL", " undefined ", "None", "n/a", "-", "...",
  "​​", "​ ﻿", "12345", "!!!", "a".repeat(81)]) no(v);
ok("  Aung   Aung ", "Aung Aung");
ok("Su​Su", "SuSu");
ok("မောင်မောင်", "မောင်မောင်");
ok("Ko Kyaw (MWD)", "Ko Kyaw (MWD)");
ok("Nullah Khan", "Nullah Khan");
console.log(failed ? `\n  ${failed} failed` : "\n  names are names");
process.exit(failed ? 1 : 0);
