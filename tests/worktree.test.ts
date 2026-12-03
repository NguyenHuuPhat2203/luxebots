import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  commitAndPush,
  createWorktree,
  defaultBase,
  gitAuthEnv,
  makeBranchName,
  remoteUrl,
  removeWorktree,
  WorktreeError,
} from "../src/repo/worktree.ts";

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeRepoWithBareRemote(): { root: string; bare: string; repo: string } {
  const root = mkdtempSync(path.join(tmpdir(), "luxebots-wt-"));
  const bare = path.join(root, "remote.git");
  const repo = path.join(root, "repo");
  mkdirSync(bare);
  gitSync(bare, ["init", "--bare", "-b", "main"]);
  mkdirSync(repo);
  gitSync(repo, ["init", "-b", "main"]);
  gitSync(repo, ["config", "user.name", "Tester"]);
  gitSync(repo, ["config", "user.email", "tester@local"]);
  writeFileSync(path.join(repo, "README.md"), "# demo\n", "utf-8");
  gitSync(repo, ["add", "-A"]);
  gitSync(repo, ["commit", "-m", "init"]);
  gitSync(repo, ["remote", "add", "origin", bare]);
  gitSync(repo, ["push", "-u", "origin", "main"]);
  return { root, bare, repo };
}

test("test_makeBranchName_sanitizes_and_limits_length", () => {
  assert.equal(makeBranchName("abcd1234", "a1b2"), "luxebots/abcd1234-a1b2");
  const long = makeBranchName(
    "abcd1234",
    "a1b2",
    "Add OAuth2.0 Login & Two-Factor Auth!!! (Super Long Feature Title)",
  );
  assert.ok(long.startsWith("luxebots/abcd1234-a1b2-"));
  assert.ok(long.length <= 48);
  assert.match(long, /^luxebots\/[a-z0-9-]+$/);
  assert.ok(!long.endsWith("-"));
});

test("test_createWorktree_isolates_main_repo_and_runs_setup", async () => {
  const { root, repo } = makeRepoWithBareRemote();
  try {
    assert.equal(await defaultBase(repo, "origin"), "main");
    assert.ok((await remoteUrl(repo, "origin")) !== null);

    // Dirty untracked + modified files in main repo must NOT leak into worktree
    writeFileSync(path.join(repo, "dirty.txt"), "uncommitted\n", "utf-8");
    writeFileSync(path.join(repo, "README.md"), "# dirty\n", "utf-8");

    const wtDir = path.join(root, "worktrees", "f1");
    const marker = path.join(wtDir, ".setup-ran");
    const res = await createWorktree({
      repo,
      dir: wtDir,
      branch: "luxebots/f1-a1b2",
      base: "main",
      remote: "origin",
      setup: [
        process.execPath,
        "-e",
        `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok')`,
      ],
      setupTimeoutS: 30,
    });
    assert.equal(res.fetched, true);
    assert.ok(existsSync(marker));
    assert.ok(!existsSync(path.join(wtDir, "dirty.txt")));
    assert.equal(readFileSync(path.join(wtDir, "README.md"), "utf-8").trim(), "# demo");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_commitAndPush_commits_and_pushes_to_bare_remote_and_is_idempotent_on_retry", async () => {
  const { root, bare, repo } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(root, "worktrees", "f2");
    const branch = "luxebots/f2-c3d4";
    await createWorktree({ repo, dir: wtDir, branch, base: "main", remote: "origin" });

    writeFileSync(path.join(wtDir, "feature.txt"), "hello world\n", "utf-8");
    const first = await commitAndPush({
      dir: wtDir,
      branch,
      base: "main",
      remote: "origin",
      message: "feat(f2): add feature",
    });
    assert.equal(first.committed, true);
    assert.ok(first.commit.length >= 7);
    assert.equal(gitSync(bare, ["rev-parse", `refs/heads/${branch}`]), first.commit);

    // Retry with clean worktree (simulating crash after push before PR_OPENED)
    const second = await commitAndPush({
      dir: wtDir,
      branch,
      base: "main",
      remote: "origin",
      message: "feat(f2): add feature",
    });
    assert.equal(second.committed, false);
    assert.equal(second.commit, first.commit);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_commitAndPush_fails_cleanly_when_branch_has_no_changes_vs_base", async () => {
  const { root, repo } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(root, "worktrees", "f3");
    const branch = "luxebots/f3-e5f6";
    await createWorktree({ repo, dir: wtDir, branch, base: "main", remote: "origin" });

    await assert.rejects(
      () =>
        commitAndPush({
          dir: wtDir,
          branch,
          base: "main",
          remote: "origin",
          message: "feat(f3): nothing",
        }),
      (e: unknown) =>
        e instanceof WorktreeError &&
        e.transient === false &&
        e.message === "no changes to ship in a merge/pull request",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_push_auth_uses_env_extraheader_and_scrubs_token_from_errors", async () => {
  const glToken = "glpat-secret-token-xyz";
  const glEnv = gitAuthEnv("https://gitlab.com/team/app.git", {
    provider: "gitlab",
    baseUrl: "https://gitlab.com/",
    token: glToken,
  });
  assert.equal(glEnv.GIT_TERMINAL_PROMPT, "0");
  assert.equal(glEnv.GIT_CONFIG_COUNT, "1");
  assert.equal(glEnv.GIT_CONFIG_KEY_0, "http.https://gitlab.com.extraHeader");
  assert.equal(
    glEnv.GIT_CONFIG_VALUE_0,
    `Authorization: Basic ${Buffer.from(`oauth2:${glToken}`).toString("base64")}`,
  );

  const ghToken = "ghp_secret_abc";
  const ghEnv = gitAuthEnv("https://github.com/acme/web.git", {
    provider: "github",
    baseUrl: "https://github.com",
    token: ghToken,
  });
  assert.equal(
    ghEnv.GIT_CONFIG_VALUE_0,
    `Authorization: Basic ${Buffer.from(`x-access-token:${ghToken}`).toString("base64")}`,
  );

  // SSH remote must NOT inject HTTP auth headers
  const sshEnv = gitAuthEnv("git@gitlab.com:team/app.git", {
    provider: "gitlab",
    baseUrl: "https://gitlab.com",
    token: glToken,
  });
  assert.equal(sshEnv.GIT_CONFIG_COUNT, undefined);

  // Failing push whose remote URL contains token must scrub it from WorktreeError and leave .git/config clean
  const { root, repo } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(root, "worktrees", "f4");
    const branch = "luxebots/f4-1111";
    await createWorktree({ repo, dir: wtDir, branch, base: "main", remote: "origin" });
    writeFileSync(path.join(wtDir, "a.txt"), "1\n", "utf-8");
    gitSync(wtDir, ["remote", "set-url", "origin", path.join(root, `missing-${glToken}.git`)]);
    const configBefore = readFileSync(path.join(repo, ".git", "config"), "utf-8");
    await assert.rejects(
      () =>
        commitAndPush({
          dir: wtDir,
          branch,
          base: "main",
          remote: "origin",
          message: "feat(f4): fail",
          auth: { provider: "gitlab", baseUrl: "https://gitlab.com", token: glToken },
        }),
      (e: unknown) => {
        assert.ok(e instanceof WorktreeError);
        assert.ok(!e.message.includes(glToken));
        return true;
      },
    );
    const configAfter = readFileSync(path.join(repo, ".git", "config"), "utf-8");
    assert.equal(configAfter, configBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_removeWorktree_removes_dir_prunes_and_deletes_local_branch_idempotently", async () => {
  const { root, repo } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(root, "worktrees", "f5");
    const branch = "luxebots/f5-9999";
    await createWorktree({ repo, dir: wtDir, branch, base: "main", remote: "origin" });
    assert.ok(existsSync(wtDir));

    await removeWorktree(repo, wtDir, branch);
    assert.ok(!existsSync(wtDir));
    const branches = gitSync(repo, ["branch", "--list", branch]);
    assert.equal(branches, "");

    // Second call is a no-op
    await removeWorktree(repo, wtDir, branch);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
