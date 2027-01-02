// Keeps the shop computer's ERP running: the database, the ERP, and the copies.
// Windows starts this when the computer starts (shop-pc/autostart.ps1), so after
// a power cut nobody has to do anything.
//   node --env-file=<shop.env> shop-pc/run.mjs
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { backup, need, pg } from "./backup.mjs";

const home = need("SHOP_DATA"), port = process.env.PORT || "3000", logs = join(home, "logs");
mkdirSync(logs, { recursive: true });
const logFile = (n) => { const p = join(logs, n); if (existsSync(p) && statSync(p).size > 20 << 20) renameSync(p, p + ".old"); return p; };
const log = (m) => appendFileSync(logFile("shop.log"), `${new Date().toISOString()} ${m}\n`);

const databaseReady = () => pg("pg_isready", ["-t", "3"]).then(() => true, () => false);
/** Postgres installed as a Windows service starts by itself; PG_DATA is for one that does not. */
function startDatabase() {
  if (!process.env.PG_DATA) return;
  log("starting the database");
  spawn(join(need("PG_BIN"), "pg_ctl"), ["-D", process.env.PG_DATA, "-l", join(logs, "database.log"), "start"], { stdio: "ignore", windowsHide: true }).on("error", (e) => log(`database: ${e.message}`));
}

let erp = null, since = 0, bad = 0, copying = null;
function startErp() {
  // The ERP never needs the backup keys, so it is not given them.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BACKUP_")));
  const out = openSync(logFile("erp.log"), "a");
  erp = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", port],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", out, out], windowsHide: true });
  since = Date.now(); bad = 0;
  log(`ERP started (${erp.pid})`);
  erp.once("error", (e) => log(`ERP: ${e.message}`));
  erp.once("close", (c) => { log(`ERP stopped (${c})`); erp = null; });
}

const healthy = () => fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false);
let asked = 0;
async function look() {
  if (!(await databaseReady())) {
    // Asked again only after a minute: a database repairing itself after a power cut is not ready yet.
    if (Date.now() - asked > 60_000) { asked = Date.now(); startDatabase(); }
    return;
  }
  asked = 0;
  if (!erp) return startErp();
  if (await healthy()) bad = 0;
  else if (Date.now() - since > 60_000 && ++bad >= 4) { log("ERP does not answer: restarting it"); erp?.kill(); }
}

log("shop computer started");
const every = Number(process.env.BACKUP_EVERY_MIN || 60) * 60_000;
let nextCopy = Date.now() + Math.min(every, 120_000);
for (;;) {
  try { await look(); } catch (e) { log(`look: ${e.message}`); }
  if (Date.now() >= nextCopy) {
    nextCopy = Date.now() + every;
    // Not waited for: a slow upload must not stop the ERP being watched. A copy still running skips the next.
    copying ??= backup().then((s) => log(`copy ${s.file} ${JSON.stringify(s.problems)}`), (e) => log(e.message)).finally(() => { copying = null; });
  }
  await new Promise((r) => setTimeout(r, erp ? 10_000 : 2000));
}
