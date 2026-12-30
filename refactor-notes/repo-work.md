# Slice repo-work

## Done
- `repo/repo.ts`: R1 (every read runs with `SAFE_GIT_FLAGS`, now defined and exported here; the fingerprint diff also takes `--no-textconv`), R4 (untracked files are streamed, 16 at once; same digest), R5 (map cache and its fingerprint gone), R7/R6-search (the `@` listing is kept 2 s while the query only narrows; `forgetFileList`), R46, R51; `gitExecutable()` exported (R2 half); `tree` split into folder index, depth and lines.
- `repo/checks.ts`: R33 (`parseChecks` and one reader per table), parsed file reused while its text is the same, passed checks bounded (R15), `runChecks` takes an optional `{ before }` (R3 half), `shlexSplit` and `runChecks` split.
- `repo/widgets.ts`: one `CliReader` class per tool and `CommandOutput` for the merged view.
- `repo/browser.ts`: playwright-core loaded on first `open` (F16), `LUXEBOTS_BROWSER` read there (R35), `act({ job, answer })` (R36), `actOnRef` (R37), tool list in three groups.
- `repo/undo.ts`: R9 (manifest written with `writeJson`, parsed again only when its stat changes), F12 (file hashes kept by stat once settled; a Reject still hashes afresh), diff hunks split into named steps.
- `repo/shadow.ts`: uses the cached git executable; `find` split; no positional `force` flag.
- `repo/git_guard.ts`: R25 (`CommandLexer`), R26, judge functions split and renamed `refusalFor…`.
- `repo/trust.ts`: R48 (record parsed again only when its stat changes), `holds` split.
- `repo/cochange.ts`: graphs bounded to 8 (R15); `commitsPerFile` no longer exported.
- `repo/cache.ts` (new): `stampOf`, `setBounded`, `CachedJsonFile`.
- Tests: comments became assertion messages or went; names and types; new steps for the kept search listing, a repo's `core.fsmonitor` not running, and `{ before }`.

## For the architecture docs
- `repo/repo`: git is looked up once per process; a missing git stays missing until a restart.
- `repo/repo`: hooks, fsmonitor and the `ext::` transport are turned off by flags on every git call, so a repo's own `core.hooksPath` (husky) does not stop git; `core.quotepath=false` keeps non-ASCII names readable. A repo's `filter.*` clean commands can still run on a read (only `worktree.ts` refuses risky config, before it writes).
- `repo/repo`: the fingerprint covers HEAD, the index, tracked changes and every untracked, not ignored file (name and bytes). `ls-files --cached` still lists a file deleted by hand, hence the second `--deleted` listing. The walk outside git skips an unreadable folder and lists but never follows a link to a folder. `~$name.xlsx` is Excel's lock file.
- `repo/repo`: the `@` listing is kept only while the composer's query narrows, for 2 s.
- `repo/checks`: the `checks.toml` schema belongs in `harness-loop.md`:
  `auto_approve_change = false`; `[checks.<name>]` `run` (string or list), `timeout` (s, 300); `[staging]` `run`, `url` (QA's browser stays on its origin), `timeout` (s, 60), `env`; `[flows.<name>]` (`/flow <name> <request>`; `default` replaces the built-in) `about`, `steps` of spec, plan, code, qa, security (in that order; plan and code stay), `gates` of spec, plan, change, bugs, done (done stays); `[change_gate]` `paths` (a bare name: anywhere), `max_files`; `[git]` `base`, `remote`, `draft`, `labels`, `setup`, `setup_timeout` (s, 300). A command runs without a shell from the repo root (no pipes, no `&&`): a program path inside the repo, or a name on PATH.
- `repo/checks`: a pass is reused for an hour on the same fingerprint (packages or a database may still change), and only if the files did not change during the run. A caller that passes `before` must have taken it just before the call: one taken before a wait for a human can reuse a pass for files changed since.
- `repo/checks`: the checks file is refused (`guard`) until its human trusts the repo, because every line of it is a command or decides where a human signs.
- `repo/undo`: writes through Claude Code's file tools (PreToolUse) and an editor's tools are kept before they happen; a shell command's changes are handed in afterwards with the content from before (`shadow.ts`). A file written within the last 2 s is never memoized (same size and time can hide a rewrite). Past 25,000,000 line pairs only the common head and tail are matched. Lines break as Python's `splitlines`.
- `repo/shadow`: snapshots use a private git dir, index and object store over the repo's objects; only `info/exclude` and the objects are read from the repo's `.git`. Attributes come from the empty tree and `core.autocrlf` is off, so bytes go in unchanged. Ignored files, symlinks, submodules and SHA-256 repos are not watched; git 2.40 is the first with `GIT_ATTR_SOURCE`. Messages are forced to English (`LC_ALL=C`) because the "could not read a file" case is recognised by its text. A file's "before" comes from its chat's oldest open window.
- `repo/shadow`: the objects only grow; past 512 MB they are deleted once no window is open (looked at on the first window, every 50 snapshots, and at a turn's end). Upgrade path: a real prune.
- `repo/git_guard` (`core.md` security): pure, asked before each shell call; limits: a here-document body is read as commands; a program the agent writes and runs, or a variable set in one command and used in the next, is out of reach (the sandbox and prefix rules are the other layers).
- `repo/trust`: the record lives in the project's state, never in the repo; trust is for the checks file as read (hash, line endings ignored); approved edits from other checkouts are kept (newest 20). No file: always trusted (a company server's project).
- `repo/cochange`: coupled = at least 3 shared commits and at least half of those that touched either; commits over 30 files are ignored; renames followed; last 2000 commits, once per HEAD.
- `repo/browser`: one origin only; page text is untrusted and fenced; `ERR_BLOCKED_BY_CLIENT` is the origin gate, not an app error; a page is read once two looks 150 ms apart agree.
- `repo/widgets`: pure; a last line without a newline is not read by a CLI's rules.

## Proposed for shared names
| file | old | new | kind | why |
| --- | --- | --- | --- | --- |
| repo/trust | `Trust.on` | `isTrusted` | getter | the one name `standards.ts` still flags; used by other slices |
| repo/trust | `set(on)`, `why`, `covers`, `holds` | `grant()`/`revoke()`, `refusal`, `guardCheckout`, `whatTrustTurnsOn` | methods | no bare boolean; say what they do |
| repo/repo | `files`, `git`, `gitRun`, `tree`, `mapOf` | `listRepoFiles`, `gitOutput`, `gitRead`, `fileTreeText`, `repoMap` | functions | vague names |
| repo/repo | `safeRemote`, `safeRef`, `RAW_DATA` | `isSafeRemote`, `isSafeRef`, `DATA_FILE_NAME` | functions, const | questions start with is |
| repo/checks | `Checks.commands` tuple `[argv, timeout]` | `{ argv, timeoutS }` | type | no tuple |
| repo/checks | `runChecks(repo, declared, signal, report, options)` | `runChecks(repo, { declared, signal, report, before })` | function | R24 |
| repo/checks | `guard` registry and `load(repo)` | `load(repo, { refusal })` | function | R10 temporal coupling |
| repo/checks | `program`, `Staging.timeout`, `GitDecl.setupTimeout` | `executableOf`, `timeoutS`, `setupTimeoutS` | names | units |
| repo/undo | `Undo`, `seal`, `stamp`, `keep(file, before, replace)` | `TaskUndo`, `recordAfterRun`, `changedContentKey`, `keepContent(file, before, { replaceKept })` | class, methods | R23 |
| repo/cochange | `Graph`, `coupled`, `files` | `CochangeGraph`, `isCoupled`, `knownFiles` | names | say the domain |
| std/proc | `outputFile()` inline return type | exported `OutputFile` | type | `checks.ts` has to write `ReturnType<typeof outputFile>` |

## Needed elsewhere
| file | what | why |
| --- | --- | --- |
| repo/worktree.ts | delete its `SAFE_GIT_FLAGS` and `NO_HOOKS`, import `SAFE_GIT_FLAGS` from `repo.ts`; `query` becomes `git`; `runGit` uses `gitExecutable()` | one home for the flags (R1, R2, R11) |
| repo/files.ts | call `forgetFileList(root)` after save, make, rename and delete (and, if wanted, ask for a cached `shown(root)`) | a new file shows in `@` at once (R6 is not done for `files.ts`) |
| chat/turn_checks.ts, chat/developer.ts, orchestrator | pass `{ before }` (the fingerprint just taken) through to `runChecks` | R3: until then a turn end still computes it three times |

## New modules
| path | layer | what it holds |
| --- | --- | --- |
| repo/cache.ts | with `repo/repo`'s imports: a layer before `repo/repo` and `repo/undo` (it imports only `std/compat`), e.g. layer 2 | `stampOf`, `setBounded`, `CachedJsonFile` |

## Not done
- `Trust.on` keeps its name (used outside), so `standards.ts` reports it.
- R10, R24, R23, R34 (`fetch` injected in `serve`), R41 (`isRecord` belongs in `std/compat`): need signatures or files other slices use.
- R52: the seven-entry `includes` per output line is left; nothing to gain.
- R16-R20, R28-R30: not files of this slice.
- F13 (shadow snapshot flags): the audit asks to measure first.
- A repo's `filter.*` commands on read-only git calls: refusing them needs `assertRepoConfigSafe` on the read path (worktree.ts).
- No test for an untracked file over 2 GiB: it would take far more than seconds.

## Checks
From the checkout root, on the final code (`S` = the files of `audit-report/slices/repo-work.txt`):
- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write $S src/repo/cache.ts` and `npx biome lint` on the same: no fixes, nothing reported.
- `node tests/support/standards.ts @../../audit-report/slices/repo-work.txt`: 0 comments, 1 short name (`repo/trust.ts` `on`, a public name other slices use); `src/repo/cache.ts`: clean.
- `node --test --test-concurrency=2 --import ./tests/support/setup.ts` on the ten test files of the slice plus `chat_ui` and `code_api`: 38 of 38 pass.
- Importer tests of other slices (`checks_gates`, `jobs`, `conductor`, `lobby_seats`, `orchestrator_git`): pass; `orchestrator_lobby` may not have finished in that run.
- `autoresearch.test.ts` (4 of 4) and `browser_qa.test.ts` (2 of 2), each run alone on a quiet machine, pass. Their earlier failures came from an overloaded machine.
