# Slice repo-read

## Done

- `src/repo/worktree.ts`: request objects with names; `gitWrite` finds git once and checks the kept path with `isFile` (R2, F25); `identityFlags` is one `config --get-regexp`, asked once per `bringBack`/`takeIn` (R13); `createWorktree` and `createLocalWorktree` share their steps (R14, part of R30); `WorktreeError.output` is readonly, set by the constructor (R28); a missing commit after a commit is an error (R29); `removeWorktree` uses `gitWrite` and returns `{ leftBranch }` (R12); one `porcelainStatus` reader (R44, within the slice); `query` is now `readGit`, `unmerged` is `unmergedFiles`, `okExitCodes`, `GitWriteOptions`.
- `src/repo/history.ts`: ref, file and diff parsing split into small functions; `commitDiff` reads only the raw file list, one `git log` less and no numstat (R17, without a change of the request); `uncommittedDiff` asks the status of one path (R18); ahead/behind patterns are constants (R47).
- `src/repo/branches.ts`: the act switch is its own function; `upstream` reads the branch's two settings with one git process (R53); booleans are named (`switchTo`, `evenIfUnmerged`); `refusalFor` split.
- `src/repo/files.ts`: `locate` uses the last listing of a folder for 2 s when it holds the file, else lists again (R6); `saveSource` and `readSource` locate once; `shown` sorts by code point (R45).
- `src/repo/sqlite.ts`: the row count is kept by (file, table, size and time of the file and its `-wal`) (R16, the count only); child request type and shape readers split; `TableShape` fields have full names (`isPrimaryKey`, `isRequired`, `uniqueColumnSets`, `foreignKeys`, `targetColumns`), used only by `erd.ts`.
- `src/repo/pdf.ts`: search, page printing and opening are separate functions behind `OpenPdf`; `readPdf` is no longer exported (nobody used it).
- `src/repo/erd.ts`: candidate tables are worked out once per diagram (R50).
- `src/repo/summary.ts`: `stat` instead of `statSync`, the cache evicts the least recently used (R49); `ColumnTally`, `ValueRange`, `TableSummary`.
- `src/repo/tables.ts`: one `TableKind` entry per kind of file, `TABLE` derived from them (R20, within the slice).
- Tests of the slice: names, declared types, comments turned into names and assertion messages; no assertion removed. `removeWorktree` run twice now also asserts its answer.

## For the architecture docs

- `repo/worktree.ts`: the repo's own git config is not trusted, since anything that can write to the repo (an agent too) could have set a key that runs a program or sends the request and the token elsewhere; such a key stops every git call. The user's global and system config are theirs.
- `repo/worktree.ts`: hooks and fsmonitor are off by flags, not by the list of refused keys, so a repo's `core.hooksPath` (husky) does not stop luxebots. The token travels in `GIT_CONFIG_*` of the environment only, never in argv or `.git/config`, and only to an `https` address. `GCM_INTERACTIVE=never` keeps Git Credential Manager from opening a window. A narrower `GIT_ALLOW_PROTOCOL` already set stays narrower.
- `repo/worktree.ts`: `gitWrite` is used instead of `repo.gitRun` for what reaches the network or changes the repo, because a time limit or a Stop must end git's whole process tree.
- `repo/worktree.ts`: the `.ready` marker lies beside the worktree (so `git add -A` never sees it) and is written once setup ended with exit 0. A worktree without it may be half set up and may hold an agent's uncommitted work: only its setup runs again. A failed fetch starts from the copy fetched before, never from a local branch, which may hold commits not pushed. A setup may name no path outside its worktree and gets no secret of the harness.
- `repo/worktree.ts`: `bringBack` puts the task's work into the folder as one patch, all of it or none; `git apply` deliberately gets no signal, since a Stop halfway would leave some files written. A snapshot of the folder starts from a copy of its index so that only changed files are read, and touches neither its index, branch nor files. The three-way merge first rewrites each side as one commit on the base, and needs git 2.38.
- `repo/history.ts`: everything is read with the hardened flags and no diff program of the repo's own. A commit's change is against its first parent. The API takes only whole commit ids, so none is an option or an expression.
- `repo/branches.ts`: the human's git, no agent comes here. Nothing is forced, a push never replaces what the remote has, and a merge or pick that conflicts is taken back whole. git runs with `LC_ALL=C` so its refusals can be read. `commit --only` names by name only files git knows, so new ones are added first; names go through a pathspec file because a command line has no room for thousands.
- `repo/files.ts`: only what `repo.ts` lists is read or written, so neither a path leaving the repo nor another ignored file (`.env`, a dependency). A save names the hash of what it was made from; bytes that are not UTF-8 are not shown as text, since a save would change them. A file is never made or moved where it would not be listed. A rename moves a link itself, not what it leads to.
- `repo/sqlite.ts`, `repo/pdf.ts`: each read is a process of its own (the file runs itself with `ELECTRON_RUN_AS_NODE`), so it can be ended: `node:sqlite` cannot be interrupted and a view can take any time. A Node warning may be printed before the answer, so the last line is read. A closed database in WAL mode (byte 18 is 2, no `-wal`) is opened `immutable`, or a reader would create two files beside it. Rows are read as arrays (view columns may share a name) with BigInts (numbers past 2^53), and written with `writeSync` to keep pace with the reader.
- `repo/sqlite.ts`, `repo/tables.ts`: a page far down walks the file or table from its start each time; offsets could be kept if that is felt.
- `repo/pdf.ts`: the prompt of a question asked in a PDF puts the human's words last; when the Explain button sent English words, the model is told the language typed before.

## Proposed for shared names

| file | old | new | kind | why |
| --- | --- | --- | --- | --- |
| src/repo/branches.ts | `OnlyHere` | `UnmergedBranchError` | class | an error class ends in `Error` and says what it is |
| src/repo/branches.ts | `OnlyHere.count` | `onlyHereCount` | field | count of what |
| src/repo/sqlite.ts | `SQLITE` | `SQLITE_FILE` | constant | says it is a pattern of file names |
| src/repo/tables.ts | `TABLE` | `TABLE_FILE` | constant | same |
| src/repo/files.ts | `shown` | `shownFiles` | function | says what is listed |
| src/repo/worktree.ts | `uncommitted` | `uncommittedCount` | function | it answers a number |
| src/repo/worktree.ts | `removeWorktree(repo, worktreesRoot, dir, branch)` | `removeWorktree({ repo, worktreesRoot, dir, branch })` | signature | four positionals (R30) |
| src/repo/worktree.ts | `restoreWorktree(root, dir)` | `restoreWorktree({ worktreesRoot, dir })` | signature | two strings in a row (R30) |
| src/repo/files.ts | `saveSource(root, file, text, base)` | `saveSource({ root, file, text, base })` | signature | four strings |
| src/repo/tables.ts | `readTable(file, from, count, sheet)` | `readTable(file, { from, count, sheet })` | signature | positionals; same for `readSqlite` |

## Needed elsewhere

| file | what | why |
| --- | --- | --- |
| src/repo/repo.ts | give `git`/`gitRun` the hardened flags, moved there from `worktree.ts` | R1 (H): the listings and the fingerprint still run a repo's `core.fsmonitor` |
| src/repo/repo.ts | memoize the listing for `searchFiles` | R7; `files.ts` caches only for `locate` |
| src/repo/repo.ts | derive its data extension lists from the table kinds or share them | rest of R20 |
| src/chat/copies.ts, src/chat/autoresearch.ts, src/orchestrator/ship.ts | report `leftBranch` of `removeWorktree` | rest of R12: a branch git would not delete is now known but said to nobody |

## New modules

None.

## Not done

- R11 (one git module): needs `repo.ts` and `shadow.ts`, not in the slice.
- R16, a reader process kept per open file: a long-lived child with its own stop rules; the count cache removes the walk per page.
- R30: `removeWorktree` and `restoreWorktree` keep their signatures (used outside; proposed above).
- R44: `uncommitted()` still counts a new folder as one and the Git pane each file in it, as before; changing it changes what a user sees.
- R48, R15 and the other rows name files outside the slice.
- No test added for the caches (R6, R16): they change only how often git or SQL runs.

## Checks

From the checkout root, `F` being the files of `slices/repo-read.txt`:

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write $F`, `npx biome lint $F`: 16 files, nothing reported.
- `node tests/support/standards.ts @../../audit-report/slices/repo-read.txt`: 0 comments, 0 short names.
- `node --test --test-timeout=600000 --import ./tests/support/setup.ts tests/<name>.test.ts`, one after another: code_api 4/4, erd 3/3, pdf 3/3, repo_api 6/6, summary 3/3, tables 3/3, worktree 3/3. Under a loaded machine single tests of repo_api ran past a 120 s limit.
- Not run here: the tests of other slices that use these modules (copies, autoresearch, orchestrator_git), left to the integrator.
