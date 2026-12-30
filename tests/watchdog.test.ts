import assert from "node:assert/strict";
import { test } from "node:test";
import { IT_DEPARTMENT } from "../src/agents/roster.ts";
import { BrainError, FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Approvals } from "../src/chat/approvals.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { Steering } from "../src/chat/steering.ts";
import { steerText } from "../src/chat/watchdog.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  type Steer,
  type TraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { lobbyDependencies, newLobby, personalApp, temporaryFolder } from "./support/helpers.ts";

const CHAT = "web:wd";
const ROUTE: Record<string, string | boolean> = {
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

interface Look {
  severity: string;
  note?: string;
  cost?: number;
}

const use = (trace: TraceListener, step: number): void =>
  trace(
    newTraceEvent({ kind: "tool_use", text: `Read f${step}.ts`, tool: "Read", call: `c${step}` }),
  );
const done = (trace: TraceListener, step: number): void =>
  trace(newTraceEvent({ kind: "tool_result", text: "ok", tool: "Read", call: `c${step}` }));
const write = (trace: TraceListener, step: number): void =>
  trace(
    newTraceEvent({
      kind: "diff",
      text: `+changed line ${step}`,
      tool: "Edit",
      call: `w${step}`,
      input: { file: `f${step}.ts` },
    }),
  );
const read = (trace: TraceListener, step: number): void => {
  use(trace, step);
  done(trace, step);
};
const edit = (trace: TraceListener, step: number): void => {
  use(trace, 100 + step);
  write(trace, step);
};

function eachStep(
  trace: TraceListener,
  act: (trace: TraceListener, step: number) => void,
  { from, last }: { from: number; last: number },
): void {
  for (let step = from; step <= last; step++) act(trace, step);
}

const tick = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

class Scene extends FakeBrain {
  script: (request: BrainRequest, trace: TraceListener) => Promise<void> =
    async (): Promise<void> => {};
  looks: Look[] = [{ severity: "none" }];
  readonly reviews: BrainRequest[] = [];
  gate: Promise<void> | null = null;
  broken = false;
  developers = 0;
  private answered = 0;

  async reviewed(wanted: number): Promise<void> {
    for (let i = 0; i < 500 && this.answered < wanted; i++) await tick();
    for (let i = 0; i < 20; i++) await tick();
  }

  async steered(request: BrainRequest): Promise<Steer | null> {
    const wait = new AbortController();
    const got = request.live.steers?.(wait.signal).catch(() => null) ?? Promise.resolve(null);
    const none = tick()
      .then(() => tick())
      .then(() => tick());
    const first = await Promise.race([got, none.then(() => null)]);
    wait.abort();
    return first;
  }

  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
    const properties = request.outputSchema?.properties as Record<string, unknown> | undefined;
    if (properties !== undefined && "severity" in properties) return await this.review(request);
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    this.developers += 1;
    await this.script(request, trace ?? ((): void => {}));
    return newBrainResult({ sessionId: "s-dev", text: "done", costUsd: 0.5 });
  }

  private async review(request: BrainRequest): Promise<BrainResult> {
    this.reviews.push(request);
    await this.gate;
    if (this.broken) throw new BrainError("the reviewer is down");
    const look = this.looks[Math.min(this.reviews.length, this.looks.length) - 1];
    this.answered += 1;
    return newBrainResult({
      sessionId: "s-wd",
      text: "",
      structured: { severity: look.severity, note: look.note ?? "" },
      costUsd: look.cost ?? 0.01,
    });
  }
}

interface Scenario {
  brain: Scene;
  human: FakeChatHumans;
  sessions: InMemorySessionStore;
  lobby: ReturnType<typeof newLobby>;
  steering: Steering;
  run(options?: { seat?: "guest" }): Promise<void>;
  traced: TraceEvent[];
  orch: Orchestrator;
}

function setup(isOn: boolean): Scenario {
  const brain = new Scene();
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const deps = lobbyDependencies();
  deps.settings.setWatchdog(isOn ? "haiku" : null);
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    null,
    lobbyDependencies(),
  );
  const traced: TraceEvent[] = [];
  const approvals = new Approvals(human);
  const steering = new Steering(human, approvals);
  const lobby = newLobby(orch, brain, sessions, human, {
    ...deps,
    steering,
    approvals,
    cwd: temporaryFolder(),
    onTrace: (_chat: string, _role: string, event: TraceEvent): void => void traced.push(event),
  });
  const run = async (options: { seat?: "guest" } = {}): Promise<void> => {
    await lobby.say("fix the bug", { chat: CHAT, ...options }).promise;
    await orch.background.waitIdle();
  };
  return { brain, human, sessions, lobby, steering, run, traced, orch };
}

test("test_a_review_is_steered_to_the_developer_by_its_severity_and_never_handed_back_as_the_humans", async () => {
  await (async function aBlockerIsSteeredIntoTheDeveloperLabelledAndRaisedToTheHuman(): Promise<void> {
    const { brain, human, sessions, steering, run } = setup(true);
    brain.looks = [
      { severity: "blocker", note: "you are deleting src/auth.ts, the request never touched it" },
    ];
    const heard: (Steer | null)[] = [];
    brain.script = async (request: BrainRequest, trace: TraceListener): Promise<void> => {
      edit(trace, 1);
      await brain.reviewed(1);
      heard.push(await brain.steered(request));
    };
    await run();
    const note = "you are deleting src/auth.ts, the request never touched it";
    assert.deepEqual(human.watchdogs, [[CHAT, "blocker", note]]);
    assert.equal(heard[0]?.text, steerText("blocker", note));
    assert.match(heard[0]?.text ?? "", /^\[watchdog, blocker\] /);
    const [review] = brain.reviews;
    assert.equal(review.model, "haiku");
    assert.deepEqual(review.access.tools, []);
    assert.equal(review.claudeCode, false);
    assert.match(review.instruction, /fix the bug/);
    assert.match(review.instruction, /diff of f1\.ts:\n\+changed line 1/);
    assert.equal(sessions.get(CHAT, "watchdog"), "s-wd");
    assert.deepEqual(steering.unread(CHAT), []);
  })();

  await (async function aConcernIsSaidToTheHumanAndSteeredWhileANitReachesOnlyTheHuman(): Promise<void> {
    const { brain, human, run } = setup(true);
    brain.looks = [
      { severity: "nit", note: "f1.ts has a stray blank line" },
      { severity: "concern", note: "the request asked for f2.ts only" },
    ];
    const heard: (string | null)[] = [];
    brain.script = async (request: BrainRequest, trace: TraceListener): Promise<void> => {
      edit(trace, 1);
      await brain.reviewed(1);
      heard.push((await brain.steered(request))?.text ?? null);
      edit(trace, 2);
      await brain.reviewed(2);
      heard.push((await brain.steered(request))?.text ?? null);
    };
    await run();
    assert.deepEqual(human.watchdogs, [
      [CHAT, "nit", "f1.ts has a stray blank line"],
      [CHAT, "concern", "the request asked for f2.ts only"],
    ]);
    assert.deepEqual(heard, [null, steerText("concern", "the request asked for f2.ts only")]);
  })();

  await (async function aNoneSaysNothingToAnyone(): Promise<void> {
    const { brain, human, run } = setup(true);
    const heard: (Steer | null)[] = [];
    brain.script = async (request: BrainRequest, trace: TraceListener): Promise<void> => {
      edit(trace, 1);
      await brain.reviewed(1);
      heard.push(await brain.steered(request));
    };
    await run();
    assert.equal(brain.reviews.length, 1);
    assert.deepEqual(human.watchdogs, []);
    assert.deepEqual(heard, [null]);
  })();

  await (async function aSteerIsNeverHandedBackAsTheHumansAndStartsNoTurnOfItsOwn(): Promise<void> {
    const { brain, human, steering, run } = setup(true);
    brain.looks = [{ severity: "concern", note: "check the callers" }];
    const back: unknown[][] = [];
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      edit(trace, 1);
      await brain.reviewed(1);
      back.push(steering.unread(CHAT));
    };
    await run();
    assert.deepEqual(back, [[]]);
    assert.equal(brain.developers, 1, "the unread note was not carried into a second turn");
    assert.deepEqual(human.read, [], "and no steer was reported read: it was not the human's");
  })();

  await (async function afterASteerTheNextLookWaitsForTheDevelopersNextToolCall(): Promise<void> {
    const { brain, run } = setup(true);
    brain.looks = [{ severity: "concern", note: "slow down" }, { severity: "none" }];
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      edit(trace, 1);
      await brain.reviewed(1);
      write(trace, 2);
      done(trace, 2);
      for (let i = 0; i < 20; i++) await tick();
      assert.equal(brain.reviews.length, 1);
      edit(trace, 3);
      await brain.reviewed(2);
    };
    await run();
    assert.equal(brain.reviews.length, 2);
  })();
});

test("test_a_look_needs_a_tool_call_a_write_or_six_results_and_is_capped_by_money_count_and_flight", async () => {
  await (async function aLookNeedsAToolCallSinceTheLastAndAWriteOrSixResults(): Promise<void> {
    const { brain, run } = setup(true);
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      eachStep(trace, done, { from: 1, last: 8 });
      eachStep(trace, read, { from: 9, last: 13 });
      for (let i = 0; i < 20; i++) await tick();
      assert.equal(brain.reviews.length, 1, "the first call came with results to make six");
      eachStep(trace, done, { from: 14, last: 30 });
      for (let i = 0; i < 20; i++) await tick();
      assert.equal(brain.reviews.length, 1);
      read(trace, 31);
      eachStep(trace, read, { from: 32, last: 36 });
      await brain.reviewed(2);
    };
    await run();
    assert.equal(brain.reviews.length, 2);
  })();

  await (async function fiveToolResultsWithoutAWriteAreNotEnoughForALook(): Promise<void> {
    const { brain, run } = setup(true);
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      eachStep(trace, read, { from: 1, last: 5 });
    };
    await run();
    assert.equal(brain.reviews.length, 0);
  })();

  await (async function theMoneyCapStopsTheReviewsOfATurn(): Promise<void> {
    const { brain, run } = setup(true);
    brain.looks = [{ severity: "none", cost: 0.06 }];
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      for (let step = 1; step <= 6; step++) {
        edit(trace, step);
        await brain.reviewed(step);
      }
    };
    await run();
    assert.equal(brain.reviews.length, 2, "$0.12 spent: past the $0.10 cap");
  })();

  await (async function aTurnGetsAtMostSixReviews(): Promise<void> {
    const { brain, run } = setup(true);
    brain.looks = [{ severity: "none", cost: 0 }];
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      for (let step = 1; step <= 9; step++) {
        edit(trace, step);
        await brain.reviewed(Math.min(step, 6));
      }
    };
    await run();
    assert.equal(brain.reviews.length, 6);
  })();

  await (async function onlyOneReviewIsInFlightAtATime(): Promise<void> {
    const { brain, run } = setup(true);
    const open = Promise.withResolvers<void>();
    brain.gate = open.promise;
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      for (let step = 1; step <= 5; step++) edit(trace, step);
      for (let i = 0; i < 20; i++) await tick();
      assert.equal(brain.reviews.length, 1);
      open.resolve();
      await brain.reviewed(1);
    };
    await run();
    assert.equal(brain.reviews.length, 1);
  })();
});

test("test_the_watchdog_is_off_by_default_and_the_setting_turns_it_on_with_a_model_and_back_off", async () => {
  await (async function theWatchdogIsOffByDefaultAndAsksForNoReview(): Promise<void> {
    const { brain, human, run } = setup(false);
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      for (let step = 1; step <= 14; step++) {
        read(trace, step);
        edit(trace, step);
      }
    };
    await run();
    assert.equal(brain.reviews.length, 0);
    assert.deepEqual(human.watchdogs, []);
  })();

  await (async function settingsWatchdogTurnsItOnWithAModelAndBackOff(): Promise<void> {
    const { project } = personalApp(temporaryFolder(), new FakeBrain());
    const typed = async (text: string): Promise<string> => {
      const out: string[] = [];
      await project.commands.run(text, {
        chat: "",
        kit: null,
        admin: true,
        via: "web",
        say: async (said: string) => void out.push(said),
      });
      return out.join("\n");
    };
    assert.equal(project.settings.watchdog(), null);
    assert.match(
      await typed("/settings watchdog on"),
      /watchdog: reviews the developer's turns on haiku/,
    );
    assert.equal(project.settings.watchdog(), "haiku");
    await typed("/settings watchdog on sonnet");
    assert.equal(project.settings.watchdog(), "sonnet");
    await typed("/settings watchdog on");
    assert.equal(project.settings.watchdog(), "sonnet");
    assert.match(
      await typed("/settings watchdog maybe"),
      /^usage: \/settings watchdog on \[model\] \| off/,
    );
    assert.equal(project.settings.watchdog(), "sonnet", "the refusal set nothing");
    assert.doesNotMatch(await typed("/settings watchdog off"), /watchdog/);
    assert.equal(project.settings.watchdog(), null);
  })();
});

test("test_a_review_that_ends_late_fails_costs_or_is_a_guests_is_dropped_charged_or_never_made", async (context) => {
  await (async function theAnswerOfAReviewStillRunningWhenTheTurnEndsIsDropped(): Promise<void> {
    const { brain, human, lobby, orch, traced } = setup(true);
    const open = Promise.withResolvers<void>();
    brain.gate = open.promise;
    brain.looks = [{ severity: "blocker", note: "too late", cost: 0.04 }];
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      edit(trace, 1);
      for (let i = 0; i < 10; i++) await tick();
    };
    await lobby.say("fix the bug", { chat: CHAT }).promise;
    assert.equal(brain.reviews.length, 1);
    open.resolve();
    await orch.background.waitIdle();
    assert.deepEqual(human.watchdogs, []);
    assert.equal(traced.filter((event) => event.kind === "result").length, 0);
  })();

  await (async function theReviewsCostIsAddedToTheTurnsCostLine(): Promise<void> {
    const { brain, traced, run } = setup(true);
    brain.looks = [{ severity: "none", cost: 0.03 }];
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      edit(trace, 1);
      await brain.reviewed(1);
      const own = { costUsd: 0.5, tokens: 1000, durationMs: 2000 };
      trace(newTraceEvent({ kind: "result", text: "$0.500  1.0k tok  2s", input: own }));
      trace(newTraceEvent({ kind: "result", text: "$0.500  1.0k tok  2s", input: own }));
    };
    await run();
    const [first, second] = traced.filter((event) => event.kind === "result");
    assert.equal((first.input as { costUsd: number }).costUsd, 0.53);
    assert.equal(first.text, "$0.530  1.0k tok  2s");
    assert.equal((second.input as { costUsd: number }).costUsd, 0.5, "billed once");
  })();

  await (async function aGuestsTurnIsNotWatched(): Promise<void> {
    const { brain, human, run } = setup(true);
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      edit(trace, 1);
      for (let i = 0; i < 20; i++) await tick();
    };
    await run({ seat: "guest" });
    assert.equal(brain.reviews.length, 0);
    assert.deepEqual(human.watchdogs, []);
  })();

  await (async function aBlockerIsADatedLineOfTheChatTheBellCanList(): Promise<void> {
    const { project } = personalApp(temporaryFolder(), new FakeBrain());
    const queue = project.channels.subscribe();
    project.channels.watchdog(CHAT, "blocker", "stop");
    const msg = await queue.get();
    assert.equal(msg.type, "notify");
    if (msg.type !== "notify") return;
    assert.deepEqual(
      [msg.channel, msg.text, msg.watchdog, typeof msg.at, typeof msg.id],
      [CHAT, "watchdog (blocker): stop", "blocker", "number", "number"],
    );
  })();

  await (async function aFailedReviewIsDroppedAndTheTurnStillEndsWell(): Promise<void> {
    const { brain, human, run } = setup(true);
    const logged: string[] = [];
    context.mock.method(console, "error", (line: string) => void logged.push(line));
    brain.broken = true;
    brain.script = async (_request: BrainRequest, trace: TraceListener): Promise<void> => {
      edit(trace, 1);
      for (let i = 0; i < 20; i++) await tick();
    };
    await run();
    assert.deepEqual(human.watchdogs, []);
    assert.deepEqual(human.notices, [], "the turn did not say it failed");
    assert.equal(brain.developers, 1);
    assert.deepEqual(logged, ["watchdog: a review failed: the reviewer is down"]);
  })();
});
