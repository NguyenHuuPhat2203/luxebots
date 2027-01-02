# Wave 2: server

## Done

- F1/F2 (a): the page sends `x-luxebots-repo` with every request (`ui/src/api.ts`); addresses that cannot carry a header (stream, pictures, canvas, shots, export) carry `?repo=`; `projectNamedBy` (`src/server/http.ts`) reads both.
- F1/F2 (b): every stream connect starts with a `project` message; the page drops it when it names the project on screen, else closes the stream and switches to it.
- F1/F2 (c): on a personal install a request that is not GET/HEAD/OPTIONS and names no project is refused (400).
- F1/F2 (d): a GET that names no project answers for the project last shown.
- Company server: a named workspace is honoured when it is one of that user's own, else the last shown one, as before.
- Chat apps keep the project their user picked with `/repo` (in memory; after a restart the start folder), no longer the last one shown; `/repo` still moves the web UI.
- `ChatTranscriber.call` -> `textOf`, `.fids` -> `featureIds`; `EditorCallRelay.take` -> `takeSettled`; `Projects.all` -> `builtProjects`.
- `Channels.turn` -> `turnStarted` / `turnEnded`; `publish(message, { isKept })`; `slipClosed(chat, kind, key, outcome)` with `SlipOutcome` in `core/wire.ts` (also `chat/approvals.ts`, `chat/changes.ts`, `chat/humans.ts`).
- One serialization per message: `UiLog.append(channel, message, json)`, `serializedMessage` in the stream route.
- `Channels.subscriptions` (read-only) replaces the test's `Reflect.get`.
- `takeCopy(project, chat, { to, key, kit })`.
- 413 text from the image constants, and `cli.view()` with `loggedIn()` awaited together: already in place; `loggedIn` is now warmed after listen.
- `CONTENT_TYPES` and `SANDBOXED_CSP` live in `src/server/http.ts`; `routes/static.ts` dropped its copy.
- `DEFAULT_PORT`, `CORE_STOP_MS` in `src/core/defaults.ts`, used by `cli.ts`, `desktop/`, `ui/vite.config.ts`.
- `BotFile.turn(field, { isOn })` (`isOn`, not `on`: the standards check refuses a two-letter name); `connected` / `reconnected`.
- `ChatOutbox.slips` is `{ project, ask }[]`.
- Bridges take `watchEveryMs`, `retryDelayMs` (were `watchIntervalMs`, `offRetryMs`) and `flushEveryMs`; `drained()` resolves when the followers have routed what was published.
- `toolkitFor({ relay, tools, mode })`; `editorCwd(messages, { known, remote })`.
- Terminal chat already named its folder in every request and in its stream; the editor endpoint already resolves its project from its own messages on a personal install.
- Test helper `personalApp` names the shown project on writes that name none, as the page does (`sendsRequestsAsWritten` turns it off).
- chat-apps F23, F24 (`set`), F27: done above or by the codemod.

## Not done

- Follow-up for the join: pass `onError` to `Gateway` (`discord_chat.ts`) and `Socket` (`slack_chat.ts`) once the integrations area has added the option.
- F16 composition root, `Turns`/`DeveloperTurn`/Orchestrator collaborators at the root: not in this wave.
- A company server's editor turn without a workspace still goes to the last shown one; the inbox alert still goes to the last shown project.
- A tab whose stream is down while its project is taken off the list puts it back with its next request (it names the folder).
- server-core F4 (`UiLog.chats` cost), server-routes F37, F38: the cost is inside other areas' modules (`core/uilog.ts`, `core/notes_journal.ts`, `brains/auth.ts`).
- F7, F21, F34, F39: optional restructuring or gain, no row needs them. F19 (move `fork`/`deleteChat` to `chat/`): a module move beyond this wave's rows. F25: command table is `commands/setup.ts` cleanup, no cross-area change.
- F13 (`toolKey` in `core/flow.ts`): declared in another area.
- F28 `writeRecord` stays (`tests/cli.test.ts`); F29, F17 as wave 1 said.
- F36, F43: change the HTTP contract with the page.
- chat-apps F11, F38 (behaviour), F42 (the casts it named are gone; `sendLeadingParts` covers it), F54 (probe accessors belong to the tests), F55, F56.
- terminal-editor F45, synchronous reads in `tools.ts`, pruning test: as wave 1 said.
- `onTurn` hook event object: `chat/turns.ts`'s row; `project.ts` only adapted its body to `turnStarted`/`turnEnded`.
- memory help line, `fnmatch`/`gateOfKey`, shared test `ROUTE`: other areas' rows.
- `SlipAnswer.to`: the row says keep.
- The page's stream compare has no test of its own: `event_stream.ts` needs DOM types the root `tsconfig` lacks. The server half and the page's request naming are tested.

## For the architecture docs

- A request names its project: header `x-luxebots-repo`, or `?repo=` where no header can be set. A personal install refuses a write that names none; a read without one answers for the last shown project.
- The stream's first message is `project` with the project it is bound to; the page never draws another one's lines.
- A `project` message goes to the tabs of the project last shown and of the one the switch was asked from; a removed project's tabs are sent to the start folder.
- A connections change reaches every built project on a personal install.
- Chat apps keep their own picked project; the web UI switching does not move them.
- `Channels.publish` serializes a message once for the log and every subscriber.

## New modules

| path | imports from | what it holds |
| --- | --- | --- |
| `src/core/defaults.ts` | nothing | `DEFAULT_PORT`, `CORE_STOP_MS` |

## Checks

- `npx tsc --noEmit -p .`, in `ui/`, in `desktop/`: clean.
- `npx biome check` and `biome lint` on touched files: clean. `node tests/support/standards.ts`: 0 comments, 0 short names.
- `node --test` one file at a time: projects, server_routes, chat_ui, tui, cli, slips, ui/api and the 85 other covering files: pass.
- `tests/layers.test.ts`: fails only on `src/core/defaults.ts` not yet in `LAYERS`.
- Not run: page build (so `ui/vite.config.ts`'s new import is unbuilt), desktop app, the real browser.
