import assert from "node:assert/strict";
import { test } from "node:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { clipText } from "../src/brains/brain.ts";
import { newRunTrace, traceMessage } from "../src/brains/claude_trace.ts";
import type { TraceEvent } from "../src/core/domain.ts";

// What the blocks of the web UI read: hand-made SDK messages, the shapes of sdk-tools.d.ts / sdk.d.ts.
const msg = (m: unknown) => m as SDKMessage;
const lines = (n: number, of = (i: number) => `line ${i}`) =>
  Array.from({ length: n }, (_, i) => of(i + 1)).join("\n");

/** One run: the traced lines of every message fed to it, a clock that moves 1.5 s per reading. */
function session() {
  let t = 0;
  const run = newRunTrace(() => (t += 1500));
  const out: TraceEvent[] = [];
  const feed = (m: SDKMessage) => {
    const before = out.length;
    traceMessage(m, (e) => out.push(e), 0, 0, run);
    return out.slice(before);
  };
  return { feed, out, run };
}

const use = (id: string, name: string, input: unknown, parent: string | null = null) =>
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

const result = (id: string, content: unknown, meta?: unknown, isError = false) =>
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

const input = (e: TraceEvent | undefined) => (e?.input ?? {}) as Record<string, unknown>;

const system = (m: Record<string, unknown>) =>
  msg({ type: "system", uuid: "u", session_id: "s", ...m });

test("test_thinking_and_task_lines_stream_live_with_their_kind_and_end_on_their_call", () => {
  {
    // thinking streams live and is kept with how long it took
    const s = session();
    const event = (e: unknown) =>
      msg({ type: "stream_event", event: e, parent_tool_use_id: null, uuid: "u", session_id: "s" });
    const [start] = s.feed(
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
    const [live] = s.feed(
      event({
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "hmm" },
      }),
    );
    assert.deepEqual([live?.kind, live?.text, live?.input], ["delta", "hmm", { thinking: true }]);
    const [plain] = s.feed(
      event({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
    );
    assert.deepEqual(plain?.input, { start: true }); // not a thinking block

    const [kept] = s.feed(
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
    assert.deepEqual(kept?.input, { thinking: true, duration_ms: 1500 }); // one clock reading after the start

    const [unseen] = s.feed(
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
    assert.deepEqual(unseen?.input, { thinking: true }); // no stream seen: no time claimed

    const [hidden] = s.feed(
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
  }

  {
    // a task line says its progress kind
    const s = session();
    const [started] = s.feed(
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
      task_id: "k1",
      last_tool: null,
      task_type: "local_bash",
    });
    assert.equal(started?.text, "run tests");

    const [progress] = s.feed(
      system({
        subtype: "task_progress",
        task_id: "k1",
        tool_use_id: "c1",
        description: "run tests",
        summary: "3 of 9 passed",
        usage: { total_tokens: 1, tool_uses: 1, duration_ms: 5 },
      }),
    );
    assert.equal(progress?.text, "3 of 9 passed"); // the model's own line over the description
    const [plain] = s.feed(
      system({
        subtype: "task_progress",
        task_id: "k1",
        tool_use_id: "c1",
        description: "run tests",
        usage: { total_tokens: 1, tool_uses: 1, duration_ms: 5 },
      }),
    );
    assert.equal(plain?.text, "run tests");
  }

  {
    // every line of a task carries its kind and whether it is in the background
    const s = session();
    s.feed(
      system({
        subtype: "task_started",
        task_id: "k1",
        tool_use_id: "c1",
        description: "dev",
        task_type: "local_bash",
      }),
    );
    const [progress] = s.feed(
      system({ subtype: "task_progress", task_id: "k1", tool_use_id: "c1", description: "dev" }),
    );
    const [updated] = s.feed(
      system({ subtype: "task_updated", task_id: "k1", patch: { status: "killed" } }),
    );
    for (const line of [progress, updated]) {
      assert.equal(input(line).task_type, "local_bash");
    }
  }

  {
    // a killed task ends on its call though its update names only the task
    const s = session();
    s.feed(
      system({ subtype: "task_started", task_id: "k1", tool_use_id: "c1", description: "sleep" }),
    );
    const [killed] = s.feed(
      system({ subtype: "task_updated", task_id: "k1", patch: { status: "killed" } }),
    );
    assert.equal(killed?.kind, "task");
    assert.equal(killed?.call, "c1");
    assert.equal(input(killed).status, "killed");
    assert.deepEqual(
      s.feed(system({ subtype: "task_updated", task_id: "k1", patch: { description: "x" } })),
      [],
    ); // no status: nothing to say
    assert.deepEqual(
      s.feed(system({ subtype: "task_updated", task_id: "other", patch: { status: "killed" } })),
      [],
    );
  }
});

test("test_an_agent_result_and_a_background_launch_carry_the_subagents_totals", () => {
  {
    // an agent result carries the subagents totals and its last words
    const s = session();
    s.feed(use("a1", "Agent", { subagent_type: "review", description: "look" }));
    const sub = (id: string, tokens: number, tool = false) =>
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
    s.feed(sub("req1", 1000)); // one request streamed as two messages of one id
    s.feed(sub("req1", 1000, true));
    s.feed(sub("req2", 2000));
    const [r] = s.feed(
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
    assert.equal(r?.text, "all fine");
    assert.deepEqual(
      [
        input(r).tool_uses,
        input(r).total_tokens,
        input(r).duration_ms,
        input(r).model,
        input(r).requests,
        input(r).context_tokens,
      ],
      [4, 5000, 9000, "opus", 2, 2110],
    );

    s.feed(use("a2", "Agent", { subagent_type: "t", description: "bg", run_in_background: true }));
    const [bg] = s.feed(
      result("a2", "launched", {
        status: "async_launched",
        isAsync: true,
        agentId: "y",
        description: "d",
        prompt: "p",
        outputFile: "f",
      }),
    );
    assert.equal(input(bg).async, true);
  }

  {
    // a background agent launch keeps the server clock duration
    const s = session();
    s.feed(use("a2", "Agent", { subagent_type: "t", description: "bg", run_in_background: true }));
    const [bg] = s.feed(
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
      [input(bg).duration_ms, input(bg).model, input(bg).async],
      [1500, "opus", true],
    );
  }

  {
    // a subagents lines count its distinct requests and its latest context
    const s = session();
    s.feed(
      system({ subtype: "task_started", task_id: "k1", tool_use_id: "a1", description: "look" }),
    );
    const call = (id: string, input_tokens: number) =>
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
    s.feed(call("r1", 100));
    s.feed(call("r1", 100)); // the same request again
    s.feed(call("r2", 300));
    const [p] = s.feed(
      system({
        subtype: "task_progress",
        task_id: "k1",
        tool_use_id: "a1",
        description: "look",
        usage: { total_tokens: 1, tool_uses: 1, duration_ms: 5 },
      }),
    );
    assert.deepEqual([input(p).requests, input(p).context_tokens], [2, 355]);
    const [done] = s.feed(
      system({ subtype: "task_updated", task_id: "k1", patch: { status: "completed" } }),
    );
    assert.deepEqual([input(done).requests, input(done).context_tokens], [2, 355]);

    const [other] = s.feed(
      system({ subtype: "task_started", task_id: "k2", tool_use_id: "a9", description: "x" }),
    );
    assert.ok(!("requests" in input(other))); // none seen for this one
  }
});

test("test_a_tool_call_keeps_a_compact_input_and_a_diff_never_the_file", () => {
  {
    // a diff keeps a compact input and never the file
    const s = session();
    const original = `${"const x = 1;\n".repeat(1600)}`; // 20 KB
    s.feed(use("e1", "Edit", { file_path: "big.ts" }));
    const [d] = s.feed(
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
    assert.deepEqual(input(d), { file: "big.ts", add: 2, del: 1, duration_ms: 1500 });
    assert.ok(JSON.stringify(d).length < 1000);
    assert.ok((d?.text ?? "").includes("@@ -5,3 +5,4 @@"));

    s.feed(use("w1", "Write", { file_path: "n.ts", content: "a\nb\n" }));
    const [created] = s.feed(
      result("w1", "created", {
        type: "create",
        filePath: "n.ts",
        content: "a\nb\n",
        structuredPatch: [],
        originalFile: null,
      }),
    );
    assert.deepEqual([input(created).create, input(created).add, input(created).del], [true, 2, 0]);
  }

  {
    // a long diff keeps its first 200 lines and says so
    const s = session();
    const body = Array.from({ length: 500 }, (_, i) => `+row ${i}`);
    const [d] = s.feed(
      result("w1", "created", {
        type: "create",
        filePath: "n.ts",
        content: "",
        structuredPatch: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 500, lines: body }],
        originalFile: null,
      }),
    );
    assert.equal((d?.text ?? "").split("\n").length, 200);
    assert.ok((d?.text ?? "").startsWith("--- n.ts\n+++ n.ts\n@@ -0,0 +1,500 @@\n+row 0"));
    assert.deepEqual([input(d).clip, input(d).total_lines, input(d).add], ["head", 503, 500]); // counts the whole
  }

  {
    // a notebook edit becomes a diff of the cell
    const s = session();
    s.feed(use("n1", "NotebookEdit", { notebook_path: "a.ipynb", new_source: "y = 2" }));
    const [d] = s.feed(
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
    assert.equal(d?.kind, "diff");
    assert.equal(d?.call, "n1");
    assert.equal(d?.text, "--- a.ipynb\n+++ a.ipynb\n@@ -1,2 +1,1 @@\n-x = 1\n-z = 0\n+y = 2");
    assert.deepEqual([input(d).file, input(d).add, input(d).del], ["a.ipynb", 1, 2]);
  }

  {
    // a tool calls strings are cut at 8 kb and end in an ellipsis
    const s = session();
    const [u] = s.feed(
      use("w1", "Write", {
        file_path: "a.ts",
        content: "x".repeat(20_000),
        edits: [{ new_string: "y".repeat(9000) }, { new_string: "ok" }],
      }),
    );
    const got = u?.input as { content: string; edits: { new_string: string }[]; file_path: string };
    assert.equal(got.content.length, 8192);
    assert.ok(got.content.endsWith("…"));
    assert.equal(got.edits[0]?.new_string.length, 8192);
    assert.equal(got.edits[1]?.new_string, "ok");
    assert.equal(got.file_path, "a.ts");
    assert.equal(u?.text, "a.ts");
  }

  {
    // a tool call reads as the thing it looks for
    const s = session();
    const text = (name: string, i: unknown) => s.feed(use(`c-${name}`, name, i))[0]?.text;
    assert.equal(text("Grep", { pattern: "TODO", path: "src" }), "TODO");
    assert.equal(text("Glob", { pattern: "**/*.ts", path: "src" }), "**/*.ts");
    assert.equal(text("WebFetch", { url: "https://x.dev", prompt: "p" }), "https://x.dev");
    assert.equal(
      text("TodoWrite", { todos: [{ content: "a" }, { content: "b" }, { content: "c" }] }),
      "3 todos",
    );
    assert.equal(text("Agent", { subagent_type: "review", description: "look" }), "review: look");
    assert.equal(text("Read", { file_path: "a.ts" }), "a.ts");
  }
});

const TESTS = `${lines(60, (i) => `✔ case ${i} (1.2ms)`)}\nℹ tests 60\nℹ pass 60\nℹ fail 0`;

test("test_a_tool_result_carries_its_call_its_time_and_what_its_kind_keeps_of_its_output", () => {
  {
    // a tool result and a diff carry their call and how long it ran
    const s = session();
    s.feed(use("b1", "Bash", { command: "ls" }));
    const [r] = s.feed(result("b1", "ok", { stdout: "ok", stderr: "", interrupted: false }));
    assert.equal(r?.call, "b1");
    assert.equal(input(r).duration_ms, 1500);

    s.feed(use("e1", "Edit", { file_path: "a.ts" }));
    const [d] = s.feed(
      result("e1", "updated", {
        filePath: "a.ts",
        originalFile: "x",
        structuredPatch: [
          { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-x", "+y"] },
        ],
      }),
    );
    assert.equal(d?.kind, "diff");
    assert.equal(d?.call, "e1");
    assert.equal(input(d).duration_ms, 1500);

    const [unseen] = s.feed(result("never-started", "x"));
    assert.equal(input(unseen).duration_ms, undefined); // no tool_use seen: no time to claim
  }

  {
    // a bash result keeps its tail and says how much was cut
    const s = session();
    s.feed(use("b1", "Bash", { command: "npm test" }));
    const [r] = s.feed(
      result("b1", lines(100), { stdout: lines(100), stderr: "", interrupted: false }),
    );
    const kept = (r?.text ?? "").split("\n");
    assert.equal(kept.length, 40);
    assert.equal(kept[0], "line 61");
    assert.equal(kept.at(-1), "line 100"); // the end is what a failing run says
    assert.equal(input(r).total_lines, 100);
    assert.equal(input(r).clip, "tail");

    s.feed(use("b2", "Bash", { command: "ls" }));
    const [short] = s.feed(
      result("b2", "a\nb", { stdout: "a\nb", stderr: "", interrupted: false }),
    );
    assert.equal(short?.text, "a\nb");
    assert.ok(!("total_lines" in input(short)) && !("clip" in input(short)));
  }

  {
    // a bash result says how it ended
    const s = session();
    s.feed(use("b1", "Bash", { command: "sleep 99", timeout: 1000 }));
    const [r] = s.feed(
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
        input(r).interrupted,
        input(r).timed_out_ms,
        input(r).background_id,
        input(r).exit_note,
        input(r).is_error,
      ],
      [true, 1000, "bg7", "No matches found", true],
    );
    s.feed(use("b2", "Bash", { command: "ls" }));
    const [plain] = s.feed(result("b2", "x", { stdout: "x", stderr: "", interrupted: false }));
    assert.ok(!("interrupted" in input(plain))); // only when it happened
  }

  {
    // a result of another tool keeps its head within 40 lines and 8 kb
    const s = session();
    s.feed(use("w1", "WebFetch", { url: "https://x.dev" }));
    const [r] = s.feed(result("w1", lines(100)));
    assert.equal((r?.text ?? "").split("\n").length, 40);
    assert.ok((r?.text ?? "").startsWith("line 1\n"));
    assert.deepEqual([input(r).total_lines, input(r).clip], [100, "head"]);

    const [wide] = s.feed(result("w2", "x".repeat(20_000)));
    assert.equal((wide?.text ?? "").length, 8192);
    assert.equal(input(wide).total_lines, 1);
  }

  {
    // a read shows the files own lines without numbers and where they are
    const s = session();
    s.feed(use("r1", "Read", { file_path: "a.ts", offset: 10 }));
    const content = lines(100, (i) => `code ${i + 9}`);
    const [r] = s.feed(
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
    assert.ok((r?.text ?? "").startsWith("code 10\n")); // the content, not the model's numbered text
    assert.equal((r?.text ?? "").split("\n").length, 40);
    assert.deepEqual(
      [input(r).from_line, input(r).lines, input(r).total, input(r).truncated, input(r).clip],
      [10, 100, 500, true, "head"],
    );

    s.feed(use("r2", "Read", { file_path: "a.png" }));
    const [img] = s.feed(
      result("r2", [{ type: "image", source: { data: "AAAA" } }], {
        type: "image",
        file: { base64: "AAAA", type: "image/png", originalSize: 4 },
      }),
    );
    assert.equal(img?.text, "");
    assert.equal(input(img).image, true);

    s.feed(use("r3", "Read", { file_path: "b.ts" }));
    const [whole] = s.feed(
      result("r3", "1\tx", {
        type: "text",
        file: { filePath: "b.ts", content: "x", numLines: 1, startLine: 1, totalLines: 1 },
      }),
    );
    assert.ok(!("truncated" in input(whole)));
  }

  {
    // a grep and a glob say how many they found and if they cut themselves
    const s = session();
    s.feed(use("g1", "Grep", { pattern: "foo" }));
    const [g] = s.feed(
      result("g1", "a.ts:1:foo", {
        mode: "content",
        numFiles: 2,
        filenames: ["a", "b"],
        numLines: 7,
        appliedLimit: 250,
      }),
    );
    assert.deepEqual([input(g).files, input(g).matches, input(g).truncated], [2, 7, true]);

    const [counted] = s.feed(result("g2", "x", { numFiles: 3, filenames: ["a"], numMatches: 12 }));
    assert.deepEqual([input(counted).matches, input(counted).truncated], [12, undefined]);
    const [files] = s.feed(
      result("g3", "x", { mode: "files_with_matches", numFiles: 3, filenames: ["a"] }),
    );
    assert.equal(input(files).matches, 3);

    const [glob] = s.feed(
      result("g4", "a\nb", { durationMs: 4, numFiles: 2, filenames: ["a", "b"], truncated: true }),
    );
    assert.deepEqual(
      [input(glob).files, input(glob).truncated, input(glob).matches],
      [2, true, undefined],
    );
  }

  {
    // a web fetch and a web search keep what a block shows
    const s = session();
    s.feed(use("w1", "WebFetch", { url: "https://x.dev/a", prompt: "p" }));
    const [f] = s.feed(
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
      [input(f).http_status, input(f).bytes, input(f).url],
      [200, 12_345, "https://x.dev/a"],
    );

    const hits = Array.from({ length: 12 }, (_, i) => ({
      title: `T${i}`,
      url: `https://s${i}.dev`,
    }));
    const [w] = s.feed(
      result("w2", lines(100), {
        query: "q",
        results: ["a note the model wrote", { tool_use_id: "x", content: hits }],
        durationSeconds: 2,
      }),
    );
    const sources = input(w).sources as { title: string; url: string }[];
    assert.equal(sources.length, 8);
    assert.deepEqual(sources[0], { title: "T0", url: "https://s0.dev" });
    assert.equal((w?.text ?? "").split("\n").length, 40);
  }

  {
    // a bash result of a known cli carries what its whole output says
    const s = session();
    s.feed(use("b1", "Bash", { command: "npm test" }));
    const [r] = s.feed(result("b1", TESTS, { stdout: TESTS, stderr: "", interrupted: false }));
    assert.equal((r?.text ?? "").split("\n").length, 40); // the log keeps the end only
    const view = input(r).view as { meter?: { label: string; done: number; total: number | null } };
    assert.deepEqual(view.meter, { label: "tests passed", done: 60, total: 60 }); // counted before the cut

    s.feed(use("b2", "Bash", { command: "ls" }));
    const [plain] = s.feed(
      result("b2", "a\nb", { stdout: "a\nb", stderr: "", interrupted: false }),
    );
    assert.ok(!("view" in input(plain))); // no known CLI: no view

    s.feed(use("r1", "Read", { file_path: "a.ts", command: "npm test" }));
    const [other] = s.feed(result("r1", TESTS));
    assert.ok(!("view" in input(other))); // only Bash's output is read as a CLI's
  }

  {
    // clip text keeps the end asked for and counts what it cut
    assert.deepEqual(clipText("a\nb\n", "tail"), { text: "a\nb\n" });
    assert.deepEqual(clipText(lines(5), "head", 2), {
      text: "line 1\nline 2",
      total_lines: 5,
      clip: "head",
    });
    assert.deepEqual(clipText(lines(5), "tail", 2), {
      text: "line 4\nline 5",
      total_lines: 5,
      clip: "tail",
    });
    const bytes = clipText(
      lines(10, () => "abcd"),
      "head",
      40,
      12,
    ); // 4 + 1 + 4 + 1 = 10, a third line does not fit
    assert.equal(bytes.text, "abcd\nabcd");
    assert.equal(bytes.total_lines, 10);
  }
});
