import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MESSAGE_CHARS,
  markdownToTelegramHtml,
  TelegramBot,
} from "../src/integrations/telegram.ts";
import { SystemFailureError } from "../src/std/errors.ts";
import { splitForMessages } from "../src/std/text.ts";

const TOKEN = "123:SECRET-TOKEN";

test("test_pieces_never_split_an_emoji_and_html_tags_only_whole_pairs", () => {
  const emoji = `${"a".repeat(MESSAGE_CHARS - 1)}\u{1F600}tail`;
  const parts = splitForMessages(emoji, MESSAGE_CHARS);
  assert.equal(parts.join(""), emoji);
  assert.ok(parts.every((x) => x.length <= MESSAGE_CHARS && !/[\ud800-\udbff]$/.test(x)));

  assert.deepEqual(splitForMessages("", MESSAGE_CHARS), []);
  assert.equal(splitForMessages("a".repeat(MESSAGE_CHARS), MESSAGE_CHARS).length, 1);
  assert.deepEqual(
    splitForMessages("a".repeat(MESSAGE_CHARS + 1), MESSAGE_CHARS).map((x) => x.length),
    [MESSAGE_CHARS, 1],
  );
  assert.deepEqual(
    splitForMessages("x".repeat(25), 10).map((x) => x.length),
    [10, 10, 5],
  );
  assert.deepEqual(splitForMessages("ab\ncd", 4), ["ab\n", "cd"]);
  assert.deepEqual(splitForMessages("a\r\nb\r\n", 3), ["a\r\n", "b\r\n"]);
  assert.deepEqual(splitForMessages("é".repeat(5), 2), ["éé", "éé", "é"]);

  assert.equal(
    markdownToTelegramHtml("**b** *i* `x<y` a_b_c"),
    "<b>b</b> <i>i</i> <code>x&lt;y</code> a_b_c",
  );
  assert.equal(
    markdownToTelegramHtml("see src/__init__.py, _done_"),
    "see src/__init__.py, <i>done</i>",
  );
  assert.equal(
    markdownToTelegramHtml("```py\nif a < b: **x**\n```"),
    "<pre>if a &lt; b: **x**\n</pre>",
  );
  assert.equal(markdownToTelegramHtml("half **open and `code"), "half **open and `code");
  assert.equal(
    markdownToTelegramHtml("**Chào** _bạn_ `mã`"),
    "<b>Chào</b> <i>bạn</i> <code>mã</code>",
  );
  assert.equal(markdownToTelegramHtml("a < b & c > d"), "a &lt; b &amp; c &gt; d");
  assert.equal(markdownToTelegramHtml("**a *b* c**"), "<b>a <i>b</i> c</b>");
  assert.equal(markdownToTelegramHtml(""), "");
  const text = "line\n".repeat(1000);
  const lines = splitForMessages(text, 300);
  assert.ok(lines.join("") === text && lines.every((x) => x.length <= 300 && x.endsWith("\n")));
});

test("test_bot_calls_return_result_errors_name_telegrams_words_without_the_token_and_download_asks_for_the_path_first", async () => {
  const calls: { url: string; body: unknown }[] = [];
  const answers = [
    new Response(JSON.stringify({ ok: true, result: { id: 1 } })),
    new Response(JSON.stringify({ ok: false, description: "Unauthorized" }), { status: 401 }),
    new Response("not json", { status: 502 }),
  ];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return answers.shift();
  }) as unknown as typeof fetch;
  const bot = new TelegramBot(TOKEN, fake);
  assert.deepEqual(await bot.call("getMe", { a: 1 }, { timeoutS: 5 }), { id: 1 });
  assert.equal(calls[0].url, `https://api.telegram.org/bot${TOKEN}/getMe`);
  assert.deepEqual(calls[0].body, { a: 1 });
  await assert.rejects(bot.call("getMe"), (error: Error) => {
    assert.ok(error instanceof SystemFailureError);
    assert.equal(error.message, "Telegram answered 401 Unauthorized");
    return true;
  });
  await assert.rejects(bot.call("getMe"), /Telegram answered 502$/);

  const down = new TelegramBot(TOKEN, (async () => {
    throw new Error("connect failed");
  }) as unknown as typeof fetch);
  await assert.rejects(down.call("getMe"), (error: Error) => {
    assert.ok(
      error instanceof SystemFailureError && error.message.startsWith("Telegram unreachable"),
    );
    assert.ok(!error.message.includes(TOKEN));
    return true;
  });

  const urls: string[] = [];
  const files = (async (url: string) => {
    urls.push(url);
    return url.includes("/getFile")
      ? new Response(JSON.stringify({ ok: true, result: { file_path: "photos/a.jpg" } }))
      : new Response(new Uint8Array([1, 2, 3]));
  }) as unknown as typeof fetch;
  const bytes = await new TelegramBot(TOKEN, files).download("F1");
  assert.deepEqual([...bytes], [1, 2, 3]);
  assert.equal(urls[1], `https://api.telegram.org/file/bot${TOKEN}/photos/a.jpg`);

  const gone = new TelegramBot(TOKEN, (async (url: string) =>
    url.includes("/getFile")
      ? new Response(JSON.stringify({ result: { file_path: "x" } }))
      : new Response("", { status: 404, statusText: "Not Found" })) as unknown as typeof fetch);
  await assert.rejects(gone.download("F1"), (error: Error) => {
    assert.ok(
      error instanceof SystemFailureError &&
        error.message.startsWith("Telegram file not downloaded"),
    );
    assert.ok(!error.message.includes(TOKEN));
    return true;
  });
});
