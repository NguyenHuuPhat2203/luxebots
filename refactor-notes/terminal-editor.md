# Slice terminal-editor

## Done
- `src/server/editor/endpoint.ts`: turn and request/reply shapes moved out; `startJobs` takes an options object; slip answering split into small methods. F1 (no per-word chunk, no sleep: one delta per step of the turn), F8 (`conversations` pruned with `trim`, a used one moves to the newest end), F15, F16, F32, F53.
- `src/server/editor/turn.ts` (new): `EditorTurn` (options object), `TurnJob`, `allOf`. F52 (`AbortSignal.timeout`, no controller and timer per tick).
- `src/server/editor/completion.ts` (new): the OpenAI-style request read into `Completion` once, and the reply and chunk JSON, under their owner's field names.
- `src/server/editor/messages.ts`: each message's text is computed once (`WeakMap`, F17); null content reads as "" (F49).
- `src/server/editor/picker.ts`: `PICKER_WORDING`, `isSpecData` guard instead of the cast, small readers.
- `src/server/editor/tools.ts`: wrap mode split into `editTool` / `writeTool`; `replace_all` reads the file once and every replace normalizes the path (F14); `TOOL_NAME` built from `MCP_PREFIX` (F50); milliseconds (F51); `remoteNote` takes an object.
- `src/server/tui/terminal_chat.ts`: what is printed moved to `Transcript`, a turn's status to `TurnStatus`; replay builds its lines with its own `Transcript` instead of swapping the writer (F46); `drainStream` (F47); message kinds handled by one `switch` (F18; a handler table added nothing over it).
- `src/server/tui/transcript.ts`, `src/server/tui/turn_status.ts` (new).
- `src/server/tui/client.ts`: `stream({onMessage,onUp,onDown})`, `export(chat,{format,raw})`, `Client(url, repo, {retryMs})` (F48); `std/aio` `sleep` (F44); event blocks scanned from the last position (performance table); the control-character regex needs no lint ignore.
- `src/server/tui/own.ts`: one `Map` of own commands feeds `run` and completion (F19); `exportToFile` returns a boolean (F20).
- `src/server/tui/dock.ts`: `typedVerb`, `CHOICE_DIGIT` (F30), `takeTyped`, `syncWaiting`.
- `src/server/tui/screen.ts`, `style.ts`: full names, named constants, `onKey` split; `MarkdownPainter`, options objects for `paint`, `humanLines`, `slipFrame`.
- Tests: comments removed, names and types; `freshHome()` replaces the repeated home assignment; one new test (F1 and F53).

## For the architecture docs
vscode.md (`server/editor`)
- The endpoint speaks OpenAI Chat Completions for VS Code's BYOK "Custom Endpoint". The last user message is one lobby turn; history and system prompt are the editor's, sessions live here, one chat per editor conversation. The turn runs in the workspace the editor names, else the default project. In Agent mode a tool call ends the response with `tool_calls`, the next request brings the result and the same turn goes on; a slip goes to VS Code's question picker the same way. Closing the response (Stop) cancels the turn.
- A conversation keeps its bridge, its calls under way and the tools its last Agent-mode request offered, so an Ask-mode request leaves the chat's features on the Agent tools. They are in memory (a restart drops calls in flight) and only the newest `MAX_CACHE` conversations are kept.
- SSE events are separated by "\n": Copilot logs each "\r" as bad JSON. A piece of the reply is sent as it arrives, as one delta.
- The turn's generator is not read with `for await`: leaving the loop would close it, and the turn goes on in the editor's next request.
- A turn with no sign of life for 15 minutes says it is still running and ends the response; a slip or call restarts the count (a human's review is not ours). A turn whose calls never come back is stopped one minute after the call's own 10-minute limit.
- A secret typed here is refused; in a chat's first message Copilot may already have sent it to GitHub for the title.
- Sent while the turn waits on the editor: "Steer with message" runs the calls and brings their results in the new request's history; "Stop and send" cancels them. Each waiting call gets its result or "not run".
- Copilot wraps the user's words in `<userRequest>` (Agent) or `<prompt>` (Ask) among housekeeping blocks; only the words reach the router and the log. `<editorContext>`, `<attachments>`, `<tagged_files>` go to the developer apart.
- The workspace: Ask mode writes "Current working directory: X" in the system prompt, Agent mode lists "the following folders" in the first user message. With none named, the known workspace (deepest first) holding a Windows path the prompt mentions.
- Copilot sends the whole history but no conversation id, so the first request and the workspace name the chat. Two conversations opened with the same words in one workspace share a chat; a summarised history starts a new one.
- A picker header names one slip (`<feature> · <gate>[:<task>]`, or the slip's key), never the gate alone: the answer is read back by it. Only a picked option decides; free text is what auto-reply and Autopilot send. A picked Reject puts one more picker (what should change); skipping it returns to the options.
- Tools: every agent a VS Code request sets off works with that editor's tools (modes `mcp`, `wrap`, `native`, set by `LUXEBOTS_EDITOR_TOOLS`, read once). Only file tools and the terminal are lent (not tasks, tests, notebooks, VS Code commands, the user's MCP servers: a git MCP returned 257 KB). Names are Copilot 0.73's. Edits go one per call (the owner's decision, 2026-11-11), so Copilot's batch edit tools are never lent. Reads carry `readOnlyHint` so they reach VS Code in one response: calls are sent after 500 ms of quiet (reads arrive about 0.3 s apart).
- A tool that writes names its file, which is kept before the editor gets the call; the terminal is a shell tool whose changes are found by snapshots.
- Wrap mode replaces a whole file with one `replace_string_in_file` (`create_file` refuses an existing file). Its file reads stay synchronous: the call must be queued in the same tick as the handler runs.
- Company server: the agent's process sits in an empty folder on another machine, so the note says where the project is; without tools lent, no file or shell tool at all.

tui.md (`server/tui`)
- Every server text passes `parseServer`, so no escape sequence a model or command wrote reaches the terminal; it is the one place the input passes.
- `Client.stream` reconnects (wait grows to 16 times the first), calls `onUp` before any message of the new stream and `onDown` once per loss; a 4xx at the first connect rejects `ready`.
- Features are followed before the slips are read after a (re)connect, so a gate that goes up meanwhile is a followed feature's.
- Print mode reads `/api/chats` twice after sending: what a command says is on the stream by then. A tool-call slip nobody can answer stops the turn.
- `readline` edits the line with its output thrown away (its `line` and `cursor` are written although typed read-only); keys are read from the input's `keypress`. A line that fills its last row needs one more cell; `\x1b[0A` would move one row; `\r\n` of one Enter arrives as two keys within 80 ms.
- Only `Lines` writes a tool line (it rewrites look-alikes in prose and slips), so the painter needs only the text. Gold is the human side only.

## Proposed for shared names
| file | old | new | kind | why |
|---|---|---|---|---|
| server/editor/tools.ts | `Bridge` | `EditorCallRelay` | class | F29; `tests/shadow.test.ts` imports it |
| server/editor/tools.ts | `Bridge.take` | `takeSettled` | method | says what it takes |
| server/editor/tools.ts | `ASK` | `ASK_MODE_TOOLKIT` | constant | used by four other tests |
| server/editor/tools.ts | `toolkit(bridge, tools, mode)` | `toolkitFor({ bridge, tools, mode })` | function | three positionals |
| server/editor/messages.ts | `editorCwd(messages, known, remote)` | `editorCwd(messages, { known, remote })` | function | bare boolean |
| server/editor/endpoint.ts | `EditorEndpoint.kit` | `toolkitOf` | method | `cli.ts` calls it |
| server/tui/terminal_chat.ts | `RunOptions.err` | `errorOutput` | field | abbreviation; `cli.ts` passes it |

## Needed elsewhere
| file | what | why |
|---|---|---|
| docs/architecture/vscode.md, tui.md | the sentences above | knowledge left the code |
| CLAUDE.md (map) | `editor/turn.ts`, `editor/completion.ts`, `tui/transcript.ts`, `tui/turn_status.ts` | new modules |

## New modules
| path | layer | what it holds |
|---|---|---|
| src/server/editor/turn.ts | ui package (`server`) | one editor turn across requests |
| src/server/editor/completion.ts | ui package (`server`) | the request read once, the reply JSON |
| src/server/tui/transcript.ts | ui package (`server`) | the finished text of a terminal chat |
| src/server/tui/turn_status.ts | ui package (`server`) | the running turn's status and queue counts |

## Not done
- F45 (L): a bad stream payload still shows as "connection lost, retrying"; changing it needs a new error path a user sees.
- `tools.ts` still reads files synchronously in wrap mode (the fallback mode; see above).
- `EditorEndpoint`'s pruning has no test of its own: it is `trim` of `chat_apps/bounded.ts`, and reaching 500 conversations needs 500 requests.
- F1's test asserts one delta for the whole answer instead of injecting a sleep: there is no sleep left to inject.
- Chat-app findings (F2-F7, F9-F13, F21-F28, F31, F33-F43, F54-F57) belong to the chat-apps slice.

## Behaviour differences
- A reply reaches the editor in one delta per step, not one per word.
- A message with null content reads as "" (was "None").
- A request whose `messages` is not a list is answered 400 (was 500).
- Wrap mode sends a normalized `filePath` for a single replace too.

## Checks
- `npx tsc --noEmit -p .`: clean.
- `npx biome lint <slice files> src/server/editor src/server/tui`: clean.
- `node tests/support/standards.ts <slice files and new modules>`: 0 comments, 0 short names.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts <file>`: editor_picker 1/1, editor_slips 2/2, editor_tools 3/3, lines_slips 3/3, tui 14/14, tui_style 4/4, editor_chat 4/4, lines 6/6 pass; shadow 5 pass, and its test `..._leaves_the_repos_git_alone` hit the 120 s limit (it does not use `server/editor`; the machine was loaded).
