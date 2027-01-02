export interface RateLimit {
  status: "allowed" | "allowed_warning" | "rejected";
  type?: string | null;
  utilization?: number | null;
  resetsAt?: number | null;
}

export interface TaskSummary {
  id: string;
  role: string;
  dependsOn: string[];
  status: "pending" | "running" | "gate" | "done";
}

export interface FeatureSummary {
  id: string;
  title: string;
  state: string;
  stopReason: string;
  waiting: { gate: string; taskId: string | null } | null;
  chat: string | null;
  costUsd: number;
  fixRound: number;
  model: string;
  effort: string;
  urgent: boolean;
  tasks: TaskSummary[];
  sessions: Record<string, string>;
  branch: string | null;
  mergeRequest: MergeRequest | null;
  squad?: SquadKind;
  objections?: number;
}

export interface MethodReviewData {
  squad: "research";
  claim: string;
  checked: string;
  objections: { blocks: boolean; text: string }[];
}

export type Approval = "yolo" | "exec" | "always-ask";

export type Role =
  | "business-analyst"
  | "ai-engineer"
  | "software-engineer"
  | "ui-engineer"
  | "quality-assurance"
  | "devops-engineer"
  | "tech-lead"
  | "router";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export type Mode = "one" | "analysis" | "team";

export type SingleAgent =
  | "software-engineer"
  | "analyst"
  | "ai-engineer"
  | "ui-engineer"
  | "quality-assurance"
  | "devops-engineer"
  | "tech-lead"
  | "business-analyst";

export type SquadKind = "software" | "research";

export type TurnEnding = "done" | "stopped" | "failed";

export type RunState = "running" | TurnEnding;

export type TraceKind =
  | "delta"
  | "text"
  | "tool_use"
  | "tool_result"
  | "diff"
  | "result"
  | "task"
  | "rate_limit";

export interface Question {
  readonly question: string;
  readonly options: readonly string[];
  readonly recommended: number;
  readonly answer?: string;
}
export type SlipOutcome = "approved" | "rejected" | "withdrawn";

export interface StatusBody {
  loggedIn: boolean;
  rateLimit: RateLimit | null;
  project: string;
  projects: string[];
  user: string;
  admin: boolean;
  hasRoutines: boolean;
  preview: string | null;
  setup: string | null;
  hasUpdates: boolean;
  email: string;
  isTeamEnabled: boolean;
  approval: Approval;
  canUseCopies: boolean;
  host: string;
}

export interface CopyView {
  branch: string;
  dir: string;
  pr: { ref: string; url: string } | null;
  canRequestMerge: boolean;
  clash: string[];
}

export type CopyTo = "folder" | "pr" | "mix";

export interface ProjectRow {
  project: string;
  waiting: number;
  running: number;
  removable: boolean;
}

export interface ClaudeCodeView {
  path: string;
  version: string | null;
  problem: string | null;
  newer: string | null;
}

export interface LuxebotsView {
  version: string;
  newer: string | null;
  url: string;
}

export interface ChatListing {
  id: string;
  title: string;
  updatedAt: number;
  costUsd: number;
  source: string | null;
  running: boolean;
  copy?: CopyView;
  analysis?: true;
  agent?: SingleAgent;
}

export interface SearchHit {
  channel: string;
  id: number;
  type: string | null;
  role: string | null;
  kind: string | null;
  text: string;
  at: number | null;
}

export type CommandRow = readonly [name: string, args: string, about: string];

export interface BotStatus {
  app: string;
  label: string;
  connected: boolean;
  name: string;
  owner: string;
  link: string;
  on: boolean;
  reports: boolean;
  error: string;
  allow: { id: string; name: string }[];
  requests: { id: string; name: string; text: string; at: number }[];
  users?: Record<string, string>;
}
export type Connections = Record<string, BotStatus>;

export interface AccountStatus {
  loggedIn: boolean;
  method: "subscription" | "api key" | "none";
  email: string;
  rateLimit: RateLimit | null;
  claudeCode: ClaudeCodeView;
  luxebots: LuxebotsView;
}

export interface SecretRow {
  name: string;
  label: string;
  set: boolean;
  updatedAt: string | null;
  verifiedAt: string | null;
  where: string | null;
  needsReset: boolean;
}

export interface SecretsStatus {
  secrets: SecretRow[];
  subscription: boolean;
}

export type WatchSeverity = "nit" | "concern" | "blocker";

export interface McpServerView {
  name: string;
  type: "stdio" | "http" | "sse";
  target: string;
  on: boolean;
  roles: string[] | "all";
  reads: boolean;
  secret: string;
  secretSet: boolean;
}

export interface McpStatus {
  servers: McpServerView[];
  limit: number;
}

export interface RemoteStatus {
  on: boolean;
  origins: string[];
}

export interface ModelChoice {
  id: string;
  alias: string;
  name: string;
  about: string;
  efforts: string[];
}
export interface ModelsBody {
  models: ModelChoice[];
  version: string | null;
  askedAt: number;
  why: string;
}

export interface UsageRow {
  name: string;
  cpu: number;
  ramBytes: number;
}
export interface UsageBody {
  rows: UsageRow[];
  more: number;
  cpu: number | null;
  ramBytes: number;
  totalBytes: number;
  freeBytes: number;
}

export interface ColumnSummary {
  kind: "number" | "date" | "text" | "empty";
  empty: number;
  unparsable: number;
  distinct: number;
  hasMore: boolean;
  minimum: string;
  maximum: string;
  mostCommon: string;
}
export interface SummaryBody {
  rows: number;
  columns: ColumnSummary[];
}

export interface RoleSetting {
  name: string;
  subagent: boolean;
  reader: boolean;
  model: string | null;
  effort: string | null;
}
export interface SettingsStatus {
  roles: RoleSetting[];
  readers: string[];
  efforts: string[];
  cache: string | null;
  flows: boolean;
  approval: Approval;
  watchdog: string | null;
  cost: number | null;
  daily: number | null;
  spentToday: number;
  parallel: number | null;
  remote: RemoteStatus;
}

export type MailboxKind = "outlook" | "gmail" | "mock";

export interface InboxMailbox {
  kind: MailboxKind;
  owner: string;
  error: string;
}

export interface InboxStatus {
  mailboxes: InboxMailbox[];
  on: boolean;
  digestAt: string;
  intervalS: number;
  keepDays: number;
  skip: string[];
  slack: boolean;
  costUsd: number;
}

export type RoutineKind = "custom" | "cleanup" | "report" | "news" | "memory";

export interface RoutineStatus {
  id: string;
  kind: RoutineKind;
  when: string;
  model: string;
  prompt: string;
  slack: boolean;
  paused: boolean;
  lastRun: string;
  nextRun: string | null;
  costUsd: number;
}

export interface CacheNumbers {
  runs: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  resumed: number;
  expired: number;
  rewritten: number;
  changed: number;
  hourNet?: number;
}

export interface ChangeNumbers {
  total: number;
  open: number;
  byChecks: number;
  byHuman: number;
  sentBack: number;
  costUsd: number;
  costPerApproved: number | null;
  failedChecks: { name: string; count: number }[];
  weeks: {
    week: string;
    changes: number;
    approved: number;
    sentBack: number;
    costPerApproved: number | null;
  }[];
}

export interface Scorecard {
  features: number;
  deployed: number;
  halted: number;
  declined: number;
  open: number;
  costUsd: number;
  firstAnswers: { who: string; gate: string; signed: number; asked: number }[];
  withoutHuman: { by: string; count: number }[];
  costPerChange: number | null;
  changesApproved: number;
  changesSentBack: number;
  deployedMeans: { costUsd: number; fixRounds: number; medianS: number } | null;
  failedChecks: { name: string; count: number }[];
  weeks: {
    week: string;
    started: number;
    deployed: number;
    signedFirstPct: number | null;
    avgCostUsd: number;
  }[];
  changes: ChangeNumbers | null;
  cache: CacheNumbers | null;
}

export interface Proposal {
  problem: string;
  seen: number;
  kind: "rule" | "check";
  proposal: string;
}
export interface ProposalRow extends Proposal {
  number: number;
}

export interface ScorecardBody {
  stats: Scorecard | null;
  retro: ProposalRow[];
}

export interface JobView {
  title?: string;
  glance?: string;
  meter?: { label: string; done: number; total: number | null };
  stats?: { label: string; value: string }[];
  stage?: string;
}

export interface TraceInput {
  start?: boolean;
  json?: boolean;
  costUsd?: number;
  tokens?: number;
  durationMs?: number;
  contextTokens?: number;
  outputTokens?: number;
  contextWindow?: number;
  isError?: boolean;
  thinking?: boolean;
  redacted?: boolean;
  totalLines?: number;
  clip?: "head" | "tail";
  interrupted?: boolean;
  timedOutMs?: number;
  backgroundId?: string;
  exitNote?: string;
  exitCode?: number;
  view?: JobView;
  fromLine?: number;
  lines?: number;
  total?: number;
  image?: boolean;
  truncated?: boolean;
  files?: number;
  matches?: number;
  httpStatus?: number;
  bytes?: number;
  url?: string;
  sources?: { title: string; url: string }[];
  file?: string;
  add?: number;
  del?: number;
  create?: boolean;
  status?: string;
  lastTool?: string;
  toolUses?: number;
  totalTokens?: number;
  requests?: number;
  model?: string;
  taskId?: string;
  taskType?: string;
  subagent_type?: string;
  description?: string;
  async?: boolean;
  [other: string]: unknown;
}

export type ObjectionWeight = "blocks" | "weakens";

export interface Objection {
  weight: ObjectionWeight;
  lead: string;
  text: string;
}

export interface ChallengeData {
  card: string;
  objections: Objection[];
  checked: string;
  startedBy: "human" | "app";
}

export type ChannelMessage =
  | {
      type: "state";
      channel: string;
      state: string;
      costUsd: number;
      chat: string | null;
      id?: number;
    }
  | {
      type: "notify";
      channel: string;
      text: string;
      at?: number;
      aside?: true;
      id?: number;
      watchdog?: WatchSeverity;
      challenge?: ChallengeData;
      settles?: string;
    }
  | { type: "fork"; channel: string; from: string; title: string; at?: number; id?: number }
  | { type: "reset"; channel: string; id?: number }
  | { type: "project"; channel: string; repo: string; id?: number }
  | { type: "connections"; channel: string; id?: number }
  | {
      type: "human";
      channel: string;
      text: string;
      at?: number;
      told?: boolean;
      images?: number;
      pdfs?: string[];
      client?: string;
      seat?: "member" | "guest";
      fork?: true;
      about?: PdfSpot;
      id?: number;
    }
  | {
      type: "ask";
      kind: "gate";
      key: string;
      channel: string;
      gate: string;
      text: string;
      taskId: string | null;
      data?: Record<string, unknown> | null;
      rejecting?: boolean;
      id?: number;
    }
  | {
      type: "ask";
      kind: "change" | "tool";
      key: string;
      channel: string;
      gate: null;
      text: string;
      taskId: null;
      data?: Record<string, unknown> | null;
      rejecting?: boolean;
      id?: number;
    }
  | {
      type: "decision";
      kind: SlipKind;
      key: string;
      channel: string;
      gate: string | null;
      taskId: string | null;
      approved: boolean;
      withdrawn?: true;
      id?: number;
    }
  | {
      type: "trace";
      channel: string;
      role: string;
      kind: Exclude<TraceKind, "rate_limit">;
      text: string;
      tool?: string | null;
      input?: TraceInput | null;
      call?: string | null;
      task?: string | null;
      parent?: string | null;
      at?: number;
      id?: number;
    }
  | {
      type: "trace";
      channel: string;
      role: string;
      kind: "rate_limit";
      text: string;
      tool?: string | null;
      task?: string | null;
      input: RateLimit;
      call?: string | null;
      parent?: string | null;
      at?: number;
      id?: number;
    }
  | {
      type: "turn";
      channel: string;
      running: boolean;
      ended?: TurnEnding;
      id?: number;
    }
  | { type: "delivered"; channel: string; client: string; id?: number }
  | {
      type: "queue";
      channel: string;
      cards: QueueCard[];
      paused: QueuePause | null;
      id?: number;
    }
  | {
      type: "job";
      channel: string;
      job: string;
      kind: "check";
      label: string;
      status: "running" | "done" | "failed" | "cancelled";
      started: number;
      ended?: number;
      view?: JobView | null;
      id?: number;
    };

export type SlipKind = "gate" | "change" | "tool";

export type SlipMessage = Extract<ChannelMessage, { type: "ask" }>;

export interface ChangedFile {
  file: string;
  removed: number;
  added: number;
  endings?: number;
}

export type ChangeSummary = {
  id: number;
  files: ChangedFile[];
  checks: { name: string; ok: boolean | null }[];
  held: string[];
  hints: string[];
};

export type ChangeData = ChangeSummary & {
  rounds: number;
  turns: number;
  copy?: CopyView;
};

export interface ChangeBody {
  change:
    | (Omit<ChangeSummary, "files"> & {
        waiting: boolean;
        files: (ChangedFile & { endings: number; edited: boolean })[];
      })
    | null;
}

export interface ChangeDiffBody {
  file: string;
  diff: string;
  endings: string;
  binary: boolean;
  truncated: boolean;
}

export interface CodeBody {
  files: string[];
  copy: boolean;
}

export type CodeFileBody =
  | { text: string; hash: string; why?: undefined }
  | { text: null; why: string };

export type FileAct =
  | { do: "create"; file: string }
  | { do: "rename"; file: string; to: string }
  | { do: "delete"; file: string };

export type TableBody =
  | {
      columns: string[];
      rows: string[][];
      from: number;
      total: number;
      sheets?: string[];
      sheet?: string;
      why?: undefined;
    }
  | { why: string };

export interface GitCommit {
  id: string;
  parents: string[];
  subject: string;
  author: string;
  committedAt: number;
}

export interface GitRef {
  ref: string;
  name: string;
  kind: "branch" | "remote" | "tag";
  id: string;
  committedAt: number;
  follows?: { name: string; ahead: number; behind: number };
  channel?: string;
  elsewhere?: string;
}

export interface GitBody {
  git: {
    branch: string | null;
    head: string | null;
    refs: GitRef[];
    commits: GitCommit[];
    more: boolean;
    left: { file: string; status: "added" | "deleted" | "changed" }[];
    remote: boolean;
    busy: boolean;
  } | null;
}

export interface GitCommitBody extends GitCommit {
  email: string;
  body: string;
  files: {
    file: string;
    was?: string;
    status: "added" | "deleted" | "renamed" | "changed";
    added: number;
    removed: number;
    binary: boolean;
  }[];
  total: number;
}

export type GitAct =
  | { do: "fetch" | "pull" | "push" }
  | { do: "switch"; ref: string }
  | { do: "merge"; ref: string }
  | { do: "delete"; ref: string; sure?: boolean }
  | { do: "create"; name: string; from: string; go: boolean }
  | { do: "pick" | "revert"; id: string }
  | { do: "commit"; message: string; files: string[] };

export type ToolData = {
  tool: string;
  tier: "write" | "exec";
  detail: string;
  once?: boolean;
  definition?: MetricDefinition;
};

export interface MetricDefinition {
  name: string;
  means: string;
  script: string;
  value: string;
}

export interface MetricRow extends MetricDefinition {
  slug: string;
  endorsedBy: string;
  endorsedAt: number;
  changed: boolean;
}

export interface MetricsBody {
  metrics: MetricRow[];
}

export interface SlipsBody {
  slips: SlipMessage[];
}

export type JobMsg = Extract<ChannelMessage, { type: "job" }>;

export interface JobsBody {
  jobs: JobMsg[];
}

export interface StopBody {
  stopped: boolean;
  back: QueuedMessage[];
  followUps: QueuedMessage[];
}

export type QueuePause = "stopped" | "failed" | "restart";

export interface QueueCard {
  id: string;
  text: string;
  images: number;
  about?: PdfSpot;
}

export interface PdfSpot {
  thread: string;
  file: string;
  page: number;
  box: [number, number, number, number];
  label: string;
  quote: string;
  marks?: (readonly [page: number, left: number, top: number, width: number, height: number])[];
  around?: string;
}

export interface QueueView {
  cards: QueueCard[];
  paused: QueuePause | null;
}

export interface QueuedMessage {
  id: string;
  text: string;
  images: { mediaType: string; data: string; name?: string }[];
}

export interface WithdrawBody {
  removed: boolean;
}

export interface ForkBody {
  channel: string;
  text: string;
}

export interface SpecData {
  questions?: Question[];
  [other: string]: unknown;
}

export interface FactRow {
  id: number;
  text: string;
  kind: string;
  source: string;
  about: string[];
  by: string;
  at: number;
  confirmed: boolean;
  stale: string[];
  waiting: boolean;
  briefed: number;
  passed: number;
  rejected: number;
}

export interface MemoryBody {
  facts: FactRow[];
  files: { name: string; text: string; updated: number; hash: string }[];
}

export interface NoteVersion {
  n: number;
  at: number;
  by: string;
  before: string | null;
  after: string | null;
}

export type Shots = { feature: string; shots: { name: string; note: string }[] };

export interface FigureVersion {
  id: number | null;
  chat: string | null;
  title: string;
  figureKey: string;
  file: string | null;
  kind: "image" | "chart" | "diagram" | "pdf" | "page";
  script: string | null;
  data: string[];
  url: string;
  hand: string | null;
  drawn: { marks: FigureMark[]; under: string } | null;
  at: number;
}

export type FigureMark = { c: string } & (
  | { k: "text"; x: number; y: number; t: string }
  | { k: "arrow" | "rect" | "oval"; x: number; y: number; x2: number; y2: number }
  | { k: "pen"; p: (readonly [number, number])[] }
);

export interface FigureEdit {
  source?: string;
  said?: string;
  marks?: FigureMark[];
  picture?: { mediaType: "image/png" | "image/jpeg"; data: string };
}
export interface FigureEdited {
  figure: FigureVersion;
  version: number;
}

export interface ErdBody {
  url: string;
}

export interface CanvasBody {
  figures: FigureVersion[];
}

export type GitProvider = "gitlab" | "github";

export type MergeRequestState = "open" | "merged" | "closed";

export interface MergeRequest {
  provider: GitProvider;
  number: number;
  ref: string;
  url: string;
  state: MergeRequestState;
  branch: string;
  base: string;
  mergedBy: string | null;
  mergedAt: string | null;
  mergeCommit: string | null;
  head?: string;
  checks?: "passed" | "failed";
  conflict?: boolean;
}

export interface GitRemoteView {
  provider: GitProvider;
  baseUrl: string;
  projectPath: string;
}

export interface GitHostStatus {
  provider: GitProvider;
  url: string;
  connected: boolean;
  user: string;
  error: string;
}

export interface GitStatus {
  on: boolean;
  pollIntervalS: number;
  bot: boolean;
  remote: GitRemoteView | null;
  hosts: GitHostStatus[];
}

export interface AreaReply<S = unknown> {
  reply: string;
  ok: boolean;
  status: S;
}

export interface MobileDeviceView {
  id: string;
  name: string;
  sas: string;
  created_at: number;
  last_seen_at: number | null;
}

export interface MobileStatus {
  public_url: string | null;
  devices: MobileDeviceView[];
  pairing_active: boolean;
  pairing_expires_at: number | null;
}

export interface PairingPayload {
  version: 1;
  url: string;
  name: string;
  token: string;
  pub: string;
}

export interface PairingStartBody {
  ticket_id: string;
  expires_at: number;
  qr_svg: string;
  pair_url: string;
}

export interface PairingFinishBody {
  version: 1;
  token: string;
  pub: string;
  device_name: string;
}

export interface E2eEnvelope {
  version: 1;
  device_id: string;
  seq: number;
  timestamp: number;
  nonce: string;
  ciphertext: string;
}

export interface PairingFinishReply {
  version: 1;
  device_id: string;
  host: string;
  sas: string;
  confirm: E2eEnvelope;
}

export interface E2eRpcRequest {
  method: "GET" | "POST" | "DELETE";
  path: string;
  repo?: string;
  body?: unknown;
}

export interface E2eRpcResponse {
  status: number;
  content_type: string;
  body?: unknown;
  body_b64?: string;
  text?: string;
}

export interface E2eStreamOpen {
  repo: string;
  stream_id: string;
}

export interface E2eStreamFrame {
  version: 1;
  seq: number;
  nonce: string;
  ciphertext: string;
}
