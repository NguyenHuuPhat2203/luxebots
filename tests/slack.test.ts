import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, deliver, post } from "../src/integrations/slack.ts";
import { InvalidValueError, OperatingSystemError } from "../src/std/compat.ts";

const URL = "https://hooks.slack.com/services/T0/B0/SECRET";

test("test_post_escapes_the_control_characters_and_reports_a_network_error_or_slacks_own_words_without_the_webhook_url", async () => {
  // the control characters are escaped so a mail cannot mention the channel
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

  // what node's fetch throws is a bare "fetch failed" with the reason in `cause`
  const down = (async () => {
    throw new TypeError("fetch failed", {
      cause: new Error("getaddrinfo ENOTFOUND hooks.slack.com"),
    });
  }) as unknown as typeof fetch;
  await assert.rejects(post(URL, "hi", down), (e) => {
    assert.ok(e instanceof OperatingSystemError);
    assert.equal(e.message, "Slack unreachable: getaddrinfo ENOTFOUND hooks.slack.com");
    assert.ok(!e.message.includes("SECRET"), e.message);
    return true;
  });

  // Slack's own words when it answers with an error
  const refused = (async () =>
    new Response("channel_not_found", { status: 404 })) as unknown as typeof fetch;
  await assert.rejects(post(URL, "hi", refused), /Slack answered 404 channel_not_found/);
});

test("test_deliver_hands_a_post_that_did_not_arrive_to_failed_and_connect_posts_a_test_message_only_to_a_webhook", async () => {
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
  await deliver(failing(new OperatingSystemError("Slack answered 404 no_service")), URL, "x", (w) =>
    said.push(w),
  );
  await deliver(failing(new InvalidValueError("not a Slack incoming webhook")), URL, "x", (w) =>
    said.push(w),
  );
  assert.deepEqual(sent, ["hi"]);
  assert.deepEqual(said, ["Slack answered 404 no_service", "not a Slack incoming webhook"]);
  await assert.rejects(
    deliver(failing(new TypeError("bug")), URL, "x", () => {}),
    TypeError,
  ); // a bug is raised, not told to the user

  const posted: [string, string][] = [];
  const send = async (u: string, t: string) => void posted.push([u, t]);
  assert.equal(await connect(send, URL, "hello"), URL);
  assert.deepEqual(posted, [[URL, "hello"]]);
  for (const other of ["https://example.com/hook", "", "http://hooks.slack.com/services/T0/B0/X"]) {
    await assert.rejects(connect(send, other, "hello"), InvalidValueError, other);
  }
  assert.equal(posted.length, 1); // nothing was posted to another site
});
