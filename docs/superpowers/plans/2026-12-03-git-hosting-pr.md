# Git Hosting & Merge Request / Pull Request Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Isolate each Feature Flow run in a per-feature git worktree, automatically commit/push and open a GitLab MR (priority) or GitHub PR after `DONE_GATE`, and poll periodically on the local server until the Owner merges (`PR_MERGED` → `DEPLOYING`, ready for Plan 2: Auto Deploy & Monitor).

**Architecture:** Add a Strategy-based `GitHost` integration (`GitLabHost`, `GitHubHost`, `FakeGitHost`) at Layer 1, a pure git worktree + token-safe push helper (`repo/worktree.ts`) and `[git]` checks.toml parser (`repo/checks.ts`) at Layer 2, a `<home>/git.json` credential store (`core/git_config.ts`) at Layer 2, then extend `Orchestrator` (Layer 7) with `SHIPPING` / `SHIP_FAILED` / `WAITING_MERGE` states, worktree-isolated execution (bypassing `editorKit` for git features), backoff-retried idempotent PR shipping, and server-clock polling wired to `/git`, `/api/git`, and the Web UI.

**Tech Stack:** TypeScript on Node.js ≥ 24 (no server build step, native `fetch`, `node:test`), React 19 + Vite (Web UI), local `git` CLI (`gitRun` / `std/proc`), SQLite (`EventStore`). Zero new third-party dependencies.

**Spec:** `docs/superpowers/specs/2026-12-03-git-hosting-pr-design.md`

---

## Global Constraints

- **Runtime:** Node.js ≥ 24; TypeScript sources in `src/` execute directly without a build step.
- **No new dependencies:** Do not install any third-party package beyond what already exists in `package.json` and `web/package.json`.
- **10-layer import rule (`tests/layers.test.ts`):** Every new file in `src/` must be registered in `LAYERS` and import only from strictly inner layers (never same layer or outer layer; files inside package `orchestrator` or `ui` may import each other).
- **Offline tests only:** All tests under `npm test` run without network access using `FakeBrain`, `FakeGitHost`, mocked `fetch`, and temporary local bare git repos (`git init --bare`).
- **Agents never commit:** Per `CLAUDE.md`, implementing agents do not run `git commit`; verify each task with `npm run check`, `npm run lint`, and `npm test` (plus `cd web && npm run build` for UI changes), leaving git commits to the human.
- **Naming & UI rules:** Never put `"Claude"` in product/feature/branch names (`luxebots/<fid>-<run4>`); Web UI stays dark-default, no violet, gold as the single accent color; all files use LF line endings; code/comments in English, `docs/` in Vietnamese.
- **Token secrecy:** Never expose git tokens in `GET /api/git`, `.git/config`, process argv, trace/UI logs, or error strings; block `/git gitlab|github` and `glpat-`/`ghp_`/`github_pat_` outside `"web"` via `secretRefusal`.
- **Backward compatibility:** Non-git projects, company server (`luxebots serve`), and terminal light app (`light = true`) must keep working unchanged.

---

## Review Focus

1. **GitLab nested subgroups & self-hosted URLs with non-standard ports/hostnames:** `parseRemote` must match configured self-hosted hostnames even without `"gitlab"` in the domain, and `GitLabHost` must URL-encode the full `group/subgroup/repo` path (`team%2Fsub%2Frepo`) in API v4 URLs. *(Pinned in Task 2.)*
2. **Token redaction across git CLI & HTTP errors:** Failed `git push` stderr or HTTP error bodies containing the token must be scrubbed so no token string appears in `GitHostError`, `WorktreeError`, chat notifications, or `GET /api/git`. *(Pinned in Tasks 2, 4, 5.)*
3. **Crash / restart idempotency during `SHIPPING`:** If the server stops after `git commit`/`git push` or after `createPR` before `PR_OPENED` is logged, `inFlight()` resumes `ShipPR`; `commitAndPush` must succeed when branch already has commits ahead of base and clean worktree, and `findOpenPR(branch, base)` must adopt the existing MR/PR instead of creating a duplicate. *(Pinned in Tasks 4, 7.)*
4. **Worktree path vs main-repo `projectDir` & VS Code `editorKit` bypass:** For `f.git !== null`, `AgentRunner` must force `kit = null` (ignoring VS Code `editorKit`), run agents/checks/staging/record in `worktreePath`, while storing `Undo` snapshots under `projectDir(mainRepo)` so `rehold()` and `dropUndo()` stay consistent with the project directory. *(Pinned in Task 7.)*
5. **Empty changeset / missing remote / `/delete` during open MR:** Shipping a feature with zero net diff vs base must transition cleanly to `SHIP_FAILED` with a clear message; `/delete <fid>` must refuse features in `SHIPPING` or `WAITING_MERGE` and generate a new `<run4>` branch suffix when restarting from other states. *(Pinned in Tasks 4, 6, 7.)*

---

## File Map

- **Create:**
  - `src/integrations/git_host.ts` (Layer 1) — `GitHost` interface, `parseRemote`, `GitLabHost`, `GitHubHost`, `FakeGitHost`, `GitHostError`, `scrubToken`
  - `src/repo/worktree.ts` (Layer 2) — per-feature git worktree create/setup/commit/token-safe push/remove helpers
  - `src/core/git_config.ts` (Layer 2) — `<home>/git.json` persistence, token storage (`0o600`), status builder
  - `src/ui/commands/git.ts` (Layer 9) — `/git` slash command handlers
  - `tests/git_host.test.ts` — unit tests for `parseRemote`, `GitLabHost`, `GitHubHost`, token redaction
  - `tests/worktree.test.ts` — local bare-repo integration tests for worktree lifecycle & push
  - `tests/git_config.test.ts` — unit tests for `GitConfig` file persistence & status redaction
  - `tests/orchestrator_git.test.ts` — pure state machine tests + full `Orchestrator` + `FakeGitHost` + local bare-repo tests
  - `tests/git_commands.test.ts` — `/git` commands, `secretRefusal`, `/api/git`, company-server 404/unavailable tests
- **Modify:**
  - `src/core/wire.ts` (Layer 0) — add `GitProvider`, `PRState`, `FeaturePR`, `GitHostStatus`, `GitStatus`; extend `FeatureSummary`
  - `src/repo/checks.ts` (Layer 2) — parse optional `[git]` section in `.luxebots/checks.toml`
  - `src/orchestrator/state.ts` (Layer 7) — add `SHIPPING`, `SHIP_FAILED`, `WAITING_MERGE`, `PR_*` events, `ShipPR` action, `Feature.git`, `Feature.pr`
  - `src/orchestrator/slips.ts` (Layer 7) — add `prBody(f, limits)`
  - `src/orchestrator/runner.ts` (Layer 7) — worktree `cwd` resolution, `editorKit` bypass when `f.git !== null`, `projectDir(mainRepo)` for `Undo`
  - `src/orchestrator/service.ts` (Layer 7) — snapshot `git` in `REQUESTED`, lazy worktree init, `ShipPR` with backoff/idempotency, `retryShip`, `pollPRs`, cleanup, `/delete` guard
  - `src/ui/commands/table.ts`, `index.ts`, `features.ts` (Layer 9) — register `/git`, expand `secretRefusal`
  - `src/ui/routes/settings.ts`, `features.ts`, `project.ts`, `projects.ts`, `server.ts`, `src/cli.ts` (Layer 9) — wire `GitConfig`, `GET/POST /api/git`, `FeatureSummary.pr`/`branch`, `clock` PR polling
  - `web/src/components/Connections.tsx`, `web/src/components/Work.tsx`, `web/src/App.tsx` — Git Hosting connection card + MR/PR link & Retry button
  - `tests/layers.test.ts` — register `integrations/git_host`, `repo/worktree`, `core/git_config`
  - `CLAUDE.md`, `docs/architecture/core.md`, `docs/architecture/orchestrator.md` — document new modules & states

---

### Task 1: Wire Types for Git Hosting & Feature PRs

**Files:**
- Modify: `src/core/wire.ts:23-43` and append git status types at the bottom (before `REPO_HEADER`)
- Test: `tests/git_host.test.ts` (type-checked via `npm run check`)

**Interfaces:**
- Consumes: none (Layer 0, types only)
- Produces:
  - `export type GitProvider = "gitlab" | "github";`
  - `export type PRState = "open" | "merged" | "closed";`
  - `export interface FeaturePR { provider: GitProvider; number: number; url: string; state: PRState; branch: string; base: string; merged_by: string | null; merged_at: string | null; merge_commit: string | null; }`
  - `export interface GitRemoteView { provider: GitProvider; base_url: string; project_path: string; }`
  - `export interface GitHostStatus { provider: GitProvider; url: string; connected: boolean; user: string; error: string; }`
  - `export interface GitStatus { on: boolean; poll_interval_s: number; remote: GitRemoteView | null; hosts: GitHostStatus[]; }`
  - `FeatureSummary` adds optional/nullable fields: `branch: string | null; pr: FeaturePR | null;`

- [ ] **Step 1: Add the types to `src/core/wire.ts`**

Add `GitProvider`, `PRState`, `FeaturePR`, `GitRemoteView`, `GitHostStatus`, and `GitStatus` in `src/core/wire.ts`, and add `branch: string | null;` and `pr: FeaturePR | null;` to `FeatureSummary`.

- [ ] **Step 2: Update `summary()` in `src/ui/routes/features.ts:35-51` temporarily so `tsc` stays green**

Return `branch: null, pr: null` in `summary()` (Task 8 will wire `f.git?.branch ?? null` and `f.pr` once `Feature` has them).

- [ ] **Step 3: Verify typecheck and existing tests pass**

Run: `npm run check && npm run lint`
Expected: 0 errors.

---

### Task 2: `GitHost` Adapter (`GitLabHost`, `GitHubHost`, `FakeGitHost`, `parseRemote`)

**Files:**
- Create: `src/integrations/git_host.ts`
- Modify: `tests/layers.test.ts:11-24` (add `"integrations/git_host"` to Layer 1)
- Test: `tests/git_host.test.ts`

**Interfaces:**
- Consumes: `GitProvider`, `PRState`, `FeaturePR` from `../core/wire.ts`; `errorText` from `../std/compat.ts`
- Produces:
  - `export interface RemoteRef { readonly provider: GitProvider; readonly baseUrl: string; readonly projectPath: string; }`
  - `export interface CreatePRInput { readonly branch: string; readonly base: string; readonly title: string; readonly body: string; readonly draft?: boolean; readonly labels?: readonly string[]; }`
  - `export type PR = FeaturePR;`
  - `export class GitHostError extends Error { readonly status: number | null; readonly transient: boolean; }`
  - `export interface GitHost { readonly provider: GitProvider; verify(): Promise<{ user: string }>; findOpenPR(branch: string, base: string): Promise<PR | null>; createPR(input: CreatePRInput): Promise<PR>; getPR(number: number): Promise<PR>; }`
  - `export function scrubToken(text: string, token: string): string`
  - `export function parseRemote(remoteUrl: string, configured?: Partial<Record<GitProvider, string>>): RemoteRef | null`
  - `export class GitLabHost implements GitHost` (constructor `(baseUrl: string, projectPath: string, token: string, fetchFn?: typeof fetch)`)
  - `export class GitHubHost implements GitHost` (constructor `(baseUrl: string, projectPath: string, token: string, fetchFn?: typeof fetch)`)
  - `export class FakeGitHost implements GitHost` (in-memory fake with helpers `markMerged(num, by, sha)`, `markClosed(num)`, `failNext(err)` for tests)

- [ ] **Step 1: Write the failing test in `tests/git_host.test.ts`**

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FakeGitHost,
  GitHostError,
  GitHubHost,
  GitLabHost,
  parseRemote,
  scrubToken,
} from "../src/integrations/git_host.ts";

test("test_parseRemote_handles_gitlab_subgroups_github_and_self_hosted_urls", () => {
  assert.deepEqual(parseRemote("git@gitlab.com:team/sub/api.git"), {
    provider: "gitlab",
    baseUrl: "https://gitlab.com",
    projectPath: "team/sub/api",
  });
  assert.deepEqual(parseRemote("https://github.com/acme/web.git"), {
    provider: "github",
    baseUrl: "https://github.com",
    projectPath: "acme/web",
  });
  // Self-hosted GitLab whose domain does not contain "gitlab", with custom port
  assert.deepEqual(
    parseRemote("ssh://git@code.corp.local:2222/platform/core/svc.git", {
      gitlab: "https://code.corp.local",
    }),
    {
      provider: "gitlab",
      baseUrl: "https://code.corp.local",
      projectPath: "platform/core/svc",
    },
  );
  assert.deepEqual(
    parseRemote("https://code.corp.local:8443/platform/core/svc.git", {
      gitlab: "https://code.corp.local:8443",
    }),
    {
      provider: "gitlab",
      baseUrl: "https://code.corp.local:8443",
      projectPath: "platform/core/svc",
    },
  );
  assert.equal(parseRemote("https://unknown.example/foo/bar.git"), null);
});

test("test_gitlab_host_encodes_subgroup_path_creates_and_polls_mr_without_leaking_token", async () => {
  const token = "glpat-super-secret-12345";
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url, method, headers, body: init?.body ? String(init.body) : undefined });
    if (url.endsWith("/api/v4/user")) {
      return new Response(JSON.stringify({ username: "alice" }), { status: 200 });
    }
    if (url.includes("/merge_requests?state=opened")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (method === "POST" && url.endsWith("/merge_requests")) {
      return new Response(
        JSON.stringify({
          iid: 17,
          web_url: "https://code.corp.local/team/sub/api/-/merge_requests/17",
          state: "opened",
          source_branch: "luxebots/abcd1234-a1b2",
          target_branch: "main",
        }),
        { status: 201 },
      );
    }
    if (url.endsWith("/merge_requests/17")) {
      return new Response(
        JSON.stringify({
          iid: 17,
          web_url: "https://code.corp.local/team/sub/api/-/merge_requests/17",
          state: "merged",
          source_branch: "luxebots/abcd1234-a1b2",
          target_branch: "main",
          merged_by: { username: "owner" },
          merged_at: "2026-12-03T11:00:00Z",
          merge_commit_sha: "deadbeef1234",
        }),
        { status: 200 },
      );
    }
    return new Response(`bad token ${token}`, { status: 401 });
  };

  const host = new GitLabHost("https://code.corp.local", "team/sub/api", token, fakeFetch);
  assert.deepEqual(await host.verify(), { user: "alice" });
  assert.equal(await host.findOpenPR("luxebots/abcd1234-a1b2", "main"), null);
  const pr = await host.createPR({
    branch: "luxebots/abcd1234-a1b2",
    base: "main",
    title: "Add 2FA",
    body: "Spec summary",
    draft: true,
    labels: ["luxebots", "feature"],
  });
  assert.equal(pr.number, 17);
  assert.equal(pr.state, "open");
  assert.ok(calls[2].url.includes("/projects/team%2Fsub%2Fapi/merge_requests"));
  assert.equal(calls[2].headers["private-token"], token);
  const posted = JSON.parse(calls[2].body!);
  assert.equal(posted.title, "Draft: Add 2FA");
  assert.equal(posted.labels, "luxebots,feature");
  assert.equal(posted.remove_source_branch, true);

  const merged = await host.getPR(17);
  assert.equal(merged.state, "merged");
  assert.equal(merged.merged_by, "owner");
  assert.equal(merged.merge_commit, "deadbeef1234");

  // Token redaction on error
  await assert.rejects(
    () => host.getPR(999),
    (e: unknown) => {
      assert.ok(e instanceof GitHostError);
      assert.equal(e.status, 401);
      assert.equal(e.transient, false);
      assert.ok(!e.message.includes(token));
      return true;
    },
  );
  assert.ok(!scrubToken(`err ${token} ok`, token).includes(token));
});

test("test_github_host_creates_labels_and_detects_merged_vs_closed_and_5xx_transient", async () => {
  const token = "ghp_secret999";
  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.endsWith("/user")) return new Response(JSON.stringify({ login: "bob" }), { status: 200 });
    if (method === "POST" && url.endsWith("/pulls")) {
      return new Response(
        JSON.stringify({
          number: 42,
          html_url: "https://github.com/acme/web/pull/42",
          state: "open",
          merged: false,
          head: { ref: "luxebots/f1-aaaa" },
          base: { ref: "main" },
        }),
        { status: 201 },
      );
    }
    if (method === "POST" && url.endsWith("/issues/42/labels")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.endsWith("/pulls/42")) {
      return new Response(
        JSON.stringify({
          number: 42,
          html_url: "https://github.com/acme/web/pull/42",
          state: "closed",
          merged: false,
          merged_at: null,
          head: { ref: "luxebots/f1-aaaa" },
          base: { ref: "main" },
        }),
        { status: 200 },
      );
    }
    return new Response("upstream timeout", { status: 502 });
  };
  const host = new GitHubHost("https://github.com", "acme/web", token, fakeFetch);
  assert.deepEqual(await host.verify(), { user: "bob" });
  const pr = await host.createPR({
    branch: "luxebots/f1-aaaa",
    base: "main",
    title: "Fix bug",
    body: "Details",
    labels: ["luxebots"],
  });
  assert.equal(pr.number, 42);
  assert.ok(calls.some((c) => c.startsWith("POST https://api.github.com/repos/acme/web/issues/42/labels")));
  const closed = await host.getPR(42);
  assert.equal(closed.state, "closed");

  await assert.rejects(
    () => host.getPR(500),
    (e: unknown) => e instanceof GitHostError && e.status === 502 && e.transient === true,
  );
});

test("test_fake_git_host_tracks_open_merged_closed_and_findOpenPR", async () => {
  const fake = new FakeGitHost("gitlab");
  const pr = await fake.createPR({ branch: "b1", base: "main", title: "T", body: "B" });
  assert.equal((await fake.findOpenPR("b1", "main"))?.number, pr.number);
  fake.markMerged(pr.number, "owner", "abc123");
  assert.equal((await fake.getPR(pr.number)).state, "merged");
  assert.equal(await fake.findOpenPR("b1", "main"), null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/git_host.test.ts`
Expected: FAIL with module not found `../src/integrations/git_host.ts`.

- [ ] **Step 3: Register `"integrations/git_host"` in `tests/layers.test.ts` (Layer 1) and implement `src/integrations/git_host.ts`**

Implement `scrubToken`, `parseRemote`, `GitHostError` (`transient = status === null || status === 429 || status >= 500`), `GitLabHost` (API v4, `PRIVATE-TOKEN`, `encodeURIComponent(projectPath)`), `GitHubHost` (`https://api.github.com` for `github.com` else `${baseUrl}/api/v3`, `Authorization: Bearer`), and `FakeGitHost`. Timeout each HTTP request at 20s via `AbortSignal.timeout(20_000)`. Always run `scrubToken` on any error body/message before constructing `GitHostError`.

- [ ] **Step 4: Run tests & checks**

Run: `node --test --import ./tests/support/setup.ts tests/git_host.test.ts tests/layers.test.ts && npm run check && npm run lint`
Expected: PASS.

---

### Task 3: Optional `[git]` Declaration in `.luxebots/checks.toml`

**Files:**
- Modify: `src/repo/checks.ts:55-82,204-248`
- Test: `tests/checks.test.ts` (append tests for `[git]`)

**Interfaces:**
- Consumes: existing `parseToml`, `argvOf`, `seconds`, `dict`, `list` in `src/repo/checks.ts`
- Produces:
  - `export interface GitDecl { readonly base: string | null; readonly remote: string; readonly draft: boolean; readonly labels: readonly string[]; readonly setup: readonly string[] | null; readonly setup_timeout: number; }`
  - `Checks.git: GitDecl | null` (defaults to `null` in `newChecks()`)

- [ ] **Step 1: Add failing tests to `tests/checks.test.ts`**

Add tests asserting:
1. Valid `[git]` with `base = "develop"`, `remote = "upstream"`, `draft = true`, `labels = ["luxebots"]`, `setup = ["npm", "ci"]`, `setup_timeout = 120` parses into `Checks.git`.
2. Partial `[git]` (e.g. only `base = "main"`) defaults `remote: "origin"`, `draft: false`, `labels: []`, `setup: null`, `setup_timeout: 300`.
3. Invalid values (`draft = "yes"`, `labels = [1]`, `setup_timeout = 0`, `base = ""`, `remote = ""`) throw `ValueError` naming `.luxebots/checks.toml: git.<field>`.
4. Repo without `[git]` has `git: null`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/checks.test.ts`
Expected: FAIL (`git` property missing on `Checks`).

- [ ] **Step 3: Implement `gitDecl(d: Json): GitDecl` and wire into `load()` & `newChecks()` in `src/repo/checks.ts`**

Validate each field with clear `ValueError` messages matching existing `checks.ts` conventions (`git.base: a non-empty string`, `git.remote: a non-empty string`, `git.draft: true or false`, `git.labels: a list of strings`, `git.setup_timeout: a positive number of seconds`).

- [ ] **Step 4: Run tests & checks**

Run: `node --test --import ./tests/support/setup.ts tests/checks.test.ts && npm run check && npm run lint`
Expected: PASS.

---

### Task 4: Per-Feature `Worktree` Lifecycle, Commit & Token-Safe Push

**Files:**
- Create: `src/repo/worktree.ts`
- Modify: `tests/layers.test.ts:25-34` (add `"repo/worktree"` to Layer 2)
- Test: `tests/worktree.test.ts`

**Interfaces:**
- Consumes: `git`, `gitRun` from `./repo.ts`; `exec` from `../std/proc.ts`; `scrubToken` from `../integrations/git_host.ts`; `GitProvider` from `../core/wire.ts`; `errorText`, `isDir`, `ValueError` from `../std/compat.ts`
- Produces:
  - `export class WorktreeError extends Error { readonly transient: boolean; }`
  - `export interface PushAuth { readonly provider: GitProvider; readonly baseUrl: string; readonly token: string; }`
  - `export function makeBranchName(featureId: string, runTag: string, title?: string): string` — returns `luxebots/<fid>-<run4>` (or `luxebots/<fid>-<run4>-<slug>` capped at 48 chars, `[a-z0-9-]` only)
  - `export async function remoteUrl(repo: string, remote = "origin"): Promise<string | null>`
  - `export async function defaultBase(repo: string, remote = "origin"): Promise<string>` — checks `git symbolic-ref refs/remotes/<remote>/HEAD`, falls back to current branch `git rev-parse --abbrev-ref HEAD`, else `"main"`
  - `export async function createWorktree(opts: { repo: string; dir: string; branch: string; base: string; remote: string; auth?: PushAuth | null; setup?: readonly string[] | null; setupTimeoutS?: number; signal?: AbortSignal }): Promise<{ fetched: boolean; note: string | null }>`
  - `export async function commitAndPush(opts: { dir: string; branch: string; base: string; remote: string; message: string; auth?: PushAuth | null; signal?: AbortSignal }): Promise<{ commit: string; committed: boolean }>`
  - `export async function removeWorktree(repo: string, dir: string, branch?: string | null): Promise<void>`

- [ ] **Step 1: Write failing tests in `tests/worktree.test.ts`**

Create a helper that initializes a real local bare remote (`git init --bare`) and a cloned working repo in `mkdtempSync(path.join(tmpdir(), "luxebots-wt-"))` with an initial commit on `main`. Write tests:
1. `test_makeBranchName_sanitizes_and_limits_length`: verifies `luxebots/<fid>-<run4>` format, strips unsafe chars/dots, respects 48-char limit.
2. `test_createWorktree_isolates_main_repo_and_runs_setup`: edits a dirty untracked file in main repo, creates worktree on `luxebots/f1-a1b2`, verifies main repo's dirty file is NOT in worktree and setup command ran inside worktree.
3. `test_commitAndPush_commits_and_pushes_to_bare_remote_and_is_idempotent_on_retry`: modifies file in worktree, calls `commitAndPush` → verifies commit exists on bare remote `refs/heads/luxebots/f1-a1b2` and `committed === true`; calls `commitAndPush` a second time with no new edits (simulating restart after push) → succeeds with `committed === false` and same commit SHA!
4. `test_commitAndPush_fails_cleanly_when_branch_has_no_changes_vs_base`: creates worktree with zero changes, calls `commitAndPush` → rejects with `WorktreeError` (`transient === false`, message `"no changes to ship in a merge/pull request"`).
5. `test_push_auth_uses_env_extraheader_and_scrubs_token_from_errors`: verifies `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_0`/`GIT_CONFIG_VALUE_0` (GitLab `oauth2:<token>`, GitHub `x-access-token:<token>`) is passed without modifying `.git/config`, and a failing push with token in stderr scrubs the token from `WorktreeError.message`.
6. `test_removeWorktree_removes_dir_prunes_and_deletes_local_branch_idempotently`: removes worktree & branch, verifies dir gone, branch gone, and calling `removeWorktree` twice does not throw.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/worktree.test.ts`
Expected: FAIL with module not found `../src/repo/worktree.ts`.

- [ ] **Step 3: Register `"repo/worktree"` in `tests/layers.test.ts` (Layer 2) and implement `src/repo/worktree.ts`**

Key implementation details:
- Build auth env via helper `gitAuthEnv(remoteUrl, auth)`: only injects `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=http.${baseUrl}.extraHeader`, `GIT_CONFIG_VALUE_0=Authorization: Basic ${Buffer.from(`${user}:${token}`).toString("base64")}` (where `user = provider === "gitlab" ? "oauth2" : "x-access-token"`) when `remoteUrl` starts with `http://` or `https://`; always sets `GIT_TERMINAL_PROMPT: "0"`.
- Run git write commands (`fetch`, `worktree add`, `add`, `commit`, `push`, `worktree remove`, `worktree prune`, `branch -D`) via `std/proc.ts` `exec` (so `AbortSignal` and custom `env` work cleanly) and always scrub `auth?.token` from stderr before throwing `WorktreeError`.
- Mark `WorktreeError.transient = true` when stderr matches network/timeout/5xx patterns (`Could not resolve host`, `Connection timed out`, `Connection refused`, `Failed to connect`, `The requested URL returned error: 5`, `RPC failed`, `timed out`), `false` otherwise.
- In `commitAndPush`: if `git status --porcelain` is non-empty, run `git commit` (passing `-c user.name=luxebots -c user.email=luxebots@local` only when `git config user.name` / `user.email` are unset). If working tree is clean, check `git rev-list --count <baseRef>..HEAD`: if `0`, throw `new WorktreeError("no changes to ship in a merge/pull request", false)`. Then run `git push -u <remote> HEAD:refs/heads/<branch>`.

- [ ] **Step 4: Run tests & checks**

Run: `node --test --import ./tests/support/setup.ts tests/worktree.test.ts tests/layers.test.ts && npm run check && npm run lint`
Expected: PASS.

---

### Task 5: Persistent `GitConfig` Store (`<home>/git.json`)

**Files:**
- Create: `src/core/git_config.ts`
- Modify: `tests/layers.test.ts:25-34` (add `"core/git_config"` to Layer 2)
- Test: `tests/git_config.test.ts`

**Interfaces:**
- Consumes: `GitHostStatus`, `GitProvider`, `GitRemoteView`, `GitStatus` from `./wire.ts`; `GitHost`, `GitHubHost`, `GitLabHost`, `parseRemote`, `RemoteRef` from `../integrations/git_host.ts`; `readJson`, `ValueError` from `../std/compat.ts`
- Produces:
  - `export interface SavedHost { readonly url: string; readonly token: string; readonly user: string; readonly error: string; }`
  - `export class GitConfig`
    - constructor `(file: string, opts?: { fetchFn?: typeof fetch; hostFactory?: (ref: RemoteRef, token: string) => GitHost })`
    - `on(): boolean`, `setOn(on: boolean): void`
    - `pollIntervalS(): number`, `setPollIntervalS(s: number): void` (validates integer 10–3600)
    - `configuredUrls(): Partial<Record<GitProvider, string>>`
    - `get(provider: GitProvider): SavedHost | null`
    - `connect(provider: GitProvider, token: string, url?: string): Promise<{ user: string; url: string }>` (calls `host.verify()` before saving; writes file with mode `0o600`)
    - `disconnect(provider: GitProvider): boolean`
    - `setError(provider: GitProvider, error: string): void`
    - `resolve(remoteUrl: string): { ref: RemoteRef; host: GitHost; token: string } | null`
    - `status(remoteUrl?: string | null): GitStatus` (returns hosts in order `["gitlab", "github"]`, **never includes token**)

- [ ] **Step 1: Write failing tests in `tests/git_config.test.ts`**

Test:
1. Default state on missing file: `on === true`, `poll_interval_s === 30`, both `gitlab` and `github` show `connected: false` in `status()`.
2. `connect("gitlab", "glpat-abc", "https://git.corp.local/")` trims trailing slash, verifies via injected `hostFactory`/`fetchFn`, persists to disk with `0o600`, reloads cleanly in a new `GitConfig(file)` instance, and `JSON.stringify(cfg.status())` NEVER contains `"glpat-abc"`.
3. `resolve("git@git.corp.local:org/sub/repo.git")` returns matching `GitLabHost` + `RemoteRef`.
4. `setPollIntervalS(5)` and `setPollIntervalS(9999)` throw `ValueError`; `disconnect("gitlab")` removes only GitLab entry.
5. Broken JSON file throws `ValueError` naming the file (via `readJson`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/git_config.test.ts`
Expected: FAIL with module not found `../src/core/git_config.ts`.

- [ ] **Step 3: Register `"core/git_config"` in `tests/layers.test.ts` (Layer 2) and implement `src/core/git_config.ts`**

Write `<home>/git.json` atomically (`writeFileSync` with `{ mode: 0o600 }` + `chmodSync(file, 0o600)` on POSIX). Default URLs: `"https://gitlab.com"` for GitLab, `"https://github.com"` for GitHub. Validate URL starts with `http://` or `https://` and strip trailing `/`.

- [ ] **Step 4: Run tests & checks**

Run: `node --test --import ./tests/support/setup.ts tests/git_config.test.ts tests/layers.test.ts && npm run check && npm run lint`
Expected: PASS.

---

### Task 6: Orchestrator Pure State Machine & PR Description Builder

**Files:**
- Modify: `src/orchestrator/state.ts:45-190,460-585,980-1017`
- Modify: `src/orchestrator/slips.ts` (add `prBody`)
- Test: `tests/orchestrator_git.test.ts` (state machine unit tests first)

**Interfaces:**
- Consumes: `FeaturePR`, `GitProvider` from `../core/wire.ts`; existing `Feature`, `step`, `inFlight`, `isOpen`
- Produces in `src/orchestrator/state.ts`:
  - `State.SHIPPING = "shipping"`, `State.SHIP_FAILED = "ship_failed"`, `State.WAITING_MERGE = "waiting_merge"`
  - `EventKind.PR_OPENED = "pr_opened"`, `EventKind.PR_MERGED = "pr_merged"`, `EventKind.PR_CLOSED = "pr_closed"`, `EventKind.PR_FAILED = "pr_failed"`, `EventKind.PR_RETRY = "pr_retry"`
  - `export interface FeatureGit { readonly branch: string; readonly base: string; readonly remote: string; }`
  - `Requested.git?: FeatureGit`
  - `Payloads` entries:
    - `pr_opened: { provider: GitProvider; number: number; url: string; branch: string; base: string }`
    - `pr_merged: { merged_by: string | null; merged_at: string | null; merge_commit: string | null }`
    - `pr_closed: { reason?: string }`
    - `pr_failed: { reason: string }`
    - `pr_retry: Record<string, never>`
  - `export class ShipPR { readonly kind = "ship_pr"; }` added to `Action` union
  - `Feature.git: FeatureGit | null = null`, `Feature.pr: FeaturePR | null = null`
  - `isOpen(f)` returns `true` for `SHIPPING`, `SHIP_FAILED`, `WAITING_MERGE`
  - `inFlight()` tracks `case "ship_pr": open.set(EventKind.PR_OPENED, a)` and deletes `EventKind.PR_OPENED` on both `PR_OPENED` and `PR_FAILED`
- Produces in `src/orchestrator/slips.ts`:
  - `export function prBody(f: Feature, limits: Limits): string` — Markdown summary with Request, Spec (stories & criteria), Changes by task (summary, files, checks), and QA/Security open notes (`leftOpen`).

- [ ] **Step 1: Write failing state-machine & `prBody` tests in `tests/orchestrator_git.test.ts`**

Test:
1. `test_state_done_approved_without_git_keeps_backward_compatible_deploy_path`: `REQUESTED` without `git` → at `DONE_GATE`, `APPROVED` moves straight to `DEPLOYING` + `[Deploy]`.
2. `test_state_done_approved_with_git_ships_waits_and_merges_into_deploying`: `REQUESTED` with `git: { branch, base, remote }` → `DONE_GATE` + `APPROVED` → `SHIPPING` + `[ShipPR]` → `PR_OPENED` → `WAITING_MERGE` + `f.pr` populated → `PR_MERGED` → `DEPLOYING` + `[Notify, Deploy]` with `f.pr.state === "merged"`, `merge_commit` stored.
3. `test_state_ship_failed_is_recoverable_via_pr_retry`: `SHIPPING` + `PR_FAILED` → `SHIP_FAILED` (`isOpen(f) === true`, `f.halted === reason`) → `PR_RETRY` → `SHIPPING` (`f.halted === ""`, `[ShipPR]`).
4. `test_state_pr_closed_transitions_waiting_merge_to_declined`: `WAITING_MERGE` + `PR_CLOSED` → `DECLINED` (`isOpen(f) === false`, `f.pr.state === "closed"`).
5. `test_inFlight_resumes_ship_pr_but_not_ship_failed_or_waiting_merge`: verifies `inFlight()` returns `[ShipPR]` when log ends at `DONE_GATE` `APPROVED` (with `git`), and returns `[]` after `PR_FAILED` or `PR_OPENED`.
6. `test_prBody_includes_spec_changes_checks_and_left_open`: asserts markdown sections generated by `prBody`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/orchestrator_git.test.ts`
Expected: FAIL (`State.SHIPPING` / `EventKind.PR_OPENED` undefined).

- [ ] **Step 3: Update `src/orchestrator/state.ts` and `src/orchestrator/slips.ts`**

Add the new states, events, `Payloads`, `ShipPR` action, handlers (`onDoneApproved` checks `f.git !== null`, `onPrOpened`, `onPrFailed`, `onPrRetry`, `onPrMerged`, `onPrClosed`), update `inFlight()` and `isOpen()`, and implement `prBody()` in `src/orchestrator/slips.ts`. Update `actionName` in `src/orchestrator/service.ts` if exhaustiveness switch requires `"ship_pr"`.

- [ ] **Step 4: Run tests & checks**

Run: `node --test --import ./tests/support/setup.ts tests/orchestrator_git.test.ts tests/orchestrator.test.ts && npm run check && npm run lint`
Expected: PASS.

---

### Task 7: Orchestrator Runner & Service Integration (Worktrees, `editorKit` Bypass, `ShipPR`, `retryShip`, `pollPRs`, Cleanup & `/delete` Guard)

**Files:**
- Modify: `src/orchestrator/runner.ts:156-235,272-310,450-530`
- Modify: `src/orchestrator/service.ts:60-295,301-345,405-610`
- Test: `tests/orchestrator_git.test.ts` (append integration tests)

**Interfaces:**
- Consumes: `GitConfig` (`src/core/git_config.ts`), `createWorktree`, `commitAndPush`, `removeWorktree`, `makeBranchName`, `remoteUrl`, `defaultBase`, `WorktreeError` (`src/repo/worktree.ts`), `GitHostError` (`src/integrations/git_host.ts`), `prBody` (`src/orchestrator/slips.ts`)
- Produces:
  - `OrchestratorOptions.git?: GitConfig | null`
  - `RunnerDeps.cwdOf?: (feature_id: string, role: Role) => Promise<string>` and `RunnerDeps.undoRootOf?: (feature_id: string, role: Role) => string`
  - `Orchestrator.retryShip(feature_id: string): Promise<string>` — validates `f.state === State.SHIP_FAILED`, emits `EventKind.PR_RETRY`, returns confirmation string (or throws `ValueError` when not in `SHIP_FAILED`)
  - `Orchestrator.pollPRs(force?: boolean): Promise<number>` — checks every `State.WAITING_MERGE` feature (respecting `pollIntervalS` unless `force === true`), emits `PR_MERGED` or `PR_CLOSED`, notifies once per distinct error per feature without halting, returns number of state transitions emitted
  - `Orchestrator.restart(feature_id: string)` — throws `ValueError` if feature is in `State.SHIPPING` or `State.WAITING_MERGE`; otherwise cleans worktree & local branch, re-snapshots fresh `git.branch` with new `<run4>` suffix, and restarts

- [ ] **Step 1: Append failing integration tests to `tests/orchestrator_git.test.ts`**

Using a local bare git remote + cloned repo + `FakeBrain` + `FakeGitHost` + `GitConfig` + no-wait `sleep`:
1. `test_orchestrator_runs_feature_in_worktree_ignores_editorKit_ships_pr_and_polls_merge`:
   - Configure `GitConfig` with `FakeGitHost` (GitLab), put a dirty file in main repo, pass a throwing/spy `editorKit` to confirm it is **never used** when `f.git !== null`.
   - Start feature with `flow` `["plan", "code"]` and `gates: ["done"]`, fake coder edits `app.txt` in `task.cwd`.
   - Assert main repo does NOT have `app.txt` modified, worktree DOES have it, and `Undo` lives under `projectDir(mainRepo)`.
   - Approve `DONE_GATE` → wait idle → assert state is `WAITING_MERGE`, `f.pr.number === 1`, `docs/features/<fid>.md` is committed on bare remote branch `f.git.branch`, and `f.pr.url` is populated.
   - Call `pollPRs(true)` while open → still `WAITING_MERGE`.
   - Call `fakeHost.markMerged(1, "owner", "cafe1234")` then `pollPRs(true)` → wait idle → assert state is `DEPLOYED`, `f.pr.state === "merged"`, `f.pr.merge_commit === "cafe1234"`, and worktree directory is removed!
2. `test_orchestrator_shipping_retries_transient_5xx_then_recovers_from_ship_failed_via_retryShip`:
   - Make `FakeGitHost` fail 4 times with 502 (transient) → exhausts 3 backoff retries → feature lands in `SHIP_FAILED` with worktree still intact on disk.
   - Fix host and call `orch.retryShip(fid)` → wait idle → feature reaches `WAITING_MERGE` with no duplicate commits and valid MR!
3. `test_orchestrator_ship_pr_after_restart_adopts_existing_open_pr`:
   - Pre-create an open MR on `FakeGitHost` for `(f.git.branch, f.git.base)` and simulate crash in `SHIPPING` → `orch.resume()` adopts the existing MR via `findOpenPR` instead of calling `createPR` a second time.
4. `test_orchestrator_pollPRs_handles_transient_api_error_once_and_recovers`:
   - `failNext(502)` twice with same reason → notifies only once, feature stays `WAITING_MERGE`; next poll succeeds when merged.
5. `test_orchestrator_restart_refuses_waiting_merge_and_uses_new_branch_after_halt`:
   - Calling `restart(fid)` while in `WAITING_MERGE` rejects with `ValueError` mentioning open MR/PR.
   - Calling `restart(fid)` from `SHIP_FAILED` removes old worktree and creates a new `git.branch` with a different `<run4>` suffix.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/orchestrator_git.test.ts`
Expected: FAIL (`retryShip` / `pollPRs` / worktree execution not implemented).

- [ ] **Step 3: Implement worktree & git shipping integration in `src/orchestrator/runner.ts` and `src/orchestrator/service.ts`**

Key details:
- In `Orchestrator.startFeature`: when `!this._remote && this.git?.on()`, read `checks.loadOrNone(mainRepo)?.git`, get `remoteUrl(mainRepo, remote)`, resolve via `this.git.resolve(url)`: if resolved, compute `base = gitDecl?.base ?? await defaultBase(mainRepo, remote)`, `branch = makeBranchName(fid, randomBytes(2).toString("hex"), request)`, and set `payload.git = { branch, base, remote }`.
- Worktree dir helper: `worktreePath(fid) = path.join(projectDir(mainRepo), "worktrees", fid)`.
- Lazy worktree creation (`ensureWorktree(f)`): guarded by a per-feature lock so parallel agents never race `git worktree add`; skips if `isDir(dir)` already exists; passes `setup` & `setup_timeout` from `checks.toml` `[git]` (if readable).
- In `AgentRunner`: resolve `cwd` via `await this.cwdOf(feature_id, role)` (returns `worktreePath` when `f.git !== null`, else `this.repos[role] ?? process.cwd()`); keep `Undo` root at `path.join(projectDir(mainRepo), "undo", feature_id, task_id)` (via `undoRootOf`); in `build()`, when `f.git !== null`, force `kit = null` (do NOT call `this.editorKit`).
- In `Orchestrator.execute` for `case "ship_pr"`:
  1. Write `docs/features/<fid>.md` inside `worktreePath` (and in `handle()`, skip `writeRecord` on `DEPLOYED` when `feature.git !== null` since the record was already committed into the MR!).
  2. Resolve `GitHost` + `PushAuth` from `this.git.resolve(url)` (if disconnected/missing → emit `PR_FAILED` immediately without retry).
  3. Run `commitAndPush` then `findOpenPR ?? createPR` inside a retry loop using `this.limits.retry_backoff_s` (`[5, 20, 60]`) + `this.sleep` ONLY when caught error is `(WorktreeError || GitHostError)` with `transient === true`. Non-transient errors emit `PR_FAILED` immediately.
  4. On success → emit `PR_OPENED`.
- Cleanup worktree (`cleanupWorktree(f)`): run on `PR_MERGED`, `PR_CLOSED`, `DECLINED` (when `f.git !== null`), and inside `restart()`.
- In `Orchestrator.pollPRs(force = false)`: skip if `this._remote || !this.git || !this.git.on() || !this.settings.flowsOn()`; enforce `pollIntervalS()` unless `force`; serialize via a `Lock`; track `pollErrors = new Map<string, string>()` to notify at most once per distinct error reason per feature and clear on success.

- [ ] **Step 4: Run tests & checks**

Run: `node --test --import ./tests/support/setup.ts tests/orchestrator_git.test.ts tests/orchestrator.test.ts && npm run check && npm run lint`
Expected: PASS.

---

### Task 8: `/git` Commands, `secretRefusal`, HTTP Routes, Server Clock & CLI Wiring

**Files:**
- Create: `src/ui/commands/git.ts`
- Modify: `src/ui/commands/table.ts:27-146` (add `/git` row to `COMMANDS`, extend `secretRefusal`)
- Modify: `src/ui/commands/index.ts`, `src/ui/commands/features.ts`
- Modify: `src/ui/routes/settings.ts`, `src/ui/routes/features.ts`
- Modify: `src/ui/project.ts`, `src/ui/projects.ts`, `src/ui/server.ts`, `src/cli.ts`
- Test: `tests/git_commands.test.ts` (also verify `tests/commands.test.ts` and `tests/layers.test.ts`)

**Interfaces:**
- Consumes: `GitConfig` (`src/core/git_config.ts`), `remoteUrl` (`src/repo/worktree.ts`), `Orchestrator.pollPRs` & `retryShip`
- Produces:
  - `export function gitCommands(git: GitConfig | null, orch: Orchestrator, repo: string | null): Part`
    - `/git` — status summary (hosts, detected remote, features waiting merge or ship_failed)
    - `/git gitlab <token> [url]` — `connect("gitlab", token, url)`
    - `/git github <token> [url]` — `connect("github", token, url)`
    - `/git disconnect <gitlab|github>`
    - `/git on | off`
    - `/git interval <seconds>`
    - `/git poll` — calls `orch.pollPRs(true)`
    - `/git retry <fid>` — calls `orch.retryShip(fid)`
  - `Shared.git: GitConfig | null` and `Server.git: GitConfig | null` (`null` on company server & terminal light app)
  - Routes `GET /api/git`, `POST /api/git` via `area("git", ...)` in `src/ui/routes/settings.ts` (returns 404 when `git === null`)
  - `GET /api/features` returns `branch: f.git?.branch ?? null` and `pr: f.pr`
  - `server.ts` `clock` calls `p.orch.pollPRs()` for every open project alongside `inbox.round()` and `r.tick()`

- [ ] **Step 1: Write failing tests in `tests/git_commands.test.ts`**

Test:
1. `test_secretRefusal_blocks_git_tokens_and_connect_commands_outside_web`:
   - `secretRefusal("/git gitlab glpat-123", "editor")` !== null; `secretRefusal("/git github ghp_abc", "app")` !== null; `secretRefusal("here is glpat-xyz", "editor")` !== null; `secretRefusal("token github_pat_123", "app")` !== null.
   - `secretRefusal("/git gitlab glpat-123", "web")` === null; `secretRefusal("/git", "editor")` === null; `secretRefusal("/git poll", "app")` === null; `secretRefusal("/git retry abcd", "app")` === null.
2. `test_git_commands_connect_status_interval_poll_retry_and_disconnect`:
   - Exercise `/git gitlab <token> https://git.corp.local`, `/git`, `/git interval 45`, `/git off`, `/git on`, `/git poll`, `/git retry <fid>`, `/git disconnect gitlab`.
   - Assert none of the replies ever echo the token.
3. `test_git_api_routes_work_on_personal_and_return_404_on_company_server`:
   - `GET /api/git` returns `GitStatus` without tokens; `POST /api/git` runs `/git ...`; on company server (`git: null`), `GET /api/git` returns 404 and `/git` returns unavailable message.
4. `test_features_api_includes_branch_and_pr`:
   - `GET /api/features` includes `branch` and `pr` fields matching `FeatureSummary`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test --import ./tests/support/setup.ts tests/git_commands.test.ts tests/commands.test.ts`
Expected: FAIL (`git.ts` missing, `/git` not in `COMMANDS`).

- [ ] **Step 3: Implement `/git`, security rules, routes, `clock` hook, and CLI wiring**

- Create `src/ui/commands/git.ts` following `inbox.ts` style.
- Update `src/ui/commands/table.ts`: add `["/git", "[gitlab|github <token> [url] | disconnect <provider> | on | off | interval <seconds> | poll | retry <fid>]", "GitLab/GitHub MR/PR shipping and merge polling"]`, and add `secretRefusal` checks for `glpat-`, `ghp_`, `github_pat_`, and `/git gitlab|github` (leaving `/git`, `/git poll`, and `/git retry <fid>` usable from VS Code and chat apps, matching `/inbox`).
- Wire `git: GitConfig | null` through `cli.ts` (`compose` & `realParts`: `new GitConfig(path.join(root, "git.json"))` on full personal server, `null` on `serve` and `light`/`chatRepo`), `projects.ts`, `project.ts` (into `Orchestrator` and `Commands`), `routes/settings.ts` (`area("git", ...)`), `routes/features.ts` (`branch`, `pr`), and `server.ts` (`clock` pushes `() => p.orch.pollPRs()`).
- In `src/ui/commands/features.ts`, make `/delete <fid>` catch `ValueError` cleanly (it already flows through `Commands.run` error handling, verify message is clean).

- [ ] **Step 4: Run tests & checks**

Run: `node --test --import ./tests/support/setup.ts tests/git_commands.test.ts tests/commands.test.ts tests/layers.test.ts && npm run check && npm run lint`
Expected: PASS.

---

### Task 9: Web UI (Connections Git Hosting Card & Work PR Status) + Docs

**Files:**
- Modify: `web/src/components/Connections.tsx` (add `<GitCard />` below `<InboxCard />`)
- Modify: `web/src/components/Work.tsx` and `web/src/App.tsx` (display active MR/PR links, state badge, and **Retry PR** button for `ship_failed` features)
- Modify: `CLAUDE.md`, `docs/architecture/core.md`, `docs/architecture/orchestrator.md` (Vietnamese docs for new states, modules, and `/git`)

**Interfaces:**
- Consumes: `GitStatus`, `GitHostStatus`, `FeatureSummary`, `FeaturePR` from `../../../src/core/wire.ts`; `useResource`, `useRun`, `TabStatus` from `../shared.tsx`; `FieldForm` from `./FieldForm.tsx`
- Produces:
  - `<GitCard />` in `web/src/components/Connections.tsx`: loads `GET /api/git`, renders GitLab card first (with optional self-hosted URL field, default `https://gitlab.com`) and GitHub card second (optional Enterprise URL, default `https://github.com`), On/Off toggle, poll interval display, detected repo remote line, **Check now** button (`/git poll`), Connect/Disconnect via `POST /api/git`.
  - PR status section in `web/src/components/Work.tsx` (when any feature has `pr !== null` or `state === "ship_failed"` or `state === "shipping"`): shows feature title, clickable external link (`!N` for GitLab, `#N` for GitHub) opening in new tab (`rel="noreferrer"`), state label (`Shipping`, `Waiting for merge`, `Merged`, `Closed`, `Ship failed`), and a **Retry PR** button calling `onRetryPR(fid)` (`POST /api/git` with `/git retry <fid>`) when `state === "ship_failed"`.

- [ ] **Step 1: Add `<GitCard />` to `web/src/components/Connections.tsx`**

Follow `<InboxCard />` pattern using `useResource<GitStatus>("/api/git")` and `useRun("/api/git")`. Keep dark theme, gold accent only, no violet.

- [ ] **Step 2: Add MR/PR section to `web/src/components/Work.tsx` and wire `features` + `onRetryPR` in `web/src/App.tsx`**

Pass `features` (filtered to those with `pr !== null || state === "shipping" || state === "ship_failed"`) and `onRetryPR` callback to `<Work />`.

- [ ] **Step 3: Update architecture docs**

Update `CLAUDE.md` (module map & layers list), `docs/architecture/core.md` (remove Git hosting from "Not done yet", document new modules & layers), and `docs/architecture/orchestrator.md` (add `SHIPPING`, `SHIP_FAILED`, `WAITING_MERGE` rows to the transition table and note the `PR_MERGED → DEPLOYING` handoff for Plan 2).

- [ ] **Step 4: Run full verification suite**

Run:
```sh
npm run check
npm run lint
npm test
cd web && npm run build
```
Expected: All type checks, Biome lint, full `node --test` suite (including `tests/layers.test.ts` and `tests/diagrams.test.ts`), and Vite production build pass with 0 errors.
