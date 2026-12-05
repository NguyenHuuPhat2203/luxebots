import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { TOKEN_PREFIXES } from "../src/core/flow.ts";
import { GitConfig } from "../src/core/git_config.ts";
import { Users } from "../src/core/users.ts";
import type { AreaReply, FeatureSummary, GitStatus } from "../src/core/wire.ts";
import { FakeGitHost, GitHostError } from "../src/integrations/git_host.ts";
import { secretRefusal } from "../src/ui/commands/table.ts";
import { companyApp, personalApp, startServer, tmpDir, WEB } from "./support/helpers.ts";

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

test("test_secretRefusal_blocks_a_git_token_outside_the_web", () => {
  for (const via of ["editor", "app"] as const) {
    assert.ok(secretRefusal("/git gitlab glpat-123", via) !== null);
    assert.ok(secretRefusal("/git github ghp_abc", via) !== null);
    assert.ok(secretRefusal("here is glpat-xyz", via) !== null);
    assert.ok(secretRefusal("token github_pat_123", via) !== null);
    assert.ok(secretRefusal("oauth gho_123456", via) !== null);
    assert.ok(secretRefusal("deploy gldt-abcdef", via) !== null);
  }
});

test("test_secretRefusal_refuses_every_token_prefix_of_the_shared_list_outside_the_web", () => {
  for (const prefix of Object.values(TOKEN_PREFIXES).flat()) {
    assert.ok(secretRefusal(`here is ${prefix}abc123`, "app") !== null, prefix);
    assert.equal(secretRefusal(`here is ${prefix}abc123`, "web"), null, prefix);
  }
  assert.equal(
    secretRefusal("key AIzaSyA-abc", "editor"),
    "Google API keys go in the web UI (Settings)",
  );
  assert.equal(
    secretRefusal("/login google api-key abc", "app"),
    "/login, /code and keys go in the web UI",
  );
});

test("test_secretRefusal_lets_the_git_commands_without_a_token_through_everywhere", () => {
  for (const via of ["editor", "app"] as const) {
    assert.equal(secretRefusal("/git", via), null);
    assert.equal(secretRefusal("/git poll", via), null);
    assert.equal(secretRefusal("/git retry abcd", via), null);
  }
});

test("test_secretRefusal_lets_a_git_token_through_in_the_web", () => {
  assert.equal(secretRefusal("/git gitlab glpat-123", "web"), null);
  assert.equal(secretRefusal("/git github ghp_abc", "web"), null);
  assert.equal(secretRefusal("token github_pat_123", "web"), null);
});

const TOKEN = "glpat-super-secret-xyz";

/** A personal app over a repo whose origin is a self-hosted GitLab, and `/git` typed in its web chat. */
function commandsEnv() {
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
  const git = new GitConfig(path.join(dir, "git.json"), {
    hosts: fakeHost.hosts(),
  });
  const { project } = personalApp(dir, new FakeBrain(), { repo, git });
  const run = async (cmd: string): Promise<string> => {
    const out: string[] = [];
    await project.commands.run(cmd, { ...WEB, say: async (t) => void out.push(t) });
    return out.join("\n");
  };
  return { git, run, connect: () => run(`/git gitlab ${TOKEN} https://git.corp.local`) };
}

test("test_git_connect_says_whose_the_token_is", async () => {
  const { connect } = commandsEnv();
  assert.ok((await connect()).includes("connected as @alice"));
});

test("test_git_connect_never_says_the_token_back", async () => {
  const { connect } = commandsEnv();
  assert.ok(!(await connect()).includes(TOKEN));
});

test("test_git_status_says_hosting_is_on_and_names_the_repos_project", async () => {
  const { run, connect } = commandsEnv();
  await connect();
  const status = await run("/git");
  assert.ok(status.includes("git hosting: on"));
  assert.ok(status.includes("team/sub/app"));
});

test("test_git_status_never_shows_the_token", async () => {
  const { run, connect } = commandsEnv();
  await connect();
  assert.ok(!(await run("/git")).includes(TOKEN));
});

test("test_git_interval_sets_the_poll_interval", async () => {
  const { git, run } = commandsEnv();
  assert.ok((await run("/git interval 45")).includes("45s"));
  assert.equal(git.pollIntervalS(), 45);
});

test("test_git_off_turns_hosting_off_and_git_on_turns_it_back_on", async () => {
  const { git, run } = commandsEnv();
  assert.ok((await run("/git off")).includes("off"));
  assert.equal(git.hostingOn(), false);
  assert.ok((await run("/git on")).includes("on"));
  assert.equal(git.hostingOn(), true);
});

test("test_git_bot_on_and_off_is_kept_and_shown_in_the_status", async () => {
  const { run, connect } = commandsEnv();
  await connect();
  assert.ok((await run("/git")).includes("bot off"));
  assert.ok((await run("/git bot on")).includes("git bot: on"));
  assert.ok((await run("/git")).includes("bot on"));
  assert.ok((await run("/git bot off")).includes("git bot: off"));
  assert.ok((await run("/git")).includes("bot off"));
  assert.ok((await run("/git bot")).startsWith("usage: /git bot on|off"));
});

test("test_git_poll_says_how_many_requests_it_updated", async () => {
  const { run, connect } = commandsEnv();
  await connect();
  assert.ok((await run("/git poll")).includes("0 update(s)"));
});

test("test_git_retry_of_a_feature_that_does_not_exist_says_so", async () => {
  const { run } = commandsEnv();
  assert.ok((await run("/git retry deadbeef")).includes("no feature deadbeef"));
});

test("test_git_disconnect_forgets_the_host", async () => {
  const { git, run, connect } = commandsEnv();
  await connect();
  assert.ok((await run("/git disconnect gitlab")).includes("disconnected"));
  assert.equal(git.status().hosts[0].connected, false);
  assert.equal(await git.resolve("git@git.corp.local:team/sub/app.git"), null);
});

const API_TOKEN = "glpat-api-secret-999";

/** A personal app over a repo on gitlab.com with its HTTP server up: `post` runs a `/git` command through the API. */
async function personalApi() {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  gitSync(repo, ["init", "-b", "main"]);
  gitSync(repo, ["remote", "add", "origin", "https://gitlab.com/acme/web.git"]);
  const fake = new FakeGitHost("gitlab", { user: "alice" });
  const git = new GitConfig(path.join(dir, "git.json"), { hosts: fake.hosts() });
  const { app } = personalApp(dir, new FakeBrain(), { repo, git });
  const srv = await startServer(app);
  const post = (command: string) =>
    fetch(`${srv.url}/api/git`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command }),
    });
  return { srv, post, fake };
}

test("test_the_git_api_connects_a_host_and_answers_with_its_status_and_no_token", async () => {
  const { srv, post } = await personalApi();
  try {
    const res = await post(`/git gitlab ${API_TOKEN}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { reply: string; status: GitStatus };
    assert.ok(body.reply.includes("connected as @alice"));
    assert.ok(!JSON.stringify(body).includes(API_TOKEN));
    assert.equal(body.status.hosts[0].connected, true);
    assert.equal(body.status.remote?.project_path, "acme/web");
  } finally {
    await srv.close();
  }
});

test("test_the_git_api_answers_not_ok_when_a_connected_host_refuses_a_new_token", async () => {
  const { srv, post, fake } = await personalApi();
  try {
    await post(`/git gitlab ${API_TOKEN}`);
    fake.failNext(new GitHostError("GitLab HTTP 401", 401));
    const body = (await (await post("/git gitlab glpat-refused-000")).json()) as {
      ok: boolean;
      status: GitStatus;
    };
    assert.equal(body.ok, false);
    assert.equal(body.status.hosts[0].connected, true); // still the old token: status alone cannot tell
  } finally {
    await srv.close();
  }
});

test("test_the_git_api_answers_not_ok_to_a_usage_reply", async () => {
  const { srv, post } = await personalApi();
  try {
    const body = (await (await post("/git gitlab")).json()) as AreaReply;
    assert.equal(body.ok, false);
    assert.equal(body.reply, "usage: /git gitlab <token> [url]");
    const said = (await (await post("/git on")).json()) as AreaReply;
    assert.equal(said.ok, true);
  } finally {
    await srv.close();
  }
});

test("test_the_git_api_shows_hosting_on_and_no_token_once_a_host_is_connected", async () => {
  const { srv, post } = await personalApi();
  try {
    await post(`/git gitlab ${API_TOKEN}`);
    const get = await fetch(`${srv.url}/api/git`);
    assert.equal(get.status, 200);
    const st = (await get.json()) as GitStatus;
    assert.ok(!JSON.stringify(st).includes(API_TOKEN));
    assert.equal(st.on, true);
    assert.equal(st.bot, false);
    await post("/git bot on");
    assert.equal(((await (await fetch(`${srv.url}/api/git`)).json()) as GitStatus).bot, true);
  } finally {
    await srv.close();
  }
});

/** A company server with one admin: it has no git hosts. */
async function companyGit() {
  const users = new Users(path.join(tmpDir(), "users.json"));
  const key = users.add("admin", true);
  const comp = companyApp(users, new FakeBrain());
  return { comp, key, srv: await startServer(comp.app) };
}

test("test_the_git_api_is_404_on_a_company_server", async () => {
  const { key, srv } = await companyGit();
  try {
    const res = await fetch(`${srv.url}/api/git`, { headers: { authorization: `Bearer ${key}` } });
    assert.equal(res.status, 404);
  } finally {
    await srv.close();
  }
});

test("test_git_says_it_is_not_available_on_a_company_server", async () => {
  const { comp, srv } = await companyGit();
  try {
    const out: string[] = [];
    await comp.projects.current("admin").commands.run("/git", {
      ...WEB,
      say: async (t) => void out.push(t),
    });
    assert.ok(/not available/i.test(out.join("\n")));
  } finally {
    await srv.close();
  }
});

test("test_the_features_api_shows_the_branch_and_open_request_of_a_feature_whose_shipping_was_retried", async () => {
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
  gitSync(repo, ["push", bare, "main"]);

  const fakeHost = new FakeGitHost("gitlab", {
    projectPath: "acme/web",
    user: "alice",
    gitUrl: bare,
  });
  const git = new GitConfig(path.join(dir, "git.json"), {
    hosts: fakeHost.hosts(),
  });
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
    writeFileSync(path.join(project.orch.shipping.dir(fid), "a.txt"), "hello\n", "utf-8");
    // Fail once non-transiently to test /git retry <fid> through Commands too
    fakeHost.failNext(new GitHostError("GitLab HTTP 401", 401));
    await project.orch.decide(fid, true);
    await project.orch.waitIdle();

    const retryOut: string[] = [];
    await project.commands.run(`/git retry ${fid}`, {
      ...WEB,
      say: async (t) => void retryOut.push(t),
    });
    assert.ok(retryOut.join("\n").includes(`retrying MR/PR for ${fid}`));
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
