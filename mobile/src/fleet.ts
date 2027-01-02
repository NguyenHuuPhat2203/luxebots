import type { ProjectRow, StatusBody } from "../../src/core/wire.ts";
import type { CallResult } from "../../ui/src/api.ts";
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

export function pairRequiredSnapshot(
  machine: Machine,
  updatedAt: number = defaultNow(),
): MachineSnapshot {
  return offlineSnapshot(machine, PAIR_REQUIRED_ERROR, updatedAt, "pair_required");
}

export function revokedSnapshot(
  machine: Machine,
  updatedAt: number = defaultNow(),
): MachineSnapshot {
  return offlineSnapshot(machine, DEVICE_REVOKED_ERROR, updatedAt, "revoked");
}

type FailedCall = Extract<CallResult<unknown>, { ok: false }>;

function pickFailure(
  statusRes: CallResult<StatusBody>,
  projectsRes: CallResult<ProjectRow[]>,
): FailedCall | null {
  if (!statusRes.ok && statusRes.status === 401) return statusRes;
  if (!projectsRes.ok && projectsRes.status === 401) return projectsRes;
  if (!statusRes.ok) return statusRes;
  if (!projectsRes.ok) return projectsRes;
  return null;
}

function snapshotFromFailure(machine: Machine, failed: FailedCall, at: number): MachineSnapshot {
  if (failed.status === 401) {
    return failed.error === VAULT_PAIRING_REQUIRED
      ? pairRequiredSnapshot(machine, at)
      : revokedSnapshot(machine, at);
  }
  const error = failed.status !== 0 ? failed.error : UNREACHABLE_ERROR;
  return offlineSnapshot(machine, error, at, "unreachable");
}

export async function probeMachine(
  transport: MachineTransport,
  now: () => number = defaultNow,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<MachineSnapshot> {
  if (transport.machine.device_id === null) {
    return pairRequiredSnapshot(transport.machine, now());
  }

  const effectiveTimeout = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout((): void => controller.abort(), effectiveTimeout);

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

    const failed = pickFailure(statusRes, projectsRes);
    if (failed !== null) return snapshotFromFailure(transport.machine, failed, now());

    const projects = projectsRes.ok && Array.isArray(projectsRes.body) ? projectsRes.body : [];
    return {
      machine: transport.machine,
      health: "online",
      offline_reason: null,
      error: null,
      status: statusRes.ok ? statusRes.body : null,
      projects,
      updated_at: now(),
    };
  } catch {
    return offlineSnapshot(transport.machine, UNREACHABLE_ERROR, now(), "unreachable");
  } finally {
    clearTimeout(timer);
  }
}

export function buildFleetSnapshot(snapshots: readonly MachineSnapshot[]): FleetSnapshot {
  const urgent: UrgentProject[] = [];
  let totalWaiting = 0;
  let totalRunning = 0;

  for (const snap of snapshots) {
    if (snap.health !== "online") continue;
    for (const row of snap.projects) {
      totalWaiting += row.waiting;
      totalRunning += row.running;
      if (row.waiting > 0) {
        urgent.push({
          machine_id: snap.machine.id,
          machine_name: snap.machine.name,
          repo: row.project,
          waiting: row.waiting,
          running: row.running,
        });
      }
    }
  }

  urgent.sort(
    (first, second) =>
      second.waiting - first.waiting ||
      first.machine_name.localeCompare(second.machine_name) ||
      first.repo.localeCompare(second.repo),
  );

  return {
    machines: snapshots,
    urgent,
    total_waiting: totalWaiting,
    total_running: totalRunning,
  };
}

export async function pollFleet(
  transports: readonly MachineTransport[],
  now: () => number = defaultNow,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<FleetSnapshot> {
  const snapshots = await Promise.all(
    transports.map((transport) => probeMachine(transport, now, timeoutMs)),
  );
  return buildFleetSnapshot(snapshots);
}
