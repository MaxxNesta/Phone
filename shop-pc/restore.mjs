// Brings a shop's copy back, always into a NEW database: nothing that is there is written over.
//   node --env-file=<shop.env> shop-pc/restore.mjs <file.dump.enc> <new database name>
import { rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decrypt, need, pg } from "./backup.mjs";

const [file, db] = process.argv.slice(2);
if (!file || !/^[a-z][a-z0-9_]{0,62}$/.test(db ?? "")) {
  console.error("Usage: restore.mjs <file.dump.enc> <new database name, small letters>"); process.exit(2);
}
const plain = join(need("SHOP_DATA"), "restore.tmp");
let failed = false;
try {
  await decrypt(file, plain);
  await pg("psql", ["-XqAtc", `create database ${db}`], undefined, "postgres"); // refuses a name already in use
  await pg("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", `--dbname=${db}`, plain], undefined, db);
  // A dump leaves the shop's own time zone behind (0192); without it "today" is the wrong day until morning.
  await pg("psql", ["-XqAt", "-v", "ON_ERROR_STOP=1", "-c", `do $$ begin execute format('alter database ${db} set timezone = %L', (select timezone from company order by created_at limit 1)); end $$`], undefined, db);
} catch (e) { console.error((e.stderr || e.message).trim()); failed = true; }
finally { rmSync(plain, { force: true }); } // the unlocked copy, whatever happened
if (failed) process.exit(1);

const u = new URL(need("DATABASE_URL")); u.pathname = `/${db}`;
const r = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/verify-restore.mjs", import.meta.url))], { env: { ...process.env, RESTORED_URL: u.href, SOURCE_URL: "", RESTORE_POINT: "" }, stdio: "inherit", windowsHide: true });
if (r.status === 0) console.log(`\nTo use it, change the database name in DATABASE_URL to ${db} and restart the computer.`);
process.exit(r.status ?? 1);
