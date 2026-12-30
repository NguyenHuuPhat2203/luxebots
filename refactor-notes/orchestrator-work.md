# orchestrator-work

## Done

- `orchestrator.ts`: one `OrchestratorDependencies` object instead of copied fields; collaborators made by `createRunner`/`createShipping`/`createBot`; `handle`, `resume`, `decide`, `startFeature`, `restart`, `execute` split into named steps. F23, F41, F46, F47, F48; `hasFeature` asks the log for one feature instead of listing all ids.
- `runner.ts`: `AgentRunnerDependencies` (was `RunnerDeps`) kept as one object with `withDefaults`; `AgentJob`, `AgentBuild`, `QaRun` objects; retry loop, output shaping and gate checks split. F18, F19, F20 (partly), F21 (`undoneText`), F51, F52.
- `ship.ts`: `ShippingDependencies` object; `PushJob`, `HostPoll`; a poll resolves each remote once (F26, first half); the repo's `[git]` table is read once per push (F27, partly).
- `bot.ts`: `RepoBotDependencies` object; `bot.json` written with `writeJson`, its content checked when read, a refused file said on stderr (F2, new test); `feature(id)` instead of listing every feature (F44); seen ids as a `Set` (F45).
- `conductor.ts`: each chat's held keys are cached and rebuilt only when its change differs (F3); `refusal` (question) and `claim` (command) split, `refuse` does both for the write hook (F4, new assertions); `git rev-parse` no longer spawned on every wake (F28); `blockage` split (F29); F31.
- `feed.ts`: the memory is written only when the title, request, plan or decisions changed (F25).
- `finish.ts`: `FinishDependencies` object.
- Tests: names, types, no comments; the quota test now starts the second runner after the first holds the slot (it could hang on a race).

## For the architecture docs

`orchestrator/conductor.ts`
- A job holds a file from its first write (a plan task: from its start, for the files it declares) until its change is approved or rejected: a Reject puts its files back, so two changes waiting for a human never share a file.
- A plan task starts only once none of its declared files is held by another job and none goes with (co-change) a file of a job writing right now; its feature is told why it waits. It takes its hold before any await, so nothing takes the files in between.
- A chat's developer knows its files only as it writes them: a write into a held file is refused with a reason the model reads. A chat's holds are its open change's files (`watch`); a task's are kept in memory until the orchestrator sees its change decided (`settle`).
- A red check run while another job was writing in the same tree is run again once that job stopped (`busy`, `quiet`; after ten minutes it runs anyway). A job in its checks is not writing.
- A feature in its own worktree never holds a chat's files or the other way round; a file both change is only said (`elsewhere`).
- Held files are compared by real path, forward slashes, lower case.

`orchestrator/orchestrator.ts`
- Event in, stored, stepped, actions executed; one lock per feature. An event is stepped on a copy (readers hold the cached feature across awaits) and before it is appended, so a refused event is never written and every log replays.
- A feature's copy keeps class prototypes (`Plan` has methods), which `structuredClone` would drop.
- `resume` runs what was asked while the flow was off first, even for a feature with a job in flight (the log cannot tell), and on a company server too; cut-off work is started again only on a personal install.
- A feature keeps the chat that started it on a company server. It is linked to its chat before its first event is handled, so that event's slips reach that chat.
- Approving a change that edits the checks file pins the file: a human has read it.

`orchestrator/runner.ts`
- Transient failures (`AgentError`, `BrainError`) are retried after each back-off; bad output is not; a feature over its cost limit is not. A run refused because the day's budget ran out as it started is no attempt: it waits like the others. A retry is told why the last attempt failed.
- In a feature's own worktree the agent is isolated and confined (the worktree's CLAUDE.md and `.claude/` are a branch's, not what its human read), gets no editor tools, and no shell, since a deny rule on a command is bypassed (`git -C . add`, `bash -c`). Writes outside it or into `.git` are refused.
- A change that edits the checks file gets no check run and keeps its gate: a check is a command.
- A reject's undo runs when the rework starts; a run restarted after a restart of the harness must not undo again (`cutOff`).

`orchestrator/ship.ts`
- Whether there is anything to ship is asked before the record is written, so a feature that changed nothing opens no request holding its record alone.
- A worktree made anew in a fix round starts from what was pushed. A worktree's checks file is a branch's: trust covers its folder.
- An open request's description keeps what a human wrote around the marked luxebots section; a description the host refuses is said, not retried.

`orchestrator/bot.ts`
- The bot posts as the owner: it knows its own words by the hidden marker. `since` is an ISO time; `seen` exists because a host's `since` filters by the last edit. A comment whose handling threw stays unseen and the cursor stays before it.
- A stranger's text reaches a prompt only through `cleanText`. The fix round is counted when the event is stepped, so it is read from the feature right after.

`orchestrator/feed.ts`
- The memory is rebuilt from the log once, only when its file is new, without settling old gates: what a human deleted from an older graph stays deleted.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| orchestrator/bot.ts | `RepoBot.on()` | `isOn()` | method | a two-letter name; the only one left in this slice (used by server/commands/git.ts, server/routes/settings.ts, orchestrator_git.test) |
| orchestrator/orchestrator.ts | `Orchestrator.decide(): Promise<string \| null>` | `Promise<{ gate, taskId, approved } \| null>` | return type | F22: wording belongs to server/ and chat/lobby.ts, which both read the sentence |
| orchestrator/orchestrator.ts | `restart` | `startAnew` | method | F34: it is `/delete` |
| orchestrator/orchestrator.ts | `remote` | `companyServer` | getter and option | says what the flag means |
| orchestrator/orchestrator.ts | constructor `repos: Partial<Record<Role, string>>` | `repo: string \| null` | parameter | F17 |
| orchestrator/conductor.ts | `refuse` | `claimWrite` | method | it claims; used by chat/developer.ts |
| orchestrator/ship.ts | `marked`, `redescribed`, `trouble`, `resolved` | `luxebotsSection`, `withLuxebotsSection`, `requestProblems`, `resolvedRemote` | functions, methods | say what they make |
| orchestrator/runner.ts | `inAppInstruction` | `qaAppInstruction` | function | says who reads it |

## Needed elsewhere

| file | what | why |
|---|---|---|
| repo/browser.ts | load `playwright-core` inside `Browser.open` | 440 ms of every start (F16 of hot paths); slice repo-work confirmed it does this, so runner.ts keeps its static import |
| repo/undo.ts | keep the parsed manifest, re-read on a changed stat | `Conductor` asks `Changes.held()` before every write; repo-work confirmed |
| orchestrator/slips.ts | move `undoneText` here from runner.ts | it is wording (F21) |
| server/project.ts | build the Orchestrator's collaborators and pass them in | F16 of the orchestrator audit |

## New modules

None.

## Not done

- `tests/support/standards.ts` still reports `bot.ts on`: the public method `on` is used by other slices (see Proposed).
- F6, F7: the id list and the cached feature are not trusted without asking the log: tests of this and other slices append to the store behind the Orchestrator and assert it is seen.
- F16: needs `server/project.ts`.
- F17, F22, F34: shared signatures (see Proposed).
- F26 second half: `poll` still looks at every feature to find the waiting ones; F27: `snapshot`, `worktree` and `resolved` still read `checks.toml` each on their own path.
- F30: keys are still lower-cased on every platform (severity L, a behaviour change).
- F32: the two `Event` types are in other slices.
- F42: the chat link must exist before the first event is handled, so it stays ahead of `handle`.
- F53: templates keep `.replace`.

## Checks

Run from the checkout root; `S` is `audit-report/slices/orchestrator-work.txt`.

| command | result |
|---|---|
| `npx tsc --noEmit -p .` | clean |
| `npx biome check --write $(cat $S)` | 10 files, no fixes |
| `npx biome lint $(cat $S)` | 10 files, nothing reported |
| `node tests/support/standards.ts @$S` | 0 comments, 1 short name (`bot.ts` `on`, see Not done) |
| `node --test --test-timeout=120000 --import ./tests/support/setup.ts tests/conductor.test.ts` | 4 pass, 0 fail |
| same, `tests/orchestrator.test.ts` | 7 pass, 0 fail |
| same, `tests/runner.test.ts` | 3 pass, 0 fail |

Tests of other slices that import these modules were not run to the end here (the machine was overloaded); the integrator runs them at the join.
