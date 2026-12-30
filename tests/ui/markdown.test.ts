import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Inline,
  inline,
  linkHost,
  type MarkdownBlock,
  parseMarkdown,
} from "../../ui/src/markdown.ts";

const parsed = (markdown: string): MarkdownBlock[] => parseMarkdown(markdown);
const inlineNodes = (markdown: string): Inline[] => {
  const firstBlock = parseMarkdown(markdown)[0];
  assert.equal(firstBlock.t, "p");
  return (firstBlock as Extract<MarkdownBlock, { t: "p" }>).c;
};
const text = (v: string): Inline => ({ t: "text", v });

test("test_blocks_headings_paragraphs_rules_crlf_and_empty_text", () => {
  assert.deepEqual(parsed("## Hi *there*"), [
    { t: "heading", level: 2, c: [text("Hi "), { t: "em", c: [text("there")] }] },
  ]);
  assert.equal((parsed("#hashtag")[0] as { t: string }).t, "p", "no space: not a heading");
  function linesOfOneParagraphStayTogetherAndABlankLineSplits(): void {
    const blocks = parsed("one\ntwo\n\nthree");
    assert.equal(blocks.length, 2);
    assert.deepEqual(inlineNodes("one\ntwo"), [text("one\ntwo")]);
  }
  linesOfOneParagraphStayTogetherAndABlankLineSplits();
  assert.deepEqual(
    parsed("a\n\n---\n\n***\n\n- - -\n\nb").map((blocks) => blocks.t),
    ["p", "hr", "hr", "hr", "p"],
  );
  function crlfReadsLikeLf(): void {
    const markdown = "# T\r\n\r\n- a\r\n- b\r\n\r\n```js\r\nx\r\n```\r\n";
    assert.deepEqual(parsed(markdown), parsed(markdown.replaceAll("\r\n", "\n")));
    assert.deepEqual(parsed(markdown)[2], { t: "code", lang: "js", v: "x" });
  }
  crlfReadsLikeLf();
  assert.deepEqual(parsed(""), []);
  assert.deepEqual(parsed("\n\n  \n"), []);
});

test("test_emphasis_stars_underscores_and_inline_code_read_as_far_as_they_close", () => {
  assert.deepEqual(inlineNodes("**b** *i* _j_ __c__ ~~s~~"), [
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
  assert.deepEqual(inlineNodes("***x***"), [{ t: "strong", c: [{ t: "em", c: [text("x")] }] }]);
  assert.deepEqual(inlineNodes("**a *b* c**"), [
    { t: "strong", c: [text("a "), { t: "em", c: [text("b")] }, text(" c")] },
  ]);
  assert.deepEqual(inlineNodes("2 * 3 * 4"), [text("2 * 3 * 4")]);
  assert.deepEqual(inlineNodes("snake_case_name"), [text("snake_case_name")]);
  assert.deepEqual(inlineNodes("an *open"), [text("an *open")]);
  assert.deepEqual(inlineNodes("\\*not em\\*"), [text("*not em*")]);
  assert.deepEqual(inlineNodes("use `**a**` and ``b ` c``"), [
    text("use "),
    { t: "code", v: "**a**" },
    text(" and "),
    { t: "code", v: "b ` c" },
  ]);
  assert.deepEqual(inlineNodes("**x `*` y**"), [
    { t: "strong", c: [text("x "), { t: "code", v: "*" }, text(" y")] },
  ]);
  assert.deepEqual(inlineNodes("a ` b"), [text("a ` b")]);
  assert.deepEqual(
    inlineNodes("``no end"),
    [text("``no end")],
    "edges: a run of backticks that never closes is text, one space is kept, two are stripped, Vietnamese and emoji stay whole",
  );
  assert.deepEqual(inlineNodes("` a `"), [{ t: "code", v: "a" }]);
  assert.deepEqual(inlineNodes("` `"), [{ t: "code", v: " " }]);
  assert.deepEqual(inlineNodes("**Sửa lỗi đăng nhập** 😀"), [
    { t: "strong", c: [text("Sửa lỗi đăng nhập")] },
    text(" 😀"),
  ]);
  assert.deepEqual(
    inlineNodes("*a \\* b*"),
    [{ t: "em", c: [text("a * b")] }],
    "inside an emphasis an escaped delimiter does not close it, a backtick run that never closes is text, and one tilde is no strike",
  );
  assert.deepEqual(inlineNodes("*a ``b* c"), [{ t: "em", c: [text("a ``b")] }, text(" c")]);
  assert.deepEqual(inlineNodes("**x `y** z"), [{ t: "strong", c: [text("x `y")] }, text(" z")]);
  assert.deepEqual(inlineNodes("~a~ b"), [text("~a~ b")]);
});

test("test_links_autolinks_and_html", () => {
  assert.deepEqual(inlineNodes("[docs](https://x.dev/a?b=1) [m](mailto:a@b.c)"), [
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
    const nodes = inlineNodes(`[click](${bad})`);
    assert.deepEqual(nodes, [text("click")], bad);
  }
  assert.deepEqual(
    inlineNodes("see https://a.dev/x, then (https://b.dev/y) and https://c.dev/z_(w)."),
    [
      text("see "),
      { t: "link", href: "https://a.dev/x", c: [text("https://a.dev/x")] },
      text(", then ("),
      { t: "link", href: "https://b.dev/y", c: [text("https://b.dev/y")] },
      text(") and "),
      { t: "link", href: "https://c.dev/z_(w)", c: [text("https://c.dev/z_(w)")] },
      text("."),
    ],
  );
  assert.deepEqual(inlineNodes("ftp://x.dev and xhttps://y"), [text("ftp://x.dev and xhttps://y")]);
  assert.deepEqual(inlineNodes("see <https://x.dev/a> and <b>"), [
    text("see "),
    { t: "link", href: "https://x.dev/a", c: [text("https://x.dev/a")] },
    text(" and <b>"),
  ]);
  assert.deepEqual(inlineNodes("<b>x</b> <script>1</script>"), [
    text("<b>x</b> <script>1</script>"),
  ]);
  assert.deepEqual(
    inlineNodes("[open"),
    [text("[open")],
    "edges: a bracket that never closes or never gets its address stays text, nesting and escapes, a title is dropped",
  );
  assert.deepEqual(
    inlineNodes("[a](https://x.dev"),
    [text("[a]("), { t: "link", href: "https://x.dev", c: [text("https://x.dev")] }],
    "no closing paren: the bare address still links",
  );
  assert.deepEqual(
    inlineNodes("[a] (https://x.dev)").map((n) => n.t),
    ["text", "link", "text"],
    "a space before the address is no link: only the bare address links",
  );
  assert.deepEqual(inlineNodes("[a [b] c](https://x.dev)"), [
    { t: "link", href: "https://x.dev", c: [text("a [b] c")] },
  ]);
  assert.deepEqual(inlineNodes("[a\\]b](https://x.dev)"), [
    { t: "link", href: "https://x.dev", c: [text("a]b")] },
  ]);
  assert.deepEqual(inlineNodes('[t](https://x.dev "a title")'), [
    { t: "link", href: "https://x.dev", c: [text("t")] },
  ]);
  assert.deepEqual(inlineNodes("[t](<https://x.dev/a>)"), [
    { t: "link", href: "https://x.dev/a", c: [text("t")] },
  ]);
  assert.deepEqual(inlineNodes("[Sửa lỗi](https://x.dev/đ)")[0], {
    t: "link",
    href: "https://x.dev/đ",
    c: [text("Sửa lỗi")],
  });
});

test("test_lists_task_boxes_and_quotes_nest_blocks", () => {
  function listsNestAndNumber(): void {
    const [firstBlock] = parsed("- a\n  - b\n  - c\n- d\n\n3. x\n4. y");
    assert.equal(firstBlock.t, "list");
    const list = firstBlock as Extract<MarkdownBlock, { t: "list" }>;
    assert.equal(list.ordered, false);
    assert.equal(list.items.length, 2);
    assert.deepEqual(list.items[0].children, [text("a")]);
    const nested = list.items[0].blocks[0] as Extract<MarkdownBlock, { t: "list" }>;
    assert.equal(nested.t, "list");
    assert.deepEqual(
      nested.items.map((i) => i.children),
      [[text("b")], [text("c")]],
    );
    const num = parsed("- a\n\n3. x\n4. y")[1] as Extract<MarkdownBlock, { t: "list" }>;
    assert.equal(num.ordered, true);
    assert.equal(num.start, 3);
    assert.equal(num.items.length, 2);
    assert.equal(
      parsed("* a\n* b\n1. c").length,
      2,
      "`*` is a bullet too, and a different marker kind starts a new list",
    );
  }
  listsNestAndNumber();
  function taskBoxesAreCheckedOrNot(): void {
    const list = parsed("- [ ] todo\n- [x] done\n- plain")[0] as Extract<
      MarkdownBlock,
      { t: "list" }
    >;
    assert.deepEqual(
      list.items.map((i) => i.check),
      [false, true, null],
    );
    assert.deepEqual(list.items[1].children, [text("done")]);
  }
  taskBoxesAreCheckedOrNot();
  function aListItemMayHoldCodeAndASecondParagraph(): void {
    const list = parsed(
      "1. run:\n\n   ```sh\n   npm test\n   ```\n\n   then wait\n2. next",
    )[0] as Extract<MarkdownBlock, { t: "list" }>;
    assert.equal(list.items.length, 2);
    assert.deepEqual(list.items[0].blocks[0], { t: "code", lang: "sh", v: "npm test" });
    assert.equal(list.items[0].blocks[1].t, "p");
  }
  aListItemMayHoldCodeAndASecondParagraph();
  assert.deepEqual(parsed("> a\n> - b"), [
    {
      t: "quote",
      blocks: [
        { t: "p", c: [text("a")] },
        {
          t: "list",
          ordered: false,
          start: 1,
          items: [{ check: null, children: [text("b")], blocks: [] }],
        },
      ],
    },
  ]);
});

test("test_fenced_code_and_tables", () => {
  function fencedCodeKeepsItsTextAndLabel(): void {
    const code = "if (a < b) {\n  **x** # not a heading\n\n  - not a list\n}";
    assert.deepEqual(parsed(`\`\`\`ts\n${code}\n\`\`\``), [{ t: "code", lang: "ts", v: code }]);
    assert.deepEqual(parsed("~~~\nraw\n~~~"), [{ t: "code", lang: "", v: "raw" }]);
    assert.deepEqual(
      parsed("````md\n```\nx\n```\n````"),
      [{ t: "code", lang: "md", v: "```\nx\n```" }],
      "a longer fence holds a shorter one; an unclosed fence runs to the end",
    );
    assert.deepEqual(parsed("```\nopen\nforever"), [{ t: "code", lang: "", v: "open\nforever" }]);
  }
  fencedCodeKeepsItsTextAndLabel();
  function tablesHaveHeadRowsAndAlignment(): void {
    const [table] = parsed("| a | b | c |\n|:--|:-:|--:|\n| 1 | **2** | 3 |\n| 4 |\n\nafter");
    assert.deepEqual(table, {
      t: "table",
      align: ["left", "center", "right"],
      head: [[text("a")], [text("b")], [text("c")]],
      rows: [
        [[text("1")], [{ t: "strong", c: [text("2")] }], [text("3")]],
        [[text("4")], [], []],
      ],
    });
    assert.equal(parsed("| a | b |\n|---|---|\n| 1 | 2 |\n\nafter").length, 2);
    assert.equal(parsed("a | b\nc | d")[0].t, "p", "no delimiter row: a paragraph");
  }
  tablesHaveHeadRowsAndAlignment();
});

const shown = (markdown: string): string | null => {
  const link = inline(markdown).find((n): n is Extract<Inline, { t: "link" }> => n.t === "link");
  assert.ok(link, markdown);
  return linkHost(link.href, link.c);
};

test("test_a_link_shows_the_host_it_goes_to_unless_its_label_names_that_host_as_a_whole", () => {
  const SHOWN: [string, string | null][] = [
    ["[https://github.com/acme/app/pull/42](https://evil.example/login)", "evil.example"],
    ["[the pull request](https://github.com/acme/app/pull/42)", "github.com"],
    ["[github.com](https://github.com@evil.example/x)", "evil.example"],
    ["[**bold** words](http://EVIL.example:8080/x)", "evil.example"],
    ["[notgithub.com](https://github.com/x)", "github.com"],
    ["[github.com.evil.example](https://github.com/x)", "github.com"],
    ["[github.com-login](https://github.com/x)", "github.com"],
    ["[Trang chủ](https://đường.example/x)", "xn--ng-pma05d708i.example"],
    ["[](https://github.com/x)", "github.com"],
    ["[github.com/acme](https://github.com/acme)", null],
    ["[`GitHub.com`](https://github.com/acme)", null],
    ["[the repo on docs.github.com](https://docs.github.com/x)", null],
    ["see https://github.com/acme/app now", null],
    ["<https://github.com/acme/app>", null],
  ];
  for (const [markdown, want] of SHOWN) assert.equal(shown(markdown), want, markdown);
  assert.equal(linkHost("mailto:a@b.c", [{ t: "text", v: "mail me" }]), null);
  assert.equal(linkHost("not a url", [{ t: "text", v: "x" }]), null);
  assert.equal(linkHost("", []), null);
  assert.equal(shown("[github.com](https://github.com./x)"), null, "a host's trailing dot");
  assert.equal(shown("[GITHUB.COM](https://GitHub.com/x)"), null);
});
