import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult } from "../src/domain.ts";
import { type Memory, Who } from "../src/memory.ts";
import { personalApp, startServer, tmpDir } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

const DEV = new Who("developer", { chat: "web:1" });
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
  const brain = new FakeBrain(newBrainResult({ session_id: "s", text: "" }));
  const { app, project } = personalApp(tmp, brain);
  assert.ok(project.memory);
  seed(project.memory);
  return startServer(app);
}

test("test_the_memory_command_shows_forgets_and_exports", async () => {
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
});

test("test_the_memory_api_lists_forgets_and_deletes_facts", async () => {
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
});
