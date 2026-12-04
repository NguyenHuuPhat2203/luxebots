import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { GitConfig } from "../src/core/git_config.ts";
import { FakeGitHost } from "../src/integrations/git_host.ts";
import { ValueError } from "../src/std/compat.ts";
import { tmpDir } from "./support/helpers.ts";
import { SEALER } from "./support/sealer.ts";

const TOKEN = "glpat-abc-super-secret";
const REMOTE = "git@git.corp.local:org/sub/repo.git";

/** A config over a file in a fresh folder, whose hosts all answer as `alice`. */
function configIn(file = path.join(tmpDir(), "git.json")) {
  const hosts = new FakeGitHost("gitlab", { user: "alice" }).hosts();
  return {
    file,
    cfg: new GitConfig(file, { hosts, sealer: SEALER }),
    reopen: () => new GitConfig(file, { hosts, sealer: SEALER }),
  };
}

/** The same, with a self-hosted GitLab already connected. */
async function connected() {
  const env = configIn();
  const saved = await env.cfg.connect("gitlab", TOKEN, "https://git.corp.local/");
  return { ...env, saved };
}

test("test_a_missing_git_config_file_means_hosting_is_on", () => {
  const { cfg } = configIn();
  assert.equal(cfg.hostingOn(), true);
  assert.equal(cfg.status().on, true);
});

test("test_a_missing_git_config_file_means_a_poll_every_30_seconds", () => {
  const { cfg } = configIn();
  assert.equal(cfg.pollIntervalS(), 30);
  assert.equal(cfg.status().poll_interval_s, 30);
});

test("test_a_missing_git_config_file_means_no_host_connected_and_no_remote", () => {
  const st = configIn().cfg.status();
  assert.equal(st.remote, null);
  assert.deepEqual(
    st.hosts.map((h) => [h.provider, h.connected]),
    [
      ["gitlab", false],
      ["github", false],
    ],
  );
});

test("test_hosting_off_is_kept_in_the_file", async () => {
  const { cfg, reopen } = configIn();
  await cfg.setHostingOn(false);
  assert.equal(reopen().hostingOn(), false);
});

test("test_connect_says_whose_the_token_is_and_where_without_the_trailing_slash", async () => {
  const { saved } = await connected();
  assert.deepEqual(saved, { user: "alice", url: "https://git.corp.local" });
});

test("test_connect_does_not_say_the_token_back", async () => {
  const { saved } = await connected();
  assert.ok(!JSON.stringify(saved).includes(TOKEN));
});

test("test_the_git_config_file_is_readable_by_its_owner_only", {
  skip: process.platform === "win32",
}, async () => {
  const { file } = await connected();
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("test_the_git_config_file_holds_no_token_after_connect", async () => {
  const { file, reopen } = await connected();
  const onDisk = readFileSync(file, "utf-8");
  assert.ok(!onDisk.includes(TOKEN));
  assert.ok(!onDisk.includes(Buffer.from(TOKEN).toString("base64")));
  assert.equal((await reopen().resolve(REMOTE))?.auth.token, TOKEN);
});

test("test_a_token_kept_in_the_clear_by_an_older_file_still_resolves_and_is_sealed_at_the_next_save", async () => {
  const { file, reopen } = configIn();
  const old = { url: "https://git.corp.local", token: TOKEN, user: "alice", error: "" };
  writeFileSync(file, JSON.stringify({ on: true, poll_interval_s: 30, hosts: { gitlab: old } }));
  const cfg = reopen();
  assert.equal((await cfg.resolve(REMOTE))?.auth.token, TOKEN);
  assert.ok(readFileSync(file, "utf-8").includes(TOKEN)); // nothing saved yet
  await cfg.setPollIntervalS(60);
  assert.ok(!readFileSync(file, "utf-8").includes(TOKEN));
  assert.equal((await reopen().resolve(REMOTE))?.auth.token, TOKEN);
});

test("test_a_token_that_cannot_be_unsealed_resolves_nothing_and_the_host_says_so", async () => {
  const { file } = await connected();
  const unseal = async (): Promise<Buffer> => {
    throw new Error("not this user's");
  };
  const broken = new GitConfig(file, {
    hosts: new FakeGitHost("gitlab").hosts(),
    sealer: { seal: SEALER.seal, unseal },
  });
  assert.equal(await broken.resolve(REMOTE), null);
  assert.match(broken.status(REMOTE).hosts[0].error, /cannot be read/);
});

test("test_a_host_connected_before_a_restart_is_still_connected_as_its_user", async () => {
  const { reopen } = await connected();
  const st = reopen().status(REMOTE);
  assert.equal(st.hosts[0].connected, true);
  assert.equal(st.hosts[0].user, "alice");
});

test("test_a_host_connected_before_a_restart_still_signs_a_push_with_its_token", async () => {
  const { reopen } = await connected();
  const resolved = await reopen().resolve(REMOTE);
  assert.equal(resolved?.auth.token, TOKEN);
  assert.equal(resolved?.auth.provider, "gitlab");
  assert.equal(resolved?.auth.baseUrl, "https://git.corp.local");
});

test("test_status_never_shows_a_token", async () => {
  const { reopen } = await connected();
  assert.ok(!JSON.stringify(reopen().status(REMOTE)).includes(TOKEN));
});

test("test_status_names_the_project_of_a_remote_on_a_connected_host", async () => {
  const { reopen } = await connected();
  assert.deepEqual(reopen().status(REMOTE).remote, {
    provider: "gitlab",
    base_url: "https://git.corp.local",
    project_path: "org/sub/repo",
  });
});

test("test_resolve_gives_the_project_of_a_remote_on_a_connected_host", async () => {
  const { reopen } = await connected();
  const resolved = await reopen().resolve(REMOTE);
  assert.ok(resolved !== null);
  assert.equal(resolved.ref.provider, "gitlab");
  assert.equal(resolved.ref.projectPath, "org/sub/repo");
});

test("test_resolve_gives_a_text_scrubber_for_the_hosts_token", async () => {
  const { cfg } = await connected();
  const resolved = await cfg.resolve(REMOTE);
  assert.ok(resolved !== null);
  assert.equal(resolved.scrub(`push to ${TOKEN} failed`), "push to [redacted] failed");
});

test("test_a_remote_on_another_host_is_not_given_the_self_hosted_token", async () => {
  const { reopen } = await connected();
  assert.equal(await reopen().resolve("https://gitlab.com/other/repo.git"), null);
});

test("test_a_poll_interval_out_of_range_is_refused", async () => {
  const { cfg } = await connected();
  await assert.rejects(() => cfg.setPollIntervalS(5), ValueError);
  await assert.rejects(() => cfg.setPollIntervalS(9999), ValueError);
  assert.equal(cfg.pollIntervalS(), 30);
});

test("test_a_valid_poll_interval_is_kept_in_the_file", async () => {
  const { cfg, reopen } = await connected();
  await cfg.setPollIntervalS(60);
  assert.equal(cfg.pollIntervalS(), 60);
  assert.equal(reopen().pollIntervalS(), 60);
});

test("test_disconnect_says_whether_there_was_a_host_to_forget", async () => {
  const { reopen } = await connected();
  const cfg = reopen();
  assert.equal(await cfg.disconnect("gitlab"), true);
  assert.equal(await cfg.disconnect("gitlab"), false);
});

test("test_a_disconnected_host_is_no_longer_connected_and_resolves_nothing", async () => {
  const { reopen } = await connected();
  const cfg = reopen();
  await cfg.disconnect("gitlab");
  assert.equal(cfg.status().hosts[0].connected, false);
  assert.equal(await cfg.resolve(REMOTE), null);
});

test("test_a_broken_git_config_file_is_a_value_error_naming_it", () => {
  const file = path.join(tmpDir(), "git.json");
  writeFileSync(file, "{ broken json", "utf-8");
  assert.throws(
    () => new GitConfig(file),
    (e: unknown) => e instanceof ValueError && e.message.includes("git.json"),
  );
});

test("test_connect_refuses_a_url_with_embedded_credentials", async () => {
  await assert.rejects(
    () => configIn().cfg.connect("gitlab", "glpat-tok", "https://oauth2:secret@gitlab.com"),
    (e: unknown) => e instanceof ValueError && /embedded credentials/i.test(e.message),
  );
});

test("test_a_host_over_plain_http_is_refused_and_one_kept_from_before_ships_nothing", async () => {
  const { file, cfg, reopen } = configIn();
  await assert.rejects(
    () => cfg.connect("gitlab", TOKEN, "http://git.corp.local"),
    (e: unknown) => e instanceof ValueError && /must start with https/.test(e.message),
  );
  const old = { url: "http://git.corp.local", token: TOKEN, user: "alice", error: "" };
  writeFileSync(file, JSON.stringify({ on: true, poll_interval_s: 30, hosts: { gitlab: old } }));
  const kept = reopen();
  assert.equal(await kept.resolve("http://git.corp.local/org/sub/repo.git"), null);
  assert.match(kept.status().hosts[0].error, /^http is not allowed/);
});

test("test_connect_refuses_a_token_with_whitespace", async () => {
  await assert.rejects(
    () => configIn().cfg.connect("gitlab", "glpat-tok extra", "https://gitlab.com"),
    (e: unknown) => e instanceof ValueError && /without whitespace/i.test(e.message),
  );
});

test("test_a_remote_on_the_connected_port_resolves", async () => {
  const { cfg } = configIn();
  await cfg.connect("gitlab", "glpat-tok", "https://git.corp.local:8443");
  assert.ok((await cfg.resolve("https://git.corp.local:8443/team/app.git")) !== null);
});

test("test_a_remote_on_another_port_of_the_connected_host_does_not_resolve", async () => {
  const { cfg } = configIn();
  await cfg.connect("gitlab", "glpat-tok", "https://git.corp.local:8443");
  assert.equal(await cfg.resolve("https://git.corp.local:9999/team/app.git"), null);
});
