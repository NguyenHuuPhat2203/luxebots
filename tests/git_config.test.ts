import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { GitConfig } from "../src/core/git_config.ts";
import { Secrets } from "../src/core/secrets.ts";
import { FakeGitHost } from "../src/integrations/fake_git_host.ts";
import { InvalidValueError } from "../src/std/compat.ts";
import { temporaryFolder } from "./support/helpers.ts";

const TOKEN = "glpat-abc-super-secret";
const REMOTE = "git@git.corp.local:org/sub/repo.git";

interface ConfigFixture {
  readonly file: string;
  readonly secrets: Secrets;
  readonly config: GitConfig;
  readonly reopen: () => GitConfig;
}

function configIn(file: string = path.join(temporaryFolder(), "git.json")): ConfigFixture {
  const hosts = new FakeGitHost("gitlab", { user: "alice" }).hosts();
  const secrets = Secrets.inHome(path.dirname(file));
  return {
    file,
    secrets,
    config: new GitConfig(file, { hosts, secrets }),
    reopen: (): GitConfig =>
      new GitConfig(file, { hosts, secrets: Secrets.inHome(path.dirname(file)) }),
  };
}

test("test_a_git_config_file_that_is_missing_or_holds_odd_values_gives_hosting_on_a_30_second_poll_and_no_host", () => {
  const { config, file } = configIn();
  assert.equal(config.hostingOn(), true);
  assert.equal(config.pollIntervalS(), 30);
  const status = config.status();
  assert.deepEqual([status.on, status.pollIntervalS, status.remote], [true, 30, null]);
  assert.deepEqual(
    status.hosts.map((host) => [host.provider, host.connected]),
    [
      ["gitlab", false],
      ["github", false],
    ],
  );

  for (const poll of [9, 3601, 30.5, "60", null]) {
    writeFileSync(
      file,
      JSON.stringify({ on: "yes", pollIntervalS: poll, hosts: { gitlab: 3, github: { x: 1 } } }),
    );
    const odd = new GitConfig(file, { hosts: new FakeGitHost("gitlab").hosts() });
    assert.deepEqual([odd.hostingOn(), odd.pollIntervalS()], [true, 30], String(poll));
    assert.ok(
      odd.status().hosts.every((host) => !host.connected),
      String(poll),
    );
  }
  for (const [poll, want] of [
    [10, 10],
    [3600, 3600],
  ] as const) {
    writeFileSync(file, JSON.stringify({ pollIntervalS: poll }));
    assert.equal(new GitConfig(file).pollIntervalS(), want, String(poll));
  }
});

test("test_a_broken_git_config_file_is_a_value_error_naming_it", () => {
  const file = path.join(temporaryFolder(), "git.json");
  for (const text of ["{ broken json", "[]", "null", "3"]) {
    writeFileSync(file, text, "utf-8");
    assert.throws(
      () => new GitConfig(file),
      (error: unknown) => error instanceof InvalidValueError && error.message.includes("git.json"),
      text,
    );
  }
});

test("test_hosting_and_the_poll_interval_are_kept_in_the_file_and_an_interval_out_of_range_is_refused", async () => {
  const { config, reopen } = configIn();
  await config.setHostingOn(false);
  assert.equal(reopen().hostingOn(), false);
  await config.setHostingOn(true);
  assert.equal(reopen().hostingOn(), true);

  for (const bad of [5, 9, 3601, 9999, 0, -30, 30.5, Number.NaN]) {
    assert.throws(() => config.setPollIntervalS(bad), InvalidValueError, String(bad));
  }
  assert.equal(config.pollIntervalS(), 30);
  for (const good of [10, 60, 3600]) {
    await config.setPollIntervalS(good);
    assert.equal(config.pollIntervalS(), good);
    assert.equal(reopen().pollIntervalS(), good);
  }
});

test("test_a_connected_host_keeps_its_token_in_the_store_only_and_signs_pushes_and_disconnect_forgets_it", async () => {
  const { config, file, secrets, reopen } = configIn();
  const saved = await config.connect("gitlab", TOKEN, "https://git.corp.local/");
  assert.deepEqual(saved, { user: "alice", url: "https://git.corp.local" });
  assert.ok(!JSON.stringify(saved).includes(TOKEN));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

  assert.ok(!readFileSync(file, "utf-8").includes(TOKEN));
  assert.equal(secrets.get("gitlab.token"), TOKEN);
  assert.ok(secrets.list().find((r) => r.name === "gitlab.token")?.verifiedAt);

  const again = reopen();
  const status = again.status({ remoteUrl: REMOTE });
  assert.equal(status.hosts[0].connected, true);
  assert.equal(status.hosts[0].user, "alice");
  assert.ok(!JSON.stringify(status).includes(TOKEN));
  assert.deepEqual(status.remote, {
    provider: "gitlab",
    baseUrl: "https://git.corp.local",
    projectPath: "org/sub/repo",
  });
  const resolved = again.resolve(REMOTE);
  assert.ok(resolved !== null);
  assert.deepEqual(
    [resolved.ref.provider, resolved.ref.projectPath, resolved.ref.baseUrl],
    ["gitlab", "org/sub/repo", "https://git.corp.local"],
  );
  assert.deepEqual(
    [resolved.auth.token, resolved.auth.provider, resolved.auth.baseUrl],
    [TOKEN, "gitlab", "https://git.corp.local"],
  );
  assert.equal(resolved.scrub(`push to ${TOKEN} failed`), "push to [redacted] failed");
  assert.equal(resolved.scrub(`${TOKEN}${TOKEN}`), "[redacted][redacted]");
  assert.equal(resolved.scrub(""), "");
  assert.equal(again.resolve(REMOTE)?.auth.token, TOKEN);
  assert.equal(again.resolve("https://gitlab.com/other/repo.git"), null);

  secrets.set("gitlab.token", "glpat-rotated");
  assert.equal(config.resolve(REMOTE)?.auth.token, "glpat-rotated");
  secrets.drop("gitlab.token");
  assert.equal(config.resolve(REMOTE), null);
  const host = config.status({ remoteUrl: REMOTE }).hosts[0];
  assert.deepEqual([host.connected, host.url], [false, "https://git.corp.local"]);
  assert.match(host.error, /connect again/);
  secrets.markUnreadable("gitlab.token");
  assert.equal(config.resolve(REMOTE), null);
  assert.match(config.status({ remoteUrl: REMOTE }).hosts[0].error, /cannot be read/);

  secrets.set("gitlab.token", TOKEN);
  const last = reopen();
  assert.equal(await last.disconnect("gitlab"), true);
  assert.equal(await last.disconnect("gitlab"), false);
  assert.equal(last.status().hosts[0].connected, false);
  assert.equal(last.resolve(REMOTE), null);
  await last.connect("gitlab", TOKEN, "https://git.corp.local");
  assert.ok(last.resolve(REMOTE) !== null);
  assert.equal(await last.disconnect("gitlab"), true);
  assert.equal(last.resolve(REMOTE), null);
});

test("test_connect_refuses_a_url_with_credentials_a_token_with_whitespace_and_plain_http_and_an_old_http_host_ships_nothing", async () => {
  const { file, config, reopen } = configIn();
  for (const [token, url, want] of [
    ["glpat-tok", "https://oauth2:secret@gitlab.com", /embedded credentials/i],
    ["glpat-tok extra", "https://gitlab.com", /without whitespace/i],
    ["glpat-tok\nmore", "https://gitlab.com", /without whitespace/i],
    ["", "https://gitlab.com", /non-empty string/i],
    [TOKEN, "http://git.corp.local", /must start with https/],
    [TOKEN, "ftp://git.corp.local", /must start with https/],
  ] as const) {
    await assert.rejects(
      () => config.connect("gitlab", token, url),
      (error: unknown) => error instanceof InvalidValueError && want.test(error.message),
      `${JSON.stringify(token)} ${url}`,
    );
  }
  assert.equal(config.status().hosts[0].connected, false);

  const old = { url: "http://git.corp.local", user: "alice", error: "" };
  writeFileSync(file, JSON.stringify({ on: true, pollIntervalS: 30, hosts: { gitlab: old } }));
  Secrets.inHome(path.dirname(file)).set("gitlab.token", TOKEN);
  const kept = reopen();
  assert.equal(kept.resolve("http://git.corp.local/org/sub/repo.git"), null);
  assert.match(kept.status().hosts[0].error, /^http is not allowed/);
});

test("test_a_remote_resolves_only_on_the_connected_hosts_own_port", async () => {
  const { config } = configIn();
  await config.connect("gitlab", "glpat-tok", "https://git.corp.local:8443");
  assert.ok(config.resolve("https://git.corp.local:8443/team/app.git") !== null);
  assert.equal(config.resolve("https://git.corp.local:9999/team/app.git"), null);
  assert.equal(config.resolve("https://git.corp.local/team/app.git"), null);
});
