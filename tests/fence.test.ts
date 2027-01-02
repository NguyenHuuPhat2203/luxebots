import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type {
  CanUseTool,
  HookInput,
  HookJSONOutput,
  Options,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { ClaudeBrain, type QueryFunction } from "../src/brains/claude.ts";
import {
  type BrainRequestFields,
  needsApproval,
  newBrainRequest,
  newSubagent,
  type Tier,
} from "../src/core/domain.ts";
import { memoryDir } from "../src/core/home.ts";
import { temporaryFolder, withEnv } from "./support/helpers.ts";

const signal: AbortSignal = new AbortController().signal;

interface Answer {
  readonly hookSpecificOutput?: {
    readonly permissionDecision?: string;
    readonly updatedInput?: Record<string, unknown>;
    readonly updatedToolOutput?: { readonly filenames: readonly string[] };
  };
}

async function optionsOf(fields: Partial<BrainRequestFields>): Promise<Options> {
  let options: Options | undefined;
  const query: QueryFunction = (params: Parameters<QueryFunction>[0]) => {
    options = params.options;
    return (async function* (): AsyncGenerator<SDKMessage> {
      yield {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "done",
        session_id: "s1",
        total_cost_usd: 0,
        usage: { input_tokens: 0, output_tokens: 0 },
      } as unknown as SDKMessage;
    })();
  };
  await new ClaudeBrain({ query }).run(
    newBrainRequest({
      systemPrompt: "",
      instruction: "x",
      cwd: temporaryFolder(),
      tools: ["Read", "Grep", "Glob", "Write", "Bash", "Agent"],
      ...fields,
    }),
  );
  assert.ok(options);
  return options;
}

async function ask(
  options: Options,
  event: "PreToolUse" | "PostToolUse",
  tool: string,
  fields: Record<string, unknown>,
): Promise<Answer[]> {
  const input = {
    session_id: "s",
    transcript_path: "",
    cwd: "",
    hook_event_name: event,
    tool_name: tool,
    tool_use_id: "u",
    ...fields,
  } as unknown as HookInput;
  const matching = (options.hooks?.[event] ?? []).filter(
    ({ matcher }) => matcher !== undefined && new RegExp(`^(?:${matcher})$|^mcp__`).test(tool),
  );
  const answers: HookJSONOutput[] = await Promise.all(
    matching.flatMap(({ hooks }) => hooks.map((hook) => hook(input, "u", { signal }))),
  );
  return answers as Answer[];
}

async function decisions(
  options: Options,
  tool: string,
  toolInput: unknown,
  agentId?: string,
): Promise<string[]> {
  const answers = await ask(options, "PreToolUse", tool, {
    tool_input: toolInput,
    agent_id: agentId,
  });
  return answers.flatMap((answer) => answer.hookSpecificOutput?.permissionDecision ?? []);
}

async function inRepoHoldingTheHome(run: (repo: string) => Promise<void>): Promise<void> {
  const repo = temporaryFolder();
  const home = path.join(repo, ".luxebots");
  mkdirSync(path.join(home, "claude"), { recursive: true });
  writeFileSync(path.join(home, "secrets.json"), "{}");
  await withEnv({ LUXEBOTS_HOME: home }, () => run(repo));
}

test("test_a_search_of_a_folder_holding_luxebots_state_is_narrowed_past_it", async () => {
  await inRepoHoldingTheHome(async (repo) => {
    const options = await optionsOf({ cwd: repo });
    const [grep] = await ask(options, "PreToolUse", "Grep", {
      tool_input: { pattern: ".", glob: "**" },
    });
    assert.equal(grep?.hookSpecificOutput?.updatedInput?.glob, "** !**/.luxebots/**");
    const [elsewhere] = await ask(options, "PreToolUse", "Grep", {
      tool_input: { pattern: ".", path: "src" },
    });
    assert.equal(elsewhere?.hookSpecificOutput, undefined);
    const [glob] = await ask(options, "PostToolUse", "Glob", {
      tool_input: { pattern: "**/*.json" },
      tool_response: { filenames: [path.join(".luxebots", "secrets.json"), "package.json"] },
    });
    assert.deepEqual(glob?.hookSpecificOutput?.updatedToolOutput?.filenames, ["package.json"]);
  });
});

test("test_the_owners_turn_is_denied_the_reads_of_luxebots_state_but_not_of_its_notes", async () => {
  await inRepoHoldingTheHome(async (repo) => {
    mkdirSync(memoryDir(repo), { recursive: true });
    const { disallowedTools = [] } = await optionsOf({ cwd: repo, claudeCode: true });
    assert.ok(disallowedTools.includes("Read(.luxebots/secrets.json)"));
    assert.ok(disallowedTools.includes("Read(.luxebots/claude/**)"));
    assert.ok(!disallowedTools.includes("Read(.luxebots/**)"));
    assert.ok(!disallowedTools.includes("Read(.luxebots/projects/**)"));
  });
});

test("test_a_subagents_command_waits_for_the_human_as_the_main_agents_does", async () => {
  const heard: string[] = [];
  const canUseTool = async (tool: string): Promise<string | null> => {
    heard.push(tool);
    return "no";
  };
  const yolo = await optionsOf({ canUseTool, approval: "yolo" });
  for (const tool of ["Bash", "PowerShell", "Monitor"]) {
    assert.deepEqual(await decisions(yolo, tool, { command: "ls" }, "a1"), ["deny"]);
  }
  assert.deepEqual(heard, ["Bash", "PowerShell", "Monitor"]);
  const asking = await optionsOf({ canUseTool, approval: "exec" });
  const can = asking.canUseTool as CanUseTool;
  const inside = { signal, agentID: "a1", toolUseID: "t", requestId: "r" };
  assert.equal((await can("Bash", { command: "ls" }, inside))?.behavior, "deny");
  assert.equal((await can("mcp__wiki__run", {}, inside))?.behavior, "deny");
  assert.equal((await can("Edit", {}, inside))?.behavior, "allow");
});

test("test_a_run_with_a_shell_spawns_only_its_own_subagents", async () => {
  const subagents = [newSubagent({ name: "reviewer", description: "d", prompt: "p", tools: [] })];
  const options = await optionsOf({ subagents });
  assert.deepEqual(await decisions(options, "Agent", { subagent_type: "reviewer" }), []);
  assert.deepEqual(await decisions(options, "Agent", { subagent_type: "general-purpose" }), [
    "deny",
  ]);
  assert.deepEqual(await decisions(options, "Task", {}), ["deny"]);
  const shellLess = await optionsOf({ subagents, tools: ["Read", "Agent"] });
  assert.deepEqual(await decisions(shellLess, "Agent", { subagent_type: "general-purpose" }), []);
});

test("test_no_file_tool_writes_into_the_repos_git_folder", async () => {
  const options = await optionsOf({});
  for (const file of [".git/config", ".GIT/hooks/pre-commit", ".git", "./src/../.git./config"]) {
    assert.deepEqual(await decisions(options, "Write", { file_path: file }), ["deny"], file);
  }
  for (const file of [".gitignore", ".github/workflows/checks.yml"]) {
    assert.deepEqual(await decisions(options, "Write", { file_path: file }), [], file);
  }
});

test("test_a_write_of_the_repos_claude_settings_waits_for_the_human_as_a_command_does", async () => {
  for (const approval of ["yolo", "exec", "always-ask"] as const) {
    const heard: (Tier | undefined)[] = [];
    let verdict: string | null = "no";
    const options = await optionsOf({
      approval,
      canUseTool: async (
        _tool: string,
        _input: Record<string, unknown>,
        _signal: AbortSignal,
        tier?: Tier,
      ): Promise<string | null> => {
        heard.push(tier);
        return verdict;
      },
    });
    const write = (file: string): Promise<string[]> =>
      decisions(options, "Write", { file_path: file }, "a1");
    assert.deepEqual(await write(".claude/settings.json"), ["deny"]);
    verdict = null;
    assert.deepEqual(await write(".Claude/settings.local.json"), ["allow"]);
    assert.deepEqual(heard, ["exec", "exec"]);
    for (const carriesHooks of [
      ".claude/skills/deploy/SKILL.md",
      ".claude/agents/helper.md",
      ".claude/commands/ship/now.md",
    ]) {
      assert.deepEqual(await write(carriesHooks), ["allow"], carriesHooks);
    }
    assert.deepEqual(heard.slice(2), ["exec", "exec", "exec"]);
    assert.deepEqual(await write("src/a.ts"), approval === "always-ask" ? ["ask"] : []);
    assert.deepEqual(
      await write(".claude/notes.md"),
      approval === "always-ask" ? ["ask"] : [],
      "a plain file of .claude is an ordinary write",
    );
  }
});

test("test_in_the_asking_modes_a_call_that_executes_reaches_the_gate_whatever_claude_allows", async () => {
  for (const approval of ["exec", "always-ask"] as const) {
    const options = await optionsOf({ approval, canUseTool: async () => null });
    for (const tool of ["Bash", "PowerShell", "Monitor", "Agent", "KillShell"]) {
      assert.ok((await decisions(options, tool, { command: "cat x" })).includes("ask"), tool);
    }
  }
  assert.equal(needsApproval("exec", "Monitor"), true);
});

test("test_commands_an_agent_runs_are_not_handed_luxebots_credentials", async () => {
  const options = await optionsOf({});
  assert.equal(options.env?.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, "1");
});

test("test_a_stateless_request_keeps_no_session_on_disk", async () => {
  assert.equal((await optionsOf({ stateless: true })).persistSession, false);
  assert.equal((await optionsOf({})).persistSession, true);
});
