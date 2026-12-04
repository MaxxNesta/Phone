// What the camera scanner keeps from a barcode (components/camera-scan.tsx imeiIn). No database.
//   npx tsx scripts/test-imei-scan.mts
import { imeiIn } from "../components/camera-scan.tsx";

let failed = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const pass = got === want;
  if (!pass) failed++;
  console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${pass ? "" : `  (got ${got}, want ${want})`}`);
};
check("a plain IMEI barcode", imeiIn("356938035643809"), "356938035643809");
check("an IMEI with a label in the code", imeiIn("IMEI 356938035643809"), "356938035643809");
check("a wrong check digit is skipped", imeiIn("356938035643808"), null);
check("an IMEISV gives its IMEI", imeiIn("3569380356438012"), "356938035643809");
check("an Apple serial number is skipped", imeiIn("F2LXK0QJN735"), null);
check("an EID (32 digits) is skipped", imeiIn("89049032004008882600012345678901"), null);
check("a UPC/EAN is skipped", imeiIn("194253401234"), null);
console.log(failed ? `\n${failed} FAILED` : "\nAll passed.");
process.exit(failed ? 1 : 0);
