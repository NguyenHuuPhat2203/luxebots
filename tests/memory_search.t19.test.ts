import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { Context } from "../src/context.ts";
import { newBrainResult, Role } from "../src/domain.ts";
import { Lobby } from "../src/lobby.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { newProject, type Project, WebHumanChannel } from "../src/ui/project.ts";
import { createApp } from "../src/ui/server.ts";
import { UiLog } from "../src/uilog.ts";
import { FakeAuth, projectDeps, startServer, tmpDir } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

/** The server over a bare project in a temp folder. */
async function client() {
  const tmp = tmpDir();
  const brain = new FakeBrain(newBrainResult({ session_id: "s", text: "" }));
  const sessions = new InMemorySessionStore();
  const log = new UiLog(path.join(tmp, "e.db"));
  const channel = new WebHumanChannel(log);
  const deps = projectDeps();
  const orch = new Orchestrator(
    new EventStore(path.join(tmp, "e.db")),
    brain,
    sessions,
    channel,
    { [Role.SOFTWARE_ENGINEER]: tmp },
    { onTrace: (fid, role, ev) => channel.trace(fid, role, ev), ...deps },
  );
  const lobby = new Lobby(orch, brain, sessions, channel, orch.background, {
    ...deps,
    onTrace: (fid, role, ev) => channel.trace(fid, role as Role, ev),
  });
  const context = new Context(sessions, log, brain, channel, orch.background);
  const project: Project = newProject({ repo: tmp, orch, lobby, context, log, channel, ...deps });
  const server = await startServer(createApp(project, new FakeAuth(), brain, tmp));
  const send = (method: string, route: string, body?: unknown) =>
    fetch(server.url + route, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { server, project, send };
}

test("test_memory_endpoints", async () => {
  const { server, send } = await client();
  try {
    assert.deepEqual(await (await send("GET", "/api/memory")).json(), { facts: [], files: [] });
    assert.equal((await send("PUT", "/api/memory/topic.md", { text: "zeta\nmore" })).status, 200);
    assert.equal((await send("PUT", "/api/memory/MEMORY.md", { text: "# Index" })).status, 200);
    const files = ((await (await send("GET", "/api/memory")).json()) as Json).files as Json[];
    assert.deepEqual(
      files.map((f) => f.name),
      ["MEMORY.md", "topic.md"],
    );
    assert.ok(files[1].text === "zeta\nmore" && files[1].updated > 0);
    for (const bad of ["..%2Fx.md", "a%2Fb.md", "notes.txt", ".hidden.md"]) {
      assert.equal((await send("PUT", `/api/memory/${bad}`, { text: "x" })).status, 400);
      assert.equal((await send("DELETE", `/api/memory/${bad}`)).status, 400);
    }
    assert.equal((await send("DELETE", "/api/memory/topic.md")).status, 200);
    assert.equal((await send("DELETE", "/api/memory/topic.md")).status, 404);
    const left = ((await (await send("GET", "/api/memory")).json()) as Json).files as Json[];
    assert.deepEqual(
      left.map((f) => f.name),
      ["MEMORY.md"],
    );
  } finally {
    await server.close();
  }
});

test("test_search_endpoint", async () => {
  const { server, project, send } = await client();
  try {
    project.log.append("", { type: "human", text: "Đăng nhập" });
    const hits = (await (
      await send("GET", `/api/search?q=${encodeURIComponent("đăng nhập")}`)
    ).json()) as Json[];
    assert.equal(hits[0].channel, "");
    assert.deepEqual(
      await (await send("GET", `/api/search?q=${encodeURIComponent("đ")}`)).json(),
      [],
    );
  } finally {
    await server.close();
  }
});

test("test_search_and_memory_commands_answer_in_the_chat", async () => {
  // For VS Code, which has no search box or memory list: /search answers with the lines and
  // their chats, never with an earlier answer; /memory with links that open each file.
  const { server, project, send } = await client();
  try {
    project.log.append("web:1", { type: "human", text: "Đăng nhập lỗi" });

    const say = async (text: string): Promise<void> => {
      assert.equal((await send("POST", "/api/lobby", { text, chat: "web:2" })).status, 200);
    };
    const notes = async (): Promise<string[]> =>
      ((await (await send("GET", "/api/log?channel=web:2")).json()) as Json[]).map((m) => m.text);

    await say("/search đăng NHẬP");
    await say("/search đăng NHẬP");
    const hit = '/search "đăng NHẬP": 1, newest first\n- Đăng nhập lỗi · you: Đăng nhập lỗi';
    assert.deepEqual(await notes(), [hit, hit]);
    await send("PUT", "/api/memory/topic.md", { text: "tabs, not spaces" });
    for (const text of ["/memory", "/memory rm ../topic.md", "/memory rm topic.md", "/memory"]) {
      await say(text);
    }
    const [listed, refused, deleted, empty] = (await notes()).slice(2);
    const link = listed.split("\n")[1];
    assert.ok(link.startsWith("- [topic.md](file:///") && link.endsWith("/memory/topic.md)"));
    assert.ok(refused.startsWith("no memory file '../topic.md'") && deleted === "deleted topic.md");
    assert.ok(empty.startsWith("no memory yet"));
  } finally {
    await server.close();
  }
});
