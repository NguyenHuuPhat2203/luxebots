# core-stores

## Done
- `src/core/secrets.ts`: entry, data and row parsers are pure functions; key probes take a named `KeyProbe`; `SecretInfo` replaced by the wire `SecretRow` (F9); `errorText` (F53).
- `src/core/secrets_migration.ts`: one finder per old place, a table of inbox fields, named steps (rename store names, find, mark unreadable, back up, store, strip); old files are rewritten with `writeJson` and mode 0600 (F3); local `Json` type and hand parse removed (F32, F33).
- `src/core/settings.ts`: one parser per section; the parsed file is kept by its mtime and size (F2/F22, F43). Performance: no read or parse per getter.
- `src/core/git_config.ts`: file, host and poll parsers outside the class; host status split from host error.
- `src/core/uilog.ts`: INSERT and newest-first SELECT prepared once; `JSON.stringify`; WAL, `synchronous = NORMAL`, 5 s busy timeout (F1); chat summaries built at the first `chats()` and kept up to date by `append`, `clear` and `fork` (F5/F8); `said`, `recent`, `lastSlip` iterate (F14/F23); `fork` in one transaction (F15); `feature_id` shim removed; `Role.ROUTER` (F47).
- `src/core/notes_journal.ts`: versions indexed by note name (the lookup half of F11); one `orNullWhenMissing` for ENOENT (F34 in this file).
- `src/core/mcp.ts`: server parsing and launch building are functions over checked values.
- `src/core/field_names_migration.ts` and its test: unchanged.
- Tests: names, types, comments; new cases for the settings cache after an edit by another writer, and for the chat list after append, fork and clear against a reopened log.

## For the architecture docs
### core/secrets
- Secrets are plain JSON with mode 0600 inside the home `sealHome` closes to other accounts; nothing is encrypted. The file tools deny agents the home.
- A Claude subscription login is not in the store: Claude Code keeps it in `<home>/claude`; the account card lists it read-only.
- A name is `<area>.<key>`, plus `:<scope>` for those that exist once per something. `KNOWN` is the one table of names, labels, where to set them and how they are checked. A key probe never echoes the key.
- `get` answers from a cache dropped when the file's mtime or size changes; `refresh` is what tells `on` listeners, whoever wrote the file. A failing listener stops neither the write nor the other listeners; its error holds no secret.
- Known ceiling: no lock between processes (server and `luxebots secret`); two writes in the same instant lose one.
- `redactable` is for the export redactor only; `get` values are read where used, never kept in a field.
### core/secrets_migration
- Runs on each start before anything reads a credential. Expand/contract: copies into `<home>/pre-secrets/<time>/`, then the store, then the old files lose their secrets; a rollback puts the files back and runs the previous version, which ignores `secrets.json`. Idempotent. The first place holding a name gives its value.
- An unreadable value (sealed for another OS user) is reported once, marked for the card, and its file left alone.
- Old places: `anthropic_api_key`, `gemini_api_key` (sealed), `.env` (`GEMINI_API_KEY`, read only when no sealed key is kept; the file goes since nothing reads it), tokens in `git.json`, `telegram.json`, `discord.json`, `slack.json`, the Gmail client secret, Slack webhook and MCP headers/environment of `inbox.json`, the sealed caches `outlook.token`, `gmail.token`, `inbox.token` (Outlook's while `inbox.json` had the one-mailbox shape), and each routine's webhook. The store's own old names (`RENAMED`) move first.
### core/settings
- Precedence when a role is spawned: `settings.json` over the model picked for the feature or chat.
- Three legacy shapes are still read: roles beside the switches (so none could be named `cache`, `flows`, `approval`), `flows.on` as the text "true", approval mode `write` for `exec`.
- Flows are off unless saved on. `parallel`, `cost`, `daily` hold positive numbers only.
### core/git_config
- A host token lives in the secret store, is checked against its host before it is saved, is read at each use and is shown by nothing; it leaves only as what a push signs in with. A host kept over plain http is never given its token.
### core/uilog
- The UI log is what humans saw, never replayed into state. The column is still `feature_id` (the channel's first name) so an older build reads the file.
- Lobby chats are channel "" or one with ':'; a feature's channel is a bare id. `project` lines of older builds say nothing and are skipped.
- A chat's title is its first human line (or its fork's title), else what its first attached file was; a fork's copied lines are older than its first, so `updated` is the maximum `at`.
- `chats()` keeps summaries in memory: it assumes one `UiLog` writes the log table of a project (one app per home).
- Asks logged before slips had kinds read as gates, and a gate's key is rebuilt from gate and task.
- `said` is the owner's words only (not notes, agent lines, members or guests): a `said` fact may quote it, and pages may be opened at its addresses. `find` likewise leaves members and guests out.
- Search skips streaming deltas, thinking, quota lines and `/search` answers (else the next search finds them first).
- Known ceilings: `search` and `find` scan newest-first until the limit (SQLite FTS5 when logs get big); a fork's copied results keep their cost, so its cost counts what it inherited.
### core/notes_journal
- Every version of a note is kept outside the notes folder so agents never read it, 50 per note, so a note rewritten on every run does not grow the journal for good. A line that does not parse is dropped. A change not made through the journal is recorded before a write checks its base hash.
- Known ceiling: an edit that keeps both mtime and size is missed.
### core/mcp
- `mcp.json` is read at each use, so a change applies to the next run. Headers and environments are one secret per server and never reach the file, `status` or an error. At most 100 servers (MausBot's limit per bot). `luxebots` is the harness's own server name.

## Proposed for shared names
| file | old | new | kind | why |
|---|---|---|---|---|
| core/secrets.ts | `Secrets.in` | `inHome` | method | two letters; `standards.ts` reports it |
| core/secrets.ts | `Secrets.on` | `onChange` | method | two letters; `standards.ts` reports it |
| core/uilog.ts | `UiLog.at` | `messageAt` | method | two letters; `standards.ts` reports it |
| core/secrets.ts | `known` | `knownOrThrow` | method | says it throws |
| core/settings.ts | `Settings.set(name, model, effort)` | `setRoleModel(name, { model, effort })` | method | F42 |
| core/git_config.ts | `status(remoteUrl, bot)` | `status({ remoteUrl, botOn })` | method | F39 |
| core/mcp.ts | `secretOf` | `secretNameOf` | function | it returns a name |
| core/notes_journal.ts | `OUTSIDE`, `hash` | `CHANGED_OUTSIDE`, `noteHash` | constant, function | meaning |

## Needed elsewhere
| file | what | why |
|---|---|---|
| tests/slips.test.ts | in `test_slips_logged_before_kinds_...` log the two old asks with `channel: "f1"` instead of `feature_id: "f1"` | fails now: the `feature_id` shim was removed as assigned; `migrateFieldNames` converts such rows (covered in `tests/field_names_migration.test.ts`) |
| tests/layers.test.ts | register `std/stored_files` | new module |
| CLAUDE.md, docs | map line for `std/stored_files` | new module |
| std/compat.ts | `writeTextAtomic`, used by `writeJson` and `notes_journal.ts` | F35 |
| brains/sessions.ts, repo/trust.ts, core/users.ts | use `std/stored_files.fileStamp` and guards | same rule in one place |

## New modules
| path | layer | what it holds |
|---|---|---|
| src/std/stored_files.ts | 1 (`std`) | `JsonObject`, `isJsonObject`, `isStringMap`, `isMissingFile`, `fileStamp`; imports only `node:fs` |

## Not done
- The three short names `in`, `on`, `at`: public members other slices call (see the table).
- F11, compaction only past 2x50: `tests/notes_journal.test.ts` pins a file of 50 lines after 55 versions; a note over the cap still rewrites the journal.
- F46, one-time migration of old `ask` rows: the per-read fill-in stays; `tests/slips.test.ts` appends such rows after open, so an open-time update would not reach them.
- F48 (`ChatIndex` split): `find`, `search`, `chats`, `title` are public on `UiLog`, so a split would add a forwarding facade.
- F34 (hot-paths, secrets migration mark) and F55 (move `GitConfig` to `integrations/`): severity L, the latter touches other slices.
- `openDatabase` in `std` (hot-paths systematic 1): only the UI log's pragmas are set here; WAL is persistent per file, so the other stores of `events.db` get it too, with their own `synchronous` level.

## Checks
Run from the checkout root, last pass:
- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write <slice files> src/std/stored_files.ts`, then `npx biome lint` on the same: nothing reported.
- `node tests/support/standards.ts @../../audit-report/slices/core-stores.txt src/std/stored_files.ts`: 0 comments, 3 short names (`Secrets.in`, `Secrets.on`, `UiLog.at`, public and used by other slices).
- `node --test --test-timeout=600000 --import ./tests/support/setup.ts <file>`, one by one, the 7 test files of the slice: 27 pass, 0 fail.
- Other slices' tests, run earlier on a loaded machine: `mcp`, `chat_search`, `commands`, `projects`, `inbox`, `routines`, `export`, `auth`, `chat_ui`, `image_only`, `cli`, `connections`, `orchestrator`, `fork`, `memory_api` pass. `slips` fails one test (see Needed elsewhere) and `layers` one (new module not registered). To verify at the join: `orchestrator_git` had 2 failures of 13 (`ship_failed` for `waiting_merge` at line 580; `halted` for `done_gate` in the failing-git-setup test) and `tui` failed as a whole file after 96 s with no assertion shown; neither cause was investigated, so load is not ruled in or out. `copies` did not finish (one of its tests passed alone, as it did on the unchanged code).
- `tests/support/bench.ts`: not run, the integrator runs it at the join.
