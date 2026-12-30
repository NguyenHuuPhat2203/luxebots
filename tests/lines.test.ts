import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ChannelMessage as Channel } from "../src/core/wire.ts";
import {
  chatId,
  editorContext,
  editorCwd,
  images,
  lastUserText,
} from "../src/server/editor/messages.ts";
import {
  ChatTranscriber,
  formatBytes,
  formatDuration,
  formatTokens,
  OpenToolCalls,
} from "../src/server/lines.ts";
import { formatBytes as webBytes, formatDuration as webDuration } from "../ui/src/blocks.ts";
import { temporaryFolder } from "./support/helpers.ts";

type LooseMessage = Record<string, unknown>;

const loose = (message: LooseMessage): Channel => message as Channel;

const traceLine = (fields: LooseMessage): Channel =>
  loose({ type: "trace", channel: "", role: "software-engineer", ...fields });

function show(lines: ChatTranscriber, messages: Channel[]): string {
  return messages
    .map((message) => lines.textOf(message))
    .filter((shown) => shown !== null)
    .join("");
}

function checkAFeatureAgentShowsAsStartFinishAndGate(): void {
  const lines = new ChatTranscriber(new Set());

  const analystLine = (fields: LooseMessage): Channel =>
    traceLine({ channel: "e7b1dd97", role: "business-analyst", input: null, ...fields });

  const state = {
    type: "state" as const,
    channel: "e7b1dd97",
    state: "spec_drafting",
    costUsd: 0,
  };
  assert.equal(lines.textOf({ ...state, channel: "0ther000", chat: "web:9" }), null);
  assert.ok(lines.textOf({ ...state, chat: "" }) === null);
  assert.deepEqual(lines.featureIds, new Set(["e7b1dd97"]));
  assert.equal(
    lines.textOf({ ...analystLine({ kind: "text", text: "no" }), channel: "0ther000" }),
    null,
  );
  const ask = {
    type: "ask" as const,
    kind: "gate" as const,
    key: "gate:spec:",
    channel: "e7b1dd97",
    gate: "spec",
    text: "title: T",
    taskId: null,
  };
  const messages = [
    analystLine({ kind: "delta", text: "", input: { start: true } }),
    analystLine({ kind: "delta", text: "Tôi sẽ đọc repo." }),
    analystLine({ kind: "text", text: "Tôi sẽ đọc repo." }),
    analystLine({ kind: "tool_use", tool: "Read", text: "calc.py" }),
    analystLine({ kind: "tool_result", text: "def add(): ..." }),
    analystLine({ kind: "tool_use", tool: "Glob", text: "*.py" }),
    analystLine({ kind: "result", text: "title: T", input: { costUsd: 0.012, durationMs: 9400 } }),
    ask,
  ];
  const out = show(lines, messages);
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
  assert.ok(out.includes("/approve e7b1dd97") && lines.asks.length === 0);
  const boxed = new ChatTranscriber(new Set(["e7b1dd97"]), { box: true });
  assert.ok(!(boxed.textOf(ask) as string).includes("/approve"));
  assert.deepEqual(boxed.asks, [ask]);
}

test("test_a_feature_agent_shows_as_one_start_and_one_finish_line_then_its_gate", (): void => {
  checkAFeatureAgentShowsAsStartFinishAndGate();
});

function checkToolJsonAndRepeatedTextAreHidden(): void {
  const messages = [
    traceLine({ kind: "delta", text: "", tool: null, input: { start: true } }),
    traceLine({ kind: "delta", text: "Tôi sẽ ", input: null }),
    traceLine({ kind: "delta", text: "đọc.", input: null }),
    traceLine({ kind: "delta", text: "", tool: "Read", input: { start: true }, call: "t1" }),
    traceLine({ kind: "delta", text: '{"file_path": "calc.py"}', input: { json: true } }),
    traceLine({ kind: "text", text: "Tôi sẽ đọc." }),
    traceLine({
      kind: "tool_use",
      tool: "Read",
      text: "calc.py",
      call: "t1",
      input: { file_path: "calc.py" },
    }),
    traceLine({
      kind: "tool_result",
      call: "t1",
      text: "x",
      input: { lines: 12, durationMs: 400 },
    }),
    traceLine({ kind: "result", text: "$0.01" }),
    traceLine({ kind: "text", text: "elsewhere", role: "business-analyst", channel: "f1" }),
  ];
  const lines = new ChatTranscriber(new Set());
  assert.equal(
    show(lines, messages),
    "Tôi sẽ đọc.\n`[+] Read calc.py - 12 lines - 400ms`\n\n\n_software-engineer · $0.01_\n",
  );
}

function checkAChatAppGetsShortToolLinesOnly(): void {
  const long = "x".repeat(5000);
  const messages = [
    traceLine({ kind: "delta", text: "", input: { start: true, thinking: true } }),
    traceLine({ kind: "delta", text: "secret thoughts", input: { thinking: true } }),
    traceLine({
      kind: "text",
      text: "secret thoughts, kept",
      input: { thinking: true, durationMs: 900 },
    }),
    traceLine({ kind: "tool_use", tool: "Bash", text: long, call: "c1", input: { command: long } }),
    traceLine({
      kind: "tool_result",
      text: long,
      call: "c1",
      input: { totalLines: 900, clip: "tail" },
    }),
    traceLine({
      kind: "tool_use",
      tool: "Edit",
      text: long,
      call: "c2",
      input: { file_path: "a.ts" },
    }),
    traceLine({ kind: "diff", text: long, call: "c2", input: { file: "a.ts", add: 1, del: 0 } }),
  ];
  const out = show(new ChatTranscriber(new Set()), messages);
  assert.equal(out, `\n\`[+] Bash ${"x".repeat(80)}\`\n\n\`[+] Edit a.ts - +1 -0\`\n`);
}

function checkThinkingAfterOpenTextSendsNothing(): void {
  const out = show(new ChatTranscriber(new Set()), [
    traceLine({ kind: "delta", text: "Reading" }),
    traceLine({ kind: "delta", text: "", input: { start: true, thinking: true } }),
  ]);
  assert.equal(out, "Reading");
}

function checkARateLimitDoesNotEndAStreamedBlock(): void {
  const asLine = new ChatTranscriber(new Set());
  const routerLine = (fields: LooseMessage): Channel =>
    traceLine({ role: "conversationalist", ...fields });
  asLine.textOf(routerLine({ kind: "delta", text: "→ it-department", input: { start: true } }));
  assert.equal(
    asLine.textOf(routerLine({ kind: "delta", text: "→ it-department" })),
    "→ it-department",
  );
  assert.equal(asLine.textOf(routerLine({ kind: "rate_limit", text: "allowed", input: {} })), null);
  assert.equal(
    asLine.textOf(routerLine({ kind: "text", text: "→ it-department · haiku-5-5/low" })),
    null,
  );
  const lead: Channel = {
    type: "trace",
    channel: "",
    role: "software-engineer",
    kind: "delta",
    input: { start: true },
    text: "",
  };
  assert.equal(asLine.textOf(lead), "\n");
}

function checkALateToolUseDoesNotLeakTheNextCallsJson(): void {
  const lines = new ChatTranscriber(new Set());
  const messages = [
    traceLine({ kind: "delta", text: "", tool: "Read", input: { start: true } }),
    traceLine({ kind: "delta", text: '{"file_path": "app.py"}', input: { json: true } }),
    traceLine({ kind: "delta", text: "", tool: "Grep", input: { start: true } }),
    traceLine({ kind: "delta", text: '{"pattern": "drop_down', input: { json: true } }),
    traceLine({
      kind: "tool_use",
      tool: "Read",
      text: "app.py",
      call: "a1",
      input: { file_path: "app.py" },
    }),
    traceLine({ kind: "delta", text: '", "path": "d:\\\\Work"}', input: { json: true } }),
    traceLine({
      kind: "tool_use",
      tool: "Grep",
      text: "drop_down",
      call: "a2",
      input: { pattern: "drop_down" },
    }),
    traceLine({ kind: "tool_result", text: "x", call: "a1", input: { lines: 3 } }),
    traceLine({ kind: "tool_result", text: "x", call: "a2", input: { matches: 2, files: 1 } }),
  ];
  assert.equal(
    show(lines, messages),
    "\n`[+] Read app.py - 3 lines`\n\n`[+] Grep drop_down - 2 matches in 1 files`\n",
  );
}

test("test_lines_hide_tool_json_and_repeated_text_and_give_a_chat_app_short_tool_lines_only", (): void => {
  checkToolJsonAndRepeatedTextAreHidden();
  checkAChatAppGetsShortToolLinesOnly();
  checkThinkingAfterOpenTextSendsNothing();
  checkARateLimitDoesNotEndAStreamedBlock();
  checkALateToolUseDoesNotLeakTheNextCallsJson();
});

function checkAgentModeYieldsOnlyTheUserRequest(): void {
  const wrapped =
    "<context>\nThe current date is 2026-11-10.\n</context>\n<editorContext>\nfile x\n" +
    "</editorContext>\n<reminderInstructions>\nuse replace_string_in_file\n" +
    "</reminderInstructions>\n<userRequest>\n/login\n</userRequest>";
  assert.equal(lastUserText([{ role: "user", content: wrapped }]), "/login");
}

function checkAgentModeWorkspaceIsInTheFirstUserMessage(): void {
  const dir = realpathSync.native(temporaryFolder());
  const info = `<workspace_info>\nI am working in a workspace with the following folders:\n- ${dir} `;
  const chatMessages = [
    { role: "system", content: "You are an expert AI programming assistant" },
    { role: "user", content: [{ type: "text", text: info }] },
    { role: "user", content: "<userRequest>xoá hàm</userRequest>" },
  ];
  assert.equal(editorCwd(chatMessages), dir);
  const there = [{ role: "user", content: info.replace(dir, "/home/dev/app") }];
  assert.ok(editorCwd(there) === null && editorCwd(there, { remote: true }) === "/home/dev/app");
}

function checkOneChatPerCopilotConversation(): void {
  const dir = temporaryFolder();
  const ask = (text: string): LooseMessage => {
    const context = "<editorContext>\nThe user's current file is app.py.\n</editorContext>";
    const noise = "<reminderInstructions>\nuse replace_string_in_file\n</reminderInstructions>";
    return { role: "user", content: `${context}\n${noise}\n<userRequest>${text}</userRequest>` };
  };

  const info = { role: "user", content: "<workspace_info>folders</workspace_info>" };
  const first = [info, ask("xoá hide_name")];
  const later = [...first, { role: "assistant", content: "done" }, ask("thêm test")];
  const other = [info, ask("đổi tên greet")];
  assert.equal(chatId(first, dir), chatId(later, dir));
  assert.notEqual(chatId(later, dir), chatId(other, dir));
  assert.notEqual(chatId(first, dir), chatId(first, path.join(dir, "x")));
  assert.equal(
    editorContext(later),
    "<editorContext>\nThe user's current file is app.py.\n</editorContext>",
  );

  const png = { type: "image_url", image_url: { url: "data:image/png;base64,iVBOR" } };
  const web = { type: "image_url", image_url: { url: "https://example.com/a.png" } };
  const picture = { role: "user", content: [{ type: "text", text: "lỗi này" }, png, web] };
  const [image, ...rest] = images([picture]);
  assert.equal(rest.length, 0);
  assert.deepEqual([image.mediaType, image.data], ["image/png", "iVBOR"]);
}

function checkCallsTheEditorDrawsGetNoMarker(): void {
  const lines = new ChatTranscriber(new Set(), {
    drawn: new Set(["read_file", "replace_string_in_file"]),
  });
  const messages = [
    traceLine({
      kind: "tool_use",
      tool: "read_file",
      text: "app.py",
      call: "d1",
      input: { file_path: "app.py" },
    }),
    traceLine({ kind: "tool_result", text: "x", call: "d1", input: { lines: 3 } }),
    traceLine({ kind: "tool_use", tool: "replace_string_in_file", text: "app.py", call: "d2" }),
    traceLine({ kind: "diff", text: "x", call: "d2", input: { file: "app.py", add: 1, del: 1 } }),
    traceLine({
      kind: "tool_use",
      tool: "Agent",
      text: "review: Review the change",
      call: "d3",
      input: { subagent_type: "review", description: "Review the change" },
    }),
    traceLine({
      kind: "tool_result",
      text: "ok",
      call: "d3",
      input: { toolUses: 3, totalTokens: 32100, durationMs: 88000 },
    }),
  ];
  assert.equal(
    show(lines, messages),
    "\n`[+] review: Review the change - 3 tools - 32.1K tok - 1m28s`\n",
  );
}

function checkAskModeWordsAndWorkspace(): void {
  const base = realpathSync.native(temporaryFolder());
  const repo = path.join(base, "isolated");
  const other = path.join(base, "default");
  const attachment =
    `<attachments>\n<attachment id="file:app.py">\n# filepath: ${repo}\\app.py\n` +
    "</attachment>\n</attachments>";
  const chatMessages = [
    { role: "system", content: "You are Copilot." },
    { role: "user", content: `${attachment}\n<prompt>\nxoá hàm này\n</prompt>` },
  ];
  assert.equal(lastUserText(chatMessages), "xoá hàm này");
  assert.equal(editorCwd(chatMessages, { known: [other, repo] }), repo);
  assert.equal(editorCwd(chatMessages, { known: [other] }), null);
}

test("test_an_editor_conversation_is_one_chat_whose_agent_mode_and_ask_mode_words_are_read_apart", (): void => {
  checkAgentModeYieldsOnlyTheUserRequest();
  checkAgentModeWorkspaceIsInTheFirstUserMessage();
  checkOneChatPerCopilotConversation();
  checkCallsTheEditorDrawsGetNoMarker();
  checkAskModeWordsAndWorkspace();
});

interface ToolCall {
  tool: string;
  input: LooseMessage;
  result?: LooseMessage;
  text?: string;
  kind?: string;
  root?: string;
}

function printedCall({
  tool,
  input,
  result = {},
  text = "",
  kind = "tool_result",
  root = "",
}: ToolCall): string {
  return show(new ChatTranscriber(new Set(), { root }), [
    traceLine({ kind: "tool_use", tool, call: "c", input }),
    traceLine({ kind, call: "c", text, input: result }),
  ]);
}

function checkEveryToolLineHasItsGlance(): void {
  const rows: [string, LooseMessage, LooseMessage, Pick<ToolCall, "text" | "kind">, string][] = [
    [
      "Read",
      { file_path: "a.ts" },
      { lines: 58, durationMs: 400 },
      {},
      "[+] Read a.ts - 58 lines - 400ms",
    ],
    [
      "Read",
      { file_path: "a.ts" },
      { lines: 20, fromLine: 11, total: 90 },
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
    ["Glob", { pattern: "*.ts" }, { files: 12, truncated: true }, {}, "[+] Glob *.ts - 12+ files"],
    [
      "Edit",
      { file_path: "a.ts" },
      { add: 4, del: 1, durationMs: 1200 },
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
      { view: { glance: "38 passed" }, durationMs: 88000 },
      {},
      "[+] Bash Run tests - 38 passed - 1m28s",
    ],
    ["Bash", { command: "npm test\nmore" }, {}, {}, "[+] Bash npm test"],
    [
      "Bash",
      { command: "sleep 99" },
      { backgroundId: "b1" },
      {},
      "[+] Bash sleep 99 - in background",
    ],
    ["Bash", { command: "sleep 99" }, { timedOutMs: 5000 }, {}, "[+] Bash sleep 99 - timed out"],
    [
      "WebFetch",
      { url: "https://a.com/x" },
      { httpStatus: 200, bytes: 2048 },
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
    ["mcp__x__find", { query: "q" }, { durationMs: 184 }, {}, "[+] mcp__x__find q - 184ms"],
  ];
  for (const [tool, input, result, extra, want] of rows) {
    assert.equal(printedCall({ tool, input, result, ...extra }), `\n\`${want}\`\n`, tool);
  }
}

function checkAFailedCallAddsItsFirstErrorLine(): void {
  assert.equal(
    printedCall({
      tool: "Bash",
      input: { description: "Build" },
      result: { isError: true, exitCode: 2, durationMs: 400 },
      text: "\nmake: *** failed\nmore",
    }),
    "\n`[-] Bash Build - exit 2 - make: *** failed - 400ms`\n",
  );
  assert.equal(
    printedCall({
      tool: "Bash",
      input: { description: "Build" },
      result: { isError: true, exitNote: "killed" },
      text: "x",
    }),
    "\n`[-] Bash Build - killed - x`\n",
  );
  assert.equal(
    printedCall({
      tool: "Bash",
      input: { description: "Build" },
      result: { isError: true },
      text: "y".repeat(200),
    }),
    `\n\`[-] Bash Build - failed - ${"y".repeat(80)}\`\n`,
  );
  assert.equal(
    printedCall({
      tool: "Read",
      input: { file_path: "gone.ts" },
      result: { isError: true },
      text: "File not found",
    }),
    "\n`[-] Read gone.ts - File not found`\n",
  );
}

function checkStoppedCallsAreMarked(): void {
  assert.equal(
    printedCall({
      tool: "Bash",
      input: { description: "Serve" },
      result: { interrupted: true, durationMs: 3000 },
    }),
    "\n`[#] Bash Serve - 3.0s`\n",
  );
  const out = show(new ChatTranscriber(new Set()), [
    traceLine({ kind: "tool_use", tool: "Read", call: "p1", input: { file_path: "a.ts" } }),
    traceLine({
      kind: "tool_use",
      tool: "Agent",
      call: "p2",
      input: { subagent_type: "scout", description: "Look" },
    }),
    traceLine({ kind: "result", text: "$0.01" }),
  ]);
  assert.equal(out, "\n`[#] Read a.ts`\n\n`[#] scout: Look`\n\n\n_software-engineer · $0.01_\n");
}

function checkSubagentsShowAsTaskRows(): void {
  const use = (call: string, description: string): Channel =>
    traceLine({
      kind: "tool_use",
      tool: "Agent",
      call,
      input: { subagent_type: "scout", description: description },
    });
  const lines = new ChatTranscriber(new Set());
  assert.equal(
    show(lines, [
      use("s1", "Map the repo"),
      traceLine({
        kind: "tool_result",
        call: "s1",
        text: "ok",
        input: { toolUses: 5, totalTokens: 950, durationMs: 1200 },
      }),
    ]),
    "\n`[+] scout: Map the repo - 5 tools - 950 tok - 1.2s`\n",
  );
  assert.equal(
    show(lines, [
      use("s2", "Kill me"),
      traceLine({ kind: "task", call: "s2", text: "", input: { status: "killed", toolUses: 1 } }),
      traceLine({ kind: "tool_result", call: "s2", text: "", input: { durationMs: 90 } }),
    ]),
    "\n`[#] scout: Kill me - 1 tools - 90ms`\n",
  );
  assert.equal(
    show(lines, [
      use("s3", "Long job"),
      traceLine({ kind: "task", call: "s3", text: "", input: { status: "running" } }),
      traceLine({ kind: "tool_result", call: "s3", text: "launched", input: { async: true } }),
      traceLine({ kind: "task", call: "s3", text: "", input: { status: "running", toolUses: 2 } }),
    ]),
    "\n`[/] scout: Long job - in background`\n",
  );
  assert.equal(
    show(lines, [
      traceLine({
        kind: "task",
        call: "s3",
        text: "done",
        input: { status: "completed", toolUses: 9, totalTokens: 32100, durationMs: 61000 },
      }),
    ]),
    "\n`[+] scout: Long job - 9 tools - 32.1K tok - 1m01s`\n",
  );
  assert.equal(
    show(lines, [
      traceLine({ kind: "task", call: "s3", text: "", input: { status: "completed" } }),
    ]),
    "",
  );
  show(lines, [
    use("s4", "Bad"),
    traceLine({ kind: "tool_result", call: "s4", text: "", input: { async: true } }),
  ]);
  assert.equal(
    show(lines, [traceLine({ kind: "task", call: "s4", text: "", input: { status: "failed" } })]),
    "\n`[-] scout: Bad`\n",
  );
}

function checkPathsInTheRepoAreWrittenFromItsRoot(): void {
  const root = path.resolve("repo-x");
  const inside = path.join(root, "web", "a.tsx");
  const outside = path.resolve("other-y", "b.ts");
  assert.equal(
    printedCall({ tool: "Read", input: { file_path: inside }, result: { lines: 1 }, root }),
    "\n`[+] Read web/a.tsx - 1 lines`\n",
  );
  assert.equal(
    printedCall({ tool: "Read", input: { file_path: outside }, result: { lines: 1 }, root }),
    `\n\`[+] Read ${outside} - 1 lines\`\n`,
  );
  assert.equal(
    printedCall({ tool: "Glob", input: { pattern: "/web/*.tsx" }, result: { files: 1 }, root }),
    "\n`[+] Glob /web/*.tsx - 1 files`\n",
  );
  assert.equal(
    printedCall({ tool: "Read", input: { file_path: inside }, result: { lines: 1 } }),
    `\n\`[+] Read ${inside} - 1 lines\`\n`,
  );
}

function checkServerFormattersEqualTheWebOnes(): void {
  const durations = [
    -5, 0, 1, 183.6, 184, 999, 999.4, 1000, 1200, 59_949, 59_950, 59_999, 60_000, 88_000, 119_999,
    120_000, 3_600_000,
  ];
  for (let durationMs = 0; durationMs < 400_000; durationMs += 37) durations.push(durationMs);
  for (const durationMs of durations)
    assert.equal(formatDuration(durationMs), webDuration(durationMs), String(durationMs));
  assert.deepEqual([950, 32_100, 999_949, 999_950, 1_200_000].map(formatTokens), [
    "950",
    "32.1K",
    "999.9K",
    "1.0M",
    "1.2M",
  ]);
  const bytes = [0, 1, 1023, 1024, 1536, 1_048_575, 1_048_576, 5_000_000];
  for (const size of bytes) assert.equal(formatBytes(size), webBytes(size), String(size));
}

function checkANewlineInADescriptionKeepsTheInlineCode(): void {
  assert.equal(
    printedCall({
      tool: "Bash",
      input: { description: "Run\nthe tests" },
      result: { durationMs: 5 },
    }),
    "\n`[+] Bash Run the tests - 5ms`\n",
  );
  assert.equal(
    printedCall({
      tool: "Agent",
      input: { subagent_type: "scout", description: "a\r\nb" },
      result: {},
    }),
    "\n`[+] scout: a b`\n",
  );
}

function checkACodexCallTakesItsTargetFromItsText(): void {
  const reviewerLine = (fields: LooseMessage): Channel =>
    traceLine({ role: "reviewer", ...fields });
  const out = show(new ChatTranscriber(new Set()), [
    reviewerLine({ kind: "tool_use", tool: "Bash", call: "x", text: "ls -la\nmore" }),
    reviewerLine({
      kind: "tool_result",
      call: "x",
      text: "boom",
      input: { isError: true, exitCode: 2 },
    }),
    reviewerLine({ kind: "tool_use", tool: "WebSearch", call: "w", text: "node 24" }),
    reviewerLine({ kind: "tool_result", call: "w", text: "", input: { durationMs: 300 } }),
  ]);
  assert.equal(out, "\n`[-] Bash ls -la - exit 2 - boom`\n\n`[+] WebSearch node 24 - 300ms`\n");
}

test("test_every_tool_line_has_its_glance_and_a_failed_stopped_or_subagent_call_says_so", (): void => {
  checkEveryToolLineHasItsGlance();
  checkAFailedCallAddsItsFirstErrorLine();
  checkStoppedCallsAreMarked();
  checkSubagentsShowAsTaskRows();
  checkPathsInTheRepoAreWrittenFromItsRoot();
  checkServerFormattersEqualTheWebOnes();
  checkANewlineInADescriptionKeepsTheInlineCode();
  checkACodexCallTakesItsTargetFromItsText();
});

function checkKeptCallsEndInALine(): void {
  const calls = new OpenToolCalls();
  const first = new ChatTranscriber(new Set(), { calls });
  assert.equal(
    show(first, [
      traceLine({ kind: "tool_use", tool: "Bash", call: "b", input: { description: "Build" } }),
      traceLine({
        kind: "tool_use",
        tool: "Agent",
        call: "a",
        input: { subagent_type: "scout", description: "Map" },
      }),
      traceLine({ kind: "tool_result", call: "a", text: "", input: { async: true } }),
    ]),
    "\n`[/] scout: Map - in background`\n",
  );
  const second = new ChatTranscriber(new Set(), { calls });
  assert.equal(
    show(second, [
      traceLine({ kind: "tool_result", call: "b", text: "", input: { durationMs: 90 } }),
      traceLine({ kind: "task", call: "a", text: "", input: { status: "completed", toolUses: 2 } }),
    ]),
    "\n`[+] Bash Build - 90ms`\n\n`[+] scout: Map - 2 tools`\n",
  );
}

function checkAResultWithoutItsCallPrintsAlone(): void {
  const lines = new ChatTranscriber(new Set());
  assert.equal(
    show(lines, [
      traceLine({
        kind: "tool_result",
        tool: "Read",
        call: "z",
        text: "",
        input: { lines: 4, durationMs: 12 },
      }),
    ]),
    "\n`[+] Read - 4 lines - 12ms`\n",
  );
  assert.equal(
    show(lines, [
      traceLine({ kind: "tool_result", call: "y", text: "bad\nmore", input: { isError: true } }),
    ]),
    "\n`[-] tool - bad`\n",
  );
  const drawn = new ChatTranscriber(new Set(), { drawn: new Set(["read_file"]) });
  assert.equal(
    show(drawn, [
      traceLine({ kind: "tool_use", tool: "read_file", call: "r" }),
      traceLine({ kind: "tool_result", call: "r", text: "", input: { lines: 3 } }),
    ]),
    "",
  );
}

function checkATurnWithoutAResultStopsItsCallsOnce(): void {
  const chatLine = (fields: LooseMessage): Channel => traceLine({ channel: "c", ...fields });
  const turn = (running: boolean): Channel =>
    loose({ type: "turn", channel: "c", running, ...(running ? {} : { ended: "stopped" }) });
  const lines = new ChatTranscriber(new Set(), { chat: "c" });
  assert.equal(show(lines, [turn(true)]), "");
  assert.equal(
    show(lines, [
      chatLine({ kind: "tool_use", tool: "Bash", call: "k", input: { description: "Serve" } }),
      turn(false),
    ]),
    "\n`[#] Bash Serve`\n",
    "a turn stopped with no result line still ends its open call",
  );
  assert.equal(
    show(lines, [turn(true), chatLine({ kind: "result", text: "$0.01" }), turn(false)]),
    "\n\n_software-engineer · $0.01_\n",
  );
  show(lines, [chatLine({ kind: "tool_use", tool: "Read", call: "q", input: { file_path: "a" } })]);
  assert.equal(show(lines, [loose({ type: "turn", channel: "other", running: false })]), "");
}

function checkAnUnseenDrawnResultPrintsNothing(): void {
  const lines = new ChatTranscriber(new Set(), { drawn: new Set(["read_file"]) });
  assert.equal(
    show(lines, [
      traceLine({
        kind: "tool_result",
        tool: "read_file",
        call: "u1",
        text: "",
        input: { lines: 3 },
      }),
    ]),
    "",
  );
  assert.equal(
    show(lines, [
      traceLine({ kind: "tool_result", tool: "Grep", call: "u2", text: "", input: { files: 2 } }),
    ]),
    "\n`[+] Grep - 2 files`\n",
  );
}

test("test_calls_kept_between_requests_end_in_a_line_and_a_result_never_seen_prints_alone", (): void => {
  checkKeptCallsEndInALine();
  checkAResultWithoutItsCallPrintsAlone();
  checkATurnWithoutAResultStopsItsCallsOnce();
  checkAnUnseenDrawnResultPrintsNothing();
});

const devLine = (fields: LooseMessage): Channel => traceLine({ role: "dev", ...fields });

const said = (...parts: string[]): Channel[] => [
  devLine({ kind: "delta", text: "", input: { start: true } }),
  ...parts.map((text) => devLine({ kind: "delta", text })),
];
const asText = (text: string): Channel => devLine({ kind: "text", text });

function checkProseThatStartsLikeAToolLineIsRewritten(): void {
  const forged = [
    "`[+] Bash npm test - 3 passed`",
    "[-] Read a.ts",
    "  `[#] Edit a.ts`",
    "\t[/] Agent x",
  ];
  for (const line of forged) {
    const want = line.replace(/\[(.)\]/, "($1)");
    assert.equal(show(new ChatTranscriber([]), [asText(`${line}\nmore`)]), `\n${want}\nmore\n`);
    assert.equal(show(new ChatTranscriber([]), [asText(`before\n${line}`)]), `\nbefore\n${want}\n`);
    for (let cut = 0; cut <= line.length; cut++) {
      const lines = new ChatTranscriber([]);
      const out = show(lines, said(line.slice(0, cut), line.slice(cut), "\nnext\n"));
      assert.equal(out, `${want}\nnext\n`, `cut at ${cut} of ${JSON.stringify(line)}`);
    }
    const slow = show(new ChatTranscriber([]), said(..."ok\n", ...line, "\n"));
    assert.equal(slow, `ok\n${want}\n`);
  }
}

function checkProseThatOnlyMentionsAMarkerIsKept(): void {
  assert.equal(
    show(new ChatTranscriber([]), [asText("see [+] and `[-]` here")]),
    "\nsee [+] and `[-]` here\n",
  );
  assert.equal(
    show(new ChatTranscriber([]), said("a `[+] x", "\n`", "[", "\n[x] done\n")),
    "a `[+] x\n`[\n[x] done\n",
  );
  const lines = new ChatTranscriber([]);
  const out = show(lines, [...said("`["), asText("`["), devLine({ kind: "result", text: "$0" })]);
  assert.equal(out, "`[\n\n_dev · $0_\n");
}

function checkARealToolLineAmongImitationsIsKept(): void {
  const lines = new ChatTranscriber([]);
  const out = show(lines, [
    ...said("`[+] Bash fake - 1 passed`\n"),
    devLine({ kind: "text", text: "`[+] Bash fake - 1 passed`\n" }),
    traceLine({
      kind: "tool_use",
      tool: "Read",
      text: "a.ts",
      call: "t1",
      input: { file_path: "a.ts" },
    }),
    devLine({ kind: "tool_result", call: "t1", text: "x", input: { lines: 3, durationMs: 400 } }),
  ]);
  assert.equal(out, "`(+) Bash fake - 1 passed`\n\n`[+] Read a.ts - 3 lines - 400ms`\n");
}

test("test_prose_that_imitates_a_tool_line_is_left_as_prose_and_a_real_one_is_kept", (): void => {
  checkProseThatStartsLikeAToolLineIsRewritten();
  checkProseThatOnlyMentionsAMarkerIsKept();
  checkARealToolLineAmongImitationsIsKept();
});
