import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { GitConfig } from "../src/core/git_config.ts";
import { Users } from "../src/core/users.ts";
import type { FeatureSummary, GitStatus } from "../src/core/wire.ts";
import { FakeGitHost, GitHostError } from "../src/integrations/git_host.ts";
import { secretRefusal } from "../src/ui/commands/table.ts";
import { companyApp, personalApp, startServer, tmpDir, WEB } from "./support/helpers.ts";

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

test("test_secretRefusal_blocks_git_tokens_and_connect_commands_outside_web", () => {
  for (const via of ["editor", "app"] as const) {
    assert.ok(secretRefusal("/git gitlab glpat-123", via) !== null);
    assert.ok(secretRefusal("/git github ghp_abc", via) !== null);
    assert.ok(secretRefusal("here is glpat-xyz", via) !== null);
    assert.ok(secretRefusal("token github_pat_123", via) !== null);
    assert.ok(secretRefusal("oauth gho_123456", via) !== null);
    assert.ok(secretRefusal("deploy gldt-abcdef", via) !== null);
    assert.equal(secretRefusal("/git", via), null);
    assert.equal(secretRefusal("/git poll", via), null);
    assert.equal(secretRefusal("/git retry abcd", via), null);
  }
  assert.equal(secretRefusal("/git gitlab glpat-123", "web"), null);
  assert.equal(secretRefusal("/git github ghp_abc", "web"), null);
  assert.equal(secretRefusal("token github_pat_123", "web"), null);
});

test("test_git_commands_connect_status_interval_poll_retry_and_disconnect", async () => {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  gitSync(repo, ["init", "-b", "main"]);
  gitSync(repo, ["remote", "add", "origin", "git@git.corp.local:team/sub/app.git"]);

  const fakeHost = new FakeGitHost("gitlab", {
    baseUrl: "https://git.corp.local",
    projectPath: "team/sub/app",
    user: "alice",
  });
  const git = new GitConfig(path.join(dir, "git.json"), { hostFactory: () => fakeHost });
  const { project } = personalApp(dir, new FakeBrain(), { repo, git });

  const run = async (cmd: string): Promise<string> => {
    const out: string[] = [];
    await project.commands.run(cmd, { ...WEB, say: async (t) => void out.push(t) });
    return out.join("\n");
  };

  const token = "glpat-super-secret-xyz";
  const r1 = await run(`/git gitlab ${token} https://git.corp.local`);
  assert.ok(r1.includes("connected as @alice"));
  assert.ok(!r1.includes(token));

  const r2 = await run("/git");
  assert.ok(r2.includes("git hosting: on"));
  assert.ok(r2.includes("team/sub/app"));
  assert.ok(!r2.includes(token));

  const r3 = await run("/git interval 45");
  assert.ok(r3.includes("45s"));
  assert.equal(git.pollIntervalS(), 45);

  assert.ok((await run("/git off")).includes("off"));
  assert.equal(git.on(), false);
  assert.ok((await run("/git on")).includes("on"));
  assert.equal(git.on(), true);

  assert.ok((await run("/git poll")).includes("0 update(s)"));
  // Retry non-existent feature reports clean error
  assert.ok((await run("/git retry deadbeef")).includes("no feature deadbeef"));

  assert.ok((await run("/git disconnect gitlab")).includes("disconnected"));
  assert.equal(git.get("gitlab"), null);
});

test("test_git_api_routes_work_on_personal_and_return_404_on_company_server", async () => {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  gitSync(repo, ["init", "-b", "main"]);
  gitSync(repo, ["remote", "add", "origin", "https://gitlab.com/acme/web.git"]);

  const fakeHost = new FakeGitHost("gitlab", { user: "alice" });
  const git = new GitConfig(path.join(dir, "git.json"), { hostFactory: () => fakeHost });
  const { app } = personalApp(dir, new FakeBrain(), { repo, git });
  const srv = await startServer(app);
  try {
    const token = "glpat-api-secret-999";
    const post = await fetch(`${srv.url}/api/git`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: `/git gitlab ${token}` }),
    });
    assert.equal(post.status, 200);
    const body = (await post.json()) as { reply: string; status: GitStatus };
    assert.ok(body.reply.includes("connected as @alice"));
    assert.ok(!JSON.stringify(body).includes(token));
    assert.equal(body.status.hosts[0].connected, true);
    assert.equal(body.status.remote?.project_path, "acme/web");

    const get = await fetch(`${srv.url}/api/git`);
    assert.equal(get.status, 200);
    const st = (await get.json()) as GitStatus;
    assert.ok(!JSON.stringify(st).includes(token));
    assert.equal(st.on, true);
  } finally {
    await srv.close();
  }

  // Company server: git is null -> 404 on /api/git and /git says unavailable
  const cdir = tmpDir();
  const users = new Users(path.join(cdir, "users.json"));
  const key = users.add("admin", true);
  const comp = companyApp(users, new FakeBrain());
  const csrv = await startServer(comp.app);
  try {
    const res = await fetch(`${csrv.url}/api/git`, {
      headers: { authorization: `Bearer ${key}` },
    });
    assert.equal(res.status, 404);
    const out: string[] = [];
    await comp.projects.current("admin").commands.run("/git", {
      ...WEB,
      say: async (t) => void out.push(t),
    });
    assert.ok(/not available/i.test(out.join("\n")));
  } finally {
    await csrv.close();
  }
});

test("test_features_api_includes_branch_and_pr", async () => {
  const dir = tmpDir();
  const bare = path.join(dir, "remote.git");
  const repo = path.join(dir, "repo");
  mkdirSync(bare);
  gitSync(bare, ["init", "--bare", "-b", "main"]);
  mkdirSync(repo);
  gitSync(repo, ["init", "-b", "main"]);
  gitSync(repo, ["config", "user.name", "Tester"]);
  gitSync(repo, ["config", "user.email", "tester@local"]);
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  writeFileSync(
    path.join(repo, ".luxebots", "checks.toml"),
    `[flows.default]\nsteps = ["plan", "code"]\ngates = ["done"]\n`,
    "utf-8",
  );
  writeFileSync(path.join(repo, "README.md"), "# demo\n", "utf-8");
  gitSync(repo, ["add", "-A"]);
  gitSync(repo, ["commit", "-m", "init"]);
  gitSync(repo, ["remote", "add", "origin", "https://gitlab.com/acme/web.git"]);
  gitSync(repo, [
    "config",
    `url.${bare.replaceAll("\\", "/")}.insteadOf`,
    "https://gitlab.com/acme/web.git",
  ]);
  gitSync(repo, ["push", "-u", "origin", "main"]);

  const fakeHost = new FakeGitHost("gitlab", { projectPath: "acme/web", user: "alice" });
  const git = new GitConfig(path.join(dir, "git.json"), { hostFactory: () => fakeHost });
  await git.connect("gitlab", "glpat-feat-token");

  const brain = new FakeBrain(
    newBrainResult({
      session_id: "s1",
      text: "",
      structured: {
        tasks: [
          {
            id: "t1",
            role: "software-engineer",
            instruction: "edit",
            depends_on: [],
            files: ["a.txt"],
          },
        ],
      },
    }),
    newBrainResult({
      session_id: "s2",
      text: "",
      structured: { status: "changed", summary: "done", branch: "", files: ["a.txt"] },
    }),
  );

  const { app, project } = personalApp(dir, brain, { repo, git });
  const srv = await startServer(app);
  try {
    const fid = await project.orch.startFeature("Ship API test");
    await project.orch.waitIdle();
    // Write a change into the worktree so commitAndPush has a diff
    writeFileSync(path.join(project.orch.worktreePath(fid), "a.txt"), "hello\n", "utf-8");
    // Fail once non-transiently to test /git retry <fid> through Commands too
    fakeHost.failNext(new GitHostError("GitLab HTTP 401", 401, false));
    await project.orch.decide(fid, true);
    await project.orch.waitIdle();

    const retryOut: string[] = [];
    await project.commands.run(`/git retry ${fid}`, {
      ...WEB,
      say: async (t) => void retryOut.push(t),
    });
    assert.ok(retryOut.join("\n").includes("retrying"));
    await project.orch.waitIdle();

    const res = await fetch(`${srv.url}/api/features`);
    assert.equal(res.status, 200);
    const list = (await res.json()) as FeatureSummary[];
    const item = list.find((f) => f.id === fid);
    assert.ok(item);
    assert.equal(item.state, "waiting_merge");
    assert.ok(item.branch?.startsWith(`luxebots/${fid}-`));
    assert.equal(item.pr?.number, 1);
    assert.equal(item.pr?.provider, "gitlab");
    assert.equal(item.pr?.state, "open");
  } finally {
    await srv.close();
  }
});
