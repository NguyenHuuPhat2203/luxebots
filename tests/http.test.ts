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
import { LocalAccess } from "../src/server/local_access.ts";
import { sleep } from "../src/std/aio.ts";
import {
  companyApp,
  eventually,
  freshHome,
  OWNER_KEY,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";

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
  const own = new LocalAccess(OWNER_KEY);
  const personal = await startServer({
    handler: router(authed({ keyholders: own, refusal: "no key" }, routes)),
  });
  try {
    const keyless = await fetch(`${personal.url}/x`);
    assert.deepEqual([keyless.status, await keyless.json()], [401, { error: "no key" }]);
    const wrong = { authorization: `Bearer ${OWNER_KEY.replace("0", "1")}` };
    assert.equal((await fetch(`${personal.url}/x`, { headers: wrong })).status, 401);
    const right = { authorization: `Bearer ${OWNER_KEY}` };
    assert.equal((await fetch(`${personal.url}/x`, { headers: right })).status, 200);
  } finally {
    await personal.close();
  }

  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const key = users.add("alice");
  const closed = await startServer({
    handler: router(authed({ keyholders: users, refusal: "luxebots: unknown key" }, routes)),
  });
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

function sentBy(url: string, method: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { method, headers }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    sent.on("error", reject);
    sent.end();
  });
}

test("test_a_request_another_site_caused_reaches_no_api_route_by_any_method", async () => {
  freshHome();
  const server = await startServer({
    handler: SameOrigin(
      router([
        [["GET"], /^\/api\/a$/, ok],
        [["GET"], /^\/v1\/a$/, ok],
        [["GET"], /^\/a$/, ok],
      ]),
    ),
  });
  try {
    for (const site of ["cross-site", "same-site"]) {
      for (const route of ["/api/a", "/v1/a", "/%61pi/a", "/api/a?repo=x"]) {
        const headers = { "sec-fetch-site": site };
        assert.equal(await sentBy(server.url + route, "GET", headers), 403, `${site} ${route}`);
      }
      assert.equal(await sentBy(`${server.url}/a`, "GET", { "sec-fetch-site": site }), 200);
    }
    const passing: Record<string, string>[] = [
      {},
      { "sec-fetch-site": "none" },
      { "sec-fetch-site": "same-origin" },
    ];
    for (const headers of passing) {
      assert.equal(await sentBy(`${server.url}/api/a`, "GET", headers), 200);
    }
  } finally {
    await server.close();
  }
});

test("test_an_answer_may_not_be_framed_kept_or_sniffed", async () => {
  freshHome();
  const server = await startServer({ handler: router([[["GET"], /^\/api\/a$/, ok]]) });
  try {
    for (const route of ["/api/a", "/api/nothing"]) {
      const { headers } = await fetch(server.url + route);
      assert.equal(headers.get("content-security-policy"), "frame-ancestors 'none'");
      assert.equal(headers.get("x-frame-options"), "DENY");
      assert.equal(headers.get("x-content-type-options"), "nosniff");
      assert.equal(headers.get("referrer-policy"), "no-referrer");
      assert.equal(headers.get("cache-control"), "no-store");
    }
  } finally {
    await server.close();
  }
});

test("test_an_open_stream_ends_when_its_users_key_stops_being_valid", async () => {
  freshHome();
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const key = users.add("ann");
  mock.timers.enable({ apis: ["setInterval"] });
  const { app } = companyApp(users);
  const server = await startServer(app);
  try {
    const response = await fetch(`${server.url}/api/stream`, {
      headers: { authorization: `Bearer ${key}` },
    });
    const reader = response.body?.getReader();
    assert.ok(reader);
    await reader.read();
    mock.timers.tick(15_000);
    assert.equal((await reader.read()).done, false, "a valid key keeps its stream");
    users.remove("ann");
    mock.timers.tick(15_000);
    const ended = async (): Promise<boolean> => {
      for (;;) if ((await reader.read()).done) return true;
    };
    const outcome = await Promise.race([ended().catch(() => true), sleep(2000).then(() => false)]);
    assert.ok(outcome, "the stream of a removed user ends");
  } finally {
    mock.timers.reset();
    await server.close();
  }
});

test("test_a_stream_nobody_reads_is_cut_off_before_its_messages_pile_up", async () => {
  freshHome();
  const { app, project } = personalApp(temporaryFolder(), new FakeBrain());
  const server = await startServer(app);
  const sent = request(`${server.url}/api/stream`);
  sent.on("error", () => undefined);
  try {
    sent.on("response", (response) => {
      response.on("error", () => undefined);
      response.pause();
    });
    sent.end();
    await eventually("subscribed", () => project.channels.subscriptions.size === 1);
    for (let count = 0; count < 20_000; count += 1) {
      project.channels.publish(
        { type: "notify", channel: "", text: "x".repeat(100), at: 0 },
        { isKept: false },
      );
    }
    assert.equal(project.channels.subscriptions.size, 0);
  } finally {
    sent.destroy();
    await server.close();
  }
});
