# brains-engines

## Done

- `src/brains/brain.ts`: `ClippedText`, `ToolOutcome` and `toolResultInput`; `clipText` walks only the lines it keeps (B24); `ByModel` session rule in its own method; declared types and full names (B29 for the CLI engines).
- `src/brains/cli.ts`: `cliRoute`, `isFamilyModel`, `namedModel` give both providers one route (B28); `ProcessEnd` replaces three positional arguments of `Fold.finish`; `run` split into prompt, start, feed and finish; temp folder made and removed asynchronously (B27); only the tail of stderr is read (B26); every output line is scrubbed of the key before a fold sees it (B12).
- `src/brains/codex.ts`: `CodexFold`, `shows` table with one `ItemSeen` argument, phase passed as a phase (B52); command and MCP output no longer reaches the trace unscrubbed (B12).
- `src/brains/antigravity.ts`: `AgyFold` with an options object; step, error and answer handling split; agy output is scrubbed too (B12).
- `src/brains/meter.ts`: `DaySpend`, and `spend.json` is read through a checking reader.
- `src/brains/sessions.ts`: `JsonSessionStore` keeps the parsed file until its mtime or size changes, so a run no longer parses it twice (B3); entries are checked when read; writes use `writeJson`.
- `src/brains/claude_cli.ts`: the program is searched for once and kept, checked by one `isFile`, searched again when the file is gone or `PATH` or `LUXEBOTS_CLAUDE` changes (B1, F14); `view()` locates it once; `hostEnv()` (B46, this slice's share).
- `src/brains/auth.ts`: `loggedIn()` answers its cached value at once, refreshes in the background when stale and shares the check in flight (F2); the status output is read by `statusFrom`; `now` is injectable.
- `src/brains/claude_models.ts`: `choiceOf`, `KnownModels`, uses `hostEnv()`.
- Tests: no comments or short names, declared types; added: the program is searched once, a stale login answers at once with one shared check, the session store sees a later write, tool output with the key is scrubbed for both engines. The priced-run test of agy uses a longer fake key, because scrubbing a one-letter key now reaches its output lines.

## For the architecture docs

`brain.ts`
- `Brain` is the model provider behind an agent (Strategy); agents depend only on it, so a provider's SDK is loaded by the module that needs it and never by tests.
- `run` may resume `request.sessionId`, must return a session id, traces each visible step, and rejects with an abort error when the signal aborts.
- `UnsupportedRequestError` is a request a provider can never serve here; it is not retried.
- `Shaped` applies what a project decides for all its agents (an untrusted repo) and words the refusal for people.
- `ByModel`: a conversation never crosses providers; another provider's session id is dropped.
- A tool result keeps 40 lines or 8 KB in the log; a single longer line is cut inside.
- `costLine` rounds as Python does (an exact binary tie goes to the even digit). `RunCost.contextTokens` is the last call's prompt, what an editor shows as used.

`cli.ts`
- A command-line provider runs one program per request (Template Method). `Notes` names every `BrainRequest` field, so a new field does not compile until each engine says whether it honours it; the key order is the order in the prompt's note.
- `onDelivered` is covered by the `steers` note (the engine reads no message typed meanwhile), `onControl` by `subagents`; `readRoot` and `trusted` are refused outright; `mcp` is for Claude's agents only; `fork` is Claude Code's only; `tools` is null because the engine's sandbox is the limit and writers are refused.
- A stdin error is ignored because the exit code says why the program ended early.

`codex.ts`
- `openai.api_key`, when kept, is handed to the child as `CODEX_API_KEY` and wins over the CLI's ChatGPT sign-in (`~/.codex`, never read); an ambient key is never passed on.
- `exec resume` takes no `-s` or `-C`: the sandbox goes by `-c` and the folder by cwd. The user's `config.toml` is never read. The prompt goes on stdin because argv is short on Windows.
- An `error` event ("Reconnecting...") is not a failure; it is the message only when nothing better exists.
- No price is reported for a ChatGPT plan, and an API key's run is not priced yet (a price table per model once the key is used for more than reviews).

`antigravity.ts`
- agy runs headless and unmodified; luxebots never reads its OAuth token. Per-run settings deny every write, command, URL and MCP tool and reads of luxebots' home, and are never saved to the user's settings.
- `GEMINI_API_KEY` of the environment is removed; only the stored key is passed. Without one, agy uses its plan and reports no price.
- agy's highest effort is `high`. It reads no images.
- Prices are USD per 1M tokens from Google's model list of 2026-12. Cached prompt tokens are priced as input, so a cached run is overcounted.

`meter.ts`
- One meter per process: a quota limit one agent hits is known to all, and no run starts over the day's budget. Only a run that ended is paid for. An untraced run's quota reading is not heard. The day is the machine's local date.

`sessions.ts`
- `(channel, who)` maps to a provider session: a channel is a feature's or a chat's id, `who` a role or `department:<name>`.
- Keys of builds before sessions had names (`department:<name>[:<chat>]:tech-lead`) read as the chat's `department:<name>`.
- A session id with `:` belongs to another provider than Claude.
- Whole-file rewrite per set, no locking: move to SQLite if several processes write or sessions exceed a few thousand.

`claude_cli.ts`
- luxebots runs the machine's Claude Code, installs none; the only change it makes is `claude update`, when a human asks, with the owner's environment so the owner's update channel applies.
- `MIN_CLAUDE` is the release of the Agent SDK in use; raise them together.
- The native installer's `~/.local/bin` is tried because `PATH` may be older than the install. npm's Windows shim cannot be started by the SDK: the `claude.exe` beside it is used.
- The found program is kept: one installed earlier on the same `PATH` while the kept one still exists is used after a restart. A missing one is searched for at each use.
- The `stable` channel is compared because an install that updates itself is ahead of it. An update downloads hundreds of megabytes (15 min limit).
- `CLAUDECODE` is removed from the environment so a run inside Claude Code is not treated as nested.

`auth.ts`
- The identity is isolated by `CLAUDE_CONFIG_DIR`; host credential variables are blanked and the auto-updater is off.
- Exactly one of subscription or API key is in use; a key set by anyone (also `luxebots secret`) signs the subscription out, best effort. The key is read from the store at each use and kept in no field.
- `loggedIn` is cached for 30 s because every chat message asks and each ask runs the binary; after that the old answer is given while one check runs. A credential change drops the answer and any check in flight.
- The subscription sign-in happens in Claude Code's own window; luxebots sees neither code nor token.

`claude_models.ts`
- Asking starts a `claude` that gets no message, so it costs nothing; asked again after an hour, a new version, a sign-in or out, or on demand; a failure is not kept. It runs in the temp folder with no setting sources, so nothing of a project is read.
- Claude Code's `default` row is left out. Signed out, the version stands in the description before the price.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| src/brains/claude_models.ts | `view(again)` | `view()` and `refresh()` | method | flag argument (B51); used by `server/routes/machine.ts` |
| src/brains/meter.ts | `heard` / `paid` / `over` | `recordQuota` / `addSpend` / `budgetRefusal` | method | say what they do |
| src/brains/claude_cli.ts | `bin` | `programPath` | method | says what it returns |
| src/brains/sessions.ts | `who` / `open` | `role` / `openRoles` | parameter / method | `open` reads as a command |

## Needed elsewhere

| file | what | why |
|---|---|---|
| src/brains/claude.ts, claude_values or its owner | use `hostEnv()` of `claude_cli.ts` for the `CLAUDECODE` removal | B46: one copy |
| src/brains/claude_trace.ts | use `toolResultInput` of `brain.ts` | B29 |
| src/server/routes/chat.ts | await `cli.view()` and `loggedIn()` together; warm `loggedIn` after listen | F19 |
| CLAUDE.md | add `brains/claude_models.ts` to the map and layers; say the CLI is found once and `loggedIn` is stale-while-revalidate | B55 |

## New modules

None.

## Not done

- B4 / F21 (the cost ledger), B2 (live text), B11, B20, B21: in `claude.ts` and `claude_trace.ts`, not this slice.
- B14 (checked readers of structured output): in `agents/` and `reports/`; the CLI folds only parse JSON.
- B50 (`isSettingKey` around `secrets.set`): needs the change's origin in `core/secrets.ts`.
- B40 (`Secrets.in` and `new ClaudeCli` as defaults in `ClaudeAuth`): the composition root and test helpers rely on them.
- B51: see the proposed names.
- The CLI engines still write their schema and images with `writeFileSync` while building argv (small files; `plan` is synchronous).
- The events of Codex and agy are still cast from parsed JSON in `parseEvent`, the one cast at the program boundary; each field is read with a fallback.

## Checks

From the checkout root, F = the files of `slices/brains-engines.txt`:

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write $F`, `npx biome lint $F`: nothing reported.
- `node tests/support/standards.ts $F`: `0 comments, 0 short names`.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts <the 9 test files>`: 35 pass, 0 fail; after the last edit to `cli.ts`, antigravity, cli_brain and codex again: 17 pass, 0 fail.
- Other slices' tests (auth, trace, trace_blocks, status_command, settings_api, trust, claude, lobby, watchdog, fork, layers, export, secrets_reload): pass. `runner.test.ts`: its two tests that timed out under parallel load passed when run alone.
