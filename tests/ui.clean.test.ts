import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { Context } from "../src/context.ts";
import { newBrainResult, Role } from "../src/domain.ts";
import { Lobby } from "../src/lobby.ts";
import { EventStore, FakeInfra, Orchestrator, UiLog } from "../src/orchestrator/index.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { createApp, newProject, WebHumanChannel } from "../src/ui/server.ts";
import { FakeAuth, startServer, tmpDir } from "./helpers.ts";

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
  const orch = new Orchestrator(
    new EventStore(path.join(dir, "e.db")),
    brain,
    sessions,
    channel,
    new FakeInfra(),
    { [Role.SOFTWARE_ENGINEER]: dir },
  );
  const lobby = new Lobby(orch, brain, sessions, channel, orch.background, null);
  const context = new Context(sessions, log, brain, channel, orch.background);
  const project = newProject({ repo: dir, orch, lobby, context, log, channel });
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
