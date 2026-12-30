import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import {
  clipToCells,
  humanLines,
  MARK,
  MarkdownPainter,
  paint,
  slipFrame,
  textWidth,
} from "../src/server/tui/style.ts";

const COLOR = { color: true };
const PLAIN = { color: false };
const GOLD = "\x1b[38;5;178m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const BOLD = "\x1b[1m";
const ITALIC = "\x1b[3m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

const SAMPLE = [
  "# A heading",
  "Some **bold** and *italic* and _also italic_ words, `inline code` and snake_case_name.",
  "- a bullet with **bold**",
  "  * nested bullet",
  "> a quote",
  "See [the docs](https://example.com/a) now",
  "```ts",
  "const a = **not bold**;",
  "",
  "```",
  "`[+] Read src/a.ts - 58 lines - 0.4s`",
  "`[-] Bash npm test - exit 1`",
  "`[#] Edit src/b.ts`",
  "`[/] Agent reviewer - in background`",
  "*a note in italics*",
  "plain words",
];

const render = (look: { color: boolean }): string[] => {
  const painter = new MarkdownPainter(look);
  return SAMPLE.map((l) => painter.line(l));
};

test("test_markdown_becomes_bold_italic_dim_bullets_links_and_headings_and_a_fence_keeps_its_text", () => {
  {
    const out = render(COLOR);
    assert.equal(out[0], `${BOLD}A heading${RESET}`);
    assert.equal(
      out[1],
      `Some ${BOLD}bold${RESET} and ${ITALIC}italic${RESET} and ${ITALIC}also italic${RESET} words, ${DIM}\`${RESET}inline code${DIM}\`${RESET} and snake_case_name.`,
    );
    assert.equal(out[2], `• a bullet with ${BOLD}bold${RESET}`);
    assert.equal(out[3], "  • nested bullet");
    assert.equal(out[4], `${DIM}│ ${RESET}a quote`);
    assert.equal(out[5], "See the docs (https://example.com/a) now");
    assert.equal(out[14], `${ITALIC}a note in italics${RESET}`);
    assert.equal(out[15], "plain words");
  }
  {
    const painter = new MarkdownPainter(COLOR);
    assert.equal(painter.inFence, false);
    assert.equal(painter.line("```ts"), `${DIM}\`\`\`ts${RESET}`);
    assert.equal(painter.inFence, true);
    assert.equal(painter.line("a **b** _c_"), `${DIM}a **b** _c_${RESET}`);
    assert.equal(painter.line(""), "");
    assert.equal(painter.line("```"), `${DIM}\`\`\`${RESET}`);
    assert.equal(painter.inFence, false);
    assert.equal(painter.line("**b**"), `${BOLD}b${RESET}`);
  }
  {
    const painter = new MarkdownPainter(PLAIN);
    assert.equal(painter.line("run `a **b** c` now"), "run `a **b** c` now");
    assert.equal(painter.line("2 * 3 * 4 and a_b_c"), "2 * 3 * 4 and a_b_c");
    assert.equal(painter.line("**one** and **two**"), "one and two");
  }

  const painter = new MarkdownPainter(PLAIN);
  const LINES: [string, string][] = [
    ["# h1", "h1"],
    ["###### h6", "h6"],
    ["####### seven", "####### seven"],
    ["#nospace", "#nospace"],
    [">tight quote", "│ tight quote"],
    ["* star bullet", "• star bullet"],
    ["    - indented bullet", "    • indented bullet"],
    ["-not a bullet", "-not a bullet"],
    ["", ""],
    ["tiếng **Việt** và _đậm_", "tiếng Việt và đậm"],
    ["[a](https://x.y/z?q=1) and [b](https://p.q)", "a (https://x.y/z?q=1) and b (https://p.q)"],
    ["a **b *c* d** e", "a b c d e"],
    ["``", "``"],
    ["`one` and `two`", "`one` and `two`"],
    ["**", "**"],
    ["* ", "• "],
  ];
  for (const [text, want] of LINES) assert.equal(painter.line(text), want, JSON.stringify(text));
  const open = new MarkdownPainter(PLAIN);
  open.line("```");
  assert.equal(open.line("# not a heading in a fence"), "# not a heading in a fence");
  assert.equal(open.inFence, true);
  assert.equal(new MarkdownPainter(PLAIN).line("   ```js"), "   ```js");
});

test("test_a_tool_line_keeps_its_text_and_marks_done_failed_and_the_rest_and_the_human_line_has_its_mark_and_steering_note", () => {
  {
    const out = render(COLOR);
    assert.equal(out[10], `${GREEN}[+]${RESET} Read src/a.ts - 58 lines - 0.4s`);
    assert.equal(out[11], `${RED}[-]${RESET} Bash npm test - exit 1`);
    assert.equal(out[12], `${DIM}[#]${RESET} Edit src/b.ts`);
    assert.equal(out[13], `${DIM}[/]${RESET} Agent reviewer - in background`);
  }
  assert.deepEqual(humanLines(COLOR, "a\nb", { isSteering: true }), [
    `${GOLD}> ${RESET}a`,
    `  b${DIM}  (steering)${RESET}`,
  ]);
  assert.deepEqual(humanLines(PLAIN, "one", { isSteering: false }), ["> one"]);

  const painter = new MarkdownPainter(COLOR);
  for (const not of [
    "[+] Read a.ts",
    "`[+]Read`",
    "`[x] Read a.ts`",
    "x `[+] Read a.ts`",
    "`[+] Read a.ts` x",
  ]) {
    assert.ok(!painter.line(not).startsWith(GREEN), not);
  }
  assert.equal(painter.line("`[+] `"), `${GREEN}[+]${RESET} `);
  assert.deepEqual(humanLines(COLOR, "", { isSteering: false }), [`${GOLD}> ${RESET}`]);
  assert.deepEqual(humanLines(PLAIN, "a\n\nb", { isSteering: true }), [
    "> a",
    "  ",
    "  b  (steering)",
  ]);
});

test("test_gold_is_only_the_human_side_and_without_colour_the_text_is_the_same_with_not_one_escape_code", () => {
  {
    assert.ok(!render(COLOR).join("\n").includes(GOLD));
    assert.ok(
      humanLines(COLOR, "hi", { isSteering: false })[0].startsWith(`${GOLD}${MARK}${RESET}`),
    );
    const lines = slipFrame(COLOR, { title: "Allow Bash?", body: ["npm test"], foot: "1-3" });
    assert.ok(
      lines.every((l) => l.startsWith(GOLD)),
      "each row of the frame starts gold",
    );
  }
  {
    const plain = render(PLAIN);
    assert.ok(plain.every((l) => !l.includes("\x1b")));
    assert.deepEqual(
      plain,
      render(COLOR).map((l) => stripVTControlCharacters(l)),
    );
    assert.equal(paint(PLAIN, "x", { kind: "gold" }), "x");
    assert.deepEqual(humanLines(PLAIN, "a\nb", { isSteering: true }), ["> a", "  b  (steering)"]);
    assert.deepEqual(slipFrame(PLAIN, { title: "T", body: ["one", "two"], foot: "foot" }), [
      "╭─ T",
      "│ one",
      "│ two",
      "╰─ foot",
    ]);
  }
});

test("test_clip_and_width_count_the_cells_of_the_terminal_not_the_characters", () => {
  assert.equal(clipToCells("short", 10), "short");
  assert.equal(clipToCells("exactly10!", 10), "exactly10!");
  assert.equal(clipToCells("this is too long", 10), "this is t…");
  assert.equal(clipToCells("ab", 1), "…");
  assert.equal(clipToCells("thư mục dài quá", 8), "thư mục…");

  const WIDTHS: [string, number][] = [
    ["", 0],
    ["abc", 3],
    ["thư mục", 7],
    ["日本語", 6],
    ["e\u0301", 1],
    ["😀", 2],
    ["a\u200Bb", 2],
    ["\u001b[31m", 4],
  ];
  for (const [text, want] of WIDTHS) assert.equal(textWidth(text), want, JSON.stringify(text));
  assert.equal(clipToCells("日本語日本語", 7), "日本語…");
  assert.equal(clipToCells("日本語", 6), "日本語");
  assert.equal(clipToCells("日本語", 5), "日本…");
  assert.equal(clipToCells("", 3), "");
  assert.equal(clipToCells("abc", 0), "…");
  assert.ok(textWidth(clipToCells("a😀b😀c😀d", 6)) <= 6);
});
