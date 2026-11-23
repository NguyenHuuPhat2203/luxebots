import assert from "node:assert/strict";
import { test } from "node:test";
import { type Block, type Inline, parse } from "../web/src/markdown.ts";

const p = (md: string) => parse(md);
const inl = (md: string): Inline[] => {
  const b = parse(md)[0];
  assert.equal(b.t, "p");
  return (b as Extract<Block, { t: "p" }>).c;
};
const text = (v: string): Inline => ({ t: "text", v });

test("test_headings_have_a_level_and_inline_text", () => {
  assert.deepEqual(p("## Hi *there*"), [
    { t: "heading", level: 2, c: [text("Hi "), { t: "em", c: [text("there")] }] },
  ]);
  assert.equal((p("#hashtag")[0] as { t: string }).t, "p"); // no space: not a heading
});

test("test_lines_of_one_paragraph_stay_together_and_a_blank_line_splits", () => {
  const b = p("one\ntwo\n\nthree");
  assert.equal(b.length, 2);
  assert.deepEqual(inl("one\ntwo"), [text("one\ntwo")]);
});

test("test_bold_italic_strike", () => {
  assert.deepEqual(inl("**b** *i* _j_ __c__ ~~s~~"), [
    { t: "strong", c: [text("b")] },
    text(" "),
    { t: "em", c: [text("i")] },
    text(" "),
    { t: "em", c: [text("j")] },
    text(" "),
    { t: "strong", c: [text("c")] },
    text(" "),
    { t: "del", c: [text("s")] },
  ]);
  assert.deepEqual(inl("***x***"), [{ t: "strong", c: [{ t: "em", c: [text("x")] }] }]);
  assert.deepEqual(inl("**a *b* c**"), [
    { t: "strong", c: [text("a "), { t: "em", c: [text("b")] }, text(" c")] },
  ]);
});

test("test_lone_stars_and_snake_case_are_plain_text", () => {
  assert.deepEqual(inl("2 * 3 * 4"), [text("2 * 3 * 4")]);
  assert.deepEqual(inl("snake_case_name"), [text("snake_case_name")]);
  assert.deepEqual(inl("an *open"), [text("an *open")]);
  assert.deepEqual(inl("\\*not em\\*"), [text("*not em*")]);
});

test("test_inline_code_reads_no_emphasis_inside", () => {
  assert.deepEqual(inl("use `**a**` and ``b ` c``"), [
    text("use "),
    { t: "code", v: "**a**" },
    text(" and "),
    { t: "code", v: "b ` c" },
  ]);
  assert.deepEqual(inl("**x `*` y**"), [
    { t: "strong", c: [text("x "), { t: "code", v: "*" }, text(" y")] },
  ]);
  assert.deepEqual(inl("a ` b"), [text("a ` b")]);
});

test("test_links_keep_http_https_mailto_and_the_rest_is_text", () => {
  assert.deepEqual(inl("[docs](https://x.dev/a?b=1) [m](mailto:a@b.c)"), [
    { t: "link", href: "https://x.dev/a?b=1", c: [text("docs")] },
    text(" "),
    { t: "link", href: "mailto:a@b.c", c: [text("m")] },
  ]);
  for (const bad of [
    "javascript:alert(1)",
    "data:text/html,x",
    "src/a.ts",
    "#top",
    "JaVaScRiPt:1",
  ]) {
    const nodes = inl(`[click](${bad})`);
    assert.deepEqual(nodes, [text("click")], bad);
  }
});

test("test_bare_urls_become_links_without_trailing_punctuation", () => {
  assert.deepEqual(inl("see https://a.dev/x, then (https://b.dev/y) and https://c.dev/z_(w)."), [
    text("see "),
    { t: "link", href: "https://a.dev/x", c: [text("https://a.dev/x")] },
    text(", then ("),
    { t: "link", href: "https://b.dev/y", c: [text("https://b.dev/y")] },
    text(") and "),
    { t: "link", href: "https://c.dev/z_(w)", c: [text("https://c.dev/z_(w)")] },
    text("."),
  ]);
  assert.deepEqual(inl("ftp://x.dev and xhttps://y"), [text("ftp://x.dev and xhttps://y")]);
});

test("test_angle_bracket_autolinks_drop_both_brackets", () => {
  assert.deepEqual(inl("see <https://x.dev/a> and <b>"), [
    text("see "),
    { t: "link", href: "https://x.dev/a", c: [text("https://x.dev/a")] },
    text(" and <b>"),
  ]);
});

test("test_html_is_text", () => {
  assert.deepEqual(inl("<b>x</b> <script>1</script>"), [text("<b>x</b> <script>1</script>")]);
});

test("test_lists_nest_and_number", () => {
  const [l] = p("- a\n  - b\n  - c\n- d\n\n3. x\n4. y");
  assert.equal(l.t, "list");
  const list = l as Extract<Block, { t: "list" }>;
  assert.equal(list.ordered, false);
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items[0].c, [text("a")]);
  const nested = list.items[0].blocks[0] as Extract<Block, { t: "list" }>;
  assert.equal(nested.t, "list");
  assert.deepEqual(
    nested.items.map((i) => i.c),
    [[text("b")], [text("c")]],
  );
  const num = p("- a\n\n3. x\n4. y")[1] as Extract<Block, { t: "list" }>;
  assert.equal(num.ordered, true);
  assert.equal(num.start, 3);
  assert.equal(num.items.length, 2);
  // `*` is a bullet too, and a different marker kind starts a new list
  assert.equal(p("* a\n* b\n1. c").length, 2);
});

test("test_task_boxes_are_checked_or_not", () => {
  const l = p("- [ ] todo\n- [x] done\n- plain")[0] as Extract<Block, { t: "list" }>;
  assert.deepEqual(
    l.items.map((i) => i.check),
    [false, true, null],
  );
  assert.deepEqual(l.items[1].c, [text("done")]);
});

test("test_a_list_item_may_hold_code_and_a_second_paragraph", () => {
  const l = p("1. run:\n\n   ```sh\n   npm test\n   ```\n\n   then wait\n2. next")[0] as Extract<
    Block,
    { t: "list" }
  >;
  assert.equal(l.items.length, 2);
  assert.deepEqual(l.items[0].blocks[0], { t: "code", lang: "sh", v: "npm test" });
  assert.equal(l.items[0].blocks[1].t, "p");
});

test("test_quotes_hold_blocks", () => {
  assert.deepEqual(p("> a\n> - b"), [
    {
      t: "quote",
      blocks: [
        { t: "p", c: [text("a")] },
        {
          t: "list",
          ordered: false,
          start: 1,
          items: [{ check: null, c: [text("b")], blocks: [] }],
        },
      ],
    },
  ]);
});

test("test_fenced_code_keeps_its_text_and_label", () => {
  const code = "if (a < b) {\n  **x** # not a heading\n\n  - not a list\n}";
  assert.deepEqual(p(`\`\`\`ts\n${code}\n\`\`\``), [{ t: "code", lang: "ts", v: code }]);
  assert.deepEqual(p("~~~\nraw\n~~~"), [{ t: "code", lang: "", v: "raw" }]);
  // a longer fence holds a shorter one; an unclosed fence runs to the end
  assert.deepEqual(p("````md\n```\nx\n```\n````"), [{ t: "code", lang: "md", v: "```\nx\n```" }]);
  assert.deepEqual(p("```\nopen\nforever"), [{ t: "code", lang: "", v: "open\nforever" }]);
});

test("test_tables_have_head_rows_and_alignment", () => {
  const [t] = p("| a | b | c |\n|:--|:-:|--:|\n| 1 | **2** | 3 |\n| 4 |\n\nafter");
  assert.deepEqual(t, {
    t: "table",
    align: ["left", "center", "right"],
    head: [[text("a")], [text("b")], [text("c")]],
    rows: [
      [[text("1")], [{ t: "strong", c: [text("2")] }], [text("3")]],
      [[text("4")], [], []],
    ],
  });
  assert.equal(p("| a | b |\n|---|---|\n| 1 | 2 |\n\nafter").length, 2);
  // no delimiter row: a paragraph
  assert.equal(p("a | b\nc | d")[0].t, "p");
});

test("test_rules", () => {
  assert.deepEqual(
    p("a\n\n---\n\n***\n\n- - -\n\nb").map((b) => b.t),
    ["p", "hr", "hr", "hr", "p"],
  );
});

test("test_crlf_reads_like_lf", () => {
  const md = "# T\r\n\r\n- a\r\n- b\r\n\r\n```js\r\nx\r\n```\r\n";
  assert.deepEqual(p(md), p(md.replaceAll("\r\n", "\n")));
  assert.deepEqual(p(md)[2], { t: "code", lang: "js", v: "x" });
});

test("test_empty_text_has_no_blocks", () => {
  assert.deepEqual(p(""), []);
  assert.deepEqual(p("\n\n  \n"), []);
});
