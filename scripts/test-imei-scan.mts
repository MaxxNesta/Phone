// What the camera scanner keeps from a barcode (components/camera-scan.tsx imeiIn). No database.
//   npx tsx scripts/test-imei-scan.mts
import { imeiIn, imeisInText } from "../components/camera-scan.tsx";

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
// Printed text, as Tesseract reads a phone's About screen or a label (imeisInText).
const text = (name: string, got: string[], want: string[]) => check(name, got.join(","), want.join(","));
text("an iPhone About screen, grouped", imeisInText("IMEI 35 693803 564380 9"), ["356938035643809"]);
text("IMEI2's own 2 is stepped over", imeisInText("IMEI2 35 693803 564380 9"), ["356938035643809"]);
text("both IMEIs from one screen", imeisInText("IMEI 35 693803 564380 9\nIMEI2 49 015420 323751 8"), ["356938035643809", "490154203237518"]);
text("unspaced, as *#06# shows it", imeisInText("356938035643809/01"), ["356938035643809"]);
text("a misread digit fails the check", imeisInText("IMEI 35 693803 564380 8"), []);
text("an EID is not an IMEI", imeisInText("EID 89049032004008882600012345678901"), []);
text("wide gaps from a scan", imeisInText("IMEI   35  693803   564380  9"), ["356938035643809"]);
text("Tesseract output from WebKit, groups run together", imeisInText("IMEI\n\n35693803 564380 9\n\nIMEI2\n\n49 015420 323751 8"), ["356938035643809", "490154203237518"]);
console.log(failed ? `\n${failed} FAILED` : "\nAll passed.");
process.exit(failed ? 1 : 0);
