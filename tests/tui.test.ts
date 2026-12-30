/** The terminal chat on a real test server: the real `TuiChat` and `Screen` on fake terminal streams, the server's `FakeBrain` scripted. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { IT } from "../src/agents/roster.ts";
import { type Brain, BrainError, FakeBrain } from "../src/brains/brain.ts";
import {
  type BrainRequest,
  newBrainResult,
  newTraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import { Users } from "../src/core/users.ts";
import type { SlipMessage, StatusBody } from "../src/core/wire.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Project } from "../src/server/project.ts";
import type { Projects } from "../src/server/projects.ts";
import { lobbySlips } from "../src/server/slips.ts";
import { Client, parseServer } from "../src/server/tui/client.ts";
import { Screen } from "../src/server/tui/screen.ts";
import { width } from "../src/server/tui/style.ts";
import { runChat } from "../src/server/tui/terminal_chat.ts";
import { Latch, untilAborted } from "../src/std/aio.ts";
import { resolveReal } from "../src/std/compat.ts";
import { companyApp, FakeAuth, personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { escapes, Keyboard, sgrCodes, VirtualTerminal } from "./support/tui_term.ts";
import { ScriptedWriter } from "./support/writer.ts";

// readline draws a terminal only when TERM says there is one; this shell may say `dumb`
process.env.TERM = "xterm";

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

type Say = (text: string) => void;
type Act = (request: BrainRequest, say: Say, signal?: AbortSignal) => Promise<string>;

/** The chat's developer as a script: the turn of each instruction is an `Act`, and a turn with none says hello. */
class Dev extends FakeBrain {
  readonly acts = new Map<string, Act>();
  /** the steers the developer read */
  readonly heard: string[] = [];
  /** the instruction of each developer turn */
  get turns(): string[] {
    return this.requests.map((r) => r.instruction);
  }

  override async run(request: BrainRequest, trace?: TraceListener, signal?: AbortSignal) {
    if (!request.claudeCode)
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    this.requests.push(request);
    let streamed = "";
    const say: Say = (text) => {
      if (streamed === "")
        trace?.(newTraceEvent({ kind: "delta", text: "", input: { start: true } }));
      streamed += text;
      trace?.(newTraceEvent({ kind: "delta", text }));
    };
    const act: Act =
      this.acts.get(request.instruction) ??
      (async (_r, s) => {
        s("Hello world\n");
        return "ok";
      });
    const said = await act(request, say, signal);
    // a provider says its words once more as one block, which is what the log keeps
    if (streamed !== "") trace?.(newTraceEvent({ kind: "text", text: streamed }));
    return newBrainResult({ sessionId: "s-dev", text: said });
  }

  /** A turn that reads one steer, says it back, and ends. */
  listen(instruction: string, began = new Latch()): Latch {
    this.acts.set(instruction, async (r, say, signal) => {
      say("working\n");
      began.set();
      const steer = await r.steers?.(signal);
      if (steer) {
        this.heard.push(steer.text);
        r.onDelivered?.(steer.id);
        say(`heard ${steer.text}\n`);
      }
      return "ok";
    });
    return began;
  }

  /** A turn that waits for a stop. */
  hang(instruction: string, began = new Latch()): Latch {
    this.acts.set(instruction, async (_r, say, signal) => {
      say("working\n");
      began.set();
      return untilAborted(new Promise<string>(() => {}), signal);
    });
    return began;
  }

  /** A turn that asks to run `npm test` and says what became of it. */
  asking(instruction: string, before?: Promise<void>): void {
    this.acts.set(instruction, async (r, say, signal) => {
      await before;
      const denied = await r.canUseTool?.("Bash", { command: "npm test" }, signal as AbortSignal);
      const text = denied === null ? "ran npm test" : `denied: ${denied}`;
      say(`${text}\n`);
      return text;
    });
  }
}

interface Rig {
  out: VirtualTerminal;
  kb: Keyboard;
  project: Project;
  brain: Brain;
  /** the screen as text: the scrollback, the status row, the input row */
  screen(): string;
  /** the chat's id */
  chat(): string;
  /** wait until `cond`; a screen that never gets there is the failure message */
  until(what: string, cond: () => boolean | Promise<boolean>, ms?: number): Promise<void>;
  /** wait until the turn that was started is over: nothing runs and the status row says so */
  idle(): Promise<void>;
  type(text: string): Promise<void>;
  /** type `text` and Enter */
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
  const dir = tmpDir();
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

/** A terminal chat on `server`: the welcome line is on the screen when this returns. */
async function open(
  server: Server,
  brain: Brain,
  o: { columns?: number; resume?: boolean; env?: Record<string, string>; client?: Client } = {},
): Promise<Rig> {
  const out = new VirtualTerminal(o.columns ?? 60, 30);
  const kb = new Keyboard();
  const client = o.client ?? new Client(server.url, server.repo, 20);
  const done = runChat({
    client,
    input: kb,
    output: out,
    env: { TERM: "xterm", ...o.env },
    resume: o.resume ?? false,
  });
  const screen = () => out.lines().join("\n");
  const rig: Rig = {
    out,
    kb,
    project: server.project,
    brain,
    screen,
    chat: () => server.project.log.chats([]).find((c) => c.source === "tui")?.id ?? "",
    async until(what, cond, ms = 20_000) {
      const end = Date.now() + ms;
      while (!(await cond())) {
        if (Date.now() > end) assert.fail(`${what}: not on the screen\n${screen()}`);
        await sleep(10);
      }
    },
    async idle() {
      await rig.until(
        "the turn is over",
        () => !server.project.lobby.running(rig.chat()) && !screen().includes("Esc stops"),
      );
    },
    type: (text) => kb.type(text),
    async say(text) {
      await kb.type(text);
      await kb.enter();
    },
    done,
    async close() {
      // Esc and Ctrl+U first: a test may leave a reason prompt or text in the input
      await kb.esc();
      await kb.type("\x15/quit\r");
      // a test that failed must not leave the chat open: it would hold the test run
      if ((await Promise.race([done, sleep(10_000)])) === undefined) {
        kb.end();
        await done;
      }
    },
  };
  await rig.until("the welcome", () => screen().includes("/quit leaves"));
  return rig;
}

/** A server and a chat on it, both to be closed. */
async function rig(brain: Brain, o: { approval?: "exec" | "always-ask"; columns?: number } = {}) {
  const server = await serverOf(brain, o.approval);
  const t = await open(server, brain, o);
  return {
    ...t,
    server,
    async finish() {
      await t.close();
      await server.close();
    },
  };
}

/** The app behind a server of its own that can refuse the stream and drop every connection, as a network would. */
async function flaky(brain: Brain) {
  const dir = tmpDir();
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
      close: async () => {
        await app.stop();
        http.closeAllConnections();
        http.close();
      },
    },
    /** the server answers `status` (with an error body) to every call that starts with `url` */
    fail(url: string, status: number) {
      gate.failing.set(url, status);
    },
    drop() {
      gate.refuse = true;
      http.closeAllConnections();
    },
    heal() {
      gate.refuse = false;
    },
  };
}

/** `luxebots chat -p text` on a server: what it wrote, the error stream, and the exit code. */
async function printed(brain: Brain, text: string, approval?: "exec") {
  const server = await serverOf(brain, approval);
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d));
  err.on("data", (d) => (stderr += d));
  const code = await runChat({
    client: new Client(server.url, server.repo, 20),
    input: new PassThrough(),
    output: out,
    err,
    env: { TERM: "xterm" },
    resume: false,
    print: text,
  });
  return { code, stdout, stderr, server };
}

function screenOf(columns: number, color = false) {
  const out = new VirtualTerminal(columns, 12);
  const kb = new Keyboard();
  const screen = new Screen(kb, out, { live: true, color });
  screen.status("status");
  return { out, kb, screen };
}

const statusOf = async (url: string, repo?: string): Promise<StatusBody> => {
  const res = await fetch(`${url}/api/status`, {
    headers: repo === undefined ? {} : { "x-luxebots-repo": encodeURIComponent(repo) },
  });
  return (await res.json()) as StatusBody;
};

/** `runChat` in print mode against `url`: what it wrote, what it said on the error stream, its code. */
async function printVia(server: Server, text: string) {
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d));
  err.on("data", (d) => (stderr += d));
  const code = await runChat({
    client: new Client(server.url, server.repo, 20),
    input: new PassThrough(),
    output: out,
    err,
    env: {},
    resume: false,
    print: text,
  });
  return { code, stdout, stderr };
}

/** Wait for `cond` (the server's side of a test). */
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

/** The chat's developer, and a business analyst whose spec puts a feature at its first gate. */
class Both extends Dev {
  override async run(request: BrainRequest, trace?: TraceListener, signal?: AbortSignal) {
    if (request.claudeCode && request.outputSchema !== null) {
      return newBrainResult({ sessionId: "s-ba", text: "", structured: SPEC });
    }
    return super.run(request, trace, signal);
  }
}

const OSC52 = "\x1b]52;c;QUJD\x07"; // writes the clipboard
const WIPE = "\x1b[29A\x1b[J"; // up 29 lines, erase below
const OSC8 = "\x1b]8;;https://evil.example\x07click\x1b]8;;\x07"; // a link whose words differ from its target
const C1_OSC = "\x9d52;c;QUJD\x9c";
const HOSTILE = `${OSC52}${WIPE}${OSC8}${C1_OSC}`;

/** What must not reach a terminal from the server's texts: every byte of `HOSTILE` that does something. */
function assertNoHostileBytes(raw: string): void {
  for (const bad of ["\x1b]", "\x07", "\x9b", "\x9d", "\x9c", "\x1b[29A"]) {
    assert.ok(!raw.includes(bad), `${JSON.stringify(bad)} reached the terminal`);
  }
}

/** A developer whose "evil" turn says, runs and fails with texts full of escape sequences, then waits on `hold`. */
class Evil extends Dev {
  hold = Promise.withResolvers<void>();

  override async run(request: BrainRequest, trace?: TraceListener, signal?: AbortSignal) {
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
    brain.acts.set("hello", async (_r, say) => {
      say("Hello wor");
      began.set();
      await step.promise;
      say("ld\nlast words");
      return "ok";
    });
    const t = await rig(brain);
    try {
      await t.say("hello");
      await began.wait();
      await t.until("the typed text", () => t.screen().includes("> hello"));
      await sleep(60);
      assert.ok(!t.screen().includes("Hello wor"), "half a line is not shown");
      step.resolve();
      await t.until("the whole line", () => t.screen().includes("Hello world"));
      await t.until("the last, unfinished line when the turn ends", () =>
        t.screen().includes("last words"),
      );
      assert.deepEqual(brain.turns, ["hello"]);
      const mine = t.project.log.chats([]).filter((c) => c.source === "tui");
      assert.equal(mine.length, 1);
      assert.match(mine[0].id, /^tui:[0-9a-f]{8}$/);
      assert.match(t.screen(), /repo · sonnet medium · \/keys/); // idle again
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const began = brain.listen("work");
    const t = await rig(brain);
    try {
      await t.say("work");
      await began.wait();
      await t.say("look at b.ts");
      await t.until("the steer is read", () => brain.heard.length === 1);
      assert.deepEqual(brain.heard, ["look at b.ts"]);
      await t.until("its echo", () => t.screen().includes("> look at b.ts"));
      await t.until("what the developer said of it", () =>
        t.screen().includes("heard look at b.ts"),
      );
      assert.match(t.screen(), /\(steering\)/);
      assert.deepEqual(brain.turns, ["work"]); // one turn, not two
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_r, say) => {
      say("working\n");
      began.set();
      await release.promise;
      return "ok";
    });
    const t = await rig(brain);
    try {
      await t.say("work");
      await began.wait();
      await t.type("later");
      await t.kb.altEnter();
      await t.until("the queue in the status row", () => t.screen().includes("1 queued"));
      assert.deepEqual(brain.turns, ["work"]); // not read by the running turn
      release.resolve();
      await t.until("the follow-up's turn", () => brain.turns.length === 2);
      assert.deepEqual(brain.turns, ["work", "later"]);
      await t.until("its echo, when it was sent", () => t.screen().includes("> later"));
      await t.idle();
      await t.say("again"); // idle: a turn of its own
      await t.until("a third turn", () => brain.turns.length === 3);
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const began = brain.hang("work");
    const t = await rig(brain);
    try {
      await t.say("work");
      await began.wait();
      await t.until("the status says how to stop", () => t.screen().includes("Esc stops"));
      await t.say("oops, wrong file"); // told to the turn, which never reads it
      await t.until("its echo", () => t.screen().includes("> oops, wrong file"));
      await t.until("one not read", () => t.screen().includes("1 not read yet"));
      await t.kb.esc();
      await t.until("the turn is stopped", () => !t.project.lobby.running(t.chat()));
      await t.until(
        "the text is back in the input",
        () => t.out.lines().at(-1) === "> oops, wrong file",
      );
      await t.idle();
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_r, say) => {
      say("working\n");
      began.set();
      await release.promise;
      return "ok";
    });
    const t = await rig(brain);
    try {
      await t.say("work");
      await began.wait();
      await sleep(120); // a line feed right after Enter is the same key, not Ctrl+Enter
      await t.type("after that\n"); // Ctrl+Enter: a terminal sends a line feed
      await t.until("queued", () => t.screen().includes("1 queued"));
      release.resolve();
      await t.until("its turn", () => brain.turns.length === 2);
      assert.deepEqual(brain.turns, ["work", "after that"]);
    } finally {
      await t.finish();
    }
  }
});

test("test_a_tool_slip_is_a_frame_with_numbered_choices_and_a_digit_or_n_or_esc_answers_it", async () => {
  {
    const brain = new Dev();
    brain.asking("run it");
    const t = await rig(brain, { approval: "exec" });
    try {
      await t.say("run it");
      await t.until("the slip", () => t.screen().includes("╰─"));
      const frame = t.screen();
      assert.match(frame, /╭─ Allow Bash\?/);
      assert.match(frame, /│ .*npm test/);
      assert.match(frame, /1 Approve {3}2 Approve Bash for this chat {3}3 Deny/);
      assert.match(frame, /needs you: Allow Bash\? · 1-3 or y\/n/); // the status row says it too
      await t.say("1");
      await t.until("it ran", () => t.screen().includes("ran npm test"));
      assert.equal(lobbySlips(t.project).length, 0);
      assert.doesNotMatch(t.screen(), /needs you/);
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.asking("first");
    brain.asking("second");
    const t = await rig(brain, { approval: "exec" });
    try {
      await t.say("first");
      await t.until("a slip", () => t.screen().includes("needs you"));
      await t.say("n");
      await t.until("denied", () => t.screen().includes("denied: "));
      await t.idle();
      await t.say("second");
      await t.until("a second slip", () => t.screen().includes("needs you"));
      await t.kb.esc(); // a waiting tool call: Esc denies it, it does not stop the turn
      await t.until("denied again", () => t.screen().match(/denied: /g)?.length === 2);
      assert.deepEqual(brain.turns, ["first", "second"]);
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.asking("first");
    brain.asking("second");
    const t = await rig(brain, { approval: "exec" });
    try {
      await t.say("first");
      await t.until("a slip", () => t.screen().includes("needs you"));
      await t.say("2");
      await t.until("it ran", () => t.screen().includes("ran npm test"));
      await t.idle();
      await t.say("second");
      await t.until("it ran again", () => t.screen().match(/ran npm test/g)?.length === 2);
      assert.equal(t.screen().match(/╭─/g)?.length, 1); // one slip, ever
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.asking("run it");
    const t = await rig(brain, { approval: "exec", columns: 120 });
    try {
      await t.say("run it");
      await t.until("a slip", () => t.screen().includes("needs you"));
      await t.say("4");
      await t.until("the word", () => t.screen().includes("there is no choice 4: 1-3, or y/n"));
      assert.equal(lobbySlips(t.project).length, 1); // still waiting, nothing denied
      assert.deepEqual(brain.turns, ["run it"]); // and "4" went to no one
      assert.ok(!t.screen().includes("denied"));
      await t.say("1");
      await t.until("it ran", () => t.screen().includes("ran npm test"));
    } finally {
      await t.finish();
    }
  }
});

test("test_a_reply_that_starts_with_y_n_or_a_digit_is_a_reply_and_text_while_a_tool_call_waits_denies_it_and_is_sent", async () => {
  {
    const brain = new Dev();
    brain.asking("run it");
    const t = await rig(brain, { approval: "exec", columns: 120 });
    try {
      await t.say("run it");
      await t.until("a slip", () => t.screen().includes("needs you"));
      await t.type("yes but run lint first"); // not one key: typed
      assert.equal(t.out.lines().at(-1), "> yes but run lint first");
      assert.equal(lobbySlips(t.project).length, 1); // nothing was approved at the y
      await t.kb.enter(); // a reply: the call is denied, and the text goes to the developer
      await t.until("denied with the text", () =>
        t.screen().includes("denied: the human sent a message instead: yes but run lint first"),
      );
      assert.ok(!t.screen().includes("ran npm test"));
      await t.until("the text became a turn of its own", () => t.screen().includes("Hello world"));
      await t.idle();
      await t.say("run it");
      await t.until("a slip again", () => t.screen().includes("needs you"));
      await t.say("3"); // a line of only a digit: the third choice, Deny
      await t.until("denied by the digit", () => t.screen().match(/denied: /g)?.length === 2);
      await t.idle();
      await t.say("run it");
      await t.until("a third slip", () => t.screen().includes("needs you"));
      await t.say("Y"); // a line of only y: Approve
      await t.until("it ran", () => t.screen().includes("ran npm test"));
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.acts.set("run it", async (r, say, signal) => {
      const denied = await r.canUseTool?.("Bash", { command: "npm test" }, signal as AbortSignal);
      say(`${denied}\n`);
      const steer = await r.steers?.(signal);
      if (steer) brain.heard.push(steer.text);
      return "ok";
    });
    const t = await rig(brain, { approval: "exec" });
    try {
      await t.say("run it");
      await t.until("a slip", () => t.screen().includes("needs you"));
      await t.say("use pnpm instead"); // not a digit, y or n first: those answer the slip
      await t.until("the model read the text", () => brain.heard.length === 1);
      assert.deepEqual(brain.heard, ["use pnpm instead"]);
      await t.until("the denial it read", () =>
        /the human sent a message instead: use pnpm instead/.test(t.screen()),
      );
      await t.until("the slip is gone", () => !t.screen().includes("needs you"));
    } finally {
      await t.finish();
    }
  }
});

test("test_a_change_slip_is_approved_by_key_or_rejected_with_a_reason_at_its_own_prompt_that_esc_cancels", async () => {
  {
    let brain!: ScriptedWriter;
    const server = await serverOf((repo) => (brain = new ScriptedWriter(repo)));
    const { project } = server;
    const t = await open(server, brain);
    try {
      brain.script = { "a.txt": "x\n" };
      await t.say("go");
      await t.until("the change slip", () => t.screen().includes("needs you: Change #1"));
      assert.match(t.screen(), /1 Approve {3}2 Reject/);
      await t.say("2");
      await t.until("the reason prompt", () => t.out.lines().at(-1) === "reject>");
      assert.match(t.screen(), /reject: say what to change/);
      await t.kb.esc(); // never mind
      await t.until("back to the prompt", () => t.out.lines().at(-1) === ">");
      assert.equal(lobbySlips(project).length, 1); // still waiting
      await t.say("n"); // reject again
      await t.until("the reason prompt again", () => t.out.lines().at(-1) === "reject>");
      await t.say("make it smaller");
      await t.until("sent back", () =>
        /sent your change back: make it smaller/.test(brain.asked.at(-1) ?? ""),
      );
      await t.until("it is said", () => t.screen().includes("rejected: make it smaller"));
    } finally {
      await t.close();
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    let brain!: ScriptedWriter;
    const server = await serverOf((repo) => (brain = new ScriptedWriter(repo)));
    const { project } = server;
    const t = await open(server, brain);
    try {
      brain.script = { "a.txt": "x\n" };
      await t.say("go");
      await t.until("the change slip", () => t.screen().includes("needs you: Change #1"));
      await t.say("y");
      await t.until("kept", () => t.screen().includes("change #1 approved"));
      assert.equal(lobbySlips(project).length, 0);
    } finally {
      await t.close();
      await server.close();
    }
  }
});

test("test_a_paste_a_history_tab_completion_the_keys_and_model_commands_and_export_work_as_the_composer_says", async () => {
  {
    const brain = new Dev();
    const t = await rig(brain);
    try {
      await t.kb.paste("first\nsecond\r\nthird");
      assert.equal(brain.requests.length, 0, "a paste is not sent");
      assert.match(t.screen(), /│ first\n│ second\n… third/); // the lines wait above the input
      assert.equal(t.out.lines().at(-1), "… third");
      await t.kb.enter();
      await t.until("one turn", () => brain.requests.length === 1);
      assert.equal(brain.turns[0], "first\nsecond\nthird");
      await t.until("one message in the transcript", () =>
        /> first\n {2}second\n {2}third/.test(t.screen()),
      );
      await t.idle();

      await t.type("one \\");
      await t.kb.enter();
      assert.equal(t.out.lines().at(-1), "…");
      await t.say("two");
      await t.until("a second turn", () => brain.requests.length === 2);
      assert.equal(brain.turns[1], "one \ntwo");
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const t = await rig(brain);
    try {
      await t.say("alpha");
      await t.until(
        "idle 1",
        () => brain.requests.length === 1 && !t.project.lobby.running(t.chat()),
      );
      await t.say("beta");
      await t.until(
        "idle 2",
        () => brain.requests.length === 2 && !t.project.lobby.running(t.chat()),
      );
      await t.type("draft");
      await t.type("\x1b[A");
      assert.equal(t.out.lines().at(-1), "> beta");
      await t.type("\x1b[A");
      assert.equal(t.out.lines().at(-1), "> alpha");
      await t.type("\x1b[B\x1b[B");
      assert.equal(t.out.lines().at(-1), "> draft");
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const server = await serverOf(brain);
    const t = await open(server, brain);
    try {
      await t.type("/qu\t");
      await t.until("the command", () => t.out.lines().at(-1) === "> /quit");
      await t.type("\x7f".repeat(7));
      await t.type("/ch\t");
      await t.until("the command", () => t.out.lines().at(-1) === "> /chats");
      await t.type("\x7f".repeat(8));
      await t.type("/s\t"); // several: they are listed
      await t.until("the list", () => /\/status\s+\/settings\s+\/secret/.test(t.screen()));
      await t.type("\x7f\x7f");

      execFileSync("git", ["init", "-q"], { cwd: server.repo });
      mkdirSync(path.join(server.repo, "src"));
      writeFileSync(path.join(server.repo, "src", "needle.ts"), "x");
      await t.type("look at @needl\t");
      await t.until("the path", () => t.out.lines().at(-1) === "> look at @src/needle.ts");
    } finally {
      await t.close();
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const t = await rig(brain);
    try {
      await t.say("/keys");
      await t.until("the keys", () => t.screen().includes("Alt+Enter, Ctrl+Enter"));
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
        assert.ok(t.screen().includes(key), key);
      }
      await t.say("/model opus high");
      await t.until("said", () => t.screen().includes("model and effort: opus high"));
      await t.until("the status row", () => t.screen().includes("repo · opus high · /keys"));
      await t.say("/model fast low?");
      await t.until("refused", () =>
        t.screen().includes("effort is one of low, medium, high, xhigh, max, auto"),
      );
      await t.say("hi");
      await t.until("a turn", () => brain.requests.length === 1);
      assert.equal(brain.requests[0].effort, "high");
      assert.match(String(brain.requests[0].model), /opus/);
      await t.say("/model auto");
      await t.until("auto", () => t.screen().includes("model and effort: auto high"));
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const t = await rig(new Dev());
    try {
      await t.say("write to jane@corp.io");
      await t.idle();
      await t.say("/export html");
      // a long temp folder wraps the line anywhere
      await t.until("where it was saved", () =>
        t.screen().replaceAll("\n", "").includes("redacted: read it"),
      );
      const files = readdirSync(t.server.repo).filter((f) => f.startsWith("luxebots-"));
      assert.equal(files.length, 1);
      assert.match(files[0], /^luxebots-write-to-email-1-\d{4}-\d{2}-\d{2}\.html$/);
      const page = readFileSync(path.join(t.server.repo, files[0]), "utf-8");
      assert.ok(page.includes("write to [email-1]"));
      assert.ok(!page.includes("jane@corp.io"));
      await t.say("/export pdf");
      await t.until("the usage", () => t.screen().includes("usage: /export [md|html] [--raw]"));
    } finally {
      await t.finish();
    }
  }
});

test("test_the_chat_leaves_by_ctrl_c_quit_or_ctrl_d_and_never_loses_a_half_written_message", async () => {
  {
    const brain = new Dev();
    const server = await serverOf(brain);
    const t = await open(server, brain);
    try {
      await t.type("something");
      await t.type("\x03");
      assert.equal(t.out.lines().at(-1), ">");
      await t.type("\x03");
      await t.until("the hint", () => t.screen().includes("press Ctrl+C again"));
      await t.type("\x03");
      assert.equal(await t.done, 0);
    } finally {
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const server = await serverOf(new Dev());
    const t = await open(server, new Dev());
    try {
      await t.say("/quit");
      assert.equal(await t.done, 0);
      assert.doesNotMatch(t.screen(), /> \/quit|\/quit\n/); // the live area is wiped
      assert.ok(t.out.raw.endsWith("\x1b[?2004l")); // and bracketed paste is off again
    } finally {
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const server = await serverOf(brain);
    const t = await open(server, brain);
    try {
      await t.type("abc");
      await t.type("\x04"); // deletes the character under the cursor (none): the line stays
      assert.equal(t.out.lines().at(-1), "> abc");
      await t.type("\x7f\x7f\x7f");
      await t.type("\x04");
      assert.equal(await t.done, 0);
    } finally {
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const server = await serverOf(new Dev());
    const t = await open(server, new Dev());
    try {
      await t.kb.paste("one\ntwo\n"); // two lines waiting, the input empty
      await t.type("\x04");
      await t.until("the word on it", () => t.screen().includes("a message is half written"));
      assert.match(t.screen(), /│ one\n│ two/); // still there
      assert.equal(await Promise.race([t.done, sleep(100)]), undefined); // the chat did not end
      await t.type("\x03"); // clears it
      await t.type("\x04");
      assert.equal(await t.done, 0);
    } finally {
      await server.close();
    }
  }
});

test("test_the_chat_works_in_its_folder_and_chats_fork_continue_and_the_paused_queue_reopen_what_was_before", async () => {
  {
    const brain = new Dev();
    const server = await serverOf(brain);
    const elsewhere = path.join(tmpDir(), "elsewhere");
    mkdirSync(elsewhere);
    const folder = resolveReal(elsewhere);
    const t = await open(server, brain, { client: new Client(server.url, folder, 20) });
    try {
      assert.match(t.screen(), /elsewhere · sonnet medium · \/keys/); // the status row names the folder
      await t.say("hello");
      await t.until("a turn", () => t.screen().includes("Hello world"));
      const there = server.projects.for("", folder);
      assert.deepEqual(
        there.log.chats([]).map((c) => c.source),
        ["tui"],
      );
      assert.deepEqual(server.project.log.chats([]), []); // the folder the server started with saw nothing
      assert.equal(server.projects.current(""), server.project); // the web UI still shows it
    } finally {
      await t.close();
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.acts.set("first chat", async (_r, say) => {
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

    const t = await open(server, brain); // a new chat
    try {
      await t.say("/chats");
      await t.until("the list", () => t.screen().includes("first chat"));
      assert.match(t.screen(), / 1 {2}first chat {2}· just now/);
      await t.say("/chats 1");
      await t.until("its last lines", () => t.screen().includes(`${firstId}: the last lines`));
      assert.match(t.screen(), /> first chat/);
      assert.match(t.screen(), /an answer in the first chat/);
      await t.type("\x1b[A"); // its messages are Up's
      assert.equal(t.out.lines().at(-1), "> first chat");
      await t.type("\x03");
      await t.say("/chats 9");
      await t.until("refused", () => t.screen().includes("no chat 9"));
      await t.say("again"); // a turn in the chat that was opened
      await t.until("in that chat", () =>
        server.project.log.load(firstId).some((m) => m.type === "human" && m.text === "again"),
      );
    } finally {
      await t.close();
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const t = await rig(brain);
    try {
      await t.say("first question");
      await t.idle();
      await t.say("second question");
      await t.idle();
      await t.say("/fork 9");
      await t.until("refused", () =>
        t.screen().includes("there is no message 9 back in this chat"),
      );
      await t.say("/fork 2"); // before the first message: the developer had no session yet
      await t.until("the fork opened", () => t.screen().includes("fork: first question"));
      await t.until("the message in the line", () => t.out.lines().at(-1) === "> first question");
      const forks = t.project.log.chats([]).filter((c) => c.title === "fork: first question");
      assert.equal(forks.length, 1);
      assert.equal(forks[0]?.source, "tui");
    } finally {
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.acts.set("remember this", async (_r, say) => {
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

    // a chat that only ran a command has no message in it: not one to continue, and a new chat is made
    const empty = await serverOf(new Dev());
    const cmd = await open(empty, new Dev());
    await cmd.say("/help");
    await cmd.until("the commands", () => cmd.screen().includes("commands: /login"));
    await cmd.close();
    const t = await open(empty, new Dev(), { resume: true });
    try {
      assert.match(t.screen(), /no earlier terminal chat in this folder: a new one/);
    } finally {
      await t.close();
      await empty.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("boom", async (_r, say) => {
      say("working\n");
      began.set();
      await release.promise;
      throw new BrainError("it broke");
    });
    const server = await serverOf(brain);
    const t = await open(server, brain);
    const id = await (async () => {
      await t.say("boom");
      await began.wait();
      await t.type("later");
      await t.kb.altEnter();
      await t.until("queued", () => t.screen().includes("1 queued"));
      release.resolve();
      await t.until("paused when idle", () => /1 queued, paused/.test(t.screen()));
      assert.deepEqual(brain.turns, ["boom"]); // a failed turn sends no card
      const id = t.chat();
      await t.close();
      return id;
    })();
    const next = await open(server, brain, { resume: true });
    try {
      // read from the server when the chat is opened: no message of the queue came meanwhile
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
    const go = Promise.withResolvers<void>();
    brain.asking("run it", go.promise);
    const { server, drop, heal } = await flaky(brain);
    const t = await open(server, brain);
    try {
      await t.say("run it");
      await t.until(
        "the turn runs",
        () => t.screen().includes("working 0s") || t.screen().includes("Esc stops"),
      );
      drop();
      go.resolve(); // the call comes while the terminal hears nothing
      await t.until(
        "the slip is waiting in the server",
        () => lobbySlips(server.project).length === 1,
      );
      await sleep(100);
      assert.doesNotMatch(t.screen(), /needs you/); // not heard
      heal();
      await t.until("it comes back and reads the waiting slip", () =>
        t.screen().includes("needs you: Allow Bash?"),
      );
      assert.match(t.screen(), /reconnected/);
      await t.say("1");
      await t.until("it ran", () => t.screen().includes("ran npm test"));
    } finally {
      await t.close();
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_r, say) => {
      say("working\n");
      began.set();
      await release.promise;
      return "ok";
    });
    const { server, drop, heal } = await flaky(brain);
    const t = await open(server, brain);
    try {
      await t.say("work");
      await began.wait();
      await t.until("running", () => t.screen().includes("Esc stops"));
      drop();
      release.resolve();
      await t.until("the turn ended", () => !server.project.lobby.running(t.chat()));
      await sleep(100);
      assert.match(t.screen(), /Esc stops/); // it does not know
      heal();
      await t.until("idle again", () => !t.screen().includes("Esc stops"));
    } finally {
      await t.close();
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.asking("run it");
    const { server, drop, heal, fail } = await flaky(brain);
    const t = await open(server, brain);
    try {
      await t.say("run it");
      await t.until("the slip", () => t.screen().includes("needs you: Allow Bash?"));
      drop();
      await t.until("it says so", () => t.screen().includes("connection lost, retrying"));
      await sleep(200); // more retries, refused
      assert.equal(t.screen().split("connection lost, retrying").length, 2);
      assert.doesNotMatch(t.screen(), /reconnected/);
      // the slip is answered while the terminal hears nothing (another client, here)
      const [slip] = lobbySlips(server.project);
      await new Client(server.url, server.repo, 20).answer(slip.channel, slip.key, {
        approved: true,
      });
      heal();
      await t.until("it says it is back", () => t.screen().includes("reconnected"));
      assert.ok(t.screen().indexOf("connection lost") < t.screen().indexOf("reconnected"));
      await t.until(
        "the slip that was answered meanwhile is gone",
        () => !/needs you/.test(t.out.lines().join("\n").split("reconnected").at(-1) ?? ""),
      );
      // its words came while the terminal heard nothing: the turn is over, and that is all it shows
      await t.until("the turn ended", () => !server.project.lobby.running(t.chat()));
      await t.idle();
      assert.ok(!t.screen().includes("ran npm test"));
      // a read that fails when the stream is back is said, not swallowed
      fail("/api/slips", 500);
      drop();
      await t.until("lost again", () => t.screen().split("connection lost, retrying").length === 3);
      heal();
      await t.until("the failed read is said", () =>
        t.screen().includes("error: refused with 500"),
      );
    } finally {
      await t.close();
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Both();
    const { server, drop, heal } = await flaky(brain);
    const t = await open(server, brain);
    try {
      await t.say("hello");
      await t.until("answered", () => t.screen().includes("Hello world"));
      await t.idle();
      drop();
      await server.project.orch.startFeature("build it", { chat: t.chat() }); // its state is not heard
      await server.project.orch.waitIdle();
      heal();
      await t.until("the gate slip", () => t.screen().includes("needs you"));
    } finally {
      await t.close();
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Both();
    const server = await serverOf(brain);
    const first = await open(server, brain);
    await first.say("hello");
    await first.until("answered", () => first.screen().includes("Hello world"));
    await first.idle();
    const id = first.chat();
    assert.ok(id);
    await first.close();
    await server.project.orch.startFeature("build it", { chat: id }); // started in that chat, by hand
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
    const dir = tmpDir();
    const { app, project, projects, repo } = personalApp(dir, new Dev());
    const [a, b] = [path.join(dir, "a"), path.join(dir, "b")];
    mkdirSync(a);
    mkdirSync(b);
    const server = await startServer(app);
    try {
      assert.equal((await statusOf(server.url)).repo, resolveReal(repo)); // no header: what the web shows
      assert.equal((await statusOf(server.url, a)).repo, resolveReal(a));
      assert.equal((await statusOf(server.url, b)).repo, resolveReal(b));
      assert.equal(projects.current(""), project); // the web's project is the same
      assert.equal((await statusOf(server.url)).repo, resolveReal(repo));

      // each has its own chats and its own stream
      const say = (folder: string, text: string) =>
        fetch(`${server.url}/api/lobby`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-luxebots-repo": encodeURIComponent(folder),
          },
          body: JSON.stringify({ text, chat: "tui:0123abcd" }),
        });
      assert.equal((await say(a, "in a")).status, 200);
      await projects.for("", resolveReal(a)).orch.waitIdle();
      const chatsOf = async (folder: string) =>
        (await (
          await fetch(`${server.url}/api/chats`, {
            headers: { "x-luxebots-repo": encodeURIComponent(folder) },
          })
        ).json()) as { id: string; source: string }[];
      assert.deepEqual(
        (await chatsOf(a)).map((c) => [c.id, c.source]),
        [["tui:0123abcd", "tui"]],
      );
      assert.deepEqual(await chatsOf(b), []);
      assert.deepEqual(project.log.chats([]), []); // the web's project saw nothing
    } finally {
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const dir = tmpDir();
    const { app } = personalApp(dir, new Dev());
    const server = await startServer(app);
    try {
      const refused = async (folder: string) => {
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
      assert.equal((await client.status()).repo, resolveReal(odd));
    } finally {
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const dir = tmpDir();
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
      assert.equal(body.repo, ""); // alice's own default workspace, not the folder
      assert.ok(
        !projects.all().some((p) => p.workspace === resolveReal(folder) || p.workspace === folder),
      );
      const missing = await fetch(`${server.url}/api/status`, {
        headers: {
          authorization: `Bearer ${key}`,
          "x-luxebots-repo": encodeURIComponent(path.join(dir, "missing")),
        },
      });
      assert.equal(missing.status, 200); // not even checked
    } finally {
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.asking("run it");
    const server = await serverOf(brain, "exec");
    const client = new Client(server.url, server.repo, 20);
    const heard: SlipMessage[] = [];
    const stream = client.stream(
      (m) => {
        if (m.type === "ask") heard.push(m);
      },
      () => {},
    );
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
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const { server, fail } = await flaky(new Dev());
    fail("/api/chats", 500);
    const out = new VirtualTerminal(60, 12);
    const kb = new Keyboard();
    try {
      const code = await runChat({
        client: new Client(server.url, server.repo, 20),
        input: kb,
        output: out,
        env: { TERM: "xterm" },
        resume: true,
      });
      assert.equal(code, 1);
      assert.ok(out.raw.lastIndexOf("\x1b[?2004l") > out.raw.indexOf("\x1b[?2004h")); // paste mode off again
      assert.match(out.lines().join("\n"), /error: refused with 500/);
      assert.ok(kb.isPaused(), "the input is let go");
      assert.equal(kb.listenerCount("keypress"), 0);
    } finally {
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const { server, fail } = await flaky(new Dev());
    fail("/api/stream", 403);
    try {
      const r = await printVia(server, "hello");
      assert.equal(r.code, 1);
      assert.match(r.stderr, /error: refused with 403/);
      const out = new VirtualTerminal(60, 12);
      const code = await runChat({
        client: new Client(server.url, server.repo, 20),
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
    brain.acts.set("say hi", async (_r, say) => {
      say("**Hi** there\n- one\n- two\n");
      return "ok";
    });
    const r = await printed(brain, "say hi");
    try {
      assert.equal(r.code, 0);
      assert.equal(r.stdout.trim(), "Hi there\n• one\n• two");
      assert.ok(!r.stdout.includes("\x1b") && !r.stdout.includes("> say hi"));
      assert.equal(r.stderr, "");
      assert.deepEqual(brain.turns, ["say hi"]);
    } finally {
      await r.server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.acts.set("break", async () => {
      throw new BrainError("provider down");
    });
    const r = await printed(brain, "break");
    try {
      assert.equal(r.code, 1);
      assert.match(r.stdout + r.stderr, /provider down/);
    } finally {
      await r.server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const began = brain.hang("wait");
    const server = await serverOf(brain);
    try {
      const out = new PassThrough();
      const code = runChat({
        client: new Client(server.url, server.repo, 20),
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
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    brain.asking("run it");
    const r = await printed(brain, "run it", "exec");
    try {
      assert.equal(r.code, 1);
      assert.match(r.stdout, /╭─ Allow Bash\?/);
      assert.match(r.stdout, /npm test/);
      assert.match(r.stderr, /a tool call waits for a human/);
      assert.equal(lobbySlips(r.server.project).length, 0); // the turn that waited for it is stopped
      assert.equal(r.server.project.lobby.running(r.server.project.log.chats([])[0].id), false);
    } finally {
      await r.server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const dir = tmpDir();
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
        client: new Client(server.url, resolveReal(repo), 20),
        input: new PassThrough(),
        output: out,
        err: new PassThrough(),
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
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const r = await printed(brain, "/help");
    try {
      assert.equal(r.code, 0);
      assert.match(r.stdout, /^commands: /);
      assert.equal(brain.requests.length, 0);
    } finally {
      await r.server.close();
    }
  }
});

test("test_print_mode_without_a_login_or_a_terminal_exits_1_and_never_prints_a_control_character_of_the_servers_texts", async () => {
  {
    const auth = new FakeAuth();
    auth.ok = false;
    const dir = tmpDir();
    const { app, project } = personalApp(dir, new Dev(), { auth });
    const server = await startServer(app);
    try {
      const err = new PassThrough();
      let stderr = "";
      err.on("data", (d) => (stderr += d));
      const code = await runChat({
        client: new Client(server.url, resolveReal(project.repo), 20),
        input: new PassThrough(),
        output: new PassThrough(),
        err,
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
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const server = await serverOf(new Dev());
    try {
      const err = new PassThrough();
      let stderr = "";
      err.on("data", (d) => (stderr += d));
      const code = await runChat({
        client: new Client(server.url, server.repo, 20),
        input: new PassThrough(),
        output: new PassThrough(),
        err,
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
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Evil();
    brain.hold.resolve();
    const r = await printed(brain, "evil");
    try {
      assert.equal(r.code, 0);
      assert.match(r.stdout, /prose .* here/);
      assert.match(r.stdout, /\[-\] Bash ls -la - .*boom: it failed/);
      assertNoHostileBytes(r.stdout);
      assert.ok(!r.stdout.includes("\x1b")); // no colour either
    } finally {
      await r.server.close();
    }
  }
});

test("test_print_mode_that_loses_the_stream_reconnects_fails_with_a_reason_or_still_reports_the_gate_that_waits", async () => {
  {
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_r, say) => {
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
        ...(Reflect.get(server.project.channels, "subs") as Set<unknown>), // the hub's listeners
      ];
      const old = subscribers();
      drop();
      heal();
      // back on the stream: a subscriber that is not one of those the drop closed
      await until(() => {
        const now = subscribers();
        return now.length > 0 && !now.some((q) => old.includes(q));
      });
      release.resolve();
      const r = await run;
      assert.equal(r.code, 0);
      assert.match(r.stdout, /finished/);
    } finally {
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Dev();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_r, say) => {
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
      const r = await run;
      assert.equal(r.code, 1);
      assert.match(r.stderr, /the turn ended meanwhile: its end was not seen/);
    } finally {
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Both();
    const release = Promise.withResolvers<void>();
    const began = new Latch();
    brain.acts.set("work", async (_r, say) => {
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
        ...(Reflect.get(server.project.channels, "subs") as Set<unknown>),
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
      const r = await run;
      assert.equal(r.code, 1);
      assert.match(r.stderr, /a slip waits for a human/);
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
      assert.deepEqual(sgrCodes(plain.out.raw), []); // no colour, no style
      assert.ok(escapes(plain.out.raw).some((e) => /^\d*[AGJ]/.test(e))); // but it is still a terminal
    } finally {
      await plain.close();
    }
    const coloured = await open(server, brain);
    try {
      await coloured.say("hello");
      await coloured.until("answered", () => coloured.screen().includes("Hello world"));
      assert.ok(coloured.out.raw.includes("\x1b[38;5;178m> \x1b[0m")); // the human's mark is gold
    } finally {
      await coloured.close();
      await server.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const brain = new Evil();
    const t = await rig(brain, { approval: "exec", columns: 200 });
    try {
      await t.say("evil");
      await t.until("the status line", () => t.screen().includes("Bash ]52;c;QUJDls -la")); // its text, without the escape
      await t.until("the prose", () => t.screen().includes("here"));
      brain.hold.resolve();
      await t.until("the failed call", () => t.screen().includes("boom: it failed"));
      await t.idle();
      // the prose and the call line read as text, and the terminal's own colours are still there
      assert.match(t.screen(), /\[-\] Bash ls -la - failed/);
      assert.ok(sgrCodes(t.out.raw).includes("31"));
      assertNoHostileBytes(t.out.raw);

      brain.acts.set("ask", async (r, say, signal) => {
        await r.canUseTool?.("Bash", { command: `echo ${HOSTILE}hi` }, signal as AbortSignal);
        say("done\n");
        return "ok";
      });
      await t.say("ask");
      await t.until("the slip", () => t.screen().includes("╰─"));
      assert.match(t.screen(), /echo \]52;c;QUJD.*hi/);
      assertNoHostileBytes(t.out.raw);
      await t.kb.esc(); // denies it
      await t.idle();
    } finally {
      brain.hold.resolve(); // a failed test must not leave the turn held
      await t.finish();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const stripped = "]52;c;QUJD[29A[J]8;;https://evil.example" + "click]8;;52;c;QUJD";
    assert.deepEqual(
      parseServer(JSON.stringify({ a: [`x\n\ty${HOSTILE}z`, 3], b: { c: "\u0000q\r\u007f" } })),
      { a: [`x\n\ty${stripped}z`, 3], b: { c: "q" } },
    );
  }
});

test("test_the_screen_keeps_the_typed_line_the_draft_and_the_status_in_rows_as_counted_through_prints_resizes_and_close", async () => {
  {
    const { out, kb, screen } = screenOf(20);
    try {
      await kb.type("abcdefghijklmnopqrstuvwxyz0123"); // 2 + 30 columns: two rows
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
      await kb.type("!");
      assert.equal(out.lines().at(-1), "stuvwxyz0123!");

      // the cursor goes up into the first row of the line: a print there wipes all of the line's rows
      await kb.type("\x1b[H");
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
      await kb.type("X"); // typed at the start: the line is longer and wraps one letter earlier
      assert.equal(out.lines().at(-2), "> Xabcdefghijklmnopq");
      assert.equal(out.lines().at(-1), "rstuvwxyz0123!");
    } finally {
      screen.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const { out, kb, screen } = screenOf(20);
    try {
      screen.status("a status row that is far longer than the width of the terminal");
      await kb.type("abcdefghijklmnopqr"); // 2 + 18 = 20 columns: the row is full
      screen.print("above");
      const lines = out.lines();
      assert.equal(lines.length, 3);
      assert.equal(lines[0], "above");
      assert.ok(lines[1].endsWith("…") && lines[1].length === 19, lines[1]);
      assert.equal(lines[2], "> abcdefghijklmnopqr");
      await kb.type("\x7f"); // one character less: one row again
      screen.print("more");
      assert.equal(out.lines().at(-3), "more");
      assert.equal(out.lines().at(-1), "> abcdefghijklmnopq");
      assert.equal(out.lines().length, 4);
    } finally {
      screen.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const { out, kb, screen } = screenOf(20);
    screen.print("kept");
    await kb.type("typed");
    screen.close();
    assert.deepEqual(out.lines(), ["kept"]);
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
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
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const { out, screen } = screenOf(20);
    try {
      screen.status("日本語日本語日本語日本語日本語"); // 30 cells in 15 characters
      screen.print("above");
      const lines = out.lines();
      assert.equal(lines[0], "above");
      assert.ok(width(lines[1]) <= 19, `${lines[1]} is ${width(lines[1])} cells`);
      assert.ok(lines[1].endsWith("…"));
    } finally {
      screen.close();
    }
  }
  {
    process.env.LUXEBOTS_HOME = tmpDir(); // each case of the old tests had a home of its own
    const exits = process.listenerCount("exit");
    const { out, screen } = screenOf(30);
    screen.status("x".repeat(40));
    assert.equal(out.lines()[0].length, 29);
    out.columns = 20;
    out.emit("resize");
    assert.equal(out.lines()[0].length, 19);
    assert.equal(out.lines().length, 2);
    assert.equal(process.listenerCount("exit"), exits + 1); // restores the terminal if the process ends first
    screen.close();
    assert.equal(out.listenerCount("resize"), 0);
    assert.equal(process.listenerCount("exit"), exits);
  }
});
