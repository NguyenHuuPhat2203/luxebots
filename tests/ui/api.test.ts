import assert from "node:assert/strict";
import { test } from "node:test";
import { PROJECT_HEADER } from "../../src/server/http.ts";
import {
  askingFor,
  jsonInit,
  Latest,
  lobbyBody,
  post,
  projectUrl,
  request,
  showProject,
} from "../../ui/src/api.ts";

const answer =
  (body: string, status: number): (() => Promise<Response>) =>
  async (): Promise<Response> =>
    new Response(body, { status });
const dead = async (): Promise<never> => {
  throw new TypeError("fetch failed");
};

test("test_call_keeps_the_http_status_of_a_failure_and_the_servers_reason_and_never_throws", async () => {
  const CASES: [string, () => Promise<Response>, unknown][] = [
    [
      "reason",
      answer('{"error":"unknown key"}', 401),
      { ok: false, error: "unknown key", status: 401 },
    ],
    [
      "unicode",
      answer('{"error":"Khóa không đúng"}', 403),
      { ok: false, error: "Khóa không đúng", status: 403 },
    ],
    [
      "long",
      answer(JSON.stringify({ error: "x".repeat(10_000) }), 400),
      { ok: false, error: "x".repeat(10_000), status: 400 },
    ],
    ["numeric reason", answer('{"error":7}', 400), { ok: false, error: "7", status: 400 }],
    ["no reason", answer("{}", 404), { ok: false, error: "error 404", status: 404 }],
    ["array", answer("[]", 500), { ok: false, error: "error 500", status: 500 }],
    ["plain 500", answer("boom", 500), { ok: false, error: "error 500", status: 500 }],
    ["empty 502", answer("", 502), { ok: false, error: "error 502", status: 502 }],
    ["html 200", answer("<html>", 200), { ok: false, error: "error 200", status: 200 }],
    ["empty 200", answer("", 200), { ok: false, error: "error 200", status: 200 }],
    ["dead", dead, { ok: false, error: "The server did not answer.", status: 0 }],
    ["object", answer('{"a":1}', 200), { ok: true, body: { a: 1 } }],
    ["null body", answer("null", 200), { ok: true, body: null }],
    ["false body", answer("false", 200), { ok: true, body: false }],
    ["list body", answer("[1,2]", 200), { ok: true, body: [1, 2] }],
  ];
  for (const [name, get, want] of CASES)
    assert.deepEqual(await request("/x", undefined, get), want, name);
});

test("test_requests_are_sent_as_json_and_a_lobby_line_carries_only_what_it_has", async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  const get: typeof fetch = async (
    url: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    seen.push({ url: String(url), init });
    return new Response("{}");
  };
  await request("/api/session", { method: "POST", body: "{}" }, get);
  assert.equal(seen[0].url, "/api/session");
  assert.equal(seen[0].init?.body, "{}");
  const real = globalThis.fetch;
  globalThis.fetch = get;
  try {
    await post("/api/session", { key: "k" });
    await post("/api/unicode", { text: "Tiếng Việt ✓" });
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(seen[1].init?.method, "POST");
  assert.equal(seen[1].init?.body, '{"key":"k"}');
  assert.deepEqual(seen[1].init?.headers, { "Content-Type": "application/json" });
  assert.equal(JSON.parse(String(seen[2].init?.body)).text, "Tiếng Việt ✓");
  assert.deepEqual(jsonInit("PUT", [1]), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: "[1]",
  });

  const pick = { model: "auto", effort: "high" };
  assert.deepEqual(lobbyBody("hi", "web:1", pick), {
    text: "hi",
    chat: "web:1",
    model: "auto",
    effort: "high",
  });
  assert.equal("images" in lobbyBody("hi", "c", pick, []), false);
  const img = { mediaType: "image/png", data: "AAAA", name: "a.png" };
  const pdf = { mediaType: "application/pdf", data: "AAAA", name: "a.pdf" };
  assert.deepEqual(lobbyBody("hi", "", pick, [img, pdf]).images, [
    { mediaType: "image/png", data: "AAAA" },
    pdf,
  ]);
  assert.deepEqual(lobbyBody("hi", "c", pick, [], { mode: "steer", id: "s1" }), {
    text: "hi",
    chat: "c",
    model: "auto",
    effort: "high",
    kind: "steer",
    id: "s1",
  });
  assert.equal(lobbyBody("hi", "c", pick, [], { mode: "follow_up", id: "f" }).kind, "follow_up");
  assert.equal("kind" in lobbyBody("hi", "c", pick), false);
  assert.equal("id" in lobbyBody("hi", "c", pick, [], { mode: "steer" }), false);
  assert.equal("kind" in lobbyBody("hi", "c", pick, [], { id: "x" }), false);
});

test("test_only_the_newest_ask_of_a_latest_is_live", () => {
  const latest = new Latest();
  const first = latest.start();
  assert.equal(first(), true);
  const second = latest.start();
  const third = latest.start();
  assert.deepEqual([first(), second(), third()], [false, false, true]);
  assert.equal(first(), false);
});

test("test_the_page_names_the_project_it_shows_in_its_requests_and_addresses", async (context) => {
  context.after(() => showProject(""));
  const sent: (string | null)[] = [];
  const recording = async (_url: unknown, init?: RequestInit): Promise<Response> => {
    sent.push(new Headers(init?.headers).get(PROJECT_HEADER));
    return new Response("{}", { status: 200 });
  };
  showProject("C:\\a b");
  await request("/api/slips", undefined, recording);
  await request("/api/status", askingFor("C:\\other"), recording);
  assert.deepEqual(sent, [encodeURIComponent("C:\\a b"), encodeURIComponent("C:\\other")]);
  assert.equal(projectUrl("/api/canvas/a.svg"), "/api/canvas/a.svg?repo=C%3A%5Ca%20b");
});
