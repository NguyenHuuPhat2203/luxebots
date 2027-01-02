# Wave 2: brains

## Done

- `sdkServer` positionals: `sdkServer(functions, { beforeWrite, watch, ask })`.
- `ClaudeModels.view(askAnew)` flag: `view()` and `refresh()`.
- `hostEnv()` (B46): `claude.ts` uses the one of `claude_cli.ts`.
- `toolResultInput` (B29): used by `claude_trace.ts` too.
- `clipText` (B24), cached search for the program (B1), bounded cost ledger (B4): done in wave 1, nothing left.
- `persona()` tuple (B53): `Persona { name, prompt }`.
- Roster files cached by modification time (F10): done in wave 1, nothing left.
- Alias `export { IT_DEPARTMENT as IT }`: deleted; every user imports `IT_DEPARTMENT`.
- `splitWhen` tuple: `{ when, rest }`.
- `Retro.decisions/proposal/request` (B38): take a number; `/retro apply` parses it and words a non-number with `noSuchProposal`.
- `RoutingDecision.flow`: `RouterFlow` (`"none" | "start" | "decide"`).
- `Secrets` default built inside `Routines` and `ClaudeAuth` (B40): `secrets` is a required option of both.
- `SessionStore` parameter `who`: `role`.
- `sessions.ts` uses `std/stored_files` (`fileStamp`, `isJsonObject`).
- One read of the sessions for `GET /api/features`: `SessionStore.snapshot()`; `Orchestrator.session()` is now `sessionSnapshot()`.
- Saved skill names are loadable (B16): the claude options test writes its skill with `skillWriter`.
- `recordPlan(featureId, { id, role, files }[])` (F22), `chatAnswered({ chat, change, verdict, reason, files })` (F50), `memoryTools(agents, who, { canWrite, told })` (F49), `recall(who, { query, about, retired })`.
- One skill-name and feature-id pattern (F15): `KEBAB_CASE_NAME`, `FEATURE_ID_BYTES`, `FEATURE_ID_PATTERN` in `core/domain.ts`; used by `lobby_agents.ts`, `repo/browser.ts`, `memory/entities.ts`, `memory/notes.ts`, `orchestrator.ts`.
- `/memory ...` help line (F14): `MEMORY_HELP` in `server/commands/memory.ts`; `HumanMemory.overview()` returns data only.
- `MailSource.changes` tuple (F24): `MailChanges { mails, cursor }`.

## Not done

- B50 (`isSettingKey` around `secrets.set`): the change is to the listener's signature in `core/secrets.ts`, core's file.
- B40, `new ClaudeCli` inside `ClaudeAuth`: the CLI is built over the environment that auth isolates; `home()` in `Roster`: not listed as left for another slice.
- `problem()` returning the found path: not needed, B1 is solved by the cached search.
- `ShellWatch.after(id, { ended })`, `BrainRequest.liveText`/`stateless` (B2, F21), `writtenPaths` in `core/domain.ts` (B9): core's declarations.
- `isRecord` move to `std/compat.ts`: follow-up after the merge. Once core has added it, delete the one in `mail/oauth.ts` and import it from compat in `mail/google.ts`, `inbox.ts`, `inbox_config.ts`, `source.ts` (and drop the one in `memory/cleanup.ts`).
- F19 (`server/routes/chat.ts`): not a file of this area.
- B25, B31, B32, B45, F10 (retire table), F46, F57: left in wave 1 for reasons that still hold (no gain, stored form, risk, behaviour).

## For the architecture docs

- `SessionStore.snapshot()` reads the sessions once and answers `(channel, role)`; `GET /api/features` uses it.
- `HumanMemory.overview()` holds no command wording; `/memory` adds its help line.
- A name in kebab case (skill, screenshot) and the shape of a feature's id have one home, `core/domain.ts`.
- `ClaudeAuth` and `Routines` are given the secret store; neither opens one itself.

## New modules

None.

## Checks

- `npx tsc --noEmit -p .` and `cd ui && npx tsc --noEmit`: clean.
- `npx biome check --write` and `npx biome lint` on the touched files: nothing reported.
- `node tests/support/standards.ts` on the touched files: 0 comments, 0 short names.
- `node --test --test-timeout=300000 --import ./tests/support/setup.ts <file>`, one at a time, for the 68 files touched or covering the change (agents, auth, browser, changes, claude*, cli, commands, gmail, inbox*, lobby*, mail_source, memory*, orchestrator, retro, roster, routines, runner, server_routes, sessions, shadow, trace, tui, watchdog, layers and others): all pass; `memory_graph` after the help line was removed from its transcript fixture.
