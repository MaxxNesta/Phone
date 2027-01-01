/**
 * Turns the units switch on for a test that buys or sells in packs: switched
 * off, v_item_pack has none (0307). Returns what puts the switch back; a test
 * that rolls back needs no putting back.
 */
export async function unitsOn(db) {
  const rows = await db`select id, features from company`;
  await db`update company set features = coalesce(features, '{}'::jsonb) || '{"unit_packs": true}'::jsonb`;
  return async () => { for (const r of rows) await db`update company set features = ${r.features == null ? null : db.json(r.features)} where id = ${r.id}`; };
}
