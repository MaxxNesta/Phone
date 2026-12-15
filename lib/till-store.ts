/**
 * What the till keeps on this computer to sell from without internet: one
 * IndexedDB store of values by key. Browser only. Failures (private mode,
 * storage refused) read as nothing kept, never as an error on the till.
 */
const DB = "till", STORE = "kv";

function open(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
}

async function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T | null> {
  try {
    const db = await open();
    return await new Promise<T | null>((ok, no) => {
      const t = db.transaction(STORE, mode);
      const r = op(t.objectStore(STORE));
      t.oncomplete = () => { db.close(); ok((r.result as T) ?? null); };
      t.onerror = t.onabort = () => { db.close(); no(t.error); };
    });
  } catch { return null; }
}

export const tillGet = <T>(key: string) => run<T>("readonly", (s) => s.get(key));
export const tillSet = (key: string, value: unknown) => run("readwrite", (s) => s.put(value, key));

/**
 * Forgets the till's copy of the shop (products, prices, IMEIs, the page
 * itself), for the sign-in page: whoever signs in next starts from the
 * server. Only that copy: sales waiting to be sent are never forgotten here.
 */
export async function tillForget() {
  await run("readwrite", (s) => s.delete(IDBKeyRange.bound("shelf:", "shelf:￿")));
  try { for (const k of await caches.keys()) if (k.startsWith("pos-")) await caches.delete(k); } catch { /* no cache storage */ }
}

/** A sale kept on this computer until the server has it. */
export type Queued = {
  key: string; no: string; at: number; total: number; customer: string;
  /** The cashier who rang it up: only their session sends it. */
  owner?: string;
  sale: unknown; state: "waiting" | "failed"; error?: string;
};
/** Fired when a sale is added to the queue, so the status can count it. */
export const QUEUE_EVENT = "till-queue";

// Made when used: this module is also loaded while pages render on the server, where IndexedDB does not exist.
const OUT = () => IDBKeyRange.bound("outbox:", "outbox:￿");
export async function tillQueue(): Promise<Queued[]> {
  return ((await run<Queued[]>("readonly", (s) => s.getAll(OUT()))) ?? []).sort((a, b) => a.at - b.at);
}
export const tillDrop = (key: string) => run("readwrite", (s) => s.delete(key));

/** How many sales on this computer are not on the server yet: one cashier's, or everyone's. */
export async function tillUnsent(owner?: string): Promise<number> {
  try { return (await tillQueue()).filter((x) => !owner || !x.owner || x.owner === owner).length; }
  catch { return 0; }
}

/** Changes a kept sale only while it is still kept: the till page and the
 *  background sender may both be at it, and one may have sent it already. */
export async function tillUpdate(key: string, patch: Partial<Queued>) {
  try {
    const db = await open();
    await new Promise<void>((ok, no) => {
      const t = db.transaction(STORE, "readwrite");
      const s = t.objectStore(STORE);
      const r = s.get(key);
      r.onsuccess = () => { if (r.result) s.put({ ...r.result, ...patch }, key); };
      t.oncomplete = () => { db.close(); ok(); };
      t.onerror = t.onabort = () => { db.close(); no(t.error); };
    });
  } catch { /* storage refused: nothing kept to change */ }
}

/** Asks the browser to send kept sales when the line is back, even with the
 *  till closed (Chrome, Edge; app/pos/sw). Elsewhere the till page sends them. */
export async function askBackgroundSend() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration("/pos");
    await (reg as (ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }) | undefined)?.sync?.register("till-outbox");
  } catch { /* not offered: the page sends them */ }
}

/**
 * The next receipt number this computer gives a sale it keeps offline:
 * T + four letters naming the computer + its own count, T7K2F-00012. Read
 * and raised in one transaction, so two sales never share a number.
 */
export async function nextTillNo(): Promise<string | null> {
  try {
    const db = await open();
    return await new Promise<string | null>((ok, no) => {
      const t = db.transaction(STORE, "readwrite");
      const s = t.objectStore(STORE);
      let out: string | null = null;
      const r = s.get("device");
      r.onsuccess = () => {
        const d = (r.result as { code: string; seq: number } | undefined)
          ?? { code: Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join(""), seq: 0 };
        d.seq += 1;
        s.put(d, "device");
        out = `T${d.code}-${String(d.seq).padStart(5, "0")}`;
      };
      t.oncomplete = () => { db.close(); ok(out); };
      t.onerror = t.onabort = () => { db.close(); no(t.error); };
    });
  } catch { return null; }
}
