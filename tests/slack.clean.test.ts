import assert from "node:assert/strict";
import { test } from "node:test";
import { OSError } from "../src/compat.ts";
import { post } from "../src/slack.ts";

const URL = "https://hooks.slack.com/services/T0/B0/SECRET";

test("test_post_escapes_the_control_characters_so_a_mail_cannot_mention_the_channel", async () => {
  let sent: unknown;
  const fetchFn = (async (_url: string, init: RequestInit) => {
    sent = JSON.parse(String(init.body));
    return new Response("ok");
  }) as unknown as typeof fetch;
  await post(URL, "<!channel> a & b", fetchFn);
  assert.deepEqual(sent, { text: "&lt;!channel&gt; a &amp; b" });
});

test("test_post_reports_a_network_error_without_the_webhook_url", async () => {
  // what node's fetch throws: a bare "fetch failed" with the reason in `cause`
  const fetchFn = (async () => {
    throw new TypeError("fetch failed", {
      cause: new Error("getaddrinfo ENOTFOUND hooks.slack.com"),
    });
  }) as unknown as typeof fetch;
  await assert.rejects(post(URL, "hi", fetchFn), (e) => {
    assert.ok(e instanceof OSError);
    assert.equal(e.message, "Slack unreachable: getaddrinfo ENOTFOUND hooks.slack.com");
    assert.ok(!e.message.includes("SECRET"), e.message);
    return true;
  });
});

test("test_post_carries_slacks_own_words_when_it_answers_with_an_error", async () => {
  const fetchFn = (async () =>
    new Response("channel_not_found", { status: 404 })) as unknown as typeof fetch;
  await assert.rejects(post(URL, "hi", fetchFn), /Slack answered 404 channel_not_found/);
});
