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
  assertRepoConfigSafe,
  commitAndPush,
  createWorktree,
  defaultBase,
  gitAuthEnv,
  hasChanges,
  isWorktreeReady,
  makeBranchName,
  remoteUrl,
  removeWorktree,
  WorktreeError,
} from "../src/repo/worktree.ts";
import { isAbort } from "../src/std/aio.ts";
import { eventually } from "./support/helpers.ts";

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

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

const nodeFoundOnPath = (code: string): string[] => ["node", "-e", code];

test("test_a_tests_own_git_reaches_no_network_branch_names_are_sanitized_and_push_auth_rides_in_the_environment", () => {
  const thisMachinesDiscardPort = "https://127.0.0.1:9/acme/app.git";
  assert.throws(
    () => gitSync(tmpdir(), ["ls-remote", thisMachinesDiscardPort]),
    (error: unknown) => /transport 'https' not allowed/.test(String(Object(error).stderr)),
    "the test setup lets nothing send the developer's stored credentials anywhere",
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
    ["Thêm Đăng nhập hai bước", "luxebots/abcd1234-a1b2-them-dang-nhap-hai-buoc"],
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
  const narrowed = gitAuthEnv("https://gitlab.com/team/app.git", auth, {
    GIT_ALLOW_PROTOCOL: "file:ext",
  });
  assert.equal(narrowed.GIT_ALLOW_PROTOCOL, "file", "a narrower list already set stays as narrow");
  assert.equal(glEnv.GIT_CONFIG_COUNT, "1");
  assert.ok(
    !Object.values(glEnv).includes("http.followRedirects"),
    "a remote named without .git, or a renamed one, answers with a redirect git has to follow",
  );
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

  const sshEnv = gitAuthEnv("git@gitlab.com:team/app.git", {
    provider: "gitlab",
    baseUrl: "https://gitlab.com",
    token: glToken,
  });
  assert.equal(sshEnv.GIT_CONFIG_COUNT, undefined, "an SSH remote gets no HTTP auth header");
  assert.deepEqual(
    Object.keys(gitAuthEnv("https://gitlab.com/team/app.git", undefined, {})).sort(),
    ["GCM_INTERACTIVE", "GIT_ALLOW_PROTOCOL", "GIT_TERMINAL_PROMPT"],
    "with no auth at all there are only the guards",
  );
});

test("test_a_worktree_is_isolated_from_the_main_repo_ships_idempotently_and_refuses_what_could_escape_or_run_a_program", async () => {
  const { root, bare, repo, worktreesRoot } = makeRepoWithBareRemote();
  const prevApi = process.env.ANTHROPIC_API_KEY;
  const prevGit = process.env.GIT_CONFIG_VALUE_0;
  const make = (name: string, extra: object = {}): Parameters<typeof createWorktree>[0] => ({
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
    assert.equal(await defaultBase(repo, "origin"), "main");
    assert.ok((await remoteUrl(repo, "origin")) !== null);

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
    assert.ok(!existsSync(path.join(wt1, "dirty.txt")), "nothing uncommitted leaks in");
    assert.equal(readFileSync(path.join(wt1, "README.md"), "utf-8").trim(), "# demo");

    const f2 = make("f2", { branch: "luxebots/f2-c3d4" });
    await createWorktree(f2);
    writeFileSync(path.join(f2.dir, "feature.txt"), "hello world\n", "utf-8");
    const ship = { ...f2, message: "feat(f2): add feature" };
    const first = await commitAndPush(ship);
    assert.equal(first.committed, true);
    assert.ok(first.commit.length >= 7);
    assert.equal(gitSync(bare, ["rev-parse", `refs/heads/${f2.branch}`]), first.commit);
    const retryAfterACrashBeforePrOpened = await commitAndPush(ship);
    assert.equal(retryAfterACrashBeforePrOpened.committed, false);
    assert.equal(retryAfterACrashBeforePrOpened.commit, first.commit);

    const f3 = make("f3", { branch: "luxebots/f3-e5f6" });
    await createWorktree(f3);
    await assert.rejects(
      () => commitAndPush({ ...f3, message: "feat(f3): nothing" }),
      (error: unknown) =>
        error instanceof WorktreeError &&
        error.transient === false &&
        error.message === "no changes to ship in a merge/pull request",
      "a branch with no changes against its base fails cleanly",
    );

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
      (error: unknown) => {
        assert.ok(error instanceof WorktreeError);
        assert.ok(!error.message.includes(glToken), "a token in the address is scrubbed");
        return true;
      },
    );
    assert.equal(readFileSync(path.join(repo, ".git", "config"), "utf-8"), configBefore);

    const f5 = make("f5", { branch: "luxebots/f5-9999" });
    await createWorktree(f5);
    assert.ok(existsSync(f5.dir));
    assert.ok(readdirSync(worktreesRoot).includes("f5.ready"));
    await removeWorktree({ repo, worktreesRoot, dir: f5.dir, branch: f5.branch });
    assert.ok(!existsSync(f5.dir));
    assert.equal(gitSync(repo, ["branch", "--list", f5.branch]), "");
    assert.ok(!readdirSync(worktreesRoot).some((n) => n.startsWith("f5")));
    const removedAgain = await removeWorktree({
      repo,
      worktreesRoot,
      dir: f5.dir,
      branch: f5.branch,
    });
    assert.deepEqual(removedAgain, { leftBranch: false }, "removing it again does nothing");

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
        (error: unknown) =>
          error instanceof WorktreeError && /sandbox root|overlapping/i.test(error.message),
        badDir,
      );
    }
    await assert.rejects(
      () => removeWorktree({ repo, worktreesRoot, dir: outside, branch: "luxebots/f6-aaaa" }),
      WorktreeError,
    );
    assert.ok(existsSync(path.join(outside, "keep.txt")));
    const unmanaged = /unmanaged git branch/i;
    for (const branch of ["main", "-D", "feature/x", ""]) {
      await assert.rejects(
        () => createWorktree(make("f6", { branch })),
        (error: unknown) => error instanceof WorktreeError && unmanaged.test(error.message),
        `create ${branch}`,
      );
      const removesTheDirectoryOnly = branch === "";
      if (!removesTheDirectoryOnly) {
        await assert.rejects(
          () =>
            removeWorktree({ repo, worktreesRoot, dir: path.join(worktreesRoot, "f6"), branch }),
          (error: unknown) => error instanceof WorktreeError && unmanaged.test(error.message),
          `remove ${branch}`,
        );
      }
      await assert.rejects(
        () => commitAndPush({ ...make("f6", { branch }), message: "bad" }),
        (error: unknown) => error instanceof WorktreeError && unmanaged.test(error.message),
        `push ${branch}`,
      );
    }

    await assert.rejects(
      () => createWorktree(make("f7", { remote: "--upload-pack=evil" })),
      (error: unknown) =>
        error instanceof WorktreeError && /unsafe git remote/i.test(error.message),
    );
    await assert.rejects(
      () => createWorktree(make("f7", { base: "--exec=evil" })),
      (error: unknown) => error instanceof WorktreeError && /unsafe git base/i.test(error.message),
    );
    await assert.rejects(
      () => createWorktree(make("f7", { url: "ext::sh -c id" })),
      (error: unknown) =>
        error instanceof WorktreeError && /unsafe git remote URL/i.test(error.message),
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
    assert.ok(!existsSync(hookMarker), "a hook of the repo does not run");

    for (const badProg of ["../outside-script.sh", process.execPath]) {
      await assert.rejects(
        () => createWorktree(make("f8a", { branch: "luxebots/f8a-1111", setup: [badProg] })),
        (error: unknown) =>
          error instanceof WorktreeError && /escapes worktree/i.test(error.message),
        badProg,
      );
    }
    process.env.ANTHROPIC_API_KEY = "sk-ant-secret";
    process.env.GIT_CONFIG_VALUE_0 = "Authorization: Basic leaked";
    const dumpFile = path.join(worktreesRoot, "f8b", "env.json");
    await createWorktree(
      make("f8b", {
        branch: "luxebots/f8b-2222",
        setup: nodeFoundOnPath(
          `require('fs').writeFileSync(${JSON.stringify(dumpFile)}, JSON.stringify({api: process.env.ANTHROPIC_API_KEY ?? null, git: process.env.GIT_CONFIG_VALUE_0 ?? null}))`,
        ),
      }),
    );
    assert.deepEqual(
      JSON.parse(readFileSync(dumpFile, "utf-8")),
      { api: null, git: null },
      "a setup reads no secret of the harness",
    );

    const f9 = make("f9");
    await assert.rejects(
      () => createWorktree({ ...f9, setup: nodeFoundOnPath("process.exit(1)") }),
      WorktreeError,
    );
    assert.equal(isWorktreeReady(f9.dir), false);
    const mine = path.join(f9.dir, "agent.txt");
    writeFileSync(mine, "uncommitted work\n", "utf-8");
    const ran = path.join(root, "ran.txt");
    const counting = nodeFoundOnPath(`require('fs').appendFileSync(${JSON.stringify(ran)}, 'x')`);
    await createWorktree({ ...f9, setup: counting });
    assert.equal(isWorktreeReady(f9.dir), true);
    assert.equal(readFileSync(ran, "utf-8"), "x");
    assert.equal(readFileSync(mine, "utf-8"), "uncommitted work\n", "a setup run again keeps it");
    const again = await createWorktree({ ...f9, setup: counting });
    assert.deepEqual(again, { fetched: false, note: null });
    assert.equal(readFileSync(ran, "utf-8"), "x", "a ready worktree runs no setup");

    const stop = new AbortController();
    const started = path.join(root, "started.txt");
    const f10 = make("f10");
    const settled = createWorktree({
      ...f10,
      setup: nodeFoundOnPath(
        `require('fs').writeFileSync(${JSON.stringify(started)}, '1'); setInterval(() => {}, 1000)`,
      ),
      signal: stop.signal,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    await eventually("the file is held open", () => existsSync(started), 15_000);
    assert.ok(existsSync(started));
    stop.abort();
    assert.ok(isAbort(await settled));
    assert.equal(isWorktreeReady(f10.dir), false);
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
    writeFileSync(path.join(repo, "local.txt"), "not pushed\n", "utf-8");
    gitSync(repo, ["add", "local.txt"]);
    gitSync(repo, ["commit", "-m", "local only"]);
    gitSync(repo, ["update-ref", "-d", "refs/remotes/origin/main"]);
    const unreachable = {
      repo,
      worktreesRoot,
      dir: path.join(worktreesRoot, "f15"),
      branch: "luxebots/f15-aaaa",
      base: "main",
      remote: "origin",
      url: path.join(root, "unreachable.git"),
    };
    await assert.rejects(() => createWorktree(unreachable), WorktreeError);
    assert.equal(isWorktreeReady(unreachable.dir), false);

    const copy = { dir: path.join(worktreesRoot, "f16"), branch: "luxebots/f16-aaaa" };
    await createWorktree({ ...unreachable, ...copy, url: originUrl(repo) });
    const later = { dir: path.join(worktreesRoot, "f17"), branch: "luxebots/f17-aaaa" };
    const again = await createWorktree({ ...unreachable, ...later });
    assert.match(again.note ?? "", /^fetch of main failed, starting from the copy fetched before/);
    assert.ok(
      !existsSync(path.join(worktreesRoot, "f17", "local.txt")),
      "a commit nobody pushed stays out",
    );

    const huskyHooks = ".husky";
    gitSync(repo, ["config", "core.hooksPath", huskyHooks]);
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

    const ran = path.join(root, "ran.txt").replaceAll("\\", "/");
    const trap = `node -e "require('fs').appendFileSync('${ran}', 'x')"`;
    gitSync(repo, ["config", "core.sshCommand", trap]);
    gitSync(repo, ["config", "filter.trap.clean", trap]);
    gitSync(repo, ["config", "merge.trap.driver", trap]);
    writeFileSync(path.join(ship.dir, ".gitattributes"), "*.txt filter=trap\n", "utf-8");
    const refused = (error: unknown): boolean =>
      error instanceof WorktreeError &&
      /sets core\.sshcommand, filter\.trap\.clean, merge\.trap\.driver: .*Move it to your global git config/.test(
        error.message,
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

test("test_a_config_that_names_a_signing_program_a_gc_hook_or_a_redirect_stops_the_writes", async () => {
  const KEYS = [
    "gpg.ssh.defaultKeyCommand",
    "gpg.ssh.program",
    "gc.recentObjectsHook",
    "http.followRedirects",
    "http.https://example.com.followRedirects",
    "http.curloptResolve",
  ];
  for (const key of KEYS) {
    const repo = mkdtempSync(path.join(tmpdir(), "luxebots-keys-"));
    gitSync(repo, ["init", "-q"]);
    await assertRepoConfigSafe(repo);
    gitSync(repo, ["config", key, "x"]);
    await assert.rejects(assertRepoConfigSafe(repo), WorktreeError, key);
    rmSync(repo, { recursive: true, force: true });
  }
});
