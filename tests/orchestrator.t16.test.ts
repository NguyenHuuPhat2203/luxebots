import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { COMMON } from "../src/agents.ts";
import { Event, sleep } from "../src/aio.ts";
import { FakeBrain } from "../src/brain.ts";
import * as checks from "../src/checks.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newHarnessTool,
  Role,
  Toolkit,
  type Trace,
} from "../src/domain.ts";
import { FILE } from "../src/flow.ts";
import { Lobby } from "../src/lobby.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventKind, newEvent, State } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { Settings } from "../src/settings.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const SPEC = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN = {
  tasks: [
    { id: "api", role: "software-engineer", instruction: "api", depends_on: [], files: ["api.py"] },
    { id: "model", role: "ai-engineer", instruction: "model", depends_on: [], files: ["model.py"] },
    {
      id: "screen",
      role: "ui-engineer",
      instruction: "ui",
      depends_on: ["api"],
      files: ["ui.tsx"],
    },
  ],
};
const CHANGE = { status: "changed", summary: "done", branch: "feat" };
const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

function result(structured: unknown, init: Partial<BrainResult> = {}): BrainResult {
  return newBrainResult({ session_id: "s", text: "", structured, ...init });
}

/** `brain._results.extend(...)` */
const push = (brain: FakeBrain, ...rs: BrainResult[]): void => {
  (brain as unknown as { results: BrainResult[] }).results.push(...rs);
};

test("test_lobby_it_work_goes_to_the_developer_and_its_crew", async () => {
  const brain = new FakeBrain(
    result(ROUTE, { session_id: "s-r" }),
    newBrainResult({ session_id: "s-dev", text: "done" }),
  );
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {});
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());

  lobby.say("fix the bug", { chat: "web:1", model: "claude-opus-5-5", effort: "low" });
  await orch.waitIdle();

  const [, dev] = brain.requests;
  for (const t of ["Edit", "Write", "Bash", "Agent"]) assert.ok(dev.tools.includes(t), t);
  assert.deepEqual(
    dev.functions.map((f) => f.name),
    ["save_skill"],
  ); // its one harness tool
  const crew = new Map(dev.subagents.map((s) => [s.name, s]));
  assert.deepEqual([...crew.keys()].sort(), ["review", "test"]);
  assert.ok(crew.get("test")?.tools.includes("Write"));
  assert.ok(!crew.get("review")?.tools.includes("Edit"));
  assert.ok(!crew.get("test")?.tools.includes("Bash"));
  assert.ok([...crew.values()].every((s) => s.prompt.includes(COMMON))); // shared rules reach subagents too
  assert.deepEqual([dev.model, dev.effort], ["claude-opus-5-5", "low"]); // the human's pick wins
  assert.equal(sessions.get("web:1", Role.SOFTWARE_ENGINEER), "s-dev"); // the chat's own session
  assert.equal(sessions.get("", Role.SOFTWARE_ENGINEER), null);
  assert.deepEqual(orch.featureIds(), []);
});

test("test_a_chat_takes_one_turn_at_a_time_while_other_chats_run_alongside", async () => {
  // A chat's turns share its sessions: a second message waits for the first turn.
  const log: string[] = [];

  class Slow extends FakeBrain {
    override async run(request: BrainRequest, trace?: Trace): Promise<BrainResult> {
      const r = await super.run(request, trace);
      if (request.claude_code) {
        // the developer, not the router
        log.push(`start ${request.instruction}`);
        await sleep(10);
        log.push(`end ${request.instruction}`);
      }
      return r;
    }
  }

  const turn = [
    result(ROUTE, { session_id: "s-r" }),
    newBrainResult({ session_id: "s-dev", text: "done" }),
  ];
  const brain = new Slow(...turn, ...turn, ...turn);
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {});
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());

  lobby.say("a1", { chat: "web:1" });
  lobby.say("a2", { chat: "web:1" });
  lobby.say("b1", { chat: "web:2" });
  await orch.waitIdle();

  assert.ok(log.indexOf("start a2") > log.indexOf("end a1")); // same chat: waits its turn
  assert.ok(log.indexOf("start b1") < log.indexOf("end a1")); // another chat: runs alongside
});

test("test_a_chats_developer_hears_what_the_human_types_while_it_works", async () => {
  // While a chat's developer works (web or VS Code), what the human types goes to it; what
  // it has not read by the end of its run is the chat's next turn, within this one.
  class Listening extends FakeBrain {
    atWork = new Event();
    go = new Event();
    heard: string[] = [];

    override async run(request: BrainRequest, trace?: Trace): Promise<BrainResult> {
      const r = await super.run(request, trace);
      if (request.claude_code) {
        // the developer, not the router
        this.atWork.set();
        if (request.instruction === "fix the login") {
          const more = request.follow_ups;
          assert.ok(more);
          this.heard.push(await more());
        }
        await this.go.wait();
      }
      return r;
    }
  }

  const turn = [
    result(ROUTE, { session_id: "s-r" }),
    newBrainResult({ session_id: "s-dev", text: "done" }),
  ];
  const brain = new Listening(...turn, ...turn, ...turn, ...turn);
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {});
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());
  const told: boolean[] = [];

  told.push(lobby.tell("web:1", "nobody is at work yet"));
  lobby.say("fix the login", { chat: "web:1" });
  await brain.atWork.wait();
  told.push(lobby.tell("web:1", "use the new endpoint"));
  told.push(lobby.tell("web:1", "and add a test")); // never read by this run
  brain.go.set();
  await orch.waitIdle();
  brain.atWork = new Event();
  brain.go = new Event();
  lobby.say("rename it", { chat: "vscode:1" });
  await brain.atWork.wait();
  told.push(lobby.tell("vscode:1", "and the tests"));
  brain.go.set();
  await orch.waitIdle();

  assert.deepEqual(told, [false, true, true, true]);
  assert.deepEqual(brain.heard, ["use the new endpoint"]);
  const developer = brain.requests.filter((r) => r.claude_code).map((r) => r.instruction);
  assert.deepEqual(developer, ["fix the login", "and add a test", "rename it", "and the tests"]);
});

test("test_the_developer_works_until_the_repos_checks_pass_or_the_same_failure_comes_twice", async () => {
  // Its Stop hook (`before_stop`): a turn that changed the repo runs the repo's checks;
  // red sends the developer back with their output, green or giving up is said in the chat.
  const repo = tmpDir();
  mkdirSync(path.join(repo, ".luxebots"));
  const code =
    // each run takes another time; the third try is the fix
    "const n = require('fs').readFileSync('n.txt', 'utf8');" +
    " console.log('try', n, 'took', Number(process.hrtime.bigint() % 997n), 'ms');" +
    " process.exit(n === '2' ? 0 : 1)";
  const argv = JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", code]);
  writeFileSync(path.join(repo, FILE), `[checks.tests]\nrun = ${argv}\n`, "utf-8");

  /** Each time the hook sends the developer back, it writes its next try. */
  class Fixing extends FakeBrain {
    told: string[] = [];
    readonly tries: string[];

    constructor(tries: string[], ...results: BrainResult[]) {
      super(...results);
      this.tries = tries;
    }

    override async run(request: BrainRequest, trace?: Trace): Promise<BrainResult> {
      const stop = request.before_stop;
      if (stop) {
        for (const n of this.tries) {
          writeFileSync(path.join(repo, "n.txt"), n, "utf-8");
          const reason = await stop(true);
          if (reason === null) break;
          this.told.push(reason);
        }
      }
      return super.run(request, trace);
    }
  }

  async function turn(tries: string[]): Promise<[string[], string]> {
    const brain = new Fixing(
      tries,
      result(ROUTE, { session_id: "s-r" }),
      newBrainResult({ session_id: "s-dev", text: "done" }),
    );
    const human = new FakeHumanChannel();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {});
    const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
      ...lobbyDeps(),
      cwd: repo,
    });

    lobby.say("fix it", { chat: "web:1" });
    await orch.waitIdle();
    return [brain.told, human.notices.at(-1)?.[1] ?? ""];
  }

  let [told, said] = await turn(["0", "1", "2"]);
  assert.deepEqual(
    told.map((t) => t.split("\n")[0]),
    [
      "The repo's checks fail after your change (round 1 of 3). Fix the code so they pass;" +
        " do not weaken, skip or delete a check.",
      "The repo's checks fail after your change (round 2 of 3). Fix the code so they pass;" +
        " do not weaken, skip or delete a check.",
    ],
  );
  assert.ok(told[1].includes("  try 1 took "));
  assert.equal(said, "checks passed: tests");
  // The same failure twice (its timing aside): stuck, so it may stop, red.
  [told, said] = await turn(["0", "0", "2"]);
  assert.equal(told.length, 1);
  assert.equal(said, "checks still failing (the same failure twice): tests");
});

test("a_stopped_turn_stops_its_running_check_and_lets_the_next_check_run", async () => {
  // Stop reaches the check the developer's hook started: it ends promptly (no "checks
  // passed" afterwards) and the project's checks lock is free for the next run.
  const repo = tmpDir();
  mkdirSync(path.join(repo, ".luxebots"));
  const argv = (code: string) =>
    JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", code]);
  const hang = "require('fs').writeFileSync('started.txt', '1'); setInterval(() => {}, 1000)";
  writeFileSync(path.join(repo, FILE), `[checks.hang]\nrun = ${argv(hang)}\n`, "utf-8");

  class Checking extends FakeBrain {
    ended: unknown = null;

    override async run(request: BrainRequest, trace?: Trace): Promise<BrainResult> {
      try {
        await request.before_stop?.(true);
      } catch (e) {
        this.ended = e;
        throw e;
      }
      return super.run(request, trace);
    }
  }

  const brain = new Checking(result(ROUTE, { session_id: "s-r" }));
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {});
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
    ...lobbyDeps(),
    cwd: repo,
  });

  const turn = lobby.say("fix it", { chat: "web:1" });
  while (!existsSync(path.join(repo, "started.txt"))) await sleep(20);
  turn.abort();
  await assert.rejects(turn.promise, { name: "AbortError" });
  await orch.waitIdle();
  assert.equal((brain.ended as Error).name, "AbortError");
  assert.ok(!human.notices.some(([, said]) => said.startsWith("checks passed")));

  const ok = checks.load(repo);
  ok.commands.set("ok", [[process.execPath.replaceAll("\\", "/"), "-e", "0"], 30]);
  ok.commands.delete("hang");
  const [only] = await orch.runChecks(repo, ok);
  assert.equal(only.ok, true);
});

test("test_router_starts_the_gated_flow_and_answers_its_gate_in_words", async () => {
  // A big feature goes into the flow; a later "ok" for the waiting gate approves it,
  // "no, ..." rejects it with the human's words as the reason. The router sees the gates.
  const brain = new FakeBrain(
    result({ ...ROUTE, flow: "start" }, { session_id: "s-r1" }),
    result(SPEC, { session_id: "s-ba", cost_usd: 0.1 }),
  );
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {});
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());

  await lobby.say("build a login screen with an API", { chat: "vscode:1" }).promise;
  await orch.waitIdle();
  const [fid] = orch.featureIds();
  assert.equal(orch.featureIds().length, 1);
  push(
    brain,
    result(
      { ...ROUTE, flow: "decide", feature_id: fid, approved: false, reason: "add a logout too" },
      { session_id: "s-r2" },
    ),
    result(SPEC, { session_id: "s-ba2", cost_usd: 0.1 }),
    result({ ...ROUTE, flow: "decide", feature_id: fid, approved: true }, { session_id: "s-r3" }),
    result(PLAN, { session_id: "s-plan", cost_usd: 0.1 }),
  );
  await lobby.say("no, add a logout too", { chat: "vscode:1" }).promise;
  await orch.waitIdle();
  await lobby.say("ok", { chat: "vscode:1" }).promise;
  await orch.waitIdle();

  const route2 = brain.requests[2];
  assert.ok(route2.system_prompt.includes(fid) && route2.system_prompt.includes("gate spec")); // router sees it
  assert.ok(brain.requests[3].instruction.includes("add a logout too")); // the BA redoes with the reason
  assert.equal(orch.feature(fid).state, State.PLAN_REVIEW); // spec approved, plan drafted
  const notes = human.notices.filter(([c]) => c === "vscode:1").map(([, t]) => t);
  assert.ok(notes[0].startsWith(`feature ${fid} started`));
  assert.equal(notes.at(-1), `feature ${fid} spec approved`);
});

test("test_settings_override_role_model_for_the_dev_and_the_flow", async () => {
  const tmp = tmpDir();
  const settings = new Settings(path.join(tmp, "settings.json"));
  settings.set("business-analyst", "opus", "high");
  settings.set("software-engineer", "haiku");
  const brain = new FakeBrain(
    result(ROUTE, { session_id: "s-r" }),
    newBrainResult({ session_id: "s-dev", text: "hi" }),
    result(SPEC, { session_id: "s-ba", cost_usd: 0.1 }),
  );
  const sessions = new InMemorySessionStore();
  const human = new FakeHumanChannel();
  const orch = new Orchestrator(
    new EventStore(path.join(tmp, "e.db")),
    brain,
    sessions,
    human,
    {},
    { settings },
  );
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
    ...lobbyDeps(),
    settings,
  });

  lobby.say("hi", { model: "claude-sonnet-5-5", effort: "low" });
  await orch.waitIdle();
  await orch.handle(
    newEvent("F7", EventKind.REQUESTED, { request: "r", model: "claude-sonnet-5-5" }),
  );
  await orch.waitIdle();

  const [, dev, ba] = brain.requests;
  assert.deepEqual([dev.model, dev.effort], ["claude-haiku-5-5", "low"]); // /settings beats the pick
  assert.equal(ba.model, "claude-opus-5-5");
  assert.equal(ba.effort, "high");
});

test("test_agents_use_the_tools_of_where_their_request_came_from", async () => {
  // A feature started in a VS Code chat runs its agents with that editor's tools (same
  // read/write scope); approving a gate on the web switches the next agents to built-ins;
  // approving in the editor switches them back.
  const nop = async (): Promise<string> => "";
  const read = newHarnessTool({ name: "read_file", description: "", schema: {}, handler: nop });
  const edit = newHarnessTool({
    name: "replace_string_in_file",
    description: "",
    schema: {},
    handler: nop,
  });
  const kit = new Toolkit([read, edit], {
    Read: ["read_file"],
    Glob: [],
    Grep: [],
    Edit: ["replace_string_in_file"],
    Write: [],
  });
  const oneTask = { tasks: [PLAN.tasks[0]] };
  const brain = new FakeBrain(
    result({ ...ROUTE, flow: "start" }, { session_id: "s-r" }),
    result(SPEC, { session_id: "s-ba", cost_usd: 0.1 }),
    result(oneTask, { session_id: "s-plan", cost_usd: 0.1 }),
  );
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    {},
    {
      editorKit: (chat) => (chat === "vscode:1" ? kit : null),
    },
  );
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());

  await lobby.say("build a login API", { chat: "vscode:1", kit }).promise;
  await orch.waitIdle();
  const [fid] = orch.featureIds();
  assert.equal(await orch.decide(fid, true), "spec approved"); // on the web card
  await orch.waitIdle();
  push(
    brain,
    result({ ...ROUTE, flow: "decide", feature_id: fid, approved: true }, { session_id: "s-r2" }),
    result(CHANGE, { session_id: "s-se", cost_usd: 0.1 }),
  );
  await lobby.say("ok", { chat: "vscode:1", kit }).promise; // the editor approves the plan
  await orch.waitIdle();

  const [, ba, plan, , se] = brain.requests;
  assert.deepEqual(ba.tools, []); // read-only lent
  assert.deepEqual(
    ba.functions.map((f) => f.name),
    ["read_file"],
  );
  assert.ok(plan.tools.includes("Read")); // web: built-ins
  assert.deepEqual(plan.functions, []);
  assert.deepEqual(se.tools, []);
  assert.deepEqual(
    new Set(se.functions.map((f) => f.name)),
    new Set(["read_file", "replace_string_in_file"]),
  );
});
