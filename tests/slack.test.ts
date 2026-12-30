import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, deliver, type Post, postNote } from "../src/integrations/slack.ts";
import { InvalidValueError, SystemFailureError } from "../src/std/errors.ts";

const URL = "https://hooks.slack.com/services/T0/B0/SECRET";

test("test_post_escapes_the_control_characters_and_reports_a_network_error_or_slacks_own_words_without_the_webhook_url", async () => {
  const sent: unknown[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response("ok");
  }) as unknown as typeof fetch;
  const ESCAPED: [string, string][] = [
    ["<!channel> a & b", "&lt;!channel&gt; a &amp; b"],
    ["<@U0ME> <!here|here>", "&lt;@U0ME&gt; &lt;!here|here&gt;"],
    ["&amp; already", "&amp;amp; already"],
    ["xin chào <anh> & chị", "xin chào &lt;anh&gt; &amp; chị"],
    ["", ""],
    ["plain", "plain"],
  ];
  for (const [text, want] of ESCAPED) {
    await postNote(URL, text, fetchFn);
    assert.deepEqual(sent.at(-1), { text: want }, JSON.stringify(text));
  }

  const down = (async () => {
    throw new TypeError("fetch failed", {
      cause: new Error("getaddrinfo ENOTFOUND hooks.slack.com"),
    });
  }) as unknown as typeof fetch;
  await assert.rejects(postNote(URL, "hi", down), (error) => {
    assert.ok(error instanceof SystemFailureError);
    assert.equal(error.message, "Slack unreachable: getaddrinfo ENOTFOUND hooks.slack.com");
    assert.ok(!error.message.includes("SECRET"), error.message);
    return true;
  });

  const refused = (async () =>
    new Response("channel_not_found", { status: 404 })) as unknown as typeof fetch;
  await assert.rejects(postNote(URL, "hi", refused), /Slack answered 404 channel_not_found/);
});

test("test_deliver_hands_a_post_that_did_not_arrive_to_failed_and_connect_posts_a_test_message_only_to_a_webhook", async () => {
  const sent: string[] = [];
  const said: string[] = [];
  const failing =
    (error: unknown): Post =>
    async (): Promise<never> => {
      throw error;
    };
  const onFailure = (why: string): void => void said.push(why);
  await deliver({
    send: async (_url: string, text: string) => void sent.push(text),
    url: URL,
    text: "hi",
    onFailure,
  });
  for (const error of [
    new SystemFailureError("Slack answered 404 no_service"),
    new InvalidValueError("not a Slack incoming webhook"),
  ]) {
    await deliver({ send: failing(error), url: URL, text: "x", onFailure });
  }
  assert.deepEqual(sent, ["hi"]);
  assert.deepEqual(said, ["Slack answered 404 no_service", "not a Slack incoming webhook"]);
  await assert.rejects(
    deliver({ send: failing(new TypeError("bug")), url: URL, text: "x", onFailure }),
    TypeError,
  );

  const posted: [string, string][] = [];
  const send = async (url: string, text: string): Promise<void> => void posted.push([url, text]);
  assert.equal(await connect({ send, url: URL, hello: "hello" }), URL);
  assert.deepEqual(posted, [[URL, "hello"]]);
  for (const other of ["https://example.com/hook", "", "http://hooks.slack.com/services/T0/B0/X"]) {
    await assert.rejects(connect({ send, url: other, hello: "hello" }), InvalidValueError, other);
  }
  assert.equal(posted.length, 1);
});
