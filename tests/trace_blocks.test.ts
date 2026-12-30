import assert from "node:assert/strict";
import { test } from "node:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { clipText } from "../src/brains/brain.ts";
import { RunTrace, traceMessage } from "../src/brains/claude_trace.ts";
import type { TraceEvent } from "../src/core/domain.ts";

async function scenario(label: string, steps: () => unknown): Promise<void> {
  try {
    await steps();
  } catch (error) {
    throw new Error(`scenario failed: ${label}`, { cause: error });
  }
}

const msg = (message: unknown): SDKMessage => message as SDKMessage;
const lines = (n: number, of = (i: number): string => `line ${i}`): string =>
  Array.from({ length: n }, (_, i) => of(i + 1)).join("\n");

interface TracedRun {
  readonly feed: (message: SDKMessage) => TraceEvent[];
  readonly out: TraceEvent[];
  readonly run: RunTrace;
}

function session(): TracedRun {
  let clockMs = 0;
  const run = new RunTrace(() => (clockMs += 1500));
  const out: TraceEvent[] = [];
  const feed = (message: SDKMessage): TraceEvent[] => {
    const before = out.length;
    traceMessage(message, (e) => out.push(e), { run });
    return out.slice(before);
  };
  return { feed, out, run };
}

const use = (id: string, name: string, input: unknown, parent: string | null = null): SDKMessage =>
  msg({
    type: "assistant",
    message: {
      id: `m-${id}`,
      model: "m",
      role: "assistant",
      content: [{ type: "tool_use", id, name, input }],
    },
    parent_tool_use_id: parent,
  });

const result = (
  id: string,
  content: unknown,
  meta?: unknown,
  isError: boolean = false,
): SDKMessage =>
  msg({
    type: "user",
    message: {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) },
      ],
    },
    parent_tool_use_id: null,
    ...(meta === undefined ? {} : { tool_use_result: meta }),
  });

const input = (event: TraceEvent | undefined): Record<string, unknown> =>
  (event?.input ?? {}) as Record<string, unknown>;

const system = (message: Record<string, unknown>): SDKMessage =>
  msg({ type: "system", uuid: "u", session_id: "s", ...message });

test("test_thinking_and_task_lines_stream_live_with_their_kind_and_end_on_their_call", async () => {
  await scenario("thinking streams live and is kept with how long it took", async () => {
    const traced = session();
    const event = (payload: unknown): SDKMessage =>
      msg({
        type: "stream_event",
        event: payload,
        parent_tool_use_id: null,
        uuid: "u",
        session_id: "s",
      });
    const [start] = traced.feed(
      event({
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "" },
      }),
    );
    assert.deepEqual(
      [start?.kind, start?.text, start?.input],
      ["delta", "", { start: true, thinking: true }],
    );
    const [live] = traced.feed(
      event({
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "hmm" },
      }),
    );
    assert.deepEqual([live?.kind, live?.text, live?.input], ["delta", "hmm", { thinking: true }]);
    const [plain] = traced.feed(
      event({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
    );
    assert.deepEqual(plain?.input, { start: true });

    const [kept] = traced.feed(
      msg({
        type: "assistant",
        message: {
          id: "m1",
          model: "m",
          role: "assistant",
          content: [{ type: "thinking", thinking: "x".repeat(9000), signature: "s" }],
        },
        parent_tool_use_id: null,
      }),
    );
    assert.equal(kept?.kind, "text");
    assert.equal((kept?.text ?? "").length, 8192);
    assert.deepEqual(kept?.input, { thinking: true, durationMs: 1500 });

    const [unseen] = traced.feed(
      msg({
        type: "assistant",
        message: {
          id: "m2",
          model: "m",
          role: "assistant",
          content: [{ type: "thinking", thinking: "late", signature: "s" }],
        },
        parent_tool_use_id: null,
      }),
    );
    assert.deepEqual(unseen?.input, { thinking: true });

    const [hidden] = traced.feed(
      msg({
        type: "assistant",
        message: {
          id: "m3",
          model: "m",
          role: "assistant",
          content: [{ type: "redacted_thinking", data: "abc" }],
        },
        parent_tool_use_id: null,
      }),
    );
    assert.deepEqual(
      [hidden?.kind, hidden?.text, hidden?.input],
      ["text", "", { thinking: true, redacted: true }],
    );
  });

  await scenario("a task line says its progress kind", async () => {
    const traced = session();
    const [started] = traced.feed(
      system({
        subtype: "task_started",
        task_id: "k1",
        tool_use_id: "c1",
        description: "run tests",
        task_type: "local_bash",
      }),
    );
    assert.deepEqual(started?.input, {
      status: "running",
      taskId: "k1",
      lastTool: null,
      taskType: "local_bash",
    });
    assert.equal(started?.text, "run tests");

    const [progress] = traced.feed(
      system({
        subtype: "task_progress",
        task_id: "k1",
        tool_use_id: "c1",
        description: "run tests",
        summary: "3 of 9 passed",
        usage: { total_tokens: 1, tool_uses: 1, duration_ms: 5 },
      }),
    );
    assert.equal(progress?.text, "3 of 9 passed");
    const [plain] = traced.feed(
      system({
        subtype: "task_progress",
        task_id: "k1",
        tool_use_id: "c1",
        description: "run tests",
        usage: { total_tokens: 1, tool_uses: 1, duration_ms: 5 },
      }),
    );
    assert.equal(plain?.text, "run tests");
  });

  await scenario(
    "every line of a task carries its kind and whether it is in the background",
    async () => {
      const traced = session();
      traced.feed(
        system({
          subtype: "task_started",
          task_id: "k1",
          tool_use_id: "c1",
          description: "dev",
          task_type: "local_bash",
        }),
      );
      const [progress] = traced.feed(
        system({ subtype: "task_progress", task_id: "k1", tool_use_id: "c1", description: "dev" }),
      );
      const [updated] = traced.feed(
        system({ subtype: "task_updated", task_id: "k1", patch: { status: "killed" } }),
      );
      for (const line of [progress, updated]) {
        assert.equal(input(line).taskType, "local_bash");
      }
    },
  );

  await scenario(
    "a killed task ends on its call though its update names only the task",
    async () => {
      const traced = session();
      traced.feed(
        system({ subtype: "task_started", task_id: "k1", tool_use_id: "c1", description: "sleep" }),
      );
      const [killed] = traced.feed(
        system({ subtype: "task_updated", task_id: "k1", patch: { status: "killed" } }),
      );
      assert.equal(killed?.kind, "task");
      assert.equal(killed?.call, "c1");
      assert.equal(input(killed).status, "killed");
      assert.deepEqual(
        traced.feed(
          system({ subtype: "task_updated", task_id: "k1", patch: { description: "x" } }),
        ),
        [],
      );
      assert.deepEqual(
        traced.feed(
          system({ subtype: "task_updated", task_id: "other", patch: { status: "killed" } }),
        ),
        [],
      );
    },
  );
});

test("test_an_agent_result_and_a_background_launch_carry_the_subagents_totals", async () => {
  await scenario("an agent result carries the subagents totals and its last words", async () => {
    const traced = session();
    traced.feed(use("a1", "Agent", { subagent_type: "review", description: "look" }));
    const sub = (id: string, tokens: number, tool: boolean = false): SDKMessage =>
      msg({
        type: "assistant",
        message: {
          id,
          model: "m",
          role: "assistant",
          content: [
            tool
              ? { type: "tool_use", id: `t-${id}`, name: "Read", input: {} }
              : { type: "text", text: "hi" },
          ],
          usage: {
            input_tokens: tokens,
            cache_read_input_tokens: 100,
            cache_creation_input_tokens: 10,
            output_tokens: 1,
          },
        },
        parent_tool_use_id: "a1",
      });
    traced.feed(sub("req1", 1000));
    traced.feed(sub("req1", 1000, true));
    traced.feed(sub("req2", 2000));
    const [line] = traced.feed(
      result("a1", [{ type: "text", text: "all fine" }], {
        status: "completed",
        agentId: "x",
        content: [],
        totalToolUseCount: 4,
        totalDurationMs: 9000,
        totalTokens: 5000,
        resolvedModel: "opus",
        usage: {},
        prompt: "p",
      }),
    );
    assert.equal(line?.text, "all fine");
    assert.deepEqual(
      [
        input(line).toolUses,
        input(line).totalTokens,
        input(line).durationMs,
        input(line).model,
        input(line).requests,
        input(line).contextTokens,
      ],
      [4, 5000, 9000, "opus", 2, 2110],
    );

    traced.feed(
      use("a2", "Agent", { subagent_type: "t", description: "bg", run_in_background: true }),
    );
    const [launched] = traced.feed(
      result("a2", "launched", {
        status: "async_launched",
        isAsync: true,
        agentId: "y",
        description: "d",
        prompt: "p",
        outputFile: "f",
      }),
    );
    assert.equal(input(launched).async, true);
  });

  await scenario("a background agent launch keeps the server clock duration", async () => {
    const traced = session();
    traced.feed(
      use("a2", "Agent", { subagent_type: "t", description: "bg", run_in_background: true }),
    );
    const [launched] = traced.feed(
      result("a2", "launched", {
        status: "async_launched",
        isAsync: true,
        agentId: "y",
        resolvedModel: "opus",
        description: "d",
        prompt: "p",
        outputFile: "f",
      }),
    );
    assert.deepEqual(
      [input(launched).durationMs, input(launched).model, input(launched).async],
      [1500, "opus", true],
    );
  });

  await scenario(
    "a subagents lines count its distinct requests and its latest context",
    async () => {
      const traced = session();
      traced.feed(
        system({ subtype: "task_started", task_id: "k1", tool_use_id: "a1", description: "look" }),
      );
      const call = (id: string, input_tokens: number): SDKMessage =>
        msg({
          type: "assistant",
          message: {
            id,
            model: "m",
            role: "assistant",
            content: [{ type: "text", text: "x" }],
            usage: {
              input_tokens,
              cache_read_input_tokens: 50,
              cache_creation_input_tokens: 5,
              output_tokens: 1,
            },
          },
          parent_tool_use_id: "a1",
        });
      traced.feed(call("r1", 100));
      traced.feed(call("r1", 100));
      traced.feed(call("r2", 300));
      const [progress] = traced.feed(
        system({
          subtype: "task_progress",
          task_id: "k1",
          tool_use_id: "a1",
          description: "look",
          usage: { total_tokens: 1, tool_uses: 1, duration_ms: 5 },
        }),
      );
      assert.deepEqual([input(progress).requests, input(progress).contextTokens], [2, 355]);
      const [done] = traced.feed(
        system({ subtype: "task_updated", task_id: "k1", patch: { status: "completed" } }),
      );
      assert.deepEqual([input(done).requests, input(done).contextTokens], [2, 355]);

      const [other] = traced.feed(
        system({ subtype: "task_started", task_id: "k2", tool_use_id: "a9", description: "x" }),
      );
      assert.ok(!("requests" in input(other)));
    },
  );
});

test("test_a_tool_call_keeps_a_compact_input_and_a_diff_never_the_file", async () => {
  await scenario("a diff keeps a compact input and never the file", async () => {
    const traced = session();
    const original = `${"const x = 1;\n".repeat(1600)}`;
    traced.feed(use("e1", "Edit", { file_path: "big.ts" }));
    const [diffLine] = traced.feed(
      result("e1", "updated", {
        filePath: "big.ts",
        oldString: "a",
        newString: "b",
        originalFile: original,
        content: original,
        gitDiff: { additions: 1, deletions: 1, patch: original },
        structuredPatch: [
          {
            oldStart: 5,
            oldLines: 3,
            newStart: 5,
            newLines: 4,
            lines: [" keep", "-gone", "+new1", "+new2"],
          },
        ],
      }),
    );
    assert.deepEqual(input(diffLine), { file: "big.ts", add: 2, del: 1, durationMs: 1500 });
    assert.ok(JSON.stringify(diffLine).length < 1000);
    assert.ok((diffLine?.text ?? "").includes("@@ -5,3 +5,4 @@"));

    traced.feed(use("w1", "Write", { file_path: "n.ts", content: "a\nb\n" }));
    const [created] = traced.feed(
      result("w1", "created", {
        type: "create",
        filePath: "n.ts",
        content: "a\nb\n",
        structuredPatch: [],
        originalFile: null,
      }),
    );
    assert.deepEqual([input(created).create, input(created).add, input(created).del], [true, 2, 0]);
  });

  await scenario("a long diff keeps its first 200 lines and says so", async () => {
    const traced = session();
    const body = Array.from({ length: 500 }, (_, i) => `+row ${i}`);
    const [diffLine] = traced.feed(
      result("w1", "created", {
        type: "create",
        filePath: "n.ts",
        content: "",
        structuredPatch: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 500, lines: body }],
        originalFile: null,
      }),
    );
    assert.equal((diffLine?.text ?? "").split("\n").length, 200);
    assert.ok((diffLine?.text ?? "").startsWith("--- n.ts\n+++ n.ts\n@@ -0,0 +1,500 @@\n+row 0"));
    assert.deepEqual(
      [input(diffLine).clip, input(diffLine).totalLines, input(diffLine).add],
      ["head", 503, 500],
    );
  });

  await scenario("a notebook edit becomes a diff of the cell", async () => {
    const traced = session();
    traced.feed(use("n1", "NotebookEdit", { notebook_path: "a.ipynb", new_source: "y = 2" }));
    const [diffLine] = traced.feed(
      result("n1", "Updated cell", {
        notebook_path: "a.ipynb",
        cell_id: "c1",
        old_source: "x = 1\nz = 0",
        new_source: "y = 2",
        edit_mode: "replace",
        cell_type: "code",
        language: "python",
        original_file: "{}",
        updated_file: "{}",
      }),
    );
    assert.equal(diffLine?.kind, "diff");
    assert.equal(diffLine?.call, "n1");
    assert.equal(
      diffLine?.text,
      "--- a.ipynb\n+++ a.ipynb\n@@ -1,2 +1,1 @@\n-x = 1\n-z = 0\n+y = 2",
    );
    assert.deepEqual(
      [input(diffLine).file, input(diffLine).add, input(diffLine).del],
      ["a.ipynb", 1, 2],
    );
  });

  await scenario("a tool calls strings are cut at 8 kb and end in an ellipsis", async () => {
    const traced = session();
    const [useLine] = traced.feed(
      use("w1", "Write", {
        file_path: "a.ts",
        content: "x".repeat(20_000),
        edits: [{ new_string: "y".repeat(9000) }, { new_string: "ok" }],
      }),
    );
    const got = useLine?.input as {
      content: string;
      edits: { new_string: string }[];
      file_path: string;
    };
    assert.equal(got.content.length, 8192);
    assert.ok(got.content.endsWith("…"));
    assert.equal(got.edits[0]?.new_string.length, 8192);
    assert.equal(got.edits[1]?.new_string, "ok");
    assert.equal(got.file_path, "a.ts");
    assert.equal(useLine?.text, "a.ts");
  });

  await scenario("a tool call reads as the thing it looks for", async () => {
    const traced = session();
    const text = (name: string, toolInput: unknown): string | undefined =>
      traced.feed(use(`c-${name}`, name, toolInput))[0]?.text;
    assert.equal(text("Grep", { pattern: "TODO", path: "src" }), "TODO");
    assert.equal(text("Glob", { pattern: "**/*.ts", path: "src" }), "**/*.ts");
    assert.equal(text("WebFetch", { url: "https://x.dev", prompt: "p" }), "https://x.dev");
    assert.equal(
      text("TodoWrite", { todos: [{ content: "a" }, { content: "b" }, { content: "c" }] }),
      "3 todos",
    );
    assert.equal(text("Agent", { subagent_type: "review", description: "look" }), "review: look");
    assert.equal(text("Read", { file_path: "a.ts" }), "a.ts");
  });
});

const TESTS = `${lines(60, (i) => `✔ case ${i} (1.2ms)`)}\nℹ tests 60\nℹ pass 60\nℹ fail 0`;

test("test_a_tool_result_carries_its_call_its_time_and_what_its_kind_keeps_of_its_output", async () => {
  await scenario("a tool result and a diff carry their call and how long it ran", async () => {
    const traced = session();
    traced.feed(use("b1", "Bash", { command: "ls" }));
    const [line] = traced.feed(
      result("b1", "ok", { stdout: "ok", stderr: "", interrupted: false }),
    );
    assert.equal(line?.call, "b1");
    assert.equal(input(line).durationMs, 1500);

    traced.feed(use("e1", "Edit", { file_path: "a.ts" }));
    const [diffLine] = traced.feed(
      result("e1", "updated", {
        filePath: "a.ts",
        originalFile: "x",
        structuredPatch: [
          { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-x", "+y"] },
        ],
      }),
    );
    assert.equal(diffLine?.kind, "diff");
    assert.equal(diffLine?.call, "e1");
    assert.equal(input(diffLine).durationMs, 1500);

    const [unseen] = traced.feed(result("never-started", "x"));
    assert.equal(input(unseen).durationMs, undefined);
  });

  await scenario("a bash result keeps its tail and says how much was cut", async () => {
    const traced = session();
    traced.feed(use("b1", "Bash", { command: "npm test" }));
    const [line] = traced.feed(
      result("b1", lines(100), { stdout: lines(100), stderr: "", interrupted: false }),
    );
    const kept = (line?.text ?? "").split("\n");
    assert.equal(kept.length, 40);
    assert.equal(kept[0], "line 61");
    assert.equal(kept.at(-1), "line 100");
    assert.equal(input(line).totalLines, 100);
    assert.equal(input(line).clip, "tail");

    traced.feed(use("b2", "Bash", { command: "ls" }));
    const [short] = traced.feed(
      result("b2", "a\nb", { stdout: "a\nb", stderr: "", interrupted: false }),
    );
    assert.equal(short?.text, "a\nb");
    assert.ok(!("totalLines" in input(short)) && !("clip" in input(short)));
  });

  await scenario("a bash result says how it ended", async () => {
    const traced = session();
    traced.feed(use("b1", "Bash", { command: "sleep 99", timeout: 1000 }));
    const [line] = traced.feed(
      result(
        "b1",
        "partial",
        {
          stdout: "partial",
          stderr: "",
          interrupted: true,
          timedOutAfterMs: 1000,
          backgroundTaskId: "bg7",
          returnCodeInterpretation: "No matches found",
        },
        true,
      ),
    );
    assert.deepEqual(
      [
        input(line).interrupted,
        input(line).timedOutMs,
        input(line).backgroundId,
        input(line).exitNote,
        input(line).isError,
      ],
      [true, 1000, "bg7", "No matches found", true],
    );
    traced.feed(use("b2", "Bash", { command: "ls" }));
    const [plain] = traced.feed(result("b2", "x", { stdout: "x", stderr: "", interrupted: false }));
    assert.ok(!("interrupted" in input(plain)));
  });

  await scenario("a result of another tool keeps its head within 40 lines and 8 kb", async () => {
    const traced = session();
    traced.feed(use("w1", "WebFetch", { url: "https://x.dev" }));
    const [line] = traced.feed(result("w1", lines(100)));
    assert.equal((line?.text ?? "").split("\n").length, 40);
    assert.ok((line?.text ?? "").startsWith("line 1\n"));
    assert.deepEqual([input(line).totalLines, input(line).clip], [100, "head"]);

    const [wide] = traced.feed(result("w2", "x".repeat(20_000)));
    assert.equal((wide?.text ?? "").length, 8192);
    assert.equal(input(wide).totalLines, 1);
  });

  await scenario(
    "a read shows the files own lines without numbers and where they are",
    async () => {
      const traced = session();
      traced.feed(use("r1", "Read", { file_path: "a.ts", offset: 10 }));
      const content = lines(100, (i) => `code ${i + 9}`);
      const [line] = traced.feed(
        result("r1", "     10\tnumbered", {
          type: "text",
          file: {
            filePath: "a.ts",
            content,
            numLines: 100,
            startLine: 10,
            totalLines: 500,
            truncatedByTokenCap: true,
          },
        }),
      );
      assert.ok((line?.text ?? "").startsWith("code 10\n"));
      assert.equal((line?.text ?? "").split("\n").length, 40);
      assert.deepEqual(
        [
          input(line).fromLine,
          input(line).lines,
          input(line).total,
          input(line).truncated,
          input(line).clip,
        ],
        [10, 100, 500, true, "head"],
      );

      traced.feed(use("r2", "Read", { file_path: "a.png" }));
      const [img] = traced.feed(
        result("r2", [{ type: "image", source: { data: "AAAA" } }], {
          type: "image",
          file: { base64: "AAAA", type: "image/png", originalSize: 4 },
        }),
      );
      assert.equal(img?.text, "");
      assert.equal(input(img).image, true);

      traced.feed(use("r3", "Read", { file_path: "b.ts" }));
      const [whole] = traced.feed(
        result("r3", "1\tx", {
          type: "text",
          file: { filePath: "b.ts", content: "x", numLines: 1, startLine: 1, totalLines: 1 },
        }),
      );
      assert.ok(!("truncated" in input(whole)));
    },
  );

  await scenario(
    "a grep and a glob say how many they found and if they cut themselves",
    async () => {
      const traced = session();
      traced.feed(use("g1", "Grep", { pattern: "foo" }));
      const [grepped] = traced.feed(
        result("g1", "a.ts:1:foo", {
          mode: "content",
          numFiles: 2,
          filenames: ["a", "b"],
          numLines: 7,
          appliedLimit: 250,
        }),
      );
      assert.deepEqual(
        [input(grepped).files, input(grepped).matches, input(grepped).truncated],
        [2, 7, true],
      );

      const [counted] = traced.feed(
        result("g2", "x", { numFiles: 3, filenames: ["a"], numMatches: 12 }),
      );
      assert.deepEqual([input(counted).matches, input(counted).truncated], [12, undefined]);
      const [files] = traced.feed(
        result("g3", "x", { mode: "files_with_matches", numFiles: 3, filenames: ["a"] }),
      );
      assert.equal(input(files).matches, 3);

      const [glob] = traced.feed(
        result("g4", "a\nb", {
          durationMs: 4,
          numFiles: 2,
          filenames: ["a", "b"],
          truncated: true,
        }),
      );
      assert.deepEqual(
        [input(glob).files, input(glob).truncated, input(glob).matches],
        [2, true, undefined],
      );
    },
  );

  await scenario("a web fetch and a web search keep what a block shows", async () => {
    const traced = session();
    traced.feed(use("w1", "WebFetch", { url: "https://x.dev/a", prompt: "p" }));
    const [fetched] = traced.feed(
      result("w1", "page text", {
        bytes: 12_345,
        code: 200,
        codeText: "OK",
        result: "r",
        durationMs: 800,
        url: "https://x.dev/a",
      }),
    );
    assert.deepEqual(
      [input(fetched).httpStatus, input(fetched).bytes, input(fetched).url],
      [200, 12_345, "https://x.dev/a"],
    );

    const hits = Array.from({ length: 12 }, (_, i) => ({
      title: `T${i}`,
      url: `https://s${i}.dev`,
    }));
    const [searched] = traced.feed(
      result("w2", lines(100), {
        query: "q",
        results: ["a note the model wrote", { tool_use_id: "x", content: hits }],
        durationSeconds: 2,
      }),
    );
    const sources = input(searched).sources as { title: string; url: string }[];
    assert.equal(sources.length, 8);
    assert.deepEqual(sources[0], { title: "T0", url: "https://s0.dev" });
    assert.equal((searched?.text ?? "").split("\n").length, 40);
  });

  await scenario("a bash result of a known cli carries what its whole output says", async () => {
    const traced = session();
    traced.feed(use("b1", "Bash", { command: "npm test" }));
    const [line] = traced.feed(
      result("b1", TESTS, { stdout: TESTS, stderr: "", interrupted: false }),
    );
    assert.equal((line?.text ?? "").split("\n").length, 40);
    const view = input(line).view as {
      meter?: { label: string; done: number; total: number | null };
    };
    assert.deepEqual(view.meter, { label: "tests passed", done: 60, total: 60 });

    traced.feed(use("b2", "Bash", { command: "ls" }));
    const [plain] = traced.feed(
      result("b2", "a\nb", { stdout: "a\nb", stderr: "", interrupted: false }),
    );
    assert.ok(!("view" in input(plain)));

    traced.feed(use("r1", "Read", { file_path: "a.ts", command: "npm test" }));
    const [other] = traced.feed(result("r1", TESTS));
    assert.ok(!("view" in input(other)));
  });

  await scenario("clip text keeps the end asked for and counts what it cut", async () => {
    assert.deepEqual(clipText("a\nb\n", "tail"), { text: "a\nb\n" });
    assert.deepEqual(clipText(lines(5), "head", 2), {
      text: "line 1\nline 2",
      totalLines: 5,
      clip: "head",
    });
    assert.deepEqual(clipText(lines(5), "tail", 2), {
      text: "line 4\nline 5",
      totalLines: 5,
      clip: "tail",
    });
    const bytes = clipText(
      lines(10, () => "abcd"),
      "head",
      40,
      12,
    );
    assert.equal(bytes.text, "abcd\nabcd");
    assert.equal(bytes.totalLines, 10);
  });
});
