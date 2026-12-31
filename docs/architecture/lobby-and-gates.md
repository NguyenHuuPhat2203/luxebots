# Lobby and gates

The gated flow from chat, the gate picker, structured events, lifecycle commands.
Back to [core.md](core.md).
Diagrams: [chat-turn](../diagrams/chat-turn.html), [slips](../diagrams/slips.html), [channels](../diagrams/channels.html).

## The gated flow from chat

(2026-11-11, `Lobby.say`, `GateAnswers` of `chat/gate_answers.ts`, `waitingGates`, `Orchestrator.decide`):
the router sets `flow`.

**When the router is asked** (`chat/message_routing.ts`, `MessageRouter`). Its answer is used only where it can change the outcome (`canRouterChangeOutcome`): the model or the effort is left to it (`auto`), a custom department or a mailbox exists, or the flow is on and the mode does not already say who answers (in `one` mode only with a gate waiting). The modes `team` and `analysis` override its department and flow (`routeForMode`), and a message with no text has nothing to route. Otherwise, and when routing fails, the message goes to the developer at the default model and effort.

> Flow off (`/settings flows off`, the default): `destinationOf` takes `flows` in its `RoutingContext` (`{readonly, remote, flows}`); when it is off, `start` and `decide` both go to the developer, and the router, when it is asked, is not given the feature list (`waiting`/`open` empty), though it still picks the model, effort and department. `/flow` and `/delete` answer that the flow is off and how to turn it on; `/approve`, `/reject`, `/retro`, `/stats` are not hidden: `/approve` and `/reject` answer the chat's `tool` and `change` slips through the shared funnel (no flow needed), a plain `/approve` when the chat has no slip prints the usage, and `/approve <fid>` or `/reject <fid> …` for a gate gets the `FLOWS_OFF` sentence ("the feature flow is off: turn it on with /settings flows on"). Every way of answering a slip (lobby, command, chat app button, VS Code picker, `POST /api/slips/answer`) goes through the `answer` funnel of `server/slips.ts`; a gate goes on into `Orchestrator.decide`, the one latch of a gate: when the flow is off the funnel answers `FLOWS_OFF` with 409.

- `start` = a large IT job that needs a spec + plan (a new feature, many components/files, a new API or screen) → `orch.startFeature` with the model/effort of the turn, and the chat gets `feature <fid> started: …`.
- `decide` = a message answering a gate: the router sees the chat's list of `fid (gate <g>[ (task t)]: <request>)` (only the features linked to this chat) and only **proposes** (the feature's `featureId`, `approved`, `reason`).
- The lobby acts only when the chat has **exactly one** gate waiting, or the message names the feature id; otherwise it asks "Which gate?" with the list, and never approves by guessing. The lists are maps (`GateAnswers.linesOf`), since a feature id can be all digits, and both are empty while the flow is off.
- In Ask mode a command refuses what would write: a Reject of a change (it sends the developer to do it again) and a gate's answer (it would move the feature onto this chat's tools).
- A clear command always runs: `/approve [<id>]` (no id = the chat's tool slip, then the change slip, then the chat's only gate) and `/reject [<id>] <what to fix>` (`featureCommands` in `server/commands/features.ts`, not through the router; see "Shared slip (ask)").

`Lobby.dispatch` picks the branch with a `switch` on `Destination` that has a `default` branch of type `never`: add a new destination and forget its `case` and it is a compile error, so no message is left behind. `destinationOf` is a pure function that only passes the desk on, so tests need no mailbox. The developer's turn is its own collaborator, `DeveloperTurn` (`chat/developer.ts`): `run` (the change and the conductor around a turn), `work` (the watchdog, the approvals, the trust warning, the carried steers) and `agentFor` (the one place a `DeveloperAgent` is built, its callbacks in `hooks`). Its own collaborators: `DeveloperMemory` (`chat/developer_memory.ts`: the memory tools, the reminder and the notes journal; only the owner writes memory, a member recalls, a guest gets none, and a chat that has read the web may not search other chats), `DeveloperChecks` (`chat/developer_checks.ts`: the repo's checks as `beforeStop`), `DataGuard` (`chat/data_guard.ts`: an analysis's data originals for one turn) and `TurnAftermath` (`chat/turn_aftermath.ts`). The order at a turn's end matters: the data files are looked at first, then the canvas collects the pictures (before the change may pass), the change ends, the notes are journaled, the conductor wakes (the change may have freed its files) and overlaps with other trees are said, only when they change. A turn's git fingerprint and its data copies are not awaited before the model starts: shell commands, the checks and an editor's tools wait for them. A change in a copy always waits for a human. A fork continues from where the developer stood before the owner's message. A seat with tools of its own gets those and no more. What was typed after the run's last read is a turn of its own inside the same one, and stays `pending` until its model has read it; such carried words are not routed again. A custom department and the mail desk answer through `DepartmentAnswers` (`chat/department_answers.ts`: the agent is built inside the guarded call, so a broken persona is said in the chat; the desk's tools only read mail). `Turns` (`chat/turns.ts`) keeps the turns of the chats: one at a time per chat, which of them a Stop reaches (`stop`), and how a chat's last turn ended (`onTurn`, one `TurnEvent` of `{chat, isRunning, ended?}` for a turn's start and end). A turn dropped while waiting never begins; `stopped` is said once per Stop, by the turn that had begun, else the first dropped one; a Stop during a step that cannot be interrupted still ends the turn stopped. What each seat may do is one table, `SEATS: Record<owner|member|guest, SeatPolicy>` of `chat/seats.ts` (kit, confined, held, cheap model, run limits, memory access, watchdog, the answer to a feature asked from a read-only turn), and `policyOf(seat)` is how a turn asks it: a new seat is a new entry, not a new `seat === …` branch. `Lobby` keeps the routing (`say`, `stop`, `running`, `develop`, `aside`, `answerSlip`), with the router in `MessageRouter`, a gate answered in words in `GateAnswers` and `/btw` in `SideQuestions`, and takes every collaborator from the composition root (`server/project.ts`: `Steering`, `Approvals`, `Fleet`, `Rewinds`, `Watchdog`, `Conductor`, each a `Pick` of what is called; no hidden defaults), which also steers and reads the slips through the same `Steering`, `Approvals` and `Changes` (`Project.steering`, `Project.approvals`). A new turn is `Turns.start(chat, turn)`; a message typed while a turn works is `Steering.tell`, which also denies the tool calls that wait (`Approvals.denyForText`, the one place the reason text lives; `Lobby.say` and a chat app's bridge call it too). The orchestrator is a `Pick` of what the lobby calls. A chat's open change holds its files until a human decides, its slip says what another tree of the repo changes too, and an approved change to the checks file pins trust again. What a chat says to its humans is `ChatHumans` and its fake `FakeChatHumans` (`chat/humans.ts`, with `ChatSlipKind` and `watchdogLine`); `FakeHumans` of `orchestrator/ports.ts` is the orchestrator's part only.

Every way to approve (web card, words, command, VS Code picker) goes through `Orchestrator.decide`:

- check that the gate is still waiting (the web card gets 409 if not),
- write the chat + where to send it into `FeatureChats`,
- return what was answered (gate, task, approved); the caller words it with `gateAnswerText` ("spec approved", "plan rejected: …").

A chat is offered only its own features: gate answers in words, `/approve` without an id and `/retry` look at the features linked to it (`Orchestrator.chatFeatures`), and a chat with none gets none. Another chat's feature is reached by naming its id or through its card.

In a VS Code chat each agent of the feature is left with only `` `[/] role fid` `` and `` `[+] role fid - N tools - $ - time` `` (`[-]` on error; `Lines.featureAgent`), then the gate slip.

## Gate picker

(2026-11-11):

- web: the slip at the top of the Chat pane is a list of 2 items Approve / Reject (mouse, or ↑↓ + Enter; Reject opens the "what to fix" field, Esc goes back), keeping details and spec/plan editing; the palette has `/approve`, `/reject` opening the list of waiting features.
- VS Code Agent mode: when Copilot offers the tool `vscode_askQuestions`, the gate slip is sent out as a call of that tool (`slipQuestion` of `server/editor/picker.ts`: the spec's open questions if any, read through `SpecData` of `core/wire.ts`, then Approve/Reject with `allowFreeformInput: false`)
  and VS Code shows its own picker; the result comes back by `tool_call_id` (`EditorTurn.slips` → `answerSlips`/`answerSlip`, read with `asPicked`/`answered` also of `server/editor/picker.ts`: a broken answer or one missing `selected`/`freeText` leaves the slip waiting). The title of a gate's "what to fix" field is `<feature> · <gate>[:<task>] · what to change`.
- Approve approves at once.
- Reject sends one more picker with only the "what to fix" input (`ask["rejecting"]`, like the web): with text it rejects with that reason, skipping it goes back to Approve/Reject like Esc on the web.
- Only a choice that is clicked approves; skipping (or auto-reply/Autopilot, which returns only free text) leaves the gate waiting and the chat reminds of the commands.
- Without that tool (Ask mode, another version) the slip ends with the hint `/approve <fid>` · `/reject <fid> …`.
- The chat's `change` and `tool` slips also appear as a picker (the choices by `kind`, the answer by `key` through the funnel): see "Slips in VS Code's picker" in [vscode.md](vscode.md) and "Slips by `kind`" in [chat-apps.md](chat-apps.md).

A research squad's gates are called question, experiment, method review and report (`gateName` of `core/flow.ts`). Its method review has three answers on the page (Send back to fix, Accept as it is, Reject the work) and the two usual ones elsewhere (approve sends back to fix, reject with a reason has the reviewer look again); see "The research squad" in [orchestrator.md](orchestrator.md). A tool slip that proposes a metric ("Keep this definition?") has Keep, Change it and No on the page, approve and deny elsewhere; see "Endorsed metrics" in [agents.md](agents.md).

## Gate popup

A waiting slip (a feature's gate, the change gate included, and a chat's `change` or `tool`) is a card under the transcript of the chat it belongs to; a gate of a feature no chat owns is in every chat (App takes the list from `GET /api/slips`, then follows the `ask` and `decision` messages of the SSE stream; it no longer loads each feature's log).

- `.slip-dock`: the title, what it is about (the plan's tasks, the spec's criteria, the files), Approve and Ask for changes (mouse, or the arrows + Enter); the second asks what to change; "Details" opens the text and Edit.
- In the transcript, a slip is a receipt that opens (no button to answer).
- Reject at gate 5 (`done_gate`) with what to change (the card asks for it) -> a fix round: the tech-lead plans it, every gate again, back to the done gate (2026-12-23). With no word of it (`/reject <fid>`) the feature ends `declined` (not `halted`; `halted` only means something broke), with the note `DECLINED at the done gate: <reason>`. Approve writes a note saying the feature is done and the deploy is the human's (the harness deploys nothing).
- The done gate and the bugs gate have QA screenshots taken on the running app (`data.shots`, 2026-11-16): a strip of thumbnails under the text, click to open the full image;
  an image that is evidence for a criterion has that criterion written below it. See "QA tries the running app" in [harness-loop.md](harness-loop.md).
- The Edit button exists only at the spec and plan gates.

## Editing the spec/plan at the gate

`AskHuman.editable` carries an object; the card has an `edit` button (JSON).
Approve sends `output` → `onSpecApproved`/`onPlanApproved` replace the agent's version (the plan is validated on the server, 400 if wrong). There is no `POST /api/features/<id>/decide` route any more: a gate is answered through `POST /api/slips/answer`, and a key with a wrong gate name gets 409 `nothing waits at <key> …`.

## Structured events, no reading of text

(2026-11-11):
no layer infers state from wording.

- `OrchestratorOptions.onState` (`buildProject` passes it when building; called after each event) pushes `{type:"state", state, costUsd, chat}` and, when a human answers a gate, `{type:"decision", key, gate, taskId, approved}` (not logged).
- `GET /api/features` has `waiting {gate, taskId}` and `chat`.
- A VS Code chat follows a feature through `state.chat` (replacing the `feature <fid>` regex on the note), and the turn ends when no agent of the feature is running any more (`Orchestrator.running`, counting jobs) instead of guessing "HALTED"/"deployed" in the text.
- From the CLI:
  - A background agent is recognized by `tool_use_result.isAsync` → `tool_result.input = {async: true}` (replacing "Async agent launched…");
  - a tool error (`ToolResultBlock.is_error`) → `tool_result.input.isError`;
  - the `StructuredOutput` result is hidden by call id (replacing "Structured output provided");
  - a JSON fragment of tool arguments is tagged `input = {json: true}` (replacing the flag that guessed block boundaries).
- The chat source (`web`/`vscode`) comes from `chatSource()` in one place.
- One log endpoint for every channel: `GET /api/log?channel=`.
- The 3D office closes a gate on `decision`, and closes all on `state=halted`/`declined`/`reset`.

## Messages typed in the web chat: send, follow-up, Stop

(2026-11-24; `src/server/routes/chat.ts`, `src/chat/follow_up_queue.ts`, `core/wire.ts` `QueueView`/`QueuedMessage`/`StopBody`; test `tests/chat_ui.test.ts`, `tests/follow_up_queue.test.ts`.)

| Route | What it does |
|---|---|
| `POST /api/lobby` | one typed message: a `/` command goes to the harness, anything else to the lobby. Needs text or an image (both empty gets 400 `a message needs text or an image`); a `/` command with an image gets 400. `kind: "steer"` (the default) goes into the running turn or becomes a new turn and lets the chat's queue run again; `kind: "follow_up"` goes into the server's queue (returns `{ok: true}`: it runs as soon as the chat is free) |
| `POST /api/copy {chat, to}` | what the copy a chat works in holds goes where `to` says: `folder`, `pr`, `mix`, or `discard` throws it away; `{note}`, or 409 with what is in the way. A slip that is up is answered with it |
| `POST /api/lobby/stop {chat}` | stops the chat, returns `{stopped, back, followUps}`: `back` is the steer not yet read (read before the abort, which would lose it), `followUps` is the whole follow-up queue (taken first, so the `stopped` message sees an empty queue); both carry images (`{id, text, images}`) |
| `POST /api/agents/stop\|steer\|revive {channel, id, text}` | one agent beside the chat's Stop (see "One agent at a time" in [agents.md](agents.md)): `channel` is a chat (`id` a subagent's task id; steer and revive take `text`) or a feature (`id` a plan task's id or a role; stop only); `{ok, note}` or `409 {error}`; `403` for a non-admin |
| `GET /api/queues` | `Record<chat, QueueView>`: the queue of every chat that has a card (`cards`: id, text, image count; `paused`: `stopped` · `failed` · `restart` · null) |
| `POST /api/queue/next {chat}` | Send next: the queue runs again; if the chat is free the first card goes at once, otherwise after the running turn |
| `POST /api/queue/take {chat, id}` | takes one whole card out of the queue (Edit, Delete, Alt+Up, Steer now): `{item}` or `{item: null}` when the card was already sent or taken |

- The queue belongs to the server, part of the project (`<project>/queue.json`, saved after each change), so every tab sees the same cards (the SSE message `queue`, live, not logged; `GET /api/queues` at load).
- Each time a chat's turn ends `done`, exactly one card is sent, even when no tab is open. The card's `human` line is written when the server sends it, not when it was queued.
- When a turn ends `stopped` or `failed` the queue stops; after the server restarts, the cards still in `queue.json` wait for Send next (`restart`: the turn that was running before is gone).
- A message with only images does not go through the router (see "Router" in [agents.md](agents.md)); the chat's title is the first line that has text, else the name of the first PDF, else `N image(s)`. A feature's agents get no attached file, and the chat says so when one starts.

## A task's own copy of the code (2026-12-28)

A new task of one agent, unless it is an analysis (see "An analysis task" in [agents.md](agents.md)), works in a git worktree of its own (`chat/copies.ts` `Copies`), so tasks run side by side and the human's folder changes only when they say so. The page sends `place: "copy"` with the first message; the other windows (VS Code, the terminal, the chat apps) send none and work in the folder.

- **Where.** `<project>/worktrees/task-<id>`, on the branch `luxebots/task-<tag>-<title>`, from the last commit of the branch the folder is on. What is not committed is not in it, and the chat says so. It is made at the chat's first developer turn (`Copies.enter`), with the repo's `[git] setup`. A copy that cannot be made ends the turn with the reason: it never falls back to the folder.
- **The path never changes**, also after Discard, since a Claude session is bound to its folder. A fork shares the copy of its chat for the same reason. `projectDir` gives a worktree its repo's state folder, so the agents' memory is one.
- **Everything of a chat follows its folder**: `Changes` asks `where(chat)` for the undo, the checks and the shell's snapshots, `Context` for `/compact`, the lobby for `/btw`. The developer is told whose folder the other one is (`inCopy`), and the file fence refuses a write there. A shell command could still write there: the fence does not read commands.
- **Its change always waits**, whatever `autoApproveChange` says: approving is saying where it goes (`takeCopy` of `server/slips.ts`). A plain Approve (`/approve`) brings it into the folder.
- **Into the folder** (`bringBack`): the copy's work is committed on its branch, then merged with the folder as it is now, uncommitted edits included, on trees alone (`git merge-tree`, git 2.38), and the difference goes in with `git apply`: all of it or none. The index and HEAD of the folder are not touched; the human commits. `from` (the last commit both had) moves on, so the next time only what is new is brought.
- **Both changed the same lines**: nothing is written, the slip stays and names the files (`clash`). "Let the agent combine them" (`mix`, `takeIn`) takes the folder's state into the copy with git's conflict markers and has the developer resolve them; nothing leaves the copy while a marker is left.
- **As a request to merge** (`request`): the branch is pushed to the connected host and one request opened, which quotes the chat's first message whole; the next time it is pushed to. Each commit is named after the first thing asked since the last one: the first human line of the chat after the last line the previous commit had seen (`askedId` of the copy's record, a line's id in the log; an older record has only the commit's second, `at`, and is read by time once). ponytail: its CI and its merge are not watched as a feature's are; the request's own page tells. Whether the folder's repo has a connected host is remembered with the copy: it is looked at again while the copy is made or has none, and cleared by a request that finds none, so a disconnected host shows until then.
- **Discard** removes the worktree, the branch and the open change (a branch git would not delete is said); the chat's next message starts a new copy, on a branch with a fresh tag because the old one may still be on the host. Nothing else removes one. ponytail: copies stay until then, each as large as the checkout and what its setup installs.

## The watchdog

(2026-12-05, `src/chat/watchdog.ts` `Watchdog`/`Watch`, `agents.WatchdogAgent`, `Steering.note`, `DeveloperHumans.watchdog`; tests `tests/watchdog.test.ts`.)

A cheap reviewer that reads a chat developer's running turn and can steer it before the human's gate, like omp's watchdog advisors. Off by default; `/settings watchdog on [model]|off` (default model `haiku`).

- **When it looks.** `DeveloperTurn.work` gives each developer turn a `Watch` (none while it is off, none for a guest's turn) and feeds it the turn's top-level trace lines. After a file write (a `diff` line), or after 6 tool results, and only when the developer made a tool call since the last look, one review starts in the background (`Background.spawn`). Never two at once; at most 6 per turn; none once the turn's reviews cost $0.10 (checked before each look); none after a steer until the developer's next tool call (and what happened before the steer does not count for the next look).
- **What it reads.** The kept trace is bounded, and nothing is kept once the looks or the money are spent (`TurnReader` of `chat/turn_reader.ts`, shared with the answer check). The human's request of the turn, its own earlier notes in this turn, and the transcript since its last look (assistant text, tool calls with their summary, results, diffs, each clipped with `clipText`, the whole at most 300 lines or 24 KB, newest kept). A tool-less `WatchdogAgent` request in its own session per chat, answering `{severity, note}`.
- **What it does.** `none`: nothing. `nit`: a `watchdog (nit): <note>` line in the chat, for the human only. `concern`: that line too, and the note is steered into the developer through `Steering.note`, labelled `[watchdog, concern] <note>` (the developer's persona says such a message is not the human's). `blocker`: the same, and the line is a dated `notify` with `watchdog: "blocker"`, which the web bell lists under Needs you and raises as a desktop alert (see "The bell" in [web-ui.md](web-ui.md)); the run is not stopped.
- **A watchdog steer is not the human's.** `Steering.note` queues it for the model's stream but never keeps it as `pending`: a Stop does not hand it back to the composer, no `delivered` is said for it, and one still in the queue when the run ends is dropped, never carried into a next turn.
- **Cost.** A review's cost is added to the turn's `result` line (its `costUsd` and its cost line, once) and to the change's cost.
- **Failures.** A review that fails is dropped and written to the server's log; it never fails the turn. A review still running when the turn ends is aborted, and an answer that arrives anyway is dropped. It has no tools and loads no repo settings, so it also runs on a repo that is not trusted.
- **Not covered.** Subagents are not watched, and neither are the coders of a feature (the gated flow): the gates are their review. A turn the harness asks itself (`/learn`, `/retro apply`) is watched like a chat turn.

## Shared slip (ask)

(2026-11-23; `core/wire.ts` `SlipKind`/`SlipMessage`, `ChatHumans.slip/slipClosed`, `server/slips.ts` (`lobbySlips`, `kindOf`, `asking`, `answer`), `server/routes/slips.ts`, `Lobby.answerSlip`, `server/commands/features.ts`; test `tests/slips.test.ts`.)

A slip is `(channel, key)`: the channel (`channel`) is a feature id or a chat id, `key` is what the answer aims at, unique in the channel and always starting with its kind. A slip is not tied to a feature.

| `kind` | Who creates it | `key` | Who answers | Log |
|---|---|---|---|---|
| `gate` | the state machine (`ask_human` → `Humans.ask`) | `gate:<gate>:<taskId or empty>` (`flow.gateKey`, read back by `gateOfKey`) | `Orchestrator.decide`, only when the flow is on | yes |
| `change` | a developer turn that leaves an unapproved change (`Changes`, see [harness-loop.md](harness-loop.md)) | `change:<id>` | `Changes.answer` through `Lobby.answerSlip` | yes |
| `tool` | the developer's `canUseTool`, through `Approvals` (see "Approving a tool before it runs" in [agents.md](agents.md)); since 2026-12-03 also the checks at the end of a turn (named `checks`), a `WebFetch` to an address nobody supplied, and the `remember`/`forget`/`save_skill` of a chat that has read the web | `tool:<id>` | `Approvals.answer` through `Lobby.answerSlip` | no: lives in RAM until answered, Stop or a restart |

- **Wire:** an `ask` message (`SlipMessage`) has `kind`, `key`; a chat's slip has `gate: null` and `taskId: null`; a `decision` message has `key` and `kind` (and `withdrawn: true` when the slip vanishes with no one answering, `approved` is false). Old logs can still be read: the field names of a stored row are converted once at start (`core/field_names_migration.ts`), a missing `kind` reads as `gate`, an old-style key `<gate>:<task>` is rebuilt as `gate:<gate>:<task>` (`UiLog.row`). Because the key starts with the kind, a chat's `change:<id>` cannot be mistaken for a feature's change gate (`gate:change:<task>`).
- **`ChatHumans`:** `ask` stays for gates; a chat adds `slip(chat, kind, key, text, data)` and `slipClosed(chat, kind, key, outcome)`. `Channels` pushes `ask` (a `tool` slip is a live message, not logged) and `decision`; it serializes each message once for the log and every subscriber.
- **The one answer funnel:** `answer(project, channel, key, {approved, reason?, output?, scope?, to?, chat?, kit?})` in `server/slips.ts` (an absent field is absent, not `null`; what differs by slip kind, such as the answers it takes and whether it is kept in the log, is the `SLIP` table of `server/lines.ts`, which every surface reads). A `key` that reads as `gate:<gate>:<task>` (`gateOfKey`) goes into `orch.decide`; an Approve of a change in a task's copy goes into `takeCopy`; any other goes into `Lobby.answerSlip` (`kindOf` asks the project's `Changes` and `Approvals` which it is) (the spec/plan `output` is also checked, 400 if wrong). It returns `{note}` or `{error, status}` (`AnswerResult`): 409 when nothing waits any more or the flow is off (`FLOWS_OFF`), 400 when the answer is wrong. When two places answer the same slip, the first human wins and the second gets "nothing waits". `chatOf(project, channel)` and `chatSlips(project, chat)` in the same file say which chat a slip belongs to (one place for every listener); `outcomeText` is the sentence a chat gets back for its own answer.
- **Routes:** `GET /api/slips` → `{slips: SlipMessage[]}`: the lobby's slips, and the waiting feature gates when the flow is on (the latest slip read back from the log: `UiLog.lastSlip`). `POST /api/slips/answer` `{channel, key, approved, reason?, output?, scope?}` → `{note}` or 409/400. There is no separate `decide` route for a gate any more.
- **`/approve [<id>]` and `/reject [<id>] <reason>`** go through the funnel. With no id: the chat's tool slip, then the chat's change slip, then the only waiting gate of a feature that belongs to the chat. Only `/reject` reads its first word that is not a feature id or a slip key in the chat as the reason, when the chat has something to answer (`/reject make it smaller`). `/approve <word>` always reads the word as an id: a mistyped id gets "not waiting at a gate" (so the only gate is not approved by mistake); when the chat has a slip it gets "nothing named <word>; `/approve` alone answers change:N", whether the flow switch is on or off. A feature id works as before.
- A change slip is withdrawn (`slipClosed`) when a new turn of the chat starts and rebuilt when that turn ends; an answer that arrives in between gets "no longer waiting". `Channels.slip` always pushes to the listeners (they replace the slip by `key`) but logs only when the text or `data` differs from the latest ask with the same `key`: the log does not keep many copies of one slip.

## Who types: owner, member, guest

(2026-12-03; `SayOptions.seat` of `chat/lobby.ts`, `modeFor` (`chat/seats.ts`), `AgentOptions.seat`; test `tests/lobby_seats.test.ts`.)

A message typed in the web UI, the terminal chat and VS Code is the owner's (`seat` absent). A chat app sets `seat` for someone who is not the owner: `member` (a person who was Allowed) and `guest` (a stranger in the support channel of a Discord server); see [chat-apps.md](chat-apps.md). The lobby trusts only `seat`, and never reads a person's name in the text.

| | owner | member | guest |
|---|---|---|---|
| approval mode | `/settings approval` (at least `exec` while the repo is not trusted) | at least `exec`: commands, subagents and checks wait for the owner | read-only (kit `GUEST`), nothing to approve |
| reading files | the whole machine except luxebots' home | inside the repo | inside the repo, except secret files and `.git/` |
| `CLAUDE.md`, `.claude/`, the repo's skills | yes, when the repo is trusted | as the owner | no (`trusted: false`) |
| auto memory notes | read and write (no writing after the chat has read the web) | no | no |
| `remember`, `forget`, `save_skill` | yes | no (only `recall`) | no |
| web | `WebSearch`, `WebFetch` | as the owner, `WebFetch` asks the owner from the first page | `WebSearch` |
| model, budget | per `/settings` | per `/settings` | haiku, effort `low`, 20 calls, $0.50 |
| the change left behind | passes by itself if the repo allows (`selfPass`) | always becomes a slip for the owner | cannot write |

- Each seat has its own conversation in the same chat: the session key is `<session>.<seat>` (`developer.member`, `developer.guest`). The owner's turn never resumes a conversation written by someone else, so text a guest left is not read again with the owner's rights.
- A member's and a guest's words are logged with `seat` (`ChannelMessage` `human`), and `UiLog.said` skips them: a `said` fact can quote only the owner, and an address someone else typed cannot open `WebFetch` without asking.
- The slips of a member's turn (command, checks, change) show in that chat in the web UI, where only the owner answers; in a chat app the slip's buttons accept only the owner.

## Memory on gate slips

Agents in a flow write facts and ask to retire old facts, but all of that waits for the task's gate (see [agents.md](agents.md)). When it asks a human, `execute` appends to the slip text the section `Memory (kept if you approve):` (`HarnessMemory.pendingText`): a line `+ #41 project: <text> (about <names>; <source>)` for each waiting fact, a line `- #18 "<text>": <why>` for each retire request (`why` already holds `replaced by #n`). A fact and a request that belong to no task go with the feature's next gate, of either kind.

When the gate is answered, `MemoryFeed` (`orchestrator/feed.ts`) calls `HarnessMemory.settle` for each new decision (by the gate's feature and task):

- **A human's Approve:** a waiting fact becomes `kept` and `confirmed`; a retire request is carried out (the old fact `retired`, the replacing fact `confirmed`).
- **Reject:** a waiting fact is deleted (both `about` and the search index); a retire request is cancelled.
- **Counting the briefs:** every fact that was briefed into the task (or the feature) gets `passed += 1` on an Approve and `rejected += 1` on a Reject, whichever of the cases applies; a gate that passes by itself counts too (`settle`). A chat's change does the same when answered (`Changes.answer` → `HarnessMemory.chatAnswered`): a Reject with a reason also becomes a `decided` fact `chat-decision:<change>` about the change's files, which the next run that edits them is briefed with.
- **A gate that passes by itself** (checks green, or a gate the flow does not keep for a human, `by = flow`; that is, `by` other than `human`): a waiting fact becomes `kept` but not `confirmed`; a retire request is not carried out but turns into waiting for a human (`feature = ""`), because no one has read it.
- **A request waiting for a human:** shows in `/memory` (the line `waiting:`). `/memory forget <id>` carries it out, `/memory keep <id>` cancels it (the fact stays alive).

## Lifecycle

(`server/commands/`):

- `/clear` (lobby: deletes the history + the lead session, no cost),
- `/new` (a new lead session, keeps the history),
- `/compact` (sends `/compact` into the lead session — Claude Code compacts the context, the id stays),
- `/retry [<fid> [<what>]]` (starts again what failed in a halted feature, or its push; without an id the chat's only stopped one), `/fix <fid> [<what>]` (a fix round on a feature whose MR/PR is open: what you say, its failed CI, its conflicts), `/urgent <fid> [off]` (its agents go first in the line for a place), `/cancel <fid> [<why>]` (ends a feature; see "Retrying and cancelling" in [orchestrator.md](orchestrator.md)),
- `/delete <fid>` (deletes the feature's events + log + session, re-runs in place from the original request, cost from 0),
- `/flow [<name> <request>]` (lists the repo's flows, or opens a feature by a flow; see [harness-loop.md](harness-loop.md)),
- `/stats` (the project's scorecard).

The server pushes `{"type":"reset","channel"}` so the UI drops its transcript cache.
`/reset <role>` and chat-with-role are gone.

### Commands by area

`Commands` (`server/commands/index.ts`) is built once per project (`buildProject` → `project.commands`), from `Part` objects (name → handler), each taking only its own collaborators:

| Array | Commands | Takes |
|---|---|---|
| `authCommands` | `/login` `/status` `/logout` | `auth` |
| `updateCommands` | `/update` | `auth.cli`, how many agents work |
| `setupCommands` | `/settings` `/agents` `/trust` | `settings`, `roster`, `flowsOn`, `trust` (see "Trusting a repo" in [harness-loop.md](harness-loop.md)) |
| `contextCommands` | `/clear` `/new` `/compact` `/steer` | `context`, `reset`, `steer` (type `SteerChat` of `server/commands/session.ts`; `commandsOf` of `server/project.ts` builds it from `steer()`); `/new`, `/clear`, `/compact` also reach the session of a custom department and of the mail desk (inbox) used in that chat (kept as `department:<name>` in the chat, no longer a separate channel under the tech-lead role) |
| `forkCommands` | `/fork` `/btw` | `log`, `fork` (type `ForkChat`; `commandsOf` builds it from `fork()` of `server/project.ts`), `aside` (type `Aside`: `Lobby.aside`, awaited through the call's `signal` as `/steer` is) |
| `featureCommands` | `/approve` `/reject` `/flow` `/retry` `/fix` `/urgent` `/cancel` `/delete` | `orch`, `lobby` (the slip funnel), `context`, `reset` |
| `inboxCommands` | `/inbox` | `inbox` (null: the app has no such part), the app names |
| `gitCommands` | `/git` | `git` (`GitConfig`; null: the app has no such part, that is the company server and the terminal chat's light app), `orch` (`features`, `pollPRs`), `repo` (null: company server; to read the repo's remote and `[git] remote`) |
| `routineCommands` | `/routine` | `routines` (null: the app has no such part) |
| `retroCommands` | `/retro` `/stats` `/learn` | `orch`, `retro`, `changes`, `memory`, `develop` |
| `autoresearchCommands` | `/autoresearch` | `research` (`AutoResearch`; null on the company server, whose repo is not on its disk: the command answers "not available"); `/autoresearch` is also in `ADMIN_COMMANDS`, since it runs a command of the repo |
| `memoryCommands` | `/search` `/memory` | `log`, `memory`, `repo` (null: company server), the app names |
| `subagentCommands` | `/subagent` | `Subagents` (`server/subagents.ts`: `list`, `stop`, `steer`, `revive`, `stopTask`) and `watch` for the turn a revive may start |
| `exportCommands` | `/export` | nothing: it answers the link of `GET /api/export` in the web (`Call.origin`), and "type it in the web UI" from an editor or a chat app; the terminal chat saves the file itself (see "Export and redaction" in [core.md](core.md)) |
| `appCommands` | `/<app name>` | the `apps` map |

- A part that gets null makes all its commands answer "… is not available in this app" (`unavailableCommands`: the app was built without that part, the terminal chat's own app included).
- A handler answers `true` when the command ran to its end and `false` when it refused (`reply` and `refuse` of `commands/part.ts`), and `Commands.run` answers the same, so a caller tells a refusal from a reply without reading its words: a usage line, a part that is not available, `/compact` with nothing open, a drop of what is not there, a failed `/subagent` action. The Settings routes pass it on as `ok`.
- Each call carries `Call = { chat, kit, admin, via, say?, signal? }`: `via` is `"web"`, `"editor"` or `"app"` (where the command was typed); `say` answers somewhere other than the chat (the Settings tabs collect the answer); `signal` makes a command that asks the developer for a turn (`/learn`, `/retro apply`, and `/steer` when no turn takes the message) wait for that turn and stop it when cancelled (`develop(chat, text, kit, signal?)` and `steering(…)` of `buildProject`, both using `watch`). `steer(project, chat, text)` of `server/project.ts` returns `{told: true}` (the message went into the running turn) or `{told: false, turn}` (the handle of the turn it opened), and when it opens a turn it runs the paused follow-up queue again, so `/steer` does exactly what a message typed on the web does. A chat app does not go through `Commands` for `/steer <text>` and for plain messages: `ChatBridge.slash`/`speak` call `steer()` (a message with an image also goes into the running turn like text), so `out.turn` is set and Stop sees that turn.
- `Call.origin` (2026-12-05): the address the web UI was reached at (`http://127.0.0.1:8765`, from the request's scheme and `Host`; absent for the editor and the chat apps), for a command whose answer is a link: `/export` ("Export and redaction" in [core.md](core.md)).
- `Commands.run` keeps the shared policy in one place: `/logout` and an app's command are refused when `via` is `"app"` and the message is typed in an app's chat (`appBarred(command, app names)` of `server/commands/table.ts`; a secret is a different rule, `secretRefusal(said, via)`, which each way in asks for itself), `ADMIN_COMMANDS` for admins, an unknown command prints `HELP`, and the error-catching block ("`<command> failed: …`"). A command is in only one part (a duplicate makes `Commands` throw at build time).
- **Where `/git` is typed** (2026-12-03): personal install only; `commandsOf` passes `null` for `git` and `repo` when the project belongs to a company server, so `/git` there and in a light app answers `/git is not available in this app` (and `GET`/`POST /api/git` answer 404). A token is a secret that does not go through a chat app or VS Code: `secretRefusal(said, via)` refuses every message whose `via` is not `"web"` when the message contains a GitLab or GitHub token prefix (`glpat-`, `gldt-`, `glrt-`, `gloas-`, `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`) or is `/git gitlab …` or `/git github …`, with the sentence `git tokens go in the web UI (Settings › Connections)`. The remaining subcommands (`/git`, `on`, `off`, `interval`, `poll`, `disconnect`) carry no secret so they can be typed anywhere. The web UI and the terminal chat (both going through `POST /api/lobby`) are `via: "web"`; the Git Hosting card goes through `POST /api/git`, also `via: "web"`. `/git poll` works with features so they have an effect only when the feature flow is on (`FLOWS_OFF` if off; `/git poll` quietly reports `git poll: 0 update(s)`).
- `server/commands/table.ts` is the one table behind `/help` and the palette: `COMMANDS`, `HELP`, `APP_ARGS`, `appRows`, `ADMIN_COMMANDS`, `secretRefusal`, `appBarred`. The admin commands change what everyone on a company server uses, show the account or the server's folders, run a command the repo declares (`/autoresearch`) or act on a running agent (`/subagent`). The test `tests/commands.test.ts` holds both directions: the union of the keys of every part covers every name of `COMMANDS` and no name is outside the table; it also checks the replies of `/settings` (an unknown role, a wrong effort, openai read-only), `/new`, `/compact`, `/delete`, `/agents copy` and `/memory` depending on whether there is a graph and a repo.

## Fork a chat, and the side question

(2026-12-05; `src/chat/rewinds.ts` `Rewinds`, `src/chat/context.ts` `Context.fork`, `src/chat/lobby.ts` `Lobby.aside`, `src/chat/side_questions.ts` `SideQuestions`, `src/agents/lobby_agents.ts` `AsideAgent`, `src/brains/claude.ts`, `src/core/uilog.ts` `UiLog.fork`, `src/server/project.ts` `fork`, `src/server/commands/fork.ts`, `src/server/routes/chat.ts`; tests `tests/fork.test.ts`, `tests/claude.test.ts`, `tests/tui.test.ts`.)

**Fork.** The human picks one of their earlier messages in a web or terminal chat; the fork is a new chat of the same source (`web:<hex>`, `tui:<hex>`) whose log is a copy of the original's lines before that message (without its slips: a card waits in the chat it was put to) under a first line `{type: "fork", from, title}`, and whose developer continues a copy of the original session as it stood just before the message. The original chat, its log and its session id are not touched. A context window is one provider session per (channel, who); forking touches no feature state and no cost, and copies the log and the session, nothing of the work tree.

- *Where it comes from.* Claude Code can resume a session as a copy (`resume`, `forkSession: true`) up to a message (`resumeSessionAt`). `BrainRequest.session.fork = {at}` asks it; `BrainResult.tail` is the session's last message after a finished run (the uuid of the last main-conversation `assistant` message, a subagent's and an error message left out). The exported `forkSession()` of the SDK is not used: it reads the session files of the host's config dir, and luxebots keeps its sessions in the isolated one that only the `claude` process gets (`CLAUDE_CONFIG_DIR`). So the copy is made lazily, by the fork's first run, inside the same `ClaudeBrain` and its env; a fork nobody writes in costs nothing. A copy is a session of its own to Claude Code: its cost counts from nothing (`[INFERENCE]`, from how Claude Code keeps the cost of a session id; not measured).
- *The map.* A message's point is recorded when its turn begins (`DeveloperTurn.work`, `Rewinds.mark`), under the sender's id of the message (`SayOptions.id`, the log's `client`): the session `own` the developer is in and the `tail` the last finished run left (`Rewinds.settle`, through `AgentOptions.onSession`); a chat with no session yet records "fresh"; a chat that has not started its copy yet records the copy. A run that was stopped or failed leaves no tail, so the next message has no point (it cannot be forked) until a run finishes. In a recorded point, a null `session` means there was none yet; a null `at` with a session means the engine keeps nothing to copy at. Only the owner's own turns are recorded: a guest's or member's message has no point. A message the log marks `fork: true` (`Channels.human`, set by `steer` and by the queue when the message begins a turn, never for a steer read inside a running turn) is the only one a UI offers the button for; a line of an older build has no flag, no `client` and no point.
- *The fork's developer.* The copy is `SessionFork {session, at}` in `rewind_copy`; `DeveloperAgent` takes it as `copy` and uses it while the chat has no session of its own, so the first run asks `sessionId = <original>`, `fork = {at}` and stores the copy's new session id; `/new` and `/clear` drop it (`Context.new`, `Context.clear`). The points of the copied messages are copied too (`Rewinds.inherit`), so a fork of a fork, or of a copied message, continues the same original point. The fork's title is `fork: <the original's title>` (marked once), and `chats()` sorts by the latest `at`, since a copied line is older than its first.
- *Limits.* The files are not rewound: when the chat forked from has a change open (`Changes.files`), `fork()` of `server/project.ts` says once, as the fork's first line, that the change stays where it is and does not take it over. A fork of a developer on another provider (`openai:`, `google:` sessions: `tail` is null) is refused, as is a chat app's chat, VS Code's or a feature's (`ForkRefused`: only a web or terminal chat can be forked); a fork before any session (the first message) is a fresh chat on any provider. ponytail: a stopped run leaves the next message unforkable; the SDK message streamed before the abort could be kept as the tail.
- *Surfaces.* Web: on hover over a message with `fork: true`, **Fork from here** (the new chat opens with the message in its composer) and **Edit & resend** (an inline field; the new chat gets the edited words at once), `HumanLine.tsx`; `POST /api/chats/fork {channel, message}` (`message` is the log row `id`) answers `{channel, text}` (`ForkBody`) or 409 with the reason, 400 for a bad row; `/fork [n]` (n-th message back, default 1) in `server/commands/fork.ts`, and the terminal's own `/fork [n]` that also opens the new chat and puts the message in its line.

**`/btw <question>`.** A side question about the chat, in any lobby chat and while its developer works: `Lobby.aside` does not take the chat's lock and is no turn of the chat (`Turns` and `onTurn` never hear of it), it runs on the `Background` and answers with `Channels.aside` (a `notify` message marked `aside: true`: the web draws it set apart, every other surface prints it as a note, `btw: <question>`, the answer and its cost). The run is `AsideAgent` (the persona `personas/aside`): stateless, the tools `Read`, `Glob` and `Grep` only, no functions (no memory, no skills), no subagents, no shell, no writes, `maxCalls` 10 and `maxBudgetUsd` 0.25, on the developer's model from `/settings`. It continues a copy of the developer's current session (`resume` = its session id, `fork = {at: null}`: the whole of it); the copy's session id is thrown away (the agent is stateless, so `SessionStore` never hears of it), and nothing of the question reaches the UI log's human lines (`said`), so the developer's session, its next turn and anything replayed to a model never see it. A chat with no session of the developer's yet (or another provider's: `isClaudeSession`) gets a plain read-only run with the chat's recent lines (`UiLog.recent`) in its instruction; a chat that has not started its fork's copy asks that copy. A task's copy may not exist yet, so the question then runs in the repo. No question: the usage line, no run. A guest (or member) of a chat app's chat may ask one: `ChatBridge.receive` hands `/btw` to the lobby with its seat before the rule that refuses commands to a server thread; the guest's runs on the cheapest model, with the guest's deny rules and its reads confined to the repo, in the guest's own session name. ponytail: Stop does not reach a running side question, and it reads a session the developer may be writing at that moment.
