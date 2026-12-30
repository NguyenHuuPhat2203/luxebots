import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";
import {
  Gateway,
  type GatewayTiming,
  LIMIT,
  Rest,
  type WebSocketLike,
} from "../src/integrations/discord.ts";
import { OperatingSystemError, splitForMessages } from "../src/std/compat.ts";

const TOKEN = "SECRET-TOKEN-123";

class FakeSocket implements WebSocketLike {
  sent: { op: number; d: unknown }[] = [];
  closed = false;
  ack: boolean;
  private fns: Record<string, ((e: never) => void)[]> = {};
  url: string;
  constructor(url: string, ack: boolean) {
    this.url = url;
    this.ack = ack;
  }
  send(data: string): void {
    const m = JSON.parse(data);
    this.sent.push(m);
    if (m.op === 1 && this.ack) this.recv({ op: 11 }); // Discord answers every heartbeat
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

Math.random = () => 0.5; // heartbeat jitter and the invalid-session wait become fixed

/** Waits for `cond` itself (a poll with a generous deadline), never for a guessed duration. */
async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!cond()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

/** Lets every pending promise reaction run (macrotask turn; mocked timers do not touch it). */
const flush = () => new Promise((r) => setImmediate(r));

const beats = (s: FakeSocket) => s.sent.filter((m) => m.op === 1);

function rig(
  onEvent: (t: string, d: unknown) => void = () => {},
  ack = true,
  timing: GatewayTiming = { backoff: 1, invalidMs: 1, interval: 10 },
) {
  const sockets: FakeSocket[] = [];
  const gw = new Gateway(
    TOKEN,
    4096,
    onEvent,
    (url) => {
      const s = new FakeSocket(url, ack);
      sockets.push(s);
      return s;
    },
    timing,
  );
  const ac = new AbortController();
  const done = gw.run(ac.signal);
  return { gw, sockets, ac, done };
}

test("test_gateway_identifies_heartbeats_resumes_shows_a_drop_and_stops", async () => {
  {
    const seen: string[] = [];
    const { gw, sockets, ac, done } = rig((t) => {
      seen.push(t);
      throw new Error("handler failed"); // must not drop the connection
    });
    const a = sockets[0];
    a.recv({ op: 10, d: { heartbeat_interval: 10 } });
    assert.deepEqual(a.sent[0].d, {
      token: TOKEN,
      intents: 4096,
      properties: { os: process.platform, browser: "luxebots", device: "luxebots" },
    });
    assert.equal(a.sent[0].op, 2);
    a.recv({ op: 0, s: 1, t: "READY", d: { session_id: "S", resume_gateway_url: "wss://r" } });
    a.recv({ op: 0, s: 2, t: "MESSAGE_CREATE", d: {} });
    await until(() => beats(a).length >= 3, "three heartbeats"); // each one is acknowledged
    assert.ok(beats(a).every((m) => m.d === 2)); // carrying the last sequence number
    await until(() => seen.length === 2, "both events");
    assert.deepEqual(seen, ["READY", "MESSAGE_CREATE"]);
    assert.ok(!a.closed);

    a.emit("close", { code: 1006 }); // dropped: resume
    await until(() => sockets.length >= 2, "a second socket");
    const b = sockets[1];
    assert.equal(b.url, "wss://r/?v=10&encoding=json");
    b.recv({ op: 10, d: { heartbeat_interval: 10 } });
    assert.deepEqual(b.sent[0], { op: 6, d: { token: TOKEN, session_id: "S", seq: 2 } });

    b.recv({ op: 9, d: false }); // cannot resume: identify again
    await until(() => sockets.length >= 3, "a third socket");
    const c = sockets[2];
    c.recv({ op: 10, d: { heartbeat_interval: 10 } });
    assert.equal(c.sent[0].op, 2);

    c.emit("close", { code: 4004 });
    await done;
    assert.match(gw.error, /4004/);
    assert.ok(!gw.error.includes(TOKEN));
    assert.equal(sockets.length, 3);
    ac.abort();
  }
  {
    const { gw, sockets, ac, done } = rig();
    const a = sockets[0];
    a.recv({ op: 10, d: { heartbeat_interval: 10 } });
    a.recv({ op: 0, s: 1, t: "READY", d: { session_id: "S", resume_gateway_url: "wss://r" } });
    assert.equal(gw.error, "");
    a.emit("close", { code: 1006 });
    await until(() => sockets.length >= 2, "a second socket");
    assert.equal(gw.error, "closed 1006, reconnecting");
    const b = sockets[1];
    b.recv({ op: 10, d: { heartbeat_interval: 10 } });
    b.recv({ op: 0, s: 2, t: "RESUMED", d: {} });
    assert.equal(gw.error, ""); // connected again
    ac.abort();
    await done;
  }
});

test("test_gateway_reconnects_without_ack_or_on_a_garbage_frame_and_abort_closes", async () => {
  {
    const { sockets, ac, done } = rig(undefined, false);
    sockets[0].recv({ op: 10, d: { heartbeat_interval: 10 } });
    await until(() => sockets.length > 1, "a reconnect after two beats without ACK");
    assert.ok(sockets[0].closed);
    assert.equal(beats(sockets[0]).length, 1); // the second beat found no ACK and closed
    ac.abort();
    await done;
    assert.ok(sockets.at(-1)?.closed);
  }
  {
    const { sockets, ac, done } = rig();
    sockets[0].emit("message", { data: "not json{" });
    assert.ok(sockets[0].closed);
    await until(() => sockets.length === 2, "a reconnect");
    ac.abort();
    await done;
  }
  {
    // the server asks for a heartbeat at once (op 1) and to reconnect (op 7): the socket closes and a new one opens
    const { sockets, ac, done } = rig();
    const a = sockets[0];
    a.recv({ op: 10, d: { heartbeat_interval: 10_000 } });
    a.recv({ op: 0, s: 3, t: "READY", d: { session_id: "S", resume_gateway_url: "wss://r" } });
    a.recv({ op: 1 });
    assert.deepEqual(a.sent.at(-1), { op: 1, d: 3 });
    a.recv({ op: 7 });
    assert.ok(a.closed);
    await until(() => sockets.length === 2, "a reconnect");
    ac.abort();
    await done;
  }
});

test("test_gateway_events_run_in_order_one_at_a_time", async () => {
  {
    const log: string[] = [];
    let release = () => {};
    const { sockets, ac, done } = rig(async (t) => {
      log.push(`start ${t}`);
      if (t === "A") await new Promise<void>((r) => (release = r));
      log.push(`end ${t}`);
    });
    sockets[0].recv({ op: 10, d: { heartbeat_interval: 10 } });
    sockets[0].recv({ op: 0, s: 1, t: "A", d: {} });
    sockets[0].recv({ op: 0, s: 2, t: "B", d: {} });
    await until(() => log.length > 0, "the first handler");
    await until(() => beats(sockets[0]).length >= 2, "heartbeats while it is busy");
    await flush();
    assert.deepEqual(log, ["start A"]); // B waits: A's deferred is ours to resolve
    assert.ok(!sockets[0].closed);
    release();
    await until(() => log.length === 4, "both handlers");
    assert.deepEqual(log, ["start A", "end A", "start B", "end B"]);
    ac.abort();
    await done;
  }
});

test("test_gateway_backoff_resets_on_resumed_and_invalid_session_waits", async () => {
  mock.timers.enable({ apis: ["setTimeout"] }); // the clock is the test's: no wall time
  syncBuiltinESMExports(); // `aio.sleep` imports `timers/promises`' setTimeout by name
  try {
    const { sockets, ac, done } = rig(undefined, true, {
      backoff: 15,
      invalidMs: 2,
      interval: 10_000, // no heartbeat within this test's time
    });
    const advance = async (ms: number) => {
      mock.timers.tick(ms);
      await flush();
    };
    sockets[0].recv({ op: 10, d: { heartbeat_interval: 10 } });
    sockets[0].recv({
      op: 0,
      s: 1,
      t: "READY",
      d: { session_id: "S", resume_gateway_url: "wss://r" },
    });
    for (let i = 0; i < 4; i++) {
      sockets[i].emit("close", { code: 1006 });
      await flush();
      await advance(14); // one ms short of the base backoff
      assert.equal(sockets.length, i + 1);
      await advance(1); // a doubled wait (30, 60, ...) would not be over
      assert.equal(sockets.length, i + 2);
      sockets[i + 1].recv({ op: 10, d: { heartbeat_interval: 10 } });
      sockets[i + 1].recv({ op: 0, s: i + 2, t: "RESUMED", d: {} });
    }
    sockets[4].recv({ op: 9, d: false });
    await flush();
    await advance(5); // the 2 + 0.5 * 8 = 6 ms wait Discord asks for is not over
    assert.equal(sockets.length, 5);
    await advance(1);
    await advance(14); // the invalid-session wait is over, the backoff is not
    assert.equal(sockets.length, 5);
    await advance(1);
    assert.equal(sockets.length, 6);
    ac.abort();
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
    const out = await rest.call("POST", "/channels/1/messages", { content: "hi" });
    assert.deepEqual(out, { id: "1" });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://discord.com/api/v10/channels/1/messages");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bot ${TOKEN}`);
    assert.equal(headers["User-Agent"], "DiscordBot (luxebots, 1.0)");
    assert.equal(calls[0].init.body, '{"content":"hi"}');

    await assert.rejects(rest.call("GET", "/x"), (e: Error) => {
      assert.ok(e instanceof OperatingSystemError);
      assert.equal(e.message, "Discord answered 403 Missing Access");
      return true;
    });

    const down = new Rest(TOKEN, (async () => {
      throw new Error(`connect to ${TOKEN} failed`.replace(TOKEN, "host"));
    }) as unknown as typeof fetch);
    await assert.rejects(down.call("GET", "/x"), (e: Error) => {
      assert.ok(e instanceof OperatingSystemError && e.message.startsWith("Discord unreachable"));
      assert.ok(!e.message.includes(TOKEN));
      return true;
    });
  }
  {
    const sized = (n: number) =>
      new Rest(
        TOKEN,
        (async () => new Response(new Uint8Array(n).fill(7))) as unknown as typeof fetch,
      );
    assert.deepEqual(
      await sized(10).download("https://cdn/a.png", undefined, 10),
      new Uint8Array(10).fill(7),
    );
    assert.deepEqual(await sized(10).download("https://cdn/a.png"), new Uint8Array(10).fill(7));
    await assert.rejects(sized(10).download("https://cdn/a.png", undefined, 9), (e: Error) => {
      assert.ok(e instanceof OperatingSystemError);
      assert.equal(e.message, "Discord file not downloaded: more than 9 bytes");
      return true;
    });

    // an endless body is cut off after the first chunk past the limit, not read to its end
    let pulled = 0;
    const endless = new Rest(
      TOKEN,
      (async () =>
        new Response(
          new ReadableStream(
            {
              pull(c) {
                pulled++;
                c.enqueue(new Uint8Array(4));
              },
            },
            { highWaterMark: 0 },
          ),
        )) as unknown as typeof fetch,
    );
    await assert.rejects(endless.download("https://cdn/big", undefined, 6), OperatingSystemError);
    assert.ok(pulled <= 3, `pulled ${pulled} chunks`);
  }
});

test("test_pieces_cut_at_line_ends_within_2000_and_never_split_a_surrogate_pair", () => {
  {
    const text = "line\n".repeat(1000);
    const parts = splitForMessages(text, LIMIT);
    assert.ok(parts.length > 1);
    assert.ok(parts.join("") === text && parts.every((x) => x.length <= 2000 && x.endsWith("\n")));
    assert.deepEqual(splitForMessages("short", LIMIT), ["short"]);
  }
  {
    const text = `${"a".repeat(1999)}\u{1F600}tail`;
    const parts = splitForMessages(text, LIMIT);
    assert.equal(parts.join(""), text);
    assert.ok(parts.every((x) => x.length <= 2000 && !/[\ud800-\udbff]$/.test(x)));
  }
});
