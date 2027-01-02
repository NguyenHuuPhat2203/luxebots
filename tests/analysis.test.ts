import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { BrainError } from "../src/brains/brain.ts";
import { type Changed, Originals } from "../src/chat/originals.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import type { ChangeBody, ChatListing } from "../src/core/wire.ts";
import { fork } from "../src/server/project.ts";
import {
  eventually,
  freshHome,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

async function writeOnceFree(file: string, text: string): Promise<void> {
  await eventually(`${file}: still held open by a reader`, (): boolean => {
    try {
      writeFileSync(file, text);
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EBUSY") return false;
      throw error;
    }
  });
}

class Seen extends ScriptedWriter {
  readonly runs: BrainRequest[] = [];

  override async run(
    request: BrainRequest,
    trace?: Parameters<ScriptedWriter["run"]>[1],
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.claudeCode) this.runs.push(request);
    return super.run(request, trace, signal);
  }
}

class Answering extends ScriptedWriter {
  printed = "city  total\nHue   40\nHanoi 25";
  answers: string[] = [];
  found: (string | null)[] = [];
  readonly looks: string[] = [];
  readonly sent: (string | null)[] = [];

  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
    if (request.outputSchema?.properties && "wrong" in Object(request.outputSchema.properties)) {
      this.looks.push(request.instruction);
      const wrong = this.found.shift();
      if (wrong === null) throw new BrainError("no budget is left");
      return newBrainResult({
        sessionId: "s-c",
        text: "",
        structured: { wrong: wrong ?? "" },
        costUsd: 0.01,
      });
    }
    if (!request.claudeCode) return super.run(request, trace);
    trace?.(newTraceEvent({ kind: "tool_use", text: "python totals.py", tool: "Bash", call: "1" }));
    trace?.(newTraceEvent({ kind: "tool_result", text: this.printed, tool: "Bash", call: "1" }));
    for (const answer of this.answers) {
      const back = (await request.hooks.beforeStop?.({ wroteFile: false, said: answer })) ?? null;
      this.sent.push(back);
      if (back === null) break;
    }
    trace?.(newTraceEvent({ kind: "result", text: "", input: { costUsd: 0.5 } }));
    return newBrainResult({ sessionId: "s-dev", text: "", costUsd: 0.5 });
  }
}

function command(file: string, text: string): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  writeFileSync(file, text);
}

test("test_a_script_that_writes_over_a_data_file_is_seen_at_once_and_the_file_can_be_put_back", async () => {
  for (const inGit of [true, false]) {
    freshHome();
    const dir = temporaryFolder();
    const repo = path.join(dir, "repo");
    const repoFile = (f: string): string => path.join(repo, f);
    const read = (f: string): string => readFileSync(repoFile(f), "utf-8");
    mkdirSync(repoFile("data"), { recursive: true });
    if (inGit) {
      execFileSync("git", ["init", "-q"], { cwd: repo });
      writeFileSync(repoFile(".gitignore"), "data/\n");
    }
    writeFileSync(repoFile("data/sales.csv"), "a\n1\n");
    writeFileSync(repoFile("data/shops.csv"), "s\n1\n");
    const brain = new Seen(repo);
    const { app, project } = personalApp(dir, brain, { repo });
    const server = await startServer(app);
    const said = (): string =>
      project.log
        .load(CHAT)
        .flatMap((m) => (m.type === "notify" ? [m.text] : []))
        .join("\n");
    const change = async (): Promise<ChangeBody["change"]> =>
      ((await (await fetch(`${server.url}/api/changes?chat=${CHAT}`)).json()) as ChangeBody).change;
    const back = async (file: string): Promise<number> =>
      (
        await fetch(`${server.url}/api/changes/back`, {
          method: "POST",
          body: JSON.stringify({ chat: CHAT, file }),
        })
      ).status;
    const turn = async (text: string): Promise<void> => {
      await project.lobby.say(text, { chat: CHAT, mode: "analysis" }).promise;
      await project.orch.waitIdle();
    };
    try {
      let during = "";
      brain.shells = [
        { run: () => command(repoFile("data/out.csv"), "o\n1\n") },
        { run: () => command(repoFile("data/sales.csv"), "a\n1\n") },
        { run: () => command(repoFile("data/sales.csv"), "a\n9\n") },
        {
          run: () => {
            during = said();
            command(repoFile("data/out.csv"), "o\n2\n");
            rmSync(repoFile("data/shops.csv"));
          },
        },
      ];
      await turn("clean it");
      assert.match(
        during,
        /data file data\/sales\.csv changed while a command/,
        "said while it worked",
      );
      assert.doesNotMatch(said(), /out\.csv changed/);
      const changed = await change();
      assert.ok(changed?.waiting);
      assert.ok(
        changed.held.some((h) => /was there before: data\/sales\.csv, data\/shops\.csv/.test(h)),
      );

      assert.equal(await back("data/nothing.csv"), 404);
      assert.equal(await back("data/sales.csv"), 200);
      assert.equal(await back("data/shops.csv"), 200);
      assert.deepEqual([read("data/sales.csv"), read("data/shops.csv")], ["a\n1\n", "s\n1\n"]);
      assert.deepEqual(await change(), null, "nothing is left of it, and no slip");
      assert.equal(project.changes.slipKeyOf(CHAT), null);

      await writeOnceFree(repoFile("data/sales.csv"), "a\n5\n");
      brain.shells = [
        { run: () => command(repoFile("data/out.csv"), "o\n3\n") },
        { background: true, later: () => command(repoFile("data/sales.csv"), "a\n0\n") },
      ];
      await turn("again");
      assert.match(
        brain.asked.at(-1) ?? "",
        /^again\n\n\[luxebots\] The human put data\/sales\.csv back/,
        "put back while no turn ran: the next one is told, once",
      );
      assert.equal(
        project.steering.takeOwedNotes(CHAT).match(/\[luxebots\]/g)?.length,
        1,
        "seen as the turn ended",
      );
      assert.deepEqual(
        (await change())?.files.map((f) => f.file),
        ["data/sales.csv"],
      );
      writeFileSync(repoFile("data/sales.csv"), "a\n6\n");
      assert.equal(await back("data/sales.csv"), 409);
      assert.equal(read("data/sales.csv"), "a\n6\n");
    } finally {
      await server.close();
    }
  }
});

test("test_a_data_file_too_large_to_copy_is_named_and_a_change_of_it_is_still_seen", async () => {
  const dir = temporaryFolder();
  const root = path.join(dir, "root");
  mkdirSync(root);
  const put = (f: string, text: string): void => writeFileSync(path.join(root, f), text);
  put("big.csv", "0123456789");
  put("a.csv", "1234");
  put("b.xlsx", "12345");
  put("~$b.xlsx", "x");
  const data = new Originals(path.join(dir, "kept"), root, { each: 8, all: 8 });
  const seen: [string, string | null][] = [];
  const changed: Changed = (file: string, was: Buffer | null): number =>
    seen.push([file, was?.toString() ?? null]);
  const one = await data.begin();
  assert.deepEqual(
    [...one.uncopied].sort(),
    ["b.xlsx", "big.csv"],
    "one alone is too large, one with the others",
  );
  const two = await data.begin();
  assert.deepEqual(two.uncopied, [], "said once");

  await one.before("1");
  put("a.csv", "changed");
  put("big.csv", "changed");
  await two.before("2");
  await two.after("2", true, changed);
  assert.deepEqual(seen.splice(0).sort(), [
    ["a.csv", "1234"],
    ["big.csv", null],
  ]);
  await one.after("1", true, changed);
  put("a.csv", "mine");
  await one.before("3");
  await one.end(changed);
  await two.end(changed);
  assert.deepEqual(seen, []);

  const later = await new Originals(path.join(dir, "kept"), root, { each: 8, all: 20 }).begin();
  await later.before("4");
  put("a.csv", "4");
  await later.end(changed);
  assert.deepEqual(seen, [["a.csv", "mine"]]);
});

test("test_a_data_file_made_while_the_copies_are_taken_is_the_turns_own_and_never_an_original", async () => {
  const dir = temporaryFolder();
  const root = path.join(dir, "root");
  mkdirSync(root);
  const raw = path.join(root, "raw.csv");
  writeFileSync(raw, "1");
  const earlier = new Date(Date.now() - 60_000);
  utimesSync(raw, earlier, earlier);
  const data = new Originals(path.join(dir, "kept"), root);
  const copying = data.begin();
  await Promise.resolve();
  const made = path.join(root, "made.csv");
  writeFileSync(made, "2");
  const later = new Date(Date.now() + 60_000);
  utimesSync(made, later, later);
  const turn = await copying;
  await turn.end((): void => {});
  assert.deepEqual(data.among(["raw.csv", "made.csv"]), ["raw.csv"]);
});

test("test_an_analysis_task_works_as_an_analyst_for_good_and_leaves_the_raw_data_alone", async () => {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  writeFileSync(path.join(repo, "sales.csv"), "a\n1\n");
  const brain = new Seen(repo);
  let { app, project } = personalApp(dir, brain, { repo });
  let server = await startServer(app);
  const say = async (text: string, chat: string, mode?: string): Promise<number> => {
    const reply = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      body: JSON.stringify({ text, chat, mode }),
    });
    return reply.status;
  };
  const turn = async (text: string, chat: string, mode?: "one"): Promise<BrainRequest> => {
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
    assert.match(first.systemPrompt, /data analyst/);
    assert.deepEqual([first.access.subagents, first.hooks.afterEdits], [[], []]);
    assert.ok(first.access.tools.includes("Bash") && !first.access.tools.includes("Agent"));
    assert.equal(first.cwd, repo);
    assert.equal(
      readFileSync(path.join(repo, "sales.csv"), "utf-8"),
      "a\n1\n",
      "it writes files of its own, not over the data that was there",
    );
    assert.equal(readFileSync(path.join(repo, "analysis/out.csv"), "utf-8"), "b\n");
    assert.match(brain.refused.join(), /a data file is not edited/);

    const other = await turn("fix it", "web:2", "one");
    assert.doesNotMatch(other.systemPrompt, /data analyst/);
    assert.deepEqual(other.hooks.afterEdits, ["review", "test"]);
  } finally {
    await server.close();
  }

  ({ app, project } = personalApp(dir, brain, { repo }));
  server = await startServer(app);
  try {
    assert.match((await turn("and May?", CHAT)).systemPrompt, /data analyst/);
    const row = project.log.load(CHAT).find((m) => m.type === "human")?.id;
    const forked = await fork(project, CHAT, row as number);
    assert.match((await turn("and June?", forked.channel)).systemPrompt, /data analyst/);
    const chats = (await (await fetch(`${server.url}/api/chats`)).json()) as ChatListing[];
    assert.equal(chats.find((c) => c.id === CHAT)?.analysis, true);
  } finally {
    await server.close();
  }
});

interface AnswerCase {
  answers: string[];
  found?: (string | null)[];
  mode?: "analysis" | "one";
  looks: number;
  sent: RegExp[];
  said: RegExp[];
}

async function runAnswerCase(testCase: AnswerCase): Promise<void> {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  const brain = new Answering(repo);
  brain.answers = testCase.answers;
  brain.found = [...(testCase.found ?? [])];
  const { project } = personalApp(dir, brain, { repo });
  const mode = testCase.mode ?? "analysis";
  await project.lobby.say("which city sold most?", { chat: CHAT, mode }).promise;
  await project.orch.waitIdle();
  const name = testCase.answers[0];
  assert.equal(brain.looks.length, testCase.looks, name);
  const back = brain.sent.filter((s) => s !== null);
  assert.equal(back.length, testCase.sent.length, name);
  for (const [i, expected] of testCase.sent.entries()) assert.match(back[i] ?? "", expected);
  const said = project.log
    .load(CHAT)
    .flatMap((m) => (m.type === "notify" && /answer/.test(m.text) ? [m.text] : []));
  assert.equal(said.length, testCase.said.length, said.join("\n"));
  for (const [i, expected] of testCase.said.entries()) assert.match(said[i] ?? "", expected);
  if (testCase.looks > 0) {
    assert.match(
      brain.looks[0] ?? "",
      /which city[\s\S]*python totals\.py[\s\S]*Hue {3}40[\s\S]*The answer:/,
    );
    const paid = testCase.looks * (testCase.found?.[0] === null ? 0 : 0.01);
    const cost = project.log
      .load(CHAT)
      .flatMap((m) => (m.type === "trace" && m.kind === "result" ? [m.input?.costUsd] : []));
    assert.deepEqual(cost, [0.5 + paid]);
  }
  if (testCase.looks === 2)
    assert.match(brain.looks[1] ?? "", /went back to the analyst because you found/);
}

test("test_an_analysis_answer_that_contradicts_its_numbers_goes_back_once_and_then_the_human_is_told", async () => {
  const wrong = "It says Hanoi sold the most; the table has Hue 40, Hanoi 25.";
  const cases: AnswerCase[] = [
    { answers: ["Hue sold most: 40."], looks: 1, sent: [], said: [] },
    { answers: ["Which file do you mean?"], looks: 0, sent: [], said: [] },
    { answers: ["Hanoi leads: 25."], mode: "one", looks: 0, sent: [], said: [] },
    {
      answers: ["Hanoi leads: 25.", "Correction: Hue leads, 40."],
      found: [wrong],
      looks: 2,
      sent: [/^\[luxebots\] .*Hue 40, Hanoi 25/],
      said: [/goes back to the agent: It says Hanoi/],
    },
    {
      answers: ["Hanoi leads: 25.", "It stands: 25.", "never asked for: 1"],
      found: [wrong, wrong],
      looks: 2,
      sent: [/^\[luxebots\]/],
      said: [/goes back to the agent/, /before you use it.* It says Hanoi/],
    },
    { answers: ["Hue: 40."], found: [null], looks: 1, sent: [], said: [/not checked.*no budget/] },
  ];
  for (const testCase of cases) {
    await runAnswerCase(testCase);
  }
});
