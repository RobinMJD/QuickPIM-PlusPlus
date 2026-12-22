import { RETENTION_MS } from "./troubleshooting";

export interface SealedBatch {
  at: number;
  count: number;
  box: Uint8Array;
}

export interface LabelState {
  generation: string;
  key: CryptoKey;
  since: number;
  limitedAt?: number;
}

// Includes neither a decryption key nor an identity map. The non-exportable
// label key is used only to generate pseudonyms and rotates independently.
const DB = "quickpim-troubleshooting-v1";
const MAX_BATCHES = 8_192;
// Keep even a dense 24-hour report below the runtime message limit after base64.
const MAX_BYTES = 24 * 1024 * 1024;
let connection: IDBDatabase | undefined;

async function open() {
  if (connection) return connection;
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("events", { keyPath: "id", autoIncrement: true }).createIndex("at", "at");
      req.result.createObjectStore("metadata");
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      db.onclose = () => { connection = undefined; };
      connection = db;
      resolve(db);
    };
  });
}

// Wait for the commit, not just individual IDB request success. All transactions
// originate in the single worker and are ordered with the export/clear commands.
async function update<T>(work: (events: IDBObjectStore, meta: IDBObjectStore) => () => T): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(["events", "metadata"], "readwrite");
    tx.onabort = () => reject(tx.error ?? new Error("Troubleshooting storage unavailable."));
    try {
      const result = work(tx.objectStore("events"), tx.objectStore("metadata"));
      tx.oncomplete = () => resolve(result());
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

export async function resetStore() {
  // Don't create an empty database in profiles that never opted in.
  if (!connection && indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === DB)) return;
  await update((events, meta) => {
    events.clear();
    meta.clear();
    return () => undefined;
  });
}

export function readLabelState(): Promise<LabelState | undefined> {
  return update((_events, meta) => {
    const req = meta.get("labels");
    return () => req.result as LabelState | undefined;
  });
}

export function saveLabelState(state: LabelState) {
  return update((_events, meta) => {
    meta.put(state, "labels");
    return () => undefined;
  });
}

export function maintainBatches(now: number, batch?: SealedBatch, list = false) {
  return update((events, meta) => {
    const byTime = events.index("at");
    const range = IDBKeyRange.bound(now - RETENTION_MS, now, true, false);
    const stale = byTime.getAll(IDBKeyRange.upperBound(now - RETENTION_MS));
    const future = byTime.getAll(IDBKeyRange.lowerBound(now, true));
    const totals = meta.get("totals");
    const insert = batch && range.includes(batch.at) ? batch : undefined;
    if (insert) events.add(insert);
    let limited = false;
    let size = 0;
    let eventCount = 0;
    let oldest: number | undefined;
    let rows: SealedBatch[] = [];
    const count = byTime.count(range);
    count.onsuccess = () => {
      size = totals.result?.size ?? 0;
      eventCount = totals.result?.eventCount ?? 0;
      function remove(row: SealedBatch & { id: number }) {
        events.delete(row.id);
        size -= row.box.byteLength;
        eventCount -= row.count;
      }
      for (const row of stale.result) remove(row);
      for (const row of future.result) remove(row);
      if (insert) {
        size += insert.box.byteLength;
        eventCount += insert.count;
      }
      const trim = byTime.openCursor(range);
      let excess = count.result - MAX_BATCHES;
      trim.onsuccess = () => {
        const cursor = trim.result;
        if (cursor && (excess-- > 0 || size > MAX_BYTES)) {
          limited = true;
          remove(cursor.value);
          cursor.continue();
          return;
        }
        oldest = cursor?.key as number | undefined;
        if (size !== totals.result?.size || eventCount !== totals.result?.eventCount) {
          meta.put({ size, eventCount }, "totals");
        }
        if (list) {
          const fresh = byTime.getAll(range);
          fresh.onsuccess = () => { rows = fresh.result; };
        }
      };
    };
    return () => ({ oldest, rows, limited, eventCount });
  });
}
