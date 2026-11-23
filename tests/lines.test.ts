import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  chatId,
  editorContext,
  editorCwd,
  images,
  lastUserText,
} from "../src/ui/editor_messages.ts";
import { Lines } from "../src/ui/lines.ts";
import type { ChannelMsg as Channel } from "../src/wire.ts";
import { tmpDir } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: messages are JSON, as the editor sends them
type Msg = Record<string, any>;

/** A message written loosely, as a test does: keeping its shape is the test's job. */
const loose = (m: Msg): Channel => m as Channel;

/** What a `Lines` shows for a sequence of messages (the non-null results, joined). */
function show(lines: Lines, seq: Channel[]): string {
  return seq
    .map((m) => lines.call(m))
    .filter((s) => s !== null)
    .join("");
}

test("test_lines_hide_tool_json_and_repeated_text", () => {
  // Claude streams: text deltas, the tool call's JSON as deltas, then the whole text
  // block again plus a tool_use marker. The chat window must see the words once and the
  // tool as a marker, never the JSON.
  const tr = (kind: string, k: Msg = {}, role = "software-engineer", fid = ""): Channel =>
    loose({ type: "trace", feature_id: fid, role, kind, ...k });

  const seq = [
    tr("delta", { text: "", tool: null, input: { start: true } }),
    tr("delta", { text: "Tôi sẽ ", input: null }),
    tr("delta", { text: "đọc.", input: null }),
    tr("delta", { text: "", tool: "Read", input: { start: true }, call: "t1" }),
    tr("delta", { text: '{"file_path": "calc.py"}', input: { json: true } }),
    tr("text", { text: "Tôi sẽ đọc." }),
    tr("tool_use", { tool: "Read", text: "calc.py" }),
    tr("result", { text: "$0.01" }),
    tr("text", { text: "elsewhere" }, "business-analyst", "f1"),
  ];
  const lines = new Lines(new Set());
  assert.equal(
    show(lines, seq),
    "Tôi sẽ đọc.\n`⌁ Read calc.py`\n\n\n_software-engineer · $0.01_\n",
  );
});

test("test_a_chat_app_gets_a_short_tool_line_and_none_of_the_blocks_long_text_or_thinking", () => {
  // The log keeps a call's text and result whole for the web blocks; a chat window still sees one line.
  const tr = (kind: string, k: Msg = {}): Channel =>
    loose({ type: "trace", feature_id: "", role: "software-engineer", kind, ...k });
  const long = "x".repeat(5000);
  const seq = [
    tr("delta", { text: "", input: { start: true, thinking: true } }),
    tr("delta", { text: "secret thoughts", input: { thinking: true } }),
    tr("text", { text: "secret thoughts, kept", input: { thinking: true, duration_ms: 900 } }),
    tr("tool_use", { tool: "Bash", text: long, call: "c1" }),
    tr("tool_result", { text: long, call: "c1", input: { total_lines: 900, clip: "tail" } }),
    tr("diff", { text: long, call: "c2", input: { file: "a.ts", add: 1, del: 0 } }),
  ];
  const out = show(new Lines(new Set()), seq);
  assert.equal(out, `\n\`⌁ Bash ${"x".repeat(400)}\`\n`);
});

test("test_a_thinking_block_starting_after_open_text_sends_a_chat_app_nothing", () => {
  const tr = (kind: string, k: Msg = {}): Channel =>
    loose({ type: "trace", feature_id: "", role: "software-engineer", kind, ...k });
  const out = show(new Lines(new Set()), [
    tr("delta", { text: "Reading" }), // a line left unterminated
    tr("delta", { text: "", input: { start: true, thinking: true } }),
  ]);
  assert.equal(out, "Reading");
});

test("test_a_feature_agent_shows_as_one_start_and_one_finish_line_then_its_gate", () => {
  // omp-style: the chat follows a feature that answers to it (a `state` message says
  // so, no text is read), but each agent of it is two lines (start, finish with
  // tools/cost/time); its words, tools and diffs stay in the web UI, and the result text
  // that repeats the gate slip is not printed twice.
  const lines = new Lines(new Set());

  const t = (k: Msg): Channel =>
    loose({ type: "trace", feature_id: "e7b1dd97", role: "business-analyst", input: null, ...k });

  const state = {
    type: "state" as const,
    feature_id: "e7b1dd97",
    state: "spec_drafting",
    cost_usd: 0,
  };
  assert.equal(lines.call({ ...state, feature_id: "0ther000", chat: "web:9" }), null);
  assert.ok(lines.call({ ...state, chat: "" }) === null);
  assert.deepEqual(lines.fids, new Set(["e7b1dd97"]));
  assert.equal(lines.call({ ...t({ kind: "text", text: "no" }), feature_id: "0ther000" }), null);
  const ask = {
    type: "ask" as const,
    feature_id: "e7b1dd97",
    gate: "spec",
    text: "title: T",
    task_id: null,
  };
  const seq = [
    t({ kind: "delta", text: "", input: { start: true } }),
    t({ kind: "delta", text: "Tôi sẽ đọc repo." }),
    t({ kind: "text", text: "Tôi sẽ đọc repo." }),
    t({ kind: "tool_use", tool: "Read", text: "calc.py" }),
    t({ kind: "tool_result", text: "def add(): ..." }),
    t({ kind: "tool_use", tool: "Glob", text: "*.py" }),
    t({ kind: "result", text: "title: T", input: { cost_usd: 0.012, duration_ms: 9400 } }),
    ask,
  ];
  const out = show(lines, seq);
  assert.ok(
    out.startsWith(
      "\n▸ **business-analyst** · e7b1dd97\n" +
        "✓ business-analyst · e7b1dd97 · 2 tools · $0.012 · 9s\n" +
        "\n\n**Gate `spec` · e7b1dd97**\ntitle: T",
    ),
  );
  assert.ok(
    out.split("title: T").length - 1 === 1 && !out.includes("Read") && !out.includes("Tôi sẽ"),
  );
  assert.ok(out.includes("/approve e7b1dd97") && lines.asks.length === 0); // no picker: the commands
  const boxed = new Lines(new Set(["e7b1dd97"]), "", true);
  assert.ok(!(boxed.call(ask) as string).includes("/approve"));
  assert.deepEqual(boxed.asks, [ask]); // the picker asks instead
});

test("test_rate_limit_trace_does_not_end_a_streamed_block", () => {
  const asLine = new Lines(new Set());
  const tr = (k: Msg): Channel =>
    loose({ type: "trace", feature_id: "", role: "conversationalist", ...k });
  asLine.call(tr({ kind: "delta", text: "→ it-department", input: { start: true } }));
  assert.equal(asLine.call(tr({ kind: "delta", text: "→ it-department" })), "→ it-department");
  assert.equal(asLine.call(tr({ kind: "rate_limit", text: "allowed", input: {} })), null);
  // streamed
  assert.equal(asLine.call(tr({ kind: "text", text: "→ it-department · haiku-5-5/low" })), null);
  // the next speaker's block starts on its own line (the general's `→ it` was unterminated)
  const lead: Channel = {
    type: "trace",
    feature_id: "",
    role: "software-engineer",
    kind: "delta",
    input: { start: true },
    text: "",
  };
  assert.equal(asLine.call(lead), "\n");
});

test("test_agent_mode_wrapper_yields_only_the_user_request", () => {
  const wrapped =
    "<context>\nThe current date is 2026-11-10.\n</context>\n<editorContext>\nfile x\n" +
    "</editorContext>\n<reminderInstructions>\nuse replace_string_in_file\n" +
    "</reminderInstructions>\n<userRequest>\n/login\n</userRequest>";
  assert.equal(lastUserText([{ role: "user", content: wrapped }]), "/login");
});

test("test_agent_mode_workspace_is_found_in_the_first_user_message", () => {
  const dir = realpathSync.native(tmpDir());
  const info = `<workspace_info>\nI am working in a workspace with the following folders:\n- ${dir} `;
  const msgs = [
    { role: "system", content: "You are an expert AI programming assistant" },
    { role: "user", content: [{ type: "text", text: info }] },
    { role: "user", content: "<userRequest>xoá hàm</userRequest>" },
  ];
  assert.equal(editorCwd(msgs), dir);
  // A company server takes the folder as written: it is on the user's machine, not here.
  const there = [{ role: "user", content: info.replace(dir, "/home/dev/app") }];
  assert.ok(editorCwd(there) === null && editorCwd(there, [], true) === "/home/dev/app");
});

test("test_one_chat_per_copilot_conversation_with_its_editor_context", () => {
  // Copilot sends no conversation id: the first request names the chat, so later turns
  // of one conversation share it and a new conversation gets its own. The open file,
  // selection and attachments reach the developer; Copilot's own reminders do not.
  const dir = tmpDir();
  const ask = (text: string): Msg => {
    const ctx = "<editorContext>\nThe user's current file is app.py.\n</editorContext>";
    const noise = "<reminderInstructions>\nuse replace_string_in_file\n</reminderInstructions>";
    return { role: "user", content: `${ctx}\n${noise}\n<userRequest>${text}</userRequest>` };
  };

  const info = { role: "user", content: "<workspace_info>folders</workspace_info>" };
  const first = [info, ask("xoá hide_name")];
  const later = [...first, { role: "assistant", content: "done" }, ask("thêm test")];
  const other = [info, ask("đổi tên greet")];
  assert.equal(chatId(first, dir), chatId(later, dir));
  assert.notEqual(chatId(later, dir), chatId(other, dir));
  assert.notEqual(chatId(first, dir), chatId(first, path.join(dir, "x"))); // per workspace
  assert.equal(
    editorContext(later),
    "<editorContext>\nThe user's current file is app.py.\n</editorContext>",
  );

  const png = { type: "image_url", image_url: { url: "data:image/png;base64,iVBOR" } };
  const web = { type: "image_url", image_url: { url: "https://example.com/a.png" } };
  const msg = { role: "user", content: [{ type: "text", text: "lỗi này" }, png, web] };
  const [img, ...rest] = images([msg]);
  assert.equal(rest.length, 0);
  assert.deepEqual([img.media_type, img.data], ["image/png", "iVBOR"]);
});

test("test_a_late_tool_use_does_not_leak_the_next_calls_json", () => {
  // Parallel calls: Read's tool_use lands while Grep's JSON is streaming; the rest of
  // Grep's JSON must stay hidden (it showed up as `", "path": "d:\\..."` in the chat).
  const lines = new Lines(new Set());
  const tr = (k: Msg): Channel =>
    loose({ type: "trace", feature_id: "", role: "software-engineer", ...k });
  const seq = [
    tr({ kind: "delta", text: "", tool: "Read", input: { start: true } }),
    tr({ kind: "delta", text: '{"file_path": "app.py"}', input: { json: true } }),
    tr({ kind: "delta", text: "", tool: "Grep", input: { start: true } }),
    tr({ kind: "delta", text: '{"pattern": "drop_down', input: { json: true } }),
    tr({ kind: "tool_use", tool: "Read", text: "app.py" }),
    tr({ kind: "delta", text: '", "path": "d:\\\\Work"}', input: { json: true } }),
    tr({ kind: "tool_use", tool: "Grep", text: "drop_down" }),
  ];
  assert.equal(show(lines, seq), "\n`⌁ Read app.py`\n\n`⌁ Grep drop_down`\n");
});

test("test_calls_the_editor_draws_itself_get_no_marker", () => {
  // Agent mode: VS Code shows each call of its own tools (`Read app.py`, `Edited
  // app.py`), so a marker showed them twice; Claude's own tools (Agent) it never sees.
  const lines = new Lines(new Set(), "", false, new Set(["read_file", "replace_string_in_file"]));
  const tr = (k: Msg): Channel =>
    loose({ type: "trace", feature_id: "", role: "software-engineer", ...k });
  const seq = [
    tr({ kind: "tool_use", tool: "read_file", text: "app.py" }),
    tr({ kind: "tool_use", tool: "replace_string_in_file", text: "app.py" }),
    tr({ kind: "tool_use", tool: "Agent", text: "review: Review the change" }),
  ];
  assert.equal(show(lines, seq), "\n`⌁ Agent review: Review the change`\n");
});

test("test_ask_mode_words_and_workspace", () => {
  // Ask mode wraps the words in <prompt> next to <attachments>, and may name no
  // workspace: the known repo holding an attached file is the one.
  const base = realpathSync.native(tmpDir());
  const repo = path.join(base, "isolated");
  const other = path.join(base, "default");
  const att =
    `<attachments>\n<attachment id="file:app.py">\n# filepath: ${repo}\\app.py\n` +
    "</attachment>\n</attachments>";
  const msgs = [
    { role: "system", content: "You are Copilot." },
    { role: "user", content: `${att}\n<prompt>\nxoá hàm này\n</prompt>` },
  ];
  assert.equal(lastUserText(msgs), "xoá hàm này");
  assert.equal(editorCwd(msgs, [other, repo]), repo);
  assert.equal(editorCwd(msgs, [other]), null); // unknown: the default project
});
