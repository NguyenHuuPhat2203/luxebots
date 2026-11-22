import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ClaudeAuth, KEY_ENV } from "../src/auth.ts";
import { fakeCli } from "./fake_cli.ts";
import { tmpDir } from "./helpers.ts";

/** `fn` with `fetch` answering HTTP `status`, then the real one back. */
async function withFetch(status: number, fn: () => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status })) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
}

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

test("test_set_api_key_throws_when_the_subscription_logout_fails_and_writes_no_key", async () => {
  const cli = fakeCli({ out: "boom\n", exit: 1 });
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"), { bin: cli.bin });
  await withFetch(200, async () => {
    await assert.rejects(a.setApiKey("sk-ant-good"), /logout exited with code 1: boom/);
  });
  assert.ok(!existsSync(a.keyFile));
  assert.equal(a.env[KEY_ENV], "");
});

test("test_the_cli_exit_code_and_output_reach_the_error_of_a_failed_logout", async () => {
  const cli = fakeCli({ js: "console.log('nope'); console.error('sorry'); process.exit(3)" });
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"), { bin: cli.bin });
  await withFetch(200, async () => {
    await assert.rejects(a.setApiKey("sk-ant-good"), /exited with code 3: nope/);
  });
  assert.ok(!existsSync(a.keyFile));
});

test("test_run_stops_a_cli_that_outlives_its_time_limit", async () => {
  const pidFile = path.join(tmpDir(), "pid");
  const js = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
  const cli = fakeCli({ js });
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"), { bin: cli.bin, cliTimeoutMs: 1500 });
  await assert.rejects(a.status(), (e) => (e as Error).name === "TimeoutError");
  // the cli may still be starting when the time limit hits (slow machine, coverage): wait for its pid
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf-8") !== "", "the cli's pid");
  const pid = Number(readFileSync(pidFile, "utf-8"));
  await until(() => !alive(pid), "the cli's stop");
});

test("test_logged_in_runs_the_cli_once_for_calls_close_together", async () => {
  const cli = fakeCli();
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"), { bin: cli.bin });
  assert.equal(await a.loggedIn(), true);
  assert.equal(await a.loggedIn(), true);
  assert.equal(cli.calls().length, 1);
});

test("test_every_credential_change_makes_logged_in_ask_again", async () => {
  const cli = fakeCli();
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"), { bin: cli.bin });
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
  await withFetch(200, () => a.setApiKey("sk-ant-good"));
  await askedAgain("setApiKey");
  await a.startLogin();
  await a.submitCode("123");
  await askedAgain("submitCode");
  assert.equal(asked, 4);
});

test("test_start_login_gives_the_url_and_submit_code_sends_the_code_to_the_cli", async () => {
  const cli = fakeCli();
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"), { bin: cli.bin });
  assert.equal(await a.startLogin(), "https://claude.ai/oauth/authorize?x=1");
  assert.deepEqual(cli.calls()[0], ["auth", "login", "--claudeai"]);
  const status = await a.submitCode("  abc-123 \n");
  assert.equal(cli.code(), "abc-123\n");
  assert.equal(status.loggedIn, true);
  await assert.rejects(a.submitCode("again"), /no login in progress/);
});

test("test_start_login_stops_the_login_still_waiting_and_cancel_login_ends_it", async () => {
  const pidFile = path.join(tmpDir(), "pid");
  const js = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); console.log('https://claude.ai/x'); setInterval(() => {}, 1000)`;
  const cli = fakeCli({ js });
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"), { bin: cli.bin });
  assert.equal(await a.startLogin(), "https://claude.ai/x");
  const first = Number(readFileSync(pidFile, "utf-8"));
  writeFileSync(pidFile, "");
  await a.startLogin(); // a second login first stops the one waiting
  await until(() => !alive(first), "the first login's stop");
  await a.cancelLogin();
  await until(() => !alive(Number(readFileSync(pidFile, "utf-8"))), "the second login's stop");
  await assert.rejects(a.submitCode("x"), /no login in progress/);
});

test("test_start_login_names_what_the_cli_said_when_it_exits_without_a_url", async () => {
  const cli = fakeCli({ js: "console.log('no luck'); process.exit(1)" });
  const a = new ClaudeAuth(path.join(tmpDir(), "claude"), { bin: cli.bin });
  await assert.rejects(a.startLogin(), /claude auth login exited: no luck/);
});

test("test_a_logged_in_that_started_before_a_credential_change_does_not_keep_its_answer", async () => {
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
  const a = new ClaudeAuth(path.join(dir, "claude"), { bin: fakeCli({ js }).bin });
  const stale = a.loggedIn();
  await until(() => existsSync(started), "the first ask's start"); // still running when the key is dropped
  a.dropApiKey();
  writeFileSync(release, "1");
  assert.equal(await stale, true); // its own answer, from before the change
  assert.equal(await a.loggedIn(), false); // but not kept: the next ask runs the cli again
  assert.equal(readFileSync(log, "utf-8"), "xx");
});
