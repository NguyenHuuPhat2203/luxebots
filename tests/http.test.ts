import assert from "node:assert/strict";
import { createServer, request, type ServerResponse } from "node:http";
import { type AddressInfo, connect } from "node:net";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Users } from "../src/core/users.ts";
import {
  authed,
  BadRequest,
  type HttpRoute,
  OwnHostOnly,
  type Req,
  router,
  SameOrigin,
  sendJson,
} from "../src/server/http.ts";
import { personalApp, startServer, temporaryFolder } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const ok: HttpRoute[2] = async (_request: Req, response: ServerResponse): Promise<void> =>
  sendJson(response, { ok: true });

async function theRouterAnswers404ForNoPath405WithAllowForAWrongMethodAndHeadForGet(): Promise<void> {
  freshHome();
  const routes: HttpRoute[] = [
    [["GET"], /^\/a$/, ok],
    [
      ["POST", "PUT"],
      /^\/b\/(?<id>[0-9]+)$/,
      async (request: Req, response: ServerResponse): Promise<void> =>
        sendJson(response, request.params),
    ],
    [
      ["GET"],
      /^\/d\/(?<name>.+)$/,
      async (request: Req, response: ServerResponse): Promise<void> =>
        sendJson(response, {
          ...request.params,
          path: request.path,
          x: request.query.getAll("x"),
        }),
    ],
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
    const accent = await fetch(`${server.url}/d/caf%C3%A9?x=1&x=2`);
    assert.deepEqual(await accent.json(), { name: "café", path: "/d/café", x: ["1", "2"] });
    const torn = await fetch(`${server.url}/d/%E0%A4%A`);
    assert.deepEqual(await torn.json(), { name: "%E0%A4%A", path: "/d/%E0%A4%A", x: [] });
  } finally {
    await server.close();
  }
}

async function theRouterAnswersABadRequestWith400AndAnyOtherErrorWith500AndALogLine(): Promise<void> {
  freshHome();
  const routes: HttpRoute[] = [
    [
      ["GET"],
      /^\/bad$/,
      async (): Promise<void> => {
        throw new BadRequest("not like this");
      },
    ],
    [
      ["GET"],
      /^\/half$/,
      async (_request: Req, response: ServerResponse): Promise<void> => {
        response.writeHead(200);
        response.write("partial");
        throw new Error("after the head");
      },
    ],
    [
      ["GET"],
      /^\/boom$/,
      async (): Promise<void> => {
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
    const half = await fetch(`${server.url}/half`);
    assert.equal(half.status, 200);
    assert.equal(await half.text(), "partial");
    assert.equal(logged.mock.callCount(), 2);
  } finally {
    logged.mock.restore();
    await server.close();
  }
}

async function authedLetsAPersonalInstallThroughAndACompanyServerOnlyWithAKnownKey(): Promise<void> {
  freshHome();
  const seen: string[] = [];
  const routes: HttpRoute[] = [
    [
      ["GET"],
      /^\/x$/,
      async (request: Req, response: ServerResponse): Promise<void> => {
        seen.push(request.user.name);
        return ok(request, response);
      },
    ],
  ];
  const open = await startServer({ handler: router(authed(null, routes)) });
  try {
    assert.equal((await fetch(`${open.url}/x`)).status, 200);
  } finally {
    await open.close();
  }

  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const key = users.add("alice");
  const closed = await startServer({ handler: router(authed(users, routes)) });
  try {
    assert.equal((await fetch(`${closed.url}/x`)).status, 401);
    const bearer = await fetch(`${closed.url}/x`, {
      headers: { authorization: `Bearer ${key}` },
    });
    assert.equal(bearer.status, 200);
    const cookie = await fetch(`${closed.url}/x`, { headers: { cookie: `luxebots_key=${key}` } });
    assert.equal(cookie.status, 200);
    assert.deepEqual(seen, ["", "alice", "alice"]);
  } finally {
    await closed.close();
  }
}

async function aWriteFromAnotherSitesPageIsRefused(): Promise<void> {
  freshHome();
  const app = createServer(
    SameOrigin((_, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("done");
    }),
  );
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(app.address() as AddressInfo).port}`;
  try {
    const send = async (method: string, headers: Record<string, string> = {}): Promise<number> =>
      (
        await fetch(`http://${host}/api/lobby`, {
          method,
          body: method === "POST" ? "{}" : undefined,
          headers,
        })
      ).status;
    assert.equal(await send("POST", { origin: "https://evil.example" }), 403);
    assert.equal(await send("POST", { origin: "null" }), 403, "a sandboxed frame, a local file");
    assert.equal(await send("POST", { origin: `http://${host}` }), 200, "the web UI itself");
    assert.equal(await send("POST"), 200, "an editor, a script");
    assert.equal(await send("GET", { origin: "https://evil.example" }), 200);
  } finally {
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
  }
}

async function aPersonalInstallAnswersOnlyRequestsSentToItsOwnAddress(): Promise<void> {
  freshHome();
  let reached = 0;
  const app = createServer(
    OwnHostOnly((_, res) => {
      reached++;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("done");
    }),
  );
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const { port } = app.address() as AddressInfo;
  const send = (
    method: string,
    host: string,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: string }> =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        { port, host: "127.0.0.1", method, headers: { host, ...headers } },
        (res) => {
          let body = "";
          res.setEncoding("utf-8").on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      req.on("error", reject).end(method === "POST" ? "{}" : undefined);
    });
  try {
    for (const host of [
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      `LOCALHOST:${port}`,
      `[::1]:${port}`,
      "localhost",
    ]) {
      assert.equal((await send("GET", host)).status, 200, host);
    }
    const served = reached;
    for (const method of ["GET", "POST"]) {
      const rebound = await send(method, `rebind.example:${port}`, {
        origin: `http://rebind.example:${port}`,
      });
      assert.equal(rebound.status, 403);
      assert.deepEqual(JSON.parse(rebound.body), {
        error: "this server answers only its own address",
      });
      assert.equal((await send(method, `127.0.0.1.rebind.example:${port}`)).status, 403);
      assert.equal((await send(method, `localhost@rebind.example:${port}`)).status, 403);
    }
    const bare = await new Promise<string>((resolve, reject) => {
      let text = "";
      const socket = connect(port, "127.0.0.1", () => socket.write("GET / HTTP/1.0\r\n\r\n"));
      socket.setEncoding("utf-8").on("data", (c) => (text += c));
      socket.on("end", () => resolve(text)).on("error", reject);
    });
    assert.match(bare, /^HTTP\/1\.1 403 /);
    assert.equal(reached, served);
  } finally {
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
  }
}

test("test_the_router_answers_404_405_head_400_and_500_and_authed_checks_the_key_the_origin_and_the_host", async () => {
  await theRouterAnswers404ForNoPath405WithAllowForAWrongMethodAndHeadForGet();
  await theRouterAnswersABadRequestWith400AndAnyOtherErrorWith500AndALogLine();
  await authedLetsAPersonalInstallThroughAndACompanyServerOnlyWithAKnownKey();
  await aWriteFromAnotherSitesPageIsRefused();
  await aPersonalInstallAnswersOnlyRequestsSentToItsOwnAddress();
});

async function anAnswerNamingAGateThatDoesNotExistIsA409NotA500(): Promise<void> {
  freshHome();
  const { app } = personalApp(temporaryFolder(), new FakeBrain());
  const logged = mock.method(console, "error", () => {});
  const server = await startServer(app);
  try {
    for (const key of ["gate:nope:", "gate::", "nope"]) {
      const answered = await fetch(`${server.url}/api/slips/answer`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel: "abc", key, approved: true }),
      });
      assert.equal(answered.status, 409, key);
      assert.deepEqual(await answered.json(), { error: `nothing waits at ${key} in abc` });
    }
    assert.equal(logged.mock.callCount(), 0, "a mistake of the sender, not a fault in the server");
  } finally {
    logged.mock.restore();
    await server.close();
  }
}

async function aPlanTheHumanEditedWronglyIsA400WithTheReason(): Promise<void> {
  freshHome();
  const { app } = personalApp(temporaryFolder(), new FakeBrain());
  const server = await startServer(app);
  try {
    const answered = await fetch(`${server.url}/api/slips/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        channel: "abc",
        key: "gate:plan:",
        approved: true,
        output: { tasks: [{}] },
      }),
    });
    assert.equal(answered.status, 400);
    assert.deepEqual(await answered.json(), { error: "invalid plan: missing id" });
  } finally {
    await server.close();
  }
}

test("test_an_answer_naming_a_gate_that_does_not_exist_is_a_409_and_a_wrong_plan_is_a_400", async () => {
  await anAnswerNamingAGateThatDoesNotExistIsA409NotA500();
  await aPlanTheHumanEditedWronglyIsA400WithTheReason();
});

test("test_a_body_past_the_limit_of_its_route_is_a_413_and_the_lobby_takes_a_larger_one", async () => {
  const read: HttpRoute[2] = async (request: Req, response: ServerResponse): Promise<void> =>
    sendJson(response, { length: String((await request.json()).text).length });
  const server = await startServer({
    handler: router([[["POST"], /^\/(api\/lobby|other)$/, read]]),
  });
  const post = (route: string, length: number): Promise<Response> =>
    fetch(`${server.url}${route}`, {
      method: "POST",
      body: JSON.stringify({ text: "a".repeat(length) }),
    });
  const overDefaultLength: number = 1024 * 1024;
  try {
    assert.equal((await post("/other", 1000)).status, 200);
    const refused = await post("/other", overDefaultLength);
    assert.equal(refused.status, 413);
    assert.deepEqual(await refused.json(), { error: "the body is larger than 1048576 bytes" });
    assert.deepEqual(await (await post("/api/lobby", overDefaultLength)).json(), {
      length: overDefaultLength,
    });
  } finally {
    await server.close();
  }
});
