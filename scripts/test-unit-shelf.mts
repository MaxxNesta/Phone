/**
 * Units on the shelf, read from real postings: received, opened, sold, undone.
 * Rolled back. DATABASE_URL=… npx tsx --conditions=react-server scripts/test-unit-shelf.mts
 */
import { unitsOn } from "./units-switch.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sql } from "../lib/db";
import { byShelf, packsOfItems, shelfEvents } from "../lib/item-packs";
import { shelfUnits } from "../lib/pack-split";

class Rollback extends Error {}
try {
  await sql.begin(async (tx) => {
    const [co] = await tx`select id from company limit 1`;
    const [base] = await tx`select base_uom_id as id from item where company_id = ${co.id} limit 1`;
    const [grp] = await tx`select id from item_group where company_id = ${co.id} limit 1`;
    const [loc] = await tx`select id from location where company_id = ${co.id} and is_stock_location and is_active limit 1`;
    const [unit] = await tx`select id, code from uom where company_id = ${co.id} and id <> ${base.id} limit 1`;
    const [item] = await tx`insert into item (company_id, item_group_id, code, name, base_uom_id, serial, is_stocked, identity, code_is_manual)
      values (${co.id}, ${grp.id}, 'CHK-SHELF', 'Shelf probe', ${base.id}, 'CHK-SHELF', true, 'NONE', true) returning id`;
    await unitsOn(tx);
    await tx`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${item.id}, ${unit.id}, 12)`;
    let clock = Date.now();
    const at = () => new Date((clock += 1000));
    const doc = async (type: string, qty: number, factor: number | null, reverses: string | null = null) => {
      const [d] = await tx`insert into document (company_id, doc_type, doc_no, doc_date, posting_date, currency, status, reverses_document_id)
        values (${co.id}, ${type}, ${`TST-${randomUUID().slice(0, 8)}`}, current_date, current_date, 'MMK', 'DRAFT', ${reverses}) returning id`;
      const [l] = factor === null ? [null] : await tx`
        insert into document_line (company_id, document_id, line_no, item_id, location_id, entered_qty, entered_uom_id, conversion_factor, base_qty)
        values (${co.id}, ${d.id}, 1, ${item.id}, ${loc.id}, ${Math.abs(qty) / factor}, ${factor === 1 ? base.id : unit.id}, ${factor}, ${Math.abs(qty)}) returning id`;
      await tx`insert into stock_movement (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost, document_id, document_line_id, created_at)
        values (${co.id}, ${item.id}, ${loc.id}, current_date, ${qty}, 1, ${qty}, ${d.id}, ${l?.id ?? null}, ${at()})`;
      return d.id as string;
    };
    const packs = (await packsOfItems([item.id as string], tx)).get(item.id as string)!;
    const shelf = async () => shelfUnits(byShelf(await shelfEvents([item.id as string], tx)).get(`${item.id} ${loc.id}`) ?? [], packs.packs, packs.base);
    const is = async (box: number, loose: number, what: string) => {
      assert.deepEqual(await shelf(), Object.fromEntries([[unit.code, box], [packs.base, loose]].filter(([, n]) => n)), what);
      console.log("  PASS ", what);
    };
    await doc("GOODS_RECEIPT", 60, 12);           await is(5, 0, "5 boxes received");
    await tx`insert into unit_conversion (id, company_id, item_id, location_id, kind, unit_id, factor, into_unit_id, into_factor, qty, created_at)
      values (${randomUUID()}, ${co.id}, ${item.id}, ${loc.id}, 'OPEN', ${unit.id}, 12, ${base.id}, 1, 1, ${at()})`;
    await is(4, 12, "one opened into pieces");
    await doc("DELIVERY", -3, 1);                 await is(4, 9, "3 pieces sold leave the boxes shut");
    const sale = await doc("DELIVERY", -24, 12);  await is(2, 9, "2 boxes sold");
    await doc("DELIVERY", 24, null, sale);        await is(4, 9, "undone: 2 boxes come back, not 24 pieces");
    const small = await doc("DELIVERY", -10, 1);  await is(3, 11, "10 pieces with 9 loose open one box");
    await doc("DELIVERY", 10, null, small);       await is(3, 21, "undone: the pieces come back loose, the box stays open");
    await tx`insert into unit_conversion (id, company_id, item_id, location_id, kind, unit_id, factor, qty, created_at)
      values (${randomUUID()}, ${co.id}, ${item.id}, ${loc.id}, 'PACK', ${unit.id}, 12, 1, ${at()})`;
    await is(4, 9, "packed back");
    throw new Rollback();
  });
} catch (e) { if (!(e instanceof Rollback)) throw e; }
console.log("all passed");
await sql.end();
