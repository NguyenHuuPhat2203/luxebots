# tests-only-1

## Done
- `tests/server_routes.test.ts`: no comment, no `any` (typed row shapes, `StatusBody`), declared types, named step functions, each screenshot case carries its reason.
- `tests/connections_api.test.ts`: typed bodies (`Connections`, `AreaReply<BotStatus>`), `Company`, `AliceGate`, `SlackWeb` interfaces instead of inferred shapes, no abbreviations in locals.
- `tests/editor_chat.test.ts`: the editor's OpenAI-style payloads typed (`Chunk`, `Message`, `Question`, ...), `turn`/`picker` return named objects instead of tuples, steps as named functions.
- `tests/chat_bridge.test.ts`: typed fixtures (`BotFileFixture`, `TelegramFixture`), declared stub types, steps as named functions.
- `tests/discord_chat.test.ts`, `tests/slack_chat.test.ts`: `dc`/`rest`/`p` -> `discordBridge`/`discordRest`/`slackBridge`/`slackWeb`/`project`; `bare` and `streamedTurn` return named objects; steps as named functions.
- Comments that named a step became a step function's name or the assertion's message. No assertion removed or loosened.

## For the architecture docs
- editor endpoint: VS Code BYOK sends its own history; only the last user message is the turn; the stream carries the developer's lines and ends with `[DONE]`.
- editor endpoint, agent mode: the developer gets the editor's tools instead of the built-ins (its Bash is the editor's terminal, where the human allows each command); a call ends the response with `tool_calls` and the editor's next request, carrying the result, continues the turn.
- editor endpoint, steering: VS Code's "Steer with message" runs the calls, ends its request and sends the message in a new one whose history carries their results; a call with no result there was cancelled and is told so instead of waiting ten minutes.
- editor endpoint, picker: a gate goes out as VS Code's question picker (the spec's open questions, then Approve / Reject); Approve decides at once with the answers on the spec; Reject asks what should change (skipping goes back to Approve / Reject); a skipped picker decides nothing.
- `serve`: every request needs a personal key; a project is one (user, workspace as their editor names it) and its agents start in an empty folder, with the editor's tools and a note on where the workspace is, or no file tool at all; nobody answers another user's tool call; commands that change the server for all are the admin's.
- the app's clock: a routine that throws is one job of the round; the next round still runs it, and `stop` ends the clock.
- Slack: `app_mention` may arrive alongside `message.im` in a DM and is ignored there; Stop stays with any allowed user; a send error during a socket or gateway reconnect is not the connection watch's to clear.
- Telegram: a failure inside an update is recorded in the card, not only sent to the chat.

## Proposed for shared names
| file | old | new | kind | why |
|---|---|---|---|---|
| tests/support/helpers.ts | tmpDir | temporaryFolder | function | abbreviation |
| tests/support/*_kit.ts | ME / CHAN / dm | OWNER_ID / WORK_CHANNEL / directMessage | constants, function | as the audit's table |

## Needed elsewhere
| file | what | why |
|---|---|---|
| src/server/chat_apps/discord_chat.ts, slack_chat.ts | option `watchEveryMs` | `sleep(650)` (4x in each of discord_chat and slack_chat tests) copies the 500 ms watch |
| src/server/chat_apps/discord_chat.ts, slack_chat.ts | option `retryDelayMs` | `sleep(2300)` (once in each) copies the 2 s retry |
| src/server/chat_apps/outbox.ts, tests/support/probes.ts | a `drained()` probe | `sleep(50)` in `settle` of connections_api (and of the kits) waits for the followers |
| tests/support/hand.ts | `eventually` fails when its condition never holds | it returns silently today, so a timeout shows as a later, unrelated assertion |
| tests/support/discord_kit.ts, slack_kit.ts | typed `Json` instead of `any`; object results instead of tuples from `bridge`, `restarted`, `guestChannel` | standards sections 4 and 6 |

Fixed sleeps kept besides those: `sleep(20)`/`sleep(30)`/`sleep(100)` that let a started run or a queued command reach its first wait (chat tests), and the clock rounds of server_routes (its period is already an option).

## New modules
None.

## Not done
- Test names, scenario length and the kits' exports are unchanged (scenario tests may stay long; kits are another slice).
- One-letter parameters of one-expression arrows remain where the standard allows them.

## Checks
- `npx tsc --noEmit -p .`: no error in the six files.
- `npx biome check --write <six files>`, `npx biome lint <six files>`: nothing.
- `node tests/support/standards.ts <six files>`: 0 comments, 0 short names.
- `node --test --test-timeout=60000 --import ./tests/support/setup.ts <file>`: server_routes 6/6, connections_api 6/6, editor_chat 4/4, chat_bridge 14/14, discord_chat 14/14, slack_chat 19/19.
