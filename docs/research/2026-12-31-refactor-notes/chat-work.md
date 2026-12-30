# chat-work

## Done

- `analyses.ts`: comments removed.
- `canvas.ts`: figure formats, hand edits and `show_figure` moved out; per-kind tables (`EDITORS`, `DRAWN`) replace the ladders (F38, F39); `nextId` kept in a field (F37); an unchanged file of a change is skipped by size and modification time (part of F13).
- `copies.ts`: `CopyRecord`, `CopiesDependencies`; `enter`, `request` and the job split into named steps; `enter` returns before any TOML parse or git process once the copy is ready and has a host (F8); `job` hands a narrowed `from` (F45).
- `context.ts`: `/compact` passes the abort signal to the brain run (F5); `fork` split from its refusals.
- `autoresearch.ts`: `parseSpec` split; text builders are pure functions; `start` split into refusals and claim; narrow `Pick` dependencies (F53).
- `rewinds.ts`: statements prepared once (F49); rows read through functions, no `as unknown as`.
- `originals.ts`: only unreadable-file codes are ignored, everything else is rethrown (F41); a running total of copied bytes (F40).
- `changes.ts`: split into `ChangeStore` (SQL, prepared once, rows mapped and checked), `OpenChange` (the open change and its summary), `ShellWindows` (shell snapshots), and `Changes` (turns, slips, answers) (F19, F42); `end` settles only the shadow of its chat's folder (F51).
- `turn_checks.ts`: a `TurnChecks` class with one method per step.
- `chat_search.ts`: the tool handler split; no nested ternary (F55); `whenOf` takes `{ bound }` (part of F47).
- `watchdog.ts`: the kept trace is bounded and nothing is kept once the looks or money are spent (F6); typed `Seat` (F46).
- `answer_check.ts`: the kept trace is bounded (F7); `sentBack` not exported (F54); billing shared with the watchdog (`ReaderBill`, F34).
- Tests: names and declared types, comments removed; comments on assertions became assertion messages; scenario blocks became named functions. No assertion removed.

## For the architecture docs

- `chat/analyses`: an analysis task's developer works as a data analyst in the project's own folder (data is often git-ignored, so a copy would lack it); the mode is picked with the first message and lasts as long as the chat.
- `chat/canvas`: a chart is kept as its values so its points can be asked about. Figure bytes are copied and named by hash, so a version survives a rewrite or a discarded copy. An agent's bytes equal to its own last version add nothing even after a hand edit. A chart's hand edits add up since an agent's version; a diagram's source says all. A page in a change is not taken (usually the app's own source); a JSON file only when named `*.plotly.json`. At most 30 files of one change are taken. A diagram with settings is refused: they would be another way to reach the page. A mark may reach ten picture widths beside the picture.
- `chat/copies`: a copy's folder name never changes, the agent's session is bound to it. A copy that cannot be made fails the turn; it never falls back to the human's folder. A discarded copy's next branch gets a fresh tag because the old one may still be on the host. Only the first thing asked goes into the request's body. The remembered `host` flag is refreshed while the copy is made or has no host, and cleared by a request that finds none; a disconnected host shows until then.
- `chat/context`: a context window is one provider session per (channel, who); nothing here touches feature state or cost. A fork copies the log before the message and the session as it stood there, nothing of the work tree; only a web or terminal chat, and only a Claude Code session.
- `chat/autoresearch`: the branch is never pushed or merged; one run per project, kept in memory, so a restart ends a run and forgets its worktree (to find it again it would be kept in the project's state). The run is claimed before anything is awaited, so a second start finds it. The web is closed to its developer because nobody watches.
- `chat/rewinds`: only a finished run says where a session stands; a stopped one leaves it unknown. A point's `session` null: none yet; `at` null with a session: the engine keeps nothing to copy at.
- `chat/originals`: no git needed, and it sees what git ignores. What appeared while an analysis worked is no original. A copy shares blocks where the disk can; a file held open or gone is known by size and time only. 256 MB a file, 2 GB a project.
- `chat/changes`: a change opens at the first file a turn writes and takes the later turns until decided; the developer never waits. After a restart no turn writes into a reloaded change and no check round covers its files. `turns` is saved at the first write (restart mid-turn) and taken back if no write took effect. A change is unsealed after each write so a restart seals it; a turn that wrote nothing never seals over a hand edit. A file a file tool kept while a shell window was open was kept as the command left it, so the window's "before" replaces it. A chat has no flow, so its gate is always kept. A file outside the repo, or ignored and not an analysis's data, is not put back. Slips of reloaded changes wait for `resume`, once the surfaces can hear.
- `chat/turn_checks`: red goes back three times or until the same failure comes twice (durations and addresses ignored, Unicode-aware). No check runs while the open change edits the checks file.
- `chat/chat_search`: the answer is marked as quoted history, since a line can hold words a stranger typed; closed once the chat has read the web. `2026-02-31` is not a date.
- `chat/watchdog`: subagents are not watched; after a steer the next look waits for a tool call; a review that ends after the turn is dropped; a failed review never fails the turn. Six reviews and USD 0.10 a turn.
- `chat/answer_check`: it sees contradictions, not a calculation wrong from the start; an answer without a number is not read; an answer goes back once, then the human is told.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| chat/changes.ts | `Slips` | `ChangeSlipSink` | type | `approvals.ts` has a `Slips` too |
| chat/changes.ts | `new Changes(7 positional)` | `new Changes({ databaseFile, stateDir, repoDir, host, memory, places, data })` | constructor | F20 |
| chat/context.ts | `new Context(8 positional)` | options object, `where` required | constructor | F21 |
| chat/changes.ts | `begin(chat, held)` | `turnBegan(chat, { isHeld })` | method | bare boolean |
| chat/changes.ts | `end` / `keep` / `noting` / `held` / `asking` | `turnEnded` / `beforeWrite` / `onSlipNotes` / `heldFiles` / `slipKeyOf` | method | say what they do |
| chat/changes.ts | `MAX_DIFF` | `MAX_DIFF_LINES` | constant | unit |
| chat/autoresearch.ts | `AutoresearchGoal.max`, `.budget`; `parseSpec` | `maxTries`, `budgetUsd`; `parseGoal` | field, function | units, glossary |
| chat/originals.ts | `DataTurn.bare` | `uncopied` | field | says what it lists |

## Needed elsewhere

| file | what | why |
|---|---|---|
| repo/undo.ts | memoize `changed()` by size and modification time | F11, F12: `Changes.files`, `view` and `diff` hash every kept file |
| repo/checks.ts | cache `loadOrNone` by modification time | F12: parsed on each Changes-pane poke |
| chat/developer.ts | await `Originals.begin` inside the first shell or write hook | F3 |
| chat/developer.ts, lobby.ts | compute `changes.files(chat)` once per turn end | F11 |
| chat/developer.ts | `sideReaders` can share a `TurnReader` interface (`see`, `billed`, `cost`) | F34 |
| std/compat.ts | a `getOrCreate` for maps; `listFiles` of `copies.ts` for developer.ts | audit systematic 6, F33 |

## New modules

| path | layer | what it holds |
|---|---|---|
| src/chat/change_store.ts | before `chat/changes` (with `core/flow`) | the `changes` table; imports `core/flow` types only |
| src/chat/open_change.ts | before `chat/changes` (with `repo/checks`, after `repo/undo`) | one open change and its summary |
| src/chat/shell_windows.ts | before `chat/changes` (after `repo/shadow`) | the shell snapshot windows |
| src/chat/turn_reader.ts | before `chat/watchdog` and `chat/answer_check` (after `brains/brain`) | the bounded trace tail and the reader's bill |
| src/chat/figure_formats.ts | before `chat/figure_edits` | figure kinds, limits and content checks |
| src/chat/figure_edits.ts | before `chat/canvas` | the human's edits by figure kind |
| src/chat/show_figure.ts | before `chat/canvas` | the `show_figure` tool |

`figure_formats` must be in an earlier layer than `figure_edits` and `show_figure`, and those earlier than `canvas`.

## Not done

- F3: needs `developer.ts`.
- F11, F12: the hashing and TOML parse live in `repo/undo.ts` and `repo/checks.ts`.
- F13: `collect` stays synchronous (its caller does not await); unchanged files are now skipped.
- F36: `list()` still walks the screenshots; a folder's modification time does not change when a screenshot in a subfolder is rewritten, so a cache by it could go stale.
- F50: `diff` still asks `undo.changed()`; asking `files()` made an unchanged file answer 200 where `tests/changes_api.test.ts` expects 404.
- F20, F21, F47 (`begin`): signatures used outside the slice, proposed above.
- `analyses.ts`, `canvas.ts`, `copies.ts` and `originals.ts` still read their own JSON with `readJson<T>` without a field-by-field check.
- A test for F5, F6 and F7 was not written: they change waiting and memory use, not what a user reads.

## Checks

- `npx biome check --write` and `npx biome lint` on the 23 files of the slice and the new modules: no findings.
- `node tests/support/standards.ts` on the same files: `0 comments, 0 short names`.
- `npx tsc --noEmit -p .`: exit 0.
- `node --test --test-timeout=600000 --import ./tests/support/setup.ts tests/<file>`: pass for changes, chat_search, copies, watchdog, canvas, autoresearch, changes_api, checks_gates, conductor, editor_tools, memory_routine, retro, status_command, analysis, fork, orchestrator. `shadow`: 5 of 6 pass in the parallel run; `test_a_file_git_cannot_read_...` failed once under load and passed alone. `layers`: fails as expected for the unregistered new modules.
- `autoresearch.test.ts` and `copies.test.ts` need more than 120 s per test on this machine under load.
