import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PairingPayload, SettingsStatus, StatusBody } from "../../src/core/wire.ts";
import { type CallResult, Latest } from "../../ui/src/api.ts";
import { tints } from "../../ui/src/project_tile.ts";
import ChatView from "./components/ChatView.tsx";
import FleetHub from "./components/FleetHub.tsx";
import Icon from "./components/Icon.tsx";
import MachineModal from "./components/MachineModal.tsx";
import PairScreen, { type PairedDeviceResult } from "./components/PairScreen.tsx";
import QuickDispatch, {
  type DispatchResult,
  type DispatchSubmission,
  type ScopedStatus,
} from "./components/QuickDispatch.tsx";
import TaskList from "./components/TaskList.tsx";
import { DispatchDefaults } from "./dispatch.ts";
import {
  buildFleetSnapshot,
  type FleetSnapshot,
  type MachineSnapshot,
  pairRequiredSnapshot,
  pollFleet,
  probeMachine,
  revokedSnapshot,
  type UrgentProject,
} from "./fleet.ts";
import { IndexedDbKeyVault } from "./keystore.ts";
import { type KeyValueStore, type Machine, MachineStore } from "./machines.ts";
import { formatHash, type MobileRoute, parseHash } from "./nav.ts";
import { capturePairFromHash, isDeviceRevokedMessage } from "./pair.ts";
import { ProjectSession, type SessionState } from "./session.ts";
import {
  E2eTransport,
  type MachineTransport,
  type StreamHandlers,
  type TransportRequest,
} from "./transport.ts";

const THEME_STORAGE_KEY = "theme-pick";
const FLEET_POLL_MS = 10_000;

export type Theme = "dark" | "light";

export interface AppProps {
  readonly initialTheme?: Theme;
}

type ModalState =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly machine: Machine; readonly initialMode: "edit" | "pair" };

interface PendingPairState {
  readonly key: number;
  readonly payload: PairingPayload | null;
}

function createStorageAdapter(): KeyValueStore {
  const fallback = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return fallback.get(key) ?? null;
      }
    },
    setItem(key: string, value: string): void {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        fallback.set(key, value);
      }
    },
  };
}

function readStoredTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function applyThemeToDocument(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = theme === "light" ? "#e2ddd1" : "#161513";
}

function initialSnapshotFor(
  machine: Machine,
  revokedDevices: ReadonlyMap<string, string>,
): MachineSnapshot {
  if (machine.device_id === null) return pairRequiredSnapshot(machine, 0);
  if (revokedDevices.get(machine.id) === machine.device_id) return revokedSnapshot(machine, 0);
  return {
    machine,
    health: "checking",
    offline_reason: null,
    error: null,
    status: null,
    projects: [],
    updated_at: 0,
  };
}

function checkingSnapshotFor(
  machines: readonly Machine[],
  revokedDevices: ReadonlyMap<string, string>,
): FleetSnapshot {
  return buildFleetSnapshot(machines.map((machine) => initialSnapshotFor(machine, revokedDevices)));
}

function observeRevocation(inner: MachineTransport, onRevoked: () => void): MachineTransport {
  return {
    machine: inner.machine,
    async request<T>(req: TransportRequest): Promise<CallResult<T>> {
      const res = await inner.request<T>(req);
      if (!res.ok && res.status === 401 && isDeviceRevokedMessage(res.error)) onRevoked();
      return res;
    },
    async blob(path: string, repo?: string, signal?: AbortSignal): Promise<CallResult<Blob>> {
      const res = await inner.blob(path, repo, signal);
      if (!res.ok && res.status === 401 && isDeviceRevokedMessage(res.error)) onRevoked();
      return res;
    },
    stream(repo: string, handlers: StreamHandlers): () => void {
      return inner.stream(repo, {
        ...handlers,
        onError(err: string): void {
          if (isDeviceRevokedMessage(err)) onRevoked();
          handlers.onError?.(err);
        },
      });
    },
  };
}

function isMachineBlocked(machine: Machine, revokedDevices: ReadonlyMap<string, string>): boolean {
  return machine.device_id === null || revokedDevices.get(machine.id) === machine.device_id;
}

function MissingMachineScreen(props: { readonly onBack: () => void }): ReactNode {
  return (
    <div className="m-screen">
      <header className="m-head with-back">
        <button
          type="button"
          className="btn-icon"
          aria-label="Back to computers"
          onClick={props.onBack}
        >
          <Icon name="chevron-left" />
        </button>
        <div className="m-head-title">
          <h1>Computer not found</h1>
        </div>
      </header>
      <main className="m-body">
        <section className="m-empty">
          <h2>This computer is not saved on this phone</h2>
          <p>It may have been removed or this link points to another device.</p>
          <button type="button" className="btn-accent" onClick={props.onBack}>
            Back to computers
          </button>
        </section>
      </main>
    </div>
  );
}

function UnusableMachineScreen(props: {
  readonly machine: Machine;
  readonly revoked: boolean;
  readonly onPair: () => void;
  readonly onBack: () => void;
}): ReactNode {
  return (
    <div className="m-screen">
      <header className="m-head with-back">
        <button
          type="button"
          className="btn-icon"
          aria-label="Back to computers"
          onClick={props.onBack}
        >
          <Icon name="chevron-left" />
        </button>
        <div className="m-head-title">
          <h1>{props.machine.name}</h1>
          <span className="m-head-sub">{props.revoked ? "Device revoked" : "Pair required"}</span>
        </div>
      </header>
      <main className="m-body">
        <section className="m-empty">
          <h2>{props.revoked ? "Device revoked — pair again" : "Pair this computer"}</h2>
          <p>
            {props.revoked
              ? "This phone was revoked on your computer. Scan a fresh QR code or paste a new pairing link to reconnect."
              : "Pair this phone for end-to-end encryption before opening projects on this computer."}
          </p>
          <div className="m-pair-acts">
            <button type="button" className="btn-accent" onClick={props.onPair}>
              <Icon name="plug" />
              Pair computer
            </button>
            <button type="button" className="btn-ghost" onClick={props.onBack}>
              Back to computers
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}

function ConnectingScreen(props: {
  readonly machineName: string;
  readonly onBack: () => void;
}): ReactNode {
  return (
    <div className="m-screen">
      <header className="m-head with-back">
        <button
          type="button"
          className="btn-icon"
          aria-label="Back to computers"
          onClick={props.onBack}
        >
          <Icon name="chevron-left" />
        </button>
        <div className="m-head-title">
          <h1>Connecting…</h1>
          <span className="m-head-sub">{props.machineName}</span>
        </div>
      </header>
      <main className="m-body">
        <div className="m-group">
          <p className="m-group-note">Opening project…</p>
        </div>
      </main>
    </div>
  );
}

function useVisualViewportHeight(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const sync = (): void => {
      document.documentElement.style.setProperty("--vvh", `${Math.round(viewport.height)}px`);
    };
    sync();
    viewport.addEventListener("resize", sync);
    viewport.addEventListener("scroll", sync);
    return (): void => {
      viewport.removeEventListener("resize", sync);
      viewport.removeEventListener("scroll", sync);
      document.documentElement.style.removeProperty("--vvh");
    };
  }, []);
}

function useFleetBackgroundPoll(
  refreshFleet: () => Promise<void>,
  activeSessionRef: { readonly current: ProjectSession | null },
): void {
  useEffect(() => {
    let timer: number | null = null;
    const startPolling = (): void => {
      if (timer !== null || document.hidden) return;
      timer = window.setInterval((): void => {
        if (!document.hidden) void refreshFleet();
      }, FLEET_POLL_MS);
    };
    const stopPolling = (): void => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const reconnectIfNeeded = (): void => {
      const session = activeSessionRef.current;
      if (session && session.getState().streamState === "reconnecting") session.reconnectNow();
    };
    const onVisibilityChange = (): void => {
      if (document.hidden) stopPolling();
      else {
        void refreshFleet();
        startPolling();
        reconnectIfNeeded();
      }
    };
    const onOnline = (): void => {
      void refreshFleet();
      reconnectIfNeeded();
    };

    startPolling();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    return (): void => {
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
    };
  }, [refreshFleet, activeSessionRef]);
}

function mergeProbedFleet(
  current: readonly Machine[],
  prev: FleetSnapshot,
  probed: FleetSnapshot,
  immediateById: ReadonlyMap<string, MachineSnapshot>,
  revokedDevices: ReadonlyMap<string, string>,
  machineProbeSeq: ReadonlyMap<string, number>,
  seq: number,
): FleetSnapshot {
  const probedById = new Map(probed.machines.map((snap) => [snap.machine.id, snap]));
  const prevById = new Map(prev.machines.map((snap) => [snap.machine.id, snap]));
  const merged = current.map((machine): MachineSnapshot => {
    if (machine.device_id === null) return pairRequiredSnapshot(machine);
    if (revokedDevices.get(machine.id) === machine.device_id) return revokedSnapshot(machine);
    const latestSeq = machineProbeSeq.get(machine.id) ?? 0;
    const fresh = probedById.get(machine.id) ?? immediateById.get(machine.id);
    if (latestSeq > seq) {
      return prevById.get(machine.id) ?? fresh ?? pairRequiredSnapshot(machine);
    }
    return fresh ?? prevById.get(machine.id) ?? pairRequiredSnapshot(machine);
  });
  return buildFleetSnapshot(merged);
}

function ProjectOrChatScreen(props: {
  readonly route: Extract<MobileRoute, { kind: "project" | "chat" }>;
  readonly activeMachine: Machine | null;
  readonly activeMachineUsable: boolean;
  readonly activeMachineRevoked: boolean;
  readonly activeSession: ProjectSession | null;
  readonly sessionState: SessionState | null;
  readonly activeProjectTint: string | undefined;
  readonly onNavigate: (next: MobileRoute) => void;
  readonly onOpenPair: (machine: Machine) => void;
}): ReactNode {
  const { route, activeMachine, activeSession, sessionState } = props;
  if (!activeMachine) {
    return <MissingMachineScreen onBack={(): void => props.onNavigate({ kind: "fleet" })} />;
  }
  if (!props.activeMachineUsable) {
    return (
      <UnusableMachineScreen
        machine={activeMachine}
        revoked={props.activeMachineRevoked}
        onPair={(): void => props.onOpenPair(activeMachine)}
        onBack={(): void => props.onNavigate({ kind: "fleet" })}
      />
    );
  }
  const sessionMatches =
    activeSession !== null &&
    sessionState !== null &&
    sessionState.machineId === activeMachine.id &&
    sessionState.repo === route.repo;
  if (!sessionMatches || !sessionState || !activeSession) {
    return (
      <ConnectingScreen
        machineName={activeMachine.name}
        onBack={(): void => props.onNavigate({ kind: "fleet" })}
      />
    );
  }
  if (route.kind === "project") {
    return (
      <TaskList
        machine={activeMachine}
        repo={route.repo}
        tint={props.activeProjectTint}
        chats={sessionState.chats}
        slips={sessionState.slips}
        features={sessionState.features}
        running={sessionState.running}
        streamState={sessionState.streamState}
        loading={sessionState.status === null && sessionState.error === null}
        error={sessionState.error}
        onBack={(): void => props.onNavigate({ kind: "fleet" })}
        onOpenChat={(chatId: string): void =>
          props.onNavigate({
            kind: "chat",
            machineId: activeMachine.id,
            repo: route.repo,
            chat: chatId,
          })
        }
        onNewTask={(): void =>
          props.onNavigate({ kind: "dispatch", machineId: activeMachine.id, repo: route.repo })
        }
        onRefresh={(): void => void activeSession.refreshLists()}
      />
    );
  }
  return (
    <ChatView
      key={`${activeMachine.id}:${route.repo}:${route.chat}`}
      machine={activeMachine}
      session={activeSession}
      state={sessionState}
      chatId={route.chat}
      onBack={(): void =>
        props.onNavigate({ kind: "project", machineId: activeMachine.id, repo: route.repo })
      }
    />
  );
}

function useFleetTransports(
  machines: readonly Machine[],
  machinesRef: { readonly current: readonly Machine[] },
  revokedDevicesRef: { current: ReadonlyMap<string, string> },
  setRevokedDevices: (next: ReadonlyMap<string, string>) => void,
  setFleet: (updater: (prev: FleetSnapshot) => FleetSnapshot) => void,
  probeSeqRef: { current: number },
  machineProbeSeqRef: { readonly current: Map<string, number> },
  vault: IndexedDbKeyVault,
): {
  readonly transportsRef: { readonly current: Map<string, MachineTransport> };
  readonly getTransport: (machine: Machine) => MachineTransport;
} {
  const transportsRef = useRef(new Map<string, MachineTransport>());

  const handleMachineRevoked = useCallback(
    (machine: Machine): void => {
      const revokedId = machine.device_id;
      if (revokedId === null) return;
      const current = machinesRef.current.find((item) => item.id === machine.id);
      if (!current || current.device_id !== revokedId) return;
      if (revokedDevicesRef.current.get(machine.id) === revokedId) return;

      const nextRevoked = new Map(revokedDevicesRef.current);
      nextRevoked.set(machine.id, revokedId);
      revokedDevicesRef.current = nextRevoked;
      setRevokedDevices(nextRevoked);

      void vault.remove(revokedId).catch((): undefined => undefined);
      transportsRef.current.delete(machine.id);
      machineProbeSeqRef.current.set(machine.id, ++probeSeqRef.current);
      setFleet((prev) =>
        buildFleetSnapshot(
          prev.machines.map((snap) =>
            snap.machine.id === machine.id ? revokedSnapshot(snap.machine) : snap,
          ),
        ),
      );
    },
    [
      vault,
      machinesRef,
      revokedDevicesRef,
      setRevokedDevices,
      setFleet,
      probeSeqRef,
      machineProbeSeqRef,
    ],
  );

  const getTransport = useCallback(
    (machine: Machine): MachineTransport => {
      const existing = transportsRef.current.get(machine.id);
      if (
        existing &&
        existing.machine.url === machine.url &&
        existing.machine.name === machine.name &&
        existing.machine.device_id === machine.device_id &&
        existing.machine.sas === machine.sas
      ) {
        return existing;
      }
      const fresh = observeRevocation(new E2eTransport({ machine, vault }), (): void =>
        handleMachineRevoked(machine),
      );
      transportsRef.current.set(machine.id, fresh);
      return fresh;
    },
    [vault, handleMachineRevoked],
  );

  useEffect(() => {
    const liveIds = new Set(machines.map((machine) => machine.id));
    for (const id of transportsRef.current.keys()) {
      if (!liveIds.has(id)) transportsRef.current.delete(id);
    }
  }, [machines]);

  return { transportsRef, getTransport };
}

function partitionMachinesForProbe(
  current: readonly Machine[],
  revokedDevices: ReadonlyMap<string, string>,
): {
  readonly toProbe: readonly Machine[];
  readonly immediateById: ReadonlyMap<string, MachineSnapshot>;
} {
  const toProbe: Machine[] = [];
  const immediateById = new Map<string, MachineSnapshot>();
  for (const machine of current) {
    if (machine.device_id === null) immediateById.set(machine.id, pairRequiredSnapshot(machine));
    else if (revokedDevices.get(machine.id) === machine.device_id) {
      immediateById.set(machine.id, revokedSnapshot(machine));
    } else {
      toProbe.push(machine);
    }
  }
  return { toProbe, immediateById };
}

function reconcileFleetSnapshots(
  prev: FleetSnapshot,
  machines: readonly Machine[],
  revokedDevices: ReadonlyMap<string, string>,
): FleetSnapshot {
  const byId = new Map(prev.machines.map((snap) => [snap.machine.id, snap]));
  const nextSnaps = machines.map((machine): MachineSnapshot => {
    if (machine.device_id === null) return pairRequiredSnapshot(machine);
    if (revokedDevices.get(machine.id) === machine.device_id) return revokedSnapshot(machine);
    const existing = byId.get(machine.id);
    if (
      existing &&
      existing.machine.url === machine.url &&
      existing.machine.device_id === machine.device_id
    ) {
      return { ...existing, machine };
    }
    return initialSnapshotFor(machine, revokedDevices);
  });
  return buildFleetSnapshot(nextSnaps);
}

function useFleetProbing(
  machines: readonly Machine[],
  machinesRef: { readonly current: readonly Machine[] },
  revokedDevicesRef: { readonly current: ReadonlyMap<string, string> },
  setFleet: (updater: FleetSnapshot | ((prev: FleetSnapshot) => FleetSnapshot)) => void,
  probeSeqRef: { current: number },
  machineProbeSeqRef: { readonly current: Map<string, number> },
  getTransport: (machine: Machine) => MachineTransport,
  openPairModalFor: (machine: Machine | null) => void,
): {
  readonly refreshing: boolean;
  readonly refreshFleet: () => Promise<void>;
  readonly retryMachine: (machineId: string) => Promise<void>;
} {
  const [refreshing, setRefreshing] = useState(false);
  const fleetGateRef = useRef(new Latest());

  const refreshFleet = useCallback(async (): Promise<void> => {
    const current = machinesRef.current;
    const live = fleetGateRef.current.start();
    const seq = ++probeSeqRef.current;
    for (const machine of current) machineProbeSeqRef.current.set(machine.id, seq);
    if (current.length === 0) {
      setFleet(buildFleetSnapshot([]));
      setRefreshing(false);
      return;
    }

    const { toProbe, immediateById } = partitionMachinesForProbe(
      current,
      revokedDevicesRef.current,
    );
    if (toProbe.length === 0) {
      setFleet(
        buildFleetSnapshot(
          current.map((machine) => immediateById.get(machine.id) ?? pairRequiredSnapshot(machine)),
        ),
      );
      setRefreshing(false);
      return;
    }

    setRefreshing(true);
    const snap = await pollFleet(toProbe.map((machine) => getTransport(machine)));
    if (!live()) return;
    setFleet((prev) =>
      mergeProbedFleet(
        current,
        prev,
        snap,
        immediateById,
        revokedDevicesRef.current,
        machineProbeSeqRef.current,
        seq,
      ),
    );
    setRefreshing(false);
  }, [getTransport, machinesRef, revokedDevicesRef, setFleet, probeSeqRef, machineProbeSeqRef]);

  useEffect(() => {
    setFleet((prev) => reconcileFleetSnapshots(prev, machines, revokedDevicesRef.current));
    void refreshFleet();
  }, [machines, refreshFleet, revokedDevicesRef, setFleet]);

  const retryMachine = useCallback(
    async (machineId: string): Promise<void> => {
      const target = machinesRef.current.find((machine) => machine.id === machineId);
      if (!target) return;
      if (isMachineBlocked(target, revokedDevicesRef.current)) {
        openPairModalFor(target);
        return;
      }

      const seq = ++probeSeqRef.current;
      machineProbeSeqRef.current.set(machineId, seq);
      setFleet((prev) =>
        buildFleetSnapshot(
          prev.machines.map((snap) =>
            snap.machine.id === machineId
              ? { ...snap, health: "checking", offline_reason: null, error: null }
              : snap,
          ),
        ),
      );

      const probed = await probeMachine(getTransport(target));
      if (machineProbeSeqRef.current.get(machineId) !== seq) return;
      if (
        !machinesRef.current.some(
          (item) =>
            item.id === machineId && item.url === target.url && item.device_id === target.device_id,
        )
      ) {
        return;
      }
      setFleet((prev) =>
        buildFleetSnapshot(
          prev.machines.map((snap) => (snap.machine.id === machineId ? probed : snap)),
        ),
      );
    },
    [
      getTransport,
      openPairModalFor,
      machinesRef,
      revokedDevicesRef,
      setFleet,
      probeSeqRef,
      machineProbeSeqRef,
    ],
  );

  return { refreshing, refreshFleet, retryMachine };
}

function useMachineFleet(
  machineStore: MachineStore,
  vault: IndexedDbKeyVault,
  openPairModalFor: (machine: Machine | null) => void,
  onMachineRemoved: (id: string) => void,
): {
  readonly machines: readonly Machine[];
  readonly machinesRef: { readonly current: readonly Machine[] };
  readonly revokedDevices: ReadonlyMap<string, string>;
  readonly revokedDevicesRef: { readonly current: ReadonlyMap<string, string> };
  readonly fleet: FleetSnapshot;
  readonly refreshing: boolean;
  readonly getTransport: (machine: Machine) => MachineTransport;
  readonly refreshFleet: () => Promise<void>;
  readonly retryMachine: (machineId: string) => Promise<void>;
  readonly handlePaired: (result: PairedDeviceResult) => void;
  readonly handleRenameMachine: (id: string, name: string) => void;
  readonly handleRemoveMachine: (id: string) => void;
} {
  const [machines, setMachines] = useState<readonly Machine[]>((): readonly Machine[] =>
    machineStore.list(),
  );
  const [revokedDevices, setRevokedDevices] = useState<ReadonlyMap<string, string>>(
    (): ReadonlyMap<string, string> => new Map(),
  );
  const [fleet, setFleet] = useState<FleetSnapshot>(
    (): FleetSnapshot => checkingSnapshotFor(machines, new Map()),
  );

  const machinesRef = useRef(machines);
  machinesRef.current = machines;
  const revokedDevicesRef = useRef(revokedDevices);
  revokedDevicesRef.current = revokedDevices;
  const probeSeqRef = useRef(0);
  const machineProbeSeqRef = useRef(new Map<string, number>());

  const { transportsRef, getTransport } = useFleetTransports(
    machines,
    machinesRef,
    revokedDevicesRef,
    setRevokedDevices,
    setFleet,
    probeSeqRef,
    machineProbeSeqRef,
    vault,
  );
  const { refreshing, refreshFleet, retryMachine } = useFleetProbing(
    machines,
    machinesRef,
    revokedDevicesRef,
    setFleet,
    probeSeqRef,
    machineProbeSeqRef,
    getTransport,
    openPairModalFor,
  );

  const clearRevokedEntry = useCallback((id: string): void => {
    if (!revokedDevicesRef.current.has(id)) return;
    const nextRevoked = new Map(revokedDevicesRef.current);
    nextRevoked.delete(id);
    revokedDevicesRef.current = nextRevoked;
    setRevokedDevices(nextRevoked);
  }, []);

  const handlePaired = useCallback(
    (result: PairedDeviceResult): void => {
      const existing = machinesRef.current.find((machine) => machine.url === result.url);
      if (existing?.device_id && existing.device_id !== result.device_id) {
        void vault.remove(existing.device_id).catch((): undefined => undefined);
      }
      const saved = machineStore.upsertPaired({
        url: result.url,
        name: existing?.name || result.host,
        device_id: result.device_id,
        sas: result.sas,
      });
      clearRevokedEntry(saved.id);
      transportsRef.current.delete(saved.id);
      const nextMachines = machineStore.list();
      machinesRef.current = nextMachines;
      setMachines(nextMachines);
    },
    [machineStore, vault, clearRevokedEntry, transportsRef],
  );

  const handleRenameMachine = useCallback(
    (id: string, name: string): void => {
      machineStore.rename(id, name);
      setMachines(machineStore.list());
    },
    [machineStore],
  );

  const handleRemoveMachine = useCallback(
    (id: string): void => {
      const existing = machinesRef.current.find((machine) => machine.id === id);
      machineStore.remove(id);
      if (existing?.device_id) {
        void vault.remove(existing.device_id).catch((): undefined => undefined);
      }
      transportsRef.current.delete(id);
      clearRevokedEntry(id);
      const nextMachines = machineStore.list();
      machinesRef.current = nextMachines;
      setMachines(nextMachines);
      onMachineRemoved(id);
    },
    [machineStore, vault, clearRevokedEntry, transportsRef, onMachineRemoved],
  );

  return {
    machines,
    machinesRef,
    revokedDevices,
    revokedDevicesRef,
    fleet,
    refreshing,
    getTransport,
    refreshFleet,
    retryMachine,
    handlePaired,
    handleRenameMachine,
    handleRemoveMachine,
  };
}

function useActiveProjectSession(
  route: MobileRoute,
  machines: readonly Machine[],
  fleet: FleetSnapshot,
  revokedDevices: ReadonlyMap<string, string>,
  getTransport: (machine: Machine) => MachineTransport,
): {
  readonly activeMachine: Machine | null;
  readonly activeMachineUsable: boolean;
  readonly activeMachineRevoked: boolean;
  readonly activeSession: ProjectSession | null;
  readonly activeSessionRef: { readonly current: ProjectSession | null };
  readonly sessionState: SessionState | null;
  readonly activeProjectTint: string | undefined;
} {
  const [activeSession, setActiveSession] = useState<ProjectSession | null>(null);
  const [sessionState, setSessionState] = useState<SessionState | null>(null);
  const activeSessionRef = useRef<ProjectSession | null>(null);
  activeSessionRef.current = activeSession;

  const routeMachineId = route.kind === "project" || route.kind === "chat" ? route.machineId : null;
  const routeRepo = route.kind === "project" || route.kind === "chat" ? route.repo : null;
  const routeChat = route.kind === "chat" ? route.chat : null;

  const activeMachine = useMemo(
    (): Machine | null =>
      routeMachineId ? (machines.find((machine) => machine.id === routeMachineId) ?? null) : null,
    [machines, routeMachineId],
  );
  const activeMachineSnap = useMemo(
    (): MachineSnapshot | null =>
      activeMachine
        ? (fleet.machines.find((snap) => snap.machine.id === activeMachine.id) ?? null)
        : null,
    [fleet.machines, activeMachine],
  );
  const activeMachineRevoked =
    activeMachine !== null &&
    ((activeMachine.device_id !== null &&
      revokedDevices.get(activeMachine.id) === activeMachine.device_id) ||
      activeMachineSnap?.offline_reason === "revoked");
  const activeMachineNeedsPair =
    activeMachine !== null &&
    (activeMachine.device_id === null || activeMachineSnap?.offline_reason === "pair_required");
  const activeMachineUsable =
    activeMachine !== null && !activeMachineNeedsPair && !activeMachineRevoked;

  useEffect(() => {
    if (!activeMachine || !activeMachineUsable || !routeRepo) {
      setActiveSession(null);
      setSessionState(null);
      return;
    }

    let disposed = false;
    const session = new ProjectSession({
      transport: getTransport(activeMachine),
      repo: routeRepo,
      onState: (next: SessionState): void => {
        if (!disposed) setSessionState(next);
      },
    });
    setActiveSession(session);
    setSessionState(session.getState());
    void session.open();
    return (): void => {
      disposed = true;
      session.close();
    };
  }, [activeMachine, activeMachineUsable, routeRepo, getTransport]);

  useEffect(() => {
    if (activeSession) void activeSession.selectChat(routeChat);
  }, [activeSession, routeChat]);

  const activeProjectTint = useMemo((): string | undefined => {
    if (!routeMachineId || !routeRepo) return undefined;
    const snap = fleet.machines.find((item) => item.machine.id === routeMachineId);
    const repos = snap?.projects.map((row) => row.project) ?? [routeRepo];
    return tints(repos.includes(routeRepo) ? repos : [...repos, routeRepo]).get(routeRepo);
  }, [fleet.machines, routeMachineId, routeRepo]);

  return {
    activeMachine,
    activeMachineUsable,
    activeMachineRevoked,
    activeSession,
    activeSessionRef,
    sessionState,
    activeProjectTint,
  };
}

function useAppDispatch(
  route: MobileRoute,
  machinesRef: { readonly current: readonly Machine[] },
  revokedDevicesRef: { readonly current: ReadonlyMap<string, string> },
  getTransport: (machine: Machine) => MachineTransport,
  navigate: (next: MobileRoute, replace?: boolean) => void,
  refreshFleet: () => Promise<void>,
  lastViewRouteRef: { readonly current: MobileRoute },
): {
  readonly dispatchStatus: ScopedStatus | null;
  readonly dispatchSettings: SettingsStatus | null;
  readonly handleDispatchTargetChange: (machineId: string, repo: string) => void;
  readonly handleDispatch: (submission: DispatchSubmission) => Promise<DispatchResult>;
  readonly handleCloseDispatch: () => void;
} {
  const [dispatchStatus, setDispatchStatus] = useState<ScopedStatus | null>(null);
  const [dispatchSettings, setDispatchSettings] = useState<SettingsStatus | null>(null);
  const dispatchMetaGateRef = useRef(new Latest());

  const handleDispatchTargetChange = useCallback(
    (machineId: string, repo: string): void => {
      const live = dispatchMetaGateRef.current.start();
      setDispatchStatus(null);
      setDispatchSettings(null);
      const target = machinesRef.current.find((machine) => machine.id === machineId);
      if (!target || isMachineBlocked(target, revokedDevicesRef.current)) return;

      const transport = getTransport(target);
      void Promise.all([
        transport.request<StatusBody>({ method: "GET", path: "/api/status", repo }),
        transport.request<SettingsStatus>({ method: "GET", path: "/api/settings" }),
      ]).then(([statusRes, settingsRes]): void => {
        if (!live()) return;
        setDispatchStatus(statusRes.ok ? { machineId, status: statusRes.body } : null);
        setDispatchSettings(settingsRes.ok ? settingsRes.body : null);
      });
    },
    [getTransport, machinesRef, revokedDevicesRef],
  );

  useEffect(() => {
    if (route.kind !== "dispatch") {
      dispatchMetaGateRef.current.start();
      setDispatchStatus(null);
      setDispatchSettings(null);
    }
  }, [route.kind]);

  const handleDispatch = useCallback(
    async (submission: DispatchSubmission): Promise<DispatchResult> => {
      const target = machinesRef.current.find((machine) => machine.id === submission.machineId);
      if (!target) return { ok: false, error: "Selected computer was removed." };
      if (target.device_id === null) {
        return { ok: false, error: "Pair this computer before sending tasks." };
      }
      if (revokedDevicesRef.current.get(target.id) === target.device_id) {
        return { ok: false, error: "Device revoked — pair again." };
      }

      const res = await getTransport(target).request<{ ok: true }>({
        method: "POST",
        path: "/api/lobby",
        repo: submission.repo,
        body: submission.body,
      });
      if (!res.ok) return { ok: false, error: res.error };

      navigate({
        kind: "chat",
        machineId: submission.machineId,
        repo: submission.repo,
        chat: submission.chat,
      });
      void refreshFleet();
      return { ok: true };
    },
    [getTransport, machinesRef, revokedDevicesRef, navigate, refreshFleet],
  );

  const handleCloseDispatch = useCallback((): void => {
    if (route.kind === "dispatch" && route.machineId && route.repo) {
      navigate({ kind: "project", machineId: route.machineId, repo: route.repo });
      return;
    }
    const prev = lastViewRouteRef.current;
    navigate(prev.kind === "dispatch" ? { kind: "fleet" } : prev);
  }, [route, navigate, lastViewRouteRef]);

  return {
    dispatchStatus,
    dispatchSettings,
    handleDispatchTargetChange,
    handleDispatch,
    handleCloseDispatch,
  };
}

function useHashRouting(setModal: (value: ModalState | null) => void): {
  readonly route: MobileRoute;
  readonly pendingPair: PendingPairState | null;
  readonly lastViewRouteRef: { readonly current: MobileRoute };
  readonly navigate: (next: MobileRoute, replace?: boolean) => void;
  readonly openPairPayload: (payload: PairingPayload) => void;
  readonly clearPendingPair: () => void;
} {
  const [initialHash] = useState(() => capturePairFromHash(window.location.hash));
  const [route, setRoute] = useState<MobileRoute>((): MobileRoute => initialHash.route);
  const [pendingPair, setPendingPair] = useState<PendingPairState | null>(
    (): PendingPairState | null =>
      initialHash.pendingPair ? { key: 1, payload: initialHash.pendingPair.payload } : null,
  );
  const lastViewRouteRef = useRef<MobileRoute>({ kind: "fleet" });
  const pairKeyRef = useRef(1);

  useLayoutEffect(() => {
    if (parseHash(window.location.hash).kind === "pair_reserved") {
      window.history.replaceState(null, "", "#/");
    }
  }, []);

  useEffect(() => {
    if (route.kind !== "dispatch") lastViewRouteRef.current = route;
  }, [route]);

  useEffect(() => {
    const onHashChange = (): void => {
      const captured = capturePairFromHash(window.location.hash);
      if (captured.shouldScrub) {
        window.history.replaceState(null, "", "#/");
        setModal(null);
        setPendingPair({
          key: ++pairKeyRef.current,
          payload: captured.pendingPair?.payload ?? null,
        });
        setRoute({ kind: "fleet" });
        return;
      }
      setRoute(captured.route);
    };
    window.addEventListener("hashchange", onHashChange);
    return (): void => window.removeEventListener("hashchange", onHashChange);
  }, [setModal]);

  const navigate = useCallback((next: MobileRoute, replace = false): void => {
    const targetHash = formatHash(next);
    if (replace) window.history.replaceState(null, "", targetHash);
    else if (window.location.hash !== targetHash) window.location.hash = targetHash;
    setRoute(next);
  }, []);

  const openPairPayload = useCallback(
    (payload: PairingPayload): void => {
      setModal(null);
      setPendingPair({ key: ++pairKeyRef.current, payload });
    },
    [setModal],
  );

  const clearPendingPair = useCallback((): void => setPendingPair(null), []);

  return { route, pendingPair, lastViewRouteRef, navigate, openPairPayload, clearPendingPair };
}

function AppScreenView(props: {
  readonly routing: ReturnType<typeof useHashRouting>;
  readonly fleetCtrl: ReturnType<typeof useMachineFleet>;
  readonly active: ReturnType<typeof useActiveProjectSession>;
  readonly dispatchCtrl: ReturnType<typeof useAppDispatch>;
  readonly vault: IndexedDbKeyVault;
  readonly dispatchDefaults: DispatchDefaults;
  readonly theme: Theme;
  readonly onToggleTheme: () => void;
  readonly onOpenModal: (next: ModalState) => void;
  readonly onOpenPair: (machine: Machine | null) => void;
  readonly onOpenProject: (machineId: string, repo: string) => void;
  readonly onOpenUrgent: (urgent: UrgentProject) => void;
}): ReactNode {
  const { routing, fleetCtrl, active, dispatchCtrl } = props;
  if (routing.pendingPair !== null) {
    return (
      <PairScreen
        key={routing.pendingPair.key}
        payload={routing.pendingPair.payload}
        vault={props.vault}
        onPaired={fleetCtrl.handlePaired}
        onOpenProjects={(): void => {
          routing.clearPendingPair();
          routing.navigate({ kind: "fleet" }, true);
        }}
        onPasteLink={(): void => {
          routing.clearPendingPair();
          props.onOpenModal({ kind: "add" });
        }}
        onCancel={(): void => {
          routing.clearPendingPair();
          routing.navigate({ kind: "fleet" }, true);
        }}
      />
    );
  }
  if (routing.route.kind === "dispatch") {
    return (
      <QuickDispatch
        fleet={fleetCtrl.fleet}
        initialMachineId={routing.route.machineId}
        initialRepo={routing.route.repo}
        status={dispatchCtrl.dispatchStatus}
        settings={dispatchCtrl.dispatchSettings}
        defaults={props.dispatchDefaults}
        onTargetChange={dispatchCtrl.handleDispatchTargetChange}
        onDispatch={dispatchCtrl.handleDispatch}
        onClose={dispatchCtrl.handleCloseDispatch}
      />
    );
  }
  if (routing.route.kind === "project" || routing.route.kind === "chat") {
    return (
      <ProjectOrChatScreen
        route={routing.route}
        activeMachine={active.activeMachine}
        activeMachineUsable={active.activeMachineUsable}
        activeMachineRevoked={active.activeMachineRevoked}
        activeSession={active.activeSession}
        sessionState={active.sessionState}
        activeProjectTint={active.activeProjectTint}
        onNavigate={routing.navigate}
        onOpenPair={props.onOpenPair}
      />
    );
  }
  return (
    <FleetHub
      snapshot={fleetCtrl.fleet}
      theme={props.theme}
      refreshing={fleetCtrl.refreshing}
      onToggleTheme={props.onToggleTheme}
      onRefresh={(): void => void fleetCtrl.refreshFleet()}
      onAddMachine={(): void => props.onOpenModal({ kind: "add" })}
      onEditMachine={(machine: Machine): void =>
        props.onOpenModal({ kind: "edit", machine, initialMode: "edit" })
      }
      onPairMachine={(machine: Machine): void => props.onOpenPair(machine)}
      onRetryMachine={(id: string): void => void fleetCtrl.retryMachine(id)}
      onOpenProject={props.onOpenProject}
      onOpenUrgent={props.onOpenUrgent}
      onNewTask={(): void => routing.navigate({ kind: "dispatch", machineId: null, repo: null })}
    />
  );
}

export default function App(props: AppProps): ReactNode {
  const storage = useMemo((): KeyValueStore => createStorageAdapter(), []);
  const vault = useMemo((): IndexedDbKeyVault => new IndexedDbKeyVault(), []);
  const machineStore = useMemo((): MachineStore => new MachineStore(storage), [storage]);
  const dispatchDefaults = useMemo(
    (): DispatchDefaults => new DispatchDefaults(storage),
    [storage],
  );

  const [theme, setTheme] = useState<Theme>((): Theme => props.initialTheme ?? readStoredTheme());
  const [modal, setModal] = useState<ModalState | null>(null);
  const routing = useHashRouting(setModal);

  useEffect(() => applyThemeToDocument(theme), [theme]);
  useVisualViewportHeight();

  const toggleTheme = useCallback((): void => {
    setTheme((prev): Theme => {
      const next: Theme = prev === "dark" ? "light" : "dark";
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        return next;
      }
      return next;
    });
  }, []);

  const openPairModalFor = useCallback((machine: Machine | null): void => {
    setModal(machine ? { kind: "edit", machine, initialMode: "pair" } : { kind: "add" });
  }, []);

  const routeMachineId =
    routing.route.kind === "project" || routing.route.kind === "chat"
      ? routing.route.machineId
      : null;

  const onMachineRemoved = useCallback(
    (id: string): void => {
      if (routeMachineId === id) routing.navigate({ kind: "fleet" }, true);
    },
    [routeMachineId, routing],
  );

  const fleetCtrl = useMachineFleet(machineStore, vault, openPairModalFor, onMachineRemoved);
  const active = useActiveProjectSession(
    routing.route,
    fleetCtrl.machines,
    fleetCtrl.fleet,
    fleetCtrl.revokedDevices,
    fleetCtrl.getTransport,
  );
  useFleetBackgroundPoll(fleetCtrl.refreshFleet, active.activeSessionRef);

  const dispatchCtrl = useAppDispatch(
    routing.route,
    fleetCtrl.machinesRef,
    fleetCtrl.revokedDevicesRef,
    fleetCtrl.getTransport,
    routing.navigate,
    fleetCtrl.refreshFleet,
    routing.lastViewRouteRef,
  );

  const handleOpenProject = useCallback(
    (machineId: string, repo: string): void => {
      const target = fleetCtrl.machinesRef.current.find((machine) => machine.id === machineId);
      if (!target || isMachineBlocked(target, fleetCtrl.revokedDevicesRef.current)) {
        if (target) openPairModalFor(target);
        return;
      }
      routing.navigate({ kind: "project", machineId, repo });
    },
    [fleetCtrl.machinesRef, fleetCtrl.revokedDevicesRef, openPairModalFor, routing],
  );

  const handleOpenUrgent = useCallback(
    (urgent: UrgentProject): void => handleOpenProject(urgent.machine_id, urgent.repo),
    [handleOpenProject],
  );

  return (
    <>
      <AppScreenView
        routing={routing}
        fleetCtrl={fleetCtrl}
        active={active}
        dispatchCtrl={dispatchCtrl}
        vault={vault}
        dispatchDefaults={dispatchDefaults}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenModal={setModal}
        onOpenPair={openPairModalFor}
        onOpenProject={handleOpenProject}
        onOpenUrgent={handleOpenUrgent}
      />
      {modal && (
        <MachineModal
          key={modal.kind === "edit" ? `${modal.machine.id}:${modal.initialMode}` : "add"}
          machine={modal.kind === "edit" ? modal.machine : null}
          initialMode={modal.kind === "edit" ? modal.initialMode : "pair"}
          onClose={(): void => setModal(null)}
          onPairPayload={routing.openPairPayload}
          onRename={fleetCtrl.handleRenameMachine}
          onRemove={fleetCtrl.handleRemoveMachine}
        />
      )}
    </>
  );
}
