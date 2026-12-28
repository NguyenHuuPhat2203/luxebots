import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { BrainRequest, BrainResult } from "../src/core/domain.ts";
import type { Chat } from "../src/core/wire.ts";
import { fork } from "../src/ui/project.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, Writer } from "./support/writer.ts";

/** A developer that keeps what each of its turns was run with. */
class Seen extends Writer {
  readonly runs: BrainRequest[] = [];

  override async run(
    request: BrainRequest,
    trace?: Parameters<Writer["run"]>[1],
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.claude_code) this.runs.push(request);
    return super.run(request, trace, signal);
  }
}

test("test_an_analysis_task_works_as_an_analyst_for_good_and_leaves_the_raw_data_alone", async () => {
  freshHome();
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  writeFileSync(path.join(repo, "sales.csv"), "a\n1\n");
  const brain = new Seen(repo);
  let { app, project } = personalApp(dir, brain, { repo });
  let server = await startServer(app);
  const say = async (text: string, chat: string, mode?: string) => {
    const r = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      body: JSON.stringify({ text, chat, mode }),
    });
    return r.status;
  };
  const turn = async (text: string, chat: string, mode?: "one") => {
    await project.lobby.say(text, { chat, mode }).promise;
    await project.orch.waitIdle();
    return brain.runs.at(-1) as BrainRequest;
  };
  try {
    assert.equal(await say("x", CHAT, "guess"), 400);
    brain.script = { "sales.csv": "a\n2\n", "analysis/plot.py": "x", "analysis/out.csv": "b\n" };
    project.channels.human(CHAT, "why is April low?", { client: "c0", fork: true });
    await project.lobby.say("why is April low?", { chat: CHAT, mode: "analysis", id: "c0" })
      .promise;
    await project.orch.waitIdle();
    const first = brain.runs[0];
    assert.match(first.system_prompt, /data analyst/);
    assert.deepEqual([first.subagents, first.after_edits], [[], []]);
    assert.ok(first.tools.includes("Bash") && !first.tools.includes("Agent"));
    assert.equal(first.cwd, repo);
    // it writes files of its own, not over the data that was there
    assert.equal(readFileSync(path.join(repo, "sales.csv"), "utf-8"), "a\n1\n");
    assert.equal(readFileSync(path.join(repo, "analysis/out.csv"), "utf-8"), "b\n");
    assert.match(brain.refused.join(), /a data file is not edited/);

    const other = await turn("fix it", "web:2", "one");
    assert.doesNotMatch(other.system_prompt, /data analyst/);
    assert.deepEqual(other.after_edits, ["review", "test"]);
  } finally {
    await server.close();
  }

  // a later message says no mode, the app was started again, and a fork goes on as it was
  ({ app, project } = personalApp(dir, brain, { repo }));
  server = await startServer(app);
  try {
    assert.match((await turn("and May?", CHAT)).system_prompt, /data analyst/);
    const row = project.log.load(CHAT).find((m) => m.type === "human")?.id; // before any session: any provider can
    const forked = await fork(project, CHAT, row as number);
    assert.match((await turn("and June?", forked.channel)).system_prompt, /data analyst/);
    const chats = (await (await fetch(`${server.url}/api/chats`)).json()) as Chat[];
    assert.equal(chats.find((c) => c.id === CHAT)?.analysis, true);
  } finally {
    await server.close();
  }
});
