// Product photos end to end, against a stand-in for R2 (scripts/mock-s3.mjs):
// re-encoding, the public bucket, the photo route, and the add-on (owner,
// 2026-12-03) — no add-on, no upload and no picture.
//
//   DATABASE_URL=<local test db> npx tsx scripts/test-product-photos.mjs
//
// Changes one item's photo and the company's modules, and puts both back.
// Local test database only.

import sharp from "sharp";
import { startMockS3 } from "./mock-s3.mjs";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) throw new Error("local test database only");
const PORT = 9556;
Object.assign(process.env, {
  R2_ACCOUNT_ID: "test", R2_ACCESS_KEY_ID: "test", R2_SECRET_ACCESS_KEY: "test",
  R2_BUCKET_PRIVATE: "priv", R2_BUCKET_PUBLIC: "pub",
  R2_ENDPOINT: `http://127.0.0.1:${PORT}`, R2_PUBLIC_BASE_URL: `http://127.0.0.1:${PORT}/pub`,
});
const s3 = await startMockS3(PORT);
const { sql } = await import("../lib/db.ts");
const R2 = await import("../lib/r2.ts");
const { encodeItemPhoto, PHOTO_MAX_PX } = await import("../lib/item-photo.ts");
const { hasModule } = await import("../lib/plans.ts");
const route = await import("../app/items/[id]/photo/route.ts");

let failed = 0;
const check = (what, ok, got = "") => { if (!ok) failed++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `  (got ${typeof got === "string" ? got : JSON.stringify(got)})`}`); };
const refuses = async (what, fn, re) => {
  try { await fn(); check(what, false, "accepted"); } catch (e) { check(what, !re || re.test(e.message), e.message); }
};

const [co] = await sql`select id, modules, plan from company order by created_at limit 1`;
const [item] = await sql`select id, photo_key, photo_updated_at from item where company_id = ${co.id} order by code limit 1`;
try {
  console.log("\n  the picture");
  // A wide PNG with a transparent half: what a product cut-out looks like.
  const png = await sharp({ create: { width: 1600, height: 900, channels: 4, background: { r: 0, g: 88, b: 184, alpha: 0.5 } } }).png().toBuffer();
  const enc = await encodeItemPhoto(`data:image/png;base64,${png.toString("base64")}`);
  const meta = await sharp(enc.bytes).metadata();
  check(`re-encoded as WebP, fitted inside ${PHOTO_MAX_PX}px`, enc.mime === "image/webp" && meta.format === "webp" && meta.width === PHOTO_MAX_PX && meta.height === 288, [enc.mime, meta.width, meta.height]);
  check("transparency flattened onto white", !meta.hasAlpha, meta.hasAlpha);
  const tiny = await sharp({ create: { width: 60, height: 40, channels: 3, background: "#fff" } }).png().toBuffer();
  const t = await sharp((await encodeItemPhoto(tiny.toString("base64"))).bytes).metadata();
  check("a small picture is never blown up", t.width === 60 && t.height === 40, [t.width, t.height]);
  await refuses("a PDF renamed as a photo is refused", () => encodeItemPhoto(Buffer.from("%PDF-1.7 not an image").toString("base64")), /not an image/);
  await refuses("over 8 MB is refused", () => encodeItemPhoto(Buffer.alloc(8 * 1024 * 1024 + 10, 1).toString("base64")), /under 8MB/);

  console.log("\n  the bucket");
  const key = R2.newKey("item", "photo.webp");
  check("the key is ours, not the uploader's filename", /^item\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.webp$/.test(key), key);
  await R2.putObject({ bucket: "public", key, body: enc.bytes, contentType: enc.mime });
  const res = await fetch(R2.publicUrl(key));
  const back = Buffer.from(await res.arrayBuffer());
  check("stored in the public bucket and readable at its public address", res.ok && res.headers.get("content-type") === "image/webp" && back.equals(enc.bytes), [res.status, res.headers.get("content-type"), back.length]);
  check("nothing landed in the private bucket", ![...s3.store.keys()].some((k) => k.startsWith("/priv/")));

  console.log("\n  the add-on");
  check("off for a company that has not bought it", !hasModule({ plan: "BUSINESS", modules: ["sales", "inventory"] }, "product_photos"));
  check("on when bought, on any package (Essential too)", hasModule({ plan: "STARTER", modules: ["product_photos"] }, "product_photos"));
  check("a sales, purchases or inventory seat sees the pictures", ["sales", "purchases", "inventory"].every((seat) => hasModule({ plan: "BUSINESS", modules: ["product_photos"], seat }, "product_photos")));
  check("an accounting seat does not", !hasModule({ plan: "BUSINESS", modules: ["product_photos"], seat: "accounting" }, "product_photos"));

  console.log("\n  the photo route");
  await sql`update item set photo_key = ${key}, photo_mime = 'image/webp', photo_updated_at = now() where id = ${item.id}`;
  const get = () => route.GET(new Request(`http://x/items/${item.id}/photo`), { params: Promise.resolve({ id: item.id }) });
  await sql`update company set modules = array_remove(modules, 'product_photos') where id = ${co.id}`;
  let r = await get();
  check("without the add-on: a blank image, not cached, never the photo", r.status === 200 && r.headers.get("content-type") === "image/gif" && r.headers.get("cache-control") === "no-store" && !r.headers.get("location"),
    [r.status, r.headers.get("content-type"), r.headers.get("cache-control")]);
  await sql`update company set modules = array_append(array_remove(modules, 'product_photos'), 'product_photos') where id = ${co.id}`;
  r = await get();
  check("with it: a redirect to the picture in the bucket, cached for good", r.status === 307 && r.headers.get("location") === R2.publicUrl(key) && /immutable/.test(r.headers.get("cache-control") ?? ""),
    [r.status, r.headers.get("location")]);
  const follow = await fetch(r.headers.get("location"));
  check("and the address it sends the browser to serves the WebP", follow.ok && follow.headers.get("content-type") === "image/webp");
  await sql`update item set photo_key = null, photo_mime = null, photo_updated_at = null where id = ${item.id}`;
  r = await get();
  check("an item with no photo answers 404", r.status === 404, r.status);

  await R2.deleteObject("public", key);
  check("deleting removes it from the bucket", !s3.store.has(`/pub/${key}`));
} catch (e) {
  failed++;
  console.log(`  error: ${e.stack ?? e.message}`);
} finally {
  await sql`update company set modules = ${co.modules} where id = ${co.id}`;
  await sql`update item set photo_key = ${item.photo_key}, photo_updated_at = ${item.photo_updated_at} where id = ${item.id}`;
  s3.close();
  await sql.end();
}
console.log(failed ? `\n  ${failed} failed` : "\n  product photos work, and only with the add-on");
process.exit(failed ? 1 : 0);
