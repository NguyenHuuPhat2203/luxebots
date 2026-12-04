import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { record } from "../src/orchestrator/record.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { commitText } from "../src/orchestrator/ship.ts";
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
import { SEALER } from "./support/sealer.ts";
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

const approveDone = (f: Feature) =>
  step(f, newEvent(f.id, EventKind.APPROVED, { gate: Gate.DONE }), DEFAULT_LIMITS);

const opened = (f: Feature) =>
  step(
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

/** A feature that waits for the merge of its request. */
function waitingMerge(): Feature {
  const { f } = reachDoneGate(true);
  approveDone(f);
  opened(f);
  return f;
}

const MERGED = {
  merged_by: "owner",
  merged_at: "2026-12-03T12:00:00Z",
  merge_commit: "deadbeef",
};

test("test_state_done_approved_without_git_goes_straight_to_deploying", () => {
  const { f } = reachDoneGate(false);
  const actions = approveDone(f);
  assert.equal(f.state, State.DEPLOYING);
  assert.equal(actions.length, 1);
  assert.ok(actions[0] instanceof Deploy);
});

test("test_state_done_approved_with_git_ships_the_feature", () => {
  const { f } = reachDoneGate(true);
  const actions = approveDone(f);
  assert.equal(f.state, State.SHIPPING);
  assert.equal(isOpen(f), true);
  assert.equal(actions.length, 1);
  assert.ok(actions[0] instanceof ShipPR);
});

test("test_state_an_opened_request_makes_the_feature_wait_for_its_merge", () => {
  const { f } = reachDoneGate(true);
  approveDone(f);
  const actions = opened(f);
  assert.equal(f.state, State.WAITING_MERGE);
  assert.equal(isOpen(f), true);
  assert.equal(f.pr?.number, 12);
  assert.equal(f.pr?.state, "open");
  assert.ok(actions.some((a) => a instanceof Notify && a.text.includes("MR !12")));
});

test("test_state_a_merged_request_sends_the_feature_to_deploying", () => {
  const f = waitingMerge();
  const actions = step(f, newEvent(f.id, EventKind.PR_MERGED, MERGED), DEFAULT_LIMITS);
  assert.equal(f.state, State.DEPLOYING);
  assert.ok(actions.some((a) => a instanceof Notify));
  assert.ok(actions.some((a) => a instanceof Deploy));
});

test("test_state_a_merged_request_keeps_who_merged_it_and_the_merge_commit", () => {
  const f = waitingMerge();
  step(f, newEvent(f.id, EventKind.PR_MERGED, MERGED), DEFAULT_LIMITS);
  assert.equal(f.pr?.state, "merged");
  assert.equal(f.pr?.merged_by, "owner");
  assert.equal(f.pr?.merge_commit, "deadbeef");
});

test("test_state_a_failed_ship_waits_for_a_human_with_its_reason_and_the_retry_command", () => {
  const { f } = reachDoneGate(true);
  approveDone(f);
  const actions = step(
    f,
    newEvent(f.id, EventKind.PR_FAILED, { reason: "GitLab HTTP 401: invalid token" }),
    DEFAULT_LIMITS,
  );
  assert.equal(f.state, State.SHIP_FAILED);
  assert.equal(isOpen(f), true);
  assert.equal(f.halted, "GitLab HTTP 401: invalid token");
  assert.ok(actions.some((a) => a instanceof Notify && a.text.includes("/git retry")));
});

test("test_state_a_retry_of_a_failed_ship_ships_again", () => {
  const { f } = reachDoneGate(true);
  approveDone(f);
  step(f, newEvent(f.id, EventKind.PR_FAILED, { reason: "401" }), DEFAULT_LIMITS);
  const actions = step(f, newEvent(f.id, EventKind.PR_RETRY), DEFAULT_LIMITS);
  assert.equal(f.state, State.SHIPPING);
  assert.equal(f.halted, "");
  assert.equal(actions.length, 1);
  assert.ok(actions[0] instanceof ShipPR);
});

test("test_state_a_request_closed_on_the_host_declines_the_feature", () => {
  const { f } = reachDoneGate(true);
  approveDone(f);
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

/** The log of a feature that was approved at its done gate and is shipping. */
function shippingLog() {
  const { f, log } = reachDoneGate(true);
  return { f, log: [...log, newEvent(f.id, EventKind.APPROVED, { gate: Gate.DONE })] };
}

test("test_inFlight_resumes_a_ship_that_was_cut_off", () => {
  const { f, log } = shippingLog();
  const pending = inFlight(f.id, log, DEFAULT_LIMITS);
  assert.equal(pending.length, 1);
  assert.ok(pending[0] instanceof ShipPR);
});

test("test_inFlight_leaves_a_failed_ship_to_its_human", () => {
  const { f, log } = shippingLog();
  const failed = [...log, newEvent(f.id, EventKind.PR_FAILED, { reason: "401" })];
  assert.deepEqual(inFlight(f.id, failed, DEFAULT_LIMITS), []);
});

test("test_inFlight_leaves_a_feature_waiting_for_its_merge_alone", () => {
  const { f, log } = shippingLog();
  const waiting = [
    ...log,
    newEvent(f.id, EventKind.PR_OPENED, {
      provider: "gitlab",
      number: 1,
      url: "https://gitlab.com/acme/app/-/merge_requests/1",
      branch: "luxebots/feat0001-a1b2",
      base: "main",
    }),
  ];
  assert.deepEqual(inFlight(f.id, waiting, DEFAULT_LIMITS), []);
});

/** A feature with a spec, a shipped change with a green check and a QA report. */
function featureWithReports(): Feature {
  return new Feature("feat1234", {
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
}

test("test_prBody_starts_with_the_request", () => {
  const md = prBody(featureWithReports(), DEFAULT_LIMITS);
  assert.ok(md.includes("## Request"));
  assert.ok(md.includes("Add export button"));
});

test("test_prBody_lists_the_specs_user_stories", () => {
  const md = prBody(featureWithReports(), DEFAULT_LIMITS);
  assert.ok(md.includes("## Spec"));
  assert.ok(md.includes("As a user, I can export data as CSV."));
});

test("test_prBody_lists_each_change_with_its_files_and_checks", () => {
  const md = prBody(featureWithReports(), DEFAULT_LIMITS);
  assert.ok(md.includes("## Changes"));
  assert.ok(md.includes("Added CSV serializer and button"));
  assert.ok(md.includes("`src/export.ts`"));
  assert.ok(md.includes("tests passed"));
});

test("test_prBody_carries_the_qa_findings_left_open", () => {
  const md = prBody(featureWithReports(), DEFAULT_LIMITS);
  assert.ok(md.includes("## QA & Security Notes"));
  assert.ok(md.includes("Consider UTF-8 BOM for Excel"));
});

test("test_prBody_names_the_record_the_feature_leaves_in_its_repo", () => {
  assert.ok(prBody(featureWithReports(), DEFAULT_LIMITS).includes("docs/features/feat1234.md"));
});

test("test_prBody_names_each_check_and_what_it_said_but_never_its_output", () => {
  const f = new Feature("feat1234", {
    request: "Add export button",
    shipped: new Map([
      [
        "t1",
        {
          status: "changed",
          summary: "Added CSV serializer",
          files: ["src/export.ts"],
          branch: "",
          checks: [
            { name: "tests", ok: false, output: "AssertionError: leaked line" },
            { name: "lint", ok: null, output: "could not start" },
            { name: "types", ok: true, output: "0 errors" },
          ],
        },
      ],
    ]),
  });
  const md = prBody(f, DEFAULT_LIMITS);
  assert.ok(md.includes("tests FAILED, lint not run, types passed"));
  for (const output of ["AssertionError", "leaked line", "could not start", "0 errors"]) {
    assert.ok(!md.includes(output), output);
  }
});

test("test_a_token_in_a_feature_request_is_redacted_in_the_pr_the_commit_and_the_record", () => {
  const f = new Feature("feat1234", {
    request: "Use glpat-abc123_X-y and ghp_Zk91 to call the API",
    shipped: new Map([
      [
        "t1",
        {
          status: "changed",
          summary: "Wired AKIAIOSFODNN7EXAMPLE into the client",
          files: [],
          branch: "",
          checks: undefined,
        },
      ],
    ]),
  });
  for (const text of [prBody(f, DEFAULT_LIMITS), commitText(f), record(f)]) {
    assert.ok(text.includes("[redacted]"), text);
    for (const token of ["glpat-abc123_X-y", "ghp_Zk91", "AKIAIOSFODNN7EXAMPLE"]) {
      assert.ok(!text.includes(token), `${token} in ${text}`);
    }
  }
});

// --- Integration tests (local bare remote + FakeBrain + FakeGitHost) ---------

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** `[git] setup` as a program on the PATH, run in the worktree: `code` is its script. */
const setupOf = (code: string) => `[git]\nsetup = ${JSON.stringify(["node", "-e", code])}\n`;

/** A setup that passes once the file `flag` exists. */
const setupPassingWith = (flag: string) =>
  setupOf(`process.exit(require('fs').existsSync('${flag}') ? 0 : 1)`);

/** A repo whose origin is a local bare repo standing in for gitlab.com/acme/app; `git`: more of its checks file, a `[git]` table. */
function makeGitEnv(opts: { writeInCoder?: boolean; git?: string } = {}) {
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
    `[flows.default]\nsteps = ["plan", "code"]\ngates = ["done"]\n${opts.git ?? ""}`,
    "utf-8",
  );
  writeFileSync(path.join(repo, "README.md"), "# demo\n", "utf-8");
  gitSync(repo, ["add", "-A"]);
  gitSync(repo, ["commit", "-m", "init"]);
  gitSync(repo, ["remote", "add", "origin", "https://gitlab.com/acme/app.git"]);
  gitSync(repo, ["push", bare, "main"]);

  // the host's git is the local bare repo: luxebots fetches and pushes there, never through the repo's config
  const fakeHost = new FakeGitHost("gitlab", {
    baseUrl: "https://gitlab.com",
    projectPath: "acme/app",
    user: "alice",
    gitUrl: bare,
  });
  const gitCfg = new GitConfig(path.join(root, "git.json"), {
    hosts: fakeHost.hosts(),
    sealer: SEALER,
  });

  const coderCwds: string[] = [];
  /** whether each coder run loads the repo's own settings (CLAUDE.md, `.claude/`) */
  const coderTrusted: boolean[] = [];
  const writeInCoder = opts.writeInCoder ?? true;
  class WritingBrain extends FakeBrain {
    override async run(req: BrainRequest, onEvent?: Trace, signal?: AbortSignal) {
      if (writeInCoder && req.instruction.includes("implement app")) {
        coderCwds.push(req.cwd);
        coderTrusted.push(req.trusted);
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
    coderTrusted,
  };
}

type GitEnv = ReturnType<typeof makeGitEnv>;

/** An orchestrator over the env, its GitLab connected (`git: null` in `opts`: one that knows no host). */
async function orchestrate(
  env: GitEnv,
  opts: Partial<NonNullable<ConstructorParameters<typeof Orchestrator>[5]>> = {},
): Promise<Orchestrator> {
  await env.gitCfg.connect("gitlab", "glpat-test-token", "https://gitlab.com");
  return new Orchestrator(env.store, env.brain, env.sessions, env.humans, env.repos, {
    settings: env.settings,
    roster: env.agentsRoster,
    git: env.gitCfg,
    sleep: noWait,
    ...opts,
  });
}

/** A feature taken to its done gate. */
async function atDoneGate(orch: Orchestrator, request = "Build app feature"): Promise<string> {
  const fid = await orch.startFeature(request);
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.DONE_GATE);
  return fid;
}

/** A feature taken from its request to its open request to merge. */
async function shipped(orch: Orchestrator, request = "Build app feature"): Promise<string> {
  const fid = await atDoneGate(orch, request);
  await orch.decide(fid, true);
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.WAITING_MERGE);
  return fid;
}

/** The marker `createWorktree` writes beside a worktree once it is set up. */
const markerOf = (orch: Orchestrator, fid: string) =>
  path.join(orch.shipping.root(), `${fid}.ready`);

/** What the features were told about a poll that failed. */
const pollNotices = (env: GitEnv) =>
  env.humans.notices.map(([, text]) => text).filter((t) => t.includes("could not poll MR/PR"));

test("test_a_feature_with_a_git_side_works_in_its_worktree_and_ends_deployed_once_its_request_is_merged", async () => {
  const env = makeGitEnv();

  // Dirty untracked file in main repo must stay untouched and out of worktree/MR
  writeFileSync(path.join(env.repo, "dirty.txt"), "local wip\n", "utf-8");

  let editorKitCalls = 0;
  const orch = await orchestrate(env, {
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

  const wtDir = orch.shipping.dir(fid);
  assert.equal(env.coderCwds[0], wtDir);
  assert.deepEqual(env.coderTrusted, [false]); // the branch's CLAUDE.md and .claude/ are not loaded
  assert.ok(existsSync(path.join(wtDir, "app.txt")));
  assert.ok(existsSync(markerOf(orch, fid)));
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
  assert.equal(waiting.pr?.ref, "!1");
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
  assert.equal(await orch.pollPRs({ force: true }), 0);
  assert.equal(orch.feature(fid).state, State.WAITING_MERGE);

  // Owner merges MR -> poll detects merge -> transitions to DEPLOYED & cleans up worktree
  env.fakeHost.markMerged(1, "owner", "cafe1234");
  assert.equal(await orch.pollPRs({ force: true }), 1);
  await orch.waitIdle();

  const done = orch.feature(fid);
  assert.equal(done.state, State.DEPLOYED);
  assert.equal(done.pr?.state, "merged");
  assert.equal(done.pr?.merge_commit, "cafe1234");
  assert.equal(done.pr?.merged_by, "owner");
  assert.ok(!existsSync(wtDir));
});

test("test_the_pushed_commit_has_the_feature_as_its_subject_and_a_body_line_for_each_task", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await shipped(orch);

  const branch = orch.feature(fid).git?.branch;
  const message = gitSync(env.bare, ["log", "-1", "--format=%B", `refs/heads/${branch}`]);
  assert.deepEqual(message.split("\n"), [
    `feat(${fid}): Build app feature`,
    "",
    "- t1: Implemented app.txt",
  ]);
});

test("test_a_ship_that_failed_on_the_host_is_shipped_again_by_retryShip_with_no_second_commit", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await atDoneGate(orch, "Retry test");

  // Fail initial attempt + 3 backoff retries with 502 (transient)
  for (let i = 0; i < 4; i++) env.fakeHost.failNext(new GitHostError("GitLab HTTP 502", 502));

  await orch.decide(fid, true);
  await orch.waitIdle();

  const failed = orch.feature(fid);
  assert.equal(failed.state, State.SHIP_FAILED);
  assert.ok(failed.halted.includes("502"));
  // Worktree stays intact so retry can succeed without re-running agents
  assert.ok(existsSync(orch.shipping.dir(fid)));

  await orch.retryShip(fid);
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

test("test_a_ship_cut_off_after_its_request_was_opened_adopts_that_request_on_the_next_start", async () => {
  const env = makeGitEnv();
  const orch1 = await orchestrate(env);
  const fid = await atDoneGate(orch1, "Crash idempotency test");
  const f = orch1.feature(fid);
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
  const orch2 = await orchestrate(env);
  const resumed = await orch2.resume();
  assert.equal(resumed, 1);
  await orch2.waitIdle();

  const after = orch2.feature(fid);
  assert.equal(after.state, State.WAITING_MERGE);
  assert.equal(after.pr?.number, existing.number);
  assert.equal(env.fakeHost.createCalls, callsBefore);
});

test("test_a_poll_that_failed_twice_the_same_way_tells_the_feature_once_and_the_next_poll_still_finds_the_merge", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await shipped(orch, "Poll error handling");

  const beforeNotes = env.humans.notices.length;
  env.fakeHost.failNext(new GitHostError("GitLab HTTP 502: gateway", 502));
  env.fakeHost.failNext(new GitHostError("GitLab HTTP 502: gateway", 502));

  assert.equal(await orch.pollPRs({ force: true }), 0);
  assert.equal(await orch.pollPRs({ force: true }), 0);
  // Same error notified only once; feature remains WAITING_MERGE
  const pollNotes = env.humans.notices.slice(beforeNotes).filter(([, t]) => t.includes("502"));
  assert.equal(pollNotes.length, 1);
  assert.equal(orch.feature(fid).state, State.WAITING_MERGE);

  // Recovers on next poll
  env.fakeHost.markMerged(1, "owner", "9999aaaa");
  assert.equal(await orch.pollPRs({ force: true }), 1);
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.DEPLOYED);
});

test("test_a_poll_that_fails_for_a_different_reason_is_told_too", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  await shipped(orch);

  env.fakeHost.failNext(new GitHostError("GitLab HTTP 502: gateway", 502));
  env.fakeHost.failNext(new GitHostError("GitLab HTTP 503: busy", 503));
  await orch.pollPRs({ force: true });
  await orch.pollPRs({ force: true });

  const told = pollNotices(env);
  assert.equal(told.length, 2);
  assert.ok(told[0].includes("502"));
  assert.ok(told[1].includes("503"));
});

test("test_after_a_poll_that_works_the_same_failure_is_told_again", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  await shipped(orch);

  const down = () => env.fakeHost.failNext(new GitHostError("GitLab HTTP 502: gateway", 502));
  down();
  await orch.pollPRs({ force: true });
  await orch.pollPRs({ force: true }); // works: the request is still open
  down();
  await orch.pollPRs({ force: true });

  assert.equal(pollNotices(env).length, 2);
});

test("test_pollPRs_asks_the_host_no_more_often_than_the_poll_interval", async () => {
  const env = makeGitEnv();
  let clock = 1_000_000;
  const orch = await orchestrate(env, { now: () => clock });
  await shipped(orch);
  const intervalMs = env.gitCfg.pollIntervalS() * 1000;

  let asked = 0;
  const getPR = env.fakeHost.getPR.bind(env.fakeHost);
  env.fakeHost.getPR = (number) => {
    asked++;
    return getPR(number);
  };

  await orch.pollPRs();
  assert.equal(asked, 1);
  await orch.pollPRs(); // the same instant
  clock += intervalMs - 1;
  await orch.pollPRs(); // a millisecond short of the interval
  assert.equal(asked, 1);
  clock += 1;
  await orch.pollPRs();
  assert.equal(asked, 2);
});

test("test_restart_refuses_a_feature_whose_request_is_open", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await shipped(orch, "Restart guard test");

  // Refuses /delete while MR/PR is open
  await assert.rejects(
    () => orch.restart(fid),
    (e: unknown) => e instanceof ValueError && /open MR\/PR/i.test(e.message),
  );
});

test("test_restart_after_a_failed_ship_starts_the_feature_on_a_new_branch", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await atDoneGate(orch, "Restart after ship fail");
  const oldBranch = orch.feature(fid).git?.branch;
  env.fakeHost.failNext(new GitHostError("GitLab HTTP 401", 401));
  await orch.decide(fid, true);
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.SHIP_FAILED);

  // Add fresh brain outputs for the restarted run
  env.brain.queue(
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

  assert.equal(await orch.restart(fid), true);
  await orch.waitIdle();
  const restarted = orch.feature(fid);
  assert.ok(restarted.git !== null);
  assert.notEqual(restarted.git.branch, oldBranch);
});

test("test_every_agent_of_a_worktree_feature_reads_only_its_worktree", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await atDoneGate(orch, "Sandbox confinement test");

  assert.equal(env.brain.requests.length, 2);
  for (const req of env.brain.requests) {
    // cannot read git.json or the main repo
    assert.equal(req.read_root, orch.shipping.dir(fid));
  }
});

test("test_every_agent_of_a_worktree_feature_has_no_shell", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  await atDoneGate(orch, "Sandbox confinement test");

  assert.equal(env.brain.requests.length, 2);
  for (const req of env.brain.requests) {
    // bare tool names remove the tool: a deny rule on a command is bypassed (`git -C . add`)
    assert.ok(req.sandbox.denied_commands.includes("Bash"));
    assert.ok(req.sandbox.denied_commands.includes("PowerShell"));
  }
});

test("test_the_agents_of_a_feature_with_no_git_side_keep_their_shell", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env, { git: null });
  const fid = await atDoneGate(orch, "No git side");

  assert.equal(orch.feature(fid).git, null);
  assert.equal(env.brain.requests.length, 2);
  for (const req of env.brain.requests) {
    assert.ok(!req.sandbox.denied_commands.includes("Bash"));
    assert.ok(!req.sandbox.denied_commands.includes("PowerShell"));
  }
});

test("test_a_worktree_coder_is_refused_a_write_outside_its_worktree_and_in_its_git_dir", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await atDoneGate(orch, "Sandbox confinement test");
  const wtDir = orch.shipping.dir(fid);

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
    gitSync(env.repo, ["push", env.bare, "main"]);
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
    assert.ok(existsSync(path.join(orch.shipping.dir(fid), "app.txt"))); // the coder's task ran
    assert.equal(existsSync(marker), read);
    assert.equal(
      env.humans.texts.some((t) => t.includes("it changed since its human read it")),
      !read,
    );
  });
}

test("test_a_feature_that_changed_no_file_fails_to_ship_and_opens_no_request", async () => {
  // Coder writes NOTHING into the worktree: shipPR must fail with "no changes to ship"
  // instead of writing docs/features/<fid>.md and opening a record-only MR/PR.
  const env = makeGitEnv({ writeInCoder: false });
  const orch = await orchestrate(env);
  const fid = await atDoneGate(orch, "Empty change feature");

  await orch.decide(fid, true);
  await orch.waitIdle();

  const failed = orch.feature(fid);
  assert.equal(failed.state, State.SHIP_FAILED);
  assert.equal(failed.halted, "no changes to ship in a merge/pull request");
  assert.equal(env.fakeHost.createCalls, 0);
  assert.ok(!existsSync(path.join(orch.shipping.dir(fid), "docs", "features", `${fid}.md`)));
});

test("test_a_request_closed_on_the_host_without_a_merge_declines_the_feature_and_removes_its_worktree", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await shipped(orch);
  const wtDir = orch.shipping.dir(fid);
  const branch = orch.feature(fid).git?.branch as string;
  assert.ok(existsSync(wtDir));
  assert.ok(existsSync(markerOf(orch, fid)));

  env.fakeHost.markClosed(1);
  assert.equal(await orch.pollPRs({ force: true }), 1);
  await orch.waitIdle();

  const declined = orch.feature(fid);
  assert.equal(declined.state, State.DECLINED);
  assert.equal(declined.pr?.state, "closed");
  assert.ok(!existsSync(wtDir));
  assert.ok(!existsSync(markerOf(orch, fid)));
  assert.equal(gitSync(env.repo, ["branch", "--list", branch]), "");
});

test("test_a_feature_declined_at_the_done_gate_has_its_worktree_removed_and_opens_no_request", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await atDoneGate(orch);
  const wtDir = orch.shipping.dir(fid);
  assert.ok(existsSync(wtDir));
  assert.ok(existsSync(markerOf(orch, fid)));

  await orch.decide(fid, false, { reason: "not what I asked for" });
  await orch.waitIdle();

  assert.equal(orch.feature(fid).state, State.DECLINED);
  assert.ok(!existsSync(wtDir));
  assert.ok(!existsSync(markerOf(orch, fid)));
  assert.equal(env.fakeHost.createCalls, 0);
});

test("test_a_failing_git_setup_halts_the_feature_before_any_agent_runs_in_the_worktree", async () => {
  const env = makeGitEnv({ git: setupOf("process.exit(1)") });
  const orch = await orchestrate(env);
  const fid = await orch.startFeature("Build app feature");
  await orch.waitIdle();

  const halted = orch.feature(fid);
  assert.equal(halted.state, State.HALTED);
  assert.ok(halted.halted.includes("worktree setup failed"), halted.halted);
  assert.deepEqual(env.coderCwds, []);
  assert.equal(env.brain.requests.length, 0);
});

test("test_a_feature_halted_on_a_failing_setup_runs_the_setup_again_when_restarted_and_goes_on", async () => {
  // The setup passes once this file exists, which it does not when the feature starts.
  const flag = path.join(tmpDir(), "setup-ok").replaceAll("\\", "/");
  const env = makeGitEnv({ git: setupPassingWith(flag) });
  const orch = await orchestrate(env);
  const fid = await orch.startFeature("Build app feature");
  await orch.waitIdle();
  assert.equal(orch.feature(fid).state, State.HALTED);

  writeFileSync(flag, "");
  assert.equal(await orch.restart(fid), true);
  await orch.waitIdle();

  assert.equal(orch.feature(fid).state, State.DONE_GATE);
  assert.ok(existsSync(path.join(orch.shipping.dir(fid), "app.txt")));
  assert.ok(existsSync(markerOf(orch, fid)));
});

test("test_a_worktree_whose_setup_never_finished_runs_it_again_on_retryShip_and_keeps_the_coders_work", async () => {
  const flag = path.join(tmpDir(), "setup-ok").replaceAll("\\", "/");
  const env = makeGitEnv({ git: setupPassingWith(flag) });
  writeFileSync(flag, "");
  const orch = await orchestrate(env);
  const fid = await atDoneGate(orch);
  const wtDir = orch.shipping.dir(fid);

  // A worktree whose setup was cut off: no marker, and the setup passes no more.
  rmSync(markerOf(orch, fid));
  rmSync(flag);
  await orch.decide(fid, true);
  await orch.waitIdle();

  const failed = orch.feature(fid);
  assert.equal(failed.state, State.SHIP_FAILED);
  assert.ok(failed.halted.includes("worktree setup failed"), failed.halted);
  assert.ok(existsSync(path.join(wtDir, "app.txt"))); // kept: it may hold uncommitted work
  assert.equal(env.fakeHost.createCalls, 0);

  writeFileSync(flag, "");
  await orch.retryShip(fid);
  await orch.waitIdle();

  assert.equal(orch.feature(fid).state, State.WAITING_MERGE);
  assert.ok(existsSync(markerOf(orch, fid)));
  const branch = orch.feature(fid).git?.branch;
  assert.ok(
    gitSync(env.bare, ["ls-tree", "--name-only", `refs/heads/${branch}`]).includes("app.txt"),
  );
});

test("test_git_off_while_a_feature_is_under_way_does_not_stop_it_from_shipping", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  const fid = await atDoneGate(orch);

  await env.gitCfg.setHostingOn(false); // its snapshot was taken when it started
  await orch.decide(fid, true);
  await orch.waitIdle();

  assert.equal(orch.feature(fid).state, State.WAITING_MERGE);
  assert.equal(orch.feature(fid).pr?.number, 1);
});

test("test_a_feature_started_while_git_is_off_gets_no_worktree_and_works_in_the_repo", async () => {
  const env = makeGitEnv();
  const orch = await orchestrate(env);
  await env.gitCfg.setHostingOn(false);

  const fid = await atDoneGate(orch);

  assert.equal(orch.feature(fid).git, null);
  assert.ok(!existsSync(orch.shipping.dir(fid)));
  assert.equal(env.coderCwds[0], env.repo);
  assert.deepEqual(env.coderTrusted, [true]);
});
