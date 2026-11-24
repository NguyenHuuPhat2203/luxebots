/** What the terminal chat paints: the markdown as ANSI, gold for the human side only, `[+]` green and `[-]` red. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { clip, frame, human, MARK, Md, paint } from "../src/ui/tui/style.ts";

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

test("test_markdown_becomes_bold_italic_dim_and_a_bullet_a_link_and_a_heading", () => {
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
});

test("test_a_code_fence_is_dim_keeps_its_text_and_its_blank_lines_and_ends_with_the_closing_fence", () => {
  const md = new Md(COLOR);
  assert.equal(md.inFence, false);
  assert.equal(md.line("```ts"), `${DIM}\`\`\`ts${RESET}`);
  assert.equal(md.inFence, true);
  assert.equal(md.line("a **b** _c_"), `${DIM}a **b** _c_${RESET}`); // not markdown in there
  assert.equal(md.line(""), ""); // blank: nothing to paint, and the chat keeps it
  assert.equal(md.line("```"), `${DIM}\`\`\`${RESET}`);
  assert.equal(md.inFence, false);
  assert.equal(md.line("**b**"), `${BOLD}b${RESET}`);
});

test("test_a_tool_line_keeps_its_text_and_its_mark_is_green_for_done_red_for_failed_and_dim_for_the_rest", () => {
  const out = render(COLOR);
  assert.equal(out[10], `${GREEN}[+]${RESET} Read src/a.ts - 58 lines - 0.4s`);
  assert.equal(out[11], `${RED}[-]${RESET} Bash npm test - exit 1`);
  assert.equal(out[12], `${DIM}[#]${RESET} Edit src/b.ts`);
  assert.equal(out[13], `${DIM}[/]${RESET} Agent reviewer - in background`);
});

test("test_gold_is_never_in_what_the_model_or_the_tools_say_only_in_the_prompt_mark_and_the_slip_frame", () => {
  assert.ok(!render(COLOR).join("\n").includes(GOLD));
  assert.ok(human(COLOR, "hi", false)[0].startsWith(`${GOLD}${MARK}${RESET}`));
  const lines = frame(COLOR, "Allow Bash?", ["npm test"], "1-3");
  assert.ok(
    lines.every((l) => l.startsWith(GOLD)),
    "each row of the frame starts gold",
  );
});

test("test_without_colour_the_text_is_the_same_with_not_one_escape_code", () => {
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
});

test("test_the_human_line_has_the_mark_on_its_first_row_and_the_steering_note_on_its_last", () => {
  assert.deepEqual(human(COLOR, "a\nb", true), [
    `${GOLD}> ${RESET}a`,
    `  b${DIM}  (steering)${RESET}`,
  ]);
  assert.deepEqual(human(PLAIN, "one", false), ["> one"]);
});

test("test_clip_cuts_to_the_width_with_an_ellipsis_and_leaves_what_fits", () => {
  assert.equal(clip("short", 10), "short");
  assert.equal(clip("exactly10!", 10), "exactly10!");
  assert.equal(clip("this is too long", 10), "this is t…");
  assert.equal(clip("ab", 1), "…");
  assert.equal(clip("thư mục dài quá", 8), "thư mục…");
});

test("test_markers_inside_inline_code_are_not_read_as_markdown_and_a_lone_star_is_not_italic", () => {
  const md = new Md(PLAIN);
  assert.equal(md.line("run `a **b** c` now"), "run `a **b** c` now");
  assert.equal(md.line("2 * 3 * 4 and a_b_c"), "2 * 3 * 4 and a_b_c");
  assert.equal(md.line("**one** and **two**"), "one and two");
});
