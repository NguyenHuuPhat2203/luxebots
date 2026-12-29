/**
 * What the server answers the web UI with: the shape of each JSON body, one place for both
 * sides (`ui/src` imports these as types; the server's handlers and `status()` methods
 * return them). Types only: no import.
 */

/** Last RateLimitEvent from the Claude CLI (subscription quota), any agent. */
export interface RateLimit {
  status: "allowed" | "allowed_warning" | "rejected";
  type?: string | null;
  utilization?: number | null;
  resets_at?: number | null;
}

export interface TaskSummary {
  id: string;
  role: string;
  depends_on: string[];
  /** `gate`: its change waits at the change gate */
  status: "pending" | "running" | "gate" | "done";
}

/** One row of GET /api/features. */
export interface FeatureSummary {
  id: string;
  /** The spec's title once there is one, else the start of the request. */
  title: string;
  state: string;
  /**
   * Why it stopped: what went wrong when `state` is "halted" or "ship_failed", the human's
   * reason (or the closed merge request) when it is "declined" (at the done gate, or cancelled).
   */
  halted: string;
  /** The gate this feature waits at (the `change` gate included), else null. */
  waiting: { gate: string; task_id: string | null } | null;
  /** The lobby chat the feature answers to (started or last decided there), else null. */
  chat: string | null;
  cost_usd: number;
  fix_round: number;
  model: string;
  effort: string;
  /** Its agents go ahead of the other features' in the line for a place (`/urgent`). */
  urgent: boolean;
  tasks: TaskSummary[];
  /** Claude Code session id per role: the raw conversation memory, resumed on every turn. */
  sessions: Record<string, string>;
  /** The feature's git branch when it works in a worktree of its own, else null. */
  branch: string | null;
  /** Its request to merge on the git host, once one was opened, else null. */
  pr: FeaturePR | null;
}

/** Which tool calls of a chat's developer wait for a human (`/settings approval`): none, what runs a command, or every write too. */
export type Approval = "yolo" | "exec" | "always-ask";

/** GET /api/status: what the server says about the requester. `user: ""` is a personal install. */
export interface StatusBody {
  logged_in: boolean;
  rate_limit: RateLimit | null;
  /** The project their UI shows. */
  repo: string;
  /** The ones they can switch to. */
  repos: string[];
  user: string;
  /** The desktop app runs this server: a page in a browser is then one more chat channel, not the whole interface. */
  app: boolean;
  /** May run the `ADMIN` commands; always true on a personal install. */
  admin: boolean;
  /** Whether this server has routines: a company server has none (the repo is not on its disk). */
  routines: boolean;
  /** The repo's `[staging] url` in `.luxebots/checks.toml`, where the first web page beside the chat starts; null when it declares none, its file does not load, or the repo is not on this server's disk. */
  preview: string | null;
  /** Why no agent can run until the human does something about the machine's Claude Code; null: one can. */
  setup: string | null;
  /** A newer luxebots, or a newer Claude Code than the machine's, is out (Settings › Account names it); false for who is no admin. */
  updates: boolean;
  /** The address of the signed-in subscription, to the admin; "" when there is none or it is not known. */
  email: string;
  /** Whether a task can go to the whole team (`/settings flows`). */
  flows: boolean;
  /** Which tool calls of a chat's developer wait for a human, as picked; null: nobody has picked yet, so the page asks (never on a company server). */
  approval: Approval | null;
  /** Whether a new task can work in a copy of its own: the project's folder is a git repository, on this server's disk. */
  copies: boolean;
}

/** The copy of the code a chat's task works in: a git worktree of the project on a branch of its own. */
export interface CopyView {
  branch: string;
  /** its folder */
  dir: string;
  /** the request to merge its branch, once there is one (`ref`: as its host writes it) */
  pr: { ref: string; url: string } | null;
  /** its work can become a request to merge: the project's remote is on a connected host, as last seen */
  host: boolean;
  /** the files both it and the project's folder changed, which kept it from going there; empty: none known */
  clash: string[];
}

/** What a human does with a task's copy: brings it into the folder, makes it a request to merge, has the agent put both sides together. */
export type CopyTo = "folder" | "pr" | "mix";

/** One row of GET /api/projects: a project the requester can switch to, and how many slips wait for a human in it. */
export interface ProjectRow {
  repo: string;
  waiting: number;
  /** it can be taken off the list (`POST /api/projects/remove`): not the install's own first project, nor on a company server */
  removable: boolean;
}

/** The Claude Code installed on the server's machine (`brains/claude_cli.ts`). */
export interface ClaudeCodeView {
  /** the program; "" when there is none */
  path: string;
  version: string | null;
  /** why it cannot serve a run, and what to do about it; null: it can */
  problem: string | null;
  /** the version to suggest; null: it is recent enough */
  newer: string | null;
}

/** luxebots itself (`core/release.ts`). */
export interface LuxebotsView {
  version: string;
  /** a newer release; null: none known */
  newer: string | null;
  /** where the releases are */
  url: string;
}

/** One row of GET /api/chats: `""` is the default web chat, `web:<8hex>` extra web chats, `vscode:<8hex>` Copilot conversations, `<app>:<chat>` the chats of a chat app (`telegram:<chat>[-<topic>]`, `discord:<channel>`), `web:inbox` and `web:routines` the notes the harness posts on its own. `source` is null for a feature's channel. */
export interface Chat {
  id: string;
  /** Its first human line. */
  title: string;
  /** Unix s of its last dated line. */
  updated: number;
  cost_usd: number;
  source: string | null;
  /** a turn of this chat runs or waits in line */
  running: boolean;
  /** the copy of the code it works in; absent: the project's folder */
  copy?: CopyView;
  /** an analysis task: its agent works as a data analyst (`chat/analyses.ts`) */
  analysis?: true;
}

/** One row of GET /api/search: a /search hit, the line's channel and place, and a snippet of its text. */
export interface Hit {
  channel: string;
  id: number;
  type: string | null;
  role: string | null;
  kind: string | null;
  text: string;
  at: number | null;
}

/** One row of GET /api/commands: a slash command, its arguments (as typed, "" for none) and what it does. */
export type CommandRow = readonly [name: string, args: string, about: string];

/** One bot connection, as GET /api/connections says it. Never holds the token. Ids are strings. */
export interface BotStatus {
  /** The name `/api/connections/<app>` and `/<app>` use. */
  app: string;
  /** What a user reads: "Telegram". */
  label: string;
  connected: boolean;
  name: string;
  /** The one allowed user id whose chat is the owner's (commands, slips, reports); "" when none. */
  owner: string;
  link: string;
  on: boolean;
  reports: boolean;
  error: string;
  allow: { id: string; name: string }[];
  /** `at`: unix s. */
  requests: { id: string; name: string; text: string; at: number }[];
  /** Company server: app user id -> server username. Present only on a company server. */
  users?: Record<string, string>;
}
export type Connections = Record<string, BotStatus>;

/** GET /api/account (admin only on a company server). Never holds a key. */
export interface AccountStatus {
  logged_in: boolean;
  method: "subscription" | "api key" | "none";
  email: string;
  rate_limit: RateLimit | null;
  claude_code: ClaudeCodeView;
  luxebots: LuxebotsView;
}

/** One key or token of the home's store (`core/secrets.ts`): what it is and how it was set; never its value. */
export interface SecretRow {
  name: string;
  label: string;
  set: boolean;
  updated_at: string | null;
  verified_at: string | null;
  /** the command that sets it when it has a flow of its own; null: the card sets it */
  where: string | null;
  /** an older file held a value this user could not read: it has to be set again */
  needs_reset: boolean;
}

/** GET /api/secrets (personal install, admin): every key and token, and whether a Claude subscription is signed in (kept by Claude Code itself, read-only here). */
export interface SecretsStatus {
  secrets: SecretRow[];
  subscription: boolean;
}

/** How much a watchdog's note matters: `nit` is for the human, `concern` goes to the developer too, `blocker` is raised to the human. */
export type WatchSeverity = "nit" | "concern" | "blocker";

/** One MCP server of the owner's (`core/mcp.ts`) as GET /api/mcp shows it; never a header or an environment value. */
export interface McpServerView {
  name: string;
  type: "stdio" | "http" | "sse";
  /** the command line of a stdio server, the address of a remote one */
  target: string;
  on: boolean;
  /** the roles (or custom agents) that get it; "all": every one that writes */
  roles: string[] | "all";
  /** the owner says it only reads, so a read-only role may have it too */
  reads: boolean;
  /** the name in the secrets store of its HTTP headers (remote) or environment (stdio) */
  secret: string;
  secret_set: boolean;
}

/** GET /api/mcp (personal install): the owner's MCP servers and how many there may be. */
export interface McpStatus {
  servers: McpServerView[];
  limit: number;
}

/** One of Claude's models as the picker shows it (`brains/claude_models.ts`). */
export interface ModelChoice {
  id: string;
  /** the short name whose newest model this is (`sonnet`): sent instead of the id it follows a newer one; "": an older version */
  alias: string;
  name: string;
  about: string;
  /** the efforts it takes; none: it takes no such setting */
  efforts: string[];
}
/** GET /api/models[?again=1]: what the machine's Claude Code offers. */
export interface ModelsBody {
  models: ModelChoice[];
  /** Claude Code's version; null: it is not here, or did not say */
  version: string | null;
  /** when it was asked (unix s) */
  at: number;
  /** why the list is only luxebots' own names of the newest; "": it is Claude Code's */
  why: string;
}

/** What one program (with what it was given) uses: a share of all processors in percent, and bytes of memory. */
export interface UsageRow {
  name: string;
  cpu: number;
  ram: number;
}
/** GET /api/usage: what the agents and their commands use of this machine; null: nothing runs. */
export interface UsageBody {
  /** the large ones, the most memory first */
  rows: UsageRow[];
  /** how many small ones are left out of `rows` */
  more: number;
  /** all together; `cpu` null: not known before the second look */
  cpu: number | null;
  ram: number;
  /** the machine's memory, and what of it is free */
  total: number;
  free: number;
}

/** What a column of a table holds, over all its rows. */
export interface ColumnSummary {
  kind: "number" | "date" | "text" | "empty";
  empty: number;
  /** how many cells of a column of numbers (or dates) are none */
  odd: number;
  distinct: number;
  /** there are more different values than were counted */
  more: boolean;
  /** of numbers and dates; else "" */
  low: string;
  high: string;
  /** the most common text; "": none is, or not known */
  top: string;
}
/** GET /api/code/summary?chat=&file=&sheet=: `why` it is not known, or each column in order. */
export interface SummaryBody {
  rows: number;
  columns: ColumnSummary[];
}

/** One role or subagent of GET /api/settings; `model`, `effort` null = the default. */
export interface RoleSetting {
  name: string;
  subagent: boolean;
  /** it only reads, so it may also run on `SettingsStatus.readers` */
  reader: boolean;
  model: string | null;
  effort: string | null;
}
/** GET /api/settings (admin only): one row per role and subagent, and the choices. */
export interface SettingsStatus {
  roles: RoleSetting[];
  /** the models only a reading role may use (`openai`, `google`) */
  readers: string[];
  efforts: string[];
  /** The prompt cache's time to live, null = the default. */
  cache: string | null;
  /** Whether the gated feature flow is on (`/settings flows on|off`). */
  flows: boolean;
  /** Which tool calls of a chat's developer wait for a human (`/settings approval`). */
  approval: Approval;
  /** The model the watchdog reviews the developer's turns on, null = off (`/settings watchdog`). */
  watchdog: string | null;
  /** What a feature may cost in USD, null = the default (`/settings cost`). */
  cost: number | null;
  /** What all agents together may cost in a day, in USD, null = no limit (`/settings daily`). */
  daily: number | null;
  /** What they have cost today, in USD. */
  spent_today: number;
  /** How many agents work at once, null = the default (`/settings parallel`). */
  parallel: number | null;
}

/** Where mail comes from: Outlook (Microsoft Graph), Gmail, or the mock mailbox that stands in for one. */
export type MailboxKind = "outlook" | "gmail" | "mock";

/** One mailbox of the inbox. `owner`: the address the last sign-in named ("" before any; not proof of a sign-in that still works); `error`: why its fetch fails now, or "". */
export interface InboxMailbox {
  kind: MailboxKind;
  owner: string;
  error: string;
}

/** GET /api/inbox (personal install). `mailboxes`: in the order outlook, gmail, mock; no client id or secret. `slack`: whether a webhook is set, never its URL. */
export interface InboxStatus {
  mailboxes: InboxMailbox[];
  on: boolean;
  digest_at: string;
  interval_s: number;
  keep_days: number;
  skip: string[];
  slack: boolean;
  cost_usd: number;
}

export type RoutineKind = "custom" | "cleanup" | "report" | "news" | "memory";

/** One row of GET /api/routines (personal install). `last_run`, `next_run`: local "YYYY-MM-DDTHH:MM:SS"; `next_run` null while paused. */
export interface RoutineStatus {
  id: string;
  kind: RoutineKind;
  when: string;
  model: string;
  prompt: string;
  slack: boolean;
  paused: boolean;
  last_run: string;
  next_run: string | null;
  cost_usd: number;
}

/** The prompt cache across a project's agent runs. */
export interface CacheNumbers {
  runs: number;
  input: number;
  cache_read: number;
  cache_write: number;
  cache_write_1h: number;
  resumed: number;
  expired: number;
  rewritten: number;
  changed: number;
  /** only when an hour cache is judged; negative = it would cost */
  hour_net?: number;
}

/** The numbers behind the "Changes" part of /stats: what the chat's developer left in the repo. */
export interface ChangeNumbers {
  total: number;
  open: number;
  /** passed on its own, on green checks */
  by_checks: number;
  by_human: number;
  sent_back: number;
  cost_usd: number;
  /** All the changes' cost over those approved; null while none is. */
  cost_per_approved: number | null;
  failed_checks: { name: string; count: number }[];
  weeks: {
    week: string;
    changes: number;
    approved: number;
    sent_back: number;
    cost_per_approved: number | null;
  }[];
}

/** The numbers behind /stats. */
export interface Scorecard {
  features: number;
  deployed: number;
  /** Stopped by a failure. */
  halted: number;
  /** Ended by a human's no at the done gate. */
  declined: number;
  open: number;
  cost_usd: number;
  first_answers: { who: string; gate: string; signed: number; asked: number }[];
  without_human: { by: string; count: number }[];
  cost_per_change: number | null;
  /** Approved / sent back change gates, behind `cost_per_change`. */
  changes_approved: number;
  changes_sent_back: number;
  deployed_means: { cost_usd: number; fix_rounds: number; median_s: number } | null;
  failed_checks: { name: string; count: number }[];
  weeks: {
    week: string;
    started: number;
    deployed: number;
    signed_first_pct: number | null;
    avg_cost_usd: number;
  }[];
  /** The chat developer's changes; null without one. */
  changes: ChangeNumbers | null;
  /** Null without usage. */
  cache: CacheNumbers | null;
}

/** One thing that keeps going wrong, with the rule or check that would stop it. */
export interface Proposal {
  problem: string;
  seen: number;
  kind: "rule" | "check";
  proposal: string;
}
/** A proposal as the last `/retro` report numbers it (`/retro apply <n>`). */
export interface ProposalRow extends Proposal {
  n: number;
}

/** GET /api/scorecard. */
export interface ScorecardBody {
  stats: Scorecard | null;
  retro: ProposalRow[];
}

/**
 * What a known CLI's output says (`src/repo/widgets.ts`): `meter` = done of total (null: not said yet), `stats` = labelled
 * values, `stage` = the latest line worth showing, `glance` = the one figure a row shows on its right.
 */
export interface JobView {
  title?: string;
  glance?: string;
  meter?: { label: string; done: number; total: number | null };
  stats?: { label: string; value: string }[];
  stage?: string;
}

/** What a trace line's `input` carries: a run's cost (`result`), a stream's markers (`delta`), what a tool call's block shows. */
export interface TraceInput {
  start?: boolean;
  json?: boolean;
  cost_usd?: number;
  tokens?: number;
  /** result: the run; tool_result and diff: the call, from its tool_use (server clock); task: the subagent's own */
  duration_ms?: number;
  /** the prompt of the run's last model call: what an editor shows as used */
  context_tokens?: number;
  output_tokens?: number;
  /** on a `result`: the context window of the model the run used (Claude only) */
  context_window?: number;
  is_error?: boolean;
  /** a `text` (kept) or `delta` (live) that is the model's thinking; `redacted`: the provider hid it */
  thinking?: boolean;
  redacted?: boolean;
  /** a tool_result or diff the log keeps only part of: how many lines the whole had, which end is kept */
  total_lines?: number;
  clip?: "head" | "tail";
  /** Bash: stopped before its end; timed out after N ms; started in the background (its task id); Claude's word on its exit */
  interrupted?: boolean;
  timed_out_ms?: number;
  background_id?: string;
  exit_note?: string;
  /** Codex: the command's exit code */
  exit_code?: number;
  /** what a known CLI's output says (src/repo/widgets.ts) */
  view?: JobView;
  /** Read: the first line shown, how many lines, of how many; an image was read */
  from_line?: number;
  lines?: number;
  total?: number;
  image?: boolean;
  /** Read, Grep, Glob, WebFetch: the tool cut its own answer */
  truncated?: boolean;
  /** Grep, Glob */
  files?: number;
  matches?: number;
  /** WebFetch */
  http_status?: number;
  bytes?: number;
  url?: string;
  /** WebSearch: the sources it found, at most 8 */
  sources?: { title: string; url: string }[];
  /** diff: its file, lines added and removed, a file the call created */
  file?: string;
  add?: number;
  del?: number;
  create?: boolean;
  /** task lines and the Agent call's tool_result: the subagent's progress */
  status?: string;
  last_tool?: string;
  tool_uses?: number;
  total_tokens?: number;
  requests?: number;
  model?: string;
  /** task lines: the subagent's task id, what `POST /api/agents/*` and `SendMessage` name it by */
  task_id?: string;
  task_type?: string;
  /** an `Agent` call's tool_use: the subagent it starts and what for (the model's own arguments) */
  subagent_type?: string;
  description?: string;
  /** an `Agent` call's tool_result that only says a background agent started: a `task` line ends it */
  async?: boolean;
  [other: string]: unknown;
}

/**
 * One message of a project's channels, as the server sends it and the web UI reads it (SSE and
 * the log). Every send goes through `Channels.push`, so each shape is checked once.
 * `channel` is where it belongs: a feature's id or a chat's. `id` = the log row, absent on
 * the messages no log keeps (`state`, `decision`, `reset`, `connections` and a trace's `delta`).
 */
export type ChannelMsg =
  /** every feature event; `chat` = the lobby chat that owns it */
  | {
      type: "state";
      channel: string;
      state: string;
      cost_usd: number;
      chat: string | null;
      id?: number;
    }
  /**
   * `at` (unix s): a notification, listed by the bell; `aside`: the answer to a `/btw` question, which the chat's
   * developer never saw; `watchdog`: the watchdog's note on a running turn, of that severity
   */
  | {
      type: "notify";
      channel: string;
      text: string;
      at?: number;
      aside?: true;
      id?: number;
      watchdog?: WatchSeverity;
    }
  /**
   * the first line of a chat forked from the chat `from` (`POST /api/chats/fork`): `title` is the original's, marked;
   * the copy of `from`'s lines before the picked message follows
   */
  | { type: "fork"; channel: string; from: string; title: string; at?: number; id?: number }
  /** /clear, /delete or a deleted chat: drop that channel's transcript */
  | { type: "reset"; channel: string; id?: number }
  /** the web UI switched repo: reload */
  | { type: "project"; channel: string; repo: string; id?: number }
  /** a bot was connected, changed or removed: the Connections tab reloads */
  | { type: "connections"; channel: string; id?: number }
  /**
   * `told`: typed while the chat's developer worked, it reads it at its next step (`delivered` says when);
   * `images`: how many it carried; `pdfs`: the names of the PDFs it carried; `client`: the id the sender gave it; `at`: unix s;
   * `seat`: who typed it when it was not the owner (a chat app's member or guest); `about`: asked in a PDF, and where; `fork`: its turn keeps the
   * point a new chat can be forked from (`POST /api/chats/fork`): absent on a line of an older build and on a steer
   */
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
  /**
   * a slip is put to a human: a feature's gate, a chat's change to keep or send back, or a
   * tool call waiting to run. `channel` = the feature or the chat it waits in; `key` names the
   * slip, unique in the channel, and starts with its kind (`SlipKind`). `gate` and `task_id`
   * are a gate's own: a chat's slip has neither. `rejecting`: the editor's picker asks what
   * should change
   */
  | {
      type: "ask";
      kind: "gate";
      key: string;
      channel: string;
      gate: string;
      text: string;
      task_id: string | null;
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
      task_id: null;
      data?: Record<string, unknown> | null;
      rejecting?: boolean;
      id?: number;
    }
  /**
   * a slip is over: a human answered it, from anywhere; `withdrawn`: it went away unanswered
   * (`approved` is false). `kind`, `gate` and `task_id` as its `ask` had them
   */
  | {
      type: "decision";
      kind: SlipKind;
      key: string;
      channel: string;
      gate: string | null;
      task_id: string | null;
      approved: boolean;
      withdrawn?: true;
      id?: number;
    }
  /** one visible step of an agent run; `call` = the tool call's id, `parent` = the Agent call a subagent step ran inside */
  | {
      type: "trace";
      channel: string;
      role: string;
      kind: "delta" | "text" | "tool_use" | "tool_result" | "diff" | "result" | "task";
      text: string;
      tool?: string | null;
      input?: TraceInput | null;
      call?: string | null;
      /** the plan task a feature's run works on (a stop names it); absent: not one, or a chat's line */
      task?: string | null;
      parent?: string | null;
      at?: number; // unix s when the channel pushed it
      id?: number;
    }
  /** the CLI's subscription quota, as it came */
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
  /** a chat's turn started (`running`) or ended (`ended`); live: never logged, like `state` */
  | {
      type: "turn";
      channel: string;
      running: boolean;
      ended?: "done" | "stopped" | "failed";
      id?: number;
    }
  /**
   * the chat's developer read the message the web UI sent with `client` as its id (a steer: `POST /api/lobby`);
   * live, never logged
   */
  | { type: "delivered"; channel: string; client: string; id?: number }
  /**
   * a chat's follow-up queue changed (`POST /api/lobby` with `follow_up`, a turn that ended, `Send next`, a take, Stop);
   * live, never logged. Sent after the `turn` message of the end that caused it
   */
  | {
      type: "queue";
      channel: string;
      cards: QueueCard[];
      paused: QueuePause | null;
      id?: number;
    }
  /** a job the harness runs itself (a declared check): one message per change, at most one a second; live, never logged.
   *  `started`/`ended`: unix s */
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

/** What a slip is for: a feature's `gate`, a chat's `change` (what its developer left) or a `tool` call waiting to run. */
export type SlipKind = "gate" | "change" | "tool";

/** A slip as the channel carries it: the `ask` message that puts it to a human. */
export type SlipMsg = Extract<ChannelMsg, { type: "ask" }>;

/** The `data` of a change slip: what the chat's developer left since the last approval. */
export type ChangeData = {
  id: number;
  files: { file: string; removed: number; added: number; endings?: number }[];
  /** what keeps it for a human whatever the checks say */
  held: string[];
  hints: string[];
  /** the last round of the repo's checks; `ok` null: it could not be run */
  checks: { name: string; ok: boolean | null }[];
  rounds: number;
  turns: number;
  /** the copy the change is in: approving it says where it goes (absent: it is in the project's folder already) */
  copy?: CopyView;
};

/** GET /api/changes?chat=: the change the chat has open, also while its turn still runs (the files it has written so far); `null`: none. `waiting`: its slip is up. */
export interface ChangeBody {
  change: {
    id: number;
    waiting: boolean;
    /** `endings`: the lines whose text is the same but whose ending (CRLF, LF) changed; `edited`: the human changed the file after the turn, so a Reject leaves it as it is now */
    files: { file: string; removed: number; added: number; endings: number; edited: boolean }[];
    /** the last round of the repo's checks; `ok` null: it could not be run */
    checks: { name: string; ok: boolean | null }[];
    held: string[];
    hints: string[];
  } | null;
}

/** GET /api/changes/diff?chat=&file=: one file of the open change from before the developer's turns to now, as unified diff text (what a Reject puts back). Lines are compared without their endings: `endings` says what changed on them (`Line endings changed: CRLF to LF, 240 lines`), empty when nothing did. `binary`: not text, `diff` is empty; `truncated`: the diff was cut. */
export interface ChangeDiffBody {
  file: string;
  diff: string;
  endings: string;
  binary: boolean;
  truncated: boolean;
}

/** GET /api/code?chat=: the files of the folder the chat works in (git's, not ignored, and the data files it ignores); `copy`: that is the task's own copy of the code. */
export interface CodeBody {
  files: string[];
  copy: boolean;
}

/** GET /api/code/file?chat=&file=: one of them. `hash` is what a save (PUT, `{text, base}`) names as its `base`; `text` null: it is not shown, `why` says why. */
export type CodeFileBody =
  | { text: string; hash: string; why?: undefined }
  | { text: null; why: string };

/** POST /api/code/file?chat=: what the human does to a file there; `to` and a new `file` are paths from that folder. The answer is `{file}`, its path now. Refused: 409 with the reason. A deleted file goes to the Recycle Bin. */
export type FileAct =
  | { do: "create"; file: string }
  | { do: "rename"; file: string; to: string }
  | { do: "delete"; file: string };

/** GET /api/code/table?chat=&file=&from=&count=&sheet=: some rows of a CSV, TSV, Excel, Parquet or SQLite file (`sheet`: of a workbook, or the table of a database; the first when it has none of that name). `why`: it could not be read as a table. */
export type TableBody =
  | {
      columns: string[];
      /** the rows from `from` on, the first being 0; the line with the columns' names is none */
      rows: string[][];
      from: number;
      total: number;
      /** a workbook's sheets or a database's tables and views, and the one these rows are of */
      sheets?: string[];
      sheet?: string;
      why?: undefined;
    }
  | { why: string };

/** A commit of the project's history, as the graph draws it; `at`: when it was written (unix seconds). */
export interface GitCommit {
  id: string;
  /** the first is the branch it was made on, the others were merged into it */
  parents: string[];
  subject: string;
  author: string;
  at: number;
}

/** A branch or tag. `ref` is its full name (`refs/heads/main`), which every request names it by. */
export interface GitRef {
  ref: string;
  name: string;
  kind: "branch" | "remote" | "tag";
  /** the commit it is at */
  id: string;
  at: number;
  /** a branch's: the remote branch it follows, and how many commits each has that the other has not */
  follows?: { name: string; ahead: number; behind: number };
  /** the channel (a chat, or a feature without one) whose copy of the code it is checked out in */
  task?: string;
  /** the other folder it is checked out in: it cannot be switched to or deleted here */
  elsewhere?: string;
}

/** GET /api/repo?ref=&limit=: the newest `limit` commits (of every branch and tag, or of `ref`); `git` null: the project's folder is not the top of a git repository. */
export interface GitBody {
  git: {
    /** the branch the folder is on; null: none (a commit was checked out by itself) */
    branch: string | null;
    /** the commit the folder is on; null: none yet */
    head: string | null;
    refs: GitRef[];
    commits: GitCommit[];
    /** there are older ones */
    more: boolean;
    /** the files of the folder that differ from its last commit; a renamed one is there twice, gone and new */
    left: { file: string; status: "added" | "deleted" | "changed" }[];
    /** the repository has a remote */
    remote: boolean;
    /** an agent works in the folder, or a change in it waits for an answer: until then its files stay as they are */
    busy: boolean;
  } | null;
}

/** GET /api/repo/commit?id= (and /api/repo/diff?id=&file=, a `ChangeDiffBody`, where an empty `id` is what is not committed): one commit; a merge's `files` are what it brought into its first parent. */
export interface GitCommitBody extends GitCommit {
  email: string;
  /** what its message says under the subject */
  body: string;
  /** `was`: the name a renamed file had; the counts are 0 for a `binary` one */
  files: {
    file: string;
    was?: string;
    status: "added" | "deleted" | "renamed" | "changed";
    added: number;
    removed: number;
    binary: boolean;
  }[];
  /** how many files it changed: `files` is cut when there are very many */
  total: number;
}

/** POST /api/repo: what the human does with a branch (a `ref`) or a commit (an `id`). */
export type GitAct =
  | { do: "fetch" | "pull" | "push" }
  /** a remote branch: the local one of its name, made when there is none */
  | { do: "switch"; ref: string }
  | { do: "merge"; ref: string }
  /** `sure`: also when it has commits no other branch has */
  | { do: "delete"; ref: string; sure?: boolean }
  /** at `from` (a `ref` or an `id`); `go`: and the folder switches to it */
  | { do: "create"; name: string; from: string; go: boolean }
  | { do: "pick" | "revert"; id: string }
  /** those of the folder's files that are not committed, and no other */
  | { do: "commit"; message: string; files: string[] };

/** The `data` of a tool slip: the call a chat's developer waits to make; `detail` is what it would do (the command, the file, the task). */
export type ToolData = {
  tool: string;
  tier: "write" | "exec";
  detail: string;
};

/** GET /api/slips: every slip waiting in the project (a feature's gate only while the flow is on). */
export interface SlipsBody {
  slips: SlipMsg[];
}

/** A job as the channel carries it. */
export type JobMsg = Extract<ChannelMsg, { type: "job" }>;

/** GET /api/jobs: every job running, and those that ended in the last 60 s. */
export interface JobsBody {
  jobs: JobMsg[];
}

/**
 * The answer of `POST /api/lobby/stop`: `back` = the steers the developer was not reported to have read
 * (`id` the one the web UI sent), for the composer to have again; `follow` = the chat's follow-up queue, drained by Stop.
 */
export interface StopBody {
  stopped: boolean;
  back: QueuedMsg[];
  follow_ups: QueuedMsg[];
}

/** Why a chat's follow-up queue waits for the human: its turn stopped or failed, or the server restarted with cards in it. */
export type QueuePause = "stopped" | "failed" | "restart";

/** A card of a chat's follow-up queue, as the web shows it: its images and PDFs only counted. */
export interface QueueCard {
  id: string;
  text: string;
  images: number;
  about?: PdfSpot;
}

/** The part of a PDF a message was written on, where its answer is shown too. */
export interface PdfSpot {
  /** the questions and answers on one part have one; the page's own id */
  thread: string;
  /** the PDF's path in the repo */
  file: string;
  /** from 1 */
  page: number;
  /** left, top, width and height, as shares of the page's */
  box: [number, number, number, number];
  /** how the document calls it ("Figure 1"), or its first words */
  label: string;
  /** its words, for the model; "" when the thread has asked about them already */
  quote: string;
  /** when words were chosen, not a whole part: each line of them as its page and its box, which may go on over pages */
  marks?: (readonly [page: number, left: number, top: number, width: number, height: number])[];
  /** the paragraph those words stand in, for the model, when it says more than they do */
  around?: string;
}

/** A chat's follow-up queue as the web shows it (`GET /api/queues` holds one per chat that has cards). */
export interface QueueView {
  cards: QueueCard[];
  paused: QueuePause | null;
}

/** A follow-up taken out of the queue, whole, for the composer (`POST /api/queue/take`, and `follow` of Stop). */
export interface QueuedMsg {
  id: string;
  text: string;
  images: { media_type: string; data: string; name?: string }[];
}

/** The answer of `POST /api/lobby/withdraw`: false when the developer's stream already has the steer. */
export interface WithdrawBody {
  removed: boolean;
}

/**
 * The answer of `POST /api/chats/fork`: the new chat's channel, and the picked message's words, for its composer.
 */
export interface ForkBody {
  channel: string;
  text: string;
}

/**
 * The `data` of a spec gate slip: the spec itself (`Spec` of domain.ts), whose open `questions` the human answers
 * at the gate. A spec an older log or a person made may have none.
 */
export interface SpecData {
  questions?: {
    question: string;
    options: string[];
    /** the option the spec assumes: an index into `options` */
    recommended: number;
    /** the option the human picked, when it is not the recommended one */
    answer?: string;
  }[];
  [other: string]: unknown;
}

/** A fact as the web UI lists it: one row of `facts` in GET /api/memory. */
export interface FactRow {
  id: number;
  text: string;
  kind: string;
  source: string;
  about: string[];
  by: string;
  /** Unix s. */
  at: number;
  confirmed: boolean;
  stale: string[];
  /** A retirement or a new fact waits for a human. */
  waiting: boolean;
  /** The briefs it was handed in, and how the gate answered the work after each: what tells a useful fact from noise. */
  briefed: number;
  passed: number;
  rejected: number;
}

/** GET /api/memory: the graph's facts, newest first, and the auto memory's files (`MEMORY.md` first, then by name). */
export interface MemoryBody {
  facts: FactRow[];
  files: { name: string; text: string; updated: number; hash: string }[];
}

/** One version of an auto memory note in its journal: GET /api/memory/<name>/history, newest first. `before`/`after` null: the note did not exist on that side (made, or deleted). */
export interface NoteVersion {
  n: number;
  /** Unix s. */
  at: number;
  /** Who changed it: "you", or the agent and its chat or feature ("developer · chat Slack files"). */
  by: string;
  before: string | null;
  after: string | null;
}

/**
 * The `data` of a done or bugs gate slip: the screenshots QA took of the running app; `note` is
 * the acceptance criterion a screenshot is the proof of, when it is one.
 */
export type Shots = { feature: string; shots: { name: string; note: string }[] };

/**
 * One version of a figure on the Canvas (`chat/canvas.ts`): a picture, a chart, a PDF or a page an agent of the project
 * made. The versions of one figure share `chat` and `of`.
 */
export interface Figure {
  /** what `DELETE /api/canvas/<id>` takes; null: QA's screenshot, which stays with its feature */
  id: number | null;
  /** the chat whose agent made it, or the one its feature answers to; null: no chat's */
  chat: string | null;
  title: string;
  of: string;
  /** its path in the repo; null: it is no file of it */
  file: string | null;
  /** how it is drawn: an `<img>`, a chart of its values (Plotly's JSON), a diagram of its words (Mermaid), or a frame */
  kind: "image" | "chart" | "diagram" | "pdf" | "page";
  /** the script that made it; null: not known */
  script: string | null;
  /** the data files it was made from: a path in the repo, or a full one outside it */
  data: string[];
  url: string;
  /** what the human changed by hand in this version, in words for an agent ("": drew on it); null: an agent made it */
  hand: string | null;
  /** what the human drew on the picture at `under`, which `url` shows drawn into it; null: nothing */
  drawn: { marks: FigureMark[]; under: string } | null;
  /** unix s */
  at: number;
}

/** What a human drew on a picture, in the colour `c` (`#rrggbb`); a place is a share of its width and height. */
export type FigureMark = { c: string } & (
  | { k: "text"; x: number; y: number; t: string }
  | { k: "arrow" | "rect" | "oval"; x: number; y: number; x2: number; y2: number }
  | { k: "pen"; p: (readonly [number, number])[] }
);

/**
 * POST /api/canvas/<id>: the human's version of a figure, put after its newest one. A chart or a diagram: `source`, its new
 * words, and `said`, what was changed. A picture: `marks`, and `picture` with them drawn into it (none: no mark is left).
 * Refused: 404 when it is gone, 400 with the reason.
 */
export interface FigureEdit {
  source?: string;
  said?: string;
  marks?: FigureMark[];
  picture?: { media_type: "image/png" | "image/jpeg"; data: string };
}
export interface FigureEdited {
  figure: Figure;
  /** which version of its figure it is, from 1 */
  version: number;
}

/** POST /api/code/erd?chat=&file=: the ERD of a SQLite file, drawn from its structure and put on the Canvas of that chat. Refused: 409 with the reason. */
export interface ErdBody {
  /** the figure's address on the Canvas */
  url: string;
}

/** GET /api/canvas: every figure of the project, newest first. */
export interface CanvasBody {
  figures: Figure[];
}

/** The git hosts a feature's branch can become a request to merge on. */
export type GitProvider = "gitlab" | "github";

/** Where a request to merge stands on its host. */
export type PRState = "open" | "merged" | "closed";

/** A feature's request to merge (GitLab: merge request, GitHub: pull request). `ref`: as its host writes it (`!12`, `#12`). */
export interface FeaturePR {
  provider: GitProvider;
  number: number;
  ref: string;
  url: string;
  state: PRState;
  branch: string;
  base: string;
  merged_by: string | null;
  merged_at: string | null;
  merge_commit: string | null;
  /** While it is open, as last seen on its host: the commit its CI ran on and how that ended (absent: none, or still running), whether it conflicts with its base. */
  head?: string;
  checks?: "passed" | "failed";
  conflict?: boolean;
}

/** Parsed remote reference for the active repo, as shown by GET /api/git. */
export interface GitRemoteView {
  provider: GitProvider;
  base_url: string;
  project_path: string;
}

/** One Git host entry in GET /api/git. Never holds the token. */
export interface GitHostStatus {
  provider: GitProvider;
  url: string;
  connected: boolean;
  user: string;
  error: string;
}

/** GET /api/git (personal install). Hosts ordered gitlab, github; never holds any token. */
export interface GitStatus {
  on: boolean;
  poll_interval_s: number;
  /** whether the repo bot answers `@luxebots` in this project's repo (kept per project, not in git.json) */
  bot: boolean;
  remote: GitRemoteView | null;
  hosts: GitHostStatus[];
}

/** `POST /api/<area>` (a Settings card's command): what the command said, whether it succeeded (`ok` false: a refusal it worded itself, such as a usage line), and the area's status afterwards. */
export interface AreaReply<S = unknown> {
  reply: string;
  ok: boolean;
  status: S;
}
