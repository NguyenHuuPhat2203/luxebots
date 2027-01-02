import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { chat, main } from "../src/cli.ts";
import { SecretError, Secrets } from "../src/core/secrets.ts";
import { Users } from "../src/core/users.ts";
import { ACCESS_KEY, holdsKey, KEYLESS_REFUSAL, LocalAccess } from "../src/server/local_access.ts";
import {
  companyApp,
  freshHome,
  OWNER_KEY,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";

const OTHER_KEY: string = "the-key-of-some-other-computer-0123456789ab";
const WITH_KEY: Record<string, string> = { authorization: `Bearer ${OWNER_KEY}` };

function portOf(url: string): number {
  return Number(new URL(url).port);
}

async function listening(server: Server): Promise<number> {
  await once(server.listen(0, "127.0.0.1"), "listening");
  return (server.address() as AddressInfo).port;
}

test("test_a_personal_install_answers_only_hello_to_a_caller_without_this_computers_key", async () => {
  freshHome();
  const { app } = personalApp(temporaryFolder(), new FakeBrain(), { sendsNoKey: true });
  const server = await startServer(app);
  try {
    const asked: [string, RequestInit][] = [
      ["/", {}],
      ["/assets/index.js", {}],
      ["/api/status", {}],
      ["/api/local-key", {}],
      ["/api/status", { headers: { authorization: `Bearer ${OTHER_KEY}` } }],
      ["/api/status", { headers: { cookie: `luxebots_key=${OTHER_KEY}` } }],
      ["/api/lobby", { method: "POST", body: "{}" }],
      [
        "/v1/chat/completions",
        { method: "POST", body: "{}", headers: { authorization: "Bearer local" } },
      ],
    ];
    for (const [route, init] of asked) {
      const answer = await fetch(server.url + route, init);
      assert.equal(answer.status, 401, route);
      assert.deepEqual(await answer.json(), { error: KEYLESS_REFUSAL }, route);
    }
    assert.equal((await fetch(`${server.url}/api/status`, { headers: WITH_KEY })).status, 200);
    assert.notEqual((await fetch(`${server.url}/`, { headers: WITH_KEY })).status, 401);
    const own = await fetch(`${server.url}/api/local-key`, { headers: WITH_KEY });
    assert.deepEqual(await own.json(), { key: OWNER_KEY });
  } finally {
    await server.close();
  }
});

test("test_hello_proves_the_key_for_the_port_it_listens_on_so_a_relay_on_another_port_proves_nothing", async () => {
  freshHome();
  const { app } = personalApp(temporaryFolder(), new FakeBrain(), { sendsNoKey: true });
  const server = await startServer(app);
  const relay: Server = createServer((request: IncomingMessage, response: ServerResponse): void => {
    void fetch(server.url + (request.url ?? "/")).then(async (answer: Response): Promise<void> => {
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(await answer.text());
    });
  });
  const relayPort: number = await listening(relay);
  try {
    const port: number = portOf(server.url);
    assert.equal(await holdsKey({ port, key: OWNER_KEY }), true);
    assert.equal(await holdsKey({ port, key: OTHER_KEY }), false);
    assert.equal(await holdsKey({ port: relayPort, key: OWNER_KEY }), false);
    for (const nonce of ["", "short", "a".repeat(129), `${"a".repeat(20)}%0Aport`]) {
      assert.equal((await fetch(`${server.url}/api/hello?nonce=${nonce}`)).status, 400, nonce);
    }
  } finally {
    relay.close();
    await server.close();
  }
});

test("test_a_company_server_keeps_its_users_keys_and_has_no_hello", async () => {
  freshHome();
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const key: string = users.add("alice");
  const server = await startServer(companyApp(users).app);
  try {
    const port: number = portOf(server.url);
    assert.equal((await fetch(`${server.url}/api/hello?nonce=${"a".repeat(20)}`)).status, 404);
    assert.equal(await holdsKey({ port, key }), false);
    const refused = await fetch(`${server.url}/api/status`);
    assert.deepEqual(
      [refused.status, await refused.json()],
      [401, { error: "luxebots: unknown key" }],
    );
    const known = { authorization: `Bearer ${key}` };
    assert.equal((await fetch(`${server.url}/api/status`, { headers: known })).status, 200);
    assert.equal((await fetch(`${server.url}/api/local-key`, { headers: known })).status, 404);
  } finally {
    await server.close();
  }
});

test("test_the_key_is_made_once_kept_in_the_store_and_lasts_one_run_when_the_store_is_locked", async (context) => {
  freshHome();
  const home: string = temporaryFolder();
  const first: LocalAccess = LocalAccess.inStore(Secrets.inHome(home));
  assert.match(first.key, /^[A-Za-z0-9_-]{43}$/);
  const store: Secrets = Secrets.inHome(home);
  assert.equal(store.get(ACCESS_KEY), first.key);
  assert.equal(LocalAccess.inStore(store).key, first.key);
  assert.equal(first.userOfKey(first.key)?.admin, true);
  assert.equal(first.userOfKey(`${first.key}x`), null);
  assert.equal(first.userOfKey(""), null);
  await assert.rejects(store.put(ACCESS_KEY, "too-short"), SecretError);

  const said = context.mock.method(console, "error", (): void => {});
  const lockedHome: string = temporaryFolder();
  const locked: Secrets = Secrets.inHome(lockedHome, { key: null, locked: "locked for the test" });
  const forOneRun: LocalAccess = LocalAccess.inStore(locked);
  assert.match(forOneRun.key, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Secrets.inHome(lockedHome).get(ACCESS_KEY), null);
  assert.match(String(said.mock.calls[0]?.arguments[0]), /lasts only for this run/);
});

test("test_a_chat_sends_its_key_to_no_port_that_does_not_prove_it_holds_it", async () => {
  freshHome();
  const sentKeys: string[] = [];
  const impostor: Server = createServer(
    (request: IncomingMessage, response: ServerResponse): void => {
      sentKeys.push(request.headers.authorization ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ proof: "0".repeat(64), project: "workspaces" }));
    },
  );
  const port: number = await listening(impostor);
  let stderr: string = "";
  const errorOutput = new PassThrough().on("data", (chunk: Buffer): void => {
    stderr += chunk;
  });
  try {
    const code: number = await chat(
      { port, resume: false, print: "a secret plan" },
      {
        input: new PassThrough(),
        output: new PassThrough(),
        errorOutput,
        env: {},
        cwd: temporaryFolder(),
        build: () => assert.fail("it builds nothing"),
        accessKey: (): string => OWNER_KEY,
      },
    );
    assert.equal(code, 1);
    assert.match(stderr, /is not this home's luxebots \(it does not hold this home's key\)/);
    assert.deepEqual(sentKeys, [""]);
  } finally {
    impostor.close();
  }
});

test("test_open_is_refused_for_the_personal_install_whose_page_is_the_apps_window", async (context) => {
  freshHome();
  const said = context.mock.method(console, "error", (): void => {});
  assert.equal(await main(["--open"]), 2);
  assert.match(String(said.mock.calls.at(-1)?.arguments[0]), /--open is for luxebots serve/);
});
