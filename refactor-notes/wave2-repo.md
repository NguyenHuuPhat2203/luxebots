# Wave 2, area repo

## Done

- R1: every git process runs with `SAFE_GIT_FLAGS` (`repo.ts`): `worktree.ts` imports them (its copy and `NO_HOOKS` are gone), `shadow.ts` now passes them too; `history.ts`, `branches.ts`, `cochange.ts`, `files.ts` go through `gitOutput` or `gitWrite`. Test in `tests/repo.test.ts`.
- R2, R11: `readGit` deleted, users call `gitOutput`; `worktree.ts` runs `gitExecutable()`, which keeps the found path and checks it with `isFile`.
- `UnmergedBranchError.count` -> `onlyHereCount`.
- `TaskUndo.seal` -> `recordAfterRun`, `stamp` -> `changedContentKey`, `keep` -> `keepContent(file, before, { replaceKept })` (R23).
- `CochangeGraph.files` -> `knownFiles`.
- F11, F12 (`TaskUndo.changed()` and the manifest): already cached by file stamp in `undo.ts` (wave 1); nothing more to do.
- F12 (`loadOrNone`): `load` reuses the parsed checks while the file's stamp is unchanged and older than 2 s (`readOnceSettled` in `repo/cache.ts`).
- R48: `Trust` reuses the hash of a checks file the same way.
- R6/R7: `files.ts` calls `forgetFileList(root)` after save, make, rename and delete. Test added.
- R3, R24: `runChecks(repo, { declared, signal, report, before })`; `before` is `{ value, takenAtMs }`, used when younger than 1 s (an approval or a lock wait makes it stale), else read again. `turn_checks` -> `developer_checks` -> `ChecksRun.before` -> runner; the run again after red checks passes none.
- `Checks.commands` holds `{ argv, timeoutS }`.
- R10: the `guard` registry and `Trust.guardCheckout` are gone; `load` / `loadOrNone(repo, { refusal })`; `Trust.refusal` is bound and passed as is. `refusal` is wired into `Changes`, developer checks, `Orchestrator`, `AgentRunner`, `Shipping`, `Copies`, `AutoResearch`, `Routines`, the status route.
- R34: `serve(repo, staging, body, { signal, fetchFn })`.
- `Trust.grant()` / `revoke()`.
- R30: `removeWorktree({ repo, worktreesRoot, dir, branch })`, `restoreWorktree({ worktreesRoot, dir })`, `saveSource({ root, file, text, base })`, `readTable(file, { from, count, sheet })`, `readSqlite(file, { from, count, sheet })`.
- R12: `Shipping.drop` tells the feature when git keeps its branch. Test added to `orchestrator_git`.
- R20: extension lists are in `repo/file_kinds.ts`; `repo.ts`, `tables.ts`, `sqlite.ts` derive from them.
- `trust.ts` and `checks.ts` use `isJsonObject` of `std/stored_files`.
- `OutputFile` exported from `std/proc.ts`.
- `playwright-core` loaded inside `Browser.open`, git path re-checked: present.

## Not done

- R12 in `Copies.discard` and `AutoResearch.discard`: area chat does the `leftBranch` message; here only the call takes an options object.
- R44: changes what a user sees.
- R16 (a reader process per open file), F13, R52: left in wave 1 for risk or no gain.
- F15 (`SKILL_NAME` in `browser.ts`): no shared constant in `core/domain.ts` in this tree; the shot-name pattern is not a skill name.
- R41 `isRecord` in `std/compat`: `std/stored_files.isJsonObject` covers it here.
- `fnmatch` / `gateOfKey` shapes: area core's, with their callers.
- A repo's `filter.*` commands on read-only git calls are still not refused (needs `assertRepoConfigSafe` on the read path, which would stop every listing of such a repo).
- `brains/sessions.ts`, `core/users.ts` with `fileStamp`: not this area.

## For the architecture docs

- Whether a folder's checks may be read is passed to every read (`ChecksRefusal`); there is no registry.
- All git processes, the shadow repository's too, run with hooks, `core.fsmonitor` and `ext::` off.
- A turn end computes the repo's fingerprint twice (before and after the checks).

## For the integrator

- `Changes` takes `refusal` as a new last positional argument (default `NEVER_REFUSED`); `project.ts` passes `base.trust.refusal`. If area chat made the constructor an options object, add a REQUIRED field `refusal` and pass it, or an untrusted folder's checks count.

## New modules

`src/repo/file_kinds.ts` | imports nothing | the file extensions of tables, notebooks and data files. Register in `tests/layers.test.ts` in a layer before `repo/repo` and `repo/sqlite`; `tests/layers.test.ts` fails until then.

## Checks

- `npx tsc --noEmit -p .`, `cd ui && npx tsc --noEmit`: clean.
- `npx biome lint` on the touched files: clean. `node tests/support/standards.ts`: 0 comments, 0 short names.
- Test files run one by one, all pass: repo, checks, trust, undo, undo_endings, shadow, worktree, cochange, tables, code_api, repo_api, jobs, checks_gates, conductor, orchestrator_git, orchestrator_lobby, routines, flows_switch, memory_routine, runner, autoresearch, changes, changes_api, lobby_seats, copies, editor_tools, lobby_developer, git_commands, commands, orchestrator, fork, analysis, canvas, chat_ui, orchestrator_lifecycle, erd, lobby, retro, orchestrator_events_and_slips, server_routes.
