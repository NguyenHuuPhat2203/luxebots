# Wave 2: chat

## Done

- Defect (`originals.ts` `begin()`): the turn joins the open turns before the data files are listed, and leaves them again if the copy fails. A data file made during the copy counts as made by the turn. Test in `tests/analysis.test.ts`.
- F3: no change in `developer.ts` was needed. Shell commands (`watchShell.before`), the repo checks and an editor's tools already await the copy, and only they wait. A file tool cannot write over an original: `beforeWrite` refuses every existing data file in an analysis, and a new one counts as made (the defect above).
- F11: `changes.files(chat)` is read once before the turn's end for the canvas; `turnEnded` now returns the files of the change still open (from the summary it already made), which the overlap notes use; `DataGuard` reads them at most once per look.
- F34: `sideReaders` share `TurnReader` (`see`, `billed`, `cost`) in `chat/turn_reader.ts`; `Watch` and `AnswerCheck` implement it.
- F20 `new Changes(7 positionals)`: `new Changes(ChangesOptions)`.
- F21 `new Context(8 positionals)`: `new Context(ContextOptions)`, `where` required.
- F47 `begin(chat, held)`: `turnBegan(chat, { isHeld })`.
- `onTurn(chat, running, ended)`: `onTurn(TurnEvent)` with `{ chat, isRunning, ended? }`.
- `Spawned`/`Standing` view names: already `SubagentView`/`SubagentStanding` (codemod).
- R12 rest (`leftBranch`): discarding a copy tells the chat, and discarding an autoresearch run says in its answer, that git could not delete the branch. One test each. `ship.ts` is W2Repo's.
- F13 (left because the caller is in `developer.ts`'s slice): `Canvas.collect` is async, reads with `readFile`, and the turn's end awaits it.

## Not done

- R3 (pass `{ before }` to `runChecks`): W2Repo does it.
- `BrainRequest.liveText` (B2): the declaration is `core/domain.ts`, and `BrainRequest`'s shape belongs to area `core`.
- `std/compat.ts` row (`getOrCreate` for maps, `listFiles` for the data guard's "and N more", F33): the declaring file is outside this area, and `data_guard` cannot import `copies` (same layer).
- `Mode`/`RunState` in `core/wire.ts`: the declaring file is area `core`'s.
- F16 (composition in `server/project.ts`): not in this wave.
- F25, F9, F10: in `orchestrator`, `core`, `agents`.
- F12, and the memo of `undo.changed()`: `repo/`.
- F18 (no new test of the canvas order), F27, F28, F36, F48, F50, field-by-field check of own JSON files, tests for F5 to F7, benchmark: left for the reasons in wave 1 (optional, risky or no gain).

## For the integrator

- W2Repo makes `refusal: (dir: string) => string | null` a required dependency of `Changes`: add the field `refusal` to `ChangesOptions`, to `chatStoresOf` in `server/project.ts` (`base.trust.refusal`) and to every `new Changes({ ... })` in the tests.
- W2Repo turns `removeWorktree` into an options object: the two call lines in `chat/copies.ts` `discard` and `chat/autoresearch.ts` `discard` now also read `{ leftBranch }`; keep both changes.
- If `Channels.turn` is split (server), the `onTurn` lambda in `lobbyOf` takes `{ chat, isRunning, ended }`.

## For the architecture docs

- `Changes` is built from `ChangesOptions` (`databaseFile`, `stateDir`, `repoDir`, `host`, `memory`, `places`, `data`); `Context` from `ContextOptions`, whose `where` says which folder a chat works in.
- A turn's start and end reach the composition root as one `TurnEvent`.
- `Changes.turnEnded` returns the files of the change that is still open.
- A data file that appears while the originals are being copied belongs to the turn.
- The canvas collects a turn's pictures without blocking, before the change may pass.
- A branch git would not delete is said when a copy or an autoresearch run is discarded.

## New modules

None.

## Checks

- `npx tsc --noEmit -p .` and `cd ui && npx tsc --noEmit`: clean.
- `npx biome check --write` then `npx biome lint` on the touched files: nothing.
- `node tests/support/standards.ts <touched files>`: 0 comments, 0 short names.
- `node --test --test-timeout=300000 --import ./tests/support/setup.ts tests/<file>.test.ts`, one by one, all pass: analysis 5, approvals 6, autoresearch 5, canvas 3, changes 3, changes_api 3, chat_search 2, chat_ui 3, checks_gates 2, conductor 4, copies 6, editor_tools 3, follow_up_queue 2, fork 5, inbox_lobby 1, lobby 5, lobby_developer 5, lobby_seats 3, memory_routine 2, orchestrator 7, orchestrator_lobby 5, retro 3, shadow 6, status_command 2, steering 3, subagents 3, watchdog 4.
