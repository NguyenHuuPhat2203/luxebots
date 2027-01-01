/**
 * Per-device E2E key storage for the mobile PWA: non-extractable AES-256-GCM `CryptoKey`s and
 * strictly monotonic per-device sequence allocation backed by IndexedDB (or memory for tests).
 *
 * Security invariant: keys are stored exclusively in IndexedDB (never `localStorage`) with
 * `extractable: false`, and concurrent `allocateSeq` calls are serialized per device so two
 * parallel RPCs never share a sequence number.
 */

import type { importAesKey } from "../../src/std/e2e.ts";

const DEFAULT_DB_NAME = "luxebots-mobile-keys";
const DB_VERSION = 1;
const STORE_NAME = "devices";

/** Portable Web Crypto AES-GCM key handle compatible with both Node 24 and browser DOM types. */
export type DeviceKey = Awaited<ReturnType<typeof importAesKey>>;

/** Persisted per-device key record stored in IndexedDB (`devices` object store). */
export interface StoredDeviceKey {
  readonly device_id: string;
  readonly key: DeviceKey;
  readonly next_seq: number;
}

/** Storage port for paired device E2E keys and atomic sequence allocation. */
export interface KeyVault {
  get(deviceId: string): Promise<StoredDeviceKey | null>;
  put(entry: StoredDeviceKey): Promise<void>;
  allocateSeq(deviceId: string): Promise<{ key: DeviceKey; seq: number } | null>;
  remove(deviceId: string): Promise<void>;
}

/** Minimal structural IndexedDB request contract so Node-typed builds need no DOM globals. */
export interface MinimalIdbRequest<T = unknown> {
  readonly result: T;
  readonly error: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
}

/** Minimal structural IndexedDB open request contract. */
export interface MinimalIdbOpenRequest extends MinimalIdbRequest<MinimalIdbDatabase> {
  onupgradeneeded: (() => void) | null;
}

/** Minimal structural IndexedDB object store contract. */
export interface MinimalIdbObjectStore {
  get(key: string): MinimalIdbRequest<unknown>;
  put(value: unknown): MinimalIdbRequest<unknown>;
  delete(key: string): MinimalIdbRequest<unknown>;
}

/** Minimal structural IndexedDB transaction contract. */
export interface MinimalIdbTransaction {
  readonly error: unknown;
  oncomplete: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  objectStore(name: string): MinimalIdbObjectStore;
}

/** Minimal structural IndexedDB database contract. */
export interface MinimalIdbDatabase {
  readonly objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string, options?: { readonly keyPath?: string }): unknown;
  transaction(storeName: string, mode: "readonly" | "readwrite"): MinimalIdbTransaction;
  close(): void;
}

/** Minimal structural IndexedDB factory contract matching `globalThis.indexedDB`. */
export interface MinimalIdbFactory {
  open(name: string, version?: number): MinimalIdbOpenRequest;
}

export interface IndexedDbKeyVaultOptions {
  readonly dbName?: string;
  readonly indexedDB?: MinimalIdbFactory;
}

function isValidStoredRecord(value: unknown): value is StoredDeviceKey {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.device_id === "string" &&
    rec.device_id.length > 0 &&
    typeof rec.key === "object" &&
    rec.key !== null &&
    typeof rec.next_seq === "number" &&
    Number.isSafeInteger(rec.next_seq) &&
    rec.next_seq >= 1
  );
}

function toError(err: unknown, fallback: string): Error {
  if (err instanceof Error) return err;
  return new Error(fallback);
}

function runSerialized<T>(
  queues: Map<string, Promise<void>>,
  deviceId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = queues.get(deviceId) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(deviceId, settled);
  void settled.then(() => {
    if (queues.get(deviceId) === settled) {
      queues.delete(deviceId);
    }
  });
  return run;
}

/** Pure in-memory `KeyVault` with per-device serialized sequence allocation for offline tests. */
export class MemoryKeyVault implements KeyVault {
  private readonly entries = new Map<string, StoredDeviceKey>();
  private readonly queues = new Map<string, Promise<void>>();

  async get(deviceId: string): Promise<StoredDeviceKey | null> {
    const entry = this.entries.get(deviceId);
    return entry ? { ...entry } : null;
  }

  put(entry: StoredDeviceKey): Promise<void> {
    return runSerialized(this.queues, entry.device_id, async () => {
      this.entries.set(entry.device_id, { ...entry });
    });
  }

  allocateSeq(deviceId: string): Promise<{ key: DeviceKey; seq: number } | null> {
    return runSerialized(this.queues, deviceId, async () => {
      const entry = this.entries.get(deviceId);
      if (!entry) return null;
      const seq = entry.next_seq;
      this.entries.set(deviceId, { ...entry, next_seq: seq + 1 });
      return { key: entry.key, seq };
    });
  }

  remove(deviceId: string): Promise<void> {
    return runSerialized(this.queues, deviceId, async () => {
      this.entries.delete(deviceId);
    });
  }
}

/**
 * Browser `KeyVault` storing non-extractable `CryptoKey`s in IndexedDB (`luxebots-mobile-keys`,
 * store `devices`, `keyPath: "device_id"`). Serializes concurrent writes per device and performs
 * `allocateSeq` inside a single `"readwrite"` transaction. Never writes to `localStorage`.
 */
export class IndexedDbKeyVault implements KeyVault {
  private readonly dbName: string;
  private readonly injectedIdb: MinimalIdbFactory | undefined;
  private readonly queues = new Map<string, Promise<void>>();
  private dbPromise: Promise<MinimalIdbDatabase> | null = null;

  constructor(options: IndexedDbKeyVaultOptions = {}) {
    this.dbName = options.dbName ?? DEFAULT_DB_NAME;
    this.injectedIdb = options.indexedDB;
  }

  async get(deviceId: string): Promise<StoredDeviceKey | null> {
    const db = await this.openDb();
    return new Promise<StoredDeviceKey | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(deviceId);
      let result: StoredDeviceKey | null = null;
      req.onsuccess = () => {
        result = isValidStoredRecord(req.result) ? req.result : null;
      };
      req.onerror = () => reject(toError(req.error, "IndexedDB get failed"));
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(toError(tx.error, "IndexedDB read transaction failed"));
      tx.onabort = () => reject(toError(tx.error, "IndexedDB read transaction aborted"));
    });
  }

  put(entry: StoredDeviceKey): Promise<void> {
    return runSerialized(this.queues, entry.device_id, async () => {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const req = tx.objectStore(STORE_NAME).put(entry);
        req.onerror = () => reject(toError(req.error, "IndexedDB put failed"));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(toError(tx.error, "IndexedDB write transaction failed"));
        tx.onabort = () => reject(toError(tx.error, "IndexedDB write transaction aborted"));
      });
    });
  }

  allocateSeq(deviceId: string): Promise<{ key: DeviceKey; seq: number } | null> {
    return runSerialized(this.queues, deviceId, async () => {
      const db = await this.openDb();
      return new Promise<{ key: DeviceKey; seq: number } | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const getReq = store.get(deviceId);
        let allocated: { key: DeviceKey; seq: number } | null = null;

        getReq.onsuccess = () => {
          if (!isValidStoredRecord(getReq.result)) {
            allocated = null;
            return;
          }
          const current = getReq.result;
          const seq = current.next_seq;
          allocated = { key: current.key, seq };
          const putReq = store.put({
            device_id: current.device_id,
            key: current.key,
            next_seq: seq + 1,
          });
          putReq.onerror = () => reject(toError(putReq.error, "IndexedDB sequence update failed"));
        };
        getReq.onerror = () => reject(toError(getReq.error, "IndexedDB sequence read failed"));
        tx.oncomplete = () => resolve(allocated);
        tx.onerror = () => reject(toError(tx.error, "IndexedDB sequence transaction failed"));
        tx.onabort = () => reject(toError(tx.error, "IndexedDB sequence transaction aborted"));
      });
    });
  }

  remove(deviceId: string): Promise<void> {
    return runSerialized(this.queues, deviceId, async () => {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const req = tx.objectStore(STORE_NAME).delete(deviceId);
        req.onerror = () => reject(toError(req.error, "IndexedDB delete failed"));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(toError(tx.error, "IndexedDB delete transaction failed"));
        tx.onabort = () => reject(toError(tx.error, "IndexedDB delete transaction aborted"));
      });
    });
  }

  private openDb(): Promise<MinimalIdbDatabase> {
    if (this.dbPromise) return this.dbPromise;
    const factory = this.injectedIdb ?? (globalThis as { indexedDB?: MinimalIdbFactory }).indexedDB;
    if (!factory) {
      return Promise.reject(new Error("IndexedDB is not available in this environment"));
    }

    this.dbPromise = new Promise<MinimalIdbDatabase>((resolve, reject) => {
      const req = factory.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "device_id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        this.dbPromise = null;
        reject(toError(req.error, "Failed to open IndexedDB key vault"));
      };
    });
    return this.dbPromise;
  }
}
