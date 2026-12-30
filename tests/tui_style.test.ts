/** What the terminal chat paints: the markdown as ANSI, gold for the human side only, `[+]` green and `[-]` red. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { clip, frame, human, MARK, Md, paint, width } from "../src/server/tui/style.ts";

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

/** Every line of `SAMPLE` through one `Md`. */
const render = (look: { color: boolean }) => {
  const md = new Md(look);
  return SAMPLE.map((l) => md.line(l));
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
    const md = new Md(COLOR);
    assert.equal(md.inFence, false);
    assert.equal(md.line("```ts"), `${DIM}\`\`\`ts${RESET}`);
    assert.equal(md.inFence, true);
    assert.equal(md.line("a **b** _c_"), `${DIM}a **b** _c_${RESET}`); // not markdown in there
    assert.equal(md.line(""), ""); // blank: nothing to paint, and the chat keeps it
    assert.equal(md.line("```"), `${DIM}\`\`\`${RESET}`);
    assert.equal(md.inFence, false);
    assert.equal(md.line("**b**"), `${BOLD}b${RESET}`);
  }
  {
    const md = new Md(PLAIN);
    assert.equal(md.line("run `a **b** c` now"), "run `a **b** c` now");
    assert.equal(md.line("2 * 3 * 4 and a_b_c"), "2 * 3 * 4 and a_b_c");
    assert.equal(md.line("**one** and **two**"), "one and two");
  }

  // headings of every level, a quote without its space, a bullet with a star, and an open fence that never closes
  const md = new Md(PLAIN);
  const LINES: [string, string][] = [
    ["# h1", "h1"],
    ["###### h6", "h6"],
    ["####### seven", "####### seven"], // past six levels it is text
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
  for (const [text, want] of LINES) assert.equal(md.line(text), want, JSON.stringify(text));
  const open = new Md(PLAIN);
  open.line("```");
  assert.equal(open.line("# not a heading in a fence"), "# not a heading in a fence");
  assert.equal(open.inFence, true); // a fence nobody closed holds the rest
  assert.equal(new Md(PLAIN).line("   ```js"), "   ```js"); // an indented fence is a fence
});

test("test_a_tool_line_keeps_its_text_and_marks_done_failed_and_the_rest_and_the_human_line_has_its_mark_and_steering_note", () => {
  {
    const out = render(COLOR);
    assert.equal(out[10], `${GREEN}[+]${RESET} Read src/a.ts - 58 lines - 0.4s`);
    assert.equal(out[11], `${RED}[-]${RESET} Bash npm test - exit 1`);
    assert.equal(out[12], `${DIM}[#]${RESET} Edit src/b.ts`);
    assert.equal(out[13], `${DIM}[/]${RESET} Agent reviewer - in background`);
  }
  assert.deepEqual(human(COLOR, "a\nb", true), [
    `${GOLD}> ${RESET}a`,
    `  b${DIM}  (steering)${RESET}`,
  ]);
  assert.deepEqual(human(PLAIN, "one", false), ["> one"]);

  // a tool line is only a tool line whole: in backticks, one mark, then a space
  const md = new Md(COLOR);
  for (const not of [
    "[+] Read a.ts",
    "`[+]Read`",
    "`[x] Read a.ts`",
    "x `[+] Read a.ts`",
    "`[+] Read a.ts` x",
  ]) {
    assert.ok(!md.line(not).startsWith(GREEN), not);
  }
  assert.equal(md.line("`[+] `"), `${GREEN}[+]${RESET} `); // nothing after the mark
  assert.deepEqual(human(COLOR, "", false), [`${GOLD}> ${RESET}`]);
  assert.deepEqual(human(PLAIN, "a\n\nb", true), ["> a", "  ", "  b  (steering)"]); // a blank line keeps its indent
});

test("test_gold_is_only_the_human_side_and_without_colour_the_text_is_the_same_with_not_one_escape_code", () => {
  {
    assert.ok(!render(COLOR).join("\n").includes(GOLD));
    assert.ok(human(COLOR, "hi", false)[0].startsWith(`${GOLD}${MARK}${RESET}`));
    const lines = frame(COLOR, "Allow Bash?", ["npm test"], "1-3");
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
    assert.equal(paint(PLAIN, "gold", "x"), "x");
    assert.deepEqual(human(PLAIN, "a\nb", true), ["> a", "  b  (steering)"]);
    assert.deepEqual(frame(PLAIN, "T", ["one", "two"], "foot"), [
      "╭─ T",
      "│ one",
      "│ two",
      "╰─ foot",
    ]);
  }
});

test("test_clip_and_width_count_the_cells_of_the_terminal_not_the_characters", () => {
  assert.equal(clip("short", 10), "short");
  assert.equal(clip("exactly10!", 10), "exactly10!");
  assert.equal(clip("this is too long", 10), "this is t…");
  assert.equal(clip("ab", 1), "…");
  assert.equal(clip("thư mục dài quá", 8), "thư mục…");

  const WIDTHS: [string, number][] = [
    ["", 0],
    ["abc", 3],
    ["thư mục", 7],
    ["日本語", 6], // wide: two cells each
    ["e\u0301", 1], // a mark that combines takes none
    ["😀", 2],
    ["a\u200Bb", 2], // a zero-width space takes none
    ["\u001b[31m", 4], // a control character takes none: the rest of its text does
  ];
  for (const [text, want] of WIDTHS) assert.equal(width(text), want, JSON.stringify(text));
  assert.equal(clip("日本語日本語", 7), "日本語…"); // 6 cells and the ellipsis
  assert.equal(clip("日本語", 6), "日本語"); // exactly fits
  assert.equal(clip("日本語", 5), "日本…");
  assert.equal(clip("", 3), "");
  assert.equal(clip("abc", 0), "…"); // nothing fits but the ellipsis
  assert.ok(width(clip("a😀b😀c😀d", 6)) <= 6);
});
