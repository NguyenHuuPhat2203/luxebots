import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildFleetSnapshot,
  DEVICE_REVOKED_ERROR,
  type MachineSnapshot,
  PAIR_REQUIRED_ERROR,
  pollFleet,
  probeMachine,
} from "../../mobile/src/fleet.ts";
import { MemoryKeyVault } from "../../mobile/src/keystore.ts";
import type { Machine } from "../../mobile/src/machines.ts";
import { E2eTransport, FakeMachineTransport } from "../../mobile/src/transport.ts";
import type { ProjectRow, StatusBody } from "../../src/core/wire.ts";

function makeMachine(
  id: string,
  name: string,
  url: string,
  pairing: { readonly device_id: string | null; readonly sas: string | null } = {
    device_id: `dev-${id}`,
    sas: "K7M-4PX",
  },
): Machine {
  return {
    id,
    name,
    url,
    added_at: 1_700_000_000,
    device_id: pairing.device_id,
    sas: pairing.sas,
  };
}

function makeStatus(host: string, project = "/repo"): StatusBody {
  return {
    loggedIn: true,
    rateLimit: null,
    project,
    projects: [project],
    user: "",
    admin: true,
    hasRoutines: true,
    preview: null,
    setup: null,
    hasUpdates: false,
    email: "",
    isTeamEnabled: true,
    approval: "exec",
    canUseCopies: true,
    host,
  };
}

test("test_pollFleet_isolates_offline_or_slow_machine_and_sorts_urgent_projects", async () => {
  const machineA = makeMachine("m1", "Work PC", "https://work-pc.tailnet.ts.net");
  const machineB = makeMachine("m2", "Sleeping Laptop", "https://laptop.tailnet.ts.net");
  const machineC = makeMachine("m3", "Home Desktop", "https://home.tailnet.ts.net");

  const projectsA: ProjectRow[] = [
    { project: "C:\\Users\\Nguyễn\\api", waiting: 2, running: 1, removable: true },
    { project: "C:\\Users\\Nguyễn\\web", waiting: 0, running: 1, removable: true },
  ];
  const projectsC: ProjectRow[] = [
    { project: "/home/user/mobile", waiting: 3, running: 0, removable: true },
  ];

  const transportA = new FakeMachineTransport(machineA)
    .onRequest("GET", "/api/status", () => ({
      ok: true,
      body: makeStatus("Work PC", "C:\\Users\\Nguyễn\\api"),
    }))
    .onRequest("GET", "/api/projects", () => ({ ok: true, body: projectsA }));

  const slowSignals: AbortSignal[] = [];
  const transportB = new FakeMachineTransport(machineB)
    .onRequest("GET", "/api/status", (req) => {
      if (req.signal) slowSignals.push(req.signal);
      return new Promise(() => {});
    })
    .onRequest("GET", "/api/projects", (req) => {
      if (req.signal) slowSignals.push(req.signal);
      return new Promise(() => {});
    });

  const transportC = new FakeMachineTransport(machineC)
    .onRequest("GET", "/api/status", () => ({
      ok: true,
      body: makeStatus("Home Desktop", "/home/user/mobile"),
    }))
    .onRequest("GET", "/api/projects", () => ({ ok: true, body: projectsC }));

  const fleet = await pollFleet([transportA, transportB, transportC], () => 1_700_000_100, 30);

  assert.equal(fleet.total_waiting, 5);
  assert.equal(fleet.total_running, 2);
  assert.equal(fleet.machines.length, 3);

  const [snapA, snapB, snapC] = fleet.machines;
  assert.equal(snapA?.health, "online");
  assert.equal(snapA?.error, null);
  assert.equal(snapA?.status?.host, "Work PC");
  assert.deepEqual(snapA?.projects, projectsA);
  assert.equal(snapA?.updated_at, 1_700_000_100);

  assert.equal(snapB?.health, "offline");
  assert.equal(snapB?.status, null);
  assert.deepEqual(snapB?.projects, []);
  assert.equal(
    snapB?.error,
    "Could not reach machine. Check that luxebots is running with Mobile access enabled.",
  );
  assert.equal(snapB?.updated_at, 1_700_000_100);
  assert.equal(slowSignals.length, 2);
  assert.equal(
    slowSignals.every((signal) => signal.aborted),
    true,
  );

  assert.equal(snapC?.health, "online");
  assert.equal(snapC?.error, null);
  assert.deepEqual(snapC?.projects, projectsC);

  assert.deepEqual(fleet.urgent, [
    {
      machine_id: "m3",
      machine_name: "Home Desktop",
      repo: "/home/user/mobile",
      waiting: 3,
      running: 0,
    },
    {
      machine_id: "m1",
      machine_name: "Work PC",
      repo: "C:\\Users\\Nguyễn\\api",
      waiting: 2,
      running: 1,
    },
  ]);
});

test("test_probeMachine_reports_http_errors_and_buildFleetSnapshot_ignores_offline_entries", async () => {
  const machine = makeMachine("m-err", "Office", "https://office.tailnet.ts.net");
  const authFailed = new FakeMachineTransport(machine)
    .onRequest("GET", "/api/status", () => ({ ok: false, error: "unauthorized", status: 401 }))
    .onRequest("GET", "/api/projects", () => ({ ok: true, body: [] }));

  const snap401 = await probeMachine(authFailed, () => 42);
  assert.deepEqual(snap401, {
    machine,
    health: "offline",
    offline_reason: "revoked",
    error: DEVICE_REVOKED_ERROR,
    status: null,
    projects: [],
    updated_at: 42,
  });

  const serverFailed = new FakeMachineTransport(machine)
    .onRequest("GET", "/api/status", () => ({
      ok: false,
      error: "service unavailable",
      status: 503,
    }))
    .onRequest("GET", "/api/projects", () => ({ ok: true, body: [] }));

  const snap503 = await probeMachine(serverFailed, () => 44);
  assert.deepEqual(snap503, {
    machine,
    health: "offline",
    offline_reason: "unreachable",
    error: "service unavailable",
    status: null,
    projects: [],
    updated_at: 44,
  });

  const netFailed = new FakeMachineTransport(machine)
    .onRequest("GET", "/api/status", () => ({
      ok: false,
      error: "The server did not answer.",
      status: 0,
    }))
    .onRequest("GET", "/api/projects", () => ({ ok: true, body: [] }));

  const snap0 = await probeMachine(netFailed, () => 43);
  assert.equal(snap0.health, "offline");
  assert.equal(snap0.offline_reason, "unreachable");
  assert.equal(
    snap0.error,
    "Could not reach machine. Check that luxebots is running with Mobile access enabled.",
  );

  const manualSnapshots: MachineSnapshot[] = [
    {
      machine: makeMachine("m-b", "Beta", "https://b.tailnet.ts.net"),
      health: "online",
      error: null,
      status: makeStatus("Beta"),
      projects: [{ project: "/b", waiting: 2, running: 1, removable: true }],
      updated_at: 10,
    },
    {
      machine: makeMachine("m-a", "Alpha", "https://a.tailnet.ts.net"),
      health: "online",
      error: null,
      status: makeStatus("Alpha"),
      projects: [
        { project: "/z", waiting: 2, running: 0, removable: true },
        { project: "/a", waiting: 2, running: 3, removable: true },
      ],
      updated_at: 10,
    },
    {
      machine: makeMachine("m-off", "Offline", "https://off.tailnet.ts.net"),
      health: "offline",
      error: "offline",
      status: null,
      projects: [{ project: "/ignored", waiting: 99, running: 99, removable: true }],
      updated_at: 10,
    },
  ];

  const aggregated = buildFleetSnapshot(manualSnapshots);
  assert.equal(aggregated.total_waiting, 6);
  assert.equal(aggregated.total_running, 4);
  assert.deepEqual(
    aggregated.urgent.map((item) => [item.machine_name, item.repo, item.waiting]),
    [
      ["Alpha", "/a", 2],
      ["Alpha", "/z", 2],
      ["Beta", "/b", 2],
    ],
  );
});

test("test_probeMachine_and_pollFleet_short_circuit_unpaired_and_surface_revoked_machines", async () => {
  const unpaired = makeMachine("m-p1", "Phase 1 PC", "https://p1.tailnet.ts.net", {
    device_id: null,
    sas: null,
  });
  const unpairedTransport = new FakeMachineTransport(unpaired)
    .onRequest("GET", "/api/status", () => ({ ok: true, body: makeStatus("Phase 1 PC") }))
    .onRequest("GET", "/api/projects", () => ({
      ok: true,
      body: [{ project: "/secret", waiting: 5, running: 2, removable: true }],
    }));

  const revoked = makeMachine("m-rev", "Revoked PC", "https://rev.tailnet.ts.net");
  const revokedTransport = new FakeMachineTransport(revoked)
    .onRequest("GET", "/api/status", () => ({
      ok: false,
      error: "The server did not answer.",
      status: 0,
    }))
    .onRequest("GET", "/api/projects", () => ({
      ok: false,
      error: DEVICE_REVOKED_ERROR,
      status: 401,
    }));

  const missingKeyMachine = makeMachine("m-nokey", "Cleared Phone", "https://nk.tailnet.ts.net");
  let fetchCount = 0;
  const missingKeyTransport = new E2eTransport({
    machine: missingKeyMachine,
    vault: new MemoryKeyVault(),
    fetchFn: async (): Promise<Response> => {
      fetchCount += 1;
      throw new Error("should not call fetch when key is absent");
    },
  });

  const fleet = await pollFleet(
    [unpairedTransport, revokedTransport, missingKeyTransport],
    () => 1_700_000_500,
  );

  assert.equal(unpairedTransport.requests.length, 0);
  assert.equal(fetchCount, 0);
  assert.equal(fleet.total_waiting, 0);
  assert.equal(fleet.total_running, 0);
  assert.deepEqual(fleet.urgent, []);

  const [snapUnpaired, snapRevoked, snapMissingKey] = fleet.machines;
  assert.deepEqual(snapUnpaired, {
    machine: unpaired,
    health: "offline",
    offline_reason: "pair_required",
    error: PAIR_REQUIRED_ERROR,
    status: null,
    projects: [],
    updated_at: 1_700_000_500,
  });
  assert.deepEqual(snapRevoked, {
    machine: revoked,
    health: "offline",
    offline_reason: "revoked",
    error: DEVICE_REVOKED_ERROR,
    status: null,
    projects: [],
    updated_at: 1_700_000_500,
  });
  assert.deepEqual(snapMissingKey, {
    machine: missingKeyMachine,
    health: "offline",
    offline_reason: "pair_required",
    error: PAIR_REQUIRED_ERROR,
    status: null,
    projects: [],
    updated_at: 1_700_000_500,
  });
});
