import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { IT_DEPARTMENT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
} from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { UiLog } from "../src/core/uilog.ts";
import type { SlipMessage } from "../src/core/wire.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { ASK_MODE_TOOLKIT } from "../src/server/editor/tools.ts";
import type { Project } from "../src/server/project.ts";
import { answer, lobbySlips } from "../src/server/slips.ts";
import { Latch, untilAborted } from "../src/std/aio.ts";
import { BASH, checksAllowed, toolCallerApp, waitingSlips } from "./support/hand.ts";
import {
  lobbyDependencies,
  newLobby,
  personalApp,
  startServer,
  temporaryFolder,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { TelegramProbe } from "./support/probes.ts";
import { AUTO_APPROVE_TOML, CHAT, PASSING_CHECKS_TOML } from "./support/writer.ts";

interface CompletionChunk {
  choices: { delta?: { content?: string } }[];
}

const ROUTE: Record<string, string | boolean> = {
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};
const route = (): BrainResult => newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
type Trace = Parameters<FakeBrain["run"]>[1];

async function typed(
  project: Project,
  text: string,
  chat = CHAT,
  kit: typeof ASK_MODE_TOOLKIT | null = null,
): Promise<string> {
  const lines: string[] = [];
  const call = kit === null ? WEB_OWNER_CALL : { ...WEB_OWNER_CALL, via: "editor" as const, kit };
  await project.commands.run(text, {
    ...call,
    chat,
    say: async (said: string): Promise<void> => void lines.push(said),
  });
  return lines.join("\n");
}

const changesOf = (project: Project): SlipMessage[] =>
  lobbySlips(project).filter((ask) => ask.kind === "change");

class Refused extends FakeBrain {
  writes: Record<string, string> = {};
  refuse: string | null = null;
  told: string | null | undefined;
  readonly reached: PromiseWithResolvers<void> = Promise.withResolvers<void>();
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

  override async run(
    request: BrainRequest,
    _trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode) return route();
    for (const [rel, text] of Object.entries(this.writes)) {
      request.hooks.beforeWrite?.(path.join(this.repo, rel));
      this.put(rel, text);
    }
    await request.hooks.beforeStop?.({ wroteFile: Object.keys(this.writes).length > 0 });
    if (this.refuse !== null) {
      const file = path.join(this.repo, this.refuse);
      request.hooks.beforeWrite?.(file);
      const call = request.access.canUseTool?.(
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

interface Refusal {
  repo: string;
  brain: Refused;
  project: Project;
  denied: () => Promise<void>;
}

function refusing(toml: string = AUTO_APPROVE_TOML): Refusal {
  const dir = realpathSync.native(temporaryFolder());
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  writeFileSync(path.join(repo, CHECKS_FILE), toml, "utf-8");
  const brain = new Refused(repo);
  const { project } = personalApp(dir, brain, { repo });
  project.settings.setApproval("always-ask");
  checksAllowed(project);
  const denied = async (): Promise<void> => {
    const turn = project.lobby.say("go", { chat: CHAT });
    await brain.reached.promise;
    const [slip] = waitingSlips(project, "tool");
    assert.ok(slip);
    assert.ok("note" in (await answer(project, CHAT, slip[0], { approved: false, reason: "no" })));
    await turn.promise;
  };
  return { repo, brain, project, denied };
}

class Working extends FakeBrain {
  readonly began: Latch = new Latch();
  hang: boolean = false;
  aborted: boolean = false;

  override async run(
    request: BrainRequest,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode) return route();
    this.began.set();
    if (this.hang) {
      try {
        await untilAborted(Promise.withResolvers<never>().promise, signal);
      } catch (error) {
        this.aborted = true;
        throw error;
      }
    }
    trace?.(newTraceEvent({ kind: "result", text: `worked on: ${request.instruction}` }));
    return newBrainResult({ sessionId: "s-dev", text: "" });
  }
}

async function aWriteTheHumanDeniesOpensNoChangeAndPutsUpNoSlip(): Promise<void> {
  freshHome();
  const { repo, brain, project, denied } = refusing();
  brain.refuse = "a.txt";
  await denied();
  assert.equal(brain.told, "no");
  assert.ok(!existsSync(path.join(repo, "a.txt")), "it was kept for an undo, never written");
  assert.deepEqual(project.changes.all(), []);
  assert.deepEqual(changesOf(project), []);
}

async function aDeniedWriteDoesNotMakeAGreenRoundStaleSoTheChangeStillPassesOnItsOwn(): Promise<void> {
  freshHome();
  const { brain, project, denied } = refusing();
  brain.writes = { "a.txt": "x\n" };
  brain.refuse = "b.txt";
  await denied();
  const [change] = project.changes.all();
  assert.equal(change.state, "auto");
  assert.deepEqual(
    change.files.map((f) => f.file),
    ["a.txt"],
  );
  assert.deepEqual(changesOf(project), []);
}

async function aDeniedWriteOfAFileThatExistsDoesNotMakeAGreenRoundStale(): Promise<void> {
  freshHome();
  const { project, repo, brain, denied } = refusing();
  writeFileSync(path.join(repo, "b.txt"), "old\n");
  brain.writes = { "a.txt": "x\n" };
  brain.refuse = "b.txt";
  await denied();
  assert.equal(readFileSync(path.join(repo, "b.txt"), "utf-8"), "old\n");
  assert.deepEqual(
    project.changes.all().map((c) => [c.state, c.files.map((f) => f.file)]),
    [["auto", ["a.txt"]]],
  );
}

async function aTurnWhoseOnlyWriteWasDeniedIsNoTurnOfTheChange(): Promise<void> {
  freshHome();
  const { project, brain, denied } = refusing(PASSING_CHECKS_TOML);
  brain.writes = { "a.txt": "x\n" };
  await project.lobby.say("go", { chat: CHAT }).promise;
  brain.writes = {};
  brain.refuse = "a.txt";
  await denied();
  const [change] = project.changes.all();
  assert.equal(change.turns, 1);
  assert.match(changesOf(project)[0].text, /^Change #\d+: 1 file \(\+1 -0\), 1 turn\n/);
  const logged = project.log.load(CHAT).filter((m) => m.type === "ask" && m.kind === "change");
  assert.equal(logged.length, 1, "the same slip, not logged again");
}

test("test_a_write_the_human_denies_is_no_part_of_a_change_and_never_makes_a_green_round_stale", async () => {
  await aWriteTheHumanDeniesOpensNoChangeAndPutsUpNoSlip();
  await aDeniedWriteDoesNotMakeAGreenRoundStaleSoTheChangeStillPassesOnItsOwn();
  await aDeniedWriteOfAFileThatExistsDoesNotMakeAGreenRoundStale();
  await aTurnWhoseOnlyWriteWasDeniedIsNoTurnOfTheChange();
});

async function askModeAnswersTheChatsOwnToolSlipWithApproveAndReject(): Promise<void> {
  freshHome();
  const { project, brain } = toolCallerApp("always-ask");
  brain.plan = [["Agent", { description: "review it", subagent_type: "review" }]];
  brain.reached = Promise.withResolvers<void>();
  const handle = project.lobby.say("go", { chat: CHAT, kit: ASK_MODE_TOOLKIT });
  await brain.reached.promise;
  assert.equal(waitingSlips(project, "tool").length, 1);
  assert.match(await typed(project, "/approve", CHAT, ASK_MODE_TOOLKIT), /approved Agent/);
  await handle.promise;
  assert.deepEqual(brain.told, [null]);

  brain.plan = [BASH];
  brain.reached = Promise.withResolvers<void>();
  const second = project.lobby.say("again", { chat: CHAT, kit: ASK_MODE_TOOLKIT });
  await brain.reached.promise;
  assert.match(await typed(project, "/reject not now", CHAT, ASK_MODE_TOOLKIT), /denied Bash/);
  await second.promise;
  assert.deepEqual(brain.told.slice(-1), ["not now"]);
}

async function askModeStillRefusesToAnswerAFeatureGate(): Promise<void> {
  freshHome();
  const { project } = toolCallerApp();
  assert.match(
    await typed(project, "/approve f1", CHAT, ASK_MODE_TOOLKIT),
    /Ask mode is read-only/,
  );
}

async function askModeRefusesToRejectAChangeAndLeavesItsFilesAndStartsNoTurn(): Promise<void> {
  freshHome();
  const { project, repo, brain, turn } = toolCallerApp();
  brain.writes = { "a.txt": "x\n" };
  await (await turn(CHAT)).promise;
  const asked = brain.asked.length;
  assert.match(
    await typed(project, "/reject do it smaller", CHAT, ASK_MODE_TOOLKIT),
    /Ask mode is read-only/,
  );
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "x\n", "not put back");
  assert.equal(changesOf(project).length, 1, "still waiting");
  assert.equal(brain.asked.length, asked, "no turn to do it again");
  assert.match(
    await typed(project, "/approve", CHAT, ASK_MODE_TOOLKIT),
    /change #\d+ approved/,
    "Approve stays",
  );
}

test("test_ask_mode_answers_the_chats_tool_slip_and_refuses_gates_and_rejects", async () => {
  await askModeAnswersTheChatsOwnToolSlipWithApproveAndReject();
  await askModeStillRefusesToAnswerAFeatureGate();
  await askModeRefusesToRejectAChangeAndLeavesItsFilesAndStartsNoTurn();
});

async function aChangeLeftOpenSurvivesTheFlowSwitchAndIsStillAnsweredByApprove(): Promise<void> {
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

async function twoChatsKeepSeparateChangesInOneRepo(): Promise<void> {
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

test("test_a_change_survives_the_flow_switch_and_two_chats_keep_separate_changes", async () => {
  await aChangeLeftOpenSurvivesTheFlowSwitchAndIsStillAnsweredByApprove();
  await twoChatsKeepSeparateChangesInOneRepo();
});

async function steerFromTheEditorKeepsItsResponseOpenUntilTheTurnItStartedIsDone(): Promise<void> {
  freshHome();
  const dir = realpathSync.native(temporaryFolder());
  const brain = new Working();
  const { app } = personalApp(dir, brain, { repo: dir });
  const server = await startServer(app);
  try {
    const answered = await fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        stream: true,
        tools: [{ type: "function", function: { name: "read_file", parameters: {} } }],
        messages: [{ role: "user", content: "<userRequest>/steer fix the bug</userRequest>" }],
      }),
    });
    const text = (await answered.text())
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice(6)) as CompletionChunk)
      .flatMap((chunk) => chunk.choices.map((choice) => choice.delta?.content ?? ""))
      .join("");
    assert.ok(text.includes("worked on: fix the bug"), text);
  } finally {
    await server.close();
  }
}

async function stopOfAChatAppReachesTheTurnItsSteerStarted(): Promise<void> {
  freshHome();
  const dir = temporaryFolder();
  const brain = new Working();
  brain.hang = true;
  const project = personalApp(dir, brain).project;
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  const OWNER_ID = 42;
  writeFileSync(
    path.join(home, "telegram.json"),
    JSON.stringify({ token: "t0k3n", allow: [OWNER_ID], owner: OWNER_ID }),
  );
  const hub: Hub = {
    currentProject: (): Project => project,
    projects: (): Project[] => [project],
    command: async (target: Project, text: string, chat: string): Promise<void> => {
      await target.commands.run(text, { chat, kit: null, admin: true, via: "app" });
    },
    knownRepos: (): string[] => [project.repo],
    switchRepo: (): void => {},
    loggedIn: async (): Promise<boolean> => true,
    changed: (): void => {},
  };
  const bot = {
    call: async (method: string): Promise<unknown> => (method === "getMe" ? { username: "b" } : []),
    download: async (): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(),
  };
  const telegram: TelegramProbe = new TelegramProbe(home, hub, { bot: () => bot });
  const message = (text: string): Record<string, unknown> => ({
    message: { chat: { id: OWNER_ID, type: "private" }, from: { id: OWNER_ID }, text },
  });
  await telegram.handle(message("/steer work on it"));
  await brain.began.wait(AbortSignal.timeout(3000));
  const shown = telegram.outboxIfAny(`telegram:${OWNER_ID}`);
  assert.ok(shown?.turn && !shown.turn.done, "the bridge holds the turn the steer started");
  await telegram.handle(message("/stop"));
  await shown?.turn?.promise.catch((): void => {});
  assert.ok(brain.aborted);
}

test("test_steer_from_the_editor_and_stop_from_a_chat_app_reach_the_turn_they_started", async () => {
  await steerFromTheEditorKeepsItsResponseOpenUntilTheTurnItStartedIsDone();
  await stopOfAChatAppReachesTheTurnItsSteerStarted();
});

test("test_an_owners_developer_turn_journals_the_notes_by_its_chat_and_a_members_does_not", async () => {
  const done = (): BrainResult => newBrainResult({ sessionId: "d", text: "ok" });
  const brain = new FakeBrain(done(), route(), done());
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
  const chats = new UiLog();
  chats.append("web:1", { type: "human", channel: "web:1", text: "fix the flaky test", at: 1 });
  const synced: string[] = [];
  const lobby = newLobby(orch, brain, sessions, human, {
    ...lobbyDependencies(),
    cwd: temporaryFolder(),
    chats,
    journal: { sync: (author: string): void => void synced.push(author) },
  });
  await lobby.develop("go", { chat: "web:1" }).promise;
  assert.deepEqual(synced, ["developer · chat fix the flaky test"]);
  await lobby.say("Bo: go", { chat: "web:2", seat: "member" }).promise;
  assert.equal(synced.length, 1);
});
