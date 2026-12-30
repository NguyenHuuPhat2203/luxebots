import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { memoryDir } from "../src/core/home.ts";
import { hash } from "../src/core/notes_journal.ts";
import { Caller, type Memory } from "../src/memory/index.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

const DEV = new Caller("developer", { chat: "web:1" });
const A = "aaaaaaaa";

/** The facts of these tests: a feature, a rejected change, two things the agents learned. */
function seed(g: Memory): void {
  g.harness.feature(A, "Export PDF", "export the report as PDF");
  g.harness.planned(A, [["api", "software-engineer", ["src/api.py"]]]);
  g.harness.decided(
    A,
    0,
    {
      gate: "change",
      task: "api",
      approved: false,
      by: "human",
      reason: "do not call the API in the loop",
    },
    ["src/api.py"],
  );
  g.agents.remember(DEV, {
    text: "LIMIT is 10 per minute",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  g.agents.remember(DEV, {
    text: "the vendor allows 10 requests/s",
    kind: "reference",
    about: ["vendor API"],
    source: "inferred",
  });
}

/** The server over a project whose memory graph is `seed`ed. */
async function memoryClient() {
  const tmp = tmpDir();
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "" }));
  const { app, project } = personalApp(tmp, brain);
  assert.ok(project.memory);
  seed(project.memory);
  return startServer(app);
}

test("test_the_memory_command_and_api_show_list_forget_delete_and_export_facts", async () => {
  // the memory command shows forgets and exports
  const server = await memoryClient();
  try {
    const say = async (text: string): Promise<string> => {
      const r = await fetch(`${server.url}/api/lobby`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, chat: "web:2" }),
      });
      assert.equal(r.status, 200);
      const log = (await (await fetch(`${server.url}/api/log?channel=web:2`)).json()) as Json[];
      return log.at(-1)?.text;
    };

    assert.ok((await say("/memory")).startsWith("memory: 3 current facts"));
    assert.equal(await say("/memory forget 1 wrong"), "forgot #1");
    assert.ok((await say("/memory src/api.py")).startsWith("src/api.py (file)"));
    assert.ok((await say("/memory export")).startsWith("wrote "));
    assert.equal(await say("/memory rm 2"), "deleted #2");
    assert.equal(await say("/memory rm 2"), "no fact #2");
  } finally {
    await server.close();
  }
  // the memory api lists forgets and deletes facts
  {
    const server = await memoryClient();
    try {
      const send = (method: string, route: string, body?: unknown) =>
        fetch(server.url + route, {
          method,
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      const facts = ((await (await send("GET", "/api/memory")).json()) as Json).facts as Json[];
      assert.deepEqual(
        facts.map((f) => f.id),
        [3, 2, 1],
      );
      assert.equal(facts[2].by, "human");
      const r = await send("POST", "/api/memory/facts/1/forget", { why: "wrong" });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true, said: "forgot #1" });
      const left = ((await (await send("GET", "/api/memory")).json()) as Json).facts as Json[];
      assert.deepEqual(
        left.map((f) => f.id),
        [3, 2],
      );
      // a fact already retired is there: 200, not the 404 of a fact that never was
      const again = await send("POST", "/api/memory/facts/1/forget");
      assert.equal(again.status, 200);
      assert.deepEqual(await again.json(), { ok: true, said: "#1 is already retired" });
      assert.equal((await send("DELETE", "/api/memory/facts/99")).status, 404);
      assert.equal((await send("POST", "/api/memory/facts/99/forget")).status, 404);
      assert.equal(
        ((await (await send("DELETE", "/api/memory/facts/2")).json()) as Json).said,
        "deleted #2",
      );
    } finally {
      await server.close();
    }
  }
});

/** The server over a bare project in a temp folder. */
async function client() {
  const brain = new FakeBrain(newBrainResult({ sessionId: "s", text: "" }));
  const { app, project } = personalApp(tmpDir(), brain);
  const server = await startServer(app);
  const send = (method: string, route: string, body?: unknown) =>
    fetch(server.url + route, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { server, project, send };
}

test("test_memory_endpoints_guard_a_note_against_stale_saves_and_keep_its_history", async () => {
  // memory endpoints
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
    assert.equal(files[1].hash, hash("zeta\nmore"));
    for (const bad of ["..%2Fx.md", "a%2Fb.md", "notes.txt", ".hidden.md"]) {
      assert.equal((await send("PUT", `/api/memory/${bad}`, { text: "x" })).status, 400);
      assert.equal((await send("DELETE", `/api/memory/${bad}?base=x`)).status, 400);
    }
    const base = encodeURIComponent(files[1].hash);
    assert.equal((await send("DELETE", `/api/memory/topic.md?base=${base}`)).status, 200);
    assert.equal((await send("DELETE", `/api/memory/topic.md?base=${base}`)).status, 404);
    const left = ((await (await send("GET", "/api/memory")).json()) as Json).files as Json[];
    assert.deepEqual(
      left.map((f) => f.name),
      ["MEMORY.md"],
    );
  } finally {
    await server.close();
  }
  // saving a note an agent changed since it was opened is a 409 with its text
  {
    const { server, project, send } = await client();
    try {
      await send("PUT", "/api/memory/topic.md", { text: "mine" });
      const opened = (
        ((await (await send("GET", "/api/memory")).json()) as Json).files as Json[]
      )[0];
      writeFileSync(
        path.join(memoryDir(project.repo), "topic.md"),
        "the agent wrote this",
        "utf-8",
      );
      const stale = await send("PUT", "/api/memory/topic.md", {
        text: "mine, edited",
        base: opened.hash,
      });
      assert.equal(stale.status, 409);
      assert.deepEqual(await stale.json(), {
        error: "changed since you opened it",
        text: "the agent wrote this",
        hash: hash("the agent wrote this"),
      });
      const refused = await send("DELETE", `/api/memory/topic.md?base=${opened.hash}`);
      assert.equal(refused.status, 409);
      const files = ((await (await send("GET", "/api/memory")).json()) as Json).files as Json[];
      assert.equal(files[0].text, "the agent wrote this");
      const ok = await send("PUT", "/api/memory/topic.md", {
        text: "merged",
        base: hash("the agent wrote this"),
      });
      assert.equal(ok.status, 200);
    } finally {
      await server.close();
    }
  }
  // a notes history lists who changed it and restore puts the text before back
  {
    const { server, project, send } = await client();
    try {
      await send("PUT", "/api/memory/topic.md", { text: "one" });
      writeFileSync(path.join(memoryDir(project.repo), "topic.md"), "one, and more", "utf-8"); // a run, not yet synced
      const versions = (await (await send("GET", "/api/memory/topic.md/history")).json()) as Json[];
      assert.deepEqual(
        versions.map((v) => [v.by, v.before, v.after]),
        [
          ["changed outside the panel", "one", "one, and more"],
          ["you", null, "one"],
        ],
      );
      assert.equal((await send("POST", "/api/memory/topic.md/restore", { n: 9 })).status, 404);
      assert.equal(
        (await send("POST", "/api/memory/topic.md/restore", { n: versions[0].n })).status,
        200,
      );
      const files = ((await (await send("GET", "/api/memory")).json()) as Json).files as Json[];
      assert.equal(files[0].text, "one");
    } finally {
      await server.close();
    }
  }
});

test("test_search_answers_through_the_endpoint_and_the_chat_commands", async () => {
  // search endpoint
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
  // search and memory commands answer in the chat
  {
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
      const link = listed.split("\n").at(-1) ?? ""; // the graph's overview, then the files
      assert.ok(link.startsWith("- [topic.md](file:///") && link.endsWith("/memory/topic.md)"));
      assert.ok(
        refused.startsWith("no memory file '../topic.md'") && deleted === "deleted topic.md",
      );
      assert.ok(empty.startsWith("memory: nothing recorded yet")); // the project's graph is there, empty
    } finally {
      await server.close();
    }
  }
});
