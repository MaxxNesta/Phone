// Reading Excel pastes on the opening screen.  npx tsx scripts/check-opening-paste.mts
import assert from "node:assert/strict";
import { imeiProduct, NEED_HEADINGS, noHeadingRow, newStockRows, openingTabs, placesToPutBack, stockSheetAsIs, parsePartnerPaste, parseStockPaste, parseAccountPaste, signedAmount, type PastedImei } from "../lib/opening-paste.ts";

const custs = [{ id: "c1", code: "C0001", name: "Aung Mobile" }, { id: "c2", code: "C0002", name: "Ko Ko" }];
const br = [{ id: "b1", code: "MAIN", name: "Main" }];

assert.deepEqual(signedAmount("(50,000)"), { amount: 50000, negative: true });
assert.deepEqual(signedAmount("-1,200"), { amount: 1200, negative: true });
assert.equal(signedAmount("abc"), null);

const p = parsePartnerPaste([
  "Customer\tInvoice\tDate\tDue\tAmount",          // header, skipped
  "C0001\tINV-1\t14/8/2026\t\t1,250,000",
  "ko ko\t\t\t\t-50,000",                          // by name, a deposit
  "Nobody\tX\t1/1/2026\t\t10",
  "C0002\tINV-2\t31/2/2026\t\t10",
].join("\n"), custs, br, "b1");
assert.equal(p.rows.length, 2);
assert.deepEqual(p.rows[0], { partnerId: "c1", reference: "INV-1", invoiceDate: "2026-08-14", dueDate: "",
  amount: "1250000", advance: false, locationId: "b1" });
assert.equal(p.rows[1].partnerId, "c2"); assert.equal(p.rows[1].advance, true);
assert.deepEqual(p.errors.map((e) => e.line), [4, 5]);

const items = [{ id: "i1", code: "IPC150", name: "iPhone", tracks_serial: true }, { id: "i2", code: "AP01", name: "Case" }];
const s = parseStockPaste([
  "Code\tQty\tCost\tIMEI",
  "IPC150\t1\t1,450,000\t356789012345678",
  "IPC150\t\t1,500,000\t356789012345686\t356789012345694",
  "AP01\t20\t3,000",
  "IPC150\t1\t1,000",                               // phone with no IMEI yet: one empty place (2026-12-19)
].join("\n"), items, br, "b1");
assert.equal(s.rows.length, 2);
assert.equal(s.rows[0].qty, "3");
assert.equal(s.rows[0].unitCost, "1450000");
assert.deepEqual(s.rows[0].phones, [
  { serial: "356789012345678", imei2: "", cost: "" },
  { serial: "356789012345686", imei2: "356789012345694", cost: "1500000" },
  { serial: "", imei2: "", cost: "1000" },
]);
assert.deepEqual(s.rows[1], { itemId: "i2", locationId: "b1", qty: "20", unitCost: "3000" });
assert.deepEqual(s.errors.map((e) => e.line), []);


// The old system's layout: an item row with its quantity, its IMEIs on the rows under it (2026-12-16).
const h = parseStockPaste([
  "Code\tQty\tCost\tIMEI",
  "IPC150\t3\t3,428,815",
  "\t\t\t356789012345678, 356789012345686",       // two to a cell, as the old report prints them
  "\t\t\t356789012345694",
  "AP01\t20\t3,000",                                // an accessory between phones
  "IPC150\t2\t1,000",
  "356789012345702",                                  // IMEIs in the first column
  "AP01\t5\t3,000",
  "\t\t\t356789012345710",                         // under an accessory: refused
  "IPC150\t3\t1,000",
  "\t\t\t356789012345728\t356789012345736",       // IMEI and IMEI 2 of one phone: 1, not 2
].join("\n"), items, br, "b1");
assert.equal(h.rows.length, 2);
assert.equal(h.rows[0].qty, "3"); assert.equal(h.rows[0].unitCost, "3428815");
assert.deepEqual(h.rows[0].phones!.map((x) => x.serial), ["356789012345678", "356789012345686", "356789012345694"]);
assert.deepEqual(h.rows[1], { itemId: "i2", locationId: "b1", qty: "20", unitCost: "3000" });
assert.deepEqual(h.errors.map((e) => e.line), [6, 7, 8, 9, 10, 11]);   // 2 said, 1 found; IMEIs under a case; 3 said, 1 phone
assert.match(h.errors[0].text, /quantity 2 but 1 IMEI$/);
assert.match(h.errors[2].text, /not tracked by IMEI/);

// A product on several rows of one sheet (owner 2026-12-23): added together, never dropped.
for (const head of ["Code\tQty\tCost", "Code\tBalance\tPur Price"]) {
  const m = parseStockPaste([head, "AP01\t2\t3,000", "IPC150\t1\t100", "AP01\t3\t3,000", "IPC150\t1\t120", "AP01\t4\t3,500", "IPC150\t1\t100"].join("\n"), items, br, "b1");
  assert.deepEqual(m.errors, []);
  assert.deepEqual(m.rows.map((r) => [r.itemId, r.qty, r.unitCost]), [["i2", "5", "3000"], ["i1", "3", "100"], ["i2", "4", "3500"]]);
  // Phones stay in the sheet's order, each at its own cost, so an IMEI list pasted next meets the right one.
  assert.deepEqual(m.rows[1].phones!.map((x) => x.cost), ["", "120", ""]);
  assert.equal(m.rows.reduce((t, r) => t + (r.phones ? r.phones.reduce((x, ph) => x + Number(ph.cost || r.unitCost), 0) : Number(r.qty) * Number(r.unitCost)), 0), 29320);
  assert.equal((m as { joined?: number }).joined, 3);
}
const two = parseStockPaste("AP01\t2\t3000\t\t\t\tMAIN\nAP01\t2\t3000\t\t\t\tB2", items, [...br, { id: "b2", code: "B2", name: "Two" }], "b1");
assert.equal(two.rows.length, 2);   // another warehouse is another row
// A sheet pasted in parts, one ending between a product's two costs (owner 2026-12-24): the second cost still comes in.
{
  const line = (itemId: string, qty: string, unitCost: string, locationId = "b1") => ({ itemId, qty, unitCost, locationId });
  const phone = (id: string) => id === "i1";
  const part1 = [line("i2", "10", "24800"), line("i1", "1", "100")];
  const part2 = [line("i2", "1", "25000"), line("i3", "2", "25000")];
  const r2 = newStockRows(part1, part2, phone);
  assert.deepEqual([r2.add, r2.atOther, r2.skipped], [part2, [part2[0]], []]);
  // The whole sheet again adds nothing, a cost typed with commas included.
  assert.deepEqual(newStockRows([...part1, line("i2", "1", "25,000"), part2[1]], [...part1, ...part2], phone).add, []);
  assert.equal(newStockRows(part1, [line("i1", "1", "120")], phone).skipped.length, 1);          // a phone keeps one line
  assert.equal(newStockRows([line("i2", "3", "")], [line("i2", "3", "500")], phone).skipped.length, 1);   // picked by hand, cost not typed yet
  assert.equal(newStockRows(part1, [line("i2", "10", "24800", "b2")], phone).atOther.length, 0);  // another warehouse
  assert.equal(newStockRows(part1, [line("", "1", "24800")], phone).add.length, 1);               // still to be chosen
}

// A phone's line that lost its empty places gets them back when the sheet is pasted again (Nantaw's tablets, 2026-12-25).
{
  const p = (serial = "", cost = "") => ({ serial, imei2: "", cost });
  const sheet = { unitCost: "100", phones: [p(), p("", "120"), p("", "120")] };
  assert.deepEqual(placesToPutBack([], "100", sheet).map((x) => x.cost), ["", "120", "120"]);
  assert.deepEqual(placesToPutBack([p("1"), p("2", "120")], "100", sheet), [p("", "120")]);   // the one that is missing, at its cost
  assert.deepEqual(placesToPutBack([p("1"), p("2"), p("3")], "100", sheet), []);               // as many as the sheet: nothing
  assert.deepEqual(placesToPutBack([p("1"), p("2"), p("3"), p("4")], "100", sheet), []);
  assert.deepEqual(placesToPutBack([p("1")], "100", { unitCost: "100" }), []);                  // not a phone
  assert.deepEqual([stockSheetAsIs("Code\tBalance\tPur. Price"), stockSheetAsIs("Code\tIMEI (1)"), stockSheetAsIs("a\tb")], ["stock", "imeis", null]);
  // A workbook's tabs: the fullest stock list, the one with prices when they are alike, and the IMEI list.
  const tab = (name: string, head: string, n: number) => ({ name, text: [head, ...Array.from({ length: n }, (_, i) => `A${i}\t1\t2\t3`)].join("\n") });
  const book = [tab("Original", "Code\tBalance\tPur. Price", 100), tab("Check", "Code\tBalance\tPur. Price\tSelling Price", 98),
    tab("Part", "Code\tBalance\tPur. Price\tSelling Price", 20), tab("IMEI", "Code\tIMEI (1)\tIMEI (2)", 5)];
  const names = (t: ReturnType<typeof openingTabs<(typeof book)[number]>>) => [t.stock?.name, t.imeis?.name];
  assert.deepEqual(names(openingTabs(book)), ["Check", "IMEI"]);
  assert.deepEqual(names(openingTabs([book[0], book[2]])), ["Original", undefined]);
  assert.deepEqual(names(openingTabs([])), [undefined, undefined]);
}

const a = parseAccountPaste("Account\tDr\tCr\n1110\t2,000,000\t\n3110\t\t5,000\n1110\t1\t1",
  [{ id: "a1", code: "1110", name: "Cash" }, { id: "a2", code: "3110", name: "Capital" }], br, "b1");
assert.equal(a.rows.length, 2); assert.equal(a.rows[1].credit, "5000");
assert.deepEqual(a.errors.map((e) => e.line), [4]);
// An account another step owns says which step, not just "no account".
const fa = parseAccountPaste("Account\tDr\tCr\n1510\t600,000\t\n9999\t1\t", [{ id: "a1", code: "1110", name: "Cash" }], br, "b1",
  new Map([["1510", "a fixed asset account. Its balance comes from the asset register, in the Fixed assets step"]]));
assert.match(fa.errors[0].text, /^1510: a fixed asset account/); assert.match(fa.errors[1].text, /no account “9999”/);
// A name two records share is never guessed: the row comes back with choices.
const twins = [...custs, { id: "c3", code: "C0003", name: "Ko Ko" }];
const t = parsePartnerPaste("ko ko\tINV-9\t\t\t5,000\nC0003\tINV-10\t\t\t1", twins, br, "b1");
assert.equal(t.rows[0].partnerId, ""); assert.deepEqual(t.rows[0].choices, ["c2", "c3"]);
assert.equal(t.rows[1].partnerId, "c3"); assert.equal(t.rows[1].choices, undefined);   // the code still finds one
const twoBr = [{ id: "b1", code: "MAIN", name: "Downtown" }, { id: "b2", code: "B2", name: "Downtown" }];
const tb = parsePartnerPaste("C0001\t\t\t\t10\tdowntown", custs, twoBr, "b1");
assert.match(tb.errors[0].text, /use the code \(MAIN, B2\)/);
const twinItems = [...items, { id: "i3", code: "AP02", name: "Case" }, { id: "i4", code: "IPC151", name: "iPhone", tracks_serial: true }];
const ts = parseStockPaste("Case\t5\t100\niPhone\t\t9\t356789012345678\niPhone\t\t9\t356789012345686", twinItems, br, "b1");
assert.deepEqual(ts.rows[0], { itemId: "", locationId: "b1", qty: "5", unitCost: "100", choices: ["i2", "i3"] });
assert.equal(ts.rows[1].itemId, ""); assert.equal(ts.rows[1].qty, "2"); assert.deepEqual(ts.rows[1].choices, ["i1", "i4"]);

// Serial numbers (an iPad, a watch) listed under their item row, one per row or several to a cell.
const serialItems = [{ id: "s1", code: "IPAD1", name: "iPad", tracks_serial: true }];
const sr = parseStockPaste("IPAD1\t3\t1,000\n\t\t\tH6WQ2LL0X1\n\t\t\tJ7KP3MM1Y2, K8LQ4NN2Z3", serialItems, br, "b1");
assert.deepEqual(sr.errors, []);
assert.deepEqual(sr.rows[0].phones!.map((p) => p.serial), ["H6WQ2LL0X1", "J7KP3MM1Y2", "K8LQ4NN2Z3"]);

// A name finds its product by shape, spelling aside (2026-12-16): model + the shop's options.
const vAttrs = [{ id: "sto", identities: null }, { id: "col", identities: null }, { id: "mem", identities: null }];
const vOpts = [
  { id: "128", attribute_id: "sto", name: "128 GB" }, { id: "256", attribute_id: "sto", name: "256 GB" },
  { id: "blu", attribute_id: "col", name: "Blue" }, { id: "dbl", attribute_id: "col", name: "Deep Blue" },
  { id: "m128", attribute_id: "mem", name: "128 GB" },
];
const cat = [
  { id: "v1", code: "IPC101", name: "iPhone 17 Pro Max 128 GB / Blue", tracks_serial: true },
  { id: "v2", code: "IPC102", name: "iPhone 17 Pro Max 256 GB / Deep Blue", tracks_serial: true },
  { id: "v3", code: "IPC103", name: "IPhone 17 Pro Max (256GB) CH/A - blue", tracks_serial: true },
  { id: "a1", code: "ADP01", name: "Iphone 20W Adaptor" },
];
const sh = parseStockPaste([
  "Item\tQty\tCost\tIMEI",
  "iphone 17 promax blue 128 gb\t1\t5,200,000\t356789012345678",     // the variant, by shape
  "IPHONE 17 PRO MAX DEEP BLUE 256GB\t1\t5,900,000\t356789012345686", // Deep Blue, not Blue
  "iphone20w adaptor\t4\t30,000",                                      // a plain one, spacing aside
  "iphone 17 promax 256gb blue\t1\t1\t356789012345694",                // the region is missing: not guessed
  "iphone 17 pro max ch/a blue 256gb\t1\t1\t356789012345710",          // with it: found
  "iphone 17 promax 512 gb blue\t1\t1\t356789012345702",               // no such product
].join("\n"), cat, br, "b1", { attributes: vAttrs, options: vOpts });
assert.deepEqual(sh.rows.map((r) => r.itemId), ["v1", "v2", "a1", "v3"]);
assert.deepEqual(sh.errors.map((e) => e.line), [5, 7]);
assert.match(sh.errors[0].text, /not in Products yet/);
// The old system's Stock Status report pasted as it is (merged cells leave empty tabs).
{
  const its = [{ id: "a", code: "A0001", name: "GM05" }, { id: "p", code: "HO004", name: "X5c+(4+128)", tracks_serial: true }];
  const T = (...c: string[]) => c.join("\t");
  const rep = parseStockPaste([
    T("အာသာဝတီမိုဘိုင်း"), T("Stock Status Report"), T("", "At", "", "30/11/2026"),
    T("Class : Accessories"), T("Category : ကြိုးနားကြပ်"),
    T("Code", "", "", "", "Description", "", "Max", "Min", "Balance", "", "Pur. Price", "", "Amount"),
    T("A0001", "", "", "", "GM05", "", "100", "10", "270", "", "12500", "", "3375000"),
    T("A0099", "", "", "", "Gone", "", "", "", "0", "", "100", "", "0"),
    T("ကြိုးနားကြပ် Total", "", "", "", "", "", "", "", "270", "", "", "", "3375000"),
    T("Class : Phone"), T("Category : Honor"),
    T("Code", "", "", "", "Description", "", "Max", "Min", "Balance", "", "Pur. Price", "", "Amount"),
    T("HO004", "", "", "", "X5c+(4+128)", "", "", "", "8", "", "556,900", "", "4455200"),
    T("ZZ999", "", "", "", "Unknown", "", "", "", "2", "", "10", "", "20"),
    T("Grand Total", "", "", "", "", "", "", "", "48,452", "", "", "", "1682770978"),
  ].join("\n"), its, br, "b1");
  assert.deepEqual(rep.rows.map((r) => [r.itemId, r.qty, r.unitCost, r.phones?.length ?? 0]), [["a", "270", "12500", 0], ["p", "8", "556900", 8]]);
  assert.deepEqual(rep.errors.map((e) => e.line), [14]);
  assert.match(rep.errors[0].text, /not in Products yet/);
}
// Their opening stock sheet (2026-12-19): title lines, Sr. first, Class/Category as columns, Selling Price and GP% after.
{
  const its = [{ id: "c1", code: "CB1001", name: "TURO3(Mi)" }, { id: "c2", code: "CB1002", name: "N13PRO 4G(Mi)" }];
  const T = (...c: string[]) => c.join("\t");
  const sheet = parseStockPaste([
    T("", "", "", "အာသာဝတီ မိုဘိုင်း"), T("", "", "", "01.12.2026 Opening Stock"),
    T("Sr.", "Code", "Description", "Calss", "Category", "Balance", "Pur. Price", "Amount", "Selling Price", "GP %"),
    T("1688", "CB1001", "TURO3(Mi)", "COVER(MI)", "COVER(mi)10000", "21", "3,000", "63,000", "10,000", "70%"),
    T("1689", "CB1002", "N13PRO 4G(Mi)", "COVER(MI)", "COVER(mi)10000", "16", "3,000", "48,000", "10,000", "70%"),
  ].join("\n"), its, br, "b1");
  assert.deepEqual(sheet.rows.map((r) => [r.itemId, r.qty, r.unitCost]), [["c1", "21", "3000"], ["c2", "16", "3000"]]);
  assert.equal(sheet.errors.length, 0);
  assert.deepEqual(sheet.rows.map((r) => r.salePrice), ["10000", "10000"], "Selling Price is read, for the branch's price (2026-12-25)");
  // Pyin Oo Lwin's headings; a blank, zero or unreadable price never holds the stock back; the total beside it is not the price.
  const pol = parseStockPaste([T("No", "Code", "Description", "Balance", "Pur Price", "Pur Total Amount", "Sale Total Amount", "Sale Price"),
    T("1", "CB1001", "TURO3(Mi)", "2", "3000", "6000", "20000", "10,000"), T("2", "CB1001", "TURO3(Mi)", "1", "3000", "3000", "", ""),
    T("3", "CB1002", "N13PRO 4G(Mi)", "1", "3000", "3000", "0", "ask")].join("\n"), its, br, "b1");
  assert.deepEqual([pol.errors.length, pol.rows.map((r) => [r.qty, r.salePrice])], [0, [["3", "10000"], ["1", undefined]]]);
}
// Their IMEI list: one row a handset; fills places, adds no stock; a row with no IMEI is said, not added.
{
  const its = [{ id: "a4", code: "AP004", name: "18 ProMax 1Sim(512)CH/A", tracks_serial: true }, { id: "a5", code: "AP005", name: "18 ProMax 1Sim(512)", tracks_serial: true },
               { id: "h3", code: "HO003", name: "X5c(4+64)", tracks_serial: true }, { id: "c1", code: "CB1001", name: "TURO3(Mi)" }];
  const T = (...c: string[]) => c.join("\t");
  const l = parseStockPaste([
    T("No", "Code", "Description", "Brand", "Colour", "IMEI (1)", "IMEI (2)"),
    T("1", "AP004", "18 ProMax 1Sim(512)CH/A", "Apple", "Black", "353272923018053", ""),
    T("2", "AP005", "18ProMax 1Sim(512)", "Apple", "", "", ""),
    T("12", "HO003", "X5c(4+64)", "Honor", "Green", "864026085627347", "864026085627354"),
    T("13", "ZZ9", "Gone", "X", "", "111111111111111", ""),
    T("14", "CB1001", "TURO3(Mi)", "Mi", "", "222222222222222", ""),
  ].join("\n"), its, br, "b1") as ReturnType<typeof parseStockPaste> & { imeis?: { itemId: string; serial: string; imei2: string }[] };
  assert.equal(l.rows.length, 0, "an IMEI list adds no stock");
  assert.deepEqual(l.imeis!.map((p) => [p.itemId, p.serial, p.imei2]), [["a4", "353272923018053", ""], ["h3", "864026085627347", "864026085627354"]]);
  assert.deepEqual(l.errors.map((e) => e.line), [3, 5, 6]);
  assert.match(l.errors[0].text, /no IMEI or serial number on this row yet/);
}
// Their sheet's Serial Number column: an iPad with no IMEI goes in by its serial; an IMEI still wins.
{
  const its = [{ id: "ip", code: "IPD01", name: "iPad Air", tracks_serial: true }];
  const T = (...c: string[]) => c.join("\t");
  const l = parseStockPaste([
    T("No", "Code", "Description", "Brand ", "Colour", "Serial Number", "IMEI (1)", "IMEI (2)"),
    T("1", "IPD01", "iPad Air", "Apple", "", "DMPXK2ABQ1GC", "", ""),
    T("2", "IPD01", "iPad Air", "Apple", "", "DMPXK2ABQ1GD", "353272923018053", ""),
  ].join("\n"), its, br, "b1") as ReturnType<typeof parseStockPaste> & { imeis?: { serial: string; bySerial?: boolean }[] };
  assert.deepEqual(l.imeis!.map((p) => p.serial), ["DMPXK2ABQ1GC", "353272923018053"]);
  assert.deepEqual(l.imeis!.map((p) => !!p.bySerial), [true, false], "the screen offers serial tracking only for serial-only rows");
  assert.equal(l.errors.length, 0);
}
// A phone with a quantity and no IMEIs yet comes in with that many empty places, not a refusal.
{
  const its = [{ id: "z1", code: "ZH01", name: "X6C", tracks_serial: true }];
  const q = parseStockPaste(["Code\tQty\tCost", "ZH01\t2\t600,000"].join("\n"), its, br, "b1");
  assert.equal(q.errors.length, 0, JSON.stringify(q.errors));
  assert.deepEqual([q.rows[0].qty, q.rows[0].unitCost, q.rows[0].phones?.length], ["2", "600000", 2]);
}
console.log("opening paste: ok");
// The plain sheet's Serial number column (F), warehouse now G: a tablet by serial, on its row or under it.
{
  const its = [{ id: "pd", code: "PO012", name: "Pad C1(6+128)", tracks_serial: true }];
  const whs = [{ id: "w1", code: "MAIN-WH", name: "Main" }, { id: "w2", code: "PYL-WH", name: "Pyin Oo Lwin" }];
  const T = (...c: string[]) => c.join("\t");
  const p = parseStockPaste([
    T("PO012", "1", "400,000", "", "", "79057/66T303472", "PYL-WH"),
    T("PO012", "2", "400,000", "", "", "", "MAIN-WH"),
    T("", "", "", "", "", "79057/66T401718"),
    T("", "", "", "", "", "79057/66T303473"),
  ].join("\n"), its, whs, "w1");
  assert.equal(p.errors.length, 0, JSON.stringify(p.errors));
  assert.deepEqual(p.rows.map((r) => [r.locationId, r.qty, r.phones!.map((x) => x.serial).join(" ")]),
    [["w2", "1", "79057/66T303472"], ["w1", "2", "79057/66T401718 79057/66T303473"]]);
}
console.log("opening paste: serial column ok");

// The code decides, not the name (owner, 2026-12-23): Pyin Oo Lwin's sheet, its own numbers headed Barcode.
{
  const { stockByHeadings } = await import("../lib/opening-paste");
  const its = [{ id: "n1", code: "AT001", name: "ATOM Sim" }, { id: "p1", code: "BILL-009", name: "ATOM Sim", barcode: "U00013" },
    { id: "n4", code: "IT004", name: "A90(4+64)", tracks_serial: true }, { id: "c2", code: "P1ITEL-009", name: "City200(4+128)", barcode: "IT005", barcodes: ["IT004"], tracks_serial: true }];
  const sheet = [["P1 Opening Stock( 1/12/26 )"], ["", "စဉ်", "Barcode", "အမည်", "IMEI 1", "IMEI 2", "အမျိုးအစား", "အရေ အတွက်", "ဝယ်စျေး", "ရောင်းစျေး"],
    ["1", "1", "U00013", "ATOM Sim", "", "", "Bill+Sim Card", "11", "3500", "5000"],
    ["2", "2", "IT004", "City200(4+128)", "353148232616102", "353148237625421", "Itel", "1", "570000", "659900"],
    ["3", "3", "IT005", "City200(4+128)", "351315254648089", "", "Itel", "1", "570000", "659900"],
    ["4", "4", "U99999", "ATOM Sim", "", "", "Bill+Sim Card", "2", "3500", "5000"]];
  const k = stockByHeadings(sheet)!;
  assert.deepEqual(k.sources, ["Barcode", "အရေ အတွက်", "ဝယ်စျေး", "IMEI 1", "IMEI 2", null, null, "အမည်", "ရောင်းစျေး"]);
  assert.deepEqual(k.unused, ["စဉ်", "အမျိုးအစား"]);
  const r = parseStockPaste(k.text, its, br, "b1");
  assert.deepEqual(r.rows.map((x) => [x.itemId, x.qty, x.choices?.length ?? 0]), [["p1", "11", 0], ["c2", "2", 0]], "by barcode; two pieces of one phone on one line");
  assert.deepEqual(r.rows.map((x) => x.salePrice), ["5000", "659900"], "the sheet's selling price comes along (2026-12-25)");
  assert.equal(r.errors.length, 1); assert.match(r.errors[0].text, /U99999.*ATOM Sim.*not in Products yet/, "a code not here is said, never matched by its name");
  // No code anywhere: the name still works, and a shared one is asked.
  assert.equal(parseStockPaste("ATOM Sim\t1\t100", its, br, "b1").rows[0].choices?.length, 2);
  // Another branch's number that is a different product here: asked, not taken.
  assert.equal(parseStockPaste("IT004\t1\t100\t356789012345678\t\t\t\tATOM Sim", its, br, "b1").rows[0].choices?.length, 2);
  assert.equal(parseStockPaste("AT001\t1\t100\t\t\t\t\tCity200(4+128)", its, br, "b1").rows[0].choices?.length, 2);
  console.log("opening paste: codes before names ok");
}

// Nantaw's IMEI list pasted without its heading row (owner, 2026-12-24): it fills the phones, or asks for the headings.
{
  const its = [{ id: "a5", code: "AP005", name: "18Promax 1 Sim(512) ZAA", tracks_serial: true }, { id: "k", code: "MI078", name: "K90Max(12+256)", tracks_serial: true },
    { id: "kp", code: "MI064", name: "K90Promax(12+256)", tracks_serial: true }, { id: "pd", code: "MI082", name: "Pad 8", tracks_serial: true }, { id: "c1", code: "AP01", name: "Case" }];
  const T = (...c: string[]) => c.join("\t");
  type Read = ReturnType<typeof parseStockPaste> & { imeis?: PastedImei[] };
  // In our columns, as Match columns leaves it: code | qty | cost | IMEI | IMEI 2 | serial | warehouse | name.
  const l = parseStockPaste([
    T("AP005", "", "", "355713690085492", "", "", "", "18 ProMax 1Sim(512)"),
    T("AP005", "", "", "", "", "", "", "18 ProMax 1Sim(512)"),
    T("MI078", "", "", "864405080228568", "864405080228576", "", "", "K90ProMax (12+256)"),
    T("MI082", "", "", "", "", "71513/06RV01634", "", "Pad 8"),
    T("AP01", "", "", "222222222222222"),
    T("ZZ9", "", "", "111111111111111"),
  ].join("\n"), its, br, "b1") as Read;
  assert.equal(l.rows.length, 0, "no quantity and no cost: it adds no stock");
  assert.deepEqual(l.imeis!.map((p) => [p.itemId, p.serial, p.imei2, !!p.bySerial]),
    [["a5", "355713690085492", "", false], ["k", "864405080228568", "864405080228576", false], ["pd", "71513/06RV01634", "", true]]);
  assert.deepEqual(l.errors.map((e) => e.line), [2, 5, 6]);
  // The name is another product's: the code decides, unless only the named one is on the list.
  const odd = l.imeis![1];
  assert.deepEqual(odd.choices, ["k", "kp"]);
  assert.equal(imeiProduct(odd, new Set(["k", "kp"])), "k");
  assert.equal(imeiProduct(odd, new Set(["kp"])), "kp");
  assert.equal(imeiProduct(odd, new Set()), "k");
  assert.equal(imeiProduct({ ...odd, itemId: "" }, new Set(["k", "kp"])), "", "a name alone that two share is never guessed");
  // A tablet's serial number typed in the IMEI column is still a serial number (Nantaw, 2026-12-25).
  const slip = parseStockPaste([T("Code", "Description", "Brand", "Colour", "Serial Number", "IMEI (1)", "IMEI (2)"), T("MI078", "K90", "Redmi", "", "", "71774/05WM00462", ""),
    T("AP005", "18", "Apple", "", "", "355713690085492", "")].join("\n"), its, br, "b1") as Read;
  assert.deepEqual(slip.imeis!.map((p) => !!p.bySerial), [true, false]);
  // The same with the headings on.
  const headed = parseStockPaste([T("No", "Code", "Description", "IMEI (1)"), T("1", "MI078", "K90ProMax (12+256)", "864405080228568")].join("\n"), its, br, "b1") as Read;
  assert.deepEqual([headed.errors.length, headed.imeis![0].itemId, headed.imeis![0].choices?.length], [0, "k", 2]);
  // A cost, a quantity or a warehouse makes it stock, as before.
  assert.equal(parseStockPaste(T("AP005", "", "9", "355713690085492"), its, br, "b1").rows.length, 1);
  assert.equal(parseStockPaste(T("AP005", "1", "", "355713690085492"), its, br, "b1").rows.length, 1);
  assert.equal(parseStockPaste(T("AP005", "", "", "355713690085492", "", "", "MAIN"), its, br, "b1").rows.length, 1);
  assert.equal(parseStockPaste("AP005\n\t\t\t355713690085492", its, br, "b1").rows.length, 1);   // IMEIs under their item row
  // The sheet's own columns with no heading row: asked for, not refused row by row for a wrong reason.
  for (const body of [[T("3", "AP005", "18 ProMax", "Apple", "Blue", "", "355713690085492", ""), T("4", "MI078", "K90", "Redmi", "", "", "864405080228568", "")],
    [T("1", "AP01", "Case", "", "Acc", "Case", "270", "12500", "3375000"), T("2", "AP005", "18", "", "Phone", "Apple", "1", "100", "100")]]) {
    const r = parseStockPaste(body.join("\n"), its, br, "b1") as Read;
    assert.equal(r.rows.length, 0); assert.equal(r.imeis, undefined);
    assert.deepEqual(r.errors.map((e) => e.line), [1, 2]);
    assert.ok(r.errors.every((e) => e.text === NEED_HEADINGS));
  }
  // Headings the reader does not know are there: Match columns, not "copy the headings".
  assert.match(parseStockPaste([T("စဉ်", "ကုဒ်", "လက်ကျန်"), T("1", "AP01", "3"), T("2", "AP005", "1")].join("\n"), its, br, "b1").errors[0].text, /press Match columns/);
  assert.deepEqual([noHeadingRow([["1", "AP01", "Case"], ["2", "AP005", "18"]]), noHeadingRow([["", "01.12.2026"], ["No", "Code", "IMEI (1)"], ["1", "AP01", ""]]), noHeadingRow([])], [true, false, false]);
  // One huge cell is read in one pass, not digit by digit against itself.
  { const t0 = Date.now(); assert.equal(noHeadingRow([["1".repeat(300_000) + "x"]]), false); assert.ok(Date.now() - t0 < 1000); }
  // Codes first but not in Products yet stays its own message.
  assert.match(parseStockPaste("ZZ9\t1\t100\nZZ8\t1\t100", its, br, "b1").errors[0].text, /not in Products yet/);
  // A row still waiting for a choice, pasted again, is there already; another handset of it is not.
  const wait = { itemId: "", locationId: "b1", qty: "1", unitCost: "0", choices: ["k", "kp"], phones: [{ serial: "864405080228568" }] };
  assert.deepEqual(newStockRows([wait], [{ ...wait }], () => true).add, []);
  assert.equal(newStockRows([wait], [{ ...wait, phones: [{ serial: "863402086522228" }] }], () => true).add.length, 1);
  assert.equal(newStockRows([], [wait, { ...wait }], () => true).add.length, 2, "twice in one sheet is two");
  console.log("opening paste: IMEI list without headings ok");
}
{
  const { pasteProblems } = await import("../lib/paste-problems.ts");
  const p = pasteProblems([{ line: 3, text: "AP007: no IMEI or serial number on this row yet" }, { line: 9, text: "PO012: no IMEI or serial number on this row yet" },
    { line: 4, text: "“T-1” is not in Products yet" }, { line: 5, text: "cost “x” is not a number" }, { line: 6, text: "ZZ1: something new" }, { line: 7, text: "MI082: has a serial number, not an IMEI, but the product is tracked by IMEI" },
    { line: 8, text: "AP005 is not tracked by IMEI" }]);
  assert.deepEqual(p.map((x) => [x.what, x.count, x.rows.join()]), [["No IMEI or serial number in your Excel", 2, "AP007,PO012"], ["Not in Products yet", 1, "T-1"],
    ["A quantity or amount could not be read", 1, "Row 5"], ["something new", 1, "ZZ1"], ["Has a serial number, but is tracked by IMEI", 1, "MI082"], ["Counted by quantity, so it takes no numbers", 1, "AP005"]]);
  assert.ok(p.every((x) => x.fix || x.what === "something new"));
  assert.match(pasteProblems([{ line: 1, text: NEED_HEADINGS }])[0].what, /heading row is missing/);
  // Both kinds can be put on the list from the popup, each its own way.
  assert.equal(p.find((x) => /No IMEI or serial/.test(x.what))?.grow, "blank");
  assert.equal(pasteProblems([{ line: 1, text: "MI082: no empty place left for this number" }])[0].grow, "given");
  // No heading row: the first row is stock like the others, so an unknown code there is said, not skipped.
  assert.deepEqual(parseStockPaste("ZZ1\t2\t100\nAP01\t2\t100", items, br, "b1").errors.map((e) => e.line), [1]);
  // A column for each other price level of the branch (0306): the plain columns, the old system's report and a sheet in any order.
{
  const { stockByHeadings, levelHeading } = await import("../lib/opening-paste");
  const lv = [{ id: "w", name: "Wholesale" }, { id: "d", name: "Dealer price" }], T = (...c: string[]) => c.join("\t");
  assert.deepEqual(lv.map((l) => levelHeading(l.name)), ["Wholesale price", "Dealer price"]);
  const plain = parseStockPaste(T("AP01", "2", "100", "", "", "", "", "", "500", "450", ""), items, br, "b1", undefined, lv).rows[0];
  assert.deepEqual([plain.salePrice, plain.levelPrices], ["500", { w: "450" }]);
  const rep = parseStockPaste([T("No", "Code", "Description", "Balance", "Pur Price", "Sale Price", "Wholesale Price", "DEALER"), T("1", "AP01", "Case", "3", "100", "500", "1,450", "400")].join("\n"), items, br, "b1", undefined, lv).rows[0];
  assert.deepEqual([rep.salePrice, rep.levelPrices], ["500", { w: "1450", d: "400" }]);
  const any = stockByHeadings([["Wholesale", "Selling Price", "Qty", "Item Code", "Shelf"], ["450", "500", "2", "AP01", "A1"]], lv)!;
  assert.deepEqual([any.unused, any.sources.slice(8)], [["Shelf"], ["Selling Price", "Wholesale", null]]);
  assert.deepEqual(parseStockPaste(any.text, items, br, "b1", undefined, lv).rows[0].levelPrices, { w: "450" });
  assert.equal(parseStockPaste(T("AP01", "2", "100", "", "", "", "", "", "500", "450"), items, br, "b1").rows[0].levelPrices, undefined);
}
console.log("opening paste: problems and what to do ok");
}
