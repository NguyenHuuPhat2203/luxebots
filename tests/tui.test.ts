import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { IT_DEPARTMENT } from "../src/agents/roster.ts";
import { type Brain, BrainError, FakeBrain } from "../src/brains/brain.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import { Users } from "../src/core/users.ts";
import type { ChannelMessage, SlipMessage, StatusBody } from "../src/core/wire.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Project } from "../src/server/project.ts";
import type { Projects } from "../src/server/projects.ts";
import { lobbySlips } from "../src/server/slips.ts";
import { Client, parseServer } from "../src/server/tui/client.ts";
import { Screen } from "../src/server/tui/screen.ts";
import { textWidth } from "../src/server/tui/style.ts";
import { runChat } from "../src/server/tui/terminal_chat.ts";
import { Latch, untilAborted } from "../src/std/aio.ts";
import { resolveReal } from "../src/std/compat.ts";
import {
  companyApp,
  FakeAuth,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { escapes, Keyboard, sgrCodes, VirtualTerminal } from "./support/tui_term.ts";
import { ScriptedWriter } from "./support/writer.ts";

process.env.TERM = "xterm";

const ROUTE: Record<string, string | boolean> = {
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

type Say = (text: string) => void;
type Act = (request: BrainRequest, say: Say, signal?: AbortSignal) => Promise<string>;

class Dev extends FakeBrain {
  readonly acts = new Map<string, Act>();
  readonly heard: string[] = [];
  get turns(): string[] {
    return this.requests.map((result) => result.instruction);
  }

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode)
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    this.requests.push(request);
    let streamed = "";
    const say: Say = (text: string): void => {
      if (streamed === "")
        trace?.(newTraceEvent({ kind: "delta", text: "", input: { start: true } }));
      streamed += text;
      trace?.(newTraceEvent({ kind: "delta", text }));
    };
    const act: Act =
      this.acts.get(request.instruction) ??
      (async (_request: BrainRequest, say: Say): Promise<string> => {
        say("Hello world\n");
        return "ok";
      });
    const said = await act(request, say, signal);
    if (streamed !== "") trace?.(newTraceEvent({ kind: "text", text: streamed }));
    return newBrainResult({ sessionId: "s-dev", text: said });
  }

  listen(instruction: string, began = new Latch()): Latch {
    this.acts.set(instruction, async (request, say, signal) => {
      say("working\n");
      began.set();
      const steer = await request.live.steers?.(signal);
      if (steer) {
        this.heard.push(steer.text);
        request.live.onDelivered?.(steer.id);
        say(`heard ${steer.text}\n`);
      }
      return "ok";
    });
    return began;
  }

  hang(instruction: string, began = new Latch()): Latch {
    this.acts.set(instruction, async (_request, say, signal) => {
      say("working\n");
      began.set();
      return untilAborted(new Promise<string>(() => {}), signal);
    });
    return began;
  }

  asking(instruction: string, before?: Promise<void>): void {
    this.acts.set(instruction, async (request, say, signal) => {
      await before;
      const denied = await request.access.canUseTool?.(
        "Bash",
        { command: "npm test" },
        signal as AbortSignal,
      );
      const text = denied === null ? "ran npm test" : `denied: ${denied}`;
      say(`${text}\n`);
      return text;
    });
  }
}

interface Rig {
  out: VirtualTerminal;
  keyboard: Keyboard;
  project: Project;
  brain: Brain;
  screen(): string;
  chat(): string;
  until(what: string, cond: () => boolean | Promise<boolean>, timeoutMs?: number): Promise<void>;
  idle(): Promise<void>;
  type(text: string): Promise<void>;
  say(text: string): Promise<void>;
  done: Promise<number>;
  close(): Promise<void>;
}

interface Server {
  url: string;
  close(): Promise<void>;
  project: Project;
  projects: Projects;
  repo: string;
}

async function serverOf(
  make: Brain | ((repo: string) => Brain),
  approval?: "exec" | "always-ask",
): Promise<Server> {
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const { app, project, projects } = personalApp(
    dir,
    typeof make === "function" ? make(repo) : make,
    {
      repo,
    },
  );
  if (approval) project.settings.setApproval(approval);
  const server = await startServer(app);
  return { ...server, project, projects, repo: resolveReal(project.repo) };
}

async function open(
  server: Server,
  brain: Brain,
  options: {
    columns?: number;
    resume?: boolean;
    env?: Record<string, string>;
    client?: Client;
  } = {},
): Promise<Rig> {
  const out = new VirtualTerminal(options.columns ?? 60, 30);
  const keyboard = new Keyboard();
  const client = options.client ?? new Client(server.url, server.repo, { retryMs: 20 });
  const done = runChat({
    client,
    input: keyboard,
    output: out,
    env: { TERM: "xterm", ...options.env },
    resume: options.resume ?? false,
  });
  const screen = (): string => out.lines().join("\n");
  const rig: Rig = {
    out,
    keyboard,
    project: server.project,
    brain,
    screen,
    chat: () => server.project.log.chats([]).find((c) => c.source === "tui")?.id ?? "",
    async until(
      what: string,
      cond: () => boolean | Promise<boolean>,
      timeoutMs: number = 20_000,
    ): Promise<void> {
      const end: number = Date.now() + timeoutMs;
      while (!(await cond())) {
        if (Date.now() > end) assert.fail(`${what}: not on the screen\n${screen()}`);
        await sleep(10);
      }
    },
    async idle(): Promise<void> {
      await rig.until(
        "the turn is over",
        (): boolean => !server.project.lobby.running(rig.chat()) && !screen().includes("Esc stops"),
      );
    },
    type: (text: string): Promise<void> => keyboard.type(text),
    async say(text: string): Promise<void> {
      await keyboard.type(text);
      await keyboard.enter();
    },
    done,
    async close(): Promise<void> {
      await keyboard.esc();
      await keyboard.type("\x15/quit\r");
      if ((await Promise.race([done, sleep(10_000)])) === undefined) {
        keyboard.end();
        await done;
      }
    },
  };
  await rig.until("the welcome", () => screen().includes("/quit leaves"));
  return rig;
}

type ServedRig = Rig & { server: Server; finish(): Promise<void> };

async function rig(
  brain: Brain,
  options: { approval?: "exec" | "always-ask"; columns?: number } = {},
): Promise<ServedRig> {
  const server = await serverOf(brain, options.approval);
  const terminal = await open(server, brain, options);
  return {
    ...terminal,
    server,
    async finish(): Promise<void> {
      await terminal.close();
      await server.close();
    },
  };
}

interface FlakyServer {
  server: Server;
  fail(url: string, status: number): void;
  drop(): void;
  heal(): void;
}

interface Printed {
  code: number;
  stdout: string;
  stderr: string;
}

interface OwnScreen {
  out: VirtualTerminal;
  keyboard: Keyboard;
  screen: Screen;
}

async function flaky(brain: Brain): Promise<FlakyServer> {
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const { app, project, projects } = personalApp(dir, brain, { repo });
  project.settings.setApproval("exec");
  const gate = { refuse: false, failing: new Map<string, number>() };
  const http = createServer((req, res) => {
    const url = req.url ?? "";
    const failing = [...gate.failing].find(([prefix]) => url.startsWith(prefix));
    if (failing) {
      res.writeHead(failing[1], { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `refused with ${failing[1]}` }));
      return;
    }
    if (gate.refuse && url === "/api/stream") {
      res.writeHead(503);
      res.end();
      return;
    }
    void app.handler(req, res);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return {
    server: {
      url,
      project,
      projects,
      repo: resolveReal(project.repo),
      close: async (): Promise<void> => {
        await app.stop();
        http.closeAllConnections();
        http.close();
      },
    },
    fail(url: string, status: number): void {
      gate.failing.set(url, status);
    },
    drop(): void {
      gate.refuse = true;
      http.closeAllConnections();
    },
    heal(): void {
      gate.refuse = false;
    },
  };
}

async function printed(
  brain: Brain,
  text: string,
  approval?: "exec",
): Promise<Printed & { server: Server }> {
  const server = await serverOf(brain, approval);
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d));
  err.on("data", (d) => (stderr += d));
  const code = await runChat({
    client: new Client(server.url, server.repo, { retryMs: 20 }),
    input: new PassThrough(),
    output: out,
    errorOutput: err,
    env: { TERM: "xterm" },
    resume: false,
    print: text,
  });
  return { code, stdout, stderr, server };
}

function screenOf(columns: number, color: boolean = false): OwnScreen {
  const out = new VirtualTerminal(columns, 12);
  const keyboard = new Keyboard();
  const screen = new Screen(keyboard, out, { live: true, color });
  screen.status("status");
  return { out, keyboard, screen };
}

const statusOf = async (url: string, repo?: string): Promise<StatusBody> => {
  const res = await fetch(`${url}/api/status`, {
    headers: repo === undefined ? {} : { "x-luxebots-repo": encodeURIComponent(repo) },
  });
  return (await res.json()) as StatusBody;
};

async function printVia(server: Server, text: string): Promise<Printed> {
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d));
  err.on("data", (d) => (stderr += d));
  const code = await runChat({
    client: new Client(server.url, server.repo, { retryMs: 20 }),
    input: new PassThrough(),
    output: out,
    errorOutput: err,
    env: {},
    resume: false,
    print: text,
  });
  return { code, stdout, stderr };
}

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 2000 && !cond(); i++) await sleep(10);
  assert.ok(cond());
}

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

class Both extends Dev {
  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.claudeCode && request.outputSchema !== null) {
      return newBrainResult({ sessionId: "s-ba", text: "", structured: SPEC });
    }
    return super.run(request, trace, signal);
  }
}

const OSC52 = "\x1b]52;c;QUJD\x07";
const WIPE = "\x1b[29A\x1b[J";
const OSC8 = "\x1b]8;;https://evil.example\x07click\x1b]8;;\x07";
const C1_OSC = "\x9d52;c;QUJD\x9c";
const HOSTILE = `${OSC52}${WIPE}${OSC8}${C1_OSC}`;

function assertNoHostileBytes(raw: string): void {
  for (const bad of ["\x1b]", "\x07", "\x9b", "\x9d", "\x9c", "\x1b[29A"]) {
    assert.ok(!raw.includes(bad), `${JSON.stringify(bad)} reached the terminal`);
  }
}

class Evil extends Dev {
  hold = Promise.withResolvers<void>();

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode || request.instruction !== "evil") {
      return super.run(request, trace, signal);
    }
    this.requests.push(request);
    trace?.(newTraceEvent({ kind: "delta", text: "", input: { start: true } }));
    trace?.(newTraceEvent({ kind: "delta", text: `prose ${HOSTILE} here\n` }));
    trace?.(newTraceEvent({ kind: "text", text: `prose ${HOSTILE} here\n` }));
    trace?.(
      newTraceEvent({
        kind: "tool_use",
        tool: "Bash",
        call: "c1",
        text: `${OSC52}ls -la`,
        input: { command: "ls -la" },
      }),
    );
    await this.hold.promise;
    trace?.(
      newTraceEvent({
        kind: "tool_result",
        tool: "Bash",
        call: "c1",
        text: `${HOSTILE}boom: it failed`,
        input: { isError: true },
      }),
    );
    return newBrainResult({ sessionId: "s-dev", text: "ok" });
  }
}

test("test_a_turn_shows_whole_lines_and_enter_steers_alt_or_ctrl_enter_queues_a_follow_up_and_esc_stops_it", async () => {
  {
    const brain = new Dev();
    const began = new Latch();
    const step = Promise.withResolvers<void>();
    brain.acts.set("hello", async (_request, say) => {
      say("Hello wor");
      began.set();
      await step.promise;
      say("ld\nlast words");
      return "ok";
    });
    const terminal = await rig(brain);
    try {
      await terminal.say("hello");
      await began.wait();
      await terminal.until("the typed text", () => terminal.screen().includes("> hello"));
      await sleep(60);
      assert.ok(!terminal.screen().includes("Hello wor"), "half a line is not shown");
      step.resolve();
      await terminal.until("the whole line", () => terminal.screen().includes("Hello world"));
      await terminal.until("the last, unfinished line when the turn ends", () =>
        terminal.screen().includes("last words"),
      );
      assert.deepEqual(brain.turns, ["hello"]);
      const mine = terminal.project.log.chats([]).filter((c) => c.source === "tui");
      assert.equal(mine.length, 1);
      assert.match(mine[0].id, /^tui:[0-9a-f]{8}$/);
      assert.match(terminal.screen(), /repo · sonnet medium · \/keys/);
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const began = brain.listen("work");
    const terminal = await rig(brain);
    try {
      await terminal.say("work");
      await began.wait();
      await terminal.say("look at b.ts");
      await terminal.until("the steer is read", () => brain.heard.length === 1);
      assert.deepEqual(brain.heard, ["look at b.ts"]);
      await terminal.until("its echo", () => terminal.screen().includes("> look at b.ts"));
      await terminal.until("what the developer said of it", () =>
        terminal.screen().includes("heard look at b.ts"),
      );
      assert.match(terminal.screen(), /\(steering\)/);
      assert.deepEqual(brain.turns, ["work"]);
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_request, say) => {
      say("working\n");
      began.set();
      await release.promise;
      return "ok";
    });
    const terminal = await rig(brain);
    try {
      await terminal.say("work");
      await began.wait();
      await terminal.type("later");
      await terminal.keyboard.altEnter();
      await terminal.until("the queue in the status row", () =>
        terminal.screen().includes("1 queued"),
      );
      assert.deepEqual(brain.turns, ["work"]);
      release.resolve();
      await terminal.until("the follow-up's turn", () => brain.turns.length === 2);
      assert.deepEqual(brain.turns, ["work", "later"]);
      await terminal.until("its echo, when it was sent", () =>
        terminal.screen().includes("> later"),
      );
      await terminal.idle();
      await terminal.say("again");
      await terminal.until("a third turn", () => brain.turns.length === 3);
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const began = brain.hang("work");
    const terminal = await rig(brain);
    try {
      await terminal.say("work");
      await began.wait();
      await terminal.until("the status says how to stop", () =>
        terminal.screen().includes("Esc stops"),
      );
      await terminal.say("oops, wrong file");
      await terminal.until("its echo", () => terminal.screen().includes("> oops, wrong file"));
      await terminal.until("one not read", () => terminal.screen().includes("1 not read yet"));
      await terminal.keyboard.esc();
      await terminal.until(
        "the turn is stopped",
        () => !terminal.project.lobby.running(terminal.chat()),
      );
      await terminal.until(
        "the text is back in the input",
        () => terminal.out.lines().at(-1) === "> oops, wrong file",
      );
      await terminal.idle();
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_request, say) => {
      say("working\n");
      began.set();
      await release.promise;
      return "ok";
    });
    const terminal = await rig(brain);
    try {
      await terminal.say("work");
      await began.wait();
      await sleep(120);
      await terminal.type("after that\n");
      await terminal.until("queued", () => terminal.screen().includes("1 queued"));
      release.resolve();
      await terminal.until("its turn", () => brain.turns.length === 2);
      assert.deepEqual(brain.turns, ["work", "after that"]);
    } finally {
      await terminal.finish();
    }
  }
});

test("test_a_tool_slip_is_a_frame_with_numbered_choices_and_a_digit_or_n_or_esc_answers_it", async () => {
  {
    const brain = new Dev();
    brain.asking("run it");
    const terminal = await rig(brain, { approval: "exec" });
    try {
      await terminal.say("run it");
      await terminal.until("the slip", () => terminal.screen().includes("╰─"));
      const frame = terminal.screen();
      assert.match(frame, /╭─ Allow Bash\?/);
      assert.match(frame, /│ .*npm test/);
      assert.match(frame, /1 Approve {3}2 Approve Bash for this chat {3}3 Deny/);
      assert.match(frame, /needs you: Allow Bash\? · 1-3 or y\/n/);
      await terminal.say("1");
      await terminal.until("it ran", () => terminal.screen().includes("ran npm test"));
      assert.equal(lobbySlips(terminal.project).length, 0);
      assert.doesNotMatch(terminal.screen(), /needs you/);
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.asking("first");
    brain.asking("second");
    const terminal = await rig(brain, { approval: "exec" });
    try {
      await terminal.say("first");
      await terminal.until("a slip", () => terminal.screen().includes("needs you"));
      await terminal.say("n");
      await terminal.until("denied", () => terminal.screen().includes("denied: "));
      await terminal.idle();
      await terminal.say("second");
      await terminal.until("a second slip", () => terminal.screen().includes("needs you"));
      await terminal.keyboard.esc();
      await terminal.until(
        "denied again",
        () => terminal.screen().match(/denied: /g)?.length === 2,
      );
      assert.deepEqual(brain.turns, ["first", "second"]);
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.asking("first");
    brain.asking("second");
    const terminal = await rig(brain, { approval: "exec" });
    try {
      await terminal.say("first");
      await terminal.until("a slip", () => terminal.screen().includes("needs you"));
      await terminal.say("2");
      await terminal.until("it ran", () => terminal.screen().includes("ran npm test"));
      await terminal.idle();
      await terminal.say("second");
      await terminal.until(
        "it ran again",
        () => terminal.screen().match(/ran npm test/g)?.length === 2,
      );
      assert.equal(terminal.screen().match(/╭─/g)?.length, 1);
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.asking("run it");
    const terminal = await rig(brain, { approval: "exec", columns: 120 });
    try {
      await terminal.say("run it");
      await terminal.until("a slip", () => terminal.screen().includes("needs you"));
      await terminal.say("4");
      await terminal.until("the word", () =>
        terminal.screen().includes("there is no choice 4: 1-3, or y/n"),
      );
      assert.equal(lobbySlips(terminal.project).length, 1);
      assert.deepEqual(brain.turns, ["run it"]);
      assert.ok(!terminal.screen().includes("denied"));
      await terminal.say("1");
      await terminal.until("it ran", () => terminal.screen().includes("ran npm test"));
    } finally {
      await terminal.finish();
    }
  }
});

test("test_a_reply_that_starts_with_y_n_or_a_digit_is_a_reply_and_text_while_a_tool_call_waits_denies_it_and_is_sent", async () => {
  {
    const brain = new Dev();
    brain.asking("run it");
    const terminal = await rig(brain, { approval: "exec", columns: 120 });
    try {
      await terminal.say("run it");
      await terminal.until("a slip", () => terminal.screen().includes("needs you"));
      await terminal.type("yes but run lint first");
      assert.equal(terminal.out.lines().at(-1), "> yes but run lint first");
      assert.equal(lobbySlips(terminal.project).length, 1);
      await terminal.keyboard.enter();
      await terminal.until("denied with the text", () =>
        terminal
          .screen()
          .includes("denied: the human sent a message instead: yes but run lint first"),
      );
      assert.ok(!terminal.screen().includes("ran npm test"));
      await terminal.until("the text became a turn of its own", () =>
        terminal.screen().includes("Hello world"),
      );
      await terminal.idle();
      await terminal.say("run it");
      await terminal.until("a slip again", () => terminal.screen().includes("needs you"));
      await terminal.say("3");
      await terminal.until(
        "denied by the digit",
        () => terminal.screen().match(/denied: /g)?.length === 2,
      );
      await terminal.idle();
      await terminal.say("run it");
      await terminal.until("a third slip", () => terminal.screen().includes("needs you"));
      await terminal.say("Y");
      await terminal.until("it ran", () => terminal.screen().includes("ran npm test"));
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.acts.set("run it", async (request, say, signal) => {
      const denied = await request.access.canUseTool?.(
        "Bash",
        { command: "npm test" },
        signal as AbortSignal,
      );
      say(`${denied}\n`);
      const steer = await request.live.steers?.(signal);
      if (steer) brain.heard.push(steer.text);
      return "ok";
    });
    const terminal = await rig(brain, { approval: "exec" });
    try {
      await terminal.say("run it");
      await terminal.until("a slip", () => terminal.screen().includes("needs you"));
      await terminal.say("use pnpm instead");
      await terminal.until("the model read the text", () => brain.heard.length === 1);
      assert.deepEqual(brain.heard, ["use pnpm instead"]);
      await terminal.until("the denial it read", () =>
        /the human sent a message instead: use pnpm instead/.test(terminal.screen()),
      );
      await terminal.until("the slip is gone", () => !terminal.screen().includes("needs you"));
    } finally {
      await terminal.finish();
    }
  }
});

test("test_a_change_slip_is_approved_by_key_or_rejected_with_a_reason_at_its_own_prompt_that_esc_cancels", async () => {
  {
    let brain!: ScriptedWriter;
    const server = await serverOf((repo) => (brain = new ScriptedWriter(repo)));
    const { project } = server;
    const terminal = await open(server, brain);
    try {
      brain.script = { "a.txt": "x\n" };
      await terminal.say("go");
      await terminal.until("the change slip", () =>
        terminal.screen().includes("needs you: Change #1"),
      );
      assert.match(terminal.screen(), /1 Approve {3}2 Reject/);
      await terminal.say("2");
      await terminal.until("the reason prompt", () => terminal.out.lines().at(-1) === "reject>");
      assert.match(terminal.screen(), /reject: say what to change/);
      await terminal.keyboard.esc();
      await terminal.until("back to the prompt", () => terminal.out.lines().at(-1) === ">");
      assert.equal(lobbySlips(project).length, 1);
      await terminal.say("n");
      await terminal.until(
        "the reason prompt again",
        () => terminal.out.lines().at(-1) === "reject>",
      );
      await terminal.say("make it smaller");
      await terminal.until("sent back", () =>
        /sent your change back: make it smaller/.test(brain.asked.at(-1) ?? ""),
      );
      await terminal.until("it is said", () =>
        terminal.screen().includes("rejected: make it smaller"),
      );
    } finally {
      await terminal.close();
      await server.close();
    }
  }
  {
    freshHome();
    let brain!: ScriptedWriter;
    const server = await serverOf((repo) => (brain = new ScriptedWriter(repo)));
    const { project } = server;
    const terminal = await open(server, brain);
    try {
      brain.script = { "a.txt": "x\n" };
      await terminal.say("go");
      await terminal.until("the change slip", () =>
        terminal.screen().includes("needs you: Change #1"),
      );
      await terminal.say("y");
      await terminal.until("kept", () => terminal.screen().includes("change #1 approved"));
      assert.equal(lobbySlips(project).length, 0);
    } finally {
      await terminal.close();
      await server.close();
    }
  }
});

test("test_a_paste_a_history_tab_completion_the_keys_and_model_commands_and_export_work_as_the_composer_says", async () => {
  {
    const brain = new Dev();
    const terminal = await rig(brain);
    try {
      await terminal.keyboard.paste("first\nsecond\r\nthird");
      assert.equal(brain.requests.length, 0, "a paste is not sent");
      assert.match(terminal.screen(), /│ first\n│ second\n… third/);
      assert.equal(terminal.out.lines().at(-1), "… third");
      await terminal.keyboard.enter();
      await terminal.until("one turn", () => brain.requests.length === 1);
      assert.equal(brain.turns[0], "first\nsecond\nthird");
      await terminal.until("one message in the transcript", () =>
        /> first\n {2}second\n {2}third/.test(terminal.screen()),
      );
      await terminal.idle();

      await terminal.type("one \\");
      await terminal.keyboard.enter();
      assert.equal(terminal.out.lines().at(-1), "…");
      await terminal.say("two");
      await terminal.until("a second turn", () => brain.requests.length === 2);
      assert.equal(brain.turns[1], "one \ntwo");
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const terminal = await rig(brain);
    try {
      await terminal.say("alpha");
      await terminal.until(
        "idle 1",
        () => brain.requests.length === 1 && !terminal.project.lobby.running(terminal.chat()),
      );
      await terminal.say("beta");
      await terminal.until(
        "idle 2",
        () => brain.requests.length === 2 && !terminal.project.lobby.running(terminal.chat()),
      );
      await terminal.type("draft");
      await terminal.type("\x1b[A");
      assert.equal(terminal.out.lines().at(-1), "> beta");
      await terminal.type("\x1b[A");
      assert.equal(terminal.out.lines().at(-1), "> alpha");
      await terminal.type("\x1b[B\x1b[B");
      assert.equal(terminal.out.lines().at(-1), "> draft");
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const server = await serverOf(brain);
    const terminal = await open(server, brain);
    try {
      await terminal.type("/qu\t");
      await terminal.until("the command", () => terminal.out.lines().at(-1) === "> /quit");
      await terminal.type("\x7f".repeat(7));
      await terminal.type("/ch\t");
      await terminal.until("the command", () => terminal.out.lines().at(-1) === "> /chats");
      await terminal.type("\x7f".repeat(8));
      await terminal.type("/s\t");
      await terminal.until("the list", () =>
        /\/status\s+\/settings\s+\/secret/.test(terminal.screen()),
      );
      await terminal.type("\x7f\x7f");

      execFileSync("git", ["init", "-q"], { cwd: server.repo });
      mkdirSync(path.join(server.repo, "src"));
      writeFileSync(path.join(server.repo, "src", "needle.ts"), "x");
      await terminal.type("look at @needl\t");
      await terminal.until(
        "the path",
        () => terminal.out.lines().at(-1) === "> look at @src/needle.ts",
      );
    } finally {
      await terminal.close();
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const terminal = await rig(brain);
    try {
      await terminal.say("/keys");
      await terminal.until("the keys", () => terminal.screen().includes("Alt+Enter, Ctrl+Enter"));
      for (const key of [
        "Enter",
        "\\ then Enter",
        "Esc",
        "Ctrl+C",
        "Ctrl+D",
        "Tab",
        "Up, Down",
        "1-9, y, n",
        "/next",
      ]) {
        assert.ok(terminal.screen().includes(key), key);
      }
      await terminal.say("/model opus high");
      await terminal.until("said", () => terminal.screen().includes("model and effort: opus high"));
      await terminal.until("the status row", () =>
        terminal.screen().includes("repo · opus high · /keys"),
      );
      await terminal.say("/model fast low?");
      await terminal.until("refused", () =>
        terminal.screen().includes("effort is one of low, medium, high, xhigh, max, auto"),
      );
      await terminal.say("hi");
      await terminal.until("a turn", () => brain.requests.length === 1);
      assert.equal(brain.requests[0].effort, "high");
      assert.match(String(brain.requests[0].model), /opus/);
      await terminal.say("/model auto");
      await terminal.until("auto", () => terminal.screen().includes("model and effort: auto high"));
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const terminal = await rig(new Dev());
    try {
      await terminal.say("write to jane@corp.io");
      await terminal.idle();
      await terminal.say("/export html");
      await terminal.until("where it was saved", () =>
        terminal.screen().replaceAll("\n", "").includes("redacted: read it"),
      );
      const files = readdirSync(terminal.server.repo).filter((f) => f.startsWith("luxebots-"));
      assert.equal(files.length, 1);
      assert.match(files[0], /^luxebots-write-to-email-1-\d{4}-\d{2}-\d{2}\.html$/);
      const page = readFileSync(path.join(terminal.server.repo, files[0]), "utf-8");
      assert.ok(page.includes("write to [email-1]"));
      assert.ok(!page.includes("jane@corp.io"));
      await terminal.say("/export pdf");
      await terminal.until("the usage", () =>
        terminal.screen().includes("usage: /export [md|html] [--raw]"),
      );
    } finally {
      await terminal.finish();
    }
  }
});

test("test_the_chat_leaves_by_ctrl_c_quit_or_ctrl_d_and_never_loses_a_half_written_message", async () => {
  {
    const brain = new Dev();
    const server = await serverOf(brain);
    const terminal = await open(server, brain);
    try {
      await terminal.type("something");
      await terminal.type("\x03");
      assert.equal(terminal.out.lines().at(-1), ">");
      await terminal.type("\x03");
      await terminal.until("the hint", () => terminal.screen().includes("press Ctrl+C again"));
      await terminal.type("\x03");
      assert.equal(await terminal.done, 0);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const server = await serverOf(new Dev());
    const terminal = await open(server, new Dev());
    try {
      await terminal.say("/quit");
      assert.equal(await terminal.done, 0);
      assert.doesNotMatch(terminal.screen(), /> \/quit|\/quit\n/);
      assert.ok(terminal.out.raw.endsWith("\x1b[?2004l"));
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const server = await serverOf(brain);
    const terminal = await open(server, brain);
    try {
      await terminal.type("abc");
      await terminal.type("\x04");
      assert.equal(terminal.out.lines().at(-1), "> abc");
      await terminal.type("\x7f\x7f\x7f");
      await terminal.type("\x04");
      assert.equal(await terminal.done, 0);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const server = await serverOf(new Dev());
    const terminal = await open(server, new Dev());
    try {
      await terminal.keyboard.paste("one\ntwo\n");
      await terminal.type("\x04");
      await terminal.until("the word on it", () =>
        terminal.screen().includes("a message is half written"),
      );
      assert.match(terminal.screen(), /│ one\n│ two/);
      assert.equal(await Promise.race([terminal.done, sleep(100)]), undefined);
      await terminal.type("\x03");
      await terminal.type("\x04");
      assert.equal(await terminal.done, 0);
    } finally {
      await server.close();
    }
  }
});

test("test_the_chat_works_in_its_folder_and_chats_fork_continue_and_the_paused_queue_reopen_what_was_before", async () => {
  {
    const brain = new Dev();
    const server = await serverOf(brain);
    const elsewhere = path.join(temporaryFolder(), "elsewhere");
    mkdirSync(elsewhere);
    const folder = resolveReal(elsewhere);
    const terminal = await open(server, brain, {
      client: new Client(server.url, folder, { retryMs: 20 }),
    });
    try {
      assert.match(terminal.screen(), /elsewhere · sonnet medium · \/keys/);
      await terminal.say("hello");
      await terminal.until("a turn", () => terminal.screen().includes("Hello world"));
      const there = server.projects.projectOf("", folder);
      assert.deepEqual(
        there.log.chats([]).map((c) => c.source),
        ["tui"],
      );
      assert.deepEqual(server.project.log.chats([]), []);
      assert.equal(server.projects.shownTo(""), server.project);
    } finally {
      await terminal.close();
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.acts.set("first chat", async (_request, say) => {
      say("an answer in the first chat\n");
      return "ok";
    });
    const server = await serverOf(brain);
    const first = await open(server, brain);
    await first.say("first chat");
    await first.until("answered", () => first.screen().includes("an answer in the first chat"));
    const firstId = first.chat();
    await first.until("idle", () => !server.project.lobby.running(firstId));
    await first.close();

    const terminal = await open(server, brain);
    try {
      await terminal.say("/chats");
      await terminal.until("the list", () => terminal.screen().includes("first chat"));
      assert.match(terminal.screen(), / 1 {2}first chat {2}· just now/);
      await terminal.say("/chats 1");
      await terminal.until("its last lines", () =>
        terminal.screen().includes(`${firstId}: the last lines`),
      );
      assert.match(terminal.screen(), /> first chat/);
      assert.match(terminal.screen(), /an answer in the first chat/);
      await terminal.type("\x1b[A");
      assert.equal(terminal.out.lines().at(-1), "> first chat");
      await terminal.type("\x03");
      await terminal.say("/chats 9");
      await terminal.until("refused", () => terminal.screen().includes("no chat 9"));
      await terminal.say("again");
      await terminal.until("in that chat", () =>
        server.project.log.load(firstId).some((m) => m.type === "human" && m.text === "again"),
      );
    } finally {
      await terminal.close();
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const terminal = await rig(brain);
    try {
      await terminal.say("first question");
      await terminal.idle();
      await terminal.say("second question");
      await terminal.idle();
      await terminal.say("/fork 9");
      await terminal.until("refused", () =>
        terminal.screen().includes("there is no message 9 back in this chat"),
      );
      await terminal.say("/fork 2");
      await terminal.until("the fork opened", () =>
        terminal.screen().includes("fork: first question"),
      );
      await terminal.until(
        "the message in the line",
        () => terminal.out.lines().at(-1) === "> first question",
      );
      const forks = terminal.project.log
        .chats([])
        .filter((c) => c.title === "fork: first question");
      assert.equal(forks.length, 1);
      assert.equal(forks[0]?.source, "tui");
    } finally {
      await terminal.finish();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.acts.set("remember this", async (_request, say) => {
      say("noted for later\n");
      return "ok";
    });
    const server = await serverOf(brain);
    const first = await open(server, brain);
    await first.say("remember this");
    await first.until("answered", () => first.screen().includes("noted for later"));
    const id = first.chat();
    await first.until("idle", () => !server.project.lobby.running(id));
    await first.close();

    const next = await open(server, brain, { resume: true });
    try {
      assert.match(next.screen(), new RegExp(`${id}: the last lines`));
      assert.match(next.screen(), /> remember this/);
      assert.match(next.screen(), /noted for later/);
      await next.type("\x1b[A");
      assert.equal(next.out.lines().at(-1), "> remember this");
      await next.type("\x03");
      await next.say("and more");
      await next.until("in the same chat", () =>
        server.project.log.load(id).some((m) => m.type === "human" && m.text === "and more"),
      );
      assert.equal(server.project.log.chats([]).filter((c) => c.source === "tui").length, 1);
    } finally {
      await next.close();
      await server.close();
    }

    const empty = await serverOf(new Dev());
    const cmd = await open(empty, new Dev());
    await cmd.say("/help");
    await cmd.until("the commands", () => cmd.screen().includes("commands: /login"));
    await cmd.close();
    const terminal = await open(empty, new Dev(), { resume: true });
    try {
      assert.match(terminal.screen(), /no earlier terminal chat in this folder: a new one/);
    } finally {
      await terminal.close();
      await empty.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("boom", async (_request, say) => {
      say("working\n");
      began.set();
      await release.promise;
      throw new BrainError("it broke");
    });
    const server = await serverOf(brain);
    const terminal = await open(server, brain);
    const id = await (async () => {
      await terminal.say("boom");
      await began.wait();
      await terminal.type("later");
      await terminal.keyboard.altEnter();
      await terminal.until("queued", () => terminal.screen().includes("1 queued"));
      release.resolve();
      await terminal.until("paused when idle", () => /1 queued, paused/.test(terminal.screen()));
      assert.deepEqual(brain.turns, ["boom"]);
      const id = terminal.chat();
      await terminal.close();
      return id;
    })();
    const next = await open(server, brain, { resume: true });
    try {
      await next.until("the queue", () => /1 queued, paused/.test(next.screen()));
      await next.say("/next");
      await next.until("the card goes", () => brain.turns.length === 2);
      assert.deepEqual(brain.turns, ["boom", "later"]);
      await next.until("its echo and the queue empty", () => {
        return next.screen().includes("> later") && !/queued, paused/.test(next.screen());
      });
      await next.idle();
      assert.equal(next.chat(), id);
    } finally {
      await next.close();
      await server.close();
    }
  }
});

test("test_a_dropped_stream_comes_back_with_the_slip_the_turn_end_and_the_feature_gate_it_missed_and_says_so_once", async () => {
  {
    const brain = new Dev();
    const allowCall = Promise.withResolvers<void>();
    brain.asking("run it", allowCall.promise);
    const { server, drop, heal } = await flaky(brain);
    const terminal = await open(server, brain);
    try {
      await terminal.say("run it");
      await terminal.until(
        "the turn runs",
        () => terminal.screen().includes("working 0s") || terminal.screen().includes("Esc stops"),
      );
      drop();
      allowCall.resolve();
      await terminal.until(
        "the slip is waiting in the server",
        () => lobbySlips(server.project).length === 1,
      );
      await sleep(100);
      assert.doesNotMatch(terminal.screen(), /needs you/);
      heal();
      await terminal.until("it comes back and reads the waiting slip", () =>
        terminal.screen().includes("needs you: Allow Bash?"),
      );
      assert.match(terminal.screen(), /reconnected/);
      await terminal.say("1");
      await terminal.until("it ran", () => terminal.screen().includes("ran npm test"));
    } finally {
      await terminal.close();
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_request, say) => {
      say("working\n");
      began.set();
      await release.promise;
      return "ok";
    });
    const { server, drop, heal } = await flaky(brain);
    const terminal = await open(server, brain);
    try {
      await terminal.say("work");
      await began.wait();
      await terminal.until("running", () => terminal.screen().includes("Esc stops"));
      drop();
      release.resolve();
      await terminal.until("the turn ended", () => !server.project.lobby.running(terminal.chat()));
      await sleep(100);
      assert.match(terminal.screen(), /Esc stops/);
      heal();
      await terminal.until("idle again", () => !terminal.screen().includes("Esc stops"));
    } finally {
      await terminal.close();
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.asking("run it");
    const { server, drop, heal, fail } = await flaky(brain);
    const terminal = await open(server, brain);
    try {
      await terminal.say("run it");
      await terminal.until("the slip", () => terminal.screen().includes("needs you: Allow Bash?"));
      drop();
      await terminal.until("it says so", () =>
        terminal.screen().includes("connection lost, retrying"),
      );
      await sleep(200);
      assert.equal(terminal.screen().split("connection lost, retrying").length, 2);
      assert.doesNotMatch(terminal.screen(), /reconnected/);
      const [slip] = lobbySlips(server.project);
      await new Client(server.url, server.repo, { retryMs: 20 }).answer(slip.channel, slip.key, {
        approved: true,
      });
      heal();
      await terminal.until("it says it is back", () => terminal.screen().includes("reconnected"));
      assert.ok(
        terminal.screen().indexOf("connection lost") < terminal.screen().indexOf("reconnected"),
      );
      await terminal.until(
        "the slip that was answered meanwhile is gone",
        () => !/needs you/.test(terminal.out.lines().join("\n").split("reconnected").at(-1) ?? ""),
      );
      await terminal.until("the turn ended", () => !server.project.lobby.running(terminal.chat()));
      await terminal.idle();
      assert.ok(!terminal.screen().includes("ran npm test"));
      fail("/api/slips", 500);
      drop();
      await terminal.until(
        "lost again",
        () => terminal.screen().split("connection lost, retrying").length === 3,
      );
      heal();
      await terminal.until("the failed read is said", () =>
        terminal.screen().includes("error: refused with 500"),
      );
    } finally {
      await terminal.close();
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Both();
    const { server, drop, heal } = await flaky(brain);
    const terminal = await open(server, brain);
    try {
      await terminal.say("hello");
      await terminal.until("answered", () => terminal.screen().includes("Hello world"));
      await terminal.idle();
      drop();
      await server.project.orch.startFeature("build it", { chat: terminal.chat() });
      await server.project.orch.waitIdle();
      heal();
      await terminal.until("the gate slip", () => terminal.screen().includes("needs you"));
    } finally {
      await terminal.close();
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Both();
    const server = await serverOf(brain);
    const first = await open(server, brain);
    await first.say("hello");
    await first.until("answered", () => first.screen().includes("Hello world"));
    await first.idle();
    const id = first.chat();
    assert.ok(id);
    await first.close();
    await server.project.orch.startFeature("build it", { chat: id });
    await server.project.orch.waitIdle();
    const next = await open(server, brain, { resume: true });
    try {
      await next.until("the gate slip of its feature", () => next.screen().includes("needs you"));
    } finally {
      await next.close();
      await server.close();
    }
  }
});

test("test_the_header_names_the_folder_and_the_client_streams_slips_and_fails_with_the_servers_reason", async () => {
  {
    const dir = temporaryFolder();
    const { app, project, projects, repo } = personalApp(dir, new Dev());
    const [folderA, folderB] = [path.join(dir, "a"), path.join(dir, "b")];
    mkdirSync(folderA);
    mkdirSync(folderB);
    const server = await startServer(app);
    try {
      assert.equal((await statusOf(server.url)).project, resolveReal(repo));
      assert.equal((await statusOf(server.url, folderA)).project, resolveReal(folderA));
      assert.equal((await statusOf(server.url, folderB)).project, resolveReal(folderB));
      assert.equal(projects.shownTo(""), project);
      assert.equal((await statusOf(server.url)).project, resolveReal(repo));

      const say = (folder: string, text: string): Promise<Response> =>
        fetch(`${server.url}/api/lobby`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-luxebots-repo": encodeURIComponent(folder),
          },
          body: JSON.stringify({ text, chat: "tui:0123abcd" }),
        });
      assert.equal((await say(folderA, "in a")).status, 200);
      await projects.projectOf("", resolveReal(folderA)).orch.waitIdle();
      const chatsOf = async (folder: string): Promise<{ id: string; source: string }[]> =>
        (await (
          await fetch(`${server.url}/api/chats`, {
            headers: { "x-luxebots-repo": encodeURIComponent(folder) },
          })
        ).json()) as { id: string; source: string }[];
      assert.deepEqual(
        (await chatsOf(folderA)).map((c) => [c.id, c.source]),
        [["tui:0123abcd", "tui"]],
      );
      assert.deepEqual(await chatsOf(folderB), []);
      assert.deepEqual(project.log.chats([]), []);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const dir = temporaryFolder();
    const { app } = personalApp(dir, new Dev());
    const server = await startServer(app);
    try {
      const refused = async (folder: string): Promise<readonly [number, string]> => {
        const res = await fetch(`${server.url}/api/status`, {
          headers: { "x-luxebots-repo": encodeURIComponent(folder) },
        });
        return [res.status, ((await res.json()) as { error: string }).error] as const;
      };
      const missing = path.join(dir, "missing");
      assert.deepEqual(await refused(missing), [400, `not a directory: ${missing}`]);
      assert.deepEqual(await refused("src"), [400, "not a full path: src"]);
      const odd = path.join(dir, "thư mục 100%");
      mkdirSync(odd);
      const client = new Client(server.url, odd);
      assert.equal((await client.status()).project, resolveReal(odd));
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const dir = temporaryFolder();
    const users = new Users(path.join(dir, "users.json"));
    const key = users.add("alice");
    const { app, projects } = companyApp(users);
    const server = await startServer(app);
    try {
      const folder = path.join(dir, "folder");
      mkdirSync(folder);
      const res = await fetch(`${server.url}/api/status`, {
        headers: { authorization: `Bearer ${key}`, "x-luxebots-repo": encodeURIComponent(folder) },
      });
      const body = (await res.json()) as StatusBody;
      assert.equal(res.status, 200);
      assert.equal(body.project, "");
      assert.ok(
        !projects.all().some((p) => p.workspace === resolveReal(folder) || p.workspace === folder),
      );
      const missing = await fetch(`${server.url}/api/status`, {
        headers: {
          authorization: `Bearer ${key}`,
          "x-luxebots-repo": encodeURIComponent(path.join(dir, "missing")),
        },
      });
      assert.equal(missing.status, 200);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.asking("run it");
    const server = await serverOf(brain, "exec");
    const client = new Client(server.url, server.repo, { retryMs: 20 });
    const heard: SlipMessage[] = [];
    const stream = client.stream({
      onMessage: (message: ChannelMessage): void => {
        if (message.type === "ask") heard.push(message);
      },
      onUp: (): void => {},
    });
    try {
      await stream.ready;
      await client.say("tui:aaaabbbb", "run it", { id: "x1", kind: "steer" });
      for (let i = 0; i < 1500 && heard.length === 0; i++) await sleep(10);
      assert.equal(heard.length, 1);
      assert.equal(heard[0].kind, "tool");
      assert.equal(heard[0].channel, "tui:aaaabbbb");
      assert.deepEqual(
        (await client.slips()).map((a) => a.key),
        [heard[0].key],
      );
      const done = await client.answer("tui:aaaabbbb", heard[0].key, { approved: true });
      assert.ok(done.note);
    } finally {
      stream.close();
      await server.close();
    }
  }
  {
    freshHome();
    const { server, fail } = await flaky(new Dev());
    fail("/api/chats", 500);
    const out = new VirtualTerminal(60, 12);
    const keyboard = new Keyboard();
    try {
      const code = await runChat({
        client: new Client(server.url, server.repo, { retryMs: 20 }),
        input: keyboard,
        output: out,
        env: { TERM: "xterm" },
        resume: true,
      });
      assert.equal(code, 1);
      assert.ok(out.raw.lastIndexOf("\x1b[?2004l") > out.raw.indexOf("\x1b[?2004h"));
      assert.match(out.lines().join("\n"), /error: refused with 500/);
      assert.ok(keyboard.isPaused(), "the input is let go");
      assert.equal(keyboard.listenerCount("keypress"), 0);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { server, fail } = await flaky(new Dev());
    fail("/api/stream", 403);
    try {
      const result = await printVia(server, "hello");
      assert.equal(result.code, 1);
      assert.match(result.stderr, /error: refused with 403/);
      const out = new VirtualTerminal(60, 12);
      const code = await runChat({
        client: new Client(server.url, server.repo, { retryMs: 20 }),
        input: new Keyboard(),
        output: out,
        env: { TERM: "xterm" },
        resume: false,
      });
      assert.equal(code, 1);
      assert.match(out.lines().join("\n"), /error: refused with 403/);
    } finally {
      await server.close();
    }
  }
});

test("test_print_mode_prints_the_turn_without_colour_or_echo_and_exits_0_or_1_with_its_slip_or_reason", async () => {
  {
    const brain = new Dev();
    brain.acts.set("say hi", async (_request, say) => {
      say("**Hi** there\n- one\n- two\n");
      return "ok";
    });
    const result = await printed(brain, "say hi");
    try {
      assert.equal(result.code, 0);
      assert.equal(result.stdout.trim(), "Hi there\n• one\n• two");
      assert.ok(!result.stdout.includes("\x1b") && !result.stdout.includes("> say hi"));
      assert.equal(result.stderr, "");
      assert.deepEqual(brain.turns, ["say hi"]);
    } finally {
      await result.server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.acts.set("break", async () => {
      throw new BrainError("provider down");
    });
    const result = await printed(brain, "break");
    try {
      assert.equal(result.code, 1);
      assert.match(result.stdout + result.stderr, /provider down/);
    } finally {
      await result.server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const began = brain.hang("wait");
    const server = await serverOf(brain);
    try {
      const out = new PassThrough();
      const code = runChat({
        client: new Client(server.url, server.repo, { retryMs: 20 }),
        input: new PassThrough(),
        output: out,
        env: {},
        resume: false,
        print: "wait",
      });
      await began.wait();
      const chat = server.project.log.chats([])[0].id;
      server.project.lobby.stop(chat);
      assert.equal(await code, 1);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    brain.asking("run it");
    const result = await printed(brain, "run it", "exec");
    try {
      assert.equal(result.code, 1);
      assert.match(result.stdout, /╭─ Allow Bash\?/);
      assert.match(result.stdout, /npm test/);
      assert.match(result.stderr, /a tool call waits for a human/);
      assert.equal(lobbySlips(result.server.project).length, 0);
      assert.equal(
        result.server.project.lobby.running(result.server.project.log.chats([])[0].id),
        false,
      );
    } finally {
      await result.server.close();
    }
  }
  {
    freshHome();
    const dir = temporaryFolder();
    const repo = path.join(dir, "repo");
    mkdirSync(repo, { recursive: true });
    const brain = new ScriptedWriter(repo);
    brain.script = { "a.txt": "x\n" };
    const { app, project } = personalApp(dir, brain, { repo });
    const server = await startServer(app);
    try {
      const out = new PassThrough();
      let stdout = "";
      out.on("data", (d) => (stdout += d));
      const code = await runChat({
        client: new Client(server.url, resolveReal(repo), { retryMs: 20 }),
        input: new PassThrough(),
        output: out,
        errorOutput: new PassThrough(),
        env: {},
        resume: false,
        print: "go",
      });
      assert.equal(code, 1);
      assert.match(stdout, /Change #1: 1 file/);
      assert.equal(lobbySlips(project).length, 1);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const result = await printed(brain, "/help");
    try {
      assert.equal(result.code, 0);
      assert.match(result.stdout, /^commands: /);
      assert.equal(brain.requests.length, 0);
    } finally {
      await result.server.close();
    }
  }
});

test("test_print_mode_without_a_login_or_a_terminal_exits_1_and_never_prints_a_control_character_of_the_servers_texts", async () => {
  {
    const auth = new FakeAuth();
    auth.ok = false;
    const dir = temporaryFolder();
    const { app, project } = personalApp(dir, new Dev(), { auth });
    const server = await startServer(app);
    try {
      const err = new PassThrough();
      let stderr = "";
      err.on("data", (d) => (stderr += d));
      const code = await runChat({
        client: new Client(server.url, resolveReal(project.repo), { retryMs: 20 }),
        input: new PassThrough(),
        output: new PassThrough(),
        errorOutput: err,
        env: {},
        resume: false,
        print: "hello",
      });
      assert.equal(code, 1);
      assert.match(stderr, /error: not logged in: type \/login/);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const server = await serverOf(new Dev());
    try {
      const err = new PassThrough();
      let stderr = "";
      err.on("data", (d) => (stderr += d));
      const code = await runChat({
        client: new Client(server.url, server.repo, { retryMs: 20 }),
        input: new PassThrough(),
        output: new PassThrough(),
        errorOutput: err,
        env: {},
        resume: false,
      });
      assert.equal(code, 1);
      assert.match(stderr, /needs a terminal/);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Evil();
    brain.hold.resolve();
    const result = await printed(brain, "evil");
    try {
      assert.equal(result.code, 0);
      assert.match(result.stdout, /prose .* here/);
      assert.match(result.stdout, /\[-\] Bash ls -la - .*boom: it failed/);
      assertNoHostileBytes(result.stdout);
      assert.ok(!result.stdout.includes("\x1b"));
    } finally {
      await result.server.close();
    }
  }
});

test("test_print_mode_that_loses_the_stream_reconnects_fails_with_a_reason_or_still_reports_the_gate_that_waits", async () => {
  {
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_request, say) => {
      say("working\n");
      began.set();
      await release.promise;
      say("finished\n");
      return "ok";
    });
    const { server, drop, heal } = await flaky(brain);
    try {
      const run = printVia(server, "work");
      await began.wait();
      const subscribers = (): unknown[] => [
        ...(Reflect.get(server.project.channels, "subscribers") as Set<unknown>),
      ];
      const old = subscribers();
      drop();
      heal();
      await until(() => {
        const now = subscribers();
        return now.length > 0 && !now.some((q) => old.includes(q));
      });
      release.resolve();
      const result = await run;
      assert.equal(result.code, 0);
      assert.match(result.stdout, /finished/);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_request, say) => {
      say("working\n");
      began.set();
      await release.promise;
      return "ok";
    });
    const { server, drop, heal } = await flaky(brain);
    try {
      const run = printVia(server, "work");
      await began.wait();
      drop();
      release.resolve();
      await until(() => !server.project.lobby.running(server.project.log.chats([])[0].id));
      heal();
      const result = await run;
      assert.equal(result.code, 1);
      assert.match(result.stderr, /the turn ended meanwhile: its end was not seen/);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Both();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_request, say) => {
      say("working\n");
      began.set();
      await release.promise;
      return "ok";
    });
    const { server, drop, heal } = await flaky(brain);
    try {
      const run = printVia(server, "work");
      await began.wait();
      const subscribers = (): unknown[] => [
        ...(Reflect.get(server.project.channels, "subscribers") as Set<unknown>),
      ];
      const old = subscribers();
      drop();
      const fid = await server.project.orch.startFeature("build it", {
        chat: server.project.log.chats([])[0].id,
      });
      await until(() => server.project.orch.feature(fid).state === State.SPEC_GATE);
      heal();
      await until(() => {
        const now = subscribers();
        return now.length > 0 && !now.some((q) => old.includes(q));
      });
      release.resolve();
      const result = await run;
      assert.equal(result.code, 1);
      assert.match(result.stderr, /a slip waits for a human/);
    } finally {
      await server.close();
    }
  }
});

test("test_colour_is_gold_for_the_human_only_and_no_control_character_of_the_servers_texts_reaches_the_terminal", async () => {
  {
    const brain = new Dev();
    brain.asking("run it");
    const server = await serverOf(brain, "exec");
    const plain = await open(server, brain, { env: { NO_COLOR: "1" } });
    try {
      await plain.say("run it");
      await plain.until("the slip", () => plain.screen().includes("needs you"));
      await plain.say("1");
      await plain.until("it ran", () => plain.screen().includes("ran npm test"));
      assert.deepEqual(sgrCodes(plain.out.raw), []);
      assert.ok(escapes(plain.out.raw).some((e) => /^\d*[AGJ]/.test(e)));
    } finally {
      await plain.close();
    }
    const coloured = await open(server, brain);
    try {
      await coloured.say("hello");
      await coloured.until("answered", () => coloured.screen().includes("Hello world"));
      assert.ok(coloured.out.raw.includes("\x1b[38;5;178m> \x1b[0m"));
    } finally {
      await coloured.close();
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Evil();
    const terminal = await rig(brain, { approval: "exec", columns: 200 });
    try {
      await terminal.say("evil");
      await terminal.until("the status line", () =>
        terminal.screen().includes("Bash ]52;c;QUJDls -la"),
      );
      await terminal.until("the prose", () => terminal.screen().includes("here"));
      brain.hold.resolve();
      await terminal.until("the failed call", () => terminal.screen().includes("boom: it failed"));
      await terminal.idle();
      assert.match(terminal.screen(), /\[-\] Bash ls -la - failed/);
      assert.ok(sgrCodes(terminal.out.raw).includes("31"));
      assertNoHostileBytes(terminal.out.raw);

      brain.acts.set("ask", async (request, say, signal) => {
        await request.access.canUseTool?.(
          "Bash",
          { command: `echo ${HOSTILE}hi` },
          signal as AbortSignal,
        );
        say("done\n");
        return "ok";
      });
      await terminal.say("ask");
      await terminal.until("the slip", () => terminal.screen().includes("╰─"));
      assert.match(terminal.screen(), /echo \]52;c;QUJD.*hi/);
      assertNoHostileBytes(terminal.out.raw);
      await terminal.keyboard.esc();
      await terminal.idle();
    } finally {
      brain.hold.resolve();
      await terminal.finish();
    }
  }
  {
    freshHome();
    const stripped = "]52;c;QUJD[29A[J]8;;https://evil.example" + "click]8;;52;c;QUJD";
    assert.deepEqual(
      parseServer(JSON.stringify({ a: [`x\n\ty${HOSTILE}z`, 3], b: { c: "\u0000q\r\u007f" } })),
      { a: [`x\n\ty${stripped}z`, 3], b: { c: "q" } },
    );
  }
});

test("test_the_screen_keeps_the_typed_line_the_draft_and_the_status_in_rows_as_counted_through_prints_resizes_and_close", async () => {
  {
    const { out, keyboard, screen } = screenOf(20);
    try {
      await keyboard.type("abcdefghijklmnopqrstuvwxyz0123");
      assert.deepEqual(out.lines(), ["status", "> abcdefghijklmnopqr", "stuvwxyz0123"]);
      screen.print("one\ntwo");
      screen.print("three");
      assert.deepEqual(out.lines(), [
        "one",
        "two",
        "three",
        "status",
        "> abcdefghijklmnopqr",
        "stuvwxyz0123",
      ]);
      assert.deepEqual(out.cursor, { row: 5, col: 12 });
      await keyboard.type("!");
      assert.equal(out.lines().at(-1), "stuvwxyz0123!");

      await keyboard.type("\x1b[H");
      assert.deepEqual(out.cursor, { row: 4, col: 2 });
      screen.print("four");
      assert.deepEqual(out.lines(), [
        "one",
        "two",
        "three",
        "four",
        "status",
        "> abcdefghijklmnopqr",
        "stuvwxyz0123!",
      ]);
      assert.deepEqual(out.cursor, { row: 5, col: 2 });
      await keyboard.type("X");
      assert.equal(out.lines().at(-2), "> Xabcdefghijklmnopq");
      assert.equal(out.lines().at(-1), "rstuvwxyz0123!");
    } finally {
      screen.close();
    }
  }
  {
    freshHome();
    const { out, keyboard, screen } = screenOf(20);
    try {
      screen.status("a status row that is far longer than the width of the terminal");
      await keyboard.type("abcdefghijklmnopqr");
      screen.print("above");
      const lines = out.lines();
      assert.equal(lines.length, 3);
      assert.equal(lines[0], "above");
      assert.ok(lines[1].endsWith("…") && lines[1].length === 19, lines[1]);
      assert.equal(lines[2], "> abcdefghijklmnopqr");
      await keyboard.type("\x7f");
      screen.print("more");
      assert.equal(out.lines().at(-3), "more");
      assert.equal(out.lines().at(-1), "> abcdefghijklmnopq");
      assert.equal(out.lines().length, 4);
    } finally {
      screen.close();
    }
  }
  {
    freshHome();
    const { out, keyboard, screen } = screenOf(20);
    screen.print("kept");
    await keyboard.type("typed");
    screen.close();
    assert.deepEqual(out.lines(), ["kept"]);
  }
  {
    freshHome();
    const { out, screen } = screenOf(30);
    try {
      screen.setDraft(["l1", "l2"]);
      assert.deepEqual(out.lines(), ["status", "│ l1", "│ l2", ">"]);
      screen.print("text");
      assert.deepEqual(out.lines(), ["text", "status", "│ l1", "│ l2", ">"]);
      screen.setDraft(["a", "b", "c", "d", "e", "f", "g", "h"]);
      const shown = out.lines().slice(1);
      assert.deepEqual(shown, [
        "status",
        "… 3 earlier lines",
        "│ d",
        "│ e",
        "│ f",
        "│ g",
        "│ h",
        ">",
      ]);
      screen.setDraft([]);
      assert.deepEqual(out.lines(), ["text", "status", ">"]);
    } finally {
      screen.close();
    }
  }
  {
    freshHome();
    const { out, screen } = screenOf(20);
    try {
      screen.status("日本語日本語日本語日本語日本語");
      screen.print("above");
      const lines = out.lines();
      assert.equal(lines[0], "above");
      assert.ok(textWidth(lines[1]) <= 19, `${lines[1]} is ${textWidth(lines[1])} cells`);
      assert.ok(lines[1].endsWith("…"));
    } finally {
      screen.close();
    }
  }
  {
    freshHome();
    const exits = process.listenerCount("exit");
    const { out, screen } = screenOf(30);
    screen.status("x".repeat(40));
    assert.equal(out.lines()[0].length, 29);
    out.columns = 20;
    out.emit("resize");
    assert.equal(out.lines()[0].length, 19);
    assert.equal(out.lines().length, 2);
    assert.equal(process.listenerCount("exit"), exits + 1);
    screen.close();
    assert.equal(out.listenerCount("resize"), 0);
    assert.equal(process.listenerCount("exit"), exits);
  }
});
