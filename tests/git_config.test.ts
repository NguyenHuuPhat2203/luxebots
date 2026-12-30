import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { GitConfig } from "../src/core/git_config.ts";
import { Secrets } from "../src/core/secrets.ts";
import { FakeGitHost } from "../src/integrations/git_host.ts";
import { InvalidValueError } from "../src/std/compat.ts";
import { tmpDir } from "./support/helpers.ts";

const TOKEN = "glpat-abc-super-secret";
const REMOTE = "git@git.corp.local:org/sub/repo.git";

/** A config over a file in a fresh folder, whose hosts all answer as `alice`. */
function configIn(file = path.join(tmpDir(), "git.json")) {
  const hosts = new FakeGitHost("gitlab", { user: "alice" }).hosts();
  const secrets = Secrets.in(path.dirname(file));
  return {
    file,
    secrets,
    cfg: new GitConfig(file, { hosts, secrets }),
    // a restart: the files are read again by new objects
    reopen: () => new GitConfig(file, { hosts, secrets: Secrets.in(path.dirname(file)) }),
  };
}

test("test_a_git_config_file_that_is_missing_or_holds_odd_values_gives_hosting_on_a_30_second_poll_and_no_host", () => {
  const { cfg, file } = configIn();
  assert.equal(cfg.hostingOn(), true);
  assert.equal(cfg.pollIntervalS(), 30);
  const st = cfg.status();
  assert.deepEqual([st.on, st.pollIntervalS, st.remote], [true, 30, null]);
  assert.deepEqual(
    st.hosts.map((h) => [h.provider, h.connected]),
    [
      ["gitlab", false],
      ["github", false],
    ],
  );

  // values of the wrong type or out of range fall back to the defaults, a bad host entry is skipped
  for (const poll of [9, 3601, 30.5, "60", null]) {
    writeFileSync(
      file,
      JSON.stringify({ on: "yes", pollIntervalS: poll, hosts: { gitlab: 3, github: { x: 1 } } }),
    );
    const odd = new GitConfig(file, { hosts: new FakeGitHost("gitlab").hosts() });
    assert.deepEqual([odd.hostingOn(), odd.pollIntervalS()], [true, 30], String(poll));
    assert.ok(
      odd.status().hosts.every((h) => !h.connected),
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
  const file = path.join(tmpDir(), "git.json");
  for (const text of ["{ broken json", "[]", "null", "3"]) {
    writeFileSync(file, text, "utf-8");
    assert.throws(
      () => new GitConfig(file),
      (e: unknown) => e instanceof InvalidValueError && e.message.includes("git.json"),
      text,
    );
  }
});

test("test_hosting_and_the_poll_interval_are_kept_in_the_file_and_an_interval_out_of_range_is_refused", async () => {
  const { cfg, reopen } = configIn();
  await cfg.setHostingOn(false);
  assert.equal(reopen().hostingOn(), false);
  await cfg.setHostingOn(true);
  assert.equal(reopen().hostingOn(), true);

  for (const bad of [5, 9, 3601, 9999, 0, -30, 30.5, Number.NaN]) {
    assert.throws(() => cfg.setPollIntervalS(bad), InvalidValueError, String(bad));
  }
  assert.equal(cfg.pollIntervalS(), 30);
  for (const good of [10, 60, 3600]) {
    await cfg.setPollIntervalS(good);
    assert.equal(cfg.pollIntervalS(), good);
    assert.equal(reopen().pollIntervalS(), good);
  }
});

test("test_a_connected_host_keeps_its_token_in_the_store_only_and_signs_pushes_and_disconnect_forgets_it", async () => {
  const { cfg, file, secrets, reopen } = configIn();
  const saved = await cfg.connect("gitlab", TOKEN, "https://git.corp.local/");
  assert.deepEqual(saved, { user: "alice", url: "https://git.corp.local" }); // whose, and where without the slash
  assert.ok(!JSON.stringify(saved).includes(TOKEN));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

  // the file holds no token; the store does, and the host took it
  assert.ok(!readFileSync(file, "utf-8").includes(TOKEN));
  assert.equal(secrets.get("gitlab.token"), TOKEN);
  assert.ok(secrets.list().find((r) => r.name === "gitlab.token")?.verifiedAt);

  // a restart: still connected as its user, still signs a push with its token
  const again = reopen();
  const st = again.status(REMOTE);
  assert.equal(st.hosts[0].connected, true);
  assert.equal(st.hosts[0].user, "alice");
  assert.ok(!JSON.stringify(st).includes(TOKEN));
  assert.deepEqual(st.remote, {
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
  // resolving uses up nothing: the same remote resolves again
  assert.equal(again.resolve(REMOTE)?.auth.token, TOKEN);
  // another host's remote is not given the self-hosted token
  assert.equal(again.resolve("https://gitlab.com/other/repo.git"), null);

  // a token changed in the store is used without a restart; dropped, the host is no longer connected
  secrets.set("gitlab.token", "glpat-rotated");
  assert.equal(cfg.resolve(REMOTE)?.auth.token, "glpat-rotated");
  secrets.drop("gitlab.token"); // `luxebots secret drop`
  assert.equal(cfg.resolve(REMOTE), null);
  const host = cfg.status(REMOTE).hosts[0];
  assert.deepEqual([host.connected, host.url], [false, "https://git.corp.local"]);
  assert.match(host.error, /connect again/);
  // one that could not be moved from an older file says so
  secrets.markUnreadable("gitlab.token");
  assert.equal(cfg.resolve(REMOTE), null);
  assert.match(cfg.status(REMOTE).hosts[0].error, /cannot be read/);

  // disconnect says whether there was a host to forget, and forgets it
  secrets.set("gitlab.token", TOKEN);
  const last = reopen();
  assert.equal(await last.disconnect("gitlab"), true);
  assert.equal(await last.disconnect("gitlab"), false);
  assert.equal(last.status().hosts[0].connected, false);
  assert.equal(last.resolve(REMOTE), null);
  // connected again, it is forgotten again
  await last.connect("gitlab", TOKEN, "https://git.corp.local");
  assert.ok(last.resolve(REMOTE) !== null);
  assert.equal(await last.disconnect("gitlab"), true);
  assert.equal(last.resolve(REMOTE), null);
});

test("test_connect_refuses_a_url_with_credentials_a_token_with_whitespace_and_plain_http_and_an_old_http_host_ships_nothing", async () => {
  const { file, cfg, reopen } = configIn();
  for (const [token, url, want] of [
    ["glpat-tok", "https://oauth2:secret@gitlab.com", /embedded credentials/i],
    ["glpat-tok extra", "https://gitlab.com", /without whitespace/i],
    ["glpat-tok\nmore", "https://gitlab.com", /without whitespace/i],
    ["", "https://gitlab.com", /non-empty string/i],
    [TOKEN, "http://git.corp.local", /must start with https/],
    [TOKEN, "ftp://git.corp.local", /must start with https/],
  ] as const) {
    await assert.rejects(
      () => cfg.connect("gitlab", token, url),
      (e: unknown) => e instanceof InvalidValueError && want.test(e.message),
      `${JSON.stringify(token)} ${url}`,
    );
  }
  assert.equal(cfg.status().hosts[0].connected, false); // nothing was kept

  // a plain-http host left by an older file is no longer given its token
  const old = { url: "http://git.corp.local", user: "alice", error: "" };
  writeFileSync(file, JSON.stringify({ on: true, pollIntervalS: 30, hosts: { gitlab: old } }));
  Secrets.in(path.dirname(file)).set("gitlab.token", TOKEN);
  const kept = reopen();
  assert.equal(kept.resolve("http://git.corp.local/org/sub/repo.git"), null);
  assert.match(kept.status().hosts[0].error, /^http is not allowed/);
});

test("test_a_remote_resolves_only_on_the_connected_hosts_own_port", async () => {
  const { cfg } = configIn();
  await cfg.connect("gitlab", "glpat-tok", "https://git.corp.local:8443");
  assert.ok(cfg.resolve("https://git.corp.local:8443/team/app.git") !== null);
  assert.equal(cfg.resolve("https://git.corp.local:9999/team/app.git"), null);
  assert.equal(cfg.resolve("https://git.corp.local/team/app.git"), null);
});
