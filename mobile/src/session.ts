import type {
  ChangeBody,
  ChangeDiffBody,
  ChannelMessage,
  ChatListing,
  CopyTo,
  FeatureSummary,
  JobMsg,
  JobsBody,
  Mode,
  QueuedMessage,
  QueueView,
  SettingsStatus,
  SlipMessage,
  SlipsBody,
  StatusBody,
  StopBody,
  WithdrawBody,
} from "../../src/core/wire.ts";
import { type CallResult, Latest, lobbyBody } from "../../ui/src/api.ts";
import type { Pic } from "../../ui/src/composer.ts";
import { applyQueue, mergeQueues } from "../../ui/src/dock.ts";
import { mergeLiveBatch, ownedFeatures } from "../../ui/src/feed.ts";
import { applySlips, slipId } from "../../ui/src/slips.ts";
import { type Marks, markBack, markRead, NO_MARKS, unsteered } from "../../ui/src/steer_marks.ts";
import { FEEDS, type TaskLocation } from "../../ui/src/types.ts";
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
  readonly chats: readonly ChatListing[];
  readonly slips: readonly SlipMessage[];
  readonly features: readonly FeatureSummary[];
  readonly queues: Readonly<Record<string, QueueView>>;
  readonly jobs: readonly JobMsg[];
  readonly running: ReadonlySet<string>;
  readonly marks: Marks;
  readonly activeChat: string | null;
  readonly log: readonly ChannelMessage[];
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
  readonly place?: TaskLocation;
  readonly images?: readonly Pick<Pic, "mediaType" | "data">[];
  readonly kind?: "steer" | "follow_up";
  readonly id?: string;
}

export type FeatureAction = "retry" | "fix" | "cancel";

const defaultSchedule: ScheduleFn = (task: () => void, ms: number): (() => void) => {
  const handle = globalThis.setTimeout(task, ms);
  return (): void => globalThis.clearTimeout(handle);
};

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

export function nextBackoffMs(attempt: number): number {
  const step = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  if (step >= 4) return BACKOFF_MAX_MS;
  return Math.min(BACKOFF_BASE_MS * 2 ** step, BACKOFF_MAX_MS);
}

function belongsToActiveLog(state: SessionState, channel: string): boolean {
  if (state.activeChat === null) return false;
  if (channel === state.activeChat) return true;
  return state.features.some(
    (feature) => feature.id === channel && feature.chat === state.activeChat,
  );
}

function jobKey(job: Pick<JobMsg, "channel" | "job">): string {
  return `${job.channel}/${job.job}`;
}

function upsertJob(jobs: readonly JobMsg[], msg: JobMsg): readonly JobMsg[] {
  const key = jobKey(msg);
  const idx = jobs.findIndex((item) => jobKey(item) === key);
  if (idx < 0) return [...jobs, msg];
  return [...jobs.slice(0, idx), msg, ...jobs.slice(idx + 1)];
}

function isTranscriptLogMsg(msg: ChannelMessage): boolean {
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

function isListOnlyMsg(message: ChannelMessage): boolean {
  return message.type === "reset" || message.type === "state" || message.type === "decision";
}

function appendLogMessages(
  previous: readonly ChannelMessage[],
  incoming: readonly ChannelMessage[],
): ChannelMessage[] {
  const kept = incoming.filter((message): boolean => {
    if (isListOnlyMsg(message)) return false;
    if (message.type !== "ask") return true;
    if (message.kind === "tool") return false;
    if (message.kind !== "change") return true;
    return !previous.some(
      (line) =>
        line.type === "ask" && slipId(line) === slipId(message) && line.text === message.text,
    );
  });
  return kept.length > 0 ? mergeLiveBatch([...previous], kept) : [...previous];
}

type StreamHandlerMap = {
  [K in ChannelMessage["type"]]: (
    state: SessionState,
    msg: Extract<ChannelMessage, { type: K }>,
  ) => StreamUpdate;
};

const STREAM_HANDLERS: StreamHandlerMap = {
  human(state: SessionState, msg: Extract<ChannelMessage, { type: "human" }>): StreamUpdate {
    const alone = unsteered(msg);
    const marks = alone ? markRead(state.marks, alone) : state.marks;
    const log = belongsToActiveLog(state, msg.channel)
      ? appendLogMessages(state.log, [msg])
      : state.log;
    const existing = state.chats.find((chat) => chat.id === msg.channel);
    const refreshLists = existing === undefined || existing.title === "";
    const next = marks === state.marks && log === state.log ? state : { ...state, marks, log };
    return refreshLists ? { state: next, refreshLists: true } : { state: next };
  },

  trace(state: SessionState, msg: Extract<ChannelMessage, { type: "trace" }>): StreamUpdate {
    if (msg.kind === "rate_limit") {
      if (state.status === null) return { state };
      return { state: { ...state, status: { ...state.status, rateLimit: msg.input } } };
    }
    const log = belongsToActiveLog(state, msg.channel)
      ? mergeLiveBatch([...state.log], [msg])
      : state.log;
    const next = log === state.log ? state : { ...state, log };
    const refreshChange =
      msg.channel === state.activeChat && (msg.kind === "diff" || msg.kind === "result");
    return refreshChange ? { state: next, refreshChange: true } : { state: next };
  },

  turn(state: SessionState, msg: Extract<ChannelMessage, { type: "turn" }>): StreamUpdate {
    const running = new Set(state.running);
    if (msg.running) running.add(msg.channel);
    else running.delete(msg.channel);

    const chats = state.chats.some(
      (chat) => chat.id === msg.channel && chat.running !== msg.running,
    )
      ? state.chats.map((chat) =>
          chat.id === msg.channel ? { ...chat, running: msg.running } : chat,
        )
      : state.chats;

    const next: SessionState = { ...state, running, chats };
    if (msg.running) return { state: next };
    return {
      state: next,
      refreshLists: true,
      ...(msg.channel === state.activeChat ? { refreshChange: true } : {}),
    };
  },

  ask(state: SessionState, msg: Extract<ChannelMessage, { type: "ask" }>): StreamUpdate {
    const slips = applySlips(state.slips, [msg]);
    const log = belongsToActiveLog(state, msg.channel)
      ? appendLogMessages(state.log, [msg])
      : state.log;
    const next: SessionState = { ...state, slips, log };
    const refreshChange = msg.kind === "change" && msg.channel === state.activeChat;
    return refreshChange ? { state: next, refreshChange: true } : { state: next };
  },

  decision(state: SessionState, msg: Extract<ChannelMessage, { type: "decision" }>): StreamUpdate {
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

  state(state: SessionState, msg: Extract<ChannelMessage, { type: "state" }>): StreamUpdate {
    const hasMatch = state.features.some((feature) => feature.id === msg.channel);
    const features = hasMatch
      ? state.features.map((feature) =>
          feature.id === msg.channel
            ? { ...feature, state: msg.state, costUsd: msg.costUsd, chat: msg.chat }
            : feature,
        )
      : state.features;
    const next = features === state.features ? state : { ...state, features };
    return { state: next, refreshLists: true };
  },

  reset(state: SessionState, msg: Extract<ChannelMessage, { type: "reset" }>): StreamUpdate {
    const slips = applySlips(state.slips, [msg]);
    const log = state.log.some((line) => line.channel === msg.channel)
      ? state.log.filter((line) => line.channel !== msg.channel)
      : state.log;
    const change = msg.channel === state.activeChat ? null : state.change;
    return { state: { ...state, slips, log, change }, refreshLists: true };
  },

  notify(state: SessionState, msg: Extract<ChannelMessage, { type: "notify" }>): StreamUpdate {
    const log = belongsToActiveLog(state, msg.channel)
      ? appendLogMessages(state.log, [msg])
      : state.log;
    const next = log === state.log ? state : { ...state, log };
    return FEEDS.includes(msg.channel) ? { state: next, refreshLists: true } : { state: next };
  },

  fork(state: SessionState, msg: Extract<ChannelMessage, { type: "fork" }>): StreamUpdate {
    const log = belongsToActiveLog(state, msg.channel)
      ? appendLogMessages(state.log, [msg])
      : state.log;
    const next = log === state.log ? state : { ...state, log };
    return { state: next, refreshLists: true };
  },

  delivered(
    state: SessionState,
    msg: Extract<ChannelMessage, { type: "delivered" }>,
  ): StreamUpdate {
    const marks = markRead(state.marks, msg.client);
    return { state: marks === state.marks ? state : { ...state, marks } };
  },

  queue(state: SessionState, msg: Extract<ChannelMessage, { type: "queue" }>): StreamUpdate {
    return { state: { ...state, queues: applyQueue(state.queues, msg) } };
  },

  job(state: SessionState, msg: Extract<ChannelMessage, { type: "job" }>): StreamUpdate {
    return { state: { ...state, jobs: upsertJob(state.jobs, msg) } };
  },

  project(state: SessionState): StreamUpdate {
    return { state };
  },

  connections(state: SessionState): StreamUpdate {
    return { state };
  },
};

export function applyStreamMessage(state: SessionState, msg: ChannelMessage): StreamUpdate {
  if (!Object.hasOwn(STREAM_HANDLERS, msg.type)) return { state };
  const handler = STREAM_HANDLERS[msg.type] as (
    current: SessionState,
    message: ChannelMessage,
  ) => StreamUpdate;
  if (typeof handler !== "function") return { state };
  return handler(state, msg);
}

function mergeLoadedHistory(
  loadedHist: readonly ChannelMessage[],
  buffered: readonly ChannelMessage[],
): ChannelMessage[] {
  if (buffered.length === 0) return [...loadedHist];

  const resetChannels = new Set<string>();
  let collapsed: ChannelMessage[] = [];
  for (const line of buffered) {
    if (!isTranscriptLogMsg(line)) continue;
    if (line.type === "reset") {
      resetChannels.add(line.channel);
      collapsed = collapsed.filter((item) => item.channel !== line.channel);
      continue;
    }
    collapsed = appendLogMessages(collapsed, [line]);
  }

  const base =
    resetChannels.size > 0
      ? loadedHist.filter((line) => !resetChannels.has(line.channel))
      : [...loadedHist];
  if (collapsed.length === 0) return base;

  const seenIds = new Set<number>();
  for (const line of base) {
    if (line.id !== undefined) seenIds.add(line.id);
  }
  const unseen = collapsed.filter((line) => line.id === undefined || !seenIds.has(line.id));
  return unseen.length > 0 ? appendLogMessages(base, unseen) : base;
}

interface RefreshReplies {
  readonly statusRes: CallResult<StatusBody>;
  readonly settingsRes: CallResult<SettingsStatus>;
  readonly chatsRes: CallResult<ChatListing[]>;
  readonly slipsRes: CallResult<SlipsBody>;
  readonly featuresRes: CallResult<FeatureSummary[]>;
  readonly queuesRes: CallResult<Record<string, QueueView>>;
  readonly jobsRes: CallResult<JobsBody>;
}

interface RefreshClocks {
  readonly turnSince: number;
  readonly queueSince: number;
  readonly jobSince: number;
}

function mergeChatRunningState(
  chatsRes: CallResult<ChatListing[]>,
  prev: SessionState,
  turnUpdatedAt: ReadonlyMap<string, number>,
  turnSince: number,
): { readonly chats: readonly ChatListing[]; readonly running: ReadonlySet<string> } {
  if (!chatsRes.ok || !Array.isArray(chatsRes.body)) {
    return { chats: prev.chats, running: prev.running };
  }
  const nextRunning = new Set<string>(
    chatsRes.body.filter((chat) => chat.running).map((chat) => chat.id),
  );
  for (const [chatId, when] of turnUpdatedAt) {
    if (when <= turnSince) continue;
    if (prev.running.has(chatId)) nextRunning.add(chatId);
    else nextRunning.delete(chatId);
  }
  const chats = chatsRes.body.map((chat) => {
    const liveRunning = nextRunning.has(chat.id);
    return chat.running === liveRunning ? chat : { ...chat, running: liveRunning };
  });
  return { chats, running: nextRunning };
}

function mergeJobLists(
  jobsRes: CallResult<JobsBody>,
  prevJobs: readonly JobMsg[],
  jobUpdatedAt: ReadonlyMap<string, number>,
  jobSince: number,
): readonly JobMsg[] {
  if (!jobsRes.ok || !Array.isArray(jobsRes.body.jobs)) return prevJobs;
  const mergedJobs = new Map<string, JobMsg>();
  for (const job of jobsRes.body.jobs) mergedJobs.set(jobKey(job), job);
  for (const job of prevJobs) {
    const key = jobKey(job);
    const when = jobUpdatedAt.get(key);
    if (when !== undefined && when > jobSince) mergedJobs.set(key, job);
  }
  return [...mergedJobs.values()];
}

function resolveRefreshError(replies: RefreshReplies, prev: SessionState): string | null {
  const coreResults = [
    replies.statusRes,
    replies.chatsRes,
    replies.slipsRes,
    replies.featuresRes,
    replies.queuesRes,
  ];
  const coreFailure =
    coreResults.find((result) => !result.ok) ??
    (!replies.jobsRes.ok && replies.jobsRes.status !== 404 ? replies.jobsRes : null);
  if (coreFailure && !coreFailure.ok) return coreFailure.error;
  return prev.streamState === "reconnecting" ? prev.error : null;
}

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
  private readonly slipReplay = new Set<ChannelMessage[]>();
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
  private chatLoadBuffer: ChannelMessage[] | null = null;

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
    const clocks: RefreshClocks = {
      turnSince: ++this.turnClock,
      queueSince: ++this.queueClock,
      jobSince: ++this.jobClock,
    };
    const slipEvents: ChannelMessage[] = [];
    this.slipReplay.add(slipEvents);

    try {
      const replies = await this.fetchLists();
      if (!live() || this.closed) return;
      this.applyRefreshReplies(replies, clocks, slipEvents);
      if (this.state.activeChat !== null && replies.featuresRes.ok) {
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
    if (res.ok) this.setState({ ...this.state, change: res.body.change });
  }

  loadDiff(chatId: string, file: string): Promise<CallResult<ChangeDiffBody>> {
    return this.transport.request<ChangeDiffBody>({
      method: "GET",
      path: `/api/changes/diff?chat=${encodeURIComponent(chatId)}&file=${encodeURIComponent(file)}`,
      repo: this.repo,
    });
  }

  loadShot(fid: string, name: string, signal?: AbortSignal): Promise<CallResult<Blob>> {
    return this.transport.blob(
      `/api/features/${encodeURIComponent(fid)}/shots/${encodeURIComponent(name)}`,
      this.repo,
      signal,
    );
  }

  async answerSlip(
    slip: Pick<SlipMessage, "channel" | "key">,
    answer: SlipAnswerInput,
  ): Promise<CallResult<{ note: string }>> {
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
      const settled: ChannelMessage = {
        type: "decision",
        kind: "change",
        key: slip.key,
        channel: slip.channel,
        gate: null,
        taskId: null,
        approved: answer.approved,
      };
      this.recordSlipEvent(settled);
      const slips = applySlips(this.state.slips, [settled]);
      if (slips.length !== this.state.slips.length) this.setState({ ...this.state, slips });
    }
    return res;
  }

  async actCopy(chatId: string, to: CopyTo | "discard"): Promise<CallResult<{ note: string }>> {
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
  ): Promise<CallResult<{ ok: true }>> {
    const res = await this.transport.request<{ ok: true }>({
      method: "POST",
      path: `/api/features/${encodeURIComponent(fid)}/${action}`,
      repo: this.repo,
      body: reason ? { reason } : {},
    });
    if (res.ok && !this.closed) void this.refreshLists();
    return res;
  }

  async send(input: SendInput): Promise<CallResult<{ ok: true }>> {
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
      this.setState({ ...this.state, running: new Set(this.state.running).add(input.chat) });
    }

    const images: Pic[] = (input.images ?? []).map((image) => ({
      mediaType: image.mediaType,
      data: image.data,
      name: "image",
    }));
    const body = lobbyBody(
      input.text,
      input.chat,
      {
        model: input.model ?? "auto",
        effort: input.effort ?? "auto",
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.place !== undefined ? { place: input.place } : {}),
      },
      images,
      {
        ...(input.kind !== undefined ? { mode: input.kind } : {}),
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

  async stop(chatId: string): Promise<CallResult<StopBody>> {
    const res = await this.transport.request<StopBody>({
      method: "POST",
      path: "/api/lobby/stop",
      repo: this.repo,
      body: { chat: chatId },
    });
    if (res.ok && !this.closed && res.body.back.length > 0) {
      const marks = markBack(
        this.state.marks,
        res.body.back.map((item) => item.id),
      );
      this.setState({ ...this.state, marks });
    }
    return res;
  }

  async withdrawSteer(chatId: string, id: string): Promise<CallResult<WithdrawBody>> {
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

  stopAgent(channel: string, id: string): Promise<CallResult<{ ok: true; note: string }>> {
    return this.transport.request<{ ok: true; note: string }>({
      method: "POST",
      path: "/api/agents/stop",
      repo: this.repo,
      body: { channel, id },
    });
  }

  takeQueueItem(chatId: string, id: string): Promise<CallResult<{ item: QueuedMessage | null }>> {
    return this.transport.request<{ item: QueuedMessage | null }>({
      method: "POST",
      path: "/api/queue/take",
      repo: this.repo,
      body: { chat: chatId, id },
    });
  }

  resumeQueue(chatId: string): Promise<CallResult<{ ok: true }>> {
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

  private async fetchLists(): Promise<RefreshReplies> {
    const [statusRes, settingsRes, chatsRes, slipsRes, featuresRes, queuesRes, jobsRes] =
      await Promise.all([
        this.transport.request<StatusBody>({ method: "GET", path: "/api/status", repo: this.repo }),
        this.transport.request<SettingsStatus>({ method: "GET", path: "/api/settings" }),
        this.transport.request<ChatListing[]>({
          method: "GET",
          path: "/api/chats",
          repo: this.repo,
        }),
        this.transport.request<SlipsBody>({ method: "GET", path: "/api/slips", repo: this.repo }),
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
        this.transport.request<JobsBody>({ method: "GET", path: "/api/jobs", repo: this.repo }),
      ]);
    return { statusRes, settingsRes, chatsRes, slipsRes, featuresRes, queuesRes, jobsRes };
  }

  private applyRefreshReplies(
    replies: RefreshReplies,
    clocks: RefreshClocks,
    slipEvents: readonly ChannelMessage[],
  ): void {
    const prev = this.state;
    const status = replies.statusRes.ok ? replies.statusRes.body : prev.status;
    const settings = replies.settingsRes.ok ? replies.settingsRes.body : prev.settings;
    const { chats, running } = mergeChatRunningState(
      replies.chatsRes,
      prev,
      this.turnUpdatedAt,
      clocks.turnSince,
    );
    const slips = this.mergeSlips(replies.slipsRes, prev.slips, slipEvents);
    const features =
      replies.featuresRes.ok && Array.isArray(replies.featuresRes.body)
        ? replies.featuresRes.body
        : prev.features;
    const queues = this.mergeQueueViews(replies.queuesRes, prev.queues, clocks.queueSince);
    const jobs = mergeJobLists(replies.jobsRes, prev.jobs, this.jobUpdatedAt, clocks.jobSince);
    const error = resolveRefreshError(replies, prev);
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
  }

  private mergeSlips(
    slipsRes: CallResult<SlipsBody>,
    prevSlips: readonly SlipMessage[],
    slipEvents: readonly ChannelMessage[],
  ): readonly SlipMessage[] {
    if (!slipsRes.ok || !Array.isArray(slipsRes.body.slips)) return prevSlips;
    return slipEvents.length > 0
      ? applySlips(slipsRes.body.slips, slipEvents)
      : slipsRes.body.slips;
  }

  private mergeQueueViews(
    queuesRes: CallResult<Record<string, QueueView>>,
    prevQueues: Readonly<Record<string, QueueView>>,
    queueSince: number,
  ): Readonly<Record<string, QueueView>> {
    if (!queuesRes.ok || !queuesRes.body || typeof queuesRes.body !== "object") return prevQueues;
    const newerQueues = new Set<string>();
    for (const [chatId, when] of this.queueUpdatedAt) {
      if (when > queueSince) newerQueues.add(chatId);
    }
    return mergeQueues(queuesRes.body, prevQueues, newerQueues);
  }

  private setState(next: SessionState): void {
    if (this.closed) return;
    this.state = next;
    this.onState(this.state);
  }

  private recordSlipEvent(msg: ChannelMessage): void {
    for (const bucket of this.slipReplay) bucket.push(msg);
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
      onOpen: (): void => {
        if (this.closed || gen !== this.streamGen) return;
        const shouldResync = this.needsResync;
        this.needsResync = false;
        this.reconnectAttempt = 0;
        this.setState({ ...this.state, streamState: "live", error: null });
        if (shouldResync) this.resyncAfterReconnect();
      },
      onMessage: (msg: ChannelMessage): void => {
        if (this.closed || gen !== this.streamGen) return;
        this.handleStreamMessage(msg);
      },
      onError: (err: string): void => {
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

    if (active && !this.closed && gen === this.streamGen) this.streamClose = close;
    else close();
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.cancelPendingReconnect();
    const delay = nextBackoffMs(this.reconnectAttempt++);
    this.cancelReconnect = this.schedule((): void => {
      this.cancelReconnect = null;
      if (!this.closed) this.connectStream();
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

  private handleStreamMessage(msg: ChannelMessage): void {
    if (msg.type === "turn") this.turnUpdatedAt.set(msg.channel, ++this.turnClock);
    else if (msg.type === "queue") this.queueUpdatedAt.set(msg.channel, ++this.queueClock);
    else if (msg.type === "job") this.jobUpdatedAt.set(jobKey(msg), ++this.jobClock);
    else if (msg.type === "ask" || msg.type === "decision" || msg.type === "reset") {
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
    if (next !== this.state) this.setState(next);
    if (refreshLists) void this.refreshLists();
    if (refreshChange && this.state.activeChat !== null) {
      void this.refreshChange(this.state.activeChat);
    }
  }

  private async loadActiveChat(
    chatId: string,
    live: () => boolean,
    changeLive: () => boolean,
  ): Promise<void> {
    const buffered: ChannelMessage[] = [];
    this.chatLoadBuffer = buffered;

    const featureIds = ownedFeatures(this.state.features, chatId);
    for (const fid of featureIds) this.loadedFeatureLogs.add(fid);

    const [logRes, changeRes, ...featureLogRes] = await Promise.all([
      this.transport.request<ChannelMessage[]>({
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
        this.transport.request<ChannelMessage[]>({
          method: "GET",
          path: `/api/log?channel=${encodeURIComponent(fid)}`,
          repo: this.repo,
        }),
      ),
    ]);

    if (!live() || this.closed) return;
    if (this.chatLoadBuffer === buffered) this.chatLoadBuffer = null;

    const prev = this.state;
    const { log, error } = this.mergeChatLoadResult(
      prev,
      logRes,
      featureIds,
      featureLogRes,
      buffered,
    );
    const change = changeLive() && changeRes.ok ? changeRes.body.change : prev.change;
    this.setState({ ...prev, log, change, error });
  }

  private mergeChatLoadResult(
    prev: SessionState,
    logRes: CallResult<ChannelMessage[]>,
    featureIds: readonly string[],
    featureLogRes: readonly CallResult<ChannelMessage[]>[],
    buffered: readonly ChannelMessage[],
  ): { readonly log: readonly ChannelMessage[]; readonly error: string | null } {
    if (!logRes.ok || !Array.isArray(logRes.body)) {
      for (const fid of featureIds) this.loadedFeatureLogs.delete(fid);
      return { log: prev.log, error: logRes.ok ? prev.error : logRes.error };
    }
    const combined: ChannelMessage[] = [...logRes.body];
    for (let i = 0; i < featureIds.length; i++) {
      const fRes = featureLogRes[i];
      if (fRes?.ok && Array.isArray(fRes.body)) combined.push(...fRes.body);
      else this.loadedFeatureLogs.delete(featureIds[i]);
    }
    return {
      log: mergeLoadedHistory(combined, buffered),
      error: prev.streamState === "reconnecting" ? prev.error : null,
    };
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
        this.transport.request<ChannelMessage[]>({
          method: "GET",
          path: `/api/log?channel=${encodeURIComponent(fid)}`,
          repo: this.repo,
        }),
      ),
    );
    if (this.closed || epoch !== this.chatEpoch || this.state.activeChat !== chatId) return;

    const extra: ChannelMessage[] = [];
    for (let i = 0; i < missing.length; i++) {
      const res = results[i];
      if (res?.ok && Array.isArray(res.body)) extra.push(...res.body);
      else this.loadedFeatureLogs.delete(missing[i]);
    }
    if (extra.length === 0) return;

    const seenIds = new Set<number>();
    for (const line of this.state.log) {
      if (line.id !== undefined) seenIds.add(line.id);
    }
    const fresh = extra.filter((line) => line.id === undefined || !seenIds.has(line.id));
    if (fresh.length === 0) return;

    if (this.chatLoadBuffer !== null) this.chatLoadBuffer.unshift(...fresh);
    this.setState({ ...this.state, log: [...fresh, ...this.state.log] });
  }
}
