import assert from "node:assert/strict";
import { test } from "node:test";
import { OSError } from "../src/compat.ts";
import { Gateway, pieces, Rest, type WebSocketLike } from "../src/discord.ts";

const TOKEN = "SECRET-TOKEN-123";

class FakeSocket implements WebSocketLike {
  sent: { op: number; d: unknown }[] = [];
  closed = false;
  private fns: Record<string, ((e: never) => void)[]> = {};
  url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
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

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function rig(onEvent: (t: string, d: unknown) => void = () => {}) {
  const sockets: FakeSocket[] = [];
  const gw = new Gateway(TOKEN, 4096, onEvent, (url) => {
    const s = new FakeSocket(url);
    sockets.push(s);
    return s;
  });
  gw.backoff = 1;
  gw.invalidMs = 1;
  gw.interval = 10;
  const ac = new AbortController();
  const done = gw.run(ac.signal);
  return { gw, sockets, ac, done };
}

test("test_gateway_identifies_heartbeats_resumes_and_stops", async () => {
  const seen: string[] = [];
  const { gw, sockets, ac, done } = rig((t) => {
    seen.push(t);
    throw new Error("handler failed"); // must not drop the connection
  });
  await tick(1);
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
  await tick(8); // first beat at 5 ms
  assert.equal(a.sent.filter((m) => m.op === 1).length, 1);
  assert.deepEqual(a.sent.at(-1), { op: 1, d: 2 });
  a.recv({ op: 11 });
  await tick(12); // second beat at 15 ms
  assert.ok(a.sent.filter((m) => m.op === 1).length >= 2);
  assert.deepEqual(seen, ["READY", "MESSAGE_CREATE"]);

  a.emit("close", { code: 1006 }); // dropped: resume
  await tick(10);
  const b = sockets[1];
  assert.equal(b.url, "wss://r/?v=10&encoding=json");
  b.recv({ op: 10, d: { heartbeat_interval: 10 } });
  assert.deepEqual(b.sent[0], { op: 6, d: { token: TOKEN, session_id: "S", seq: 2 } });

  b.recv({ op: 9, d: false }); // cannot resume: identify again
  await tick(20);
  const c = sockets[2];
  c.recv({ op: 10, d: { heartbeat_interval: 10 } });
  assert.equal(c.sent[0].op, 2);

  c.emit("close", { code: 4004 });
  await done;
  assert.match(gw.error, /4004/);
  assert.ok(!gw.error.includes(TOKEN));
  assert.equal(sockets.length, 3);
  ac.abort();
});

test("test_gateway_reconnects_without_ack_and_abort_closes", async () => {
  const { sockets, ac, done } = rig();
  await tick(1);
  sockets[0].recv({ op: 10, d: { heartbeat_interval: 10 } });
  await tick(60); // two beats and no ACK
  assert.ok(sockets[0].closed && sockets.length > 1);
  ac.abort();
  await done;
  assert.ok(sockets.at(-1)?.closed);
});

test("test_rest_headers_retry_after_429_and_errors_without_token", async () => {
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
    assert.ok(e instanceof OSError);
    assert.equal(e.message, "Discord answered 403 Missing Access");
    return true;
  });

  const down = new Rest(TOKEN, (async () => {
    throw new Error(`connect to ${TOKEN} failed`.replace(TOKEN, "host"));
  }) as unknown as typeof fetch);
  await assert.rejects(down.call("GET", "/x"), (e: Error) => {
    assert.ok(e instanceof OSError && e.message.startsWith("Discord unreachable"));
    assert.ok(!e.message.includes(TOKEN));
    return true;
  });
});

test("test_pieces_cut_at_line_ends_within_2000", () => {
  const text = "line\n".repeat(1000);
  const parts = pieces(text);
  assert.ok(parts.length > 1);
  assert.ok(parts.join("") === text && parts.every((x) => x.length <= 2000 && x.endsWith("\n")));
  assert.deepEqual(pieces("short"), ["short"]);
});

test("test_gateway_events_run_in_order_one_at_a_time", async () => {
  const log: string[] = [];
  let release = () => {};
  const { sockets, ac, done } = rig(async (t) => {
    log.push(`start ${t}`);
    if (t === "A") await new Promise<void>((r) => (release = r));
    log.push(`end ${t}`);
  });
  await tick(1);
  sockets[0].recv({ op: 10, d: { heartbeat_interval: 10 } });
  sockets[0].recv({ op: 0, s: 1, t: "A", d: {} });
  sockets[0].recv({ op: 0, s: 2, t: "B", d: {} });
  await tick(15);
  assert.deepEqual(log, ["start A"]);
  assert.ok(sockets[0].sent.some((m) => m.op === 1)); // heartbeats go on meanwhile
  release();
  await tick(5);
  assert.deepEqual(log, ["start A", "end A", "start B", "end B"]);
  ac.abort();
  await done;
});

test("test_gateway_backoff_resets_on_resumed_and_invalid_session_waits", async () => {
  const { gw, sockets, ac, done } = rig();
  gw.backoff = 15;
  gw.invalidMs = 1;
  gw.interval = 10_000; // no heartbeats here
  await tick(1);
  sockets[0].recv({ op: 10, d: { heartbeat_interval: 10 } });
  sockets[0].recv({
    op: 0,
    s: 1,
    t: "READY",
    d: { session_id: "S", resume_gateway_url: "wss://r" },
  });
  for (let i = 0; i < 4; i++) {
    sockets[i].emit("close", { code: 1006 });
    await tick(25); // base backoff 15 ms; a doubled wait (30, 60, ...) would not be in time
    assert.equal(sockets.length, i + 2);
    sockets[i + 1].recv({ op: 10, d: { heartbeat_interval: 10 } });
    sockets[i + 1].recv({ op: 0, s: i + 2, t: "RESUMED", d: {} });
  }
  sockets[4].recv({ op: 9, d: false });
  await tick(60);
  assert.equal(sockets.length, 6);
  ac.abort();
  await done;
});

test("test_gateway_garbage_frame_closes_for_resume", async () => {
  const { sockets, ac, done } = rig();
  await tick(1);
  sockets[0].emit("message", { data: "not json{" });
  assert.ok(sockets[0].closed);
  await tick(10);
  assert.equal(sockets.length, 2);
  ac.abort();
  await done;
});

test("test_pieces_never_split_a_surrogate_pair", () => {
  const text = `${"a".repeat(1999)}\u{1F600}tail`;
  const parts = pieces(text);
  assert.equal(parts.join(""), text);
  assert.ok(parts.every((x) => x.length <= 2000 && !/[\ud800-\udbff]$/.test(x)));
});
