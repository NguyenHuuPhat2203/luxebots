import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ClaudeAuth, KEY_ENV } from "../src/brains/auth.ts";
import { Secrets } from "../src/core/secrets.ts";
import { authCommands } from "../src/server/commands/auth.ts";
import { Commands } from "../src/server/commands/index.ts";
import { fakeCli } from "./support/fake_cli.ts";
import { FakeAuth, tmpDir, WEB_OWNER_CALL } from "./support/helpers.ts";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits until `ready()` holds, for at most `ms`; fails the test after that. */
async function until(ready: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    assert.ok(Date.now() < end, `${what} did not happen within ${ms} ms`);
    await delay(25);
  }
}

test("test_logged_in_asks_the_cli_once_for_calls_close_together_and_again_after_any_credential_change", async () => {
  {
    // run stops a cli that outlives its time limit
    const pidFile = path.join(tmpDir(), "pid");
    const js = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
    const cli = fakeCli({ js });
    const a = cli.auth(path.join(tmpDir(), "claude"), { cliTimeoutMs: 1500 });
    await assert.rejects(a.status(), (e) => (e as Error).name === "TimeoutError");
    // `exec` stops the cli tree and waits for its exit before it rejects, so it is gone now. It
    // may have been stopped before it wrote its pid (slow start, coverage): then there is none.
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, "utf-8"));
      if (pid > 0) assert.ok(!alive(pid), "the cli is still running");
    }
  }

  {
    // logged in runs the cli once for calls close together
    const cli = fakeCli();
    const a = cli.auth(path.join(tmpDir(), "claude"));
    assert.equal(await a.loggedIn(), true);
    assert.equal(await a.loggedIn(), true);
    assert.equal(cli.calls().length, 1);
  }

  {
    // every credential change makes logged in ask again
    const cli = fakeCli();
    const a = cli.auth(path.join(tmpDir(), "claude"));
    let asked = 0;
    const askedAgain = async (what: string) => {
      const before = cli.calls().length;
      await a.loggedIn();
      assert.equal(cli.calls().length, before + 1, what);
      asked++;
    };
    await a.loggedIn(); // fills the cache
    assert.equal(cli.calls().length, 1);

    await a.logout(); // runs `auth logout`
    await askedAgain("logout");
    a.dropApiKey();
    await askedAgain("dropApiKey");
    await a.setApiKey("sk-ant-good");
    await askedAgain("setApiKey");
    await a.signIn();
    await askedAgain("signIn");
    assert.equal(asked, 4);
  }

  {
    // a logged in that started before a credential change does not keep its answer
    const dir = tmpDir();
    const started = path.join(dir, "started");
    const release = path.join(dir, "release");
    const log = path.join(dir, "log");
    // the first ask waits for `release` while it holds its answer (true); later asks answer false
    const js = `const fs = require('fs');
const first = !fs.existsSync(${JSON.stringify(started)});
fs.appendFileSync(${JSON.stringify(log)}, "x");
fs.writeFileSync(${JSON.stringify(started)}, "1");
if (!first) { console.log(JSON.stringify({ loggedIn: false })); }
else {
  const t = setInterval(() => {
    if (fs.existsSync(${JSON.stringify(release)})) {
      clearInterval(t);
      console.log(JSON.stringify({ loggedIn: true }));
    }
  }, 20);
}`;
    const a = fakeCli({ js }).auth(path.join(dir, "claude"));
    const stale = a.loggedIn();
    await until(() => existsSync(started), "the first ask's start"); // still running when the key is dropped
    a.dropApiKey();
    writeFileSync(release, "1");
    assert.equal(await stale, true); // its own answer, from before the change
    assert.equal(await a.loggedIn(), false); // but not kept: the next ask runs the cli again
    assert.equal(readFileSync(log, "utf-8"), "xx");
  }
});

test("test_an_api_key_replaces_the_subscription_follows_the_store_and_a_failed_logout_writes_no_key", async () => {
  {
    // set api key throws when the subscription logout fails and writes no key
    const cli = fakeCli({ out: "boom\n", exit: 1 });
    const dir = tmpDir();
    const a = cli.auth(path.join(dir, "claude"));
    await assert.rejects(a.setApiKey("sk-ant-good"), /logout exited with code 1: boom/);
    assert.equal(Secrets.in(dir).get("anthropic.api_key"), null);
    assert.equal(a.runEnv()[KEY_ENV], "");
  }

  {
    // the cli exit code and output reach the error of a failed logout
    const cli = fakeCli({ js: "console.log('nope'); console.error('sorry'); process.exit(3)" });
    const dir = tmpDir();
    const a = cli.auth(path.join(dir, "claude"));
    await assert.rejects(a.setApiKey("sk-ant-good"), /exited with code 3: nope/);
    assert.equal(Secrets.in(dir).get("anthropic.api_key"), null);
  }

  {
    // api key replaces the subscription and masks host credentials
    const tmp = tmpDir();
    const cli = fakeCli();
    let status = 401; // what the key check is answered with
    const a = cli.auth(path.join(tmp, "claude"), {
      fetchFn: (async () => new Response("{}", { status })) as typeof fetch,
    });
    const shared = { get: () => a.runEnv() }; // what ClaudeBrain reads at each run
    assert.ok(shared.get()[KEY_ENV] === "" && shared.get().CLAUDE_CODE_OAUTH_TOKEN === ""); // host's blanked

    await assert.rejects(a.setApiKey("hello"), /not an Anthropic API key/);

    await assert.rejects(a.setApiKey("sk-ant-bad"), /HTTP 401/);
    assert.ok(
      shared.get()[KEY_ENV] === "" &&
        Secrets.in(tmp).get("anthropic.api_key") === null &&
        cli.calls().length === 0,
    ); // sub kept

    status = 200;
    await a.setApiKey("  sk-ant-good \n");
    assert.deepEqual(cli.calls(), [["auth", "logout"]]);
    assert.equal(shared.get()[KEY_ENV], "sk-ant-good");
    assert.equal(new ClaudeAuth(path.join(tmp, "claude")).runEnv()[KEY_ENV], "sk-ant-good"); // survives restart
    if (process.platform !== "win32") {
      assert.equal(statSync(path.join(tmp, "secrets.json")).mode & 0o777, 0o600);
    }

    assert.equal(await a.logout(), "API key removed");
    assert.equal(shared.get()[KEY_ENV], "");
    assert.equal(Secrets.in(tmp).get("anthropic.api_key"), null);
  }

  {
    // the api key env follows the store whoever changes it
    const tmp = tmpDir();
    const cli = fakeCli();
    const secrets = Secrets.in(tmp);
    const a = cli.auth(path.join(tmp, "claude"), { secrets });
    assert.equal(a.runEnv()[KEY_ENV], "");

    secrets.set("anthropic.api_key", "sk-ant-set");
    assert.equal(a.runEnv()[KEY_ENV], "sk-ant-set");
    assert.ok(a.usingApiKey());
    // a key put there by another hand puts the subscription away: the two are never both in use
    await until(
      () => cli.calls().some((c) => c.join(" ") === "auth logout"),
      "the subscription's logout",
    );

    // `luxebots secret set` in another process: the next run reads it at once (the key is read at use);
    // the server's next look tells the listeners (the subscription is put away)
    Secrets.in(tmp).set("anthropic.api_key", "sk-ant-other");
    secrets.refresh();
    assert.equal(a.runEnv()[KEY_ENV], "sk-ant-other");

    Secrets.in(tmp).drop("anthropic.api_key");
    secrets.refresh();
    assert.ok(a.runEnv()[KEY_ENV] === "" && !a.usingApiKey());
  }

  {
    // setting the key signs the subscription out once
    const tmp = tmpDir();
    const cli = fakeCli();
    const a = cli.auth(path.join(tmp, "claude"), { secrets: Secrets.in(tmp) });
    await a.setApiKey("sk-ant-good");
    await delay(200);
    assert.deepEqual(cli.calls(), [["auth", "logout"]]);
  }
});

test("test_a_sign_in_happens_in_claude_codes_own_window_and_ends_when_that_closes", async () => {
  {
    // it is asked for in luxebots' own config folder, and a second one closes the first one's window
    const dir = path.join(tmpDir(), "claude");
    const opened: { args: string[]; dir?: string; child: ChildProcess }[] = [];
    const cli = fakeCli();
    const a = cli.auth(dir, {
      openWindow: async (_prog, args, { env }) => {
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          stdio: "ignore",
        });
        opened.push({ args, dir: env.CLAUDE_CONFIG_DIR, child });
        return child;
      },
    });
    const first = a.signIn();
    await until(() => opened.length === 1, "the first window");
    const second = a.signIn();
    await until(() => opened.length === 2, "the second window");
    assert.equal((await first).loggedIn, true); // its window was closed
    assert.ok(!alive(opened[0].child.pid as number));
    assert.ok(alive(opened[1].child.pid as number));
    opened[1].child.kill(); // the human closes it
    assert.equal((await second).loggedIn, true);
    assert.deepEqual(
      opened.map((o) => [o.args, o.dir]),
      Array(2).fill([["auth", "login", "--claudeai"], dir]),
    );
  }

  {
    // the command says where to sign in and how it ended; a company server's admin gets the line to type
    const said: string[] = [];
    let signsIn = true;
    class WindowAuth extends FakeAuth {
      override async signIn() {
        this.ok = signsIn;
        return { loggedIn: signsIn, email: "me@x" };
      }
    }
    const auth = new WindowAuth();
    const say = async (_chat: string, text: string): Promise<void> => void said.push(text);
    const own = new Commands([authCommands(auth, Secrets.in(tmpDir()))], say);
    const company = new Commands([authCommands(auth, null)], say);
    const type = async (c: Commands) => {
      auth.ok = false;
      said.length = 0;
      await c.run("/login anthropic subscription", WEB_OWNER_CALL);
      return said;
    };
    assert.match((await type(company)).join("\n"), /in a terminal .*\n.*auth login --claudeai$/);
    if (process.platform === "win32") {
      assert.deepEqual(await type(own), [
        "Claude Code opened a window of its own: sign in there.",
        "anthropic: using the subscription as me@x",
      ]);
      signsIn = false;
      assert.match((await type(own))[1], /not signed in, the window was closed/);
    }
  }

  {
    // login command takes the method and never echoes the key
    const said: string[] = [];
    const keys: string[] = [];
    class KeyAuth extends FakeAuth {
      override async setApiKey(key: string): Promise<void> {
        keys.push(key);
      }
    }
    const say = async (_chat: string, text: string): Promise<void> => {
      said.push(text);
    };
    const c = new Commands([authCommands(new KeyAuth())], say);

    await c.run("/login", WEB_OWNER_CALL);
    assert.ok((said.at(-1) as string).startsWith("usage:"));
    await c.run("/login anthropic api-key sk-ant-secret", WEB_OWNER_CALL);

    assert.deepEqual(keys, ["sk-ant-secret"]);
    assert.ok(said.every((s) => !s.includes("sk-ant-secret")));
  }
});

test("test_status_says_what_the_cli_printed_when_it_is_no_json_and_a_silent_logout_says_logged_out", async () => {
  const dir = path.join(tmpDir(), "claude");
  // not JSON: signed out, with the start of what it said (200 characters)
  const noisy = fakeCli({ out: `  not json ${"x".repeat(300)}  ` }).auth(dir);
  const status = await noisy.status();
  assert.equal(status.loggedIn, false);
  assert.equal(status.error?.length, 200);
  assert.ok(status.error?.startsWith("not json xxx"));
  assert.equal(await noisy.loggedIn(), false);
  // JSON that says it is logged in
  assert.equal(await fakeCli({ out: '{"loggedIn": true}' }).auth(dir).loggedIn(), true);
  // a logout that prints nothing, and one that prints something
  assert.equal(await fakeCli({ out: "" }).auth(dir).logout(), "logged out");
  assert.equal(await fakeCli({ out: " Signed out. " }).auth(dir).logout(), "Signed out.");
});
