import assert from "node:assert/strict";
import { test } from "node:test";
import { call, post } from "../../web/src/api.ts";

const answer = (body: string, status: number) => async () => new Response(body, { status });

test("test_call_keeps_the_http_status_of_a_failure_and_the_servers_reason", async () => {
  // the server's own reason, with its status (Login reads 401, a tab reads 403 and 404)
  assert.deepEqual(await call("/x", undefined, answer('{"error":"unknown key"}', 401)), {
    ok: false,
    error: "unknown key",
    status: 401,
  });
  // a plain-text 500 has no reason of its own
  assert.deepEqual(await call("/x", undefined, answer("boom", 500)), {
    ok: false,
    error: "error 500",
    status: 500,
  });
  // a 200 that is not JSON is no answer either
  assert.deepEqual(await call("/x", undefined, answer("<html>", 200)), {
    ok: false,
    error: "error 200",
    status: 200,
  });
  // a dead server: status 0
  const dead = async () => {
    throw new TypeError("fetch failed");
  };
  assert.deepEqual(await call("/x", undefined, dead), {
    ok: false,
    error: "The server did not answer.",
    status: 0,
  });
  assert.deepEqual(await call("/x", undefined, answer('{"a":1}', 200)), {
    ok: true,
    body: { a: 1 },
  });
});

test("test_post_sends_the_body_as_json", async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  const get: typeof fetch = async (url, init) => {
    seen.push({ url: String(url), init });
    return new Response("{}");
  };
  await call("/api/session", { method: "POST", body: "{}" }, get);
  assert.equal(seen[0].url, "/api/session");
  const real = globalThis.fetch;
  globalThis.fetch = get;
  try {
    await post("/api/session", { key: "k" });
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(seen[1].init?.method, "POST");
  assert.equal(seen[1].init?.body, '{"key":"k"}');
  assert.deepEqual(seen[1].init?.headers, { "Content-Type": "application/json" });
});
