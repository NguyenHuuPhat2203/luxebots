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

type Json = Record<string, unknown>;

const reply = (body: Json, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), init);

interface FakeFetch {
  readonly fetchFn: typeof fetch;
  readonly calls: { url: string; init: RequestInit }[];
}

function fakeFetch(answers: (Response | Error)[]): FakeFetch {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

class FakeSocket implements WebSocketLike {
  sent: Json[] = [];
  closed: boolean = false;
  readonly url: string;
  private readonly log: string[];
  private readonly listeners: Record<string, ((event: never) => void)[]> = {};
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
  addEventListener(type: string, listener: (event: never) => void): void {
    this.listeners[type] = [...(this.listeners[type] ?? []), listener];
  }
  emit(type: string, event: unknown): void {
    for (const listener of this.listeners[type] ?? []) listener(event as never);
  }
  receive(payload: unknown): void {
    this.emit("message", { data: JSON.stringify(payload) });
  }
}

async function until(isDone: () => boolean, what: string): Promise<void> {
  const end: number = Date.now() + 5000;
  while (!isDone()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

const opened = (number: number): Response => reply({ ok: true, url: `wss://s${number}` });

interface StartedSocket extends Pick<FakeFetch, "calls"> {
  readonly socket: Socket;
  readonly sockets: FakeSocket[];
  readonly log: string[];
  readonly controller: AbortController;
  readonly done: Promise<void>;
  readonly failures: unknown[];
}

function startSocket(
  onEvent: (type: string, payload: Json) => Json | undefined = () => undefined,
  answers: (Response | Error)[] = [opened(1), opened(2), opened(3), opened(4)],
  timing: SocketTiming = { backoffMs: 1 },
): StartedSocket {
  const sockets: FakeSocket[] = [];
  const log: string[] = [];
  const { fetchFn, calls } = fakeFetch(answers);
  const failures: unknown[] = [];
  const socket = new Socket(APP, onEvent, {
    socket: (url: string): FakeSocket => {
      const socket = new FakeSocket(url, log);
      sockets.push(socket);
      return socket;
    },
    timing,
    fetchFn,
    onError: (error: unknown): void => void failures.push(error),
  });
  const controller = new AbortController();
  const done = socket.run(controller.signal);
  return { socket, sockets, calls, log, controller, done, failures };
}

test("test_web_posts_json_or_form_with_the_bearer_token_answers_the_response_url_without_it_and_sends_replies_as_form_fields", async () => {
  {
    const { fetchFn, calls } = fakeFetch([
      reply({ ok: true, ts: "1.2", channel: "D1" }),
      reply({ ok: true, user: { real_name: "Ada" } }),
    ]);
    const web = new Web(BOT, fetchFn);
    const posted = await web.call("chat.postMessage", { channel: "D1", text: "hi" });
    assert.equal(posted.ts, "1.2");
    assert.equal(calls[0].url, "https://slack.com/api/chat.postMessage");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${BOT}`);
    assert.equal(headers["Content-Type"], "application/json; charset=utf-8");
    assert.deepEqual(JSON.parse(calls[0].init.body as string), { channel: "D1", text: "hi" });

    await web.call("users.info", { user: "U1" });
    const form = calls[1].init.headers as Record<string, string>;
    assert.equal(form["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(calls[1].init.body, "user=U1");
    assert.equal(MESSAGE_CHARS, 3500);
  }
  {
    const { fetchFn, calls } = fakeFetch([reply({ ok: true, messages: [] })]);
    const web = new Web(BOT, fetchFn);
    await web.call("conversations.replies", { channel: "C1", ts: "1.2", limit: 20 });
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(calls[0].init.body, "channel=C1&ts=1.2&limit=20");
  }
  {
    const url = "https://hooks.slack.com/commands/T1/1/SECRETPATH";
    const { fetchFn, calls } = fakeFetch([
      new Response("ok"),
      new Response("invalid_payload", { status: 400 }),
      new Error("offline"),
    ]);
    const web = new Web(BOT, fetchFn);
    await web.respond(url, { response_type: "ephemeral", text: "x" });
    assert.equal(calls[0].url, url);
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(calls[0].init.body as string), {
      response_type: "ephemeral",
      text: "x",
    });

    await assert.rejects(web.respond(url, {}), (error: Error) => {
      assert.ok(error instanceof OperatingSystemError);
      assert.equal(error.message, "Slack answered 400 invalid_payload");
      return true;
    });
    await assert.rejects(web.respond(url, {}), (error: Error) => {
      assert.ok(error.message.startsWith("Slack unreachable"));
      assert.ok(!error.message.includes("SECRETPATH") && !error.message.includes(BOT));
      return true;
    });
    await assert.rejects(web.respond("https://evil.example/x", {}), /not a Slack response url/);
    await assert.rejects(web.respond("not a url", {}), /not a Slack response url/);
    assert.equal(calls.length, 3);
  }
});

test("test_web_says_slacks_error_code_and_never_the_token_and_waits_retry_after_on_429_once", async () => {
  {
    const { fetchFn } = fakeFetch([
      reply({ ok: false, error: "channel_not_found" }),
      reply({
        ok: false,
        error: "invalid_blocks",
        response_metadata: { messages: ["[ERROR] bad block"] },
      }),
      reply({ error: "fatal_error" }, { status: 500 }),
      new Error(`connect to ${BOT} failed`.replace(BOT, "host")),
    ]);
    const web = new Web(BOT, fetchFn);
    await assert.rejects(web.call("chat.postMessage", {}), (error: Error) => {
      assert.ok(error instanceof SlackError && error instanceof OperatingSystemError);
      assert.equal(error.code, "channel_not_found");
      assert.equal(error.message, "Slack answered channel_not_found");
      return true;
    });
    await assert.rejects(
      web.call("chat.postMessage", {}),
      (error: Error) => error.message === "Slack answered invalid_blocks ([ERROR] bad block)",
    );
    await assert.rejects(web.call("chat.update", {}), (error: Error) => {
      return (
        error instanceof OperatingSystemError && error.message === "Slack answered 500 fatal_error"
      );
    });
    await assert.rejects(web.call("chat.update", {}), (error: Error) => {
      assert.ok(
        error instanceof OperatingSystemError && error.message.startsWith("Slack unreachable"),
      );
      assert.ok(!error.message.includes(BOT));
      return true;
    });
  }
  {
    const limited = (): Response =>
      reply({ ok: false, error: "ratelimited" }, { status: 429, headers: { "Retry-After": "0" } });
    const { fetchFn, calls } = fakeFetch([
      limited(),
      reply({ ok: true, ts: "9" }),
      limited(),
      limited(),
    ]);
    const web = new Web(BOT, fetchFn);
    assert.equal((await web.call("chat.postMessage", {})).ts, "9");
    assert.equal(calls.length, 2);

    await assert.rejects(web.call("chat.postMessage", {}), /Slack answered 429 ratelimited/);
    assert.equal(calls.length, 4);
  }
});

test("test_web_download_sends_the_token_only_to_slacks_files_and_stops_reading_past_its_byte_limit", async () => {
  {
    const { fetchFn, calls } = fakeFetch([
      new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } }),
      new Response("<html>sign in</html>", { headers: { "Content-Type": "text/html" } }),
    ]);
    const web = new Web(BOT, fetchFn);
    assert.deepEqual(
      [...(await web.download("https://files.slack.com/files-pri/T-F/a.png"))],
      [1, 2, 3],
    );
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${BOT}`);
    await assert.rejects(web.download("https://files.slack.com/files-pri/T-F/b.png"), /sign-in/);
    await assert.rejects(web.download("https://evil.example/a.png"), (error: Error) => {
      assert.ok(error instanceof OperatingSystemError && !error.message.includes(BOT));
      return true;
    });
    assert.equal(calls.length, 2);
  }
  {
    let pulls = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller: ReadableStreamDefaultController<Uint8Array>): void {
        pulls++;
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        if (pulls >= 5) controller.close();
      },
      cancel(): void {
        cancelled = true;
      },
    });
    const { fetchFn } = fakeFetch([
      new Response(body, { headers: { "Content-Type": "image/png" } }),
    ]);
    const web = new Web(BOT, fetchFn);
    await assert.rejects(
      web.download("https://files.slack.com/files-pri/T-F/big.png", undefined, 5),
      (error: Error) =>
        error instanceof OperatingSystemError &&
        error.message === "Slack file not downloaded: more than 5 bytes",
    );
    assert.ok(pulls <= 3);
    assert.equal(cancelled, true);
    await assert.rejects(
      web.download("https://files.slack.com.evil.example/a.png"),
      /not a Slack file url/,
    );
    await assert.rejects(
      web.download("files.slack.com/files-pri/T-F/a.png"),
      /not a Slack file url/,
    );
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
      controller,
      done,
      log: acks,
    } = startSocket((type, payload) => {
      seen.push([type, payload]);
      log.push("handler");
      queueMicrotask(() => log.push("slow work"));
      return type === "slash_commands"
        ? { text: "private", response_type: "ephemeral" }
        : { never: 1 };
    });
    await until(() => sockets.length === 1, "the first socket");
    assert.equal(calls[0].url, "https://slack.com/api/apps.connections.open");
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${APP}`);
    const connection = sockets[0];
    connection.receive({ type: "hello", num_connections: 1 });
    assert.equal(socket.error, "");

    connection.receive({
      envelope_id: "e1",
      type: "events_api",
      payload: { event: { type: "message" } },
    });
    connection.receive({
      envelope_id: "e2",
      type: "slash_commands",
      payload: { text: "x" },
      accepts_response_payload: true,
    });
    connection.receive({
      envelope_id: "e3",
      type: "interactive",
      payload: { type: "block_actions" },
      accepts_response_payload: true,
    });

    assert.deepEqual(connection.sent[0], { envelope_id: "e1" });
    assert.deepEqual(connection.sent[1], {
      envelope_id: "e2",
      payload: { text: "private", response_type: "ephemeral" },
    });
    assert.deepEqual(connection.sent[2].envelope_id, "e3");
    assert.deepEqual(log.slice(0, 2), ["handler", "handler"]);
    assert.ok(!log.includes("slow work"));
    assert.deepEqual(acks.slice(0, 3), ["ack", "ack", "ack"]);
    assert.deepEqual(
      seen.map(([startedAt]) => startedAt),
      ["events_api", "slash_commands", "interactive"],
    );
    assert.deepEqual(seen[0][1], { event: { type: "message" } });
    await until(() => log.includes("slow work"), "the slow work");
    controller.abort();
    await done;
    assert.ok(connection.closed);
  }
  {
    const { sockets, controller, done, failures } = startSocket(() => {
      throw new Error("boom");
    });
    await until(() => sockets.length === 1, "a socket");
    sockets[0].receive({ type: "hello" });
    sockets[0].receive({ envelope_id: "e1", type: "events_api", payload: {} });
    assert.deepEqual(sockets[0].sent, [{ envelope_id: "e1" }]);
    assert.deepEqual(failures, [new Error("boom")], "the handler failure is reported");
    assert.ok(!sockets[0].closed);
    controller.abort();
    await done;
  }
});

test("test_a_disconnect_or_a_close_reconnects_a_frame_that_is_not_json_does_too_and_aborting_closes_the_socket", async () => {
  {
    const { socket, sockets, calls, controller, done } = startSocket();
    await until(() => sockets.length === 1, "the first socket");
    sockets[0].receive({ type: "hello" });
    sockets[0].receive({ type: "disconnect", reason: "refresh_requested" });
    await until(() => sockets.length === 2, "a second socket");
    assert.ok(sockets[0].closed);
    assert.equal(sockets[1].url, "wss://s2");
    assert.equal(calls.length, 2);
    assert.equal(socket.error, "");

    sockets[1].receive({ type: "hello" });
    sockets[1].emit("close", { code: 1006 });
    await until(() => socket.error === "closed 1006, reconnecting", "the drop to show");
    await until(() => sockets.length === 3, "a third socket");
    sockets[2].receive({ type: "hello" });
    assert.equal(socket.error, "");

    sockets[2].receive({ type: "disconnect", reason: "warning" });
    await until(() => sockets.length === 4, "a fourth socket");
    controller.abort();
    await done;
    assert.ok(sockets[3].closed);
  }
  {
    const { sockets, controller, done } = startSocket();
    await until(() => sockets.length === 1, "a socket");
    sockets[0].emit("message", { data: "not json{" });
    assert.ok(sockets[0].closed);
    await until(() => sockets.length === 2, "a reconnect");
    controller.abort();
    await done;
  }
  {
    const { sockets, controller, done } = startSocket();
    await until(() => sockets.length === 1, "a socket");
    sockets[0].receive({ type: "hello" });
    const startedAt = Date.now();
    controller.abort();
    await done;
    assert.ok(Date.now() - startedAt < 1000);
    assert.ok(sockets[0].closed);
    assert.equal(sockets.length, 1);
  }
});

test("test_a_refused_app_token_or_a_disabled_link_stops_the_socket_for_good_and_a_network_error_is_retried", async () => {
  {
    const retry = startSocket(undefined, [new Error("offline"), opened(1)]);
    await until(() => retry.socket.error.startsWith("Slack unreachable"), "the failure");
    assert.ok(retry.socket.error.endsWith("retrying"));
    await until(() => retry.sockets.length === 1, "a socket after the retry");
    retry.sockets[0].receive({ type: "hello" });
    assert.equal(retry.socket.error, "");
    retry.controller.abort();
    await retry.done;

    for (const code of ["invalid_auth", "not_authed"]) {
      const bad = startSocket(undefined, [reply({ ok: false, error: code }), opened(1)]);
      await bad.done;
      assert.equal(bad.socket.error, `Slack answered ${code}`);
      assert.ok(!bad.socket.error.includes(APP));
      assert.equal(bad.sockets.length, 0);
      assert.equal(bad.calls.length, 1);
    }
  }
  {
    const { socket, sockets, calls, done } = startSocket();
    await until(() => sockets.length === 1, "a socket");
    sockets[0].receive({ type: "hello" });
    sockets[0].receive({ type: "disconnect", reason: "link_disabled" });
    await done;
    assert.equal(socket.error, "Slack closed the link: Socket Mode is off for the app");
    assert.ok(sockets[0].closed);
    assert.equal(sockets.length, 1);
    assert.equal(calls.length, 1);
  }
});
