/**
 * A chat forked from an earlier message of its human (a new chat, a copy of the log before it, a copy of the developer's
 * session as it stood there) and the side question `/btw` (a read-only run on a copy of that session that the
 * developer never sees), over a developer that returns session ids and last messages as Claude Code does.
 */
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { IT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { ForkRefused } from "../src/chat/context.ts";
import type { Seat } from "../src/chat/seats.ts";
import {
  type BrainRequest,
  newBrainResult,
  newTraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import { fork, type Project, steer } from "../src/server/project.ts";
import { untilAborted } from "../src/std/aio.ts";
import { eventually } from "./support/hand.ts";
import { personalApp, startServer, tmpDir, WEB_OWNER_CALL } from "./support/helpers.ts";

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};
const CHAT = "web:aaaaaaaa";

// biome-ignore lint/suspicious/noExplicitAny: a body is JSON, read by key
type Json = Record<string, any>;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json; // the one cast: a test reads what the route sent

/**
 * The router, the chat's developer and a side question, told apart by their requests. The developer's
 * n-th run says "reply n", ends at the message `t<n>` of its session `session`; a run that continues a copy
 * of a session gets the session `fork-<n>`. `hold`: its runs wait for it (a stop reaches them).
 */
class Dev extends FakeBrain {
  readonly dev: BrainRequest[] = [];
  readonly side: BrainRequest[] = [];
  session = "s-dev";
  /** the last message of a run, by its number; null: the engine keeps none */
  tails = true;
  hold: Promise<void> | null = null;
  /** written by each developer run */
  writes: Record<string, string> = {};

  override async run(request: BrainRequest, trace?: TraceListener, signal?: AbortSignal) {
    if (!request.claudeCode)
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    if (request.systemPrompt.includes("side question")) {
      this.side.push(request);
      return newBrainResult({ sessionId: "s-side", text: "side answer", costUsd: 0.01 });
    }
    this.dev.push(request);
    const n = this.dev.length;
    for (const [rel, text] of Object.entries(this.writes)) {
      const file = path.join(request.cwd, rel);
      request.beforeWrite?.(file);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    trace?.(newTraceEvent({ kind: "text", text: `reply ${n}` }));
    if (this.hold) await untilAborted(this.hold, signal);
    const copy = request.fork !== null && request.sessionId !== null;
    return newBrainResult({
      sessionId: copy ? `fork-${n}` : this.session,
      text: `reply ${n}`,
      tail: this.tails ? `t${n}` : null,
    });
  }
}

function setup() {
  const dir = realpathSync.native(tmpDir());
  const brain = new Dev();
  const { project, repo } = personalApp(dir, brain);
  return { project, brain, repo };
}

/** The human types `text` in `chat` while nothing runs there, and the developer answers. */
async function type(p: Project, chat: string, text: string, seat?: Seat): Promise<void> {
  const sent = steer(p, chat, text, { seat });
  assert.equal(sent.told, false);
  await sent.turn.promise;
}

const humans = (p: Project, chat: string) => p.log.load(chat).filter((m) => m.type === "human");
const rowOf = (p: Project, chat: string, n: number): number => {
  const id = humans(p, chat)[n]?.id;
  assert.ok(id !== undefined);
  return id;
};
const said = (p: Project, chat: string) => humans(p, chat).map((m) => m.type === "human" && m.text);

test("test_a_message_that_has_no_kept_point_or_ran_on_another_provider_or_is_a_guests_cannot_be_forked", async () => {
  {
    // a message with no kept point cannot be forked
    const { project: p, brain } = setup();
    p.channels.human(CHAT, "old"); // a line of a build before points were kept: no client id, no flag
    await type(p, CHAT, "first");
    brain.hold = Promise.withResolvers<void>().promise; // settles never: only a stop ends the run
    const running = steer(p, CHAT, "second");
    await eventually(() => brain.dev.length === 2);
    const told = steer(p, CHAT, "told meanwhile");
    assert.equal(told.told, true); // read inside the turn that was running: it begins nothing
    p.lobby.stop(CHAT);
    await (running.told ? undefined : running.turn.promise.catch(() => undefined));
    brain.hold = null;
    const refused = (row: number) => assert.rejects(fork(p, CHAT, row), ForkRefused);
    await refused(rowOf(p, CHAT, 0)); // "old"
    await refused(rowOf(p, CHAT, 3)); // "told meanwhile"
    await refused(999); // no such row
    const note = p.log.load(CHAT).find((m) => m.type === "notify");
    await refused(note?.id ?? -1); // not a message of the human's
    assert.ok((await fork(p, CHAT, rowOf(p, CHAT, 2))).channel); // "second" began a run, which a stop cut off
  }

  {
    // a stopped turn leaves the next message unforkable until a turn finishes
    const { project: p, brain } = setup();
    await type(p, CHAT, "one");
    brain.hold = Promise.withResolvers<void>().promise; // settles never: only a stop ends the run
    const cut = steer(p, CHAT, "two");
    await eventually(() => brain.dev.length === 2);
    p.lobby.stop(CHAT);
    if (!cut.told) await cut.turn.promise.catch(() => undefined);
    brain.hold = null;
    await type(p, CHAT, "three"); // where the stopped session stood is unknown
    await type(p, CHAT, "four");
    await assert.rejects(fork(p, CHAT, rowOf(p, CHAT, 2)), /cannot be forked/);
    assert.ok((await fork(p, CHAT, rowOf(p, CHAT, 3))).channel);
  }

  {
    // a chat whose developer ran on another provider cannot be forked
    const { project: p, brain } = setup();
    brain.session = "openai:thread-1";
    brain.tails = false;
    await type(p, CHAT, "first");
    await type(p, CHAT, "second");
    await assert.rejects(fork(p, CHAT, rowOf(p, CHAT, 1)), /another provider/);
    assert.ok((await fork(p, CHAT, rowOf(p, CHAT, 0))).channel); // before any session: fresh, on any provider
  }

  {
    // only web and terminal chats and never a guests message can be forked
    const { project: p } = setup();
    await type(p, "telegram:7", "hello");
    await assert.rejects(fork(p, "telegram:7", rowOf(p, "telegram:7", 0)), /web or terminal/);
    await type(p, "tui:aaaaaaaa", "hello");
    assert.ok(
      (await fork(p, "tui:aaaaaaaa", rowOf(p, "tui:aaaaaaaa", 0))).channel.startsWith("tui:"),
    );
    await type(p, "web:bbbbbbbb", "hello", "guest");
    await assert.rejects(fork(p, "web:bbbbbbbb", rowOf(p, "web:bbbbbbbb", 0)), /cannot be forked/);
  }
});

test("test_a_fork_continues_a_copy_of_the_session_as_it_stood_before_the_picked_message", async () => {
  {
    // a fork continues a copy of the session as it stood before the picked message
    const { project: p, brain } = setup();
    for (const text of ["first", "second", "third"]) await type(p, CHAT, text);
    assert.deepEqual(
      brain.dev.map((r) => r.sessionId),
      [null, "s-dev", "s-dev"],
    );
    const before = p.log.load(CHAT);

    const forked = await fork(p, CHAT, rowOf(p, CHAT, 1)); // from "second"
    assert.match(forked.channel, /^web:[0-9a-f]{8}$/);
    assert.equal(forked.text, "second");
    // the new chat's log: a first line that says it is a fork, then the lines before "second"
    const log = p.log.load(forked.channel);
    assert.equal(log[0]?.type, "fork");
    assert.deepEqual(said(p, forked.channel), ["first"]);
    const spoken = log.map((m) => ("text" in m ? m.text : ""));
    assert.ok(spoken.includes("reply 1") && !spoken.includes("reply 2"));
    assert.ok(log.every((m) => m.channel === forked.channel));
    assert.deepEqual(p.log.load(CHAT), before); // the original is untouched

    // its developer's first run continues a copy of the session at the end of the first turn
    await type(p, forked.channel, "second, edited");
    const first = brain.dev.at(-1);
    assert.equal(first?.sessionId, "s-dev");
    assert.deepEqual(first?.fork, { at: "t1" });
    // and goes on in the copy's own session; the original goes on in its own
    await type(p, forked.channel, "after it");
    assert.equal(brain.dev.at(-1)?.sessionId, `fork-${brain.dev.length - 1}`);
    assert.equal(brain.dev.at(-1)?.fork, null);
    await type(p, CHAT, "fourth");
    assert.equal(brain.dev.at(-1)?.sessionId, "s-dev");
    assert.equal(brain.dev.at(-1)?.fork, null);
  }

  {
    // a fork at the first message has an empty copy and a fresh session
    const { project: p, brain } = setup();
    await type(p, CHAT, "first");
    await type(p, CHAT, "second");
    const forked = await fork(p, CHAT, rowOf(p, CHAT, 0));
    assert.deepEqual(
      p.log.load(forked.channel).map((m) => m.type),
      ["fork"],
    );
    await type(p, forked.channel, "first, edited");
    assert.equal(brain.dev.at(-1)?.sessionId, null);
    assert.equal(brain.dev.at(-1)?.fork, null);
  }

  {
    // a fork of a fork keeps one mark in its title and can fork a copied message again
    const { project: p, brain } = setup();
    for (const text of ["first", "second"]) await type(p, CHAT, text);
    const one = await fork(p, CHAT, rowOf(p, CHAT, 1));
    await type(p, one.channel, "two");
    await type(p, one.channel, "three");
    const two = await fork(p, one.channel, rowOf(p, one.channel, 1)); // "two", which this chat typed itself
    const titles = new Map(p.log.chats([]).map((c) => [c.id, c.title]));
    assert.equal(titles.get(one.channel), "fork: first");
    assert.equal(titles.get(two.channel), "fork: first");
    // "first" was copied into `one`: a fork at it from there is the same point as in the original
    const again = await fork(p, one.channel, rowOf(p, one.channel, 0));
    assert.deepEqual(
      p.log.load(again.channel).map((m) => m.type),
      ["fork"],
    );
    await type(p, two.channel, "two, edited");
    assert.deepEqual(brain.dev.at(-1)?.fork, { at: "t1" }); // the point before "two" in `one`: the copy it began from
  }

  {
    // a fork says once that the open change of its chat stays behind
    const { project: p, brain } = setup();
    brain.writes = { "a.txt": "x\n" };
    await type(p, CHAT, "write it");
    brain.writes = {};
    await type(p, CHAT, "and now?");
    assert.ok(p.changes.files(CHAT).length > 0);
    const forked = await fork(p, CHAT, rowOf(p, CHAT, 1));
    const notes = p.log
      .load(forked.channel)
      .filter((m) => m.type === "notify")
      .map((m) => m.type === "notify" && m.text);
    assert.equal(notes.length, 1);
    assert.match(String(notes[0]), /not the work tree/);
    assert.equal(p.changes.files(forked.channel).length, 0); // the change is not taken over
    const first = await fork(p, CHAT, rowOf(p, CHAT, 0)); // a fork before the change: it is still open in the original
    assert.equal(p.log.load(first.channel).filter((m) => m.type === "notify").length, 1);
  }

  {
    // new in a fork drops the copy it had not started from
    const { project: p, brain } = setup();
    for (const text of ["first", "second"]) await type(p, CHAT, text);
    const forked = await fork(p, CHAT, rowOf(p, CHAT, 1));
    p.context.new(forked.channel);
    await type(p, forked.channel, "fresh");
    assert.equal(brain.dev.at(-1)?.sessionId, null);
    assert.equal(brain.dev.at(-1)?.fork, null);
  }

  {
    // clear forgets what a chat could be forked from
    const { project: p } = setup();
    for (const text of ["first", "second"]) await type(p, CHAT, text);
    const row = rowOf(p, CHAT, 1);
    p.context.clear(CHAT);
    await assert.rejects(fork(p, CHAT, row), ForkRefused);
  }
});

test("test_the_fork_command_and_route_fork_from_a_message_and_refuse_what_cannot_be_forked", async () => {
  {
    // the fork command forks from the nth message back and the route refuses what cannot
    const { project: p, brain } = setup();
    const server = await startServer(personalApp(tmpDir(), brain).app);
    try {
      // the command, typed in the web chat
      for (const text of ["first", "second", "third"]) await type(p, CHAT, text);
      const out: string[] = [];
      const run = (text: string) =>
        p.commands.run(text, { ...WEB_OWNER_CALL, chat: CHAT, say: async (t) => void out.push(t) });
      await run("/fork 2");
      await run("/fork 9");
      await run("/fork zero");
      assert.match(
        out[0] ?? "",
        /^forked into web:[0-9a-f]{8}: the conversation as it was before "second"/,
      );
      assert.match(out[1] ?? "", /no message 9 back/);
      assert.match(out[2] ?? "", /^\/fork \[<n>\]/);
      assert.equal(p.log.chats([]).filter((c) => c.title === "fork: first").length, 1);
    } finally {
      await server.close();
    }
  }

  {
    // the fork route answers the new channel and refuses a message it cannot fork
    const dir = realpathSync.native(tmpDir());
    const brain = new Dev();
    const { app, project: p } = personalApp(dir, brain);
    const server = await startServer(app);
    try {
      for (const text of ["first", "second"]) await type(p, CHAT, text);
      const ask = (message: unknown) =>
        fetch(`${server.url}/api/chats/fork`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ channel: CHAT, message }),
        });
      const ok = await ask(rowOf(p, CHAT, 1));
      assert.equal(ok.status, 200);
      const body = await json(ok);
      assert.equal(body.text, "second");
      assert.match(body.channel, /^web:[0-9a-f]{8}$/);
      const noPoint = await ask(999);
      assert.equal(noPoint.status, 409);
      assert.match((await json(noPoint)).error, /not a message of yours/);
      assert.equal((await ask("one")).status, 400);
    } finally {
      await server.close();
    }
  }
});

// --- /btw ---------------------------------------------------------------------------------------

test("test_the_btw_command_asks_on_the_side_and_without_a_question_says_how", async () => {
  {
    // btw without a question says how to use it and asks nothing
    const { project: p, brain } = setup();
    await p.commands.run("/btw", { ...WEB_OWNER_CALL, chat: CHAT });
    await p.background.waitIdle();
    const note = p.log.load(CHAT).find((m) => m.type === "notify");
    assert.ok(note?.type === "notify");
    assert.match(note.text, /^\/btw <question>/);
    assert.equal(brain.side.length, 0);
  }

  {
    // the btw command asks on the side and answers as an aside
    const { project: p, brain } = setup();
    await type(p, CHAT, "one");
    await p.commands.run("/btw is it done?", { ...WEB_OWNER_CALL, chat: CHAT });
    await p.background.waitIdle();
    assert.equal(brain.side.length, 1);
    assert.match(brain.side[0]?.instruction ?? "", /^is it done\?$/);
    const asides = p.log.load(CHAT).filter((m) => m.type === "notify" && m.aside);
    assert.equal(asides.length, 1);
  }
});

test("test_a_side_question_runs_on_a_copy_of_the_session_or_the_recent_lines_and_never_waits_for_the_turn", async () => {
  {
    // a side question does not wait for the running turn and leaves the session alone
    const { project: p, brain, repo } = setup();
    await type(p, CHAT, "one");
    const held = Promise.withResolvers<void>();
    brain.hold = held.promise;
    const turn = steer(p, CHAT, "two");
    await eventually(() => brain.dev.length === 2);

    await p.lobby.aside(CHAT, "what does two do?").promise; // answered while the turn is still running
    assert.ok(p.lobby.running(CHAT));
    const [side] = brain.side;
    assert.ok(side);
    assert.deepEqual(side.tools, ["Read", "Glob", "Grep"]);
    assert.equal(side.sessionId, "s-dev"); // a copy of the developer's session as it stands
    assert.deepEqual(side.fork, { at: null });
    assert.deepEqual([side.functions, side.subagents, side.afterEdits], [[], [], []]);
    assert.equal(side.beforeWrite, null);
    assert.equal(side.watchShell, null);
    assert.equal(side.canUseTool, null);
    assert.equal(side.steers, null);
    assert.ok(side.maxCalls <= 10 && side.maxBudgetUsd <= 0.25);
    assert.equal(side.cwd, repo);

    const aside = p.log.load(CHAT).find((m) => m.type === "notify" && m.aside);
    assert.ok(aside?.type === "notify");
    assert.match(aside.text, /^btw: what does two do\?\n\nside answer\n\n\(\$0\.010\)$/);

    held.resolve();
    if (!turn.told) await turn.turn.promise;
    brain.hold = null;
    await type(p, CHAT, "three");
    // the developer's session is the one its own runs made; nothing it is sent mentions the question
    assert.equal(brain.dev.at(-1)?.sessionId, "s-dev");
    assert.equal(brain.dev.at(-1)?.fork, null);
    assert.ok(brain.dev.every((r) => !r.instruction.includes("what does two do")));
    assert.ok(!p.log.said(CHAT).includes("what does two do"));
  }

  {
    // a side question with no session reads the chats recent lines
    const { project: p, brain } = setup();
    await type(p, CHAT, "one");
    p.context.new(CHAT); // history stays, the session does not
    await p.lobby.aside(CHAT, "what did I ask?").promise;
    const [side] = brain.side;
    assert.equal(side?.sessionId, null);
    assert.equal(side?.fork, null);
    assert.match(
      side?.instruction ?? "",
      /Human: one\n\nDeveloper: reply 1[\s\S]*what did I ask\?$/,
    );
  }

  {
    // a side question of a session of another provider reads the recent lines too
    const { project: p, brain } = setup();
    brain.session = "openai:thread-1";
    brain.tails = false;
    await type(p, CHAT, "one");
    await p.lobby.aside(CHAT, "q").promise;
    assert.equal(brain.side[0]?.sessionId, null);
    assert.match(brain.side[0]?.instruction ?? "", /Human: one/);
  }

  {
    // a guest may ask a side question that runs cheap and confined to the repo
    const { project: p, brain, repo } = setup();
    await type(p, CHAT, "owner's turn");
    await p.lobby.aside(CHAT, "q", { seat: "guest" }).promise;
    const [side] = brain.side;
    assert.ok(side);
    assert.equal(side.model, "haiku");
    assert.equal(side.readRoot, repo);
    assert.equal(side.sessionId, null); // the guest's own conversation has none: never the owner's
    assert.deepEqual(side.tools, ["Read", "Glob", "Grep"]);
  }
});
