# Auth, settings, project

Identity and login, `/settings`, quota, model/effort, cost per turn, CLI + home, project per workspace.
Back to [core.md](core.md).
Diagram: [state-on-disk](../diagrams/state-on-disk.html).

## CLI + home

(2026-11-06, `src/core/home.ts`):

- The package is renamed `harness` → `luxebots`; the TypeScript runs directly on Node 24, with no build step for the server.
- `luxebots [--port]` = `node src/cli.ts [--port]` (`npm start`); for `node src/cli.ts serve` and `user` see [core.md](core.md).
- `main(argv)` of `cli.ts` returns the exit code and is testable: wrong arguments (an unknown subcommand, a port that is not an integer, `user add` without a name, `serve` with no user yet) throw `UsageError`, and `main` prints the usage with the reason and returns 2. `runUser`, `compose` and `listen` are its steps (`compose` builds everything the whole process shares, then wires it together: `Projects`, inbox, bots, the editor endpoint).
- `luxebots chat` (2026-11-24) is the third subcommand, see [tui.md](tui.md).
- There is no `--repo` flag (removed 2026-11-16): a chat from VS Code uses the workspace it has open; every other chat (typed in the web UI) uses the default project `workspaces/` under the folder the server starts in (created if missing). `Projects` keys the default project by its real path (`resolveReal`), like every other entry (`switchProject`, `editorCwd`, `repo.txt`): the same folder typed with different letter case (Windows) gives the same project, `known()` does not list it twice, and no two `Orchestrator`/`Routines` are built on the same `events.db`/`routines.json`.
- State is self-contained **next to the install**: `<checkout>/.luxebots/` (the folder that holds `src/`; change it with `LUXEBOTS_HOME`):
  - `claude/` identity (sign in once), `settings.json`, `agents/` shared by every repo;
  - `projects/<slug-of-the-repo>/events.db + sessions.json` per repo, with `trust.json` (whether the owner has typed `/trust on` for that repo, and the hash of the `checks.toml` that was read) and `web.json` (which chats have read the web); two repos that give the same folder name (`a_b`, `a-b`) do not share it: `repo.txt` in the folder records which repo owns it, and the second repo gets the name plus a short hash;
  - `projects/<slug-of-the-repo>/worktrees/<fid>/` (2026-12-03): the git worktree of a feature when Git hosting is on (`Orchestrator.worktreePath`; `<fid>` holds only letters, digits, `_`, `-`). Every agent and check of the feature runs there; it is cleaned up when the feature is merged, its MR/PR is closed, the done gate is rejected or on `/delete` (`cleanupWorktree`); see "Staging, Git MR/PR and deploy" in [orchestrator.md](orchestrator.md);
  - `git.json` (2026-12-03, `core/git_config.ts`, `GitConfig`): each connected GitLab/GitHub host has `url`, `sealed` (the token sealed by `std/seal.ts`: DPAPI on Windows, so the file holds no token; base64 of the blob; a file from before with a plain `token` still loads and is written sealed at its next save; `GitConfig` takes an optional `sealer` so tests spawn no PowerShell), `user` and the last `error`; plus `on` (default on) and `poll_interval_s` (10 to 3600, default 30). It is written through a temp file and renamed, mode `0600`. `connect(provider, token, url?)` checks the token with one call to the host (`GitHost.verify`) before writing: a wrong token throws and nothing is written. A host's `url` must be `https://` (2026-12-04): `connect` refuses `http://`, and a host kept from before over `http` is not used (`resolve` gives null, `status` shows `http is not allowed: connect again with an https address`), so the token never travels unencrypted. The setters that save (`connect`, `disconnect`, `setError`, `setHostingOn`, `setPollIntervalS`) and `resolve` (it unseals on first use; a token that cannot be unsealed resolves to null and the host's card says `the saved token cannot be read: connect again`) are async. `status()` (sync, never needs the token) is the masked view for `GET /api/git` (host, user, error, remote; **never the token**); the token leaves `GitConfig` only through `resolve(url remote)`, and only when the URL matches exactly the origin of a connected host. Only on the personal install (the company server and the light app of the terminal chat build `git: null`);
  - `server.json`: the process that runs the app on this home (`{pid, port, kind}`), see [tui.md](tui.md); the default command and `serve` cannot run beside a live record.
- Nothing is written into the repo's work tree. Exception (2026-12-03): when Git hosting builds a worktree, the repo's `.git` gains a branch `luxebots/<fid>-…` and a `worktrees/` folder, and the fetch of the target branch updates `refs/remotes/<remote>/<base>`. The repo's own `.git/config` is never written, and a risky setting there stops luxebots' git (see "The repo's own git config is not trusted" in [orchestrator.md](orchestrator.md)).
- The home opens only for its owner (2026-12-03, `sealHome` of `core/home.ts`): `cli.ts` calls it before it builds the app (the default command, `serve`, a chat that builds its own app). POSIX: `chmod 0700`. Windows: `icacls <home> /inheritance:r /grant:r` for the current user, SYSTEM and Administrators (inherited down to every file inside), because the install folder often sits where every account on the machine can read it. When it cannot do this it prints `luxebots: the home <dir> stays readable by other accounts on this machine: <reason>` to stderr and runs anyway. The API key file, the mail token store, `inbox.json` and the bots' files are also written with mode `0600`.
- No agent can open the home with a file tool (see "Invariants" in [core.md](core.md)); the owner's developer still has a shell, so this barrier stops the read tools and the turns without a shell (guest, read-only roles), not a `cat` command the owner has let run.
- In-process MCP server named `luxebots` (`mcp__luxebots__start_feature`).

## Own identity

(`src/brains/auth.ts`):

- `CLAUDE_CONFIG_DIR=~/.luxebots/claude` for every `claude` process (through `options.env` of the SDK, built by `ClaudeBrain` in `src/brains/claude.ts`) — the harness's session/settings/credential are separate from the host's `~/.claude`.
- A `/` command in the chat window (same `POST /api/lobby`) does not reach an agent: `/login` (shows the OAuth link), `/code <code>`, `/status`, `/logout`, `/settings`, `/clear`, `/new`, `/compact`, `/delete <fid>`.
- Talking to the lead while not signed in → 409.

## Login: subscription or Anthropic API key, only one

(2026-11-10, `brains/auth.ts`, `ui/commands/auth.ts`, `web/src/components/CommandBox.tsx`):

- `/login subscription` → removes the key, and if not yet signed in, OAuth (`/code`).
- `/login api <key>` → checks it with 1 call `GET /v1/models` (401 → refused, the subscription stays as it is) → `claude auth logout` on `.luxebots/claude` → saves `.luxebots/anthropic_api_key` → `ANTHROPIC_API_KEY` in `ClaudeAuth.env` (the dict `ClaudeBrain` holds a reference to: the next turn uses it at once).
- There are never 2 credentials at once; the host's `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` are left empty for the `claude` process (empty = not set).
- The host's Claude Code login (`~/.claude`) is neither read nor changed: every `claude` command runs with its own `CLAUDE_CONFIG_DIR`.
- `/logout` signs out the way that is in use.
- Each one-shot `claude` command (`auth status`, `auth logout`) runs through `proc.exec`: after 30 seconds it stops the whole process tree and reports `TimeoutError`; the result has both the exit code and the output. If `auth logout` exits non-zero, `setApiKey` throws (`claude auth logout exited with code N: …`) and does not write the key, so there are never two credentials at once.
- `ClaudeAuth.loggedIn()` remembers its answer for 30 seconds (every chat message asks, and every ask runs a `claude` process). `setApiKey`, `dropApiKey`, `submitCode` and `logout` clear that memory and raise a generation counter: an ask that started before the credential changed still returns its answer but does not store it, so the old answer does not live another 30 seconds; `status()` always asks again.
- `ClaudeAuth(configDir, {cliTimeoutMs?, bin?})`: `bin` is a function that finds the `claude` executable (by default the one bundled with the SDK; a function so that a missing package fails only on use), and `run` and `startLogin` both call `this.bin()`. A test passes a fake `claude` through here, no longer reaching into a private member.
- A `/` command does not enter the log and does not echo the key.
- `/v1/chat/completions` refuses a message that starts with `/login`, `/code` or contains `sk-ant-` (400), and says that Copilot may already have sent the first message to GitHub to set a title (see [vscode.md](vscode.md)); Agent mode wraps the message in `<userRequest>`, and the server takes only that part.

## /settings

(`src/core/settings.ts`, `.luxebots/settings.json`):

- `/settings <role> <model|sonnet|opus|haiku> [low|medium|high]`, `/settings <role> default`.
- `/settings <role> codex` or `codex:<model>`: a read-only role (business-analyst, tech-lead, quality-assurance, devops-engineer, router) runs on the Codex CLI, using the user's Codex sign-in in `~/.codex`; coder and crew are refused. See "Codex" in [agents.md](agents.md).
- `/settings <role> gemini` or `gemini:<model>`: the same read-only roles run on the Gemini API with the key kept by `/gemini key <key>` (web UI only: the Model keys card of Connections or the chat box; `<home>/gemini_api_key`, sealed with DPAPI, mode 0600, checked with Google first); `/gemini off` drops it. Or `GEMINI_API_KEY=…` in `<home>/.env`, written by hand (a sealed key wins). See "Gemini" in [agents.md](agents.md).
- Priority on spawn: the role's override > the model chosen in the composer > the feature's model; it applies to the roles in the flow and to the lead's subagents (`Subagent.model/effort` → `AgentDefinition`).
- `/settings cache 1h|5m|default`: how long the prompt cache of an agent's conversation (a feature's and the lobby developer's) lives, through the Claude Code variable `CLAUDE_CODE_PROMPT_CACHE_TTL`. `default` lets Claude Code choose: one hour on a subscription within its quota, five minutes with an API key. A one-hour cache costs more to write (2× the input price against 1.25×); `/stats` works out whether it pays. See "Cache" in [harness-loop.md](harness-loop.md).
- `/settings flows on|off`: turns the gated flow on or off (spec → plan → code → QA/review → a human signs at the gates). Saved under the `flows` key of `settings.json` (`{"on": true}`; the old form `"true"` is still read); when the file says nothing it is **off**. `Settings.flowsOn()` / `setFlows(on)`; `describe()` always has the line `flows: feature flow on|off`, even when there is no override. `GET /api/settings` also returns `flows: boolean`. It is read directly on each use, so a change while the server runs takes effect at once. When off: `Orchestrator.startFeature` throws `ValueError` (its wording says how to turn it on), `resume()` runs nothing again, `decide()` throws `FLOWS_OFF` ("the feature flow is off: turn it on with /settings flows on"; the slip answer path returns 409 with the same sentence), `GET /api/features` returns `[]`.
- `/settings approval yolo|exec|always-ask` (2026-11-23): which tools of the lobby developer must wait for a human to approve before they run, like omp's approval mode. `yolo` (default) asks nothing; `exec` asks for commands that run (Bash, spawning a subagent); `always-ask` also asks for file writes (Edit, Write, and the file-editing tool the editor lends). The harness never asks in the editor's terminal: VS Code asks by its own rules. Saved under the `approval` key of `settings.json` (`{"mode": "exec"}`; `write`, the old name of `exec`, is still read); when the file says nothing it is `yolo`. `Settings.approval()` / `setApproval(mode)`; `describe()` has the line `approval: <mode>: <meaning>` when the mode is not `yolo`, `/settings approval <mode>` returns exactly that line, and `GET /api/settings` also returns `approval`. It is read each time a developer turn starts, so a change takes effect from the next turn (a running turn keeps the mode it started with). An unknown or missing mode makes the command print the usage and change nothing. The `tool:<id>` slip, the "for this chat" grant and the human's message while a command waits: see "Approving a tool before it runs (approval)" in [agents.md](agents.md).
- Shape of `settings.json`: `{roles: {<name>: {model, effort}}, cache?, flows?: {on}, approval?}`. The old shape (roles next to the `cache`/`flows`/`approval` keys) is still read; what is written is always the new shape.
- The model alias table (`ALIASES`, `modelOf(alias)`) and the valid TTLs (`TTLS`, `asTtl`) live in `core/domain.ts`, next to `DEFAULT_MODEL`; `core/settings.ts` keeps only the override file. A hand-edited `settings.json` with an odd TTL (e.g. `"2h"`) makes `cacheTtl()` treat it as `default` (like an odd effort), and it does not go straight into the env of `claude`. A broken file (`settings.json`, the session file, the cost ledger) reports an error that names the file.

### API of the Account and Models sections

(2026-11-22, `server.ts` `area`, `commands.settingsStatus`; admin only, anyone else gets 403)

- `GET /api/account` → `{logged_in, method: "subscription"|"api key"|"none", email, rate_limit}`: `method` from `ClaudeAuth.usingApiKey()` and `logged_in`, `email` from `auth.status()` when signed in. Never the key.
- `GET /api/settings` → `{roles: [{name, subagent, reader, model, effort}], models, readers, efforts, cache, flows, approval}`; `reader` = this role may use the `readers` models (`codex`, `gemini`, `gemini:<model>`: a read-only role, not a coder or subagent: the same rule `/settings` applies), not "is running on one of them".
- The `POST` of each route takes `{command}`, the whole command line with its `/`, and returns `{reply, status}`: `/api/account` takes `/login`, `/code`, `/logout`; `/api/settings` takes `/settings`. Any other first word gives 400. The command runs through the same `Commands.run` as the chat window; the difference is that the reply is collected (`Call.say`) instead of posted to the chat, so it does not enter the log.

## Quota

The SDK's `RateLimitEvent` → `TraceEvent(kind=rate_limit)`.
The orchestrator keeps the last `rate_limit`, and `waitRateLimit` sleeps until `resets_at` when `rejected` instead of burning retries.
`GET /api/status`; the web's status line shows the quota.

## Model/effort per feature

Chosen in the composer (default `claude-sonnet-5-5`/`medium`, remembered in `localStorage`), saved in the REQUESTED event → `Feature.model/effort` → `Task` → `BrainRequest` → the SDK's `Options` (`model`, `effort`, built by `ClaudeBrain`).
Chat and lobby use the same choice.

## Cost per turn

(2026-11-15, `ClaudeBrain`, `<home>/session_costs.json`):

- Claude Code counts the cost of a session from the moment it started: on resume, `total_cost_usd` and also `max_budget_usd` include every earlier turn (measured with CLI 2.1.322: three resume turns reported $0.000045, $0.000093, $0.000144; a resume turn with a budget of $0.0001 stopped with `error_max_budget_usd`).
- Before, each turn was charged again for the whole past (the cost column of the chat list, `Feature.cost_usd`, the `$` line in VS Code) and a long chat would die once the total passed the budget.
- `ClaudeBrain` keeps the total of each session (`Ledger`, written to `session_costs.json`): `BrainResult.cost_usd` and the `result` line now hold only what this turn adds (`since`), and the budget passed to the CLI = the old total + the turn's budget. Only an error from the SDK's stream becomes a `BrainError` (retryable); a broken ledger write or trace callback after the result exists passes through as it is, so a turn that is done and already paid for is not run again.
- A session that existed before this ledger: the first turn after the upgrade is still charged for the whole past once.

## Project per workspace

(2026-11-06, `ui/project.ts` `Project`/`buildProject`):

- Each repo = 1 `Project` (its own orchestrator, lobby, context, events.db, sessions.json in `<home>/projects/<slug>/`). `Projects` (`ui/projects.ts`) holds the projects built and the project each person is viewing; `Projects.for(user, workspace)` is the only place that calls `buildProject(repo, brain, owner, shared)` (`owner: UserWorkspace | null`, null on the personal install), with `shared = { auth, inbox, apps, editorKit, nothing }` built once by `compose` (the inbox goes into the `Lobby` option, `editorKit` into the `Orchestrator` option, no more setters).
- The home has a single source, `home()` (`LUXEBOTS_HOME`): `createApp`, `buildProject` and `Projects` take no `root`; `projectsOf(user)` and `userProjectDir(user, workspace)` of `core/home.ts` sit next to `projectDir`. At startup `Projects.openKnown()` builds every known project still on disk, then continues the jobs that were cut off.
- The CLI builds the default project `workspaces/` right away; `/v1/chat/completions` reads the workspace VS Code sends:
  - Ask: `Current working directory` in `<environment_context>` in the system prompt;
  - Agent: `the following folders:\n- <path>` in `<workspace_info>` in the first user message;
  - -> build/cache the Project for that workspace -> the agent runs in exactly the project the user has open.
- The web UI has a **workspace picker** in the top bar (`GET /api/status` → `repo`, `repos` from `projects/*/repo.txt`; `POST /api/project {repo}`), and **jumps by itself to the workspace of the latest editor turn** (the server pushes `{type:"project"}` onto the old channel → the browser reloads).
  - Personal install: `POST /api/project` takes any folder, typed as a full path through the "Open a folder…" entry of the picker (2026-11-23; surrounding spaces and double quotes are stripped; a relative path → 400 `not a full path: …`, a folder that does not exist → 400 `not a directory: …`). Before that the picker had only the repos that already had a project, so a new repo had to go through VS Code first. The project it builds writes `repo.txt`, so the repo stays in `repos`.
  - Company server: only the person's own workspaces (`unknown workspace: …` for any other); no typed path, because the user's folders are not on the server's machine.
- Every `/api/*` + SSE points at the caller's active project (`Projects.current(user)`; the personal install has only one person).
- **Project by header** (2026-11-24; `Projects.of(req)`, `REPO_HEADER` in `core/wire.ts`): on the personal install, a request can name its folder with the header `x-luxebots-repo` (a full path, `%`-encoded because a header holds only Latin-1; the server decodes it, and if it is not valid `%` encoding it uses the text as it is). The terminal chat sends it on every call. The server uses the project of that folder (built the first time), while the project the web is viewing **does not change**. A folder that is not a full path or does not exist gets 400 with the same reason as `POST /api/project` (`folderRefusal`). The company server ignores the header. Every route in `routes/*.ts` gets its project through `projects.of(req)`.
