import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, deliver, type Post, post } from "../src/integrations/slack.ts";
import { InvalidValueError, OperatingSystemError } from "../src/std/compat.ts";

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
    await post(URL, text, fetchFn);
    assert.deepEqual(sent.at(-1), { text: want }, JSON.stringify(text));
  }

  const down = (async () => {
    throw new TypeError("fetch failed", {
      cause: new Error("getaddrinfo ENOTFOUND hooks.slack.com"),
    });
  }) as unknown as typeof fetch;
  await assert.rejects(post(URL, "hi", down), (error) => {
    assert.ok(error instanceof OperatingSystemError);
    assert.equal(error.message, "Slack unreachable: getaddrinfo ENOTFOUND hooks.slack.com");
    assert.ok(!error.message.includes("SECRET"), error.message);
    return true;
  });

  const refused = (async () =>
    new Response("channel_not_found", { status: 404 })) as unknown as typeof fetch;
  await assert.rejects(post(URL, "hi", refused), /Slack answered 404 channel_not_found/);
});

test("test_deliver_hands_a_post_that_did_not_arrive_to_failed_and_connect_posts_a_test_message_only_to_a_webhook", async () => {
  const sent: string[] = [];
  const said: string[] = [];
  const failing =
    (error: unknown): Post =>
    async (): Promise<never> => {
      throw error;
    };
  await deliver(
    async (_url: string, text: string) => void sent.push(text),
    URL,
    "hi",
    (why) => said.push(why),
  );
  await deliver(
    failing(new OperatingSystemError("Slack answered 404 no_service")),
    URL,
    "x",
    (why) => said.push(why),
  );
  await deliver(failing(new InvalidValueError("not a Slack incoming webhook")), URL, "x", (why) =>
    said.push(why),
  );
  assert.deepEqual(sent, ["hi"]);
  assert.deepEqual(said, ["Slack answered 404 no_service", "not a Slack incoming webhook"]);
  await assert.rejects(
    deliver(failing(new TypeError("bug")), URL, "x", () => {}),
    TypeError,
  );

  const posted: [string, string][] = [];
  const send = async (url: string, text: string): Promise<void> => void posted.push([url, text]);
  assert.equal(await connect(send, URL, "hello"), URL);
  assert.deepEqual(posted, [[URL, "hello"]]);
  for (const other of ["https://example.com/hook", "", "http://hooks.slack.com/services/T0/B0/X"]) {
    await assert.rejects(connect(send, other, "hello"), InvalidValueError, other);
  }
  assert.equal(posted.length, 1);
});
