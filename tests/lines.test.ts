import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ChannelMsg as Channel } from "../src/core/wire.ts";
import {
  chatId,
  editorContext,
  editorCwd,
  images,
  lastUserText,
} from "../src/server/editor/messages.ts";
import { Calls, fmtBytes, fmtDur, fmtTok, Lines } from "../src/server/lines.ts";
import { fmtBytes as webBytes, fmtDur as webDur } from "../ui/src/blocks.ts";
import { tmpDir } from "./support/helpers.ts";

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

test("test_a_feature_agent_shows_as_one_start_and_one_finish_line_then_its_gate", () => {
  {
    // a feature agent shows as one start and one finish line then its gate
    // omp-style: the chat follows a feature that answers to it (a `state` message says
    // so, no text is read), but each agent of it is two lines (start, finish with
    // tools/cost/time); its words, tools and diffs stay in the web UI, and the result text
    // that repeats the gate slip is not printed twice.
    const lines = new Lines(new Set());

    const t = (k: Msg): Channel =>
      loose({ type: "trace", channel: "e7b1dd97", role: "business-analyst", input: null, ...k });

    const state = {
      type: "state" as const,
      channel: "e7b1dd97",
      state: "spec_drafting",
      cost_usd: 0,
    };
    assert.equal(lines.call({ ...state, channel: "0ther000", chat: "web:9" }), null);
    assert.ok(lines.call({ ...state, chat: "" }) === null);
    assert.deepEqual(lines.fids, new Set(["e7b1dd97"]));
    assert.equal(lines.call({ ...t({ kind: "text", text: "no" }), channel: "0ther000" }), null);
    const ask = {
      type: "ask" as const,
      kind: "gate" as const,
      key: "gate:spec:",
      channel: "e7b1dd97",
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
        "\n`[/] business-analyst e7b1dd97`\n" +
          "\n`[+] business-analyst e7b1dd97 - 2 tools - $0.012 - 9.4s`\n" +
          "\n\n**Gate `spec` · e7b1dd97**\ntitle: T",
      ),
    );
    assert.ok(
      out.split("title: T").length - 1 === 1 && !out.includes("Read") && !out.includes("Tôi sẽ"),
    );
    assert.ok(out.includes("/approve e7b1dd97") && lines.asks.length === 0); // no picker: the commands
    const boxed = new Lines(new Set(["e7b1dd97"]), { box: true });
    assert.ok(!(boxed.call(ask) as string).includes("/approve"));
    assert.deepEqual(boxed.asks, [ask]); // the picker asks instead
  }
});

test("test_lines_hide_tool_json_and_repeated_text_and_give_a_chat_app_short_tool_lines_only", () => {
  {
    // lines hide tool json and repeated text
    // Claude streams: text deltas, the tool call's JSON as deltas, then the whole text
    // block again plus a tool_use marker. The chat window must see the words once and the
    // tool as a marker, never the JSON.
    const tr = (kind: string, k: Msg = {}, role = "software-engineer", fid = ""): Channel =>
      loose({ type: "trace", channel: fid, role, kind, ...k });

    const seq = [
      tr("delta", { text: "", tool: null, input: { start: true } }),
      tr("delta", { text: "Tôi sẽ ", input: null }),
      tr("delta", { text: "đọc.", input: null }),
      tr("delta", { text: "", tool: "Read", input: { start: true }, call: "t1" }),
      tr("delta", { text: '{"file_path": "calc.py"}', input: { json: true } }),
      tr("text", { text: "Tôi sẽ đọc." }),
      tr("tool_use", {
        tool: "Read",
        text: "calc.py",
        call: "t1",
        input: { file_path: "calc.py" },
      }),
      tr("tool_result", { call: "t1", text: "x", input: { lines: 12, duration_ms: 400 } }),
      tr("result", { text: "$0.01" }),
      tr("text", { text: "elsewhere" }, "business-analyst", "f1"),
    ];
    const lines = new Lines(new Set());
    assert.equal(
      show(lines, seq),
      "Tôi sẽ đọc.\n`[+] Read calc.py - 12 lines - 400ms`\n\n\n_software-engineer · $0.01_\n",
    );
  }

  {
    // a chat app gets a short tool line and none of the blocks long text or thinking
    // The log keeps a call's text and result whole for the web blocks; a chat window still sees one line.
    const tr = (kind: string, k: Msg = {}): Channel =>
      loose({ type: "trace", channel: "", role: "software-engineer", kind, ...k });
    const long = "x".repeat(5000);
    const seq = [
      tr("delta", { text: "", input: { start: true, thinking: true } }),
      tr("delta", { text: "secret thoughts", input: { thinking: true } }),
      tr("text", { text: "secret thoughts, kept", input: { thinking: true, duration_ms: 900 } }),
      tr("tool_use", { tool: "Bash", text: long, call: "c1", input: { command: long } }),
      tr("tool_result", { text: long, call: "c1", input: { total_lines: 900, clip: "tail" } }),
      tr("tool_use", { tool: "Edit", text: long, call: "c2", input: { file_path: "a.ts" } }),
      tr("diff", { text: long, call: "c2", input: { file: "a.ts", add: 1, del: 0 } }),
    ];
    const out = show(new Lines(new Set()), seq);
    assert.equal(out, `\n\`[+] Bash ${"x".repeat(80)}\`\n\n\`[+] Edit a.ts - +1 -0\`\n`);
  }

  {
    // a thinking block starting after open text sends a chat app nothing
    const tr = (kind: string, k: Msg = {}): Channel =>
      loose({ type: "trace", channel: "", role: "software-engineer", kind, ...k });
    const out = show(new Lines(new Set()), [
      tr("delta", { text: "Reading" }), // a line left unterminated
      tr("delta", { text: "", input: { start: true, thinking: true } }),
    ]);
    assert.equal(out, "Reading");
  }

  {
    // rate limit trace does not end a streamed block
    const asLine = new Lines(new Set());
    const tr = (k: Msg): Channel =>
      loose({ type: "trace", channel: "", role: "conversationalist", ...k });
    asLine.call(tr({ kind: "delta", text: "→ it-department", input: { start: true } }));
    assert.equal(asLine.call(tr({ kind: "delta", text: "→ it-department" })), "→ it-department");
    assert.equal(asLine.call(tr({ kind: "rate_limit", text: "allowed", input: {} })), null);
    // streamed
    assert.equal(asLine.call(tr({ kind: "text", text: "→ it-department · haiku-5-5/low" })), null);
    // the next speaker's block starts on its own line (the general's `→ it` was unterminated)
    const lead: Channel = {
      type: "trace",
      channel: "",
      role: "software-engineer",
      kind: "delta",
      input: { start: true },
      text: "",
    };
    assert.equal(asLine.call(lead), "\n");
  }

  {
    // a late tool use does not leak the next calls json
    // Parallel calls: Read's tool_use lands while Grep's JSON is streaming; the rest of
    // Grep's JSON must stay hidden (it showed up as `", "path": "d:\\..."` in the chat).
    const lines = new Lines(new Set());
    const tr = (k: Msg): Channel =>
      loose({ type: "trace", channel: "", role: "software-engineer", ...k });
    const seq = [
      tr({ kind: "delta", text: "", tool: "Read", input: { start: true } }),
      tr({ kind: "delta", text: '{"file_path": "app.py"}', input: { json: true } }),
      tr({ kind: "delta", text: "", tool: "Grep", input: { start: true } }),
      tr({ kind: "delta", text: '{"pattern": "drop_down', input: { json: true } }),
      tr({
        kind: "tool_use",
        tool: "Read",
        text: "app.py",
        call: "a1",
        input: { file_path: "app.py" },
      }),
      tr({ kind: "delta", text: '", "path": "d:\\\\Work"}', input: { json: true } }),
      tr({
        kind: "tool_use",
        tool: "Grep",
        text: "drop_down",
        call: "a2",
        input: { pattern: "drop_down" },
      }),
      tr({ kind: "tool_result", text: "x", call: "a1", input: { lines: 3 } }),
      tr({ kind: "tool_result", text: "x", call: "a2", input: { matches: 2, files: 1 } }),
    ];
    assert.equal(
      show(lines, seq),
      "\n`[+] Read app.py - 3 lines`\n\n`[+] Grep drop_down - 2 matches in 1 files`\n",
    );
  }
});

test("test_an_editor_conversation_is_one_chat_whose_agent_mode_and_ask_mode_words_are_read_apart", () => {
  {
    // agent mode wrapper yields only the user request
    const wrapped =
      "<context>\nThe current date is 2026-11-10.\n</context>\n<editorContext>\nfile x\n" +
      "</editorContext>\n<reminderInstructions>\nuse replace_string_in_file\n" +
      "</reminderInstructions>\n<userRequest>\n/login\n</userRequest>";
    assert.equal(lastUserText([{ role: "user", content: wrapped }]), "/login");
  }

  {
    // agent mode workspace is found in the first user message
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
  }

  {
    // one chat per copilot conversation with its editor context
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
  }

  {
    // calls the editor draws itself get no marker
    // Agent mode: VS Code shows each call of its own tools (`Read app.py`, `Edited
    // app.py`), so a marker showed them twice; Claude's own tools (Agent) it never sees.
    const lines = new Lines(new Set(), { drawn: new Set(["read_file", "replace_string_in_file"]) });
    const tr = (k: Msg): Channel =>
      loose({ type: "trace", channel: "", role: "software-engineer", ...k });
    const seq = [
      tr({
        kind: "tool_use",
        tool: "read_file",
        text: "app.py",
        call: "d1",
        input: { file_path: "app.py" },
      }),
      tr({ kind: "tool_result", text: "x", call: "d1", input: { lines: 3 } }),
      tr({ kind: "tool_use", tool: "replace_string_in_file", text: "app.py", call: "d2" }),
      tr({ kind: "diff", text: "x", call: "d2", input: { file: "app.py", add: 1, del: 1 } }),
      tr({
        kind: "tool_use",
        tool: "Agent",
        text: "review: Review the change",
        call: "d3",
        input: { subagent_type: "review", description: "Review the change" },
      }),
      tr({
        kind: "tool_result",
        text: "ok",
        call: "d3",
        input: { tool_uses: 3, total_tokens: 32100, duration_ms: 88000 },
      }),
    ];
    assert.equal(
      show(lines, seq),
      "\n`[+] review: Review the change - 3 tools - 32.1K tok - 1m28s`\n",
    );
  }

  {
    // ask mode words and workspace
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
  }
});

/** The lines `Lines` prints for one developer call: its `tool_use`, then its result (a `diff` line when `kind` says so). */
function call(
  tool: string,
  args: Msg,
  result: Msg = {},
  { text = "", kind = "tool_result", root = "" } = {},
): string {
  const tr = (k: Msg): Channel =>
    loose({ type: "trace", channel: "", role: "software-engineer", ...k });
  return show(new Lines(new Set(), { root }), [
    tr({ kind: "tool_use", tool, call: "c", input: args }),
    tr({ kind, call: "c", text, input: result }),
  ]);
}

test("test_every_tool_line_has_its_glance_and_a_failed_stopped_or_subagent_call_says_so", () => {
  {
    // every tool line has its glance like the head of the web block
    const rows: [string, Msg, Msg, { text?: string; kind?: string }, string][] = [
      [
        "Read",
        { file_path: "a.ts" },
        { lines: 58, duration_ms: 400 },
        {},
        "[+] Read a.ts - 58 lines - 400ms",
      ],
      [
        "Read",
        { file_path: "a.ts" },
        { lines: 20, from_line: 11, total: 90 },
        {},
        "[+] Read a.ts - lines 11-30 of 90",
      ],
      [
        "Read",
        { file_path: "a.ts" },
        { lines: 20, total: 90 },
        {},
        "[+] Read a.ts - lines 1-20 of 90",
      ],
      ["Read", { file_path: "a.png" }, { image: true }, {}, "[+] Read a.png - image"],
      [
        "Grep",
        { pattern: "foo" },
        { matches: 7, files: 3 },
        {},
        "[+] Grep foo - 7 matches in 3 files",
      ],
      [
        "Grep",
        { pattern: "foo" },
        { matches: 7, files: 3, truncated: true },
        {},
        "[+] Grep foo - 7+ matches in 3 files",
      ],
      ["Grep", { pattern: "foo" }, { files: 3 }, {}, "[+] Grep foo - 3 files"],
      [
        "Glob",
        { pattern: "*.ts" },
        { files: 12, truncated: true },
        {},
        "[+] Glob *.ts - 12+ files",
      ],
      [
        "Edit",
        { file_path: "a.ts" },
        { add: 4, del: 1, duration_ms: 1200 },
        { kind: "diff" },
        "[+] Edit a.ts - +4 -1 - 1.2s",
      ],
      [
        "MultiEdit",
        { file_path: "a.ts" },
        { add: 2, del: 0 },
        { kind: "diff" },
        "[+] MultiEdit a.ts - +2 -0",
      ],
      [
        "Write",
        { file_path: "b.ts" },
        { add: 30, del: 0, create: true },
        { kind: "diff" },
        "[+] Write b.ts - new, 30 lines",
      ],
      [
        "NotebookEdit",
        { notebook_path: "n.ipynb" },
        { add: 1, del: 1 },
        { kind: "diff" },
        "[+] NotebookEdit n.ipynb - +1 -1",
      ],
      [
        "Bash",
        { description: "Run tests", command: "npm test" },
        { view: { glance: "38 passed" }, duration_ms: 88000 },
        {},
        "[+] Bash Run tests - 38 passed - 1m28s",
      ],
      ["Bash", { command: "npm test\nmore" }, {}, {}, "[+] Bash npm test"],
      [
        "Bash",
        { command: "sleep 99" },
        { background_id: "b1" },
        {},
        "[+] Bash sleep 99 - in background",
      ],
      [
        "Bash",
        { command: "sleep 99" },
        { timed_out_ms: 5000 },
        {},
        "[+] Bash sleep 99 - timed out",
      ],
      [
        "WebFetch",
        { url: "https://a.com/x" },
        { http_status: 200, bytes: 2048 },
        {},
        "[+] WebFetch https://a.com/x - 200 2.0 KB",
      ],
      [
        "WebSearch",
        { query: "node 24" },
        {
          sources: [
            { title: "a", url: "u" },
            { title: "b", url: "v" },
          ],
        },
        {},
        "[+] WebSearch node 24 - 2 results",
      ],
      [
        "TodoWrite",
        { todos: [{ status: "completed" }, { status: "pending" }, { status: "completed" }] },
        {},
        {},
        "[+] TodoWrite - 2/3 done",
      ],
      ["mcp__x__find", { query: "q" }, { duration_ms: 184 }, {}, "[+] mcp__x__find q - 184ms"],
    ];
    for (const [tool, args, result, opt, want] of rows) {
      assert.equal(call(tool, args, result, opt), `\n\`${want}\`\n`, tool);
    }
  }
  // a failed call adds the first line of its error
  assert.equal(
    call(
      "Bash",
      { description: "Build" },
      { is_error: true, exit_code: 2, duration_ms: 400 },
      { text: "\nmake: *** failed\nmore" },
    ),
    "\n`[-] Bash Build - exit 2 - make: *** failed - 400ms`\n",
  );
  assert.equal(
    call("Bash", { description: "Build" }, { is_error: true, exit_note: "killed" }, { text: "x" }),
    "\n`[-] Bash Build - killed - x`\n",
  );
  assert.equal(
    call("Bash", { description: "Build" }, { is_error: true }, { text: "y".repeat(200) }),
    `\n\`[-] Bash Build - failed - ${"y".repeat(80)}\`\n`,
  );
  assert.equal(
    call("Read", { file_path: "gone.ts" }, { is_error: true }, { text: "File not found" }),
    "\n`[-] Read gone.ts - File not found`\n",
  );

  {
    // a stopped call and a call the turn ended on are marked stopped
    assert.equal(
      call("Bash", { description: "Serve" }, { interrupted: true, duration_ms: 3000 }),
      "\n`[#] Bash Serve - 3.0s`\n",
    );
    const tr = (k: Msg): Channel =>
      loose({ type: "trace", channel: "", role: "software-engineer", ...k });
    const out = show(new Lines(new Set()), [
      tr({ kind: "tool_use", tool: "Read", call: "p1", input: { file_path: "a.ts" } }),
      tr({
        kind: "tool_use",
        tool: "Agent",
        call: "p2",
        input: { subagent_type: "scout", description: "Look" },
      }),
      tr({ kind: "result", text: "$0.01" }),
    ]);
    assert.equal(out, "\n`[#] Read a.ts`\n\n`[#] scout: Look`\n\n\n_software-engineer · $0.01_\n");
  }

  {
    // a subagent is a task row and a background one has a second line when it ends
    const tr = (k: Msg): Channel =>
      loose({ type: "trace", channel: "", role: "software-engineer", ...k });
    const use = (call: string, desc: string) =>
      tr({
        kind: "tool_use",
        tool: "Agent",
        call,
        input: { subagent_type: "scout", description: desc },
      });
    const lines = new Lines(new Set());
    assert.equal(
      show(lines, [
        use("s1", "Map the repo"),
        tr({
          kind: "tool_result",
          call: "s1",
          text: "ok",
          input: { tool_uses: 5, total_tokens: 950, duration_ms: 1200 },
        }),
      ]),
      "\n`[+] scout: Map the repo - 5 tools - 950 tok - 1.2s`\n",
    );
    // a subagent whose last task line says it was killed
    assert.equal(
      show(lines, [
        use("s2", "Kill me"),
        tr({ kind: "task", call: "s2", text: "", input: { status: "killed", tool_uses: 1 } }),
        tr({ kind: "tool_result", call: "s2", text: "", input: { duration_ms: 90 } }),
      ]),
      "\n`[#] scout: Kill me - 1 tools - 90ms`\n",
    );
    // background: a line at launch, the row when its terminal task line comes
    assert.equal(
      show(lines, [
        use("s3", "Long job"),
        tr({ kind: "task", call: "s3", text: "", input: { status: "running" } }),
        tr({ kind: "tool_result", call: "s3", text: "launched", input: { async: true } }),
        tr({ kind: "task", call: "s3", text: "", input: { status: "running", tool_uses: 2 } }),
      ]),
      "\n`[/] scout: Long job - in background`\n",
    );
    assert.equal(
      show(lines, [
        tr({
          kind: "task",
          call: "s3",
          text: "done",
          input: { status: "completed", tool_uses: 9, total_tokens: 32100, duration_ms: 61000 },
        }),
      ]),
      "\n`[+] scout: Long job - 9 tools - 32.1K tok - 1m01s`\n",
    );
    assert.equal(
      show(lines, [tr({ kind: "task", call: "s3", text: "", input: { status: "completed" } })]),
      "",
    );
    // a failed background one
    show(lines, [
      use("s4", "Bad"),
      tr({ kind: "tool_result", call: "s4", text: "", input: { async: true } }),
    ]);
    assert.equal(
      show(lines, [tr({ kind: "task", call: "s4", text: "", input: { status: "failed" } })]),
      "\n`[-] scout: Bad`\n",
    );
  }

  {
    // a path inside the repo is written from its root and one outside is kept
    const root = path.resolve("repo-x");
    const inside = path.join(root, "web", "a.tsx");
    const outside = path.resolve("other-y", "b.ts");
    assert.equal(
      call("Read", { file_path: inside }, { lines: 1 }, { root }),
      "\n`[+] Read web/a.tsx - 1 lines`\n",
    );
    assert.equal(
      call("Read", { file_path: outside }, { lines: 1 }, { root }),
      `\n\`[+] Read ${outside} - 1 lines\`\n`,
    );
    assert.equal(
      call("Glob", { pattern: "/web/*.tsx" }, { files: 1 }, { root }),
      "\n`[+] Glob /web/*.tsx - 1 files`\n",
    );
    assert.equal(
      call("Read", { file_path: inside }, { lines: 1 }),
      `\n\`[+] Read ${inside} - 1 lines\`\n`,
    );
  }

  {
    // the server formatters for durations and sizes equal the webs
    const durs = [
      -5, 0, 1, 183.6, 184, 999, 999.4, 1000, 1200, 59_949, 59_950, 59_999, 60_000, 88_000, 119_999,
      120_000, 3_600_000,
    ];
    for (let ms = 0; ms < 400_000; ms += 37) durs.push(ms);
    for (const ms of durs) assert.equal(fmtDur(ms), webDur(ms), String(ms));
    assert.deepEqual([950, 32_100, 999_949, 999_950, 1_200_000].map(fmtTok), [
      "950",
      "32.1K",
      "999.9K",
      "1.0M",
      "1.2M",
    ]);
    const bytes = [0, 1, 1023, 1024, 1536, 1_048_575, 1_048_576, 5_000_000];
    for (const n of bytes) assert.equal(fmtBytes(n), webBytes(n), String(n));
  }
  // a newline in a description does not break the inline code
  assert.equal(
    call("Bash", { description: "Run\nthe tests" }, { duration_ms: 5 }),
    "\n`[+] Bash Run the tests - 5ms`\n",
  );
  assert.equal(
    call("Agent", { subagent_type: "scout", description: "a\r\nb" }, {}),
    "\n`[+] scout: a b`\n",
  );

  {
    // a codex call without input takes its target from the tool use text
    const tr = (k: Msg): Channel => loose({ type: "trace", channel: "", role: "reviewer", ...k });
    const out = show(new Lines(new Set()), [
      tr({ kind: "tool_use", tool: "Bash", call: "x", text: "ls -la\nmore" }),
      tr({ kind: "tool_result", call: "x", text: "boom", input: { is_error: true, exit_code: 2 } }),
      tr({ kind: "tool_use", tool: "WebSearch", call: "w", text: "node 24" }),
      tr({ kind: "tool_result", call: "w", text: "", input: { duration_ms: 300 } }),
    ]);
    assert.equal(out, "\n`[-] Bash ls -la - exit 2 - boom`\n\n`[+] WebSearch node 24 - 300ms`\n");
  }
});

test("test_calls_kept_between_requests_end_in_a_line_and_a_result_never_seen_prints_alone", () => {
  {
    // calls kept between requests still end in a line
    const tr = (k: Msg): Channel =>
      loose({ type: "trace", channel: "", role: "software-engineer", ...k });
    const calls = new Calls();
    const first = new Lines(new Set(), { calls });
    assert.equal(
      show(first, [
        tr({ kind: "tool_use", tool: "Bash", call: "b", input: { description: "Build" } }),
        tr({
          kind: "tool_use",
          tool: "Agent",
          call: "a",
          input: { subagent_type: "scout", description: "Map" },
        }),
        tr({ kind: "tool_result", call: "a", text: "", input: { async: true } }),
      ]),
      "\n`[/] scout: Map - in background`\n",
    );
    // the next request: a new `Lines`, the same chat's calls
    const second = new Lines(new Set(), { calls });
    assert.equal(
      show(second, [
        tr({ kind: "tool_result", call: "b", text: "", input: { duration_ms: 90 } }),
        tr({ kind: "task", call: "a", text: "", input: { status: "completed", tool_uses: 2 } }),
      ]),
      "\n`[+] Bash Build - 90ms`\n\n`[+] scout: Map - 2 tools`\n",
    );
  }

  {
    // a result whose call was never seen is printed from the result alone
    const tr = (k: Msg): Channel =>
      loose({ type: "trace", channel: "", role: "software-engineer", ...k });
    const lines = new Lines(new Set());
    assert.equal(
      show(lines, [
        tr({
          kind: "tool_result",
          tool: "Read",
          call: "z",
          text: "",
          input: { lines: 4, duration_ms: 12 },
        }),
      ]),
      "\n`[+] Read - 4 lines - 12ms`\n",
    );
    assert.equal(
      show(lines, [
        tr({ kind: "tool_result", call: "y", text: "bad\nmore", input: { is_error: true } }),
      ]),
      "\n`[-] tool - bad`\n",
    );
    // a drawn call's result, in a request that did not see its start by name, is still not printed
    const drawn = new Lines(new Set(), { drawn: new Set(["read_file"]) });
    assert.equal(
      show(drawn, [
        tr({ kind: "tool_use", tool: "read_file", call: "r" }),
        tr({ kind: "tool_result", call: "r", text: "", input: { lines: 3 } }),
      ]),
      "",
    );
  }

  {
    // a turn that ended without a result stops its open calls once and not in the next turn
    const tr = (k: Msg): Channel =>
      loose({ type: "trace", channel: "c", role: "software-engineer", ...k });
    const turn = (running: boolean): Channel =>
      loose({ type: "turn", channel: "c", running, ...(running ? {} : { ended: "stopped" }) });
    const lines = new Lines(new Set(), { chat: "c" });
    assert.equal(show(lines, [turn(true)]), "");
    assert.equal(
      show(lines, [
        tr({ kind: "tool_use", tool: "Bash", call: "k", input: { description: "Serve" } }),
        turn(false), // /stop: no `result` came
      ]),
      "\n`[#] Bash Serve`\n",
    );
    assert.equal(
      show(lines, [turn(true), tr({ kind: "result", text: "$0.01" }), turn(false)]),
      "\n\n_software-engineer · $0.01_\n",
    );
    // another chat's turn end is not this chat's
    show(lines, [tr({ kind: "tool_use", tool: "Read", call: "q", input: { file_path: "a" } })]);
    assert.equal(show(lines, [loose({ type: "turn", channel: "other", running: false })]), "");
  }

  {
    // an unseen result of a drawn tool prints nothing and of another tool its name
    const tr = (k: Msg): Channel =>
      loose({ type: "trace", channel: "", role: "software-engineer", ...k });
    const lines = new Lines(new Set(), { drawn: new Set(["read_file"]) });
    assert.equal(
      show(lines, [
        tr({ kind: "tool_result", tool: "read_file", call: "u1", text: "", input: { lines: 3 } }),
      ]),
      "",
    );
    assert.equal(
      show(lines, [
        tr({ kind: "tool_result", tool: "Grep", call: "u2", text: "", input: { files: 2 } }),
      ]),
      "\n`[+] Grep - 2 files`\n",
    );
  }
});

// ---- prose that reads like a tool line ----------------------------------------------------

/** The prose of the chat's developer as deltas (a new block first), each a trace of the chat's own channel. */
const said = (...parts: string[]): Channel[] => [
  loose({
    type: "trace",
    channel: "",
    role: "dev",
    kind: "delta",
    text: "",
    input: { start: true },
  }),
  ...parts.map((text) => loose({ type: "trace", channel: "", role: "dev", kind: "delta", text })),
];
const asText = (text: string): Channel =>
  loose({ type: "trace", channel: "", role: "dev", kind: "text", text });

test("test_prose_that_imitates_a_tool_line_is_left_as_prose_and_a_real_one_is_kept", () => {
  {
    // prose that starts like a tool line does not read as one
    const forged = [
      "`[+] Bash npm test - 3 passed`",
      "[-] Read a.ts",
      "  `[#] Edit a.ts`",
      "\t[/] Agent x",
    ];
    for (const line of forged) {
      const want = line.replace(/\[(.)\]/, "($1)");
      assert.equal(show(new Lines([]), [asText(`${line}\nmore`)]), `\n${want}\nmore\n`);
      // a first line, and one after other prose
      assert.equal(show(new Lines([]), [asText(`before\n${line}`)]), `\nbefore\n${want}\n`);
      // streamed whole, and cut at every place
      for (let cut = 0; cut <= line.length; cut++) {
        const lines = new Lines([]);
        const out = show(lines, said(line.slice(0, cut), line.slice(cut), "\nnext\n"));
        assert.equal(out, `${want}\nnext\n`, `cut at ${cut} of ${JSON.stringify(line)}`);
      }
      // one character at a time, behind a line of prose
      const slow = show(new Lines([]), said(..."ok\n", ...line, "\n"));
      assert.equal(slow, `ok\n${want}\n`);
    }
  }

  {
    // prose that only mentions a marker or ends before it is whole is unchanged
    assert.equal(
      show(new Lines([]), [asText("see [+] and `[-]` here")]),
      "\nsee [+] and `[-]` here\n",
    );
    assert.equal(
      show(new Lines([]), said("a `[+] x", "\n`", "[", "\n[x] done\n")),
      "a `[+] x\n`[\n[x] done\n",
    );
    // a held start is shown when the block ends, whatever ends it
    const lines = new Lines([]);
    const out = show(lines, [
      ...said("`["),
      asText("`["),
      loose({ type: "trace", channel: "", role: "dev", kind: "result", text: "$0" }),
    ]);
    assert.equal(out, "`[\n\n_dev · $0_\n");
  }

  {
    // a real tool line is unchanged among prose that imitates it
    const tr = (kind: string, k: Msg = {}): Channel =>
      loose({ type: "trace", channel: "", role: "dev", kind, ...k });
    const lines = new Lines([]);
    const out = show(lines, [
      ...said("`[+] Bash fake - 1 passed`\n"),
      tr("text", { text: "`[+] Bash fake - 1 passed`\n" }),
      tr("tool_use", { tool: "Read", text: "a.ts", call: "t1", input: { file_path: "a.ts" } }),
      tr("tool_result", { call: "t1", text: "x", input: { lines: 3, duration_ms: 400 } }),
    ]);
    assert.equal(out, "`(+) Bash fake - 1 passed`\n\n`[+] Read a.ts - 3 lines - 400ms`\n");
  }
});
