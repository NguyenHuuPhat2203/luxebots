/** Tool approval in pieces: the tiers, `Approvals`, what `ClaudeBrain` hands the SDK, `Settings`. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { CanUseTool, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { AgentError, DeveloperAgent } from "../src/agents.ts";
import { sleep } from "../src/aio.ts";
import { Approvals } from "../src/approvals.ts";
import { FakeBrain } from "../src/brain.ts";
import { ClaudeBrain, MCP_PREFIX, type QueryFn } from "../src/claude.ts";
import {
  APPROVALS,
  type Approval,
  type BrainRequest,
  needsApproval,
  newBrainRequest,
  newBrainResult,
  newTask,
  type Trace,
  tierOf,
} from "../src/domain.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { Settings } from "../src/settings.ts";
import type { ToolData } from "../src/wire.ts";
import { tmpDir } from "./helpers.ts";

const TOOLS = ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "Agent"];

test("test_each_mode_asks_for_the_right_tiers", () => {
  const asked = (mode: Approval) => TOOLS.filter((t) => needsApproval(mode, t));
  assert.deepEqual(asked("yolo"), []);
  assert.deepEqual(asked("write"), ["Bash", "Agent"]);
  assert.deepEqual(asked("always-ask"), ["Edit", "Write", "Bash", "Agent"]);
  assert.deepEqual(
    ["Bash", "PowerShell", "KillShell", "KillBash", "Agent", "Task"].map(tierOf),
    Array(6).fill("exec"),
  );
  assert.deepEqual(
    ["Edit", "Write", "MultiEdit", "NotebookEdit"].map(tierOf),
    Array(4).fill("write"),
  );
  // the rest only reads: the harness's own tools, a tool nobody listed
  assert.deepEqual(
    ["Read", "WebFetch", `${MCP_PREFIX}recall`, "Skill"].map((t) => needsApproval("always-ask", t)),
    [false, false, false, false],
  );
  assert.deepEqual([...APPROVALS], ["yolo", "write", "always-ask"]);
});

/** Slips and settles an `Approvals` made, in order. */
function host() {
  const log: string[] = [];
  const slips: { key: string; text: string; data: ToolData }[] = [];
  return {
    log,
    slips,
    slip(chat: string, _kind: "tool", key: string, text: string, data: ToolData) {
      slips.push({ key, text, data });
      log.push(`slip ${chat}`);
    },
    settle(chat: string, _key: string, approved: boolean | null) {
      log.push(`settle ${chat} ${approved}`);
    },
  };
}

const never = new AbortController().signal;

test("test_a_call_the_mode_allows_never_reaches_the_human", async () => {
  const h = host();
  const gate = new Approvals(h).gate("c", "write");
  assert.equal(await gate("Edit", { file_path: "a" }, never), null);
  assert.equal(await gate("Skill", {}, never), null);
  assert.deepEqual(h.log, []);
});

test("test_a_waiting_call_is_a_tool_slip_with_what_it_would_do", async () => {
  const h = host();
  const a = new Approvals(h);
  const call = a.gate("c", "always-ask")("Write", { file_path: "src/x.ts", content: "..." }, never);
  assert.match(h.slips[0]?.key ?? "", /^tool:[0-9a-f]{8}$/);
  assert.equal(h.slips[0]?.text, "Allow Write?\nsrc/x.ts");
  assert.deepEqual(h.slips[0]?.data, { tool: "Write", tier: "write", detail: "src/x.ts" });
  assert.equal(a.asking("c"), h.slips[0]?.key);
  assert.equal(a.asking("other"), null);
  assert.equal(a.asks()[0]?.kind, "tool");
  assert.equal(a.answer("other", h.slips[0]?.key ?? "", { approved: true }), null); // not that chat's
  assert.equal(a.answer("c", h.slips[0]?.key ?? "", { approved: true }), "approved Write");
  assert.equal(await call, null);
  assert.deepEqual(h.log, ["slip c", "settle c true"]);
  assert.equal(a.answer("c", h.slips[0]?.key ?? "", { approved: true }), null); // answered once
});

test("test_a_long_detail_is_cut_and_a_tool_without_a_command_is_described", async () => {
  const h = host();
  const gate = new Approvals(h).gate("c", "write");
  void gate("Bash", { command: "x".repeat(5000) }, never);
  void gate("Agent", { prompt: "look at it", subagent_type: "review" }, never);
  assert.equal(h.slips[0]?.data.detail.length, 2001);
  assert.ok(h.slips[0]?.data.detail.endsWith("…"));
  assert.equal(h.slips[1]?.data.detail, "prompt: look at it\nsubagent_type: review");
});

test("test_approving_for_the_chat_runs_every_call_of_the_tool_that_waits_and_remembers_it", async () => {
  const h = host();
  const a = new Approvals(h);
  const gate = a.gate("c", "write");
  const calls = [gate("Bash", { command: "a" }, never), gate("Bash", { command: "b" }, never)];
  const other = gate("Agent", { description: "x" }, never);
  assert.equal(
    a.answer("c", h.slips[0]?.key ?? "", { approved: true, scope: "chat" }),
    "approved Bash for this chat",
  );
  assert.deepEqual(await Promise.all(calls), [null, null]); // the other Bash did not wait for its turn
  assert.equal(await gate("Bash", { command: "c" }, never), null); // and the next one never asks
  assert.equal(h.slips.length, 3);
  assert.equal(a.asks().length, 1); // the Agent call still waits
  a.forget("c");
  void gate("Bash", { command: "d" }, never);
  assert.equal(h.slips.length, 4); // forgotten: asks again
  a.denyAll("c", "stop");
  assert.equal(await other, "stop");
});

test("test_a_denial_is_the_reason_or_a_default_and_deny_all_takes_the_chats_calls_only", async () => {
  const h = host();
  const a = new Approvals(h);
  const one = a.gate("c", "write")("Bash", { command: "a" }, never);
  const two = a.gate("c", "write")("Bash", { command: "b" }, never);
  const three = a.gate("c", "write")("Bash", { command: "c" }, never);
  const mine = a.gate("d", "write")("Bash", { command: "z" }, never);
  const keys = h.slips.map((s) => s.key);
  assert.equal(a.answer("c", keys[0] ?? "", { approved: false, reason: "  no  " }), "denied Bash");
  assert.equal(await one, "no");
  assert.equal(a.answer("c", keys[1] ?? "", { approved: false }), "denied Bash");
  assert.equal(await two, "the human denied it");
  assert.equal(a.denyAll("c", "the human stopped the run"), 1);
  assert.equal(await three, "the human stopped the run");
  assert.equal(a.asks().length, 1); // chat d's call still waits
  a.denyAll("d", "x");
  assert.equal(await mine, "x");
});

test("test_a_run_stopped_while_a_call_waits_withdraws_its_slip", async () => {
  const h = host();
  const a = new Approvals(h);
  const stop = new AbortController();
  const call = a.gate("c", "write")("Bash", { command: "a" }, stop.signal);
  stop.abort();
  assert.equal(await call, "the run was stopped");
  assert.equal(a.asks().length, 0);
  assert.deepEqual(h.log, ["slip c", "settle c null"]); // gone unanswered
  const late = new AbortController();
  late.abort();
  assert.equal(
    await a.gate("c", "write")("Bash", { command: "b" }, late.signal),
    "the run was stopped",
  );
});

test("test_a_denial_that_says_the_run_was_stopped_is_still_a_denial_not_a_withdrawn_slip", async () => {
  const h = host();
  const a = new Approvals(h);
  const call = a.gate("c", "write")("Bash", { command: "a" }, never);
  a.answer("c", h.slips[0]?.key ?? "", { approved: false, reason: "the run was stopped" });
  assert.equal(await call, "the run was stopped");
  assert.deepEqual(h.log, ["slip c", "settle c false"]); // answered, so not `null` (withdrawn)
});

test("test_a_run_waiting_on_a_human_is_not_idle_but_the_total_limit_still_stops_it", async () => {
  const tmp = tmpDir();

  /** Makes one call that waits for a human, then answers. */
  class Asking extends FakeBrain {
    told: string | null | undefined;
    constructor() {
      super(newBrainResult({ session_id: "s", text: "done" }));
    }
    override async run(request: BrainRequest, _trace?: Trace, signal?: AbortSignal) {
      this.told = await request.can_use_tool?.("Bash", { command: "ls" }, signal ?? never);
      await sleep(100, signal); // the run goes on after the answer
      return super.run(request);
    }
  }

  const developer = (brain: Asking, a: Approvals, idleS: number, runS: number) =>
    new DeveloperAgent(brain, new InMemorySessionStore(), {
      skillsIn: tmp,
      idleS,
      runS,
      approval: "write",
      canUseTool: a.gate("c", "write"),
    });
  const task = newTask({ feature_id: "c", instruction: "go", cwd: tmp });

  // waits 1 s for the human against an idle limit of 0.3 s
  const h = host();
  const a = new Approvals(h);
  const brain = new Asking();
  const run = developer(brain, a, 0.3, 30).run(task);
  await sleep(1000);
  assert.equal(a.asks().length, 1); // still waiting, and the run is still alive
  a.answer("c", h.slips[0]?.key ?? "", { approved: true });
  assert.equal((await run).output, "done");
  assert.equal(brain.told, null);

  // never answered: only the total limit can stop it
  const b = new Approvals(host());
  await assert.rejects(
    developer(new Asking(), b, 0.3, 0.6).run(task),
    (e) => e instanceof AgentError && /still running after 0\.6 s: stopped/.test(e.message),
  );
  b.denyAll("c", "end");
});

/** The options `ClaudeBrain` hands the SDK for `request`. */
async function optionsOf(request: Partial<BrainRequest>, sandbox = false): Promise<Options> {
  const seen: Options[] = [];
  const query: QueryFn = ({ options }) => {
    seen.push(options);
    return (async function* (): AsyncGenerator<SDKMessage> {})();
  };
  const full = newBrainRequest({
    system_prompt: "",
    instruction: "x",
    cwd: tmpDir(),
    tools: TOOLS,
    ...request,
  });
  await new ClaudeBrain({ query, sandbox }).run(full).catch(() => undefined); // no result: a BrainError
  return seen[0] as Options;
}

const ask = async () => null;

test("test_the_sdk_options_follow_the_approval_mode", async () => {
  const yolo = await optionsOf({ can_use_tool: ask });
  assert.deepEqual(yolo.allowedTools, TOOLS); // nothing changes
  assert.equal(yolo.permissionMode, "acceptEdits");
  assert.equal(yolo.canUseTool, undefined);

  const write = await optionsOf({ approval: "write", can_use_tool: ask });
  assert.deepEqual(write.allowedTools, ["Read", "Glob", "Grep", "Edit", "Write"]);
  assert.equal(write.permissionMode, "acceptEdits");
  assert.equal(typeof write.canUseTool, "function");

  const always = await optionsOf({ approval: "always-ask", can_use_tool: ask });
  assert.deepEqual(always.allowedTools, ["Read", "Glob", "Grep"]);
  assert.equal(always.permissionMode, "default"); // so an edit asks too
  assert.deepEqual(always.tools, TOOLS); // still all there to call

  const none = await optionsOf({ approval: "always-ask" }); // a mode with nobody to ask
  assert.deepEqual(none.allowedTools, TOOLS);
  assert.equal(none.canUseTool, undefined);
});

test("test_an_asked_command_is_not_allowed_ahead_of_the_human_by_the_sandbox", async () => {
  const sandbox = async (request: Partial<BrainRequest>) =>
    (await optionsOf(request, true)).sandbox?.autoAllowBashIfSandboxed;
  assert.equal(await sandbox({}), true);
  assert.equal(await sandbox({ approval: "write", can_use_tool: ask }), false);
});

test("test_can_use_tool_asks_the_handler_and_lets_subagents_and_the_harness_through", async () => {
  const asked: [string, Record<string, unknown>, AbortSignal][] = [];
  let verdict: string | null = null;
  const options = await optionsOf({
    approval: "write",
    can_use_tool: async (tool, input, signal) => {
      asked.push([tool, input, signal]);
      return verdict;
    },
  });
  const can = options.canUseTool as CanUseTool;
  const extra = (agentID?: string) => ({
    signal: never,
    toolUseID: "t1",
    requestId: "r1",
    ...(agentID === undefined ? {} : { agentID }),
  });

  assert.deepEqual(await can("Bash", { command: "ls" }, extra()), {
    behavior: "allow",
    updatedInput: { command: "ls" },
  });
  assert.deepEqual(asked, [["Bash", { command: "ls" }, never]]);

  verdict = "the human sent a message instead: no";
  assert.deepEqual(await can("Bash", { command: "rm x" }, extra()), {
    behavior: "deny",
    message: "the human sent a message instead: no",
  });

  asked.length = 0;
  const sub = await can("Bash", { command: "ls" }, extra("sub-1")); // a subagent: its spawn was asked
  assert.equal(sub?.behavior, "allow");
  assert.equal((await can(`${MCP_PREFIX}recall`, {}, extra()))?.behavior, "allow");
  assert.deepEqual(asked, []);
});

test("test_approval_is_saved_and_yolo_is_the_default", () => {
  const file = path.join(tmpDir(), "settings.json");
  const s = new Settings(file);
  assert.equal(s.approval(), "yolo");
  s.setApproval("always-ask");
  assert.equal(new Settings(file).approval(), "always-ask");
  assert.match(
    s.describe(),
    /^no overrides: .*\napproval: always-ask: .*\nflows: feature flow off$/,
  );
  s.setApproval("yolo");
  assert.equal(s.approval(), "yolo");
  assert.doesNotMatch(s.describe(), /approval/);
  writeFileSync(file, '{"approval": {"mode": "sometimes"}}');
  assert.equal(s.approval(), "yolo"); // a hand-edited unknown mode is the default
  s.set("coder", "sonnet");
  s.setApproval("write");
  assert.match(s.describe(), /^coder: .*\napproval: write: .*\nflows: feature flow off$/); // not read as a role
});
