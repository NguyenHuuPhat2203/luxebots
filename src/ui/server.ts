/** The HTTP server: the project registry, the personal-key auth, the JSON API for the browser and the lifespan. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import path from "node:path";
import { abortable, isAbort, sleep } from "../aio.ts";
import type { ClaudeAuth } from "../auth.ts";
import type { Brain } from "../brain.ts";
import {
  errorText,
  isDir,
  isFile,
  type Json,
  KeyError,
  resolveReal,
  ValueError,
} from "../compat.ts";
import { planFromDict, Role, type Toolkit } from "../domain.ts";
import { memoryFile, memoryFiles, projectDir, slug } from "../home.ts";
import { INBOX_CHAT, type Inbox } from "../inbox.ts";
import type { Outcome } from "../memory.ts";
import { Gate, type Orchestrator, waitingGate } from "../orchestrator/index.ts";
import { asGate } from "../orchestrator/state.ts";
import { card } from "../stats.ts";
import { chatSource } from "../uilog.ts";
import { LOCAL, type Users } from "../users.ts";
import type {
  AccountStatus,
  Connections,
  FeatureSummary,
  ScorecardBody,
  StatusBody,
  TaskSummary,
} from "../wire.ts";
import type { ChatBridge, Hub } from "./chat_bridge.ts";
import { ADMIN, appRows, COMMANDS, Commands, settingsStatus } from "./commands.ts";
import { EditorEndpoint, effortPick } from "./editor_chat.ts";
import { NO_TOOLS } from "./editor_tools.ts";
import { BadRequest, field, Req, SameOrigin, sendFile, sendJson, sendPlain, sse } from "./http.ts";
import { buildProject, type Project } from "./project.ts";

const DIST = path.resolve(import.meta.dirname, "..", "..", "web", "dist");
const COOKIE = "luxebots_key"; // company server: the web UI's personal key
const CLOCK = 5; // seconds between two looks at what is due (the inbox's fetch, the routines)

/** Composer value -> explicit pick, or null when the router should decide. */
function auto(pick: unknown): string | null {
  return pick === undefined || pick === null || pick === "" || pick === "auto"
    ? null
    : (pick as string);
}

type Route = readonly [
  methods: string[],
  pattern: RegExp,
  handler: (req: Req, res: ServerResponse) => Promise<void>,
];

export interface App {
  readonly handler: RequestListener;
  /** What runs unasked, as long as the server does (the lifespan). */
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** The mailbox and the chat apps (by name, such as `telegram`) of a personal install: the CLI builds them, the app only runs them. */
export interface Chats {
  readonly inbox: Inbox;
  readonly apps: ReadonlyMap<string, ChatBridge<string | number>>;
}

/**
 * Makes the `Chats` of an app. The bots talk back to the app (`hub`) and the inbox posts
 * its notes into it (`note`), so the app hands both over when it asks.
 */
export type MakeChats = (hub: Hub, note: (text: string) => void) => Chats;

/** A fact the graph has not got: what the fact routes answer 404 to. */
function noFact(fact: number): Outcome {
  return { id: null, done: false, text: `no fact #${fact}` };
}

/**
 * `defaultProject` = a personal install's project when none is named (`workspaces/`). `users` =
 * a company server instead: every request carries a personal key, a project is one (user,
 * workspace their editor names) with none of its files on this disk, and agents work with
 * the editor's tools or none (`brain` must be a `ClaudeBrain({ disk: false })`). `makeChats` = a
 * personal install's inbox and bots (null: none; a company server never has them). `period` =
 * seconds between two rounds of the clock.
 */
export function createApp(
  defaultProject: Project | null,
  auth: ClaudeAuth,
  brain: Brain,
  root: string,
  users: Users | null = null,
  makeChats: MakeChats | null = null,
  period = CLOCK,
): App {
  const remote = users !== null;
  const nothing = remote ? NO_TOOLS : null; // what agents get when no editor lends tools
  const projects = new Map<string, Project>(); // `${user}\0${workspace}`; "" = none named
  const key = (user: string, ws: string) => `${user}\u0000${ws}`;
  const active = new Map<string, Project>(); // user -> what their web UI shows (their last editor turn)
  const editor = new EditorEndpoint({
    remote,
    nothing,
    loggedIn: () => auth.loggedIn(),
    known,
    projectFor,
    current,
    use,
    commands,
  });

  if (defaultProject) {
    projects.set(key("", defaultProject.repo), defaultProject);
    projects.set(key("", ""), defaultProject);
    defaultProject.orch.useEditor((chat) => editor.kit(chat));
  }

  function projectFor(user: string, ws: string | null): Project {
    const k = key(user, ws ?? "");
    let p = projects.get(k);
    if (p === undefined) {
      if (remote) {
        const state = path.join(root, "users", user, "projects", slug(ws ?? "") || "web");
        mkdirSync(path.join(state, "cwd"), { recursive: true });
        p = buildProject(path.join(state, "cwd"), brain, root, state, user, ws ?? "");
      } else {
        p = buildProject(ws ?? "", brain, root);
      }
      p.orch.useEditor((chat) => editor.kit(chat));
      p.lobby.useInbox(inbox);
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
    const k = field(await req.json(), "key").trim();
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

  function summary(orch: Orchestrator, fid: string): FeatureSummary {
    const f = orch.feature(fid);
    const w = waitingGate(f);
    const tasks = (f.plan ? f.plan.tasks : []).map(
      (t): TaskSummary => ({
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
      }),
    );
    const sessions: Record<string, string> = {};
    for (const r of Object.values(Role)) {
      const s = orch.session(fid, r);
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

  // Personal install only: a company server would hold every user's mailbox sign-in, and
  // would need a bot per user.
  const chatHub: Hub = {
    current: () => current(""),
    projects: () => new Set(projects.values()),
    // only the bridges call this: text typed in an app, not the web composer's
    command: (p, text, chat) => commands(p).run(text, chat, nothing, true, true),
    known: () => known(""),
    switch: (ws) => use(projectFor("", ws)),
    loggedIn: () => auth.loggedIn(),
    changed: () => current("").channel.push({ type: "connections", feature_id: "" }),
  };
  const chats = remote || makeChats === null ? null : makeChats(chatHub, mailNote);
  const inbox = chats?.inbox ?? null;
  const apps = chats?.apps ?? new Map<string, ChatBridge<string | number>>();
  if (defaultProject) defaultProject.lobby.useInbox(inbox);

  const lifespan = new AbortController();
  let tasks: Promise<unknown>[] = [];

  /**
   * What runs unasked, as long as the server does. At the start: the work of every
   * known project that the last run was stopped in the middle of. Then one clock for
   * the inbox's fetch and the routines of every project, and the chat apps.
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
    for (const app of apps.values()) tasks.push(app.run(lifespan.signal));
    // a bot or the clock that dies of a strange error leaves its line in the log
    for (const t of tasks) t.catch((e) => console.error(e));
  }

  async function stopAll(): Promise<void> {
    lifespan.abort();
    await Promise.allSettled(tasks);
  }

  /**
   * `wait`: only the editor asks for it. A turn a command asks of the developer is part of
   * the command (the editor's response stays open for it), else it runs on after the command
   * returns; the command's replies name the editor's commands, not the web UI's buttons.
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
        editor: wait,
        chats: apps,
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
      orch.featureIds().map((i) => summary(orch, i)),
    );
  }

  /** The web card's answer to the gate it shows. */
  async function decide(req: Req, res: ServerResponse): Promise<void> {
    const orch = cur(req).orch;
    const fid = req.params.id;
    const body = await req.json();
    const gate = asGate(body.gate);
    const out = (body.output ?? null) as Json | null; // the plan as the human edited it, checked below
    if (out !== null && gate === Gate.PLAN) {
      try {
        planFromDict(out);
      } catch (e) {
        if (e instanceof KeyError || e instanceof ValueError || e instanceof TypeError) {
          return sendJson(res, { error: `invalid plan: ${e.message}` }, 400);
        }
        throw e;
      }
    }
    const task = typeof body.task_id === "string" ? body.task_id : null;
    const note = await orch.decide(fid, Boolean(body.approved), {
      reason: field(body, "reason"),
      at: [gate, task],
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

  async function connections(_req: Req, res: ServerResponse): Promise<void> {
    if (chats === null) return sendJson(res, { error: "no connections here" }, 404);
    const body: Connections = Object.fromEntries(
      [...apps].map(([name, app]) => [name, app.status()]),
    );
    sendJson(res, body);
  }

  /** One chat app (personal install only), by the name `/api/connections/<app>` uses. */
  async function connect(req: Req, res: ServerResponse): Promise<void> {
    const app = apps.get(req.params.app);
    if (app === undefined) return sendJson(res, { error: "no such app" }, 404);
    const body = await req.json();
    if (typeof body.command !== "string") {
      return sendJson(res, { error: "command must be a string" }, 400);
    }
    const reply = await app.command(body.command);
    sendJson(res, { reply, status: app.status() });
  }

  /**
   * One Settings area: GET its structured status; POST `{command}` runs that one line
   * through `Commands` (same code as the chat box) and answers `{reply, status}`. The
   * reply is collected, not posted to a chat. `commands` are the first words it accepts;
   * `here` false = 404 (not on a company server); it is for the admin alone when one of
   * its commands is in `ADMIN` (403 for others).
   */
  function area(spec: {
    commands: string[];
    status(p: Project): unknown | Promise<unknown>;
    here?(p: Project): boolean;
    accepts?(command: string): boolean;
  }): { get: Route[2]; post: Route[2] } {
    const admin = spec.commands.some((c) => ADMIN.includes(c)); // as `Commands` itself decides
    const refused = (req: Req, res: ServerResponse): boolean => {
      if (admin && !req.user.admin) {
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
        const command = field(await req.json(), "command").trim();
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
    status: async (p): Promise<AccountStatus> => {
      const s = await auth.status();
      const logged_in = Boolean(s.loggedIn);
      return {
        logged_in,
        method: auth.usingApiKey() ? "api key" : logged_in ? "subscription" : "none",
        email: logged_in && typeof s.email === "string" ? s.email : "",
        rate_limit: p.orch.rateLimit(),
      };
    },
  });
  const modelSettings = area({
    commands: ["/settings"],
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
    status: (p): ScorecardBody => ({ stats: card(p.orch), steer: p.steer?.status() ?? [] }),
  });

  async function status(req: Req, res: ServerResponse): Promise<void> {
    const p = cur(req);
    const body: StatusBody = {
      logged_in: await auth.loggedIn(),
      rate_limit: p.orch.rateLimit(),
      repo: label(p),
      repos: known(p.user),
      user: req.user.name, // "" = a personal install: nobody to sign out
      admin: req.user.admin,
    };
    sendJson(res, body);
  }

  async function switchProject(req: Req, res: ServerResponse): Promise<void> {
    const user = req.user.name;
    let ws = field(await req.json(), "repo");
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
    if (typeof body.text !== "string")
      return sendJson(res, { error: "text must be a string" }, 400);
    const text = body.text.trim();
    let chat = field(body, "chat");
    chat = chatSource(chat, apps.keys()) ? chat : ""; // never a feature's channel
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

  async function chatList(req: Req, res: ServerResponse): Promise<void> {
    sendJson(res, cur(req).log.chats(apps.keys()));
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

  /** What a fact route answers: 404 for a fact that is not there, else the graph's own words. */
  function factAnswer(res: ServerResponse, outcome: Outcome): void {
    if (outcome.id === null) sendJson(res, { error: outcome.text }, 404);
    else sendJson(res, { ok: true, said: outcome.text });
  }

  async function factForget(req: Req, res: ServerResponse): Promise<void> {
    const g = cur(req).orch.memory;
    const fact = Number(req.params.id);
    let why = "";
    try {
      why = field(await req.json(), "why"); // the reason is optional: no body is no reason
    } catch (e) {
      if (!(e instanceof BadRequest)) throw e;
    }
    factAnswer(res, g ? g.humanForget(fact, why) : noFact(fact));
  }

  async function factDelete(req: Req, res: ServerResponse): Promise<void> {
    const g = cur(req).orch.memory;
    const fact = Number(req.params.id);
    factAnswer(res, g ? g.rm(fact) : noFact(fact));
  }

  async function memoryPut(req: Req, res: ServerResponse): Promise<void> {
    const file = memoryFile(cur(req).repo, req.params.name);
    const body = await req.json();
    if (file === null || typeof body.text !== "string") {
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

  const routes: Route[] = [
    [["GET"], /^\/$/, index],
    [["POST"], /^\/api\/session$/, signIn],
    [["DELETE"], /^\/api\/session$/, signOut],
    [["GET"], /^\/api\/features$/, authed(features)],
    [["POST"], /^\/api\/features\/(?<id>[^/]+)\/decide$/, authed(decide)],
    [["GET"], /^\/api\/features\/(?<id>[^/]+)\/shots\/(?<name>[^/]+)$/, authed(shot)],
    [["GET"], /^\/api\/log$/, authed(channelLog)],
    [["GET"], /^\/api\/status$/, authed(status)],
    [
      ["GET"],
      /^\/api\/commands$/,
      authed(async (_, res) => sendJson(res, [...COMMANDS, ...appRows(apps)])),
    ],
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
    [["GET"], /^\/api\/chats$/, authed(chatList)],
    [["GET"], /^\/api\/search$/, authed(search)],
    [["GET"], /^\/api\/memory$/, authed(memory)],
    [["POST"], /^\/api\/memory\/facts\/(?<id>[0-9]+)\/forget$/, authed(factForget)],
    [["DELETE"], /^\/api\/memory\/facts\/(?<id>[0-9]+)$/, authed(factDelete)],
    [["PUT"], /^\/api\/memory\/(?<name>.*)$/s, authed(memoryPut)],
    [["DELETE"], /^\/api\/memory\/(?<name>.*)$/s, authed(memoryDelete)],
    [["GET"], /^\/api\/stream$/, authed(stream)],
    [["POST"], /^\/v1\/chat\/completions$/, authed((req, res) => editor.completions(req, res))],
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
      if (e instanceof BadRequest) return sendJson(res, { error: e.message }, 400);
      console.error(e);
      if (res.headersSent) res.end();
      else sendPlain(res, 500, "Internal Server Error");
    }
  });

  return { handler, start, stop: stopAll };
}
