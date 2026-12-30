import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { COMMON } from "../src/agents/agents.ts";
import { DeveloperAgent } from "../src/agents/lobby_agents.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Approvals } from "../src/chat/approvals.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { Steering } from "../src/chat/steering.ts";
import {
  type BrainRequest,
  type BrainResult,
  newAgentTask,
  newBrainResult,
  newHarnessTool,
  Role,
  Toolkit,
  type TraceListener,
} from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { Settings } from "../src/core/settings.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventKind, newEvent, State } from "../src/orchestrator/state.ts";
import { EventStore, Links } from "../src/orchestrator/store.ts";
import * as checks from "../src/repo/checks.ts";
import { featureCommands } from "../src/server/commands/features.ts";
import { Commands } from "../src/server/commands/index.ts";
import { ASK, NO_TOOLS } from "../src/server/editor/tools.ts";
import { Latch, sleep } from "../src/std/aio.ts";
import {
  answeringOf,
  contextFor,
  flowsOn,
  lobbyDeps,
  newLobby,
  noWait,
  tmpDir,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN = {
  tasks: [
    { id: "api", role: "software-engineer", instruction: "api", dependsOn: [], files: ["api.py"] },
    { id: "model", role: "ai-engineer", instruction: "model", dependsOn: [], files: ["model.py"] },
    {
      id: "screen",
      role: "ui-engineer",
      instruction: "ui",
      dependsOn: ["api"],
      files: ["ui.tsx"],
    },
  ],
};
const CHANGE = { status: "changed", summary: "done" };
const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};
const PLAN_TASK = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  dependsOn: [],
  files: ["api.py"],
};

function result(structured: unknown, init: Partial<BrainResult> = {}): BrainResult {
  return newBrainResult({ sessionId: "s", text: "", structured, ...init });
}

test("test_the_lobby_sends_it_work_to_the_developer_and_its_crew_settings_beat_the_pick_and_ask_mode_answers_but_never_starts_a_feature", async () => {
  {
    const brain = new FakeBrain(
      result(ROUTE, { sessionId: "s-r" }),
      newBrainResult({ sessionId: "s-dev", text: "done" }),
    );
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());

    lobby.say("fix the bug", { chat: "web:1", model: "claude-opus-5-5", effort: "low" });
    await orch.waitIdle();

    const [, dev] = brain.requests;
    for (const t of ["Edit", "Write", "Bash", "Agent"]) assert.ok(dev.tools.includes(t), t);
    assert.deepEqual(
      dev.functions.map((f) => f.name),
      ["save_skill", "read_pdf"],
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
  }
  {
    const tmp = tmpDir();
    const settings = flowsOn(new Settings(path.join(tmp, "settings.json")));
    settings.set("business-analyst", "opus", "high");
    settings.set("software-engineer", "haiku");
    const brain = new FakeBrain(
      result(ROUTE, { sessionId: "s-r" }),
      newBrainResult({ sessionId: "s-dev", text: "hi" }),
      result(SPEC, { sessionId: "s-ba", costUsd: 0.1 }),
    );
    const sessions = new InMemorySessionStore();
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(path.join(tmp, "e.db")),
      brain,
      sessions,
      human,
      {},
      { ...lobbyDeps(), settings },
    );
    const lobby = newLobby(orch, brain, sessions, human, {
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
    assert.deepEqual([dev.model, dev.effort], ["haiku", "low"]); // /settings beats the pick
    assert.equal(ba.model, "opus");
    assert.equal(ba.effort, "high");
  }
  {
    const brain = new FakeBrain(result({ ...ROUTE, flow: "start" }, { sessionId: "s-r" }));
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());

    await lobby.say("build a login API", { chat: "vscode:2", kit: ASK }).promise;
    await orch.waitIdle();

    assert.deepEqual(orch.featureIds(), []);
    assert.ok((human.notices.at(-1) as [string, string])[1].includes("Agent mode"));
    const crew = new FakeBrain(newBrainResult({ sessionId: "s", text: "ok" }));
    const dev = new DeveloperAgent(crew, sessions, { kit: ASK });
    assert.deepEqual(dev.tools, [
      "Read",
      "Glob",
      "Grep",
      "WebSearch",
      "WebFetch",
      "Agent",
      "SendMessage", // it resumes its read-only crew
    ]); // no edits, no shell
    await dev.run(newAgentTask({ channel: "web:9", instruction: "go", cwd: "." }));
    assert.ok(crew.requests[0].subagents.every((s) => s.tools.join() === "Read,Glob,Grep")); // nor for the crew
  }
});

test("test_a_chat_takes_one_turn_at_a_time_while_others_run_alongside_and_its_developer_hears_what_the_human_types_while_it_works", async () => {
  {
    // A chat's turns share its sessions: a second message waits for the first turn.
    const log: string[] = [];

    class Slow extends FakeBrain {
      override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
        const r = await super.run(request, trace);
        if (request.claudeCode) {
          // the developer, not the router
          log.push(`start ${request.instruction}`);
          await sleep(10);
          log.push(`end ${request.instruction}`);
        }
        return r;
      }
    }

    const turn = [
      result(ROUTE, { sessionId: "s-r" }),
      newBrainResult({ sessionId: "s-dev", text: "done" }),
    ];
    const brain = new Slow(...turn, ...turn, ...turn);
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());

    lobby.say("a1", { chat: "web:1" });
    lobby.say("a2", { chat: "web:1" });
    lobby.say("b1", { chat: "web:2" });
    await orch.waitIdle();

    assert.ok(log.indexOf("start a2") > log.indexOf("end a1")); // same chat: waits its turn
    assert.ok(log.indexOf("start b1") < log.indexOf("end a1")); // another chat: runs alongside
  }
  {
    // While a chat's developer works (web or VS Code), what the human types goes to it; what
    // it has not read by the end of its run is the chat's next turn, within this one.
    class Listening extends FakeBrain {
      atWork = new Latch();
      go = new Latch();
      heard: string[] = [];

      override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
        const r = await super.run(request, trace);
        if (request.claudeCode) {
          // the developer, not the router
          this.atWork.set();
          if (request.instruction === "fix the login") {
            const more = request.steers;
            assert.ok(more);
            this.heard.push((await more()).text);
          }
          await this.go.wait();
        }
        return r;
      }
    }

    const turn = [
      result(ROUTE, { sessionId: "s-r" }),
      newBrainResult({ sessionId: "s-dev", text: "done" }),
    ];
    const brain = new Listening(...turn, ...turn, ...turn, ...turn);
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const approvals = new Approvals(human);
    const steering = new Steering(human, approvals);
    const lobby = newLobby(orch, brain, sessions, human, { ...lobbyDeps(), steering, approvals });
    const told: boolean[] = [];

    told.push(steering.tell("web:1", "nobody is at work yet"));
    lobby.say("fix the login", { chat: "web:1" });
    await brain.atWork.wait();
    told.push(steering.tell("web:1", "use the new endpoint"));
    told.push(steering.tell("web:1", "and add a test")); // never read by this run
    brain.go.set();
    await orch.waitIdle();
    brain.atWork = new Latch();
    brain.go = new Latch();
    lobby.say("rename it", { chat: "vscode:1" });
    await brain.atWork.wait();
    told.push(steering.tell("vscode:1", "and the tests"));
    brain.go.set();
    await orch.waitIdle();

    assert.deepEqual(told, [false, true, true, true]);
    assert.deepEqual(brain.heard, ["use the new endpoint"]);
    const developer = brain.requests.filter((r) => r.claudeCode).map((r) => r.instruction);
    assert.deepEqual(developer, ["fix the login", "and add a test", "rename it", "and the tests"]);
  }
});

test("test_the_developer_works_until_the_repos_checks_pass_or_the_same_failure_comes_twice_and_a_stopped_turn_stops_its_running_check", async () => {
  {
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
    writeFileSync(path.join(repo, CHECKS_FILE), `[checks.tests]\nrun = ${argv}\n`, "utf-8");

    /** Each time the hook sends the developer back, it writes its next try. */
    class Fixing extends FakeBrain {
      told: string[] = [];
      readonly tries: string[];

      constructor(tries: string[], ...results: BrainResult[]) {
        super(...results);
        this.tries = tries;
      }

      override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
        const stop = request.beforeStop;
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
        result(ROUTE, { sessionId: "s-r" }),
        newBrainResult({ sessionId: "s-dev", text: "done" }),
      );
      const human = new FakeChatHumans();
      const sessions = new InMemorySessionStore();
      const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
      const lobby = newLobby(orch, brain, sessions, human, {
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
  }
  {
    // Stop reaches the check the developer's hook started: it ends promptly (no "checks
    // passed" afterwards) and the project's checks lock is free for the next run.
    const repo = tmpDir();
    mkdirSync(path.join(repo, ".luxebots"));
    const argv = (code: string) =>
      JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", code]);
    const hang = "require('fs').writeFileSync('started.txt', '1'); setInterval(() => {}, 1000)";
    writeFileSync(path.join(repo, CHECKS_FILE), `[checks.hang]\nrun = ${argv(hang)}\n`, "utf-8");

    class Checking extends FakeBrain {
      ended: unknown = null;

      override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
        try {
          await request.beforeStop?.(true);
        } catch (e) {
          this.ended = e;
          throw e;
        }
        return super.run(request, trace);
      }
    }

    const brain = new Checking(result(ROUTE, { sessionId: "s-r" }));
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, {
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
  }
});

test("test_the_router_starts_the_gated_flow_and_answers_its_gate_in_words_never_on_a_guess_and_a_members_gates_are_the_owners", async () => {
  {
    // A big feature goes into the flow; a later "ok" for the waiting gate approves it,
    // "no, ..." rejects it with the human's words as the reason. The router sees the gates.
    const brain = new FakeBrain(
      result({ ...ROUTE, flow: "start" }, { sessionId: "s-r1" }),
      result(SPEC, { sessionId: "s-ba", costUsd: 0.1 }),
    );
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());

    await lobby.say("build a login screen with an API", { chat: "vscode:1" }).promise;
    await orch.waitIdle();
    const [fid] = orch.featureIds();
    assert.equal(orch.featureIds().length, 1);
    brain.queue(
      result(
        { ...ROUTE, flow: "decide", featureId: fid, approved: false, reason: "add a logout too" },
        { sessionId: "s-r2" },
      ),
      result(SPEC, { sessionId: "s-ba2", costUsd: 0.1 }),
      result({ ...ROUTE, flow: "decide", featureId: fid, approved: true }, { sessionId: "s-r3" }),
      result(PLAN, { sessionId: "s-plan", costUsd: 0.1 }),
    );
    await lobby.say("no, add a logout too", { chat: "vscode:1" }).promise;
    await orch.waitIdle();
    await lobby.say("ok", { chat: "vscode:1" }).promise;
    await orch.waitIdle();

    const route2 = brain.requests[2];
    assert.ok(route2.systemPrompt.includes(fid) && route2.systemPrompt.includes("gate spec")); // router sees it
    assert.ok(brain.requests[3].instruction.includes("add a logout too")); // the BA redoes with the reason
    assert.equal(orch.feature(fid).state, State.PLAN_GATE); // spec approved, plan drafted
    const notes = human.notices.filter(([c]) => c === "vscode:1").map(([, t]) => t);
    assert.ok(notes[0].startsWith(`feature ${fid} started`));
    assert.equal(notes.at(-1), `feature ${fid} spec approved`);
  }
  {
    // Two gates wait in one chat: an "ok" that names neither asks which instead of
    // approving one (even when the router picks an id); naming the feature, or the
    // /approve command, decides exactly that one.
    const start = { ...ROUTE, flow: "start" };
    const plan = { tasks: [PLAN_TASK] };
    const brain = new FakeBrain(
      result(start, { sessionId: "s-r1" }),
      result(SPEC, { sessionId: "s-ba1", costUsd: 0.1 }),
      result(start, { sessionId: "s-r2" }),
      result(SPEC, { sessionId: "s-ba2", costUsd: 0.1 }),
    );
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const links = new Links();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      {},
      { ...lobbyDeps(), links, sleep: noWait }, // the plan sent back at the end has no scripted result: its retries do not wait
    );
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());
    const said: string[] = [];
    const say = async (_chat: string, text: string): Promise<void> => {
      said.push(text);
    };

    for (const request of ["build a login API", "build a CV page"]) {
      await lobby.say(request, { chat: "web:1" }).promise;
      await orch.waitIdle();
    }
    const [b, a] = links.features("web:1"); // latest first
    const ok = { ...ROUTE, flow: "decide", approved: true };
    brain.queue(result({ ...ok, featureId: b }, { sessionId: "s-r3" }));
    await lobby.say("ok", { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.deepEqual(new Set([a, b].map((f) => orch.feature(f).state)), new Set([State.SPEC_GATE]));
    assert.ok((human.notices.at(-1) as [string, string])[1].startsWith("Which gate?"));
    brain.queue(
      result({ ...ok, featureId: a }, { sessionId: "s-r4" }),
      result(plan, { sessionId: "s-plan", costUsd: 0.1 }),
      result(plan, { sessionId: "s-plan2", costUsd: 0.1 }),
    );
    await lobby.say(`ok ${a}`, { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.equal(orch.feature(a).state, State.PLAN_GATE);
    assert.equal(orch.feature(b).state, State.SPEC_GATE);
    const commands = new Commands(
      [featureCommands(answeringOf(orch, lobby, human), contextFor(brain, human, orch), () => {})],
      say,
    );
    await commands.run(`/approve ${b}`, { ...WEB_OWNER_CALL, chat: "web:1" });
    await orch.waitIdle();
    await commands.run(`/reject ${b}`, { ...WEB_OWNER_CALL, chat: "web:9" }); // it now waits at the plan gate

    assert.equal(orch.feature(b).state, State.PLANNING); // plan sent back, by the command
    assert.equal(said[0], `feature ${b} spec approved`);
    assert.ok(said[1].includes("plan rejected"));
    await orch.waitIdle(); // leave no job behind
  }
  {
    const brain = new FakeBrain(
      result({ ...ROUTE, flow: "start" }, { sessionId: "s-r1" }),
      result(SPEC, { sessionId: "s-ba", costUsd: 0.1 }),
    );
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const links = new Links();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      {},
      { ...lobbyDeps(), links },
    );
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());
    await lobby.say("u1: build a login API", { chat: "discord:7", seat: "member" }).promise;
    await orch.waitIdle();
    const [fid] = links.features("discord:7");
    assert.equal(orch.feature(fid).state, State.SPEC_GATE);
    brain.queue(
      result({ ...ROUTE, flow: "decide", featureId: fid, approved: true }, { sessionId: "s-r2" }),
    );
    await lobby.say("u1: ok", { chat: "discord:7", seat: "member" }).promise;
    await orch.waitIdle();
    assert.equal(orch.feature(fid).state, State.SPEC_GATE);
    assert.deepEqual(human.notices.at(-1), [
      "discord:7",
      "a gate is answered by the owner of this bot, in the web UI",
    ]);
  }
});

test("test_agents_use_the_tools_of_where_their_request_came_from_and_on_a_company_server_a_feature_keeps_its_editor", async () => {
  {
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
      result({ ...ROUTE, flow: "start" }, { sessionId: "s-r" }),
      result(SPEC, { sessionId: "s-ba", costUsd: 0.1 }),
      result(oneTask, { sessionId: "s-plan", costUsd: 0.1 }),
    );
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      {},
      {
        ...lobbyDeps(),
        editorKit: (chat) => (chat === "vscode:1" ? kit : null),
      },
    );
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());

    await lobby.say("build a login API", { chat: "vscode:1", kit }).promise;
    await orch.waitIdle();
    const [fid] = orch.featureIds();
    assert.equal(await orch.decide(fid, true), "spec approved"); // on the web card
    await orch.waitIdle();
    brain.queue(
      result({ ...ROUTE, flow: "decide", featureId: fid, approved: true }, { sessionId: "s-r2" }),
      result(CHANGE, { sessionId: "s-se", costUsd: 0.1 }),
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
  }
  {
    // Company server (`Orchestrator.remote`): there are no built-ins to fall back on, so a
    // gate answered on the web (the card, or words typed in the web UI, which lends no tools)
    // leaves the feature's agents on the tools of the editor chat that started it. The web
    // still cannot start a feature.
    const nop = async (): Promise<string> => "";
    const kit = new Toolkit(
      [newHarnessTool({ name: "read_file", description: "", schema: {}, handler: nop })],
      { Read: ["read_file"], Glob: [], Grep: [], Edit: [], Write: [] },
    );
    const brain = new FakeBrain(
      result({ ...ROUTE, flow: "start" }, { sessionId: "s-r" }),
      result(SPEC, { sessionId: "s-ba", costUsd: 0.1 }),
      result({ tasks: [PLAN_TASK] }, { sessionId: "s-plan", costUsd: 0.1 }),
    );
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      {},
      { ...lobbyDeps(), remote: true, editorKit: (chat) => (chat === "vscode:1" ? kit : NO_TOOLS) },
    );
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());

    await lobby.say("build a login API", { chat: "vscode:1", kit }).promise;
    await orch.waitIdle();
    const [fid] = orch.featureIds();
    assert.equal(await orch.decide(fid, true), "spec approved"); // on the web card
    await orch.waitIdle();
    brain.queue(
      result({ ...ROUTE, flow: "decide", featureId: fid, approved: true }, { sessionId: "s-r2" }),
      result(CHANGE, { sessionId: "s-se", costUsd: 0.1 }),
      result({ ...ROUTE, flow: "start" }, { sessionId: "s-r3" }),
    );
    await lobby.say("ok", { chat: "vscode:1", kit: NO_TOOLS }).promise; // typed in the web UI
    await orch.waitIdle();
    await lobby.say("build a CV page", { chat: "web:1", kit: NO_TOOLS }).promise;
    await orch.waitIdle();

    const [, , plan, , se] = brain.requests;
    assert.deepEqual(
      plan.functions.map((f) => f.name),
      ["read_file"],
    );
    assert.deepEqual(
      se.functions.map((f) => f.name),
      ["read_file"],
    );
    assert.equal(brain.requests.length, 6);
    assert.equal(orch.featureIds().length, 1);
    assert.ok((human.notices.at(-1) as [string, string])[1].includes("Agent mode"));
  }
});
