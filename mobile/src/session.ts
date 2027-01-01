/**
 * Live state controller for an open `(machine, repo)` project session: exhaustive pure stream
 * reducer, `Latest`-guarded list/chat loaders, exponential reconnect backoff, and repo-scoped
 * actions over `MachineTransport`. Zero DOM globals so Node tests and browser builds share it.
 */

import type {
  ChangeBody,
  ChangeDiffBody,
  ChannelMsg,
  Chat,
  CopyTo,
  FeatureSummary,
  JobMsg,
  JobsBody,
  QueuedMsg,
  QueueView,
  SettingsStatus,
  SlipMsg,
  SlipsBody,
  StatusBody,
  StopBody,
  WithdrawBody,
} from "../../src/core/wire.ts";
import { type Called, Latest, lobbyBody } from "../../ui/src/api.ts";
import type { Pic } from "../../ui/src/compose.ts";
import { applyQueue, mergeQueues } from "../../ui/src/dock.ts";
import { applyBatch, merge, ownedFeatures } from "../../ui/src/feed.ts";
import { applySlips } from "../../ui/src/slips.ts";
import { type Marks, markBack, markRead, NO_MARKS, unsteered } from "../../ui/src/steer.ts";
import { FEEDS, type Mode, type Place } from "../../ui/src/types.ts";
import type { MachineTransport } from "./transport.ts";

const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 15_000;

export type StreamState = "connecting" | "live" | "reconnecting" | "closed";

export interface SessionState {
  readonly machineId: string;
  readonly repo: string;
  readonly streamState: StreamState;
  readonly status: StatusBody | null;
  readonly settings: SettingsStatus | null;
  readonly chats: readonly Chat[];
  readonly slips: readonly SlipMsg[];
  readonly features: readonly FeatureSummary[];
  readonly queues: Readonly<Record<string, QueueView>>;
  readonly jobs: readonly JobMsg[];
  readonly running: ReadonlySet<string>;
  readonly marks: Marks;
  readonly activeChat: string | null;
  readonly log: readonly ChannelMsg[];
  readonly change: ChangeBody["change"];
  readonly error: string | null;
}

export interface StreamUpdate {
  readonly state: SessionState;
  readonly refreshLists?: boolean;
  readonly refreshChange?: boolean;
}

export type ScheduleFn = (fn: () => void, ms: number) => () => void;

export interface ProjectSessionOptions {
  readonly transport: MachineTransport;
  readonly repo: string;
  readonly schedule?: ScheduleFn;
  readonly onState: (state: SessionState) => void;
}

export interface SlipAnswerInput {
  readonly approved: boolean;
  readonly reason?: string;
  readonly output?: object;
  readonly scope?: "once" | "chat";
  readonly to?: CopyTo;
}

export interface SendInput {
  readonly chat: string;
  readonly text: string;
  readonly model?: string;
  readonly effort?: string;
  readonly mode?: Mode;
  readonly place?: Place;
  readonly images?: readonly Pick<Pic, "media_type" | "data">[];
  readonly kind?: "steer" | "follow_up";
  readonly id?: string;
}

export type FeatureAction = "retry" | "fix" | "cancel";

const defaultSchedule: ScheduleFn = (fn, ms) => {
  const handle = globalThis.setTimeout(fn, ms);
  return () => globalThis.clearTimeout(handle);
};

/** Create an empty initial `SessionState` for `(machineId, repo)`. */
export function createSessionState(machineId: string, repo: string): SessionState {
  return {
    machineId,
    repo,
    streamState: "connecting",
    status: null,
    settings: null,
    chats: [],
    slips: [],
    features: [],
    queues: {},
    jobs: [],
    running: new Set<string>(),
    marks: NO_MARKS,
    activeChat: null,
    log: [],
    change: null,
    error: null,
  };
}

/**
 * Exponential reconnect backoff in milliseconds for a 0-based attempt index:
 * `1000, 2000, 4000, 8000, 15000` (capped at `15000`).
 */
export function nextBackoffMs(attempt: number): number {
  const step = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  if (step >= 4) return BACKOFF_MAX_MS;
  return Math.min(BACKOFF_BASE_MS * 2 ** step, BACKOFF_MAX_MS);
}

function belongsToActiveLog(state: SessionState, channel: string): boolean {
  if (state.activeChat === null) return false;
  if (channel === state.activeChat) return true;
  return state.features.some((f) => f.id === channel && f.chat === state.activeChat);
}

function jobKey(job: Pick<JobMsg, "channel" | "job">): string {
  return `${job.channel}/${job.job}`;
}

function upsertJob(jobs: readonly JobMsg[], msg: JobMsg): readonly JobMsg[] {
  const key = jobKey(msg);
  const idx = jobs.findIndex((j) => jobKey(j) === key);
  if (idx < 0) return [...jobs, msg];
  return [...jobs.slice(0, idx), msg, ...jobs.slice(idx + 1)];
}

function isTranscriptLogMsg(msg: ChannelMsg): boolean {
  switch (msg.type) {
    case "human":
    case "notify":
    case "fork":
    case "reset":
      return true;
    case "ask":
      return msg.kind !== "tool";
    case "trace":
      return msg.kind !== "rate_limit";
    default:
      return false;
  }
}

type StreamHandlerMap = {
  [K in ChannelMsg["type"]]: (
    state: SessionState,
    msg: Extract<ChannelMsg, { type: K }>,
  ) => StreamUpdate;
};

const STREAM_HANDLERS: StreamHandlerMap = {
  human(state, msg) {
    const alone = unsteered(msg);
    const marks = alone ? markRead(state.marks, alone) : state.marks;
    const log = belongsToActiveLog(state, msg.channel)
      ? applyBatch([...state.log], [msg])
      : state.log;
    const existing = state.chats.find((c) => c.id === msg.channel);
    const refreshLists = existing === undefined || existing.title === "";
    const next = marks === state.marks && log === state.log ? state : { ...state, marks, log };
    return refreshLists ? { state: next, refreshLists: true } : { state: next };
  },

  trace(state, msg) {
    if (msg.kind === "rate_limit") {
      if (state.status === null) return { state };
      return { state: { ...state, status: { ...state.status, rate_limit: msg.input } } };
    }
    const log = belongsToActiveLog(state, msg.channel) ? merge([...state.log], [msg]) : state.log;
    const next = log === state.log ? state : { ...state, log };
    const refreshChange =
      msg.channel === state.activeChat && (msg.kind === "diff" || msg.kind === "result");
    return refreshChange ? { state: next, refreshChange: true } : { state: next };
  },

  turn(state, msg) {
    const running = new Set(state.running);
    if (msg.running) running.add(msg.channel);
    else running.delete(msg.channel);

    const chats = state.chats.some((c) => c.id === msg.channel && c.running !== msg.running)
      ? state.chats.map((c) => (c.id === msg.channel ? { ...c, running: msg.running } : c))
      : state.chats;

    const next: SessionState = { ...state, running, chats };
    if (msg.running) return { state: next };
    return {
      state: next,
      refreshLists: true,
      ...(msg.channel === state.activeChat ? { refreshChange: true } : {}),
    };
  },

  ask(state, msg) {
    const slips = applySlips(state.slips, [msg]);
    const log = belongsToActiveLog(state, msg.channel)
      ? applyBatch([...state.log], [msg])
      : state.log;
    const next: SessionState = { ...state, slips, log };
    const refreshChange = msg.kind === "change" && msg.channel === state.activeChat;
    return refreshChange ? { state: next, refreshChange: true } : { state: next };
  },

  decision(state, msg) {
    const slips = applySlips(state.slips, [msg]);
    const next: SessionState = { ...state, slips };
    const refreshLists = msg.kind === "gate";
    const refreshChange = msg.kind === "change" && msg.channel === state.activeChat;
    return {
      state: next,
      ...(refreshLists ? { refreshLists: true } : {}),
      ...(refreshChange ? { refreshChange: true } : {}),
    };
  },

  state(state, msg) {
    const hasMatch = state.features.some((f) => f.id === msg.channel);
    const features = hasMatch
      ? state.features.map((f) =>
          f.id === msg.channel
            ? { ...f, state: msg.state, cost_usd: msg.cost_usd, chat: msg.chat }
            : f,
        )
      : state.features;
    const next = features === state.features ? state : { ...state, features };
    return { state: next, refreshLists: true };
  },

  reset(state, msg) {
    const slips = applySlips(state.slips, [msg]);
    const log = state.log.some((m) => m.channel === msg.channel)
      ? state.log.filter((m) => m.channel !== msg.channel)
      : state.log;
    const change = msg.channel === state.activeChat ? null : state.change;
    return { state: { ...state, slips, log, change }, refreshLists: true };
  },

  notify(state, msg) {
    const log = belongsToActiveLog(state, msg.channel)
      ? applyBatch([...state.log], [msg])
      : state.log;
    const next = log === state.log ? state : { ...state, log };
    return FEEDS.includes(msg.channel) ? { state: next, refreshLists: true } : { state: next };
  },

  fork(state, msg) {
    const log = belongsToActiveLog(state, msg.channel)
      ? applyBatch([...state.log], [msg])
      : state.log;
    const next = log === state.log ? state : { ...state, log };
    return { state: next, refreshLists: true };
  },

  delivered(state, msg) {
    const marks = markRead(state.marks, msg.client);
    return { state: marks === state.marks ? state : { ...state, marks } };
  },

  queue(state, msg) {
    return { state: { ...state, queues: applyQueue(state.queues, msg) } };
  },

  job(state, msg) {
    return { state: { ...state, jobs: upsertJob(state.jobs, msg) } };
  },

  // Mobile sessions pin their repo per request via x-luxebots-repo; ignore desktop repo switches.
  project(state) {
    return { state };
  },

  // Mobile PWA does not expose the desktop bot-connections admin panel.
  connections(state) {
    return { state };
  },
};

/**
 * Pure reducer applying one `ChannelMsg` to `SessionState` via an exhaustive handler map.
 * Never mutates `state`; returns the next immutable state plus optional refresh hints.
 */
export function applyStreamMessage(state: SessionState, msg: ChannelMsg): StreamUpdate {
  if (!Object.hasOwn(STREAM_HANDLERS, msg.type)) return { state };
  const handler = STREAM_HANDLERS[msg.type] as (
    current: SessionState,
    message: ChannelMsg,
  ) => StreamUpdate;
  if (typeof handler !== "function") return { state };
  return handler(state, msg);
}

function mergeLoadedHistory(
  loadedHist: readonly ChannelMsg[],
  buffered: readonly ChannelMsg[],
): ChannelMsg[] {
  if (buffered.length === 0) return [...loadedHist];

  const resetChannels = new Set<string>();
  let collapsed: ChannelMsg[] = [];
  for (const m of buffered) {
    if (!isTranscriptLogMsg(m)) continue;
    if (m.type === "reset") {
      resetChannels.add(m.channel);
      collapsed = collapsed.filter((x) => x.channel !== m.channel);
      continue;
    }
    collapsed = applyBatch(collapsed, [m]);
  }

  const base =
    resetChannels.size > 0
      ? loadedHist.filter((m) => !resetChannels.has(m.channel))
      : [...loadedHist];

  if (collapsed.length === 0) return base;

  const seenIds = new Set<number>();
  for (const m of base) {
    if (m.id !== undefined) seenIds.add(m.id);
  }
  const unseen = collapsed.filter((m) => m.id === undefined || !seenIds.has(m.id));
  return unseen.length > 0 ? applyBatch(base, unseen) : base;
}

/**
 * Live controller for one opened `(machine, repo)` project session.
 * Guards concurrent list/chat/change loads with `Latest` gates and automatically reconnects
 * its SSE stream with capped exponential backoff (`1s -> 2s -> 4s -> 8s -> 15s`).
 */
export class ProjectSession {
  private readonly transport: MachineTransport;
  private readonly repo: string;
  private readonly schedule: ScheduleFn;
  private readonly onState: (state: SessionState) => void;

  private readonly listGate = new Latest();
  private readonly chatGate = new Latest();
  private readonly changeGate = new Latest();

  private readonly turnUpdatedAt = new Map<string, number>();
  private readonly queueUpdatedAt = new Map<string, number>();
  private readonly jobUpdatedAt = new Map<string, number>();
  private readonly slipReplay = new Set<ChannelMsg[]>();
  private readonly loadedFeatureLogs = new Set<string>();

  private state: SessionState;
  private opened = false;
  private closed = false;
  private streamGen = 0;
  private streamClose: (() => void) | null = null;
  private cancelReconnect: (() => void) | null = null;
  private reconnectAttempt = 0;
  private needsResync = false;
  private turnClock = 0;
  private queueClock = 0;
  private jobClock = 0;
  private chatEpoch = 0;
  private chatLoadBuffer: ChannelMsg[] | null = null;

  constructor(options: ProjectSessionOptions) {
    this.transport = options.transport;
    this.repo = options.repo;
    this.schedule = options.schedule ?? defaultSchedule;
    this.onState = options.onState;
    this.state = createSessionState(options.transport.machine.id, options.repo);
  }

  getState(): SessionState {
    return this.state;
  }

  async open(): Promise<void> {
    if (this.closed || this.opened) return;
    this.opened = true;
    this.connectStream();
    await this.refreshLists();
  }

  async selectChat(chatId: string | null): Promise<void> {
    if (this.closed) return;
    this.chatEpoch++;
    const live = this.chatGate.start();
    const changeLive = this.changeGate.start();
    this.loadedFeatureLogs.clear();

    if (chatId === null) {
      this.chatLoadBuffer = null;
      this.setState({
        ...this.state,
        activeChat: null,
        log: [],
        change: null,
        error: this.state.streamState === "reconnecting" ? this.state.error : null,
      });
      return;
    }

    this.setState({ ...this.state, activeChat: chatId, log: [], change: null });
    await this.loadActiveChat(chatId, live, changeLive);
  }

  async refreshLists(): Promise<void> {
    if (this.closed) return;
    const live = this.listGate.start();
    const turnSince = ++this.turnClock;
    const queueSince = ++this.queueClock;
    const jobSince = ++this.jobClock;
    const slipEvents: ChannelMsg[] = [];
    this.slipReplay.add(slipEvents);

    try {
      const [statusRes, settingsRes, chatsRes, slipsRes, featuresRes, queuesRes, jobsRes] =
        await Promise.all([
          this.transport.request<StatusBody>({
            method: "GET",
            path: "/api/status",
            repo: this.repo,
          }),
          this.transport.request<SettingsStatus>({
            method: "GET",
            path: "/api/settings",
          }),
          this.transport.request<Chat[]>({
            method: "GET",
            path: "/api/chats",
            repo: this.repo,
          }),
          this.transport.request<SlipsBody>({
            method: "GET",
            path: "/api/slips",
            repo: this.repo,
          }),
          this.transport.request<FeatureSummary[]>({
            method: "GET",
            path: "/api/features",
            repo: this.repo,
          }),
          this.transport.request<Record<string, QueueView>>({
            method: "GET",
            path: "/api/queues",
            repo: this.repo,
          }),
          this.transport.request<JobsBody>({
            method: "GET",
            path: "/api/jobs",
            repo: this.repo,
          }),
        ]);

      if (!live() || this.closed) return;

      const prev = this.state;
      const status = statusRes.ok ? statusRes.body : prev.status;
      const settings = settingsRes.ok ? settingsRes.body : prev.settings;

      let chats = prev.chats;
      let running = prev.running;
      if (chatsRes.ok && Array.isArray(chatsRes.body)) {
        const nextRunning = new Set<string>(
          chatsRes.body.filter((c) => c.running).map((c) => c.id),
        );
        for (const [chatId, when] of this.turnUpdatedAt) {
          if (when <= turnSince) continue;
          if (prev.running.has(chatId)) nextRunning.add(chatId);
          else nextRunning.delete(chatId);
        }
        running = nextRunning;
        chats = chatsRes.body.map((c) => {
          const liveRunning = nextRunning.has(c.id);
          return c.running === liveRunning ? c : { ...c, running: liveRunning };
        });
      }

      const slips =
        slipsRes.ok && Array.isArray(slipsRes.body.slips)
          ? slipEvents.length > 0
            ? applySlips(slipsRes.body.slips, slipEvents)
            : slipsRes.body.slips
          : prev.slips;

      const features =
        featuresRes.ok && Array.isArray(featuresRes.body) ? featuresRes.body : prev.features;

      let queues = prev.queues;
      if (queuesRes.ok && queuesRes.body && typeof queuesRes.body === "object") {
        const newerQueues = new Set<string>();
        for (const [chatId, when] of this.queueUpdatedAt) {
          if (when > queueSince) newerQueues.add(chatId);
        }
        queues = mergeQueues(queuesRes.body, prev.queues, newerQueues);
      }

      let jobs = prev.jobs;
      if (jobsRes.ok && Array.isArray(jobsRes.body.jobs)) {
        const mergedJobs = new Map<string, JobMsg>();
        for (const job of jobsRes.body.jobs) {
          mergedJobs.set(jobKey(job), job);
        }
        for (const job of prev.jobs) {
          const key = jobKey(job);
          const when = this.jobUpdatedAt.get(key);
          if (when !== undefined && when > jobSince) {
            mergedJobs.set(key, job);
          }
        }
        jobs = [...mergedJobs.values()];
      }

      const coreResults = [statusRes, chatsRes, slipsRes, featuresRes, queuesRes];
      const coreFailure =
        coreResults.find((r) => !r.ok) ?? (!jobsRes.ok && jobsRes.status !== 404 ? jobsRes : null);
      const error = coreFailure
        ? coreFailure.error
        : prev.streamState === "reconnecting"
          ? prev.error
          : null;

      this.setState({
        ...prev,
        status,
        settings,
        chats,
        running,
        slips,
        features,
        queues,
        jobs,
        error,
      });

      if (this.state.activeChat !== null && featuresRes.ok) {
        void this.loadMissingFeatureLogs(this.state.activeChat);
      }
    } finally {
      this.slipReplay.delete(slipEvents);
    }
  }

  async refreshChange(chatId: string): Promise<void> {
    if (this.closed || this.state.activeChat !== chatId) return;
    const live = this.changeGate.start();
    const res = await this.transport.request<ChangeBody>({
      method: "GET",
      path: `/api/changes?chat=${encodeURIComponent(chatId)}`,
      repo: this.repo,
    });
    if (!live() || this.closed || this.state.activeChat !== chatId) return;
    if (res.ok) {
      this.setState({ ...this.state, change: res.body.change });
    }
  }

  loadDiff(chatId: string, file: string): Promise<Called<ChangeDiffBody>> {
    return this.transport.request<ChangeDiffBody>({
      method: "GET",
      path: `/api/changes/diff?chat=${encodeURIComponent(chatId)}&file=${encodeURIComponent(file)}`,
      repo: this.repo,
    });
  }

  loadShot(fid: string, name: string, signal?: AbortSignal): Promise<Called<Blob>> {
    return this.transport.blob(
      `/api/features/${encodeURIComponent(fid)}/shots/${encodeURIComponent(name)}`,
      this.repo,
      signal,
    );
  }

  async answerSlip(
    slip: Pick<SlipMsg, "channel" | "key">,
    answer: SlipAnswerInput,
  ): Promise<Called<{ note: string }>> {
    const res = await this.transport.request<{ note: string }>({
      method: "POST",
      path: "/api/slips/answer",
      repo: this.repo,
      body: {
        channel: slip.channel,
        key: slip.key,
        approved: answer.approved,
        ...(answer.reason ? { reason: answer.reason } : {}),
        ...(answer.output !== undefined ? { output: answer.output } : {}),
        ...(answer.scope !== undefined ? { scope: answer.scope } : {}),
        ...(answer.to !== undefined ? { to: answer.to } : {}),
      },
    });
    if (res.ok && !this.closed) {
      const settled: ChannelMsg = {
        type: "decision",
        kind: "change",
        key: slip.key,
        channel: slip.channel,
        gate: null,
        task_id: null,
        approved: answer.approved,
      };
      this.recordSlipEvent(settled);
      const slips = applySlips(this.state.slips, [settled]);
      if (slips.length !== this.state.slips.length) {
        this.setState({ ...this.state, slips });
      }
    }
    return res;
  }

  async actCopy(chatId: string, to: CopyTo | "discard"): Promise<Called<{ note: string }>> {
    const res = await this.transport.request<{ note: string }>({
      method: "POST",
      path: "/api/copy",
      repo: this.repo,
      body: { chat: chatId, to },
    });
    if (res.ok && !this.closed) {
      void this.refreshLists();
      if (this.state.activeChat === chatId) void this.refreshChange(chatId);
    }
    return res;
  }

  async actFeature(
    fid: string,
    action: FeatureAction,
    reason?: string,
  ): Promise<Called<{ ok: true }>> {
    const res = await this.transport.request<{ ok: true }>({
      method: "POST",
      path: `/api/features/${encodeURIComponent(fid)}/${action}`,
      repo: this.repo,
      body: reason ? { reason } : {},
    });
    if (res.ok && !this.closed) {
      void this.refreshLists();
    }
    return res;
  }

  async send(input: SendInput): Promise<Called<{ ok: true }>> {
    const isCommand = input.text.trim().startsWith("/");
    const optimisticStart =
      !this.closed &&
      !isCommand &&
      input.kind !== "follow_up" &&
      !this.state.running.has(input.chat);
    let optimisticClock = 0;

    if (optimisticStart) {
      optimisticClock = ++this.turnClock;
      this.turnUpdatedAt.set(input.chat, optimisticClock);
      const running = new Set(this.state.running).add(input.chat);
      this.setState({ ...this.state, running });
    }

    const body = lobbyBody(
      input.text,
      input.chat,
      {
        model: input.model ?? "auto",
        effort: input.effort ?? "auto",
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.place !== undefined ? { place: input.place } : {}),
      },
      input.images ?? [],
      {
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.id !== undefined ? { id: input.id } : {}),
      },
    );

    const res = await this.transport.request<{ ok: true }>({
      method: "POST",
      path: "/api/lobby",
      repo: this.repo,
      body,
    });

    if (
      !res.ok &&
      optimisticStart &&
      !this.closed &&
      this.turnUpdatedAt.get(input.chat) === optimisticClock
    ) {
      const running = new Set(this.state.running);
      running.delete(input.chat);
      this.setState({ ...this.state, running });
    }

    return res;
  }

  async stop(chatId: string): Promise<Called<StopBody>> {
    const res = await this.transport.request<StopBody>({
      method: "POST",
      path: "/api/lobby/stop",
      repo: this.repo,
      body: { chat: chatId },
    });
    if (res.ok && !this.closed && res.body.back.length > 0) {
      const marks = markBack(
        this.state.marks,
        res.body.back.map((b) => b.id),
      );
      this.setState({ ...this.state, marks });
    }
    return res;
  }

  async withdrawSteer(chatId: string, id: string): Promise<Called<WithdrawBody>> {
    const res = await this.transport.request<WithdrawBody>({
      method: "POST",
      path: "/api/lobby/withdraw",
      repo: this.repo,
      body: { chat: chatId, id },
    });
    if (res.ok && res.body.removed && !this.closed) {
      this.setState({ ...this.state, marks: markBack(this.state.marks, [id]) });
    }
    return res;
  }

  stopAgent(channel: string, id: string): Promise<Called<{ ok: true; note: string }>> {
    return this.transport.request<{ ok: true; note: string }>({
      method: "POST",
      path: "/api/agents/stop",
      repo: this.repo,
      body: { channel, id },
    });
  }

  takeQueueItem(chatId: string, id: string): Promise<Called<{ item: QueuedMsg | null }>> {
    return this.transport.request<{ item: QueuedMsg | null }>({
      method: "POST",
      path: "/api/queue/take",
      repo: this.repo,
      body: { chat: chatId, id },
    });
  }

  resumeQueue(chatId: string): Promise<Called<{ ok: true }>> {
    return this.transport.request<{ ok: true }>({
      method: "POST",
      path: "/api/queue/next",
      repo: this.repo,
      body: { chat: chatId },
    });
  }

  reconnectNow(): void {
    if (this.closed) return;
    this.reconnectAttempt = 0;
    this.needsResync = true;
    this.connectStream();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.streamGen++;
    this.chatEpoch++;
    this.listGate.start();
    this.chatGate.start();
    this.changeGate.start();
    this.cancelPendingReconnect();
    this.closeActiveStream();
    this.chatLoadBuffer = null;
    this.slipReplay.clear();
    this.state = { ...this.state, streamState: "closed" };
    this.onState(this.state);
  }

  private setState(next: SessionState): void {
    if (this.closed) return;
    this.state = next;
    this.onState(this.state);
  }

  private recordSlipEvent(msg: ChannelMsg): void {
    for (const bucket of this.slipReplay) {
      bucket.push(msg);
    }
  }

  private cancelPendingReconnect(): void {
    if (this.cancelReconnect !== null) {
      const cancel = this.cancelReconnect;
      this.cancelReconnect = null;
      cancel();
    }
  }

  private closeActiveStream(): void {
    if (this.streamClose !== null) {
      const close = this.streamClose;
      this.streamClose = null;
      close();
    }
  }

  private connectStream(): void {
    if (this.closed) return;
    this.cancelPendingReconnect();
    this.closeActiveStream();

    const gen = ++this.streamGen;
    let active = true;

    const close = this.transport.stream(this.repo, {
      onOpen: () => {
        if (this.closed || gen !== this.streamGen) return;
        const shouldResync = this.needsResync;
        this.needsResync = false;
        this.reconnectAttempt = 0;
        this.setState({ ...this.state, streamState: "live", error: null });
        if (shouldResync) {
          this.resyncAfterReconnect();
        }
      },
      onMessage: (msg) => {
        if (this.closed || gen !== this.streamGen) return;
        this.handleStreamMessage(msg);
      },
      onError: (err) => {
        if (this.closed || gen !== this.streamGen) return;
        active = false;
        this.streamGen++;
        this.closeActiveStream();
        this.needsResync = true;
        this.setState({
          ...this.state,
          streamState: "reconnecting",
          error: err || "Stream disconnected.",
        });
        this.scheduleReconnect();
      },
    });

    if (active && !this.closed && gen === this.streamGen) {
      this.streamClose = close;
    } else {
      close();
    }
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.cancelPendingReconnect();
    const delay = nextBackoffMs(this.reconnectAttempt++);
    this.cancelReconnect = this.schedule(() => {
      this.cancelReconnect = null;
      if (this.closed) return;
      this.connectStream();
    }, delay);
  }

  private resyncAfterReconnect(): void {
    this.chatEpoch++;
    this.loadedFeatureLogs.clear();
    void this.refreshLists();
    if (this.state.activeChat !== null) {
      const live = this.chatGate.start();
      const changeLive = this.changeGate.start();
      void this.loadActiveChat(this.state.activeChat, live, changeLive);
    }
  }

  private handleStreamMessage(msg: ChannelMsg): void {
    if (msg.type === "turn") {
      this.turnUpdatedAt.set(msg.channel, ++this.turnClock);
    } else if (msg.type === "queue") {
      this.queueUpdatedAt.set(msg.channel, ++this.queueClock);
    } else if (msg.type === "job") {
      this.jobUpdatedAt.set(jobKey(msg), ++this.jobClock);
    } else if (msg.type === "ask" || msg.type === "decision" || msg.type === "reset") {
      this.recordSlipEvent(msg);
    }

    if (
      this.chatLoadBuffer !== null &&
      isTranscriptLogMsg(msg) &&
      belongsToActiveLog(this.state, msg.channel)
    ) {
      this.chatLoadBuffer.push(msg);
    }

    const { state: next, refreshLists, refreshChange } = applyStreamMessage(this.state, msg);
    if (next !== this.state) {
      this.setState(next);
    }
    if (refreshLists) {
      void this.refreshLists();
    }
    if (refreshChange && this.state.activeChat !== null) {
      void this.refreshChange(this.state.activeChat);
    }
  }

  private async loadActiveChat(
    chatId: string,
    live: () => boolean,
    changeLive: () => boolean,
  ): Promise<void> {
    const buffered: ChannelMsg[] = [];
    this.chatLoadBuffer = buffered;

    const featureIds = ownedFeatures(this.state.features, chatId);
    for (const fid of featureIds) this.loadedFeatureLogs.add(fid);

    const [logRes, changeRes, ...featureLogRes] = await Promise.all([
      this.transport.request<ChannelMsg[]>({
        method: "GET",
        path: `/api/log?channel=${encodeURIComponent(chatId)}`,
        repo: this.repo,
      }),
      this.transport.request<ChangeBody>({
        method: "GET",
        path: `/api/changes?chat=${encodeURIComponent(chatId)}`,
        repo: this.repo,
      }),
      ...featureIds.map((fid) =>
        this.transport.request<ChannelMsg[]>({
          method: "GET",
          path: `/api/log?channel=${encodeURIComponent(fid)}`,
          repo: this.repo,
        }),
      ),
    ]);

    if (!live() || this.closed) return;
    if (this.chatLoadBuffer === buffered) this.chatLoadBuffer = null;

    const prev = this.state;
    let log = prev.log;
    let error = prev.error;

    if (logRes.ok && Array.isArray(logRes.body)) {
      const combined: ChannelMsg[] = [...logRes.body];
      for (let i = 0; i < featureIds.length; i++) {
        const fRes = featureLogRes[i];
        if (fRes?.ok && Array.isArray(fRes.body)) {
          combined.push(...fRes.body);
        } else {
          this.loadedFeatureLogs.delete(featureIds[i]);
        }
      }
      log = mergeLoadedHistory(combined, buffered);
      if (prev.streamState !== "reconnecting") error = null;
    } else {
      for (const fid of featureIds) this.loadedFeatureLogs.delete(fid);
      if (!logRes.ok) error = logRes.error;
    }

    const change = changeLive() && changeRes.ok ? changeRes.body.change : prev.change;
    this.setState({ ...prev, log, change, error });
  }

  private async loadMissingFeatureLogs(chatId: string): Promise<void> {
    const epoch = this.chatEpoch;
    const missing = ownedFeatures(this.state.features, chatId).filter(
      (fid) => !this.loadedFeatureLogs.has(fid),
    );
    if (missing.length === 0) return;
    for (const fid of missing) this.loadedFeatureLogs.add(fid);

    const results = await Promise.all(
      missing.map((fid) =>
        this.transport.request<ChannelMsg[]>({
          method: "GET",
          path: `/api/log?channel=${encodeURIComponent(fid)}`,
          repo: this.repo,
        }),
      ),
    );
    if (this.closed || epoch !== this.chatEpoch || this.state.activeChat !== chatId) return;

    const extra: ChannelMsg[] = [];
    for (let i = 0; i < missing.length; i++) {
      const res = results[i];
      if (res?.ok && Array.isArray(res.body)) {
        extra.push(...res.body);
      } else {
        this.loadedFeatureLogs.delete(missing[i]);
      }
    }
    if (extra.length === 0) return;

    const seenIds = new Set<number>();
    for (const m of this.state.log) {
      if (m.id !== undefined) seenIds.add(m.id);
    }
    const fresh = extra.filter((m) => m.id === undefined || !seenIds.has(m.id));
    if (fresh.length === 0) return;

    if (this.chatLoadBuffer !== null) {
      this.chatLoadBuffer.unshift(...fresh);
    }
    this.setState({ ...this.state, log: [...fresh, ...this.state.log] });
  }
}
