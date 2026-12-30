/**
 * Where the tasks of the single-agent work meet: a write the human denies, Ask mode and a tool
 * slip, `/steer` from the editor and from a chat app, the flow switch with a change open, two
 * chats with changes in one repo.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { IT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainRequest, newBrainResult, newTraceEvent } from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { ASK } from "../src/server/editor/tools.ts";
import type { Project } from "../src/server/project.ts";
import { answer, lobbySlips } from "../src/server/slips.ts";
import { Latch, untilAborted } from "../src/std/aio.ts";
import { BASH, checksAllowed, toolCallerApp, waitingSlips } from "./support/hand.ts";
import {
  lobbyDeps,
  newLobby,
  personalApp,
  startServer,
  tmpDir,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { TelegramProbe } from "./support/probes.ts";
import { AUTO, CHAT, GREEN } from "./support/writer.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies and chunks are JSON, read by key
type Json = Record<string, any>;

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};
const route = () => newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
type Trace = Parameters<FakeBrain["run"]>[1];

async function typed(p: Project, text: string, chat = CHAT, kit: typeof ASK | null = null) {
  const out: string[] = [];
  const call = kit === null ? WEB_OWNER_CALL : { ...WEB_OWNER_CALL, via: "editor" as const, kit };
  await p.commands.run(text, { ...call, chat, say: async (t) => void out.push(t) });
  return out.join("\n");
}

const changesOf = (p: Project) => lobbySlips(p).filter((a) => a.kind === "change");

/**
 * The developer as Claude Code runs it: a write is announced to the PreToolUse hook (`before_write`)
 * before the permission is asked, and a write the human denies never happens.
 */
class Refused extends FakeBrain {
  /** written at once, as the file tools do */
  writes: Record<string, string> = {};
  /** asked for after the checks ran: the human is asked, and only an approval writes it */
  refuse: string | null = null;
  told: string | null | undefined;
  readonly reached = Promise.withResolvers<void>();
  private readonly repo: string;

  constructor(repo: string) {
    super();
    this.repo = repo;
  }

  private put(rel: string, text: string): void {
    const file = path.join(this.repo, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }

  override async run(request: BrainRequest, _trace?: Trace, signal?: AbortSignal) {
    if (!request.claudeCode) return route();
    for (const [rel, text] of Object.entries(this.writes)) {
      request.beforeWrite?.(path.join(this.repo, rel));
      this.put(rel, text);
    }
    await request.beforeStop?.(Object.keys(this.writes).length > 0); // a denied write fires no PostToolUse: not "edited"
    if (this.refuse !== null) {
      const file = path.join(this.repo, this.refuse);
      request.beforeWrite?.(file); // the hook runs before the permission rules
      const call = request.canUseTool?.(
        "Edit",
        { file_path: file },
        signal ?? new AbortController().signal,
      );
      this.reached.resolve();
      this.told = (await call) ?? null;
      if (this.told === null) this.put(this.refuse, "written\n");
    }
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

/** A personal app over a `Refused` in a repo whose checks pass on their own (`AUTO`), asking before every write. */
function refusing(toml = AUTO) {
  const dir = realpathSync.native(tmpDir());
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  writeFileSync(path.join(repo, CHECKS_FILE), toml, "utf-8");
  const brain = new Refused(repo);
  const { project } = personalApp(dir, brain, { repo });
  project.settings.setApproval("always-ask");
  checksAllowed(project); // asking before the checks is not what these tests are about
  /** The turn, up to the Edit the human is asked about; then the human denies it. */
  const denied = async () => {
    const turn = project.lobby.say("go", { chat: CHAT });
    await brain.reached.promise;
    const [slip] = waitingSlips(project, "tool");
    assert.ok(slip);
    assert.ok("note" in (await answer(project, CHAT, slip[0], { approved: false, reason: "no" })));
    await turn.promise;
  };
  return { repo, brain, project, denied };
}

/** Routes to IT; the developer says what it was asked, as a result line the response carries. */
class Working extends FakeBrain {
  readonly began = new Latch();
  hang = false;
  aborted = false;

  override async run(request: BrainRequest, trace?: Trace, signal?: AbortSignal) {
    if (!request.claudeCode) return route();
    this.began.set();
    if (this.hang) {
      try {
        await untilAborted(Promise.withResolvers<never>().promise, signal);
      } catch (e) {
        this.aborted = true;
        throw e;
      }
    }
    trace?.(newTraceEvent({ kind: "result", text: `worked on: ${request.instruction}` }));
    return newBrainResult({ sessionId: "s-dev", text: "" });
  }
}

test("test_a_write_the_human_denies_is_no_part_of_a_change_and_never_makes_a_green_round_stale", async () => {
  {
    // a write the human denies opens no change and puts up no slip
    freshHome();
    const { repo, brain, project, denied } = refusing();
    brain.refuse = "a.txt";
    await denied();
    assert.equal(brain.told, "no");
    assert.ok(!existsSync(path.join(repo, "a.txt"))); // it was kept for an undo, never written
    assert.deepEqual(project.changes.all(), []);
    assert.deepEqual(changesOf(project), []);
  }
  {
    // a denied write does not make a green round stale so the change still passes on its own
    freshHome();
    const { brain, project, denied } = refusing();
    brain.writes = { "a.txt": "x\n" }; // written, then the checks ran green, then b.txt was refused
    brain.refuse = "b.txt";
    await denied();
    const [c] = project.changes.all();
    assert.equal(c.state, "auto");
    assert.deepEqual(
      c.files.map((f) => f.file),
      ["a.txt"], // the refused file is no part of it
    );
    assert.deepEqual(changesOf(project), []);
  }
  {
    // a denied write of a file that exists does not make a green round stale
    freshHome();
    const { project, repo, brain, denied } = refusing();
    writeFileSync(path.join(repo, "b.txt"), "old\n");
    brain.writes = { "a.txt": "x\n" };
    brain.refuse = "b.txt"; // after the green checks: refused
    await denied();
    assert.equal(readFileSync(path.join(repo, "b.txt"), "utf-8"), "old\n");
    assert.deepEqual(
      project.changes.all().map((c) => [c.state, c.files.map((f) => f.file)]),
      [["auto", ["a.txt"]]],
    );
  }
  {
    // a turn whose only write was denied is no turn of the change
    freshHome();
    const { project, brain, denied } = refusing(GREEN);
    brain.writes = { "a.txt": "x\n" };
    await project.lobby.say("go", { chat: CHAT }).promise; // a real turn: the change opens, its slip goes up
    brain.writes = {};
    brain.refuse = "a.txt"; // a file the change already holds, refused by the human
    await denied();
    const [c] = project.changes.all();
    assert.equal(c.turns, 1);
    assert.match(changesOf(project)[0].text, /^Change #\d+: 1 file \(\+1 -0\), 1 turn\n/);
    const logged = project.log.load(CHAT).filter((m) => m.type === "ask" && m.kind === "change");
    assert.equal(logged.length, 1); // the same slip, not logged again
  }
});

test("test_ask_mode_answers_the_chats_tool_slip_and_refuses_gates_and_rejects", async () => {
  {
    // ask mode answers the chats own tool slip with approve and reject
    freshHome();
    const { project, brain } = toolCallerApp("always-ask");
    brain.plan = [["Agent", { description: "review it", subagent_type: "review" }]];
    brain.reached = Promise.withResolvers<void>();
    const handle = project.lobby.say("go", { chat: CHAT, kit: ASK });
    await brain.reached.promise;
    assert.equal(waitingSlips(project, "tool").length, 1);
    assert.match(await typed(project, "/approve", CHAT, ASK), /approved Agent/);
    await handle.promise;
    assert.deepEqual(brain.told, [null]);

    brain.plan = [BASH];
    brain.reached = Promise.withResolvers<void>();
    const second = project.lobby.say("again", { chat: CHAT, kit: ASK });
    await brain.reached.promise;
    assert.match(await typed(project, "/reject not now", CHAT, ASK), /denied Bash/);
    await second.promise;
    assert.deepEqual(brain.told.slice(-1), ["not now"]);
  }
  {
    // ask mode still refuses to answer a feature gate
    freshHome();
    const { project } = toolCallerApp();
    assert.match(await typed(project, "/approve f1", CHAT, ASK), /Ask mode is read-only/);
  }
  {
    // ask mode refuses to reject a change and leaves its files and starts no turn
    freshHome();
    const { project, repo, brain, turn } = toolCallerApp();
    brain.writes = { "a.txt": "x\n" };
    await (await turn(CHAT)).promise;
    const asked = brain.asked.length;
    assert.match(await typed(project, "/reject do it smaller", CHAT, ASK), /Ask mode is read-only/);
    assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "x\n"); // not put back
    assert.equal(changesOf(project).length, 1); // still waiting
    assert.equal(brain.asked.length, asked); // no turn to do it again
    assert.match(await typed(project, "/approve", CHAT, ASK), /change #\d+ approved/); // Approve stays
  }
});

test("test_a_change_survives_the_flow_switch_and_two_chats_keep_separate_changes", async () => {
  {
    // a change left open survives the flow switch and is still answered by approve
    freshHome();
    const { project, brain, turn } = toolCallerApp();
    brain.writes = { "a.txt": "x\n" };
    await (await turn(CHAT)).promise;
    assert.equal(changesOf(project).length, 1);
    assert.match(await typed(project, "/settings flows off"), /flows: feature flow off/);
    assert.equal(changesOf(project).length, 1);
    assert.match(await typed(project, "/settings flows on"), /flows: feature flow on/);
    assert.equal(changesOf(project).length, 1);
    assert.match(await typed(project, "/approve"), /change #\d+ approved/);
    assert.deepEqual(changesOf(project), []);
    assert.deepEqual(
      project.changes.all().map((c) => c.state),
      ["approved"],
    );
  }
  {
    // two chats keep separate changes in one repo
    freshHome();
    const { project, repo, brain, turn } = toolCallerApp();
    brain.writes = { "a.txt": "one\n" };
    await (await turn("web:1")).promise;
    brain.writes = { "b.txt": "two\n" };
    await (await turn("web:2")).promise;
    const [one, two] = project.changes.all();
    assert.deepEqual(
      one.files.map((f) => f.file),
      ["a.txt"],
    );
    assert.deepEqual(
      two.files.map((f) => f.file),
      ["b.txt"],
    );
    assert.deepEqual(
      changesOf(project)
        .map((a) => a.channel)
        .sort(),
      ["web:1", "web:2"],
    );

    // a Reject in one chat puts back its own file only; the other chat's change stays up
    assert.match(await typed(project, "/reject again", "web:2"), /change #\d+ rejected/);
    assert.ok(!existsSync(path.join(repo, "b.txt")));
    assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "one\n");
    assert.deepEqual(
      changesOf(project).map((a) => a.channel),
      ["web:1"],
    );
    assert.match(await typed(project, "/approve", "web:1"), /change #\d+ approved/);
    assert.deepEqual(
      project.changes.all().map((c) => [c.chat, c.state]),
      [
        ["web:1", "approved"],
        ["web:2", "rejected"],
      ],
    );
  }
});

test("test_steer_from_the_editor_and_stop_from_a_chat_app_reach_the_turn_they_started", async () => {
  {
    // steer from the editor keeps its response open until the turn it started is done
    freshHome();
    const dir = realpathSync.native(tmpDir());
    const brain = new Working();
    const { app } = personalApp(dir, brain, { repo: dir });
    const server = await startServer(app);
    try {
      const r = await fetch(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          stream: true,
          tools: [{ type: "function", function: { name: "read_file", parameters: {} } }],
          messages: [{ role: "user", content: "<userRequest>/steer fix the bug</userRequest>" }],
        }),
      });
      const text = (await r.text())
        .split(/\r?\n/)
        .filter((ln) => ln.startsWith("data: {"))
        .map((ln) => JSON.parse(ln.slice(6)) as Json)
        .flatMap((c) => c.choices.map((x: Json) => x.delta?.content ?? ""))
        .join("");
      assert.ok(text.includes("worked on: fix the bug"), text);
    } finally {
      await server.close();
    }
  }
  {
    // stop of a chat app reaches the turn its steer started
    freshHome();
    const dir = tmpDir();
    const brain = new Working();
    brain.hang = true;
    const p = personalApp(dir, brain).project;
    const home = path.join(dir, "home");
    mkdirSync(home, { recursive: true });
    const ME = 42;
    writeFileSync(
      path.join(home, "telegram.json"),
      JSON.stringify({ token: "t0k3n", allow: [ME], owner: ME }),
    );
    const hub: Hub = {
      current: () => p,
      projects: () => [p],
      command: async (p_, text, chat) => {
        await p_.commands.run(text, { chat, kit: null, admin: true, via: "app" }); // as `compose` builds it
      },
      known: () => [p.repo],
      switch: () => {},
      loggedIn: async () => true,
      changed: () => {},
    };
    const bot = {
      call: async (method: string) => (method === "getMe" ? { username: "b" } : []),
      download: async () => new Uint8Array(),
    };
    const tg = new TelegramProbe(home, hub, { bot: () => bot });
    const message = (text: string) => ({
      message: { chat: { id: ME, type: "private" }, from: { id: ME }, text },
    });
    await tg.handle(message("/steer work on it"));
    await brain.began.wait(AbortSignal.timeout(3000)); // a steer that never became a turn fails here, not by hanging
    const out = tg.peek(`telegram:${ME}`);
    assert.ok(out?.turn && !out.turn.done); // the bridge holds the turn the steer started
    await tg.handle(message("/stop"));
    await out?.turn?.promise.catch(() => {});
    assert.ok(brain.aborted);
  }
});

test("test_an_owners_developer_turn_journals_the_notes_by_its_chat_and_a_members_does_not", async () => {
  const done = () => newBrainResult({ sessionId: "d", text: "ok" });
  const brain = new FakeBrain(done(), route(), done());
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const chats = new UiLog();
  chats.append("web:1", { type: "human", channel: "web:1", text: "fix the flaky test", at: 1 });
  const synced: string[] = [];
  const lobby = newLobby(orch, brain, sessions, human, {
    ...lobbyDeps(),
    cwd: tmpDir(),
    chats,
    journal: { sync: (by) => void synced.push(by) },
  });
  await lobby.develop("go", { chat: "web:1" }).promise;
  assert.deepEqual(synced, ["developer · chat fix the flaky test"]);
  await lobby.say("Bo: go", { chat: "web:2", seat: "member" }).promise;
  assert.equal(synced.length, 1);
});
