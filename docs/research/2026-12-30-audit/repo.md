# Audit: area `repo` (`src/repo/`, `src/integrations/`)

## Summary
23 files, 7,607 lines. The security work is careful (hardened git flags, the token kept in the environment, worktree confinement, a pure git guard, no redirects with a token), and the layers hold. Two things cost the most:
(1) **Child processes on hot paths.** Each file read, table page, `@` keystroke and turn end starts 2 to 12 `git` processes. Many of them repeat a fingerprint or a listing the caller already has, and `runGit` sweeps PATH synchronously before every mutating call.
(2) **Four git runners with different hardening.** The read runner in `repo.ts` (fingerprint, listings, co-change) skips `SAFE_GIT_FLAGS`, so a repo-local `core.fsmonitor` runs on every turn end.
Naming is terse throughout (`d`, `p`, `t`, `s`, `said`, `at`, `left`, `files`, `git`, `run`). Locals carry no declared types. State that lives on disk is read again on every call (`Undo`, `Trust`, `checks.load`).

## Scores
| axis | score | reason |
| --- | --- | --- |
| naming | 2.0 | about 190 one- or two-letter locals; exported verbs with no object (`files`, `git`, `left`, `log`, `commit`, `act`, `html`, `Bot`, `Web`, `Socket`) |
| function shape | 3.0 | mostly short. But there are optional positionals and flags (`keep(file, before?, replace)`, `run(repo, declared?, signal?, report?)`, `call(method, wait, params)`) and a few long bodies (`parse`, `createWorktree`, `GitHubHost.comments`, `load`) |
| types | 3.0 | `strict`, no `any`, no `!`. But no local has a declared type, 31 arrow constants and 2 functions have no return type, 13 `as string` casts in `git_guard.ts` are not needed, and JSON from children is taken with `as T` |
| clean code | 2.8 | four git runners, the plain-object check six times, extension lists four times, worktree creation written twice, 22 `catch {}`, magic numbers (Discord opcodes, GitLab 30, timeouts) |
| architecture | 3.5 | `tests/layers.test.ts` holds. Weak spots: a module-global `guards` registry couples `Trust` to `checks.load` in time; `process.env` is read at module load in `browser.ts`; `fetch` is called directly in `checks.ts` |
| OOP and SOLID | 3.0 | `PROVIDERS` table and `FakeGitHost` are good. `GitHost` is a fat interface with two clients; `Undo` and `Trust` reread their files instead of owning their state; `WorktreeError.output` is set after construction |
| patterns | 3.5 | Strategy as data (`PROVIDERS`, `RUNNERS`, widget tool factories), Template-like readers. Type switches remain on file extension (twice in `tables.ts`) and on Discord opcodes |
| performance | 2.3 | one process per read (sqlite, pdf), 3 git processes per located file, 2 per keystroke, 3 fingerprints per turn end, a sync PATH scan per `runGit`, the same PR fetched twice per poll, caches that never evict |

## Systematic problems
1. **Terse names.** About 190 one- or two-letter declarations and about 170 short lambda parameters (the lambdas are allowed); `said`, `at`, `out`, `got`, `own`, `left` stand for unrelated things in each file. Examples: `src/integrations/git_host.ts:516` (`const p = d.head_pipeline`), `src/repo/checks.ts:297` (`const t = dict(c, …)`), `src/integrations/discord.ts:218` (`let p: Frame`). Rule: a name says what the value is in the domain (`pipeline`, `checkTable`, `frame`). One-letter names only for an index or inside a one-expression lambda.
2. **No declared types on locals or small helpers.** Nearly every local is inferred, 31 arrow constants have no return type, and two functions have none. Examples: `src/repo/erd.ts:15`, `src/repo/sqlite.ts:88`, `src/integrations/git_host.ts:892`. Rule: every function declares its return type, and every `const` whose type is not plain from its right side gets an annotation (the owner's rule 3; Biome has no rule for it, so it is a review item).
3. **Four git runners.** `repo.gitRun`/`git` (`src/repo/repo.ts:54`), `worktree.query` (`src/repo/worktree.ts:217`), `worktree.runGit` (`src/repo/worktree.ts:296`) and `shadow.run` (`src/repo/shadow.ts:88`). They differ in error shape (null, `{why}`, `WorktreeError`, `GitError`), in time limit (30 s, 60 s, 120 s), in how they find the git program (cached, per call, per call) and in hardening (`SAFE_GIT_FLAGS` only in two of them). Rule: one git module with a hardened `read` and a tree-killing `write`. Every caller goes through it, and the shadow passes its environment in.
4. **Optional positionals and flag arguments.** Examples: `src/repo/undo.ts:63`, `src/repo/checks.ts:437`, `src/integrations/telegram.ts:26`, also `browser.ts:167`, `worktree.ts:398`, `worktree.ts:852`, `slack_bot.ts:200`, `discord.ts:138`. Rule: past the first required argument, everything optional goes into one named options object (as `mergeBase` and `createWorktree` already do).
5. **State on disk read again on every call.** `Undo.load` (`src/repo/undo.ts:42`), `Trust.saved`/`now` (`src/repo/trust.ts:68`, `:82`), `checks.load` (`src/repo/checks.ts:283`). Each call reads, parses and hashes again, and the Changes pane and every write tool call pay for it. Rule: the class that is the only writer keeps the state in a field, loads it once and writes it atomically (`writeJson`). A reader of someone else's file memoizes by size and mtime.
6. **The same rule in several places.** The plain-object check six times (`checks.ts:151`, `trust.ts:32`, `trust.ts:41`, `git_host.ts:244`, `:259`, `:265`). Data-file extensions in four lists (`repo.ts:24`, `repo.ts:30`, `tables.ts:15`, `sqlite.ts:15`). The HTML escape twice (`slack.ts:33`, `telegram.ts:76`). `WebSocketLike` twice (`discord.ts:95`, `slack_bot.ts:164`). `git status` readers three times (`history.ts:171`, `worktree.ts:389`, `worktree.ts:637`). Rule: one home per rule, in the inner layer (`std/compat.ts`, `std/web_call.ts`, `repo/tables.ts`).
7. **Swallowed errors.** 22 `catch {}`. Some are justified in a comment that the strip will remove. Examples: `src/integrations/discord.ts:299`, `src/integrations/slack_bot.ts:302`, `src/repo/worktree.ts:870`. Rule: a catch either narrows (`isOSError`, a status) and says why in a name (`ignoreUnreadable`), or reports to an injected `onError`.
8. **Module caches keyed by folder that never evict.** `repo.ts:43` (`maps`), `cochange.ts:99` (`graphs`), `checks.ts:60` (`passed`), `checks.ts:270` (`guards`). Every feature or task worktree adds an entry. Rule: bounded like `summary.ts` (`KEPT`), or dropped where the worktree is removed.

## Findings
| ID | file:line | category | severity | problem | concrete fix |
| --- | --- | --- | --- | --- | --- |
| R1 | src/repo/repo.ts:84 | security, architecture | H | `git()`/`gitRun` run without `SAFE_GIT_FLAGS` and without `assertRepoConfigSafe`. `fingerprint` (`git diff`, `ls-files`), `files`, `searchFiles`, `dataFiles` and `cochange` go through them. `RISKY_KEYS` (worktree.ts:56) leaves `core.fsmonitor` out because the flags are supposed to turn it off, so a `core.fsmonitor` in `.git/config` runs at every turn end (`chat/turn_checks.ts:75`) and on every `@` keystroke. worktree.ts:8 itself says an agent may have written that file | move `SAFE_GIT_FLAGS` into `repo.ts` and prepend them inside `gitRun`; `worktree.query` becomes `git` |
| R2 | src/repo/worktree.ts:308 | performance | H | `runGit` calls `which("git")` on every call: a synchronous `statSync` of every PATH folder times every PATHEXT extension, on the event loop, before every commit, merge, push, worktree add or diff `--no-index` | export a cached `gitExecutable()` from `repo.ts` (the one `gitRun` uses, line 55) and use it here and in `shadow.ts:226` |
| R3 | src/repo/checks.ts:443 | performance | H | a developer turn end computes `fingerprint` three times: `turn_checks.ts:75`, then `checks.ts:443` and `:493`. Each is 4 git processes plus reading and hashing every untracked file whole | `run(repo, { declared, before, signal, report })` takes the caller's fingerprint; only the after-check stays |
| R4 | src/repo/repo.ts:138 | correctness, performance | M | untracked files are read whole with `readFile`, one after the other. A file over 2 GiB throws, gets hashed as the constant `"unreadable"`, and from then on a change to it never changes the fingerprint, so a passed check is reused although the file changed | hash through `git hash-object --stdin-paths` (one process, streamed), or a `createReadStream` piped into the hash |
| R5 | src/repo/repo.ts:322 | performance | M | `mapOf` pays for a fingerprint (4 git processes plus hashing all untracked files) to guard a tree that costs 2 git processes and an in-memory walk to rebuild: a hit costs more than a miss, and `maps` grows by one entry per worktree | delete `maps` and the fingerprint call: `return tree(await files(repo))` |
| R6 | src/repo/files.ts:41 | performance | H | `locate` lists the repo (3 git processes) for every file read, table page (`ui/routes/code.ts:66`), summary, SQLite read and `read_pdf` call. `saveSource` lists it twice (`:71`, `:72`), `renameFile` twice (`:151`, `:124`) | memoize `shown(root)` per root with a short TTL (cleared by `placed`/`saveSource`); make `readSource` return its resolved path so `saveSource` does not locate again |
| R7 | src/repo/repo.ts:240 | performance | H | `searchFiles` starts 2 git processes and sorts the whole listing on every composer keystroke (`ui/routes/chat.ts:381`) | use the same memoized listing as R6 and filter in memory |
| R8 | src/integrations/git_host.ts:730 | performance | M | each poll of an open request fetches the same PR twice: `ship.ts:432` `getPR`, then `health` GETs `/pulls/N` again (GitLab: `:514`) | `health(number)` returns `{ pr, health }` (or takes the raw PR); one HTTP request saved per open PR per poll |
| R9 | src/repo/undo.ts:46 | clean code, robustness | M | the manifest is written with a bare `writeFileSync`, against the `writeJson` rule (standards §4). A crash mid-write leaves broken JSON, `readJson` then throws, and Reject fails. Every method also reads and parses it again (`:42`) | load once into a private field in the constructor; save with `writeJson` |
| R10 | src/repo/checks.ts:270 | architecture | M | the module-global `guards` registry: what `load(repo)` returns depends on whether a `Trust` was built for that path earlier (`trust.ts:56`, `:64`). That is temporal coupling with a hidden dependency, and it leaks between tests | pass the refusal explicitly: `load(repo, { refusal })`, or make `Trust` the owner of `loadChecks(dir)` |
| R11 | src/repo/worktree.ts:217 | clean code | M | four git runners (systematic 3) with different errors, limits and hardening | one git module: `read(args, cwd)` (hardened, returns null or throws), `write(cwd, args, opts)` (tree-kill); delete `query`, `git`/`gitRun` as separate entry points |
| R12 | src/repo/worktree.ts:865 | clean code | M | `removeWorktree` uses the read-only `query` for `worktree remove --force`, `worktree prune` and `branch -D`, and ignores their failure; `catch {}` at `:870`. A refused branch delete leaves `luxebots/*` branches behind without a word | use `runGit` and return what was left (`{ leftBranch: boolean }`), or let it throw to the caller |
| R13 | src/repo/worktree.ts:378 | performance | M | `identity` starts two git processes one after the other. `bringBack`/`takeIn` call it three times (snapshot `commitTree`, `together` ×2): 6 processes | one `git config --get-regexp ^user\.(name|email)$`, computed once per operation and passed into `commitTree` |
| R14 | src/repo/worktree.ts:498 | clean code | M | `createWorktree` and `createLocalWorktree` duplicate the confinement, the marker, the setup-path check, `ready`, `prune`, `worktree add`, setup and marker write. `opts.setup && opts.setup.length > 0` appears four times (`:522`, `:554`, `:587`, `:603`) and `?? 300` twice | extract `prepareWorktree(opts, add: () => Promise<void>)`; make `setup` a `readonly string[]` where empty means none; add `DEFAULT_SETUP_TIMEOUT_S` |
| R15 | src/repo/cochange.ts:99 | performance (memory) | M | `graphs` keeps up to 2000 commits of file lists per `cwd`, and every feature worktree is a new key, never evicted (`checks.ts:60` `passed` and `repo.ts:43` `maps` likewise) | bounded LRU (as `summary.ts` `KEPT`), or drop the entry in `removeWorktree` |
| R16 | src/repo/sqlite.ts:92 | performance | M | one Node process per table page: start-up plus loading `compat.ts` and `proc.ts`. `page` runs `count(*)` over the whole table on every page (`:182`) | cache `total` per (file, size, mtime, table); keep one reader process per open file and kill it on the time limit |
| R17 | src/repo/history.ts:220 | performance | M | `commitDiff` calls `commit()` (2 `git log` processes, numstat of the whole commit) only to learn the file's old name, on every file click | take `was` from the request (the page already has the commit's files), or `log --name-status -M -- <file>` |
| R18 | src/repo/history.ts:188 | performance | L | `leftDiff` runs a full `status --untracked-files=all` to learn one file's status | `status --porcelain -z -- <file>` |
| R19 | src/integrations/git_host.ts:83 | SOLID (I) | M | `GitHost` has 12 methods and two clients: `Shipping` (PR, health, jobs) and `RepoBot` (comments, canWrite, issue, comment). GitLab ignores `prs` (`:552`), GitHub ignores `on` (`:883`) | split into `MergeRequests` and `ProjectConversation`; `FakeGitHost` implements both |
| R20 | src/repo/tables.ts:88 | OCP, patterns | M | the file kind is decided by regex in two places in the same file (`readTable` `:88`, `readAll` `:107`) and in four extension lists (`repo.ts:24`, `:30`, `tables.ts:15`, `sqlite.ts:15`). `xls` and `feather` count as data in `RAW_EXTS` but cannot be read as a `TABLE` | one `Record<TableKind, { extensions; readPage; readAll }>` in `tables.ts`; `RAW_DATA`, `DATA_EXTS` and `TABLE` derived from it |
| R21 | src/integrations/discord.ts:247 | clean code | M | Gateway opcodes as bare numbers (0, 1, 2, 6, 7, 9, 10, 11) in `frame` and `hello` | `const OP = { DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, RESUME: 6, RECONNECT: 7, INVALID_SESSION: 9, HELLO: 10, HEARTBEAT_ACK: 11 } as const` |
| R22 | src/integrations/discord.ts:299 | swallowed error | M | a handler's failure is dropped with no trace (also `slack_bot.ts:302`, and the socket `error` listeners at `discord.ts:216` and `slack_bot.ts:274`) | an injected `onError(error)` that the bridge logs |
| R23 | src/repo/undo.ts:63 | function shape | M | `keep(file, before?, replace = false)`: an optional positional Buffer plus a flag | `keep(file)` and `keepContent(file, before, { replaceKept })` |
| R24 | src/repo/checks.ts:437 | function shape | M | `run(repo, declared?, signal?, report?)`: three optional positionals | `run(repo, { declared, signal, report, before })` (with R3) |
| R25 | src/repo/git_guard.ts:75 | function shape | M | `parse` is 65 lines: two closures, four mutable flags, a 9-branch `if` chain | a small `CommandLexer` class with one method per token kind (quote, escape, comment, redirect, separator) |
| R26 | src/repo/git_guard.ts:43 | types | L | 13 `as string` casts (`:43`, `:100`, `:313`, `:344`, `:349`, `:362`, `:367`, `:370`, `:383`, `:419`, `:496`, `:498`, `:514`) that the `tsconfig` (no `noUncheckedIndexedAccess`) does not need | delete them |
| R27 | src/integrations/telegram.ts:26 | function shape | L | `call(method, wait = 30, params)`: a positional number before the object; callers write `call("getFile", 30, …)` | `call(method, params, { timeoutS })` |
| R28 | src/repo/worktree.ts:334 | OOP | L | `WorktreeError.output` is a mutable public field, set after construction | `constructor(message, { output })`, `readonly output` |
| R29 | src/repo/worktree.ts:834 | correctness | L | `commitAndPush` returns the commit `""` when `rev-parse` fails; `commitAll` (`:610`) throws on the same case | `const commit = await headOf(dir); if (commit === null) throw new WorktreeError(…)` |
| R30 | src/repo/worktree.ts:398 | function shape | L | `commitDirty(dir, message, signal?, token = "")`, `removeWorktree(repo, root, dir, branch?)` (`:852`) and `restoreWorktree(root, dir)` (`:774`) are positional, while their siblings take option objects | option objects, as in `mergeBase` |
| R31 | src/integrations/git_host.ts:376 | performance | L | the logs of up to 3 failed jobs are fetched one after another, each up to 20 s | `Promise.all` over `jobs.slice(0, LOGS)` |
| R32 | src/integrations/git_host.ts:351 | performance | L | `Buffer.concat` on every chunk copies up to 64 KiB each time, and the whole log is downloaded for its tail | keep chunks, trim by byte count, concat once; send `Range: bytes=-65536` where the host honours it |
| R33 | src/repo/checks.ts:283 | function shape | L | `load` is 50 lines: guard, read, parse, validate, assemble | `parseChecks(text): Checks` (pure, testable) plus a `load` that reads and guards |
| R34 | src/repo/checks.ts:503 | SOLID (D) | L | `answers` calls the global `fetch`; standards §3 D asks for an injected `fetchFn` | `serve(repo, staging, body, { signal, fetchFn })` |
| R35 | src/repo/browser.ts:20 | architecture | L | `LUXEBOTS_BROWSER` is read at module load in layer 5 | pass `channel` from the composition root: `Browser.open(url, shots, { channel, limit })` |
| R36 | src/repo/browser.ts:167 | function shape | L | `act(job, whole = false)`: a flag that picks between two answers | `act(job, { answer: "tree" \| "diff" })` |
| R37 | src/repo/browser.ts:211 | types | L | private `on` has no return type and a vague name | `actOnRef(input, action): Promise<string>` |
| R38 | src/integrations/git_host.ts:605 | magic value | L | `access_level >= 30` | `GITLAB_DEVELOPER_ACCESS = 30` |
| R39 | src/integrations/git_host.ts:521 | magic value | L | GitLab's pending merge statuses in an inline list | `GITLAB_MERGEABILITY_PENDING = new Set([...])` |
| R40 | src/integrations/git_host.ts:892 | types | L | `gitlabAccount` and `githubAccount` (`:899`) have no return type | `Promise<string>` |
| R41 | src/repo/checks.ts:151 | duplication | L | the plain-object check six times (systematic 6) | `isRecord(x: unknown): x is Json` in `std/compat.ts` |
| R42 | src/integrations/slack.ts:33 | duplication | L | the same three-character HTML escape as `telegram.ts:76` | one `escapeHtmlText` in `std/compat.ts` |
| R43 | src/integrations/slack_bot.ts:164 | duplication | L | `WebSocketLike` is identical in `discord.ts:95` | move it to `std/web_call.ts` |
| R44 | src/repo/history.ts:171 | duplication | L | three `git status --porcelain` readers with different flags (`worktree.ts:389`, `:637`), so a new folder counts as one file in one and as each file in the other | one `uncommittedFiles(dir)`; the count is its length, dirty means non-empty |
| R45 | src/repo/files.ts:32 | consistency | L | `.sort()` (UTF-16 order) where `files()` sorts `byCodePoint`: the order changes as soon as ignored data is merged in | `.sort(byCodePoint)` |
| R46 | src/repo/repo.ts:134 | performance | L | `Buffer.concat` copies the index and the diff (megabytes) only to append a NUL (and at `:136`) | `hash.update(part); hash.update(NUL)` |
| R47 | src/repo/history.ts:59 | performance | L | two `RegExp` objects built per ref, per call | two module constants `AHEAD`, `BEHIND` |
| R48 | src/repo/trust.ts:92 | performance | L | `why` reads and parses the trust file and hashes the checks file on every `checks.load`, which `chat/changes.ts:298` (`view`) runs on every Changes pane request | memoize by (size, mtime) of both files |
| R49 | src/repo/summary.ts:135 | performance | L | `statSync` on a request path; eviction at `:144` is FIFO and ignores hits | `await stat(at)`; delete and set on a hit (LRU) |
| R50 | src/repo/erd.ts:36 | performance | L | `others` (tables with a one-column key) is computed again for every column of every table | compute it once in `linksOf` |
| R51 | src/repo/repo.ts:214 | duplication | L | `SKIP.has(part) \|\| part === "site-packages"` twice (`:230`) | `isDependencyPath(file)` over one `DEPENDENCY_DIRS` set |
| R52 | src/repo/widgets.ts:334 | performance | L | on every output line, `order.includes` for each of 7 tools | append a tool to `order` where its `active` turns true |
| R53 | src/repo/branches.ts:110 | performance | L | `upstream` runs 2 config processes one after another, then `remote` | one `config --get-regexp ^branch\.<name>\.(remote\|merge)$` |
| R54 | src/integrations/slack_bot.ts:200 | function shape | L | the constructor takes 5 positionals, 3 of them optional (socket factory, timing, fetchFn); `discord.ts:138` likewise | `{ socket, timing, fetchFn }` options object |
| R55 | src/integrations/git_host.ts:1 | SRP | L | 1,156 lines: provider table, URL parsing, two adapters, CI log cleaning, fake | `git_host.ts` (types, `PROVIDERS`, `parseRemote`, `scrubToken`) plus one adapter file each in the next layer, and `fake_git_host.ts` |
| R56 | src/integrations/slack.ts:40 | magic value | L | `AbortSignal.timeout(20_000)`, while `std/web_call.ts` has `CALL_TIMEOUT_MS` | use `CALL_TIMEOUT_MS` |
| R57 | tests/layers.test.ts:64 | docs | L | `repo/summary.ts` is in `LAYERS` but missing from the map in `CLAUDE.md` (standards §2 asks for both) | add its line to the `repo/` map and to `core.md` |

## Renames
Note: `checks.ts` and `slack.ts` are imported as namespaces (`checks.load`, `checks.run`, `slack.post`), so their short exports read well at the call site and are left as they are. "exported" marks a name that other areas import.

| old | new | kind | where | why |
| --- | --- | --- | --- | --- |
| `files` | `listRepoFiles` | function (exported) | repo.ts:167 | collides with dozens of locals named `files`; says nothing of git or the walk |
| `git` | `gitOutput` | function (exported) | repo.ts:84 | names the tool, not the result |
| `gitRun` | `gitRead` | function (exported) | repo.ts:54 | it is the read runner; `runGit` beside it is the write runner |
| `query` | (deleted, see R1) / `gitQuery` | function (exported) | worktree.ts:217 | "query" says nothing of git |
| `runGit` | `gitWrite` | function (exported) | worktree.ts:296 | pairs with `gitRead` |
| `nulList` | `splitNul` | function | repo.ts:107 | says the operation |
| `SKIP` | `SKIPPED_DIRS` | constant | repo.ts:17 | what is skipped |
| `maps` | (deleted, R5) | variable | repo.ts:43 | |
| `tree` | `fileTreeText` | function (exported) | repo.ts:262 | returns text, not a tree |
| `mapOf` | `repoMap` | function (exported) | repo.ts:322 | |
| `q` | `query` | parameter | repo.ts:240 | |
| `want`, `inOrder`, `named` | `queryLetters`, `hasLettersInOrder`, `fileNameContainsQuery` | variable/function | repo.ts:243-252 | |
| `first` | `isTableOrNotebook` | function | repo.ts:216 | |
| `left` | `uncommittedFiles` | function (exported) | history.ts:171 | "left" reads as a direction |
| `leftDiff` | `uncommittedDiff` | function (exported) | history.ts:187 | |
| `Left` | `UncommittedFile[]` | type | history.ts:168 | |
| `refs` | `listRefs` | function (exported) | history.ts:27 | |
| `log` | `listCommits` | function (exported) | history.ts:90 | shadows `console.log` habits; vague |
| `commit` | `readCommit` | function (exported) | history.ts:149 | verb collides with git's commit |
| `OWN` | `FIRST_PARENT_DIFF_ARGS` | constant | history.ts:15 | |
| `filesOf` | `parseCommitFiles` | function (exported) | history.ts:117 | |
| `act` | `runGitAction` | function (exported) | branches.ts:318 | |
| `Repo` | `FolderGit` | class | branches.ts:72 | three different `Repo`s in this area |
| `Hosts` | `ConnectedHosts` | type | branches.ts:32 | clashes with `integrations/git_host.ts` `Hosts` |
| `on` | `currentBranch` | method | branches.ts:101 | |
| `reach` | `runSignedIn` | method | branches.ts:127 | |
| `join` | `commitOrTakeBack` | method | branches.ts:275 | |
| `known` | `assertRefExists` | method | branches.ts:96 | |
| `listed` | `namedFiles` | function | branches.ts:48 | |
| `short` | `shortRefName` | function | branches.ts:304 | |
| `go`, `sure` | `switchTo`, `evenIfUnmerged` | parameter | branches.ts:198, 209 | booleans say what is on |
| `ready` | `isWorktreeReady` | function (exported) | worktree.ts:170 | |
| `quiet` | `withPromptlessGit` | function | worktree.ts:191 | |
| `identity` | `identityFlags` | function (exported) | worktree.ts:378 | returns flags |
| `markedIn` | `filesWithConflictMarkers` | function (exported) | worktree.ts:370 | |
| `together` | `mergeTrees` | function | worktree.ts:695 | |
| `snapshot` | `snapshotCommit` | function | worktree.ts:670 | clashes with `Shadow.snapshot` |
| `objectOf` | `printedObjectId` | function | worktree.ts:643 | |
| `Apart` | `WorktreeSync` | type | worktree.ts:713 | |
| `o` | `sync` | parameter | worktree.ts:727, 760 | |
| `a`, `b` | `oursCommit`, `theirsCommit` | variable | worktree.ts:703-704 | |
| `Shadow` | `ShellChangeWatcher` | class (exported) | shadow.ts:148 | says what it does |
| `Repo` | `ShadowGit` | type | shadow.ts:75 | |
| `Diffed` | `ChangedBlob` | type | shadow.ts:69 | |
| `bytes` | `folderSize` | function | shadow.ts:116 | |
| `run` | `shadowGit` | function | shadow.ts:88 | |
| `win` | `window` | variable | shadow.ts:179 | |
| `run` | `runChecks` | function (exported) | checks.ts:437 | only if imported by name; fine as `checks.run` |
| `passed` | `passedChecks` | variable | checks.ts:60 | |
| `TAIL`, `OK_TAIL` | `FAILED_OUTPUT_CHARS`, `PASSED_OUTPUT_CHARS` | constant | checks.ts:61-62 | the unit is in the name |
| `dict` | `tomlTable` | function | checks.ts:151 | |
| `d`, `t`, `s` | `declared`, `checkTable`, `stagingTable` | variable | checks.ts:288, 297, 301 | |
| `s` | `staging` | parameter | checks.ts:520 | |
| `said`, `at` | `lastViewJson`, `lastToldAtS` | field | checks.ts:371-372 | |
| `prog` | `programPath` | variable | checks.ts:458 | |
| `Undo` | `TaskUndo` | class (exported) | undo.ts:29 | |
| `seal` | `recordAfterRun` | method | undo.ts:86 | |
| `stamp` | `changedContentKey` | method | undo.ts:164 | |
| `sides` | `beforeAndNow` | method | undo.ts:174 | |
| `compared` | `lineOpcodes` | function | undo.ts:272 | |
| `MATCHED`, `SETTLED` | `MAX_LINE_PAIRS`, `MTIME_SETTLE_MS` | constant | undo.ts:266, 295 | |
| `a`, `b` | `before`, `after` | variable | undo.ts:204-205 | |
| `why` | `refusal` | method (exported) | trust.ts:92 | |
| `now` | `checksFileHash` | method | trust.ts:82 | |
| `covers` | `guardCheckout` | method (exported) | trust.ts:64 | |
| `holds` | `whatTrustTurnsOn` | method (exported) | trust.ts:126 | |
| `ALSO` | `MAX_OTHER_CHECKOUT_HASHES` | constant | trust.ts:24 | |
| `dict`, `objectIn` | `asRecord`, `recordInFile` | function | trust.ts:41, 32 | |
| `Ask` | `SqliteRequest` / `PdfRequest` | type | sqlite.ts:35, pdf.ts:14 | |
| `asked` | `readInChild` | function | sqlite.ts:92 | |
| `read` | `answer` / `extractText` | function | sqlite.ts:142, pdf.ts:124 | |
| `page`, `printed` | `readPage`, `printAllRows` | function | sqlite.ts:174, 159 | |
| `NONE`, `LONGEST`, `MAGIC` | `NO_TABLES`, `MAX_CELL_CHARS`, `SQLITE_HEADER` | constant | sqlite.ts:47-49 | |
| `still` | `readImmutable` | variable | sqlite.ts:122 | |
| `Page` | `PageCollector` | class | tables.ts:33 | |
| `WIDE`, `STEP` | `MAX_PARQUET_COLUMNS`, `PARQUET_BATCH_ROWS` | constant | tables.ts:28-30 | |
| `moment`, `split` | `utcText`, `floorDivide` | function | tables.ts:151, 158 | |
| `Column`, `Range` | `ColumnTally`, `ValueRange` | class | summary.ts:32, 20 | |
| `known`, `KEPT` | `summaryCache`, `MAX_CACHED_SUMMARIES` | variable/constant | summary.ts:123-124 | |
| `MOSTLY`, `DIFFERENT` | `TYPED_SHARE`, `MAX_DISTINCT_TOTAL` | constant | summary.ts:11-13 | |
| `low`, `same`, `single`, `named`, `whole` | `lower`, `equalIgnoringCase`, `singular`, `referencedName`, `isIntegerType` | function | erd.ts:15-27 | |
| `MOST` | `MAX_DRAWN_COLUMNS` | constant | erd.ts:5 | |
| `cmds`, `subs` | `commands`, `substitutions` | field | git_guard.ts:19-21 | |
| `judge`, `judgeGit`, `judgeSub` | `refusalForCommand`, `refusalForGit`, `refusalForSubcommand` | function | git_guard.ts:492, 308, 293 | return a refusal |
| `dquote`, `closing` | `readDoubleQuoted`, `closingParenIndex` | function | git_guard.ts:35, 25 | |
| `cmd`, `at2`, `eval_` | `cmdExe`, `commandIndex`, `evalRunner` | variable | git_guard.ts:399-427 | |
| `fed` | `argsFromPipe` | parameter | git_guard.ts:308 | |
| `Tool` | `CliReader` | type | widgets.ts:20 | |
| `read` | `outputReader` | function | widgets.ts:298 | |
| `l` | `line` | parameter | widgets.ts:61 and others | |
| `on` | `actOnRef` | method | browser.ts:211 | |
| `snap`, `left`, `dir` | `lastTree`, `actionsLeft`, `shotsDir` | field | browser.ts:78-80 | |
| `LIMIT`, `PAGE` | `MAX_ACTIONS`, `MAX_TREE_CHARS` | constant | browser.ts:21-22 | |
| `args` | `stringArgsSchema` | function | browser.ts:54 | |
| `said` | `errorMessageOf` | function | git_host.ts:395 | |
| `call` | `callApi` | function | git_host.ts:294 | |
| `asObj`, `strOrNull`, `nestedStr`, `nestedNum` | `asObject`, `nonEmptyText`, `nestedText`, `nestedNumber` | function | git_host.ts:244-269 | abbreviations |
| `JsonObj` | `JsonObject` | type | git_host.ts:242 | |
| `mapMR`, `mapPR` | `toFeaturePR` | method | git_host.ts:446, 655 | one concept, one name |
| `toldJobs`, `LOGS` | `describeFailedJobs`, `MAX_TOLD_JOBS` | function/constant | git_host.ts:371, 337 | |
| `onLine` | `withLineLocation` | function | git_host.ts:278 | |
| `qs`, `p`, `d` | `query`, `pipeline`, `response` | variable | git_host.ts:468, 516 and others | |
| `stands` | `healthByNumber` | field | git_host.ts:980 | |
| `Bot` | `TelegramBot` | class (exported) | telegram.ts:12 | imported bare in `telegram_chat.ts` |
| `html` | `markdownToTelegramHtml` | function (exported) | telegram.ts:83 | |
| `W` | `WORD_CHAR` | constant | telegram.ts:65 | |
| `Web`, `Socket` | `SlackWeb`, `SlackSocket` | class (exported) | slack_bot.ts:56, 193 | imported bare in `slack_chat.ts` |
| `Rest`, `Gateway` | `DiscordRest`, `DiscordGateway` | class (exported) | discord.ts:37, 121 | |
| `LIMIT` | `MESSAGE_CHARS` | constant (exported) | slack_bot.ts:12, telegram.ts:10, discord.ts:15 | three values under one vague name |
| `p` | `frame` | variable | discord.ts:218 | |
| `Graph`, `Pair`, `coupled`, `parse` | `CochangeGraph`, `CochangePair`, `isCoupled`, `commitsPerFile` | class/type/function (exported) | cochange.ts:27, 19, 24, 62 | |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
| --- | --- | --- |
| src/repo/repo.ts:45 | a missing git stays null for the life of the process; installing git means a restart | `const gitLookup: { path: string \| null } \| undefined` plus a line in `docs/architecture/core.md` |
| src/repo/repo.ts:154 | `--deleted` is needed because git lists a file deleted by hand until it is committed | variable `deletedButIndexed` |
| src/repo/repo.ts:227 | `~$name.xlsx` is Excel's lock file | `const EXCEL_LOCK_PREFIX = "~$"` |
| src/repo/repo.ts:178, 188 | the walk copies `os.walk`: unreadable folder skipped, link to a folder listed but not followed | function `isLinkToFolder`; a test case in the walk test |
| src/repo/repo.ts:268 | the chain is the path, then every parent up to "." | helper `pathAndParents(file)` |
| src/repo/worktree.ts:43 | `core.quotepath=false` keeps non-ASCII names readable in git's output | named entry `UNQUOTED_PATHS` in the flags list |
| src/repo/worktree.ts:47 | `GCM_INTERACTIVE=never`: Git Credential Manager must never open a window | the key name already says it; one line in `core.md` "Security" |
| src/repo/worktree.ts:52 | hooks and fsmonitor are off by flags, not by `RISKY_KEYS`, so husky does not block | test `test_a_repo_hooksPath_does_not_stop_git`; line in `core.md` |
| src/repo/worktree.ts:678 | copying the repo's index means git re-reads only changed files | function `seedIndexFromRepo` |
| src/repo/worktree.ts:706 | `merge-tree` exit 1 means a conflict | `const MERGE_TREE_CONFLICT = 1` |
| src/repo/worktree.ts:746 | `git apply` is all or nothing and deliberately gets no signal: an abort halfway would leave files written | function `applyWhole(patch)` with no signal parameter; test of the conflict path |
| src/repo/worktree.ts:162 | (the `.ready` marker) a worktree without the marker may be half set up and may hold uncommitted agent work | `docs/architecture/orchestrator.md` line; type `WorktreeState = "absent" \| "half" \| "ready"` |
| src/repo/history.ts:196 | `diff --no-index` exit 1 means "they differ" | `const DIFF_DIFFERS = 1` |
| src/repo/history.ts:55 | a line without its last field is no whole record | `const FIELD_COUNT = fields.length` and `if (parts.length !== FIELD_COUNT) continue` |
| src/repo/history.ts:66 | `gone`: the upstream was deleted on the remote | `const UPSTREAM_GONE = "gone"` |
| src/repo/branches.ts:236 | `-m 1` picks what a merge brought in | `const MAINLINE_PARENT = ["-m", "1"]` |
| src/repo/branches.ts:266 | `commit --only` commits by name only files git already knows | method `stageNewFiles(files)` |
| src/repo/checks.ts:7-30 | the whole `checks.toml` schema with defaults | `docs/architecture/harness-loop.md` section, plus named defaults `DEFAULT_CHECK_TIMEOUT_S = 300`, `DEFAULT_STAGING_TIMEOUT_S = 60` |
| src/repo/checks.ts:59 | the reuse key is `[repo, name, argv]` and the value `(fingerprint, monotonic seconds, output)` | `type PassedCheck = { fingerprint: string; atS: number; output: string }` |
| src/repo/checks.ts:207 | `fnmatch` on "" only checks that the pattern compiles | `assertPatternCompiles(pattern)` |
| src/repo/checks.ts:433 | a pass counts for reuse only if the files did not change during the run | named step `filesUnchangedSince(before)`; existing test |
| src/repo/shadow.ts:36 | the empty tree id is SHA-1's; SHA-256 repos are not watched | `EMPTY_TREE_SHA1` |
| src/repo/shadow.ts:41 | ponytail: objects grow until 512 MB, then are deleted when no window is open | a line in `docs/architecture/harness-loop.md` |
| src/repo/shadow.ts:199-203 | a file's "before" comes from the owner's oldest open window | method `ownersOldestWindow(owner)`; test |
| src/repo/shadow.ts:304 | `add` exit 1 with an unreadable file is a partial success | `isPartialAdd(error)` |
| src/repo/undo.ts:294 | memo is skipped within 2 s of a write because same size and mtime can hide a rewrite | `MTIME_SETTLE_MS` (rename) |
| src/repo/undo.ts:298 | `LINE_END` is Python `splitlines()`'s set | `SPLITLINES_BREAKS` |
| src/repo/sqlite.ts:122 | byte 18 = 2 means WAL; without `-wal` nobody has it open | `WAL_VERSION_OFFSET = 18`, `WAL_MODE = 2`, `isClosedWalDatabase(head)` |
| src/repo/sqlite.ts:167 | `writeSync` keeps pace with the reader (backpressure) | `writeInStep(text)` |
| src/repo/sqlite.ts:178-179 | BigInts for numbers past 2^53; arrays because view columns can share a name | `preparedAsText(statement)` |
| src/repo/sqlite.ts:180 | ponytail: count and deep offsets walk the table | R16 cache; line in `docs/architecture/web-ui.md` |
| src/repo/tables.ts:77 | ponytail: CSV and sheet read from the start for each page | a line in `docs/architecture/web-ui.md` |
| src/repo/trust.ts:84 | the checks-file hash ignores line endings across checkouts | `checksHashIgnoringEol(file)` |
| src/repo/files.ts:56 | non-UTF-8 bytes would come back changed after a save | `isLosslessUtf8(bytes)` |
| src/repo/files.ts:183 | the file's usual ending is CRLF when most lines end so | `mostLinesEndCrlf(text)` |
| src/repo/browser.ts:93 | `ERR_BLOCKED_BY_CLIENT` is the origin gate, not an app error | `const ORIGIN_GATE_ERROR` |
| src/repo/git_guard.ts:72, 523 | ponytail: here-doc bodies read as commands; variables set in one command and used in the next are out of reach | `docs/architecture/core.md` "Security and injection review"; tests for both |
| src/integrations/git_host.ts:302 | `redirect: "error"` so the token never follows a redirect | named `TOKEN_SAFE_FETCH = { redirect: "error" }` |
| src/integrations/git_host.ts:517 | a pipeline is the PR's own if its sha matches or it is the merged-result ref | `isOwnPipeline(pipeline, mr)` |
| src/integrations/git_host.ts:746 | a workflow running for push and PR fails twice: only the newest counts | `newestRunPerWorkflow(runs)` |
| src/integrations/git_host.ts:758 | all-skipped or cancelled runs say nothing | `const SUCCESS = "success"` with `checksVerdict(runs)` |
| src/integrations/git_host.ts:365 | everything after the last `##[error]` is GitHub's cleanup | `GITHUB_ERROR_MARK` and `trimAfterLastError(lines)` |
| src/integrations/discord.ts:17-18 | close codes: fatal (bad token or intents) and not resumable | `CLOSE = { AUTH_FAILED: 4004, … }` |
| src/integrations/discord.ts:299 | a handler's failure must not drop the connection | `onError` (R22) |
| src/integrations/slack.ts:31 | escaping `& < >` stops `<!channel>` and fake links | `escapeSlackControl(text)` |
| src/integrations/telegram.ts:10 | 3500 leaves room under Telegram's 4096 after entity parsing | `TELEGRAM_HARD_LIMIT = 4096`, `MESSAGE_CHARS = 3500` |

## Performance candidates
| file:line | why hot | what is wasted | change | expected gain | risk |
| --- | --- | --- | --- | --- | --- |
| src/repo/repo.ts:240 | every composer `@` keystroke (`ui/routes/chat.ts:381`) | 2 git processes plus a sort of every repo file, per key | listing memoized per repo (TTL about 2 s, or cleared by `Changes`/`Shadow` events) | 0 processes on keys 2..n; tens of ms per key on Windows [INFERENCE] | a file created between keys can appear up to one TTL late |
| src/repo/files.ts:41 | every file open, table page, summary, SQLite read, `read_pdf` | 3 git processes per call (6 in `saveSource` and `renameFile`) | same memoized `shown(root)`; `readSource` returns its path | 3 to 6 processes per request | stale listing within the TTL (cleared on save, make, rename and delete) |
| src/repo/worktree.ts:308 | every mutating git call (commit, merge, push, worktree, `bringBack`, Git pane actions) | a synchronous `statSync` sweep of PATH × PATHEXT on the event loop | cached executable (repo.ts `gitExe`) | removes hundreds of sync stats per call on Windows [INFERENCE] | none; git found once, as `gitRun` already assumes |
| src/repo/checks.ts:443 | every developer turn end with checks (`turn_checks.ts:75`) | 2 extra fingerprints = 8 git processes plus a full read of untracked files | pass `before` from the caller | about 2/3 of the fingerprint cost per turn | none, the caller already has it |
| src/repo/repo.ts:138 | each fingerprint (turn start `developer.ts:486`, turn end, checks) | untracked files read whole into memory, one after another | `git hash-object --stdin-paths` in one process | bounded memory, parallel I/O inside git; fixes the over-2-GiB blind spot | a different digest (cache values change once) |
| src/repo/repo.ts:322 | each agent job (`orchestrator/runner.ts:693`) | a fingerprint (4 processes plus hashing) to guard a cheaper rebuild | drop the cache | 4 processes and all untracked reads per job | none |
| src/repo/worktree.ts:378 | each commit, merge, `commit-tree`; 3× in `bringBack`/`takeIn` | 2 sequential processes per call; up to 6 per operation | one `config --get-regexp`, once per operation | 5 processes per `bringBack` | none |
| src/integrations/git_host.ts:730 | every poll interval, per open PR | a duplicate `GET /pulls/N` (GitLab: `/merge_requests/N`) | return the PR with the health | 1 HTTP request per open PR per poll, and rate-limit budget | interface change, `FakeGitHost` updated |
| src/repo/sqlite.ts:92 | every page of a SQLite table in the Files pane | a Node start per page and `count(*)` per page | cache `total` by (file, mtime, table); a reader process kept per open file | page time drops to the query; process start-up saved [INFERENCE] | a long-lived child to stop on tab close or timeout |
| src/repo/undo.ts:42 | every write tool call (`keep`), Changes pane `view` (`diffs`, `changed`, `stamp`, `edited`) | manifest read and parsed on every call; full JSON rewrite per `keep` | manifest kept in memory, `writeJson` on change | removes N reads per view; atomic writes | must stay the only writer (it is) |
| src/repo/history.ts:220 | each file click in a commit | 2 `git log` processes (numstat of the whole commit) | `was` from the client | 2 processes per click | the client must send `was` |
| src/repo/history.ts:188 | each click on an uncommitted file | a full `status --untracked-files=all` | status of that path only | O(repo) to O(1) git work | none |
| src/repo/trust.ts:92 | each `checks.load` (Changes view, runner, service) | trust JSON read and checks file hashed each time | memoize by (size, mtime) | 2 sync reads and a SHA-256 per load | stale only if mtime and size do not move |
| src/repo/checks.ts:283 | Changes pane view (`chat/changes.ts:298`), describe, runner | sync read plus TOML parse per call | memoize by (path, size, mtime) | one parse per change of the file | same as above |
| src/repo/cochange.ts:99 | kept for the server's life | one graph per worktree `cwd`, never freed | LRU of a few entries | bounded memory | a re-parse after eviction |
| src/integrations/git_host.ts:376 | fix round after a red CI | up to 3 logs fetched one after another (20 s each worst case) | `Promise.all` | worst case 60 s to 20 s | three requests at once to the host |
| src/integrations/git_host.ts:351 | same | `Buffer.concat` per chunk; whole log downloaded | collect, trim, concat once; `Range` header | less copying and bandwidth | Range not honoured everywhere (fall back) |
| src/repo/repo.ts:134 | each fingerprint | copies of index and diff buffers to append a NUL | two `update` calls | MB-sized copies saved | none |
| src/repo/summary.ts:135 | each summary request | sync `statSync` | `await stat` | event loop not blocked | none |
| src/repo/widgets.ts:334 | each output line of a running check | 7 `includes` scans per line | push on activation | small, per line | none |
| src/repo/history.ts:59 | each Git pane refresh, per ref | 2 `RegExp` compiled per ref | module constants | small | none |
| src/repo/erd.ts:36 | ERD of a wide database | candidate tables recomputed per column | compute once | O(C·T·K) to O(T·K + C·T) | none |

## Keep
- `git_guard.ts`: pure, table-driven (`RUNNERS`, `CHECKED`, `READS`, `WRITES`). It finds git under wrappers, shells, `-EncodedCommand`, `find -exec` and substitutions, and refuses what it cannot read.
- `worktree.ts` hardening: `SAFE_GIT_FLAGS`, `RISKY_KEYS` with `assertRepoConfigSafe` before mutating calls, the token only in `GIT_CONFIG_*` env (`gitAuthEnv`), `quiet()` that only narrows `GIT_ALLOW_PROTOCOL`, `assertConfinedWorktreeDir`, the `.ready` marker beside the worktree, all-or-nothing `git apply` with no signal, base taken only from `refs/remotes/*`.
- `integrations/git_host.ts`: `PROVIDERS` as the one variant table, `scrubToken` covering raw, URL-encoded and Basic forms, `redirect: "error"` with the token, `logTail`'s manual redirect that drops the token, `FakeGitHost` beside the interface, `GitHostError`/`HostDown` as classes with `transient`.
- `shadow.ts`: a private `GIT_DIR`/index/object store over the repo's objects (the repo's git state is never touched), `GIT_ATTR_SOURCE` with the empty tree for byte-exact snapshots, one `cat-file --batch` for every blob, the `Lock` around the index.
- `branches.ts`: `LC_ALL=C` so refusals can be read, a merge or pick that conflicts is aborted whole, `--pathspec-from-file` for many files, nothing forced.
- Process-per-read in `sqlite.ts` and `pdf.ts`, so a read can be killed (`node:sqlite` cannot be interrupted); immutable open of a closed WAL database.
- `checks.ts` reuse of a passed check only when the fingerprint before equals the fingerprint after; `CheckJob` throttling to once a second.
- `undo.ts`: the memo signature with the settle window, the prefix/suffix fallback in `compared` for huge files, line endings counted apart.
- `files.ts`: a save that names the hash it was made from, `endedAs` keeping untouched line endings, delete to the Recycle Bin, a path never made where it would not be listed.
- `cochange.ts`: the merge walk in `Graph.pair`, renames followed, wide commits dropped, one parse per HEAD.
- `history.ts`: `isId`/`isRef` validation, `--` before paths, `--literal-pathspecs`, `--no-ext-diff --no-textconv`.
- `widgets.ts`: pure, one factory per CLI, `viewOf` for finished output.
- Slack and Discord share `std/web_call.ts` (`jsonCall`, `readCapped`, `backoff`); Slack downloads are limited to `files.slack.com`.
