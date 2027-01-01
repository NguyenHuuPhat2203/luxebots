/**
 * Multi-machine polling and fleet aggregation for the mobile PWA: probes paired machines
 * concurrently with per-machine timeouts while short-circuiting unpaired Phase 1 entries and
 * surfacing revoked devices cleanly without unencrypted remote calls.
 */

import type { ProjectRow, StatusBody } from "../../src/core/wire.ts";
import type { Machine } from "./machines.ts";
import type { MachineTransport } from "./transport.ts";

const DEFAULT_TIMEOUT_MS = 5000;
const UNREACHABLE_ERROR =
  "Could not reach machine. Check that luxebots is running with Mobile access enabled.";
const VAULT_PAIRING_REQUIRED = "Pairing required";

export const PAIR_REQUIRED_ERROR = "Pair required";
export const DEVICE_REVOKED_ERROR = "Device revoked — pair again";

export type MachineHealth = "checking" | "online" | "offline";
export type OfflineReason = "pair_required" | "revoked" | "unreachable";

export interface MachineSnapshot {
  readonly machine: Machine;
  readonly health: MachineHealth;
  readonly offline_reason?: OfflineReason | null;
  readonly error: string | null;
  readonly status: StatusBody | null;
  readonly projects: readonly ProjectRow[];
  readonly updated_at: number;
}

export interface UrgentProject {
  readonly machine_id: string;
  readonly machine_name: string;
  readonly repo: string;
  readonly waiting: number;
  readonly running: number;
}

export interface FleetSnapshot {
  readonly machines: readonly MachineSnapshot[];
  readonly urgent: readonly UrgentProject[];
  readonly total_waiting: number;
  readonly total_running: number;
}

function defaultNow(): number {
  return Math.floor(Date.now() / 1000);
}

function offlineSnapshot(
  machine: Machine,
  error: string,
  updatedAt: number,
  reason: OfflineReason,
): MachineSnapshot {
  return {
    machine,
    health: "offline",
    offline_reason: reason,
    error,
    status: null,
    projects: [],
    updated_at: updatedAt,
  };
}

/** Build an offline snapshot for an unpaired computer (no network calls attempted). */
export function pairRequiredSnapshot(
  machine: Machine,
  updatedAt: number = defaultNow(),
): MachineSnapshot {
  return offlineSnapshot(machine, PAIR_REQUIRED_ERROR, updatedAt, "pair_required");
}

/** Build an offline snapshot for a computer that revoked this phone's device key. */
export function revokedSnapshot(
  machine: Machine,
  updatedAt: number = defaultNow(),
): MachineSnapshot {
  return offlineSnapshot(machine, DEVICE_REVOKED_ERROR, updatedAt, "revoked");
}

/**
 * Probe one machine's `/api/status` and `/api/projects` in parallel under a per-machine timeout.
 * Short-circuits unpaired machines (`device_id === null`) without issuing any requests, maps HTTP
 * `401` responses cleanly to `revoked` (or `pair_required` when the local key is absent), and
 * never throws.
 */
export async function probeMachine(
  transport: MachineTransport,
  now: () => number = defaultNow,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<MachineSnapshot> {
  if (transport.machine.device_id === null) {
    return pairRequiredSnapshot(transport.machine, now());
  }

  const effectiveTimeout = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);

  try {
    const [statusRes, projectsRes] = await Promise.all([
      transport.request<StatusBody>({
        method: "GET",
        path: "/api/status",
        signal: controller.signal,
      }),
      transport.request<ProjectRow[]>({
        method: "GET",
        path: "/api/projects",
        signal: controller.signal,
      }),
    ]);

    if (!statusRes.ok || !projectsRes.ok) {
      const failed =
        !statusRes.ok && statusRes.status === 401
          ? statusRes
          : !projectsRes.ok && projectsRes.status === 401
            ? projectsRes
            : !statusRes.ok
              ? statusRes
              : projectsRes;

      if (!failed.ok && failed.status === 401) {
        if (failed.error === VAULT_PAIRING_REQUIRED) {
          return pairRequiredSnapshot(transport.machine, now());
        }
        return revokedSnapshot(transport.machine, now());
      }

      const error = !failed.ok && failed.status !== 0 ? failed.error : UNREACHABLE_ERROR;
      return offlineSnapshot(transport.machine, error, now(), "unreachable");
    }

    const projects = Array.isArray(projectsRes.body) ? projectsRes.body : [];
    return {
      machine: transport.machine,
      health: "online",
      offline_reason: null,
      error: null,
      status: statusRes.body,
      projects,
      updated_at: now(),
    };
  } catch {
    return offlineSnapshot(transport.machine, UNREACHABLE_ERROR, now(), "unreachable");
  } finally {
    clearTimeout(timer);
  }
}

/** Aggregate per-machine snapshots into total waiting/running counts and sorted urgent projects. */
export function buildFleetSnapshot(snapshots: readonly MachineSnapshot[]): FleetSnapshot {
  const urgent: UrgentProject[] = [];
  let totalWaiting = 0;
  let totalRunning = 0;

  for (const snap of snapshots) {
    if (snap.health !== "online") continue;
    for (const project of snap.projects) {
      totalWaiting += project.waiting;
      totalRunning += project.running;
      if (project.waiting > 0) {
        urgent.push({
          machine_id: snap.machine.id,
          machine_name: snap.machine.name,
          repo: project.repo,
          waiting: project.waiting,
          running: project.running,
        });
      }
    }
  }

  urgent.sort(
    (a, b) =>
      b.waiting - a.waiting ||
      a.machine_name.localeCompare(b.machine_name) ||
      a.repo.localeCompare(b.repo),
  );

  return {
    machines: snapshots,
    urgent,
    total_waiting: totalWaiting,
    total_running: totalRunning,
  };
}

/** Probe all configured machines concurrently and return the aggregated fleet snapshot. */
export async function pollFleet(
  transports: readonly MachineTransport[],
  now: () => number = defaultNow,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<FleetSnapshot> {
  const snapshots = await Promise.all(
    transports.map((transport) => probeMachine(transport, now, timeoutMs)),
  );
  return buildFleetSnapshot(snapshots);
}
