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
import { setTimeout as delay } from "node:timers/promises";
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

// setup may not name an absolute path, so the program is found on PATH
const nodeArgs = (code: string) => ["node", "-e", code];

test("test_a_tests_own_git_reaches_no_network_branch_names_are_sanitized_and_push_auth_rides_in_the_environment", () => {
  // tests/support/setup.ts: nothing here may send the developer's stored credentials anywhere.
  // The address is this machine's discard port, so even without that guard nothing leaves it.
  assert.throws(
    () => gitSync(tmpdir(), ["ls-remote", "https://127.0.0.1:9/acme/app.git"]),
    (e: unknown) => /transport 'https' not allowed/.test(String((e as { stderr?: string }).stderr)),
  );
  assert.throws(() => gitSync(tmpdir(), ["config", "--get", "credential.helper"]));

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
  const NAMES: [string | undefined, string][] = [
    ["", "luxebots/abcd1234-a1b2"],
    ["   ", "luxebots/abcd1234-a1b2"],
    ["!!!???", "luxebots/abcd1234-a1b2"],
    ["日本語", "luxebots/abcd1234-a1b2"],
    ["Fix: a/b\\c d..e", "luxebots/abcd1234-a1b2-fix-a-b-c-d-e"],
    ["UPPER Case_Under", "luxebots/abcd1234-a1b2-upper-case-under"],
    ["---x---", "luxebots/abcd1234-a1b2-x"],
    // BUG?: Vietnamese diacritics are dropped, not transliterated: "đăng nhập" becomes "ng-nh-p"
    ["Thêm đăng nhập hai bước", "luxebots/abcd1234-a1b2-th-m-ng-nh-p-hai-b-c"],
  ];
  for (const [title, want] of NAMES) {
    assert.equal(makeBranchName("abcd1234", "a1b2", title), want, JSON.stringify(title));
  }
  assert.ok(makeBranchName("abcd1234", "a1b2", "a".repeat(200)).length <= 48);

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
  const port = gitAuthEnv(
    "https://gitlab.com:8443/team/app.git",
    { ...auth, baseUrl: "https://gitlab.com:8443" },
    {},
  );
  assert.equal(port.GIT_CONFIG_KEY_0, "http.https://gitlab.com:8443.extraHeader");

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
  // no auth at all: only the guards
  assert.deepEqual(
    Object.keys(gitAuthEnv("https://gitlab.com/team/app.git", undefined, {})).sort(),
    ["GCM_INTERACTIVE", "GIT_ALLOW_PROTOCOL", "GIT_TERMINAL_PROMPT"],
  );
});

test("test_a_worktree_is_isolated_from_the_main_repo_ships_idempotently_and_refuses_what_could_escape_or_run_a_program", async () => {
  const { root, bare, repo, worktreesRoot } = makeRepoWithBareRemote();
  const prevApi = process.env.ANTHROPIC_API_KEY;
  const prevGit = process.env.GIT_CONFIG_VALUE_0;
  const make = (name: string, extra: object = {}) => ({
    repo,
    worktreesRoot,
    dir: path.join(worktreesRoot, name),
    branch: `luxebots/${name}-aaaa`,
    base: "main",
    remote: "origin",
    url: originUrl(repo),
    ...extra,
  });
  try {
    // --- the worktree is isolated from the main repo and runs its setup
    assert.equal(await defaultBase(repo, "origin"), "main");
    assert.ok((await remoteUrl(repo, "origin")) !== null);

    // Dirty untracked + modified files in main repo must NOT leak into worktree
    writeFileSync(path.join(repo, "dirty.txt"), "uncommitted\n", "utf-8");
    writeFileSync(path.join(repo, "README.md"), "# dirty\n", "utf-8");

    const wt1 = path.join(worktreesRoot, "f1");
    const marker = path.join(wt1, ".setup-ran");
    const res = await createWorktree(
      make("f1", {
        setup: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ok')`],
        setupTimeoutS: 30,
      }),
    );
    assert.equal(res.fetched, true);
    assert.ok(existsSync(marker));
    assert.ok(!existsSync(path.join(wt1, "dirty.txt")));
    assert.equal(readFileSync(path.join(wt1, "README.md"), "utf-8").trim(), "# demo");

    // --- commit and push to the bare remote, idempotent on retry
    const f2 = make("f2", { branch: "luxebots/f2-c3d4" });
    await createWorktree(f2);
    writeFileSync(path.join(f2.dir, "feature.txt"), "hello world\n", "utf-8");
    const ship = { ...f2, message: "feat(f2): add feature" };
    const first = await commitAndPush(ship);
    assert.equal(first.committed, true);
    assert.ok(first.commit.length >= 7);
    assert.equal(gitSync(bare, ["rev-parse", `refs/heads/${f2.branch}`]), first.commit);
    // Retry with clean worktree (simulating crash after push before PR_OPENED)
    const second = await commitAndPush(ship);
    assert.equal(second.committed, false);
    assert.equal(second.commit, first.commit);

    // --- a branch with no changes vs base fails cleanly
    const f3 = make("f3", { branch: "luxebots/f3-e5f6" });
    await createWorktree(f3);
    await assert.rejects(
      () => commitAndPush({ ...f3, message: "feat(f3): nothing" }),
      (e: unknown) =>
        e instanceof WorktreeError &&
        e.transient === false &&
        e.message === "no changes to ship in a merge/pull request",
    );

    // --- a failing push whose remote URL holds a token scrubs it and leaves .git/config clean
    const glToken = "glpat-secret-token-xyz";
    const f4 = make("f4", { branch: "luxebots/f4-1111" });
    await createWorktree(f4);
    writeFileSync(path.join(f4.dir, "a.txt"), "1\n", "utf-8");
    const configBefore = readFileSync(path.join(repo, ".git", "config"), "utf-8");
    await assert.rejects(
      () =>
        commitAndPush({
          ...f4,
          url: path.join(root, `missing-${glToken}.git`),
          message: "feat(f4): fail",
          auth: { provider: "gitlab", baseUrl: "https://gitlab.com", token: glToken },
        }),
      (e: unknown) => {
        assert.ok(e instanceof WorktreeError);
        assert.ok(!e.message.includes(glToken));
        return true;
      },
    );
    assert.equal(readFileSync(path.join(repo, ".git", "config"), "utf-8"), configBefore);

    // --- removeWorktree removes the dir, its ready marker and the local branch, idempotently
    const f5 = make("f5", { branch: "luxebots/f5-9999" });
    await createWorktree(f5);
    assert.ok(existsSync(f5.dir));
    assert.ok(readdirSync(worktreesRoot).includes("f5.ready"));
    await removeWorktree(repo, worktreesRoot, f5.dir, f5.branch);
    assert.ok(!existsSync(f5.dir));
    assert.equal(gitSync(repo, ["branch", "--list", f5.branch]), "");
    assert.ok(!readdirSync(worktreesRoot).some((n) => n.startsWith("f5")));
    await removeWorktree(repo, worktreesRoot, f5.dir, f5.branch); // a no-op

    // --- paths outside the sandbox root and unmanaged branches are refused
    const outside = path.join(root, "precious");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep.txt"), "important\n", "utf-8");
    for (const badDir of [
      outside,
      worktreesRoot,
      path.join(worktreesRoot, "a", "b"),
      path.join(repo, "sub"),
    ]) {
      await assert.rejects(
        () => createWorktree(make("f6", { dir: badDir })),
        (e: unknown) => e instanceof WorktreeError && /sandbox root|overlapping/i.test(e.message),
        badDir,
      );
    }
    await assert.rejects(
      () => removeWorktree(repo, worktreesRoot, outside, "luxebots/f6-aaaa"),
      WorktreeError,
    );
    assert.ok(existsSync(path.join(outside, "keep.txt")));
    const unmanaged = /unmanaged git branch/i;
    for (const branch of ["main", "-D", "feature/x", ""]) {
      await assert.rejects(
        () => createWorktree(make("f6", { branch })),
        (e: unknown) => e instanceof WorktreeError && unmanaged.test(e.message),
        `create ${branch}`,
      );
      // no branch at all is a remove of the directory only
      if (branch !== "") {
        await assert.rejects(
          () => removeWorktree(repo, worktreesRoot, path.join(worktreesRoot, "f6"), branch),
          (e: unknown) => e instanceof WorktreeError && unmanaged.test(e.message),
          `remove ${branch}`,
        );
      }
      await assert.rejects(
        () => commitAndPush({ ...make("f6", { branch }), message: "bad" }),
        (e: unknown) => e instanceof WorktreeError && unmanaged.test(e.message),
        `push ${branch}`,
      );
    }

    // --- option injection, the ext:: transport and a malicious hook are blocked
    await assert.rejects(
      () => createWorktree(make("f7", { remote: "--upload-pack=evil" })),
      (e: unknown) => e instanceof WorktreeError && /unsafe git remote/i.test(e.message),
    );
    await assert.rejects(
      () => createWorktree(make("f7", { base: "--exec=evil" })),
      (e: unknown) => e instanceof WorktreeError && /unsafe git base/i.test(e.message),
    );
    await assert.rejects(
      () => createWorktree(make("f7", { url: "ext::sh -c id" })),
      (e: unknown) => e instanceof WorktreeError && /unsafe git remote URL/i.test(e.message),
    );
    const hookMarker = path.join(root, "hook-ran.txt");
    writeFileSync(
      path.join(repo, ".git", "hooks", "pre-commit"),
      `#!/bin/sh\necho pwned > ${JSON.stringify(hookMarker)}\nexit 1\n`,
      { mode: 0o755 },
    );
    const f7 = make("f7");
    await createWorktree(f7);
    writeFileSync(path.join(f7.dir, "safe.txt"), "ok\n", "utf-8");
    const shipped = await commitAndPush({ ...f7, message: "feat(f7): safe commit" });
    assert.equal(shipped.committed, true);
    assert.ok(!existsSync(hookMarker));

    // --- a setup cannot escape its dir nor read harness secrets
    for (const badProg of ["../outside-script.sh", process.execPath]) {
      await assert.rejects(
        () => createWorktree(make("f8a", { branch: "luxebots/f8a-1111", setup: [badProg] })),
        (e: unknown) => e instanceof WorktreeError && /escapes worktree/i.test(e.message),
        badProg,
      );
    }
    process.env.ANTHROPIC_API_KEY = "sk-ant-secret";
    process.env.GIT_CONFIG_VALUE_0 = "Authorization: Basic leaked";
    const dumpFile = path.join(worktreesRoot, "f8b", "env.json");
    await createWorktree(
      make("f8b", {
        branch: "luxebots/f8b-2222",
        setup: nodeArgs(
          `require('fs').writeFileSync(${JSON.stringify(dumpFile)}, JSON.stringify({api: process.env.ANTHROPIC_API_KEY ?? null, git: process.env.GIT_CONFIG_VALUE_0 ?? null}))`,
        ),
      }),
    );
    assert.deepEqual(JSON.parse(readFileSync(dumpFile, "utf-8")), { api: null, git: null });

    // --- a failed setup is run again and the agent's files are kept; a ready worktree runs none
    const f9 = make("f9");
    await assert.rejects(
      () => createWorktree({ ...f9, setup: nodeArgs("process.exit(1)") }),
      WorktreeError,
    );
    assert.equal(ready(f9.dir), false);
    const mine = path.join(f9.dir, "agent.txt");
    writeFileSync(mine, "uncommitted work\n", "utf-8");
    const ran = path.join(root, "ran.txt");
    const counting = nodeArgs(`require('fs').appendFileSync(${JSON.stringify(ran)}, 'x')`);
    await createWorktree({ ...f9, setup: counting });
    assert.equal(ready(f9.dir), true);
    assert.equal(readFileSync(ran, "utf-8"), "x");
    assert.equal(readFileSync(mine, "utf-8"), "uncommitted work\n");
    const again = await createWorktree({ ...f9, setup: counting });
    assert.deepEqual(again, { fetched: false, note: null });
    assert.equal(readFileSync(ran, "utf-8"), "x");

    // --- stopped in its setup, the worktree is not ready
    const stop = new AbortController();
    const started = path.join(root, "started.txt");
    const f10 = make("f10");
    const settled = createWorktree({
      ...f10,
      setup: nodeArgs(
        `require('fs').writeFileSync(${JSON.stringify(started)}, '1'); setInterval(() => {}, 1000)`,
      ),
      signal: stop.signal,
    }).then(
      () => null,
      (e: unknown) => e,
    );
    for (let i = 0; i < 300 && !existsSync(started); i++) await delay(50);
    assert.ok(existsSync(started));
    stop.abort();
    assert.ok(isAbort(await settled));
    assert.equal(ready(f10.dir), false);
  } finally {
    if (prevApi === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevApi;
    if (prevGit === undefined) delete process.env.GIT_CONFIG_VALUE_0;
    else process.env.GIT_CONFIG_VALUE_0 = prevGit;
    rmSync(root, { recursive: true, force: true });
  }
});

test("test_createWorktree_with_no_fetch_and_no_copy_before_stops_and_a_repo_whose_git_config_names_a_program_gets_no_git_from_luxebots", async () => {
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

    // husky's hook folder is no reason to stop: hooks are off for every git of luxebots
    gitSync(repo, ["config", "core.hooksPath", ".husky"]);
    const ship = {
      repo,
      worktreesRoot,
      dir: path.join(worktreesRoot, "f13"),
      branch: "luxebots/f13-aaaa",
      base: "main",
      remote: "origin",
      url: originUrl(repo),
    };
    await createWorktree(ship);
    writeFileSync(path.join(ship.dir, "a.txt"), "1\n", "utf-8");

    // a trap set after the worktree exists: nothing on the network, only programs that would write a file
    const ran = path.join(root, "ran.txt").replaceAll("\\", "/");
    const trap = `node -e "require('fs').appendFileSync('${ran}', 'x')"`;
    gitSync(repo, ["config", "core.sshCommand", trap]);
    gitSync(repo, ["config", "filter.trap.clean", trap]);
    gitSync(repo, ["config", "merge.trap.driver", trap]);
    writeFileSync(path.join(ship.dir, ".gitattributes"), "*.txt filter=trap\n", "utf-8");
    const refused = (e: unknown) =>
      e instanceof WorktreeError &&
      /sets core\.sshcommand, filter\.trap\.clean, merge\.trap\.driver: .*Move it to your global git config/.test(
        e.message,
      );
    await assert.rejects(() => hasChanges(ship), refused);
    await assert.rejects(() => commitAndPush({ ...ship, message: "feat(f13): x" }), refused);
    await assert.rejects(
      () =>
        createWorktree({
          ...ship,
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
