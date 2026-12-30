import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { BrainError, FakeBrain } from "../src/brains/brain.ts";
import { traceMessage } from "../src/brains/claude_trace.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import type { Lobby } from "../src/chat/lobby.ts";
import type { TurnEvent } from "../src/chat/turns.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  type TraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { searchFiles } from "../src/repo/repo.ts";
import { LIVE } from "../src/server/lines.ts";
import { Channels } from "../src/server/project.ts";
import { Latch } from "../src/std/aio.ts";
import {
  FakeAuth,
  lobbyDependencies,
  newLobby,
  type PersonalApp,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

interface ChatRow {
  id: string;
  running: boolean;
}

interface LoggedLine {
  type: string;
  text: string;
  told?: boolean;
  images?: number;
  pdfs?: string[];
}

interface Sent {
  text: string;
  images: unknown[];
}

interface StopReply {
  stopped: boolean;
  back: Sent[];
  followUps: Sent[];
}

async function jsonOf<Body>(response: Response): Promise<Body> {
  return (await response.json()) as Body;
}

const ROUTE: Record<string, string | boolean> = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

class Hanging extends FakeBrain {
  began = new Latch();

  override async run(
    request: BrainRequest,
    _trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    this.requests.push(request);
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    if (request.instruction === "boom") throw new BrainError("provider down");
    if (request.instruction === "hang") {
      const hung = Promise.withResolvers<never>();
      signal?.addEventListener("abort", () => hung.reject(signal.reason));
      this.began.set();
      return hung.promise;
    }
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

type Turns = [string, boolean, string | undefined][];

interface LobbyRig {
  lobby: Lobby;
  turns: Turns;
}

function lobbyOf(brain: Hanging, human: FakeChatHumans = new FakeChatHumans()): LobbyRig {
  const turns: Turns = [];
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
    onTurn: ({ chat, isRunning, ended }: TurnEvent): void => {
      turns.push([chat, isRunning, ended]);
    },
  });
  return { lobby, turns };
}

function git(repo: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

const SINCE_2023_S = 1_700_000_000;
const PNG = { mediaType: "image/png", data: Buffer.from("png bytes").toString("base64") };
const REPORT = {
  mediaType: "application/pdf",
  data: Buffer.from("%PDF-1.4").toString("base64"),
  name: "Q3 report.pdf",
};

interface ServedProject {
  server: Awaited<ReturnType<typeof startServer>>;
  project: PersonalApp["project"];
  post(route: string, body: unknown): Promise<Response>;
  get(route: string): Promise<Response>;
}

async function served(brain: Hanging): Promise<ServedProject> {
  const { app, project } = personalApp(temporaryFolder(), brain, { auth: new FakeAuth() });
  const server = await startServer(app);
  return {
    server,
    project,
    post: (route: string, body: unknown): Promise<Response> =>
      fetch(server.url + route, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    get: (route: string): Promise<Response> => fetch(server.url + route),
  };
}

async function checkOnTurnTellsOneStartAndOneEnd(): Promise<void> {
  freshHome();
  const { lobby, turns } = lobbyOf(new Hanging());
  assert.equal(lobby.running("c:1"), false);
  const first = lobby.say("a", { chat: "c:1" });
  const second = lobby.say("b", { chat: "c:1" });
  assert.equal(lobby.running("c:1"), true);
  assert.deepEqual(turns, [["c:1", true, undefined]]);
  await Promise.all([first.promise, second.promise]);
  assert.deepEqual(turns, [
    ["c:1", true, undefined],
    ["c:1", false, "done"],
  ]);
  assert.equal(lobby.running("c:1"), false);
  await lobby.develop("again", { chat: "c:1" }).promise;
  assert.equal(turns.length, 4, "develop is tracked too");
}

async function checkStopEndsTheRunningAndTheQueuedTurn(): Promise<void> {
  freshHome();
  const brain = new Hanging();
  const human = new FakeChatHumans();
  const { lobby, turns } = lobbyOf(brain, human);
  assert.equal(lobby.stop("c:1"), false, "nothing to stop");
  const first = lobby.say("hang", { chat: "c:1" });
  await brain.began.wait();
  const queued = lobby.say("never", { chat: "c:1" });
  assert.equal(lobby.stop("c:1"), true);
  await assert.rejects(first.promise, { name: "AbortError" });
  await assert.rejects(queued.promise, { name: "AbortError" });
  assert.deepEqual(turns, [
    ["c:1", true, undefined],
    ["c:1", false, "stopped"],
  ]);
  assert.deepEqual(
    human.notices.filter(({ channel: chat, text }) => chat === "c:1" && text === "stopped"),
    [{ channel: "c:1", text: "stopped" }],
    "one Stop, one line",
  );
  assert.ok(!brain.requests.some((request) => request.instruction === "never"));
  assert.equal(lobby.stop("c:1"), false);

  const behind = new Hanging();
  const two = lobbyOf(behind);
  const run = two.lobby.say("hang", { chat: "c:2" });
  await behind.began.wait();
  const waiting = two.lobby.say("w", { chat: "c:2" });
  waiting.abort();
  await assert.rejects(waiting.promise, { name: "AbortError" });
  assert.deepEqual(two.turns, [["c:2", true, undefined]], "one is still running");
  run.abort();
  await assert.rejects(run.promise, { name: "AbortError" });
  assert.deepEqual(two.turns.at(-1), ["c:2", false, "stopped"], "the last one to end says how");
}

async function checkAFailedTurnEndsFailed(): Promise<void> {
  freshHome();
  const human = new FakeChatHumans();
  const { lobby, turns } = lobbyOf(new Hanging(), human);
  await lobby.say("boom", { chat: "c:1" }).promise;
  assert.deepEqual(turns.at(-1), ["c:1", false, "failed"]);
  assert.ok(
    human.notices.some(
      ({ channel: chat, text }) => chat === "c:1" && text.includes("provider down"),
    ),
  );
  await lobby.say("fine", { chat: "c:1" }).promise;
  assert.deepEqual(turns.at(-1), ["c:1", false, "done"], "the failure does not leak on");
}

async function checkTheWorstEndOfTheTurnsIsTold(): Promise<void> {
  freshHome();
  const brain = new Hanging();
  const { lobby, turns } = lobbyOf(brain);
  const bad = lobby.say("boom", { chat: "c:1" });
  const hung = lobby.say("hang", { chat: "c:1" });
  await brain.began.wait();
  await bad.promise;
  hung.abort();
  await assert.rejects(hung.promise, { name: "AbortError" });
  assert.deepEqual(
    turns,
    [
      ["c:1", true, undefined],
      ["c:1", false, "failed"],
    ],
    "failed, not the stopped that came last",
  );
}

async function checkAFailedTurnStoppedBeforeItSettlesStaysFailed(): Promise<void> {
  freshHome();
  let handle: { abort(): void } | null = null;
  class Aborting extends FakeChatHumans {
    override async notify(chat: string, text: string): Promise<void> {
      await super.notify(chat, text);
      if (text.includes("could not finish")) handle?.abort();
    }
  }
  const { lobby, turns } = lobbyOf(new Hanging(), new Aborting());
  const failing = lobby.say("boom", { chat: "c:1" });
  handle = failing;
  await failing.promise.catch((): void => {});
  assert.deepEqual(turns.at(-1), ["c:1", false, "failed"]);
}

async function checkATurnMessageIsLiveAndATraceIsStamped(): Promise<void> {
  freshHome();
  assert.ok(LIVE.includes("turn"));
  const log = new UiLog();
  const channels = new Channels(log);
  const queue = channels.subscribe();
  channels.turn("web:1", true);
  channels.turn("web:1", false, "done");
  channels.trace("web:1", "software-engineer", newTraceEvent({ kind: "text", text: "hi" }));
  assert.deepEqual(
    log.load("web:1").map((message) => message.type),
    ["trace"],
  );
  const seen = [queue.get(), queue.get(), queue.get()];
  const [started, ended, traced] = await Promise.all(seen);
  assert.deepEqual(started, { type: "turn", channel: "web:1", running: true });
  assert.deepEqual(ended, { type: "turn", channel: "web:1", running: false, ended: "done" });
  assert.ok(traced.type === "trace" && typeof traced.at === "number" && traced.at > SINCE_2023_S);
}

async function checkTheStopRouteAndTheRunningFlag(): Promise<void> {
  freshHome();
  const brain = new Hanging();
  const { server, project, post, get } = await served(brain);
  try {
    assert.deepEqual(await (await post("/api/lobby/stop", { chat: "web:1" })).json(), {
      stopped: false,
      back: [],
      followUps: [],
    });
    await post("/api/lobby", { text: "hang", chat: "web:1" });
    await brain.began.wait();
    const row = async (): Promise<ChatRow | undefined> =>
      (await jsonOf<ChatRow[]>(await get("/api/chats"))).find((chat) => chat.id === "web:1");
    assert.equal((await row())?.running, true);
    assert.deepEqual(await (await post("/api/lobby/stop", { chat: "web:1" })).json(), {
      stopped: true,
      back: [],
      followUps: [],
    });
    await project.orch.waitIdle();
    assert.equal((await row())?.running, false);
  } finally {
    await server.close();
  }
}

test("test_a_turn_starts_ends_stopped_or_failed_in_its_chat_and_the_worst_end_of_those_in_line_is_told", async (): Promise<void> => {
  await checkOnTurnTellsOneStartAndOneEnd();
  await checkStopEndsTheRunningAndTheQueuedTurn();
  await checkAFailedTurnEndsFailed();
  await checkTheWorstEndOfTheTurnsIsTold();
  await checkAFailedTurnStoppedBeforeItSettlesStaysFailed();
  await checkATurnMessageIsLiveAndATraceIsStamped();
  await checkTheStopRouteAndTheRunningFlag();
});

function checkTheContextWindowIsTheLargestReported(): void {
  freshHome();
  const result = (extra: Record<string, unknown>): SDKMessage =>
    ({
      type: "result",
      subtype: "success",
      duration_ms: 1,
      duration_api_ms: 1,
      is_error: false,
      num_turns: 1,
      session_id: "s1",
      result: "ok",
      total_cost_usd: 0,
      usage: {
        input_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
        output_tokens: 0,
      },
      ...extra,
    }) as unknown as SDKMessage;
  const resultEvent = (message: SDKMessage): TraceEvent | undefined => {
    const events: TraceEvent[] = [];
    traceMessage(message, (event: TraceEvent): void => {
      events.push(event);
    });
    return events.find((event) => event.kind === "result");
  };
  const modelUsage = { haiku: { contextWindow: 200_000 }, opus: { contextWindow: 1_000_000 } };
  const inputOf = (message: SDKMessage): Record<string, unknown> =>
    (resultEvent(message)?.input ?? {}) as Record<string, unknown>;
  assert.equal(inputOf(result({ modelUsage })).contextWindow, 1_000_000);
  assert.ok(!("contextWindow" in inputOf(result({}))), "none reported: none set");
}

async function checkFileSearchRanksAndCaps(): Promise<void> {
  freshHome();
  const repo = temporaryFolder();
  git(repo, "init", "-q");
  const put = (file: string): void => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), "x");
  };
  for (const file of ["src/lobby.ts", "src/Other.ts", "lib/obby/readme.md", "docs/notes.md"])
    put(file);
  put("ignored.log");
  writeFileSync(path.join(repo, ".gitignore"), "*.log\n");
  git(repo, "add", "src/lobby.ts");
  assert.deepEqual(await searchFiles(repo, "LOBBY"), ["src/lobby.ts", "lib/obby/readme.md"]);
  assert.deepEqual(
    await searchFiles(repo, "lby"),
    ["lib/obby/readme.md", "src/lobby.ts"],
    "neither name holds it: path order",
  );
  assert.deepEqual(await searchFiles(repo, "nothing-like-this"), []);
  assert.ok(!(await searchFiles(repo, "")).includes("ignored.log"));
  for (let i = 0; i < 40; i++) put(`many/f${String(i).padStart(2, "0")}.txt`);
  assert.equal((await searchFiles(repo, "f")).length, 30);
  assert.deepEqual(await searchFiles(temporaryFolder(), "a"), [], "not a git repo");
}

async function checkTheFilesRouteListsTheRepo(): Promise<void> {
  freshHome();
  const brain = new Hanging();
  const { server, project, get } = await served(brain);
  try {
    git(project.repo, "init", "-q");
    writeFileSync(path.join(project.repo, "alpha.ts"), "x");
    assert.deepEqual(await (await get("/api/files?q=alp")).json(), ["alpha.ts"]);
    assert.deepEqual(await (await get("/api/files?q=zzz")).json(), []);
  } finally {
    await server.close();
  }
}

test("test_the_context_window_is_the_largest_modelUsage_and_files_filters_by_letters", async (): Promise<void> => {
  checkTheContextWindowIsTheLargestReported();
  await checkFileSearchRanksAndCaps();
  await checkTheFilesRouteListsTheRepo();
});

async function checkImagesAreCheckedAndSteer(): Promise<void> {
  freshHome();
  const brain = new Hanging();
  const { server, project, post, get } = await served(brain);
  try {
    const status = async (body: Record<string, unknown>): Promise<number> =>
      (await post("/api/lobby", body)).status;
    const chat = "web:1";
    assert.equal(await status({ text: "x", chat, images: [PNG, PNG, PNG, PNG, PNG] }), 400);
    assert.equal(
      await status({ text: "x", chat, images: [{ ...PNG, mediaType: "image/bmp" }] }),
      400,
    );
    assert.equal(
      await status({ text: "x", chat, images: [{ mediaType: "image/png", data: 5 }] }),
      400,
    );
    assert.equal(await status({ text: "x", chat, images: "no" }), 400);
    assert.equal(await status({ text: "/help", chat, images: [PNG] }), 400, "a command takes none");
    const oversizedImage = { ...PNG, data: Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64") };
    assert.equal(await status({ text: "x", chat, images: [oversizedImage] }), 413);
    const oversizedPdf = { ...REPORT, data: Buffer.alloc(20 * 1024 * 1024 + 1).toString("base64") };
    assert.equal(await status({ text: "x", chat, images: [oversizedPdf] }), 413);
    assert.equal(brain.requests.length, 0, "none of them reached an agent");

    assert.equal(await status({ text: "hang", chat }), 200);
    await brain.began.wait();
    assert.equal(await status({ text: "look", chat, images: [PNG, PNG, PNG, PNG] }), 200);
    const both = [PNG, REPORT];
    assert.equal(await status({ text: "later", chat, images: both, kind: "follow_up" }), 200);
    assert.equal(await status({ text: "read", chat, images: [REPORT] }), 200);
    const log = await jsonOf<LoggedLine[]>(await get(`/api/log?channel=${chat}`));
    const said = (text: string): LoggedLine | undefined =>
      log.find((line) => line.type === "human" && line.text === text);
    assert.equal(said("look")?.told, true);
    assert.equal(said("look")?.images, 4, "the bubble shows how many came with the text");
    assert.deepEqual(said("read")?.pdfs, ["Q3 report.pdf"], "a PDF is said by its name");
    assert.equal(said("read")?.images, undefined);
    assert.equal(said("later"), undefined, "its line is written when it is sent");
    assert.equal(said("hang")?.images, undefined, "none: no field");
    assert.equal(project.lobby.running(chat), true);
    const stopped = await jsonOf<StopReply>(await post("/api/lobby/stop", { chat }));
    assert.equal(stopped.stopped, true, "both turns of the chat");
    assert.deepEqual(
      stopped.back.map((sent) => sent.text),
      ["look", "read"],
    );
    assert.deepEqual(stopped.back[1].images, [REPORT], "whole, with its name");
    assert.deepEqual(
      stopped.followUps.map((sent) => [sent.text, sent.images]),
      [["later", both]],
    );
    await project.orch.waitIdle();
    assert.ok(
      !brain.requests.some((request) => ["look", "later", "read"].includes(request.instruction)),
    );

    assert.equal(
      await status({
        text: "see",
        chat: "web:2",
        images: [
          { ...PNG, name: "a.png" },
          { ...REPORT, name: 5 },
        ],
      }),
      200,
    );
    await project.orch.waitIdle();
    const developerRun = brain.requests.find(
      (request) => request.claudeCode && request.instruction.startsWith("see"),
    );
    assert.deepEqual(developerRun?.images, [PNG, { ...REPORT, name: "document.pdf" }]);
  } finally {
    await server.close();
  }
}

async function checkAMessageNeedsTextOrAnImage(): Promise<void> {
  freshHome();
  const brain = new Hanging();
  const { server, project, post } = await served(brain);
  try {
    const empty = await post("/api/lobby", { text: "  ", chat: "web:1" });
    assert.equal(empty.status, 400);
    assert.deepEqual(await empty.json(), { error: "a message needs text, an image or a PDF" });
    assert.equal(brain.requests.length, 0);
    assert.equal(
      (await post("/api/lobby", { text: "", chat: "web:1", images: [PNG] })).status,
      200,
    );
    await project.orch.waitIdle();
    const developerRun = brain.requests.find((request) => request.claudeCode);
    assert.deepEqual(developerRun?.images, [PNG]);
    assert.ok(!brain.requests.some((request) => !request.claudeCode), "no router for it");
  } finally {
    await server.close();
  }
}

test("test_images_are_checked_at_the_server_and_a_message_needs_text_or_an_image", async (): Promise<void> => {
  await checkImagesAreCheckedAndSteer();
  await checkAMessageNeedsTextOrAnImage();
});
