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
  assert.equal(firstBlock.type, "p");
  return (firstBlock as Extract<MarkdownBlock, { type: "p" }>).children;
};
const text = (value: string): Inline => ({ type: "text", text: value });

test("test_blocks_headings_paragraphs_rules_crlf_and_empty_text", () => {
  assert.deepEqual(parsed("## Hi *there*"), [
    {
      type: "heading",
      level: 2,
      children: [text("Hi "), { type: "em", children: [text("there")] }],
    },
  ]);
  assert.equal((parsed("#hashtag")[0] as { type: string }).type, "p", "no space: not a heading");
  function linesOfOneParagraphStayTogetherAndABlankLineSplits(): void {
    const blocks = parsed("one\ntwo\n\nthree");
    assert.equal(blocks.length, 2);
    assert.deepEqual(inlineNodes("one\ntwo"), [text("one\ntwo")]);
  }
  linesOfOneParagraphStayTogetherAndABlankLineSplits();
  assert.deepEqual(
    parsed("a\n\n---\n\n***\n\n- - -\n\nb").map((blocks) => blocks.type),
    ["p", "hr", "hr", "hr", "p"],
  );
  function crlfReadsLikeLf(): void {
    const markdown = "# T\r\n\r\n- a\r\n- b\r\n\r\n```js\r\nx\r\n```\r\n";
    assert.deepEqual(parsed(markdown), parsed(markdown.replaceAll("\r\n", "\n")));
    assert.deepEqual(parsed(markdown)[2], { type: "code", lang: "js", text: "x" });
  }
  crlfReadsLikeLf();
  assert.deepEqual(parsed(""), []);
  assert.deepEqual(parsed("\n\n  \n"), []);
});

test("test_emphasis_stars_underscores_and_inline_code_read_as_far_as_they_close", () => {
  assert.deepEqual(inlineNodes("**b** *i* _j_ __c__ ~~s~~"), [
    { type: "strong", children: [text("b")] },
    text(" "),
    { type: "em", children: [text("i")] },
    text(" "),
    { type: "em", children: [text("j")] },
    text(" "),
    { type: "strong", children: [text("c")] },
    text(" "),
    { type: "del", children: [text("s")] },
  ]);
  assert.deepEqual(inlineNodes("***x***"), [
    { type: "strong", children: [{ type: "em", children: [text("x")] }] },
  ]);
  assert.deepEqual(inlineNodes("**a *b* c**"), [
    { type: "strong", children: [text("a "), { type: "em", children: [text("b")] }, text(" c")] },
  ]);
  assert.deepEqual(inlineNodes("2 * 3 * 4"), [text("2 * 3 * 4")]);
  assert.deepEqual(inlineNodes("snake_case_name"), [text("snake_case_name")]);
  assert.deepEqual(inlineNodes("an *open"), [text("an *open")]);
  assert.deepEqual(inlineNodes("\\*not em\\*"), [text("*not em*")]);
  assert.deepEqual(inlineNodes("use `**a**` and ``b ` c``"), [
    text("use "),
    { type: "code", text: "**a**" },
    text(" and "),
    { type: "code", text: "b ` c" },
  ]);
  assert.deepEqual(inlineNodes("**x `*` y**"), [
    { type: "strong", children: [text("x "), { type: "code", text: "*" }, text(" y")] },
  ]);
  assert.deepEqual(inlineNodes("a ` b"), [text("a ` b")]);
  assert.deepEqual(
    inlineNodes("``no end"),
    [text("``no end")],
    "edges: a run of backticks that never closes is text, one space is kept, two are stripped, Vietnamese and emoji stay whole",
  );
  assert.deepEqual(inlineNodes("` a `"), [{ type: "code", text: "a" }]);
  assert.deepEqual(inlineNodes("` `"), [{ type: "code", text: " " }]);
  assert.deepEqual(inlineNodes("**Sửa lỗi đăng nhập** 😀"), [
    { type: "strong", children: [text("Sửa lỗi đăng nhập")] },
    text(" 😀"),
  ]);
  assert.deepEqual(
    inlineNodes("*a \\* b*"),
    [{ type: "em", children: [text("a * b")] }],
    "inside an emphasis an escaped delimiter does not close it, a backtick run that never closes is text, and one tilde is no strike",
  );
  assert.deepEqual(inlineNodes("*a ``b* c"), [
    { type: "em", children: [text("a ``b")] },
    text(" c"),
  ]);
  assert.deepEqual(inlineNodes("**x `y** z"), [
    { type: "strong", children: [text("x `y")] },
    text(" z"),
  ]);
  assert.deepEqual(inlineNodes("~a~ b"), [text("~a~ b")]);
});

test("test_links_autolinks_and_html", () => {
  assert.deepEqual(inlineNodes("[docs](https://x.dev/a?b=1) [m](mailto:a@b.c)"), [
    { type: "link", href: "https://x.dev/a?b=1", children: [text("docs")] },
    text(" "),
    { type: "link", href: "mailto:a@b.c", children: [text("m")] },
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
      { type: "link", href: "https://a.dev/x", children: [text("https://a.dev/x")] },
      text(", then ("),
      { type: "link", href: "https://b.dev/y", children: [text("https://b.dev/y")] },
      text(") and "),
      { type: "link", href: "https://c.dev/z_(w)", children: [text("https://c.dev/z_(w)")] },
      text("."),
    ],
  );
  assert.deepEqual(inlineNodes("ftp://x.dev and xhttps://y"), [text("ftp://x.dev and xhttps://y")]);
  assert.deepEqual(inlineNodes("see <https://x.dev/a> and <b>"), [
    text("see "),
    { type: "link", href: "https://x.dev/a", children: [text("https://x.dev/a")] },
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
    [text("[a]("), { type: "link", href: "https://x.dev", children: [text("https://x.dev")] }],
    "no closing paren: the bare address still links",
  );
  assert.deepEqual(
    inlineNodes("[a] (https://x.dev)").map((n) => n.type),
    ["text", "link", "text"],
    "a space before the address is no link: only the bare address links",
  );
  assert.deepEqual(inlineNodes("[a [b] c](https://x.dev)"), [
    { type: "link", href: "https://x.dev", children: [text("a [b] c")] },
  ]);
  assert.deepEqual(inlineNodes("[a\\]b](https://x.dev)"), [
    { type: "link", href: "https://x.dev", children: [text("a]b")] },
  ]);
  assert.deepEqual(inlineNodes('[t](https://x.dev "a title")'), [
    { type: "link", href: "https://x.dev", children: [text("t")] },
  ]);
  assert.deepEqual(inlineNodes("[t](<https://x.dev/a>)"), [
    { type: "link", href: "https://x.dev/a", children: [text("t")] },
  ]);
  assert.deepEqual(inlineNodes("[Sửa lỗi](https://x.dev/đ)")[0], {
    type: "link",
    href: "https://x.dev/đ",
    children: [text("Sửa lỗi")],
  });
});

test("test_lists_task_boxes_and_quotes_nest_blocks", () => {
  function listsNestAndNumber(): void {
    const [firstBlock] = parsed("- a\n  - b\n  - c\n- d\n\n3. x\n4. y");
    assert.equal(firstBlock.type, "list");
    const list = firstBlock as Extract<MarkdownBlock, { type: "list" }>;
    assert.equal(list.ordered, false);
    assert.equal(list.items.length, 2);
    assert.deepEqual(list.items[0].children, [text("a")]);
    const nested = list.items[0].blocks[0] as Extract<MarkdownBlock, { type: "list" }>;
    assert.equal(nested.type, "list");
    assert.deepEqual(
      nested.items.map((i) => i.children),
      [[text("b")], [text("c")]],
    );
    const num = parsed("- a\n\n3. x\n4. y")[1] as Extract<MarkdownBlock, { type: "list" }>;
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
      { type: "list" }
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
    )[0] as Extract<MarkdownBlock, { type: "list" }>;
    assert.equal(list.items.length, 2);
    assert.deepEqual(list.items[0].blocks[0], { type: "code", lang: "sh", text: "npm test" });
    assert.equal(list.items[0].blocks[1].type, "p");
  }
  aListItemMayHoldCodeAndASecondParagraph();
  assert.deepEqual(parsed("> a\n> - b"), [
    {
      type: "quote",
      blocks: [
        { type: "p", children: [text("a")] },
        {
          type: "list",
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
    assert.deepEqual(parsed(`\`\`\`ts\n${code}\n\`\`\``), [
      { type: "code", lang: "ts", text: code },
    ]);
    assert.deepEqual(parsed("~~~\nraw\n~~~"), [{ type: "code", lang: "", text: "raw" }]);
    assert.deepEqual(
      parsed("````md\n```\nx\n```\n````"),
      [{ type: "code", lang: "md", text: "```\nx\n```" }],
      "a longer fence holds a shorter one; an unclosed fence runs to the end",
    );
    assert.deepEqual(parsed("```\nopen\nforever"), [
      { type: "code", lang: "", text: "open\nforever" },
    ]);
  }
  fencedCodeKeepsItsTextAndLabel();
  function tablesHaveHeadRowsAndAlignment(): void {
    const [table] = parsed("| a | b | c |\n|:--|:-:|--:|\n| 1 | **2** | 3 |\n| 4 |\n\nafter");
    assert.deepEqual(table, {
      type: "table",
      align: ["left", "center", "right"],
      head: [[text("a")], [text("b")], [text("c")]],
      rows: [
        [[text("1")], [{ type: "strong", children: [text("2")] }], [text("3")]],
        [[text("4")], [], []],
      ],
    });
    assert.equal(parsed("| a | b |\n|---|---|\n| 1 | 2 |\n\nafter").length, 2);
    assert.equal(parsed("a | b\nc | d")[0].type, "p", "no delimiter row: a paragraph");
  }
  tablesHaveHeadRowsAndAlignment();
});

const shown = (markdown: string): string | null => {
  const link = inline(markdown).find(
    (n): n is Extract<Inline, { type: "link" }> => n.type === "link",
  );
  assert.ok(link, markdown);
  return linkHost(link.href, link.children);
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
  assert.equal(linkHost("mailto:a@b.c", [{ type: "text", text: "mail me" }]), null);
  assert.equal(linkHost("not a url", [{ type: "text", text: "x" }]), null);
  assert.equal(linkHost("", []), null);
  assert.equal(shown("[github.com](https://github.com./x)"), null, "a host's trailing dot");
  assert.equal(shown("[GITHUB.COM](https://GitHub.com/x)"), null);
});
