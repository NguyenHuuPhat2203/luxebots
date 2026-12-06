/** Tool approval as a chat lives it: the developer's calls, the slips, the answers, `/settings approval`. */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { IT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { type Approval, type BrainRequest, newBrainResult } from "../src/core/domain.ts";
import type { ToolData } from "../src/core/wire.ts";
import { settingsStatus } from "../src/ui/commands/setup.ts";
import type { Project } from "../src/ui/project.ts";
import { answer, asking, kindOf, lobbySlips } from "../src/ui/slips.ts";
import { personalApp, startServer, tmpDir, WEB } from "./support/helpers.ts";
import { CHAT } from "./support/writer.ts";

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

type Call = [tool: string, input: Record<string, unknown>];

/** The chat's developer as a script: it makes `plan`'s calls at once and waits for every answer. */
class Asker extends FakeBrain {
  plan: Call[] = [];
  /** what each call was told: null ran, a text was denied with it */
  told: (string | null)[] = [];
  /** with `hear`, the developer then reads the next message the human types */
  hear = false;
  heard: string[] = [];
  requests: BrainRequest[] = [];
  reached = Promise.withResolvers<void>();

  override async run(request: BrainRequest, _trace?: unknown, signal?: AbortSignal) {
    if (!request.claude_code)
      return newBrainResult({ session_id: "s-r", text: "", structured: ROUTE });
    this.requests.push(request);
    const own = signal ?? new AbortController().signal;
    const calls = this.plan
      .splice(0)
      .map(([tool, input]) => request.can_use_tool?.(tool, input, own) ?? Promise.resolve(null));
    this.reached.resolve();
    this.told.push(...(await Promise.all(calls)));
    if (this.hear) this.heard.push((await request.steers?.(own))?.text ?? "");
    return newBrainResult({ session_id: "s-dev", text: "done" });
  }
}

const BASH: Call = ["Bash", { command: "npm test" }];
const EDIT: Call = ["Edit", { file_path: "a.txt" }];
const READ: Call = ["Read", { file_path: "a.txt" }];
const MCP: Call = ["mcp__wiki__search", { q: "login" }];
const AGENT: Call = ["Agent", { description: "review it", subagent_type: "review" }];

/** A personal app over an `Asker`, the approval mode set to `mode`. */
function env(mode: Approval = "yolo") {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new Asker();
  const { app, project } = personalApp(dir, brain, { repo });
  if (mode !== "yolo") project.settings.setApproval(mode);
  /** The developer's next turn makes `plan`'s calls: returns once they are all made. */
  const turn = async (plan: Call[], hear = false) => {
    brain.plan = plan;
    brain.told = [];
    brain.hear = hear;
    brain.reached = Promise.withResolvers<void>();
    const handle = project.lobby.say("go", { chat: CHAT });
    await brain.reached.promise;
    return handle;
  };
  return { app, project, brain, turn };
}

/** The tool slips the project waits on: their key and `ToolData` (the slip of a tool call always carries it). */
const slips = (p: Project): { key: string; data: ToolData }[] =>
  lobbySlips(p)
    .filter((a) => a.kind === "tool")
    .map((a) => ({ key: a.key, data: a.data as ToolData }));

/** What the lobby's chat waits to run, as `tool detail`. */
const waiting = (p: Project): string[] => slips(p).map((s) => `${s.data.tool} ${s.data.detail}`);

const tools = (p: Project): { key: string; tool: string }[] =>
  slips(p).map((s) => ({ key: s.key, tool: s.data.tool }));

async function typed(p: Project, text: string, chat = CHAT): Promise<string> {
  const out: string[] = [];
  await p.commands.run(text, { ...WEB, chat, say: async (t) => void out.push(t) });
  return out.join("\n");
}

test("test_always_ask_puts_writes_and_commands_to_the_human_and_lets_reads_run", async () => {
  const { project, brain, turn } = env("always-ask");
  const done = await turn([READ, EDIT, BASH, AGENT]);
  assert.deepEqual(waiting(project), ["Edit a.txt", "Bash npm test", "Agent review it"]);
  for (const { key } of tools(project)) {
    assert.ok("note" in (await answer(project, CHAT, key, { approved: true })));
  }
  await done.promise;
  assert.deepEqual(brain.told, [null, null, null, null]);
  assert.equal(brain.requests[0]?.approval, "always-ask");
  assert.deepEqual(waiting(project), []);
});

test("test_write_asks_only_for_commands_and_subagents", async () => {
  const { project, brain, turn } = env("exec");
  const done = await turn([READ, EDIT, BASH, AGENT]);
  assert.deepEqual(waiting(project), ["Bash npm test", "Agent review it"]);
  for (const { key } of tools(project)) await answer(project, CHAT, key, { approved: true });
  await done.promise;
  assert.deepEqual(brain.told, [null, null, null, null]);
});

test("test_yolo_asks_nothing_and_the_request_says_so", async () => {
  const { project, brain, turn } = env();
  const done = await turn([READ, EDIT, BASH, AGENT]);
  await done.promise;
  assert.deepEqual(brain.told, [null, null, null, null]);
  assert.deepEqual(waiting(project), []);
  assert.equal(brain.requests[0]?.approval, "yolo");
  assert.equal(typeof brain.requests[0]?.can_use_tool, "function");
});

test("test_a_slip_names_the_tool_and_what_it_would_do_and_the_human_can_see_it_in_the_asks", async () => {
  const { project, turn } = env("exec");
  const done = await turn([BASH]);
  const [ask] = lobbySlips(project);
  assert.equal(ask?.kind, "tool");
  assert.match(ask?.key ?? "", /^tool:/);
  assert.equal(ask?.channel, CHAT);
  assert.deepEqual(ask?.data, { tool: "Bash", tier: "exec", detail: "npm test" });
  assert.equal(asking(project, CHAT).tool, ask?.key);
  assert.equal(kindOf(project, CHAT, ask?.key ?? ""), "tool");
  assert.match(await typed(project, "/approve"), /approved Bash/); // no id: the waiting call
  await done.promise;
});

test("test_approving_a_tool_for_the_chat_stops_the_asking_until_new", async () => {
  const { project, brain, turn } = env("exec");
  let done = await turn([BASH]);
  const [first] = tools(project);
  const note = await answer(project, CHAT, first?.key ?? "", { approved: true, scope: "chat" });
  assert.deepEqual(note, { note: "approved Bash for this chat" });
  await done.promise;

  done = await turn([BASH, AGENT]); // Bash runs, only the Agent call waits
  assert.deepEqual(
    tools(project).map((t) => t.tool),
    ["Agent"],
  );
  await answer(project, CHAT, tools(project)[0]?.key ?? "", { approved: true });
  await done.promise;
  assert.deepEqual(brain.told, [null, null]);

  await typed(project, "/new"); // the grant goes with the session
  done = await turn([BASH]);
  assert.deepEqual(waiting(project), ["Bash npm test"]);
  await answer(project, CHAT, tools(project)[0]?.key ?? "", { approved: false });
  await done.promise;
});

test("test_a_grant_of_one_chat_does_not_reach_another", async () => {
  const { project, brain } = env("exec");
  brain.plan = [BASH];
  brain.reached = Promise.withResolvers<void>();
  const done = project.lobby.say("go", { chat: CHAT });
  await brain.reached.promise;
  await answer(project, CHAT, tools(project)[0]?.key ?? "", { approved: true, scope: "chat" });
  await done.promise;
  brain.plan = [BASH];
  brain.reached = Promise.withResolvers<void>();
  const next = project.lobby.say("go", { chat: "web:2" });
  await brain.reached.promise;
  assert.deepEqual(
    lobbySlips(project).map((a) => a.channel),
    ["web:2"],
  );
  await answer(project, "web:2", tools(project)[0]?.key ?? "", { approved: false });
  await next.promise;
});

test("test_a_denied_call_tells_the_model_the_humans_message", async () => {
  const { project, brain, turn } = env("exec");
  const done = await turn([BASH, AGENT]);
  const [bash, agent] = tools(project);
  assert.deepEqual(
    await answer(project, CHAT, bash?.key ?? "", { approved: false, reason: "use npx instead" }),
    { note: "denied Bash" },
  );
  await typed(project, "/reject"); // no words: the model is told the denial and no more
  await done.promise;
  assert.deepEqual(brain.told, ["use npx instead", "the human denied it"]);
  assert.equal(agent?.tool, "Agent");
  assert.deepEqual(waiting(project), []);
  // a call that is answered is gone: the second answer finds nothing waiting
  assert.deepEqual(await answer(project, CHAT, bash?.key ?? "", { approved: true }), {
    error: `nothing waits at ${bash?.key} in ${CHAT}`,
    status: 409,
  });
});

test("test_reject_with_words_denies_the_waiting_call_with_them", async () => {
  const { project, brain, turn } = env("exec");
  const done = await turn([BASH]);
  assert.match(await typed(project, "/reject not in this repo"), /denied Bash/);
  await done.promise;
  assert.deepEqual(brain.told, ["not in this repo"]);
});

test("test_a_message_typed_while_calls_wait_denies_them_and_steers_the_developer", async () => {
  const { app, project, brain, turn } = env("exec");
  const server = await startServer(app);
  try {
    const done = await turn([BASH, AGENT], true);
    assert.equal(waiting(project).length, 2);
    const sent = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "use npx, not npm", chat: CHAT }),
    });
    assert.equal(sent.status, 200);
    await done.promise;
    const why = "the human sent a message instead: use npx, not npm";
    assert.deepEqual(brain.told, [why, why]); // both calls, not only the first
    assert.deepEqual(brain.heard, ["use npx, not npm"]); // and the message steers the turn
    assert.deepEqual(waiting(project), []);
  } finally {
    await server.close();
  }
});

test("test_stop_denies_the_calls_that_wait", async () => {
  const { project, brain, turn } = env("always-ask");
  const done = await turn([EDIT, BASH]);
  assert.equal(waiting(project).length, 2);
  assert.equal(project.lobby.stop(CHAT), true);
  await done.promise.catch(() => undefined); // the turn was stopped
  assert.deepEqual(brain.told, ["the human stopped the run", "the human stopped the run"]);
  assert.deepEqual(waiting(project), []);
});

test("test_settings_approval_sets_the_mode_and_the_models_tab_carries_it", async () => {
  const { project } = env();
  assert.equal(settingsStatus(project.settings).approval, "yolo");
  assert.match(await typed(project, "/settings approval exec"), /^approval: exec: /);
  assert.equal(project.settings.approval(), "exec");
  assert.equal(settingsStatus(project.settings).approval, "exec");
  assert.match(project.settings.describe(), /approval: exec: .*\nflows: /);
  assert.match(
    await typed(project, "/settings approval maybe"),
    /^usage: \/settings approval yolo/,
  );
  assert.equal(project.settings.approval(), "exec"); // the refusal set nothing
  await typed(project, "/settings approval always-ask");
  assert.equal(project.settings.approval(), "always-ask");
  assert.match(await typed(project, "/settings approval yolo"), /^approval: yolo: /);
  assert.equal(project.settings.approval(), "yolo");
  assert.doesNotMatch(project.settings.describe(), /approval/);
});

test("test_an_exec_chat_asks_before_an_owners_mcp_tool_runs_and_a_grant_is_per_tool", async () => {
  const { project, brain, turn } = env("exec");
  let done = await turn([READ, MCP]);
  assert.deepEqual(waiting(project), ["mcp__wiki__search q: login"]);
  const [ask] = lobbySlips(project);
  assert.equal(ask?.data && (ask.data as ToolData).tier, "exec");
  const key = tools(project)[0]?.key ?? "";
  assert.deepEqual(await answer(project, CHAT, key, { approved: true, scope: "chat" }), {
    note: "approved mcp__wiki__search for this chat",
  });
  await done.promise;
  assert.deepEqual(brain.told, [null, null]);

  done = await turn([MCP, ["mcp__wiki__fetch", {}]]); // the grant is for that tool only
  assert.deepEqual(
    tools(project).map((t) => t.tool),
    ["mcp__wiki__fetch"],
  );
  await answer(project, CHAT, tools(project)[0]?.key ?? "", { approved: false });
  await done.promise;
});

test("test_the_harnesss_own_tools_are_not_asked_about_in_exec", async () => {
  const { brain, turn } = env("exec");
  await (await turn([["mcp__luxebots__recall", {}]])).promise;
  assert.deepEqual(brain.told, [null]);
});

test("test_yolo_lets_an_owners_mcp_tool_run_unasked", async () => {
  const { project, brain, turn } = env();
  await (await turn([MCP])).promise;
  assert.deepEqual(brain.told, [null]);
  assert.deepEqual(waiting(project), []);
});
