# Design: Git hosting and merge request / pull request (Plan 1)

**Date:** 2026-12-03
**Status:** Ready for approval (passed the builder check)
**Context:** Plan 1 of the five-step SDLC automation series (`spec → plan → code → qa → security → done → MR/PR → Owner merge → Auto Deploy & Monitor`). This document designs only **Git hosting and MR/PR** and fixes the `PR_MERGED` join point for Plan 2 (Auto Deploy, Monitor and Report).

---

## 1. Purpose and rationale

Today `luxebots` already has the full five-step Feature Flow with approval gates in `src/orchestrator/`. But after the user clicks Approve at the `done` gate (`DONE_GATE`), the state jumps straight to `DEPLOYED`, and every step of creating a branch, committing, pushing, opening a Merge Request / Pull Request and watching for the Owner's merge is done by hand. Also, all of a feature's agents run directly in the main repo folder, so they easily collide with code the user is editing by hand or with the Developer chat sessions in the Lobby.

This design solves three problems:
1. **Isolate each feature's work** in its own git worktree, which keeps the user's main working tree clean and lets several features run in parallel safely.
2. **Package the work and open the MR/PR automatically** after the feature has passed all five SDLC steps and been approved at `DONE_GATE`. **GitLab** (including self-hosted) comes first, and **GitHub** is supported through the same adapter interface.
3. **Detect that the Owner has merged, on the local server (`127.0.0.1`)**, by **periodic API polling** (no public URL or tunnel needed), and from that emit the `PR_MERGED` event as the standard trigger for Plan 2 (Auto Deploy & Monitor).

---

## 2. Scope

### Goals
- Each feature runs in its own git worktree at `.luxebots/projects/<slug>/worktrees/<fid>` on the branch `luxebots/<fid>-<slug>`.
- Support optional repo configuration in `.luxebots/checks.toml` (the `[git]` table: `base`, `remote`, `draft`, `labels`, `setup`).
- A `GitHost` interface in the Strategy pattern: a full **`GitLabHost`** (first priority, supports `gitlab.com` and self-hosted) and **`GitHubHost`** (same contract), plus **`FakeGitHost`** for offline tests.
- Store the authentication token safely in `<home>/git.json`, accept it only through the web UI (`Settings › Connections` or `/git` on the web), and block token leaks in VS Code, Telegram, Discord and Slack through `secretRefusal`.
- Extend the `Orchestrator` state machine with the phase `SHIPPING` → `WAITING_MERGE` (and the recoverable state `SHIP_FAILED` with `/git retry <fid>`), have the server's `clock` poll the MR/PR state periodically, and emit `PR_MERGED` → move to `DEPLOYING` (or `PR_CLOSED` → `DECLINED`).
- Write the record `docs/features/<fid>.md` into the feature branch itself before the commit, so the MR/PR carries the full documentation of the decisions.
- Full backward compatibility: the git/worktree mode is snapshotted in the `REQUESTED` event itself (like `flow`); a repo that has not turned on or configured git hosting keeps the old behavior (no MR/PR is opened, and no existing test or project breaks).
- One rule for every gateway: when a feature runs in worktree/PR mode, even when it is opened or approved from VS Code Agent mode, the harness **skips `editorKit`** and always uses the built-in tools running in the worktree (so it never edits the main repo by mistake).
- Clean up the worktree safely when the feature ends (`PR_MERGED`, `PR_CLOSED`, `DECLINED`) or on `/delete <fid>` (`/delete` is refused while the MR/PR is open in `SHIPPING`/`WAITING_MERGE`).

### Non-goals (out of scope for Plan 1)
- **Auto Deploy, resource monitoring and the post-deploy report** belong to Plan 2 (they will plug into the `Deploy` action right after the `PR_MERGED` event).
- **Receiving webhooks from GitLab/GitHub**: polling was chosen for the local server.
- **Opening a PR for the Developer chat turns in the Lobby**: Plan 1 applies only to the Feature Flow (`Orchestrator`).
- **Automatic merging of the MR/PR, or resolving merge conflicts with AI**: the Owner is always the one who clicks Merge on GitLab/GitHub; if a push or the MR creation fails, the failure is reported clearly to the person who handles it.
- **Company Server mode (`luxebots serve`) and the Terminal light app (`light = true`)**: like `Inbox` and `Routines`, git hosting and polling do not run on the company server (it keeps no repo on disk) or in the TUI's light app.

### Anti-goals (what to avoid at all costs)
- **Never let the LLM run `git commit`/`git push`/`git checkout` itself**: `SandboxPolicy` keeps blocking git write commands; only harness code runs them, after the human approves `DONE_GATE`.
- **Never leak the token** in the remote URL of `.git/config`, in a log or trace line, in an error message, in `GET /api/git`, or in process arguments that can be read back.
- **Never merge uncommitted changes in the user's main repo** into the feature's MR.
- **Never break idempotency when the server restarts midway**: if it crashes after the MR is opened or after the push, the restart must not create a second, duplicate MR.

---

## 3. Global constraints

- **Runtime:** Node.js ≥ 24, running the TypeScript files in `src/` directly (no server build step).
- **No new libraries:** use only Node built-ins (`fetch`, `node:child_process`, `node:fs`, `node:crypto`, `node:path`) and the packages already in `package.json` / `web/package.json`.
- **The 10-layer rule (`tests/layers.test.ts`):** every new module must be declared at the right position in `LAYERS` and import only from the layers inside it.
- **Offline tests:** every test in `npm test` runs with `FakeBrain` and `FakeGitHost` / a fake `fetch` + a temporary local git repo (`git init --bare` as the fake remote), and never calls the network.
- **Product name:** the word "Claude" does not appear in a feature/UI/branch name (`luxebots/<fid>-<slug>`).
- **Web UI:** dark theme by default, no violet, and the only accent color is gold.
- **Docs:** code and comments in English; docs in `docs/` in Vietnamese; update `CLAUDE.md` and `docs/architecture/` at implementation.
- **File format:** LF (`.gitattributes`), checked with `npm run check`, `npm run lint`, `npm test`, and `cd web && npm run build`.

---

## 4. Approaches considered

| Approach | Description | Trade-off | Decision |
| --- | --- | --- | --- |
| **Approach 1: 1 feature = 1 worktree + 1 branch + 1 MR/PR** | Create a separate git worktree in `.luxebots/projects/<slug>/worktrees/<fid>` for each feature; run all five SDLC steps in it; after `DONE_GATE`, commit, push, open one MR/PR and poll until the Owner merges. | Costs extra disk for the worktree checkout and needs an optional `setup` step for ignored folders (`node_modules`); in return it gives total isolation, never touches the main repo, and runs several features in parallel safely. | **Chosen** |
| **Approach 2: Run on the main repo, create the branch at `DONE_GATE`** | Keep the five steps on the main repo; only after approval run `checkout -b`, commit, push, open the MR/PR and switch back to the old branch. | The least code, but it clashes at once if the user is editing code by hand or runs the Lobby / two features at the same time; risk of sweeping up uncommitted code by mistake. | Rejected |
| **Approach 3: 1 task = 1 branch + 1 small PR per role** | Each coder task creates its own PR, and the `change` gate is the merge of the small PR. | Produces many small PRs in the same repo before QA/Security run; breaks the flow SDLC five steps → 1 MR/PR → Owner merge → deploy. | Rejected |

---

## 5. Detailed design

### 5.1. Module architecture and layer position (`tests/layers.test.ts`)

| New / changed module | Layer | Responsibility |
| --- | --- | --- |
| `src/core/wire.ts` *(changed)* | 0 | Add the types `FeaturePR`, `GitHostStatus`, `GitStatus`; extend `FeatureSummary` with `branch: string \| null`, `pr: FeaturePR \| null`. |
| `src/integrations/git_host.ts` *(new)* | 1 | The `GitHost` interface, the types `PR`, `PRState`, `CreatePRInput`, `GitHostError`, `parseRemote(url)`, and the implementations `GitLabHost`, `GitHubHost`, `FakeGitHost` (uses only `fetch`, depends on no outer layer). |
| `src/repo/worktree.ts` *(new)* | 2 | Manages the lifecycle of a feature's git worktree: `branchName`, `worktreeDir`, `create`, `commitAndPush`, `remove`, `exists`; runs `git` with authentication through `http.extraHeader` (or a temporary `GIT_ASKPASS` that does not expose the token). |
| `src/repo/checks.ts` *(changed)* | 2 | Also reads the optional `[git]` table in `.luxebots/checks.toml` (`GitDecl`: `base`, `remote`, `draft`, `labels`, `setup`, `setup_timeout`). |
| `src/core/git_config.ts` *(new)* | 3 | Reads/writes `<home>/git.json` (token, base URL, user, `on`, `poll_interval_s`), protected with file mode `0600` (DPAPI on Windows if needed, like `mail/oauth.ts`, or a private-permission file like `telegram.json`), and never returns the token from `status()`. |
| `src/orchestrator/state.ts` *(changed)* | 7 | Add `State.SHIPPING`, `State.SHIP_FAILED`, `State.WAITING_MERGE`; `EventKind.PR_OPENED`, `PR_MERGED`, `PR_CLOSED`, `PR_FAILED`, `PR_RETRY`; the action `ShipPR`; the fields `Feature.git`, `Feature.pr`. |
| `src/orchestrator/slips.ts` *(changed)* | 7 | A function that builds the MR/PR description (`prBody(f, limits)`) from the spec, the plan, the list of changes, and the results of checks and QA. |
| `src/orchestrator/runner.ts` *(changed)* | 7 | When `f.git !== null`: run the agent, checks, Undo and Staging in the feature's `worktreeDir` and **skip `editorKit`** (always use the built-in tools in the worktree). |
| `src/orchestrator/service.ts` *(changed)* | 7 | Snapshot `git` into `REQUESTED`, create/reuse the worktree, execute `ShipPR` (write the record → commit → push → find/open the MR/PR idempotently, with retry/backoff 5s/20s/60s for network/5xx errors), the function `retryShip(fid)`, the function `pollPRs()`, clean up the worktree when done, block `/delete` while `SHIPPING`/`WAITING_MERGE`. |
| `src/ui/commands/git.ts` *(new)* & `table.ts` *(changed)* | 9 | The `/git` command + update `secretRefusal` to also block `glpat-`, `ghp_`, `github_pat_` and `/git gitlab\|github` outside the web UI. |
| `src/ui/routes/git.ts` *(new)* & `server.ts`, `features.ts`, `project.ts` *(changed)* | 9 | The API `GET /api/git`, `POST /api/git`; connect `p.orch.pollPRs()` to the `clock` loop of `server.ts`; return `branch`/`pr` in `GET /api/features`. |
| `web/src/components/Connections.tsx` & `Work.tsx` *(changed)* | Web | A **Git Hosting** card in Settings › Connections (GitLab + GitHub), and the MR/PR link + status on the feature card. |

*(Note on the layer rule: `repo/worktree.ts` sits at layer 2, so it imports only from layers 0–1 such as `std/compat`, `std/proc`, `repo/repo`; it receives the `worktreePath` path from the caller at layer 7 instead of importing `core/home` at layer 2. Likewise, does `core/git_config.ts` at layer 3 import `core/home`? No, because modules of the same layer 3 may not import each other! So `core/git_config.ts` receives the file path `file: string` through its constructor like `Settings` / `BotFile`, and sits at layer 3 or layer 4 so that it does not violate `tests/layers.test.ts`!)*

---

### 5.2. The `[git]` declaration in `.luxebots/checks.toml`

A repo is not required to have a `[git]` table. When it has one:

```toml
[git]
base = "main"              # target branch of the MR/PR (default: the remote's default branch, fallback the repo's current branch)
remote = "origin"          # name of the git remote (default: "origin")
draft = false              # open the MR/PR as Draft / WIP (default: false)
labels = ["luxebots"]      # labels attached to the MR/PR (default: [])
setup = ["npm", "ci"]      # optional command run once after the worktree is created (not through a shell, like checks)
setup_timeout = 300        # seconds, default 300
```

- Validate strictly like the rest of `checks.ts`: `base`/`remote` are non-empty strings, `draft` is a boolean, `labels` is an array of strings, `setup` is a command string or an array of strings, `setup_timeout` is a positive number.
- The existing protection rule for `checks.toml` stays: any change that edits `.luxebots/checks.toml` is always held for a human to approve (a new `setup` or `checks` that has not been approved does not run on its own).

---

### 5.3. The `GitHost` interface (`src/integrations/git_host.ts`)

```ts
export type GitProvider = "gitlab" | "github";
export type PRState = "open" | "merged" | "closed";

export interface RemoteRef {
  readonly provider: GitProvider;
  readonly baseUrl: string;      // e.g.: "https://gitlab.com" or "https://git.company.internal"
  readonly projectPath: string;  // e.g.: "group/subgroup/repo" or "owner/repo"
}

export interface CreatePRInput {
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly draft?: boolean;
  readonly labels?: readonly string[];
}

export interface PR {
  readonly provider: GitProvider;
  readonly number: number;       // GitLab: iid, GitHub: number
  readonly url: string;          // web_url / html_url
  readonly state: PRState;
  readonly branch: string;
  readonly base: string;
  readonly merged_by: string | null;
  readonly merged_at: string | null;
  readonly merge_commit: string | null;
}

export interface GitHost {
  readonly provider: GitProvider;
  verify(): Promise<{ user: string }>;
  findOpenPR(branch: string, base: string): Promise<PR | null>;
  createPR(input: CreatePRInput): Promise<PR>;
  getPR(number: number): Promise<PR>;
}
```

#### Support for `parseRemote(remoteUrl, configuredHosts)`
- Accepts both SSH (`git@gitlab.com:org/sub/app.git`, `ssh://git@git.corp:2222/org/app.git`) and HTTPS (`https://gitlab.com/org/sub/app.git`, `https://github.com/org/app`).
- It decides the provider in this order:
  1. Match the hostname against the URL configured in `git.json` (important for **self-hosted GitLab** with an internal domain that does not contain the word `"gitlab"`).
  2. Match the defaults: `github.com` → `"github"`, or a hostname containing `gitlab` → `"gitlab"`.
  3. No match → return `null` (never guess blindly).

#### `GitLabHost` implementation (priority 1)
- API v4: `${baseUrl}/api/v4`, header `PRIVATE-TOKEN: <token>`.
- The project path is encoded with `encodeURIComponent(projectPath)` (this also supports multi-level subgroups such as `team/backend/api`).
- `verify()` → `GET /user` → returns `{ user: username }`.
- `findOpenPR(branch, base)` → `GET /projects/:id/merge_requests?state=opened&source_branch=...&target_branch=...` (used to prevent a duplicate MR after a restart/retry).
- `createPR(input)` → `POST /projects/:id/merge_requests` with `{ source_branch, target_branch, title: draft ? "Draft: " + title : title, description: body, labels: labels.join(","), remove_source_branch: true }`.
- `getPR(iid)` → `GET /projects/:id/merge_requests/:iid`:
  - `state === "merged"` → `PRState = "merged"`, `merged_by = merged_by?.username ?? merge_user?.username ?? null`, `merged_at`, `merge_commit = merge_commit_sha ?? null`.
  - `state === "closed"` → `PRState = "closed"`.
  - `state === "opened"` (or `"locked"`) → `PRState = "open"`.
- Every HTTP or network error throws `GitHostError(status, message)` with the token filtered out.

#### `GitHubHost` implementation (same interface)
- API v3: `https://api.github.com` by default (or `${baseUrl}/api/v3` for GitHub Enterprise), header `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`.
- `verify()` → `GET /user` → `{ user: login }`.
- `findOpenPR(branch, base)` → `GET /repos/:owner/:repo/pulls?state=open&head=:owner::branch&base=:base`.
- `createPR(input)` → `POST /repos/:owner/:repo/pulls` (`{ title, head: branch, base, body, draft }`) + if there are `labels`, call `POST /repos/:owner/:repo/issues/:number/labels`.
- `getPR(number)` → `GET /repos/:owner/:repo/pulls/:number`:
  - `merged === true` (or `merged_at !== null`) → `"merged"`, `merged_by = merged_by?.login ?? null`, `merge_commit = merge_commit_sha ?? null`.
  - `state === "closed"` and not merged → `"closed"`.
  - Otherwise → `"open"`.

---

### 5.4. Worktree, commit and push lifecycle (`src/repo/worktree.ts`)

1. **Snapshot the Git mode and the branch name at `REQUESTED` *(design decision)*:**
   - When `startFeature` (or `restart`) creates the `REQUESTED` event, the harness checks once: the project is not `remote` (company server), `gitConfig.on === true`, and the repo is a git work tree whose remote matches a configured host.
   - If the conditions are met, the `REQUESTED` payload records, fixed: `git: { branch, base, remote }`. As a result:
     - `Feature.replay()` is fully deterministic.
     - A feature that started in a worktree **always** enters the `SHIPPING` phase when it passes `DONE_GATE` (even if the user turns `/git off` midway, so approved code in the worktree is not abandoned). If the host is disconnected before `SHIPPING`, the `SHIPPING` phase moves cleanly to `SHIP_FAILED` so the user can reconnect and then run `/git retry <fid>`.
     - A feature that started while git was off creates **no** worktree and goes straight `DONE_GATE → DEPLOYING` (100% backward compatible).
   - **Branch name:** `luxebots/<fid>-<run4>` (4 random hex characters added, generated at each `REQUESTED`, plus a short slug from the request if needed, only `[a-z0-9-]`, at most 48 characters). Thanks to the `<run4>` suffix, if a feature is `/delete`d (before an MR is opened) and then started again with the same `fid`, the new branch never collides with the old branch on the remote.
   - **Worktree folder:** `<home>/projects/<projectSlug>/worktrees/<fid>`.
2. **When the worktree is created:**
   - Created lazily when the `Orchestrator` is about to run the first agent turn of a feature with `f.git !== null` (if `worktreePath` does not exist yet).
   - Before creating it: try `git fetch <remote> <base>` (timeout 30s; if offline or on a minor network error, fall back to `<remote>/<base>` or the local branch `<base>`, with a note).
   - Create the worktree: `git worktree add -B <branch> <worktreePath> <startPoint>`.
   - If `checks.toml` declares `[git] setup`, run the `setup` command in `worktreePath` (not through a shell, through `std/proc.ts` `exec` with `setup_timeout`). If `setup` fails, report a clear error and do not run the coder on a broken environment.
3. **Throughout the five SDLC steps (and the rule for VS Code):**
   - `AgentRunner` uses `worktreePath` as the `cwd` for every role of that feature (BA, Tech Lead, Coder, QA, Security), and `checks.run`, `Staging`, `Undo` and `writeRecord` all run on `worktreePath` too.
   - **Skip `editorKit` for a feature with a worktree *(settled as 1A)*:** when `f.git !== null`, `AgentRunner.build()` always passes `kit = null` (uses the built-in tools running directly in `worktreePath`), whether the feature was opened or approved from VS Code Agent mode, so that it never edits the main repo that VS Code has open.
   - On Reject at the `change` gate: `Undo.restore` undoes the files in `worktreePath` itself.
   - On a Restart midway: `worktreePath` is still intact on disk, and `inFlight()` keeps running correctly on that same `worktreePath`.
4. **Packaging, commit and push at the `SHIPPING` phase:**
   - Write `docs/features/<fid>.md` into `worktreePath` (if it is not there yet).
   - Run `git add -A` in `worktreePath`.
   - Check `git status --porcelain` and `git rev-list --count <baseRef>..HEAD`:
     - If there are uncommitted changes → `git commit -m "feat(<fid>): <title>"` (with a short summary body). If the repo has no `user.name`/`user.email`, pass `-c user.name=luxebots -c user.email=luxebots@local` for that commit command only (do not edit the user's git config).
     - If the whole branch has no change against base → emit `PR_FAILED` with the reason `"no changes to ship in a merge/pull request"`.
   - **Push safely without exposing the token:**
     - If the remote is HTTPS and `git.json` has a token: pass the authentication through the environment variables `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=http.<baseUrl>.extraHeader`, `GIT_CONFIG_VALUE_0=Authorization: Basic <base64>` (GitLab supports `oauth2:<token>`, GitHub supports `x-access-token:<token>`) + `GIT_TERMINAL_PROMPT=0`. This does not write the token into `.git/config`, does not put the token on the `argv` command line (hidden from `ps`), and does not hang asking for a password.
     - If the remote is SSH (`git@...`): run `git push -u <remote> <branch>` using the host machine's SSH key (`GIT_TERMINAL_PROMPT=0`).
   - **Retry and error recovery *(settled as 2A)*:** a temporary error (network/timeout/HTTP 5xx/429) in `push`, `findOpenPR` or `createPR` is retried automatically with backoff `5s, 20s, 60s` (`sleep` is injected for tests). A configuration/authentication error (401/403/404, a disconnected host, no changes) stops at once with no retry. If it still fails → emit `PR_FAILED` and move to `SHIP_FAILED` (keeping the worktree and the commit) so the user can fix the token/VPN and then run `/git retry <fid>`.
   - After a successful push: call `host.findOpenPR(branch, base)` first; if there is none, call `host.createPR(...)`. Emit `PR_OPENED`.
5. **Worktree cleanup and the `/delete <fid>` rule *(design decision)*:**
   - When the feature receives `PR_MERGED`, `PR_CLOSED`, or `DECLINED`: run `git worktree remove --force <worktreePath>` + `git worktree prune`, and delete the local branch with `git branch -D <branch>` (skip if it is already deleted).
   - **`/delete <fid>` while the MR/PR is open:** refuse to run `/delete` if the feature is in `State.SHIPPING` or `State.WAITING_MERGE` (return a clear error: *"close the open MR/PR on remote first, or wait for it to merge"*). In every other state (including `HALTED` and `SHIP_FAILED`), `/delete` cleans up the worktree + the local branch and then starts again with a new branch suffix `<run4>`.
   - When the feature is in `HALTED` or `SHIP_FAILED`: **keep the worktree** so the user can inspect it or run `/git retry <fid>`.

---

### 5.5. State machine extension and poller (`src/orchestrator/`)

#### New transitions in `src/orchestrator/state.ts`

```text
DONE_GATE ──(APPROVED, f.git === null)──► DEPLOYING ──(DEPLOYED)──► DEPLOYED   [old behavior]
DONE_GATE ──(APPROVED, f.git !== null)──► SHIPPING ◄──(PR_RETRY: /git retry)──┐
                                             │                                │
                        ┌───(PR_FAILED)──────┴──────(PR_OPENED)───┐           │
                        ▼                                         ▼           │
                   SHIP_FAILED ───────────────────────────────────┘           │
                   (keeps worktree;                               │           │
                    can retry)                              WAITING_MERGE
                                                                  │
                                         ┌───(PR_CLOSED)──────────┴──────(PR_MERGED)───┐
                                         ▼                                             ▼
                                     DECLINED                                      DEPLOYING
                                                                                       │
                                                                                (DEPLOYED / Plan 2)
                                                                                       ▼
                                                                                   DEPLOYED
```

- `isOpen(f)` returns `true` for `SHIPPING`, `SHIP_FAILED`, and `WAITING_MERGE` (the feature has not ended).
- `inFlight()` adds `case "ship_pr": open.set(EventKind.PR_OPENED, a)` (also removed from `open` on `PR_FAILED`): if the server crashes in the middle of committing/pushing/creating the MR, `resume()` runs `ShipPR` again at restart (safe thanks to `findOpenPR` + the check for an existing commit).
- `SHIP_FAILED` and `WAITING_MERGE` are not in `inFlight()`: `pollPRs()` picks up `WAITING_MERGE` after a restart, while `SHIP_FAILED` waits for the user to call `/git retry <fid>`.

#### The polling mechanism in `src/ui/server.ts`
- In the existing `clock` loop (which runs every 5s to call `inbox.round()` and `r.tick()`):
  - Walk every project in `s.projects.all()` and call `p.orch.pollPRs()` (if it is not `remote`/the company server and `git.on === true`).
  - `pollPRs()` checks its own timer by `poll_interval_s` (default **30 seconds**, configurable from 10s to 3600s) and a lock against overlapping runs (the `polling` lock).
  - For each feature in `State.WAITING_MERGE` that has `f.pr`:
    - Call `host.getPR(f.pr.number)`.
    - If `state === "merged"` → emit `EventKind.PR_MERGED` with `{ merged_by, merged_at, merge_commit }`.
    - If `state === "closed"` → emit `EventKind.PR_CLOSED` with `{ reason: "closed on remote" }`.
    - On a network/401/5xx error → remember the latest error per feature and `notify` only **once** for each different reason (like the error reporting of `Inbox`), do not `HALTED` the feature, and do not block other features.
- There is a `/git poll` command so the user can force a check right away without waiting 30s.

#### Join point for Plan 2 (Auto Deploy, Monitor and Report)
- When `WAITING_MERGE` receives `PR_MERGED`, the state machine stores the full merge information (`f.pr.merged_by`, `f.pr.merged_at`, `f.pr.merge_commit`, `f.pr.url`, `f.pr.branch`, `f.pr.base`) in `Feature` and returns the action `new Deploy()`.
- In Plan 1, the `execute` of `Deploy` keeps its current behavior (emit `DEPLOYED` and announce that the feature is complete after the Owner's merge), and it already carries `merge_commit` and `base` on `Feature` so that Plan 2 can replace the body of `Deploy` with Auto Deploy + Resource Monitor + Report without changing the Git/PR state machine again.

---

### 5.6. Configuration, the `/git` command, API and web UI

#### Storage in `<home>/git.json` (`src/core/git_config.ts`)
```json
{
  "on": true,
  "poll_interval_s": 30,
  "hosts": {
    "gitlab": { "url": "https://gitlab.com", "token": "...", "user": "alice" },
    "github": { "url": "https://github.com", "token": "...", "user": "alice" }
  }
}
```
- The file is written with mode `0o600` (readable only by the machine's owner) and never sits in the repo.
- Supports changing the URL for self-hosted GitLab (e.g.: `https://gitlab.company.local`).

#### The `/git` command (`src/ui/commands/git.ts`)
- `/git`: show the state of the connected hosts, the detected remote of the current repo, and the MR/PRs waiting to be merged.
- `/git gitlab <token> [url]`: authenticate through `verify()` and save the GitLab configuration (default `https://gitlab.com`). **Runs only on the web UI.**
- `/git github <token> [url]`: authenticate through `verify()` and save the GitHub configuration (default `https://github.com`). **Runs only on the web UI.**
- `/git disconnect <gitlab|github>`: delete the host configuration.
- `/git on | off`: turn the git hosting and polling feature on or off.
- `/git interval <seconds>`: change the polling period (10–3600s).
- `/git poll`: check the state of the waiting MR/PRs right away.
- `/git retry <fid>`: try again to push the branch and open the MR/PR for a feature in the state `ship_failed` (without rerunning the five SDLC steps).

#### The `secretRefusal` security policy (`src/ui/commands/table.ts`)
- Added to `secretRefusal(said, via)` for every entry point other than `"web"` (VS Code, Telegram, Discord, Slack):
  - Block the commands `/git gitlab ...`, `/git github ...`.
  - Block any string that contains a common token prefix: `glpat-`, `ghp_`, `github_pat_`.
- Commands that carry no secret (`/git`, `/git poll`, `/git retry <fid>`) stay usable from every gateway (Web, VS Code, Telegram, Discord, Slack), like the pattern of `/inbox`.

#### HTTP API and web UI
- `GET /api/git` → `GitStatus` (`{ on, poll_interval_s, remote: { provider, baseUrl, projectPath } | null, hosts: [{ provider, url, connected, user, error }] }`, **never containing a token**).
- `POST /api/git` → takes `{ command }` starting with `/git`, runs it through `Commands.run` with `via: "web"` and collects the answer (like the pattern of `/api/inbox` and `/api/settings`).
- **Settings › Connections (`web/src/components/Connections.tsx`):** add a **Git Hosting** card for GitLab (placed first) and GitHub: enter the URL (optional for self-hosted) + Token, Connect / Disconnect buttons, an On/Off switch, a Check now button (`/git poll`), and show the auto-detected remote of the current repo.
- **Work pane / Feature card:** when the feature has a `pr`, show a button/link to the MR/PR (`!42` for GitLab, `#42` for GitHub) with a status label (`Waiting for merge`, `Merged`, `Closed`); when it is in `ship_failed`, show the failure reason and a **Retry PR** button that calls `/git retry <fid>`.

---

## 6. Test strategy (100% offline)

1. **`tests/git_host.test.ts`:**
   - Test `parseRemote` for every SSH/HTTPS form of `gitlab.com`, self-hosted GitLab with subgroups, `github.com`, a URL with a port, and an invalid URL.
   - Test `GitLabHost` and `GitHubHost` with a fake `fetch`: `verify`, `findOpenPR`, `createPR` (both draft + labels), `getPR` (`open` / `merged` / `closed`), and handling of HTTP 401/404/500 without exposing the token.
2. **`tests/worktree.test.ts`:**
   - Create a real git repo + a local bare remote in `/tmp` (no network): test `create`, the `setup` command, `commitAndPush` (with changes, without changes, a push to a real bare remote), `remove`, and idempotency after a restart.
3. **`tests/orchestrator_git.test.ts`:**
   - Test the pure state machine (`SHIPPING`, `WAITING_MERGE`, `PR_OPENED`, `PR_MERGED`, `PR_CLOSED`, `PR_FAILED`, `inFlight` restart recovery, backward compatibility when `ship_pr = false`).
   - Test the `Orchestrator` + `FakeBrain` + `FakeGitHost` + local bare remote together: run the whole flow → `DONE_GATE` approved → commit and push into the worktree → open the MR → `pollPRs()` detects merged → clean up the worktree → `DEPLOYED`.
   - Test `pollPRs()` when the API fails temporarily (reports the error once, does not halt, and next time without the error it still merges normally) and when the MR is closed without merging (`DECLINED`).
4. **`tests/git_commands.test.ts`:**
   - Test the `/git` commands, `GET/POST /api/git` not exposing the token, `secretRefusal` blocking `glpat-`/`ghp_`/`github_pat_`/`/git gitlab` in the editor and chat apps, and company server mode returning 404/unavailable.
5. **Whole-system checks:**
   - `tests/layers.test.ts` makes sure every new module is in the right layer.
   - `npm run check`, `npm run lint`, `npm test`, `cd web && npm run build`.

---

## 7. Left to the builder

- The detailed layout (CSS classes, spacing) of the **Git Hosting** card in `Connections.tsx`, as long as it follows the current design system (dark theme by default, no violet, gold accent).
- The order and detailed format of the Markdown sections inside `prBody(f, limits)` (as long as it has the Spec summary, the list of changes per task, the checks results and the QA/Security notes).
- How to group the internal helpers in `src/integrations/git_host.ts` (one file or split internal helpers, as long as it does not violate the layer rule).
