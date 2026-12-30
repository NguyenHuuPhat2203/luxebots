# core-values

## Done

- `src/core/domain.ts`: comments out; `Approval` now comes from `wire.ts` (F8), `TraceKind` is derived from `ChannelMessage` (F10); `Plan` split into `checkTask`/`assertAcyclic` with a `Set` of ids (F58); `planFromDict` split into named field readers and `parsePlanTask`; `describe` split; `enumMember` and the unknown-dependency error no longer use the Python helpers (F25); call limits are named constants; full names.
- `src/core/wire.ts`: comments out; no name or shape changed.
- `src/core/flow.ts`: comments out; `fnmatch`, `signals` and `selfPass` split into small functions; return shapes declared; limits named.
- `src/core/release.ts`: comments out; the GitHub body and `package.json` are read through a checking function; named constants.
- `src/core/home.ts`: comments out; SIDs, modes and file names are constants (F49); `projectDir`/`unclaimedDirFor` split into named helpers.
- `src/core/users.ts`: users file cached behind its stamp with a map by key hash (F12, performance candidate); read with `readJson` and checked entry by entry, so a broken file names itself; test added for a change made by another process.
- tests of the slice: comments out (a step's words became assertion messages), full names, declared types; the long answer-check test has a `runAnswerCase` function. No assertion removed. `tests/domain.test.ts` expects the new quoting of the unknown-dependency error.

## For the architecture docs

### core/domain.ts

**module**

- Domain objects shared by every layer. Plain data and the small functions that make or read it; no I/O and no SDK imports. The one outside call is `fenced`, which takes its marker from `node:crypto`.

**enumMember**

- `enumMember` checks a value from outside against a const object of kinds and refuses any other with an `InvalidValueError`.

**Role**

- Agent roles from the proposal: one per team, the tech-lead (planner) and the router (classifies lobby input; not a team member).
- `SOFTWARE_ENGINEER`: a feature's coder, and in a lobby chat the developer (the IT department)
- `DEVOPS_ENGINEER`: reviews a feature's change for security (the `security` step); it deploys nothing
- `TECH_LEAD`: the planner inside a feature
- `ROUTER`: classifies each lobby message: department + model/effort

**asRole**

- `x` as a Role; a ValueError for a string that is no role.

**ALIASES**

- The names a request may carry instead of a model's id, and what the router and a plan pick from. Claude Code runs the newest model it knows of each, so no version stands in this code. `fable`, the dearest, is a human's pick only.

**asAlias**

- `x` as an Alias; undefined for a name that is none.

**EFFORTS**

- The reasoning efforts, least first. Which of them a model takes: `ModelChoice.efforts`.

**AUTO**

- A pick that leaves the model or the effort of a message to the router.

**asEffort**

- `x` as an Effort; null for anything that is none.

**TTLS**

- How long a conversation's prompt cache can live.

**asTtl**

- `x` as a Ttl; null for anything that is none.

**ImageType**

- The image types the model API takes.

**asImageType**

- `x` as an ImageType; null for any other media type.

**Attachment**

- An image or a PDF the human attached to a message: base64 bytes and media type. `name`: what a PDF's file is called.

**Steer**

- Words the human typed while a run works (a steer): `id` is the client's own, told back by `BrainRequest.on_delivered` once the model has read them.

**INSTRUCTION_READ**

- What `BrainRequest.on_delivered` is called with when the run's instruction itself was read, not a steer.

**AgentAssignment**

- Unit of work handed to one agent. `channel` = where it runs and what its session is kept under: a feature's id (ties PRs across repos, FEAT-123) or a lobby chat's.

**SandboxPolicy**

- What a role's shell commands may reach. Default: no network, no escape hatches, and nothing that rewrites the human's git history or working tree (the persona says why).

**BUILTIN_WRITERS**

- Claude Code's own tools that write files.

**FILE_WRITERS**

- Tools that write files: Claude Code's, and the editor's stand-ins for them (VS Code Agent mode).

**APPROVALS**

- Which tool calls a human is asked about before they run (`/settings approval`): `yolo` none, `exec` the ones that execute (a command, a subagent), `always-ask` those and the ones that write a file.

**Tier**

- What a tool may do: read, write files, `exec` (run a command, spawn a subagent), or `keep` something that outlives the turn and no change holds (a fact of the memory, a skill).

**EXEC_TOOLS**

- Tools that run commands or spawn subagents (KillBash is KillShell's older name).
- resumes a subagent by its id: it runs one again

**tierOf**

- The tier of a built-in tool. Every other tool counts as reading by its name: the harness's own tools are never put to a human. A lent tool that writes a file (`HarnessTool.writes`: an editor's edit tools) is the one exception, and the brain says so itself (`can_use_tool`'s `tier`), since its name tells nothing. An editor's terminal is left to the editor, which asks before each command by its own rules.

**isOwnerMcp**

- A tool of an MCP server the owner added (`core/mcp.ts`), named `mcp__<server>__<tool>`: it runs somebody else's code, so it counts as executing. The harness's own server, `luxebots`, is not one (its name is never a server of the owner's).

**needsApproval**

- Whether `mode` asks a human before `tool` runs (`tier`: when its name does not tell). No mode asks about what is kept: the handler has its own reason to (`BrainRequest.approval`).

**SessionFork**

- A conversation to continue as a copy: the provider session `session` as it stood at its message `at` (null: all of it). The original is left as it was.

**BrainRequest**

- What an agent asks of a brain. Written for Claude Code's engine (`claude_code`, the hooks around its tools); another provider honours what it can and names the rest to the model (`codex.ts`). `tools` both restricts and auto-approves the tool set.
- `fork`: Continue `session_id` as a copy (a new session id comes back, `session_id` is left as it was), up to its message `at` (null: all of it). Ignored when there is no `session_id`, and by an engine that cannot copy a session (only Claude Code can).
- `maxCalls`: model calls; past them the agent is told to wrap up, stopped at 1.5x
- `subagents`: the model may spawn these (Agent tool)
- `afterEdits`: of those, the ones it spawns once it changed a file
- `functions`: harness-side tools the model may call
- `images`: sent with the instruction as one user message
- `claudeCode`: Run as Claude Code in the repo: its own system prompt with ours appended, plus the repo's CLAUDE.md, .claude/ settings, hooks, agents and skills. False: our prompt alone, no repo settings (the router, a classifier).
- `trusted`: The repo's own files may decide what runs: its CLAUDE.md and `.claude/` (settings, hooks, agents, skills) are loaded. False (a repo its human has not trusted): Claude Code's prompt still, nothing of the repo's, and an engine that cannot keep to that refuses the run.
- `cacheTtl`: How long the conversation's prompt cache lives: "1h" or "5m"; null leaves it to Claude Code (an hour on a subscription within its usage, five minutes otherwise).
- `steers`: Waits for the next message the human types while this run works (a chat's developer); each reaches the model once its current step is done. null: the instruction is the run's only message.
- `onDelivered`: Called with the `id` of a steer once the model has read it (the message came back as consumed): a UI shows it delivered. `INSTRUCTION` instead of an id: the instruction itself has been read (the model answered it once). Never called for a steer that was not read, and never by an engine that takes no steers.
- `onControl`: Called with what the caller may do to the run's subagents once the run is live, and with null when it is over: a chat's developer lends it so a human can stop one subagent. An engine with no subagents to stop never calls it.
- `beforeWrite`: Called with the path a file tool is about to write, before it writes (a coder's task keeps the file as it was, for an undo) -> null lets the write go on; a text refuses it and is what the model reads (another job holds that file).
- `readRoot`: Reads stay inside this folder (absolute; a turn someone other than the owner asked for: its repo): Claude Code's Read, Grep and Glob are denied a path outside it, and the run neither reads nor writes the notes of Claude Code's auto memory. null: they read anywhere but luxebots's own state.
- `web`: Around each web call of the run (Claude Code's WebSearch and WebFetch, a subagent's too): see `WebWatch`. null: none is watched.
- `watchShell`: Around each shell command of the developer (Claude Code's Bash, an editor's terminal), so the files it changes are kept like a file tool's writes. null: no command is watched.
- `beforeStop`: Called when the agent is about to end its turn (true: it wrote a file with a file tool in this run; `said`: its last words, the answer): a text sends it back to work with that text, null lets it stop.
- `approval`: Which tool calls wait for a human (`approval`, see `needsApproval`) and how they are asked: `can_use_tool` gets the tool and its input and answers null to let it run, or why it may not. `tier` comes with a tool whose name does not tell it (a lent tool that writes a file). Only a chat's developer is given a handler. Calls of a subagent pass: the spawn was asked. Under `yolo` the handler still hears of each call that executes, and in every mode of each that keeps something (`HarnessTool.keeps`, tier `keep`): it lets them run at once unless it has a reason of its own to ask (its chat has read the web).
- `mcp`: Which of the owner's MCP servers (`core/mcp.ts`) the run may use, by who runs it. null: none (a guest's turn, a run with no repo settings of Claude Code). Only Claude's engine honours it.

**McpAccess**

- Who asks for MCP servers: the role (or custom agent) name, and whether the run can change nothing (no file, no command).

**writesOrRuns**

- Whether a tool writes a file or runs a command: the one rule for "this role is read-only".

**canWriteOrRun**

- Whether a run with these tools and lent functions can write a file or run a command.

**RunControl**

- What a live run lets its caller do to the subagents it started (`BrainRequest.on_control`).
- `stopTask`: Stop the subagent task `id` (a `task` trace line's `task_id`): the run itself goes on.

**ShellWatch**

- Called around a shell command of the developer (Claude Code's Bash, an editor's terminal): `before` when it is about to run, `after` once it ran or will not run. A command run in the background is watched until the turn ends, unless `over`: it was denied or failed, so nothing is running.

**WebWatch**

- Called around a web call of a run: `before` when it is about to run -> null lets it run, a text refuses it and is what the model reads (it may wait for a human first); `after` with the text it returned (a search's results, a page).

**newBrainRequest**

- a field handed over as `undefined` (an optional callback not lent) keeps its default

**Subagent**

- Someone an agent may spawn for a consult (the tech-lead's consultants, the developer's crew). Data, not code: a new one is a new entry, not a new class.
- `description`: when to use it - the spawning agent reads this to pick
- `model`: null = inherit the spawning agent's model

**HarnessTool**

- In-process tool exposed to the model; `handler` returns the text the model sees. `read_only`: it changes nothing, so Claude Code may run it alongside the other calls of the same model message (MCP `readOnlyHint`); any other tool runs alone, in order. `writes`: the file a call is about to write (an editor's file tools), handed to the request's `before_write` before the handler runs (a refusal is the call's error, and the handler does not run); null: it writes no file. `shell`: a call runs a shell command (true: in the background), watched by the request's `watch_shell`; null: it runs none. `keeps`: a call keeps something that outlives the turn (a fact, a skill): the request's `can_use_tool` hears of it first, as tier `keep`, and its text is the call's error. `schema` is a JSON Schema.

**fenceUntrusted**

- Text from outside the team (a web page, a mail) between two markers it cannot forge, so the model reading it can tell where the data ends.

**Toolkit**

- Tools the editor a request came from lends to every agent that request sets off: `functions` = the editor's tools served over in-process MCP, `swap` = Claude Code built-in -> the lent names standing in for it (empty = taken away). A built-in not in `swap` stays (the Agent tool, Read in the fallback). `readonly`: the editor lends nothing to write with (VS Code Ask mode). `note`: what the agents must know about where those tools act (company server: the workspace is on the user's machine), added to the system prompt of each agent and subagent. `denied`: Claude Code deny rules added to each run (`Read(**\/.env)`), on top of the sandbox's. `confined`: every agent of the request reads only inside the repo it works in (`BrainRequest.read_root`): a guest's turn.
- `lend`: An agent's tool names with its file built-ins swapped: same scope, editor's tools.

**TraceEvent**

- One visible step of an agent run, for humans watching (UI/log), not for logic. `call` = tool call id (tool_use/tool_result/task); `parent` = the Agent tool call this step happened inside (subagent run), null at top level.

**BrainResult**

- Provider-neutral result. `structured` is populated when `output_schema` was set.
- `usage`: `{}` when the provider reported no token counts
- `tail`: the session's last message after this run, where a copy can be taken (`Copy.at`); null: the engine has none

**Usage**

- Tokens of a run: input (uncached), cache_read, cache_write (of which cache_write_1h kept for an hour), output, and context = the prompt of its last model call.

**RunCost**

- What one run cost, as its `result` trace line carries it (and the chat's cost line reads it).
- `tokens`: every token the run counted, input and output
- `contextTokens`: the prompt of the run's last model call: what an editor shows as used
- `contextWindow`: the context window of the model the run used (Claude only)

**Verifier**

- --- Role outputs -------------------------------------------------------------
- Who can settle an acceptance criterion: a reviewer reading the code and tests, a run (tests, the app), or a person (staging, UX).

**Criterion**

- `text`: Given <state>, when <action>, then <observable result>

**Question**

- An open choice the repo cannot settle. The spec assumes `options[recommended]` until the human picks another at the spec gate (recorded as `answer`).
- `answer`: the option the human picked at the spec gate, when it is not the recommended one

**FeatureSpec**

- BA output, waits at human gate 1. A type, not an interface: the gate holds it as a `Json`.

**Changeset**

- Execution-team output. `no_change` is a valid result (nothing to do, `summary` says why); `files` are what the harness saw the agent write, not what it reports.

**BugKind**

- Proposal's two loops: service bug → owning team; integration bug → tech-lead replans.

**Finding**

- One review finding (Codex review rubric): introduced by the change and provable. `priority` 0 = blocks release .. 3 = nice to have; `confidence` 0..1 that it is real.
- `location`: path:line

**Verified**

- An acceptance criterion QA saw hold: its number in the spec from 1, and the screenshot showing it.

**ReviewReport**

- QA / security-review output. Which findings block is the harness's call (`Limits`), not the reviewer's; `unverified` = what reading cannot settle, left to the human; `verified` = acceptance criteria QA saw hold in the running app.

**PlanTask**

- `files`: what it will create or change; empty = not known
- `model`: the model the plan gives it; none: the feature's

**DEFAULT_TASK_MODEL**

- What a plan says of a task whose model is the feature's own.

**taskModel**

- A task's model from a plan's `model`: undefined for the feature's own; a ValueError for a name that is no alias.

**filesDisjoint**

- Safe to run alongside `other`: both name their files and none is shared (the same path, one inside the other, or one path written relative, one absolute).

**Plan**

- Orchestrator output: dependency graph of coder tasks, waits at human gate 2.
- `constructor`: Throws ValueError for a duplicate id, a non-coder role, an unknown dependency or a cycle.
- `ready`: Tasks not yet done whose dependencies are all done.

**planFromDict**

- A plan from its machine form; a ValueError for a missing `tasks`/`id`/`role`/`instruction`, no task at all, a value of the wrong type, or a bad role. A human can edit the plan at its gate: the JSON is checked, not trusted.
- `if`: nothing would ever end it

**planToDict**

- A plan in the machine form `planFromDict` reads back.

**scalarStr**

- Python `str(x)` for the scalars an agent output holds.

**describe**

- Plain-text view of an agent output (dict/list/scalars) for humans: `key: value` lines, lists as bullets. Not for parsing — `planToDict` output is the machine form.

### core/wire.ts

**RateLimit**

- What the server answers the web UI with: the shape of each JSON body, one place for both sides (`ui/src` imports these as types; the server's handlers and `status()` methods return them). Types only: no import.
- Last RateLimitEvent from the Claude CLI (subscription quota), any agent.

**TaskSummary**

- `status`: `gate`: its change waits at the change gate

**FeatureSummary**

- One row of GET /api/features.
- `title`: The spec's title once there is one, else the start of the request.
- `halted`: Why it stopped: what went wrong when `state` is "halted" or "ship_failed", the human's reason (or the closed merge request) when it is "declined" (at the done gate, or cancelled).
- `waiting`: The gate this feature waits at (the `change` gate included), else null.
- `chat`: The lobby chat the feature answers to (started or last decided there), else null.
- `urgent`: Its agents go ahead of the other features' in the line for a place (`/urgent`).
- `sessions`: Claude Code session id per role: the raw conversation memory, resumed on every turn.
- `branch`: The feature's git branch when it works in a worktree of its own, else null.
- `pr`: Its request to merge on the git host, once one was opened, else null.

**Approval**

- Which tool calls of a chat's developer wait for a human (`/settings approval`): none, what runs a command, or every write too.

**StatusBody**

- GET /api/status: what the server says about the requester. `user: ""` is a personal install.
- `repo`: The project their UI shows.
- `repos`: The ones they can switch to.
- `app`: The desktop app runs this server: a page in a browser is then one more chat channel, not the whole interface.
- `admin`: May run the `ADMIN` commands; always true on a personal install.
- `routines`: Whether this server has routines: a company server has none (the repo is not on its disk).
- `preview`: The repo's `[staging] url` in `.luxebots/checks.toml`, where the first web page beside the chat starts; null when it declares none, its file does not load, or the repo is not on this server's disk.
- `setup`: Why no agent can run until the human does something about the machine's Claude Code; null: one can.
- `updates`: A newer luxebots, or a newer Claude Code than the machine's, is out (Settings › Account names it); false for who is no admin.
- `email`: The address of the signed-in subscription, to the admin; "" when there is none or it is not known.
- `flows`: Whether a task can go to the whole team (`/settings flows`).
- `approval`: Which tool calls of a chat's developer wait for a human (`/settings approval`).
- `copies`: Whether a new task can work in a copy of its own: the project's folder is a git repository, on this server's disk.

**CopyView**

- The copy of the code a chat's task works in: a git worktree of the project on a branch of its own.
- `dir`: its folder
- `pr`: the request to merge its branch, once there is one (`ref`: as its host writes it)
- `host`: its work can become a request to merge: the project's remote is on a connected host, as last seen
- `clash`: the files both it and the project's folder changed, which kept it from going there; empty: none known

**CopyTo**

- What a human does with a task's copy: brings it into the folder, makes it a request to merge, has the agent put both sides together.

**ProjectRow**

- One row of GET /api/projects: a project the requester can switch to, and how many slips wait for a human in it.
- `removable`: it can be taken off the list (`POST /api/projects/remove`): not the install's own first project, nor on a company server

**ClaudeCodeView**

- The Claude Code installed on the server's machine (`brains/claude_cli.ts`).
- `path`: the program; "" when there is none
- `problem`: why it cannot serve a run, and what to do about it; null: it can
- `newer`: the version to suggest; null: it is recent enough

**LuxebotsView**

- luxebots itself (`core/release.ts`).
- `newer`: a newer release; null: none known
- `url`: where the releases are

**Chat**

- One row of GET /api/chats: `""` is the default web chat, `web:<8hex>` extra web chats, `vscode:<8hex>` Copilot conversations, `<app>:<chat>` the chats of a chat app (`telegram:<chat>[-<topic>]`, `discord:<channel>`), `web:inbox` and `web:routines` the notes the harness posts on its own. `source` is null for a feature's channel.
- `title`: Its first human line.
- `updated`: Unix s of its last dated line.
- `running`: a turn of this chat runs or waits in line
- `copy`: the copy of the code it works in; absent: the project's folder
- `analysis`: an analysis task: its agent works as a data analyst (`chat/analyses.ts`)

**Hit**

- One row of GET /api/search: a /search hit, the line's channel and place, and a snippet of its text.

**CommandRow**

- One row of GET /api/commands: a slash command, its arguments (as typed, "" for none) and what it does.

**BotStatus**

- One bot connection, as GET /api/connections says it. Never holds the token. Ids are strings.
- `app`: The name `/api/connections/<app>` and `/<app>` use.
- `label`: What a user reads: "Telegram".
- `owner`: The one allowed user id whose chat is the owner's (commands, slips, reports); "" when none.
- `requests`: `at`: unix s.
- `users`: Company server: app user id -> server username. Present only on a company server.

**AccountStatus**

- GET /api/account (admin only on a company server). Never holds a key.

**SecretRow**

- One key or token of the home's store (`core/secrets.ts`): what it is and how it was set; never its value.
- `where`: the command that sets it when it has a flow of its own; null: the card sets it
- `needsReset`: an older file held a value this user could not read: it has to be set again

**SecretsStatus**

- GET /api/secrets (personal install, admin): every key and token, and whether a Claude subscription is signed in (kept by Claude Code itself, read-only here).

**WatchSeverity**

- How much a watchdog's note matters: `nit` is for the human, `concern` goes to the developer too, `blocker` is raised to the human.

**McpServerView**

- One MCP server of the owner's (`core/mcp.ts`) as GET /api/mcp shows it; never a header or an environment value.
- `target`: the command line of a stdio server, the address of a remote one
- `roles`: the roles (or custom agents) that get it; "all": every one that writes
- `reads`: the owner says it only reads, so a read-only role may have it too
- `secret`: the name in the secrets store of its HTTP headers (remote) or environment (stdio)

**McpStatus**

- GET /api/mcp (personal install): the owner's MCP servers and how many there may be.

**ModelChoice**

- One of Claude's models as the picker shows it (`brains/claude_models.ts`).
- `alias`: the short name whose newest model this is (`sonnet`): sent instead of the id it follows a newer one; "": an older version
- `efforts`: the efforts it takes; none: it takes no such setting

**ModelsBody**

- GET /api/models[?again=1]: what the machine's Claude Code offers.
- `version`: Claude Code's version; null: it is not here, or did not say
- `at`: when it was asked (unix s)
- `why`: why the list is only luxebots' own names of the newest; "": it is Claude Code's

**UsageRow**

- What one program (with what it was given) uses: a share of all processors in percent, and bytes of memory.

**UsageBody**

- GET /api/usage: what the agents and their commands use of this machine; null: nothing runs.
- `rows`: the large ones, the most memory first
- `more`: how many small ones are left out of `rows`
- `cpu`: all together; `cpu` null: not known before the second look
- `total`: the machine's memory, and what of it is free

**ColumnSummary**

- What a column of a table holds, over all its rows.
- `odd`: how many cells of a column of numbers (or dates) are none
- `more`: there are more different values than were counted
- `low`: of numbers and dates; else ""
- `top`: the most common text; "": none is, or not known

**SummaryBody**

- GET /api/code/summary?chat=&file=&sheet=: `why` it is not known, or each column in order.

**RoleSetting**

- One role or subagent of GET /api/settings; `model`, `effort` null = the default.
- `reader`: it only reads, so it may also run on `SettingsStatus.readers`

**SettingsStatus**

- GET /api/settings (admin only): one row per role and subagent, and the choices.
- `readers`: the models only a reading role may use (`openai`, `google`)
- `cache`: The prompt cache's time to live, null = the default.
- `flows`: Whether the gated feature flow is on (`/settings flows on|off`).
- `approval`: Which tool calls of a chat's developer wait for a human (`/settings approval`).
- `watchdog`: The model the watchdog reviews the developer's turns on, null = off (`/settings watchdog`).
- `cost`: What a feature may cost in USD, null = the default (`/settings cost`).
- `daily`: What all agents together may cost in a day, in USD, null = no limit (`/settings daily`).
- `spentToday`: What they have cost today, in USD.
- `parallel`: How many agents work at once, null = the default (`/settings parallel`).

**MailboxKind**

- Where mail comes from: Outlook (Microsoft Graph), Gmail, or the mock mailbox that stands in for one.

**InboxMailbox**

- One mailbox of the inbox. `owner`: the address the last sign-in named ("" before any; not proof of a sign-in that still works); `error`: why its fetch fails now, or "".

**InboxStatus**

- GET /api/inbox (personal install). `mailboxes`: in the order outlook, gmail, mock; no client id or secret. `slack`: whether a webhook is set, never its URL.

**RoutineStatus**

- One row of GET /api/routines (personal install). `last_run`, `next_run`: local "YYYY-MM-DDTHH:MM:SS"; `next_run` null while paused.

**CacheNumbers**

- The prompt cache across a project's agent runs.
- `hourNet`: only when an hour cache is judged; negative = it would cost

**ChangeNumbers**

- The numbers behind the "Changes" part of /stats: what the chat's developer left in the repo.
- `byChecks`: passed on its own, on green checks
- `costPerApproved`: All the changes' cost over those approved; null while none is.

**Scorecard**

- The numbers behind /stats.
- `halted`: Stopped by a failure.
- `declined`: Ended by a human's no at the done gate.
- `changesApproved`: Approved / sent back change gates, behind `cost_per_change`.
- `changes`: The chat developer's changes; null without one.
- `cache`: Null without usage.

**Proposal**

- One thing that keeps going wrong, with the rule or check that would stop it.

**ProposalRow**

- A proposal as the last `/retro` report numbers it (`/retro apply <n>`).

**ScorecardBody**

- GET /api/scorecard.

**JobView**

- What a known CLI's output says (`src/repo/widgets.ts`): `meter` = done of total (null: not said yet), `stats` = labelled values, `stage` = the latest line worth showing, `glance` = the one figure a row shows on its right.

**TraceInput**

- What a trace line's `input` carries: a run's cost (`result`), a stream's markers (`delta`), what a tool call's block shows.
- `durationMs`: result: the run; tool_result and diff: the call, from its tool_use (server clock); task: the subagent's own
- `contextTokens`: the prompt of the run's last model call: what an editor shows as used
- `contextWindow`: on a `result`: the context window of the model the run used (Claude only)
- `thinking`: a `text` (kept) or `delta` (live) that is the model's thinking; `redacted`: the provider hid it
- `totalLines`: a tool_result or diff the log keeps only part of: how many lines the whole had, which end is kept
- `interrupted`: Bash: stopped before its end; timed out after N ms; started in the background (its task id); Claude's word on its exit
- `exitCode`: Codex: the command's exit code
- `view`: what a known CLI's output says (src/repo/widgets.ts)
- `fromLine`: Read: the first line shown, how many lines, of how many; an image was read
- `truncated`: Read, Grep, Glob, WebFetch: the tool cut its own answer
- `files`: Grep, Glob
- `httpStatus`: WebFetch
- `sources`: WebSearch: the sources it found, at most 8
- `file`: diff: its file, lines added and removed, a file the call created
- `status`: task lines and the Agent call's tool_result: the subagent's progress
- `taskId`: task lines: the subagent's task id, what `POST /api/agents/*` and `SendMessage` name it by
- `subagent_type`: an `Agent` call's tool_use: the subagent it starts and what for (the model's own arguments)
- `async`: an `Agent` call's tool_result that only says a background agent started: a `task` line ends it

**ChannelMessage**

- One message of a project's channels, as the server sends it and the web UI reads it (SSE and the log). Every send goes through `Channels.push`, so each shape is checked once. `channel` is where it belongs: a feature's id or a chat's. `id` = the log row, absent on the messages no log keeps (`state`, `decision`, `reset`, `connections` and a trace's `delta`).
- every feature event; `chat` = the lobby chat that owns it
- `at` (unix s): a notification, listed by the bell; `aside`: the answer to a `/btw` question, which the chat's developer never saw; `watchdog`: the watchdog's note on a running turn, of that severity
- `type`: the first line of a chat forked from the chat `from` (`POST /api/chats/fork`): `title` is the original's, marked; the copy of `from`'s lines before the picked message follows
- `type`: /clear, /delete or a deleted chat: drop that channel's transcript
- `type`: the web UI switched repo: reload
- `type`: a bot was connected, changed or removed: the Connections tab reloads
- `told`: typed while the chat's developer worked, it reads it at its next step (`delivered` says when); `images`: how many it carried; `pdfs`: the names of the PDFs it carried; `client`: the id the sender gave it; `at`: unix s; `seat`: who typed it when it was not the owner (a chat app's member or guest); `about`: asked in a PDF, and where; `fork`: its turn keeps the point a new chat can be forked from (`POST /api/chats/fork`): absent on a line of an older build and on a steer
- a slip is put to a human: a feature's gate, a chat's change to keep or send back, or a tool call waiting to run. `channel` = the feature or the chat it waits in; `key` names the slip, unique in the channel, and starts with its kind (`SlipKind`). `gate` and `task_id` are a gate's own: a chat's slip has neither. `rejecting`: the editor's picker asks what should change
- a slip is over: a human answered it, from anywhere; `withdrawn`: it went away unanswered (`approved` is false). `kind`, `gate` and `task_id` as its `ask` had them
- one visible step of an agent run; `call` = the tool call's id, `parent` = the Agent call a subagent step ran inside
- `task`: the plan task a feature's run works on (a stop names it); absent: not one, or a chat's line
- `at`: unix s when the channel pushed it
- the CLI's subscription quota, as it came
- a chat's turn started (`running`) or ended (`ended`); live: never logged, like `state`
- `type`: the chat's developer read the message the web UI sent with `client` as its id (a steer: `POST /api/lobby`); live, never logged
- a chat's follow-up queue changed (`POST /api/lobby` with `follow_up`, a turn that ended, `Send next`, a take, Stop); live, never logged. Sent after the `turn` message of the end that caused it
- a job the harness runs itself (a declared check): one message per change, at most one a second; live, never logged. `started`/`ended`: unix s

**SlipKind**

- What a slip is for: a feature's `gate`, a chat's `change` (what its developer left) or a `tool` call waiting to run.

**SlipMessage**

- A slip as the channel carries it: the `ask` message that puts it to a human.

**ChangeData**

- The `data` of a change slip: what the chat's developer left since the last approval.
- `held`: what keeps it for a human whatever the checks say
- `checks`: the last round of the repo's checks; `ok` null: it could not be run
- `copy`: the copy the change is in: approving it says where it goes (absent: it is in the project's folder already)

**ChangeBody**

- GET /api/changes?chat=: the change the chat has open, also while its turn still runs (the files it has written so far); `null`: none. `waiting`: its slip is up.
- `files`: `endings`: the lines whose text is the same but whose ending (CRLF, LF) changed; `edited`: the human changed the file after the turn, so a Reject leaves it as it is now
- `checks`: the last round of the repo's checks; `ok` null: it could not be run

**ChangeDiffBody**

- GET /api/changes/diff?chat=&file=: one file of the open change from before the developer's turns to now, as unified diff text (what a Reject puts back). Lines are compared without their endings: `endings` says what changed on them (`Line endings changed: CRLF to LF, 240 lines`), empty when nothing did. `binary`: not text, `diff` is empty; `truncated`: the diff was cut.

**CodeBody**

- GET /api/code?chat=: the files of the folder the chat works in (git's, not ignored, and the data files it ignores); `copy`: that is the task's own copy of the code.

**CodeFileBody**

- GET /api/code/file?chat=&file=: one of them. `hash` is what a save (PUT, `{text, base}`) names as its `base`; `text` null: it is not shown, `why` says why.

**FileAct**

- POST /api/code/file?chat=: what the human does to a file there; `to` and a new `file` are paths from that folder. The answer is `{file}`, its path now. Refused: 409 with the reason. A deleted file goes to the Recycle Bin.

**TableBody**

- GET /api/code/table?chat=&file=&from=&count=&sheet=: some rows of a CSV, TSV, Excel, Parquet or SQLite file (`sheet`: of a workbook, or the table of a database; the first when it has none of that name). `why`: it could not be read as a table.
- `rows`: the rows from `from` on, the first being 0; the line with the columns' names is none
- `sheets`: a workbook's sheets or a database's tables and views, and the one these rows are of

**GitCommit**

- A commit of the project's history, as the graph draws it; `at`: when it was written (unix seconds).
- `parents`: the first is the branch it was made on, the others were merged into it

**GitRef**

- A branch or tag. `ref` is its full name (`refs/heads/main`), which every request names it by.
- `id`: the commit it is at
- `follows`: a branch's: the remote branch it follows, and how many commits each has that the other has not
- `task`: the channel (a chat, or a feature without one) whose copy of the code it is checked out in
- `elsewhere`: the other folder it is checked out in: it cannot be switched to or deleted here

**GitBody**

- GET /api/repo?ref=&limit=: the newest `limit` commits (of every branch and tag, or of `ref`); `git` null: the project's folder is not the top of a git repository.
- `branch`: the branch the folder is on; null: none (a commit was checked out by itself)
- `head`: the commit the folder is on; null: none yet
- `more`: there are older ones
- `left`: the files of the folder that differ from its last commit; a renamed one is there twice, gone and new
- `remote`: the repository has a remote
- `busy`: an agent works in the folder, or a change in it waits for an answer: until then its files stay as they are

**GitCommitBody**

- GET /api/repo/commit?id= (and /api/repo/diff?id=&file=, a `ChangeDiffBody`, where an empty `id` is what is not committed): one commit; a merge's `files` are what it brought into its first parent.
- `body`: what its message says under the subject
- `files`: `was`: the name a renamed file had; the counts are 0 for a `binary` one
- `total`: how many files it changed: `files` is cut when there are very many

**GitAct**

- POST /api/repo: what the human does with a branch (a `ref`) or a commit (an `id`).
- `do`: a remote branch: the local one of its name, made when there is none
- `do`: `sure`: also when it has commits no other branch has
- `do`: at `from` (a `ref` or an `id`); `go`: and the folder switches to it
- `do`: those of the folder's files that are not committed, and no other

**ToolData**

- The `data` of a tool slip: the call a chat's developer waits to make; `detail` is what it would do (the command, the file, the task).

**SlipsBody**

- GET /api/slips: every slip waiting in the project (a feature's gate only while the flow is on).

**JobMsg**

- A job as the channel carries it.

**JobsBody**

- GET /api/jobs: every job running, and those that ended in the last 60 s.

**StopBody**

- The answer of `POST /api/lobby/stop`: `back` = the steers the developer was not reported to have read (`id` the one the web UI sent), for the composer to have again; `follow` = the chat's follow-up queue, drained by Stop.

**QueuePause**

- Why a chat's follow-up queue waits for the human: its turn stopped or failed, or the server restarted with cards in it.

**QueueCard**

- A card of a chat's follow-up queue, as the web shows it: its images and PDFs only counted.

**PdfSpot**

- The part of a PDF a message was written on, where its answer is shown too.
- `thread`: the questions and answers on one part have one; the page's own id
- `file`: the PDF's path in the repo
- `page`: from 1
- `box`: left, top, width and height, as shares of the page's
- `label`: how the document calls it ("Figure 1"), or its first words
- `quote`: its words, for the model; "" when the thread has asked about them already
- `marks`: when words were chosen, not a whole part: each line of them as its page and its box, which may go on over pages
- `around`: the paragraph those words stand in, for the model, when it says more than they do

**QueueView**

- A chat's follow-up queue as the web shows it (`GET /api/queues` holds one per chat that has cards).

**QueuedMessage**

- A follow-up taken out of the queue, whole, for the composer (`POST /api/queue/take`, and `follow` of Stop).

**WithdrawBody**

- The answer of `POST /api/lobby/withdraw`: false when the developer's stream already has the steer.

**ForkBody**

- The answer of `POST /api/chats/fork`: the new chat's channel, and the picked message's words, for its composer.

**SpecData**

- The `data` of a spec gate slip: the spec itself (`Spec` of domain.ts), whose open `questions` the human answers at the gate. A spec an older log or a person made may have none.
- `recommended`: the option the spec assumes: an index into `options`
- `answer`: the option the human picked, when it is not the recommended one

**FactRow**

- A fact as the web UI lists it: one row of `facts` in GET /api/memory.
- `at`: Unix s.
- `waiting`: A retirement or a new fact waits for a human.
- `briefed`: The briefs it was handed in, and how the gate answered the work after each: what tells a useful fact from noise.

**MemoryBody**

- GET /api/memory: the graph's facts, newest first, and the auto memory's files (`MEMORY.md` first, then by name).

**NoteVersion**

- One version of an auto memory note in its journal: GET /api/memory/<name>/history, newest first. `before`/`after` null: the note did not exist on that side (made, or deleted).
- `at`: Unix s.
- `by`: Who changed it: "you", or the agent and its chat or feature ("developer · chat Slack files").

**Shots**

- The `data` of a done or bugs gate slip: the screenshots QA took of the running app; `note` is the acceptance criterion a screenshot is the proof of, when it is one.

**FigureVersion**

- One version of a figure on the Canvas (`chat/canvas.ts`): a picture, a chart, a PDF or a page an agent of the project made. The versions of one figure share `chat` and `of`.
- `id`: what `DELETE /api/canvas/<id>` takes; null: QA's screenshot, which stays with its feature
- `chat`: the chat whose agent made it, or the one its feature answers to; null: no chat's
- `file`: its path in the repo; null: it is no file of it
- `kind`: how it is drawn: an `<img>`, a chart of its values (Plotly's JSON), a diagram of its words (Mermaid), or a frame
- `script`: the script that made it; null: not known
- `data`: the data files it was made from: a path in the repo, or a full one outside it
- `hand`: what the human changed by hand in this version, in words for an agent ("": drew on it); null: an agent made it
- `drawn`: what the human drew on the picture at `under`, which `url` shows drawn into it; null: nothing
- `at`: unix s

**FigureMark**

- What a human drew on a picture, in the colour `c` (`#rrggbb`); a place is a share of its width and height.

**FigureEdit**

- POST /api/canvas/<id>: the human's version of a figure, put after its newest one. A chart or a diagram: `source`, its new words, and `said`, what was changed. A picture: `marks`, and `picture` with them drawn into it (none: no mark is left). Refused: 404 when it is gone, 400 with the reason.

**FigureEdited**

- `version`: which version of its figure it is, from 1

**ErdBody**

- POST /api/code/erd?chat=&file=: the ERD of a SQLite file, drawn from its structure and put on the Canvas of that chat. Refused: 409 with the reason.
- `url`: the figure's address on the Canvas

**CanvasBody**

- GET /api/canvas: every figure of the project, newest first.

**GitProvider**

- The git hosts a feature's branch can become a request to merge on.

**PRState**

- Where a request to merge stands on its host.

**FeaturePR**

- A feature's request to merge (GitLab: merge request, GitHub: pull request). `ref`: as its host writes it (`!12`, `#12`).
- `head`: While it is open, as last seen on its host: the commit its CI ran on and how that ended (absent: none, or still running), whether it conflicts with its base.

**GitRemoteView**

- Parsed remote reference for the active repo, as shown by GET /api/git.

**GitHostStatus**

- One Git host entry in GET /api/git. Never holds the token.

**GitStatus**

- GET /api/git (personal install). Hosts ordered gitlab, github; never holds any token.
- `bot`: whether the repo bot answers `@luxebots` in this project's repo (kept per project, not in git.json)

**AreaReply**

- `POST /api/<area>` (a Settings card's command): what the command said, whether it succeeded (`ok` false: a refusal it worded itself, such as a usage line), and the area's status afterwards.

### core/flow.ts

**module**

- What a repo's `checks.toml` says about the gated flow, as plain values: the steps and gates, a `Flow` (which steps a feature runs, where a human signs), the `HoldRules` that keep a change for a human (`signals` reads a change's diff for what to keep), and the result of a check with its text. Pure: no files, no processes.
- biome-ignore format: patterns packed as in Python

**checksFileIn**

- The checks file among `files` (repo-relative), or null. A change that edits it runs no check and waits for a human: a check is a command, so a person reads it before it runs.

**STEPS**

- of the gated flow, in the order they run

**GATES**

- where a human signs

**Flow**

- Which steps of the gated flow a feature runs, and at which gates a human signs.

**fnmatch**

- Python's `fnmatch.fnmatch`: `*` crosses folders; `ignoreCase` is what `normcase` does on Windows. Throws a `SyntaxError` for a set that cannot match, such as `[z-a]`.
- a `]` first in the set is a letter, as in Python

**matchesPattern**

- A pattern without a slash matches a file's name in any folder; one with a slash the path from the repo root, `*` crossing folders (a trailing slash: all below it, a leading `**` + `/`: also at the root).

**HoldRules**

- What keeps a coder's change at its gate for a human, even when its checks pass and the repo lets green changes through, or its flow keeps no change gate.
- `held`: Why a change of these repo-relative files waits for a human; empty: nothing.

**CheckResult**

- One result of `checks.run`: `ok` null = could not be run (not the change's fault).

**checkVerdict**

- `passed`, `FAILED` or `not run`: a check's `ok` in words.

**text**

- `- tests: passed` / `- tests: FAILED` with its output indented, for a human or a model.

**TOKEN_PREFIXES**

- How the keys and tokens that must never be written down begin, by whose they are: what `redactTokens` removes from text that leaves the machine, and what a chat refuses to take.

**redactTokens**

- `text` with every token (a prefix of `TOKEN_PREFIXES` and the run after it) replaced by `[redacted]`.

**TESTS**

- A test file, or one in a tests folder

**SILENCED**

- A line that switches a check off for some code: the exceptions an agent adds are where
- a review starts (Böckeler, "Maintainability sensors for coding agents", 2026-05-27).

**CONFIG**

- Where checks are tuned: thresholds, rules, what a test run covers.

**MAX_SILENCED_SHOWN**

- silenced lines listed on a slip, at most

**signals**

- What a human should look at in a change, read from its diff alone -> `held`: what keeps it at its gate for a human (an existing test changed, a check silenced, a check's config edited); `hints`: what is only worth knowing (tests added).
- `if`: case-sensitive on every platform

**gateKey**

- What the answer to a feature's gate names in its channel: `gate:<gate>:<task id or empty>`. Every slip's key starts with its kind (a chat's change is `change:<id>`, a tool call `tool:<call>`), so a key says by itself whose it is.

**gateOfKey**

- The gate and the task a `gateKey` names; null for any other slip's key.

**Judged**

- What a change is judged on: see `selfPass`.
- `changed`: the change wrote something (a run that changed nothing is for a person to read)
- `results`: what the repo's checks said about it; none when it declares none or none ran
- `auto`: the repo lets a change that passes its checks skip its gate (`auto_approve_change`)
- `keepsGate`: the place the change is judged keeps a human gate for it (a feature's flow may keep none)
- `held`: what keeps it for a human whatever the checks say (`HoldRules`, `signals`)

**selfPass**

- Whether a change passes on its own, for a feature's change gate and a chat's change alike. `by`: what would let it pass (`checks`: they all passed and the repo opted in; `flow`: the flow keeps no gate and no check failed or could not run), null: nothing, a person looks; `why`: the checks that passed (empty for `flow`: the caller names its flow). `pass` = `by` and nothing held.

### core/release.ts

**module**

- `node`: Which version runs and whether a newer one is out: luxebots' own version, two versions compared, and `hourly`, a lookup that never makes its caller wait. It only looks: what a newer version means, and who installs it, is up to a human.

**VERSION**

- The version of this luxebots.

**versionIn**

- The first `1.2.3` in `text`, or null.

**older**

- Whether version `a` comes before `b` (both `1.2.3`).

**hourly**

- The version `url` names, looked up at most once an hour. The function it answers gives what the last lookup said (null before the first) and starts the next one behind it when it is due, so a page never waits for the network; a lookup that fails keeps the last answer.
- `look`: offline: asked again in an hour

**luxebotsView**

- What the page says of luxebots itself; `latest`: the newest release's version, or null.

**ownRelease**

- luxebots' newest release on GitHub (`v1.2.3` tags), asked hourly.

**tag**

- the tag alone: a release's notes may name other versions before it

### core/home.ts

**module**

- `node`: Where luxebots keeps its own state: self-contained next to the install, never inside a project. <install>/.luxebots  = the folder holding `src/` (override: LUXEBOTS_HOME) claude/             Claude identity (CLAUDE_CONFIG_DIR), one login for every repo settings.json       /settings per-role model and effort session_costs.json  what each Claude session has cost so far (see ClaudeBrain) agents/<name>/      custom personas and departments (/agents copy <role>) projects/<slug>/    one repo's state: events.db (feature events, the UI log, the chats' changes), sessions.json, repo.txt (whose folder it is), routines.json (src/reports/routines.ts), bot.json (whether the repo bot is on and how far it has read, src/orchestrator/bot.ts); memory/ the agents' memory of it (Claude Code's auto memory, `memoryDir`); shots/<feature>/ QA's screenshots of the running app (src/repo/browser.ts); canvas/ the figures the agents made, canvas.json their list (src/chat/canvas.ts); analyses.json which chats are analysis tasks (src/chat/analyses.ts); worktrees/ the git worktrees of features, optimise runs and tasks, copies.json (which chat works in which copy, src/chat/copies.ts) inbox.json, inbox.db, inbox-mock/   the Outlook and Gmail inbox (see src/mail/inbox.ts) secrets.json        every key and token luxebots keeps, plain JSON mode 0600 (src/core/secrets.ts) pre-secrets/<time>/ the older files `core/secrets_migration.ts` changed, copied before it did (a rollback) users.json          company server (`luxebots serve`): who may use it, keys hashed users/<name>/projects/<slug>/   company server: one user's workspace, `cwd/` kept empty. What is kept by the folder the agents work in (memory/, undo/) is found by that `cwd` path, so it sits under projects/<slug of the cwd path>/ The home holds the Claude login, secrets.json (the bot tokens, the API keys) and every chat's transcript, so `sealHome` leaves it to its owner (mode 0700; on Windows an ACL that names the owner, SYSTEM and Administrators). Without it a home inherits its parent's rights: outside the user's profile that is usually every account of the machine.

**sealWindows**

- Windows: the owner, SYSTEM and Administrators get full control of the home and what is inside it; nobody else.

**sealHome**

- Makes the home if it is missing and leaves it reachable by its owner only. Never throws: null when it worked, else one sentence on why the home stays readable by other accounts.

**unclaimedDirFor**

- `dir`, unless it is another's. Two names can make one slug (`a_b` and `a-b`), and a state folder says whose it is in its `repo.txt` (`buildProject` writes it): a name that finds another's there gets the folder with a short hash of itself. No `repo.txt`: nobody's yet.

**projectDir**

- Per-repo state folder, named after the resolved path (`D--Work-app`), like Claude does. A git worktree luxebots made for the repo (`<folder>/worktrees/<name>`) is the repo's: the agents working in it share its folder, their memory included.
- the real on-disk spelling (case, links); a path that does not exist stays as given
- a folder that is gone keeps its path as given
- `repo.txt` holds `resolveReal(repo)`, which differs for a folder that is gone

**projectsOf**

- Where `user`'s projects keep their state: a personal install's (user "") or a company server user's.

**userProjectDir**

- Company server: the state folder of `user`'s workspace `ws` (its `cwd/` stays empty).

**memoryDir**

- Where the agents working in `repo` keep their memory (Claude Code's auto memory): the notes they write about the project and the human, read at the start of every session.

**memoryFiles**

- The memory's files, `MEMORY.md` (the index Claude Code reads first) first.

**memoryFile**

- The memory file called `name`; null unless it is a plain `.md` name (no path).

**removeMemoryFile**

- Deletes the memory file called `name`: "bad" for a name that is not a plain `.md` one, "missing" when there is none.

### core/users.ts

**module**

- `node`: Who may use a company server (`luxebots serve`): one personal key per person, issued by the admin (`luxebots user add <name>`), shown once and kept only as a SHA-256 hash. The key is random (256 bits), so a plain hash is enough: there is no password to guess.

**NAME**

- also a folder name: <home>/users/<name>

**LOCAL**

- the one person at a personal install: no key, every command

**Users**

- `load`: ponytail: read on every request, so `user add/remove` needs no restart; cache on
- `load`: mtime if it ever shows up in a profile.
- `add`: A new key for `name` (an existing name gets a fresh one: the old key stops working). Returns the key: the only time it exists in the clear.

### Design sentences

- `core/flow.ts` is pure (no files, no processes). A change that edits the checks file runs no check and waits for a human, because a check is a command and a person reads it before it runs.
- `STEPS` are in the order they run; `GATES` are where a human signs. Every slip key starts with its kind (`gate:`, `change:`, `tool:`).
- The silenced-check heuristic follows Böckeler, "Maintainability sensors for coding agents" (2026-05-27): the exceptions an agent adds are where a review starts. Check-config patterns are matched case-sensitively on every platform.
- `core/release.ts` only looks: what a newer version means, and who installs it, is up to a human. The release tag alone is read, since a release's notes may name other versions first.
- Home layout (`<home>` = `<install>/.luxebots`, override `LUXEBOTS_HOME`): `claude/`, `settings.json`, `session_costs.json`, `agents/<name>/`, `projects/<slug>/` (events.db, sessions.json, repo.txt, routines.json, bot.json, memory/, shots/<feature>/, canvas/, canvas.json, analyses.json, worktrees/, copies.json), `inbox.json`, `inbox.db`, `inbox-mock/`, `secrets.json`, `pre-secrets/<time>/`, `users.json`, `users/<name>/projects/<slug>/` (company server; `cwd/` stays empty).
- The home holds the Claude login, secrets and transcripts, so `sealHome` leaves it to its owner; without it a home inherits its parent's rights, which outside the user's profile is usually every account of the machine.
- A user's key is 256 random bits, so a plain SHA-256 is enough: there is no password to guess. The lookup is by the hash of the key, so comparison time depends on the hash, not on the key.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| core/domain.ts | `describe` | `describeForHumans` | function | says what it gives |
| core/domain.ts | `describe` writes `True`/`False` | `yes`/`no` | behaviour (F24) | `tests/editor_chat.test.ts` asserts `loggedIn: True`; change both together |
| core/domain.ts | `Toolkit.readonly` / `swap` / `lend` | `lendsNoWriters` / `replacements` / `lentNames` | member | vague, `readonly readonly` |
| core/domain.ts | `TTLS` / `Ttl` / `asTtl` | `CACHE_TTLS` / `CacheTtl` / `asCacheTtl` | const, type | TTL of what |
| core/domain.ts | `asVerify` | `asVerifier` | function | the type is `Verifier` |
| core/domain.ts | `Verified.shot` | `screenshot` | field (QA output schema) | abbreviation |
| core/domain.ts | `planFromDict` / `planToDict` | `parsePlan` / `planToJson` | function | Python word |
| core/domain.ts | `fenceUntrusted` in domain | move to `agents/agents.ts` | move (F26) | domain stays free of randomness |
| core/domain.ts | `BrainRequest` (30 fields) | group `limits`, `hooks`, `access` | type (F6) | fat interface; every provider and caller changes |
| core/domain.ts | `beforeStop(wroteFile, said)`, `ShellWatch.before(id, background)`, `after(id, over)` | one options object each | signature (F41) | bare booleans |
| core/domain.ts | `channel: string`, `role: string` | `ChannelId`, `Role` types in wire | types | ids are untyped strings |
| core/flow.ts | `text` | `checksText` | function (F37) | every importer aliases it |
| core/flow.ts | `fnmatch(name, pattern, ignoreCase)` | `fnmatch(name, pattern, { ignoreCase })` | signature (F38) | bare boolean; used by repo/checks.ts |
| core/flow.ts | `Flow.steps/gates: string[]` | `Step[]` / `Gate[]` | types (F36) | a typo compiles; callers build from strings |
| core/flow.ts | `Flow.about`, `HoldRules.held` | `description`, `reasonsToHold` | member | meaning |
| core/flow.ts | `gateOfKey` returns a tuple | `{ gate, taskId } \| null` | signature | no tuple results |
| core/flow.ts | `Judged.auto`, `SelfPass.by/why` | `autoApprove`, `ground`/`reason` | field | terse |
| core/flow.ts | `TOKEN_PREFIXES`, `redactTokens` | move to `std/redact.ts` | move (F7) | token shapes are kept in three places |
| core/release.ts | `older`, `hourly` | `isOlderVersion`, `hourlyLookup` | function | meaning (brains/claude_cli.ts imports them) |
| core/users.ts | `who`, `add(name, admin)`, `LOCAL` | `userOfKey`, `add(name, { admin })`, `LOCAL_USER` | member, const (F40) | bare boolean; vague |
| core/wire.ts | `SecretRow` vs `core/secrets.ts` `SecretInfo` | keep `SecretRow`, delete `SecretInfo` | duplicate type (F9) | same fields twice |
| core/wire.ts | trace `kind` union written twice (two `trace` members) | `TraceKind` exported from wire | type | one list |
| core/wire.ts | turn `ended` union | `Ended`/`RunState` shared with chat/turns.ts, chat/fleet.ts, ui/src/dock.ts | duplicate type | written three times |
| core/wire.ts | `ChangeData.files/checks/held/hints` and `ChangeBody.change` | one `ChangeSummary` | duplicate type | same shape twice |
| core/wire.ts | `SpecData.questions` vs domain `Question` | reuse `Question` | duplicate type | same shape twice |
| core/wire.ts | `Chat`, `Hit` | `ChatRow`, `SearchHit` | type | generic |
| core/wire.ts | `FeaturePR`, `PRState` | `MergeRequest`, `MergeRequestState` | type | the code says request to merge |
| core/wire.ts | `ChannelMessage` `ask` / `SlipMessage` | `slip` | value, type | two words for one thing |
| core/wire.ts | `FeatureSummary.halted` | `stopReason` | field | a state word holds a reason |
| core/wire.ts | `StatusBody.repo/repos`, `ProjectRow.repo` | `project/projects` | field | it is the project |
| core/wire.ts | `StatusBody.app/routines/updates/flows/copies`, `CopyView.host` | `isDesktopApp`, `hasRoutines`, `hasUpdates`, `isTeamEnabled`, `canUseCopies`, `canRequestMerge` | field | booleans read as nouns |
| core/wire.ts | trace `task`, `GitRef.task`, `TraceInput.taskId` | `taskId`, `channel`, `subagentId` | field | one word, three meanings |
| core/wire.ts | `TraceInput.subagent_type` | stays | field | the model's own argument name |
| core/wire.ts | `TraceInput.add/del` | `linesAdded/linesRemoved` | field | abbreviation |
| core/wire.ts | `FigureMark.c/k/t/p/x2/y2`, `FigureVersion.of` | `colour/kind/text/points/toX/toY`, `figureKey` | field (canvas.json) | one letter |
| core/wire.ts | `ProposalRow.n`, `NoteVersion.n` | `number` | field | one letter |
| core/wire.ts | `UsageRow.ram`, `UsageBody.ram/total/free` | `ramBytes/totalBytes/freeBytes` | field | units |
| core/wire.ts | `ColumnSummary.odd/low/high/top/more` | `unparsable/minimum/maximum/mostCommon/hasMore` | field | meaning |
| core/wire.ts | `at`, `updated`, `started`, `ended` | `...At` + `UnixSeconds` type | field | units |
| core/wire.ts | `TaskSummary.status "gate"` | `"at_change_gate"` | value | `gate` is also a slip kind |

## Needed elsewhere

| file | what | why |
|---|---|---|
| src/core/secrets.ts | `list()` returns wire `SecretRow` | F9 |
| src/repo/checks.ts, src/server/slips.ts | follow the `fnmatch` / `gateOfKey` shapes if changed | see proposals |

## New modules

| path | layer | what it holds |
|---|---|---|
| none | | |

## Not done

- F6, F26, F36, F38, F40, F41, F59 (rename), F60: they change names or signatures other slices use; proposed above.
- F24: tried, reverted: a test of another slice asserts `loggedIn: True`.
- F7: `TOKEN_PREFIXES` lives in another slice's territory once moved (std/redact.ts); proposed.
- `BrainRequest.sandbox`-style defaults and `newX(fields)` factories are kept: no finding asks more.

## Checks

Last run, all from the checkout root:

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write <slice files>`, `npx biome lint <slice files>`: nothing to report.
- `node tests/support/standards.ts @../../audit-report/slices/core-values.txt`: 0 comments, 0 short names.
- `node --test --test-concurrency=1 --test-timeout=120000 --import ./tests/support/setup.ts <file>`, each test file of the slice: all pass (37 tests, 0 failed).

Not confirmed, for the join: other slices' tests that import these modules were interrupted. In a partial run, `editor_chat` failed on F24's wording (reverted since, not rerun) and `orchestrator_git` `test_a_failed_ship_is_shipped_again...` timed out at 200 s on the loaded machine (cause not established).
