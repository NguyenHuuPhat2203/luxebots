import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Roster } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { changeKey } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  Role,
  type TraceListener,
} from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { Settings } from "../src/core/settings.ts";
import { type ChatHold, Conductor, chatHolder, taskHolder } from "../src/orchestrator/conductor.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { AgentRunner } from "../src/orchestrator/runner.ts";
import { EventKind, Feature, Gate, newEvent, newLimits } from "../src/orchestrator/state.ts";
import { EventStore, FeatureChats } from "../src/orchestrator/store.ts";
import * as checks from "../src/repo/checks.ts";
import { sleep } from "../src/std/aio.ts";
import { lobbyDependencies, noWait, temporaryFolder } from "./support/helpers.ts";
import { CHAT, writerLobby } from "./support/writer.ts";

const signal: AbortSignal = new AbortController().signal;

async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; !ok(); i++) {
    assert.ok(i < 500, "it never happened");
    await sleep(10);
  }
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });

test("test_a_task_or_a_chat_holds_the_files_of_its_open_change_in_its_own_tree_and_never_blocks_itself", async () => {
  {
    const repo = temporaryFolder();
    const conductor = new Conductor();
    const t1 = taskHolder("F", "t1");
    conductor.hold(t1, ["src/auth.ts", "lib/"], repo);
    const web2 = chatHolder("web:2");
    const held = "is held by task t1 of feature F until that change is approved or rejected";
    assert.ok(
      conductor
        .claimWrite(web2, path.join(repo, "src", "auth.ts"), repo)
        ?.startsWith(`src/auth.ts ${held}`),
    );
    assert.ok(
      conductor.claimWrite(web2, "lib/deep/x.ts", repo)?.startsWith(`lib/deep/x.ts ${held}`),
      "a declared folder holds what is in it",
    );
    assert.equal(conductor.claimWrite(t1, "src/auth.ts", repo), null);
    assert.equal(conductor.refusal(web2, "free.ts", repo), null);
    conductor.claim(t1, "free.ts", repo);
    assert.notEqual(conductor.refusal(web2, "free.ts", repo), null, "a claim holds the file");
    assert.equal(
      conductor.claimWrite(web2, path.join(temporaryFolder(), "elsewhere.ts"), repo),
      null,
    );
    conductor.settle("F", new Set(["t1"]));
    assert.notEqual(conductor.claimWrite(web2, "src/auth.ts", repo), null);
    conductor.settle("F", new Set());
    assert.equal(conductor.claimWrite(web2, "src/auth.ts", repo), null);
  }
  {
    const repo = temporaryFolder();
    const conductor = new Conductor();
    conductor.watch(() => [{ chat: "web:1", id: 3, cwd: repo, files: ["a.ts"] }]);
    assert.equal(conductor.claimWrite(chatHolder("web:1"), "a.ts", repo), null);
    const said = conductor.claimWrite(chatHolder("web:2"), path.join(repo, "a.ts"), repo) ?? "";
    assert.ok(
      said.startsWith(
        "a.ts is held by change #3 of chat web:1 until that change is approved or rejected",
      ),
    );
    assert.notEqual(conductor.claimWrite(taskHolder("F", "t1"), "a.ts", repo), null);
    assert.equal(conductor.claimWrite(chatHolder("web:2"), "b.ts", repo), null);
  }
  {
    const repo = temporaryFolder();
    const tree = temporaryFolder();
    const conductor = new Conductor({ quietMs: 2000 });
    const t1 = taskHolder("F", "t1");
    const web1 = chatHolder("web:1");
    conductor.hold(t1, ["src/auth.ts", "lib/"], tree);
    assert.equal(conductor.claimWrite(web1, "src/auth.ts", repo), null);
    conductor.watch(() => [
      { chat: "web:1", id: 1, cwd: repo, files: ["src/auth.ts", "src/other.ts"] },
    ]);
    const mine = ["src/auth.ts", "src/other.ts", "lib/x.ts"];
    assert.deepEqual(conductor.elsewhere(web1, mine, repo), [
      "src/auth.ts (task t1 of feature F)",
      "lib/x.ts (task t1 of feature F)",
    ]);
    assert.deepEqual(conductor.elsewhere(t1, ["src/auth.ts"], tree), [
      "src/auth.ts (change #1 of chat web:1)",
    ]);
    assert.deepEqual(conductor.elsewhere(chatHolder("web:2"), ["src/auth.ts"], repo), [
      "src/auth.ts (task t1 of feature F)",
    ]);
    const writing = Promise.withResolvers<void>();
    const run = conductor.running(t1, tree, () => writing.promise);
    conductor.wrote(t1);
    assert.deepEqual(conductor.busy(web1, 0, repo), []);
    assert.deepEqual(conductor.busy(chatHolder("web:2"), 0, tree), ["task t1 of feature F"]);
    const startedMs = Date.now();
    await conductor.quiet(web1, repo);
    assert.ok(Date.now() - startedMs < 1000, "nothing is half done in the repo's tree");
    writing.resolve();
    await run;
  }
});

test("test_a_task_waits_for_a_held_file_or_a_coupled_one_being_written_and_quiet_waits_not_for_ever", async () => {
  {
    const repo = temporaryFolder();
    const conductor = new Conductor();
    let open: ChatHold[] = [{ chat: "web:1", id: 3, cwd: repo, files: ["a.ts"] }];
    conductor.watch(() => open);
    const said: string[] = [];
    const t1 = taskHolder("F", "t1");
    let started = false;
    const admitted = conductor
      .admit(
        t1,
        ["a.ts"],
        repo,
        signal,
        async (text: string): Promise<void> => void said.push(text),
      )
      .then(() => {
        started = true;
      });
    await until(() => said.length > 0);
    assert.deepEqual(said, [
      "task t1 of feature F waits: a.ts is held by change #3 of chat web:1 until that change is approved or rejected",
    ]);
    conductor.wake();
    await sleep(20);
    assert.equal(started, false);
    open = [];
    conductor.wake();
    await admitted;
    assert.equal(said.at(-1), "task t1 of feature F starts");
    assert.ok(
      conductor
        .claimWrite(chatHolder("web:1"), "a.ts", repo)
        ?.includes("held by task t1 of feature F"),
    );
  }
  {
    const repo = temporaryFolder();
    git(repo, "init", "-q");
    for (let i = 0; i < 3; i++) {
      writeFileSync(path.join(repo, "a.ts"), `${i}\n`);
      writeFileSync(path.join(repo, "b.ts"), `${i}\n`);
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", `c${i}`);
    }
    const conductor = new Conductor();
    conductor.watch(() => [{ chat: "web:1", id: 1, cwd: repo, files: ["b.ts"] }]);
    const writing = Promise.withResolvers<void>();
    const run = conductor.running(chatHolder("web:1"), repo, () => writing.promise);
    const said: string[] = [];
    const admitted = conductor.admit(
      taskHolder("F", "t1"),
      ["a.ts"],
      repo,
      signal,
      async (text: string): Promise<void> => {
        said.push(text);
      },
    );
    await until(() => said.length > 0);
    assert.equal(
      said[0],
      "task t1 of feature F waits: a.ts goes with b.ts (changed together in 3 of 3 commits), and chat web:1 is writing now",
    );
    writing.resolve();
    await run;
    await admitted;
    assert.equal(said.at(-1), "task t1 of feature F starts");
  }
  {
    const repo = temporaryFolder();
    const conductor = new Conductor({ quietMs: 60 });
    const asker = chatHolder("web:1");
    const web2 = chatHolder("web:2");
    const other = Promise.withResolvers<void>();
    const run = conductor.running(web2, repo, () => other.promise);
    const later = (): number => Date.now() + 1;
    assert.deepEqual(conductor.busy(asker, later(), repo), []);
    conductor.wrote(web2);
    assert.deepEqual(conductor.busy(asker, later(), repo), ["chat web:2"]);
    await conductor.checking(web2, async () => {
      assert.deepEqual(conductor.busy(asker, later(), repo), []);
    });
    let quiet = false;
    const waiting = conductor.quiet(asker, repo).then(() => {
      quiet = true;
    });
    await sleep(10);
    assert.equal(quiet, false);
    other.resolve();
    await run;
    await waiting;
    assert.equal(quiet, true);
    const never = Promise.withResolvers<void>();
    const web3 = chatHolder("web:3");
    const stuck = conductor.running(web3, repo, () => never.promise);
    conductor.wrote(web3);
    const startedMs = Date.now();
    await conductor.quiet(asker, repo);
    assert.ok(Date.now() - startedMs >= 50);
    never.resolve();
    await stuck;
  }
});

class Writing extends FakeBrain {
  private readonly repo: string;
  private readonly writes: Record<string, string>[];
  readonly refused: string[] = [];

  constructor(repo: string, writes: Record<string, string>[], ...results: BrainResult[]) {
    super(...results);
    this.repo = repo;
    this.writes = writes;
  }

  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
    if (request.beforeWrite) {
      for (const [name, text] of Object.entries(this.writes.shift() ?? {})) {
        const file = path.join(this.repo, name);
        const refusal = request.beforeWrite(file);
        if (refusal !== null) {
          this.refused.push(refusal);
          continue;
        }
        writeFileSync(file, text, "utf-8");
      }
    }
    return super.run(request, trace);
  }
}

const result = (sessionId: string, structured: unknown): BrainResult =>
  newBrainResult({ sessionId, text: "", structured });
const SPEC = {
  title: "Export",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN = {
  tasks: [
    { id: "api", role: "software-engineer", instruction: "api", dependsOn: [], files: ["api.py"] },
  ],
};
const CHANGE = { status: "changed", summary: "done" };
const everyRole = (dir: string): Record<string, string> =>
  Object.fromEntries(Object.values(Role).map((r) => [r, dir]));

test("test_a_coders_change_holds_its_files_until_decided_and_after_a_restart_and_its_task_waits_for_a_chats_file", async () => {
  {
    const repo = temporaryFolder();
    writeFileSync(path.join(repo, "api.py"), "old\n", "utf-8");
    const brain = new Writing(
      repo,
      [{ "api.py": "new\n", "extra.py": "x\n" }],
      result("s-ba", SPEC),
      result("s-plan", PLAN),
      result("s-se", CHANGE),
    );
    const human = new FakeChatHumans();
    const store = new EventStore();
    const orch = new Orchestrator(
      store,
      brain,
      new InMemorySessionStore(),
      human,
      everyRole(repo),
      {
        ...lobbyDependencies(),
        sleep: noWait,
      },
    );
    await orch.handle(newEvent("F", EventKind.REQUESTED, { request: "r", bypass: true }));
    await orch.waitIdle();
    assert.deepEqual(human.asked.at(-1), ["F", Gate.CHANGE, "api"]);
    const chat = chatHolder("web:1");
    const held = (asked: Conductor): boolean[] =>
      ["api.py", "extra.py"].map((file) => asked.claimWrite(chat, file, repo) !== null);
    assert.deepEqual(held(orch.conductor), [true, true]);

    const again = new Orchestrator(
      store,
      brain,
      new InMemorySessionStore(),
      human,
      everyRole(repo),
      { ...lobbyDependencies(), sleep: noWait },
    );
    assert.deepEqual(held(again.conductor), [false, false]);
    await again.resume();
    assert.deepEqual(held(again.conductor), [true, true]);

    await again.decide("F", true);
    await again.waitIdle();
    assert.deepEqual(held(again.conductor), [false, false]);
  }
  {
    const repo = temporaryFolder();
    const brain = new Writing(
      repo,
      [{ "api.py": "new\n" }],
      result("s-ba", SPEC),
      result("s-plan", PLAN),
      result("s-se", CHANGE),
    );
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      everyRole(repo),
      { ...lobbyDependencies(), sleep: noWait },
    );
    let open: ChatHold[] = [{ chat: "web:1", id: 1, cwd: repo, files: ["api.py"] }];
    orch.conductor.watch(() => open);
    await orch.handle(newEvent("F", EventKind.REQUESTED, { request: "r", bypass: true }));
    const waits =
      "task api of feature F waits: api.py is held by change #1 of chat web:1 until that change is approved or rejected";
    await until(() => human.notices.some((n) => n[1] === waits));
    const asked = brain.requests.length;
    await sleep(20);
    assert.equal(brain.requests.length, asked);
    open = [];
    orch.conductor.wake();
    await orch.waitIdle();
    assert.ok(human.notices.some((n) => n[1] === "task api of feature F starts"));
    assert.deepEqual(human.asked.at(-1), ["F", Gate.CHANGE, "api"]);
    assert.equal(readFileSync(path.join(repo, "api.py"), "utf-8"), "new\n");
  }
});

test("test_a_chat_cannot_write_a_file_another_chats_change_holds_and_red_checks_while_another_job_writes_run_again", async () => {
  {
    const env = writerLobby();
    env.put("x.ts", "old\n");
    await env.turn({ "x.ts": "from web:1\n" });
    env.brain.script = { "x.ts": "from web:2\n", "y.ts": "y\n" };
    await env.lobby.say("do it", { chat: "web:2" }).promise;
    await env.orchestrator.waitIdle();
    assert.equal(env.read("x.ts"), "from web:1\n");
    assert.equal(env.read("y.ts"), "y\n");
    assert.ok(
      env.brain.refused
        .at(-1)
        ?.startsWith(
          "x.ts is held by change #1 of chat web:1 until that change is approved or rejected",
        ),
    );
    const approve = { approved: true, reason: "", scope: "once" as const };
    assert.equal(env.lobby.answerSlip(CHAT, changeKey(1), approve), "change #1 approved");
    env.brain.script = { "x.ts": "from web:2\n" };
    await env.lobby.say("again", { chat: "web:2" }).promise;
    await env.orchestrator.waitIdle();
    assert.equal(env.read("x.ts"), "from web:2\n");
  }
  {
    const repo = temporaryFolder();
    mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
    const ok = JSON.stringify([
      process.execPath.replaceAll("\\", "/"),
      "-e",
      "process.exit(require('fs').existsSync('ok') ? 0 : 1)",
    ]);
    writeFileSync(path.join(repo, CHECKS_FILE), `[checks.ok]\nrun = ${ok}\n`, "utf-8");
    const conductor = new Conductor();
    const tmp = temporaryFolder();
    const runner = new AgentRunner({
      refusal: checks.NEVER_REFUSED,
      brain: new FakeBrain(),
      sessions: new InMemorySessionStore(),
      roster: new Roster(path.join(tmp, "agents")),
      settings: new Settings(path.join(tmp, "settings.json")),
      memory: null,
      links: new FeatureChats(),
      repos: {},
      conductor,
      limits: newLimits(),
      shots: null,
      isCompanyServer: false,
      notify: async () => {},
      feature: () => new Feature("F"),
      onTrace: null,
      sleep: noWait,
    });
    const declared = checks.load(repo, { refusal: checks.NEVER_REFUSED });
    const t1 = taskHolder("F", "t1");

    const said: string[] = [];
    const say = async (text: string): Promise<void> => void said.push(text);
    const [alone] = await runner.runChecks(repo, declared, { holder: t1, say });
    assert.deepEqual([alone.ok, said], [false, []]);

    const writing = Promise.withResolvers<void>();
    const other = conductor.running(chatHolder("web:2"), repo, () => writing.promise);
    conductor.wrote(chatHolder("web:2"));
    const ran = runner.runChecks(repo, declared, { holder: t1, say });
    await until(() => said.length > 0);
    assert.deepEqual(said, [
      "checks red while chat web:2 was writing: not counted, they run again once it has stopped",
    ]);
    writeFileSync(path.join(repo, "ok"), "", "utf-8");
    writing.resolve();
    await other;
    const [again] = await ran;
    assert.equal(again.ok, true);
  }
});
