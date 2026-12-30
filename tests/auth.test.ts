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
import { FakeAuth, temporaryFolder, WEB_OWNER_CALL } from "./support/helpers.ts";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(ready: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!ready()) {
    assert.ok(Date.now() < end, `${what} did not happen within ${timeoutMs} ms`);
    await delay(25);
  }
}

async function runStopsACliThatOutlivesItsTimeLimit(): Promise<void> {
  const pidFile = path.join(temporaryFolder(), "pid");
  const script = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
  const cli = fakeCli({ js: script });
  const claudeAuth = cli.auth(path.join(temporaryFolder(), "claude"), { cliTimeoutMs: 1500 });
  await assert.rejects(claudeAuth.status(), (e) => (e as Error).name === "TimeoutError");
  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, "utf-8"));
    if (pid > 0) assert.ok(!alive(pid), "the cli is still running");
  }
}

async function loggedInRunsTheCliOnceForCallsCloseTogether(): Promise<void> {
  const cli = fakeCli();
  const claudeAuth = cli.auth(path.join(temporaryFolder(), "claude"));
  assert.equal(await claudeAuth.loggedIn(), true);
  assert.equal(await claudeAuth.loggedIn(), true);
  assert.equal(cli.calls().length, 1);
}

async function everyCredentialChangeMakesLoggedInAskAgain(): Promise<void> {
  const cli = fakeCli();
  const claudeAuth = cli.auth(path.join(temporaryFolder(), "claude"));
  let asked = 0;
  const askedAgain = async (what: string): Promise<void> => {
    const before = cli.calls().length;
    await claudeAuth.loggedIn();
    assert.equal(cli.calls().length, before + 1, what);
    asked++;
  };
  await claudeAuth.loggedIn();
  assert.equal(cli.calls().length, 1);

  await claudeAuth.logout();
  await askedAgain("logout");
  claudeAuth.dropApiKey();
  await askedAgain("dropApiKey");
  await claudeAuth.setApiKey("sk-ant-good");
  await askedAgain("setApiKey");
  await claudeAuth.signIn();
  await askedAgain("signIn");
  assert.equal(asked, 4);
}

async function aLoggedInThatStartedBeforeACredentialChangeDoesNotKeepItsAnswer(): Promise<void> {
  const dir = temporaryFolder();
  const started = path.join(dir, "started");
  const release = path.join(dir, "release");
  const log = path.join(dir, "log");
  const script = `const fs = require('fs');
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
  const claudeAuth = fakeCli({ js: script }).auth(path.join(dir, "claude"));
  const stale = claudeAuth.loggedIn();
  await until(() => existsSync(started), "the first ask's start");
  claudeAuth.dropApiKey();
  writeFileSync(release, "1");
  assert.equal(await stale, true, "its own answer, from before the change");
  assert.equal(await claudeAuth.loggedIn(), false, "but not kept: the next ask runs the cli again");
  assert.equal(readFileSync(log, "utf-8"), "xx");
}

test("test_logged_in_asks_the_cli_once_for_calls_close_together_and_again_after_any_credential_change", async () => {
  await runStopsACliThatOutlivesItsTimeLimit();

  await loggedInRunsTheCliOnceForCallsCloseTogether();

  await everyCredentialChangeMakesLoggedInAskAgain();

  await aLoggedInThatStartedBeforeACredentialChangeDoesNotKeepItsAnswer();
});

async function setApiKeyThrowsWhenTheSubscriptionLogoutFailsAndWritesNoKey(): Promise<void> {
  const cli = fakeCli({ out: "boom\n", exit: 1 });
  const dir = temporaryFolder();
  const claudeAuth = cli.auth(path.join(dir, "claude"));
  await assert.rejects(claudeAuth.setApiKey("sk-ant-good"), /logout exited with code 1: boom/);
  assert.equal(Secrets.inHome(dir).get("anthropic.api_key"), null);
  assert.equal(claudeAuth.runEnv()[KEY_ENV], "");
}

async function theCliExitCodeAndOutputReachTheErrorOfAFailedLogout(): Promise<void> {
  const cli = fakeCli({ js: "console.log('nope'); console.error('sorry'); process.exit(3)" });
  const dir = temporaryFolder();
  const claudeAuth = cli.auth(path.join(dir, "claude"));
  await assert.rejects(claudeAuth.setApiKey("sk-ant-good"), /exited with code 3: nope/);
  assert.equal(Secrets.inHome(dir).get("anthropic.api_key"), null);
}

async function apiKeyReplacesTheSubscriptionAndMasksHostCredentials(): Promise<void> {
  const tmp = temporaryFolder();
  const cli = fakeCli();
  let status = 401;
  const claudeAuth = cli.auth(path.join(tmp, "claude"), {
    fetchFn: (async () => new Response("{}", { status })) as typeof fetch,
  });
  const shared = { get: (): NodeJS.ProcessEnv => claudeAuth.runEnv() };
  assert.ok(
    shared.get()[KEY_ENV] === "" && shared.get().CLAUDE_CODE_OAUTH_TOKEN === "",
    "host's blanked",
  );

  await assert.rejects(claudeAuth.setApiKey("hello"), /not an Anthropic API key/);

  await assert.rejects(claudeAuth.setApiKey("sk-ant-bad"), /HTTP 401/);
  assert.ok(
    shared.get()[KEY_ENV] === "" &&
      Secrets.inHome(tmp).get("anthropic.api_key") === null &&
      cli.calls().length === 0,
    "sub kept",
  );

  status = 200;
  await claudeAuth.setApiKey("  sk-ant-good \n");
  assert.deepEqual(cli.calls(), [["auth", "logout"]]);
  assert.equal(shared.get()[KEY_ENV], "sk-ant-good");
  assert.equal(
    new ClaudeAuth(path.join(tmp, "claude"), { secrets: Secrets.inHome(tmp) }).runEnv()[KEY_ENV],
    "sk-ant-good",
    "survives restart",
  );
  if (process.platform !== "win32") {
    assert.equal(statSync(path.join(tmp, "secrets.json")).mode & 0o777, 0o600);
  }

  assert.equal(await claudeAuth.logout(), "API key removed");
  assert.equal(shared.get()[KEY_ENV], "");
  assert.equal(Secrets.inHome(tmp).get("anthropic.api_key"), null);
}

async function theApiKeyEnvFollowsTheStoreWhoeverChangesIt(): Promise<void> {
  const tmp = temporaryFolder();
  const cli = fakeCli();
  const secrets = Secrets.inHome(tmp);
  const claudeAuth = cli.auth(path.join(tmp, "claude"), { secrets });
  assert.equal(claudeAuth.runEnv()[KEY_ENV], "");

  secrets.set("anthropic.api_key", "sk-ant-set");
  assert.equal(claudeAuth.runEnv()[KEY_ENV], "sk-ant-set");
  assert.ok(claudeAuth.usingApiKey());
  await until(
    () => cli.calls().some((commands) => commands.join(" ") === "auth logout"),
    "the subscription's logout",
  );

  Secrets.inHome(tmp).set("anthropic.api_key", "sk-ant-other");
  secrets.refresh();
  assert.equal(claudeAuth.runEnv()[KEY_ENV], "sk-ant-other");

  Secrets.inHome(tmp).drop("anthropic.api_key");
  secrets.refresh();
  assert.ok(claudeAuth.runEnv()[KEY_ENV] === "" && !claudeAuth.usingApiKey());
}

async function settingTheKeySignsTheSubscriptionOutOnce(): Promise<void> {
  const tmp = temporaryFolder();
  const cli = fakeCli();
  const claudeAuth = cli.auth(path.join(tmp, "claude"), { secrets: Secrets.inHome(tmp) });
  await claudeAuth.setApiKey("sk-ant-good");
  await delay(200);
  assert.deepEqual(cli.calls(), [["auth", "logout"]]);
}

test("test_an_api_key_replaces_the_subscription_follows_the_store_and_a_failed_logout_writes_no_key", async () => {
  await setApiKeyThrowsWhenTheSubscriptionLogoutFailsAndWritesNoKey();

  await theCliExitCodeAndOutputReachTheErrorOfAFailedLogout();

  await apiKeyReplacesTheSubscriptionAndMasksHostCredentials();

  await theApiKeyEnvFollowsTheStoreWhoeverChangesIt();

  await settingTheKeySignsTheSubscriptionOutOnce();
});

async function itIsAskedForInLuxebotsOwnConfigFolderAndASecondOneClosesTheFirstOnesWindow(): Promise<void> {
  const dir = path.join(temporaryFolder(), "claude");
  const opened: { args: string[]; dir?: string; child: ChildProcess }[] = [];
  const cli = fakeCli();
  const claudeAuth = cli.auth(dir, {
    openWindow: async (
      _prog: string,
      args: string[],
      { env }: { env: NodeJS.ProcessEnv },
    ): Promise<ChildProcess> => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      opened.push({ args, dir: env.CLAUDE_CONFIG_DIR, child });
      return child;
    },
  });
  const first = claudeAuth.signIn();
  await until(() => opened.length === 1, "the first window");
  const second = claudeAuth.signIn();
  await until(() => opened.length === 2, "the second window");
  assert.equal((await first).loggedIn, true, "its window was closed");
  assert.ok(!alive(opened[0].child.pid as number));
  assert.ok(alive(opened[1].child.pid as number));
  opened[1].child.kill();
  assert.equal((await second).loggedIn, true);
  assert.deepEqual(
    opened.map((o) => [o.args, o.dir]),
    Array(2).fill([["auth", "login", "--claudeai"], dir]),
  );
}

async function theCommandSaysWhereToSignInAndHowItEndedACompanyServersAdminGetsTheLineToType(): Promise<void> {
  const said: string[] = [];
  let signsIn = true;
  class WindowAuth extends FakeAuth {
    override async signIn(): Promise<{ loggedIn: boolean; email: string }> {
      this.ok = signsIn;
      return { loggedIn: signsIn, email: "me@x" };
    }
  }
  const auth = new WindowAuth();
  const say = async (_chat: string, text: string): Promise<void> => void said.push(text);
  const own = new Commands([authCommands(auth, Secrets.inHome(temporaryFolder()))], say);
  const company = new Commands([authCommands(auth, null)], say);
  const type = async (commands: Commands): Promise<string[]> => {
    auth.ok = false;
    said.length = 0;
    await commands.run("/login anthropic subscription", WEB_OWNER_CALL);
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

async function loginCommandTakesTheMethodAndNeverEchoesTheKey(): Promise<void> {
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
  const commands = new Commands([authCommands(new KeyAuth())], say);

  await commands.run("/login", WEB_OWNER_CALL);
  assert.ok((said.at(-1) as string).startsWith("usage:"));
  await commands.run("/login anthropic api-key sk-ant-secret", WEB_OWNER_CALL);

  assert.deepEqual(keys, ["sk-ant-secret"]);
  assert.ok(said.every((s) => !s.includes("sk-ant-secret")));
}

test("test_a_sign_in_happens_in_claude_codes_own_window_and_ends_when_that_closes", async () => {
  await itIsAskedForInLuxebotsOwnConfigFolderAndASecondOneClosesTheFirstOnesWindow();

  await theCommandSaysWhereToSignInAndHowItEndedACompanyServersAdminGetsTheLineToType();

  await loginCommandTakesTheMethodAndNeverEchoesTheKey();
});

test("test_status_says_what_the_cli_printed_when_it_is_no_json_and_a_silent_logout_says_logged_out", async () => {
  const dir = path.join(temporaryFolder(), "claude");
  const noisy = fakeCli({ out: `  not json ${"x".repeat(300)}  ` }).auth(dir);
  const status = await noisy.status();
  assert.equal(status.loggedIn, false);
  assert.equal(status.error?.length, 200);
  assert.ok(status.error?.startsWith("not json xxx"));
  assert.equal(await noisy.loggedIn(), false);
  assert.equal(await fakeCli({ out: '{"loggedIn": true}' }).auth(dir).loggedIn(), true);
  assert.equal(await fakeCli({ out: "" }).auth(dir).logout(), "logged out");
  assert.equal(await fakeCli({ out: " Signed out. " }).auth(dir).logout(), "Signed out.");
});
