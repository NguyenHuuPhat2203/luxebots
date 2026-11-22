import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { sleep } from "../src/aio.ts";
import { FakeBrain } from "../src/brain.ts";
import { Context } from "../src/context.ts";
import { newBrainResult, Role } from "../src/domain.ts";
import { Inbox } from "../src/inbox.ts";
import { Lobby } from "../src/lobby.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import type { ChatBridge } from "../src/ui/chat_bridge.ts";
import { images } from "../src/ui/editor_chat.ts";
import { buildProject, newProject, WebHumanChannel } from "../src/ui/project.ts";
import { createApp, type MakeChats } from "../src/ui/server.ts";
import { UiLog } from "../src/uilog.ts";
import { FakeAuth, projectDeps, startServer, tmpDir } from "./helpers.ts";

const ROUTE = { department: "it-department", model: "sonnet", effort: "medium" };

/** The effort the lobby's developer runs with when the web request names `effort`. */
async function developerEffort(effort: unknown): Promise<string> {
  const dir = realpathSync.native(tmpDir());
  mkdirSync(dir, { recursive: true });
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s-route", text: "", structured: ROUTE }),
    newBrainResult({ session_id: "s-dev", text: "sure" }),
  );
  const sessions = new InMemorySessionStore();
  const log = new UiLog(path.join(dir, "e.db"));
  const channel = new WebHumanChannel(log);
  const deps = projectDeps();
  const orch = new Orchestrator(
    new EventStore(path.join(dir, "e.db")),
    brain,
    sessions,
    channel,
    { [Role.SOFTWARE_ENGINEER]: dir },
    deps,
  );
  const lobby = new Lobby(orch, brain, sessions, channel, orch.background, deps);
  const context = new Context(sessions, log, brain, channel, orch.background);
  const project = newProject({ repo: dir, orch, lobby, context, log, channel, ...deps });
  const server = await startServer(createApp(project, new FakeAuth(), brain, dir));
  try {
    const res = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "hi", effort }),
    });
    assert.equal(res.status, 200);
    await orch.waitIdle();
  } finally {
    await server.close();
  }
  return brain.requests[1]?.effort ?? "no developer request";
}

test("test_a_web_request_naming_an_effort_that_does_not_exist_leaves_it_to_the_router", async () => {
  assert.equal(await developerEffort("turbo"), "medium"); // the router's pick, not "turbo"
  assert.equal(await developerEffort("auto"), "medium");
  assert.equal(await developerEffort("high"), "high");
});

async function personalServer() {
  const dir = realpathSync.native(tmpDir());
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const home = path.join(dir, "home");
  const brain = new FakeBrain();
  const project = buildProject(repo, brain, home);
  const server = await startServer(createApp(project, new FakeAuth(), brain, home));
  return { project, server };
}

test("test_a_body_that_is_not_a_json_object_is_a_400_and_runs_nothing", async () => {
  const { project, server } = await personalServer();
  try {
    const routes: [string, string][] = [
      ["POST", "/api/lobby"],
      ["POST", "/api/project"],
      ["POST", "/api/session"],
      ["PUT", "/api/memory/notes.md"],
      ["POST", "/api/features/abc/decide"],
      ["POST", "/api/account"],
    ];
    for (const [method, route] of routes) {
      for (const body of ["{broken", "", "[1]", "null", '"text"', "7"]) {
        const r = await fetch(server.url + route, {
          method,
          headers: { "content-type": "application/json" },
          body,
        });
        assert.equal(r.status, 400, `${method} ${route} ${body}`);
        const error = ((await r.json()) as { error: string }).error;
        assert.ok(error.startsWith("the body "), error);
      }
    }
    assert.deepEqual(project.log.load(""), []);
  } finally {
    await server.close();
  }
});

test("test_a_lobby_request_without_text_is_a_400_not_the_word_undefined", async () => {
  const { project, server } = await personalServer();
  try {
    for (const body of [{}, { text: 7 }, { text: null }]) {
      const r = await fetch(`${server.url}/api/lobby`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 400);
    }
    assert.deepEqual(project.log.load(""), []);
  } finally {
    await server.close();
  }
});

test("test_a_bot_that_dies_leaves_its_error_in_the_log", async () => {
  const dir = realpathSync.native(tmpDir());
  const home = path.join(dir, "home");
  const brain = new FakeBrain();
  const project = buildProject(path.join(dir, "repo"), brain, home);
  const boom = new Error("bot died");
  // only `run` is read here: the other bot idles
  const dies = { run: async () => Promise.reject(boom) } as unknown as ChatBridge<number>;
  const idles = { run: async () => {} } as unknown as ChatBridge<string>;
  const chats: MakeChats = (_hub, note) => ({
    inbox: new Inbox(home, brain, note),
    apps: new Map<string, ChatBridge<string | number>>([
      ["telegram", dies],
      ["discord", idles],
    ]),
  });
  const logged = mock.method(console, "error", () => {});
  const app = createApp(project, new FakeAuth(), brain, home, null, chats);
  try {
    await app.start();
    await sleep(20);
    assert.ok(logged.mock.calls.some((c) => c.arguments[0] === boom));
  } finally {
    logged.mock.restore();
    await app.stop();
  }
});

test("test_an_editor_request_with_tools_that_is_not_a_list_is_an_ordinary_chat", async () => {
  const { server } = await personalServer();
  try {
    for (const tools of [false, 0, "", null, {}]) {
      const r = await fetch(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          stream: true,
          tools,
          messages: [{ role: "user", content: "/telegram" }],
        }),
      });
      assert.equal(r.status, 200, JSON.stringify(tools));
    }
  } finally {
    await server.close();
  }
});

test("test_an_image_type_the_api_does_not_take_never_reaches_a_request", () => {
  const part = (type: string) => ({
    type: "image_url",
    image_url: { url: `data:${type};base64,AAAA` },
  });
  const messages = [
    { role: "user", content: [part("image/bmp"), part("image/png"), part("image/heic")] },
  ];
  assert.deepEqual(images(messages), [{ media_type: "image/png", data: "AAAA" }]);
});
