# chat-apps

## Done
- `chat_bridge.ts`: one session loop `holdSessions` (abort link, watch, fatal wait; F2), one press rule `pressRightOf`, shared thread Stop, lead slip parts, `linkOrEmpty`, restart/stale notices with a command prefix (F13), reject-modal id, `withoutMention`; `BotAccess` and `FailureLog` pulled out (F9); timing options `watchIntervalMs`, `offRetryMs`; images downloaded only when used (F21); F26, F41.
- `bot_file.ts`: `readJson`/`writeJson` 0600 (F5), config read by checking functions, `openWorkChannel`/`closeWorkChannel` (part of F24).
- `bot_admin.ts`: tokens in use kept in the store's order, so Slack connects once (F4); exported port names; subcommand table in three parts.
- `outbox.ts`: follows projects only while a chat app is connected (F6), forgets a chat quiet for 10 minutes (F7), `route` split, F40.
- `slip_book.ts`: `HeldSlip` object, `repoKeyOf` cached per project and shared with `/repo` (F12, F22), F37.
- `chat_commands.ts`: `run` takes one object (F25).
- `guest_limiter.ts`: `admit` shared by Discord and Slack; iterates the map (F39).
- `live_message.ts`: `LiveMessages` over a port; Discord and Slack outputs implement it (F10); `STOP_BUTTON_ID`.
- `image_download.ts`: one download loop; each app keeps its oversize rule.
- `bounded.ts`: `DirectMessageCache`; Slack's name cache is bounded.
- `telegram_chat.ts`: milliseconds for the draft, `pollRetryMs`, F28, F34.
- `discord_chat.ts`: named constants (F31), `forgetBot` (F35), F43.
- `slack_chat.ts`: F36, F43, F57, `forgetSlips`/`forgetClientState`.
- `slack_channels.ts`, `slack_out.ts`, `slack_people.ts`, `discord_out.ts`, `hub.ts`: names, types, no comment.
- tests: cleaned; added one for F4, F5, F6+F7.

## For the architecture docs
### chat_bridge
- A chat is `<name>:<chat>`, the key of its outbox and log. `Incoming.who` is the sender's name now; images are fetched only for an allowed user; a DM has no seat and `receive` gives a member's DM one.
- The flusher is not awaited on shutdown: a send in flight has no signal.
- On a company server a DM is the only chat proven to be the user's, so only a DM is bound to the account.
- A Reject reason can only be the owner's. `/btw` reads and writes nothing, so every seat may ask, a guest too.
- A session run ends for good only on abort or a fatal close (wrong token), so the loop then waits for a new client.
- A transport with a live message lets `sendText` take it over, so a finished part never shows twice.
### outbox
- A slip posted before a restart is rebound, not sent twice. A failed flush drops its text and slips, without retry.
- A chat with nothing waiting is forgotten after 10 minutes; its `Lines` (watched features, open tool calls) rebuild on the next message.
- While no chat app is connected nothing is buffered. `plainLinks`: Discord and Slack show a masked link as its label only; code and unfinished links are left, and it is idempotent.
### slip_book, guest_limiter
- Unsaved slips do not survive a restart. A closed reject modal leaves the buttons working (the slip is taken only on submit).
- Guest limits are per UTC day, in memory (a restart resets them); a refused "one at a time" message still counts.
### telegram / discord / slack
- Telegram shows a draft 30 s, so it is sent again every 20 s; a private chat's id is the user's id; personal install only, long polling.
- Discord close code 4014 means the Message Content intent is refused: run without it. An interaction is not awaited (3 s deadline). A bot shares no server with its owner.
- Slack wants the ack within 3 s and a `trigger_id` lives 3 s: messages and commands run in order, clicks at once. A message starting with `/` is Slack's, hence `/lux`; `/lux` runs only in the user's own DM with the bot. A stream takes no blocks, so Stop is a message of its own, and a stream is closed before Slack's 10-minute cap. `app_mention` and `message` arrive for one ts. A failed thread lookup is not repeated for 5 minutes, quietly. The same bot's tokens pasted again keep its open slips.
### hub
- `current` is the project the web UI shows (per user on a company server); `nothing` is the readonly kit when no editor lends tools.

## Proposed for shared names
| file | old | new | kind | why |
| --- | --- | --- | --- | --- |
| hub.ts | `current` `known` `switch` `user` `nothing` | `currentProject` `knownRepos` `switchRepo` `serverUser` `noToolsKit` | members | F27 |
| chat_bridge.ts | `Incoming.who` | `senderName` | field | says what it is (used by `NullBridge`) |
| chat_bridge.ts | `limit` `noBot` `hello` `reach` `drop` `note` `clear` `book` | `maxMessageChars` `noBotHelp` `startGreeting` `reachSteps` `forgetClient` `recordRetryFailure` `clearFailure` `slipBook` | protected members | used by test subclasses |
| chat_bridge.ts | `writing` `out` | `showRunningTail` `outboxOf` | methods | same |
| bot_file.ts | `knock` `set` `rows` | `admitOrRequest` `turn(field, { on })` `peopleView` | methods | used by chat_bridge.test |
| bot_file.ts | `connected(name, link, keepOn)` | `connected` + `reconnected` | method | F23 flag argument |
| bot_file.ts | getter `on` | `isOn` | getter | the one short name left |
| outbox.ts | `ChatOutbox.slips: [Project, SlipMessage][]` | `{ project, ask }[]` | type | tuple, built by tests |

## Needed elsewhere
| file | what | why |
| --- | --- | --- |
| CLAUDE.md | `chat_apps/` line: add `bot_access.ts`, `failure_log.ts`, `image_download.ts`; `LiveMessages`, `DirectMessageCache`, session loop | new modules |
| tests/support/standards.ts or chat_bridge.test.ts | rename or allow `BotFile.on` | see Not done |
| docs/architecture/chat-apps.md | the sentences above; F6 and F7 behaviour | comments removed |

## New modules
| path | layer | what it holds |
| --- | --- | --- |
| src/server/chat_apps/bot_access.ts | server package | who may use and press what |
| src/server/chat_apps/failure_log.ts | server package | the bot's last failure |
| src/server/chat_apps/image_download.ts | server package | image download with cap and oversize rule |

## Not done
- One short name: `get on()` of `BotFile`, read by `tests/chat_bridge.test.ts` (must pass untouched).
- F11 rule unification: Discord skips an oversized image, Slack refuses it; `discord_chat.test.ts` pins the skip.
- F42 (hook signature): `chat_bridge.test.ts` reads `sendSlip`'s `parts`; the copies went into `sendLeadingParts`.
- F23, F24 `set`: signatures used by tests. F27: used outside the slice.
- F38 (L): changes what counts against a guest's day. F54: `tests/support/probes.ts` uses the accessors.
- F55, F56 (L): lambdas split into three port methods; `outbox.ts` still imports the two chat ids.
- Audit table: `api()`/`connected` and factory defaults stay per transport (three lines each); Telegram's draft keeps its own rule (changed or old), not `LiveMessage.isEditDue` (changed and old).

## Checks
- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write <slice + 3 new files>`, then `npx biome lint`: nothing.
- `node tests/support/standards.ts <same>`: 0 comments, 1 short names (`bot_file.ts` `on`).
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts tests/<f>.test.ts` for chat_bridge 14/14, telegram_chat 5/5, discord_chat 14/14, slack_chat 19/19, chat_apps 3/3, connections 6/6, secrets_reload 1/1, commands 4/4, server_routes 6/6.
