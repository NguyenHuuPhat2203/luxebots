/**
 * The watchdog: a cheap reviewer of a chat developer's running turn. Each test scripts the
 * developer's trace and the reviewer's answers with a `FakeBrain` and reads what the human, the
 * developer and the cost line were told.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { IT } from "../src/agents/roster.ts";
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
import { lobbyDeps, newLobby, personalApp, tmpDir } from "./support/helpers.ts";

const CHAT = "web:wd";
const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

/** What the reviewer answers at one look. */
interface Look {
  severity: string;
  note?: string;
  cost?: number;
}

const use = (trace: TraceListener, n: number) =>
  trace(newTraceEvent({ kind: "tool_use", text: `Read f${n}.ts`, tool: "Read", call: `c${n}` }));
const done = (trace: TraceListener, n: number) =>
  trace(newTraceEvent({ kind: "tool_result", text: "ok", tool: "Read", call: `c${n}` }));
const write = (trace: TraceListener, n: number) =>
  trace(
    newTraceEvent({
      kind: "diff",
      text: `+changed line ${n}`,
      tool: "Edit",
      call: `w${n}`,
      input: { file: `f${n}.ts` },
    }),
  );
/** A tool call that ends with its result. */
const read = (trace: TraceListener, n: number) => {
  use(trace, n);
  done(trace, n);
};
/** A tool call that writes a file. */
const edit = (trace: TraceListener, n: number) => {
  use(trace, 100 + n);
  write(trace, n);
};

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The developer as a script, and the watchdog's reviews as a queue of answers. */
class Scene extends FakeBrain {
  /** what the developer does in its turn */
  script: (request: BrainRequest, trace: TraceListener) => Promise<void> = async () => {};
  /** the reviewer's answers in order; the last one repeats */
  looks: Look[] = [{ severity: "none" }];
  /** the requests the reviewer got */
  readonly reviews: BrainRequest[] = [];
  /** the reviewer's answers wait for this */
  gate: Promise<void> | null = null;
  /** the reviewer's call fails */
  broken = false;
  /** the developer's turns */
  developers = 0;
  private answered = 0;

  /** The developer waits for the reviewer's `n`th answer and for what the lobby does with it. */
  async reviewed(n: number): Promise<void> {
    for (let i = 0; i < 500 && this.answered < n; i++) await tick();
    for (let i = 0; i < 20; i++) await tick();
  }

  /** The next steer the developer is told, or null when none comes. */
  async steered(request: BrainRequest): Promise<Steer | null> {
    const wait = new AbortController();
    const got = request.steers?.(wait.signal).catch(() => null) ?? Promise.resolve(null);
    const none = tick()
      .then(() => tick())
      .then(() => tick());
    const first = await Promise.race([got, none.then(() => null)]);
    wait.abort();
    return first;
  }

  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
    const props = request.outputSchema?.properties as Record<string, unknown> | undefined;
    if (props !== undefined && "severity" in props) return await this.review(request);
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    this.developers += 1;
    await this.script(request, trace ?? (() => {}));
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

function setup(on: boolean) {
  const brain = new Scene();
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const deps = lobbyDeps();
  deps.settings.setWatchdog(on ? "haiku" : null);
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const traced: TraceEvent[] = [];
  const approvals = new Approvals(human);
  const steering = new Steering(human, approvals);
  const lobby = newLobby(orch, brain, sessions, human, {
    ...deps,
    steering,
    approvals,
    cwd: tmpDir(),
    onTrace: (_chat, _role, ev) => void traced.push(ev),
  });
  const run = async (opts: { seat?: "guest" } = {}) => {
    await lobby.say("fix the bug", { chat: CHAT, ...opts }).promise;
    await orch.background.waitIdle();
  };
  return { brain, human, sessions, lobby, steering, run, traced, orch };
}

test("test_a_review_is_steered_to_the_developer_by_its_severity_and_never_handed_back_as_the_humans", async () => {
  {
    // a blocker is steered into the developer labelled and raised to the human
    const { brain, human, sessions, steering, run } = setup(true);
    brain.looks = [
      { severity: "blocker", note: "you are deleting src/auth.ts, the request never touched it" },
    ];
    const heard: (Steer | null)[] = [];
    brain.script = async (request, trace) => {
      edit(trace, 1);
      await brain.reviewed(1);
      heard.push(await brain.steered(request));
    };
    await run();
    const note = "you are deleting src/auth.ts, the request never touched it";
    assert.deepEqual(human.watchdogs, [[CHAT, "blocker", note]]);
    assert.equal(heard[0]?.text, steerText("blocker", note));
    assert.match(heard[0]?.text ?? "", /^\[watchdog, blocker\] /);
    // the review: its own session per chat, no tools, the model /settings names, what it was shown
    const [review] = brain.reviews;
    assert.equal(review.model, "haiku");
    assert.deepEqual(review.tools, []);
    assert.equal(review.claudeCode, false);
    assert.match(review.instruction, /fix the bug/);
    assert.match(review.instruction, /diff of f1\.ts:\n\+changed line 1/);
    assert.equal(sessions.get(CHAT, "watchdog"), "s-wd");
    assert.deepEqual(steering.unread(CHAT), []);
  }

  {
    // a concern is said to the human and steered while a nit reaches only the human
    const { brain, human, run } = setup(true);
    brain.looks = [
      { severity: "nit", note: "f1.ts has a stray blank line" },
      { severity: "concern", note: "the request asked for f2.ts only" },
    ];
    const heard: (string | null)[] = [];
    brain.script = async (request, trace) => {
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
  }

  {
    // a none says nothing to anyone
    const { brain, human, run } = setup(true);
    const heard: (Steer | null)[] = [];
    brain.script = async (request, trace) => {
      edit(trace, 1);
      await brain.reviewed(1);
      heard.push(await brain.steered(request));
    };
    await run();
    assert.equal(brain.reviews.length, 1);
    assert.deepEqual(human.watchdogs, []);
    assert.deepEqual(heard, [null]);
  }

  {
    // a steer is never handed back as the humans and starts no turn of its own
    const { brain, human, steering, run } = setup(true);
    brain.looks = [{ severity: "concern", note: "check the callers" }];
    const back: unknown[][] = [];
    brain.script = async (_request, trace) => {
      edit(trace, 1);
      await brain.reviewed(1);
      back.push(steering.unread(CHAT)); // a Stop would hand these to the composer
    };
    await run(); // the developer ends without having read the steer
    assert.deepEqual(back, [[]]);
    assert.equal(brain.developers, 1); // the unread note was not carried into a second turn
    assert.deepEqual(human.read, []); // and no steer was reported read: it was not the human's
  }

  {
    // after a steer the next look waits for the developers next tool call
    const { brain, run } = setup(true);
    brain.looks = [{ severity: "concern", note: "slow down" }, { severity: "none" }];
    brain.script = async (_request, trace) => {
      edit(trace, 1);
      await brain.reviewed(1);
      write(trace, 2); // a write with no tool call after the steer
      done(trace, 2);
      for (let i = 0; i < 20; i++) await tick();
      assert.equal(brain.reviews.length, 1);
      edit(trace, 3); // a call, and a write
      await brain.reviewed(2);
    };
    await run();
    assert.equal(brain.reviews.length, 2);
  }
});

test("test_a_look_needs_a_tool_call_a_write_or_six_results_and_is_capped_by_money_count_and_flight", async () => {
  {
    // a look needs a tool call since the last and a write or six results
    const { brain, run } = setup(true);
    brain.script = async (_request, trace) => {
      for (let n = 1; n <= 8; n++) done(trace, n); // results, but no call of its own
      for (let n = 9; n <= 13; n++) read(trace, n);
      for (let i = 0; i < 20; i++) await tick();
      assert.equal(brain.reviews.length, 1); // the first call came with results to make six
      for (let n = 14; n <= 30; n++) done(trace, n); // no new call since that look
      for (let i = 0; i < 20; i++) await tick();
      assert.equal(brain.reviews.length, 1);
      read(trace, 31);
      for (let n = 32; n <= 36; n++) read(trace, n);
      await brain.reviewed(2);
    };
    await run();
    assert.equal(brain.reviews.length, 2);
  }

  {
    // five tool results without a write are not enough for a look
    const { brain, run } = setup(true);
    brain.script = async (_request, trace) => {
      for (let n = 1; n <= 5; n++) read(trace, n);
    };
    await run();
    assert.equal(brain.reviews.length, 0);
  }

  {
    // the money cap stops the reviews of a turn
    const { brain, run } = setup(true);
    brain.looks = [{ severity: "none", cost: 0.06 }];
    brain.script = async (_request, trace) => {
      for (let n = 1; n <= 6; n++) {
        edit(trace, n);
        await brain.reviewed(n);
      }
    };
    await run();
    assert.equal(brain.reviews.length, 2); // $0.12 spent: past the $0.10 cap
  }

  {
    // a turn gets at most six reviews
    const { brain, run } = setup(true);
    brain.looks = [{ severity: "none", cost: 0 }];
    brain.script = async (_request, trace) => {
      for (let n = 1; n <= 9; n++) {
        edit(trace, n);
        await brain.reviewed(Math.min(n, 6));
      }
    };
    await run();
    assert.equal(brain.reviews.length, 6);
  }

  {
    // only one review is in flight at a time
    const { brain, run } = setup(true);
    const open = Promise.withResolvers<void>();
    brain.gate = open.promise;
    brain.script = async (_request, trace) => {
      for (let n = 1; n <= 5; n++) edit(trace, n); // five writes while the first review reads
      for (let i = 0; i < 20; i++) await tick();
      assert.equal(brain.reviews.length, 1);
      open.resolve();
      await brain.reviewed(1);
    };
    await run();
    assert.equal(brain.reviews.length, 1);
  }
});

test("test_the_watchdog_is_off_by_default_and_the_setting_turns_it_on_with_a_model_and_back_off", async () => {
  {
    // the watchdog is off by default and asks for no review
    const { brain, human, run } = setup(false);
    brain.script = async (_r, trace) => {
      for (let n = 1; n <= 14; n++) {
        read(trace, n);
        edit(trace, n);
      }
    };
    await run();
    assert.equal(brain.reviews.length, 0);
    assert.deepEqual(human.watchdogs, []);
  }

  {
    // settings watchdog turns it on with a model and back off
    const { project } = personalApp(tmpDir(), new FakeBrain());
    const typed = async (text: string) => {
      const out: string[] = [];
      await project.commands.run(text, {
        chat: "",
        kit: null,
        admin: true,
        via: "web",
        say: async (t) => void out.push(t),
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
    await typed("/settings watchdog on"); // no model named: the one it had
    assert.equal(project.settings.watchdog(), "sonnet");
    assert.match(
      await typed("/settings watchdog maybe"),
      /^usage: \/settings watchdog on \[model\] \| off/,
    );
    assert.equal(project.settings.watchdog(), "sonnet"); // the refusal set nothing
    assert.doesNotMatch(await typed("/settings watchdog off"), /watchdog/);
    assert.equal(project.settings.watchdog(), null);
  }
});

test("test_a_review_that_ends_late_fails_costs_or_is_a_guests_is_dropped_charged_or_never_made", async (t) => {
  {
    // the answer of a review still running when the turn ends is dropped
    const { brain, human, lobby, orch, traced } = setup(true);
    const open = Promise.withResolvers<void>();
    brain.gate = open.promise;
    brain.looks = [{ severity: "blocker", note: "too late", cost: 0.04 }];
    brain.script = async (_request, trace) => {
      edit(trace, 1);
      for (let i = 0; i < 10; i++) await tick();
    };
    await lobby.say("fix the bug", { chat: CHAT }).promise; // the review is still reading
    assert.equal(brain.reviews.length, 1);
    open.resolve(); // it answers after the turn is over
    await orch.background.waitIdle();
    assert.deepEqual(human.watchdogs, []);
    assert.equal(traced.filter((ev) => ev.kind === "result").length, 0);
  }

  {
    // the reviews cost is added to the turns cost line
    const { brain, traced, run } = setup(true);
    brain.looks = [{ severity: "none", cost: 0.03 }];
    brain.script = async (_request, trace) => {
      edit(trace, 1);
      await brain.reviewed(1);
      const own = { costUsd: 0.5, tokens: 1000, durationMs: 2000 };
      trace(newTraceEvent({ kind: "result", text: "$0.500  1.0k tok  2s", input: own }));
      trace(newTraceEvent({ kind: "result", text: "$0.500  1.0k tok  2s", input: own }));
    };
    await run();
    const [first, second] = traced.filter((ev) => ev.kind === "result");
    assert.equal((first.input as { costUsd: number }).costUsd, 0.53);
    assert.equal(first.text, "$0.530  1.0k tok  2s");
    assert.equal((second.input as { costUsd: number }).costUsd, 0.5); // billed once
  }

  {
    // a guests turn is not watched
    const { brain, human, run } = setup(true);
    brain.script = async (_request, trace) => {
      edit(trace, 1);
      for (let i = 0; i < 20; i++) await tick();
    };
    await run({ seat: "guest" });
    assert.equal(brain.reviews.length, 0);
    assert.deepEqual(human.watchdogs, []);
  }

  {
    // a blocker is a dated line of the chat the bell can list
    const { project } = personalApp(tmpDir(), new FakeBrain());
    const q = project.channels.subscribe();
    project.channels.watchdog(CHAT, "blocker", "stop");
    const msg = await q.get();
    assert.equal(msg.type, "notify");
    if (msg.type !== "notify") return;
    assert.deepEqual(
      [msg.channel, msg.text, msg.watchdog, typeof msg.at, typeof msg.id],
      [CHAT, "watchdog (blocker): stop", "blocker", "number", "number"],
    );
  }

  {
    // a failed review is dropped and the turn still ends well
    const { brain, human, run } = setup(true);
    const logged: string[] = [];
    t.mock.method(console, "error", (line: string) => void logged.push(line));
    brain.broken = true;
    brain.script = async (_request, trace) => {
      edit(trace, 1);
      for (let i = 0; i < 20; i++) await tick();
    };
    await run();
    assert.deepEqual(human.watchdogs, []);
    assert.deepEqual(human.notices, []); // the turn did not say it failed
    assert.equal(brain.developers, 1);
    assert.deepEqual(logged, ["watchdog: a review failed: the reviewer is down"]);
  }
});
