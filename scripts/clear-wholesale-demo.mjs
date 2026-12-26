// Empties every transaction of the wholesale demo and keeps its master data
// (products, prices, partners, settings, users).
//   DATABASE_URL=... node scripts/clear-wholesale-demo.mjs
// Refuses any database that is not the "Wholesale demo" company alone, and
// undoes itself if a master table changes size.
import postgres from "postgres";
import { resetTransactions } from "./test-reset.mjs";

const KEEP = ["company", "app_user", "item", "item_uom", "item_price", "item_group", "brand", "uom", "business_partner", "price_level", "location", "account"];
const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice() {} });
try {
  await sql.begin(async (tx) => {
    const names = (await tx`select name from company`).map((c) => c.name);
    if (names.length !== 1 || names[0] !== "Wholesale demo") throw new Error(`Not the wholesale demo: ${names.join(", ")}`);
    const count = async () => Object.fromEntries(await Promise.all(KEEP.map(async (t) => [t, (await tx`select count(*)::int as n from ${tx(t)}`)[0].n])));
    const [{ n }] = await tx`select count(*)::int as n from document`;
    const before = await count();
    await resetTransactions(tx);
    // Packs opened and made by hand: stock history that names no document.
    await tx`truncate table unit_conversion`;
    const after = await count();
    for (const t of KEEP) if (before[t] !== after[t]) throw new Error(`${t} went from ${before[t]} to ${after[t]}; nothing was cleared`);
    const [left] = await tx`select (select count(*) from document)::int as documents, (select count(*) from stock_movement)::int as movements, (select count(*) from journal_entry)::int as entries`;
    console.log(`cleared ${n} documents; left`, left, "kept", after);
  });
} finally { await sql.end(); }
