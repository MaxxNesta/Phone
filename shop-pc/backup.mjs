// The shop computer's own copies (docs/09-shop-computer.md). One run:
//   dump -> check it can be read -> encrypt -> keep here -> cloud -> USB stick.
// A cloud or a stick that is not there is written down, never a reason to lose
// the copy on this computer; the next run sends whatever the cloud missed.
//
//   node --env-file=<shop.env> shop-pc/backup.mjs
import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { copyFile, open, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAGIC = Buffer.from("SHOPBK1\n");
const HEAD = MAGIC.length + 16 + 12, TAG = 16;

export const need = (k) => process.env[k] || (() => { throw new Error(`${k} is not set in the shop's settings file`); })();

/** A Postgres tool, told where the database is by the environment so no password shows in the process list. */
export async function pg(tool, args, url = need("DATABASE_URL"), db) {
  const u = new URL(url);
  const env = { ...process.env, PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: db ?? u.pathname.slice(1) };
  return (await run(join(need("PG_BIN"), tool), args, { env, windowsHide: true, maxBuffer: 64 << 20 })).stdout;
}

const key = (salt) => {
  const pass = need("BACKUP_PASSPHRASE");
  if (pass.length < 16) throw new Error("BACKUP_PASSPHRASE needs 16 characters or more");
  return scryptSync(pass, salt, 32);
};

export async function encrypt(from, to) {
  const salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key(salt), iv);
  const out = createWriteStream(to);
  out.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(createReadStream(from), c, out, { end: false });
  await new Promise((ok, no) => { out.once("error", no); out.end(c.getAuthTag(), ok); });
}

/** Throws if the passphrase is wrong or one byte has changed; the output is then no good and is removed. */
export async function decrypt(from, to) {
  const size = statSync(from).size, head = Buffer.alloc(HEAD), tag = Buffer.alloc(TAG), f = await open(from);
  try { await f.read(head, 0, HEAD, 0); await f.read(tag, 0, TAG, Math.max(0, size - TAG)); } finally { await f.close(); }
  if (size < HEAD + TAG || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("This is not a shop backup file");
  const d = createDecipheriv("aes-256-gcm", key(head.subarray(MAGIC.length, MAGIC.length + 16)), head.subarray(HEAD - 12));
  d.setAuthTag(tag);
  try { await pipeline(createReadStream(from, { start: HEAD, end: size - TAG - 1 }), d, createWriteStream(to)); }
  catch { rmSync(to, { force: true }); throw new Error("Wrong passphrase, or the backup file is damaged"); }
}

const NAME = /^.+-(\d{4}-\d\d-\d\d)-\d{6}\.dump\.enc$/;
export const copies = (dir) => (existsSync(dir) ? readdirSync(dir) : []).filter((n) => NAME.test(n)).sort();

/** Which copies to delete: all but the newest 48, and the last one of each of the newest 30 days. */
export function outdated(names) {
  const all = [...names].sort(), day = new Map(all.map((n) => [NAME.exec(n)[1], n]));
  const keep = new Set([...all.slice(-48), ...[...day.values()].slice(-30)]);
  return all.filter((n) => !keep.has(n));
}
const prune = (dir) => outdated(copies(dir)).forEach((n) => rmSync(join(dir, n)));

const sha = async (p) => { const h = createHash("sha256"); await pipeline(createReadStream(p), h); return h.digest("hex"); };
/** Copied under another name first, so a stick pulled out half way never leaves a file that looks whole. */
async function copyChecked(from, to) {
  await copyFile(from, to + ".part");
  if (await sha(from) !== await sha(to + ".part")) throw new Error("the copy does not match the original");
  await rename(to + ".part", to);
}

/** R2 when its keys are set; otherwise CLOUD_DIR, a folder standing in for it while testing; otherwise none. */
async function cloud() {
  if (process.env.BACKUP_R2_BUCKET) {
    const { S3Client, ListObjectsV2Command, PutObjectCommand } = await import("@aws-sdk/client-s3");
    const s3 = new S3Client({ region: "auto", endpoint: need("BACKUP_R2_ENDPOINT"), maxAttempts: 2,
      credentials: { accessKeyId: need("BACKUP_R2_KEY_ID"), secretAccessKey: need("BACKUP_R2_SECRET") },
      requestHandler: { connectionTimeout: 10_000, requestTimeout: 300_000 },
      requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" });
    const Bucket = process.env.BACKUP_R2_BUCKET, Prefix = `postgres/${need("SHOP")}/`;
    return {
      async list() {
        const names = [];
        for (let t; ;) {
          const r = await s3.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken: t }));
          names.push(...(r.Contents ?? []).map((o) => o.Key.slice(Prefix.length)));
          if (!(t = r.NextContinuationToken)) return names;
        }
      },
      put: (n, path) => s3.send(new PutObjectCommand({ Bucket, Key: Prefix + n, Body: createReadStream(path), ContentLength: statSync(path).size })),
    };
  }
  const dir = process.env.CLOUD_DIR;
  if (!dir) return null;
  return { async list() { if (!existsSync(dir)) throw new Error("no internet (test folder is missing)"); return copies(dir); },
    put: (n, path) => copyChecked(path, join(dir, n)) };
}

/** The shop's stick is any drive with a folder named ERP-BACKUP at its top, whatever letter Windows gave it today. */
const stick = () => (process.env.USB_DIR ? [process.env.USB_DIR] : [..."DEFGHIJKLMNOPQRSTUVWXYZ"].map((d) => `${d}:\\ERP-BACKUP`)).find(existsSync);

/** Takes one copy. Resolves to what happened; throws only when this computer could not make a copy at all. */
export async function backup() {
  const shop = need("SHOP"), home = need("SHOP_DATA"), dir = join(home, "backups"), state = join(home, "backup-status.json");
  mkdirSync(dir, { recursive: true });
  let s = {};
  try { s = JSON.parse(readFileSync(state, "utf8")); } catch {}
  const problems = {}, now = new Date().toISOString();
  const stamp = new Date().toLocaleString("sv-SE", { timeZone: process.env.DISPLAY_TZ || "Asia/Yangon" }).replace(" ", "-").replaceAll(/(?<=-\d\d):|:/g, "");
  const name = `${shop}-${stamp}.dump.enc`, file = join(dir, name), plain = join(home, "backup.tmp");
  try {
    await pg("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", `--file=${plain}`]);
    // A dump that cannot be listed cannot be restored.
    const tables = (await pg("pg_restore", ["--list", plain])).split(" TABLE DATA ").length - 1;
    if (tables < 50) throw new Error(`only ${tables} tables in the copy`);
    await encrypt(plain, file + ".part");
    await rename(file + ".part", file);
    s.lastCopy = now; s.file = name;
  } catch (e) { problems.computer = (e.stderr || e.message).trim(); }
  finally { rmSync(plain, { force: true }); rmSync(file + ".part", { force: true }); }

  // Sent even when today's copy failed: yesterday's may still be waiting here.
  try {
    const c = await cloud();
    if (!c) problems.cloud = "not set up";
    else {
      const there = new Set(await c.list());
      for (const n of copies(dir).reverse()) if (!there.has(n)) await c.put(n, join(dir, n));
      s.lastCloud = now;
    }
  } catch (e) { problems.cloud = e.message; }

  try {
    const usb = stick(), newest = copies(dir).at(-1);
    if (!usb) problems.usb = "no stick with a folder named ERP-BACKUP";
    else if (newest) {
      if (!copies(usb).some((n) => NAME.exec(n)[1] === NAME.exec(newest)[1])) { await copyChecked(join(dir, newest), join(usb, newest)); prune(usb); }
      s.lastUsb = now;
    }
  } catch (e) { problems.usb = e.message; }

  if (!problems.computer) prune(dir);
  s = { ...s, lastTry: now, problems };
  await writeFile(state, JSON.stringify(s, null, 1));
  if (problems.computer) throw new Error(`No copy was made: ${problems.computer}`);
  return s;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  backup().then((s) => console.log(JSON.stringify(s, null, 1)), (e) => { console.error(e.message); process.exit(1); });
