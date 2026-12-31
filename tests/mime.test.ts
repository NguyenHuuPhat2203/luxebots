import assert from "node:assert/strict";
import { test } from "node:test";
import { addresses, bytesText, decodeWords, htmlText } from "../src/mail/mime.ts";

test("test_encoded_words_are_decoded_and_plain_text_is_left", () => {
  const CASES: [string, string][] = [
    ["=?UTF-8?B?SMOgIE7hu5lp?=", "Hà Nội"],
    ["=?UTF-8?Q?Ti=E1=BA=BFng_Vi=E1=BB=87t?=", "Tiếng Việt"],
    ["=?ISO-8859-1?Q?Caf=E9_au_lait?=", "Café au lait"],
    ["=?UTF-8?Q?ab?= =?UTF-8?Q?cd?=", "abcd"],
    ["=?UTF-8?Q?ab?=\r\n =?UTF-8?Q?cd?=", "abcd"],
    ["Re: =?UTF-8?Q?ab?= tail =?UTF-8?Q?cd?=", "Re: ab tail cd"],
    ["plain =text= here", "plain =text= here"],
    ["=?utf-8?q?x=C3=A9?=", "xé"],
    ["=?utf-8*en?q?x?=", "x"],
    ["=?x-nope?Q?caf=C3=A9?=", "café"],
    ["=?UTF-8?Q?a=b?=", "a=b"],
    ["=?UTF-8?B??=", ""],
    ["", ""],
  ];
  for (const [input, want] of CASES) assert.equal(decodeWords(input), want, JSON.stringify(input));
});

test("test_html_text_drops_tags_decodes_entities_and_breaks_lines", () => {
  const CASES: [string, string][] = [
    [
      "<html><head><title>T</title></head><body><style>p{}</style><script>x()</script>" +
        "<!-- note --><b>Hi</b> <i>there</i></body></html>",
      "Hi there",
    ],
    ["<STYLE>p{}</STYLE>x<SCRIPT type=a>y()</SCRIPT >z", "xz"],
    ["a&amp;b &lt;c&gt; &quot;d&quot; &apos;e&apos; f&nbsp;g", `a&b <c> "d" 'e' f g`],
    ["&#233; &#x1F600; &amp;lt;", "é \u{1F600} &lt;"],
    ["&#X41;&#1114111;", "A\u{10ffff}"],
    ["&bogus; &#0; &#x110000; &AMP; &#xZZ;", "&bogus; &#0; &#x110000; &AMP; &#xZZ;"],
    [
      "a<br>b<br/>c<br><p>d</p><div>e</div>\n\n\n<p>f</p><ul><li>g</li></ul>",
      "a\nb\nc\nd\ne\n\nf\ng",
    ],
    ["a\r\nb\r\nc", "a\nb\nc"],
    ["a<br>\r\nb", "a\n\nb"],
    ["a   \t b", "a b"],
    ["<p>Xin chào&nbsp;<b>bạn</b></p><h1>Tiếng Việt</h1>", "Xin chào bạn\nTiếng Việt"],
    ["", ""],
    ["<br><br><br><br>", ""],
  ];
  for (const [input, want] of CASES) assert.equal(htmlText(input), want, JSON.stringify(input));
});

test("test_addresses_and_charsets_are_read", () => {
  const ADDRESSES: [string, string[]][] = [
    [`"Doe, John" <j@x.com>, b@y.org, Ann <a@z.io>`, ["j@x.com", "b@y.org", "a@z.io"]],
    [`"Nguyễn Văn A" <a@x.vn>; c@w.net`, ["a@x.vn", "c@w.net"]],
    ["b@y.org (Bob)", ["b@y.org"]],
    ["a@x.com, a@x.com", ["a@x.com", "a@x.com"]],
    ["no address here", []],
    ["", []],
  ];
  for (const [input, want] of ADDRESSES)
    assert.deepEqual(addresses(input), want, JSON.stringify(input));

  const bytes = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);
  assert.equal(bytesText(bytes, "windows-1252"), "café");
  assert.equal(bytesText(bytes, "ISO-8859-1"), "café");
  assert.equal(bytesText(Buffer.from("café"), "x-nope"), "café");
  assert.equal(bytesText(Buffer.from("café")), "café");
  assert.equal(bytesText(Uint8Array.from([0x68, 0, 0x69, 0]), "utf-16le"), "hi");
  assert.equal(bytesText(Uint8Array.from([0xff])), "\ufffd");
  assert.equal(bytesText(new Uint8Array()), "");
});

const MEGABYTE = 1_000_000;
const LINEAR_WITHIN_MS = 1000;

const filled = (piece: string): string => piece.repeat(Math.ceil(MEGABYTE / piece.length));

test("test_a_megabyte_of_hostile_html_or_addresses_is_read_in_under_a_second", () => {
  const hostile = [
    "<",
    "<a",
    "<!--",
    "<script>",
    "<style ",
    "<br ",
    "</p ",
    "<script></script ",
    "&",
    " ",
  ];
  for (const piece of hostile) {
    const started = performance.now();
    htmlText(filled(piece));
    assert.ok(performance.now() - started < LINEAR_WITHIN_MS, `htmlText of ${piece}`);
  }
  for (const piece of ["a", "@", "a@"]) {
    const started = performance.now();
    addresses(filled(piece));
    assert.ok(performance.now() - started < LINEAR_WITHIN_MS, `addresses of ${piece}`);
  }
});
