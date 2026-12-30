# server-core

## Done

- `src/cli.ts`: the composition root moved to `server/compose.ts`, loaded with a dynamic import only by the sub-commands that build an app (F18, hot-paths row 18); `run` is a table of sub-command runners; `chat` split (`joinApp`, `startOwnApp`); the probe is a tagged `Probe` (orchestrator F37); `user` returns before secrets (F38); `shutdown` reports errors other than its timeout (F39); the listen error listener is replaced after listening (F57).
- `src/server/compose.ts` (new): company server versus personal install decided once (`companyInstall` / `personalInstall`) (orchestrator F35); the bridges are built after `Projects` (F36).
- `src/server/http.ts`: body limit per route, 413 (server F3, with a test); `sendFile` streams; SSE waits for `drain` (F10, F31); `BEARER`, `SSE_PING_MS` (F30).
- `src/server/server.ts`: clock and routes extracted into functions, named constants.
- `src/server/projects.ts`: `Projects.key` (F12), `STATE_DB` from `project.ts` (F11), one `resume` closure (F48), one `statSync` per state file (F33, part). The implicit current project is unchanged.
- `src/server/project.ts`: `JobBoard` (F20, F22); `buildChatParts` and `commandsOf` split into typed parts (F17, part); `serializedMessage` gives one JSON string per message, built on demand (F5, part).
- `src/server/lines.ts`: message and step rendering are tables by kind; glances and targets are tables; `isLogged` over a `Record` of live types (F14).
- `src/server/export.ts`: Markdown and HTML renderers are `Record`s by block kind, `Block.kind` (F26); `TranscriptReader`; role redacted once (F27).
- `src/server/slips.ts`: the refusal for a switched-off flow is the field `flowsOff`, not a text comparison (F15; the answer route still sends only `error`); `takeCopy` split.
- `src/server/subagents.ts`: dependencies object, `Spawned` / `Stopped` types.
- `src/server/server_record.ts`: read with `readJson`, `writeRecord` with `writeJson`; `claimHome` split, `MAX_CLAIM_TRIES`.
- `src/server/images.ts`: typed constants.
- Tests of the slice: comments removed, scenario blocks are named functions, trailing comments are assertion messages, full names and declared types; one new test (413); `tests/slips.test.ts` expects the new `flowsOff` field.

## For the architecture docs

- `server/http.ts`: a body over its route's limit is drained, not buffered, then answered 413. The lobby's limit fits four PDFs of the largest size as base64. The editor endpoint, the canvas and the file save have their own limits; everything else takes 1 MB. The repo header is percent-encoded (headers hold Latin-1 only); a value that does not decode is used as sent. `SameOrigin`: any open tab can reach a server on this machine, and a browser names the sending page in `Origin`. `OwnHostOnly` guards against DNS rebinding.
- `server/server.ts`: a clock round waits for its slowest job. Projects are stopped after the clock ends too, because a round may start one more run as it ends.
- `server/server_record.ts`: a record that names our own port is stale whatever its pid. A record not judged stale is never written over.
- `server/compose.ts`: the mailbox and hub reach the projects, and the projects reach the editor endpoint, only once called. A company server has no parallel limit of its own until its admin sets one.
- `cli.ts`: listen, then claim the home, then start: a loser picks up no work. Credentials are migrated before anything reads them. `process.exit` runs the SDK's handler that kills child `claude` processes. When `cli.ts` is imported rather than run, the composition root is loaded at import.
- `server/project.ts`: the state file `events.db` holds the tables of `EventStore`, `UiLog`, `Changes` and `Rewinds`; its date says which workspace a company user worked in last. The notes journal is outside the notes folder so an agent cannot rewrite history. A company server never resumes: its graph is rebuilt from the log. A slip put up again unchanged is not logged twice.
- `server/lines.ts`: `fmtDur` and `fmtBytes` equal the web's (a test pins them). A button label cuts a tool name at 40 characters (Discord takes 80, Slack 75). Model prose that starts like a tool line is rewritten so it cannot pass for a call that ran. A `rate_limit` line never ends a streamed block.
- `server/export.ts`: redaction lowers the risk and is no guarantee; the header's own words are not redacted.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| server/projects.ts | `Projects.of` | `forRequest` | method | two letters; the one standards violation left |
| server/projects.ts | `Projects.for` / `use` / `current` / `known` / `all` | `projectOf` / `showInWebUi` / `shownTo` / `workspacesOf` / `built` | method | say what they return |
| server/projects.ts | `Server` | `AppContext` | type | clashes with `http.Server` |
| server/project.ts | `Channels.push` / `turn` / `settle` | `publish` / `turnStarted`,`turnEnded` / `slipClosed` | method | flag and tri-state arguments |
| server/lines.ts | `fmtDur` / `fmtTok` / `fmtBytes`, `Lines`, `Calls`, `Lines.call`, `fids` | `formatDuration` / `formatTokens` / `formatBytes`, `ChatTranscriber`, `OpenToolCalls`, `textOf`, `featureIds` | exports | abbreviations |
| server/slips.ts | `takeCopy(project, chat, to, key, kit)` | `takeCopy(project, chat, { to, key, kit })` | signature | positional arguments |
| server/slips.ts | `SlipAnswer.to`, wire `to` | keep | field | sent by the page |

## Needed elsewhere

| file | what | why |
|---|---|---|
| server/routes/chat.ts (stream) | write `serializedMessage(message)` instead of `JSON.stringify` | one serialization for all subscribers |
| core/uilog.ts | `append(channel, json: string)` (or accept the string beside the object) and `JSON.stringify` it | then `Channels.push` serializes once for the log too; the id is assigned after the insert, so the subscribers' string is built after it |
| server/routes/chat.ts | build the 413 text from the image constants (F16) | numbers written by hand |

## New modules

| path | layer | what it holds |
|---|---|---|
| `src/server/compose.ts` | `server` package (no new layer entry) | the composition root and the three `Parts` builders; add its line to the map in `CLAUDE.md` and move `compose`'s mention from `cli.ts` |

## Not done

- `Projects.of` keeps its two-letter name (used by other slices).
- The implicit current project (server F1, F2): unchanged, as the task says.
- F5 (log part) and F4, F24: need `core/uilog.ts`.
- F7, F8 (cache headers), F13, F19, F21, F25, F34, F39, F42: need other slices or change behaviour or shape beyond this slice's needs.
- F17 (queue declared after the lobby) stays: `onEnded` closes over `queue`, built right after.
- F23, F44: renames of shared names, proposed above.
- F28: `writeRecord` stays, `tests/cli.test.ts` uses it.
- F29: `stop` still calls `projects.stop` twice, for the reason noted above.
- Bench after the change: not run (the integrator runs it at the join).

## Bench

Before the change (`tests/support/bench.ts`, with one retry added around `fetch` in a temporary copy, because the unchanged script failed with `ECONNRESET` in three runs out of three):

| ms | measure |
|---|---|
| 4729.6 | load src/cli.ts in a new process |
| 3241.6 | build the app and answer the first request |
| 15.0 | message received until the model is asked |
| 1783.9 | turn of 2000 deltas, first |
| 974.2 | turn of 2000 deltas, after 11 turns |
| 1326.0 | GET /api/status |
| 10.5 | GET /api/chats |
| 15.4 | GET /api/log |
| 1.8 | GET /api/slips |
| 1.6 | GET /api/features |
| 1.1 | GET /api/jobs |
| 4.2 | GET /api/projects |

4776.7 KB sent to one page. "load src/cli.ts" imports the module, which still loads the composition root; `node src/cli.ts user|secret` no longer does.

## Checks

Run from the checkout root; `F` = the slice's `src` files and `src/server/compose.ts`, `T` = its test files.

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write F T`, `npx biome lint F T`: clean.
- `node tests/support/standards.ts @../../audit-report/slices/server-core.txt`: 0 comments, 1 short name (`projects.ts` `of`); `compose.ts`: 0, 0.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts`, one file at a time: approvals_lobby 4/4, http 3/3, lobby_developer 5/5, mcp 3/3, projects 4/4, slips 3/3.
