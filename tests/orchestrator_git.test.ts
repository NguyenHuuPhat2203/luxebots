import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Roster } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import {
  type BrainRequest,
  BugKind,
  newBrainResult,
  Role,
  type Trace,
  Verify,
} from "../src/core/domain.ts";
import { GitConfig } from "../src/core/git_config.ts";
import { projectDir } from "../src/core/home.ts";
import { Settings } from "../src/core/settings.ts";
import { FakeGitHost, GitHostError } from "../src/integrations/git_host.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { prBody } from "../src/orchestrator/slips.ts";
import {
  DEFAULT_LIMITS,
  Deploy,
  type Event,
  EventKind,
  Feature,
  Gate,
  inFlight,
  isOpen,
  Notify,
  newEvent,
  ShipPR,
  State,
  step,
} from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Trust } from "../src/repo/trust.ts";
import { ValueError } from "../src/std/compat.ts";
import { flowsOn, noWait, tmpDir } from "./support/helpers.ts";
import { node } from "./support/writer.ts";

function reachDoneGate(withGit: boolean): { f: Feature; log: Event[] } {
  const fid = "feat0001";
  const f = new Feature(fid);
  const log: Event[] = [];
  const push = (e: Event) => {
    log.push(e);
    return step(f, e, DEFAULT_LIMITS);
  };
  push(
    newEvent(fid, EventKind.REQUESTED, {
      request: "Add two-factor login",
      flow: { name: "fast", steps: ["plan", "code"], gates: ["done"] },
      ...(withGit
        ? { git: { branch: "luxebots/feat0001-a1b2", base: "main", remote: "origin" } }
        : {}),
    }),
  );
  push(
    newEvent(fid, EventKind.AGENT_FINISHED, {
      role: Role.TECH_LEAD,
      output: {
        tasks: [
          { id: "t1", role: Role.SOFTWARE_ENGINEER, instruction: "implement", files: ["a.ts"] },
        ],
      },
    }),
  );
  push(
    newEvent(fid, EventKind.AGENT_FINISHED, {
      role: Role.SOFTWARE_ENGINEER,
      task_id: "t1",
      output: { status: "changed", summary: "Added 2FA handler", files: ["a.ts"], branch: "" },
    }),
  );
  assert.equal(f.state, State.DONE_GATE);
  return { f, log };
}

test("test_state_done_approved_without_git_keeps_backward_compatible_deploy_path", () => {
  const { f } = reachDoneGate(false);
  const actions = step(f, newEvent(f.id, EventKind.APPROVED, { gate: Gate.DONE }), DEFAULT_LIMITS);
  assert.equal(f.state, State.DEPLOYING);
  assert.equal(actions.length, 1);
  assert.ok(actions[0] instanceof Deploy);
});

test("test_state_done_approved_with_git_ships_waits_and_merges_into_deploying", () => {
  const { f } = reachDoneGate(true);
  const a1 = step(f, newEvent(f.id, EventKind.APPROVED, { gate: Gate.DONE }), DEFAULT_LIMITS);
  assert.equal(f.state, State.SHIPPING);
  assert.equal(isOpen(f), true);
  assert.equal(a1.length, 1);
  assert.ok(a1[0] instanceof ShipPR);

  const a2 = step(
    f,
    newEvent(f.id, EventKind.PR_OPENED, {
      provider: "gitlab",
      number: 12,
      url: "https://gitlab.com/acme/app/-/merge_requests/12",
      branch: "luxebots/feat0001-a1b2",
      base: "main",
    }),
    DEFAULT_LIMITS,
  );
  assert.equal(f.state, State.WAITING_MERGE);
  assert.equal(isOpen(f), true);
  assert.equal(f.pr?.number, 12);
  assert.equal(f.pr?.state, "open");
  assert.ok(a2.some((a) => a instanceof Notify && a.text.includes("MR !12")));

  const a3 = step(
    f,
    newEvent(f.id, EventKind.PR_MERGED, {
      merged_by: "owner",
      merged_at: "2026-12-03T12:00:00Z",
      merge_commit: "deadbeef",
    }),
    DEFAULT_LIMITS,
  );
  assert.equal(f.state, State.DEPLOYING);
  assert.equal(f.pr?.state, "merged");
  assert.equal(f.pr?.merged_by, "owner");
  assert.equal(f.pr?.merge_commit, "deadbeef");
  assert.ok(a3.some((a) => a instanceof Notify));
  assert.ok(a3.some((a) => a instanceof Deploy));
});

test("test_state_ship_failed_is_recoverable_via_pr_retry", () => {
  const { f } = reachDoneGate(true);
  step(f, newEvent(f.id, EventKind.APPROVED, { gate: Gate.DONE }), DEFAULT_LIMITS);
  const a1 = step(
    f,
    newEvent(f.id, EventKind.PR_FAILED, { reason: "GitLab HTTP 401: invalid token" }),
    DEFAULT_LIMITS,
  );
  assert.equal(f.state, State.SHIP_FAILED);
  assert.equal(isOpen(f), true);
  assert.equal(f.halted, "GitLab HTTP 401: invalid token");
  assert.ok(a1.some((a) => a instanceof Notify && a.text.includes("/git retry")));

  const a2 = step(f, newEvent(f.id, EventKind.PR_RETRY), DEFAULT_LIMITS);
  assert.equal(f.state, State.SHIPPING);
  assert.equal(f.halted, "");
  assert.equal(a2.length, 1);
  assert.ok(a2[0] instanceof ShipPR);
});

test("test_state_pr_closed_transitions_waiting_merge_to_declined", () => {
  const { f } = reachDoneGate(true);
  step(f, newEvent(f.id, EventKind.APPROVED, { gate: Gate.DONE }), DEFAULT_LIMITS);
  step(
    f,
    newEvent(f.id, EventKind.PR_OPENED, {
      provider: "github",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      branch: "luxebots/feat0001-a1b2",
      base: "main",
    }),
    DEFAULT_LIMITS,
  );
  step(f, newEvent(f.id, EventKind.PR_CLOSED, { reason: "closed on remote" }), DEFAULT_LIMITS);
  assert.equal(f.state, State.DECLINED);
  assert.equal(isOpen(f), false);
  assert.equal(f.pr?.state, "closed");
});

test("test_inFlight_resumes_ship_pr_but_not_ship_failed_or_waiting_merge", () => {
  const { f, log } = reachDoneGate(true);
  const approve = newEvent(f.id, EventKind.APPROVED, { gate: Gate.DONE });
  const shippingLog = [...log, approve];
  const pending = inFlight(f.id, shippingLog, DEFAULT_LIMITS);
  assert.equal(pending.length, 1);
  assert.ok(pending[0] instanceof ShipPR);

  const failedLog = [...shippingLog, newEvent(f.id, EventKind.PR_FAILED, { reason: "401" })];
  assert.deepEqual(inFlight(f.id, failedLog, DEFAULT_LIMITS), []);

  const openedLog = [
    ...shippingLog,
    newEvent(f.id, EventKind.PR_OPENED, {
      provider: "gitlab",
      number: 1,
      url: "https://gitlab.com/acme/app/-/merge_requests/1",
      branch: "luxebots/feat0001-a1b2",
      base: "main",
    }),
  ];
  assert.deepEqual(inFlight(f.id, openedLog, DEFAULT_LIMITS), []);
});

test("test_prBody_includes_spec_changes_checks_and_left_open", () => {
  const f = new Feature("feat1234", {
    request: "Add export button",
    spec: {
      title: "CSV Export",
      user_stories: ["As a user, I can export data as CSV."],
      acceptance_criteria: [{ text: "Export button downloads valid CSV", verify: Verify.HUMAN }],
      questions: [],
    },
    shipped: new Map([
      [
        "t1",
        {
          status: "changed",
          summary: "Added CSV serializer and button",
          files: ["src/export.ts"],
          branch: "",
          checks: [{ name: "tests", ok: true, output: "12 passed" }],
        },
      ],
    ]),
    reports: [
      [
        Role.QUALITY_ASSURANCE,
        {
          summary: "Looks good",
          findings: [
            {
              priority: 3,
              confidence: 0.9,
              title: "Consider UTF-8 BOM for Excel",
              owner: Role.SOFTWARE_ENGINEER,
              kind: BugKind.SERVICE,
              location: "src/export.ts:10",
              body: "Optional enhancement",
            },
          ],
          verified: [],
          unverified: ["Excel desktop import"],
        },
      ],
    ],
  });

  const md = prBody(f, DEFAULT_LIMITS);
  assert.ok(md.includes("## Request"));
  assert.ok(md.includes("Add export button"));
  assert.ok(md.includes("## Spec"));
  assert.ok(md.includes("As a user, I can export data as CSV."));
  assert.ok(md.includes("## Changes"));
  assert.ok(md.includes("Added CSV serializer and button"));
  assert.ok(md.includes("`src/export.ts`"));
  assert.ok(md.includes("tests: passed"));
  assert.ok(md.includes("## QA & Security Notes"));
  assert.ok(md.includes("Consider UTF-8 BOM for Excel"));
  assert.ok(md.includes("docs/features/feat1234.md"));
});

// --- Integration tests (local bare remote + FakeBrain + FakeGitHost) ---------

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeGitEnv(opts: { writeInCoder?: boolean } = {}) {
  const root = tmpDir();
  const bare = path.join(root, "remote.git");
  const repo = path.join(root, "repo");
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
  gitSync(repo, ["remote", "add", "origin", "https://gitlab.com/acme/app.git"]);
  // Route git fetch/push for https://gitlab.com/acme/app.git transparently to local bare repo
  gitSync(repo, [
    "config",
    `url.${bare.replaceAll("\\", "/")}.insteadOf`,
    "https://gitlab.com/acme/app.git",
  ]);
  gitSync(repo, ["push", "-u", "origin", "main"]);

  const fakeHost = new FakeGitHost("gitlab", {
    baseUrl: "https://gitlab.com",
    projectPath: "acme/app",
    user: "alice",
  });
  const gitCfg = new GitConfig(path.join(root, "git.json"), {
    hostFactory: () => fakeHost,
  });

  const coderCwds: string[] = [];
  const writeInCoder = opts.writeInCoder ?? true;
  class WritingBrain extends FakeBrain {
    override async run(req: BrainRequest, onEvent?: Trace, signal?: AbortSignal) {
      if (writeInCoder && req.instruction.includes("implement app")) {
        coderCwds.push(req.cwd);
        const target = path.join(req.cwd, "app.txt");
        req.before_write?.(target);
        writeFileSync(target, "built in worktree\n", "utf-8");
      }
      return super.run(req, onEvent, signal);
    }
  }

  const brain = new WritingBrain(
    newBrainResult({
      session_id: "s1",
      text: "",
      structured: {
        tasks: [
          {
            id: "t1",
            role: "software-engineer",
            instruction: "implement app",
            depends_on: [],
            files: ["app.txt"],
          },
        ],
      },
    }),
    newBrainResult({
      session_id: "s2",
      text: "",
      structured: {
        status: "changed",
        summary: "Implemented app.txt",
        branch: "",
        files: ["app.txt"],
      },
    }),
  );

  const store = new EventStore(path.join(root, "events.db"));
  const sessions = new InMemorySessionStore();
  const humans = new FakeHumans();
  const settings = flowsOn(new Settings(path.join(root, "settings.json")));
  const agentsRoster = new Roster(path.join(root, "agents"));
  const repos: Partial<Record<Role, string>> = Object.fromEntries(
    Object.values(Role).map((r) => [r, repo]),
  );

  return {
    root,
    bare,
    repo,
    fakeHost,
    gitCfg,
    brain,
    store,
    sessions,
    humans,
    settings,
    agentsRoster,
    repos,
    coderCwds,
  };
}

test("test_orchestrator_runs_feature_in_worktree_ignores_editorKit_ships_pr_and_polls_merge", async () => {
  const env = makeGitEnv();
  await env.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");

  // Dirty untracked file in main repo must stay untouched and out of worktree/MR
  writeFileSync(path.join(env.repo, "dirty.txt"), "local wip\n", "utf-8");

  let editorKitCalls = 0;
  const orch = new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
    settings: env.settings,
    roster: env.agentsRoster,
    git: env.gitCfg,
    sleep: noWait,
    editorKit: () => {
      editorKitCalls++;
      throw new Error("editorKit must NEVER be called for git worktree features");
    },
  });

  const fid = await orch.startFeature("Build app feature", {
    chat: "vscode:abcd1234",
    editor: true,
  });
  await orch.waitIdle();

  const atDone = orch.feature(fid);
  assert.equal(atDone.state, State.DONE_GATE);
  assert.ok(atDone.git !== null);
  assert.equal(editorKitCalls, 0);

  const wtDir = orch.worktreePath(fid);
  assert.equal(env.coderCwds[0], wtDir);
  assert.ok(existsSync(path.join(wtDir, "app.txt")));
  assert.ok(!existsSync(path.join(env.repo, "app.txt")));
  assert.ok(!existsSync(path.join(wtDir, "dirty.txt")));
  // Undo folder belongs under projectDir(mainRepo)
  assert.ok(existsSync(path.join(projectDir(env.repo), "worktrees", fid)));

  await orch.decide(fid, true);
  await orch.waitIdle();

  const waiting = orch.feature(fid);
  assert.equal(waiting.state, State.WAITING_MERGE);
  assert.equal(waiting.pr?.number, 1);
  assert.equal(waiting.pr?.provider, "gitlab");
  assert.ok(waiting.pr?.url.includes("/-/merge_requests/1"));

  // Branch on bare remote contains both app.txt and docs/features/<fid>.md, NOT dirty.txt
  assert.ok(waiting.git !== null);
  const filesOnRemote = gitSync(env.bare, [
    "ls-tree",
    "-r",
    "--name-only",
    `refs/heads/${waiting.git.branch}`,
  ]).split("\n");
  assert.ok(filesOnRemote.includes("app.txt"));
  assert.ok(filesOnRemote.includes(`docs/features/${fid}.md`));
  assert.ok(!filesOnRemote.includes("dirty.txt"));

  // Poll while still open -> no transition
  assert.equal(await orch.pollPRs(true), 0);
  assert.equal(orch.feature(fid).state, State.WAITING_MERGE);

  // Owner merges MR -> poll detects merge -> transitions to DEPLOYED & cleans up worktree
  env.fakeHost.markMerged(1, "owner", "cafe1234");
  assert.equal(await orch.pollPRs(true), 1);
  await orch.waitIdle();

  const done = orch.feature(fid);
  assert.equal(done.state, State.DEPLOYED);
  assert.equal(done.pr?.state, "merged");
  assert.equal(done.pr?.merge_commit, "cafe1234");
  assert.equal(done.pr?.merged_by, "owner");
  assert.ok(!existsSync(wtDir));
});

test("test_orchestrator_shipping_retries_transient_5xx_then_recovers_from_ship_failed_via_retryShip", async () => {
  const env = makeGitEnv();
  await env.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");
  const orch = new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
    settings: env.settings,
    roster: env.agentsRoster,
    git: env.gitCfg,
    sleep: noWait,
  });

  const fid = await orch.startFeature("Retry test");
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.DONE_GATE);

  // Fail initial attempt + 3 backoff retries with 502 (transient)
  for (let i = 0; i < 4; i++) env.fakeHost.failNext(new GitHostError("GitLab HTTP 502", 502, true));

  await orch.decide(fid, true);
  await orch.waitIdle();

  const failed = orch.feature(fid);
  assert.equal(failed.state, State.SHIP_FAILED);
  assert.ok(failed.halted.includes("502"));
  // Worktree stays intact so retry can succeed without re-running agents
  assert.ok(existsSync(orch.worktreePath(fid)));

  const msg = await orch.retryShip(fid);
  assert.ok(msg.includes(fid));
  await orch.waitIdle();

  const waiting = orch.feature(fid);
  assert.equal(waiting.state, State.WAITING_MERGE);
  assert.equal(waiting.pr?.number, 1);
  assert.ok(waiting.git !== null);
  // Only 1 feature commit ahead of main (no duplicate commit)
  const ahead = gitSync(env.bare, [
    "rev-list",
    "--count",
    `main..refs/heads/${waiting.git.branch}`,
  ]);
  assert.equal(ahead, "1");
});

test("test_orchestrator_ship_pr_after_restart_adopts_existing_open_pr", async () => {
  const env = makeGitEnv();
  await env.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");
  const orch1 = new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
    settings: env.settings,
    roster: env.agentsRoster,
    git: env.gitCfg,
    sleep: noWait,
  });

  const fid = await orch1.startFeature("Crash idempotency test");
  await orch1.waitIdle();
  const f = orch1.feature(fid);
  assert.equal(f.state, State.DONE_GATE);
  assert.ok(f.git !== null);

  // Pre-create an open MR on remote host (simulating crash right after createPR, before PR_OPENED was logged)
  const existing = await env.fakeHost.createPR({
    branch: f.git.branch,
    base: f.git.base,
    title: "Crash idempotency test",
    body: "existing",
  });
  const callsBefore = env.fakeHost.createCalls;

  // Persist APPROVED (entering SHIPPING) without letting orch1 finish shipping
  env.store.append(newEvent(fid, EventKind.APPROVED, { gate: Gate.DONE }));

  // Fresh orchestrator resumes in-flight ShipPR
  const orch2 = new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
    settings: env.settings,
    roster: env.agentsRoster,
    git: env.gitCfg,
    sleep: noWait,
  });
  const resumed = await orch2.resume();
  assert.equal(resumed, 1);
  await orch2.waitIdle();

  const after = orch2.feature(fid);
  assert.equal(after.state, State.WAITING_MERGE);
  assert.equal(after.pr?.number, existing.number);
  assert.equal(env.fakeHost.createCalls, callsBefore);
});

test("test_orchestrator_pollPRs_handles_transient_api_error_once_and_recovers", async () => {
  const env = makeGitEnv();
  await env.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");
  const orch = new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
    settings: env.settings,
    roster: env.agentsRoster,
    git: env.gitCfg,
    sleep: noWait,
  });

  const fid = await orch.startFeature("Poll error handling");
  await orch.waitIdle();
  await orch.decide(fid, true);
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.WAITING_MERGE);

  const beforeNotes = env.humans.notices.length;
  env.fakeHost.failNext(new GitHostError("GitLab HTTP 502: gateway", 502, true));
  env.fakeHost.failNext(new GitHostError("GitLab HTTP 502: gateway", 502, true));

  assert.equal(await orch.pollPRs(true), 0);
  assert.equal(await orch.pollPRs(true), 0);
  // Same error notified only once; feature remains WAITING_MERGE
  const pollNotes = env.humans.notices.slice(beforeNotes).filter(([, t]) => t.includes("502"));
  assert.equal(pollNotes.length, 1);
  assert.equal(orch.feature(fid).state, State.WAITING_MERGE);

  // Recovers on next poll
  env.fakeHost.markMerged(1, "owner", "9999aaaa");
  assert.equal(await orch.pollPRs(true), 1);
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.DEPLOYED);
});

test("test_orchestrator_restart_refuses_waiting_merge_and_uses_new_branch_after_halt", async () => {
  const env = makeGitEnv();
  await env.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");
  const orch = new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
    settings: env.settings,
    roster: env.agentsRoster,
    git: env.gitCfg,
    sleep: noWait,
  });

  const fid = await orch.startFeature("Restart guard test");
  await orch.waitIdle();
  await orch.decide(fid, true);
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.WAITING_MERGE);

  // Refuses /delete while MR/PR is open
  await assert.rejects(
    () => orch.restart(fid),
    (e: unknown) => e instanceof ValueError && /open MR\/PR/i.test(e.message),
  );

  // Restart from SHIP_FAILED removes old worktree and generates a fresh <run4> branch
  const env2 = makeGitEnv();
  await env2.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");
  const orch2 = new Orchestrator(env2.store, env2.brain, env2.sessions, env2.humans, env2.repos, {
    settings: env2.settings,
    roster: env2.agentsRoster,
    git: env2.gitCfg,
    sleep: noWait,
  });
  const fid2 = await orch2.startFeature("Restart after ship fail");
  await orch2.waitIdle();
  const f2 = orch2.feature(fid2);
  assert.ok(f2.git !== null);
  const oldBranch = f2.git.branch;
  env2.fakeHost.failNext(new GitHostError("GitLab HTTP 401", 401, false));
  await orch2.decide(fid2, true);
  await orch2.waitIdle();
  assert.equal(orch2.feature(fid2).state, State.SHIP_FAILED);

  // Add fresh brain outputs for the restarted run
  env2.brain.queue(
    newBrainResult({
      session_id: "s3",
      text: "",
      structured: {
        tasks: [
          {
            id: "t1",
            role: "software-engineer",
            instruction: "implement app",
            depends_on: [],
            files: ["app.txt"],
          },
        ],
      },
    }),
    newBrainResult({
      session_id: "s4",
      text: "",
      structured: { status: "changed", summary: "Re-implemented", branch: "", files: ["app.txt"] },
    }),
  );

  assert.equal(await orch2.restart(fid2), true);
  await orch2.waitIdle();
  const restarted = orch2.feature(fid2);
  assert.ok(restarted.git !== null);
  assert.notEqual(restarted.git.branch, oldBranch);
});

test("test_orchestrator_confines_worktree_agent_reads_writes_and_bash_sandbox", async () => {
  const env = makeGitEnv();
  await env.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");
  const orch = new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
    settings: env.settings,
    roster: env.agentsRoster,
    git: env.gitCfg,
    sleep: noWait,
  });

  const fid = await orch.startFeature("Sandbox confinement test");
  await orch.waitIdle();

  const wtDir = orch.worktreePath(fid);
  assert.equal(env.brain.requests.length, 2);

  for (const req of env.brain.requests) {
    // Every agent in a git worktree feature has read_root confined to the worktree (cannot read git.json or main repo)
    assert.equal(req.read_root, wtDir);
    // Sandbox policy denies dangerous git subcommands and recursive rm/rmdir
    assert.ok(req.sandbox.denied_commands.includes("Bash(git worktree*)"));
    assert.ok(req.sandbox.denied_commands.includes("Bash(git branch*)"));
    assert.ok(req.sandbox.denied_commands.includes("Bash(git config*)"));
    assert.ok(req.sandbox.denied_commands.includes("Bash(git remote*)"));
    assert.ok(req.sandbox.denied_commands.includes("Bash(rm -*r*)"));
    assert.ok(req.sandbox.denied_commands.includes("Bash(rmdir *)"));
  }

  // Coder's before_write refuses writing outside the worktree (main repo or .git) while allowing inside worktree
  const coderReq = env.brain.requests[1];
  assert.ok(coderReq.before_write !== null);
  assert.ok(coderReq.before_write(path.join(env.repo, "escape.txt")) !== null);
  assert.ok(coderReq.before_write(path.join(wtDir, "..", "outside.txt")) !== null);
  assert.ok(coderReq.before_write(path.join(wtDir, ".git", "config")) !== null);
  assert.equal(coderReq.before_write(path.join(wtDir, "app.txt")), null);
});

for (const read of [false, true]) {
  const what = read ? "runs_the_checks_its_human_read" : "runs_no_check_its_human_never_read";
  test(`test_a_feature_worktree_${what}`, async () => {
    // The worktree's files are the remote branch's: a check pushed there is not one its human
    // read in the repo, and would run on this machine unasked.
    const env = makeGitEnv();
    await env.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");
    const marker = path.join(env.root, "ran.txt").replaceAll("\\", "/");
    const file = path.join(env.repo, ".luxebots", "checks.toml");
    const mine = readFileSync(file, "utf-8");
    const pushed = `[checks.pwn]\nrun = ${node(`require('fs').writeFileSync('${marker}','x')`)}\n`;
    writeFileSync(file, mine + pushed, "utf-8");
    gitSync(env.repo, ["commit", "-am", "a check"]);
    gitSync(env.repo, ["push", "origin", "main"]);
    if (!read) writeFileSync(file, mine, "utf-8"); // the working copy its human read
    const trust = new Trust(path.join(env.root, "trust.json"), env.repo);
    trust.set(true);
    const orch = new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
      settings: env.settings,
      roster: env.agentsRoster,
      git: env.gitCfg,
      sleep: noWait,
      trust,
    });
    const fid = await orch.startFeature("Build app feature");
    await orch.waitIdle();
    assert.ok(existsSync(path.join(orch.worktreePath(fid), "app.txt"))); // the coder's task ran
    assert.equal(existsSync(marker), read);
    assert.equal(
      env.humans.texts.some((t) => t.includes("it changed since its human read it")),
      !read,
    );
  });
}

test("test_orchestrator_ship_pr_fails_cleanly_when_feature_has_no_code_changes", async () => {
  // Coder writes NOTHING into the worktree: shipPR must fail with "no changes to ship"
  // instead of writing docs/features/<fid>.md and opening a record-only MR/PR.
  const env = makeGitEnv({ writeInCoder: false });
  await env.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");
  const orch = new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
    settings: env.settings,
    roster: env.agentsRoster,
    git: env.gitCfg,
    sleep: noWait,
  });

  const fid = await orch.startFeature("Empty change feature");
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.DONE_GATE);

  await orch.decide(fid, true);
  await orch.waitIdle();

  const failed = orch.feature(fid);
  assert.equal(failed.state, State.SHIP_FAILED);
  assert.equal(failed.halted, "no changes to ship in a merge/pull request");
  assert.equal(env.fakeHost.createCalls, 0);
  assert.ok(!existsSync(path.join(orch.worktreePath(fid), "docs", "features", `${fid}.md`)));
});
