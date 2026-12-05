# luxebots

`luxebots` is a human-gated multi-agent software team harness: AI agents with roles (business analyst, tech lead, coders, QA, ...) run on a model provider, and a human approves each gate.
TypeScript on Node 24 (run directly, no build step for the server), source in `src/`, React web UI in `web/`, tests in `tests/`.

## Map

`src/` is folders by area, with `cli.ts` at its root: the entry point (`main`, `chat` for `luxebots chat`, `runSecret` for `luxebots secret`); its `compose` builds the inbox, the bots, the hub, the editor endpoint and `Projects`. One line per module, from its JSDoc.

`std/`: what Node lacks, and child processes.
- `aio.ts`: what asyncio gave Python: `Lock`, `Queue`, `Event`, `sleep`, `timeout`, cancellation with `AbortSignal` (`spawn`, `Handle`, `isAbort`).
- `compat.ts`: Python's small standard-library pieces Node lacks, and the one home of the small helpers: errors and `errorText`, `Json`, dates and `unixNow`, `splitLines`, `byCodePoint`, `pyRepr`/`pyReprJson`/`pyStr`/`pyType`/`pyInt`, `fixed` (an f-string's rounding, half-to-even) and `pyG`, `relativeTo`, `readJson` (a broken file's error names it), `readText`, `isFile`/`isDir`/`resolveReal`, `which`, `comparePaths`.
- `difflib.ts`: the part of Python's `difflib` the harness uses: `SequenceMatcher`, and the `FileDiff` type.
- `redact.ts`: text with its secrets and personal data taken out: `Redactor` finds them (the store's secrets in every encoding, vendor credentials, values of secret-named keys, emails, phones, cards, IBANs, ids next to their word, public IPs, MACs, home folders, the names the machine knows) and keeps one numbering of placeholders (`[email-1]`, `[secret:github.token]`) across a whole export; pure, no I/O; lowers the risk, no guarantee.
- `toml.ts`: a small TOML reader for a repo's `.luxebots/checks.toml` (Node has none).
- `proc.ts`: child processes: start one (a `.cmd` too, on Windows), wait for it with a time limit while its output is gathered (`onOutput` hands over new text every 500 ms), stop it with everything it started.
- `seal.ts`: reads back what an older luxebots sealed for this OS user (DPAPI through PowerShell on Windows): `unseal` only, for `core/secrets_migration.ts`; nothing seals any more.
- `background.ts`: tracked fire-and-forget tasks, so tests and shutdown can wait for them (`stop` aborts them and waits).

`core/`: the values every area shares, and where luxebots keeps its own state.
- `domain.ts`: domain objects shared by every layer; pure data, no I/O, no SDK imports; also the model aliases (`ALIASES`, `modelOf`) and the cache TTLs (`Ttl`, `asTtl`).
- `wire.ts`: the JSON shapes the server answers the web UI with (types only, no import); handlers return them and `web/src` imports them; also a check's live view (`JobView`) and the `job` message with `JobsBody`.
- `flow.ts`: what `checks.toml` says about the gated flow as plain values: `Flow` (steps, gates), `HoldRules` (its `[change_gate]`: what keeps a change for a human), a check's result and its text, `signals` (review hints read from a diff), `fnmatch`, and a gate slip's key (`gateKey`, `gateOfKey`). Pure.
- `home.ts`: where luxebots keeps its own state (`<install>/.luxebots`, override `LUXEBOTS_HOME`).
- `users.ts`: personal keys for the company server (`luxebots serve`), kept only as SHA-256 hashes.
- `secrets.ts`: every credential luxebots keeps, in one plain JSON file `<home>/secrets.json` (mode 0600, not encrypted yet): `Secrets` (`get`, `set`, `put`, `drop`, `rename`, `list` without values, `on`, `refresh` for hot reload on the server's clock) and `KNOWN`, the one table of names (`<area>.<key>[:<scope>]`); `luxebots secret list|set|drop` is its CLI, the Keys & tokens card its web side. `secrets_migration.ts` renames the store's own old names (the Gemini key to `google.api_key`, Gmail's client secret to `gmail.client_secret`) and moves the older places (key files, `.env`, tokens in `git.json`, the bots' files, `inbox.json`, `routines.json`, sealed token files) into it, with a backup in `<home>/pre-secrets/`.
- `settings.ts`: per-role model/effort overrides edited with `/settings`, and the watchdog switch (`/settings watchdog`).
- `git_config.ts`: the git hosts the owner connected, kept in `<home>/git.json` (mode 0600): each one's address and account, whether shipping is on, how often merges are looked for; its token is `github.token`/`gitlab.token` of `core/secrets.ts`, checked against its host before it is saved, read from the store at each use, and shown by nothing.
- `uilog.ts`: the UI log of what humans saw per channel (chat history, `/search`, the Chats pane's list), `chatSource`, `SEARCH`, and a chat forked from another's lines (`fork`).
- `mcp.ts`: the owner's own MCP servers for Claude's agents, kept in `<home>/mcp.json` (mode 0600): how each starts or where it is, on or off, which roles get it, whether it only reads; its headers or environment are `mcp.headers:<name>` / `mcp.env:<name>` of `core/secrets.ts`, shown by nothing; `McpConfig.forRun` is what one run is handed.

`repo/`: what the harness reads of, runs in and keeps of the repo it works in.
- `repo.ts`: what the harness reads of a repo without a model: a fingerprint of its files and a short map of them; `searchFiles` for the composer's `@`.
- `checks.ts`: what a repo declares for the harness: checks, its app for QA, its flows, `[change_gate]` (`.luxebots/checks.toml`); each check runs as a live job that reports `job` updates (`JobUpdate`).
- `widgets.ts`: what a known CLI's output says (test counts, type errors, build time), read without a model: `reader` for a live command, `viewOf` for a finished output. Pure.
- `browser.ts`: a browser on the app under test, lent to QA as a few typed tools (Playwright, one origin only).
- `undo.ts`: the files a coder's task wrote, kept as they were before it so a Reject puts them back, and the diffs of the change (`core/flow.ts` reads review hints from them); `patch` is one file as a unified diff and `edited` the files a Reject would leave, both for the Changes pane. Lines are compared without their endings, which are counted apart.
- `shadow.ts`: what a shell command changed in a git work tree, found by git snapshots (a private git dir, the repo's own git state is never touched) before and after it.
- `git_guard.ts`: what a shell command would do with git, read without running it (`gitGuard`): the refusal an agent reads for a write, a push or a program git is told to run, found under wrappers, shells and substitutions; pure; `brains/claude.ts` asks it before each shell call.
- `trust.ts`: whether its human trusts a repo (`/trust`), kept in the project's state and never in the repo: until then its CLAUDE.md, `.claude/` and checks are left out and what executes waits for a human; the checks file is pinned by its hash.
- `cochange.ts`: which files of the repo change together, read from its git log (commits that touch many files dropped, renames followed), once per HEAD; the conductor's coupling.
- `worktree.ts`: the git worktree a feature works in, from its creation inside a sandbox folder (and its `[git] setup`, run again when it never finished) to the commit and push that ships it (and the local worktree of an optimise run, never pushed); the host's token travels in the environment only, and every git call turns off hooks, fsmonitor and the `ext::` transport.

`brains/`: the model providers.
- `brain.ts`: `Brain` = the model provider behind an agent (Strategy); `BrainError`, `FakeBrain`, `costLine`, and `ByModel`, which sends each request to the provider its model names (one `Route` per extra provider); no SDK.
- `claude.ts`: `ClaudeBrain` over the Claude Agent SDK: its hooks, in-process MCP server and the owner's (`core/mcp.ts`), ledger of session costs, and the SDK messages as trace lines.
- `codex.ts`: the `openai` provider: Codex as a second brain for the roles that only read (`codex exec`; the key `openai.api_key` of `core/secrets.ts`, or the ChatGPT sign-in of `codex`), and its `openaiRoute`.
- `antigravity.ts`: the `google` provider: Google's Antigravity CLI `agy` as a third brain for the roles that only read (one process per request, deny rules in its per-run settings), its key (`google.api_key` of `core/secrets.ts`, or the sign-in `agy` keeps) and `googleRoute`.
- `sessions.ts`: `SessionStore` = (channel, who) → provider session id, so an agent resumes its conversation; a channel is a feature's id or a chat's, `who` a role or `department:<name>`.
- `auth.ts`: Claude Code identity isolated from the host's `~/.claude`; subscription or API key, one at a time.

`agents/`: the agents.
- `agents.ts`: agents = behaviour kinds over a Brain (Template Method), roles = data (personas).
- `roster.ts`: custom agents as files in `<home>/agents/<name>/`.
- `personas/`: agent prompts as files (`<role>/SOUL.md` + `BEHAVIOR.md`, shared `COMMON.md`).

`memory/`: the project's memory, one package.
- `index.ts`: the entry point: `Memory` wires its parts over one SQLite file (`node:sqlite`); a caller takes the part it needs (`harness`, `agents`, `human`, `cleanup`).
- The parts: `model` types and constants, `store` the SQL, `entities`, `notes`, `facts` (the only writer of a fact), `harness` what the gates write, `agent` what an agent recalls, remembers and is briefed with, `human` what a human sees and changes, `cleanup` lint, propose and apply.
- `tools.ts`: the tools an agent remembers and recalls with (`recall`, `remember`, `forget`), over `AgentMemory`.
- `export.ts`: the graph written as an Obsidian vault (`exportVault`).

`mail/`: the owner's mail, read-only.
- `oauth.ts`: the owner's sign-in to a mail provider as far as it is the same for all: authorization code with PKCE in the system browser, token cache kept in `core/secrets.ts` (`outlook.oauth`, `gmail.oauth`), refresh (`OAuth`).
- `graph.ts`: Microsoft Graph without the mail: `GraphAuth` (Outlook's sign-in on `OAuth`) and the authenticated GET; the inbox builds its Outlook source on it.
- `google.ts`: Google without the mail: `GoogleAuth` (Gmail's sign-in on `OAuth`) and the authenticated GET; the Gmail source builds on it.
- `mime.ts`: the MIME text of a Gmail message: encoded words, charsets, HTML to text, address lists; pure.
- `source.ts`: where mail comes from: `MailSource` (`OutlookSource` through Microsoft Graph, Gmail, a mock one, an MCP server for Outlook), `Mail`, `Meeting`, `InboxError`; no service.
- `mailboxes.ts`: `Mailboxes`, the inbox's registry: which mailboxes exist (at most one of each kind; the mock stands alone), each one's `MailboxConfig`, sign-in and source, whose mail it is.
- `inbox.ts`: the service over `mailboxes.ts`: reads the owner's Outlook and Gmail inboxes read-only (sign-in in the browser, PKCE) and sums mail up; a mailbox that fails does not stop the other; `Desk` is its agent's side (desk tools, persona, MCP fallback) and answers mail questions.

`integrations/`: the APIs of Slack, Telegram and Discord; their chat windows are in `ui/chat_apps/`.
- `slack.ts`: a note posted to a Slack channel through an incoming webhook (send only); `deliver` (post, notify on failure) and `connect` (check, test post, save) are the helpers its callers share.
- `slack_bot.ts`: Slack's Web API (calls, file download) and Socket Mode (acks each envelope, reconnects); `slack.ts` stays the one-way webhook.
- `telegram.ts`: Telegram's Bot API (calls, file download, markdown to Telegram HTML).
- `discord.ts`: Discord's REST calls, Gateway (heartbeat, resume) and the 2000-character cut of a reply.
- `git_host.ts`: GitLab and GitHub as the place a pushed branch becomes a request to merge: what differs between the two (`PROVIDERS`), a remote URL read as a project of one of them (`parseRemote`), the account behind a token and the requests of one project (`Hosts`, `GitHost`; `FakeGitHost` for tests), and what the repo bot reads and says there (`comments`, `canWrite`, `issue`, `comment`); no token leaves in an error (`scrubToken`).

`orchestrator/`: the gated flow only, one package: `state.ts` pure state machine, `slips.ts` the text of gate slips and review prompts, `service.ts` event in → persist → step → actions (and `stopRun`: one agent run aborted alone, recorded as a failed agent), `runner.ts` the agent job (retry, quota wait, brief, checks, QA in the app) returning the event, `ship.ts` a feature's git side (`Shipping`: its worktree, the push and the request to merge after the done gate, the look for the merge) returning its events, `bot.ts` the repo bot (`RepoBot`: answers `@luxebots` in a repo's issues, which start a feature, and in reviews of its own requests, which start a fix round; polled with the merges), `conductor.ts` the project's conductor (which job holds which file until its change is decided, a plan task waiting its turn, a refused write, red checks while another job is mid-edit run again), `store.ts` event log and which chat a feature answers to, `ports.ts` `Humans` (the port to a project's humans) and its fake, `record.ts` the record a deployed feature leaves in its repo.

`chat/`: a chat and its developer's turn.
- `lobby.ts`: the one place a human types; router, then developer, gated flow, gate answer or custom department; a handle per running turn of a chat (`stop`, `running`, `onTurn`), and `/btw`'s side question (`aside`), which needs neither the chat's lock nor its idleness.
- `context.ts`: context windows = Claude sessions, one per (channel, role); touches no feature state or cost; `fork` makes a new chat from an earlier message of the human.
- `autoresearch.ts`: the optimise loop of `/autoresearch`: the developer tries one change at a time in a local git worktree on `autoresearch/<id>`, the harness measures a command's `METRIC <name>=<number>` line, commits a change that improved it and puts the files back when not; never pushed or merged, one run per project, in memory.
- `rewind.ts`: where each chat's developer stood just before each message its human typed (the session and its last message): what a fork continues from.
- `steering.ts`: what the human types while a chat's developer works: each chat's queue, the steers not yet read, the ones carried into its next turn, `delivered` when the model has read one, and the harness's own notes (the watchdog's) that are never the human's; the lobby keeps one `Steering`.
- `fleet.ts`: the subagents a chat's developer has started, read off its `task` trace lines (and its log after a restart), and the control of its running request: what stops one of them; the lobby keeps one `Fleet`.
- `queue.ts`: the follow-ups a human queued in a chat while its developer worked, kept by the server (`<project>/queue.json`): one card is sent for each turn that ends `done`; it pauses when a turn stops or fails and after a restart.
- `approvals.ts`: tool calls that wait for a human before they run (`/settings approval`): `tool` slips, grants for the rest of a chat, a denial the model reads; and the chats that read the web, whose commands and kept things (a fact, a skill) wait whatever the mode.
- `changes.ts`: what a chat's developer left in the repo since a human last looked, kept as one change (an `Undo` of its own, the checks' verdict, the cost); passes on its own by `flow.selfPass` or puts a `change` slip to a human, and Reject puts the files back. `shellWatch` adds what the developer's shell commands changed, found with `repo/shadow.ts`. `view` and `diff` answer the Changes pane while the change is open.
- `turn_checks.ts`: the repo's checks at the end of a chat developer's turn (its `before_stop`): red sends it back a few times; the lobby gives it the chat's side.
- `watchdog.ts`: a cheap reviewer that reads a chat developer's running turn (`WatchdogAgent`, no tools) and tells the human, the developer or both (`/settings watchdog`); a feature's coders are not watched.

`reports/`: what a project is told about itself.
- `routines.ts`: scheduled read-only runs of a project (look, clean-up, report, news, memory clean-up); each may post to Slack.
- `retro.ts`: what keeps going wrong across the developer's changes and the features, with a rule or a check proposed for each (`/retro`).
- `stats.ts`: the scorecard: how the chat developer's changes and a project's features went, in numbers from its event logs.

`ui/`: the app and every window on it, one package.
- `server.ts`: node:http app (`createApp`: routes, lifespan; `light`: nothing runs unasked); `http.ts` request/reply/SSE plumbing and `router`/`authed`; `routes/*.ts` the handlers by area (`session`, `features`, `chat`, `slips`, `changes`, `memory`, `settings`, `export`, `static`).
- `export.ts`: a channel's log as one Markdown file or one self-contained HTML page (`exportLog`: header, transcript, every string redacted by `std/redact.ts`, every string escaped in HTML); `routes/export.ts` serves it (`GET /api/export`, raw only for the admin).
- `projects.ts`: `Projects` (the registry of projects; `of(req)` picks a project by the `x-luxebots-repo` header on a personal install); `server_record.ts` the home's record `<home>/server.json` (who runs the app: `readRecord`, `claimHome`, `liveRecord`, `dropRecord`).
- `project.ts`: `Project`, `buildProject`, `steer` (the one way a typed message reaches a chat's developer) and `Channels` (a project's channels, its one `Humans`: it logs and sends to every subscriber, which is what the web's stream, the terminal chat, the chat apps and the editor endpoint are: `human`, `state`, `trace`, `turn`, `job`, `slip`, `settle`, `delivered`; `jobs()` answers `GET /api/jobs`).
- `subagents.ts`: what a human does to one running agent beside the chat's Stop: `Subagents` stops, steers or revives a chat's subagent (the words go through the developer) and stops one task of a feature; the routes `POST /api/agents/stop|steer|revive` and `/subagent` both go through it.
- `slips.ts`: the slips waiting for a human, whose chat a slip is, and the one funnel every answer goes through (`GET /api/slips`, `POST /api/slips/answer`, `/approve`, `/reject`, buttons, the picker).
- `lines.ts`: `Lines` (a chat window's text; its messages are `ChannelMsg` of `core/wire.ts`; `turn`, `job`, `delivered`, `decision` and a tool's slip are live and never logged).
- `commands/`: slash commands (`table.ts` the one table with `secretRefusal` and `appBarred`, the rules about where a command is typed, `index.ts` `Commands`, `part.ts` the shape of a part, one file per area: `auth`, `secrets`, `setup`, `session`, `fork`, `subagent`, `features`, `inbox`, `git`, `mcp`, `retro`, `autoresearch`, `memory`, `export`, `apps`).
- `editor/`: VS Code. `chat.ts` the endpoint, `messages.ts` how it reads an editor request's messages, `picker.ts` every kind of slip (gate, change, tool) as VS Code's question picker and back, `tools.ts` VS Code runs the tools.
- `chat_apps/`: `chat_bridge.ts` the part of a messaging app as a chat window that does not depend on the app (shared `GuestLimiter`, persisted gate/change slips across restarts, company-server user mapping), and on it `telegram_chat.ts` Telegram, `discord_chat.ts` Discord and `slack_chat.ts` Slack (DMs, channels/threads via `@mention`, native streaming with fallback, commands through `/lux`, and shared company-server mode).
- `tui/`: the terminal chat (`client.ts` the HTTP client with its reconnecting stream, `screen.ts` the live area and the keys, `chat.ts` `TuiChat` and `runChat`, `style.ts` the ANSI painting).

Elsewhere:
- `web/`: React + TS (Vite) web UI, dark theme by default; the screen is panes the human arranges (Chats, Chat, Work, Changes, Preview, Office; drag a tab, drag a splitter, the Panes menu in the top bar). In `web/src/`: `main.tsx` and `App.tsx` at the root with the pure modules and the hooks, `components/` every other component, `styles/` the CSS, `blocks/` the tool blocks, `office/` the 3D office. `panes.ts` (pure: the layout tree and its operations, saved in `localStorage["panes"]`), `components/PaneArea.tsx` (the layout on screen; the Chat pane is built once and laid over its slot), `TopBar.tsx`, `ChatsPane.tsx` with `chats.ts` (the chat list grouped, and Work's "Waiting for you": the waiting slips), `ChatHead.tsx`, `Work.tsx`, `ChangesPane.tsx` with `changes.ts` (the open change and one file's diff; `Loader`), `PreviewPane.tsx` with `preview.ts` (which addresses may load). `web/src/office/` is the 3D office (three.js, every shape built in code, no asset files; `city.ts` the rooftop city around it). Pure modules checked by node tests: `md.ts` (the markdown reader; `Markdown.tsx` draws it), `compose.ts` (composer and the `KEYS` table), `dock.ts` (the queue: the server's follow-up cards with this tab's steers; progress, status line), `steer.ts` (the steering queue: what was steered into a running turn, `delivered`, giving it back on Esc), `slips.ts` (the slips waiting for the human, from `GET /api/slips` and the stream; `SlipCard.tsx` draws one), `alerts.ts` (what is new to raise as a desktop notification: new "Needs you" rows of the bell and turn ends), `feed.ts` (transcript view), `blocks.ts` (the tool blocks: `entries` makes them from the chat's lines; `blocks/` draws them: `Frame` the card with its state's dot, and the renderers, the Task block, folded thinking), `jobrows.ts` (the rows of the jobs panel, `Jobs.tsx`, and of the `Agents` table, `Agents.tsx`), `git.ts` (what the Git hosting card knows of GitHub and GitLab: the token pages, the host a repo ships through).
- `tests/`: `node:test` suite; `FakeBrain`, no network; test names are `test_` sentences. A file is named after what it tests (`<subject>.test.ts`); the server's tests are at the root, the web's pure modules' in `tests/web/`, and `tests/support/` holds the helpers, the fixtures and `setup.ts` (it isolates `LUXEBOTS_HOME`).
- `docs/architecture/`: design docs; `docs/research/`: research notes and what is left to do; `docs/guide.html`: the user guide (one page); `docs/diagrams/`: the architecture as diagrams, one self-contained HTML file per diagram and one question per diagram (inline SVG, drawn by hand with the diagram-design skill's default skin). Their index and conventions (what each box and arrow means, the budget, the file rules) are in `docs/architecture/core.md`, section "Diagrams"; `tests/diagrams.test.ts` checks the file rules and that every source file a diagram names exists. Redraw one when what it shows changes; a new one goes into the index.

## Layers

A folder is an area, not a layer: the layers run across the folders, inner to outer.

1. `std/aio`, `std/compat`, `std/difflib`, `std/redact`, `std/seal`, `core/wire`, `core/secrets`
2. `repo/repo`, `repo/undo`, `repo/git_guard`, `repo/widgets`, `std/toml`, `std/proc`, `core/flow`, `mail/oauth`, `mail/mime`, `core/secrets_migration`, `integrations/*`
3. `core/domain`, `core/home`, `core/users`, `core/git_config`, `std/background`, `repo/checks`, `repo/shadow`, `repo/cochange`, `repo/worktree`, `brains/auth`
4. `brains/brain`, `brains/sessions`, `core/settings`, `core/uilog`, `core/mcp`, `repo/browser`, `repo/trust`, `memory`, `mail/graph`, `mail/google`, `chat/changes`, `chat/approvals`, `chat/steering`, `chat/fleet`, `chat/queue`, `chat/rewind`, `chat/turn_checks`
5. `brains/codex`, `brains/claude`, `brains/antigravity`, `mail/source`
6. `agents/agents`, `mail/mailboxes`
7. `agents/roster`, `mail/inbox`, `chat/watchdog`
8. `orchestrator`
9. `chat/lobby`, `chat/context`, `chat/autoresearch`, `reports/*`
10. `ui` (with `cli.ts`)

A module imports only from layers before its own: never from an outer layer, and not from another module of its own layer either, though it sits in the same folder. `tests/layers.test.ts` enforces it: a new module goes into its `LAYERS`. Files of one package (`memory`, `orchestrator`, `ui`) may import each other.

## Checks

From the repo root:
- `npm run check` (`tsc --noEmit`, TypeScript 7)
- `npm run lint` (Biome)
- `npm test` (`node --test`, one file: `node --test --import ./tests/support/setup.ts tests/<file>.test.ts`)

Web UI, in `web/` (the director check is `tests/web/director.test.ts`, part of `npm test`):
- `npm run build` (to `web/dist`, which the server serves)

## Run

- Personal install: `node src/cli.ts --port 8765` (`npm start`). A VS Code chat works in the workspace it has open; anything else works in `workspaces/` under the folder the server starts in (git-ignored).
- A repo starts untrusted: its human types `/trust on` once per repo (tests: `personalApp` trusts its project). The personal install answers only `127.0.0.1`, `localhost` and `[::1]` as `Host`.
- Terminal chat: `npm run chat` (`node src/cli.ts chat`; `-p "text"` sends one message, `--continue` reopens the last one). It works in the folder it runs in and joins the app of this home, or builds a light one when none runs. It shows the gate slips of the features that answer to the chat (also after `--continue` or a reconnect), says `connection lost, retrying` once when the stream drops and `reconnected` when it is back, and shows a paused follow-up queue (`N queued, paused`; `/next` runs it again).
- One app per home: the process that runs the app records itself in `<home>/server.json` (it listens, claims the record, then starts); the default command and `serve` refuse to start beside a live record. A record is never written over unless it is judged stale. Do not start a second server on a home that already has one.
- Stopping an app (`App.stop`) aborts and waits for the turns and runs its requests started, in every project: a chat that built its own app leaves nothing running, and its cut-off work is picked up by the next start.
- Company server: `node src/cli.ts serve`; add a user with `node src/cli.ts user add <name> [--admin]`.
- Credentials: `node src/cli.ts secret list` (names and state, never a value), `secret set <name>` (the value from stdin or a hidden prompt; `--no-check` skips the provider check), `secret drop <name>`; with or without a server running (it picks a change up within seconds). Every older place is moved into `<home>/secrets.json` at the next start, the old files copied first to `<home>/pre-secrets/<time>/` (a rollback is putting them back and running the previous version).

## Rules

- No third-party package beyond those in `package.json` and `web/package.json`. Ask the human before installing anything; never `npm install -g`, `npm link` or `npx` an unknown package. A refused package freezes the part that needed it.
- Never restart a running luxebots or hrstcrew server without asking the human: it breaks their VS Code chats.
- Harness state lives in `.luxebots/` (git-ignored). Never delete `.luxebots/claude`, never run `/login` or `/logout`, never touch the host `~/.claude` or hrstcrew's `.hrstcrew/`.
- Agents never commit; the human does. Commit message: one line `type(scope): message`.
- What a change is reviewed against (tooling, layers, OOP and SOLID as used here, clean code, naming, tests, docs, and the commit, branch and pull request conventions on the host) is written down in `docs/standards.md`: read it before a pull request, and keep it true when a convention changes.
- Every file is LF (`.gitattributes`).
- Everything written is English: code, comments, docstrings, and `docs/` (markdown and HTML alike).
- Tests use `FakeBrain` and never the network.
- Product and feature names never contain "Claude".
- Web UI: no violet, one accent colour (gold, the human side); the gate slip is the only bold element.
- A behaviour change updates the matching file in `docs/architecture/`, and `docs/guide.html` when a user would see it.

## Architecture docs

Start at `docs/architecture/core.md` (layers, patterns, invariants, deliberate design decisions, the diagrams' index and conventions, index). Topic files: `agents.md`, `harness-loop.md`, `lobby-and-gates.md`, `vscode.md`, `chat-apps.md`, `web-ui.md`, `tui.md`, `office.md`, `auth-and-settings.md`, `company-server.md`, `inbox.md`, `orchestrator.md`. Diagrams: `docs/diagrams/` (start with `system-overview.html`).
