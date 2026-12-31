import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { type BrainRequest, newBrainResult } from "../src/core/domain.ts";
import type { ChatListing } from "../src/core/wire.ts";
import { deleteChat, fork } from "../src/server/project.ts";
import { freshHome, personalApp, startServer, temporaryFolder } from "./support/helpers.ts";

class Seen extends FakeBrain {
  readonly runs: BrainRequest[] = [];

  override async run(request: BrainRequest): ReturnType<FakeBrain["run"]> {
    this.runs.push(request);
    return newBrainResult({ sessionId: "s-dev", text: "" });
  }
}

test("test_a_picked_agent_is_kept_for_the_chat_its_fork_and_a_restart_and_goes_with_the_chat", async () => {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new Seen();
  let { app, project } = personalApp(dir, brain, { repo });
  let server = await startServer(app);
  const post = async (more: Record<string, unknown>): Promise<number> => {
    const reply = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      body: JSON.stringify({ text: "look", chat: "web:qa", ...more }),
    });
    await project.orch.waitIdle();
    return reply.status;
  };
  const turn = async (chat: string): Promise<BrainRequest> => {
    await project.lobby.say("and now?", { chat }).promise;
    await project.orch.waitIdle();
    return brain.runs.at(-1) as BrainRequest;
  };
  const assertAdvises = (request: BrainRequest): void => {
    assert.match(request.systemPrompt, /You are quality assurance/);
    assert.match(request.systemPrompt, /you change no file/);
    assert.deepEqual([request.access.subagents, request.hooks.afterEdits], [[], []]);
    const { tools } = request.access;
    for (const tool of ["Edit", "Write", "Agent", "SendMessage"]) {
      assert.ok(!tools.includes(tool), tool);
    }
    assert.ok(tools.includes("Bash") && tools.includes("Read"));
    assert.ok(!request.access.functions.some((tool) => tool.name === "save_skill"));
    assert.equal(request.cwd, repo);
  };
  try {
    assert.equal(await post({ mode: "one", agent: "boss" }), 400);
    assert.equal(await post({ mode: "team", agent: "tech-lead" }), 400);
    assert.equal(
      await post({ mode: "one", agent: "quality-assurance", place: "copy", id: "c0" }),
      200,
    );
    assertAdvises(brain.runs.at(-1) as BrainRequest);
    await project.lobby.say("refactor", { chat: "web:ui", mode: "one", agent: "ui-engineer" })
      .promise;
    const writer = brain.runs.at(-1) as BrainRequest;
    assert.match(writer.systemPrompt, /developer who owns[\s\S]*frontend engineer/);
    assert.ok(writer.access.tools.includes("Edit") && writer.access.tools.includes("Agent"));
    assert.deepEqual(writer.hooks.afterEdits, ["review", "test"]);
  } finally {
    await server.close();
  }

  ({ app, project } = personalApp(dir, brain, { repo }));
  server = await startServer(app);
  try {
    assertAdvises(await turn("web:qa"));
    const row = project.log.load("web:qa").findLast((message) => message.type === "human")?.id;
    const forked = await fork(project, "web:qa", row as number);
    assertAdvises(await turn(forked.channel));
    const rows = (await (await fetch(`${server.url}/api/chats`)).json()) as ChatListing[];
    assert.equal(rows.find((chat) => chat.id === "web:qa")?.agent, "quality-assurance");
    assert.equal(await deleteChat(project, "web:qa"), null);
    assert.doesNotMatch((await turn("web:qa")).systemPrompt, /quality assurance/);
  } finally {
    await server.close();
  }
});
