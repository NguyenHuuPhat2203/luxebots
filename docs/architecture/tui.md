# Chat in the terminal

`luxebots chat`: a chat window in the terminal, the same chat as the web and VS Code.
Back to [core.md](core.md).
Diagrams: [runtime](../diagrams/runtime.html), [channels](../diagrams/channels.html).

(2026-11-24; `src/server/tui/` holds `client.ts`, `screen.ts`, `terminal_chat.ts`, `transcript.ts`, `turn_status.ts`, `dock.ts`, `own.ts`, `style.ts`; `src/server/server_record.ts`; the `chat` command in `src/cli.ts`; tests `tests/tui.test.ts`, `tests/tui_style.test.ts`, `tests/cli.test.ts`.)

## What it is and is not

- The TUI is **a client of the HTTP API** that the web uses (`/api/stream`, `/api/lobby`, `/api/slips`, `/api/chats`, `/api/log`, `/api/files`, `/api/status`). It does not import `Lobby`, `Orchestrator` or `Brain`; everything it knows about a turn comes from the `ChannelMessage` messages of the SSE stream, and the text of a message is built by `ChatTranscriber` (`server/lines.ts`), the same builder as the chat apps.
- The TUI is **not a `Humans`**. `Humans` is the one-way gate from the system out to the human (`ask`, `notify`, `slip`...), and each project has exactly one: `Channels` (`server/project.ts`), which logs and sends to every place that listens. The web, VS Code and the chat apps only `subscribe()` to it, and none of them inherits `Humans`. With a second subclass the orchestrator would have to talk to two channels and the log would be written twice. The TUI is also a listener, outside the server process (or inside its own process, see "One app per home"). The human's typed messages and the slip answers do not go through this gate: they enter `steer()` (`server/project.ts`: `Steering.tell`, else `Lobby.say`) and the `answer` funnel (`server/slips.ts`).
- Because of this the follow-up queue, steers, slips and Stop work exactly as on the web: the server keeps them, the TUI only calls. A watchdog's note and a `/btw` answer are notices like any other.
- The chat id is `tui:<8 hex>`; `chatSource` of `core/uilog.ts` accepts `tui`, so the chat shows in the web's task list, "from Terminal".
- On a personal install every call carries this computer's key. The chat reads it from the credential store at every start (about 0.45 s more on Windows, where that opens the key store), asks `GET /api/hello` first and sends the key only to an app that proves it holds it (see "This computer's key" in [auth-and-settings.md](auth-and-settings.md)).
- The folder where `luxebots chat` runs is the chat's repo: every request, the stream included, names it in the header `x-luxebots-repo` (see "Project by header" in [auth-and-settings.md](auth-and-settings.md)). There is no `--repo` flag.

## Layers

- `Client` (`client.ts`, `Client(url, repo, {retryMs})`): the API calls (`status`, `say`, `export`, `slips`, `answer`, `stop`, `chats`, `fork`, `log`, `files`, `features`, `queues`, `next`) and the SSE stream that reconnects by itself (`stream({onMessage, onUp, onDown})`). Every call carries the repo header (a `%`-encoded path, because a header holds only Latin-1). `status()` expires after 3 seconds. The stream retries with a wait of 1x, 2x … up to 16x and starts over after one good connection; each time the stream comes up it calls `onUp(again)` before any message of the new stream, and when a stream that was up is lost it calls `onDown()` exactly once for that loss. If the first connection gets a 4xx, `ready` is rejected with the server's reason.
- `Screen` (`screen.ts`): the terminal. Finished text goes into the terminal's own scrollback; below it is a live area (the status line, the lines of the message being composed, the input line) that is redrawn each time text is printed above it. `node:readline` is only the line editor (keys, cursor, wide text), and its output is dropped; `Screen` draws by itself (the editor's `line` and `cursor` are written although typed read-only; a line that fills its last row needs one more cell, `\x1b[0A` would move one row, and the `\r\n` of one Enter arrives as two keys within 80 ms). Keys arrive through the input's `keypress` event; paste uses bracketed paste. Width is measured in terminal cells (`style.ts` `cells`, `width`, `clip`: East Asian text and emoji take 2 cells, combining marks 0). A window resize redraws. With no terminal (`live` off) there is no live area and no input, only text is written.
- `TuiChat` (`terminal_chat.ts`): joins the two above: the server's messages into text, keys into jobs (send, steer, queue, stop). The slips waiting for the human are `SlipDock` (`dock.ts`: the frame, the keys that answer, a Reject's reason) and the terminal's own commands and Tab's completion are `OwnCommands` (`own.ts`), both over a small host the chat gives them. The finished text goes through `Transcript` (`transcript.ts`: whole lines, one blank line between blocks, dim notes; a replayed chat is built with a `Transcript` of its own), and the running turn's status line and queue counts are `TurnStatus` (`turn_status.ts`). `PrintChat` (in `terminal_chat.ts`) is the subclass for print mode: it does not echo the human's message, and it ends when the turn is done or when there is a slip nobody here can answer (`once`); the base class leaves three places for it (`echoes`, `slipShown`, `onTurn`). `Screen` receives the chat's key functions through `onKeys(keys)`, with no public field to assign.
- `style.ts`: paints the light markdown that `ChatTranscriber` and the model write as ANSI (`MarkdownPainter` needs only the text: `ChatTranscriber` alone writes a tool line, rewriting look-alikes in prose and slips). Gold only for the human's side (the prompt, the slip frame); `[+]` green, `[-]` red. If it is not a terminal or `NO_COLOR` is set, there is not one escape code. Pure.
- `runChat` (`terminal_chat.ts`): picks the mode (see below) and always closes `Screen`, even on an error (prints `error: …`, code 1). `Screen` also puts the terminal back as it was when the process exits (`?2004l`, raw mode off).

## Screen

- The status line (dim text) changes with the moment: idle it is `<folder name> · <model> <effort> · /keys` (the default model, `sonnet`, when none is chosen); when the follow-up queue is paused (the last turn failed, was stopped, or the server has just restarted) it adds `3 queued, paused · /next sends` before `/keys`; while running it is `<what it is doing> 12s · 2 queued · 1 not read yet · Esc stops · Enter steers · Alt+Enter queues`; with a slip waiting it is `needs you: <title> · <keys>`; while typing a Reject reason it is `reject: say what to change · Enter sends · Esc cancels`.
- The prompt is gold; a message being composed over several lines has the prompt `… `, and a Reject reason has `reject> `.
- The model's text shows line by line as each line is complete; a blank line does not show twice in a row. A slip shows once as a frame (title, content, the numbered choices, the keys).
- Opening an old chat (`--continue`, `/chats <n>`) shows its last 20 lines again, and its one-line messages are the history for ↑. The chat's follow-up queue (`GET /api/queues`) and its features are also read at once, without waiting for the next message.
- (2026-12-03.) **The terminal never receives a control character the chat did not write itself.** Text from the server (the first line of the output of a failed command, the model's text, the content and title of a slip, the status line, a notice, a chat name, a queue card) can contain escape sequences: `ESC ] 52` writes to the clipboard, `ESC [ 3 A ESC [ J` erases the lines above, OSC 8 makes a link whose text differs from its target. `parseServer` of `client.ts` (the only place every JSON from the server goes through, both the stream and the HTTP replies) removes C0 and C1 characters except `\n` and `\t` from every string before `TuiChat` sees it; the TUI's own colour is added after that, so it stays. Print mode uses the same path. Test: `tests/tui.test.ts`.
- (2026-12-03.) **The model's text cannot pose as a tool line.** A model led astray by a web page can write `` `[+] Bash npm test - 214 passed` ``; in every window that uses `ChatTranscriber` (TUI, Telegram, Discord, Slack, VS Code) that line looks like a command that ran. So `ChatTranscriber` turns a prose line (`text` or `delta`) that starts like a tool line (spaces, a backtick or not, then `[+]`, `[-]`, `[#]` or `[/]`) into `(+) Bash …`; a line start split between two deltas is held until it is known (and released when the block ends), while a real tool line and text that only mentions `[+]` mid-line do not change. The content of a slip (`slipText`) goes through the same change. For this reason `TOOL_LINE` in `style.ts` matches only a line that `ChatTranscriber` wrote, and the colouring still looks only at text.
- A terminal with `TERM=dumb`, or one that is not a TTY, cannot enter interactive mode: use `-p`.

## Keys

| Key | What it does |
|---|---|
| Enter | send; while a turn is running, steer |
| Alt+Enter, Ctrl+Enter | queue a follow-up: sent when the turn is done (Windows Terminal uses Alt+Enter for full screen, so Ctrl+Enter is there too) |
| `\` then Enter | new line in the message (pasting several lines does the same) |
| Esc | typing a Reject reason: cancel; a tool command is waiting: reject it at once; otherwise stop the turn, and unread messages go back to the input line |
| Ctrl+C | clear the line and the message being composed; on an empty line, press again within 2 seconds to quit |
| Ctrl+D | quit on an empty line; with a half-written message it only says "a message is half written" |
| Tab | fill in a `/` command or a path after `@` (`GET /api/files`) |
| ↑ ↓ | the messages already sent |
| Ctrl+L | redraw |

The terminal's own commands (the rest of a `/…` line goes to the server as on the web): `/quit`, `/keys` (the key table), `/chats` (lists up to 15 terminal chats of this folder; `/chats <n>` opens one), `/fork [n]` (2026-12-05: reads the chat's log, forks from your n-th message back with `POST /api/chats/fork`, opens the new chat and puts the message in the input line; see "Fork a chat, and the side question" in [lobby-and-gates.md](lobby-and-gates.md)), `/model [name|auto] [effort]`, `/next` (sends `POST /api/queue/next`: a paused follow-up queue runs again, and the first card is sent at once if no turn is running; it is in `/keys`).

`/export [md|html] [--raw]` is the terminal's own too, because a file needs a place to go: it calls `GET /api/export?channel=<chat>&format=&raw=` (`Client.export`) and `OwnCommands.exportToFile` writes the answer into the folder the chat works in, under the name the server gave it (`luxebots-<title>-<date>.<ext>`, kept to letters, digits, `.`, `_` and `-`), and prints the path. Without `--raw` the file is redacted ("Export and redaction" in [core.md](core.md)); `--raw` is the admin's, and the server's refusal is printed as any error. In print mode `-p "/export"` does the same and exits 0 (1 when nothing could be saved, for instance because the chat has no line yet).

## Slips

- A slip waiting for the chat (and for a feature the chat owns) shows as a frame with numbered choices. The slip at the top is the one the keys answer. The chat knows which features are its own from `GET /api/features` (`watchFeatures`: a feature whose `chat` is this chat is put into `ChatTranscriber.watch`, as the editor and the chat apps read `FeatureChats`), not only from the live `state` message: it reads when the stream comes up (opening a chat, `--continue`, `/chats <n>`, a reconnect, so a feature that started while the stream was down is also seen), and in print mode right before it looks at the last slip. After a (re)connect the features are followed before the slips are read, so a gate that goes up meanwhile is a followed feature's.
- A line that **consists only of** a digit, `y` or `n` (case-insensitive), then Enter, is an answer: the number `k` is the k-th choice, `y` is the first choice (Approve), `n` is the last choice. The first key answers nothing; a digit with no choice reports `there is no choice 4: 1-3, or y/n` and the slip keeps waiting.
- The Reject choice opens the reason box (`reject> `); Enter sends it with the reason.
- Any other text: for a tool slip it is a rejection with that message (like Enter with text on the web), for any other slip it is a steer message. Esc rejects the waiting tool command at once.
- A research squad's gates show by their names (question, experiment, method review, report; 2026-12-31), and a slip that proposes a metric has only approve (keep) and reject. A number's `source:` link is painted as its value; a challenge card is its text, without buttons.
- The answer goes through `POST /api/slips/answer`; on 409 (the slip is no longer waiting) the slip is dropped from the line.

## Print mode (`-p`)

- `luxebots chat -p "text"`, or text fed to stdin when stdin is not a terminal: sends one message, prints the lines of the turn, then exits. It does not echo the human's message.
- Exit code: 0 when the turn is done (`done`); 1 when the turn failed or was stopped, when the server refused what was sent, when a slip is waiting and nobody here can answer it, or when the connection was lost midway and the turn ended in that time (how it ended was not seen). With a tool slip, the turn waiting for it is stopped (`error: a tool call waits for a human …`); with any other slip, it says to answer on the web or in `luxebots chat`.
- A `/…` command that makes no turn exits 0 after the server has replied. After sending, print mode reads `/api/chats` twice: what a command says is on the stream by then.

## Flags

`luxebots chat [--port PORT] [--continue] [--model MODEL] [--effort EFFORT] [-p TEXT]`; `npm run chat` is `node src/cli.ts chat`.

- `--continue`: opens the latest terminal chat of this folder (a new chat if there is none, with a note).
- `--model`, `--effort` (one of `EFFORTS`; a wrong one gives `UsageError`, exit 2): like the web's model pill, sent with each message.
- `--port`: see below.

## One app per home

(`src/server/server_record.ts`; test `tests/cli.test.ts`.)

- The process that holds a home writes itself into `<home>/server.json` (`ServerRecord` = `{pid, port, kind}`, `kind` is `server` or `chat`) once it is listening, and removes its own record when it stops (`dropRecord(pid)` removes only the record of that pid). `bind` (`src/cli.ts`) goes in the order **listen, write the record (`claimHome`), and only then `app.start()`**: the loser does not pick up any cut-off job. A request that arrives before `start` is still answered (its project is built when needed; `openKnown` skips a project already built). The record is created with an exclusive write (`wx`), so two processes that start at the same moment cannot both write: the loser closes its server. A record that names exactly the port this process has just bound is stale whatever its pid. A starter never overwrites or removes a record it does not judge stale: another starter's record that was just written is left as it is, and after three times losing the file to other starters `claimHome` throws an error that names `server.json` (`cannot claim this home: …`) instead of overwriting.
- **Live** = the pid exists (`process.kill(pid, 0)`; EPERM also counts as alive) **and** luxebots answers on that port (`/api/status`, a 401 also counts). A dead record (hard kill, the port taken by another server) is treated as absent.
- `luxebots chat` without `--port`: goes to the port of a live record; if there is none it builds its own **light app** on the default port 8765, writes a record `kind: chat`, and stops the app on exit. `--port N` means exactly that port. It is refused (`this home is served on port P: drop --port`) only when no luxebots answers on N and the home's live record names a port other than P; if luxebots answers on N the chat connects there. If it cannot listen (the port is busy) it asks `rivalPort` for up to 3 seconds: a live record, or luxebots answering on the port, and then connects there (this handles two chats starting at the same time, or an old server that has no record yet). With `--port`, `rivalPort` does not read the record: it only looks at that port.
- **Light app** (`compose(parts, { light: true })`, `chatApp(cwd)`): its repo is the folder it runs in (no `workspaces/`), it has no inbox, no chat apps, and nothing runs while nobody calls (no resuming cut-off jobs, no routine clock, no digest). It only answers requests, and stops with the chat.
- **The default command (`luxebots`) and `serve` refuse to start** beside a live record, and say who holds it: `luxebots: this home is already served by a terminal chat (pid 1234) on port 8765`, exit code 1. This is a change of the server's behaviour (the reason: with two processes on one home, routines and digests are sent twice, and two apps write the same `events.db`).
- SIGINT, SIGTERM, SIGHUP stop the in-process app and then end the process (code 130 for chat); the record is also removed when the process exits.
- **Stopping the app stops the work its requests started**: `App.stop()` cancels the clock and the chat apps, then `Projects.stop()` cancels and waits for every lobby turn and feature run of each project built (`Background.stop()`: cancels until no task is left, including tasks spawned at the end), within the time limit of `shutdown` (5 seconds, `CORE_STOP_MS` of `core/defaults.ts`; the default port 8765 is `DEFAULT_PORT` there). So `/quit`, Ctrl+C twice, Ctrl+D, the default command exiting and a test's `app.stop()` all leave nothing running (no more file writes after the user has gone). A cancelled job writes no event: it is a cut-off job, and the next start picks it up as after a kill. A turn's child process can still outlive that limit, so when the chat builds its own app, `chatCommand` also ends the process like the signal path (flush stdout and stderr, then `process.exit`, which runs the SDK's exit handler, which kills the child `claude` processes).
- A port whose app does not prove that it holds this home's key (another program, another home's luxebots, a company server): `luxebots chat: port <n> is not this home's luxebots (…)`, and nothing is sent. So a company server is not supported: the terminal has no personal key to send.

## Limits

- No images are sent from the TUI.
- Messages the stream missed while the connection was down are not replayed. When the stream is lost there is a line `connection lost, retrying` (once for each loss, however long the retry takes), and when it is back, `reconnected`; then the running state, the waiting slips, the follow-up queue and the chat's features are read again.
- Only one-line messages of an old chat enter the ↑ history; multi-line messages do not.
- `/chats` shows only the terminal chats of this very folder.
- Ctrl+Enter and Alt+Enter both queue a follow-up; a terminal that keeps one key for itself (Windows Terminal takes Alt+Enter for full screen) should use the other. Not tried on every terminal.
- SIGINT, SIGTERM, SIGHUP in a real process are not tested (only with a test using the shared handler). The exit path of `chatCommand` (when the chat builds its own app, `process.exit` after flushing stdout and stderr) also has no test: it needs a real process.
