import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, deliver, post } from "../src/integrations/slack.ts";
import { OSError, ValueError } from "../src/std/compat.ts";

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

test("test_deliver_hands_a_post_that_did_not_arrive_to_failed_and_raises_a_bug", async () => {
  const sent: string[] = [];
  const said: string[] = [];
  const failing = (e: unknown) => async () => {
    throw e;
  };
  await deliver(
    async (_u, t) => void sent.push(t),
    URL,
    "hi",
    (why) => said.push(why),
  );
  await deliver(failing(new OSError("Slack answered 404 no_service")), URL, "x", (w) =>
    said.push(w),
  );
  await deliver(failing(new ValueError("not a Slack incoming webhook")), URL, "x", (w) =>
    said.push(w),
  );
  assert.deepEqual(sent, ["hi"]);
  assert.deepEqual(said, ["Slack answered 404 no_service", "not a Slack incoming webhook"]);
  await assert.rejects(
    deliver(failing(new TypeError("bug")), URL, "x", () => {}),
    TypeError,
  );
});

test("test_connect_posts_a_test_message_and_returns_the_url_only_for_a_webhook", async () => {
  const sent: [string, string][] = [];
  const send = async (u: string, t: string) => void sent.push([u, t]);
  assert.equal(await connect(send, URL, "hello"), URL);
  assert.deepEqual(sent, [[URL, "hello"]]);
  await assert.rejects(connect(send, "https://example.com/hook", "hello"), ValueError);
  assert.equal(sent.length, 1); // nothing was posted to another site
});
