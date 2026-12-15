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
