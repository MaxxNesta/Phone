// Every shop's database from one place: what each one still lacks, and, with
// --apply, the same migrations scripts/migrate.mjs would run, shop by shop.
//
//   node scripts/migrate-all.mjs ../shops/mtk.env ../shops/optical.env          (report only)
//   node scripts/migrate-all.mjs --apply ../shops/*.env                          (apply)
//
// One env file per shop, each with its owner DATABASE_URL, kept OUTSIDE this
// repository (it is public). Nothing here prints a connection string: a shop
// is named by its company and its database host's first part.
//
// One shop per company and one database per shop (one Neon project each), so
// new code may ship only when every shop has reached its migrations. --apply
// stops at the first shop that fails, so a broken migration reaches no other.

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import postgres from "postgres";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const apply = process.argv.includes("--apply");
const envFiles = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!envFiles.length) {
  console.error("usage: node scripts/migrate-all.mjs [--apply] <shop.env> [<shop.env> ...]");
  process.exit(2);
}

const files = readdirSync(join(root, "db", "migrations")).filter((f) => f.endsWith(".sql")).sort();
const newest = files.at(-1);

function urlIn(file) {
  if (!existsSync(file)) throw new Error("file not found");
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) return m[1].replace(/^["']|["']$/g, "");
  }
  throw new Error("no DATABASE_URL in it");
}

/** The shop's company and which migrations it still lacks. */
async function look(url) {
  const local = /localhost|127\.0\.0\.1/.test(url);
  const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 15, ssl: local ? false : "require", onnotice: () => {} });
  try {
    const [co] = await sql`select code, name from company order by created_at limit 1`;
    const done = new Set((await sql`select filename from schema_migration`).map((r) => r.filename));
    return { company: co ? `${co.name} (${co.code})` : "no company", pending: files.filter((f) => !done.has(f)) };
  } finally { await sql.end({ timeout: 5 }); }
}

const shops = [];
for (const file of envFiles) {
  const label = basename(file);
  try {
    const url = urlIn(file);
    const host = new URL(url).hostname.split(".")[0];
    shops.push({ label, url, host, ...(await look(url)) });
  } catch (e) {
    shops.push({ label, error: e.message });
  }
}

console.log(`\n  Newest migration in this repository: ${newest}\n`);
for (const s of shops) {
  if (s.error) { console.log(`  ${s.label}: cannot read — ${s.error}`); continue; }
  console.log(`  ${s.label}: ${s.company} on ${s.host} — ${s.pending.length ? `${s.pending.length} to apply: ${s.pending.join(", ")}` : "up to date"}`);
}
const unreadable = shops.filter((s) => s.error);
const behind = shops.filter((s) => !s.error && s.pending.length);

if (!apply) {
  if (unreadable.length) console.log(`\n  ${unreadable.length} shop(s) could not be read: fix them before shipping code.`);
  console.log(behind.length ? `\n  ${behind.length} shop(s) behind. Run again with --apply to bring them up to date.\n`
    : unreadable.length ? "" : "\n  Every shop is up to date.\n");
  process.exit(unreadable.length ? 1 : 0);
}
if (unreadable.length) {
  console.error("\n  Not applying: fix the shops that cannot be read first.\n");
  process.exit(1);
}

for (const s of behind) {
  console.log(`\n  ${s.label}: ${s.company}`);
  // The same runner as `npm run db:migrate`, so checksums and order are handled one way only.
  const r = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs")], {
    env: { ...process.env, DATABASE_URL: s.url }, stdio: "inherit",
  });
  if (r.status !== 0) {
    console.error(`\n  Stopped: ${s.label} failed. The shops after it were not touched.\n`);
    process.exit(1);
  }
}
console.log(behind.length ? `\n  Done: ${behind.length} shop(s) brought up to date.\n` : "\n  Nothing to apply.\n");
