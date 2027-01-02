import type { importAesKey } from "../../src/core/e2e.ts";

const DEFAULT_DB_NAME = "luxebots-mobile-keys";
const DB_VERSION = 1;
const STORE_NAME = "devices";

export type DeviceKey = Awaited<ReturnType<typeof importAesKey>>;

export interface StoredDeviceKey {
  readonly device_id: string;
  readonly key: DeviceKey;
  readonly next_seq: number;
}

export interface KeyVault {
  get(deviceId: string): Promise<StoredDeviceKey | null>;
  put(entry: StoredDeviceKey): Promise<void>;
  allocateSeq(deviceId: string): Promise<{ key: DeviceKey; seq: number } | null>;
  remove(deviceId: string): Promise<void>;
}

export interface MinimalIdbRequest<T = unknown> {
  readonly result: T;
  readonly error: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
}

export interface MinimalIdbOpenRequest extends MinimalIdbRequest<MinimalIdbDatabase> {
  onupgradeneeded: (() => void) | null;
}

export interface MinimalIdbObjectStore {
  get(key: string): MinimalIdbRequest<unknown>;
  put(value: unknown): MinimalIdbRequest<unknown>;
  delete(key: string): MinimalIdbRequest<unknown>;
}

export interface MinimalIdbTransaction {
  readonly error: unknown;
  oncomplete: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  objectStore(name: string): MinimalIdbObjectStore;
}

export interface MinimalIdbDatabase {
  readonly objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string, options?: { readonly keyPath?: string }): unknown;
  transaction(storeName: string, mode: "readonly" | "readwrite"): MinimalIdbTransaction;
  close(): void;
}

export interface MinimalIdbFactory {
  open(name: string, version?: number): MinimalIdbOpenRequest;
}

export interface IndexedDbKeyVaultOptions {
  readonly dbName?: string;
  readonly indexedDB?: MinimalIdbFactory;
}

function isValidStoredRecord(value: unknown): value is StoredDeviceKey {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.device_id === "string" &&
    record.device_id.length > 0 &&
    typeof record.key === "object" &&
    record.key !== null &&
    typeof record.next_seq === "number" &&
    Number.isSafeInteger(record.next_seq) &&
    record.next_seq >= 1
  );
}

function toError(error: unknown, fallback: string): Error {
  if (error instanceof Error) return error;
  return new Error(fallback);
}

function runSerialized<T>(
  queues: Map<string, Promise<void>>,
  deviceId: string,
  task: () => Promise<T>,
): Promise<T> {
  const prev = queues.get(deviceId) ?? Promise.resolve();
  const run = prev.then(task, task);
  const settled = run.then(
    (): void => undefined,
    (): void => undefined,
  );
  queues.set(deviceId, settled);
  void settled.then((): void => {
    if (queues.get(deviceId) === settled) {
      queues.delete(deviceId);
    }
  });
  return run;
}

export class MemoryKeyVault implements KeyVault {
  private readonly entries = new Map<string, StoredDeviceKey>();
  private readonly queues = new Map<string, Promise<void>>();

  async get(deviceId: string): Promise<StoredDeviceKey | null> {
    const entry = this.entries.get(deviceId);
    return entry ? { ...entry } : null;
  }

  put(entry: StoredDeviceKey): Promise<void> {
    return runSerialized(this.queues, entry.device_id, async (): Promise<void> => {
      this.entries.set(entry.device_id, { ...entry });
    });
  }

  allocateSeq(deviceId: string): Promise<{ key: DeviceKey; seq: number } | null> {
    return runSerialized(
      this.queues,
      deviceId,
      async (): Promise<{ key: DeviceKey; seq: number } | null> => {
        const entry = this.entries.get(deviceId);
        if (!entry) return null;
        const seq = entry.next_seq;
        this.entries.set(deviceId, { ...entry, next_seq: seq + 1 });
        return { key: entry.key, seq };
      },
    );
  }

  remove(deviceId: string): Promise<void> {
    return runSerialized(this.queues, deviceId, async (): Promise<void> => {
      this.entries.delete(deviceId);
    });
  }
}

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
    return new Promise<StoredDeviceKey | null>((resolve, reject): void => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(deviceId);
      let result: StoredDeviceKey | null = null;
      req.onsuccess = (): void => {
        result = isValidStoredRecord(req.result) ? req.result : null;
      };
      req.onerror = (): void => reject(toError(req.error, "IndexedDB get failed"));
      tx.oncomplete = (): void => resolve(result);
      tx.onerror = (): void => reject(toError(tx.error, "IndexedDB read transaction failed"));
      tx.onabort = (): void => reject(toError(tx.error, "IndexedDB read transaction aborted"));
    });
  }

  put(entry: StoredDeviceKey): Promise<void> {
    return runSerialized(this.queues, entry.device_id, async (): Promise<void> => {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject): void => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const req = tx.objectStore(STORE_NAME).put(entry);
        req.onerror = (): void => reject(toError(req.error, "IndexedDB put failed"));
        tx.oncomplete = (): void => resolve();
        tx.onerror = (): void => reject(toError(tx.error, "IndexedDB write transaction failed"));
        tx.onabort = (): void => reject(toError(tx.error, "IndexedDB write transaction aborted"));
      });
    });
  }

  allocateSeq(deviceId: string): Promise<{ key: DeviceKey; seq: number } | null> {
    return runSerialized(
      this.queues,
      deviceId,
      async (): Promise<{ key: DeviceKey; seq: number } | null> => {
        const db = await this.openDb();
        return new Promise<{ key: DeviceKey; seq: number } | null>((resolve, reject): void => {
          const tx = db.transaction(STORE_NAME, "readwrite");
          const store = tx.objectStore(STORE_NAME);
          const getReq = store.get(deviceId);
          let allocated: { key: DeviceKey; seq: number } | null = null;

          getReq.onsuccess = (): void => {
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
            putReq.onerror = (): void =>
              reject(toError(putReq.error, "IndexedDB sequence update failed"));
          };
          getReq.onerror = (): void =>
            reject(toError(getReq.error, "IndexedDB sequence read failed"));
          tx.oncomplete = (): void => resolve(allocated);
          tx.onerror = (): void =>
            reject(toError(tx.error, "IndexedDB sequence transaction failed"));
          tx.onabort = (): void =>
            reject(toError(tx.error, "IndexedDB sequence transaction aborted"));
        });
      },
    );
  }

  remove(deviceId: string): Promise<void> {
    return runSerialized(this.queues, deviceId, async (): Promise<void> => {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject): void => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const req = tx.objectStore(STORE_NAME).delete(deviceId);
        req.onerror = (): void => reject(toError(req.error, "IndexedDB delete failed"));
        tx.oncomplete = (): void => resolve();
        tx.onerror = (): void => reject(toError(tx.error, "IndexedDB delete transaction failed"));
        tx.onabort = (): void => reject(toError(tx.error, "IndexedDB delete transaction aborted"));
      });
    });
  }

  private openDb(): Promise<MinimalIdbDatabase> {
    if (this.dbPromise) return this.dbPromise;
    const factory = this.injectedIdb ?? (globalThis as { indexedDB?: MinimalIdbFactory }).indexedDB;
    if (!factory) {
      return Promise.reject(new Error("IndexedDB is not available in this environment"));
    }

    this.dbPromise = new Promise<MinimalIdbDatabase>((resolve, reject): void => {
      const req = factory.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = (): void => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "device_id" });
        }
      };
      req.onsuccess = (): void => resolve(req.result);
      req.onerror = (): void => {
        this.dbPromise = null;
        reject(toError(req.error, "Failed to open IndexedDB key vault"));
      };
    });
    return this.dbPromise;
  }
}
