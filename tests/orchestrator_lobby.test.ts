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
import { EventStore, FeatureChats } from "../src/orchestrator/store.ts";
import * as checks from "../src/repo/checks.ts";
import { featureCommands } from "../src/server/commands/features.ts";
import { Commands } from "../src/server/commands/index.ts";
import { ASK_MODE_TOOLKIT, NO_TOOLS } from "../src/server/editor/tools.ts";
import { Latch, sleep } from "../src/std/aio.ts";
import {
  answeringOf,
  contextFor,
  flowsOn,
  lobbyDependencies,
  newLobby,
  noWait,
  temporaryFolder,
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
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());

    lobby.say("fix the bug", { chat: "web:1", model: "claude-opus-5-5", effort: "low" });
    await orch.waitIdle();

    const [, dev] = brain.requests;
    for (const tool of ["Edit", "Write", "Bash", "Agent"])
      assert.ok(dev.access.tools.includes(tool), tool);
    assert.deepEqual(
      dev.access.functions.map((f) => f.name),
      ["save_skill", "read_pdf"],
      "its one harness tool",
    );
    const crew = new Map(dev.access.subagents.map((s) => [s.name, s]));
    assert.deepEqual([...crew.keys()].sort(), ["review", "test"]);
    assert.ok(crew.get("test")?.tools.includes("Write"));
    assert.ok(!crew.get("review")?.tools.includes("Edit"));
    assert.ok(!crew.get("test")?.tools.includes("Bash"));
    assert.ok(
      [...crew.values()].every((s) => s.prompt.includes(COMMON)),
      "shared rules reach subagents too",
    );
    assert.deepEqual([dev.model, dev.effort], ["claude-opus-5-5", "low"], "the human's pick wins");
    assert.equal(sessions.get("web:1", Role.SOFTWARE_ENGINEER), "s-dev", "the chat's own session");
    assert.equal(sessions.get("", Role.SOFTWARE_ENGINEER), null);
    assert.deepEqual(orch.featureIds(), []);
  }
  {
    const tmp = temporaryFolder();
    const settings = flowsOn(new Settings(path.join(tmp, "settings.json")));
    settings.setRoleModel("business-analyst", { model: "opus", effort: "high" });
    settings.setRoleModel("software-engineer", { model: "haiku" });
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
      null,
      { ...lobbyDependencies(), settings },
    );
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDependencies(),
      settings,
    });

    lobby.say("hi", { model: "claude-sonnet-5-5", effort: "low" });
    await orch.waitIdle();
    await orch.handle(
      newEvent("F7", EventKind.REQUESTED, { request: "r", model: "claude-sonnet-5-5" }),
    );
    await orch.waitIdle();

    const [, dev, analyst] = brain.requests;
    assert.deepEqual([dev.model, dev.effort], ["haiku", "low"], "/settings beats the pick");
    assert.equal(analyst.model, "opus");
    assert.equal(analyst.effort, "high");
  }
  {
    const brain = new FakeBrain(result({ ...ROUTE, flow: "start" }, { sessionId: "s-r" }));
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());

    await lobby.say("build a login API", { chat: "vscode:2", kit: ASK_MODE_TOOLKIT }).promise;
    await orch.waitIdle();

    assert.deepEqual(orch.featureIds(), []);
    assert.ok(human.notices.at(-1)?.text.includes("Agent mode"));
    const crew = new FakeBrain(newBrainResult({ sessionId: "s", text: "ok" }));
    const dev = new DeveloperAgent(crew, sessions, { kit: ASK_MODE_TOOLKIT });
    assert.deepEqual(
      dev.tools,
      ["Read", "Glob", "Grep", "WebSearch", "WebFetch", "Agent", "SendMessage"],
      "no edits, no shell",
    );
    await dev.run(newAgentTask({ channel: "web:9", instruction: "go", cwd: "." }));
    assert.ok(
      crew.requests[0].access.subagents.every((s) => s.tools.join() === "Read,Glob,Grep"),
      "nor for the crew",
    );
  }
});

test("test_a_chat_takes_one_turn_at_a_time_while_others_run_alongside_and_its_developer_hears_what_the_human_types_while_it_works", async () => {
  {
    const log: string[] = [];

    class Slow extends FakeBrain {
      override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
        const logged = await super.run(request, trace);
        if (request.claudeCode) {
          log.push(`start ${request.instruction}`);
          await sleep(10);
          log.push(`end ${request.instruction}`);
        }
        return logged;
      }
    }

    const turn = [
      result(ROUTE, { sessionId: "s-r" }),
      newBrainResult({ sessionId: "s-dev", text: "done" }),
    ];
    const brain = new Slow(...turn, ...turn, ...turn);
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());

    lobby.say("a1", { chat: "web:1" });
    lobby.say("a2", { chat: "web:1" });
    lobby.say("b1", { chat: "web:2" });
    await orch.waitIdle();

    assert.ok(log.indexOf("start a2") > log.indexOf("end a1"), "same chat: waits its turn");
    assert.ok(log.indexOf("start b1") < log.indexOf("end a1"), "another chat: runs alongside");
  }
  {
    class Listening extends FakeBrain {
      atWork = new Latch();
      release = new Latch();
      heard: string[] = [];

      override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
        const answered = await super.run(request, trace);
        if (request.claudeCode) {
          this.atWork.set();
          if (request.instruction === "fix the login") {
            const more = request.live.steers;
            assert.ok(more);
            this.heard.push((await more()).text);
          }
          await this.release.wait();
        }
        return answered;
      }
    }

    const turn = [
      result(ROUTE, { sessionId: "s-r" }),
      newBrainResult({ sessionId: "s-dev", text: "done" }),
    ];
    const brain = new Listening(...turn, ...turn, ...turn, ...turn);
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const approvals = new Approvals(human);
    const steering = new Steering(human, approvals);
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDependencies(),
      steering,
      approvals,
    });
    const told: boolean[] = [];

    told.push(steering.tell("web:1", "nobody is at work yet"));
    lobby.say("fix the login", { chat: "web:1" });
    await brain.atWork.wait();
    told.push(steering.tell("web:1", "use the new endpoint"));
    told.push(steering.tell("web:1", "and add a test"));
    brain.release.set();
    await orch.waitIdle();
    brain.atWork = new Latch();
    brain.release = new Latch();
    lobby.say("rename it", { chat: "vscode:1" });
    await brain.atWork.wait();
    told.push(steering.tell("vscode:1", "and the tests"));
    brain.release.set();
    await orch.waitIdle();

    assert.deepEqual(told, [false, true, true, true]);
    assert.deepEqual(brain.heard, ["use the new endpoint"]);
    const developer = brain.requests.filter((r) => r.claudeCode).map((r) => r.instruction);
    assert.deepEqual(developer, ["fix the login", "and add a test", "rename it", "and the tests"]);
  }
});

test("test_the_developer_works_until_the_repos_checks_pass_or_the_same_failure_comes_twice_and_a_stopped_turn_stops_its_running_check", async () => {
  {
    const repo = temporaryFolder();
    mkdirSync(path.join(repo, ".luxebots"));
    const code =
      "const n = require('fs').readFileSync('n.txt', 'utf8');" +
      " console.log('try', n, 'took', Number(process.hrtime.bigint() % 997n), 'ms');" +
      " process.exit(n === '2' ? 0 : 1)";
    const argv = JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", code]);
    writeFileSync(path.join(repo, CHECKS_FILE), `[checks.tests]\nrun = ${argv}\n`, "utf-8");

    class Fixing extends FakeBrain {
      told: string[] = [];
      readonly tries: string[];

      constructor(tries: string[], ...results: BrainResult[]) {
        super(...results);
        this.tries = tries;
      }

      override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
        const stop = request.hooks.beforeStop;
        if (stop) {
          for (const attempt of this.tries) {
            writeFileSync(path.join(repo, "n.txt"), attempt, "utf-8");
            const reason = await stop({ wroteFile: true });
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
      const orch = new Orchestrator(
        new EventStore(),
        brain,
        sessions,
        human,
        null,
        lobbyDependencies(),
      );
      const lobby = newLobby(orch, brain, sessions, human, {
        ...lobbyDependencies(),
        cwd: repo,
      });

      lobby.say("fix it", { chat: "web:1" });
      await orch.waitIdle();
      return [brain.told, human.notices.at(-1)?.text ?? ""];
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
    [told, said] = await turn(["0", "0", "2"]);
    assert.equal(told.length, 1);
    assert.equal(said, "checks still failing (the same failure twice): tests");
  }
  {
    const repo = temporaryFolder();
    mkdirSync(path.join(repo, ".luxebots"));
    const argv = (code: string): string =>
      JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", code]);
    const hang = "require('fs').writeFileSync('started.txt', '1'); setInterval(() => {}, 1000)";
    writeFileSync(path.join(repo, CHECKS_FILE), `[checks.hang]\nrun = ${argv(hang)}\n`, "utf-8");

    class Checking extends FakeBrain {
      ended: unknown = null;

      override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
        try {
          await request.hooks.beforeStop?.({ wroteFile: true });
        } catch (error) {
          this.ended = error;
          throw error;
        }
        return super.run(request, trace);
      }
    }

    const brain = new Checking(result(ROUTE, { sessionId: "s-r" }));
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDependencies(),
      cwd: repo,
    });

    const turn = lobby.say("fix it", { chat: "web:1" });
    while (!existsSync(path.join(repo, "started.txt"))) await sleep(20);
    turn.abort();
    await assert.rejects(turn.promise, { name: "AbortError" });
    await orch.waitIdle();
    assert.equal((brain.ended as Error).name, "AbortError");
    assert.ok(!human.notices.some(({ text: said }) => said.startsWith("checks passed")));

    const ok = checks.load(repo, { refusal: checks.NEVER_REFUSED });
    ok.commands.set("ok", {
      argv: [process.execPath.replaceAll("\\", "/"), "-e", "0"],
      timeoutS: 30,
    });
    ok.commands.delete("hang");
    const [only] = await orch.runChecks(repo, ok);
    assert.equal(only.ok, true);
  }
});

test("test_the_router_starts_the_gated_flow_and_answers_its_gate_in_words_never_on_a_guess_and_a_members_gates_are_the_owners", async () => {
  {
    const brain = new FakeBrain(
      result({ ...ROUTE, flow: "start" }, { sessionId: "s-r1" }),
      result(SPEC, { sessionId: "s-ba", costUsd: 0.1 }),
    );
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());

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
    assert.ok(
      route2.systemPrompt.includes(fid) && route2.systemPrompt.includes("gate spec"),
      "router sees it",
    );
    assert.ok(
      brain.requests[3].instruction.includes("add a logout too"),
      "the BA redoes with the reason",
    );
    assert.equal(orch.feature(fid).state, State.PLAN_GATE, "spec approved, plan drafted");
    const notes = human.notices
      .filter(({ channel: c }) => c === "vscode:1")
      .map(({ text: t }) => t);
    assert.ok(notes[0].startsWith(`feature ${fid} started`));
    assert.equal(notes.at(-1), `feature ${fid} spec approved`);
  }
  {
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
    const links = new FeatureChats();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, null, {
      ...lobbyDependencies(),
      links,
      sleep: noWait,
    });
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());
    const said: string[] = [];
    const say = async (_chat: string, text: string): Promise<void> => {
      said.push(text);
    };

    for (const request of ["build a login API", "build a CV page"]) {
      await lobby.say(request, { chat: "web:1" }).promise;
      await orch.waitIdle();
    }
    const [logout, login] = links.featuresOf("web:1");
    const ok = { ...ROUTE, flow: "decide", approved: true };
    brain.queue(result({ ...ok, featureId: logout }, { sessionId: "s-r3" }));
    await lobby.say("ok", { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.deepEqual(
      new Set([login, logout].map((f) => orch.feature(f).state)),
      new Set([State.SPEC_GATE]),
    );
    assert.ok(human.notices.at(-1)?.text.startsWith("Which gate?"));
    brain.queue(
      result({ ...ok, featureId: login }, { sessionId: "s-r4" }),
      result(plan, { sessionId: "s-plan", costUsd: 0.1 }),
      result(plan, { sessionId: "s-plan2", costUsd: 0.1 }),
    );
    await lobby.say(`ok ${login}`, { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.equal(orch.feature(login).state, State.PLAN_GATE);
    assert.equal(orch.feature(logout).state, State.SPEC_GATE);
    const commands = new Commands(
      [featureCommands(answeringOf(orch, lobby, human), contextFor(brain, human, orch), () => {})],
      say,
    );
    await commands.run(`/approve ${logout}`, { ...WEB_OWNER_CALL, chat: "web:1" });
    await orch.waitIdle();
    await commands.run(`/reject ${logout}`, { ...WEB_OWNER_CALL, chat: "web:9" });

    assert.equal(orch.feature(logout).state, State.PLANNING, "plan sent back, by the command");
    assert.equal(said[0], `feature ${logout} spec approved`);
    assert.ok(said[1].includes("plan rejected"));
    await orch.waitIdle();
  }
  {
    const brain = new FakeBrain(
      result({ ...ROUTE, flow: "start" }, { sessionId: "s-r1" }),
      result(SPEC, { sessionId: "s-ba", costUsd: 0.1 }),
    );
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const links = new FeatureChats();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, null, {
      ...lobbyDependencies(),
      links,
    });
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());
    await lobby.say("u1: build a login API", { chat: "discord:7", seat: "member" }).promise;
    await orch.waitIdle();
    const [fid] = links.featuresOf("discord:7");
    assert.equal(orch.feature(fid).state, State.SPEC_GATE);
    brain.queue(
      result({ ...ROUTE, flow: "decide", featureId: fid, approved: true }, { sessionId: "s-r2" }),
    );
    await lobby.say("u1: ok", { chat: "discord:7", seat: "member" }).promise;
    await orch.waitIdle();
    assert.equal(orch.feature(fid).state, State.SPEC_GATE);
    assert.deepEqual(human.notices.at(-1), {
      channel: "discord:7",
      text: "a gate is answered by the owner of this bot, in the web UI",
    });
  }
});

test("test_agents_use_the_tools_of_where_their_request_came_from_and_on_a_company_server_a_feature_keeps_its_editor", async () => {
  {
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
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, null, {
      ...lobbyDependencies(),
      editorKit: (chat: string): Toolkit | null => (chat === "vscode:1" ? kit : null),
    });
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());

    await lobby.say("build a login API", { chat: "vscode:1", kit }).promise;
    await orch.waitIdle();
    const [fid] = orch.featureIds();
    assert.deepEqual(
      await orch.decide(fid, true),
      { gate: "spec", taskId: null, approved: true },
      "on the web card",
    );
    await orch.waitIdle();
    brain.queue(
      result({ ...ROUTE, flow: "decide", featureId: fid, approved: true }, { sessionId: "s-r2" }),
      result(CHANGE, { sessionId: "s-se", costUsd: 0.1 }),
    );
    await lobby.say("ok", { chat: "vscode:1", kit }).promise;
    await orch.waitIdle();

    const [, analyst, plan, , coder] = brain.requests;
    assert.deepEqual(analyst.access.tools, [], "read-only lent");
    assert.deepEqual(
      analyst.access.functions.map((f) => f.name),
      ["read_file"],
    );
    assert.ok(plan.access.tools.includes("Read"), "web: built-ins");
    assert.deepEqual(plan.access.functions, []);
    assert.deepEqual(coder.access.tools, []);
    assert.deepEqual(
      new Set(coder.access.functions.map((f) => f.name)),
      new Set(["read_file", "replace_string_in_file"]),
    );
  }
  {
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
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, null, {
      ...lobbyDependencies(),
      companyServer: true,
      editorKit: (chat: string): Toolkit => (chat === "vscode:1" ? kit : NO_TOOLS),
    });
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());

    await lobby.say("build a login API", { chat: "vscode:1", kit }).promise;
    await orch.waitIdle();
    const [fid] = orch.featureIds();
    assert.deepEqual(
      await orch.decide(fid, true),
      { gate: "spec", taskId: null, approved: true },
      "on the web card",
    );
    await orch.waitIdle();
    brain.queue(
      result({ ...ROUTE, flow: "decide", featureId: fid, approved: true }, { sessionId: "s-r2" }),
      result(CHANGE, { sessionId: "s-se", costUsd: 0.1 }),
      result({ ...ROUTE, flow: "start" }, { sessionId: "s-r3" }),
    );
    await lobby.say("ok", { chat: "vscode:1", kit: NO_TOOLS }).promise;
    await orch.waitIdle();
    await lobby.say("build a CV page", { chat: "web:1", kit: NO_TOOLS }).promise;
    await orch.waitIdle();

    const [, , plan, , coder] = brain.requests;
    assert.deepEqual(
      plan.access.functions.map((f) => f.name),
      ["read_file"],
    );
    assert.deepEqual(
      coder.access.functions.map((f) => f.name),
      ["read_file"],
    );
    assert.equal(brain.requests.length, 6);
    assert.equal(orch.featureIds().length, 1);
    assert.ok(human.notices.at(-1)?.text.includes("Agent mode"));
  }
});
