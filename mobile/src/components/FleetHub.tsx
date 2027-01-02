import type { CSSProperties, ReactNode } from "react";
import { repoName } from "../../../ui/src/dock.ts";
import { count } from "../../../ui/src/format.ts";
import { initials, tints } from "../../../ui/src/project_tile.ts";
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

function machineHealthMeta(
  snap: MachineSnapshot,
  needsPair: boolean,
  isRevoked: boolean,
): { readonly className: string; readonly label: string } {
  if (needsPair) return { className: "m-health pair-required", label: "Pair required" };
  if (isRevoked) return { className: "m-health revoked", label: "Device revoked" };
  return { className: `m-health ${snap.health}`, label: HEALTH_LABEL[snap.health] };
}

function MachineBody(props: {
  readonly snap: MachineSnapshot;
  readonly needsPair: boolean;
  readonly isRevoked: boolean;
  readonly onEdit: (machine: Machine) => void;
  readonly onPair: (machine: Machine) => void;
  readonly onRetry: (machineId: string) => void;
  readonly onOpenProject: (machineId: string, repo: string) => void;
}): ReactNode {
  const { snap, needsPair, isRevoked } = props;
  if (needsPair) {
    return (
      <div className="m-offline-card m-pair-card">
        <p>
          Pair this phone for end-to-end encryption. Scan a QR code or paste a pairing link from
          Desktop Settings › Connections › Mobile access.
        </p>
        <div className="m-offline-acts">
          <button
            type="button"
            className="btn-accent"
            onClick={(): void => props.onPair(snap.machine)}
          >
            <Icon name="plug" />
            Pair
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={(): void => props.onEdit(snap.machine)}
          >
            <Icon name="pencil" />
            Edit
          </button>
        </div>
      </div>
    );
  }
  if (isRevoked) {
    return (
      <div className="m-offline-card m-revoked-card">
        <p>
          Device revoked — pair again. Scan a fresh QR code or paste a new pairing link from Desktop
          Settings.
        </p>
        <div className="m-offline-acts">
          <button
            type="button"
            className="btn-accent"
            onClick={(): void => props.onPair(snap.machine)}
          >
            <Icon name="plug" />
            Pair
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={(): void => props.onEdit(snap.machine)}
          >
            <Icon name="pencil" />
            Edit
          </button>
        </div>
      </div>
    );
  }
  if (snap.health === "offline") {
    return (
      <div className="m-offline-card">
        <p>
          {snap.error ??
            "Could not reach computer. Check that luxebots is running with Mobile access enabled."}
        </p>
        <div className="m-offline-acts">
          <button type="button" onClick={(): void => props.onRetry(snap.machine.id)}>
            <Icon name="refresh-cw" />
            Retry
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={(): void => props.onEdit(snap.machine)}
          >
            <Icon name="pencil" />
            Edit
          </button>
        </div>
      </div>
    );
  }
  if (snap.health === "checking" && snap.projects.length === 0) {
    return (
      <div className="m-group">
        <p className="m-group-note">Checking computer…</p>
      </div>
    );
  }
  if (snap.projects.length === 0) {
    return (
      <div className="m-group">
        <p className="m-group-note">
          No projects open on this computer yet. Open a folder in luxebots on this computer to see
          it here.
        </p>
      </div>
    );
  }
  const projectTints = tints(snap.projects.map((row) => row.project));
  return (
    <ul className="m-group">
      {snap.projects.map((row): ReactNode => {
        const name = repoName(row.project);
        const tint = projectTints.get(row.project);
        return (
          <li key={row.project}>
            <button
              type="button"
              className="m-proj-row"
              aria-label={projectRowLabel(name, row.waiting, row.running)}
              onClick={(): void => props.onOpenProject(snap.machine.id, row.project)}
            >
              <span className="m-square" aria-hidden style={{ "--tint": tint } as CSSProperties}>
                {initials(row.project)}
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
  );
}

function MachineSection(props: {
  readonly snap: MachineSnapshot;
  readonly onEdit: (machine: Machine) => void;
  readonly onPair: (machine: Machine) => void;
  readonly onRetry: (machineId: string) => void;
  readonly onOpenProject: (machineId: string, repo: string) => void;
}): ReactNode {
  const { snap } = props;
  const headingId = `machine-${snap.machine.id}`;
  const needsPair = snap.offline_reason === "pair_required" || snap.machine.device_id === null;
  const isRevoked = !needsPair && snap.offline_reason === "revoked";
  const showSas = !needsPair && !isRevoked && snap.machine.sas !== null;
  const health = machineHealthMeta(snap, needsPair, isRevoked);

  return (
    <section className="m-section" aria-labelledby={headingId}>
      <div className={snap.health === "offline" ? "m-machine-head is-offline" : "m-machine-head"}>
        <h2 id={headingId}>{snap.machine.name}</h2>
        {showSas && (
          <code className="m-sas-pill" title="Verification code">
            {snap.machine.sas}
          </code>
        )}
        <span className={health.className}>
          <i className="m-health-dot" aria-hidden />
          {health.label}
        </span>
        <button
          type="button"
          className="btn-icon"
          aria-label={`Edit ${snap.machine.name}`}
          onClick={(): void => props.onEdit(snap.machine)}
        >
          <Icon name="pencil" />
        </button>
      </div>
      <MachineBody
        snap={snap}
        needsPair={needsPair}
        isRevoked={isRevoked}
        onEdit={props.onEdit}
        onPair={props.onPair}
        onRetry={props.onRetry}
        onOpenProject={props.onOpenProject}
      />
    </section>
  );
}

export default function FleetHub(props: FleetHubProps): ReactNode {
  const topUrgent = props.snapshot.total_waiting > 0 ? (props.snapshot.urgent[0] ?? null) : null;
  const extraUrgent = Math.max(0, props.snapshot.urgent.length - 1);
  const hasMachines = props.snapshot.machines.length > 0;
  const hasOnlineProject = props.snapshot.machines.some(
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
            aria-label={props.theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            onClick={props.onToggleTheme}
          >
            <Icon name={props.theme === "dark" ? "sun" : "moon"} />
          </button>
          <button
            type="button"
            className="btn-icon"
            aria-label="Refresh computers"
            disabled={props.refreshing}
            onClick={props.onRefresh}
          >
            <Icon name="refresh-cw" className={props.refreshing ? "icon-spin" : undefined} />
          </button>
          <button
            type="button"
            className="btn-icon"
            aria-label="Pair computer"
            onClick={props.onAddMachine}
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
            onClick={(): void => props.onOpenUrgent(topUrgent)}
          >
            <span className="urgent-copy">
              <strong>{count(props.snapshot.total_waiting, "approval")} waiting</strong>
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
            <button type="button" className="btn-accent" onClick={props.onAddMachine}>
              <Icon name="plus" />
              Pair computer
            </button>
          </section>
        ) : (
          props.snapshot.machines.map(
            (snap): ReactNode => (
              <MachineSection
                key={snap.machine.id}
                snap={snap}
                onEdit={props.onEditMachine}
                onPair={props.onPairMachine}
                onRetry={props.onRetryMachine}
                onOpenProject={props.onOpenProject}
              />
            ),
          )
        )}
      </main>

      {hasMachines && (
        <div className="m-foot-cta">
          <button
            type="button"
            className="btn-accent"
            disabled={!hasOnlineProject}
            onClick={props.onNewTask}
          >
            <Icon name="plus" />
            New task
          </button>
        </div>
      )}
    </div>
  );
}
