import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Inline,
  inline,
  linkHost,
  type MarkdownBlock,
  parseMarkdown,
} from "../../ui/src/markdown.ts";

const p = (md: string) => parseMarkdown(md);
const inl = (md: string): Inline[] => {
  const b = parseMarkdown(md)[0];
  assert.equal(b.t, "p");
  return (b as Extract<MarkdownBlock, { t: "p" }>).c;
};
const text = (v: string): Inline => ({ t: "text", v });

test("test_blocks_headings_paragraphs_rules_crlf_and_empty_text", () => {
  assert.deepEqual(p("## Hi *there*"), [
    { t: "heading", level: 2, c: [text("Hi "), { t: "em", c: [text("there")] }] },
  ]);
  assert.equal((p("#hashtag")[0] as { t: string }).t, "p"); // no space: not a heading
  // lines of one paragraph stay together and a blank line splits
  {
    const b = p("one\ntwo\n\nthree");
    assert.equal(b.length, 2);
    assert.deepEqual(inl("one\ntwo"), [text("one\ntwo")]);
  }
  assert.deepEqual(
    p("a\n\n---\n\n***\n\n- - -\n\nb").map((b) => b.t),
    ["p", "hr", "hr", "hr", "p"],
  );
  // crlf reads like lf
  {
    const md = "# T\r\n\r\n- a\r\n- b\r\n\r\n```js\r\nx\r\n```\r\n";
    assert.deepEqual(p(md), p(md.replaceAll("\r\n", "\n")));
    assert.deepEqual(p(md)[2], { t: "code", lang: "js", v: "x" });
  }
  assert.deepEqual(p(""), []);
  assert.deepEqual(p("\n\n  \n"), []);
});

test("test_emphasis_stars_underscores_and_inline_code_read_as_far_as_they_close", () => {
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
  assert.deepEqual(inl("2 * 3 * 4"), [text("2 * 3 * 4")]);
  assert.deepEqual(inl("snake_case_name"), [text("snake_case_name")]);
  assert.deepEqual(inl("an *open"), [text("an *open")]);
  assert.deepEqual(inl("\\*not em\\*"), [text("*not em*")]);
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
  // edges: a run of backticks that never closes is text, one space is kept, two are stripped, Vietnamese and emoji stay whole
  assert.deepEqual(inl("``no end"), [text("``no end")]);
  assert.deepEqual(inl("` a `"), [{ t: "code", v: "a" }]);
  assert.deepEqual(inl("` `"), [{ t: "code", v: " " }]);
  assert.deepEqual(inl("**Sửa lỗi đăng nhập** 😀"), [
    { t: "strong", c: [text("Sửa lỗi đăng nhập")] },
    text(" 😀"),
  ]);
  // inside an emphasis an escaped delimiter does not close it, a backtick run that never closes is text, and one tilde is no strike
  assert.deepEqual(inl("*a \\* b*"), [{ t: "em", c: [text("a * b")] }]);
  assert.deepEqual(inl("*a ``b* c"), [{ t: "em", c: [text("a ``b")] }, text(" c")]);
  assert.deepEqual(inl("**x `y** z"), [{ t: "strong", c: [text("x `y")] }, text(" z")]);
  assert.deepEqual(inl("~a~ b"), [text("~a~ b")]);
});

test("test_links_autolinks_and_html", () => {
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
  assert.deepEqual(inl("see <https://x.dev/a> and <b>"), [
    text("see "),
    { t: "link", href: "https://x.dev/a", c: [text("https://x.dev/a")] },
    text(" and <b>"),
  ]);
  assert.deepEqual(inl("<b>x</b> <script>1</script>"), [text("<b>x</b> <script>1</script>")]);
  // edges: a bracket that never closes or never gets its address stays text, nesting and escapes, a title is dropped
  assert.deepEqual(inl("[open"), [text("[open")]);
  assert.deepEqual(inl("[a](https://x.dev"), [
    text("[a]("),
    { t: "link", href: "https://x.dev", c: [text("https://x.dev")] },
  ]); // no closing paren: the bare address still links
  assert.deepEqual(
    inl("[a] (https://x.dev)").map((n) => n.t),
    ["text", "link", "text"],
  ); // a space before the address is no link: only the bare address links
  assert.deepEqual(inl("[a [b] c](https://x.dev)"), [
    { t: "link", href: "https://x.dev", c: [text("a [b] c")] },
  ]);
  assert.deepEqual(inl("[a\\]b](https://x.dev)"), [
    { t: "link", href: "https://x.dev", c: [text("a]b")] },
  ]);
  assert.deepEqual(inl('[t](https://x.dev "a title")'), [
    { t: "link", href: "https://x.dev", c: [text("t")] },
  ]);
  assert.deepEqual(inl("[t](<https://x.dev/a>)"), [
    { t: "link", href: "https://x.dev/a", c: [text("t")] },
  ]);
  assert.deepEqual(inl("[Sửa lỗi](https://x.dev/đ)")[0], {
    t: "link",
    href: "https://x.dev/đ",
    c: [text("Sửa lỗi")],
  });
});

test("test_lists_task_boxes_and_quotes_nest_blocks", () => {
  // lists nest and number
  {
    const [l] = p("- a\n  - b\n  - c\n- d\n\n3. x\n4. y");
    assert.equal(l.t, "list");
    const list = l as Extract<MarkdownBlock, { t: "list" }>;
    assert.equal(list.ordered, false);
    assert.equal(list.items.length, 2);
    assert.deepEqual(list.items[0].c, [text("a")]);
    const nested = list.items[0].blocks[0] as Extract<MarkdownBlock, { t: "list" }>;
    assert.equal(nested.t, "list");
    assert.deepEqual(
      nested.items.map((i) => i.c),
      [[text("b")], [text("c")]],
    );
    const num = p("- a\n\n3. x\n4. y")[1] as Extract<MarkdownBlock, { t: "list" }>;
    assert.equal(num.ordered, true);
    assert.equal(num.start, 3);
    assert.equal(num.items.length, 2);
    // `*` is a bullet too, and a different marker kind starts a new list
    assert.equal(p("* a\n* b\n1. c").length, 2);
  }
  // task boxes are checked or not
  {
    const l = p("- [ ] todo\n- [x] done\n- plain")[0] as Extract<MarkdownBlock, { t: "list" }>;
    assert.deepEqual(
      l.items.map((i) => i.check),
      [false, true, null],
    );
    assert.deepEqual(l.items[1].c, [text("done")]);
  }
  // a list item may hold code and a second paragraph
  {
    const l = p("1. run:\n\n   ```sh\n   npm test\n   ```\n\n   then wait\n2. next")[0] as Extract<
      MarkdownBlock,
      { t: "list" }
    >;
    assert.equal(l.items.length, 2);
    assert.deepEqual(l.items[0].blocks[0], { t: "code", lang: "sh", v: "npm test" });
    assert.equal(l.items[0].blocks[1].t, "p");
  }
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

test("test_fenced_code_and_tables", () => {
  // fenced code keeps its text and label
  {
    const code = "if (a < b) {\n  **x** # not a heading\n\n  - not a list\n}";
    assert.deepEqual(p(`\`\`\`ts\n${code}\n\`\`\``), [{ t: "code", lang: "ts", v: code }]);
    assert.deepEqual(p("~~~\nraw\n~~~"), [{ t: "code", lang: "", v: "raw" }]);
    // a longer fence holds a shorter one; an unclosed fence runs to the end
    assert.deepEqual(p("````md\n```\nx\n```\n````"), [{ t: "code", lang: "md", v: "```\nx\n```" }]);
    assert.deepEqual(p("```\nopen\nforever"), [{ t: "code", lang: "", v: "open\nforever" }]);
  }
  // tables have head rows and alignment
  {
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
  }
});

/** The host a link shows after it, for the markdown of one link. */
const shown = (md: string): string | null => {
  const link = inline(md).find((n): n is Extract<Inline, { t: "link" }> => n.t === "link");
  assert.ok(link, md);
  return linkHost(link.href, link.c);
};

test("test_a_link_shows_the_host_it_goes_to_unless_its_label_names_that_host_as_a_whole", () => {
  const SHOWN: [string, string | null][] = [
    // a label that names another site, or none: the host it goes to
    ["[https://github.com/acme/app/pull/42](https://evil.example/login)", "evil.example"],
    ["[the pull request](https://github.com/acme/app/pull/42)", "github.com"],
    ["[github.com](https://github.com@evil.example/x)", "evil.example"], // userinfo is no host
    ["[**bold** words](http://EVIL.example:8080/x)", "evil.example"],
    ["[notgithub.com](https://github.com/x)", "github.com"],
    ["[github.com.evil.example](https://github.com/x)", "github.com"],
    ["[github.com-login](https://github.com/x)", "github.com"],
    ["[Trang chủ](https://đường.example/x)", "xn--ng-pma05d708i.example"],
    ["[](https://github.com/x)", "github.com"],
    // a label that names the host, and an autolink: nothing to add
    ["[github.com/acme](https://github.com/acme)", null],
    ["[`GitHub.com`](https://github.com/acme)", null],
    ["[the repo on docs.github.com](https://docs.github.com/x)", null],
    ["see https://github.com/acme/app now", null],
    ["<https://github.com/acme/app>", null],
  ];
  for (const [md, want] of SHOWN) assert.equal(shown(md), want, md);
  assert.equal(linkHost("mailto:a@b.c", [{ t: "text", v: "mail me" }]), null);
  assert.equal(linkHost("not a url", [{ t: "text", v: "x" }]), null);
  assert.equal(linkHost("", []), null);
  assert.equal(shown("[github.com](https://github.com./x)"), null); // a host's trailing dot
  assert.equal(shown("[GITHUB.COM](https://GitHub.com/x)"), null);
});
