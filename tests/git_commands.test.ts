import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { GitConfig } from "../src/core/git_config.ts";
import { Users } from "../src/core/users.ts";
import type { AreaReply, FeatureSummary, GitStatus } from "../src/core/wire.ts";
import { FakeGitHost } from "../src/integrations/fake_git_host.ts";
import { GitHostError } from "../src/integrations/git_contract.ts";
import { secretRefusal } from "../src/server/commands/table.ts";
import { TOKEN_PREFIXES } from "../src/std/redact.ts";
import {
  companyApp,
  personalApp,
  startServer,
  temporaryFolder,
  WEB_OWNER_CALL,
} from "./support/helpers.ts";

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

test("test_secretRefusal_blocks_a_git_token_outside_the_web_and_lets_the_git_commands_without_one_through", () => {
  for (const via of ["editor", "app"] as const) {
    for (const text of [
      "/git gitlab glpat-123",
      "/git github ghp_abc",
      "here is glpat-xyz",
      "token github_pat_123",
      "oauth gho_123456",
      "deploy gldt-abcdef",
    ]) {
      assert.ok(secretRefusal(text, via) !== null, `${via}: ${text}`);
    }
    for (const text of ["/git", "/git poll"]) {
      assert.equal(secretRefusal(text, via), null, `${via}: ${text}`);
    }
  }
  for (const text of ["/git gitlab glpat-123", "/git github ghp_abc", "token github_pat_123"]) {
    assert.equal(secretRefusal(text, "web"), null, text);
  }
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
    "/login and keys go in the web UI",
  );
  assert.equal(secretRefusal("", "app"), null);
});

const TOKEN = "glpat-super-secret-xyz";

type GitReply = AreaReply & { status: GitStatus };
interface GitApp {
  git: GitConfig;
  fake: FakeGitHost;
  srv: Awaited<ReturnType<typeof startServer>>;
  run: (cmd: string) => Promise<string>;
  post: (command: string) => Promise<GitReply>;
  status: () => Promise<GitStatus>;
}

async function gitApp(): Promise<GitApp> {
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  gitSync(repo, ["init", "-b", "main"]);
  gitSync(repo, ["remote", "add", "origin", "git@git.corp.local:team/sub/app.git"]);
  const fake = new FakeGitHost("gitlab", {
    baseUrl: "https://git.corp.local",
    projectPath: "team/sub/app",
    user: "alice",
  });
  const git = new GitConfig(path.join(dir, "git.json"), { hosts: fake.hosts() });
  const { app, project } = personalApp(dir, new FakeBrain(), { repo, git });
  const srv = await startServer(app);
  const run = async (cmd: string): Promise<string> => {
    const out: string[] = [];
    await project.commands.run(cmd, {
      ...WEB_OWNER_CALL,
      say: async (reply: string): Promise<void> => void out.push(reply),
    });
    return out.join("\n");
  };
  const post = async (command: string): Promise<GitReply> =>
    (await (
      await fetch(`${srv.url}/api/git`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command }),
      })
    ).json()) as AreaReply & { status: GitStatus };
  const status = async (): Promise<GitStatus> => {
    const res = await fetch(`${srv.url}/api/git`);
    assert.equal(res.status, 200);
    return (await res.json()) as GitStatus;
  };
  return { git, fake, srv, run, post, status };
}

test("test_the_git_commands_connect_a_host_say_its_status_and_never_a_token_in_chat_or_api", async () => {
  const { git, fake, srv, run, post, status } = await gitApp();
  try {
    assert.ok((await run("/git off")).includes("off"), "hosting and the poll interval");
    assert.equal(git.hostingOn(), false);
    assert.ok((await run("/git on")).includes("on"));
    assert.equal(git.hostingOn(), true);
    assert.ok((await run("/git interval 45")).includes("45s"));
    assert.equal(git.pollIntervalS(), 45);
    assert.equal(await run("/git interval"), "usage: /git interval <seconds>");
    assert.equal(await run("/git interval soon"), "usage: /git interval <seconds>");
    assert.equal(await run("/git interval 4.5"), "usage: /git interval <seconds>");
    assert.equal(git.pollIntervalS(), 45);

    const before = await run("/git");
    assert.ok(before.includes("not connected"), before);
    assert.ok(before.includes("remote: none detected"), before);

    const said = await run(`/git gitlab ${TOKEN} https://git.corp.local`);
    assert.ok(said.includes("connected as @alice"));
    assert.ok(!said.includes(TOKEN));
    const text = await run("/git");
    assert.ok(text.includes("git hosting: on"));
    assert.ok(text.includes("poll every 45s"));
    assert.ok(text.includes("team/sub/app"));
    assert.ok(!text.includes(TOKEN));

    assert.ok(text.includes("bot off"), "the bot switch is kept and shown");
    assert.ok((await run("/git bot on")).includes("git bot: on"));
    assert.ok((await run("/git")).includes("bot on"));
    assert.ok((await run("/git bot off")).includes("git bot: off"));
    assert.ok((await run("/git")).includes("bot off"));
    assert.ok((await run("/git bot")).startsWith("usage: /git bot on|off"));

    assert.ok((await run("/git poll")).includes("0 update(s)"), "poll and the usage lines");
    assert.equal(await run("/git disconnect"), "usage: /git disconnect <gitlab|github>");
    assert.equal(await run("/git disconnect nowhere"), "usage: /git disconnect <gitlab|github>");
    assert.ok((await run("/git frobnicate")).startsWith("usage: /git [gitlab|github <token>"));

    const usage = await post("/git gitlab");
    assert.equal(usage.ok, false);
    assert.equal(usage.reply, "usage: /git gitlab <token> [url]");
    assert.equal((await post("/git on")).ok, true);
    const shown = await status();
    assert.ok(!JSON.stringify(shown).includes(TOKEN));
    assert.deepEqual([shown.on, shown.bot, shown.hosts[0].connected], [true, false, true]);
    assert.equal(shown.remote?.projectPath, "team/sub/app");
    await post("/git bot on");
    assert.equal((await status()).bot, true);

    fake.failNext(new GitHostError("GitLab HTTP 401", 401));
    const refused = await post("/git gitlab glpat-refused-000");
    assert.equal(refused.ok, false);
    assert.equal(refused.status.hosts[0].connected, true, "status alone cannot tell");
    assert.ok(!JSON.stringify(refused).includes("glpat-refused-000"));

    const api = await post("/git gitlab glpat-api-secret-999");
    assert.ok(api.reply.includes("connected as @alice (https://gitlab.com)"), api.reply);
    assert.ok(!JSON.stringify(api).includes("glpat-api-secret-999"));
    assert.equal(api.status.hosts[0].connected, true);

    assert.ok(
      (await run("/git disconnect gitlab")).includes("disconnected"),
      "disconnect forgets the host",
    );
    assert.equal(git.status().hosts[0].connected, false);
    assert.equal(await git.resolve("git@git.corp.local:team/sub/app.git"), null);
    assert.equal(await run("/git disconnect gitlab"), "gitlab: not connected");
  } finally {
    await srv.close();
  }
});

test("test_git_is_not_available_on_a_company_server_neither_its_api_nor_its_command", async () => {
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const key = users.add("admin", { admin: true });
  const comp = companyApp(users, new FakeBrain());
  const srv = await startServer(comp.app);
  try {
    const res = await fetch(`${srv.url}/api/git`, { headers: { authorization: `Bearer ${key}` } });
    assert.equal(res.status, 404);
    const out: string[] = [];
    await comp.projects.shownTo("admin").commands.run("/git", {
      ...WEB_OWNER_CALL,
      say: async (reply: string): Promise<void> => void out.push(reply),
    });
    assert.ok(/not available/i.test(out.join("\n")));
  } finally {
    await srv.close();
  }
});

test("test_the_features_api_shows_the_branch_and_open_request_of_a_feature_whose_shipping_was_retried", async () => {
  const dir = temporaryFolder();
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
      sessionId: "s1",
      text: "",
      structured: {
        tasks: [
          {
            id: "t1",
            role: "software-engineer",
            instruction: "edit",
            dependsOn: [],
            files: ["a.txt"],
          },
        ],
      },
    }),
    newBrainResult({
      sessionId: "s2",
      text: "",
      structured: { status: "changed", summary: "done", branch: "", files: ["a.txt"] },
    }),
  );

  const { app, project } = personalApp(dir, brain, { repo, git });
  const srv = await startServer(app);
  try {
    const fid = await project.orch.startFeature("Ship API test");
    await project.orch.waitIdle();
    writeFileSync(path.join(project.orch.shipping.dir(fid), "a.txt"), "hello\n", "utf-8");
    fakeHost.failNext(new GitHostError("GitLab HTTP 401", 401));
    await project.orch.decide(fid, true);
    await project.orch.waitIdle();

    const say = async (cmd: string): Promise<string> => {
      const out: string[] = [];
      await project.commands.run(cmd, {
        ...WEB_OWNER_CALL,
        say: async (reply: string): Promise<void> => void out.push(reply),
      });
      return out.join("\n");
    };
    const failed = await say("/git");
    assert.ok(failed.includes("active MR/PR features:"), failed);
    assert.ok(failed.includes(`- ${fid} (ship_failed): GitLab HTTP 401`), failed);

    assert.equal(await say("/retry"), `feature ${fid} goes on`);
    await project.orch.waitIdle();

    const res = await fetch(`${srv.url}/api/features`);
    assert.equal(res.status, 200);
    const list = (await res.json()) as FeatureSummary[];
    const item = list.find((f) => f.id === fid);
    assert.ok(item);
    assert.equal(item.state, "waiting_merge");
    assert.ok(item.branch?.startsWith(`luxebots/${fid}-`));
    assert.equal(item.mergeRequest?.number, 1);
    assert.equal(item.mergeRequest?.provider, "gitlab");
    assert.equal(item.mergeRequest?.state, "open");

    assert.equal(
      await say(`/fix ${fid}`),
      "/fix failed: nothing is wrong with !1: say what to fix",
      "a fix says why it cannot start: nothing is wrong, or the host does not answer",
    );
    assert.equal(await say("/fix"), "usage: /fix <feature> [<what to fix>]");
    const { health } = fakeHost;
    fakeHost.health = async (): Promise<never> => {
      throw new GitHostError("GitLab HTTP 502: gateway", 502);
    };
    const refused = await fetch(`${srv.url}/api/features/${fid}/fix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "" }),
    });
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: "GitLab HTTP 502: gateway" });
    fakeHost.health = health;

    const open = await say("/git");
    assert.ok(open.includes(`- ${fid} (waiting_merge): !1 `), open);
  } finally {
    await srv.close();
  }
});
