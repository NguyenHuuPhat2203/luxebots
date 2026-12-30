## Done

- `BrainRequest` grouping (F6): top level `systemPrompt, instruction, cwd, model, effort, images, outputSchema, claudeCode`; groups `session` (sessionId, fork, cacheTtl, stateless), `limits` (maxCalls, maxBudgetUsd), `access` (tools, functions, subagents, sandbox, readRoot, trusted, approval, canUseTool, mcp), `hooks` (afterEdits, beforeWrite, beforeStop, web, watchShell), `live` (liveText, steers, onDelivered, onControl). `newBrainRequest` still takes the flat `BrainRequestFields`.
- `BrainRequest.liveText` (B2): default false; `claude.ts` passes it to `includePartialMessages`; `Agent.liveText` is true, false for router, watchdog and answer check.
- `BrainRequest.stateless` (F21): the Claude cost ledger skips such runs; set by stateless agents, retro, routines and the inbox summaries.
- `writtenPaths` and `BUILTIN_WRITERS` in `core/domain.ts` (B9, B10): used by `agents.ts`, `claude_hooks.ts`, `claude.ts`; `writtenFileOf`, `BUILTIN_WRITER_TOOLS` deleted.
- `ShellWatch.before(id, { isBackground })`, `after(id, { ended })`; `beforeStop({ wroteFile, said })` (`StopContext`), also `turnChecks`.
- `describeForHumans` writes `yes`/`no`.
- `fnmatch(name, pattern, { ignoreCase })`; `gateOfKey` returns `GateOfTask | null`; `Flow.steps`/`gates` are `Step[]`/`Gate[]`; `TOKEN_PREFIXES`, `redactTokens` moved to `std/redact.ts`.
- `wire.ts`: `TraceKind`, `TurnEnding`, `RunState` (replaces `chat/turns` `TurnEnding`, `changes` `TurnEnd`, `fleet` `SubagentStanding`, `ui/types` `RunState`; `dock` `Ended = TurnEnding | "unseen"`), `ChangeSummary` + `ChangedFile`, `Question` (moved from domain), `Mode` (from `message_routing` and `ui/types`), `Chat` -> `ChatListing`.
- `Settings.setRoleModel(name, { model, effort })`; `GitConfig.status({ remoteUrl, botOn })`; `Users.add(name, { admin })`; `Secrets.list()` is `SecretRow[]` (cli's local alias gone).
- `Settings` caching by mtime and size (F9): already in place from wave 1.
- `Slots.run(task, { signal, beforeWait, isUrgent })`; `SequenceMatcher.edits()` returning `Edit`, `{ isAutojunk }`; `proc.OutputFile` exported and used by `repo/checks.ts`.
- `compat.ts`: `writeTextAtomic` (used by `writeJson` and `notes_journal.ts`, notes are now written atomically), `isRecord`, `getOrCreate` (turns, copies, fleet, follow_up_queue), `listFiles` (copies, data_guard, branches), `compactNumber` replaces `pyG`.
- Deleted `pyG`, `pyDumps`, `pyRepr`, `pyReprJson`, `pyType`, `MissingKeyError`; `toInteger` and the memory tools say `not a whole number: "x"`, `expected a whole number, not …`, `expected a list, not …`.
- One kebab-case pattern `KEBAB_NAME` (F15) in domain: skill writer, memory entities, browser screenshot names.
- `users.ts` uses `stored_files.fileStamp` and `isRecord`.

## Not done

- `fenceUntrusted` to `agents/agents.ts`: `repo/browser.ts` (layer 5) calls it and may not import `agents` (layer 10). It stays in `core/domain.ts`.
- `channel: string`, `role: string` as `ChannelId`, `Role`: hundreds of declarations in every area, and `wire.ts` may not import `Role`; not in the priority list, no defect behind it.
- `…At` fields with `UnixSeconds`, `TaskSummary.status` `"gate"`: kept by decision.
- Splitting `compat.ts`: the integrator does it. `std/stored_files.isJsonObject` duplicates `compat.isRecord` (same layer, neither may import the other): merge them there.
- `sleepQuietly`: the row says unchanged.
- Kept-on-disk rows (`Verified.shot`, `"ask"`, `task`, `add`/`del`, `FigureMark`, `NoteVersion.n`): fenced.
- One feature-id pattern (second half of F15): `ship.FEATURE_ID` (any safe id) and `entities.FEATURE_REFERENCE` (8 hex) accept different things; merging would change behaviour.
- `prLabel`/`prRef` into core: the words live in `integrations/git_contract.ts`, not a core or std file.
- `UiLog.append`: server area. Roster caching: already by stamp, and `agents/` is not mine. `brains/sessions.ts`, `repo/trust.ts` using `stored_files`: their areas. `mail/oauth.isRecord` -> compat: mail's file.
- core-stores F11, F34, F46, F48, F55, `openDatabase`; hot-paths F27 (std): left for the reason already recorded.

## For the architecture docs

- A brain request is grouped by concern (`session`, `limits`, `access`, `hooks`, `live`); `newBrainRequest` takes it flat.
- A provider streams partial text only for a run whose text a human watches (`live.liveText`): not the router, watchdog, answer check, routines, retro, inbox summaries or compaction.
- A run whose session is never resumed (`session.stateless`) is not kept in the cost ledger.
- `core/wire.ts` holds `Mode`, `Question`, `RunState`, `TurnEnding`, `TraceKind`, `ChangeSummary`, `ChatListing`.
- Event payloads in `events.db` are written by `JSON.stringify` (no spaces after `,` and `:`); old rows read the same. Prompts render Maps as objects (`slips.promptJson`).
- A value shown to a human says `yes`/`no`; a non-string shown as text is JSON.

## New modules

None.

## Checks

- `npx tsc --noEmit -p .`, `cd ui && npx tsc --noEmit`: clean.
- `npx biome lint` on every changed file: clean. `node tests/support/standards.ts` on them: 0 comments, 0 short names.
- `node --test` one file at a time, every changed test file and the covering ones (about 90 files, `layers` included): all pass. `runner.test.ts` failed once on the order of two parallel agents' sessions and passed on the three later runs.
