import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  commitAndPush,
  createWorktree,
  defaultBase,
  gitAuthEnv,
  hasChanges,
  makeBranchName,
  ready,
  remoteUrl,
  removeWorktree,
  WorktreeError,
} from "../src/repo/worktree.ts";
import { isAbort } from "../src/std/aio.ts";

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** The repo's `origin`: the bare repo standing in for the host's address. */
const originUrl = (repo: string): string => gitSync(repo, ["config", "--get", "remote.origin.url"]);

function makeRepoWithBareRemote(): {
  root: string;
  bare: string;
  repo: string;
  worktreesRoot: string;
} {
  const root = mkdtempSync(path.join(tmpdir(), "luxebots-wt-"));
  const bare = path.join(root, "remote.git");
  const repo = path.join(root, "repo");
  const worktreesRoot = path.join(root, "worktrees");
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
  return { root, bare, repo, worktreesRoot };
}

test("test_a_tests_own_git_reaches_no_network_and_asks_no_credential_helper", () => {
  // tests/support/setup.ts: nothing here may send the developer's stored credentials anywhere.
  // The address is this machine's discard port, so even without that guard nothing leaves it.
  assert.throws(
    () => gitSync(tmpdir(), ["ls-remote", "https://127.0.0.1:9/acme/app.git"]),
    (e: unknown) => /transport 'https' not allowed/.test(String((e as { stderr?: string }).stderr)),
  );
  assert.throws(() => gitSync(tmpdir(), ["config", "--get", "credential.helper"]));
});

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
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    assert.equal(await defaultBase(repo, "origin"), "main");
    assert.ok((await remoteUrl(repo, "origin")) !== null);

    // Dirty untracked + modified files in main repo must NOT leak into worktree
    writeFileSync(path.join(repo, "dirty.txt"), "uncommitted\n", "utf-8");
    writeFileSync(path.join(repo, "README.md"), "# dirty\n", "utf-8");

    const wtDir = path.join(worktreesRoot, "f1");
    const marker = path.join(wtDir, ".setup-ran");
    const res = await createWorktree({
      repo,
      worktreesRoot,
      dir: wtDir,
      branch: "luxebots/f1-a1b2",
      base: "main",
      remote: "origin",
      url: originUrl(repo),
      setup: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok')`],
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
  const { root, bare, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(worktreesRoot, "f2");
    const branch = "luxebots/f2-c3d4";
    await createWorktree({
      repo,
      worktreesRoot,
      dir: wtDir,
      branch,
      base: "main",
      remote: "origin",
      url: originUrl(repo),
    });

    writeFileSync(path.join(wtDir, "feature.txt"), "hello world\n", "utf-8");
    const first = await commitAndPush({
      worktreesRoot,
      dir: wtDir,
      branch,
      base: "main",
      remote: "origin",
      url: originUrl(repo),
      message: "feat(f2): add feature",
    });
    assert.equal(first.committed, true);
    assert.ok(first.commit.length >= 7);
    assert.equal(gitSync(bare, ["rev-parse", `refs/heads/${branch}`]), first.commit);

    // Retry with clean worktree (simulating crash after push before PR_OPENED)
    const second = await commitAndPush({
      worktreesRoot,
      dir: wtDir,
      branch,
      base: "main",
      remote: "origin",
      url: originUrl(repo),
      message: "feat(f2): add feature",
    });
    assert.equal(second.committed, false);
    assert.equal(second.commit, first.commit);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_commitAndPush_fails_cleanly_when_branch_has_no_changes_vs_base", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(worktreesRoot, "f3");
    const branch = "luxebots/f3-e5f6";
    await createWorktree({
      repo,
      worktreesRoot,
      dir: wtDir,
      branch,
      base: "main",
      remote: "origin",
      url: originUrl(repo),
    });

    await assert.rejects(
      () =>
        commitAndPush({
          worktreesRoot,
          dir: wtDir,
          branch,
          base: "main",
          remote: "origin",
          url: originUrl(repo),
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
  const auth = { provider: "gitlab" as const, baseUrl: "https://gitlab.com/", token: glToken };
  const glEnv = gitAuthEnv("https://gitlab.com/team/app.git", auth, {});
  assert.equal(glEnv.GIT_TERMINAL_PROMPT, "0");
  assert.equal(glEnv.GIT_ALLOW_PROTOCOL, "https:ssh:file");
  assert.equal(glEnv.GCM_INTERACTIVE, "never");
  // a narrower list already set (the tests' own `file`) stays as narrow
  const narrowed = gitAuthEnv("https://gitlab.com/team/app.git", auth, {
    GIT_ALLOW_PROTOCOL: "file:ext",
  });
  assert.equal(narrowed.GIT_ALLOW_PROTOCOL, "file");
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
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(worktreesRoot, "f4");
    const branch = "luxebots/f4-1111";
    await createWorktree({
      repo,
      worktreesRoot,
      dir: wtDir,
      branch,
      base: "main",
      remote: "origin",
      url: originUrl(repo),
    });
    writeFileSync(path.join(wtDir, "a.txt"), "1\n", "utf-8");
    const missing = path.join(root, `missing-${glToken}.git`);
    const configBefore = readFileSync(path.join(repo, ".git", "config"), "utf-8");
    await assert.rejects(
      () =>
        commitAndPush({
          worktreesRoot,
          dir: wtDir,
          branch,
          base: "main",
          remote: "origin",
          url: missing,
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
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(worktreesRoot, "f5");
    const branch = "luxebots/f5-9999";
    await createWorktree({
      repo,
      worktreesRoot,
      dir: wtDir,
      branch,
      base: "main",
      remote: "origin",
      url: originUrl(repo),
    });
    assert.ok(existsSync(wtDir));

    await removeWorktree(repo, worktreesRoot, wtDir, branch);
    assert.ok(!existsSync(wtDir));
    const branches = gitSync(repo, ["branch", "--list", branch]);
    assert.equal(branches, "");

    // Second call is a no-op
    await removeWorktree(repo, worktreesRoot, wtDir, branch);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_worktree_refuses_paths_outside_sandbox_root_and_unmanaged_branches", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const outside = path.join(root, "precious");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep.txt"), "important\n", "utf-8");

    // createWorktree refuses paths outside worktreesRoot, root itself, nested paths, or inside repo
    for (const badDir of [
      outside,
      worktreesRoot,
      path.join(worktreesRoot, "a", "b"),
      path.join(repo, "sub"),
    ]) {
      await assert.rejects(
        () =>
          createWorktree({
            repo,
            worktreesRoot,
            dir: badDir,
            branch: "luxebots/f6-aaaa",
            base: "main",
            remote: "origin",
            url: originUrl(repo),
          }),
        (e: unknown) => e instanceof WorktreeError && /sandbox root|overlapping/i.test(e.message),
      );
    }

    // removeWorktree refuses deleting directories outside worktreesRoot and leaves them intact
    await assert.rejects(
      () => removeWorktree(repo, worktreesRoot, outside, "luxebots/f6-aaaa"),
      WorktreeError,
    );
    assert.ok(existsSync(path.join(outside, "keep.txt")));

    // Unmanaged branches (e.g. main, option-like -D) are refused for create, push, and remove
    const wtDir = path.join(worktreesRoot, "f6");
    await assert.rejects(
      () =>
        createWorktree({
          repo,
          worktreesRoot,
          dir: wtDir,
          branch: "main",
          base: "main",
          remote: "origin",
          url: originUrl(repo),
        }),
      (e: unknown) => e instanceof WorktreeError && /unmanaged git branch/i.test(e.message),
    );
    await assert.rejects(
      () => removeWorktree(repo, worktreesRoot, wtDir, "main"),
      (e: unknown) => e instanceof WorktreeError && /unmanaged git branch/i.test(e.message),
    );
    await assert.rejects(
      () =>
        commitAndPush({
          worktreesRoot,
          dir: wtDir,
          branch: "main",
          base: "main",
          remote: "origin",
          url: originUrl(repo),
          message: "bad",
        }),
      (e: unknown) => e instanceof WorktreeError && /unmanaged git branch/i.test(e.message),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_worktree_blocks_git_option_injection_ext_protocol_and_repo_hooks", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(worktreesRoot, "f7");
    // Option injection in remote or base is rejected
    await assert.rejects(
      () =>
        createWorktree({
          repo,
          worktreesRoot,
          dir: wtDir,
          branch: "luxebots/f7-aaaa",
          base: "main",
          remote: "--upload-pack=evil",
          url: originUrl(repo),
        }),
      (e: unknown) => e instanceof WorktreeError && /unsafe git remote/i.test(e.message),
    );
    await assert.rejects(
      () =>
        createWorktree({
          repo,
          worktreesRoot,
          dir: wtDir,
          branch: "luxebots/f7-aaaa",
          base: "--exec=evil",
          remote: "origin",
          url: originUrl(repo),
        }),
      (e: unknown) => e instanceof WorktreeError && /unsafe git base/i.test(e.message),
    );

    // ext:: remote URL is rejected
    await assert.rejects(
      () =>
        createWorktree({
          repo,
          worktreesRoot,
          dir: wtDir,
          branch: "luxebots/f7-aaaa",
          base: "main",
          remote: "origin",
          url: "ext::sh -c id",
        }),
      (e: unknown) => e instanceof WorktreeError && /unsafe git remote URL/i.test(e.message),
    );

    // Malicious pre-commit hook in repo MUST NOT run during commitAndPush
    const hookMarker = path.join(root, "hook-ran.txt");
    const hookPath = path.join(repo, ".git", "hooks", "pre-commit");
    writeFileSync(hookPath, `#!/bin/sh\necho pwned > ${JSON.stringify(hookMarker)}\nexit 1\n`, {
      mode: 0o755,
    });

    await createWorktree({
      repo,
      worktreesRoot,
      dir: wtDir,
      branch: "luxebots/f7-aaaa",
      base: "main",
      remote: "origin",
      url: originUrl(repo),
    });
    writeFileSync(path.join(wtDir, "safe.txt"), "ok\n", "utf-8");
    const shipped = await commitAndPush({
      worktreesRoot,
      dir: wtDir,
      branch: "luxebots/f7-aaaa",
      base: "main",
      remote: "origin",
      url: originUrl(repo),
      message: "feat(f7): safe commit",
    });
    assert.equal(shipped.committed, true);
    assert.ok(!existsSync(hookMarker));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_worktree_setup_cannot_escape_dir_or_read_harness_secrets", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  const prevApi = process.env.ANTHROPIC_API_KEY;
  const prevGit = process.env.GIT_CONFIG_VALUE_0;
  try {
    // Path escaping worktree (relative traversal or absolute path) is rejected
    for (const badProg of ["../outside-script.sh", process.execPath]) {
      await assert.rejects(
        () =>
          createWorktree({
            repo,
            worktreesRoot,
            dir: path.join(worktreesRoot, "f8a"),
            branch: "luxebots/f8a-1111",
            base: "main",
            remote: "origin",
            url: originUrl(repo),
            setup: [badProg],
          }),
        (e: unknown) => e instanceof WorktreeError && /escapes worktree/i.test(e.message),
      );
    }

    // Setup receives sanitized env without API/git auth secrets
    process.env.ANTHROPIC_API_KEY = "sk-ant-secret";
    process.env.GIT_CONFIG_VALUE_0 = "Authorization: Basic leaked";
    const wtDir = path.join(worktreesRoot, "f8b");
    const dumpFile = path.join(wtDir, "env.json");
    await createWorktree({
      repo,
      worktreesRoot,
      dir: wtDir,
      branch: "luxebots/f8b-2222",
      base: "main",
      remote: "origin",
      url: originUrl(repo),
      setup: [
        "node",
        "-e",
        `require('fs').writeFileSync(${JSON.stringify(dumpFile)}, JSON.stringify({api: process.env.ANTHROPIC_API_KEY ?? null, git: process.env.GIT_CONFIG_VALUE_0 ?? null}))`,
      ],
    });
    const seen = JSON.parse(readFileSync(dumpFile, "utf-8")) as {
      api: string | null;
      git: string | null;
    };
    assert.deepEqual(seen, { api: null, git: null });
  } finally {
    if (prevApi === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevApi;
    if (prevGit === undefined) delete process.env.GIT_CONFIG_VALUE_0;
    else process.env.GIT_CONFIG_VALUE_0 = prevGit;
    rmSync(root, { recursive: true, force: true });
  }
});

// setup may not name an absolute path, so the program is found on PATH
const nodeArgs = (code: string) => ["node", "-e", code];

test("test_createWorktree_runs_setup_again_after_a_failed_one_and_keeps_the_agents_files", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(worktreesRoot, "f9");
    const opts = {
      repo,
      worktreesRoot,
      dir: wtDir,
      branch: "luxebots/f9-aaaa",
      base: "main",
      remote: "origin",
      url: originUrl(repo),
    };
    await assert.rejects(
      () => createWorktree({ ...opts, setup: nodeArgs("process.exit(1)") }),
      WorktreeError,
    );
    assert.equal(ready(wtDir), false);

    const mine = path.join(wtDir, "agent.txt");
    writeFileSync(mine, "uncommitted work\n", "utf-8");
    const ran = path.join(root, "ran.txt");
    await createWorktree({
      ...opts,
      setup: nodeArgs(`require('fs').appendFileSync(${JSON.stringify(ran)}, 'x')`),
    });
    assert.equal(ready(wtDir), true);
    assert.equal(readFileSync(ran, "utf-8"), "x");
    assert.equal(readFileSync(mine, "utf-8"), "uncommitted work\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_createWorktree_stopped_in_its_setup_leaves_the_worktree_not_ready", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(worktreesRoot, "f10");
    const stop = new AbortController();
    const started = path.join(root, "started.txt");
    const run = createWorktree({
      repo,
      worktreesRoot,
      dir: wtDir,
      branch: "luxebots/f10-aaaa",
      base: "main",
      remote: "origin",
      url: originUrl(repo),
      setup: nodeArgs(
        `require('fs').writeFileSync(${JSON.stringify(started)}, '1'); setInterval(() => {}, 1000)`,
      ),
      signal: stop.signal,
    });
    const settled = run.then(
      () => null,
      (e: unknown) => e,
    );
    for (let i = 0; i < 300 && !existsSync(started); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(existsSync(started));
    stop.abort();
    assert.ok(isAbort(await settled));
    assert.equal(ready(wtDir), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_createWorktree_on_a_ready_worktree_runs_no_setup_again", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(worktreesRoot, "f11");
    const ran = path.join(root, "ran.txt");
    const opts = {
      repo,
      worktreesRoot,
      dir: wtDir,
      branch: "luxebots/f11-aaaa",
      base: "main",
      remote: "origin",
      url: originUrl(repo),
      setup: nodeArgs(`require('fs').appendFileSync(${JSON.stringify(ran)}, 'x')`),
    };
    await createWorktree(opts);
    const again = await createWorktree(opts);
    assert.deepEqual(again, { fetched: false, note: null });
    assert.equal(readFileSync(ran, "utf-8"), "x");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_removeWorktree_removes_the_ready_marker", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    const wtDir = path.join(worktreesRoot, "f12");
    const branch = "luxebots/f12-aaaa";
    await createWorktree({
      repo,
      worktreesRoot,
      dir: wtDir,
      branch,
      base: "main",
      remote: "origin",
      url: originUrl(repo),
    });
    assert.deepEqual(readdirSync(worktreesRoot).sort(), ["f12", "f12.ready"]);
    await removeWorktree(repo, worktreesRoot, wtDir, branch);
    assert.deepEqual(readdirSync(worktreesRoot), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_a_repo_whose_own_git_config_names_a_program_gets_no_git_from_luxebots_and_runs_nothing", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    // husky's hook folder is no reason to stop: hooks are off for every git of luxebots
    gitSync(repo, ["config", "core.hooksPath", ".husky"]);
    const at = {
      repo,
      worktreesRoot,
      dir: path.join(worktreesRoot, "f13"),
      branch: "luxebots/f13-aaaa",
      base: "main",
      remote: "origin",
      url: originUrl(repo),
    };
    await createWorktree(at);
    writeFileSync(path.join(at.dir, "a.txt"), "1\n", "utf-8");

    // a trap set after the worktree exists: nothing on the network, only programs that would write a file
    const ran = path.join(root, "ran.txt").replaceAll("\\", "/");
    const trap = `node -e "require('fs').appendFileSync('${ran}', 'x')"`;
    gitSync(repo, ["config", "core.sshCommand", trap]);
    gitSync(repo, ["config", "filter.trap.clean", trap]);
    writeFileSync(path.join(at.dir, ".gitattributes"), "*.txt filter=trap\n", "utf-8");
    const refused = (e: unknown) =>
      e instanceof WorktreeError &&
      /sets core\.sshcommand, filter\.trap\.clean: .*Move it to your global git config/.test(
        e.message,
      );
    await assert.rejects(() => hasChanges(at), refused);
    await assert.rejects(() => commitAndPush({ ...at, message: "feat(f13): x" }), refused);
    await assert.rejects(
      () =>
        createWorktree({
          ...at,
          dir: path.join(worktreesRoot, "f14"),
          branch: "luxebots/f14-aaaa",
        }),
      refused,
    );
    assert.ok(!existsSync(ran), "a program the repo's config names ran");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_createWorktree_with_no_fetch_and_no_copy_before_stops_instead_of_using_local_branches", async () => {
  const { root, repo, worktreesRoot } = makeRepoWithBareRemote();
  try {
    // a commit nobody pushed, and no copy of the remote's branch here
    writeFileSync(path.join(repo, "local.txt"), "not pushed\n", "utf-8");
    gitSync(repo, ["add", "local.txt"]);
    gitSync(repo, ["commit", "-m", "local only"]);
    gitSync(repo, ["update-ref", "-d", "refs/remotes/origin/main"]);
    const at = {
      repo,
      worktreesRoot,
      dir: path.join(worktreesRoot, "f15"),
      branch: "luxebots/f15-aaaa",
      base: "main",
      remote: "origin",
      url: path.join(root, "unreachable.git"),
    };
    await assert.rejects(() => createWorktree(at), WorktreeError);
    assert.equal(ready(at.dir), false);

    // with a copy fetched before, a failed fetch starts from it and says so; the local commit stays out
    const copy = { dir: path.join(worktreesRoot, "f16"), branch: "luxebots/f16-aaaa" };
    await createWorktree({ ...at, ...copy, url: originUrl(repo) });
    const later = { dir: path.join(worktreesRoot, "f17"), branch: "luxebots/f17-aaaa" };
    const again = await createWorktree({ ...at, ...later });
    assert.match(again.note ?? "", /^fetch of main failed, starting from the copy fetched before/);
    assert.ok(!existsSync(path.join(worktreesRoot, "f17", "local.txt")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
