/**
 * The editor endpoint: OpenAI Chat Completions shape for editors (VS Code BYOK "Custom
 * Endpoint"). The last user message is one lobby turn; every visible line of that turn is
 * the reply. History and system prompt are the editor's, not ours: sessions live here, one
 * chat per editor conversation. The turn runs in the workspace the editor names (else the
 * default project). In Agent mode the agents work with the editor's tools: a call ends the
 * response with `tool_calls`, the next request brings the result and the same turn goes on;
 * a gate is put to the editor's question picker the same way. Closing the response (Stop)
 * cancels the turn.
 */
import { createHash, randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { abortable, isAbort, type Queue, sleep, spawn } from "../aio.ts";
import { isDir, type Json, KeyError, resolveReal } from "../compat.ts";
import {
  asEffort,
  asImageType,
  type Effort,
  type Image,
  type Question,
  Toolkit,
} from "../domain.ts";
import { asGate } from "../orchestrator/state.ts";
import type { User } from "../users.ts";
import type { AskMsg, ChannelMsg } from "../wire.ts";
import { refusal } from "./commands/table.ts";
import {
  ASK,
  Bridge,
  NO_TOOLS,
  type OutCall,
  remoteNote,
  type ToolDef,
  toolkit,
  WAIT,
} from "./editor_tools.ts";
import { type Req, sendJson, sse } from "./http.ts";
import { Lines } from "./lines.ts";
import type { Project } from "./project.ts";
import type { Projects } from "./projects.ts";

/** Ends every refusal of a secret on the editor path. */
const LEAKED =
  "In a chat's first message Copilot may already have sent it to GitHub to title the chat: replace it.";

/** What the endpoint needs of the server around it: the projects and the login. */
interface EditorHost {
  readonly projects: Projects;
  /** What agents get when no editor lends tools. */
  readonly nothing: Toolkit | null;
  loggedIn(): Promise<boolean>;
}

/** `tools`: what an editor lends the agents (`LUXEBOTS_EDITOR_TOOLS`: mcp, wrap or native), read once by the CLI. */
interface EditorOptions {
  readonly tools: string;
}

/** One message of an editor request, as far as what is read of it. */
interface EditorMessage {
  role?: unknown;
  content?: unknown;
  tool_call_id?: unknown;
}

/** Composer effort -> explicit pick; null (the router decides) for auto and for anything that is no effort. */
export function effortPick(pick: unknown): Effort | null {
  return asEffort(pick);
}

// Copilot wraps the user's words in housekeeping for its own model: the words sit in
// <userRequest> (Agent mode) or <prompt> (Ask mode) among <context>, <editorContext>,
// <attachments>, <reminderInstructions>, timestamps and "rename the chat" reminders. Only
// the words reach the router and the log; the editor blocks go to the developer apart.
const EDITOR_NOISE =
  /<(current_datetime|system_reminder|context|editorContext|attachments|tagged_files|reminderInstructions|environment_info|workspace_info)>.*?<\/\1>\s*/gs;
const USER_REQUEST = /<(userRequest|prompt)>(.*?)<\/\1>/s;

/** A content part of a message, as far as its text and an image. */
interface ContentPart {
  type?: unknown;
  text?: unknown;
  image_url?: { url?: string };
}

/** One message's text; content parts are joined (Python `str(None)` is "None"). */
function text(m: EditorMessage): string {
  let c = m.content ?? (Object.hasOwn(m, "content") ? null : "");
  if (Array.isArray(c)) {
    c = (c as ContentPart[])
      .filter((p) => p.type === "text")
      .map((p) => p.text ?? "")
      .join("");
  }
  return c === null ? "None" : String(c);
}

/** The user's own words in one Copilot user message. */
function request(s: string): string {
  const hit = USER_REQUEST.exec(s);
  return (hit ? hit[2] : s).replace(EDITOR_NOISE, "").trim();
}

export function lastUserText(messages: EditorMessage[]): string {
  const m = messages.findLast((x) => x.role === "user");
  return m ? request(text(m)) : "";
}

export const ASK_TOOL = "vscode_askQuestions"; // VS Code's own question picker, offered in Agent mode

/** One question of VS Code's question picker. */
interface PickerQuestion {
  header: string;
  question: string;
  options?: { label: string; recommended?: boolean }[];
  allowFreeformInput?: boolean;
}

/** The arguments of a `vscode_askQuestions` call. */
interface PickerArgs {
  questions: PickerQuestion[];
}

/**
 * A gate slip as the arguments of VS Code's question picker: the spec's open questions
 * first (the recommended option marked, free text allowed), then Approve or Reject (click,
 * or arrows + Enter). Only a picked option decides: free text is what the picker's
 * auto-reply/Autopilot answers with. A picked Reject comes back as one more picker
 * (`rejecting`): what should change.
 */
function gateQuestion(ask: AskMsg): PickerArgs {
  const fid = ask.feature_id;
  const gate = ask.gate;
  const task = ask.task_id ? ` of task ${ask.task_id}` : "";
  if (ask.rejecting) {
    const what = `Reject the ${gate}${task} of feature ${fid}: what should change?`;
    return { questions: [{ header: `${fid} · what to change`, question: what.slice(0, 200) }] };
  }
  const open = gate === "spec" ? ((ask.data?.questions ?? []) as Question[]) : [];
  return {
    questions: [
      ...open.map((q, i) => ({
        header: `${fid} · Q${i + 1}`,
        question: q.question.slice(0, 200),
        options: q.options.map((o, j) =>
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

/** What the question picker returns for one question. */
interface Picked {
  selected?: unknown;
  freeText?: unknown;
}

/**
 * The spec with the human's picks on its open questions (`answer`); null when the
 * picker left them all alone (the spec's recommended answers stand).
 */
function answered(ask: AskMsg, answers: Json): Json | null {
  const spec: Json = ask.data ?? {};
  let hit = false;
  const questions = ((spec.questions ?? []) as Json[]).map((q, i) => {
    const a = (answers[`${ask.feature_id} · Q${i + 1}`] ?? {}) as Picked;
    const got = ((a.selected ?? []) as unknown[])[0] || a.freeText;
    hit = hit || Boolean(got);
    return got ? { ...q, answer: got } : q;
  });
  return hit ? { ...spec, questions } : null;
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
export function editorCwd(
  messages: EditorMessage[],
  known: string[] = [],
  remote = false,
): string | null {
  for (const m of messages) {
    const hit = ["system", "user"].includes(String(m.role)) ? EDITOR_CWD.exec(text(m)) : null;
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
function environment(messages: EditorMessage[]): string {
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
export function chatId(messages: EditorMessage[], repo: string): string {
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

function lastUser(messages: EditorMessage[]): EditorMessage {
  return messages.findLast((m) => m.role === "user") ?? {};
}

export function editorContext(messages: EditorMessage[]): string {
  return [...text(lastUser(messages)).matchAll(EDITOR_KEEP)].map((h) => h[0]).join("\n");
}

/** Pasted images (`image_url` data URLs) of the last user message; remote URLs skipped. */
export function images(messages: EditorMessage[]): Image[] {
  const c = lastUser(messages).content;
  const parts: ContentPart[] = Array.isArray(c) ? c : [];
  return parts
    .filter((p) => p.type === "image_url")
    .map((p) => p.image_url?.url ?? "")
    .flatMap((u) => {
      const h = DATA_URL.exec(u);
      const media_type = asImageType(h?.[1]);
      return h && media_type ? [{ media_type, data: h[2] }] : [];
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
  offered: ToolDef[] = [];
  note = "";
}

type Step = string | OutCall[];

/** A pending job the server can watch and stop: `Handle` (`asyncio.Task`) or several of them. */
interface Job {
  readonly promise: Promise<unknown>;
  readonly done: boolean;
  abort(): void;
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
 * What a call waiting on the editor gets when its result never comes: the human sent a new
 * message instead (VS Code cancels a call it was asking about, or the whole request).
 */
const NOT_RUN =
  "no result came back: the human sent a new message instead (the call may not have run)";

/**
 * One editor turn across requests: its lines, tool bridge, running agent task, the calls it
 * waits on the editor for (`calls`), and the gate slips it put to the editor's question
 * picker (call id -> ask).
 */
class EditorTurn {
  readonly it: AsyncGenerator<Step, void, undefined>;
  readonly bridge: Bridge;
  readonly lines: Lines;
  readonly task: Job;
  readonly project: Project;
  readonly chat: string;
  readonly gates = new Map<string, AskMsg>();
  /** The ids of the calls its last response ended with: the editor answers them in its next request. */
  calls = new Set<string>();
  /** Aborted by `stop`: ends the turn's `it` at its next wait. */
  private readonly stopped = new AbortController();
  private readonly queue: Queue<ChannelMsg>;
  private readonly tools: boolean;

  /** `queue` = the project channel's, subscribed before the turn's jobs started. */
  constructor(
    bridge: Bridge,
    lines: Lines,
    task: Job,
    project: Project,
    chat: string,
    queue: Queue<ChannelMsg>,
    tools: boolean,
  ) {
    this.bridge = bridge;
    this.lines = lines;
    this.task = task;
    this.project = project;
    this.chat = chat;
    this.tools = tools;
    this.queue = queue;
    this.it = this.watch();
  }

  /**
   * Stop: cancel the agent (the claude process ends, its session keeps the last turn)
   * and close the turn's stream.
   */
  stop(): void {
    this.task.abort();
    this.stopped.abort();
    this.it.return(undefined).catch(() => {});
  }

  /** The turn's lines, and the editor calls it is waiting on (a list). */
  private async *watch(): AsyncGenerator<Step, void, undefined> {
    const { lines, queue: q, project: p, tools } = this;
    const orch = p.orch;
    let deadline = performance.now() / 1000 + 900; // ponytail: a coder run can outlast this
    const busy = () => [...lines.fids].some((f) => orch.running(f));

    try {
      while (lines.asks.length > 0 || !(this.task.done && q.empty() && !busy())) {
        if (performance.now() / 1000 > deadline) {
          yield "\n*still running; send a message here to pick it up again*\n";
          break;
        }
        let msg: ChannelMsg | null = null;
        const tick = new AbortController();
        const timer = setTimeout(() => tick.abort(), tools ? 100 : 500);
        try {
          msg = await q.get(AbortSignal.any([tick.signal, this.stopped.signal]));
        } catch (e) {
          if (!isAbort(e)) throw e;
          if (this.stopped.signal.aborted) return;
        } finally {
          clearTimeout(timer);
        }
        const line = msg === null ? null : lines.call(msg);
        if (line !== null) yield line;
        const calls = tools ? this.bridge.take() : []; // this chat's calls, any agent
        for (const ask of lines.takeAsks()) {
          // a gate slip -> the editor's question picker
          const cid = `gate_${randomBytes(8).toString("hex")}`;
          this.gates.set(cid, ask);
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
}

/** What a request of the editor says that is read here; the rest of its JSON is not. */
interface ChatBody {
  messages?: EditorMessage[];
  tools?: ToolDef[];
  stream?: unknown;
  stream_options?: { include_usage?: unknown };
  reasoning_effort?: unknown;
}

/** One request's own: what its response says about itself. */
interface Completion {
  readonly res: ServerResponse;
  readonly body: ChatBody;
  readonly messages: EditorMessage[];
  readonly tools: ToolDef[];
  readonly rid: string;
  readonly created: number;
  readonly user: User;
}

function chunk(c: Completion, delta: Json, finish: string | null = null): Json {
  return {
    id: c.rid,
    object: "chat.completion.chunk",
    created: c.created,
    model: "luxebots",
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
}

/**
 * The features a turn's response follows: with tools on offer, the chat's features still
 * running (their agents' tool calls need an open response of this chat to go out through),
 * and the ones the settled turns followed.
 */
function follow(p: Project, chat: string, tools: ToolDef[], stalled: EditorTurn[]): Set<string> {
  const running = tools.length > 0 ? p.links.features(chat).filter((f) => p.orch.running(f)) : [];
  return new Set([...running, ...stalled.flatMap((t) => [...t.lines.fids])]);
}

/**
 * Starts what the last user message asks: the human's line in the log (a command is not
 * logged: the web UI does the same), then the command, or the chat's developer, unless the
 * words went to one already at work (`told`). Returns the project channel's queue, subscribed
 * before the jobs start so nothing they say is missed, and the jobs the turn waits on.
 */
function startJobs(
  c: Completion,
  p: Project,
  chat: string,
  said: string,
  kit: Toolkit | null,
  stalled: EditorTurn[],
): { queue: Queue<ChannelMsg>; jobs: Job[] } {
  const command = said.startsWith("/");
  const ctx = editorContext(c.messages);
  const imgs = images(c.messages);
  const told =
    stalled.length > 0 &&
    !command &&
    imgs.length === 0 &&
    p.lobby.tell(chat, ctx ? `${said}\n\n${ctx}` : said);
  if (!command) {
    p.channel.push({
      type: "human",
      feature_id: chat,
      text: said,
      at: c.created,
      ...(told ? { told: true } : {}),
    });
  }
  const queue = p.channel.subscribe();
  const jobs: Job[] = stalled.map((t) => t.task);
  if (command) {
    // its answer is a note in `chat`; the response stays open for a turn it asks of the developer
    jobs.push(
      spawn((signal) =>
        p.commands.run(said, { chat, kit, admin: c.user.admin, via: "editor", signal }),
      ),
    );
  } else if (!told) {
    jobs.push(
      p.lobby.say(said, {
        chat,
        effort: effortPick(c.body.reasoning_effort),
        kit,
        context: ctx,
        images: imgs,
      }),
    );
  }
  return { queue, jobs };
}

export class EditorEndpoint {
  private readonly host: EditorHost;
  private readonly mode: string;
  private readonly editors = new Map<string, EditorChat>(); // in memory: a restart drops calls in flight
  /** Turns waiting on the editor to run their calls (see editor_tools.ts). */
  private readonly waiting = new Set<EditorTurn>();

  constructor(host: EditorHost, opts: EditorOptions) {
    this.host = host;
    this.mode = opts.tools;
  }

  /**
   * What an editor request offering `tools` lends: the editor's tools (Agent mode),
   * read-only (Ask mode, nothing offered), or null (`native` mode). A company server
   * lends the editor's tools or none at all, never a built-in.
   */
  private lend(e: EditorChat, tools: ToolDef[]): Toolkit | null {
    if (!this.host.projects.remote) return toolkit(e.bridge, tools, this.mode);
    const kit = toolkit(e.bridge, tools, "mcp");
    if (kit === null || kit === ASK) return NO_TOOLS;
    return new Toolkit(kit.functions, kit.swap, kit.readonly, e.note);
  }

  /** The chat's lent tools; a chat this run never saw has none to lend. */
  kit(chat: string): Toolkit | null {
    const e = this.editors.get(chat);
    return e ? this.lend(e, e.offered) : this.host.nothing;
  }

  /** The turn that waits on one of these calls, if any. */
  private turnOf(ids: Iterable<string>, user: string): EditorTurn | undefined {
    const asked = new Set(ids);
    return [...this.waiting].find(
      (t) => t.project.user === user && [...t.calls].some((i) => asked.has(i)),
    );
  }

  /** The turn stops waiting on the editor; the call ids it waited on. */
  private release(t: EditorTurn): string[] {
    this.waiting.delete(t);
    const ids = [...t.calls];
    t.calls = new Set();
    return ids;
  }

  /**
   * The editor's question picker came back for a gate slip. A picked Approve decides
   * it, with the human's answers to the spec's questions; a picked Reject puts one more
   * picker to the editor (what should change): its text rejects, its skip goes back to
   * Approve / Reject (Esc on the web card). Anything else (skipped, auto-reply) leaves
   * it waiting.
   */
  private async gateAnswer(t: EditorTurn, ask: AskMsg, answer: string): Promise<void> {
    const fid = ask.feature_id;
    const gate = ask.gate ?? "";
    const rejecting = Boolean(ask.rejecting);
    let answers: Json;
    let pick: unknown;
    let why: string;
    try {
      answers = (JSON.parse(answer) as { answers: Json }).answers;
      const got = answers[rejecting ? `${fid} · what to change` : `${fid} · ${gate}`] as Picked;
      if (!("selected" in got) || !("freeText" in got)) throw new KeyError("selected");
      if (got.freeText && typeof got.freeText !== "string") throw new TypeError("freeText");
      pick = got.selected;
      why = ((got.freeText as string | undefined) || "").trim();
    } catch {
      [answers, pick, why] = [{}, [], ""];
    }
    const picked = (name: string) => Array.isArray(pick) && pick.length === 1 && pick[0] === name;
    if (rejecting) {
      if (!why) {
        t.lines.requeue({ ...ask, rejecting: false });
        return;
      }
    } else if (picked("Reject")) {
      t.lines.requeue({ ...ask, rejecting: true });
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
   * One request of a chat: the last user message is one lobby turn, or, when the editor
   * brings the results of the calls a turn waits on, that turn goes on.
   */
  async completions(req: Req, res: ServerResponse): Promise<void> {
    const body = (await req.json()) as ChatBody; // the editor's JSON, narrowed here once
    const c: Completion = {
      res,
      body,
      messages: body.messages ?? [],
      tools: Array.isArray(body.tools) ? body.tools : [],
      rid: `chatcmpl-${randomBytes(8).toString("hex")}`,
      created: Math.trunc(Date.now() / 1000),
      user: req.user,
    };
    const results = new Map<string, string>(); // trailing `role: tool` messages = the editor's answers to our calls
    for (const m of [...c.messages].reverse()) {
      if (m.role !== "tool") break;
      results.set(String(m.tool_call_id ?? ""), text(m));
    }
    if (results.size > 0) return this.resumeTurn(c, results);
    return this.newTurn(c);
  }

  /** The turn's last request ended: the human never came back, so end the turn. */
  private abandon(t: EditorTurn, ids: string[]): void {
    if (!ids.some((i) => t.calls.has(i))) return;
    this.release(t);
    t.stop();
  }

  /** The response of one turn: its lines as they come, ending at a call the editor must run or at the turn's end. */
  private respond(c: Completion, t: EditorTurn): Promise<void> {
    // \r\n: Copilot logs each "\r" as bad JSON
    return sse(c.res, (signal) => this.stream(c, t, signal), "\n");
  }

  private async *stream(
    c: Completion,
    t: EditorTurn,
    signal: AbortSignal,
  ): AsyncGenerator<string, void, undefined> {
    const withUsage = Boolean(c.body.stream_options?.include_usage);
    yield JSON.stringify(chunk(c, { role: "assistant", content: "" }));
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
          const calls = s.map((call, i) => ({
            index: i,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.arguments },
          }));
          const ids = s.map((call) => call.id);
          t.calls = new Set(ids);
          this.waiting.add(t);
          setTimeout(() => this.abandon(t, ids), (WAIT + 60) * 1000).unref();
          finish = "tool_calls";
          yield JSON.stringify(chunk(c, { tool_calls: calls }));
          break;
        }
        for (const word of s.match(WORD) ?? []) {
          // Copilot paints a big delta in one go
          yield JSON.stringify(chunk(c, { content: word }));
          await sleep(10, signal);
        }
      }
      over = true;
    } finally {
      if (!over) t.stop(); // the editor closed the response mid-turn: Stop
    }
    yield JSON.stringify(chunk(c, {}, finish));
    const u = t.lines.usage;
    if (withUsage && finish === "stop" && Object.keys(u).length > 0) {
      const p_ = u.context_tokens ?? 0;
      const c_ = u.output_tokens ?? 0;
      const usage = { prompt_tokens: p_, completion_tokens: c_, total_tokens: p_ + c_ };
      yield JSON.stringify({ ...chunk(c, {}), choices: [], usage });
    }
    yield "[DONE]";
  }

  /** The editor brought the results of the calls a turn waits on: answer its gates, hand the rest to its agents, go on. */
  private async resumeTurn(c: Completion, results: Map<string, string>): Promise<void> {
    const hit = this.turnOf(results.keys(), c.user.name);
    if (hit === undefined) {
      return sendJson(
        c.res,
        { error: "luxebots: this turn is gone (server restarted?); ask again" },
        410,
      );
    }
    this.release(hit);
    await this.answerGates(hit, results);
    hit.bridge.resolve(Object.fromEntries(results));
    return this.respond(c, hit);
  }

  /** Each result that answers a gate slip the turn put to the question picker is that gate's answer. */
  private async answerGates(t: EditorTurn, results: Map<string, string>): Promise<void> {
    for (const [i, answer] of results) {
      const ask = t.gates.get(i);
      t.gates.delete(i);
      if (ask) await this.gateAnswer(t, ask, answer);
    }
  }

  /**
   * Sent while this chat's turn waits on the editor: VS Code's "Steer with message" runs
   * the calls, ends its request and sends the text in a new one whose history carries
   * their results ("Stop and send", or a steer while a call waits for the human's OK,
   * cancels the call: no result). Each call gets its own and this response carries those
   * turns on; the chat's developer at work reads the text after its current step.
   */
  private async settleStalled(
    chat: string,
    p: Project,
    messages: EditorMessage[],
  ): Promise<EditorTurn[]> {
    const stalled = [...this.waiting].filter((t) => t.chat === chat && t.project === p);
    const ran = new Map(
      messages
        .filter((m) => m.role === "tool")
        .map((m) => [String(m.tool_call_id ?? ""), text(m)] as const),
    );
    for (const t of stalled) {
      const got = new Map(this.release(t).map((i) => [i, ran.get(i) ?? NOT_RUN] as const));
      await this.answerGates(t, got);
      t.bridge.resolve(Object.fromEntries(got));
      t.it.return(undefined).catch(() => {});
    }
    return stalled;
  }

  /** The last user message when the request may be served; else the refusal is sent and this is null. */
  private async admit(c: Completion): Promise<string | null> {
    const said = lastUserText(c.messages);
    if (!said) {
      sendJson(c.res, { error: "no user message" }, 400);
      return null;
    }
    const refused = refusal(said, "editor");
    if (refused) {
      sendJson(c.res, { error: `luxebots: ${refused}, not the editor. ${LEAKED}` }, 400);
      return null;
    }
    if (!(await this.host.loggedIn())) {
      sendJson(c.res, { error: "luxebots: not logged in" }, 409);
      return null;
    }
    return said;
  }

  /** What the chat lends, made the first time and told what its latest request offers. */
  private chatOf(chat: string, p: Project, c: Completion): EditorChat {
    let editor = this.editors.get(chat);
    if (editor === undefined) {
      editor = new EditorChat();
      this.editors.set(chat, editor);
    }
    if (c.tools.length > 0) {
      // an Ask-mode request in this chat keeps its features on the Agent tools
      editor.offered = c.tools;
      editor.note = this.host.projects.remote
        ? remoteNote(p.workspace, environment(c.messages))
        : "";
    }
    return editor;
  }

  /** The response of a turn that is not streamed: its lines, joined. */
  private async reply(c: Completion, t: EditorTurn): Promise<void> {
    if (c.body.stream) return this.respond(c, t);
    let content = "";
    for (let r = await t.it.next(); !r.done; r = await t.it.next()) {
      if (typeof r.value === "string") content += r.value;
    }
    return sendJson(c.res, {
      id: c.rid,
      object: "chat.completion",
      created: c.created,
      model: "luxebots",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
    });
  }

  /** The last user message is one lobby turn (or a command) in the workspace the editor names. */
  private async newTurn(c: Completion): Promise<void> {
    const said = await this.admit(c);
    if (said === null) return;
    const { projects } = this.host;
    const ws = editorCwd(c.messages, projects.known(c.user.name), projects.remote);
    // No workspace named: the default project; on a company server, where they last worked.
    const p =
      projects.remote && ws === null
        ? projects.current(c.user.name)
        : projects.for(c.user.name, ws);
    projects.use(p); // the web UI follows the editor's workspace
    const chat = chatId(c.messages, p.repo);
    const editor = this.chatOf(chat, p, c);
    const stream = Boolean(c.body.stream);
    const kit = stream ? this.lend(editor, c.tools) : this.host.nothing; // this turn's
    const box = stream && c.tools.some((t) => t.function?.name === ASK_TOOL);
    const stalled = await this.settleStalled(chat, p, c.messages);
    const { queue, jobs } = startJobs(c, p, chat, said, kit, stalled);
    const drawn = new Set(kit ? kit.functions.map((f) => f.name) : []);
    const lines = new Lines(follow(p, chat, c.tools, stalled), chat, box, drawn);
    for (const ask of stalled.flatMap((t) => t.lines.asks)) lines.requeue(ask); // not yet put to the editor
    const t = new EditorTurn(
      editor.bridge,
      lines,
      together(jobs),
      p,
      chat,
      queue,
      c.tools.length > 0,
    );
    return this.reply(c, t);
  }
}
