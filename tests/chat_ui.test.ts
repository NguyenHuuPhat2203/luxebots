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
  lobbyDeps,
  newLobby,
  personalApp,
  startServer,
  tmpDir,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

/** The router gets a route, the developer a text; a developer asked "hang" never answers until aborted. */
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

function lobbyOf(brain: Hanging, human = new FakeChatHumans()) {
  const turns: Turns = [];
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const lobby = newLobby(orch, brain, sessions, human, {
    ...lobbyDeps(),
    onTurn: (chat, running, ended) => turns.push([chat, running, ended]),
  });
  return { lobby, turns, orch };
}

function git(repo: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

const PNG = { mediaType: "image/png", data: Buffer.from("png bytes").toString("base64") };
const REPORT = {
  mediaType: "application/pdf",
  data: Buffer.from("%PDF-1.4").toString("base64"),
  name: "Q3 report.pdf",
};

async function served(brain: Hanging) {
  const dir = tmpDir();
  const { app, project } = personalApp(dir, brain, { auth: new FakeAuth() });
  const server = await startServer(app);
  const post = (route: string, body: unknown) =>
    fetch(server.url + route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { server, project, post, get: (route: string) => fetch(server.url + route) };
}

test("test_a_turn_starts_ends_stopped_or_failed_in_its_chat_and_the_worst_end_of_those_in_line_is_told", async () => {
  {
    // onTurn tells a start and an end and two turns in line make one pair
    freshHome();
    const { lobby, turns } = lobbyOf(new Hanging());
    assert.equal(lobby.running("c:1"), false);
    const a = lobby.say("a", { chat: "c:1" });
    const b = lobby.say("b", { chat: "c:1" });
    assert.equal(lobby.running("c:1"), true);
    assert.deepEqual(turns, [["c:1", true, undefined]]);
    await Promise.all([a.promise, b.promise]);
    assert.deepEqual(turns, [
      ["c:1", true, undefined],
      ["c:1", false, "done"],
    ]);
    assert.equal(lobby.running("c:1"), false);
    await lobby.develop("again", { chat: "c:1" }).promise; // develop is tracked too
    assert.equal(turns.length, 4);
  }
  {
    // stop ends the running turn and the one in line as stopped
    freshHome();
    const brain = new Hanging();
    const human = new FakeChatHumans();
    const { lobby, turns } = lobbyOf(brain, human);
    assert.equal(lobby.stop("c:1"), false); // nothing to stop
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
      human.notices.filter(([c, t]) => c === "c:1" && t === "stopped"),
      [["c:1", "stopped"]], // one Stop, one line
    );
    assert.ok(!brain.requests.some((r) => r.instruction === "never"));
    assert.equal(lobby.stop("c:1"), false);

    // stopped while still waiting behind a turn that goes on: the last one to end says how
    const brain2 = new Hanging();
    const two = lobbyOf(brain2);
    const run = two.lobby.say("hang", { chat: "c:2" });
    await brain2.began.wait();
    const waiting = two.lobby.say("w", { chat: "c:2" });
    waiting.abort();
    await assert.rejects(waiting.promise, { name: "AbortError" });
    assert.deepEqual(two.turns, [["c:2", true, undefined]]); // one is still running
    run.abort();
    await assert.rejects(run.promise, { name: "AbortError" });
    assert.deepEqual(two.turns.at(-1), ["c:2", false, "stopped"]);
  }
  {
    // a turn whose provider fails ends failed and the chat hears the error
    freshHome();
    const human = new FakeChatHumans();
    const { lobby, turns } = lobbyOf(new Hanging(), human);
    await lobby.say("boom", { chat: "c:1" }).promise; // the handle still resolves
    assert.deepEqual(turns.at(-1), ["c:1", false, "failed"]);
    assert.ok(human.notices.some(([c, t]) => c === "c:1" && t.includes("provider down")));
    await lobby.say("fine", { chat: "c:1" }).promise;
    assert.deepEqual(turns.at(-1), ["c:1", false, "done"]); // the failure does not leak on
  }
  {
    // the worst end of the turns in line is what the chat is told
    freshHome();
    const brain = new Hanging();
    const { lobby, turns } = lobbyOf(brain);
    const bad = lobby.say("boom", { chat: "c:1" });
    const hung = lobby.say("hang", { chat: "c:1" });
    await brain.began.wait();
    await bad.promise;
    hung.abort();
    await assert.rejects(hung.promise, { name: "AbortError" });
    assert.deepEqual(turns, [
      ["c:1", true, undefined],
      ["c:1", false, "failed"], // failed, not the stopped that came last
    ]);
  }
  {
    // a failed turn aborted before it settles still ends failed
    freshHome();
    let handle: { abort(): void } | null = null;
    class Aborting extends FakeChatHumans {
      override async notify(chat: string, text: string): Promise<void> {
        await super.notify(chat, text);
        if (text.includes("could not finish")) handle?.abort(); // a Stop lands between failure and settle
      }
    }
    const { lobby, turns } = lobbyOf(new Hanging(), new Aborting());
    const h = lobby.say("boom", { chat: "c:1" });
    handle = h;
    await h.promise.catch(() => {});
    assert.deepEqual(turns.at(-1), ["c:1", false, "failed"]);
  }
  {
    // a turn message is live so no log keeps it and a trace carries at
    freshHome();
    assert.ok(LIVE.includes("turn"));
    const log = new UiLog();
    const channels = new Channels(log);
    const q = channels.subscribe();
    channels.turn("web:1", true);
    channels.turn("web:1", false, "done");
    channels.trace("web:1", "software-engineer", newTraceEvent({ kind: "text", text: "hi" }));
    assert.deepEqual(
      log.load("web:1").map((m) => m.type),
      ["trace"],
    );
    const seen = [q.get(), q.get(), q.get()];
    await Promise.all(seen).then(([a, b, c]) => {
      assert.deepEqual(a, { type: "turn", channel: "web:1", running: true });
      assert.deepEqual(b, { type: "turn", channel: "web:1", running: false, ended: "done" });
      assert.ok(c.type === "trace" && typeof c.at === "number" && c.at > 1_700_000_000);
    });
  }
  {
    // the web stop route and the running flag of the chat list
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
      const row = async () =>
        ((await (await get("/api/chats")).json()) as Json[]).find((c) => c.id === "web:1");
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
});

test("test_the_context_window_is_the_largest_modelUsage_and_files_filters_by_letters", async () => {
  {
    // the context window is the largest of the results modelUsage
    freshHome();
    const result = (extra: Record<string, unknown>) =>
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
    const run = (m: SDKMessage): TraceEvent | undefined => {
      const out: TraceEvent[] = [];
      traceMessage(m, (e) => out.push(e));
      return out.find((e) => e.kind === "result");
    };
    const modelUsage = { haiku: { contextWindow: 200_000 }, opus: { contextWindow: 1_000_000 } };
    const input = (m: SDKMessage): Json => (run(m)?.input ?? {}) as Json;
    assert.equal(input(result({ modelUsage })).contextWindow, 1_000_000);
    assert.ok(!("contextWindow" in input(result({})))); // none reported: none set
  }
  {
    // files filters by letters in order puts file name hits first and stops at 30
    freshHome();
    const repo = tmpDir();
    git(repo, "init", "-q");
    const put = (rel: string): void => {
      mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      writeFileSync(path.join(repo, rel), "x");
    };
    for (const f of ["src/lobby.ts", "src/Other.ts", "lib/obby/readme.md", "docs/notes.md"]) put(f);
    put("ignored.log");
    writeFileSync(path.join(repo, ".gitignore"), "*.log\n");
    git(repo, "add", "src/lobby.ts"); // tracked; the rest is untracked but listed
    assert.deepEqual(await searchFiles(repo, "LOBBY"), ["src/lobby.ts", "lib/obby/readme.md"]);
    assert.deepEqual(await searchFiles(repo, "lby"), ["lib/obby/readme.md", "src/lobby.ts"]); // neither name holds it: path order
    assert.deepEqual(await searchFiles(repo, "nothing-like-this"), []);
    assert.ok(!(await searchFiles(repo, "")).includes("ignored.log"));
    for (let n = 0; n < 40; n++) put(`many/f${String(n).padStart(2, "0")}.txt`);
    assert.equal((await searchFiles(repo, "f")).length, 30);
    assert.deepEqual(await searchFiles(tmpDir(), "a"), []); // not a git repo
  }
  {
    // the files route lists the project repo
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
});

test("test_images_are_checked_at_the_server_and_a_message_needs_text_or_an_image", async () => {
  {
    // images are checked at the server and a message with one steers like any other
    freshHome();
    const brain = new Hanging();
    const { server, project, post, get } = await served(brain);
    try {
      const status = async (body: Json) => (await post("/api/lobby", body)).status;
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
      assert.equal(await status({ text: "/help", chat, images: [PNG] }), 400); // a command takes none
      const big = { ...PNG, data: Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64") };
      assert.equal(await status({ text: "x", chat, images: [big] }), 413);
      const heavy = { ...REPORT, data: Buffer.alloc(20 * 1024 * 1024 + 1).toString("base64") };
      assert.equal(await status({ text: "x", chat, images: [heavy] }), 413);
      assert.equal(brain.requests.length, 0); // none of them reached an agent

      // the developer is at work: an image steers like text; a follow-up waits in the queue
      assert.equal(await status({ text: "hang", chat }), 200);
      await brain.began.wait();
      assert.equal(await status({ text: "look", chat, images: [PNG, PNG, PNG, PNG] }), 200);
      const both = [PNG, REPORT];
      assert.equal(await status({ text: "later", chat, images: both, kind: "follow_up" }), 200);
      assert.equal(await status({ text: "read", chat, images: [REPORT] }), 200);
      const human = ((await (await get(`/api/log?channel=${chat}`)).json()) as Json[]).filter(
        (m) => m.type === "human",
      );
      const said = (text: string) => human.find((m) => m.text === text);
      assert.equal(said("look")?.told, true);
      assert.equal(said("look")?.images, 4); // the bubble shows how many came with the text
      assert.deepEqual(said("read")?.pdfs, ["Q3 report.pdf"]); // a PDF is said by its name, not counted as an image
      assert.equal(said("read")?.images, undefined);
      assert.equal(said("later"), undefined); // the server writes its line when it sends it
      assert.equal(said("hang")?.images, undefined); // none: no field
      assert.equal(project.lobby.running(chat), true);
      const stopped = (await (await post("/api/lobby/stop", { chat })).json()) as Json;
      assert.equal(stopped.stopped, true); // both turns of the chat; the steer comes back, so does the follow-up
      assert.deepEqual(
        (stopped.back as Json[]).map((b) => b.text),
        ["look", "read"],
      );
      assert.deepEqual((stopped.back as Json[])[1].images, [REPORT]); // whole, with its name
      assert.deepEqual(
        (stopped.followUps as Json[]).map((f) => [f.text, f.images]),
        [["later", both]],
      );
      await project.orch.waitIdle();
      assert.ok(!brain.requests.some((r) => ["look", "later", "read"].includes(r.instruction)));

      // free chat: the images go to the developer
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
      const dev = brain.requests.find((r) => r.claudeCode && r.instruction.startsWith("see"));
      assert.deepEqual(dev?.images, [PNG, { ...REPORT, name: "document.pdf" }]);
    } finally {
      await server.close();
    }
  }
  {
    // a message needs text or an image and one of images only goes on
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
      const dev = brain.requests.find((r) => r.claudeCode);
      assert.deepEqual(dev?.images, [PNG]);
      assert.ok(!brain.requests.some((r) => !r.claudeCode)); // no router for it
    } finally {
      await server.close();
    }
  }
});
