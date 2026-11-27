import assert from "node:assert/strict";
import { test } from "node:test";
import { addresses, bytesText, decodeWords, htmlText } from "../src/mail/mime.ts";

test("test_a_b_encoded_word_is_decoded", () => {
  assert.equal(decodeWords("=?UTF-8?B?SMOgIE7hu5lp?="), "Hà Nội");
});

test("test_a_q_encoded_word_is_decoded_with_underscore_as_space", () => {
  assert.equal(decodeWords("=?ISO-8859-1?Q?Caf=E9_au_lait?="), "Café au lait");
});

test("test_encoded_words_side_by_side_are_joined_without_the_space_between", () => {
  assert.equal(decodeWords("=?UTF-8?Q?ab?= =?UTF-8?Q?cd?="), "abcd");
  assert.equal(decodeWords("Re: =?UTF-8?Q?ab?= tail =?UTF-8?Q?cd?="), "Re: ab tail cd");
});

test("test_plain_and_lowercase_text_is_left_as_it_is", () => {
  assert.equal(decodeWords("plain =text= here"), "plain =text= here");
  assert.equal(decodeWords("=?utf-8?q?x=C3=A9?="), "xé");
});

test("test_html_text_drops_tags_and_the_head_style_script_and_comments", () => {
  const html =
    "<html><head><title>T</title></head><body><style>p{}</style><script>x()</script>" +
    "<!-- note --><b>Hi</b> <i>there</i></body></html>";
  assert.equal(htmlText(html), "Hi there");
});

test("test_html_text_decodes_named_and_numeric_entities_once", () => {
  assert.equal(
    htmlText("a&amp;b &lt;c&gt; &quot;d&quot; &apos;e&apos; f&nbsp;g"),
    `a&b <c> "d" 'e' f g`,
  );
  assert.equal(htmlText("&#233; &#x1F600; &amp;lt;"), "é \u{1F600} &lt;");
});

test("test_html_text_breaks_lines_at_br_and_block_ends_and_squeezes_blanks", () => {
  assert.equal(
    htmlText("a<br>b<br/>c<br><p>d</p><div>e</div>\n\n\n<p>f</p><ul><li>g</li></ul>"),
    "a\nb\nc\nd\ne\n\nf\ng",
  );
});

test("test_addresses_reads_quoted_names_and_many_addresses", () => {
  assert.deepEqual(addresses(`"Doe, John" <j@x.com>, b@y.org, Ann <a@z.io>`), [
    "j@x.com",
    "b@y.org",
    "a@z.io",
  ]);
  assert.deepEqual(addresses(""), []);
});

test("test_bytes_text_reads_latin_charsets_and_unknown_ones_as_utf8", () => {
  const bytes = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);
  assert.equal(bytesText(bytes, "windows-1252"), "café");
  assert.equal(bytesText(bytes, "ISO-8859-1"), "café");
  assert.equal(bytesText(Buffer.from("café"), "x-nope"), "café");
  assert.equal(bytesText(Buffer.from("café")), "café");
});
