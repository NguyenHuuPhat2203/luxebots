import type { CSSProperties } from "react";
import { repoName } from "../../../ui/src/dock.ts";
import { count } from "../../../ui/src/fmt.ts";
import { initials, tints } from "../../../ui/src/projects.ts";
import type { FleetSnapshot, MachineHealth, MachineSnapshot, UrgentProject } from "../fleet.ts";
import type { Machine } from "../machines.ts";
import Icon from "./Icon.tsx";

const HEALTH_LABEL: Record<MachineHealth, string> = {
  online: "Online",
  checking: "Checking",
  offline: "Offline",
};

export interface FleetHubProps {
  readonly snapshot: FleetSnapshot;
  readonly theme: "dark" | "light";
  readonly refreshing?: boolean;
  readonly onToggleTheme: () => void;
  readonly onRefresh: () => void;
  readonly onAddMachine: () => void;
  readonly onEditMachine: (machine: Machine) => void;
  readonly onPairMachine: (machine: Machine) => void;
  readonly onRetryMachine: (machineId: string) => void;
  readonly onOpenProject: (machineId: string, repo: string) => void;
  readonly onOpenUrgent: (urgent: UrgentProject) => void;
  readonly onNewTask: () => void;
}

function projectRowLabel(name: string, waiting: number, running: number): string {
  const parts = [name];
  if (waiting > 0) parts.push(`${count(waiting, "approval")} waiting`);
  if (running > 0) parts.push(`${running} running`);
  return parts.join(", ");
}

function MachineSection(p: {
  readonly snap: MachineSnapshot;
  readonly onEdit: (machine: Machine) => void;
  readonly onPair: (machine: Machine) => void;
  readonly onRetry: (machineId: string) => void;
  readonly onOpenProject: (machineId: string, repo: string) => void;
}) {
  const { snap } = p;
  const projectTints = tints(snap.projects.map((row) => row.repo));
  const headingId = `machine-${snap.machine.id}`;
  const needsPair = snap.offline_reason === "pair_required" || snap.machine.device_id === null;
  const isRevoked = !needsPair && snap.offline_reason === "revoked";
  const showSas = !needsPair && !isRevoked && snap.machine.sas !== null;

  const healthClass = needsPair
    ? "m-health pair-required"
    : isRevoked
      ? "m-health revoked"
      : `m-health ${snap.health}`;
  const healthText = needsPair
    ? "Pair required"
    : isRevoked
      ? "Device revoked"
      : HEALTH_LABEL[snap.health];

  return (
    <section className="m-section" aria-labelledby={headingId}>
      <div className={snap.health === "offline" ? "m-machine-head is-offline" : "m-machine-head"}>
        <h2 id={headingId}>{snap.machine.name}</h2>
        {showSas && (
          <code className="m-sas-pill" title="Verification code">
            {snap.machine.sas}
          </code>
        )}
        <span className={healthClass}>
          <i className="m-health-dot" aria-hidden />
          {healthText}
        </span>
        <button
          type="button"
          className="btn-icon"
          aria-label={`Edit ${snap.machine.name}`}
          onClick={() => p.onEdit(snap.machine)}
        >
          <Icon name="pencil" />
        </button>
      </div>

      {needsPair ? (
        <div className="m-offline-card m-pair-card">
          <p>
            Pair this phone for end-to-end encryption. Scan a QR code or paste a pairing link from
            Desktop Settings › Connections › Mobile access.
          </p>
          <div className="m-offline-acts">
            <button type="button" className="btn-accent" onClick={() => p.onPair(snap.machine)}>
              <Icon name="plug" />
              Pair
            </button>
            <button type="button" className="btn-ghost" onClick={() => p.onEdit(snap.machine)}>
              <Icon name="pencil" />
              Edit
            </button>
          </div>
        </div>
      ) : isRevoked ? (
        <div className="m-offline-card m-revoked-card">
          <p>
            Device revoked — pair again. Scan a fresh QR code or paste a new pairing link from
            Desktop Settings.
          </p>
          <div className="m-offline-acts">
            <button type="button" className="btn-accent" onClick={() => p.onPair(snap.machine)}>
              <Icon name="plug" />
              Pair
            </button>
            <button type="button" className="btn-ghost" onClick={() => p.onEdit(snap.machine)}>
              <Icon name="pencil" />
              Edit
            </button>
          </div>
        </div>
      ) : snap.health === "offline" ? (
        <div className="m-offline-card">
          <p>
            {snap.error ??
              "Could not reach computer. Check that luxebots is running with Mobile access enabled."}
          </p>
          <div className="m-offline-acts">
            <button type="button" onClick={() => p.onRetry(snap.machine.id)}>
              <Icon name="refresh-cw" />
              Retry
            </button>
            <button type="button" className="btn-ghost" onClick={() => p.onEdit(snap.machine)}>
              <Icon name="pencil" />
              Edit
            </button>
          </div>
        </div>
      ) : snap.health === "checking" && snap.projects.length === 0 ? (
        <div className="m-group">
          <p className="m-group-note">Checking computer…</p>
        </div>
      ) : snap.projects.length === 0 ? (
        <div className="m-group">
          <p className="m-group-note">
            No projects open on this computer yet. Open a folder in luxebots on this computer to see
            it here.
          </p>
        </div>
      ) : (
        <ul className="m-group">
          {snap.projects.map((row) => {
            const name = repoName(row.repo);
            const tint = projectTints.get(row.repo);
            return (
              <li key={row.repo}>
                <button
                  type="button"
                  className="m-proj-row"
                  aria-label={projectRowLabel(name, row.waiting, row.running)}
                  onClick={() => p.onOpenProject(snap.machine.id, row.repo)}
                >
                  <span
                    className="m-square"
                    aria-hidden
                    style={{ "--tint": tint } as CSSProperties}
                  >
                    {initials(row.repo)}
                  </span>
                  <span className="m-proj-name">{name}</span>
                  {(row.waiting > 0 || row.running > 0) && (
                    <span className="m-proj-counts" aria-hidden>
                      {row.waiting > 0 && (
                        <span className="m-wait-badge">{row.waiting > 9 ? "9+" : row.waiting}</span>
                      )}
                      {row.running > 0 && (
                        <span className="m-run-count">
                          <i className="m-run-dot" />
                          {row.running}
                        </span>
                      )}
                    </span>
                  )}
                  <Icon name="chevron-right" className="m-row-chevron" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Screen 1: Multi-machine fleet overview with conditional yellow urgent strip and hairline-grouped projects. */
export default function FleetHub(p: FleetHubProps) {
  const topUrgent = p.snapshot.total_waiting > 0 ? (p.snapshot.urgent[0] ?? null) : null;
  const extraUrgent = Math.max(0, p.snapshot.urgent.length - 1);
  const hasMachines = p.snapshot.machines.length > 0;
  const hasOnlineProject = p.snapshot.machines.some(
    (snap) => snap.health === "online" && snap.projects.length > 0,
  );

  return (
    <div className="m-screen">
      <header className="m-head">
        <div className="m-brand">
          <img src="/assets/icon.svg" width={28} height={28} alt="" />
          <h1>luxebots</h1>
        </div>
        <div className="m-head-acts">
          <button
            type="button"
            className="btn-icon"
            aria-label={p.theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            onClick={p.onToggleTheme}
          >
            <Icon name={p.theme === "dark" ? "sun" : "moon"} />
          </button>
          <button
            type="button"
            className="btn-icon"
            aria-label="Refresh computers"
            disabled={p.refreshing}
            onClick={p.onRefresh}
          >
            <Icon name="refresh-cw" className={p.refreshing ? "icon-spin" : undefined} />
          </button>
          <button
            type="button"
            className="btn-icon"
            aria-label="Pair computer"
            onClick={p.onAddMachine}
          >
            <Icon name="plus" />
          </button>
        </div>
      </header>

      <main className="m-body">
        {topUrgent && (
          <button
            type="button"
            className="slip-paper urgent-strip"
            onClick={() => p.onOpenUrgent(topUrgent)}
          >
            <span className="urgent-copy">
              <strong>{count(p.snapshot.total_waiting, "approval")} waiting</strong>
              <span>
                {topUrgent.machine_name} / {repoName(topUrgent.repo)}
                {extraUrgent > 0 ? ` (+${extraUrgent} more)` : ""}
              </span>
            </span>
            <Icon name="chevron-right" />
          </button>
        )}

        {!hasMachines ? (
          <section className="m-empty" aria-label="Pair your first computer">
            <h2>Pair a computer</h2>
            <p>
              Scan a QR code from Desktop Settings › Connections › Mobile access, or paste a pairing
              link to check projects, start tasks, and approve changes end-to-end.
            </p>
            <button type="button" className="btn-accent" onClick={p.onAddMachine}>
              <Icon name="plus" />
              Pair computer
            </button>
          </section>
        ) : (
          p.snapshot.machines.map((snap) => (
            <MachineSection
              key={snap.machine.id}
              snap={snap}
              onEdit={p.onEditMachine}
              onPair={p.onPairMachine}
              onRetry={p.onRetryMachine}
              onOpenProject={p.onOpenProject}
            />
          ))
        )}
      </main>

      {hasMachines && (
        <div className="m-foot-cta">
          <button
            type="button"
            className="btn-accent"
            disabled={!hasOnlineProject}
            onClick={p.onNewTask}
          >
            <Icon name="plus" />
            New task
          </button>
        </div>
      )}
    </div>
  );
}
