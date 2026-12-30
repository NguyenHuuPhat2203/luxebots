# wave2-tests

## Done
- One poll helper: `eventually(what, condition, timeoutMs)` in `tests/support/helpers.ts` fails with `what` (a text or a function that makes it). Every local `until`, `untilWelcomed`, `waitUntil`, silent `for`/`while` poll and `hand.ts`'s silent `eventually` use it.
- `helpers.ts`: `postJson`, `TestServer`, `scenario`, `freshHome` (`lobby_kit.ts` deleted), `NullBridge({ root, hub, name, reachText, secrets })`, `clearing` wrapper gone (`clearFailure` is public on the fake), `personalApp` option `clockPeriodSeconds`, and `shapeOf`/`listOf`/`optional`/`checked`/`present` to read unknown payloads.
- `ScriptedMailSource.failureText`, `temporaryFolder`: already in place.
- `scripts.ts`: `ROUTE`, `LOW_EFFORT_ROUTE`, `SPEC`, `PLAN`, `THREE_TASK_PLAN`, `result` replace the local copies; variants are spreads.
- `writer.ts`: `writerLobby({ toml, memory })`; `orchestrator`, `database`.
- Kits: aliases `ME`, `dm`, `text`, `OWNER_ONLY` gone (`OWNER_ID`, `OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER`, `directMessage`, `sentText`, `OWNER_ANSWERS` from src); `WORK_CHANNEL`; `timestampOfPost`, `callsTo`; `slackBridge`/`discordBridge`/`telegramBridge` take an options object and return named fields, as do `restarted` and `guestChannel`; `Json = ReturnType<typeof JSON.parse>` replaced by typed, checked payloads.
- `probes.ts`: `heldCounts()` returns an object; `box` gone, `outboxOf` public; the mixin (and its `any` arguments) replaced by three plain subclasses.
- `window_kit.ts` `command`, telegram and slack renames of the renames-left table: already in place.
- Sleeps that copied a source timer: `settle()` (kits, `connections_api`) awaits `drained()`; the `sleep(650)` waits use `watched(session)` with `watchEveryMs`; the `sleep(2300)` waits use a 5 ms `retryDelayMs`.
- Duplicate imports merged. No `Reflect.get` or `biome-ignore` left in the server tests; `tui.test.ts` reads `Channels.subscriptions`.

## Not done
- Fixed sleeps kept: short ones that let a started run or queued command reach its first wait (`chat`, `tui`, `conductor`, `discord_chat`, `slack_chat`, `flows_switch`, `server_routes`, `shadow`, `orchestrator*`, `commands`, `approvals`, `auth`, `subagents`); the long `sleep`s of turns that are aborted; the fake long polls (`EMPTY_*`); `cli.test` `ABORTED_RUN_SETTLE_MS` (proves nothing is written afterwards); `SEVERAL_RETRIES_MS` (proves no retry comes).
- `watchdog.test.ts` `tick` loops: they give up the event loop, not time.
- The three probe classes repeat four short methods: a TypeScript mixin needs `any[]` constructor arguments.
- `BotFile.on`: a row of another area (src).

## For the architecture docs
- Tests wait with `eventually(what, condition, timeoutMs)`; it fails with `what`.
- Chat-window tests settle with the bridge's `drained()` and set its timers through `watchEveryMs`, `retryDelayMs`.
- Test payloads of the chat apps are read through shape checks (`shapeOf`, `checked`), not `any`.

## New modules
None.

## Checks
- `npx tsc --noEmit -p .` and `cd ui && npx tsc --noEmit`: clean.
- `npx biome check --write`, `npx biome lint` on the touched files: nothing.
- `node tests/support/standards.ts <touched files>`: 0 comments, 0 short names.
- Touched and support-using test files, one at a time, before -> after test counts: the same in every file (each file's count is listed below); all pass except as noted.

analysis 5 (before 4 pass 1 fail, after 4 pass 1 fail), approvals 6, approvals_lobby 4, auth 4, canvas 3, changes 3, changes_api 3, chat_apps 3, chat_bridge 14, chat_search 2, chat_ui 3, checks_gates 2, claude 16, cli 7, code_api 4, commands 5, conductor 4, connections 6, connections_api 6, copies 6, discord 6, discord_chat 14, editor_chat 4, editor_picker 1, editor_slips 2, editor_tools 3, erd 3, flows_switch 5, follow_up_queue 2, fork 5, http 3, image_only 1, inbox_lobby 1, jobs 3, lobby 5, lobby_developer 5, lobby_seats 3, memory_flow 3, meter 2, orchestrator 7, orchestrator_events_and_slips 5, orchestrator_flow 3, orchestrator_git 13, orchestrator_lifecycle 9, orchestrator_lobby 5, pdf 3, projects 7, repo_api 6, retro 3, roster 3, routines 6, runner 3 (before 2 pass 1 fail, after 3 pass), secret_commands 2, secrets_reload 1, server_routes 6, settings_api 3, shadow 6, slack_bot 6, slack_chat 19, slips 3, status_command 2, steering 3, subagents 3, telegram_chat 5, trace 5, trace_blocks 4, trust 2, tui 14, undo 4, undo_endings 3, watchdog 4, worktree 3. Also run: inbox 10, inbox_mailboxes 6.

`analysis.test.ts`: one test failed in the before run too (its name was not recorded). Now `test_a_data_file_made_while_the_copies_are_taken_...` fails on a rerun (likely a timing race between the listing and the write; only the file's imports changed here), and `..._too_large_to_copy_...` failed once in the long run and passed on the rerun.
