# chat-turn

## Done

| file | change |
|---|---|
| `src/chat/lobby.ts` | routing, gate answers, side questions and department/desk answers moved to their own modules; `turn` split into `inboxTurn`, `routeMessage`, `dispatch`, `startFeature`. F1, F4, F23, F29, F30, F31, F32 (the router's default is `CHEAP_RUN`); F24 inside the slice (`runOfRole`) |
| `src/chat/developer.ts` | `DeveloperTurn` keeps the agent's wiring; memory, data originals, repo checks and the end of a turn are collaborators; `run(DeveloperRun, signal)`. F2, F3, F4 (a carried turn calls `run` with the same task, so no router, department or new feature), F17, F18, F22; `said`/`again` dependency bag cleaned up (`again` gone) |
| `src/chat/turns.ts` | `failWith`; a chat's lock is dropped when its last turn settles (F35) |
| `src/chat/steering.ts` | `leave`/`settle` take `{ stopped }` (F47) |
| `src/chat/fleet.ts` | the log is read only on `list`/`find`, not before a turn's first token (F26); the trace line's input is narrowed by a guard (F43) |
| `src/chat/follow_up_queue.ts` | `writeJson` (F15), stored entries are checked, no `as QueueItem` (F44) |
| `src/chat/approvals.ts` | `writeJson` (F14); `ToolSlipSink`, `isToolKey`, `SlotLender`, `WebWatchRules`; `ask` split |
| `src/chat/change_slip.ts` | split into line builders; `SlipContext` |
| `src/chat/seats.ts`, `src/chat/humans.ts` | comments removed |
| tests of the slice | no comments, no short names, declared types; one new test: the router is asked only when its answer can matter, and carried words are not routed again |

Speed: F1 (no router call when it cannot change the outcome), F2 (git fingerprint not awaited before the model; shell commands wait for it, a file write made while it is pending counts as a change), F3 (data copies not awaited before the model; shell commands, the checks and an editor's tools wait for them), F26, F35.

## For the architecture docs

- `chat/message_routing.ts`: the router's answer matters only when model or effort is left to it, when a custom department or a mailbox exists, or when the flow is on and the mode does not already say who answers (in `one` mode only with a gate waiting). `team` and `analysis` override its department and flow. Images only: nothing to route. A routing failure sends the message to the developer at the default model.
- `chat/gate_answers.ts`: the router only proposes a gate's answer: it counts when the chat has one gate waiting or the message names the feature. `linesOf` returns maps because a feature id can be all digits; both are empty while the flow is off.
- `chat/side_questions.ts`: `/btw` needs neither the chat's lock nor an idle chat; it asks a throw-away copy of the developer's session (or reads the recent lines without one). Known limits: Stop does not reach it, and it reads a session the developer may be writing. A copy's folder may not exist yet, so it falls back to the repo.
- `chat/department_answers.ts`: the agent is built inside the guarded call, so a broken persona is said in the chat. The desk's tools only read mail.
- `chat/lobby.ts`: a chat's open change holds its files until a human decides; its slip says what another tree of the repo changes too. An approved change to the checks file pins trust again.
- `chat/developer.ts`: a change in a copy always waits for a human. A fork continues from where the developer stood before the owner's message; only the owner's conversation is forked. A seat with tools of its own gets those and no more. What was typed after the run's last read is a turn of its own inside the same one, and stays `pending` until its model has read it.
- `chat/turn_aftermath.ts`: the order matters: data files are looked at first, then the canvas collects (before the change may pass), then the change ends, notes are journaled, the conductor wakes (the change may have freed its files), overlaps are said (only when they change).
- `chat/developer_memory.ts`: only the owner writes memory; a member recalls; a guest gets none. A chat that read the web may not search other chats.
- `chat/turns.ts`: a turn dropped while waiting never begins; `stopped` is said once per Stop, by the turn that had begun, else the first dropped one; a Stop during an uninterruptible step still ends the turn stopped.
- `chat/steering.ts`: notes owed while nobody listens are in memory only. A withdraw wins only while the developer is busy elsewhere. The harness's own notes are never given back or carried.
- `chat/approvals.ts`: slips and grants are in memory; which chats read the web is kept on disk. A developer has one agent slot whatever number of its calls wait. Seen addresses are capped, oldest first.
- `chat/fleet.ts`: a background shell has a task id too and is no subagent; a chat's history is read once per process.
- `chat/follow_up_queue.ts`: cards found in the file at start were not sent: paused `restart`.
- `chat/seats.ts`: `member` and `guest` as described in the removed header (a member's execution and changes wait for the owner; a guest is read-only, confined, cheap, few calls), each with a conversation of its own.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| src/chat/steering.ts | `word` | `noteOrOwe` | method | says what it does |
| src/chat/steering.ts | `owed` | `takeOwedNotes` | method | a query with a side effect |
| src/chat/turns.ts, lobby.ts | `Ended` / `onTurn(chat, running, ended)` | `TurnEnding` / an event object | type, hook | bare boolean at a call |
| src/chat/fleet.ts | `Spawned`, `Standing` | `Subagent` view names | types | say what they are |

## Needed elsewhere

| file | what | why |
|---|---|---|
| src/chat/originals.ts | in `begin()`, add the turn to `this.turns` before `await this.list()` | with F3 the model may write a new data file with a file tool while the copy runs; it must count as made, not as an original |
| tests/layers.test.ts | register the new modules (below); `chat/developer`, `chat/humans`, `chat/lobby` move one layer out | layer check |
| CLAUDE.md | map lines for the new modules; `Lobby`/`DeveloperTurn` text; `ui/project.ts` no longer the only description of routing | new modules |
| src/server/project.ts | build `Turns`, `DeveloperTurn` and the conductor wiring at the root (F16) | composition |
| src/orchestrator/service.ts | a chat without features should get none from `chatFeatures` (F25) | cost per message |
| src/core/settings.ts, src/agents/roster.ts | cache by modification time (F9, F10) | settings and roster are still read several times per turn |

## New modules

| path | layer | what it holds |
|---|---|---|
| src/chat/data_guard.ts | with `chat/copies` | an analysis's data originals for one turn |
| src/chat/message_routing.ts | with `orchestrator` (imports `mail/inbox`, `agents/lobby_agents`) | picks, modes, destination, `MessageRouter` |
| src/chat/developer_memory.ts | with `orchestrator` (imports `chat/chat_search`) | the developer's memory tools, brief and notes journal |
| src/chat/gate_answers.ts | new layer after `orchestrator` | gate lines and answers in words |
| src/chat/side_questions.ts | same new layer | `/btw` |
| src/chat/department_answers.ts | same new layer | custom departments and the desk |
| src/chat/developer_checks.ts | same new layer | the repo's checks at a turn's end |
| src/chat/turn_aftermath.ts | same new layer | what happens when a developer's turn ends |

## Not done

- No benchmark numbers: the only run (before the refactor) died with `fetch failed: ECONNRESET`, and Main then ruled benchmark runs out of this slice; the integrator runs it at the join.
- Tests of other slices that use these modules were not run after the refactor (Main: own slice only); `lobby_developer`, `lobby_seats`, `changes`, `watchdog`, `subagents`, `analysis`, `fork` are the ones to watch.
- F18: no new test that the canvas collects before the change may pass.
- F27: `typed()` still reads the chat's log for a web fetch to an address not already seen.
- F28: `Destination` keeps its shape; F47 `begin(chat, held)` is `changes.ts`'s; F48: the notes folder is resolved per write (it may not exist at construction).

## Checks

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write <slice files + new modules>`: no fixes; `npx biome lint` on them: clean.
- `node tests/support/standards.ts @../../audit-report/slices/chat-turn.txt` and on the new modules: 0 comments, 0 short names.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts tests/<file>.test.ts`, one by one: approvals 6/6, follow_up_queue 2/2, inbox_lobby 1/1, lobby 5/5, orchestrator_lobby 5/5, steering 3/3.
