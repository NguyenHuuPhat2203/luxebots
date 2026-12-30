import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { IT_DEPARTMENT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { ForkRefused } from "../src/chat/context.ts";
import type { Seat } from "../src/chat/seats.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import type { ChannelMessage } from "../src/core/wire.ts";
import { fork, type Project, steer } from "../src/server/project.ts";
import { untilAborted } from "../src/std/aio.ts";
import { eventually } from "./support/hand.ts";
import { personalApp, startServer, temporaryFolder, WEB_OWNER_CALL } from "./support/helpers.ts";

const ROUTE: Readonly<Record<string, string | boolean>> = {
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};
const CHAT = "web:aaaaaaaa";

interface ReplyBody {
  readonly channel: string;
  readonly text: string;
  readonly error: string;
}

const json = async (res: Response): Promise<ReplyBody> => (await res.json()) as ReplyBody;

class Dev extends FakeBrain {
  readonly dev: BrainRequest[] = [];
  readonly side: BrainRequest[] = [];
  session = "s-dev";
  tails = true;
  hold: Promise<void> | null = null;
  writes: Record<string, string> = {};

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode)
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    if (request.systemPrompt.includes("side question")) {
      this.side.push(request);
      return newBrainResult({ sessionId: "s-side", text: "side answer", costUsd: 0.01 });
    }
    this.dev.push(request);
    const count = this.dev.length;
    for (const [rel, text] of Object.entries(this.writes)) {
      const file = path.join(request.cwd, rel);
      request.hooks.beforeWrite?.(file);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    trace?.(newTraceEvent({ kind: "text", text: `reply ${count}` }));
    if (this.hold) await untilAborted(this.hold, signal);
    const copy = request.session.fork !== null && request.session.sessionId !== null;
    return newBrainResult({
      sessionId: copy ? `fork-${count}` : this.session,
      text: `reply ${count}`,
      tail: this.tails ? `t${count}` : null,
    });
  }
}

function setup(): { project: Project; brain: Dev; repo: string } {
  const dir = realpathSync.native(temporaryFolder());
  const brain = new Dev();
  const { project, repo } = personalApp(dir, brain);
  return { project, brain, repo };
}

async function type(project: Project, chat: string, text: string, seat?: Seat): Promise<void> {
  const sent = steer(project, chat, text, { seat });
  assert.equal(sent.told, false);
  await sent.turn.promise;
}

const humans = (project: Project, chat: string): ChannelMessage[] =>
  project.log.load(chat).filter((m) => m.type === "human");
const rowOf = (project: Project, chat: string, count: number): number => {
  const id = humans(project, chat)[count]?.id;
  assert.ok(id !== undefined);
  return id;
};
const said = (project: Project, chat: string): (string | false)[] =>
  humans(project, chat).map((m) => m.type === "human" && m.text);

async function aMessageWithNoKeptPointCannotBeForked(): Promise<void> {
  const { project, brain } = setup();
  project.channels.human(CHAT, "old");
  await type(project, CHAT, "first");
  brain.hold = Promise.withResolvers<void>().promise;
  const running = steer(project, CHAT, "second");
  await eventually(() => brain.dev.length === 2);
  const told = steer(project, CHAT, "told meanwhile");
  assert.equal(told.told, true, "read inside the turn that was running: it begins nothing");
  project.lobby.stop(CHAT);
  await (running.told ? undefined : running.turn.promise.catch(() => undefined));
  brain.hold = null;
  const refused = (row: number): Promise<void> =>
    assert.rejects(fork(project, CHAT, row), ForkRefused);
  await refused(rowOf(project, CHAT, 0));
  await refused(rowOf(project, CHAT, 3));
  await refused(999);
  const note = project.log.load(CHAT).find((m) => m.type === "notify");
  await refused(note?.id ?? -1);
  assert.ok(
    (await fork(project, CHAT, rowOf(project, CHAT, 2))).channel,
    '"second" began a run, which a stop cut off',
  );
}

async function aStoppedTurnLeavesTheNextMessageUnforkableUntilATurnFinishes(): Promise<void> {
  const { project, brain } = setup();
  await type(project, CHAT, "one");
  brain.hold = Promise.withResolvers<void>().promise;
  const cut = steer(project, CHAT, "two");
  await eventually(() => brain.dev.length === 2);
  project.lobby.stop(CHAT);
  if (!cut.told) await cut.turn.promise.catch(() => undefined);
  brain.hold = null;
  await type(project, CHAT, "three");
  await type(project, CHAT, "four");
  await assert.rejects(fork(project, CHAT, rowOf(project, CHAT, 2)), /cannot be forked/);
  assert.ok((await fork(project, CHAT, rowOf(project, CHAT, 3))).channel);
}

async function aChatWhoseDeveloperRanOnAnotherProviderCannotBeForked(): Promise<void> {
  const { project, brain } = setup();
  brain.session = "openai:thread-1";
  brain.tails = false;
  await type(project, CHAT, "first");
  await type(project, CHAT, "second");
  await assert.rejects(fork(project, CHAT, rowOf(project, CHAT, 1)), /another provider/);
  assert.ok(
    (await fork(project, CHAT, rowOf(project, CHAT, 0))).channel,
    "before any session: fresh, on any provider",
  );
}

async function onlyWebAndTerminalChatsAndNeverAGuestsMessageCanBeForked(): Promise<void> {
  const { project } = setup();
  await type(project, "telegram:7", "hello");
  await assert.rejects(
    fork(project, "telegram:7", rowOf(project, "telegram:7", 0)),
    /web or terminal/,
  );
  await type(project, "tui:aaaaaaaa", "hello");
  assert.ok(
    (await fork(project, "tui:aaaaaaaa", rowOf(project, "tui:aaaaaaaa", 0))).channel.startsWith(
      "tui:",
    ),
  );
  await type(project, "web:bbbbbbbb", "hello", "guest");
  await assert.rejects(
    fork(project, "web:bbbbbbbb", rowOf(project, "web:bbbbbbbb", 0)),
    /cannot be forked/,
  );
}

test("test_a_message_that_has_no_kept_point_or_ran_on_another_provider_or_is_a_guests_cannot_be_forked", async () => {
  await aMessageWithNoKeptPointCannotBeForked();

  await aStoppedTurnLeavesTheNextMessageUnforkableUntilATurnFinishes();

  await aChatWhoseDeveloperRanOnAnotherProviderCannotBeForked();

  await onlyWebAndTerminalChatsAndNeverAGuestsMessageCanBeForked();
});

async function aForkContinuesACopyOfTheSessionAsItStoodBeforeThePickedMessage(): Promise<void> {
  const { project, brain } = setup();
  for (const text of ["first", "second", "third"]) await type(project, CHAT, text);
  assert.deepEqual(
    brain.dev.map((r) => r.session.sessionId),
    [null, "s-dev", "s-dev"],
  );
  const before = project.log.load(CHAT);

  const forked = await fork(project, CHAT, rowOf(project, CHAT, 1));
  assert.match(forked.channel, /^web:[0-9a-f]{8}$/);
  assert.equal(forked.text, "second");
  const log = project.log.load(forked.channel);
  assert.equal(log[0]?.type, "fork");
  assert.deepEqual(said(project, forked.channel), ["first"]);
  const spoken = log.map((m) => ("text" in m ? m.text : ""));
  assert.ok(spoken.includes("reply 1") && !spoken.includes("reply 2"));
  assert.ok(log.every((m) => m.channel === forked.channel));
  assert.deepEqual(project.log.load(CHAT), before, "the original is untouched");

  await type(project, forked.channel, "second, edited");
  const first = brain.dev.at(-1);
  assert.equal(first?.session.sessionId, "s-dev");
  assert.deepEqual(first?.session.fork, { at: "t1" });
  await type(project, forked.channel, "after it");
  assert.equal(brain.dev.at(-1)?.session.sessionId, `fork-${brain.dev.length - 1}`);
  assert.equal(brain.dev.at(-1)?.session.fork, null);
  await type(project, CHAT, "fourth");
  assert.equal(brain.dev.at(-1)?.session.sessionId, "s-dev");
  assert.equal(brain.dev.at(-1)?.session.fork, null);
}

async function aForkAtTheFirstMessageHasAnEmptyCopyAndAFreshSession(): Promise<void> {
  const { project, brain } = setup();
  await type(project, CHAT, "first");
  await type(project, CHAT, "second");
  const forked = await fork(project, CHAT, rowOf(project, CHAT, 0));
  assert.deepEqual(
    project.log.load(forked.channel).map((m) => m.type),
    ["fork"],
  );
  await type(project, forked.channel, "first, edited");
  assert.equal(brain.dev.at(-1)?.session.sessionId, null);
  assert.equal(brain.dev.at(-1)?.session.fork, null);
}

async function aForkOfAForkKeepsOneMarkInItsTitleAndCanForkACopiedMessageAgain(): Promise<void> {
  const { project, brain } = setup();
  for (const text of ["first", "second"]) await type(project, CHAT, text);
  const one = await fork(project, CHAT, rowOf(project, CHAT, 1));
  await type(project, one.channel, "two");
  await type(project, one.channel, "three");
  const two = await fork(project, one.channel, rowOf(project, one.channel, 1));
  const titles = new Map(project.log.chats([]).map((c) => [c.id, c.title]));
  assert.equal(titles.get(one.channel), "fork: first");
  assert.equal(titles.get(two.channel), "fork: first");
  const again = await fork(project, one.channel, rowOf(project, one.channel, 0));
  assert.deepEqual(
    project.log.load(again.channel).map((m) => m.type),
    ["fork"],
  );
  await type(project, two.channel, "two, edited");
  assert.deepEqual(
    brain.dev.at(-1)?.session.fork,
    { at: "t1" },
    'the point before "two" in `one`: the copy it began from',
  );
}

async function aForkSaysOnceThatTheOpenChangeOfItsChatStaysBehind(): Promise<void> {
  const { project, brain } = setup();
  brain.writes = { "a.txt": "x\n" };
  await type(project, CHAT, "write it");
  brain.writes = {};
  await type(project, CHAT, "and now?");
  assert.ok(project.changes.files(CHAT).length > 0);
  const forked = await fork(project, CHAT, rowOf(project, CHAT, 1));
  const notes = project.log
    .load(forked.channel)
    .filter((m) => m.type === "notify")
    .map((m) => m.type === "notify" && m.text);
  assert.equal(notes.length, 1);
  assert.match(String(notes[0]), /not the work tree/);
  assert.equal(project.changes.files(forked.channel).length, 0, "the change is not taken over");
  const first = await fork(project, CHAT, rowOf(project, CHAT, 0));
  assert.equal(project.log.load(first.channel).filter((m) => m.type === "notify").length, 1);
}

async function newInAForkDropsTheCopyItHadNotStartedFrom(): Promise<void> {
  const { project, brain } = setup();
  for (const text of ["first", "second"]) await type(project, CHAT, text);
  const forked = await fork(project, CHAT, rowOf(project, CHAT, 1));
  project.context.new(forked.channel);
  await type(project, forked.channel, "fresh");
  assert.equal(brain.dev.at(-1)?.session.sessionId, null);
  assert.equal(brain.dev.at(-1)?.session.fork, null);
}

async function clearForgetsWhatAChatCouldBeForkedFrom(): Promise<void> {
  const { project } = setup();
  for (const text of ["first", "second"]) await type(project, CHAT, text);
  const row = rowOf(project, CHAT, 1);
  project.context.clear(CHAT);
  await assert.rejects(fork(project, CHAT, row), ForkRefused);
}

test("test_a_fork_continues_a_copy_of_the_session_as_it_stood_before_the_picked_message", async () => {
  await aForkContinuesACopyOfTheSessionAsItStoodBeforeThePickedMessage();

  await aForkAtTheFirstMessageHasAnEmptyCopyAndAFreshSession();

  await aForkOfAForkKeepsOneMarkInItsTitleAndCanForkACopiedMessageAgain();

  await aForkSaysOnceThatTheOpenChangeOfItsChatStaysBehind();

  await newInAForkDropsTheCopyItHadNotStartedFrom();

  await clearForgetsWhatAChatCouldBeForkedFrom();
});

async function theForkCommandForksFromTheNthMessageBackAndTheRouteRefusesWhatCannot(): Promise<void> {
  const { project, brain } = setup();
  const server = await startServer(personalApp(temporaryFolder(), brain).app);
  try {
    for (const text of ["first", "second", "third"]) await type(project, CHAT, text);
    const out: string[] = [];
    const run = (text: string): Promise<boolean> =>
      project.commands.run(text, {
        ...WEB_OWNER_CALL,
        chat: CHAT,
        say: async (answer: string): Promise<void> => void out.push(answer),
      });
    await run("/fork 2");
    await run("/fork 9");
    await run("/fork zero");
    assert.match(
      out[0] ?? "",
      /^forked into web:[0-9a-f]{8}: the conversation as it was before "second"/,
    );
    assert.match(out[1] ?? "", /no message 9 back/);
    assert.match(out[2] ?? "", /^\/fork \[<n>\]/);
    assert.equal(project.log.chats([]).filter((c) => c.title === "fork: first").length, 1);
  } finally {
    await server.close();
  }
}

async function theForkRouteAnswersTheNewChannelAndRefusesAMessageItCannotFork(): Promise<void> {
  const dir = realpathSync.native(temporaryFolder());
  const brain = new Dev();
  const { app, project } = personalApp(dir, brain);
  const server = await startServer(app);
  try {
    for (const text of ["first", "second"]) await type(project, CHAT, text);
    const ask = (message: unknown): Promise<Response> =>
      fetch(`${server.url}/api/chats/fork`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel: CHAT, message }),
      });
    const ok = await ask(rowOf(project, CHAT, 1));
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

test("test_the_fork_command_and_route_fork_from_a_message_and_refuse_what_cannot_be_forked", async () => {
  await theForkCommandForksFromTheNthMessageBackAndTheRouteRefusesWhatCannot();

  await theForkRouteAnswersTheNewChannelAndRefusesAMessageItCannotFork();
});

async function btwWithoutAQuestionSaysHowToUseItAndAsksNothing(): Promise<void> {
  const { project, brain } = setup();
  await project.commands.run("/btw", { ...WEB_OWNER_CALL, chat: CHAT });
  await project.background.waitIdle();
  const note = project.log.load(CHAT).find((m) => m.type === "notify");
  assert.ok(note?.type === "notify");
  assert.match(note.text, /^\/btw <question>/);
  assert.equal(brain.side.length, 0);
}

async function theBtwCommandAsksOnTheSideAndAnswersAsAnAside(): Promise<void> {
  const { project, brain } = setup();
  await type(project, CHAT, "one");
  await project.commands.run("/btw is it done?", { ...WEB_OWNER_CALL, chat: CHAT });
  await project.background.waitIdle();
  assert.equal(brain.side.length, 1);
  assert.match(brain.side[0]?.instruction ?? "", /^is it done\?$/);
  const asides = project.log.load(CHAT).filter((m) => m.type === "notify" && m.aside);
  assert.equal(asides.length, 1);
}

test("test_the_btw_command_asks_on_the_side_and_without_a_question_says_how", async () => {
  await btwWithoutAQuestionSaysHowToUseItAndAsksNothing();

  await theBtwCommandAsksOnTheSideAndAnswersAsAnAside();
});

async function aSideQuestionDoesNotWaitForTheRunningTurnAndLeavesTheSessionAlone(): Promise<void> {
  const { project, brain, repo } = setup();
  await type(project, CHAT, "one");
  const held = Promise.withResolvers<void>();
  brain.hold = held.promise;
  const turn = steer(project, CHAT, "two");
  await eventually(() => brain.dev.length === 2);

  await project.lobby.aside(CHAT, "what does two do?").promise;
  assert.ok(project.lobby.running(CHAT));
  const [side] = brain.side;
  assert.ok(side);
  assert.deepEqual(side.access.tools, ["Read", "Glob", "Grep"]);
  assert.equal(side.session.sessionId, "s-dev", "a copy of the developer's session as it stands");
  assert.deepEqual(side.session.fork, { at: null });
  assert.deepEqual(
    [side.access.functions, side.access.subagents, side.hooks.afterEdits],
    [[], [], []],
  );
  assert.equal(side.hooks.beforeWrite, null);
  assert.equal(side.hooks.watchShell, null);
  assert.equal(side.access.canUseTool, null);
  assert.equal(side.live.steers, null);
  assert.ok(side.limits.maxCalls <= 10 && side.limits.maxBudgetUsd <= 0.25);
  assert.equal(side.cwd, repo);

  const aside = project.log.load(CHAT).find((m) => m.type === "notify" && m.aside);
  assert.ok(aside?.type === "notify");
  assert.match(aside.text, /^btw: what does two do\?\n\nside answer\n\n\(\$0\.010\)$/);

  held.resolve();
  if (!turn.told) await turn.turn.promise;
  brain.hold = null;
  await type(project, CHAT, "three");
  assert.equal(brain.dev.at(-1)?.session.sessionId, "s-dev");
  assert.equal(brain.dev.at(-1)?.session.fork, null);
  assert.ok(brain.dev.every((r) => !r.instruction.includes("what does two do")));
  assert.ok(!project.log.said(CHAT).includes("what does two do"));
}

async function aSideQuestionWithNoSessionReadsTheChatsRecentLines(): Promise<void> {
  const { project, brain } = setup();
  await type(project, CHAT, "one");
  project.context.new(CHAT);
  await project.lobby.aside(CHAT, "what did I ask?").promise;
  const [side] = brain.side;
  assert.equal(side?.session.sessionId, null);
  assert.equal(side?.session.fork, null);
  assert.match(side?.instruction ?? "", /Human: one\n\nDeveloper: reply 1[\s\S]*what did I ask\?$/);
}

async function aSideQuestionOfASessionOfAnotherProviderReadsTheRecentLinesToo(): Promise<void> {
  const { project, brain } = setup();
  brain.session = "openai:thread-1";
  brain.tails = false;
  await type(project, CHAT, "one");
  await project.lobby.aside(CHAT, "q").promise;
  assert.equal(brain.side[0]?.session.sessionId, null);
  assert.match(brain.side[0]?.instruction ?? "", /Human: one/);
}

async function aGuestMayAskASideQuestionThatRunsCheapAndConfinedToTheRepo(): Promise<void> {
  const { project, brain, repo } = setup();
  await type(project, CHAT, "owner's turn");
  await project.lobby.aside(CHAT, "q", { seat: "guest" }).promise;
  const [side] = brain.side;
  assert.ok(side);
  assert.equal(side.model, "haiku");
  assert.equal(side.access.readRoot, repo);
  assert.equal(
    side.session.sessionId,
    null,
    "the guest's own conversation has none: never the owner's",
  );
  assert.deepEqual(side.access.tools, ["Read", "Glob", "Grep"]);
}

test("test_a_side_question_runs_on_a_copy_of_the_session_or_the_recent_lines_and_never_waits_for_the_turn", async () => {
  await aSideQuestionDoesNotWaitForTheRunningTurnAndLeavesTheSessionAlone();

  await aSideQuestionWithNoSessionReadsTheChatsRecentLines();

  await aSideQuestionOfASessionOfAnotherProviderReadsTheRecentLinesToo();

  await aGuestMayAskASideQuestionThatRunsCheapAndConfinedToTheRepo();
});
