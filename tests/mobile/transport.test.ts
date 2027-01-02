import assert from "node:assert/strict";
import { test } from "node:test";
import type { Machine } from "../../mobile/src/machines.ts";
import {
  DirectTransport,
  FakeMachineTransport,
  type MachineTransport,
  parseSseChunks,
} from "../../mobile/src/transport.ts";
import type { ChannelMessage } from "../../src/core/wire.ts";

const MACHINE: Machine = {
  id: "m1",
  name: "Work PC",
  url: "https://work-pc.tailnet.ts.net",
  added_at: 1_700_000_000,
  device_id: null,
  sas: null,
};

const WIN_VIET_REPO = "C:\\Users\\Nguyễn\\My Project";

function headerEntriesOf(
  headers: RequestInit["headers"] | undefined,
): readonly [string, string | undefined][] {
  if (headers instanceof Headers) return Array.from(headers.entries());
  if (Array.isArray(headers)) return headers;
  return Object.entries(headers ?? {});
}

function assertLatin1Headers(headers: RequestInit["headers"] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of headerEntriesOf(headers)) {
    if (value === undefined) continue;
    for (let i = 0; i < value.length; i++) {
      assert.ok(
        value.charCodeAt(i) <= 0xff,
        `Header ${key} has non-Latin-1 char at ${i}: ${value}`,
      );
    }
    out[key.toLowerCase()] = value;
  }
  return out;
}

type DirectMode =
  | "ok_json"
  | "err_409"
  | "err_500_text"
  | "network_fail"
  | "ok_blob"
  | "err_404_blob";

function makeDirectResponse(mode: DirectMode): Response {
  if (mode === "network_fail") throw new TypeError("fetch failed");
  if (mode === "err_409") {
    return new Response(JSON.stringify({ error: "turn already running" }), {
      status: 409,
      headers: { "content-type": "application/json" },
    });
  }
  if (mode === "err_500_text") {
    return new Response("Internal Server Error", {
      status: 500,
      headers: { "content-type": "text/plain" },
    });
  }
  if (mode === "ok_blob") {
    return new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { "content-type": "image/png" },
    });
  }
  if (mode === "err_404_blob") {
    return new Response(JSON.stringify({ error: "image not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }
  return new Response(JSON.stringify({ ok: true, items: [1, 2] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("test_DirectTransport_sends_percent_encoded_repo_header_and_maps_http_and_network_errors", async () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  let mode: DirectMode = "ok_json";

  const fetchFn: typeof fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    assertLatin1Headers(init?.headers);
    calls.push({ url, init });
    return makeDirectResponse(mode);
  };

  const transport: MachineTransport = new DirectTransport({
    machine: MACHINE,
    fetchFn,
    token: "secret-token",
  });

  const okRes = await transport.request<{ ok: boolean; items: number[] }>({
    method: "POST",
    path: "/api/lobby",
    repo: WIN_VIET_REPO,
    body: { text: "Đăng nhập" },
  });
  assert.deepEqual(okRes, { ok: true, body: { ok: true, items: [1, 2] } });
  assert.equal(calls[0]?.url, "https://work-pc.tailnet.ts.net/api/lobby");
  assert.equal(calls[0]?.init?.method, "POST");
  assert.equal(calls[0]?.init?.body, JSON.stringify({ text: "Đăng nhập" }));
  const firstHeaders = assertLatin1Headers(calls[0]?.init?.headers);
  assert.equal(firstHeaders["x-luxebots-repo"], encodeURIComponent(WIN_VIET_REPO));
  assert.equal(firstHeaders.authorization, "Bearer secret-token");
  assert.equal(firstHeaders["content-type"], "application/json");

  await transport.request({ method: "GET", path: "/api/status" });
  const secondHeaders = assertLatin1Headers(calls[1]?.init?.headers);
  assert.equal("x-luxebots-repo" in secondHeaders, false);
  assert.equal("content-type" in secondHeaders, false);

  mode = "err_409";
  const err409 = await transport.request({
    method: "POST",
    path: "/api/lobby",
    repo: WIN_VIET_REPO,
    body: {},
  });
  assert.deepEqual(err409, { ok: false, error: "turn already running", status: 409 });

  mode = "err_500_text";
  const err500 = await transport.request({
    method: "GET",
    path: "/api/chats",
    repo: WIN_VIET_REPO,
  });
  assert.deepEqual(err500, { ok: false, error: "error 500", status: 500 });

  mode = "network_fail";
  const netErr = await transport.request({ method: "GET", path: "/api/status" });
  assert.equal(netErr.ok, false);
  if (!netErr.ok) {
    assert.equal(netErr.status, 0);
    assert.ok(netErr.error.length > 0);
  }

  mode = "ok_blob";
  const blobOk = await transport.blob("/api/pic/abc.png", WIN_VIET_REPO);
  assert.equal(blobOk.ok, true);
  if (blobOk.ok) {
    assert.equal(blobOk.body instanceof Blob, true);
    assert.deepEqual(
      new Uint8Array(await blobOk.body.arrayBuffer()),
      new Uint8Array([137, 80, 78, 71]),
    );
  }
  const blobHeaders = assertLatin1Headers(calls.at(-1)?.init?.headers);
  assert.equal(blobHeaders["x-luxebots-repo"], encodeURIComponent(WIN_VIET_REPO));
  assert.equal(blobHeaders.authorization, "Bearer secret-token");

  mode = "err_404_blob";
  const blobErr = await transport.blob("/api/pic/missing.png", WIN_VIET_REPO);
  assert.deepEqual(blobErr, { ok: false, error: "image not found", status: 404 });
});

test("test_DirectTransport_stream_parses_split_utf8_and_crlf_sse_frames_and_aborts_on_close", async () => {
  const msg1: ChannelMessage = {
    type: "trace",
    channel: "",
    role: "software-engineer",
    kind: "delta",
    text: "Đăng nhập thành công",
  };
  const msg2: ChannelMessage = {
    type: "human",
    channel: "",
    text: "Kiểm tra lại",
  };

  const encoder = new TextEncoder();
  const frame1Bytes = encoder.encode(`: ping\r\n\r\ndata: ${JSON.stringify(msg1)}\r\n\r\n`);
  const payload1Start = frame1Bytes.indexOf(0xe1);
  assert.ok(payload1Start > 0, "expected 3-byte UTF-8 sequence for ậ");

  const chunkA = frame1Bytes.slice(0, payload1Start + 2);
  const chunkB = frame1Bytes.slice(payload1Start + 2);
  const frame2 = encoder.encode(`: ping\n\ndata: ${JSON.stringify(msg2)}\n\n`);
  const split2 = Math.floor(frame2.length / 2);
  const chunkC = frame2.slice(0, split2);
  const chunkD = frame2.slice(split2);
  const trailingIncomplete = encoder.encode('data: {"type":"turn","incomplete":true');

  let streamSignal: AbortSignal | undefined;
  let streamHeaders: Record<string, string> = {};
  let streamUrl = "";

  const fetchFn: typeof fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    streamUrl = typeof input === "string" ? input : input.toString();
    streamHeaders = assertLatin1Headers(init?.headers);
    streamSignal = init?.signal ?? undefined;

    const body = new ReadableStream<Uint8Array>({
      start(controller: ReadableStreamDefaultController<Uint8Array>): void {
        controller.enqueue(chunkA);
        controller.enqueue(chunkB);
        controller.enqueue(chunkC);
        controller.enqueue(chunkD);
        controller.enqueue(trailingIncomplete);
      },
    });

    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    });
  };

  const transport = new DirectTransport({ machine: MACHINE, fetchFn, token: "tok" });
  const received: ChannelMessage[] = [];
  const errors: string[] = [];
  let opened = 0;

  const close = transport.stream(WIN_VIET_REPO, {
    onOpen: (): void => {
      opened += 1;
    },
    onMessage: (msg: ChannelMessage): void => {
      received.push(msg);
    },
    onError: (err: string): void => {
      errors.push(err);
    },
  });

  for (let i = 0; i < 50 && received.length < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.equal(streamUrl, "https://work-pc.tailnet.ts.net/api/stream");
  assert.equal(streamHeaders["x-luxebots-repo"], encodeURIComponent(WIN_VIET_REPO));
  assert.equal(streamHeaders.accept, "text/event-stream");
  assert.equal(streamHeaders.authorization, "Bearer tok");
  assert.equal(opened, 1);
  assert.deepEqual(received, [msg1, msg2]);
  assert.deepEqual(errors, []);
  assert.equal(streamSignal?.aborted, false);

  close();
  assert.equal(streamSignal?.aborted, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(errors, []);
  assert.deepEqual(received, [msg1, msg2]);
});

test("test_DirectTransport_stream_reports_non_abort_http_and_network_errors", async () => {
  const errFetch: typeof fetch = async (): Promise<Response> =>
    new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
  const authTransport = new DirectTransport({ machine: MACHINE, fetchFn: errFetch });

  const authErrors: string[] = [];
  authTransport.stream("/repo", {
    onMessage: (): void => {},
    onError: (err: string) => authErrors.push(err),
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(authErrors, ["unauthorized"]);

  const netFetch: typeof fetch = async (): Promise<Response> => {
    throw new Error("connection reset");
  };
  const netTransport = new DirectTransport({ machine: MACHINE, fetchFn: netFetch });
  const netErrors: string[] = [];
  netTransport.stream("/repo", {
    onMessage: (): void => {},
    onError: (err: string) => netErrors.push(err),
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(netErrors, ["connection reset"]);
});

test("test_DirectTransport_invokes_fetch_without_transport_this_binding_and_reports_clean_sse_eof", async () => {
  const observedThis: unknown[] = [];
  const strictFetch = async function (
    this: unknown,
    input: string | URL | Request,
  ): Promise<Response> {
    observedThis.push(this);
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/api/stream")) {
      const body = new ReadableStream<Uint8Array>({
        start(controller: ReadableStreamDefaultController<Uint8Array>): void {
          controller.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ type: "notify", channel: "", text: "hi" })}\n\n`,
            ),
          );
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    }
    if (url.endsWith("/api/pic/a.png")) {
      return new Response(new Uint8Array([1, 2]), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  } as typeof fetch;

  const transport = new DirectTransport({ machine: MACHINE, fetchFn: strictFetch });
  await transport.request({ method: "GET", path: "/api/status" });
  await transport.blob("/api/pic/a.png");

  const msgs: ChannelMessage[] = [];
  const errs: string[] = [];
  transport.stream(WIN_VIET_REPO, {
    onMessage: (msg: ChannelMessage) => msgs.push(msg),
    onError: (err: string) => errs.push(err),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(observedThis, [undefined, undefined, undefined]);
  assert.equal(msgs.length, 1);
  assert.deepEqual(errs, ["Stream closed."]);

  const originalFetch = globalThis.fetch;
  let defaultThis: unknown = "unset";
  try {
    globalThis.fetch = async function (this: unknown): Promise<Response> {
      defaultThis = this;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    } as typeof fetch;
    const defaultTransport = new DirectTransport({ machine: MACHINE });
    const res = await defaultTransport.request<{ ok: boolean }>({
      method: "GET",
      path: "/api/status",
    });
    assert.deepEqual(res, { ok: true, body: { ok: true } });
    assert.equal(defaultThis, globalThis);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("test_parseSseChunks_handles_multiline_data_comments_and_mixed_delimiters", async () => {
  const encoder = new TextEncoder();
  const chunks = [
    encoder.encode(": ping\r\n\r\ndata: line1\r\ndata:  line2\r\n\r\n"),
    encoder.encode('event: custom\ndata: {"a":1}\n\n'),
    encoder.encode("data: ignored-trailing-without-delimiter"),
  ];
  let idx = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller: ReadableStreamDefaultController<Uint8Array>): void {
      if (idx < chunks.length) controller.enqueue(chunks[idx++]);
      else controller.close();
    },
  });

  const payloads: string[] = [];
  await parseSseChunks(stream.getReader(), (payload) => payloads.push(payload));
  assert.deepEqual(payloads, ["line1\n line2", '{"a":1}']);
});

test("test_FakeMachineTransport_logs_requests_supports_deferred_handlers_aborts_and_streams", async () => {
  const fake = new FakeMachineTransport(MACHINE);

  fake.onRequest("/api/status", () => ({ ok: true, body: { host: "Work" } }));
  fake.onBlob("/api/pic/a.png", () => ({ ok: true, body: new Blob(["png"]) }));

  const res = await fake.request<{ host: string }>({
    method: "GET",
    path: "/api/status",
    repo: WIN_VIET_REPO,
  });
  assert.deepEqual(res, { ok: true, body: { host: "Work" } });
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0]?.repo, WIN_VIET_REPO);

  const blobRes = await fake.blob("/api/pic/a.png", WIN_VIET_REPO);
  assert.equal(blobRes.ok, true);

  let resolveDeferred: (() => void) | undefined;
  fake.onRequest(
    "POST",
    "/api/slow",
    () =>
      new Promise((resolve): void => {
        resolveDeferred = (): void => resolve({ ok: true, body: { slow: true } });
      }),
  );
  const controller = new AbortController();
  const slowPromise = fake.request({
    method: "POST",
    path: "/api/slow",
    signal: controller.signal,
  });
  controller.abort();
  const abortedRes = await slowPromise;
  assert.equal(abortedRes.ok, false);
  if (!abortedRes.ok) assert.equal(abortedRes.status, 0);
  resolveDeferred?.();

  const seen: ChannelMessage[] = [];
  const errs: string[] = [];
  let opened = 0;
  const close = fake.stream(WIN_VIET_REPO, {
    onOpen: (): void => {
      opened += 1;
    },
    onMessage: (msg: ChannelMessage) => seen.push(msg),
    onError: (err: string) => errs.push(err),
  });
  assert.equal(opened, 1);

  const msg: ChannelMessage = { type: "notify", channel: "", text: "hello" };
  fake.emit(WIN_VIET_REPO, msg);
  fake.emit("/other/repo", { type: "notify", channel: "", text: "ignored" });
  assert.deepEqual(seen, [msg]);

  close();
  fake.emit(WIN_VIET_REPO, msg);
  assert.deepEqual(seen, [msg]);

  const dropErrors: string[] = [];
  fake.stream(WIN_VIET_REPO, {
    onMessage: (): void => {},
    onError: (err: string) => dropErrors.push(err),
  });
  fake.failStream(WIN_VIET_REPO, "stream dropped");
  fake.failStream(WIN_VIET_REPO, "should not fire again");
  assert.deepEqual(dropErrors, ["stream dropped"]);
  assert.deepEqual(errs, []);
});
