import assert from "node:assert/strict";
import { test } from "node:test";
import { DeveloperAgent } from "../src/agents.ts";
import type { ClaudeAuth } from "../src/auth.ts";
import { FakeBrain } from "../src/brain.ts";
import type { Context } from "../src/context.ts";
import {
  type BrainResult,
  newBrainResult,
  newHarnessTool,
  newTask,
  Toolkit,
} from "../src/domain.ts";
import { Lobby } from "../src/lobby.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { State } from "../src/orchestrator/state.ts";
import { EventStore, Links } from "../src/orchestrator/store.ts";
import type { Roster } from "../src/roster.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import type { Settings } from "../src/settings.ts";
import { Commands } from "../src/ui/commands.ts";
import { ASK, NO_TOOLS } from "../src/ui/editor_tools.ts";
import { lobbyDeps } from "./helpers.ts";

const SPEC = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN_TASK = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  depends_on: [],
  files: ["api.py"],
};
const CHANGE = { status: "changed", summary: "done", branch: "feat" };
const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

const result = (structured: unknown, init: Partial<BrainResult> = {}): BrainResult =>
  newBrainResult({ session_id: "s", text: "", structured, ...init });

/** `brain._results.extend(...)` */
const push = (brain: FakeBrain, ...rs: BrainResult[]): void => {
  (brain as unknown as { results: BrainResult[] }).results.push(...rs);
};

test("test_a_gate_is_never_decided_on_a_guess", async () => {
  // Two gates wait in one chat: an "ok" that names neither asks which instead of
  // approving one (even when the router picks an id); naming the feature, or the
  // /approve command, decides exactly that one.
  const start = { ...ROUTE, flow: "start" };
  const plan = { tasks: [PLAN_TASK] };
  const brain = new FakeBrain(
    result(start, { session_id: "s-r1" }),
    result(SPEC, { session_id: "s-ba1", cost_usd: 0.1 }),
    result(start, { session_id: "s-r2" }),
    result(SPEC, { session_id: "s-ba2", cost_usd: 0.1 }),
  );
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const links = new Links();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, { links });
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());
  const said: string[] = [];
  const say = async (_chat: string, text: string): Promise<void> => {
    said.push(text);
  };

  for (const request of ["build a login API", "build a CV page"]) {
    await lobby.say(request, { chat: "web:1" }).promise;
    await orch.waitIdle();
  }
  const [b, a] = links.features("web:1"); // latest first
  const ok = { ...ROUTE, flow: "decide", approved: true };
  push(brain, result({ ...ok, feature_id: b }, { session_id: "s-r3" }));
  await lobby.say("ok", { chat: "web:1" }).promise;
  await orch.waitIdle();
  assert.deepEqual(new Set([a, b].map((f) => orch.feature(f).state)), new Set([State.SPEC_REVIEW]));
  assert.ok((human.notices.at(-1) as [string, string])[1].startsWith("Which gate?"));
  push(
    brain,
    result({ ...ok, feature_id: a }, { session_id: "s-r4" }),
    result(plan, { session_id: "s-plan", cost_usd: 0.1 }),
    result(plan, { session_id: "s-plan2", cost_usd: 0.1 }),
  );
  await lobby.say(`ok ${a}`, { chat: "web:1" }).promise;
  await orch.waitIdle();
  assert.equal(orch.feature(a).state, State.PLAN_REVIEW);
  assert.equal(orch.feature(b).state, State.SPEC_REVIEW);
  const none = null as never;
  const commands = new Commands(
    none as ClaudeAuth,
    none as Settings,
    none as Roster,
    null,
    none as Context,
    orch,
    say,
    () => {},
  );
  await commands.run(`/approve ${b}`, "web:1");
  await orch.waitIdle();
  await commands.run(`/reject ${b}`, "web:9"); // it now waits at the plan gate

  assert.equal(orch.feature(b).state, State.PLANNING); // plan sent back, by the command
  assert.equal(said[0], `feature ${b} spec approved`);
  assert.ok(said[1].includes("plan rejected"));
});

test("test_on_a_company_server_a_feature_keeps_its_editor_whoever_answers_its_gates", async () => {
  // Company server (`Orchestrator.pinned`): there are no built-ins to fall back on, so a
  // gate answered on the web (the card, or words typed in the web UI, which lends no tools)
  // leaves the feature's agents on the tools of the editor chat that started it. The web
  // still cannot start a feature.
  const nop = async (): Promise<string> => "";
  const kit = new Toolkit(
    [newHarnessTool({ name: "read_file", description: "", schema: {}, handler: nop })],
    { Read: ["read_file"], Glob: [], Grep: [], Edit: [], Write: [] },
  );
  const brain = new FakeBrain(
    result({ ...ROUTE, flow: "start" }, { session_id: "s-r" }),
    result(SPEC, { session_id: "s-ba", cost_usd: 0.1 }),
    result({ tasks: [PLAN_TASK] }, { session_id: "s-plan", cost_usd: 0.1 }),
  );
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    {},
    { pinned: true, editorKit: (chat) => (chat === "vscode:1" ? kit : NO_TOOLS) },
  );
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());

  await lobby.say("build a login API", { chat: "vscode:1", kit }).promise;
  await orch.waitIdle();
  const [fid] = orch.featureIds();
  assert.equal(await orch.decide(fid, true), "spec approved"); // on the web card
  await orch.waitIdle();
  push(
    brain,
    result({ ...ROUTE, flow: "decide", feature_id: fid, approved: true }, { session_id: "s-r2" }),
    result(CHANGE, { session_id: "s-se", cost_usd: 0.1 }),
    result({ ...ROUTE, flow: "start" }, { session_id: "s-r3" }),
  );
  await lobby.say("ok", { chat: "vscode:1", kit: NO_TOOLS }).promise; // typed in the web UI
  await orch.waitIdle();
  await lobby.say("build a CV page", { chat: "web:1", kit: NO_TOOLS }).promise;
  await orch.waitIdle();

  const [, , plan, , se] = brain.requests;
  assert.deepEqual(
    plan.functions.map((f) => f.name),
    ["read_file"],
  );
  assert.deepEqual(
    se.functions.map((f) => f.name),
    ["read_file"],
  );
  assert.equal(brain.requests.length, 6);
  assert.equal(orch.featureIds().length, 1);
  assert.ok((human.notices.at(-1) as [string, string])[1].includes("Agent mode"));
});

test("test_ask_mode_answers_but_never_starts_a_feature", async () => {
  const brain = new FakeBrain(result({ ...ROUTE, flow: "start" }, { session_id: "s-r" }));
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {});
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());

  await lobby.say("build a login API", { chat: "vscode:2", kit: ASK }).promise;
  await orch.waitIdle();

  assert.deepEqual(orch.featureIds(), []);
  assert.ok((human.notices.at(-1) as [string, string])[1].includes("Agent mode"));
  const crew = new FakeBrain(newBrainResult({ session_id: "s", text: "ok" }));
  const dev = new DeveloperAgent(crew, sessions, { kit: ASK });
  assert.deepEqual(dev.tools, ["Read", "Glob", "Grep", "Agent"]); // no edits, no shell
  await dev.run(newTask({ feature_id: "web:9", instruction: "go", cwd: "." }));
  assert.ok(crew.requests[0].subagents.every((s) => s.tools.join() === "Read,Glob,Grep")); // nor for the crew
});
