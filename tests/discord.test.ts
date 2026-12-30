import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";
import {
  Gateway,
  type GatewayTiming,
  MESSAGE_CHARS,
  Rest,
  type WebSocketLike,
} from "../src/integrations/discord.ts";
import { SystemFailureError } from "../src/std/errors.ts";
import { splitForMessages } from "../src/std/text.ts";

const TOKEN = "SECRET-TOKEN-123";

class FakeSocket implements WebSocketLike {
  sent: { op: number; d: unknown }[] = [];
  closed: boolean = false;
  private readonly isAcknowledging: boolean;
  private readonly listeners: Record<string, ((event: never) => void)[]> = {};
  readonly url: string;
  constructor(url: string, isAcknowledging: boolean) {
    this.url = url;
    this.isAcknowledging = isAcknowledging;
  }
  send(data: string): void {
    const message = JSON.parse(data);
    this.sent.push(message);
    if (message.op === 1 && this.isAcknowledging) this.receive({ op: 11 });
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

Math.random = (): number => 0.5;

async function until(isDone: () => boolean, what: string): Promise<void> {
  const end: number = Date.now() + 5000;
  while (!isDone()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

const flush = (): Promise<unknown> => new Promise((resolve) => setImmediate(resolve));

const heartbeatsOf = (socket: FakeSocket): { op: number; d: unknown }[] =>
  socket.sent.filter((message) => message.op === 1);

interface StartedGateway {
  readonly gateway: Gateway;
  readonly sockets: FakeSocket[];
  readonly controller: AbortController;
  readonly done: Promise<void>;
  readonly failures: unknown[];
}

function startGateway(
  onEvent: (type: string, data: unknown) => void = (): void => {},
  isAcknowledging = true,
  timing: GatewayTiming = { backoffMs: 1, invalidSessionMs: 1, heartbeatMs: 10 },
): StartedGateway {
  const sockets: FakeSocket[] = [];
  const failures: unknown[] = [];
  const gateway = new Gateway(TOKEN, 4096, onEvent, {
    socket: (url: string): FakeSocket => {
      const socket = new FakeSocket(url, isAcknowledging);
      sockets.push(socket);
      return socket;
    },
    timing,
    onError: (error: unknown): void => void failures.push(error),
  });
  const controller = new AbortController();
  const done = gateway.run(controller.signal);
  return { gateway, sockets, controller, done, failures };
}

test("test_gateway_identifies_heartbeats_resumes_shows_a_drop_and_stops", async () => {
  {
    const seen: string[] = [];
    const { gateway, sockets, controller, done, failures } = startGateway((type) => {
      seen.push(type);
      throw new Error("handler failed");
    });
    const first = sockets[0];
    first.receive({ op: 10, d: { heartbeat_interval: 10 } });
    assert.deepEqual(first.sent[0].d, {
      token: TOKEN,
      intents: 4096,
      properties: { os: process.platform, browser: "luxebots", device: "luxebots" },
    });
    assert.equal(first.sent[0].op, 2);
    first.receive({
      op: 0,
      s: 1,
      t: "READY",
      d: { session_id: "S", resume_gateway_url: "wss://r" },
    });
    first.receive({ op: 0, s: 2, t: "MESSAGE_CREATE", d: {} });
    await until(() => heartbeatsOf(first).length >= 3, "three heartbeats");
    assert.ok(heartbeatsOf(first).every((message) => message.d === 2));
    await until(() => seen.length === 2, "both events");
    assert.deepEqual(seen, ["READY", "MESSAGE_CREATE"]);
    await until(() => failures.length === 2, "each handler failure reported");
    assert.ok(!first.closed);

    first.emit("close", { code: 1006 });
    await until(() => sockets.length >= 2, "a second socket");
    const second = sockets[1];
    assert.equal(second.url, "wss://r/?v=10&encoding=json");
    second.receive({ op: 10, d: { heartbeat_interval: 10 } });
    assert.deepEqual(second.sent[0], { op: 6, d: { token: TOKEN, session_id: "S", seq: 2 } });

    second.receive({ op: 9, d: false });
    await until(() => sockets.length >= 3, "a third socket");
    const third = sockets[2];
    third.receive({ op: 10, d: { heartbeat_interval: 10 } });
    assert.equal(third.sent[0].op, 2);

    third.emit("close", { code: 4004 });
    await done;
    assert.match(gateway.error, /4004/);
    assert.ok(!gateway.error.includes(TOKEN));
    assert.equal(sockets.length, 3);
    controller.abort();
  }
  {
    const { gateway, sockets, controller, done } = startGateway();
    const first = sockets[0];
    first.receive({ op: 10, d: { heartbeat_interval: 10 } });
    first.receive({
      op: 0,
      s: 1,
      t: "READY",
      d: { session_id: "S", resume_gateway_url: "wss://r" },
    });
    assert.equal(gateway.error, "");
    first.emit("close", { code: 1006 });
    await until(() => sockets.length >= 2, "a second socket");
    assert.equal(gateway.error, "closed 1006, reconnecting");
    const second = sockets[1];
    second.receive({ op: 10, d: { heartbeat_interval: 10 } });
    second.receive({ op: 0, s: 2, t: "RESUMED", d: {} });
    assert.equal(gateway.error, "");
    controller.abort();
    await done;
  }
});

test("test_gateway_reconnects_without_ack_or_on_a_garbage_frame_and_abort_closes", async () => {
  {
    const { sockets, controller, done } = startGateway(undefined, false);
    sockets[0].receive({ op: 10, d: { heartbeat_interval: 10 } });
    await until(() => sockets.length > 1, "a reconnect after two beats without ACK");
    assert.ok(sockets[0].closed);
    assert.equal(heartbeatsOf(sockets[0]).length, 1);
    controller.abort();
    await done;
    assert.ok(sockets.at(-1)?.closed);
  }
  {
    const { sockets, controller, done } = startGateway();
    sockets[0].emit("message", { data: "not json{" });
    assert.ok(sockets[0].closed);
    await until(() => sockets.length === 2, "a reconnect");
    controller.abort();
    await done;
  }
  {
    const { sockets, controller, done } = startGateway();
    const first = sockets[0];
    first.receive({ op: 10, d: { heartbeat_interval: 10_000 } });
    first.receive({
      op: 0,
      s: 3,
      t: "READY",
      d: { session_id: "S", resume_gateway_url: "wss://r" },
    });
    first.receive({ op: 1 });
    assert.deepEqual(first.sent.at(-1), { op: 1, d: 3 });
    first.receive({ op: 7 });
    assert.ok(first.closed);
    await until(() => sockets.length === 2, "a reconnect");
    controller.abort();
    await done;
  }
});

test("test_gateway_events_run_in_order_one_at_a_time", async () => {
  {
    const log: string[] = [];
    let release = (): void => {};
    const { sockets, controller, done } = startGateway(async (type) => {
      log.push(`start ${type}`);
      if (type === "A") await new Promise<void>((resolve) => (release = resolve));
      log.push(`end ${type}`);
    });
    sockets[0].receive({ op: 10, d: { heartbeat_interval: 10 } });
    sockets[0].receive({ op: 0, s: 1, t: "A", d: {} });
    sockets[0].receive({ op: 0, s: 2, t: "B", d: {} });
    await until(() => log.length > 0, "the first handler");
    await until(() => heartbeatsOf(sockets[0]).length >= 2, "heartbeats while it is busy");
    await flush();
    assert.deepEqual(log, ["start A"]);
    assert.ok(!sockets[0].closed);
    release();
    await until(() => log.length === 4, "both handlers");
    assert.deepEqual(log, ["start A", "end A", "start B", "end B"]);
    controller.abort();
    await done;
  }
});

test("test_gateway_backoff_resets_on_resumed_and_invalid_session_waits", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  syncBuiltinESMExports();
  try {
    const { sockets, controller, done } = startGateway(undefined, true, {
      backoffMs: 15,
      invalidSessionMs: 2,
      heartbeatMs: 10_000,
    });
    const advance = async (milliseconds: number): Promise<void> => {
      mock.timers.tick(milliseconds);
      await flush();
    };
    sockets[0].receive({ op: 10, d: { heartbeat_interval: 10 } });
    sockets[0].receive({
      op: 0,
      s: 1,
      t: "READY",
      d: { session_id: "S", resume_gateway_url: "wss://r" },
    });
    for (let i = 0; i < 4; i++) {
      sockets[i].emit("close", { code: 1006 });
      await flush();
      await advance(14);
      assert.equal(sockets.length, i + 1);
      await advance(1);
      assert.equal(sockets.length, i + 2);
      sockets[i + 1].receive({ op: 10, d: { heartbeat_interval: 10 } });
      sockets[i + 1].receive({ op: 0, s: i + 2, t: "RESUMED", d: {} });
    }
    sockets[4].receive({ op: 9, d: false });
    await flush();
    await advance(5);
    assert.equal(sockets.length, 5);
    await advance(1);
    await advance(14);
    assert.equal(sockets.length, 5);
    await advance(1);
    assert.equal(sockets.length, 6);
    controller.abort();
    await done;
  } finally {
    mock.timers.reset();
    syncBuiltinESMExports();
  }
});

test("test_rest_headers_retry_after_429_errors_without_token_and_a_download_stops_past_its_limit", async () => {
  {
    const calls: { url: string; init: RequestInit }[] = [];
    const answers = [
      new Response(JSON.stringify({ retry_after: 0.01 }), { status: 429 }),
      new Response(JSON.stringify({ id: "1" })),
      new Response(JSON.stringify({ message: "Missing Access" }), { status: 403 }),
    ];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answers.shift();
    }) as unknown as typeof fetch;
    const rest = new Rest(TOKEN, fake);
    const out = await rest.call("POST", "/channels/1/messages", { body: { content: "hi" } });
    assert.deepEqual(out, { id: "1" });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://discord.com/api/v10/channels/1/messages");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bot ${TOKEN}`);
    assert.equal(headers["User-Agent"], "DiscordBot (luxebots, 1.0)");
    assert.equal(calls[0].init.body, '{"content":"hi"}');

    await assert.rejects(rest.call("GET", "/x"), (event: Error) => {
      assert.ok(event instanceof SystemFailureError);
      assert.equal(event.message, "Discord answered 403 Missing Access");
      return true;
    });

    const down = new Rest(TOKEN, (async () => {
      throw new Error(`connect to ${TOKEN} failed`.replace(TOKEN, "host"));
    }) as unknown as typeof fetch);
    await assert.rejects(down.call("GET", "/x"), (event: Error) => {
      assert.ok(
        event instanceof SystemFailureError && event.message.startsWith("Discord unreachable"),
      );
      assert.ok(!event.message.includes(TOKEN));
      return true;
    });
  }
  {
    const sized = (size: number): Rest =>
      new Rest(
        TOKEN,
        (async () => new Response(new Uint8Array(size).fill(7))) as unknown as typeof fetch,
      );
    assert.deepEqual(
      await sized(10).download("https://cdn/a.png", { limit: 10 }),
      new Uint8Array(10).fill(7),
    );
    assert.deepEqual(await sized(10).download("https://cdn/a.png"), new Uint8Array(10).fill(7));
    await assert.rejects(sized(10).download("https://cdn/a.png", { limit: 9 }), (event: Error) => {
      assert.ok(event instanceof SystemFailureError);
      assert.equal(event.message, "Discord file not downloaded: more than 9 bytes");
      return true;
    });

    let pulled = 0;
    const endless = new Rest(
      TOKEN,
      (async () =>
        new Response(
          new ReadableStream(
            {
              pull(stream: ReadableStreamDefaultController<Uint8Array>): void {
                pulled++;
                stream.enqueue(new Uint8Array(4));
              },
            },
            { highWaterMark: 0 },
          ),
        )) as unknown as typeof fetch,
    );
    await assert.rejects(endless.download("https://cdn/big", { limit: 6 }), SystemFailureError);
    assert.ok(pulled <= 3, `pulled ${pulled} chunks`);
  }
});

test("test_pieces_cut_at_line_ends_within_2000_and_never_split_a_surrogate_pair", () => {
  {
    const text = "line\n".repeat(1000);
    const parts = splitForMessages(text, MESSAGE_CHARS);
    assert.ok(parts.length > 1);
    assert.ok(parts.join("") === text && parts.every((x) => x.length <= 2000 && x.endsWith("\n")));
    assert.deepEqual(splitForMessages("short", MESSAGE_CHARS), ["short"]);
  }
  {
    const text = `${"a".repeat(1999)}\u{1F600}tail`;
    const parts = splitForMessages(text, MESSAGE_CHARS);
    assert.equal(parts.join(""), text);
    assert.ok(parts.every((x) => x.length <= 2000 && !/[\ud800-\udbff]$/.test(x)));
  }
});
