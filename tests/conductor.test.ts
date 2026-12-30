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
import { EventStore, Links } from "../src/orchestrator/store.ts";
import * as checks from "../src/repo/checks.ts";
import { sleep } from "../src/std/aio.ts";
import { lobbyDeps, noWait, tmpDir } from "./support/helpers.ts";
import { CHAT, writerLobby } from "./support/writer.ts";

const signal = new AbortController().signal;

/** Waits (a little at a time) until `ok` holds. */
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
    const repo = tmpDir();
    const c = new Conductor();
    const t1 = taskHolder("F", "t1");
    c.hold(t1, ["src/auth.ts", "lib/"], repo);
    const web2 = chatHolder("web:2");
    const held = "is held by task t1 of feature F until that change is approved or rejected";
    assert.ok(
      c.refuse(web2, path.join(repo, "src", "auth.ts"), repo)?.startsWith(`src/auth.ts ${held}`),
    );
    assert.ok(c.refuse(web2, "lib/deep/x.ts", repo)?.startsWith(`lib/deep/x.ts ${held}`)); // a declared folder holds what is in it
    assert.equal(c.refuse(t1, "src/auth.ts", repo), null); // its own
    assert.equal(c.refuse(web2, path.join(tmpDir(), "elsewhere.ts"), repo), null); // outside the repo: nobody's
    c.settle("F", new Set(["t1"])); // its change still waits
    assert.notEqual(c.refuse(web2, "src/auth.ts", repo), null);
    c.settle("F", new Set()); // decided
    assert.equal(c.refuse(web2, "src/auth.ts", repo), null);
  }
  {
    const repo = tmpDir();
    const c = new Conductor();
    c.watch(() => [{ chat: "web:1", id: 3, cwd: repo, files: ["a.ts"] }]);
    assert.equal(c.refuse(chatHolder("web:1"), "a.ts", repo), null);
    const said = c.refuse(chatHolder("web:2"), path.join(repo, "a.ts"), repo) ?? "";
    assert.ok(
      said.startsWith(
        "a.ts is held by change #3 of chat web:1 until that change is approved or rejected",
      ),
    );
    assert.notEqual(c.refuse(taskHolder("F", "t1"), "a.ts", repo), null);
    assert.equal(c.refuse(chatHolder("web:2"), "b.ts", repo), null);
  }
  {
    const repo = tmpDir();
    const tree = tmpDir(); // a feature's own worktree
    const c = new Conductor({ quietMs: 2000 });
    const t1 = taskHolder("F", "t1");
    const web1 = chatHolder("web:1");
    c.hold(t1, ["src/auth.ts", "lib/"], tree);
    assert.equal(c.refuse(web1, "src/auth.ts", repo), null); // the worktree's copy is not the repo's
    c.watch(() => [{ chat: "web:1", id: 1, cwd: repo, files: ["src/auth.ts", "src/other.ts"] }]);
    const mine = ["src/auth.ts", "src/other.ts", "lib/x.ts"];
    assert.deepEqual(c.elsewhere(web1, mine, repo), [
      "src/auth.ts (task t1 of feature F)",
      "lib/x.ts (task t1 of feature F)",
    ]);
    assert.deepEqual(c.elsewhere(t1, ["src/auth.ts"], tree), [
      "src/auth.ts (change #1 of chat web:1)",
    ]);
    // web:1's change is in web:2's tree: that one holds (`refuse`), it is no note
    assert.deepEqual(c.elsewhere(chatHolder("web:2"), ["src/auth.ts"], repo), [
      "src/auth.ts (task t1 of feature F)",
    ]);
    const writing = Promise.withResolvers<void>();
    const run = c.running(t1, tree, () => writing.promise);
    c.wrote(t1);
    assert.deepEqual(c.busy(web1, 0, repo), []); // it writes in its own tree
    assert.deepEqual(c.busy(chatHolder("web:2"), 0, tree), ["task t1 of feature F"]);
    const t0 = Date.now();
    await c.quiet(web1, repo);
    assert.ok(Date.now() - t0 < 1000); // nothing half done in the repo's tree
    writing.resolve();
    await run;
  }
});

test("test_a_task_waits_for_a_held_file_or_a_coupled_one_being_written_and_quiet_waits_not_for_ever", async () => {
  {
    const repo = tmpDir();
    const c = new Conductor();
    let open: ChatHold[] = [{ chat: "web:1", id: 3, cwd: repo, files: ["a.ts"] }];
    c.watch(() => open);
    const said: string[] = [];
    const t1 = taskHolder("F", "t1");
    let started = false;
    const admitted = c
      .admit(t1, ["a.ts"], repo, signal, async (text) => void said.push(text))
      .then(() => {
        started = true;
      });
    await until(() => said.length > 0);
    assert.deepEqual(said, [
      "task t1 of feature F waits: a.ts is held by change #3 of chat web:1 until that change is approved or rejected",
    ]);
    c.wake(); // something else moved: it looks again, and still waits
    await sleep(20);
    assert.equal(started, false);
    open = [];
    c.wake();
    await admitted;
    assert.equal(said.at(-1), "task t1 of feature F starts");
    assert.ok(
      c.refuse(chatHolder("web:1"), "a.ts", repo)?.includes("held by task t1 of feature F"),
    ); // it holds what it declared
  }
  {
    const repo = tmpDir();
    git(repo, "init", "-q");
    for (let n = 0; n < 3; n++) {
      writeFileSync(path.join(repo, "a.ts"), `${n}\n`);
      writeFileSync(path.join(repo, "b.ts"), `${n}\n`);
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", `c${n}`);
    }
    const c = new Conductor();
    c.watch(() => [{ chat: "web:1", id: 1, cwd: repo, files: ["b.ts"] }]);
    const writing = Promise.withResolvers<void>();
    const run = c.running(chatHolder("web:1"), repo, () => writing.promise);
    const said: string[] = [];
    const admitted = c.admit(taskHolder("F", "t1"), ["a.ts"], repo, signal, async (t) => {
      said.push(t);
    });
    await until(() => said.length > 0);
    assert.equal(
      said[0],
      "task t1 of feature F waits: a.ts goes with b.ts (changed together in 3 of 3 commits), and chat web:1 is writing now",
    );
    writing.resolve(); // the chat's turn is over: its change still holds b.ts, not a.ts
    await run;
    await admitted;
    assert.equal(said.at(-1), "task t1 of feature F starts");
  }
  {
    const repo = tmpDir();
    const c = new Conductor({ quietMs: 60 });
    const me = chatHolder("web:1");
    const web2 = chatHolder("web:2");
    const other = Promise.withResolvers<void>();
    const run = c.running(web2, repo, () => other.promise);
    const later = () => Date.now() + 1; // no write since: only work half done counts
    assert.deepEqual(c.busy(me, later(), repo), []); // it runs, but has written nothing yet
    c.wrote(web2);
    assert.deepEqual(c.busy(me, later(), repo), ["chat web:2"]);
    await c.checking(web2, async () => {
      assert.deepEqual(c.busy(me, later(), repo), []); // in its checks it is not writing
    });
    let quiet = false;
    const q = c.quiet(me, repo).then(() => {
      quiet = true;
    });
    await sleep(10);
    assert.equal(quiet, false);
    other.resolve();
    await run;
    await q;
    assert.equal(quiet, true);
    const never = Promise.withResolvers<void>();
    const web3 = chatHolder("web:3");
    const stuck = c.running(web3, repo, () => never.promise);
    c.wrote(web3);
    const t0 = Date.now();
    await c.quiet(me, repo); // gives up after its limit
    assert.ok(Date.now() - t0 >= 50);
    never.resolve();
    await stuck;
  }
});

/** A coder that writes through the PreToolUse hook (`before_write`) first, as Claude Code does; a refused write is not made. */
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
        const no = request.beforeWrite(file);
        if (no !== null) {
          this.refused.push(no);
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
const everyRole = (dir: string) => Object.fromEntries(Object.values(Role).map((r) => [r, dir]));

test("test_a_coders_change_holds_its_files_until_decided_and_after_a_restart_and_its_task_waits_for_a_chats_file", async () => {
  {
    const repo = tmpDir();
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
        ...lobbyDeps(),
        sleep: noWait,
      },
    );
    await orch.handle(newEvent("F", EventKind.REQUESTED, { request: "r", bypass: true }));
    await orch.waitIdle();
    assert.deepEqual(human.asked.at(-1), ["F", Gate.CHANGE, "api"]);
    const chat = chatHolder("web:1");
    const held = (c: Conductor) =>
      ["api.py", "extra.py"].map((f) => c.refuse(chat, f, repo) !== null);
    assert.deepEqual(held(orch.conductor), [true, true]); // what it declared, and what it wrote besides

    // the process stops while the change waits: a new one holds the same files once it resumes
    const again = new Orchestrator(
      store,
      brain,
      new InMemorySessionStore(),
      human,
      everyRole(repo),
      { ...lobbyDeps(), sleep: noWait }, // the QA run after the approval has no script: it halts at once
    );
    assert.deepEqual(held(again.conductor), [false, false]);
    await again.resume();
    assert.deepEqual(held(again.conductor), [true, true]);

    await again.decide("F", true);
    await again.waitIdle();
    assert.deepEqual(held(again.conductor), [false, false]);
  }
  {
    const repo = tmpDir();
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
      { ...lobbyDeps(), sleep: noWait },
    );
    let open: ChatHold[] = [{ chat: "web:1", id: 1, cwd: repo, files: ["api.py"] }];
    orch.conductor.watch(() => open);
    await orch.handle(newEvent("F", EventKind.REQUESTED, { request: "r", bypass: true }));
    const waits =
      "task api of feature F waits: api.py is held by change #1 of chat web:1 until that change is approved or rejected";
    await until(() => human.notices.some((n) => n[1] === waits));
    const asked = brain.requests.length; // the analyst and the tech lead, not the coder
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
    const env = writerLobby(); // no checks: every change waits for a human
    env.put("x.ts", "old\n");
    await env.turn({ "x.ts": "from web:1\n" });
    env.brain.script = { "x.ts": "from web:2\n", "y.ts": "y\n" };
    await env.lobby.say("do it", { chat: "web:2" }).promise;
    await env.orch.waitIdle();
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
    await env.orch.waitIdle();
    assert.equal(env.read("x.ts"), "from web:2\n");
  }
  {
    const repo = tmpDir();
    mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
    const ok = JSON.stringify([
      process.execPath.replaceAll("\\", "/"),
      "-e",
      "process.exit(require('fs').existsSync('ok') ? 0 : 1)",
    ]);
    writeFileSync(path.join(repo, CHECKS_FILE), `[checks.ok]\nrun = ${ok}\n`, "utf-8");
    const conductor = new Conductor();
    const tmp = tmpDir();
    const runner = new AgentRunner({
      brain: new FakeBrain(),
      sessions: new InMemorySessionStore(),
      roster: new Roster(path.join(tmp, "agents")),
      settings: new Settings(path.join(tmp, "settings.json")),
      memory: null,
      links: new Links(),
      repos: {},
      conductor,
      limits: newLimits(),
      shots: null,
      remote: false,
      notify: async () => {},
      feature: () => new Feature("F"),
      onTrace: null,
      sleep: noWait,
    });
    const declared = checks.load(repo);
    const t1 = taskHolder("F", "t1");

    // nobody else writes: a red run is the answer
    const said: string[] = [];
    const say = async (t: string) => void said.push(t);
    const [alone] = await runner.runChecks(repo, declared, { holder: t1, say });
    assert.deepEqual([alone.ok, said], [false, []]);

    // another job has work half done (what it writes is what the check is missing): red, not counted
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
