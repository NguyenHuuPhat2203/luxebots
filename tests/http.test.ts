import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Users } from "../src/core/users.ts";
import { authed, BadRequest, type Route, router, SameOrigin, sendJson } from "../src/ui/http.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";

const ok: Route[2] = async (_req, res) => sendJson(res, { ok: true });

test("test_the_router_answers_404_for_no_path_405_with_allow_for_a_wrong_method_and_head_for_get", async () => {
  const routes: Route[] = [
    [["GET"], /^\/a$/, ok],
    [["POST", "PUT"], /^\/b\/(?<id>[0-9]+)$/, async (req, res) => sendJson(res, req.params)],
  ];
  const server = await startServer({ handler: router(routes) });
  try {
    assert.equal((await fetch(`${server.url}/nowhere`)).status, 404);
    const wrong = await fetch(`${server.url}/a`, { method: "POST" });
    assert.equal(wrong.status, 405);
    assert.equal(wrong.headers.get("allow"), "GET, HEAD");
    const put = await fetch(`${server.url}/b/7`, { method: "DELETE" });
    assert.equal(put.headers.get("allow"), "POST, PUT");
    assert.equal((await fetch(`${server.url}/a`, { method: "HEAD" })).status, 200);
    const got = await fetch(`${server.url}/b/7`, { method: "PUT" });
    assert.deepEqual(await got.json(), { id: "7" });
  } finally {
    await server.close();
  }
});

test("test_the_router_answers_a_bad_request_with_400_and_any_other_error_with_500_and_a_log_line", async () => {
  const routes: Route[] = [
    [
      ["GET"],
      /^\/bad$/,
      async () => {
        throw new BadRequest("not like this");
      },
    ],
    [
      ["GET"],
      /^\/boom$/,
      async () => {
        throw new Error("boom");
      },
    ],
  ];
  const logged = mock.method(console, "error", () => {});
  const server = await startServer({ handler: router(routes) });
  try {
    const bad = await fetch(`${server.url}/bad`);
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: "not like this" });
    assert.equal(logged.mock.callCount(), 0);
    const boom = await fetch(`${server.url}/boom`);
    assert.equal(boom.status, 500);
    assert.equal(await boom.text(), "Internal Server Error");
    assert.equal(logged.mock.callCount(), 1);
  } finally {
    logged.mock.restore();
    await server.close();
  }
});

test("test_authed_lets_a_personal_install_through_and_a_company_server_only_with_a_known_key", async () => {
  const seen: string[] = [];
  const routes: Route[] = [
    [
      ["GET"],
      /^\/x$/,
      async (req, res) => {
        seen.push(req.user.name);
        return ok(req, res);
      },
    ],
  ];
  const open = await startServer({ handler: router(authed(null, routes)) });
  try {
    assert.equal((await fetch(`${open.url}/x`)).status, 200);
  } finally {
    await open.close();
  }

  const users = new Users(path.join(tmpDir(), "users.json"));
  const key = users.add("alice");
  const closed = await startServer({ handler: router(authed(users, routes)) });
  try {
    assert.equal((await fetch(`${closed.url}/x`)).status, 401);
    const bearer = await fetch(`${closed.url}/x`, { headers: { authorization: `Bearer ${key}` } });
    assert.equal(bearer.status, 200);
    const cookie = await fetch(`${closed.url}/x`, { headers: { cookie: `luxebots_key=${key}` } });
    assert.equal(cookie.status, 200);
    assert.deepEqual(seen, ["", "alice", "alice"]);
  } finally {
    await closed.close();
  }
});

test("test_an_answer_naming_a_gate_that_does_not_exist_is_a_409_not_a_500", async () => {
  const { app } = personalApp(tmpDir(), new FakeBrain());
  const logged = mock.method(console, "error", () => {});
  const server = await startServer(app);
  try {
    for (const key of ["gate:nope:", "gate::", "nope"]) {
      const r = await fetch(`${server.url}/api/slips/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel: "abc", key, approved: true }),
      });
      assert.equal(r.status, 409, key);
      assert.deepEqual(await r.json(), { error: `nothing waits at ${key} in abc` });
    }
    assert.equal(logged.mock.callCount(), 0); // a mistake of the sender, not a fault in the server
  } finally {
    logged.mock.restore();
    await server.close();
  }
});

test("test_a_plan_the_human_edited_wrongly_is_a_400_with_the_reason", async () => {
  const { app } = personalApp(tmpDir(), new FakeBrain());
  const server = await startServer(app);
  try {
    const r = await fetch(`${server.url}/api/slips/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        channel: "abc",
        key: "gate:plan:",
        approved: true,
        output: { tasks: [{}] },
      }),
    });
    assert.equal(r.status, 400);
    assert.deepEqual(await r.json(), { error: "invalid plan: missing id" });
  } finally {
    await server.close();
  }
});

test("test_a_write_from_another_sites_page_is_refused", async () => {
  // Any tab of the user's browser can reach a server on this machine: a write must come
  // from the server's own page, or from something that is not a browser page at all.
  const app = createServer(
    SameOrigin((_, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("done");
    }),
  );
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(app.address() as AddressInfo).port}`;
  try {
    const send = async (method: string, headers: Record<string, string> = {}) =>
      (
        await fetch(`http://${host}/api/lobby`, {
          method,
          body: method === "POST" ? "{}" : undefined,
          headers,
        })
      ).status;
    assert.equal(await send("POST", { origin: "https://evil.example" }), 403);
    assert.equal(await send("POST", { origin: "null" }), 403); // a sandboxed frame, a local file
    assert.equal(await send("POST", { origin: `http://${host}` }), 200); // the web UI itself
    assert.equal(await send("POST"), 200); // an editor, a script
    assert.equal(await send("GET", { origin: "https://evil.example" }), 200);
  } finally {
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
  }
});
