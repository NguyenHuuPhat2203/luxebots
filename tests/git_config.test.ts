import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { GitConfig } from "../src/core/git_config.ts";
import { FakeGitHost } from "../src/integrations/git_host.ts";
import { ValueError } from "../src/std/compat.ts";

test("test_git_config_defaults_on_missing_file", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-gitcfg-"));
  try {
    const cfg = new GitConfig(path.join(dir, "git.json"));
    assert.equal(cfg.on(), true);
    assert.equal(cfg.pollIntervalS(), 30);
    const st = cfg.status();
    assert.equal(st.on, true);
    assert.equal(st.poll_interval_s, 30);
    assert.equal(st.remote, null);
    assert.deepEqual(
      st.hosts.map((h) => [h.provider, h.connected]),
      [
        ["gitlab", false],
        ["github", false],
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test_git_config_connect_persists_reloads_resolves_and_never_leaks_token", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-gitcfg-"));
  try {
    const file = path.join(dir, "git.json");
    const token = "glpat-abc-super-secret";
    const factory = (ref: {
      provider: "gitlab" | "github";
      baseUrl: string;
      projectPath: string;
    }) =>
      new FakeGitHost(ref.provider, {
        baseUrl: ref.baseUrl,
        projectPath: ref.projectPath,
        user: "alice",
      });
    const cfg = new GitConfig(file, { hostFactory: factory });
    const connected = await cfg.connect("gitlab", token, "https://git.corp.local/");
    assert.deepEqual(connected, { user: "alice", url: "https://git.corp.local" });

    if (process.platform !== "win32") {
      assert.equal(statSync(file).mode & 0o777, 0o600);
    }

    // Reload cleanly in a fresh instance
    const reloaded = new GitConfig(file, { hostFactory: factory });
    const st = reloaded.status("git@git.corp.local:org/sub/repo.git");
    assert.ok(!JSON.stringify(st).includes(token));
    assert.deepEqual(st.remote, {
      provider: "gitlab",
      base_url: "https://git.corp.local",
      project_path: "org/sub/repo",
    });
    assert.equal(st.hosts[0].connected, true);
    assert.equal(st.hosts[0].user, "alice");

    const resolved = reloaded.resolve("git@git.corp.local:org/sub/repo.git");
    assert.ok(resolved !== null);
    assert.equal(resolved.ref.provider, "gitlab");
    assert.equal(resolved.ref.projectPath, "org/sub/repo");
    assert.equal(resolved.token, token);

    // Different host does not accidentally receive self-hosted token
    assert.equal(reloaded.resolve("https://gitlab.com/other/repo.git"), null);

    // Interval validation & disconnect
    assert.throws(() => reloaded.setPollIntervalS(5), ValueError);
    assert.throws(() => reloaded.setPollIntervalS(9999), ValueError);
    reloaded.setPollIntervalS(60);
    assert.equal(reloaded.pollIntervalS(), 60);

    assert.equal(reloaded.disconnect("gitlab"), true);
    assert.equal(reloaded.disconnect("gitlab"), false);
    assert.equal(reloaded.get("gitlab"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test_git_config_broken_json_throws_value_error_naming_file", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-gitcfg-"));
  try {
    const file = path.join(dir, "git.json");
    writeFileSync(file, "{ broken json", "utf-8");
    assert.throws(
      () => new GitConfig(file),
      (e: unknown) => e instanceof ValueError && e.message.includes("git.json"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test_git_config_rejects_embedded_url_credentials_whitespace_tokens_and_port_mismatch", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-gitcfg-"));
  try {
    const cfg = new GitConfig(path.join(dir, "git.json"), {
      hostFactory: (ref) =>
        new FakeGitHost(ref.provider, {
          baseUrl: ref.baseUrl,
          projectPath: ref.projectPath,
          user: "alice",
        }),
    });
    await assert.rejects(
      () => cfg.connect("gitlab", "glpat-tok", "https://oauth2:secret@gitlab.com"),
      (e: unknown) => e instanceof ValueError && /embedded credentials/i.test(e.message),
    );
    await assert.rejects(
      () => cfg.connect("gitlab", "glpat-tok extra", "https://gitlab.com"),
      (e: unknown) => e instanceof ValueError && /without whitespace/i.test(e.message),
    );
    await cfg.connect("gitlab", "glpat-tok", "https://git.corp.local:8443");
    assert.equal(cfg.resolve("https://git.corp.local:9999/team/app.git"), null);
    assert.ok(cfg.resolve("https://git.corp.local:8443/team/app.git") !== null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
