# Harness core

A multi-agent harness with a human approving each gate, written in TypeScript (Node 24); section [Base modules and deliberate design decisions](#base-modules-and-deliberate-design-decisions) lists the base modules and the places where a choice was made on purpose.

Scope: the core layer, so that an agent with a role can run on an AI brain through a subscription. There is no orchestrator, webhook, repo/PR, staging or deploy yet; those are done in system design.

## Layers

Diagrams: [system-overview](../diagrams/system-overview.html) (the parts and who talks to whom), [layers](../diagrams/layers.html) (who may import whom), [agents](../diagrams/agents.html) (the kinds of agent), [brains](../diagrams/brains.html) (providers and sessions). The whole set and the drawing conventions: section [Diagrams](#diagrams).

- `src/core/domain.ts`: Value objects: `Role` (7: lead, ba, ai, se, ui, qa, devops), `AgentTask`, `BrainRequest/Result`, `Spec`, `Plan/PlanTask`, `Changeset`, `BugKind`, `Report`.
  - Depends on: nothing.
- `src/brains/brain.ts`: the `Brain` contract, `BrainError` (a retryable error), `Unsupported` (the engine cannot serve the request: never retried), `FakeBrain`, `costLine`, `runCost` (one `RunCost` from usage, shared by Claude and Codex) and `resultEvent` (the shared `result` line). It loads no SDK: a test that needs only `FakeBrain` does not load the SDK, the MCP SDK or ajv.
  - Depends on: domain.
- `src/brains/claude.ts`: `ClaudeBrain` (adapter for `@anthropic-ai/claude-agent-sdk`), `Ledger` (the cost of each session), the hooks (`Budget`, `Crew`, `keep`, `stop`), the in-process MCP server (`sdkServer`) and `traceMessage` (one function per kind of SDK message). An SDK error (Claude Code exits midway) is wrapped as `BrainError` so that `runAgent` retries it as it does with Codex.
  - Depends on: brain, domain, home, SDK.
- `src/brains/codex.ts`: `CodexBrain` (the CLI `codex exec --json`, read-only roles only) + `openaiRoute`, its entry in `ByModel` (`brains/brain.ts`, which sends each turn to the provider its model names), see "OpenAI" in [agents.md](agents.md).
  - Depends on: brain, proc, domain.
- `src/brains/antigravity.ts`: `AntigravityBrain` (Google's Antigravity CLI `agy`, one process per request, read-only roles only, deny rules in its per-run settings), the key is `google.api_key` of `Secrets` (`GOOGLE_MODELS` prices it), `googleRoute`, see "Google" in [agents.md](agents.md).
  - Depends on: brain, aio, compat, domain.
- `src/brains/sessions.ts`: `SessionStore` + JSON / in-memory; key `(channel, who)`, channel = feature id or chat id (`""` = the default lobby), who = a role, or `department:<name>` for a custom department and for the inbox's mail desk used in that chat.
  - Depends on: domain.
- `src/memory/index.ts`: the entry point of `src/memory/`: `Memory` joins the parts over one SQLite file (`<project>/memory.db`), and each caller takes exactly the part it needs (there are no forwarding methods): `harness` (`HarnessMemory`: what the gates write), `agents` (`AgentMemory`: recall, remember, forget, brief), `human` (`HumanMemory`: what the human sees and changes), `cleanup` (`MemoryCleanUp`: lint, propose, apply). Below them: `model` (types and constants), `store` (SQL), `entities`, `notes`, `facts` (the only place that does `INSERT INTO fact`). Facts about features, files and topics; see "Agent memory" in [agents.md](agents.md).
  - Depends on: compat, wire.
- `src/memory/tools.ts`: the agent's tools `recall`, `remember`, `forget` (`memoryTools(agents, who, write, told)`), which use only `AgentMemory`. `src/memory/export.ts`: `exportVault`, writes the graph as an Obsidian vault from `HumanMemory.vault()`.
  - Depends on: memory, domain.
- `src/agents/agents.ts`: Persona from a file; kinds: `BusinessAnalystAgent`, `CoderAgent`, `ReviewAgent`, `TechLeadAgent` (makes the plan only), `DeveloperAgent`, `DepartmentAgent` (a custom department: read tools, 40 turns, $2, no subagent), `RouterAgent`.
  - `agent(role, …)` factory.
  - `CONSULTANTS` (the tech-lead's consultants: the six flow roles; `Roster.consultants()` adds the custom consultants), `CREW` (the developer's review/test subagents).
  - The wiring config of an agent (`subagents`, `functions`, the editor `kit` that is lent, `cacheTtl`, `steers`, `beforeWrite`, `beforeStop`, `idleS`, `runS`) goes through `AgentOptions` at construction; the fields of `Agent` are private. `run` returns `Done<T>` = `{output, cost, usage}`: the usage of a turn does not stay on the agent. The tools the editor lends are applied in the constructor, before `functions`, so there is no `lend()` that overwrites the tool set.
  - Depends on: brain, sessions, domain.
- `src/agents/roster.ts`: Custom agents from files.
  - `.luxebots/agents/<name>/*.md` (sorted by `comparePaths`, joined = the system prompt, not trimmed) + `agent.json` (`{"role": "software-engineer"}` → replaces the persona of a built-in role; without `role` → a consultant for the tech-lead, `description`/`tools` optional). A broken `agent.json` (bad JSON, unknown role, wrong type) only makes that folder skipped; the reason shows in `/agents` (`Roster.describe`), and no error is thrown.
  - `Agent.name` = the folder name or the role.
  - `/agents` lists them.
  - Depends on: agents.
- `src/std/background.ts`: `Background.spawn/waitIdle/stop`: shared background tasks; `stop` cancels all of them and waits until no task is left.
  - Depends on: nothing.
- `src/orchestrator/`: **The flow only**: state machine, `EventStore` (events) + `Links`, the `Humans` port, `Orchestrator.handle/startFeature/restart`; see `orchestrator.md`. `Orchestrator` exposes no writable field: `store`/`sessions` are private (`featureIds()`, `session()`), what is known at construction (`remote`, `onState`, `editorKit`, `sleep`) goes through options, while `settings` and `roster` are required options; `rateLimit()` and `runChecks()` pass to `AgentRunner`. `runner.ts`: `AgentRunner.run(fid, RunAgent, signal)` runs one job of an agent (retry, quota wait, brief, checks, QA on the running app) and returns the event to `Orchestrator.handle`; the agent's output keeps the `FlowOutput` type until it becomes an event, and `checks.toml` is read once per change job. An event's payload is typed (`Payloads`, `newEvent`, `payloadOf(e, kind)` throws when read as the wrong kind). `slips.ts` holds the text of gate slips and review prompts (`specText`, `criterionLines` drops the string criteria of old logs, `leftOpen`); `record.ts` is the feature record. `conductor.ts`: `Conductor` (`Orchestrator.conductor`, shared by the lobby), the conductor of the whole project: which job holds which file, which task waits, which write is refused; see "Conductor" in [orchestrator.md](orchestrator.md). `bot.ts`: `RepoBot` (`Orchestrator.bot`, polled by `pollPRs`), the repo bot that answers `@luxebots` on a project's issues and on its own requests to merge; see "Repo bot" in [orchestrator.md](orchestrator.md).
  - Depends on: agents.
- `src/core/uilog.ts` (layer 3): `UiLog` (the log of what the human has seen, per channel: chat, search; `load` returns `ChannelMsg[]`), `chatSource`, `SEARCH`. It is not part of the flow, so it lives outside `orchestrator/`. It sums the chat cost from `result` lines with the domain's `RunCost` type and keeps no copy of the type.
  - Depends on: compat, domain, wire. No module below layer 3 imports it.
- `src/repo/shadow.ts` (layer 2): a git snapshot of the working folder around a shell command (`Shadow.open/close`), in a git dir of its own, without touching the repo's git; `Changes.shellWatch` uses it. See "Shell commands in the change" in [harness-loop.md](harness-loop.md).
- `src/repo/git_guard.ts` (layer 1): `gitGuard(command, shell)`, the refusal an agent reads when its shell command would write to git, or null; pure, imports nothing. See "Git guard" in [harness-loop.md](harness-loop.md).
  - Depends on: aio, compat.
- `src/repo/cochange.ts` (layer 2): which files often change together, read from `git log` (`cochange(cwd)` returns a `Graph`, `coupled(pair)`), read again when HEAD changes; the conductor uses it to make a task wait.
  - Depends on: repo.
- `src/repo/trust.ts` (layer 3): `Trust`, the answer to "does the owner trust this repo?", kept in `<project>/trust.json` (never in the repo: a repo's file cannot speak for itself). While the repo is not trusted, its files decide nothing; to trust it is to trust `checks.toml` exactly as it was read (its hash is pinned). See "Trusting a repo" in [harness-loop.md](harness-loop.md).
  - Depends on: flow, checks, compat.
- `src/integrations/git_host.ts` (layer 1): GitLab and GitHub as the place where a branch becomes an MR/PR. Every difference between the two hosts lives in one `PROVIDERS` table (public address, user when pushing, name and notation of a request, the function that builds the adapter, the function that asks for a token's account): adding a third host is adding one entry, and `Record<GitProvider, …>` catches a missing one at compile time. `GitHost` (Strategy: `GitLabHost`, `GitHubHost`, `FakeGitHost`) is now only the work of one project, requests to merge and (2026-12-04) the comments the repo bot reads and the replies it posts (`comments`, `canWrite`, `issue`, `comment`); the question "whose is this token" moved out to `Hosts.account` (before, `verify()` sat on `GitHost`, so a fake project `_/_` had to be built). With it: `parseRemote`, `prRef`/`prLabel` (`!12`, `MR !12`), `GitHostError` (transient, depending on the HTTP code) and `HostDown` (no answer), `scrubToken`.
  - Depends on: compat, wire.
- `src/repo/worktree.ts` (layer 2): the git worktree of one feature, from its creation in the sandbox folder (`makeBranchName`, `createWorktree` fetching the base branch from the host's address and starting only from that fetch, with `[git] setup` and the `.ready` marker file) to commit and push (`commitAndPush` is idempotent, the token travels only in `GIT_CONFIG_*`), then `removeWorktree`; an optimise run's local `autoresearch/<id>` worktree has `createLocalWorktree` (from HEAD, no remote), `commitAll` and `restoreWorktree` (reset and clean inside that worktree only), and is never pushed. It runs the user's git with their global config, but no git at all while the repo's own `.git/config` sets a key that makes git run a program or send a request elsewhere (`assertRepoConfigSafe`). An error is `WorktreeError`, or `Unreachable` when the remote does not answer (worth retrying); the rules for ref and remote names are shared with `checks.ts` through `safeRef`/`safeRemote` of `repo/repo.ts`. `runGit` here is built on `std/proc` because it must stop git's whole process tree on timeout or Stop; read-only queries still go through `repo.gitRun`.
  - Depends on: aio, compat, proc, repo, git_host.
- `src/core/git_config.ts` (layer 2): the git hosts the owner has connected, in `<home>/git.json` (mode `0o600`): a token is checked with the host before it is saved and kept as `github.token` / `gitlab.token` in `Secrets`, `status()` never exposes a token, and a token leaves the module only as the thing one push needs (`resolve`, sync, reads the store at each call, returns `auth` with `scrub`, there is no function that reads the token).
  - Depends on: compat, wire, git_host.
- `src/core/mcp.ts` (layer 3): the owner's own MCP servers for Claude's agents, in `<home>/mcp.json` (mode `0o600`, read at each use so a change needs no restart): per server `{type: stdio, command, args}` or `{type: http|sse, url}`, `on`, `roles` (a list of role or custom-agent names, or `all`) and `reads`. A server's headers (remote) or environment (stdio) are one value of `Secrets`, `mcp.headers:<name>` / `mcp.env:<name>` (a JSON object of strings), that only `forRun` reads, to hand them to one run: no `status`, error, list or file holds one. Names are `[a-z0-9_-]{1,32}`, never `luxebots`, at most 100 servers, a url is http(s) with no user or password, and a command, argument or url that holds a token (`redactTokens`) is refused with the name of the secret to use instead. See "The owner's MCP servers" in [agents.md](agents.md).
  - Depends on: compat, domain, flow, secrets, wire.
- `src/chat/queue.ts` (layer 3): `FollowUpQueue`, the follow-ups (queued cards, sent after the turn) that a human queues per chat while the developer works; each turn that ends `done` sends exactly one card, kept in `<project>/queue.json`. See "Messages typed in the web chat" in [lobby-and-gates.md](lobby-and-gates.md).
  - Depends on: compat, domain, wire.
- `src/chat/rewind.ts` (layer 3): `Rewinds`, where each chat's developer stood just before each message its human typed (the session and its last message, `Copy`), in three small tables of the project's one SQLite file; what a fork of the chat continues from. See "Fork a chat, and the side question" in [lobby-and-gates.md](lobby-and-gates.md).
  - Depends on: domain.
- `src/chat/lobby.ts`: `Lobby.say`: the only door a human types into.
  - Each message goes through the router (silent) → department: IT → `DeveloperAgent` (the only writer, the `review`/`test` crew are subagents), a custom department → its own session.
  - One turn at a time per chat (`locks`: the later turn waits because it shares the chat's session; other chats run in parallel); a message typed while the chat's developer works enters that turn (`Lobby.tell`, from the web or VS Code's "Steer with message", see "Steering while it works" in [agents.md](agents.md)). The steering queue, the unread messages and the messages carried over to the next turn live in `Steering` (`src/chat/steering.ts`, the same layer as `changes` and `approvals`); `Lobby` keeps one and only calls it. The developer's subagents and the control of its running request live in `Fleet` (`src/chat/fleet.ts`, the same layer), kept the same way. The checks loop of the developer's turn (the Stop hook) is a module of its own, `src/chat/turn_checks.ts` (`turnChecks`, layer 3).
  - Each turn has a handle per chat (`handles`): `stop(chat)` cancels every running and waiting turn, `running(chat)` tells whether the chat still has a turn, the option `onTurn(chat, running, ended?)` reports when the first turn starts and when the last one ends (`ended` = `done`, `stopped` or `failed`, the worst wins); `Channels.turn` pushes it out over SSE as a `turn` message.
  - Depends on: orchestrator, agents.
- `src/chat/context.ts`: `Context.new/clear/compact(channel)`: operations on the context window (a Claude session), touching no state or cost; `Context.fork(chat, row)`: a new chat from an earlier message of the human (`ForkRefused` says why not).
  - Depends on: sessions, brain, uilog, rewind.
- `src/chat/autoresearch.ts` (layer 9): `AutoResearch`, the optimise loop of `/autoresearch`; see "/autoresearch: the metric loop" in [harness-loop.md](harness-loop.md). It is a module of its own beside the lobby, not a method of it: it runs the developer in a worktree under a session of its own, which the lobby's turn (one chat, the repo's own folder) does not.
  - Depends on: agents, approvals, settings, trust, worktree, checks, proc.
- `src/ui/commands/`: a `/…` command → exactly 1 object: auth / settings / context / orchestrator.restart (`/delete`) / git hosting (`/git`) / log (`/search`) / the memory folder (`/memory`). `table.ts` is the one `COMMANDS` table and the rule for "where you type it" (`secretRefusal`, `appBarred`), `part.ts` is the `Part`/`Call` types, `index.ts` is `Commands`, and each area has one file (`auth`, `setup`, `session`, `fork`, `features`, `inbox`, `git`, `retro`, `memory`, `apps`); see "Commands by area" in [lobby-and-gates.md](lobby-and-gates.md).
  - Depends on: the above.
- `src/ui/server.ts`: `createApp(s, editor, users, period, light)` only joins the routes (`http.ts`: `router`, `authed`) and the lifespan; `light` = nothing runs when nobody calls (the terminal chat's app, see [tui.md](tui.md)). `POST /api/lobby` is the only input (`/` → commands, the rest → lobby). A request body that is not a JSON object → 400; an answer to a gate slip with a wrong gate name in the key → 409. Handlers by area in `routes/` (`session`, `features`, `chat`, `slips`, `changes`, `memory`, `settings`, `static`). `cli.ts` `compose` builds everything the whole process shares (Inbox, the `apps` map of chat bridges, the hub, the editor endpoint, `Projects`; see [chat-apps.md](chat-apps.md)); a personal install without an inbox or bots runs without them.
  - Depends on: the above. Split out into `http.ts` (Req, sendJson, sse, `router`, `authed`), `projects.ts` (`Projects`: `for`, `current`, `use`, `openKnown`), `project.ts` (Project, buildProject, `Channels` with `human`, `state`, `trace`, `turn`, `job`, `slip`, `settle`, `delivered`), `lines.ts` (Lines), `ui/editor/chat.ts` (the VS Code endpoint: `resumeTurn`, `settleStalled`, `newTurn`), `ui/editor/messages.ts` (reads the messages of an editor request), `ui/editor/picker.ts` (every kind of slip, gate, `change` and tool, as VS Code's question picker, and reads the answers back: `slipQuestion`, `answerSlips`; a broken answer, or one that is not a string, counts as the slip still waiting, and no error is thrown). The messages of the SSE channel are `ChannelMsg` in `core/wire.ts`.

The folders of `src/` are split by area (`std`, `core`, `repo`, `brains`, `agents`, `memory`, `mail`, `integrations`, `orchestrator`, `chat`, `reports`, `ui`), not by layer: the layers run across the folders. The layer order (in `tests/layers.test.ts`, `LAYERS`; a module imports only modules of a layer before its own, and the same layer or the same folder does not count either; only `memory`, `orchestrator`, `ui` are packages, whose files import each other freely): `std/{aio,compat,difflib}`, `core/wire` → `repo/{repo,undo,widgets}`, `std/{toml,proc}`, `core/flow`, `mail/{oauth,mime}`, `integrations/*` → `core/{domain,home,users,git_config}`, `std/background`, `repo/{checks,shadow,cochange,worktree}`, `brains/auth` → `brains/{brain,sessions}`, `core/{settings,uilog,mcp}`, `repo/{browser,trust}`, `memory`, `mail/{graph,google}`, `chat/{changes,approvals,steering,fleet,queue,rewind,turn_checks}` → `brains/{codex,claude,gemini}`, `mail/source` → `agents/agents`, `mail/mailboxes` → `agents/roster`, `mail/inbox`, `chat/watchdog` → `orchestrator` → `chat/{lobby,context,autoresearch}`, `reports/*` → `ui` (with `cli.ts`). A new module must go into `LAYERS`.

Placement rule: touches `events`/state → Orchestrator · session id → Context · free prompt → Lobby · auth → Auth · command strings → commands.

**Tech-lead = planner.** `TechLeadAgent` runs only inside a feature: session `(fid, tech-lead)` (`run`, output `Plan`, may ask a consultant through a subagent); a custom department uses `DepartmentAgent` with its own persona, session `department:<name>` in the chat (not the tech-lead role). Plan model: `/settings tech-lead` > the feature's model.

**Role names written in full** (2026-11-10):

- `business-analyst`, `ai-engineer`, `software-engineer`, `ui-engineer`, `quality-assurance`, `devops-engineer`, `tech-lead`, `conversationalist`;
- the default department `it-department`;
- the session of a custom department `department:<name>`.

These are the real identifiers (the `Role` enum, the `personas/` folder, session/settings keys, the plan schema, the web UI).
Old state that uses the short names cannot be read: delete `events.db` + `sessions.json` in `.luxebots/projects/*`.

**One door (UI).** Type only in the lobby.
The lobby has several **chats** (2026-11-11): each chat is its own log channel + session (`AgentTask.channel` = chat id):

- `""` (the web default), `web:<hex>`, `vscode:<hex>` (one chat per Copilot conversation).
- A chat id is always `""` or contains `:`, a feature id is a bare 8 hex, and `UiLog.chats()` relies on that.
- `/clear`, `/new`, `/compact` act on the selected chat.
- A feature no longer has a screen of its own; a feature waiting at a gate still shows the Approve/Reject slip (the spec/plan can be edited) at the top of the Chat pane.
- No direct chat with a role.

## Patterns and why

| Pattern | Where | Why it exists |
| --- | --- | --- |
| Strategy | `Brain` | Research settled on 3 possible providers (Claude, Codex, Copilot). Changing the provider = adding 1 class, the agents do not change. |
| Adapter | `ClaudeBrain` | Isolates the SDK's `Options`/`SDKMessage` from the domain; the `claude` binary keeps the OAuth, the harness never touches a token. |
| Template Method | `Agent.run` | Fixed algorithm: resume the session → ask the brain → save the session → parse. A role only declares the prompt/tools/schema/`parse`. |
| Repository | `SessionStore` | Each `(FEAT-ID, role)` keeps one conversation across many webhooks; it must survive a host restart. |
| Simple factory | `agent(role, …)` | The Orchestrator maps `Role → Agent` without `if/elif`; a role is data (a persona file in `src/agents/personas/`), a kind is a class. |

OOP: encapsulation (`Agent` hides the brain/session/budget behind `_`), abstraction (`Brain`, `SessionStore`, `Agent`), inheritance (role agents), polymorphism (`Brain.run`, `Agent.parse`).

## Invariants

- `BrainRequest.tools` both **limits** and **auto-approves** tools (`tools` + `allowedTools` in the SDK). A read-only agent never has `Edit/Write/Bash`.
- Every agent has `max_calls` (the number of model calls) and `max_budget_usd`.
  - `max_calls` is a soft budget in omp's style (2026-11-11, `Budget` in `brains/claude.ts`): when the main agent has called the model that many times, the next tool result carries a reminder to wrap up, once (PostToolUse hook; tools of subagents and `StructuredOutput` are skipped), and the SDK stops for good at 1.5×.
  - A subagent does not spawn a subagent (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1`; by default Claude Code allows 3 levels of nesting).
  - Run for real with haiku: budget 3, asked to read 5 files → it stopped after 3 files, reported `d.txt`, `e.txt` still left, no error; with depth 1, the subagent keeps `Read` but loses `Agent`.
- `session_id` is always saved, even on error, so that the next time it continues instead of starting over.
- A role's output goes through `output_schema` (the SDK's structured output) → `parse` uses no text regex.
- `settingSources: ["project"]` for an agent working on a repo (it reads the repo's `CLAUDE.md`, `.claude/`) only when the owner has trusted that repo (`BrainRequest.trusted`, `/trust`) and the turn is not a stranger's; otherwise `[]` (router, untrusted repo, guest). The host's user settings are never loaded (luxebots has its own `CLAUDE_CONFIG_DIR`).
- The claude.ai connectors of the signed-in account (Meetings, Docs, Shopify, …) are always off for every agent (`settings.disableClaudeAiConnectors`, 2026-12-03): an agent has only the tools luxebots hands it. Before that, the session of a Discord guest received 52 tools of these connectors midway through a run.
- The file tools of every agent are fenced by a PreToolUse hook (`fence` in `brains/claude.ts`, 2026-12-03), those of subagents too:
  - luxebots' own folder (`home()`: tokens, sign-in, every chat) is closed to Read, Grep, Glob, Edit, Write; only the notes folder (auto memory) of that very turn is open;
  - Edit, Write, MultiEdit, NotebookEdit write only inside the repo (and the notes folder): what a turn changes elsewhere is not kept, so nobody could see it;
  - the turn of someone who is not the owner (`read_root`) reads only inside the repo.
- A guard hook never lets a call through when the hook itself is broken: if the hook throws, the call is refused (`strict`), because by default the SDK lets it go on. A hook that may have to wait for a human has a limit of 24 hours (longer than any run) and refuses by itself one minute before the limit.
- A personal install answers only requests sent to this very machine: `Host` must be `127.0.0.1`, `localhost` or `[::1]` (`OwnHostOnly` in `ui/http.ts`), GET too; anything else gets 403 `{"error":"this server answers only its own address"}`. The company server is called by its own name and every route needs a key, so it does not apply there.
- The home folder opens only for its owner: `sealHome()` runs once when the process builds the app (POSIX `0700`; on Windows one `icacls` command that removes inheritance and leaves only the current user, SYSTEM and Administrators). If it cannot be sealed, it prints one warning sentence to stderr and runs anyway.

## Run

```bash
npm run check   # tsc --noEmit
npm run lint    # Biome
npm test        # node --test; FakeBrain + FakeHumans, no network
```

Real smoke (costs subscription quota, ~$0.01): `new ClaudeBrain().run(newBrainRequest({ ..., output_schema }))` returns ``structured = { passed: true, bugs: [] }``.

## Trace and UI

`Brain.run(request, trace)` emits `TraceEvent(kind=delta|text|tool_use|tool_result|diff|result)` for each step.
`Agent.run(task, trace)` passes it on; `Orchestrator(onTrace=...)` receives `(feature_id, role, event)`.
Only for the human to watch, not used for logic.
`delta` = each piece of text while the model is typing (`includePartialMessages`), the UI merges them into one live line and then `text` replaces it.
An agent with `output_schema` by default writes no text (tool → JSON), so `NARRATE` (in `agents/agents.ts`) makes every role say 1–2 sentences before each step; without it there would be nothing to stream.

Chat UI (`src/ui/`): React + TS (Vite) in `web/`, built to `web/dist`, `node:http` serves it + SSE (`Channels` replaces Slack; no WebSocket: only one direction, server→browser, is needed, and replies are POST).

- `npm start` in `web/` = Vite :5173 hot reload (dev); `npm run build` in `web/` writes `web/dist`, and the server `node src/cli.ts --port 8765` serves that folder. The `PORT`/`REPO` environment variables of the old Makefile are gone: the port is `--port`, the project follows the workspace (see [auth-and-settings.md](auth-and-settings.md)).
- Dark/light: the theme button in the top bar, remembered through `localStorage`, dark by default.
- Performance: SSE is batched by `requestAnimationFrame` (one render per frame even with hundreds of deltas); a hidden tab batches with a timer, because the browser stops frames in a hidden tab, yet a new slip must still reach the bell (2026-11-24). Transcript lines are `memo`.
- Transcript: text, `⚙ tool`, `↳ result`, coloured diff (from the `structuredPatch` of Edit/Write), `✔ result`, the Approve/Reject gate card.
- Run for real end to end on 2026-11-05, $0.26–0.48/feature.

## Not done yet

- The Slack adapter (`SlackChannel`) and the endpoint that receives interactions: the contract is in `orchestrator.md` (there is only `integrations/slack.ts`, one-way).
- Staging by compose, deploy script, `ReleaseSet` (Plan 2: Auto Deploy & Monitor after `PR_MERGED`, see "Staging, Git MR/PR and deploy" in `orchestrator.md`).
- External MCP tools: not needed yet; `BrainRequest.functions` (in-process) is there when needed.
- `CopilotBrain`.

## Base modules and deliberate design decisions

Base modules and shared services of `src/`:

- `src/std/aio.ts` (layer 0): the part of asyncio that Promise lacks: `Lock`, `Queue`, `Event`, `sleep`, `timeout`, `abortable`, `spawn` (returns a `Handle` with a `signal`), `isAbort`. Cancelling = one `AbortSignal` passed down to every place that waits; `isAbort` tells it apart from a real error.
- `src/std/compat.ts` (layer 0): the one home of the small functions: `ValueError`, `KeyError`, `OSError` + `isOSError`, `Json`, `errorText`, dates and times (`isoSeconds`, `isoDate`, `hourMinute`, `dayMonthTime`), `splitLines`, `pyRepr` (the repr of a string), `pyReprJson` (the repr of a JSON value: `None`, `True`, list, dict), `pyStr` (the str of a JSON value: a string stays as it is, the rest is repr), `pyDumps`, `fixed(x, n)` (Python's f-string `.nf`: rounds half to even; inside it is `pyRound`, not exported), `pyG` (`%g`), `relativeTo`, `readJson` (a broken JSON gives an error that names the file), `isFile`/`isDir`/`resolveReal`, `which`, `sha256Hex`, `comparePaths`, `pieces` (cuts a long message, never in the middle of a surrogate pair), `reason`. No file keeps a copy of its own; `core/domain.ts` keeps only one function of its own, `scalarStr`, for the scalar numbers of `describe`.
- `src/std/difflib.ts` (layer 0): `SequenceMatcher` (with autojunk), exactly the part of `difflib` that `repo/undo.ts` and `repo/browser.ts` use.
- `src/core/wire.ts` (layer 0): types only, imports nothing: the JSON shapes the server answers the web UI with (`StatusBody`, `FeatureSummary`, `Chat`, `BotStatus`, `AccountStatus`, `SettingsStatus`, `InboxStatus`, `RoutineStatus`, `Scorecard`, `ProposalRow`, `RateLimit`, `CommandRow`, `JobView`, `JobMsg`, `JobsBody`). The server's handlers and `status()` return exactly these types; `web/src` does `import type` from here and keeps no hand-written copy. Types only, so the body does not change by a single byte.
- `src/std/toml.ts` (layer 1): a small TOML reader (`parseToml`) for `checks.toml`: tables, arrays of tables, dotted keys, strings, numbers, bools, arrays, inline tables; it does not read dates and times.
- `src/std/redact.ts` (layer 1): `Redactor`, which takes secrets and personal data out of the strings of an export and keeps one numbering of placeholders for all of them; pure, nothing is read from the machine (see "Export and redaction" below).
- `src/std/proc.ts` (layer 1): child processes: `launch` (a `.cmd` too, on Windows), `exec` waits with a time limit and gathers the output (`onOutput` gets the new text every 500 ms), `stop` stops the whole child tree. It knows nothing about checks.
- `src/core/flow.ts` (layer 1): the pure part of `checks.toml`: `Flow`, `HoldRules` (the `[change_gate]` table), `CheckResult` and its text; with `gateKey`/`gateOfKey` (the key of a slip); no files, no processes, so that the state machine can import it.
- `src/repo/widgets.ts` (layer 1): what the output of a known CLI says (test counts, type errors, build time), read without a model: `reader` for a live command, `viewOf` for a finished output; pure. See [harness-loop.md](harness-loop.md).
- `src/std/seal.ts` (layer 0): reads back what an older luxebots sealed for this OS user (DPAPI through PowerShell on Windows, the bytes as they are elsewhere): only `unseal`, kept for `core/secrets_migration.ts`; nothing seals any more.
- `src/core/secrets.ts` (layer 0): `Secrets`, every credential luxebots keeps in one plain JSON file, `<home>/secrets.json` (mode `0600`, not encrypted yet): `get`, `set`, `put`, `drop`, `list` (never a value), `on`, `refresh` (hot reload on the server's clock), and `KNOWN`, the one table of names; it imports node builtins only, so every layer may use it. `src/core/secrets_migration.ts` (layer 1) moves the older places into it, with a backup. See "Credentials: one store" in [auth-and-settings.md](auth-and-settings.md).
- `src/mail/oauth.ts` (layer 1): the mailbox owner's sign-in to a mail provider, the part that is the same for every provider: auth code + PKCE in the system browser, the token cache kept as a secret (`outlook.oauth`, `gmail.oauth` of `Secrets`), refreshed when about to expire, `retire`; the class `OAuth`.
- `src/mail/graph.ts` (layer 3): Microsoft Graph without the mail: `GraphAuth` (a child of `OAuth`) and `graphGet`; this module imports no mail.
- `src/mail/google.ts` (layer 3): Google without the mail: `GoogleAuth` (a child of `OAuth`) and `googleGet`, `GoogleError`; this module imports no mail.
- `src/mail/mime.ts` (layer 1, pure): the MIME text of a Gmail message: `decodeWords`, `bytesText`, `htmlText`, `addresses`.
- `src/mail/source.ts` (layer 4): the sources of mail: `MailSource`, `MockSource`, `OutlookSource` (built on `mail/graph.ts`), `GmailSource` (built on `mail/google.ts` and `mail/mime.ts`), `graphThroughMcp` (MCP), `Mail`, `Meeting`, `InboxError`; no service. `mail/inbox.ts` is the service on top of it and does not import back.
- `src/mail/mailboxes.ts` (layer 5, next to `agents`): `Mailboxes`, the inbox's register of mailboxes: which kinds exist, the sign-in and source of each mailbox, the owner of a mailbox, add, replace, remove. `mail/inbox.ts` keeps the calendar, the mail store, the notes and the commands.
- `src/cli.ts`: the entry point (`luxebots`, `serve`, `user`, `chat`): `main(argv)` returns the exit code, `UsageError` prints the usage and exits 2; `compose(parts)` builds everything the whole process shares; `chat(args, deps)` is the terminal chat (see [tui.md](tui.md)). `src/ui/server_record.ts` keeps the record `<home>/server.json`: which process is running the app on this home; `src/ui/tui/` is the terminal client (`Client`, `Screen`, `TuiChat`, `style.ts`) and belongs to the layer `ui`, so the layer order line does not change.

**Deliberate design decisions:**

- The inbox's Microsoft sign-in runs in the system browser: auth code + PKCE back to `http://localhost:<port>`, received by a temporary `node:http` server (no device code, so as to fit an app registration with the redirect `http://localhost`). Details in [inbox.md](inbox.md).
- The inbox reads both Outlook and Gmail (2026-11-24): several mailboxes in one inbox (`outlook`, `gmail`, `mock`; `inbox.json` has `mailboxes`), the Google sign-in uses the same `OAuth` frame (redirect `http://127.0.0.1:<port>`, needs a client secret), tokens `outlook.oauth` and `gmail.oauth` in `Secrets`. `/inbox outlook <client-id> <tenant-id>` replaces `/inbox setup`; added `/inbox gmail`, `/inbox login [outlook|gmail]`, `/inbox remove`; `GET /api/inbox` returns `mailboxes` in place of `source` and `owner`.
- A failing mailbox does not stop the other one: a note `inbox: could not fetch <Label>: <reason>` once per reason, and an error line in the list, in `/inbox` and in the summary, while the summary still comes out on time.
- The Gmail client secret (`gmail.client_secret` of `Secrets`) enters only through the web (Settings › Connections): `secretRefusal` refuses `/inbox gmail …` and `GOCSPX-` in VS Code, Telegram, Discord and Slack.
- `Orchestrator.restart()` stops (aborts and waits for) the running agents of the feature before it deletes (the `/delete` command keeps its name).
- `Orchestrator.handle` runs `step` on a copy before it writes the event to the log. An event that `step` refuses (for example a plan of the wrong shape) does not enter the log, so a feature is not left stuck and unable to replay.
- `Feature.replay` catches the errors of `step`: a log that cannot be replayed halts exactly that feature (`its event log cannot be replayed: …`), and does not break `features()` of the whole project.
- The gated flow can be switched on and off with `/settings flows on|off` (kept in `settings.json`, read directly, no restart needed) and is **off by default** (for the time being, to focus on the developer agent in the lobby). The flow's code and tests stay as they are; when it is off, every way in is closed and an old feature is frozen and hidden (its log remains, and it runs on when it is switched back on). Details in [auth-and-settings.md](auth-and-settings.md), [lobby-and-gates.md](lobby-and-gates.md), [orchestrator.md](orchestrator.md).
- One kind of slip, one way to answer (2026-11-23): a feature's gate, the `change` of a chat's developer and a `tool` waiting for approval are all slips (`slip`; on the wire an `ask` message, of type `SlipMsg`) with a `kind` (`gate`/`change`/`tool`) and a `key` that always begins with the kind; the web, `/approve`, `/reject`, the buttons of the chat apps and VS Code's picker all go through one funnel (`ui/slips.ts`: `GET /api/slips`, `POST /api/slips/answer`), and whoever answers first wins. Details in [lobby-and-gates.md](lobby-and-gates.md).
- A chat's developer has its changes approved (`changes.ts`): the files it writes are gathered into one change, the repo's checks run, and if it qualifies (`flow.selfPass`, the same rule as a feature's change gate) it passes by itself, otherwise it becomes a `change` slip for a human to approve; Reject puts the files back and opens a turn to redo the work. The developer never waits for this slip. Details in [harness-loop.md](harness-loop.md).
- An approval mode like omp's (`/settings approval yolo|exec|always-ask`, default `yolo`; `exec` is the new name of `write`, an old `settings.json` still reads): the developer's tool waits for a human to approve before it runs (a `tool` slip, approve once, approve for the whole chat, or refuse with a note for the model). Details in [agents.md](agents.md) and [auth-and-settings.md](auth-and-settings.md).
- Steering like omp's: a message a human types while the developer works is a `steer` (goes into the running turn) or a `follow_up` (the next turn); a `delivered` message says the agent has read it, taken from the SDK's `user_message_uuids`, and if the frame has no such list, the next `assistant` frame of the main agent is the fallback. A message that has not reached the agent can be taken back, and Stop returns them to the composer. Details in [agents.md](agents.md).
- `/retro` replaces the old steering report: it gathers what keeps going wrong across every change of the developer and every feature, with one rule or one proposed check for each place; `/retro apply <n>` has the developer put the proposal into a file. Details in [harness-loop.md](harness-loop.md).
- `/stats` counts the chat developer's changes alongside the features: the number of changes, approved, passed by themselves, sent back, the check that was red most often, the money per change that passed, by week. Details in [harness-loop.md](harness-loop.md).
- Four deliberate changes (2026-11-24):
  - the shell commands of a chat's developer are kept in the change (`repo/shadow.ts`, `BrainRequest.watch_shell`, `HarnessTool.shell`), so Reject puts back the files that `Bash` or the editor's terminal changed too. See [harness-loop.md](harness-loop.md) and [agents.md](agents.md);
  - the follow-up queue belongs to the server (`chat/queue.ts`): one card for each turn that ends `done`, every tab sees the same queue, it stops when a turn is `stopped`/`failed` and after a restart. See [lobby-and-gates.md](lobby-and-gates.md) and [web-ui.md](web-ui.md);
  - a message with only an image can be sent: the route accepts it when there is text or an image, the lobby skips the router, the model does not receive an empty text block, and the chat title is `N image(s)` (in the chat apps too, see [chat-apps.md](chat-apps.md));
  - operating system notifications: the bell has a "Desktop alerts" button (off by default) that reports a new slip and a turn that ended or failed when the page is not being looked at (`web/src/alerts.ts`). See [web-ui.md](web-ui.md).
- `repo.fingerprint` and `repo.mapOf` are async (`execFile` and `fs/promises`): a long-running git does not block the event loop.
- Ctrl+C / SIGTERM: closes the server and every connection, waits for `app.stop()` for at most 5 seconds and then `process.exit(0)`, so that the SDK kills the child `claude` processes.
- Every place that sorts paths uses `comparePaths` (case-insensitive on win32, like Windows), so that the order of lists and prompts does not differ between machines.
- Refusing secrets: two rules in `ui/commands/table.ts`, both asked by `Commands.run`. `secretRefusal(said, via)` is for every way in (VS Code, Telegram, Discord): it blocks `sk-ant-`, `hooks.slack.com/`, `GOCSPX-` and `/inbox gmail` (the Gmail client secret), `/login`, `/code`, `/secret` (the command of the Keys & tokens card) and `/<app> token`; a real command that is not a chat app (`/search token`, `/learn token`) still runs, `/<unknown word> token` is still blocked. `appBarred(cmd, apps)` applies only to Telegram and Discord chats: `/logout` and `/<app>` (the apps' own command) are refused there, not when typed in the web or VS Code. The web UI does not go through `secretRefusal`: putting a secret into the harness through the web is intended (where `/login anthropic api-key`, the bot token, the Slack URL and the Google client secret are typed). See [chat-apps.md](chat-apps.md), [vscode.md](vscode.md).
- A long Telegram answer is cut by `pieces`, shared with Discord: it never cuts in the middle of a surrogate pair (an emoji).
- QA's page diff in the browser keeps the content lines that begin with `--` or `++` (the first version filtered them out; luxebots builds the lines from `getOpcodes`).
- A `checks.toml` with a missing field reports it in words, naming the field and the file, instead of KeyError's `'run'`.
- `effort` from the web body is normalised right at the edge (`/api/lobby`, the editor endpoint): a value that does not exist becomes `null` (the router decides), like "auto".
- The cost-limit line reads `limit 10.00`.
- A routine has exactly one kind, in the order `memory > cleanup > report > news` everywhere (lobby, `reports/routines.ts`, `/routine`).
- The tool line of VS Code and of the chat apps is printed when the tool finishes, in the form of the web block's head (`[+] Read a.ts - 58 lines - 0.4s`); a feature's agent prints `[/] role fid` and `[+] role fid - …`.
- The tech-lead's prompt names the coder roles in lower case (`ai-engineer, software-engineer, ui-engineer`).
- The Discord status says "To reach it: Add the bot …" with the invite link.
- `ClaudeBrain`: only an error of the SDK stream becomes `BrainError` (retryable); an error when writing the `Ledger`, or an error of the trace callback after the run has finished, is not wrapped, so a run that has already been paid for is not run again.
- `ClaudeAuth.loggedIn()` remembers the answer for 30 seconds, and a query that began before the credential changed does not store the old answer (a generation counter).
- A criterion in string form in an old log is ignored in the spec slip and the feature record.
- The `tools` of an editor request that is not an array counts as no tools, and no error is thrown.
- `/help` and the web's command table (`GET /api/commands`) are both built from one `COMMANDS` table in `ui/commands/table.ts`: each line `/command <argument> (description)`, and a new chat app gets a line `chat from <label>` by itself. The text and the order differ from the hand-written `HELP` of the first version.
- A command that is not in the app (a build without that part: `/inbox`, `/routine`) answers with one common sentence `<command> is not available in this app` (the first version: "the inbox is…", then "… on a company server yet", also in the terminal chat's app).
- The "Fetch now" sentence after `/inbox mock` and after an already signed-in `/inbox login …` depends on where it is typed: the web has a button, so only "Fetch now in Settings › Connections.", VS Code and the chat apps have only commands, so "Fetch now with /inbox."; usage and errors do not have that sentence.
- Codex: a parameter that the engine does not have (tools, subagent, `after_edits`, `max_calls`, budget, sandbox, `cache_ttl`, `steers`, hooks) is named at the end of the prompt with "(Unavailable on this engine: …)" (the first version named only tools); an invalid effort drops the `model_reasoning_effort` flag (the first version always passed that flag).
- The note about picking up after a restart (`picking up after a restart: …`) calls the job `staging` or `deploy` instead of the class name.
- A web request body that is not valid JSON, or not an object, gets 400 with the reason ("the body is not valid JSON", "the body must be a JSON object"); `/api/lobby` without a string `text` is also 400.
- A broken Telegram update puts `event: <reason>` into `error` in the bot's status (the first version did not record it) and the bot keeps running.
- The report routine keeps the reason when git gives no result: `(git is not installed)`, `(git: fatal: not a git repository…)`, `(git did not run: …)`; there is a single git runner (`repo.gitRun`), and `repo.git` returns only `Buffer | null`.
- One rounding rule in `src/`: every amount of money and every displayed number goes through `fixed` (half to even, like Python's f-string), including the inbox's `cost_usd`, stored with `fixed(total, 4)`. The cost in the routine list used to use `toFixed` (half up, `$0.063`); now it is `$0.062`. Exception: the web still formats with JS `toFixed` (for display only; the web cannot import `std/compat.ts`, and a cost computed from token prices hardly ever lands exactly on a binary tie at 3 digits).
- A value that is not a member of an enum (`Gate`, `Role`, `EventKind`, `Verify`, `BugKind`) is named as in Python: `'x' is not a valid Gate`, and a missing or `null` value is `None` (one `member` function in `core/domain.ts`; before, two functions, and a missing `gate` showed `undefined`).
- A feature's name goes through one function `title(f)` (`orchestrator/state.ts`): the title of the spec (also merged onto one line and cut at 80 characters, 79 plus `…`, the same rule as the request), and if there is none, the request merged onto one line (over 80 characters it is cut to 79 and `…`), and if the request is empty, the feature's id. It is used in the Work pane (Waiting for you), the routine report, the feature's name in memory (the verbatim `title(f)`) and the feature record.
- `Unsupported` (`codex` or `agy` is not installed, the request needs a write tool, the provider is not on this server) is an error class of its own, not a `BrainError`: `runAgent` stops at once and does not retry (before, it counted as a retryable error).
- An answer to a gate slip with a wrong `gate` in the key gets 409 `nothing waits at <key> in <channel>` (the `decide` route with a `gate` body is gone; before, 500).
- A plan edited by a human that lacks a key gives the error `invalid plan: missing <key>` (before, `invalid plan: 'role'`).
- A broken `inbox.json` or `routines.json` (bad JSON) gives an error that names the file (`<file>: <reason>`) through `readJson`.
- `inbox_read` with a mail number that is JSON `null` returns `error: no mail #: the numbers are in the /inbox list` (before, `#None`).
- `/api/scorecard`: `cache` is `null` when there is no number yet (before, `{}`).
- An image in an editor request or a Discord message whose type is other than `jpeg/png/gif/webp` is skipped (before, it was sent anyway).
- `Roster.copyTemplate` accepts only a name that really is in `Role`: an empty name, `developer` or an unknown folder is refused with the list of templates.
- The wait between retries and the quota wait (`sleep`) is an option of `Orchestrator`/`AgentRunner`; only tests pass it, a real run uses the real `sleep`, and the text and the delay do not change.
- `proc.stop` on POSIX sends SIGTERM to the whole process group and then SIGKILL after a wait (`STOP_GRACE_MS`), so that a check that ignores SIGTERM does not hold `stop` forever.
- A wrong `change_gate.paths` pattern is refused at once when `checks.toml` is read (naming the pattern and the file).
- An agent's error (`AgentError`) carries the name of that very agent: `developer:`, `<department name>:`, `inbox:`.
- A cache TTL that a human edited by hand in the settings file and that is not `5m` or `1h` counts as not set (the default).
- A sign-in wait that times out reports `not signed in to Microsoft: no answer from the browser in time` (Google: `not signed in to Google: …`); a redirect with a state but with no code and no error description keeps the old sentence. The reason a sign-in was refused is `error_description`, or `error` if there is none (Google sends only `error=access_denied`).
- `LUXEBOTS_EDITOR_TOOLS` with a value that is not `mcp`, `wrap`, `native` stops at start-up with a usage error; an empty value counts as not set (default `mcp`). The `repo …` line at start-up prints the real path, the one the project's key is stored under.
- Two-way Slack (2026-11-23): besides the one-way webhook (`integrations/slack.ts`), luxebots has a Slack bot that takes direct messages (DM) like Telegram and Discord, built on `ChatBridge`: `src/integrations/slack_bot.ts` (Web API, Socket Mode) and `src/ui/chat_apps/slack_chat.ts`. Unlike the other two apps: two tokens (`xapp-` for Socket Mode, `xoxb-` for the bot, both in the `token` field of `slack.json`), a `/` command goes through the Slack command `/lux` (Slack keeps a message that begins with `/`), installed from `docs/slack-app-manifest.json`; `secretRefusal` also blocks text that has `xoxb-`, `xoxp-`, `xapp-` on every way in except the web. The one-way webhook (`/inbox slack`, a routine's `slack`) stays as it is. Details in [chat-apps.md](chat-apps.md).
- The web interface (2026-11-23): details in [web-ui.md](web-ui.md), [agents.md](agents.md) and [office.md](office.md).
  - While the agent works, Enter steers the message into the running turn (like omp), and Ctrl/Cmd+Enter or Ctrl+Q queues a follow-up for after the turn.
  - Stop in the web: `POST /api/lobby/stop` calls `Lobby.stop(chat)`; Esc in the composer or the round button stops the turn.
  - Images in the web: `POST /api/lobby` accepts `images` (at most 4, each at most 5 MB, png, jpeg, gif, webp; 400 and 413 when wrong; not together with a `/` command; never steered).
  - `@` file: `GET /api/files?q=` (`searchFiles` in `repo/repo.ts`, at most 30 paths) for the composer's input box.
  - The `turn` channel message (`{type: "turn", channel, running, ended?}`): live, `Lines` skips it so it does not enter the log; `GET /api/chats` has an extra `running` for each chat. The `delivered` message, the `decision` message and the `ask` of a tool call are also live and do not enter the log.
  - Every `trace` carries `at` (the unix second when the channel pushed the message), so that the transcript can time a tool block; `result` has an extra `context_window` (Claude only) for the context ring in the status line.
  - The dark theme is the default (the light theme only when the user has chosen `light`).
  - The rooftop city scene replaces the garden of the 3D office.
  - The web draws one block per tool call (a card with a state's dot, a plain line and a tree for the light ones, a Task block for a subagent, folded thinking) in place of one folded line for the steps of a turn; details in [web-ui.md](web-ui.md).
  - A tool result is stored longer (40 lines or 8 KB, with `total_lines`, `clip`, the figures of Read, Grep, web, subagent, a compact diff, thinking) so that the block can be drawn in full; the chat apps still take 400 characters and do not see thinking ([agents.md](agents.md)).
  - Checks report live progress: the `job` message and `GET /api/jobs`, the prebuilt CLI readers in `src/repo/widgets.ts` ([harness-loop.md](harness-loop.md)); the web has a jobs table and an Agents table in the Work pane.
  - The web is panes that the user arranges (Chats, Chat, Work, Changes, Preview, Office), with drag and drop, saved in `localStorage["panes"]`; by default Chats | Chat | a right column (Work, and under it Changes, Preview, Office as tabs) ([web-ui.md](web-ui.md)).
  - The repo picker of the personal install has an "Open a folder…" entry for typing the full path of any folder ([auth-and-settings.md](auth-and-settings.md)).
  - The terminal chat (`luxebots chat`) is a client of the HTTP API, not a `Humans` ([tui.md](tui.md)); it chooses the project with the header `x-luxebots-repo` ([auth-and-settings.md](auth-and-settings.md)).
  - **One app per home** (2026-11-24): the process running the app writes `<home>/server.json`; the default command `luxebots` and `luxebots serve` **refuse to start** next to a live record and say who holds it (the server or a terminal chat, pid, port). This is a change of behaviour from before, when two servers on one home could run and the routines and digests were sent twice. The process listens, writes the record and only then does `app.start()`; `App.stop()` cancels and waits for the chat turns and feature runs that requests started (`Background.stop`), so a chat that built its own app leaves nothing running on exit. Details in [tui.md](tui.md).
  - Two routes for the Changes pane: `GET /api/changes` and `GET /api/changes/diff` ([harness-loop.md](harness-loop.md)).
- The developer's changes (2026-11-23) ([harness-loop.md](harness-loop.md), [vscode.md](vscode.md)):
  - Files written by VS Code's tools are also kept for Reject (`HarnessTool.writes`), for a feature's coder too.
  - The lobby's checks do not run when the chat's open change edits `checks.toml`, like a feature's change gate.
  - If `checks.toml` cannot be read, the chat is told `checks not run: <error>`.
- The conductor (2026-12-03, [orchestrator.md](orchestrator.md) "Conductor"): every job that writes files of a project (a feature's coder task, the developer of every chat) shares one tree and stops treading on the others. The new behaviour:
  - a write with a file tool to a file that another job's undecided change holds is refused, even in the owner's chat; `before_write` returns the reason (`string | null`);
  - a plan task waits when a file it declares is held, or is tightly coupled (co-change in git) to a file of a job that is running a turn;
  - a red check while another job has half-done edits does not count and runs again when that job stops (at most 10 minutes).
- Web and guests (2026-12-03, [agents.md](agents.md) "Web", [chat-apps.md](chat-apps.md) "Server channels"):
  - the chat's developer has `WebSearch` and `WebFetch` (before, only the news routine had the web); the company server blocks `WebFetch`, because the page is fetched from the server;
  - the guest of a Discord server has only `WebSearch`, and reads only inside the repo (`BrainRequest.read_root`, a PreToolUse hook; before, a guest's turn could read any file on the machine, `.luxebots/` included);
  - the chat apps (Telegram, Discord, Slack) no longer lose the text the model wrote while a complete message is being sent (`ChatBridge.flush`).
- Security and injection review (2026-12-03): sixteen holes were patched at once, on one principle: the text of a stranger (a web page, an unread repo, someone who is not the owner) does not by itself make anything run or be kept.
  - **Who sits in which seat** ([chat-apps.md](chat-apps.md) "Bot owner and members"): each chat app has one account that is the owner's (`/<app> owner <id>`); anyone else who is allowed is a member, in the DM and in the working channel alike. A member: commands and checks wait for the owner (mode at least `exec`), reads only inside the repo, writes no memory or notes, types no `/` command, presses no slip. A guest: in addition the cheapest model, 20 calls and $0.50 per turn, a limit on the number of sentences, loads nothing of the repo. Each seat has its own session in a chat (`AgentOptions.seat`).
  - **Repo trust** ([harness-loop.md](harness-loop.md) "Trusting a repo"): a repo that has not had `/trust on` loads no `CLAUDE.md`, `.claude/`, skills; `checks.toml` declares nothing (no checks, no flow of its own, no self-pass); commands wait for the owner; a role set to OpenAI or Google refuses to run. `checks.toml` is pinned by its hash: an edited version that nobody has approved does not count.
  - **A chat that has read the web** ([agents.md](agents.md) "Web"): from the first `WebSearch` or `WebFetch` call, the commands, `remember`, `forget`, `save_skill` of that chat wait for a human even when the mode is `yolo`; auto memory notes are refused; `WebFetch` opens by itself only an address the owner typed or one that a search returned. An address of this very machine or of an internal network is never opened.
  - **Checks** ([harness-loop.md](harness-loop.md)): when a command has to ask, the checks at the end of the turn ask too (the `Allow checks?` slip), because they run exactly what the turn has just written.
  - **`save_skill`** goes through the chat's change like every file write (Reject takes it back) and through the approval mode.
  - **Memory:** each brief line and each fact sits on one line (`oneLine`), so a fact cannot open a new paragraph that looks like an instruction; the words of a member and a guest do not count as the owner's words when a fact cites `said`.
  - **Display:** the terminal chat strips control characters from all text from the server; the model's text cannot fake a tool line (a leading `[+]` becomes `(+)`); a link in the web UI shows the real host, a link in a chat app becomes `text (address)`.
  - **Machine:** a personal install accepts only a `Host` that is this very machine (blocks DNS rebinding); the home folder opens only for its owner.
  - A hole found along the way: a file tool could once write outside the repo without entering any change (for example the Startup folder); it is now fenced (see "Invariants").
  - After the merge of git hosting (a worktree per feature, the same day): the worktree lives in the home (`<project>/worktrees/<fid>`), the file tool fence opens exactly that folder to the feature's agent (when the cwd is inside the home, only the cwd is opened); a worktree's `checks.toml` belongs to the remote branch, so it must match the version the owner has read or approved before it may run (`Trust.covers`); `<home>/git.json` (the GitLab/GitHub token) sits behind all the home's fences.

- Export and redaction (2026-12-05; `src/std/redact.ts` `Redactor`, `src/ui/export.ts` `exportLog`, `src/ui/routes/export.ts`, `src/ui/commands/export.ts`; tests `tests/redact.test.ts`, `tests/export.test.ts`): `GET /api/export?channel=&format=md|html&raw=0|1` answers a download (`Content-Disposition: attachment; filename="luxebots-<title>-<yyyy-mm-dd>.<ext>"`) of `UiLog.load(channel)`: a header (title, project folder, time, roles and models seen, total cost without the router, `Redacted: <kind>=<count>` without a value, and a line saying redaction is no guarantee), then the human's lines, the developer's replies (markdown kept; thinking left out), each tool call with its summary and its output clipped to 30 lines, diffs as a fenced `diff`, slips with their answers, and notes. HTML is one page: inline CSS, no script, no address that loads, dark and light by `prefers-color-scheme`; every string of the transcript goes through `esc`, and a reply's fenced code is a `pre`. It is the owner's route like the other per-chat ones (`authed`, and a company server's user reads only their own project's log); `raw=1` (nothing taken out) is the admin's (403 otherwise). The slash command `/export [md|html] [--raw]` answers in the web with the link (`Call.origin` is the address the page was reached at) and the terminal chat saves the file in its folder itself (`Client.export`, `TuiChat.saved`); typed in an editor or a chat app it says where to type it, so a guest never gets a raw file.
  - **`Redactor`** (layer 1, pure: the machine's secrets, identities and host name come in `RedactContext`; the route builds it from `Secrets.list()` and `get`, the git hosts' logins, the signed-in account, the OS user, `os.hostname()`) keeps one numbering for a whole export: a value is one placeholder wherever it comes (`[email-1]`, `[phone-2]`, `[secret:github.token]`), two values are two, and `counts` says how many replacements were made by kind. Every finder yields spans, and where two overlap the lower priority keeps its text: the store's secrets (raw, JSON-escaped, URL-encoded, base64, values of 8 characters or more), vendor credentials (Anthropic, OpenAI, GitHub, GitLab, Slack with its webhooks, Discord, Telegram, Google, AWS, Stripe, JWT, PEM blocks even when cut short, `Authorization: Bearer|Basic`, `scheme://user:pass@`, luxebots personal keys) and values whose key names a secret (`password`, `token`, `api_key`… in env, JSON, YAML, query and flag syntax; counts, ports, code references and `null` are kept), then a home folder (`~`), an IBAN (mod 97), a card (13 to 19 digits, Luhn, and a card's first digits or its grouping), a national id or SSN only next to its word, a public IPv4 and a global unicast IPv6, a MAC, a phone number (`+<cc>`, Vietnamese, US), an email (not `example.com|org|net`, a file name such as `logo@2x.png`, or `git@host`), and the names the machine knows, whole words, any case. A SHA, a UUID, a version, a date, a port, a line:col, a size and a localhost address are never hit.
  - A limit, marked `ponytail:` in `redact.ts`: a name of a person the machine does not know, a postal address and anything in free words stay; a secret that is neither in the store nor shaped like a credential stays; a value split over two lines or written in an encoding not listed stays. Redaction lowers the risk and is no guarantee: the export header says so, and so does the web's Export item and the guide.
  - Redaction runs before an output is clipped, so a clip never leaves the front half of a secret. A quoted value of a secret key is found up to 400 characters (so one pass over a text stays linear).

Left in on purpose: the gold colour of `.r-tech-lead` stays until the repo owner decides the colour rules (`ai-engineer` has moved from the gold band to lime green, links use the text colour, and `colorFor` drops the gold band so no other agent wears gold); the web's `toFixed`.

## Diagrams

The diagrams are in `docs/diagrams/`. Each diagram is a self-contained HTML file (hand-drawn SVG, the default skin of the diagram-design skill) and answers exactly one question; open it in a browser. `docs/architecture/` keeps no other diagram: the tables and text here say what a diagram cannot carry.

| Diagram | The question it answers | Type |
| --- | --- | --- |
| [system-overview](../diagrams/system-overview.html) | Which parts the system has, who talks to whom | Architecture |
| [layers](../diagrams/layers.html) | Who may import whom (the 10 ranks of `tests/layers.test.ts`) | Layer stack |
| [runtime](../diagrams/runtime.html) | Which process runs where; how a personal install and a company server differ | Deployment |
| [state-on-disk](../diagrams/state-on-disk.html) | Which file holds which state, who writes it | Tree |
| [channels](../diagrams/channels.html) | How the system talks to a human, who listens | Architecture |
| [slips](../diagrams/slips.html) | How a decision waits for a human, by which path the answer comes back | Data flow |
| [chat-turn](../diagrams/chat-turn.html) | From the moment the human types to the end of the chat turn | Sequence |
| [change-loop](../diagrams/change-loop.html) | Where the files the developer edits go, from the write to Approve or Reject | Flowchart |
| [conductor](../diagrams/conductor.html) | When a job may write a file: wait, be refused, or write and hold | Flowchart |
| [feature-flow](../diagrams/feature-flow.html) | Which states a feature goes through, what pushes it along | State machine |
| [event-loop](../diagrams/event-loop.html) | How the Orchestrator handles one event | Sequence |
| [agents](../diagrams/agents.html) | Which kinds of agent there are, what each produces, which role runs which kind | UML class |
| [brains](../diagrams/brains.html) | Behind the agent: which provider runs it, where the conversation lives | UML class |
| [memory](../diagrams/memory.html) | Which parts Memory has, who uses which part | Architecture |
| [inbox](../diagrams/inbox.html) | How mail goes from the provider to the mail desk and into the chat | Architecture |
| [web-ui](../diagrams/web-ui.html) | How the web UI turns the server's messages into a screen | Architecture |
| [editor-tools](../diagrams/editor-tools.html) | How a tool runs in VS Code when the model thinks at luxebots | Sequence |

### Diagram conventions

`tests/diagrams.test.ts` checks the lines marked (test); the rest is the drawer's job.

- **File** (test): `docs/diagrams/<slug>.html`, one diagram per file, named in the table above. The CSS is in the file, the SVG is inline, no script, and the only thing loaded is fonts from Google Fonts. LF, `lang="en"`. The `viewBox` is 960 or 1280 wide; the SVG's `min-width` equals that width and the frame's `max-width` is no narrower. `<svg role="img">` has a `<title id="<slug>-title">` and then a `<desc id="<slug>-desc">`.
- **Text:** the prose (titles, `<desc>`, legend, region labels, note sentences) is in English. Everything that names code (class, function, field, file, route, state, event) stays as in the code. The kind tag in a box's corner and the arrow labels are upper-case ASCII, at most 14 characters. Comments in the file are in English. Titles and note sentences use Noto Serif, names use Geist, technical detail uses Geist Mono.
- **True to the code:** every name, relation and number is true to the current code. A box that is a module gives its file, counted from `src/`, from the repo root or from `web/src/`, and that file must exist (test). No line numbers. When a code change makes a diagram wrong, redraw that diagram.
- **Meaning of a box**, the same in every diagram:

  | Kind | Meaning | Legend |
  | --- | --- | --- |
  | light orange fill, orange border | the one or two things this diagram is about | says what it is |
  | white fill, strong border | code that runs in the server process | `Runs in the server` |
  | blue-grey fill | where a human reads and types (browser, terminal, VS Code, chat app) | `The human's windows` |
  | grey fill, double line at the bottom | state on disk (file, SQLite) | `State on disk` |
  | very light fill, faint border | another process or a third-party service | `Outside the server` |
  | dashed border | exists only when enabled or configured | `Only when on` |
  | rounded region, near-transparent fill | a real boundary (process, layer, phase), not used to arrange things for looks | none |

  The double line at the bottom is this set's addition: in the default skin the "state" box and the "window" box are almost the same colour. `feature-flow` uses the "window" kind for the state that waits for a human to sign; `web-ui` uses it for code that runs in the browser.
- **Meaning of an arrow:** solid grey is a call or a message inside the process; orange is the diagram's main path; blue crosses a process boundary (HTTP, SSE, CLI, an external API); a dashed line is asynchronous, a return, or a path that exists only sometimes. UML class, sequence and state machine add the symbols of their own kind (hollow triangle, lifeline, start dot).
- **Legend** is a strip at the bottom named `LEGEND` (test), listing exactly the kinds of box and arrow the diagram uses, no more.
- **Budget:** no more than 9 boxes, 12 arrows, 2 orange elements, 2 note sentences. Past that, merge the things that always go together into one box (several names in one box), or split the diagram. Three diagrams exceed it on purpose because they are drawn in full from the code, divided by region: `feature-flow` (18 states), `layers` (10 ranks in 5 layers), `state-on-disk` (16 file boxes).
- **Geometry:** a 4px grid; arrows are drawn before boxes; the skill's six connector rules stand (only right-angle turns rounded with r=8, a label 6 to 10px from the line on a masking background, no overlapping lines, one anchor point per arrow, no passing behind a box that is not an endpoint, a label's masking background is not cut by a box drawn later). Absolute coordinates: no `transform`, no `<tspan>`.

## Topic index

The old bullets of the section "Done (2026-11-06)" have been split by topic, each bullet in exactly one file.

| File | Content |
| --- | --- |
| [agents.md](agents.md) | Bash, retry and time limits, the developer and the crew, COMMON.md, the router, persona = file, the quality rules of phase 1 |
| [harness-loop.md](harness-loop.md) | Checks and the flow the repo declares, the change gate by risk and what is always left for a human to see, Reject is a real undo, the lobby developer edits until green, QA tries the running app, the feature record, the steering loop, the scorecard, routines, `/learn` |
| [lobby-and-gates.md](lobby-and-gates.md) | The gated flow from the chat, the gate picker, the gate popup, editing the spec/plan, structured events, the lifecycle |
| [vscode.md](vscode.md) | Copilot Chat as the chat window, Agent mode, tools by where the request is sent from, context/images/Stop, `/` commands |
| [chat-apps.md](chat-apps.md) | Telegram, Discord and Slack as chat windows: installing the bot, receiving messages (long polling, Gateway, Socket Mode), messages being written, gate slips with buttons, digest and reports |
| [web-ui.md](web-ui.md) | Design (dark by default), the layout by panes (the tree, drag and drop, keys, saving, narrow screens, the Chat pane kept alive), the top bar, the Chats, Work, Office, Changes, Preview panes, the Settings sheet (Account, Models, Connections, Routines, Scorecard), the chat's ⋯ menu, icons, composer, command menu, stream and subagent, omp-style tool blocks, transcript, dock (queue, progress, jobs table, Agents table, status line), the chat API, CSS, history, the bell |
| [tui.md](tui.md) | The chat in the terminal (`luxebots chat`): a client of the HTTP API, the screen, keys, slips, the `-p` print mode, one app per home (`server.json`), limits |
| [office.md](office.md) | The 3D office: the scene and the city beyond the rooftop, the director, the state of each role, guests and gates |
| [auth-and-settings.md](auth-and-settings.md) | CLI + home, identity, sign-in, `/settings`, quota, model/effort, cost per turn, project by workspace |
| [company-server.md](company-server.md) | Company server mode: personal keys, project by (person, workspace), a web UI per user |
| [inbox.md](inbox.md) | The Outlook and Gmail inbox: the mailboxes, sync, summary, the inbox agent and three tools to read mail (through the MCP server for Outlook, or the fetch path), notifications, commands |
| [orchestrator.md](orchestrator.md) | State machine, gates, review, plan and DAG, picking up after a restart (a document of its own) |
| [../standards.md](../standards.md) | The project's standards: tools, layers, OOP and SOLID as applied here, clean code, naming, tests, documentation, and the conventions for commits, branches and pull requests on the host |
