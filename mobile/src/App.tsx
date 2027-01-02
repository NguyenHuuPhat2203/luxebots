import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PairingPayload, SettingsStatus, StatusBody } from "../../src/core/wire.ts";
import { Latest } from "../../ui/src/api.ts";
import { tints } from "../../ui/src/projects.ts";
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
  if (meta) {
    meta.content = theme === "light" ? "#e2ddd1" : "#161513";
  }
}

function initialSnapshotFor(
  machine: Machine,
  revokedDevices: ReadonlyMap<string, string>,
): MachineSnapshot {
  if (machine.device_id === null) {
    return pairRequiredSnapshot(machine, 0);
  }
  if (revokedDevices.get(machine.id) === machine.device_id) {
    return revokedSnapshot(machine, 0);
  }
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

/** Wraps an `E2eTransport` so any 401 revoked RPC, blob, or SSE failure triggers key cleanup once. */
function observeRevocation(inner: MachineTransport, onRevoked: () => void): MachineTransport {
  return {
    machine: inner.machine,
    async request<T>(req: TransportRequest) {
      const res = await inner.request<T>(req);
      if (!res.ok && res.status === 401 && isDeviceRevokedMessage(res.error)) {
        onRevoked();
      }
      return res;
    },
    async blob(path: string, repo?: string, signal?: AbortSignal) {
      const res = await inner.blob(path, repo, signal);
      if (!res.ok && res.status === 401 && isDeviceRevokedMessage(res.error)) {
        onRevoked();
      }
      return res;
    },
    stream(repo: string, handlers: StreamHandlers) {
      return inner.stream(repo, {
        ...handlers,
        onError(err) {
          if (isDeviceRevokedMessage(err)) {
            onRevoked();
          }
          handlers.onError?.(err);
        },
      });
    },
  };
}

/**
 * Top-level mobile PWA shell: coordinates IndexedDB E2E keys, `#pair=` deep-link scrubbing and
 * pairing flow, saved computers, multi-machine encrypted polling, hash routing, active
 * `ProjectSession` lifecycle, QuickDispatch target metadata, and theme persistence.
 */
export default function App(p: AppProps) {
  const storage = useMemo(() => createStorageAdapter(), []);
  const vault = useMemo(() => new IndexedDbKeyVault(), []);
  const machineStore = useMemo(() => new MachineStore(storage), [storage]);
  const dispatchDefaults = useMemo(() => new DispatchDefaults(storage), [storage]);

  const [initialHash] = useState(() => capturePairFromHash(window.location.hash));

  const [theme, setTheme] = useState<Theme>(() => p.initialTheme ?? readStoredTheme());
  const [route, setRoute] = useState<MobileRoute>(() => initialHash.route);
  const [pendingPair, setPendingPair] = useState<PendingPairState | null>(() =>
    initialHash.pendingPair ? { key: 1, payload: initialHash.pendingPair.payload } : null,
  );
  const [machines, setMachines] = useState<readonly Machine[]>(() => machineStore.list());
  const [revokedDevices, setRevokedDevices] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [fleet, setFleet] = useState<FleetSnapshot>(() => checkingSnapshotFor(machines, new Map()));
  const [refreshing, setRefreshing] = useState(false);
  const [modal, setModal] = useState<ModalState | null>(null);

  const [activeSession, setActiveSession] = useState<ProjectSession | null>(null);
  const [sessionState, setSessionState] = useState<SessionState | null>(null);

  const [dispatchStatus, setDispatchStatus] = useState<ScopedStatus | null>(null);
  const [dispatchSettings, setDispatchSettings] = useState<SettingsStatus | null>(null);

  const transportsRef = useRef(new Map<string, MachineTransport>());
  const machinesRef = useRef(machines);
  machinesRef.current = machines;

  const revokedDevicesRef = useRef(revokedDevices);
  revokedDevicesRef.current = revokedDevices;

  const activeSessionRef = useRef<ProjectSession | null>(null);
  activeSessionRef.current = activeSession;

  const fleetGateRef = useRef(new Latest());
  const probeSeqRef = useRef(0);
  const machineProbeSeqRef = useRef(new Map<string, number>());
  const dispatchMetaGateRef = useRef(new Latest());
  const lastViewRouteRef = useRef<MobileRoute>({ kind: "fleet" });
  const pairKeyRef = useRef(1);

  // Immediately scrub `#pair=...` from location.hash synchronously before paint or any network I/O.
  useLayoutEffect(() => {
    if (parseHash(window.location.hash).kind === "pair_reserved") {
      window.history.replaceState(null, "", "#/");
    }
  }, []);

  // Track last non-dispatch route so closing QuickDispatch returns cleanly.
  useEffect(() => {
    if (route.kind !== "dispatch") {
      lastViewRouteRef.current = route;
    }
  }, [route]);

  // Apply and persist theme.
  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  // Keep `--vvh` synced with `window.visualViewport` across all screens and bottom sheets.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => {
      document.documentElement.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
    };
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
      document.documentElement.style.removeProperty("--vvh");
    };
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: Theme = prev === "dark" ? "light" : "dark";
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage write errors in restricted browsing modes.
      }
      return next;
    });
  }, []);

  // Hash router listener (with synchronous `#pair=` scrub before any async work).
  useEffect(() => {
    const onHashChange = () => {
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
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = useCallback((next: MobileRoute, replace = false) => {
    const targetHash = formatHash(next);
    if (replace) {
      window.history.replaceState(null, "", targetHash);
    } else if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    setRoute(next);
  }, []);

  const handleMachineRevoked = useCallback(
    (machine: Machine) => {
      const revokedId = machine.device_id;
      if (revokedId === null) return;
      const current = machinesRef.current.find((m) => m.id === machine.id);
      if (!current || current.device_id !== revokedId) return;
      if (revokedDevicesRef.current.get(machine.id) === revokedId) return;

      const nextRevoked = new Map(revokedDevicesRef.current);
      nextRevoked.set(machine.id, revokedId);
      revokedDevicesRef.current = nextRevoked;
      setRevokedDevices(nextRevoked);

      void vault.remove(revokedId).catch(() => undefined);
      transportsRef.current.delete(machine.id);

      const seq = ++probeSeqRef.current;
      machineProbeSeqRef.current.set(machine.id, seq);

      setFleet((prev) =>
        buildFleetSnapshot(
          prev.machines.map((snap) =>
            snap.machine.id === machine.id ? revokedSnapshot(snap.machine) : snap,
          ),
        ),
      );
    },
    [vault],
  );

  // Cached E2eTransport per saved machine (recreated when URL, name, device_id, or sas changes).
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
      const fresh = observeRevocation(new E2eTransport({ machine, vault }), () =>
        handleMachineRevoked(machine),
      );
      transportsRef.current.set(machine.id, fresh);
      return fresh;
    },
    [vault, handleMachineRevoked],
  );

  // Prune stale cached transports when machines are removed.
  useEffect(() => {
    const liveIds = new Set(machines.map((m) => m.id));
    for (const id of transportsRef.current.keys()) {
      if (!liveIds.has(id)) transportsRef.current.delete(id);
    }
  }, [machines]);

  // Fleet polling across all saved paired machines (never polls unpaired or revoked machines).
  const refreshFleet = useCallback(async () => {
    const current = machinesRef.current;
    const live = fleetGateRef.current.start();
    const seq = ++probeSeqRef.current;
    for (const machine of current) {
      machineProbeSeqRef.current.set(machine.id, seq);
    }
    if (current.length === 0) {
      setFleet(buildFleetSnapshot([]));
      setRefreshing(false);
      return;
    }

    const toProbe: Machine[] = [];
    const immediateById = new Map<string, MachineSnapshot>();
    for (const machine of current) {
      if (machine.device_id === null) {
        immediateById.set(machine.id, pairRequiredSnapshot(machine));
      } else if (revokedDevicesRef.current.get(machine.id) === machine.device_id) {
        immediateById.set(machine.id, revokedSnapshot(machine));
      } else {
        toProbe.push(machine);
      }
    }

    if (toProbe.length === 0) {
      setFleet(
        buildFleetSnapshot(current.map((m) => immediateById.get(m.id) ?? pairRequiredSnapshot(m))),
      );
      setRefreshing(false);
      return;
    }

    setRefreshing(true);
    const snap = await pollFleet(toProbe.map((m) => getTransport(m)));
    if (!live()) return;

    const probedById = new Map(snap.machines.map((s) => [s.machine.id, s]));
    setFleet((prev) => {
      const prevById = new Map(prev.machines.map((s) => [s.machine.id, s]));
      const merged = current.map((machine) => {
        if (machine.device_id === null) return pairRequiredSnapshot(machine);
        if (revokedDevicesRef.current.get(machine.id) === machine.device_id) {
          return revokedSnapshot(machine);
        }
        const latestSeq = machineProbeSeqRef.current.get(machine.id) ?? 0;
        const fresh = probedById.get(machine.id) ?? immediateById.get(machine.id);
        if (latestSeq > seq) {
          return prevById.get(machine.id) ?? fresh ?? pairRequiredSnapshot(machine);
        }
        return fresh ?? prevById.get(machine.id) ?? pairRequiredSnapshot(machine);
      });
      return buildFleetSnapshot(merged);
    });
    setRefreshing(false);
  }, [getTransport]);

  // Refresh whenever machine list changes (preserving known snapshots while checking new ones).
  useEffect(() => {
    setFleet((prev) => {
      const byId = new Map(prev.machines.map((snap) => [snap.machine.id, snap]));
      const nextSnaps: MachineSnapshot[] = machines.map((machine) => {
        if (machine.device_id === null) {
          return pairRequiredSnapshot(machine);
        }
        if (revokedDevicesRef.current.get(machine.id) === machine.device_id) {
          return revokedSnapshot(machine);
        }
        const existing = byId.get(machine.id);
        if (
          existing &&
          existing.machine.url === machine.url &&
          existing.machine.device_id === machine.device_id
        ) {
          return { ...existing, machine };
        }
        return initialSnapshotFor(machine, revokedDevicesRef.current);
      });
      return buildFleetSnapshot(nextSnaps);
    });
    void refreshFleet();
  }, [machines, refreshFleet]);

  // 10s background poll paused while document is hidden; immediate refresh on visible / online.
  useEffect(() => {
    let timer: number | null = null;

    const startPolling = () => {
      if (timer !== null || document.hidden) return;
      timer = window.setInterval(() => {
        if (!document.hidden) void refreshFleet();
      }, FLEET_POLL_MS);
    };

    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        void refreshFleet();
        startPolling();
        const session = activeSessionRef.current;
        if (session && session.getState().streamState === "reconnecting") {
          session.reconnectNow();
        }
      }
    };

    const onOnline = () => {
      void refreshFleet();
      const session = activeSessionRef.current;
      if (session && session.getState().streamState === "reconnecting") {
        session.reconnectNow();
      }
    };

    startPolling();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
    };
  }, [refreshFleet]);

  const openPairModalFor = useCallback((machine: Machine | null) => {
    if (machine) {
      setModal({ kind: "edit", machine, initialMode: "pair" });
    } else {
      setModal({ kind: "add" });
    }
  }, []);

  const retryMachine = useCallback(
    async (machineId: string) => {
      const target = machinesRef.current.find((m) => m.id === machineId);
      if (!target) return;
      if (
        target.device_id === null ||
        revokedDevicesRef.current.get(target.id) === target.device_id
      ) {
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
          (m) => m.id === machineId && m.url === target.url && m.device_id === target.device_id,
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
    [getTransport, openPairModalFor],
  );

  // Active ProjectSession lifecycle tied strictly to paired, non-revoked `(machine, repo)`.
  const routeMachineId = route.kind === "project" || route.kind === "chat" ? route.machineId : null;
  const routeRepo = route.kind === "project" || route.kind === "chat" ? route.repo : null;
  const routeChat = route.kind === "chat" ? route.chat : null;

  const activeMachine = useMemo(
    () => (routeMachineId ? (machines.find((m) => m.id === routeMachineId) ?? null) : null),
    [machines, routeMachineId],
  );

  const activeMachineSnap = useMemo(
    () =>
      activeMachine
        ? (fleet.machines.find((s) => s.machine.id === activeMachine.id) ?? null)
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
      onState: (next) => {
        if (!disposed) setSessionState(next);
      },
    });

    setActiveSession(session);
    setSessionState(session.getState());
    void session.open();

    return () => {
      disposed = true;
      session.close();
    };
  }, [activeMachine, activeMachineUsable, routeRepo, getTransport]);

  // Synchronize active chat selection whenever the session or chat route changes.
  useEffect(() => {
    if (!activeSession) return;
    void activeSession.selectChat(routeChat);
  }, [activeSession, routeChat]);

  const handleOpenPairPayload = useCallback((payload: PairingPayload) => {
    setModal(null);
    setPendingPair({ key: ++pairKeyRef.current, payload });
  }, []);

  const handlePaired = useCallback(
    (result: PairedDeviceResult) => {
      const existing = machinesRef.current.find((m) => m.url === result.url);
      if (existing?.device_id && existing.device_id !== result.device_id) {
        void vault.remove(existing.device_id).catch(() => undefined);
      }

      const saved = machineStore.upsertPaired({
        url: result.url,
        name: existing?.name || result.host,
        device_id: result.device_id,
        sas: result.sas,
      });

      if (revokedDevicesRef.current.has(saved.id)) {
        const nextRevoked = new Map(revokedDevicesRef.current);
        nextRevoked.delete(saved.id);
        revokedDevicesRef.current = nextRevoked;
        setRevokedDevices(nextRevoked);
      }
      transportsRef.current.delete(saved.id);
      const nextMachines = machineStore.list();
      machinesRef.current = nextMachines;
      setMachines(nextMachines);
    },
    [machineStore, vault],
  );

  const handleRenameMachine = useCallback(
    (id: string, name: string) => {
      machineStore.rename(id, name);
      setMachines(machineStore.list());
    },
    [machineStore],
  );

  const handleRemoveMachine = useCallback(
    (id: string) => {
      const existing = machinesRef.current.find((m) => m.id === id);
      machineStore.remove(id);
      if (existing?.device_id) {
        void vault.remove(existing.device_id).catch(() => undefined);
      }
      transportsRef.current.delete(id);
      if (revokedDevicesRef.current.has(id)) {
        const nextRevoked = new Map(revokedDevicesRef.current);
        nextRevoked.delete(id);
        revokedDevicesRef.current = nextRevoked;
        setRevokedDevices(nextRevoked);
      }
      const nextMachines = machineStore.list();
      machinesRef.current = nextMachines;
      setMachines(nextMachines);
      if (routeMachineId === id) {
        navigate({ kind: "fleet" }, true);
      }
    },
    [machineStore, vault, routeMachineId, navigate],
  );

  // QuickDispatch live target metadata (status + settings) guarded by Latest.
  const handleDispatchTargetChange = useCallback(
    (machineId: string, repo: string) => {
      const live = dispatchMetaGateRef.current.start();
      setDispatchStatus(null);
      setDispatchSettings(null);
      const target = machinesRef.current.find((m) => m.id === machineId);
      if (
        !target ||
        target.device_id === null ||
        revokedDevicesRef.current.get(target.id) === target.device_id
      ) {
        return;
      }

      const transport = getTransport(target);
      void Promise.all([
        transport.request<StatusBody>({ method: "GET", path: "/api/status", repo }),
        transport.request<SettingsStatus>({ method: "GET", path: "/api/settings" }),
      ]).then(([statusRes, settingsRes]) => {
        if (!live()) return;
        setDispatchStatus(statusRes.ok ? { machineId, status: statusRes.body } : null);
        setDispatchSettings(settingsRes.ok ? settingsRes.body : null);
      });
    },
    [getTransport],
  );

  // Cancel any in-flight dispatch metadata load and clear cached metadata when leaving QuickDispatch.
  useEffect(() => {
    if (route.kind !== "dispatch") {
      dispatchMetaGateRef.current.start();
      setDispatchStatus(null);
      setDispatchSettings(null);
    }
  }, [route.kind]);

  const handleDispatch = useCallback(
    async (submission: DispatchSubmission): Promise<DispatchResult> => {
      const target = machinesRef.current.find((m) => m.id === submission.machineId);
      if (!target) {
        return { ok: false, error: "Selected computer was removed." };
      }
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

      if (!res.ok) {
        return { ok: false, error: res.error };
      }

      navigate({
        kind: "chat",
        machineId: submission.machineId,
        repo: submission.repo,
        chat: submission.chat,
      });
      void refreshFleet();
      return { ok: true };
    },
    [getTransport, navigate, refreshFleet],
  );

  const handleCloseDispatch = useCallback(() => {
    if (route.kind === "dispatch" && route.machineId && route.repo) {
      navigate({ kind: "project", machineId: route.machineId, repo: route.repo });
      return;
    }
    const prev = lastViewRouteRef.current;
    navigate(prev.kind === "dispatch" ? { kind: "fleet" } : prev);
  }, [route, navigate]);

  const handleOpenProject = useCallback(
    (machineId: string, repo: string) => {
      const target = machinesRef.current.find((m) => m.id === machineId);
      if (
        !target ||
        target.device_id === null ||
        revokedDevicesRef.current.get(target.id) === target.device_id
      ) {
        if (target) openPairModalFor(target);
        return;
      }
      navigate({ kind: "project", machineId, repo });
    },
    [navigate, openPairModalFor],
  );

  const handleOpenUrgent = useCallback(
    (urgent: UrgentProject) => {
      handleOpenProject(urgent.machine_id, urgent.repo);
    },
    [handleOpenProject],
  );

  // Compute consistent project tile tint from machine's known projects.
  const activeProjectTint = useMemo(() => {
    if (!routeMachineId || !routeRepo) return undefined;
    const snap = fleet.machines.find((s) => s.machine.id === routeMachineId);
    const repos = snap?.projects.map((row) => row.repo) ?? [routeRepo];
    return tints(repos.includes(routeRepo) ? repos : [...repos, routeRepo]).get(routeRepo);
  }, [fleet.machines, routeMachineId, routeRepo]);

  /* ---- Render active route ---- */

  let screen: React.ReactNode;

  if (pendingPair !== null) {
    screen = (
      <PairScreen
        key={pendingPair.key}
        payload={pendingPair.payload}
        vault={vault}
        onPaired={handlePaired}
        onOpenProjects={() => {
          setPendingPair(null);
          navigate({ kind: "fleet" }, true);
        }}
        onPasteLink={() => {
          setPendingPair(null);
          setModal({ kind: "add" });
        }}
        onCancel={() => {
          setPendingPair(null);
          navigate({ kind: "fleet" }, true);
        }}
      />
    );
  } else if (route.kind === "dispatch") {
    screen = (
      <QuickDispatch
        fleet={fleet}
        initialMachineId={route.machineId}
        initialRepo={route.repo}
        status={dispatchStatus}
        settings={dispatchSettings}
        defaults={dispatchDefaults}
        onTargetChange={handleDispatchTargetChange}
        onDispatch={handleDispatch}
        onClose={handleCloseDispatch}
      />
    );
  } else if (route.kind === "project" || route.kind === "chat") {
    const sessionMatches =
      activeSession !== null &&
      sessionState !== null &&
      activeMachine !== null &&
      sessionState.machineId === activeMachine.id &&
      sessionState.repo === route.repo;

    if (!activeMachine) {
      screen = (
        <div className="m-screen">
          <header className="m-head with-back">
            <button
              type="button"
              className="btn-icon"
              aria-label="Back to computers"
              onClick={() => navigate({ kind: "fleet" })}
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
              <button
                type="button"
                className="btn-accent"
                onClick={() => navigate({ kind: "fleet" })}
              >
                Back to computers
              </button>
            </section>
          </main>
        </div>
      );
    } else if (!activeMachineUsable) {
      screen = (
        <div className="m-screen">
          <header className="m-head with-back">
            <button
              type="button"
              className="btn-icon"
              aria-label="Back to computers"
              onClick={() => navigate({ kind: "fleet" })}
            >
              <Icon name="chevron-left" />
            </button>
            <div className="m-head-title">
              <h1>{activeMachine.name}</h1>
              <span className="m-head-sub">
                {activeMachineRevoked ? "Device revoked" : "Pair required"}
              </span>
            </div>
          </header>
          <main className="m-body">
            <section className="m-empty">
              <h2>{activeMachineRevoked ? "Device revoked — pair again" : "Pair this computer"}</h2>
              <p>
                {activeMachineRevoked
                  ? "This phone was revoked on your computer. Scan a fresh QR code or paste a new pairing link to reconnect."
                  : "Pair this phone for end-to-end encryption before opening projects on this computer."}
              </p>
              <div className="m-pair-acts">
                <button
                  type="button"
                  className="btn-accent"
                  onClick={() => openPairModalFor(activeMachine)}
                >
                  <Icon name="plug" />
                  Pair computer
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => navigate({ kind: "fleet" })}
                >
                  Back to computers
                </button>
              </div>
            </section>
          </main>
        </div>
      );
    } else if (!sessionMatches || !sessionState || !activeSession) {
      screen = (
        <div className="m-screen">
          <header className="m-head with-back">
            <button
              type="button"
              className="btn-icon"
              aria-label="Back to computers"
              onClick={() => navigate({ kind: "fleet" })}
            >
              <Icon name="chevron-left" />
            </button>
            <div className="m-head-title">
              <h1>Connecting…</h1>
              <span className="m-head-sub">{activeMachine.name}</span>
            </div>
          </header>
          <main className="m-body">
            <div className="m-group">
              <p className="m-group-note">Opening project…</p>
            </div>
          </main>
        </div>
      );
    } else if (route.kind === "project") {
      screen = (
        <TaskList
          machine={activeMachine}
          repo={route.repo}
          tint={activeProjectTint}
          chats={sessionState.chats}
          slips={sessionState.slips}
          features={sessionState.features}
          running={sessionState.running}
          streamState={sessionState.streamState}
          loading={sessionState.status === null && sessionState.error === null}
          error={sessionState.error}
          onBack={() => navigate({ kind: "fleet" })}
          onOpenChat={(chatId) =>
            navigate({
              kind: "chat",
              machineId: activeMachine.id,
              repo: route.repo,
              chat: chatId,
            })
          }
          onNewTask={() =>
            navigate({ kind: "dispatch", machineId: activeMachine.id, repo: route.repo })
          }
          onRefresh={() => void activeSession.refreshLists()}
        />
      );
    } else {
      screen = (
        <ChatView
          key={`${activeMachine.id}:${route.repo}:${route.chat}`}
          machine={activeMachine}
          session={activeSession}
          state={sessionState}
          chatId={route.chat}
          onBack={() =>
            navigate({ kind: "project", machineId: activeMachine.id, repo: route.repo })
          }
        />
      );
    }
  } else {
    screen = (
      <FleetHub
        snapshot={fleet}
        theme={theme}
        refreshing={refreshing}
        onToggleTheme={toggleTheme}
        onRefresh={() => void refreshFleet()}
        onAddMachine={() => setModal({ kind: "add" })}
        onEditMachine={(machine) => setModal({ kind: "edit", machine, initialMode: "edit" })}
        onPairMachine={(machine) => openPairModalFor(machine)}
        onRetryMachine={(id) => void retryMachine(id)}
        onOpenProject={handleOpenProject}
        onOpenUrgent={handleOpenUrgent}
        onNewTask={() => navigate({ kind: "dispatch", machineId: null, repo: null })}
      />
    );
  }

  return (
    <>
      {screen}
      {modal && (
        <MachineModal
          key={modal.kind === "edit" ? `${modal.machine.id}:${modal.initialMode}` : "add"}
          machine={modal.kind === "edit" ? modal.machine : null}
          initialMode={modal.kind === "edit" ? modal.initialMode : "pair"}
          onClose={() => setModal(null)}
          onPairPayload={handleOpenPairPayload}
          onRename={handleRenameMachine}
          onRemove={handleRemoveMachine}
        />
      )}
    </>
  );
}
