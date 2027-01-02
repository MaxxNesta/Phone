// The shop computer (shop-pc/): a power cut, the copies, and a new computer.
// Makes its own two database servers in a temporary folder and crashes one of
// them on purpose; no other database is touched. Needs a build (npm run build).
//   PG_BIN="C:/Program Files/PostgreSQL/18/bin" npx tsx scripts/test-shop-pc.mts
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BIN = (process.env.PG_BIN ??= "C:/Program Files/PostgreSQL/18/bin");
const top = mkdtempSync(join(tmpdir(), "shop-pc-")), A = 55441, B = 55442, WEB = "3241";
const url = (port: number, db = "shop") => `postgresql://shop:a%20b@127.0.0.1:${port}/${db}`;
Object.assign(process.env, { DATABASE_URL: url(A), SHOP: "shoptest", SHOP_DATA: join(top, "data"), BACKUP_PASSPHRASE: "test only, not a real one",
  CLOUD_DIR: join(top, "cloud"), USB_DIR: join(top, "usb"), PORT: WEB, PG_DATA: join(top, "a"), BACKUP_EVERY_MIN: "999", AUTH_REQUIRED: "true" });
mkdirSync(join(top, "data")); mkdirSync(join(top, "usb"));

let failed = 0, keeper: ChildProcess | undefined;
const ok = (c: unknown, label: string, more = "") => { if (!c) failed++; console.log(`${c ? "  PASS" : "  FAIL"}  ${label}${more ? `  ${more}` : ""}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now(), at = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;
const ctl = (dir: string, ...a: string[]) => spawnSync(join(BIN, "pg_ctl"), ["-D", dir, "-w", ...a], { stdio: "ignore", windowsHide: true });
const cluster = (name: string, port: number) => {
  const dir = join(top, name), pw = join(top, "pw"); writeFileSync(pw, "a b");
  execFileSync(join(BIN, "initdb"), ["-D", dir, "-U", "shop", "-A", "scram-sha-256", `--pwfile=${pw}`, "-E", "UTF8", "--locale=C"], { stdio: "ignore" });
  writeFileSync(join(dir, "postgresql.auto.conf"), `port=${port}\nlisten_addresses='127.0.0.1'\n`);
  return dir;
};
const startKeeper = () => { keeper = spawn(process.execPath, ["shop-pc/run.mjs"], { stdio: "inherit", windowsHide: true }); };
const erpPid = () => Number([...readFileSync(join(top, "data/logs/shop.log"), "utf8").matchAll(/ERP started \((\d+)\)/g)].at(-1)?.[1]);
const dbPid = () => Number(readFileSync(join(top, "a/postmaster.pid"), "utf8").split("\n")[0]);
const kill = (pid?: number) => pid && spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore" });
/** Nothing survives a power cut, and a database helper started as the axe falls outlives a killed tree. */
const powerCut = (pids: (number | undefined)[]) => { const db = pids[0]; pids.forEach(kill);
  spawnSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='postgres.exe' and ParentProcessId=${db}" | ForEach-Object { Stop-Process -Force -Id $_.ProcessId }`], { stdio: "ignore", windowsHide: true }); };
const up = async () => { const s = Date.now(); while (Date.now() - s < 60_000) { if (await fetch(`http://127.0.0.1:${WEB}/api/health`).then((r) => r.ok, () => false)) return ((Date.now() - s) / 1000).toFixed(1) + "s"; await sleep(250); } return ""; };

try {
  const [dirA, dirB] = [cluster("a", A), cluster("b", B)];
  ctl(dirA, "-l", join(top, "a.log"), "start");
  const B_ = await import("../shop-pc/backup.mjs" as string);
  await B_.pg("psql", ["-XqAtc", "create database shop"], undefined, "postgres");
  execFileSync(process.execPath, ["scripts/migrate.mjs"], { stdio: "ignore" });
  const { scaffoldCompany } = await import("../lib/setup.ts"), { sql } = await import("../lib/db.ts"), P = await import("../lib/posting.ts");
  await scaffoldCompany({ code: "DEMO", name: "demo", baseCurrency: "MMK", fiscalYearStartMonth: 1, fiscalYearStart: "2026-01-01", officeName: "Main", warehouseName: "Main Warehouse" } as any);
  const seeded = spawnSync("npx tsx scripts/demo-seed.mts", { shell: true, encoding: "utf8", env: { ...process.env, DEMO_PASSWORD: "test-only-1" } });
  if (seeded.status) throw new Error(seeded.stderr);
  console.log(`made-up shop ready at ${at()}`);

  console.log("\nThe computer starts");
  await sql`select 1`; ctl(dirA, "-m", "fast", "stop");
  startKeeper(); const first = await up();
  ok(first, "database and ERP start by themselves", first);

  console.log("\nA power cut while selling");
  const [co] = await sql`select id from company`, [cust] = await sql`select id from business_partner where is_customer limit 1`;
  const [it] = await sql`select l.item_id, l.location_id from v_stock_lot_open l join item i on i.id = l.item_id where i.identity = 'NONE' group by 1, 2 order by sum(l.qty_remaining) desc limit 1`;
  const said: string[] = []; let cut = false;
  const selling = (async () => { for (;;) try {
    const r: any = await P.postRetailSale({ companyId: co.id, partnerId: cust.id, locationId: it.location_id, docDate: "2026-12-08", dueDate: "2026-12-30",
      paymentType: "CREDIT", lines: [{ itemId: it.item_id, qty: 1, unitPrice: 3000 }] } as any);
    said.push(r.id);
  } catch (e: any) { if (!cut) console.log("  sale refused:", e.message); return; } })();
  while (said.length < 25 && at() !== "90s") await sleep(20);
  const pids = [dbPid(), keeper!.pid, erpPid()]; cut = true; powerCut(pids); await selling;
  ok(said.length >= 25, "sales were being saved when the power went", `${said.length} saved`);
  await sleep(500); startKeeper(); const back = await up();
  ok(back, "everything is back by itself", back);
  const [{ n }] = await sql`select count(*)::int n from document where id in ${sql(said)}`;
  ok(n === said.length, "every sale the cashier saw saved is there", `${n} of ${said.length}`);
  const [half] = await sql`select (select count(*)::int from (select 1 from journal_line group by journal_entry_id having sum(amount) <> 0) x) n`;
  ok(half.n === 0, "no sale is half written");
  const old = erpPid(); kill(old); await sleep(3000); const again = await up();
  ok(again && erpPid() !== old, "an ERP that stops is started again", again);

  console.log("\nCopies");
  const dir = join(top, "data/backups"), cloudDir = join(top, "cloud"), usb = join(top, "usb");
  const s1 = await B_.backup(); await sleep(1100);
  ok(B_.copies(dir).length === 1 && /internet/.test(s1.problems.cloud), "no internet: the copy is kept here and the gap written down", s1.problems.cloud);
  ok(B_.copies(usb).length === 1, "the day's copy is on the USB stick");
  mkdirSync(cloudDir); const s2 = await B_.backup();
  ok(B_.copies(cloudDir).length === 2 && !s2.problems.cloud, "internet back: the missed copy is sent too", `${B_.copies(cloudDir).length} in the cloud`);
  ok(B_.copies(usb).length === 1, "one copy a day on the stick");
  ok(!readdirSync(join(top, "data")).some((f) => f.endsWith(".tmp")), "no unprotected copy is left behind");
  const file = join(cloudDir, B_.copies(cloudDir).at(-1)), bytes = readFileSync(file);
  ok(!bytes.includes("PGDMP") && !bytes.includes("business_partner"), "the copy cannot be read without the passphrase");
  const out = join(top, "x"), refused = async (f: string) => B_.decrypt(f, out).then(() => "", (e: Error) => existsSync(out) ? "" : e.message);
  bytes[bytes.length >> 1] ^= 1; writeFileSync(join(top, "hurt"), bytes);
  ok(/damaged/.test(await refused(join(top, "hurt"))), "a damaged copy is refused");
  const pass = process.env.BACKUP_PASSPHRASE; process.env.BACKUP_PASSPHRASE = "some other passphrase";
  ok(/Wrong passphrase/.test(await refused(file)), "a wrong passphrase is refused"); process.env.BACKUP_PASSPHRASE = pass;
  const many = Array.from({ length: 24 * 60 }, (_, h) => new Date(Date.UTC(2026, 0, 1, h)).toISOString()).map((t) => `s-${t.slice(0, 10)}-${t.slice(11, 13)}0000.dump.enc`);
  const gone = new Set(B_.outdated(many)), kept = many.filter((n) => !gone.has(n));
  ok(kept.length === 48 + 28 && kept.at(-1) === many.at(-1) && new Set(kept.map((n) => n.slice(2, 12))).size === 30, "two days of hourly copies and thirty days of daily ones are kept", `${kept.length} of ${many.length}`);

  console.log("\nA new computer");
  ctl(dirB, "-l", join(top, "b.log"), "start");
  const r = spawnSync(process.execPath, ["shop-pc/restore.mjs", file, "shop_back"], { encoding: "utf8", env: { ...process.env, DATABASE_URL: url(B, "shop") } });
  ok(r.status === 0 && /All checks pass/.test(r.stdout), "the copy comes back whole", r.status ? r.stdout + r.stderr : "");
  const prints = async (u: string) => {
    const list = (await B_.pg("psql", ["-XAtc", "select format('select %L, md5(coalesce(string_agg(t::text, %L order by t::text), %L)) from %I t;', table_name, '|', '', table_name) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1"], u)) as string;
    writeFileSync(join(top, "p.sql"), list); return (await B_.pg("psql", ["-XAt", "-f", join(top, "p.sql")], u)) as string; };
  const [a, b] = [await prints(url(A)), await prints(url(B, "shop_back"))];
  ok(a === b && a.split("\n").length > 150, "every table is the same as the original", `${a.trim().split("\n").length} tables`);
  const twice = spawnSync(process.execPath, ["shop-pc/restore.mjs", file, "shop_back"], { encoding: "utf8", env: { ...process.env, DATABASE_URL: url(B, "shop") } });
  ok(twice.status === 1 && /already exists/.test(twice.stderr), "a database already there is never written over");
  ok(!existsSync(join(top, "data/restore.tmp")), "a restore that fails leaves no unprotected copy behind");
  await sql.end({ timeout: 2 });
} catch (e: any) { failed++; console.error("  FAIL  ", e.stderr || e.stack); }
finally {
  try { kill(keeper?.pid); kill(erpPid()); } catch {}
  for (const d of ["a", "b"]) ctl(join(top, d), "-m", "immediate", "stop");
  await sleep(500); try { rmSync(top, { recursive: true, force: true }); } catch { console.log("left behind:", top); }
}
console.log(failed ? `\n${failed} check(s) failed` : `\nAll checks pass (${at()})`);
process.exit(failed ? 1 : 0);
