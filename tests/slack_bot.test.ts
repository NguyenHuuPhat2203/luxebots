import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MESSAGE_CHARS,
  SlackError,
  Socket,
  type SocketTiming,
  Web,
  type WebSocketLike,
} from "../src/integrations/slack_bot.ts";
import { OperatingSystemError } from "../src/std/compat.ts";

const BOT = "xoxb-SECRET-BOT-TOKEN";
const APP = "xapp-SECRET-APP-TOKEN";

// biome-ignore lint/suspicious/noExplicitAny: Slack payloads are JSON, read by key
type Json = Record<string, any>;

const reply = (body: Json, init: ResponseInit = {}) => new Response(JSON.stringify(body), init);

/** A fetch that answers from a list, in order, and records every call. */
function fakeFetch(answers: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

// -- Socket Mode ------------------------------------------------------------------------

class FakeSocket implements WebSocketLike {
  sent: Json[] = [];
  closed = false;
  readonly url: string;
  private readonly log: string[];
  private fns: Record<string, ((e: never) => void)[]> = {};
  constructor(url: string, log: string[]) {
    this.url = url;
    this.log = log;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
    this.log.push("ack");
  }
  close(): void {
    this.closed = true;
  }
  addEventListener(type: string, fn: (e: never) => void): void {
    this.fns[type] = [...(this.fns[type] ?? []), fn];
  }
  emit(type: string, e: unknown): void {
    for (const fn of this.fns[type] ?? []) fn(e as never);
  }
  recv(p: unknown): void {
    this.emit("message", { data: JSON.stringify(p) });
  }
}

/** Waits for `cond` itself (a poll with a generous deadline), never for a guessed duration. */
async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

const opened = (n: number) => reply({ ok: true, url: `wss://s${n}` });

function rig(
  onEvent: (type: string, payload: Json) => Json | undefined = () => undefined,
  answers: (Response | Error)[] = [opened(1), opened(2), opened(3), opened(4)],
  timing: SocketTiming = { backoff: 1 },
) {
  const sockets: FakeSocket[] = [];
  const log: string[] = [];
  const { fn, calls } = fakeFetch(answers);
  const socket = new Socket(
    APP,
    onEvent,
    (url) => {
      const s = new FakeSocket(url, log);
      sockets.push(s);
      return s;
    },
    timing,
    fn,
  );
  const ac = new AbortController();
  const done = socket.run(ac.signal);
  return { socket, sockets, calls, log, ac, done };
}

test("test_web_posts_json_or_form_with_the_bearer_token_answers_the_response_url_without_it_and_sends_replies_as_form_fields", async () => {
  {
    const { fn, calls } = fakeFetch([
      reply({ ok: true, ts: "1.2", channel: "D1" }),
      reply({ ok: true, user: { real_name: "Ada" } }),
    ]);
    const web = new Web(BOT, fn);
    const posted = await web.call("chat.postMessage", { channel: "D1", text: "hi" });
    assert.equal(posted.ts, "1.2");
    assert.equal(calls[0].url, "https://slack.com/api/chat.postMessage");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${BOT}`);
    assert.equal(headers["Content-Type"], "application/json; charset=utf-8");
    assert.deepEqual(JSON.parse(calls[0].init.body as string), { channel: "D1", text: "hi" });

    // the methods that read take form fields only
    await web.call("users.info", { user: "U1" });
    const form = calls[1].init.headers as Record<string, string>;
    assert.equal(form["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(calls[1].init.body, "user=U1");
    assert.equal(MESSAGE_CHARS, 3500);
  }
  {
    const { fn, calls } = fakeFetch([reply({ ok: true, messages: [] })]);
    const web = new Web(BOT, fn);
    await web.call("conversations.replies", { channel: "C1", ts: "1.2", limit: 20 });
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(calls[0].init.body, "channel=C1&ts=1.2&limit=20");
  }
  {
    const url = "https://hooks.slack.com/commands/T1/1/SECRETPATH";
    const { fn, calls } = fakeFetch([
      new Response("ok"),
      new Response("invalid_payload", { status: 400 }),
      new Error("offline"),
    ]);
    const web = new Web(BOT, fn);
    await web.respond(url, { response_type: "ephemeral", text: "x" });
    assert.equal(calls[0].url, url);
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, undefined); // the url is its own authority
    assert.deepEqual(JSON.parse(calls[0].init.body as string), {
      response_type: "ephemeral",
      text: "x",
    });

    await assert.rejects(web.respond(url, {}), (e: Error) => {
      assert.ok(e instanceof OperatingSystemError);
      assert.equal(e.message, "Slack answered 400 invalid_payload");
      return true;
    });
    await assert.rejects(web.respond(url, {}), (e: Error) => {
      assert.ok(e.message.startsWith("Slack unreachable"));
      assert.ok(!e.message.includes("SECRETPATH") && !e.message.includes(BOT));
      return true;
    });
    await assert.rejects(web.respond("https://evil.example/x", {}), /not a Slack response url/);
    await assert.rejects(web.respond("not a url", {}), /not a Slack response url/);
    assert.equal(calls.length, 3); // the last never left
  }
});

test("test_web_says_slacks_error_code_and_never_the_token_and_waits_retry_after_on_429_once", async () => {
  {
    const { fn } = fakeFetch([
      reply({ ok: false, error: "channel_not_found" }),
      reply({
        ok: false,
        error: "invalid_blocks",
        response_metadata: { messages: ["[ERROR] bad block"] },
      }),
      reply({ error: "fatal_error" }, { status: 500 }),
      new Error(`connect to ${BOT} failed`.replace(BOT, "host")),
    ]);
    const web = new Web(BOT, fn);
    await assert.rejects(web.call("chat.postMessage", {}), (e: Error) => {
      assert.ok(e instanceof SlackError && e instanceof OperatingSystemError);
      assert.equal(e.code, "channel_not_found");
      assert.equal(e.message, "Slack answered channel_not_found");
      return true;
    });
    await assert.rejects(
      web.call("chat.postMessage", {}),
      (e: Error) => e.message === "Slack answered invalid_blocks ([ERROR] bad block)",
    );
    await assert.rejects(web.call("chat.update", {}), (e: Error) => {
      return e instanceof OperatingSystemError && e.message === "Slack answered 500 fatal_error";
    });
    await assert.rejects(web.call("chat.update", {}), (e: Error) => {
      assert.ok(e instanceof OperatingSystemError && e.message.startsWith("Slack unreachable"));
      assert.ok(!e.message.includes(BOT));
      return true;
    });
  }
  {
    const limited = () =>
      reply({ ok: false, error: "ratelimited" }, { status: 429, headers: { "Retry-After": "0" } });
    const { fn, calls } = fakeFetch([
      limited(),
      reply({ ok: true, ts: "9" }),
      limited(),
      limited(),
    ]);
    const web = new Web(BOT, fn);
    assert.equal((await web.call("chat.postMessage", {})).ts, "9");
    assert.equal(calls.length, 2);
    // a second 429 in a row is an error, not another wait
    await assert.rejects(web.call("chat.postMessage", {}), /Slack answered 429 ratelimited/);
    assert.equal(calls.length, 4);
  }
});

test("test_web_download_sends_the_token_only_to_slacks_files_and_stops_reading_past_its_byte_limit", async () => {
  {
    const { fn, calls } = fakeFetch([
      new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } }),
      new Response("<html>sign in</html>", { headers: { "Content-Type": "text/html" } }),
    ]);
    const web = new Web(BOT, fn);
    assert.deepEqual(
      [...(await web.download("https://files.slack.com/files-pri/T-F/a.png"))],
      [1, 2, 3],
    );
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${BOT}`);
    await assert.rejects(web.download("https://files.slack.com/files-pri/T-F/b.png"), /sign-in/);
    await assert.rejects(web.download("https://evil.example/a.png"), (e: Error) => {
      assert.ok(e instanceof OperatingSystemError && !e.message.includes(BOT));
      return true;
    });
    assert.equal(calls.length, 2); // the third never left
  }
  {
    let pulls = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        if (pulls >= 5) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const { fn } = fakeFetch([new Response(body, { headers: { "Content-Type": "image/png" } })]);
    const web = new Web(BOT, fn);
    await assert.rejects(
      web.download("https://files.slack.com/files-pri/T-F/big.png", undefined, 5),
      (e: Error) =>
        e instanceof OperatingSystemError &&
        e.message === "Slack file not downloaded: more than 5 bytes",
    );
    assert.ok(pulls <= 3); // stopped reading before draining the stream
    assert.equal(cancelled, true); // explicitly aborted underlying body
    await assert.rejects(
      web.download("https://files.slack.com.evil.example/a.png"),
      /not a Slack file url/,
    );
    await assert.rejects(
      web.download("files.slack.com/files-pri/T-F/a.png"),
      /not a Slack file url/,
    ); // no scheme: not a url at all
  }
});

test("test_the_socket_opens_with_the_app_token_acks_each_envelope_before_its_slow_work_and_acks_a_handler_that_throws", async () => {
  {
    const log: string[] = [];
    const seen: [string, Json][] = [];
    const {
      socket,
      sockets,
      calls,
      ac,
      done,
      log: acks,
    } = rig((type, payload) => {
      seen.push([type, payload]);
      log.push("handler");
      queueMicrotask(() => log.push("slow work")); // the handler starts work, it does not wait for it
      return type === "slash_commands"
        ? { text: "private", response_type: "ephemeral" }
        : { never: 1 };
    });
    await until(() => sockets.length === 1, "the first socket");
    assert.equal(calls[0].url, "https://slack.com/api/apps.connections.open");
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${APP}`);
    const ws = sockets[0];
    ws.recv({ type: "hello", num_connections: 1 });
    assert.equal(socket.error, "");

    ws.recv({ envelope_id: "e1", type: "events_api", payload: { event: { type: "message" } } });
    ws.recv({
      envelope_id: "e2",
      type: "slash_commands",
      payload: { text: "x" },
      accepts_response_payload: true,
    });
    ws.recv({
      envelope_id: "e3",
      type: "interactive",
      payload: { type: "block_actions" },
      accepts_response_payload: true,
    });
    // each is acked at once, and the work of the first has not run yet
    assert.deepEqual(ws.sent[0], { envelope_id: "e1" }); // events_api takes no payload, whatever the handler returned
    assert.deepEqual(ws.sent[1], {
      envelope_id: "e2",
      payload: { text: "private", response_type: "ephemeral" },
    });
    assert.deepEqual(ws.sent[2].envelope_id, "e3");
    assert.deepEqual(log.slice(0, 2), ["handler", "handler"]);
    assert.ok(!log.includes("slow work"));
    assert.deepEqual(acks.slice(0, 3), ["ack", "ack", "ack"]);
    assert.deepEqual(
      seen.map(([t]) => t),
      ["events_api", "slash_commands", "interactive"],
    );
    assert.deepEqual(seen[0][1], { event: { type: "message" } });
    await until(() => log.includes("slow work"), "the slow work");
    ac.abort();
    await done;
    assert.ok(ws.closed);
  }
  {
    const { sockets, ac, done } = rig(() => {
      throw new Error("boom");
    });
    await until(() => sockets.length === 1, "a socket");
    sockets[0].recv({ type: "hello" });
    sockets[0].recv({ envelope_id: "e1", type: "events_api", payload: {} });
    assert.deepEqual(sockets[0].sent, [{ envelope_id: "e1" }]);
    assert.ok(!sockets[0].closed);
    ac.abort();
    await done;
  }
});

test("test_a_disconnect_or_a_close_reconnects_a_frame_that_is_not_json_does_too_and_aborting_closes_the_socket", async () => {
  {
    const { socket, sockets, calls, ac, done } = rig();
    await until(() => sockets.length === 1, "the first socket");
    sockets[0].recv({ type: "hello" });
    sockets[0].recv({ type: "disconnect", reason: "refresh_requested" });
    await until(() => sockets.length === 2, "a second socket");
    assert.ok(sockets[0].closed);
    assert.equal(sockets[1].url, "wss://s2"); // a url of its own, not the old one
    assert.equal(calls.length, 2);
    assert.equal(socket.error, "");

    sockets[1].recv({ type: "hello" });
    sockets[1].emit("close", { code: 1006 });
    await until(() => socket.error === "closed 1006, reconnecting", "the drop to show");
    await until(() => sockets.length === 3, "a third socket");
    sockets[2].recv({ type: "hello" });
    assert.equal(socket.error, ""); // connected again

    sockets[2].recv({ type: "disconnect", reason: "warning" });
    await until(() => sockets.length === 4, "a fourth socket");
    ac.abort();
    await done;
    assert.ok(sockets[3].closed);
  }
  {
    const { sockets, ac, done } = rig();
    await until(() => sockets.length === 1, "a socket");
    sockets[0].emit("message", { data: "not json{" });
    assert.ok(sockets[0].closed);
    await until(() => sockets.length === 2, "a reconnect");
    ac.abort();
    await done;
  }
  {
    const { sockets, ac, done } = rig();
    await until(() => sockets.length === 1, "a socket");
    sockets[0].recv({ type: "hello" });
    const t = Date.now();
    ac.abort();
    await done;
    assert.ok(Date.now() - t < 1000);
    assert.ok(sockets[0].closed);
    assert.equal(sockets.length, 1);
  }
});

test("test_a_refused_app_token_or_a_disabled_link_stops_the_socket_for_good_and_a_network_error_is_retried", async () => {
  {
    // a network error, then a good url: retried
    const retry = rig(undefined, [new Error("offline"), opened(1)]);
    await until(() => retry.socket.error.startsWith("Slack unreachable"), "the failure");
    assert.ok(retry.socket.error.endsWith("retrying"));
    await until(() => retry.sockets.length === 1, "a socket after the retry");
    retry.sockets[0].recv({ type: "hello" });
    assert.equal(retry.socket.error, "");
    retry.ac.abort();
    await retry.done;

    // a wrong token: it stops for good, saying so in Slack's words and not the token
    for (const code of ["invalid_auth", "not_authed"]) {
      const bad = rig(undefined, [reply({ ok: false, error: code }), opened(1)]);
      await bad.done; // `run` returns on its own
      assert.equal(bad.socket.error, `Slack answered ${code}`);
      assert.ok(!bad.socket.error.includes(APP));
      assert.equal(bad.sockets.length, 0);
      assert.equal(bad.calls.length, 1); // never asked again
    }
  }
  {
    const { socket, sockets, calls, done } = rig();
    await until(() => sockets.length === 1, "a socket");
    sockets[0].recv({ type: "hello" });
    sockets[0].recv({ type: "disconnect", reason: "link_disabled" });
    await done; // `run` returns on its own: a new url would be refused too
    assert.equal(socket.error, "Slack closed the link: Socket Mode is off for the app");
    assert.ok(sockets[0].closed);
    assert.equal(sockets.length, 1);
    assert.equal(calls.length, 1); // never asked for another url
  }
});
