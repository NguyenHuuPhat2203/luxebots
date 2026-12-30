import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { IT_DEPARTMENT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import {
  type Approval,
  type BrainRequest,
  type BrainResult,
  newBrainResult,
} from "../src/core/domain.ts";
import type { ToolData } from "../src/core/wire.ts";
import { settingsStatus } from "../src/server/commands/setup.ts";
import type { Project } from "../src/server/project.ts";
import { answer, asking, kindOf, lobbySlips } from "../src/server/slips.ts";
import type { TaskHandle } from "../src/std/aio.ts";
import {
  type PersonalApp,
  personalApp,
  startServer,
  temporaryFolder,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT } from "./support/writer.ts";

const ROUTE: Record<string, string | boolean> = {
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

type Call = [tool: string, input: Record<string, unknown>];

class Asker extends FakeBrain {
  plan: Call[] = [];
  told: (string | null)[] = [];
  hear: boolean = false;
  heard: string[] = [];
  requests: BrainRequest[] = [];
  reached: PromiseWithResolvers<void> = Promise.withResolvers<void>();

  override async run(
    request: BrainRequest,
    _trace?: unknown,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode)
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    this.requests.push(request);
    const own = signal ?? new AbortController().signal;
    const calls = this.plan
      .splice(0)
      .map(
        ([tool, input]) => request.access.canUseTool?.(tool, input, own) ?? Promise.resolve(null),
      );
    this.reached.resolve();
    this.told.push(...(await Promise.all(calls)));
    if (this.hear) this.heard.push((await request.live.steers?.(own))?.text ?? "");
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

const BASH: Call = ["Bash", { command: "npm test" }];
const EDIT: Call = ["Edit", { file_path: "a.txt" }];
const READ: Call = ["Read", { file_path: "a.txt" }];
const MCP: Call = ["mcp__wiki__search", { q: "login" }];
const AGENT: Call = ["Agent", { description: "review it", subagent_type: "review" }];

interface ApprovalRig extends Pick<PersonalApp, "app" | "project"> {
  brain: Asker;
  turn: (plan: Call[], options?: { hear: boolean }) => Promise<TaskHandle<void>>;
}

function env(mode: Approval = "yolo"): ApprovalRig {
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new Asker();
  const { app, project } = personalApp(dir, brain, { repo });
  if (mode !== "yolo") project.settings.setApproval(mode);
  const turn = async (
    plan: Call[],
    options: { hear: boolean } = { hear: false },
  ): Promise<TaskHandle<void>> => {
    brain.plan = plan;
    brain.told = [];
    brain.hear = options.hear;
    brain.reached = Promise.withResolvers<void>();
    const handle = project.lobby.say("go", { chat: CHAT });
    await brain.reached.promise;
    return handle;
  };
  return { app, project, brain, turn };
}

const slips = (p: Project): { key: string; data: ToolData }[] =>
  lobbySlips(p)
    .filter((a) => a.kind === "tool")
    .map((a) => ({ key: a.key, data: a.data as ToolData }));

const waiting = (p: Project): string[] => slips(p).map((s) => `${s.data.tool} ${s.data.detail}`);

const tools = (p: Project): { key: string; tool: string }[] =>
  slips(p).map((s) => ({ key: s.key, tool: s.data.tool }));

async function typed(project: Project, text: string, chat = CHAT): Promise<string> {
  const lines: string[] = [];
  await project.commands.run(text, {
    ...WEB_OWNER_CALL,
    chat,
    say: async (said: string): Promise<void> => void lines.push(said),
  });
  return lines.join("\n");
}

async function alwaysAskPutsWritesAndCommandsToTheHumanAndLetsReadsRun(): Promise<void> {
  freshHome();
  const { project, brain, turn } = env("always-ask");
  const done = await turn([READ, EDIT, BASH, AGENT]);
  assert.deepEqual(waiting(project), ["Edit a.txt", "Bash npm test", "Agent review it"]);
  for (const { key } of tools(project)) {
    assert.ok("note" in (await answer(project, CHAT, key, { approved: true })));
  }
  await done.promise;
  assert.deepEqual(brain.told, [null, null, null, null]);
  assert.equal(brain.requests[0]?.access.approval, "always-ask");
  assert.deepEqual(waiting(project), []);
}

async function writeAsksOnlyForCommandsAndSubagents(): Promise<void> {
  freshHome();
  const { project, brain, turn } = env("exec");
  const done = await turn([READ, EDIT, BASH, AGENT]);
  assert.deepEqual(waiting(project), ["Bash npm test", "Agent review it"]);
  for (const { key } of tools(project)) await answer(project, CHAT, key, { approved: true });
  await done.promise;
  assert.deepEqual(brain.told, [null, null, null, null]);
}

async function yoloAsksNothingAndTheRequestSaysSo(): Promise<void> {
  freshHome();
  const { project, brain, turn } = env();
  const done = await turn([READ, EDIT, BASH, AGENT]);
  await done.promise;
  assert.deepEqual(brain.told, [null, null, null, null]);
  assert.deepEqual(waiting(project), []);
  assert.equal(brain.requests[0]?.access.approval, "yolo");
  assert.equal(typeof brain.requests[0]?.access.canUseTool, "function");
}

async function settingsApprovalSetsTheModeAndTheModelsTabCarriesIt(): Promise<void> {
  freshHome();
  const { project } = env();
  assert.equal(settingsStatus(project.settings, 0).approval, "yolo");
  assert.match(await typed(project, "/settings approval exec"), /^approval: exec: /);
  assert.equal(project.settings.approval(), "exec");
  assert.equal(settingsStatus(project.settings, 0).approval, "exec");
  assert.match(project.settings.describe(), /approval: exec: .*\nflows: /);
  assert.match(
    await typed(project, "/settings approval maybe"),
    /^usage: \/settings approval yolo/,
  );
  assert.equal(project.settings.approval(), "exec", "the refusal set nothing");
  await typed(project, "/settings approval always-ask");
  assert.equal(project.settings.approval(), "always-ask");
  assert.match(await typed(project, "/settings approval yolo"), /^approval: yolo: /);
  assert.equal(project.settings.approval(), "yolo");
}

test("test_each_approval_mode_asks_the_right_calls_and_the_request_and_settings_carry_it", async () => {
  await alwaysAskPutsWritesAndCommandsToTheHumanAndLetsReadsRun();
  await writeAsksOnlyForCommandsAndSubagents();
  await yoloAsksNothingAndTheRequestSaysSo();
  await settingsApprovalSetsTheModeAndTheModelsTabCarriesIt();
});

async function aSlipNamesTheToolAndWhatItWouldDoAndTheHumanCanSeeItInTheAsks(): Promise<void> {
  freshHome();
  const { project, turn } = env("exec");
  const done = await turn([BASH]);
  const [ask] = lobbySlips(project);
  assert.equal(ask?.kind, "tool");
  assert.match(ask?.key ?? "", /^tool:/);
  assert.equal(ask?.channel, CHAT);
  assert.deepEqual(ask?.data, { tool: "Bash", tier: "exec", detail: "npm test" });
  assert.equal(asking(project, CHAT).tool, ask?.key);
  assert.equal(kindOf(project, CHAT, ask?.key ?? ""), "tool");
  assert.match(await typed(project, "/approve"), /approved Bash/, "no id: the waiting call");
  await done.promise;
}

async function approvingAToolForTheChatStopsTheAskingUntilNew(): Promise<void> {
  freshHome();
  const { project, brain, turn } = env("exec");
  let done = await turn([BASH]);
  const [first] = tools(project);
  const note = await answer(project, CHAT, first?.key ?? "", { approved: true, scope: "chat" });
  assert.deepEqual(note, { note: "approved Bash for this chat" });
  await done.promise;

  done = await turn([BASH, AGENT]);
  assert.deepEqual(
    tools(project).map((t) => t.tool),
    ["Agent"],
  );
  await answer(project, CHAT, tools(project)[0]?.key ?? "", { approved: true });
  await done.promise;
  assert.deepEqual(brain.told, [null, null]);

  await typed(project, "/new");
  done = await turn([BASH]);
  assert.deepEqual(waiting(project), ["Bash npm test"]);
  await answer(project, CHAT, tools(project)[0]?.key ?? "", { approved: false });
  await done.promise;
}

async function aGrantOfOneChatDoesNotReachAnother(): Promise<void> {
  freshHome();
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
}

async function aDeniedCallTellsTheModelTheHumansMessage(): Promise<void> {
  freshHome();
  const { project, brain, turn } = env("exec");
  const done = await turn([BASH, AGENT]);
  const [bash, agent] = tools(project);
  assert.deepEqual(
    await answer(project, CHAT, bash?.key ?? "", { approved: false, reason: "use npx instead" }),
    { note: "denied Bash" },
  );
  await typed(project, "/reject");
  await done.promise;
  assert.deepEqual(brain.told, ["use npx instead", "the human denied it"]);
  assert.equal(agent?.tool, "Agent");
  assert.deepEqual(waiting(project), []);
  assert.deepEqual(await answer(project, CHAT, bash?.key ?? "", { approved: true }), {
    error: `nothing waits at ${bash?.key} in ${CHAT}`,
    status: 409,
  });
}

async function rejectWithWordsDeniesTheWaitingCallWithThem(): Promise<void> {
  freshHome();
  const { project, brain, turn } = env("exec");
  const done = await turn([BASH]);
  assert.match(await typed(project, "/reject not in this repo"), /denied Bash/);
  await done.promise;
  assert.deepEqual(brain.told, ["not in this repo"]);
}

test("test_a_slip_names_the_call_and_a_grant_or_denial_reaches_the_model_per_chat", async () => {
  await aSlipNamesTheToolAndWhatItWouldDoAndTheHumanCanSeeItInTheAsks();
  await approvingAToolForTheChatStopsTheAskingUntilNew();
  await aGrantOfOneChatDoesNotReachAnother();
  await aDeniedCallTellsTheModelTheHumansMessage();
  await rejectWithWordsDeniesTheWaitingCallWithThem();
});

async function aMessageTypedWhileCallsWaitDeniesThemAndSteersTheDeveloper(): Promise<void> {
  freshHome();
  const { app, project, brain, turn } = env("exec");
  const server = await startServer(app);
  try {
    const done = await turn([BASH, AGENT], { hear: true });
    assert.equal(waiting(project).length, 2);
    const sent = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "use npx, not npm", chat: CHAT }),
    });
    assert.equal(sent.status, 200);
    await done.promise;
    const why = "the human sent a message instead: use npx, not npm";
    assert.deepEqual(brain.told, [why, why], "both calls, not only the first");
    assert.deepEqual(brain.heard, ["use npx, not npm"], "and the message steers the turn");
    assert.deepEqual(waiting(project), []);
  } finally {
    await server.close();
  }
}

async function stopDeniesTheCallsThatWait(): Promise<void> {
  freshHome();
  const { project, brain, turn } = env("always-ask");
  const done = await turn([EDIT, BASH]);
  assert.equal(waiting(project).length, 2);
  assert.equal(project.lobby.stop(CHAT), true);
  await done.promise.catch(() => undefined);
  assert.deepEqual(brain.told, ["the human stopped the run", "the human stopped the run"]);
  assert.deepEqual(waiting(project), []);
}

test("test_a_message_typed_or_a_stop_while_calls_wait_denies_them", async () => {
  await aMessageTypedWhileCallsWaitDeniesThemAndSteersTheDeveloper();
  await stopDeniesTheCallsThatWait();
});

async function anExecChatAsksBeforeAnOwnersMcpToolRunsAndAGrantIsPerTool(): Promise<void> {
  freshHome();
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

  done = await turn([MCP, ["mcp__wiki__fetch", {}]]);
  assert.deepEqual(
    tools(project).map((t) => t.tool),
    ["mcp__wiki__fetch"],
  );
  await answer(project, CHAT, tools(project)[0]?.key ?? "", { approved: false });
  await done.promise;
}

async function theHarnesssOwnToolsAreNotAskedAboutInExec(): Promise<void> {
  freshHome();
  const { brain, turn } = env("exec");
  await (await turn([["mcp__luxebots__recall", {}]])).promise;
  assert.deepEqual(brain.told, [null]);
}

async function yoloLetsAnOwnersMcpToolRunUnasked(): Promise<void> {
  freshHome();
  const { project, brain, turn } = env();
  await (await turn([MCP])).promise;
  assert.deepEqual(brain.told, [null]);
  assert.deepEqual(waiting(project), []);
}

test("test_an_owners_mcp_tool_is_asked_in_exec_per_tool_and_the_harness_tools_never", async () => {
  await anExecChatAsksBeforeAnOwnersMcpToolRunsAndAGrantIsPerTool();
  await theHarnesssOwnToolsAreNotAskedAboutInExec();
  await yoloLetsAnOwnersMcpToolRunUnasked();
});
