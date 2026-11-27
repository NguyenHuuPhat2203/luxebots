import assert from "node:assert/strict";
import { test } from "node:test";
import { Bot, html, LIMIT } from "../src/integrations/telegram.ts";
import { OSError, pieces } from "../src/std/compat.ts";

test("test_pieces_never_split_an_emoji_at_telegrams_cut", () => {
  const text = `${"a".repeat(LIMIT - 1)}\u{1F600}tail`;
  const parts = pieces(text, LIMIT);
  assert.equal(parts.join(""), text);
  assert.ok(parts.every((x) => x.length <= LIMIT && !/[\ud800-\udbff]$/.test(x)));
});

const TOKEN = "123:SECRET-TOKEN";

test("test_bot_calls_return_result_and_errors_name_telegrams_words_without_the_token", async () => {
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
  const bot = new Bot(TOKEN, fake);
  assert.deepEqual(await bot.call("getMe", 5, { a: 1 }), { id: 1 });
  assert.equal(calls[0].url, `https://api.telegram.org/bot${TOKEN}/getMe`);
  assert.deepEqual(calls[0].body, { a: 1 });
  await assert.rejects(bot.call("getMe"), (e: Error) => {
    assert.ok(e instanceof OSError);
    assert.equal(e.message, "Telegram answered 401 Unauthorized");
    return true;
  });
  await assert.rejects(bot.call("getMe"), /Telegram answered 502$/);

  const down = new Bot(TOKEN, (async () => {
    throw new Error("connect failed");
  }) as unknown as typeof fetch);
  await assert.rejects(down.call("getMe"), (e: Error) => {
    assert.ok(e instanceof OSError && e.message.startsWith("Telegram unreachable"));
    assert.ok(!e.message.includes(TOKEN));
    return true;
  });
});

test("test_bot_download_asks_for_the_path_then_fetches_the_file", async () => {
  const urls: string[] = [];
  const fake = (async (url: string) => {
    urls.push(url);
    return url.includes("/getFile")
      ? new Response(JSON.stringify({ ok: true, result: { file_path: "photos/a.jpg" } }))
      : new Response(new Uint8Array([1, 2, 3]));
  }) as unknown as typeof fetch;
  const bytes = await new Bot(TOKEN, fake).download("F1");
  assert.deepEqual([...bytes], [1, 2, 3]);
  assert.equal(urls[1], `https://api.telegram.org/file/bot${TOKEN}/photos/a.jpg`);

  const gone = new Bot(TOKEN, (async (url: string) =>
    url.includes("/getFile")
      ? new Response(JSON.stringify({ result: { file_path: "x" } }))
      : new Response("", { status: 404, statusText: "Not Found" })) as unknown as typeof fetch);
  await assert.rejects(gone.download("F1"), (e: Error) => {
    assert.ok(e instanceof OSError && e.message.startsWith("Telegram file not downloaded"));
    assert.ok(!e.message.includes(TOKEN));
    return true;
  });
});

test("test_html_tags_only_whole_pairs_and_pieces_cut_at_line_ends", () => {
  assert.equal(html("**b** *i* `x<y` a_b_c"), "<b>b</b> <i>i</i> <code>x&lt;y</code> a_b_c");
  assert.equal(html("see src/__init__.py, _done_"), "see src/__init__.py, <i>done</i>");
  assert.equal(html("```py\nif a < b: **x**\n```"), "<pre>if a &lt; b: **x**\n</pre>");
  assert.equal(html("half **open and `code"), "half **open and `code"); // a draft cut mid-way
  const text = "line\n".repeat(1000);
  const parts = pieces(text, 300);
  assert.ok(parts.join("") === text && parts.every((x) => x.length <= 300 && x.endsWith("\n")));
});
