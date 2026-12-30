/** Stopping, steering and reviving one agent beside the chat's Stop: a chat's subagents through the developer, a feature's task through its run. */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { IT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Fleet } from "../src/chat/fleet.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  Role,
  type Steer,
  type TraceListener,
} from "../src/core/domain.ts";
import { Users } from "../src/core/users.ts";
import type { ChannelMessage } from "../src/core/wire.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { State } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Latch, sleep, untilAborted } from "../src/std/aio.ts";
import {
  companyApp,
  flowsOn,
  lobbyDeps,
  personalApp,
  startServer,
  tmpDir,
} from "./support/helpers.ts";
import { CHAT } from "./support/writer.ts";

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

/** A task line of a subagent, as the Claude brain traces it. */
const task = (id: string, text: string, status: string) =>
  newTraceEvent({
    kind: "task",
    text,
    call: `call-${id}`,
    input: { status, taskId: id, taskType: "local_agent" },
  });

/**
 * The chat's developer as a script: its "work" turn has two subagents, `t1` (running) and `t2`
 * (finished), lends the control of its request, and waits for `release`, then reads `reads` steers.
 * Any other instruction is a quick turn that is only recorded.
 */
class Crew extends FakeBrain {
  began = new Latch();
  release = Promise.withResolvers<void>();
  reads = 0;
  heard: Steer[] = [];
  turns: string[] = [];
  stopped: string[] = [];

  override async run(request: BrainRequest, trace?: TraceListener, signal?: AbortSignal) {
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    this.requests.push(request);
    this.turns.push(request.instruction);
    request.onControl?.({
      stopTask: async (id) => {
        this.stopped.push(id);
      },
    });
    try {
      if (request.instruction === "work") {
        trace?.(task("t1", "Review the export", "running"));
        trace?.(task("t2", "Run the tests", "running"));
        trace?.(task("t2", "", "completed"));
        this.began.set();
        await untilAborted(this.release.promise, signal);
        for (let n = 0; n < this.reads; n++) {
          const s = await request.steers?.(signal);
          if (s) this.heard.push(s);
        }
      }
      return newBrainResult({ sessionId: "s-dev", text: "done" });
    } finally {
      request.onControl?.(null);
    }
  }
}

async function env() {
  const brain = new Crew();
  const { app, project } = personalApp(tmpDir(), brain);
  const server = await startServer(app);
  const post = (route: string, body: Record<string, unknown>) =>
    fetch(server.url + route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const agent = async (verb: string, id: string, text = "", channel = CHAT) => {
    const r = await post(`/api/agents/${verb}`, { channel, id, text });
    return { status: r.status, body: (await r.json()) as Record<string, string> };
  };
  const send = (text: string) => post("/api/lobby", { chat: CHAT, text });
  const humans = async () => {
    const log = (await (
      await fetch(`${server.url}/api/log?channel=${CHAT}`)
    ).json()) as ChannelMessage[];
    return log.filter((m) => m.type === "human") as Extract<ChannelMessage, { type: "human" }>[];
  };
  return { brain, project, server, agent, send, humans, idle: () => project.orch.waitIdle() };
}

test("test_a_steer_reaches_a_running_subagent_through_its_developer_and_a_finished_one_is_revived_by_a_new_turn", async () => {
  {
    // a steer goes to the developer with the subagents id and the humans words
    const { brain, server, agent, send, humans, idle } = await env();
    try {
      brain.reads = 1;
      await send("work");
      await brain.began.wait();
      const said = await agent("steer", "t1", "use the cached build");
      assert.equal(said.status, 200);
      brain.release.resolve();
      await idle();
      const [heard] = brain.heard;
      assert.match(heard.text, /Review the export \(t1\)/);
      assert.match(heard.text, /use the cached build/);
      assert.match(heard.text, /SendMessage to t1/);
      // the transcript keeps what the human said, not what the developer was told
      const line = (await humans()).find((m) => m.text.includes("cached"));
      assert.equal(line?.text, "to Review the export (t1): use the cached build");
      assert.equal(line?.told, true);
    } finally {
      await server.close();
    }
  }

  {
    // a steer of an unknown or ended subagent is refused and tells nobody
    const { brain, server, agent, send, idle } = await env();
    try {
      await send("work");
      await brain.began.wait();
      const unknown = await agent("steer", "nope", "x");
      assert.equal(unknown.status, 409);
      assert.equal(unknown.body.error, "no subagent nope in this chat");
      const over = await agent("steer", "t2", "x");
      assert.equal(
        over.body.error,
        "Run the tests (t2) is not running: revive it to give it more work",
      );
      brain.release.resolve();
      await idle();
      assert.deepEqual(brain.heard, []);
      assert.deepEqual(brain.turns, ["work"]);
    } finally {
      await server.close();
    }
  }

  {
    // reviving when the parents turn is over starts a turn that carries the instruction
    const { brain, server, agent, send, humans, idle } = await env();
    try {
      brain.release.resolve();
      await send("work");
      await idle();
      const revived = await agent("revive", "t2", "run them again");
      assert.equal(revived.status, 200);
      assert.equal(revived.body.note, "started a turn to resume Run the tests (t2)");
      await idle();
      assert.equal(brain.turns.length, 2);
      assert.match(brain.turns[1], /Run the tests \(t2\), which has ended/);
      assert.match(brain.turns[1], /run them again/);
      assert.match(brain.turns[1], /SendMessage to t2/);
      assert.ok(
        (await humans()).some((m) => m.text === "resume Run the tests (t2): run them again"),
      );
      // one the turn's end left running is a stopped one: it takes a revive too
      assert.equal((await agent("revive", "t1", "go on")).status, 200);
    } finally {
      await server.close();
    }
  }

  {
    // reviving a subagent that still runs is refused
    const { brain, server, agent, send, idle } = await env();
    try {
      await send("work");
      await brain.began.wait();
      const refused = await agent("revive", "t1", "again");
      assert.equal(refused.status, 409);
      assert.equal(refused.body.error, "Review the export (t1) is running: steer it instead");
      brain.release.resolve();
      await idle();
    } finally {
      await server.close();
    }
  }
});

test("test_the_subagent_command_and_the_routes_do_the_same_and_a_member_of_a_company_server_may_not", async () => {
  {
    // a company servers member cannot stop steer or revive
    const users = new Users(path.join(tmpDir(), "users.json"));
    const key = users.add("alice"); // not an admin
    const server = await startServer(companyApp(users).app);
    try {
      for (const verb of ["stop", "steer", "revive"]) {
        const r = await fetch(`${server.url}/api/agents/${verb}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({ channel: CHAT, id: "t1", text: "x" }),
        });
        assert.equal(r.status, 403, verb);
      }
    } finally {
      await server.close();
    }
  }

  {
    // the subagent command lists ids and does the same as the routes
    const brain = new Crew();
    const { project } = personalApp(tmpDir(), brain);
    const said: string[] = [];
    const run = (text: string, admin = true) =>
      project.commands.run(text, {
        chat: CHAT,
        kit: null,
        admin,
        via: "web",
        say: async (t) => void said.push(t),
      });
    await run("/subagent");
    assert.match(said.pop() ?? "", /^no subagents in this chat/);

    project.lobby.say("work", { chat: CHAT });
    await brain.began.wait();
    await run("/subagent");
    const listing = said.pop() ?? "";
    assert.match(listing, /^t1 {2}running {2}Review the export$/m);
    assert.match(listing, /^t2 {2}done {2}Run the tests$/m);
    await run("/subagent stop t1");
    assert.equal(said.pop(), "stopped Review the export (t1)");
    assert.deepEqual(brain.stopped, ["t1"]);
    await run("/subagent stop t2");
    assert.equal(said.pop(), "Run the tests (t2) has already finished");
    await run("/subagent steer t1");
    assert.match(said.pop() ?? "", /^usage: \/subagent/); // words are needed
    await run("/subagent stop t1", false);
    assert.equal(said.pop(), "/subagent is for this server's admin");
    brain.release.resolve();
    await project.orch.waitIdle();
  }

  {
    // a chat the process has not run knows its subagents from its log
    const lines = [
      { kind: "task", text: "Review the export", input: { status: "running", taskId: "a" } },
      { kind: "task", text: "", input: { status: "completed", taskId: "a" } },
      { kind: "task", text: "Run the tests", input: { status: "running", taskId: "b" } },
      {
        kind: "task",
        text: "dev server",
        input: { status: "running", taskId: "c", taskType: "local_bash" },
      },
      { kind: "text", text: "not a task line" },
    ];
    const fleet = new Fleet(() => lines);
    // a never saw its end and no request runs: it was cut off. A shell is no subagent.
    assert.deepEqual(
      fleet.list("web:old").map((s) => [s.id, s.standing]),
      [
        ["a", "done"],
        ["b", "stopped"],
      ],
    );
  }
});

/** A brain for a feature: the spec and the plan come from its script; each coder runs by what it is asked. */
class Tasks extends FakeBrain {
  api: AbortSignal | null = null;
  model: AbortSignal | null = null;
  readonly apiBegan = Promise.withResolvers<void>();
  readonly modelBegan = Promise.withResolvers<void>();
  readonly modelRelease = Promise.withResolvers<void>();
  modelDone = false;

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.instruction.startsWith("api")) {
      this.api = signal ?? null;
      trace?.(newTraceEvent({ kind: "text", text: "on it" }));
      this.apiBegan.resolve();
      return untilAborted(new Promise<never>(() => {}), signal); // until it is stopped
    }
    if (request.instruction.startsWith("model")) {
      this.model = signal ?? null;
      this.modelBegan.resolve();
      await this.modelRelease.promise;
      this.modelDone = true;
      return newBrainResult({
        sessionId: "s-m",
        text: "",
        structured: { status: "changed", summary: "done" },
      });
    }
    return super.run(request, trace, signal);
  }
}

test("test_a_subagent_is_stopped_through_the_running_request_and_a_stop_with_nothing_to_stop_says_so", async () => {
  {
    // stop reaches the running request with the subagents task id and tells the developer who
    const { brain, server, agent, send, idle } = await env();
    try {
      await send("work");
      await brain.began.wait();
      const stopped = await agent("stop", "t1");
      assert.equal(stopped.status, 200);
      assert.equal(stopped.body.note, "stopped Review the export (t1)");
      assert.deepEqual(brain.stopped, ["t1"]);
      brain.reads = 1;
      brain.release.resolve();
      await idle();
      assert.match(
        brain.heard[0]?.text ?? "",
        /^The human stopped your subagent Review the export \(t1\)\./,
      );
    } finally {
      await server.close();
    }
  }

  {
    // stopping a subagent that already finished says so and stops nothing
    const { brain, server, agent, send, idle } = await env();
    try {
      await send("work");
      await brain.began.wait();
      const over = await agent("stop", "t2");
      assert.equal(over.status, 409);
      assert.equal(over.body.error, "Run the tests (t2) has already finished");
      const none = await agent("stop", "nope");
      assert.equal(none.body.error, "no subagent nope in this chat");
      assert.deepEqual(brain.stopped, []);
      brain.release.resolve();
      await idle();
    } finally {
      await server.close();
    }
  }

  {
    // stopping in a chat with no running turn says so
    const { brain, server, agent, send, idle } = await env();
    try {
      brain.release.resolve();
      await send("work");
      await idle();
      const late = await agent("stop", "t1");
      assert.equal(late.status, 409);
      assert.equal(late.body.error, "no turn is running in this chat");
      assert.deepEqual(brain.stopped, []);
    } finally {
      await server.close();
    }
  }

  {
    // one task of a feature is stopped alone and recorded as a failed agent
    const dir = tmpDir();
    const spec = {
      title: "T",
      userStories: ["s"],
      acceptanceCriteria: [{ text: "ac1", verify: "read" }],
      questions: [],
    };
    const plan = {
      tasks: [
        {
          id: "api",
          role: "software-engineer",
          instruction: "api",
          dependsOn: [],
          files: ["api.py"],
        },
        {
          id: "model",
          role: "ai-engineer",
          instruction: "model",
          dependsOn: [],
          files: ["model.py"],
        },
      ],
    };
    const brain = new Tasks(
      newBrainResult({ sessionId: "s-ba", text: "", structured: spec }),
      newBrainResult({ sessionId: "s-plan", text: "", structured: plan }),
    );
    const seen: [string, string | null][] = [];
    const human = new FakeHumans();
    const orch = new Orchestrator(
      new EventStore(path.join(dir, "events.db")),
      brain,
      new InMemorySessionStore(),
      human,
      { [Role.SOFTWARE_ENGINEER]: dir, [Role.AI_ENGINEER]: dir },
      {
        ...lobbyDeps(),
        onTrace: (_fid, role, _ev, taskId) => seen.push([role, taskId]),
      },
    );
    flowsOn();
    const fid = await orch.startFeature("build it", { bypass: true });
    await Promise.all([brain.apiBegan.promise, brain.modelBegan.promise]); // both run at once
    assert.deepEqual(
      seen.filter(([, id]) => id !== null),
      [["software-engineer", "api"]],
    ); // a feature's lines name their task
    assert.equal(orch.stopRun(fid, "nope"), false);
    assert.equal(orch.stopRun("other", "api"), false);

    assert.equal(orch.stopRun(fid, "api"), true);
    for (let n = 0; n < 200 && orch.feature(fid).state !== State.HALTED; n++) await sleep(10);
    const f = orch.feature(fid);
    assert.equal(f.state, State.HALTED); // recorded as the agent failing
    assert.equal(f.halted, "software-engineer failed: stopped by the human");
    assert.ok(brain.api?.aborted);
    assert.equal(brain.model?.aborted, false); // the other task goes on
    assert.equal(orch.stopRun(fid, "api"), false); // it is over

    brain.modelRelease.resolve();
    await orch.waitIdle();
    assert.ok(brain.modelDone); // it was left to finish
    assert.equal(orch.stopRun(fid, "model"), false);
  }
});
