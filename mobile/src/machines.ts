/**
 * Saved remote luxebots computers on this phone: URL validation/normalization and persistent
 * CRUD over an injected key-value store.
 */

export const MACHINES_STORAGE_KEY = "luxebots.mobile.machines.v1";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export interface Machine {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly added_at: number;
  readonly device_id: string | null;
  readonly sas: string | null;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export class MachineError extends Error {}

export interface MachineStoreOptions {
  readonly now?: () => number;
  readonly makeId?: () => string;
}

/**
 * Validate and normalize a machine base URL: trims input, prepends `https://` when the scheme
 * is omitted, strips trailing `/`, allows `https:` anywhere and `http:` only on loopback hosts.
 */
export function normalizeMachineUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;

  let candidate: string;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    candidate = trimmed;
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:\/|$))/.test(trimmed)) {
    return null;
  } else {
    candidate = `https://${trimmed}`;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }

  if (
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.origin === "null" ||
    url.hostname === ""
  ) {
    return null;
  }

  const allowed =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
  if (!allowed) return null;

  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname}`;
}

function defaultId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 8);
}

function parseMachineEntry(item: unknown): Machine | null {
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    record.id === "" ||
    typeof record.name !== "string" ||
    record.name.trim() === "" ||
    typeof record.url !== "string" ||
    typeof record.added_at !== "number" ||
    !Number.isFinite(record.added_at)
  ) {
    return null;
  }
  const url = normalizeMachineUrl(record.url);
  if (!url) return null;
  const deviceId =
    typeof record.device_id === "string" && record.device_id.trim() !== ""
      ? record.device_id.trim()
      : null;
  const sas = typeof record.sas === "string" && record.sas.trim() !== "" ? record.sas.trim() : null;
  return {
    id: record.id,
    name: record.name.trim(),
    url,
    added_at: record.added_at,
    device_id: deviceId,
    sas: deviceId ? sas : null,
  };
}

/** Persistent collection of saved luxebots computers backed by a KeyValueStore. */
export class MachineStore {
  private readonly store: KeyValueStore;
  private readonly now: () => number;
  private readonly makeId: () => string;

  constructor(store: KeyValueStore, options: MachineStoreOptions = {}) {
    this.store = store;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.makeId = options.makeId ?? defaultId;
  }

  list(): readonly Machine[] {
    return this.load();
  }

  get(id: string): Machine | null {
    return this.load().find((m) => m.id === id) ?? null;
  }

  add(input: { readonly url: string; readonly name?: string }): Machine {
    const url = normalizeMachineUrl(input.url);
    if (!url) throw new MachineError("invalid machine url");

    const existing = this.load();
    if (existing.some((m) => m.url === url)) {
      throw new MachineError("machine already added");
    }

    const trimmedName = input.name?.trim() ?? "";
    const name = trimmedName || new URL(url).hostname;
    const machine: Machine = {
      id: this.makeId(),
      name,
      url,
      added_at: this.now(),
      device_id: null,
      sas: null,
    };
    this.save([...existing, machine]);
    return machine;
  }

  /**
   * Saves a newly paired computer by normalized URL. When an entry with that URL already exists
   * (such as an unpaired Phase 1 entry or a re-paired computer), updates its `name`, `device_id`,
   * and `sas` in-place while preserving its `id` and `added_at`.
   */
  upsertPaired(input: {
    readonly url: string;
    readonly name: string;
    readonly device_id: string;
    readonly sas: string;
  }): Machine {
    const url = normalizeMachineUrl(input.url);
    if (!url) throw new MachineError("invalid machine url");
    const deviceId = input.device_id.trim();
    if (!deviceId) throw new MachineError("device id cannot be empty");
    const sas = input.sas.trim();
    if (!sas) throw new MachineError("verification code cannot be empty");

    const trimmedName = input.name.trim();
    const name = trimmedName || new URL(url).hostname;
    const existing = this.load();
    const index = existing.findIndex((m) => m.url === url);

    if (index !== -1) {
      const updated: Machine = {
        ...existing[index],
        name,
        device_id: deviceId,
        sas,
      };
      const next = [...existing];
      next[index] = updated;
      this.save(next);
      return updated;
    }

    const machine: Machine = {
      id: this.makeId(),
      name,
      url,
      added_at: this.now(),
      device_id: deviceId,
      sas,
    };
    this.save([...existing, machine]);
    return machine;
  }

  rename(id: string, name: string): Machine {
    const trimmed = name.trim();
    if (!trimmed) throw new MachineError("machine name cannot be empty");

    const existing = this.load();
    const index = existing.findIndex((m) => m.id === id);
    if (index === -1) throw new MachineError("machine not found");

    const updated: Machine = { ...existing[index], name: trimmed };
    const next = [...existing];
    next[index] = updated;
    this.save(next);
    return updated;
  }

  remove(id: string): boolean {
    const existing = this.load();
    const next = existing.filter((m) => m.id !== id);
    if (next.length === existing.length) return false;
    this.save(next);
    return true;
  }

  private load(): Machine[] {
    const raw = this.store.getItem(MACHINES_STORAGE_KEY);
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const seenUrls = new Set<string>();
    const seenIds = new Set<string>();
    const machines: Machine[] = [];
    for (const item of parsed) {
      const machine = parseMachineEntry(item);
      if (!machine || seenUrls.has(machine.url) || seenIds.has(machine.id)) continue;
      seenUrls.add(machine.url);
      seenIds.add(machine.id);
      machines.push(machine);
    }
    return machines;
  }

  private save(machines: readonly Machine[]): void {
    this.store.setItem(MACHINES_STORAGE_KEY, JSON.stringify(machines));
  }
}
