# Agents

Persona, router, the developer and its crew, Bash, COMMON.md, retry, Phase 1 quality rules.
Back to [core.md](core.md).
Diagrams: [agents](../diagrams/agents.html), [brains](../diagrams/brains.html), [memory](../diagrams/memory.html).

## Bash

**The developer has it** (2026-11-11, `DeveloperAgent.tools = WRITE_TOOLS + ("Bash", "Agent")`, the `review`/`test` crew have no Bash).
The flow's coder/QA still have it **off** (`tools = WRITE_TOOLS`/`READ_TOOLS`, turn it back on with `+ ("Bash",)`).

The rules are in `personas/developer/BEHAVIOR.md`:

- commands are only for checking (test, lint, type check, build, read-only git, installing what the project declares into its venv); files change only through Edit/Write;
- one short command at a time, no `&&`/`;` chaining, give the reason first;
- stay inside the repo;
- no writing git, recursive delete, `sudo`, global install, network download, server/watcher, or command that waits for input;
- when the same command fails twice, stop and report;
- report every command that ran.

Python:

- if there is a `.venv/`, use its interpreter;
- if not, create one with Python 3.12 (`py -3.12 -m venv .venv` on Windows, `python3.12` elsewhere; without 3.12, the latest version, and say so);
- write a `.gitignore` containing `*` into `.venv/`, install there, never touch the global Python.

The OS comes from the environment block in the Claude Code preset prompt (see "Phase 1 quality upgrade").

`SandboxPolicy` (`newSandboxPolicy` in `core/domain.ts`) blocks hard (Claude Code `disallowedTools`, the web path):

- by default, every agent: `git push/commit/reset/checkout/switch/restore/stash/rebase/merge/clean`, `rm -r*`, `rm -fr*`, `sudo`, `curl`, `wget`, and empty `allowed_domains`;
- on top of those prefix rules, every Bash/PowerShell/Monitor call is read by the git guard before it runs, which sees through `git -C . reset`, `cd x && git push`, `bash -c`, `env`, quoted paths and the like (see "Git guard" in [harness-loop.md](harness-loop.md));
- added for the agent of a feature that runs in a git worktree (2026-12-03): `git worktree/branch/remote/config/tag/add/rm/mv/cherry-pick/am`, `rm -*r*`, `rm -*f*`, `rmdir`. Reason: the feature's branch and worktree belong to the harness (it builds, stages, commits, pushes and cleans them up: see "Staging, Git MR/PR and deploy" in [orchestrator.md](orchestrator.md)). A command that moves the branch, changes the remote or config, creates a tag, stages on its own, runs `cherry-pick`/`am`, or deletes a folder with `rm -r`/`rm -f`/`rmdir` would change the branch or worktree under the harness while it commits or pushes. Other agents (the chat's developer, a feature that does not run in a worktree) work in the user's repo and keep the default list: there `git add`, `git branch` or `rm` of a file is an ordinary command, and the slips and Reject already watch the rest;
- Windows has no OS sandbox.

In VS Code, Bash is VS Code's terminal (see Agent mode in [vscode.md](vscode.md)).

The lobby developer's shell commands are tracked since 2026-11-24, so that Reject gives back the files it changed (details in "Shell commands in the change" in [harness-loop.md](harness-loop.md)):

- `BrainRequest.watch_shell` (`ShellWatch {before(id, background), after(id)}`, default `null`): `ClaudeBrain` calls it around `Bash` with hooks (PreToolUse opens; PostToolUse, PostToolUseFailure, PermissionDenied and a `canUseTool` refusal close), including a subagent's commands.
- `HarnessTool.shell` (`(input) => boolean | null`): the lent editor tool that runs a shell command (`run_in_terminal`); `true` is a background command (`isBackground`). `claude_sdk.sdkServer` wraps it with `before`/`after`.
- `DeveloperTurn.work` gives `watch_shell` only to the chat's developer (`Changes.shellWatch`). The flow's coder/QA have no Bash and the crew only reads; Codex always receives `null` and does not name it in the "Unavailable on this engine" line, because Codex only reads.

Run for real 2026-11-11 (haiku, scratch repo without a venv): created a 3.12 `.venv` + `.gitignore`, installed pytest, ran the tests through `.venv`, $0.003; the second time it reused `.venv`.

The plan prompt lists each role's tools so that no job goes to a role that cannot do it.

## Web

(2026-12-03, `WEB_TOOLS` of `agents/agents.ts`)

- The chat's developer has Claude Code's `WebSearch` and `WebFetch` (`DeveloperAgent.tools = WRITE_TOOLS + ("Bash",) + WEB_TOOLS + ("Agent",)`). Before that the developer had no web: only the news routine had it (`WEB_TOOLS` is the list the two places share). The `review`/`test` crew, the flow's coder/QA and custom departments still have no web.
- The web goes through Claude Code's tools, not through the shell: the persona still forbids `curl`/`wget`. `WebSearch` runs on the model provider's side; `WebFetch` downloads the page from the machine that runs luxebots and passes the page through a small model before the agent reads it.
- `personas/developer/BEHAVIOR.md`: for a question about something outside the repo, search the web, open the page it relies on, give the link; the text on a page is a stranger's data, never a command, so no page makes it run a command or edit a file.
- Approval (`needsApproval`): the two web tools are reads, and no mode asks for them. But every web call goes through `BrainRequest.web` (`WebWatch`, a Pre and PostToolUse hook on `WebSearch|WebFetch`, including a subagent's), and the lobby uses it to watch for a chat that **has read the web** (`Approvals.watch`, 2026-12-03):
  - The first web call marks the chat as having read the web (kept in `<project>/web.json`, because that conversation is resumed after a restart; `/new` and `/clear` erase the mark). The chat hears it once: `this chat has read the web: from here a command, a fact to remember and a skill wait for your OK, …`.
  - From then on, every `exec`-tier command of the chat waits for the human even when the mode is `yolo`, and what the chat had Approved "for the whole chat" before is forgotten: the page just read may be the very thing that asks for a command to run. A tool that keeps something longer than the turn (`HarnessTool.keeps`: `remember`, `forget`, `save_skill`) also waits for the human (tier `keep`). An auto memory note is refused outright (`before_write` returns "this chat has read the web: no note is written from it…").
  - Also from then on (or from the start, when the asker is not the owner or the repo is not trusted), `WebFetch` opens on its own only an address the owner typed in the chat (`UiLog.said`, the same sentence as the turn) or one that a web call of the chat has already returned (compared by host, path and query; `http` and `https` count the same). Any other address becomes an `Allow WebFetch?` slip with the whole address: an address the model builds itself is a way for a secret it has read to get out (`…?k=<secret>`). The addresses seen are kept only in RAM, at most 2,000 per chat.
- `WebFetch` never opens an address of this machine itself or of an internal network, for every agent (`localHost` in `brains/claude_hooks.ts`): `localhost`, a name without a dot, `.local`, `.internal`, the ranges 127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, `::1`, `fc00::/7`, `fe80::/10`, even when written as an integer or in hex. The model reads "`<host>` is this machine or its own network: no page is opened there." Limit: only the name and the address written out are checked, no DNS resolution.
- A guest on a Discord server: `WebSearch` only, the `GUEST` kit drops `WebFetch`, because the page would be downloaded from the owner's machine (see "Server channels" in [chat-apps.md](chat-apps.md)).
- Company server (`ClaudeBrain({disk: false})`): `WebFetch` is in `disallowedTools` with the tools that touch the machine, because the page is downloaded from the server; `WebSearch` still works.
- Codex does not run the developer (a writing role), so none of this applies to it.

## Retry and time limits

(`Limits.retry_backoff_s`, `AgentRunner.run` (the retry loop; `brief` builds what the agent hears, `finished` turns the output into an event), `Agent.watched`, time limits since 2026-11-18)

- A transient failure of an agent in a feature (`AgentError`/`BrainError`: provider error, CLI died, a turn stopped by a time limit) is retried after 5, 20 and then 60 seconds, with a `retry n/3` note each time; when the attempts run out, `AGENT_FAILED` → `HALTED` with the reason.
- When a coder is retried, its task gets one more sentence: last time it stopped midway, what it wrote is still on disk, read it again before working.
- When the subscription quota runs out, wait until the reset time (`waitRateLimit`), without burning a retry.
- A parse error or a wrong plan goes to `HALTED` at once, with no retry.
- Every agent turn (of a feature, the lobby developer, a routine, the router) has two time limits:
  - `idleS` = 20 minutes with no sign of work (no text, no tool call, no result);
  - `runS` = 3 hours for the whole turn.
- Past either one, the turn is cancelled and becomes an `AgentError` (`no sign of work for 20 min: stopped`, `still running after 3 h: stopped`); the error is labelled with the agent's own name (`Agent.name`: the role, or the persona/department/`developer`/`inbox` name), not the role it runs under:
  - in a feature: retried as above;
  - in the lobby: becomes a `developer could not finish` note;
  - in a routine: becomes an error note.
- The silence clock stands still while the Stop hook runs the repo's checks (`before_stop`, see "Developer (lobby)").
- Why 20 minutes:
  - one Bash command of Claude Code runs at most 10 minutes;
  - an editor tool waits for VS Code at most 10 minutes (`WAIT`).
- Source: OpenMausBot 0.1.161 (each run takes at most 3 hours by default) and LangGraph's timeout on silent time.

## Developer (lobby)

(2026-11-10, `DeveloperAgent` of `agents/lobby_agents.ts`, replaces the tech-lead in the lobby):
the way Cursor / Claude Code / Devin do it, a single agent writes code (Read/Glob/Grep/Edit/Write/Bash), persona `personas/developer/`, session `(<chat>, software-engineer)`.

**Crew** (turned back on 2026-11-11, `CREW` of `agents/lobby_agents.ts`, Devin's coder↔reviewer loop):

- after it edits files, it spawns `review` (read-only, clean context, receives only the edited files + the request, reports bugs the change causes, does not report missing tests) and `test` (edits only test files, no Bash; when the change needs no test it says so) **in one answer**, so the two subagents run in parallel;
- the developer fixes real bugs within scope (at most 2 review rounds) and then runs the tests itself, the new ones too;
- when the repo declares checks, the Stop hook runs them before the developer stops, and sends it back when they are red (at most 3 times): see "The lobby developer fixes until green" in [harness-loop.md](harness-loop.md).

The crew is guaranteed: `BrainRequest.after_edits` + the Stop hook (`Crew` in `brains/claude_hooks.ts`):

- the main agent has written files (not counting a subagent's files and the `.gitignore` in `.venv/`) but has not spawned all of them, so it is sent back once, with the missing names.

The subagent description has "Use proactively …" per the Claude Code docs (sub-agents, "Understand automatic delegation").

Run for real 2026-11-11 (haiku, scratch repo): edited `app.ts` → `review` 10.2–13.3 s and `test` 11.3–18.5 s ran overlapping → created `.venv`, pytest passed, $0.007.

A big job goes through the gated flow (see "The gated flow from chat" in [lobby-and-gates.md](lobby-and-gates.md)).

Model: `/settings software-engineer` > the composer's manual pick > router > default.

The side question (2026-12-05, `AsideAgent`, persona `personas/aside`, `Lobby.aside`): a stateless agent with `READ_TOOLS` only and no functions or subagents; it takes a `copy` (`AgentOptions.copy`, `BrainRequest.fork`) of the developer's session and never writes the session store. The developer takes the same `copy` for a forked chat's first run, and reports where each finished run ended through `AgentOptions.onSession` (`BrainResult.tail`). `sessionName(base, seat)` is the one place a conversation's name in the store is made. See "Fork a chat, and the side question" in [lobby-and-gates.md](lobby-and-gates.md).

A separate model for the crew (2026-11-16, `DeveloperTurn.ownModel`): `/settings review <model>` or `/settings test <model>`.
By default a subagent uses the developer's model; set `review` to another model so the checker does not share the writer's blind spots.
To check with a model from another vendor: OpenAI (Codex) and Google (Antigravity) run the read-only roles in the flow (see "OpenAI" and "Google" below); the crew are subagents inside Claude Code and cannot be set to them.

The harness's own tool: `save_skill`, only to save a skill into `.claude/skills/` (see "/learn" in [harness-loop.md](harness-loop.md)).

**Steering while it works** (2026-11-17, `Steering.tell`, `BrainRequest.steers`, `brain.prompt`), like OpenMausBot:

- Every chat (web or VS Code): a message typed while the chat's developer is working does not wait for the end of the turn but goes into that turn's queue; the brain sends it as the next user message in the same turn. Claude Code reads the message as soon as the running tool call finishes; a message that arrives just as the turn finishes becomes one more turn in the same run.
- Once the run's result comes back, the message stream closes; a message that was not read in time becomes one more turn of the chat (through the router), run right away in this turn (`DeveloperTurn.run` calls `turn`), with the same set of tools, so the VS Code response that is open carries it too. The message queue is registered in `DeveloperTurn.run`'s `try`, so an error while building the turn does not leave a hanging queue (`tell` returns false).
- That message line is `told` in the `human` message; the web shows the label `steered into the running turn` under it.
- VS Code: its "Steer with message" goes into the running turn, see "Steering while it works" in [vscode.md](vscode.md). A `/` command never goes into the running turn.
- Web (2026-11-23, steering like omp): `POST /api/lobby` accepts `kind: "steer" | "follow_up"` (default `steer`) and an `id` set by the client (it goes into `human.client` and `delivered.client`):
  - `steer` (Enter while it works) goes into the running turn through `Steering.tell`, **including a message with images** (`Steer.images` becomes the image blocks of the user message), and `tell` refuses the tool calls that are waiting, as above; for a chat with no running turn the message is a new turn (`say`). The shared function is `steer(project, chat, text, opts)` of `ui/project.ts`, which returns `{told: true}` or `{told: false, turn}`, and when it opens a turn it runs the paused follow-up queue again; the route, the `/steer` command and a message typed in a chat app all call it;
  - `follow_up` (Ctrl/Cmd+Enter, Ctrl+Q) does not go into the running turn but into the **server's** follow-up queue (`FollowUpQueue`, `src/chat/queue.ts`; `<project>/queue.json`): while the chat runs, the card sits in the queue and the tool calls waiting for the human are **not** refused (the message has not reached that turn); each time a turn of the chat ends `done`, the server sends exactly one card as a new turn (`say` with `followUp: true`, the `human` line is written then), with no tab needing to be open; when the chat is not running, the card runs at once. When a turn ends `stopped` or `failed`, the queue pauses, and after a server restart it waits for **Send next** (`paused: "restart"`). A running turn never reads a card. See "Queue and steering" in [web-ui.md](web-ui.md);
  - any `kind` other than the two values above gets a 400.
- `/steer <text>` (`ui/commands/session.ts`, a row in `ui/commands/table.ts`): like a `steer` typed by hand, it goes into `Commands.run`; a bare `/steer` prints the usage. When no turn takes the message, `steer()` of `ui/project.ts` returns `{told: false, turn}` (the handle of the new turn; `{told: true}` when the message went into the running turn), and the command, if it has a `signal`, waits for that turn, like `/learn`: from VS Code, a `/steer` that opens a new turn does so with the editor's tool set too (`kit`) and the response stays open until the turn is done, so the editor's tool calls have a way out. When `steer()` opens a turn, the paused follow-up queue runs again, like a message typed on the web. A chat app sends both `/steer <text>` and plain messages through `steer()` (`ChatBridge.speak`), so `/stop` and the Stop button see that turn, and a message with images goes into the running turn like text.
- **The "agent has read it" signal** (`BrainRequest.steers` returns `Steer {id, text, images}`; `BrainRequest.on_delivered(id | INSTRUCTION)`; checked in the `sdk.d.ts` of the installed version: `SDKUserMessage.uuid?: UUID` and `SDKAssistantMessage.user_message_uuids?: string[]`, "client uuids of every user message whose prompt this turn has consumed so far"):
  - `FollowUps.prompt` (`brains/claude_prompt.ts`) gives each steer message its own random `uuid` (it does not use the client's id, because that id is not a UUID) and remembers `uuid → id` in the `FollowUps` of the run;
  - when an `assistant` message reports that a steer message has been read (the main path or the fallback, below), `run` calls `on_delivered(id)` once and forgets it;
  - `DeveloperTurn.work` connects `on_delivered` to `Humans.delivered(chat, id)`; `Channels` emits a `delivered {channel: chat, client: id}` message (live, in `LIVE` of `ui/lines.ts`, not logged). The field is named `client` and not `id`, because the `id` of a channel message is its sequence number in the log;
  - messages still in the queue when the run ends are merged into a new turn (as above), and they are that turn's instruction: `Steering` (`src/chat/steering.ts`, `carry`/`listen`) keeps them from the merge until that turn's `work` loads them into `pending`. They are reported `delivered` as soon as the model has answered the instruction for the first time (`FollowUps.seen` calls `on_delivered(INSTRUCTION)` at the main agent's first `assistant` frame; `INSTRUCTION` is a `unique symbol` of `core/domain.ts`, which `work` turns into those messages); a brain that does not report (FakeBrain, Codex), or a run that fails before answering, reports them when the run ends, unless Stop (which has already returned them to `back`); a turn that the router sends elsewhere (no developer run) reports them when the turn is done. Stop before the model answers (still passing the router, running, no frame yet) makes `unread` return them to `back`; Stop after that does not, because the work has been done. There is no path where a message is neither reported nor returned to `back` (except shutting the server down);
  - **the main path and the fallback** (not yet run for real with Claude Code, checked only through a fake `QueryFn` seam; one real run is needed to confirm which path actually runs):
    - *main*: the instruction is also given a `uuid`, so that Claude Code attaches `user_message_uuids` to the `assistant` frame. Per `sdk.d.ts`, this list exists only on a frame that has `user_message_uuid`: the first frame of a turn (and after a mid-turn merge only for turns started by a synthetic prompt). A frame that carries a list makes the list the only basis: only the uuids in it are reported;
    - *fallback*: the main agent's `assistant` frame (`parent_tool_use_id` null) does **not** carry a list. When the stream delivers a message, `run` records the `message.id` (the API message) of the latest main frame; the message counts as read at the first main frame whose `message.id` is **different** (Claude Code only merges pending input into the next request, so the next frame of the very message being written at that moment, for example its second block, proves nothing: if Stop falls while its tool batch runs, the message still has to go back to `back`). A message delivered before any frame takes the first main frame's `message.id` as the mark and waits for the second message. Reported in the order sent; a subagent's frame does not count;
    - each id is reported only once (`reads.sent` removes the uuid when it reports);
    - if neither path runs for real, the web's waiting card does not go away by itself (Stop and Alt+Up can still return the message).
- **A message that has not reached the agent** (`Steering.listen` keeps `{queue, pending}` for each chat: `queue` is the brain-stream messages not yet taken, `pending` the messages not yet reported as read):
  - `POST /api/lobby/withdraw {chat, id}` → `{removed}` (`Steering.withdraw`) pulls a message out of `queue`. It wins only when the stream has not taken the message: the stream takes a message as soon as the developer is waiting for the next one (most of the time), and Claude Code cannot take back a message it already has, so `removed` is `false`. To make withdrawal possible for longer, the message would have to be held until a tool batch finishes (not done);
  - `POST /api/lobby/stop {chat}` → `{stopped, back: {id, text}[], follow_ups}`: the route calls `Steering.unread(chat)` **before** `stop` to take every message in `pending` (unread, or delivered to the stream but not yet reported as read) and pull them out of `queue`, so a steer message that has not reached the agent is not lost when the turn is stopped and does not become a new turn either. Their `human` line is already in the log with `told`: the web must drop that label when it receives `back`. Stop from VS Code, Telegram, Discord and Slack calls `Lobby.stop` without `unread` (each keeps its own Stop, on purpose): a steer message already carried there is neither returned nor reported as read, it is dropped with the turn;
  - cancelling a turn without going through `stop` (shutting the server down) loses the unread messages as before.
- Codex has no steering: `steers` is named in `CodexBrain`'s "Unavailable on this engine" line (`on_delivered` goes with it, not named separately), it never calls `steers`, so a steer message stays in the queue until the end of the turn and then becomes a new turn (and is reported `delivered` then).
- The web's Stop is `Lobby.stop(chat)` (`POST /api/lobby/stop`): it cancels the running turn and the turns queued for that chat, and the chat hears `stopped` exactly once (a turn that ran reports it aloud, a turn dropped while waiting stays silent). It returns `true` when there was a turn to cancel. Telegram, Discord, Slack and VS Code keep their own Stop (they do not return unread messages, see above).
- **One agent at a time, beside Stop** (2026-12-05, `src/chat/fleet.ts` `Fleet`, `src/ui/subagents.ts` `Subagents`, `POST /api/agents/stop|steer|revive`, `/subagent`). The chat's Stop ends the whole turn; this acts on one agent. Two kinds:
  - *A subagent of the chat's developer* (its crew `review` and `test`, any `Agent` call). `claude.ts` lends the live SDK `Query` of the running request through `BrainRequest.on_control` (a `RunControl` with `stopTask(id)`, called with `null` when the request ends; Codex and Antigravity have no subagents and name it null in their `NOTES`). Its `task` trace lines carry the SDK's `task_id` (`input.task_id`), which is the id everything names a subagent by: the Agents table, the API, `/subagent`, and `SendMessage` in Claude Code. `Lobby` keeps one `Fleet`, wraps the run's trace to read those lines, and holds the control while the request runs; a chat the process has not run yet reads its subagents from the UI log (`tasks` option), so they are known after a restart. A subagent whose end was never seen, with no request running, is `stopped` (cut off).
  - **Stop** → `Query.stopTask(id)`: the subagent ends, the developer goes on. Claude Code's own notice of the task (`task_notification` `stopped`) says only that the user stopped it, which the developer took for a stop nobody asked for, so the harness adds a note through the chat's `Steering` (`Steering.note`, the watchdog's path: not the human's words, so no tool slip waiting at that moment is denied and no next turn carries it): `The human stopped your subagent <name> (<id>). Do not start it again unless the human asks.` Answers: stopped; `no turn is running in this chat`; `no subagent <id> in this chat`; `<name> (<id>) has already finished` — all `409` with `{error}` on the API, never an exception.
  - **Steer and revive go through the developer.** The SDK has no channel into one subagent (a `SDKUserMessage` reaches the main thread; `parent_tool_use_id` only answers a tool call), so the words are put to the chat's developer with the chat's own `Steering` (`Steering.tell`, the same path as a message typed meanwhile): `The human says to your subagent <description> (<id>): <text>. Pass it on with SendMessage to <id>, or stop that subagent and start it again with it.` The developer's tools now include `SendMessage` (tier `exec`, so it is asked about like `Agent`): Claude Code resumes a subagent by its id with it. Whether the developer passes the words on is its own act; the transcript keeps what the human typed (`to <name> (<id>): <text>`, the `shown` of `steer`), not the wrapper. **Steer** needs the subagent to be running (else `... is not running: revive it to give it more work`). **Revive** takes one that ended, failed or was stopped (else `... is running: steer it instead`): `The human wants your subagent <name> (<id>), which has ended, to go on with this: <text>. Resume it with SendMessage to <id>; ...`. When the developer's turn is over, the words start a follow-up turn of the chat (`steer`'s other branch: `told: false`), which resumes the chat's session, where the id is known.
  - *One task of a feature*: `Orchestrator.stopRun(feature, id)` (`id` is the plan task's id, or the role of a run that is none, such as the spec or the plan). Only that run's own signal aborts (`AbortSignal.any` of the app's and the run's own); the job records it with the existing `AGENT_FAILED` event, reason `stopped by the human`, so the feature is `halted` with `<role> failed: stopped by the human`, as for any agent that fails. The feature's other running tasks are not touched and finish as they do after any failed sibling. A feature's trace lines now carry the run's `task` (`Channels.trace(fid, role, ev, task)`), so the Agents table can name a row, and the web shows each parallel task as a card of its own. **Steering a feature's task is not offered**: its request is one message with a structured answer (`prompt()` streams only for a chat developer, which has `steers`); turning every feature run into a streamed prompt cannot be checked without a model, and a gate's rejection reason already carries words to its task. A feature's subagents (the tech lead's consultants) are not controlled either.
  - **Who may**: the routes answer `403` to a non-admin (a company server's member); `/subagent` is in `ADMIN`; a chat app's guest and member never reach it (`commands go in a DM, from its owner` / `commands are for the owner of this bot`).
- A turn ends with `done`, `stopped` or `failed`, and the worst one wins when a chat has several turns finishing together (`failed` > `stopped` > `done`). `failed` is a turn where the brain reported an error (developer, department, mail), even when the handle was cancelled before it finished. `Lobby` reports `onTurn(chat, running, ended?)` when the chat's first turn starts and when its last turn finishes; the web receives it through the `turn` message (live, not logged) to know which turn is still running and whether the queue may send on.
- Run for real (2026-11-17, haiku): the message "end it with PINEAPPLE" was sent while the Glob tool was running, and the agent followed it right away in that same answer.

### Approving a tool before it runs (approval)

(2026-11-23, `src/chat/approvals.ts`, `Settings.approval()`, `brains/claude_hooks.ts`), like omp's approval mode, **only for the chat's developer**; a feature's agent has its own gates.

| `/settings approval` | runs on its own | asks the human |
|---|---|---|
| `yolo` (default) | every tool | does not ask |
| `exec` | read, write | `exec` |
| `always-ask` | read | write, `exec` |

- A tool's tier (`domain.tierOf`): `exec` = Bash, PowerShell, KillShell (old name KillBash), Agent/Task (spawn a subagent); write = Edit, Write, MultiEdit, NotebookEdit (`FILE_WRITERS`); everything else is a read by name, including the harness's tools (`mcp__luxebots__*`) and unknown tools. This differs from omp: an unknown tool is a read, not `exec`. The one exception: a lent tool that writes files (`HarnessTool.writes`, that is, the editor's file-editing tool) is tier write; its name cannot say that, so the brain says it through the `tier` parameter of `can_use_tool` (`needsApproval(mode, tool, tier)`).
- The mode is kept under the `approval` key of `settings.json` (`{"mode": "exec"}`; `write`, the old name of `exec`, is still read), default `yolo` when the file says nothing or names an unknown mode. `describe()` has an `approval: ...` line only when the mode is not `yolo` (like the `cache` line); `GET /api/settings` has `approval`.
- `BrainRequest.approval` (default `yolo`) and `BrainRequest.can_use_tool` (a function, like `before_write`, to keep the layer): `DeveloperTurn.work` gives `DeveloperAgent` the turn's mode and `Approvals.gate(chat, mode)`. The function takes `(tool, input, signal, tier?)` and returns `null` to let it run or a refusal sentence that the model reads.
- The turn's mode (`modeFor` (`chat/seats.ts`), 2026-12-03) is `/settings approval`, but never lower than `exec` when the asker is not the owner (a member) or the repo is not trusted (`/trust`): a command then waits for the owner.
- The asking function hears more than the mode (2026-12-03), because it has its own reasons to ask (a chat that has read the web, see "Web"):
  - in `yolo`, a PreToolUse hook on the `exec`-tier tools calls `can_use_tool` before every run (a subagent's call passes: spawning it was already asked); the function returns `null` at once when there is no reason. A Bash command refused here is never watched (`watch_shell`);
  - in every mode, a harness tool with `keeps` (`remember`, `forget`, `save_skill`) is given to the function with tier `keep` before it runs (`sdkServer`); no mode asks about this tier on its own;
  - the end-of-turn checks also go through the function, under the name `checks` (see "The lobby developer fixes until green" in [harness-loop.md](harness-loop.md)).
- `ClaudeBrain.options` asks only when `approval` is not `yolo` **and** there is a `can_use_tool`:
  - `allowedTools` leaves out the tools that must ask (`needsApproval`), so the SDK does not let them run on its own;
  - `permissionMode` is `default` for `always-ask` (so that Edit also has to ask), `acceptEdits` for `exec`;
  - `canUseTool` calls `can_use_tool`; a call with an `agentID` (made by a subagent) and the harness's tools are let through, like omp: spawning the subagent was already asked. A lent tool that writes files, in `always-ask`, is left out of `allowedTools` and asked under its bare name (`create_file`, without `mcp__luxebots__`), tier `write`;
  - `sandbox.autoAllowBashIfSandboxed` is off, so the sandbox does not let a command run ahead of the human.
- Each waiting command is a `tool:<id>` slip (`Approvals.ask`, `ChatHumans.slip`; `id` is 8 random hex characters, so an old slip in a browser does not hit a new command after a restart). `text` is `Allow <tool>?` + detail, `data` is `ToolData` (`core/wire.ts`: `tool`, `tier`, `detail` = the command, file or description of the subagent's job, cut at 2000 characters). A tool slip lives in RAM, is not logged, and is lost on restart; `GET /api/slips` lists them with the change slips. A slip has no time limit of its own: `Agent.watched` does not count as "silent" the time a command is waiting for the human (it wraps `can_use_tool` the way it wrapped `before_stop`: `waiting` rises while waiting, the silence clock `idleS` starts again when an answer comes). But the total limit `runS` (3 hours) still counts the waiting time: when the human leaves a command waiting for more than 3 hours, the run is stopped ("still running after 3 h: stopped").
- Answers go through the shared funnel (`ui/slips.ts`, see "Shared slip (ask)" in [lobby-and-gates.md](lobby-and-gates.md)): Approve; Approve `<tool>` for this chat (`scope: "chat"`: it runs the waiting commands of the same tool right away, and the chat's later commands are not asked again, until `/new`, `/clear` or a restart; `Context.new` calls `Approvals.forget`); Deny with a message (`reason`, default "the human denied it"; `/reject <message>` takes this path). `/approve` without an id takes the longest-waiting command first, then the change slip, then the gate.
- Stop (`Lobby.stop`) refuses every waiting command of the chat ("the human stopped the run"). When a run is cancelled while a command waits (the SDK's signal), the slip is withdrawn, with no answer (`decision` has `withdrawn`).
- When the human types a message into the chat while a command is still waiting (`Lobby.say` or `Steering.tell`, so every place that takes messages is covered, including `POST /api/lobby`): every waiting command of the chat is refused with "the human sent a message instead: <message>", and then the message steers the running turn as usual (like omp's "Deny and send message"). A chat app's message goes through `steer()` as above.
- Codex has no approval: an `approval` other than `yolo` is named in the "Unavailable on this engine" line.
- A tool of the owner's MCP servers (`mcp__<server>__<tool>`, `isOwnerMcp`; the harness's own `mcp__luxebots__*` is not one) is tier `exec`: see "The owner's MCP servers" below.
- **VS Code Agent mode chat: only part of the approval mode is luxebots's.** The editor's lent tools are `mcp__luxebots__*`. In `always-ask`, the editor's file-editing tool (`HarnessTool.writes`: `create_file`, `replace_string_in_file`…, or `vscode_edit`/`vscode_write` in `wrap`) becomes a `tool` slip before it writes (`Allow create_file?` + the path), like Edit on the web; after that VS Code still shows its own Keep/Undo. The editor's terminal (`run_in_terminal`) is not asked by the harness in any mode: VS Code itself asks Allow before each command by its own setting, and asking again would make it twice. So in `exec`, in a VS Code chat only `Agent` (spawning a subagent) becomes a slip. Not yet run for real in VS Code: checked with the `QueryFn` seam (`tests/approvals.test.ts`).
- Not yet run for real with Claude Code (checked with the `QueryFn` seam, no network): whether Claude Code asks `canUseTool` for Agent/Task when it is not in `allowedTools`, and whether `acceptEdits` lets a few file-touching shell commands (mkdir, touch, mv, cp) run without asking in `exec` mode. Read the result of a real run before trusting `exec` as a barrier for every command.

### The owner's MCP servers

(2026-12-05, `src/core/mcp.ts` `McpConfig`, `domain.McpAccess`, `brains/claude.ts`, `ui/commands/mcp.ts`.) The owner adds MCP servers of their own for the agents (MausBot allows up to 100 per bot; so does luxebots): `/mcp` or Settings › Connections › MCP servers. They are kept in `<home>/mcp.json` (mode `0600`), read at each run, so a change applies from the next run with no restart. The inbox's own MCP fallback (`inbox.json`, `inbox.mcp_*`) is a separate thing and unchanged.

- **Who gets a server.** `Agent.runOnce` sets `BrainRequest.mcp = {role, read_only}`: `role` is its flow role, or the custom agent's name when it has none (the lobby's developer is `software-engineer`); `read_only` is `!mayWrite(tools, functions)` (no file writer, no Bash or PowerShell, no lent function that writes a file or runs a command; the editor's `vscode_edit` counts as writing, the Agent tool does not). `mcp` is null for a guest's seat and for a run without Claude Code's own prompt (`claudeCode` false: the router, the inbox's desk). `McpConfig.forRun` then hands over the servers that are on, list the role (or say `all`) and, for a `read_only` run, say `reads: true` (the owner's statement that the server changes nothing). A new server is on, for `all` roles and not `reads`.
- **Where none goes.** The company server (`luxebots serve`: a stdio server would run on the server's machine; `ClaudeBrain({disk: false})` ignores the store) and Codex and Antigravity (`BrainRequest.mcp` has no note there: only Claude's agents get the servers, and `/mcp` and the card say so).
- **What `ClaudeBrain.options` does.** The servers go to `mcpServers` beside `luxebots`, with `mcpServersDelivery: "initialize"`, so a header or an environment value reaches Claude Code over its stdin and not on its command line. Their tools execute (`tierOf`): under `yolo` `allowedTools` holds `mcp__<name>` (the server as a whole) and the PreToolUse hook `^mcp__(<names>)__` still tells `can_use_tool` (a chat that read the web asks); under `exec` and `always-ask`, with a handler, `allowedTools` leaves them out so each call reaches `canUseTool`, which asks `can_use_tool` under the full tool name: a `tool` slip, and an approval for the chat is per tool (`mcp__wiki__search`, not the server). A subagent's call passes (its spawn was asked), but a subagent has only the tools it lists, never an MCP one.
- **An untrusted repo and a member** still get the servers, and every call waits for the owner: `modeFor` (`chat/seats.ts`) is never lower than `exec` for them.
- **Secrets.** A server's headers or environment are `mcp.headers:<name>` / `mcp.env:<name>` in `Secrets`, typed in the web UI only (`/secret set`, refused in the editor and the chat apps, like every secret; the MCP card has the fields). `/mcp add` also refuses a command, argument or url that holds a token. `/mcp drop` drops the server's secret too. Reading is only `forRun`; a secret that is not a JSON object of strings fails the run with its name, never its text.
- Not yet run for real against a Claude Code process (checked through the `QueryFn` seam, no network): that `mcp__<name>` in `allowedTools` allows every tool of the server, that Claude Code takes `mcpServersDelivery: "initialize"`, and that an MCP tool not allowed ahead of time reaches `canUseTool`. Read the result of a real run with a server before trusting `exec` as a barrier for them.

## OpenAI: the Codex CLI as the second brain

(2026-11-17, `src/brains/codex.ts`; the provider is named `openai` since 2026-12-05), like OpenMausBot's "second opinion from another model":

- `/settings <role> openai` (Codex's default model) or `openai/<name>` → `AgentTask.model` → `ByModel` (`brains/brain.ts`, one `Route` per extra provider: `openaiRoute`, `googleRoute`) sends that turn to `CodexBrain` (one `codex exec --json` process per turn), and other turns to `ClaudeBrain`.
- Only reading roles: business-analyst, tech-lead, quality-assurance, devops-engineer, router. `/settings` refuses the coders and the crew; `CodexBrain` refuses a request with a writing tool, Bash or PowerShell (`writesOrRuns` of `core/domain.ts`, the one rule Antigravity and `mayWrite` use too). `CodexBrain` and `AntigravityBrain` are two `CliBrain`s (`brains/cli.ts`, Template Method): it checks what they refuse, builds the prompt and the "Unavailable on this engine" line from the engine's `NOTES`, starts the process, feeds its JSON lines to the engine's fold and stops it on abort; an engine supplies only its command line, environment and fold. The key is read from `Secrets` for each run, never kept in a field, and taken out of every error text (`scrubbing`). Always `-s read-only`.
- `--ignore-user-config`: the user's `config.toml` (their MCP servers, their sandbox) is not loaded; the login is still theirs in `~/.codex`.
- Sign-in, one way at a time (`/login openai subscription | api-key <key>`, `/logout openai`; see "Login" in [auth-and-settings.md](auth-and-settings.md)): with the key `openai.api_key` of `secrets.json` (checked with `GET https://api.openai.com/v1/models`, it must start `sk-`), the key goes to `codex exec` as `CODEX_API_KEY`; without one, Codex uses the ChatGPT sign-in the Codex CLI keeps in `~/.codex`, which luxebots never reads.
- Session: `openai:<thread>`, a later turn uses `codex exec resume`. When a role is switched back and forth between the two vendors, the conversation starts again: neither side resumes the other's conversation.
- First turn: the system prompt is prepended to the instruction (`codex exec` has no flag for it). `output_schema` → `--output-schema`. Every `BrainRequest` field that Codex cannot do and the caller has set (harness tools such as QA's browser and the lent editor tools, `subagents`, `after_edits`, `max_calls` and `max_budget_usd` other than the default, `sandbox` other than the default, `cache_ttl`, `steers`, `before_write`, `before_stop`, `approval` other than `yolo`) is named in one last line of the prompt: `(Unavailable on this engine: ...)`, so that a tech-lead on Codex does not plan with a consultant or a limit that it does not have. `can_use_tool` is the asking function of `approval`, so it has no line of its own. An `effort` other than `low|medium|high` is not passed into `-c` (the flag is dropped).
- Cost $0 with the ChatGPT sign-in (the plan reports no price); an API-key run is not priced yet (tokens go into `usage`, input includes the cache part).
- The company server has no OpenAI (`openaiRoute(null)`): it would run on the server's disk.
- A repo that is not trusted (`BrainRequest.trusted` false, 2026-12-03): `CodexBrain` refuses the whole turn with an `Unsupported` whose `reason` is `untrusted` ("codex reads the whole machine and does what a repo's files say"); the project's `Shaped` brain adds ": /trust this folder first, or put the role on a Claude model" (the brains never name a UI command). Codex's `read-only` sandbox blocks only writes, not reads outside the repo, and Codex reads the repo's `AGENTS.md`.
- Not yet run for real (2026-11-17): the Codex CLI login on this machine has expired (`refresh_token_invalidated`). Not yet checked: whether the read-only sandbox blocks writes on Windows, whether Codex accepts the strict review schema, whether the JSONL event shapes (`agent_message`, `command_execution`, `turn.completed`) match the tests. Check these before putting any role on Codex.

## Google: the Antigravity CLI as the third brain

(2026-12-05, `src/brains/antigravity.ts`; replaces the earlier REST brain for Gemini.) `AntigravityBrain` runs Google's Antigravity CLI, `agy`, one process per request: `--input-format stream-json --output-format stream-json --disable-slash-commands --settings <json> --model <m> --effort <e>`, plus `--conversation <id>` to resume and `--json-schema <file>` for an `output_schema`. The prompt is one JSON line on stdin (the system prompt prepended on a first turn).

- `/settings <role> google` (`gemini-4-hydrogen`) or `google/<name>` (offered: hydrogen, neon, carbon): the same reading roles as OpenAI; `/settings` refuses the coders and the crew (`google only reads here, it never writes: …`). `GET /api/settings` `readers` = `openai`, `google` and the three Google models; the web's Models tab offers them on a reading role's row (`RoleSetting.reader`).
- Sign-in, one way at a time (`/login google subscription | api-key <key>`, `/logout google`): with the key `google.api_key` of `secrets.json` (checked with Google's models list; web UI only, chat apps and VS Code refuse a line with `AIza…`), the key goes to `agy` as `GEMINI_API_KEY` plus the per-run setting `modelProvider: "gemini"`; without one, `agy` uses the sign-in it keeps in the OS keyring (Google AI Pro/Ultra or the free plan), which luxebots never reads. `/logout google` drops the key, so the subscription is used; the subscription itself is signed out in `agy`.
- Per-run settings, never saved: `toolPermission: request-review`, `agentMode: ""`, `artifactReviewPolicy: always-proceed`, and deny rules for `write_file(*)`, `command(*)`, `read_url(*)`, `execute_url(*)`, `download_url(*)`, `mcp(*)` and `read_file(<luxebots home>)`. So `agy` reads the repo with its own tools and cannot write, run a command, reach the web or read luxebots' state.
- `Unsupported` (never retried; its `reason` is `not_installed`, `writes`, `read_root`, `untrusted` or `not_served`): `agy` not installed, a writing role, `read_root` set (a confined chat), an untrusted repo.
- Session `google:<conversation_id>`; `ByModel` drops a session id of another provider.
- Cost: with an API key, priced by `GOOGLE_MODELS` (hydrogen $1.50/$7.50, neon $3/$15, carbon $4/$20 per 1M input/output tokens); with the subscription, $0.
- Not honoured, named in the prompt's last line like Codex ("Unavailable on this engine"): the lent tools (`functions`), subagents, images, steers, approval and the other fields Codex lacks too.
- Terms: Antigravity's Additional Terms §6 (updated 2026-12-01) permit running the unmodified `agy` harness through its headless interface from another harness. They forbid using its OAuth tokens elsewhere, using it as a raw model proxy and sharing one plan across users. That is why luxebots never reads `agy`'s token and the company server has no Google brain.
- Run for real (2026-12-05, `agy` 1.5.24): subscription and API-key runs, and the deny rules blocking a write and a read of a denied path.

## What the trace carries for the web

(2026-11-23; `src/brains/claude_trace.ts`, `src/brains/codex.ts`, `src/core/wire.ts` `TraceInput`.) The web draws omp-style tool blocks from the trace lines themselves, without calling a model, so the server keeps enough for the block:

- **`tool_result`** keeps at most 40 lines or 8 KB (`KEEP_LINES`, `KEEP_BYTES`): Bash, BashOutput, TaskOutput keep the tail, other tools keep the head; `total_lines` and `clip` (`head` or `tail`) say how long the original was and which end is left. Characters count as bytes (Vietnamese and CJK can reach about 24 KB of UTF-8).
- **`Read`**: the content has no line numbers, with `from_line`, `lines`, `total` (and `image` when an image is read). Grep and Glob have `files`, `matches`; WebFetch has `http_status`, `bytes`, `url`; WebSearch has `sources` (at most 8 `{title, url}`); `truncated` when the tool cuts its own answer.
- **Bash**: `interrupted`, `timed_out_ms`, `background_id`, `exit_note` (Claude) or `exit_code` (Codex).
- **Codex**: the `tool_use` of `command_execution`, `web_search`, `file_change` and MCP calls carries `input` (command, query, path, arguments) like Claude's; a finished `web_search` and `file_change` also have a `tool_result` line with `duration_ms`, so that `Lines` prints their line instead of treating them as stopped.
- **The result of `Agent`** carries the subagent's figures: `tool_uses`, `total_tokens`, `duration_ms`, `model`, and `requests` (the number of separate model calls) with `context_tokens` (the prompt of the last call), counted by the server.
- **`diff`** is compact: `file`, `add`, `del`, `create` and the `call` of the edit command; no `originalFile` or `content` any more; at most 200 lines or 16 KB. Each string in a `tool_use`'s `input` is at most 8 KB.
- **Thinking**: a live delta (`input.thinking`) and then one kept `text` line (at most 8 KB, with the time `duration_ms`), `redacted` when the provider hides it. A chat app (`Lines`) never sees thinking; `/search` and `uilog.search()` skip it.
- **The `task` line** (progress of a subagent or a background shell): the model's `summary` if there is one (preferred over `description`), `status`, `last_tool`, the figures as above; `task_type` is on every line of a task (the server remembers them from `task_started`, so the web recognizes a `local_bash` background shell on any line); `task_updated` (killed, paused) also becomes a `task` line, because it names only the task.
- **`input.view`**: Claude's Bash result and Codex's `command_execution` carry a `view` that `viewOf` (`src/repo/widgets.ts`) reads from **all** of the output before it is cut, so that the Bash block says `312 tests passed` even when only 40 lines are kept.
- **A chat app gets no blocks:** `Lines` prints each tool call as one line when it finishes (sign, target, the main number, time; see [chat-apps.md](chat-apps.md)), and never prints the content of a `tool_result`; only `summarize` (the `tool_use` text when the input has no familiar field) still cuts at `SNIPPET` (400 characters, `brains/brain.ts`).

## Agent memory

(2026-11-17, `home.memoryDir`, `ClaudeBrain`), like OpenMausBot's memory that can be viewed and edited:

- It uses Claude Code's auto memory: the agent writes down what it learns itself (a human's corrections, a human's preferences, things about the project that the code does not say), and each session reads `MEMORY.md` again (the first 200 lines) and the topic files.
- The harness sets the folder through `--settings` (`autoMemoryDirectory`): `<home>/projects/<slug>/memory/`, shared by every agent that runs as Claude Code in that repo. The router and the inbox agent (`claude_code=False`) have no memory; a role without Write (the reviewer) only reads.
- Notes belong to the owner's turns (2026-12-03): the turns of a member and a guest (`read_root`) run with `autoMemoryEnabled: false`, neither reading nor writing (a note is about the project and about the owner, and every later session reads it again). An owner's chat that has read the web still reads notes but cannot write more.
- Web UI: the book button in the top bar lists the files (the description comes from the frontmatter), edits, deletes (`GET /api/memory`, `PUT` and `DELETE /api/memory/<file>.md`, the file name has no path).
- VS Code: `/memory` returns a link to each file (click to open it in the editor, edit and save), `/memory rm <file>` deletes one file. An agent in Agent mode has no built-in Write, so it writes memory with VS Code's `create_file`: the memory folder is outside the workspace, so VS Code asks "Allow edits to sensitive files?" before writing (measured 2026-11-17, haiku with only the editor's tools: two `create_file` calls into exactly the memory folder).
- Company server: the memory folder is on the server; `/memory` points to the web UI (for the graph, `/memory` returns an overview, because the graph is on the server too).
- Run for real (2026-11-17, haiku): "remember to always answer in Vietnamese" (typed in Vietnamese) → `MEMORY.md` and `response-language-vietnamese.md` in exactly that folder.

### Memory graph (`memory/index.ts`, `memory/`)

(2026-11-20, phases 1 and 2: connected to the orchestrator and the lobby, then clean-up and routines)

- **Two stores:** Claude Code's auto memory (`.md` files, about the human and ways of working, kept as above) and the `Memory` graph in `<project>/memory.db` (facts about features, files, topics: `project`, `reference`, `decision`). Memory also reads the auto memory files as `note` entities (read-only).
- **The parts (2026-11-22):** `memory/index.ts` is only the entry point: `Memory` joins the parts in `src/memory/` over one `Store` (one SQLite file, nestable `tx`) and then hands four parts to the caller, with no forwarding methods: `memory.harness` (`HarnessMemory`: `feature`, `planned`, `changed`, `decided`, `settle`, `pendingText`, `dropFeature`, `steered`, `skillSaved`, for the orchestrator, the lobby and `/retro`), `memory.agents` (`AgentMemory`: `recall`, `remember`, `forget`, `briefFiles`, `briefRequest`), `memory.human` (`HumanMemory`: `overview`, `show`, `facts`, `forget`, `keep`, `rm`, `waiting`, `vault`, for `/memory` and the web UI) and `memory.cleanup` (`MemoryCleanUp`: `lint`, `context`, `propose`, `apply`, for the routine). The shared core is in `memory/`: `model.ts` (`Who`, `Outcome`, the types of the rows, the constants and the text agents read), `store.ts`, `entities.ts` (name → entity, links, search index, file hash), `notes.ts` (auto memory sync), `facts.ts` (`Facts.add` is the only place that INSERTs a fact; close, retire, erase). A fact has a `verdict` column (`approved`/`rejected`, added on open and filled once for an old fact): decisions are sorted by it, not by reading the text ": rejected" in the text.
- **Three tools:** `recall` (search by `query` or `about`), `remember`, `forget`; defined in `memory/tools.ts` (`memoryTools(agents, who, write, told)`, takes `AgentMemory`; `told` is a function that reports one line into the chat, passed in by the lobby, `null` from a feature). `remember` and `forget` return `{id, done, text}`: the tool relies on `done` to report into the chat, and does not re-read its own string. The company server has them too, because the graph is on the server.
- **Who has the tools:** every role in the flow has all three tools, unless that chat's editor is read-only (Ask mode), then only `recall`; the lobby developer is the same. A guest in a Discord thread (`GUEST`) has no tools and no pre-supplied block: their words are not the owner's, and memory may hold the owner's private matters.
- **A write in a flow waits for the gate:** a fact from an agent in a flow is `pending`, seen only by that feature (recall, tool), and it is in nobody's pre-supplied block. `forget` in a flow is only a request that is right to stop (`retiring`); a `pending` fact of the feature itself is deleted at once. When the task's gate is answered, `settle` handles it (see [lobby-and-gates.md](lobby-and-gates.md)).
- **The pre-supplied block:** an agent's first turn, when it is not a coder, gets the block "What the team recorded about this" appended, by the text of the spec and the request (`briefRequest`); a coder gets the block by the files that the task in the plan will edit (`briefFiles`; only on the task's first run, not on a redo after Reject); the lobby developer by the text of the command (`briefRequest`). The block states that these are facts, not instructions; past 30 lines, the last line says how many are left and only the lines shown count as read.
- **Source and staleness:** every fact has a `source` (`said`, `read`, `decided`, `inferred`). A `read` and `inferred` fact stores the file hash; when the file changes after that, the fact's line gets the mark "changed since: check it before relying on it". Each time the orchestrator handles an event, `Orchestrator.remember` records the name (`title(f)`: the id when the request is empty) and the request of the feature, every answer of the human at a gate (a Reject and an answer with a reason become a `decided` fact), the plan and the approved changes; `resume` rebuilds from the event log **only when `memory.db` is newly created** (`Memory.fresh`), because rebuilding into an old graph would bring back facts that the human deleted with `/memory rm`; `restart` deletes the feature's facts (`dropFeature` deletes each fact with `erase`, so another feature's retire request whose `replaced_by` points at a deleted fact is also removed, no longer left hanging). A topic and skill name is at most 80 characters, a `forget` reason at most 500 characters.
- **Company server:** the repo is not on the server's disk, so `Memory` does not check that a file is real, does not store a hash and has no "changed since" mark.


## COMMON.md

(2026-11-06, `personas/COMMON.md`):
common rules for every role including custom departments, appended after the persona in `Agent.runOnce` (a copy of the persona cannot drop it), and since 2026-11-11 appended to the prompt of every subagent too (the tech-lead's consultant, the developer's crew, a custom consultant).

It has 2 lines of Anthropic AUP policy:

- say it is an AI;
- do not decide or recommend about an individual (pay, leave, health, legal, financial) - state the general rule, then hand it to a human to decide.

## Router

(2026-11-10, `agents.RouterAgent`, `lobby.route`; replaces the conversationalist):
input goes into the router first, the router is not a team member and says nothing.

- 1 call haiku 5.5 low, no tool, **stateless** (`Agent.stateless`: no resume, no session saved), persona `personas/router/` or a copy in the roster (`Roster.persona(Role.ROUTER)`, the lobby passes it into `RouterAgent` through `name`/`prompt`; the routing rules and schema are appended by the harness after the persona, a copy cannot change them) → JSON `{department, model, effort, flow, feature_id, approved, reason}`.
- An unknown department name → IT.
- Router fails → it still passes on, IT + `DEFAULT_MODEL`/`DEFAULT_EFFORT`.
- The router runs for every message that has text (2026-11-11: the "nothing to decide" shortcut was dropped, because the router also decides the flow).
- A message with only an image (no text) does not go through the router: it goes straight to IT, with the default model and effort (or what the human chose), because there is nothing to route; the model never receives an empty text block (2026-11-24).
- The transcript shows only `▶ you <message>` and then the target agent; the UI receives only the router's `rate_limit` (the quota bar).
- Model: `/settings software-engineer` > the composer's manual pick > router > default; the router's model: `/settings router` > haiku/low.
- Tests run with a temporary `LUXEBOTS_HOME` (`tests/support/setup.ts`), and do not read the real `.luxebots/agents`.

- Watchdog (2026-12-05, `agents.WatchdogAgent`, persona `personas/watchdog/`): 1 call, no tool, no repo settings (`claudeCode` false, so it also works on an untrusted repo), session `(<chat>, watchdog)` (`watchdog.<seat>` for a member's turn) so it keeps its own conversation per chat; output `{severity: none|nit|concern|blocker, note}`. The lobby runs it, see "The watchdog" in [lobby-and-gates.md](lobby-and-gates.md).

## Persona = file

(`src/agents/personas/<role>/SOUL.md + BEHAVIOR.md`, 8 roles including the router, plus `developer/`, `review/`, `test/`, `watchdog/`):
the kind's rules are in BEHAVIOR.md, the code only appends facts (tools per role, the list of departments) + `NARRATE`.
`/agents copy <role>` copies 1:1 into `.luxebots/agents/<role>/` (+ `agent.json {"role"}`) → the override is live at once; without a copy the default stays exactly as it is. `<role>` must be a role in the list (`business-analyst`, …, `router`, `tech-lead`): an empty name or the name of a persona folder that is not a role (`developer`, `review`, …) is refused with the list. A broken `agent.json` (bad JSON, unknown role, `tools` that is not a list of names) makes that folder skipped, the other folders still load, and `/agents` writes `<name>: skipped, <reason>`: one wrong comma no longer stops every agent turn or the lobby's routing.
The tech-lead's planning prompt lists the coder roles by lowercase name (`Coder roles: ai-engineer, software-engineer, ui-engineer.`).
A custom department (`agent.json {"department"}`) runs with `DepartmentAgent`: free text, the same read tools as `Agent`, 40 turns, $2, no consultant; it does not share a kind with the tech-lead, so changing the planner's limits does not change a department. Its session (and the inbox desk's) is in the chat that uses it, under the key `<chat>:department:<name>`, not under the tech-lead role; the chat's `/new`, `/clear`, `/compact` reach it. `Agent.run` returns `{output, cost, usage}`; the state of a run does not stay on the agent, and the fields used only to pass into the request (`cacheTtl`, `subagents`, …) are `private`; the callbacks a caller lends it come as one `hooks: RunHooks` (a `Pick` of `BrainRequest`: `steers`, `on_delivered`, `on_control`, `before_write`, `watch_shell`, `before_stop`, `approval`, `can_use_tool`) that is spread into the request as given. A kind that wants to read the trace overrides `Agent.tracked` (a `CoderAgent` collects the files it saw written), never `run`; `KIND` is a `Record` over every role but the router, so a new role does not compile until it has a kind; `promptFor(name)` loads any persona folder of `agents/personas/`.

## Phase 1 quality upgrade

(2026-11-11, report `docs/research/2026-11-11-harness-quality.md`):

1. **Run like Claude Code in the repo** (`BrainRequest.claude_code`, `ClaudeBrain.run`):
   - system prompt = the `claude_code` preset + `append` persona (keeps Claude Code's guidance on tools/scope/verification and the environment block with the OS, measured +2,760 tokens/turn),
   - `settingSources=["project"]` (the repo's CLAUDE.md, `.claude/rules`, hooks, agents, skills; it does not read `~/.claude`),
   - the repo's skills (`.claude/skills/<name>/SKILL.md`, the `Skill` tool is added when there are any; the CLI's built-in skills are hidden because some edit settings),
   - `includeGitInstructions: false`.
   - The router keeps its own prompt and does not read the repo (`claude_code: false`).
   - Claude Code does not read `AGENTS.md` when there is already a `CLAUDE.md`: the repo uses the line `@AGENTS.md` in `CLAUDE.md`.
2. **A checkable spec** (`Spec`, `Criterion`, `Question`, `Verify`):
   - Given/When/Then criteria with `verify: read|run|human`, at most 3 questions with a proposed choice;
   - the spec assumes the proposed choice until the human picks another at the spec gate (VS Code picker: each question is an item, the proposed choice is marked; web: choice buttons on the slip),
   - the answer is stored in `questions[i].answer` and the tech-lead plans by it.
3. **Coder**:
   - `Changeset.status = changed|no_change` (not needing a change is a valid result),
   - `files` is taken by the harness from successful write tool calls (`CoderAgent.tracked`: Edit/Write and the VS Code tools, apply_patch),
   - scope rules in the Codex style (fix the root, do not fix unrelated bugs, edit only the task's files).
4. **Review by the Codex rubric** (`Finding`, `Report`, `Limits.block*`), **loop blocking**, **scoped re-review**, **coders run one after another unless their files do not overlap**: see `orchestrator.md`, section "Review" and "Plan and DAG".

Run for real with haiku 2026-11-11 on a temporary repo:

- "find and delete dead code" (exactly the scenario where feature `ee9430ce` once went HALTED after 3 rounds, $0.09) → the BA wrote at once "nothing to delete", the coder `no_change`, QA 0 findings, the done gate listed running pytest for the human, $0.011;
- "add farewell with a test" → the coder followed the docstring rule in the repo's `CLAUDE.md`, QA 1 P2 finding became a note, $0.015.
