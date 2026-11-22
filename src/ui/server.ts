/** The HTTP server: SSE broadcast hub (HumanChannel) + JSON API for the browser. */
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from "node:http";
import path from "node:path";
import { abortable, type Handle, isAbort, Queue, sleep, spawn } from "../aio.ts";
import type { ClaudeAuth } from "../auth.ts";
import { Background } from "../background.ts";
import type { Brain } from "../brain.ts";
import { KeyError, pyRound, ValueError } from "../compat.ts";
import { Context } from "../context.ts";
import {
  type Image,
  planFromDict,
  Role,
  type RunCost,
  Toolkit,
  type TraceEvent,
} from "../domain.ts";
import { memoryDir, memoryFile, memoryFiles, projectDir, slug } from "../home.ts";
import { INBOX_CHAT, Inbox } from "../inbox.ts";
import { Lobby } from "../lobby.ts";
import { Graph } from "../memory.ts";
import {
  chatSource,
  type Event,
  EventKind,
  EventStore,
  FakeInfra,
  type Feature,
  Gate,
  HumanChannel,
  Links,
  Orchestrator,
  UiLog,
  waitingGate,
} from "../orchestrator/index.ts";
import { asGate, type Json } from "../orchestrator/state.ts";
import { Roster } from "../roster.ts";
import { ROUTINES_CHAT, Routines } from "../routines.ts";
import { JsonSessionStore } from "../sessions.ts";
import { EFFORTS, Settings } from "../settings.ts";
import { card } from "../stats.ts";
import { Steer } from "../steer.ts";
import { LOCAL, type User, type Users } from "../users.ts";
import type { Hub } from "./chat_bridge.ts";
import { Commands, settingsStatus } from "./commands.ts";
import { DiscordChat } from "./discord_chat.ts";
import { ASK, Bridge, NO_TOOLS, type OutCall, remoteNote, toolkit, WAIT } from "./editor_tools.ts";
import { TelegramChat } from "./telegram_chat.ts";

export const DIST = path.resolve(import.meta.dirname, "..", "..", "web", "dist");
export const COOKIE = "luxebots_key"; // company server: the web UI's personal key
const CLOCK = 5; // seconds between two looks at what is due (the inbox's fetch, the routines)
/** Ends every refusal of a secret on the editor path. */
const LEAKED =
  "In a chat's first message Copilot may already have sent it to GitHub to title the chat: replace it.";

/** A pending job the server can watch and stop: `Handle` (`asyncio.Task`) or several of them. */
interface Job {
  readonly promise: Promise<unknown>;
  readonly done: boolean;
  abort(): void;
}

/** `Path.resolve()`: symlinks followed; a part that does not exist yet is kept as written. */
function resolveReal(p: string): string {
  const full = path.resolve(p);
  const rest: string[] = [];
  let dir = full;
  for (;;) {
    try {
      return path.join(realpathSync.native(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return full;
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class WebHumanChannel extends HumanChannel {
  private readonly log: UiLog | null;
  private readonly subs = new Set<Queue<Json>>();

  /**
   * Broadcast hub: every message goes to all SSE subscribers; everything but `delta`,
   * `state` and `decision` is also persisted in the UI log (with its row id) so the UI can
   * reload. No consumer reads a message's text for meaning: what happened is in fields.
   */
  constructor(log: UiLog | null = null) {
    super();
    this.log = log;
  }

  push(msg: Json): void {
    const live =
      ["state", "decision", "reset", "connections"].includes(msg.type) || msg.kind === "delta";
    if (this.log && !live) msg.id = this.log.append(msg.feature_id, msg);
    for (const q of this.subs) q.put(msg);
  }

  subscribe(): Queue<Json> {
    const q = new Queue<Json>();
    this.subs.add(q);
    return q;
  }

  unsubscribe(q: Queue<Json>): void {
    this.subs.delete(q);
  }

  override async ask(
    feature_id: string,
    gate: Gate,
    text: string,
    task_id: string | null,
    data: Json | null = null,
  ): Promise<void> {
    this.push({ type: "ask", feature_id, gate: String(gate), text, task_id, data });
  }

  override async notify(feature_id: string, text: string): Promise<void> {
    this.push({ type: "notify", feature_id, text });
  }

  trace(feature_id: string, role: Role, event: TraceEvent): void {
    this.push({
      type: "trace",
      feature_id,
      role: String(role),
      kind: event.kind,
      text: event.text,
      tool: event.tool,
      input: event.input,
      call: event.call,
      parent: event.parent,
    });
  }
}

/** Composer value -> explicit pick, or null when the router should decide. */
function auto(pick: unknown): string | null {
  return pick === undefined || pick === null || pick === "" || pick === "auto"
    ? null
    : (pick as string);
}

/** Composer effort -> explicit pick; null (the router decides) for auto and for anything that is no effort. */
function effortPick(pick: unknown): string | null {
  return EFFORTS.find((e) => e === pick) ?? null;
}

// Copilot wraps the user's words in housekeeping for its own model: the words sit in
// <userRequest> (Agent mode) or <prompt> (Ask mode) among <context>, <editorContext>,
// <attachments>, <reminderInstructions>, timestamps and "rename the chat" reminders. Only
// the words reach the router and the log; the editor blocks go to the developer apart.
const EDITOR_NOISE =
  /<(current_datetime|system_reminder|context|editorContext|attachments|tagged_files|reminderInstructions|environment_info|workspace_info)>.*?<\/\1>\s*/gs;
const USER_REQUEST = /<(userRequest|prompt)>(.*?)<\/\1>/s;

/** One message's text; content parts are joined (Python `str(None)` is "None"). */
function text(m: Json): string {
  let c = m.content ?? (Object.hasOwn(m, "content") ? null : "");
  if (Array.isArray(c)) {
    c = c
      .filter((p: Json) => p.type === "text")
      .map((p: Json) => p.text ?? "")
      .join("");
  }
  return c === null ? "None" : String(c);
}

/** The user's own words in one Copilot user message. */
function request(s: string): string {
  const hit = USER_REQUEST.exec(s);
  return (hit ? hit[2] : s).replace(EDITOR_NOISE, "").trim();
}

export function lastUserText(messages: Json[]): string {
  const m = messages.findLast((x) => x.role === "user");
  return m ? request(text(m)) : "";
}

export const ASK_TOOL = "vscode_askQuestions"; // VS Code's own question picker, offered in Agent mode

/**
 * A gate slip as the arguments of VS Code's question picker: the spec's open questions
 * first (the recommended option marked, free text allowed), then Approve or Reject (click,
 * or arrows + Enter). Only a picked option decides: free text is what the picker's
 * auto-reply/Autopilot answers with. A picked Reject comes back as one more picker
 * (`rejecting`): what should change.
 */
function gateQuestion(ask: Json): Json {
  const fid = ask.feature_id;
  const gate = ask.gate;
  const task = ask.task_id ? ` of task ${ask.task_id}` : "";
  if (ask.rejecting) {
    const what = `Reject the ${gate}${task} of feature ${fid}: what should change?`;
    return { questions: [{ header: `${fid} · what to change`, question: what.slice(0, 200) }] };
  }
  const open: Json[] = gate === "spec" ? (ask.data?.questions ?? []) : [];
  return {
    questions: [
      ...open.map((q, i) => ({
        header: `${fid} · Q${i + 1}`,
        question: q.question.slice(0, 200),
        options: (q.options as string[]).map((o, j) =>
          j === q.recommended ? { label: o, recommended: true } : { label: o },
        ),
        allowFreeformInput: true,
      })),
      {
        header: `${fid} · ${gate}`,
        question: `Approve the ${gate}${task} of feature ${fid}?`.slice(0, 200),
        options: [{ label: "Approve" }, { label: "Reject" }],
        allowFreeformInput: false,
      },
    ],
  };
}

/**
 * The spec with the human's picks on its open questions (`answer`); null when the
 * picker left them all alone (the spec's recommended answers stand).
 */
function answered(ask: Json, answers: Json): Json | null {
  const spec: Json = ask.data || {};
  let hit = false;
  const questions = ((spec.questions ?? []) as Json[]).map((q, i) => {
    const a: Json = answers[`${ask.feature_id} · Q${i + 1}`] || {};
    const got = (a.selected || [])[0] || a.freeText;
    hit = hit || Boolean(got);
    return got ? { ...q, answer: got } : q;
  });
  return hit ? { ...spec, questions } : null;
}

/**
 * One chat's messages -> text for a plain chat window. Follows the chat plus every
 * feature that answers to it (`fids`; a `state` message names the chat a feature
 * belongs to, so one started or decided this turn joins in).
 *
 * The chat's own agent (the developer) shows in full: `delta` streams its words; the
 * `text` block that follows them is the same words again, shown only when nothing
 * streamed (one-liners, FakeBrain); a tool call's JSON deltas are skipped, the
 * `tool_use` marker says it better. A feature agent shows like an omp subagent: one line
 * when it starts, one when it ends (tools, cost, time), then its gate slip once; its
 * words, tools and diffs live in the web UI's run cards. Subagent steps (`parent`) are
 * skipped. With `box` the slips are also kept in `asks` for the caller to put to the
 * editor's question picker. `usage` = the chat's last result cost dict (tokens for the
 * editor). Tools in `drawn` (the editor's, lent this turn) get no marker: the editor
 * runs and draws those calls itself, a marker would show each one twice.
 */
export class Lines {
  fids: Set<string>;
  readonly chat: string;
  readonly box: boolean;
  readonly drawn: ReadonlySet<string>;
  asks: Json[] = [];
  usage: Partial<RunCost> = {};
  private streamed = false;
  private open = false; // the last emitted text left its line unterminated
  private runs = new Map<string, number>(); // running feature agent -> tool calls

  constructor(fids: Set<string>, chat = "", box = false, drawn: ReadonlySet<string> = new Set()) {
    this.fids = fids;
    this.chat = chat;
    this.box = box;
    this.drawn = drawn;
  }

  call(msg: Json): string | null {
    const s = this.line(msg);
    if (s) this.open = !s.endsWith("\n");
    return s;
  }

  private line(msg: Json): string | null {
    const fid: string = msg.feature_id ?? "";
    const own = fid === this.chat;
    if (msg.type === "state" && msg.chat === this.chat) this.fids.add(fid);
    if (own && msg.kind === "result" && (msg.parent ?? null) === null) {
      this.usage = msg.input || {};
    }
    if (
      !(own || this.fids.has(fid)) ||
      ["human", "state", "decision", "reset", "connections"].includes(msg.type)
    ) {
      return null;
    }
    if ((msg.parent ?? null) !== null) return null;
    if (msg.type === "ask") {
      const task = msg.task_id ? ` · task ${msg.task_id}` : "";
      const slip = `\n\n**Gate \`${msg.gate}\` · ${fid}${task}**\n${msg.text}\n`;
      if (this.box) {
        this.asks.push(msg);
        return slip;
      }
      return `${slip}\nReply here to approve it or say what to change, or \`/approve ${fid}\` · \`/reject ${fid} <what to change>\`.\n`;
    }
    if (msg.type === "notify") {
      // a line in italics; a command's list stays markdown
      return msg.text.includes("\n") ? `\n${msg.text}\n` : `\n*${msg.text}*\n`;
    }
    if (!own) return this.featureAgent(fid, msg);
    const kind = msg.kind;
    if (kind === "rate_limit") return null; // sidebar quota only; never ends a streamed block
    if (kind === "delta") {
      const flags: Json = msg.input || {};
      if (flags.json) return null; // a tool call's arguments
      if (flags.start) return this.open && (msg.tool ?? null) === null ? "\n" : null; // new block
      this.streamed = true;
      return msg.text;
    }
    const streamed = this.streamed;
    this.streamed = false;
    if (kind === "text") return streamed ? null : `\n${msg.text}\n`;
    if (kind === "tool_use")
      return this.drawn.has(msg.tool) ? null : `\n\`⌁ ${msg.tool} ${msg.text}\`\n`;
    if (kind === "result") return `\n\n_${msg.role} · ${msg.text}_\n`;
    return null;
  }

  private featureAgent(fid: string, msg: Json): string | null {
    const kind = msg.kind;
    const run = `${fid}\u0000${msg.role}`;
    if (kind === "rate_limit" || kind === "task") return null;
    let start: string | null = null;
    if (!this.runs.has(run)) {
      this.runs.set(run, 0);
      start = `\n▸ **${msg.role}** · ${fid}\n`;
    }
    if (kind === "tool_use") this.runs.set(run, (this.runs.get(run) as number) + 1);
    if (kind !== "result") return start;
    const tools = this.runs.get(run) as number;
    this.runs.delete(run);
    const c: Partial<RunCost> = msg.input || {};
    const bits = [`${tools} tools`, `$${pyRound(c.cost_usd ?? 0, 3).toFixed(3)}`];
    if (c.duration_ms) bits.push(`${pyRound(c.duration_ms / 1000).toFixed(0)}s`);
    const mark = c.is_error ? "✗" : "✓";
    return `${start ?? ""}${mark} ${msg.role} · ${fid} · ${bits.join(" · ")}\n`;
  }
}

/**
 * One repository the agents work in, with its own event log, sessions and lobby.
 * The CLI builds the default one (`workspaces/`); the editor endpoint builds more on demand,
 * keyed by the workspace the editor reports (VS Code's `Current working directory`). On a
 * company server it is one user's (`user`) and the repository is not here: `workspace` =
 * the folder as that user's editor names it, `repo` = an empty folder the agents start in.
 * `routines` is null on a company server: the repo is not on its disk.
 */
export interface Project {
  readonly repo: string;
  readonly orch: Orchestrator;
  readonly lobby: Lobby;
  readonly context: Context;
  readonly log: UiLog;
  readonly channel: WebHumanChannel;
  readonly user: string;
  readonly workspace: string;
  readonly steer: Steer | null;
  readonly routines: Routines | null;
}

/** A `Project` with the dataclass's defaults. */
export function newProject(
  init: Pick<Project, "repo" | "orch" | "lobby" | "context" | "log" | "channel"> & Partial<Project>,
): Project {
  return { user: "", workspace: "", steer: null, routines: null, ...init };
}

/**
 * `state` = where its log and sessions go (default: `projectDir(repo)`); with it,
 * `user` and `workspace` describe a company server's project (see `Project`).
 */
export function buildProject(
  repo: string,
  brain: Brain,
  root: string,
  state: string | null = null,
  user = "",
  workspace = "",
): Project {
  const project = state ?? projectDir(repo);
  mkdirSync(project, { recursive: true });
  const marker = state ? workspace : resolveReal(repo);
  writeFileSync(path.join(project, "repo.txt"), marker, "utf-8");
  const sessions = new JsonSessionStore(path.join(project, "sessions.json"));
  const log = new UiLog(path.join(project, "events.db"));
  const channel = new WebHumanChannel(log);
  const background = new Background();
  const links = new Links(path.join(project, "links.json"));
  const memory = new Graph(path.join(project, "memory.db"), state ? null : repo, memoryDir(repo));
  const orch = new Orchestrator(
    new EventStore(path.join(project, "events.db")),
    brain,
    sessions,
    channel,
    new FakeInfra(),
    Object.fromEntries(Object.values(Role).map((r) => [r, repo])),
    {
      shots: state ? null : path.join(project, "shots"),
      onTrace: (fid, role, ev) => channel.trace(fid, role, ev),
      settings: new Settings(path.join(root, "settings.json")),
      roster: new Roster(path.join(root, "agents")),
      background,
      links,
      memory,
    },
  );
  if (state) orch.rememberAll(); // a company server never resumes: its graph is rebuilt from the log here

  /**
   * What a UI needs to know happened, as fields: the feature's state and the chat it
   * answers to; a human's answer to a gate.
   */
  orch.onState = (f: Feature, e: Event) => {
    channel.push({
      type: "state",
      feature_id: f.id,
      state: String(f.state),
      cost_usd: f.cost_usd,
      chat: links.chat(f.id),
    });
    if (e.kind === EventKind.APPROVED || e.kind === EventKind.REJECTED) {
      channel.push({
        type: "decision",
        feature_id: f.id,
        gate: String(e.payload.gate),
        task_id: e.payload.task_id ?? null,
        approved: e.kind === EventKind.APPROVED,
      });
    }
  };
  const lobby = new Lobby(orch, brain, sessions, channel, background, repo, (fid, role, ev) =>
    channel.trace(fid, role as Role, ev),
  );
  lobby.said = (chat) => log.said(chat);
  const context = new Context(sessions, log, brain, channel, background, repo);

  const routineNote = (text: string): void => {
    channel.push({
      type: "notify",
      feature_id: ROUTINES_CHAT,
      text,
      at: Math.trunc(Date.now() / 1000),
    });
  };

  const routines = state
    ? null
    : new Routines(path.join(project, "routines.json"), repo, brain, orch, routineNote);
  const steer = new Steer(orch, brain, repo);
  return { repo, orch, lobby, context, log, channel, user, workspace, steer, routines };
}

const WORD = /\s*\S+|\s+/g; // a word with its leading space; keeps newlines intact

// Ask mode: "Current working directory: X" in the system prompt's <environment_context>.
// Agent mode: "...workspace with the following folders:\n- X " in the first user message.
const EDITOR_CWD = /(?:Current working directory: |the following folders:\s*\n- )([^\n]+)/;
const ABS_PATH = /[A-Za-z]:[\\/][^\s`'"<>|*?]+/g; // a Windows path in the prompt

/** `PureWindowsPath(p).parts`, lower-cased for comparing (Windows paths are case-blind). */
function winParts(p: string): string[] {
  const root = path.win32.parse(p).root;
  const rest = p
    .slice(root.length)
    .split(/[\\/]+/)
    .filter((s) => s !== "" && s !== ".");
  return [...(root ? [root.replaceAll("/", "\\")] : []), ...rest].map((s) => s.toLowerCase());
}

/**
 * The workspace folder VS Code names in its prompt (first folder of a multi-root one):
 * resolved, and only when it is a directory here; `remote` (company server): as written,
 * a folder on the user's machine. When it names none (Ask mode sometimes), the known
 * workspace holding a file the prompt mentions (open file, attachment), deepest first.
 */
export function editorCwd(messages: Json[], known: string[] = [], remote = false): string | null {
  for (const m of messages) {
    const hit = ["system", "user"].includes(m.role) ? EDITOR_CWD.exec(text(m)) : null;
    if (hit) {
      const ws = hit[1].trim();
      if (remote) return ws;
      return isDir(ws) ? resolveReal(ws) : null;
    }
  }
  const said = messages
    .filter((m) => m.role === "user")
    .map(text)
    .join("\n");
  // Windows paths whatever this machine runs: `ABS_PATH` finds no other kind.
  const repos = [...known].sort((a, b) => winParts(b).length - winParts(a).length);
  for (const hit of said.matchAll(ABS_PATH)) {
    const p = winParts(hit[0].replace(/[.,:;)]+$/, ""));
    for (const repo of repos) {
      const r = winParts(repo);
      if (p.length >= r.length && r.every((part, i) => p[i] === part)) return repo;
    }
  }
  return null;
}

const ENVIRONMENT = /<environment_info>(.*?)<\/environment_info>/s;

/** What Copilot says about the user's machine (OS, default shell), on one line. */
function environment(messages: Json[]): string {
  for (const m of messages) {
    const hit = m.role === "user" ? ENVIRONMENT.exec(text(m)) : null;
    if (hit) return hit[1].split(/\s+/).filter(Boolean).join(" ");
  }
  return "";
}

/**
 * One chat per Copilot conversation. Copilot resends the whole history but no id, so
 * the conversation's first request (+ workspace) names it. ponytail: two conversations
 * opened with the same words in one workspace share a chat; Copilot summarizing a long
 * history changes the first request and starts a new one.
 */
export function chatId(messages: Json[], repo: string): string {
  const users = messages.filter((m) => m.role === "user").map(text);
  const asked = users.filter((t) => USER_REQUEST.test(t)); // Agent mode: skip context-only
  const first = (asked.length > 0 ? asked : users.length > 0 ? users : [""])[0];
  return `vscode:${createHash("sha1")
    .update(`${repo}\n${request(first)}`)
    .digest("hex")
    .slice(0, 8)}`;
}

// What Copilot tells its own model about the editor that is worth passing on: the open file
// and selection, attached files and symbols (#file, #sym). Its tool reminders are not.
const EDITOR_KEEP = /<(editorContext|attachments|tagged_files)>.*?<\/\1>/gs;
const DATA_URL = /^data:(image\/[\p{L}\p{N}_.+-]+);base64,(.+)/su;

function lastUser(messages: Json[]): Json {
  return messages.findLast((m) => m.role === "user") ?? {};
}

export function editorContext(messages: Json[]): string {
  return [...text(lastUser(messages)).matchAll(EDITOR_KEEP)].map((h) => h[0]).join("\n");
}

/** Pasted images (`image_url` data URLs) of the last user message; remote URLs skipped. */
export function images(messages: Json[]): Image[] {
  const c = lastUser(messages).content;
  const parts: Json[] = Array.isArray(c) ? c : [];
  return parts
    .filter((p) => p.type === "image_url")
    .map((p) => p.image_url?.url ?? "")
    .flatMap((u: string) => {
      const h = DATA_URL.exec(u);
      return h ? [{ media_type: h[1], data: h[2] }] : [];
    });
}

/**
 * What one editor chat lends, kept across its requests: the bridge its tool calls go
 * out through (the developer's and every feature agent's it set off; any open response
 * of the chat that offers tools carries them), the tools its last Agent-mode request
 * offered, and (company server) the `Toolkit.note` that goes with them.
 */
class EditorChat {
  bridge = new Bridge();
  offered: Json[] = [];
  note = "";
}

type Step = string | OutCall[];

/**
 * One editor turn across requests: its lines, tool bridge, running agent task, and
 * the gate slips it put to the editor's question picker (call id -> ask).
 */
class EditorTurn {
  readonly it: AsyncGenerator<Step, void, undefined>;
  readonly bridge: Bridge;
  readonly lines: Lines;
  readonly task: Job;
  readonly project: Project;
  readonly chat: string;
  readonly gates: Map<string, Json>;
  /** Aborted by `stop`: ends the turn's `it` at its next wait. */
  readonly stopped: AbortController;

  constructor(
    it: AsyncGenerator<Step, void, undefined>,
    bridge: Bridge,
    lines: Lines,
    task: Job,
    project: Project,
    chat: string,
    gates: Map<string, Json>,
    stopped: AbortController,
  ) {
    this.it = it;
    this.bridge = bridge;
    this.lines = lines;
    this.task = task;
    this.project = project;
    this.chat = chat;
    this.gates = gates;
    this.stopped = stopped;
  }
}

/**
 * Stop: cancel the agent (the claude process ends, its session keeps the last turn)
 * and close the turn's stream.
 */
function stop(t: EditorTurn): void {
  t.task.abort();
  t.stopped.abort();
  t.it.return(undefined).catch(() => {});
}

/**
 * What a call waiting on the editor gets when its result never comes: the human sent a new
 * message instead (VS Code cancels a call it was asking about, or the whole request).
 */
export const NOT_RUN =
  "no result came back: the human sent a new message instead (the call may not have run)";

type Handler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

/** The host (and port) a URL names: `urlsplit(url).netloc`. */
function netloc(url: string): string {
  return /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/([^/?#]*)/.exec(url)?.[1] ?? "";
}

function sendJson(res: ServerResponse, body: unknown, status = 200, headers: Json = {}): void {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": data.length,
    ...headers,
  });
  res.end(data);
}

function sendPlain(res: ServerResponse, status: number, body: string, headers: Json = {}): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...headers });
  res.end(body);
}

/**
 * Refuses a write that a page of another site sends from the user's browser (the
 * server listens on this machine, where any open tab can reach it): a browser names the
 * sending page in `Origin`, and here that must be the host the request was sent to.
 * Editors and scripts send no `Origin` and pass.
 */
export function SameOrigin(next: Handler): Handler {
  return (req, res) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method ?? "GET")) {
      const origin = req.headers.origin;
      if (origin !== undefined && netloc(origin) !== req.headers.host) {
        return sendJson(res, { error: "cross-origin request refused" }, 403);
      }
    }
    return next(req, res);
  };
}

/** The request as a handler sees it. */
class Req {
  readonly raw: IncomingMessage;
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  params: Record<string, string> = {};
  user: User = LOCAL;

  constructor(raw: IncomingMessage) {
    this.raw = raw;
    this.method = raw.method ?? "GET";
    const url = raw.url ?? "/";
    const q = url.indexOf("?");
    const p = q < 0 ? url : url.slice(0, q);
    this.query = new URLSearchParams(q < 0 ? "" : url.slice(q + 1));
    try {
      this.path = decodeURIComponent(p);
    } catch {
      this.path = p;
    }
  }

  get headers(): IncomingHttpHeaders {
    return this.raw.headers;
  }

  header(name: string): string {
    const v = this.raw.headers[name];
    return (Array.isArray(v) ? v[0] : v) ?? "";
  }

  cookie(name: string): string {
    for (const part of this.header("cookie").split(";")) {
      const i = part.indexOf("=");
      if (i >= 0 && part.slice(0, i).trim() === name) {
        const v = part.slice(i + 1).trim();
        return v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v;
      }
    }
    return "";
  }

  /** `http` or `https`; a proxy on this machine says which in `X-Forwarded-Proto`. */
  get scheme(): string {
    if ("encrypted" in this.raw.socket && this.raw.socket.encrypted) return "https";
    const peer = this.raw.socket.remoteAddress ?? "";
    const forwarded = this.header("x-forwarded-proto").split(",")[0].trim();
    return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer) && forwarded
      ? forwarded
      : "http";
  }

  // biome-ignore lint/suspicious/noExplicitAny: a request body is JSON from outside
  async json(): Promise<any> {
    const chunks: Buffer[] = [];
    for await (const c of this.raw) chunks.push(c as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
  }
}

type Route = readonly [
  methods: string[],
  pattern: RegExp,
  handler: (req: Req, res: ServerResponse) => Promise<void>,
];

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

function sendFile(res: ServerResponse, file: string): void {
  const data = readFileSync(file);
  res.writeHead(200, {
    "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "content-length": data.length,
  });
  res.end(data);
}

/**
 * A server-sent-events response. `gen(signal)` yields the `data:` payloads; `signal` aborts
 * when the client goes away (Stop), so a generator waiting on something ends at once.
 */
async function sse(
  res: ServerResponse,
  gen: (signal: AbortSignal) => AsyncGenerator<string, void, undefined>,
  sep = "\r\n",
): Promise<void> {
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders();
  const ping = setInterval(() => res.write(`: ping${sep}${sep}`), 15000);
  ping.unref();
  try {
    // ponytail: no backpressure on a slow reader; wait for `drain` if a client ever lags
    for await (const data of gen(gone.signal)) {
      if (gone.signal.aborted) break;
      res.write(`data: ${data}${sep}${sep}`);
    }
  } catch (e) {
    if (!isAbort(e)) throw e;
  } finally {
    clearInterval(ping);
    res.end();
  }
}

export interface App {
  readonly handler: RequestListener;
  /** What runs unasked, as long as the server does (the lifespan). */
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** A turn's several jobs as one (`asyncio.gather`). */
function together(jobs: Job[]): Job {
  if (jobs.length === 1) return jobs[0];
  return {
    promise: Promise.allSettled(jobs.map((j) => j.promise)),
    get done() {
      return jobs.every((j) => j.done);
    },
    abort: () => {
      for (const j of jobs) j.abort();
    },
  };
}

/**
 * `defaultProject` = a personal install's project when none is named (`workspaces/`). `users` =
 * a company server instead: every request carries a personal key, a project is one (user,
 * workspace their editor names) with none of its files on this disk, and agents work with
 * the editor's tools or none (`brain` must be a `ClaudeBrain({ disk: false })`). `period` =
 * seconds between two rounds of the clock.
 */
export function createApp(
  defaultProject: Project | null,
  auth: ClaudeAuth,
  brain: Brain,
  root: string,
  users: Users | null = null,
  period = CLOCK,
): App {
  const remote = users !== null;
  const nothing = remote ? NO_TOOLS : null; // what agents get when no editor lends tools
  const projects = new Map<string, Project>(); // `${user}\0${workspace}`; "" = none named
  const key = (user: string, ws: string) => `${user}\u0000${ws}`;
  const active = new Map<string, Project>(); // user -> what their web UI shows (their last editor turn)
  const editors = new Map<string, EditorChat>(); // in memory: a restart drops calls in flight

  /**
   * What an editor request offering `tools` lends: the editor's tools (Agent mode),
   * read-only (Ask mode, nothing offered), or null (`LUXEBOTS_EDITOR_TOOLS=native`).
   * A company server lends the editor's tools or none at all, never a built-in.
   */
  function lend(e: EditorChat, tools: Json[]): Toolkit | null {
    if (!remote) return toolkit(e.bridge, tools, process.env.LUXEBOTS_EDITOR_TOOLS ?? "mcp");
    const kit = toolkit(e.bridge, tools, "mcp");
    if (kit === null || kit === ASK) return NO_TOOLS;
    return new Toolkit(kit.functions, kit.swap, kit.readonly, e.note);
  }

  /** The chat's lent tools; a chat this run never saw has none to lend. */
  function editorKit(chat: string): Toolkit | null {
    const e = editors.get(chat);
    return e ? lend(e, e.offered) : nothing;
  }

  if (defaultProject) {
    projects.set(key("", defaultProject.repo), defaultProject);
    projects.set(key("", ""), defaultProject);
    defaultProject.orch.editorKit = editorKit;
  }

  function projectFor(user: string, ws: string | null): Project {
    const k = key(user, ws ?? "");
    let p = projects.get(k);
    if (p === undefined) {
      if (remote) {
        const state = path.join(root, "users", user, "projects", slug(ws ?? "") || "web");
        mkdirSync(path.join(state, "cwd"), { recursive: true });
        p = buildProject(path.join(state, "cwd"), brain, root, state, user, ws ?? "");
        p.orch.pinned = true;
      } else {
        p = buildProject(ws ?? "", brain, root);
      }
      p.orch.editorKit = editorKit;
      p.lobby.inbox = inbox;
      projects.set(k, p);
    }
    return p;
  }

  /** Every workspace of `user` with state under the home, plus the ones built this run. */
  function known(user: string): string[] {
    const seen = new Set<string>();
    for (const k of projects.keys()) {
      if (k.startsWith(`${user}\u0000`)) seen.add(k.slice(user.length + 1));
    }
    const base = remote ? path.join(root, "users", user) : root;
    const dir = path.join(base, "projects");
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      const marker = path.join(dir, name, "repo.txt");
      if (isFile(marker)) seen.add(readFileSync(marker, "utf-8").trim());
    }
    seen.delete("");
    return [...seen].sort();
  }

  const label = (p: Project): string => (remote ? p.workspace : p.repo);

  /**
   * The project `user`'s web UI shows: their last editor turn's, the one they picked,
   * or (company server, first visit this run) the workspace they last worked in.
   */
  function current(user: string): Project {
    if (remote && !active.has(user)) {
      const dir = path.join(root, "users", user, "projects");
      let last: string | null = null;
      let mtime = -1;
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        const f = path.join(dir, name, "events.db");
        if (isFile(f) && statSync(f).mtimeMs > mtime) {
          mtime = statSync(f).mtimeMs;
          last = path.join(dir, name);
        }
      }
      const ws = last ? readFileSync(path.join(last, "repo.txt"), "utf-8").trim() : "";
      active.set(user, projectFor(user, ws));
    }
    return active.get(user) ?? projectFor(user, null);
  }

  const cur = (req: Req): Project => current(req.user.name);

  /** Point its user's web UI (/api/*, /api/stream) at one project; the browser reloads. */
  function use(p: Project): void {
    const old = current(p.user);
    if (p !== old) {
      old.channel.push({ type: "project", feature_id: "", repo: label(p) });
      active.set(p.user, p);
    }
  }

  /**
   * Company server: the route needs a personal key: `Authorization: Bearer` (where
   * VS Code puts the `apiKey` of its model entry) or the web UI's cookie.
   */
  function authed(handler: (req: Req, res: ServerResponse) => Promise<void>): Route[2] {
    return async (req, res) => {
      const auth_ = req.header("authorization");
      const sent = (auth_.startsWith("Bearer ") ? auth_.slice(7) : auth_).trim();
      const k = sent || req.cookie(COOKIE);
      const user = users ? users.who(k) : LOCAL;
      if (user === null) return sendJson(res, { error: "luxebots: unknown key" }, 401);
      req.user = user;
      return handler(req, res);
    };
  }

  /**
   * The web UI's login (company server): the key goes into a cookie that scripts
   * cannot read and other sites cannot send; the browser's EventSource takes no header.
   */
  async function signIn(req: Req, res: ServerResponse): Promise<void> {
    const k = String((await req.json()).key ?? "").trim();
    if (users && users.who(k) === null) return sendJson(res, { error: "unknown key" }, 401);
    const cookie = users
      ? {
          "set-cookie": `${COOKIE}=${k}; HttpOnly; Max-Age=${30 * 86400}; Path=/; SameSite=strict${
            req.scheme === "https" ? "; Secure" : ""
          }`,
        }
      : {};
    sendJson(res, { ok: true }, 200, cookie);
  }

  async function signOut(_: Req, res: ServerResponse): Promise<void> {
    sendJson(res, { ok: true }, 200, {
      "set-cookie": `${COOKIE}=""; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/; SameSite=lax`,
    });
  }

  function summary(orch: Orchestrator, fid: string): Json {
    const f = orch.feature(fid);
    const w = waitingGate(f);
    const tasks = (f.plan ? f.plan.tasks : []).map((t) => ({
      id: t.id,
      role: String(t.role),
      depends_on: [...t.depends_on],
      status: f.done_tasks.has(t.id)
        ? "done"
        : f.changes.has(t.id)
          ? "review"
          : f.dispatched.has(t.id)
            ? "running"
            : "pending",
    }));
    const sessions: Record<string, string> = {};
    for (const r of Object.values(Role)) {
      const s = orch.sessions.get(fid, r);
      if (s) sessions[String(r)] = s;
    }
    return {
      id: fid,
      title: f.spec?.title || f.request.split(/\s+/).filter(Boolean).join(" ").slice(0, 80),
      state: String(f.state),
      halted: f.halted,
      waiting: w ? { gate: String(w[0]), task_id: w[1] } : null,
      chat: orch.links.chat(fid),
      cost_usd: f.cost_usd,
      fix_round: f.fix_round,
      model: f.model,
      effort: f.effort,
      tasks,
      // Claude Code session per role (.luxebots/claude/projects/<cwd>/<id>.jsonl): the raw
      // conversation memory; resumed on every turn, basis for history/memory features.
      sessions,
    };
  }

  /**
   * An inbox note or digest, in the inbox chat of the project on screen. `at` marks
   * it as a notification: the web UI's bell lists it.
   */
  function mailNote(text: string): void {
    current("").channel.push({
      type: "notify",
      feature_id: INBOX_CHAT,
      text,
      at: Math.trunc(Date.now() / 1000),
    });
  }

  // Personal install only: a company server would hold every user's mailbox sign-in.
  const inbox = remote ? null : new Inbox(root, brain, mailNote);
  if (defaultProject) defaultProject.lobby.inbox = inbox;
  // Personal install only, like the inbox: a company server would need a bot per user.
  const chatHub: Hub = {
    current: () => current(""),
    projects: () => new Set(projects.values()),
    command: (p, text, chat) => commands(p).run(text, chat, nothing),
    known: () => known(""),
    switch: (ws) => use(projectFor("", ws)),
    loggedIn: () => auth.loggedIn(),
    lines: (chat) => new Lines(new Set(), chat, true),
    changed: () => current("").channel.push({ type: "connections", feature_id: "" }),
  };
  const tg = remote ? null : new TelegramChat(root, chatHub);
  const dc = remote ? null : new DiscordChat(root, chatHub);

  const lifespan = new AbortController();
  let tasks: Promise<unknown>[] = [];

  /**
   * What runs unasked, as long as the server does. At the start: the work of every
   * known project that the last run was stopped in the middle of. Then one clock for
   * the inbox's fetch and the routines of every project, and the Telegram and Discord bots.
   */
  async function start(): Promise<void> {
    if (!remote) {
      const built = new Set([...projects.values()].map((p) => projectDir(p.repo)));
      for (const ws of known("")) {
        const state = projectDir(ws);
        if (!built.has(state) && (isDir(ws) || existsSync(path.join(state, "routines.json")))) {
          projectFor("", ws);
        }
      }
      for (const p of new Set(projects.values())) {
        try {
          await p.orch.resume();
        } catch (e) {
          // one project's log must not stop the server
          await p.channel.notify("", `cut-off work was not picked up: ${errorText(e)}`);
        }
      }
    }

    async function clock(signal: AbortSignal): Promise<void> {
      try {
        while (!signal.aborted) {
          const jobs: (() => Promise<void>)[] = inbox ? [() => inbox.round()] : [];
          for (const p of new Set(projects.values())) {
            const r = p.routines;
            if (r) jobs.push(() => r.tick());
          }
          // ponytail: a round waits for its slowest job; a task per job if one stalls
          await Promise.allSettled(jobs.map(async (job) => job()));
          await sleep(period * 1000, signal);
        }
      } catch (e) {
        if (!isAbort(e)) throw e;
      }
    }

    tasks = [clock(lifespan.signal)];
    if (tg) tasks.push(tg.run(lifespan.signal));
    if (dc) tasks.push(dc.run(lifespan.signal));
    for (const t of tasks) t.catch(() => {});
  }

  async function stopAll(): Promise<void> {
    lifespan.abort();
    await Promise.allSettled(tasks);
  }

  /**
   * `wait`: a turn a command asks of the developer is part of the command (an
   * editor's response stays open for it); else it runs on after the command returns.
   * `signal` stops a command that waits.
   */
  function commands(
    p: Project,
    wait = false,
    signal?: AbortSignal,
    say?: (text: string) => Promise<void>,
  ): Commands {
    async function develop(chat: string, text: string, kit: Toolkit | null): Promise<void> {
      const turn = p.lobby.develop(text, { chat, kit });
      if (wait) {
        try {
          await abortable(turn.promise, signal);
        } catch (e) {
          if (isAbort(e)) turn.abort();
          throw e;
        }
      }
    }

    return new Commands(
      auth,
      p.orch.settings,
      p.context,
      p.orch,
      (chat, text) => (say ? say(text) : p.channel.notify(chat, text)),
      (fid) => p.channel.push({ type: "reset", feature_id: fid }),
      {
        inbox,
        routines: p.routines,
        steer: p.steer,
        develop,
        log: p.log,
        repo: remote ? null : p.repo, // a company server's memory is on its disk
        telegram: tg,
        discord: dc,
      },
    );
  }

  async function index(_: Req, res: ServerResponse): Promise<void> {
    sendFile(res, path.join(DIST, "index.html"));
  }

  async function assets(req: Req, res: ServerResponse): Promise<void> {
    const dir = path.join(DIST, "assets");
    const file = path.resolve(dir, req.path.slice("/assets/".length));
    if (!file.startsWith(dir + path.sep) || !isFile(file)) return sendPlain(res, 404, "Not Found");
    sendFile(res, file);
  }

  async function features(req: Req, res: ServerResponse): Promise<void> {
    const orch = cur(req).orch;
    sendJson(
      res,
      orch.store.featureIds().map((i) => summary(orch, i)),
    );
  }

  /** The web card's answer to the gate it shows. */
  async function decide(req: Req, res: ServerResponse): Promise<void> {
    const orch = cur(req).orch;
    const fid = req.params.id;
    const body = await req.json();
    const gate = asGate(body.gate);
    const out = body.output ?? null;
    if (out !== null && gate === Gate.PLAN) {
      // the plan as the human edited it
      try {
        planFromDict(out);
      } catch (e) {
        if (e instanceof KeyError || e instanceof ValueError || e instanceof TypeError) {
          return sendJson(res, { error: `invalid plan: ${e.message}` }, 400);
        }
        throw e;
      }
    }
    const note = await orch.decide(fid, Boolean(body.approved), {
      reason: body.reason ?? "",
      at: [gate, body.task_id ?? null],
      output: out,
    });
    if (note === null) {
      return sendJson(res, { error: `feature ${fid} is not waiting at that gate` }, 409);
    }
    sendJson(res, { ok: true });
  }

  /** A screenshot QA took of the running app (the done gate shows them). */
  async function shot(req: Req, res: ServerResponse): Promise<void> {
    const shots = cur(req).orch.shots;
    const { id: fid, name } = req.params;
    const ok = shots && /^[0-9a-f]+$/.test(fid) && /^[a-z0-9-]+\.png$/.test(name);
    if (!ok || !isFile(path.join(shots, fid, name))) {
      return sendJson(res, { error: "no such screenshot" }, 404);
    }
    sendFile(res, path.join(shots, fid, name));
  }

  /** The chat apps (personal install only), by the name `/api/connections/<app>` uses. */
  const apps = () => (tg && dc ? { telegram: tg, discord: dc } : null);

  async function connections(_req: Req, res: ServerResponse): Promise<void> {
    const a = apps();
    if (a === null) return sendJson(res, { error: "no connections here" }, 404);
    sendJson(res, { telegram: a.telegram.status(), discord: a.discord.status() });
  }

  async function connect(req: Req, res: ServerResponse): Promise<void> {
    const a = apps();
    const app = req.params.app as "telegram" | "discord";
    if (a === null || !Object.hasOwn(a, app)) return sendJson(res, { error: "no such app" }, 404);
    const body = await req.json();
    if (typeof body?.command !== "string") {
      return sendJson(res, { error: "command must be a string" }, 400);
    }
    const reply = await a[app].command(body.command);
    sendJson(res, { reply, status: a[app].status() });
  }

  /**
   * One Settings area: GET its structured status; POST `{command}` runs that one line
   * through `Commands` (same code as the chat box) and answers `{reply, status}`. The
   * reply is collected, not posted to a chat. `commands` are the first words it accepts;
   * `here` false = 404 (not on a company server); `admin` = 403 for others.
   */
  function area(spec: {
    commands: string[];
    status(p: Project): unknown | Promise<unknown>;
    admin?: boolean;
    here?(p: Project): boolean;
    accepts?(command: string): boolean;
  }): { get: Route[2]; post: Route[2] } {
    const refused = (req: Req, res: ServerResponse): boolean => {
      if (spec.admin && !req.user.admin) {
        sendJson(res, { error: "this is for the server's admin" }, 403);
      } else if (spec.here && !spec.here(cur(req))) {
        sendJson(res, { error: "not available on a company server" }, 404);
      } else return false;
      return true;
    };
    return {
      get: async (req, res) => {
        if (refused(req, res)) return;
        sendJson(res, await spec.status(cur(req)));
      },
      post: async (req, res) => {
        if (refused(req, res)) return;
        const body = await req.json();
        const command = typeof body?.command === "string" ? body.command.trim() : "";
        const first = command.split(/\s+/)[0];
        if (!spec.commands.includes(first) || (spec.accepts && !spec.accepts(command))) {
          return sendJson(res, { error: `not a command of this area: ${first}` }, 400);
        }
        const p = cur(req);
        const said: string[] = [];
        const collect = async (t: string) => void said.push(t);
        await commands(p, false, undefined, collect).run(command, "", nothing, req.user.admin);
        sendJson(res, { reply: said.join("\n"), status: await spec.status(p) });
      },
    };
  }

  const account = area({
    commands: ["/login", "/code", "/logout"],
    admin: true,
    status: async (p) => {
      const s = await auth.status();
      const logged_in = Boolean(s.loggedIn);
      return {
        logged_in,
        method: auth.usingApiKey() ? "api key" : logged_in ? "subscription" : "none",
        email: logged_in && typeof s.email === "string" ? s.email : "",
        rate_limit: p.orch.rateLimit,
      };
    },
  });
  const modelSettings = area({
    commands: ["/settings"],
    admin: true,
    status: (p) => settingsStatus(p.orch.settings),
  });
  const inboxArea = area({
    commands: ["/inbox"],
    here: () => inbox !== null,
    accepts: (c) => c.split(/\s+/).length > 1, // a bare /inbox is a fetch, not a setting
    status: () => inbox?.status(),
  });
  const routinesArea = area({
    commands: ["/routine"],
    here: (p) => p.routines !== null,
    status: (p) => p.routines?.status(),
  });
  const scorecardArea = area({
    commands: ["/steer"],
    accepts: (c) => c === "/steer", // only the report; `/steer apply` starts a developer turn
    status: (p) => ({ stats: card(p.orch), steer: p.steer?.status() ?? [] }),
  });

  async function status(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    sendJson(res, {
      logged_in: await auth.loggedIn(),
      rate_limit: p.orch.rateLimit,
      repo: label(p),
      repos: known(p.user),
      user: req.user.name, // "" = a personal install: nobody to sign out
      admin: req.user.admin,
    });
  }

  async function switchProject(req: Req, res: ServerResponse): Promise<void> {
    const user = req.user.name;
    let ws = String((await req.json()).repo);
    if (remote) {
      if (!known(user).includes(ws)) {
        return sendJson(res, { error: `unknown workspace: ${ws}` }, 400);
      }
    } else if (!isDir(ws)) {
      return sendJson(res, { error: `not a directory: ${ws}` }, 400);
    } else {
      ws = resolveReal(ws);
    }
    use(projectFor(user, ws));
    sendJson(res, { ok: true, repo: label(cur(req)) });
  }

  /** The one input: `/commands` go to the harness, everything else to the lobby. */
  async function say(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const body = await req.json();
    const text = String(body.text).trim();
    let chat = String(body.chat || "");
    chat = chatSource(chat) ? chat : ""; // never a feature's channel
    if (text.startsWith("/")) {
      await commands(p).run(text, chat, nothing, req.user.admin);
      return sendJson(res, { ok: true });
    }
    if (!(await auth.loggedIn())) {
      return sendJson(res, { error: "not logged in: type /login" }, 409);
    }
    // The chat's developer is at work: it reads this as soon as its current step is done.
    const told = p.lobby.tell(chat, text);
    p.channel.push({
      type: "human",
      feature_id: chat,
      text,
      at: Math.trunc(Date.now() / 1000),
      ...(told ? { told: true } : {}),
    });
    if (!told) {
      p.lobby.say(text, {
        chat,
        model: auto(body.model),
        effort: effortPick(body.effort),
        kit: nothing,
      });
    }
    sendJson(res, { ok: true });
  }

  /** What humans saw in one channel: a lobby chat or a feature. */
  async function channelLog(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, cur(req).log.load(req.query.get("channel") ?? ""));
  }

  async function chats(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, cur(req).log.chats());
  }

  async function search(req: Req, res: ServerResponse): Promise<void> {
    const q = (req.query.get("q") ?? "").trim();
    sendJson(res, [...q].length >= 2 ? cur(req).log.search(q) : []);
  }

  /**
   * What the agents remember about this project: the graph's facts, newest first, and
   * the auto memory's files (`MEMORY.md` first, then by name).
   */
  async function memory(req: Req, res: ServerResponse): Promise<void> {
    const g = cur(req).orch.memory;
    sendJson(res, {
      facts: g ? g.facts() : [],
      files: memoryFiles(cur(req).repo).map((f) => ({
        name: path.basename(f),
        text: readFileSync(f, "utf-8").replace(/\r\n?/g, "\n"),
        updated: statSync(f).mtimeMs / 1000,
      })),
    });
  }

  function factAnswer(res: ServerResponse, said: string): void {
    if (said.startsWith("no fact")) sendJson(res, { error: said }, 404);
    else sendJson(res, { ok: true, said });
  }

  async function factForget(req: Req, res: ServerResponse): Promise<void> {
    const g = cur(req).orch.memory;
    const fact = Number(req.params.id);
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      body = null;
    }
    const why = body !== null && typeof body === "object" ? (body as Json).why : null;
    const said = g ? g.humanForget(fact, typeof why === "string" ? why : "") : null;
    factAnswer(res, said || `no fact #${fact}`);
  }

  async function factDelete(req: Req, res: ServerResponse): Promise<void> {
    const g = cur(req).orch.memory;
    const fact = Number(req.params.id);
    factAnswer(res, g ? g.rm(fact) : `no fact #${fact}`);
  }

  async function memoryPut(req: Req, res: ServerResponse): Promise<void> {
    const file = memoryFile(cur(req).repo, req.params.name);
    const body = await req.json();
    if (file === null || typeof body?.text !== "string") {
      return sendJson(res, { error: "bad memory file name or text" }, 400);
    }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body.text, "utf-8");
    sendJson(res, { ok: true });
  }

  async function memoryDelete(req: Req, res: ServerResponse): Promise<void> {
    const file = memoryFile(cur(req).repo, req.params.name);
    if (file === null) return sendJson(res, { error: "bad memory file name" }, 400);
    if (!isFile(file)) return sendJson(res, { error: "no such memory file" }, 404);
    unlinkSync(file);
    sendJson(res, { ok: true });
  }

  async function stream(req: Req, res: ServerResponse): Promise<void> {
    const channel = cur(req).channel;
    const q = channel.subscribe();
    await sse(res, async function* (signal) {
      try {
        for (;;) yield JSON.stringify(await q.get(signal));
      } finally {
        channel.unsubscribe(q);
      }
    });
  }

  // A turn waiting on the editor to run its tools, by tool_call_id (see editor_tools.ts).
  const waiting = new Map<string, EditorTurn>();

  /**
   * The editor's question picker came back for a gate slip. A picked Approve decides
   * it, with the human's answers to the spec's questions; a picked Reject puts one more
   * picker to the editor (what should change): its text rejects, its skip goes back to
   * Approve / Reject (Esc on the web card). Anything else (skipped, auto-reply) leaves
   * it waiting.
   */
  async function gateAnswer(t: EditorTurn, ask: Json, answer: string): Promise<void> {
    const fid: string = ask.feature_id;
    const gate: string = ask.gate;
    const rejecting = Boolean(ask.rejecting);
    let answers: Json;
    let pick: unknown;
    let why: string;
    try {
      answers = JSON.parse(answer).answers;
      const got = answers[rejecting ? `${fid} · what to change` : `${fid} · ${gate}`];
      if (!("selected" in got) || !("freeText" in got)) throw new KeyError("selected");
      if (got.freeText && typeof got.freeText !== "string") throw new TypeError("freeText");
      pick = got.selected;
      why = (got.freeText || "").trim();
    } catch {
      [answers, pick, why] = [{}, [], ""];
    }
    const picked = (name: string) => Array.isArray(pick) && pick.length === 1 && pick[0] === name;
    if (rejecting) {
      if (!why) {
        t.lines.asks.push({ ...ask, rejecting: false });
        return;
      }
    } else if (picked("Reject")) {
      t.lines.asks.push({ ...ask, rejecting: true });
      return;
    } else if (!picked("Approve")) {
      const note = `gate still waiting: \`/approve ${fid}\` or \`/reject ${fid} <what to change>\``;
      await t.project.channel.notify(t.chat, note);
      return;
    }
    const decided = await t.project.orch.decide(fid, !rejecting, {
      reason: why,
      at: [asGate(gate), ask.task_id ?? null],
      chat: t.chat,
      editor: true,
      output: rejecting ? null : answered(ask, answers),
    });
    const note = `feature ${fid} ${decided || "is not waiting at that gate"}`;
    await t.project.channel.notify(t.chat, note);
  }

  /**
   * OpenAI Chat Completions shape for editors (VS Code BYOK "Custom Endpoint"):
   * the last user message is one lobby turn; every visible line of that turn is the
   * reply. History and system prompt are the editor's, not ours: sessions live here,
   * one chat per editor conversation. The turn runs in the workspace the editor names
   * (else the default project). In Agent mode the agents work with the editor's tools: a
   * call ends the response with `tool_calls`, the next request brings the result and
   * the same turn goes on; a gate is put to the editor's question picker the same way.
   * Closing the response (Stop) cancels the turn.
   */
  async function chatCompletions(req: Req, res: ServerResponse): Promise<void> {
    const user = req.user;
    const body = await req.json();
    const messages: Json[] = body.messages ?? [];
    const rid = `chatcmpl-${randomBytes(8).toString("hex")}`;
    const created = Math.trunc(Date.now() / 1000);
    const withUsage = Boolean(body.stream_options?.include_usage);
    const tools: Json[] = body.tools || [];
    const offered = new Set(tools.map((t) => t.function?.name));

    const chunk = (delta: Json, finish: string | null = null): Json => ({
      id: rid,
      object: "chat.completion.chunk",
      created,
      model: "luxebots",
      choices: [{ index: 0, delta, finish_reason: finish }],
    });

    /** The turn's last request ended: the human never came back, so end the turn. */
    const abandon = (ids: string[]): void => {
      const hit = ids.flatMap((i) => {
        const t = waiting.get(i);
        waiting.delete(i);
        return t ? [t] : [];
      });
      if (hit.length > 0) stop(hit[0]);
    };

    const respond = (t: EditorTurn) =>
      // \r\n: Copilot logs each "\r" as bad JSON
      sse(
        res,
        async function* (signal) {
          yield JSON.stringify(chunk({ role: "assistant", content: "" }));
          let finish = "stop";
          let over = false;
          try {
            // Not `for await`: leaving that loop would close `t.it`, and the turn goes on
            // in the editor's next request.
            for (;;) {
              const r = await abortable(t.it.next(), signal);
              if (r.done) break;
              const s = r.value;
              if (typeof s !== "string") {
                // the editor runs these, then calls us again
                const calls = s.map((c, i) => ({
                  index: i,
                  id: c.id,
                  type: "function",
                  function: { name: c.name, arguments: c.arguments },
                }));
                const ids = s.map((c) => c.id);
                for (const i of ids) waiting.set(i, t);
                setTimeout(() => abandon(ids), (WAIT + 60) * 1000).unref();
                finish = "tool_calls";
                yield JSON.stringify(chunk({ tool_calls: calls }));
                break;
              }
              for (const word of s.match(WORD) ?? []) {
                // Copilot paints a big delta in one go
                yield JSON.stringify(chunk({ content: word }));
                await sleep(10, signal);
              }
            }
            over = true;
          } finally {
            if (!over) stop(t); // the editor closed the response mid-turn: Stop
          }
          yield JSON.stringify(chunk({}, finish));
          const u = t.lines.usage;
          if (withUsage && finish === "stop" && Object.keys(u).length > 0) {
            const p_ = u.context_tokens ?? 0;
            const c_ = u.output_tokens ?? 0;
            const usage = { prompt_tokens: p_, completion_tokens: c_, total_tokens: p_ + c_ };
            yield JSON.stringify({ ...chunk({}), choices: [], usage });
          }
          yield "[DONE]";
        },
        "\n",
      );

    const results = new Map<string, string>(); // trailing `role: tool` messages = the editor's answers to our calls
    for (const m of [...messages].reverse()) {
      if (m.role !== "tool") break;
      results.set(m.tool_call_id ?? "", text(m));
    }
    if (results.size > 0) {
      const hit = [...results.keys()]
        .map((i) => waiting.get(i))
        .find((t) => t !== undefined && t.project.user === user.name);
      if (hit === undefined) {
        return sendJson(
          res,
          { error: "luxebots: this turn is gone (server restarted?); ask again" },
          410,
        );
      }
      for (const [i, v] of [...waiting]) if (v === hit) waiting.delete(i);
      for (const [i, answer] of results) {
        const ask = hit.gates.get(i);
        hit.gates.delete(i);
        if (ask) await gateAnswer(hit, ask, answer);
      }
      hit.bridge.resolve(Object.fromEntries(results));
      return respond(hit);
    }

    const said = lastUserText(messages);
    if (!said) return sendJson(res, { error: "no user message" }, 400);
    // Never through the editor: a key, an OAuth code, a bot token or a Slack webhook URL.
    // Copilot titles a new chat from its first message before it calls us, so this keeps
    // the secret out of the harness (and tells the human), not out of GitHub's model.
    // Other /commands run in this chat.
    const [word, sub] = said.split(/\s+/).filter(Boolean);
    const refuse = (error: string) => sendJson(res, { error: `luxebots: ${error} ${LEAKED}` }, 400);
    if (said.includes("sk-ant-") || ["/login", "/code"].includes(word)) {
      return refuse("/login, /code and keys go in the web UI, not the editor.");
    }
    if (["/telegram", "/discord"].includes(word) && sub === "token") {
      return refuse("bot tokens go in the web UI (Connections), not the editor.");
    }
    if (said.includes("hooks.slack.com/")) {
      return refuse("Slack webhook URLs go in the web UI (Settings), not the editor.");
    }
    if (!(await auth.loggedIn())) {
      return sendJson(res, { error: "luxebots: not logged in" }, 409);
    }
    const ws = editorCwd(messages, known(user.name), remote);
    // No workspace named: the default project; on a company server, where they last worked.
    const p = remote && ws === null ? current(user.name) : projectFor(user.name, ws);
    use(p); // the web UI follows the editor's workspace
    const chat = chatId(messages, p.repo);
    const effort = body.reasoning_effort;
    let editor = editors.get(chat);
    if (editor === undefined) {
      editor = new EditorChat();
      editors.set(chat, editor);
    }
    const bridge = editor.bridge;
    if (tools.length > 0) {
      // an Ask-mode request in this chat keeps its features on the Agent tools
      editor.offered = tools;
      editor.note = remote ? remoteNote(p.workspace, environment(messages)) : "";
    }
    const kit = body.stream ? lend(editor, tools) : nothing; // this turn's
    const box = Boolean(body.stream) && offered.has(ASK_TOOL);
    const command = said.startsWith("/");
    // Sent while this chat's turn waits on the editor: VS Code's "Steer with message" runs
    // the calls, ends its request and sends the text in a new one whose history carries
    // their results ("Stop and send", or a steer while a call waits for the human's OK,
    // cancels the call: no result). Each call gets its own and this response carries those
    // turns on; the chat's developer at work reads the text after its current step.
    const stalled = [...new Set(waiting.values())].filter(
      (t) => t.chat === chat && t.project === p,
    );
    const ran = new Map(
      messages.filter((m) => m.role === "tool").map((m) => [m.tool_call_id, text(m)] as const),
    );
    for (const t of stalled) {
      const got = new Map(
        [...waiting].filter(([, v]) => v === t).map(([i]) => [i, ran.get(i) ?? NOT_RUN] as const),
      );
      for (const [i, answer] of got) {
        waiting.delete(i);
        const ask = t.gates.get(i);
        t.gates.delete(i);
        if (ask) await gateAnswer(t, ask, answer);
      }
      t.bridge.resolve(Object.fromEntries(got));
      t.it.return(undefined).catch(() => {});
    }
    const ctx = editorContext(messages);
    const imgs = images(messages);
    const told =
      stalled.length > 0 &&
      !command &&
      imgs.length === 0 &&
      p.lobby.tell(chat, ctx ? `${said}\n\n${ctx}` : said);
    if (!command) {
      // commands are not logged (web UI does the same)
      p.channel.push({
        type: "human",
        feature_id: chat,
        text: said,
        at: created,
        ...(told ? { told: true } : {}),
      });
    }
    const q = p.channel.subscribe();
    const jobs: Job[] = stalled.map((t) => t.task);
    if (command) {
      // its answer is a note in `chat`
      jobs.push(spawn((signal) => commands(p, true, signal).run(said, chat, kit, user.admin)));
    } else if (!told) {
      jobs.push(
        p.lobby.say(said, {
          chat,
          effort: effortPick(effort),
          kit,
          context: ctx,
          images: imgs,
        }) as Handle<void>,
      );
    }
    const turn = together(jobs);
    // With tools on offer, also follow the chat's features still running: their agents'
    // tool calls need an open response of this chat to go out through.
    const orch = p.orch;
    const follow = new Set(
      tools.length > 0 ? orch.links.features(chat).filter((f) => orch.running(f)) : [],
    );
    for (const t of stalled) for (const f of t.lines.fids) follow.add(f);
    const drawn = new Set(kit ? kit.functions.map((f) => f.name) : []);
    const asLine = new Lines(follow, chat, box, drawn);
    asLine.asks.push(...stalled.flatMap((t) => t.lines.asks)); // not yet put to the editor
    const gates = new Map<string, Json>();
    const stopped = new AbortController();

    /** The turn's lines, and the editor calls it is waiting on (a list). */
    async function* lines(): AsyncGenerator<Step, void, undefined> {
      let deadline = performance.now() / 1000 + 900; // ponytail: a coder run can outlast this
      const busy = () => [...asLine.fids].some((f) => orch.running(f));

      try {
        while (asLine.asks.length > 0 || !(turn.done && q.empty() && !busy())) {
          if (performance.now() / 1000 > deadline) {
            yield "\n*still running; send a message here to pick it up again*\n";
            break;
          }
          let msg: Json | null = null;
          const tick = new AbortController();
          const timer = setTimeout(() => tick.abort(), tools.length > 0 ? 100 : 500);
          try {
            msg = await q.get(AbortSignal.any([tick.signal, stopped.signal]));
          } catch (e) {
            if (!isAbort(e)) throw e;
            if (stopped.signal.aborted) return;
          } finally {
            clearTimeout(timer);
          }
          const line = msg === null ? null : asLine.call(msg);
          if (line !== null) yield line;
          const calls = tools.length > 0 ? bridge.take() : []; // this chat's calls, any agent
          for (let ask = asLine.asks.shift(); ask !== undefined; ask = asLine.asks.shift()) {
            // a gate slip -> the editor's question picker
            const cid = `gate_${randomBytes(8).toString("hex")}`;
            gates.set(cid, ask);
            calls.push({ id: cid, name: ASK_TOOL, arguments: JSON.stringify(gateQuestion(ask)) });
          }
          if (calls.length > 0) {
            yield calls;
            deadline = performance.now() / 1000 + 900; // the human's review isn't ours
          }
        }
      } finally {
        p.channel.unsubscribe(q);
      }
    }

    const t = new EditorTurn(lines(), bridge, asLine, turn, p, chat, gates, stopped);
    if (!body.stream) {
      let content = "";
      for (let r = await t.it.next(); !r.done; r = await t.it.next()) {
        if (typeof r.value === "string") content += r.value;
      }
      return sendJson(res, {
        id: rid,
        object: "chat.completion",
        created,
        model: "luxebots",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
      });
    }
    return respond(t);
  }

  const routes: Route[] = [
    [["GET"], /^\/$/, index],
    [["POST"], /^\/api\/session$/, signIn],
    [["DELETE"], /^\/api\/session$/, signOut],
    [["GET"], /^\/api\/features$/, authed(features)],
    [["POST"], /^\/api\/features\/(?<id>[^/]+)\/decide$/, authed(decide)],
    [["GET"], /^\/api\/features\/(?<id>[^/]+)\/shots\/(?<name>[^/]+)$/, authed(shot)],
    [["GET"], /^\/api\/log$/, authed(channelLog)],
    [["GET"], /^\/api\/status$/, authed(status)],
    [["GET"], /^\/api\/account$/, authed(account.get)],
    [["POST"], /^\/api\/account$/, authed(account.post)],
    [["GET"], /^\/api\/settings$/, authed(modelSettings.get)],
    [["POST"], /^\/api\/settings$/, authed(modelSettings.post)],
    [["GET"], /^\/api\/inbox$/, authed(inboxArea.get)],
    [["POST"], /^\/api\/inbox$/, authed(inboxArea.post)],
    [["GET"], /^\/api\/routines$/, authed(routinesArea.get)],
    [["POST"], /^\/api\/routines$/, authed(routinesArea.post)],
    [["GET"], /^\/api\/scorecard$/, authed(scorecardArea.get)],
    [["POST"], /^\/api\/scorecard$/, authed(scorecardArea.post)],
    [["GET"], /^\/api\/connections$/, authed(connections)],
    [["POST"], /^\/api\/connections\/(?<app>[^/]+)$/, authed(connect)],
    [["POST"], /^\/api\/project$/, authed(switchProject)],
    [["POST"], /^\/api\/lobby$/, authed(say)],
    [["GET"], /^\/api\/chats$/, authed(chats)],
    [["GET"], /^\/api\/search$/, authed(search)],
    [["GET"], /^\/api\/memory$/, authed(memory)],
    [["POST"], /^\/api\/memory\/facts\/(?<id>[0-9]+)\/forget$/, authed(factForget)],
    [["DELETE"], /^\/api\/memory\/facts\/(?<id>[0-9]+)$/, authed(factDelete)],
    [["PUT"], /^\/api\/memory\/(?<name>.*)$/s, authed(memoryPut)],
    [["DELETE"], /^\/api\/memory\/(?<name>.*)$/s, authed(memoryDelete)],
    [["GET"], /^\/api\/stream$/, authed(stream)],
    [["POST"], /^\/v1\/chat\/completions$/, authed(chatCompletions)],
  ];

  async function dispatch(raw: IncomingMessage, res: ServerResponse): Promise<void> {
    const req = new Req(raw);
    const get = req.method === "GET" || req.method === "HEAD";
    if (req.path === "/assets" || req.path.startsWith("/assets/")) {
      if (!get) return sendPlain(res, 405, "Method Not Allowed", { allow: "GET, HEAD" });
      return assets(req, res);
    }
    let partial: Route | null = null;
    for (const route of routes) {
      const m = route[1].exec(req.path);
      if (m === null) continue;
      if (route[0].includes(req.method) || (req.method === "HEAD" && route[0].includes("GET"))) {
        req.params = { ...m.groups };
        return route[2](req, res);
      }
      partial ??= route;
    }
    if (partial) {
      const allow = partial[0].includes("GET") ? [...partial[0], "HEAD"] : partial[0];
      return sendPlain(res, 405, "Method Not Allowed", { allow: allow.join(", ") });
    }
    sendPlain(res, 404, "Not Found");
  }

  const handler = SameOrigin(async (raw, res) => {
    try {
      await dispatch(raw, res);
    } catch (e) {
      console.error(e);
      if (res.headersSent) res.end();
      else sendPlain(res, 500, "Internal Server Error");
    }
  });

  return { handler, start, stop: stopAll };
}
