import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type KeyValueStore,
  MACHINES_STORAGE_KEY,
  MachineError,
  MachineStore,
  normalizeMachineUrl,
} from "../../mobile/src/machines.ts";

class MemoryStore implements KeyValueStore {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

test("test_normalizeMachineUrl_validates_and_normalizes_origins", () => {
  const cases: readonly [string, string, string | null][] = [
    ["bare tailnet host", "pc.tailnet.ts.net", "https://pc.tailnet.ts.net"],
    ["https with trailing slash", "https://pc.tailnet.ts.net/", "https://pc.tailnet.ts.net"],
    [
      "https with base path and trailing slash",
      "https://pc.tailnet.ts.net/sub/",
      "https://pc.tailnet.ts.net/sub",
    ],
    [
      "https with port and whitespace",
      "  https://pc.tailnet.ts.net:8443/  ",
      "https://pc.tailnet.ts.net:8443",
    ],
    ["http localhost with trailing slash", "http://localhost:8765/", "http://localhost:8765"],
    ["http 127.0.0.1", "http://127.0.0.1:8765", "http://127.0.0.1:8765"],
    ["http ipv6 loopback", "http://[::1]:8765/", "http://[::1]:8765"],
    ["http private lan ip rejected", "http://192.168.1.5:8765", null],
    ["ftp scheme rejected", "ftp://a.com", null],
    ["javascript scheme rejected", "javascript:alert(1)", null],
    ["credentials rejected", "https://user:pass@pc.tailnet.ts.net", null],
    ["query rejected", "https://pc.tailnet.ts.net/?a=1", null],
    ["hash rejected", "https://pc.tailnet.ts.net/#x", null],
    ["empty string rejected", "", null],
    ["whitespace only rejected", "   ", null],
    ["invalid url rejected", "not a url", null],
  ];

  for (const [label, input, want] of cases) {
    assert.equal(normalizeMachineUrl(input), want, label);
  }
});

test("test_MachineStore_persists_deduplicates_renames_removes_and_recovers_from_corrupt_storage", () => {
  const kv = new MemoryStore();
  let tick = 1_700_000_000;
  let seq = 0;
  const makeStore = () =>
    new MachineStore(kv, {
      now: () => ++tick,
      makeId: () => `m${++seq}`,
    });

  // Add a machine with omitted scheme and nickname; persists normalized URL and default hostname name
  const store = makeStore();
  assert.deepEqual(store.list(), []);
  const first = store.add({ url: "work-pc.tailnet.ts.net/" });
  assert.deepEqual(first, {
    id: "m1",
    name: "work-pc.tailnet.ts.net",
    url: "https://work-pc.tailnet.ts.net",
    added_at: 1_700_000_001,
    device_id: null,
    sas: null,
  });

  // Add a second machine with custom nickname (including Vietnamese diacritics)
  const second = store.add({ url: "http://127.0.0.1:8765/", name: "  Máy nhà  " });
  assert.deepEqual(second, {
    id: "m2",
    name: "Máy nhà",
    url: "http://127.0.0.1:8765",
    added_at: 1_700_000_002,
    device_id: null,
    sas: null,
  });

  // Duplicate normalized URL is rejected with MachineError even if input spelling differs
  assert.throws(() => store.add({ url: "https://work-pc.tailnet.ts.net" }), MachineError);
  assert.throws(() => store.add({ url: "http://192.168.1.5:8765" }), MachineError);

  // Reloading from KeyValueStore restores both machines
  const reloaded = makeStore();
  assert.deepEqual(reloaded.list(), [first, second]);
  assert.deepEqual(reloaded.get("m2"), second);
  assert.equal(reloaded.get("missing"), null);

  // Rename updates persisted machine and rejects blank names or missing IDs
  const renamed = reloaded.rename("m1", "  Work Desktop  ");
  assert.equal(renamed.name, "Work Desktop");
  assert.equal(makeStore().get("m1")?.name, "Work Desktop");
  assert.throws(() => reloaded.rename("m1", "   "), MachineError);
  assert.throws(() => reloaded.rename("missing", "Valid"), MachineError);

  // Remove deletes the machine and returns false when missing
  assert.equal(reloaded.remove("m1"), true);
  assert.equal(reloaded.remove("m1"), false);
  assert.deepEqual(
    makeStore()
      .list()
      .map((m) => m.id),
    ["m2"],
  );

  // Corrupt JSON or malformed entries in storage recover safely to empty/valid list
  for (const raw of ["{bad json", "null", '"str"', "123", "{}"]) {
    kv.setItem(MACHINES_STORAGE_KEY, raw);
    assert.deepEqual(makeStore().list(), [], raw);
  }
  kv.setItem(
    MACHINES_STORAGE_KEY,
    JSON.stringify([
      null,
      { id: "bad", name: "x", url: "http://192.168.1.2:8765", added_at: 1 },
      { id: "ok", name: "Local", url: "http://localhost:8765/", added_at: 42 },
    ]),
  );
  assert.deepEqual(makeStore().list(), [
    {
      id: "ok",
      name: "Local",
      url: "http://localhost:8765",
      added_at: 42,
      device_id: null,
      sas: null,
    },
  ]);
});

test("test_MachineStore_migrates_phase1_entries_and_upserts_paired_machines", () => {
  const kv = new MemoryStore();
  let tick = 1_700_000_500;
  let seq = 0;
  const makeStore = () =>
    new MachineStore(kv, {
      now: () => ++tick,
      makeId: () => `p${++seq}`,
    });

  // Seed Phase 1 storage entries (no device_id or sas fields)
  kv.setItem(
    MACHINES_STORAGE_KEY,
    JSON.stringify([
      {
        id: "legacy-1",
        name: "Old Work PC",
        url: "https://work-pc.tailnet.ts.net/",
        added_at: 1_699_000_000,
      },
    ]),
  );

  const store = makeStore();
  assert.deepEqual(store.list(), [
    {
      id: "legacy-1",
      name: "Old Work PC",
      url: "https://work-pc.tailnet.ts.net",
      added_at: 1_699_000_000,
      device_id: null,
      sas: null,
    },
  ]);

  // upsertPaired against an existing Phase 1 URL updates in-place, preserving id and added_at
  const upgraded = store.upsertPaired({
    url: "https://work-pc.tailnet.ts.net/",
    name: "  Work Desktop  ",
    device_id: "dev1111111111111",
    sas: "ABC-DEF",
  });
  assert.deepEqual(upgraded, {
    id: "legacy-1",
    name: "Work Desktop",
    url: "https://work-pc.tailnet.ts.net",
    added_at: 1_699_000_000,
    device_id: "dev1111111111111",
    sas: "ABC-DEF",
  });

  // upsertPaired for a brand new URL adds a new paired machine
  const created = store.upsertPaired({
    url: "home-pc.tailnet.ts.net",
    name: "Home PC",
    device_id: "dev2222222222222",
    sas: "XYZ-234",
  });
  assert.deepEqual(created, {
    id: "p1",
    name: "Home PC",
    url: "https://home-pc.tailnet.ts.net",
    added_at: 1_700_000_501,
    device_id: "dev2222222222222",
    sas: "XYZ-234",
  });

  // Re-pairing the same URL replaces device_id and sas while keeping id
  const repaired = makeStore().upsertPaired({
    url: "https://home-pc.tailnet.ts.net/",
    name: "Home PC v2",
    device_id: "dev3333333333333",
    sas: "QWE-789",
  });
  assert.deepEqual(repaired, {
    id: "p1",
    name: "Home PC v2",
    url: "https://home-pc.tailnet.ts.net",
    added_at: 1_700_000_501,
    device_id: "dev3333333333333",
    sas: "QWE-789",
  });
  assert.equal(makeStore().list().length, 2);

  // Validation errors
  assert.throws(
    () =>
      store.upsertPaired({
        url: "http://192.168.1.5:8765",
        name: "Bad",
        device_id: "d1",
        sas: "AAA-BBB",
      }),
    MachineError,
  );
  assert.throws(
    () =>
      store.upsertPaired({
        url: "https://ok.tailnet.ts.net",
        name: "Bad",
        device_id: "   ",
        sas: "AAA-BBB",
      }),
    MachineError,
  );
  assert.throws(
    () =>
      store.upsertPaired({
        url: "https://ok.tailnet.ts.net",
        name: "Bad",
        device_id: "d1",
        sas: "   ",
      }),
    MachineError,
  );
});
