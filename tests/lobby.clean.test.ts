import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { newRoute } from "../src/agents.ts";
import { FakeBrain } from "../src/brain.ts";
import { type BrainRequest, type BrainResult, newBrainResult, type Trace } from "../src/domain.ts";
import { FILE } from "../src/flow.ts";
import { DESK } from "../src/inbox.ts";
import { classify, Lobby } from "../src/lobby.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { IT, Roster } from "../src/roster.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const route = (department: string, flow = "none") =>
  newRoute({ department, flow, model: "sonnet", effort: "low" });

test("test_classify_says_where_a_message_goes_without_a_brain", () => {
  assert.equal(classify(route(IT), null, false, false, true), "developer");
  assert.equal(classify(route(IT, "start"), null, false, false, true), "start");
  assert.equal(classify(route(IT, "decide"), null, false, false, true), "decide");
  assert.equal(classify(route("legal"), null, false, false, true), "department");
  const desk = "the inbox's agent"; // classify only passes it on: no mailbox is needed
  assert.deepEqual(classify(route(DESK), desk, false, false, true), { desk });
  assert.equal(classify(route(DESK), null, false, false, true), "department"); // no inbox chosen
  // a flow named by a custom department is ignored; only a decision survives it
  assert.equal(classify(route("legal", "start"), null, false, false, true), "department");
  assert.equal(classify(route("legal", "decide"), null, false, false, true), "decide");
});

test("test_classify_sends_start_and_decide_to_the_developer_while_the_flow_is_off", () => {
  assert.equal(classify(route(IT, "start"), null, false, false, false), "developer");
  assert.equal(classify(route(IT, "decide"), null, false, false, false), "developer");
  assert.equal(classify(route("legal", "decide"), null, false, false, false), "department");
  assert.equal(classify(route(IT, "start"), null, true, true, false), "developer"); // not even ask-only
});

test("test_classify_keeps_ask_mode_from_starting_or_deciding", () => {
  assert.equal(classify(route(IT, "start"), null, true, true, true), "ask_only");
  assert.equal(classify(route(IT, "decide"), null, true, false, true), "ask_only");
  assert.equal(classify(route(IT, "decide"), null, true, true, true), "decide"); // a company server's feature keeps its own chat's tools
  assert.equal(classify(route(IT), null, true, false, true), "developer"); // a question is still answered
});

test("test_an_agent_that_cannot_be_built_ends_in_a_could_not_answer_notice", async () => {
  const brain = new FakeBrain(
    newBrainResult({
      session_id: "r",
      text: "",
      structured: {
        department: "legal",
        model: "sonnet",
        effort: "low",
        flow: "none",
        feature_id: "",
        approved: false,
        reason: "",
      },
    }),
  );
  const human = new FakeHumans();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const broken = {
    name: "legal",
    get prompt(): string {
      throw new Error("persona unreadable");
    },
  };
  const roster = new Roster();
  roster.department = () => broken as never;
  roster.departments = () => new Map([["legal", "law"]]);
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
    ...lobbyDeps(),
    roster,
  });
  await lobby.say("hi", { chat: "web:1" }).promise; // resolves: the turn does not reject
  assert.deepEqual(human.notices, [["web:1", "legal could not answer: persona unreadable"]]);
});

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

/**
 * Routes every message to the developer and keeps what its Stop hook (`before_stop`) was; `atStop`
 * runs just before the hook does, as the developer's last edit would.
 */
class Developer extends FakeBrain {
  stop: BrainRequest["before_stop"] = null;
  /** what the hook said when asked: undefined = there was none */
  said: string | null | undefined;
  atStop: (() => void) | null = null;

  override async run(request: BrainRequest, _trace?: Trace): Promise<BrainResult> {
    if (!request.claude_code) {
      return newBrainResult({ session_id: "s-r", text: "", structured: ROUTE });
    }
    this.stop = request.before_stop;
    this.atStop?.();
    this.said = await request.before_stop?.(true);
    return newBrainResult({ session_id: "s-dev", text: "done" });
  }
}

/** A lobby working in `repo` over `brain`. */
function lobbyIn(repo: string, brain: Developer, deps = lobbyDeps()) {
  const human = new FakeHumans();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, { ...deps, cwd: repo });
  return { lobby, human, orch };
}

const declared = (repo: string, toml: string) => {
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  writeFileSync(path.join(repo, FILE), toml, "utf-8");
};

test("test_a_developer_that_cannot_start_stops_listening_to_its_chat", async () => {
  const deps = lobbyDeps();
  deps.settings.cacheTtl = () => {
    throw new Error("no ttl");
  };
  const { lobby } = lobbyIn(tmpDir(), new Developer(), deps);
  await assert.rejects(lobby.say("fix it", { chat: "web:1" }).promise, /no ttl/);
  assert.equal(lobby.tell("web:1", "anyone there?"), false); // said, not queued for nobody
});

test("test_a_broken_checks_file_runs_nothing_and_the_chat_is_told_why", async () => {
  const repo = tmpDir();
  declared(repo, "[checks.tests\nrun = 1");
  const brain = new Developer();
  const { lobby, human, orch } = lobbyIn(repo, brain);
  await lobby.say("fix it", { chat: "web:1" }).promise;
  await orch.waitIdle();
  assert.equal(brain.said, null); // the hook lets it stop: the file is the human's to fix
  assert.equal(human.notices.length, 1);
  const [[chat, text]] = human.notices;
  assert.equal(chat, "web:1");
  assert.match(text, /^checks not run: \.luxebots\/checks\.toml: /);
});

test("test_a_checks_file_broken_during_the_turn_is_told_not_fixed_in_passing", async () => {
  const repo = tmpDir();
  const ok = JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", "0"]);
  declared(repo, `[checks.tests]\nrun = ${ok}\n`);
  const brain = new Developer();
  brain.atStop = () => declared(repo, "[checks.tests\nrun = 1");
  const { lobby, human, orch } = lobbyIn(repo, brain);
  await lobby.say("fix it", { chat: "web:1" }).promise;
  await orch.waitIdle();
  assert.equal(brain.said, null); // the hook let it stop, with nothing to fix
  assert.equal(human.notices.length, 1);
  assert.match(human.notices[0][1], /^checks not run: \.luxebots\/checks\.toml: /);
});

test("test_a_repo_without_a_checks_file_gives_the_developer_no_hook", async () => {
  const repo = tmpDir();
  const brain = new Developer();
  const { lobby, human, orch } = lobbyIn(repo, brain);
  await lobby.say("fix it", { chat: "web:1" }).promise;
  await orch.waitIdle();
  assert.equal(brain.stop, null);
  assert.deepEqual(human.notices, []);
});
