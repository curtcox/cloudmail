// Keeps the demo in IndexedDB. One tab owns the saved copy; another gets a separate one that it
// forgets, so that two tabs can't overwrite each other's mail.
import type { Host, Snapshot, StoredObject } from "../contract.ts";

const NAME = "cloudmail-demo";
/** Long enough for a reloading page's old self to let go. */
const LOCK_WAIT_MS = 800;

const settled = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

/** Hold the demo's lock until the page goes away; false if another tab has it. */
function claim(): Promise<boolean> {
  const wait = AbortSignal.timeout(LOCK_WAIT_MS);
  return new Promise((resolve) => {
    navigator.locks.request(NAME, { signal: wait }, () => { resolve(true); return new Promise(() => undefined); }).catch(() => resolve(false));
  });
}

export async function openStorage(): Promise<Host["storage"]> {
  let db: IDBDatabase;
  try {
    if (!(await claim())) return null;
    const open = indexedDB.open(NAME, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("objects"); open.result.createObjectStore("state"); };
    db = await settled(open);
  } catch (e) {
    console.warn("the demo can't be kept in this browser", e);
    return null;
  }
  const write = (store: "objects" | "state") => db.transaction(store, "readwrite").objectStore(store);
  const quietly = (r: IDBRequest) => { r.onerror = () => console.warn("an object could not be saved", r.error); };
  return {
    async load(version) {
      const snapshot = await settled(write("state").get("snapshot")) as Snapshot | undefined;
      if (snapshot?.version !== version) return null;
      const store = db.transaction("objects").objectStore("objects");
      const [keys, values] = await Promise.all([settled(store.getAllKeys()), settled(store.getAll() as IDBRequest<StoredObject[]>)]);
      return { snapshot, objects: new Map(keys.map((k, i) => [String(k), values[i]!])) };
    },
    async save(snapshot) {
      const store = write("state");
      const put = settled(store.put(snapshot, "snapshot"));
      // A page that is closing keeps only what was committed by name.
      store.transaction.commit();
      await put;
    },
    putObject(key, object) { quietly(write("objects").put(object, key)); },
    deleteObject(key) { quietly(write("objects").delete(key)); },
    async clear() { await Promise.all([settled(write("state").clear()), settled(write("objects").clear())]); },
  };
}
