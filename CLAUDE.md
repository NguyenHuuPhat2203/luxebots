# luxebots

`luxebots` is a human-gated multi-agent software team harness: AI agents with roles (business analyst, tech lead, coders, QA, ...) run on a model provider, and a human approves each gate.
TypeScript on Node 24 (run directly, no build step for the server), source in `src/`, the React interface in `ui/` (`src/server/` is the server side), tests in `tests/`.

## Map

`src/` is folders by area, with `cli.ts` at its root: the entry point (`main`, which tells its caller this computer's key; `--open` works with `serve` only; the commands `serve`, `chat` (`chat`, `chatApp`), `secret` (`runSecret`) and `user`; `compose`, `editorToolsOf`, `shutdown`). It loads the composition root `server/compose.ts` only when an app is built; every command seals the home first, and every one but `user` then converts older data (`migrateFieldNames`, `migrateSecrets`) and opens the credential store's key. One line per module: this map is where a module's one-line purpose is written down.

`std/`: what Node lacks, and child processes; one package.
- `aio.ts`: waiting and cancelling: `Lock`, `Slots` (at most n at once, the urgent first), `Queue` (which can be bounded), `Latch`, `sleep`, `withTimeout`, `untilAborted`, and cancellation with `AbortSignal` (`startTask`, `TaskHandle`, `isAbort`, `abortError`).
- `background.ts`: tracked fire-and-forget tasks, so tests and shutdown can wait for them (`Background`; `stop` aborts them and waits).
- `csv.ts`: delimited text read piece by piece, as RFC 4180 writes it (`CsvReader`), and which separator it uses (`separatorOf`).
- `dates.ts`: how a date and a time are written (`isoDate`, `isoSeconds`, `hourMinute`, `dayMonthTime`) and `unixNow`.
- `difflib.ts`: the part of Python's `difflib` the harness uses: `SequenceMatcher`, and the `FileDiff` type.
- `errors.ts`: the error classes every layer shares (`InvalidValueError`, `SystemFailureError`, `isSystemFailure`) and an error as text (`errorText`, `networkFailureText`).
- `files.ts`: the small file helpers: `readJson` (a broken file's error names it) and `writeJson`/`writeTextAtomic` (a temporary file, then a rename), `readText`, `isFile`, `isDir`, `resolveReal`, `relativeTo`, `which`, `sha256Hex`, `fileStamp`.
- `metric_line.ts`: the `METRIC <name>=<number>` line a script prints (`readMetric`), for `/autoresearch` and endorsed metrics.
- `proc.ts`: child processes: start one (`launch`, a `.cmd` too, on Windows), run it to its end with a time limit while its output is gathered (`runToEnd`), stop it with everything it started (`stopProcessTree`), Windows' own programs by full path (`windowsProgram`); `openConsole` (a program in a window of its own, for the human), `openBrowser`, `recycle` (a file into Windows' Recycle Bin).
- `processes.ts`: what the agents and their commands use of the machine, CPU and memory (`MachineUsage`, `usageOf`; one PowerShell on Windows, `ps` elsewhere).
- `redact.ts`: text with its secrets and personal data taken out: `Redactor` finds them (the store's secrets in every encoding, vendor credentials, values of secret-named keys, emails, phones, cards, IBANs, ids next to their word, public IPs, MACs, home folders, the names the machine knows) and keeps one numbering of placeholders (`[email-1]`, `[secret:github.token]`) across a whole export; `redact`, and `redactTokens` for what is published (the same credential rules and the store's values; an assignment only when its value looks like a secret), and `holdsCredential` for what `/mcp add` refuses; pure, no I/O; lowers the risk, no guarantee.
- `seal.ts`: what the OS does for the credential store: it keeps the store's data key (`KeyKeeper`, `accountKeyKeeper`: DPAPI for this account on Windows, a key file outside the home elsewhere or under `LUXEBOTS_KEYS`), and `unseal` reads back what an older luxebots sealed, for `core/secrets_migration.ts`.
- `text.ts`: text and numbers as people read them: `splitLines`, `textOf`, `decimals`, `compactNumber`, `listFiles`, `splitForMessages`, `compareCodePoints`, `comparePaths`.
- `toml.ts`: a small TOML reader for a repo's `.luxebots/checks.toml` (`parseToml`; Node has none).
- `values.ts`: checks and small helpers on plain values: `Json`, `isRecord`, `isStringMap`, `toInteger`, `getOrCreate`.
- `web_call.ts`: what the HTTP clients of outside services share: a JSON call that retries once on a 429 (`jsonCall`), a download capped by size (`readCapped`), and the reconnect back-off (`backoff`).
- `xlsx.ts`: an Excel workbook (.xlsx) read piece by piece: its sheets, and a sheet's rows as text (`Workbook`, `XlsxError`); the zip and the XML are read here, as far as cells need it.

`core/`: the values every area shares, and where luxebots keeps its own state.
- `defaults.ts`: the two numbers the core and the desktop app share: `DEFAULT_PORT` and `CORE_STOP_MS`.
- `domain.ts`: domain objects shared by every layer; pure data, no I/O, no SDK imports (`BrainRequest`, `Toolkit`, `TraceEvent`, `Role`); also the model aliases (`ALIASES`, `asAlias`, `DEFAULT_MODEL`; Claude Code runs the newest model of each), the efforts and the cache TTLs (`CacheTtl`, `asCacheTtl`).
- `field_names_migration.ts`: converts what an older version kept under snake_case field names to camelCase, once, at start (`migrateFieldNames`, `withCamelCaseFields`): the JSON files and the JSON columns, copied first to `<home>/pre-field-names/<time>/`.
- `flow.ts`: what `checks.toml` says about the gated flow as plain values: `Flow` (steps, gates), `HoldRules` (its `[change_gate]`: what keeps a change for a human), a check's result and its text (`checksText`), `signals` (review hints read from a diff), `selfPass`, `fnmatch`, and a gate slip's key (`gateKey`, `gateOfKey`), and what a gate is called for a research squad (`gateName`). Pure.
- `git_config.ts`: the git hosts the owner connected (`GitConfig`), kept in `<home>/git.json` (mode 0600): each one's address and account, whether shipping is on, how often merges are looked for; its token is `github.token`/`gitlab.token` of `core/secrets.ts`, checked against its host before it is saved, read from the store at each use, and shown by nothing.
- `home.ts`: where luxebots keeps its own state (`homeDir`: `<install>/.luxebots`, override `LUXEBOTS_HOME`), a project's folder in it (`projectDir`), closes a folder to other accounts (`sealHome`, `sealFolder`), and the memory folder's files (`memoryFile`, `removeMemoryFile`; the human's writes go through `notes_journal.ts`).
- `mcp.ts`: the owner's own MCP servers for Claude's agents (`McpConfig`), kept in `<home>/mcp.json` (mode 0600): how each starts or where it is, on or off, which roles get it, whether it only reads; its headers or environment are `mcp.headers:<name>` / `mcp.env:<name>` of `core/secrets.ts`, shown by nothing; `http:` only to this machine (`cleartextRefusal`); `McpConfig.forRun` is what one run is handed.
- `notes_journal.ts`: the journal of the agents' memory notes (`NotesJournal`): every version a run or the human left, who and when (kept outside the notes' folder), `restore`, and a `write` that refuses a note changed since it was opened; `isNoteName` is the one rule of a note's file name.
- `release.ts`: which version of luxebots runs (`VERSION`, from `package.json`) and whether a newer one is out: `isOlderVersion`, `hourlyLookup` (at most one lookup an hour that never makes its caller wait), `ownRelease` (the newest GitHub release).
- `secrets.ts`: every credential luxebots keeps, in one JSON file `<home>/secrets.json` (mode 0600), each value encrypted under the home's data key (`openSecretKey`): `Secrets` (`get`, `has`, `set`, `put`, `drop`, `rename`, `list` without values, `onChange`, `refresh` for hot reload on the server's clock, `redactable` for the export's redactor only; a data key that does not open locks the store: nothing is written) and `KNOWN`, the one table of names (`<area>.<key>[:<scope>]`); `luxebots secret list|set|drop` is its CLI, the Keys & tokens card its web side.
- `secrets_migration.ts`: at start, renames the store's own old names (`RENAMED`: the Gemini key to `google.api_key`, Gmail's client secret to `gmail.client_secret`) and moves the older places (key files, `.env`, tokens in `git.json`, the bots' files, `inbox.json`, `routines.json`, sealed token files) into it, with a backup in `<home>/pre-secrets/` (`migrateSecrets`); once the store is sealed, the kept values are taken out of the older plain copies (`scrubPlainCopies`).
- `settings.ts`: per-role model and effort overrides edited with `/settings` (`Settings`), the watchdog switch (`/settings watchdog`), whether a written report is challenged on its own (`/settings challenge`), a feature's cost limit, the day's for all agents together and how many work at once (`cost`, `daily`, `parallel`).
- `uilog.ts`: the UI log of what humans saw per channel (`UiLog`: chat history, `/search`, the task list), `chatSource`, `SEARCH`, a chat forked from another's lines (`fork`), and `find` (words, `since`/`until`, newest first) with `title`, for `chat/chat_search.ts`.
- `users.ts`: personal keys for the company server (`luxebots serve`), kept only as SHA-256 hashes (`Users`, `LOCAL_USER`); a name that would open another folder is refused.
- `wire.ts`: the JSON shapes the server answers the web UI with (types only); handlers return them and `ui/src` imports them; also a check's live view (`JobView`) and the `job` message with `JobsBody`, the channel's messages (`ChannelMessage`, `SlipMessage`) and `AreaReply<S>`, the body of `POST /api/<area>`.

`repo/`: what the harness reads of, runs in and keeps of the repo it works in.
- `branches.ts`: what the human does with the branches from the Git pane (`runGitAction`): switch, create, merge, delete, commit, cherry-pick, revert, fetch, pull, push; nothing is forced, a conflict is taken back whole.
- `browser.ts`: a browser on the app under test, lent to QA as a few typed tools (`Browser`; Playwright, one origin only).
- `cache.ts`: values kept while the file they were read from is unchanged: `CachedJsonFile`, `readOnceSettled`, `stampOf`, `setBounded`.
- `checks.ts`: what a repo declares for the harness in `.luxebots/checks.toml` (`Checks`, `load`): checks (one marked `new_only` reports only the findings that are new since the last run on the same files: `findingsOf`, `newFindings`), its app for QA (`serve`), its flows, `[change_gate]`; `proposed` is the checks file a folder's installed checkers would declare; `runChecks` runs each check as a live job that reports `job` updates (`JobUpdate`).
- `cochange.ts`: which files of the repo change together, read from its git log (commits that touch many files dropped, renames followed), once per HEAD; the conductor's coupling (`CochangeGraph`, `cochange`, `isCoupled`).
- `erd.ts`: `erd`: the tables of a database as an ERD in Mermaid's words, with the keys it declares and the ones its names suggest (dashed); pure.
- `file_kinds.ts`: which extensions are delimited text, workbooks, Parquet, SQLite or notebooks (`TABLE_EXTENSIONS` and the rest, `endingIn`).
- `files.ts`: the files of a repo for the Files pane: `readSource`, `saveSource`, `makeFile`, `renameFile` and `deleteFile`, only of what `shownFiles` lists (git's, not ignored, and the tables, notebooks, PDFs and pictures git ignores); a save names the hash of what it was made from, and keeps the line endings of the lines nobody touched.
- `git_guard.ts`: what a shell command would do with git, read without running it (`gitGuard`): the refusal an agent reads for a write, a push or a program git is told to run, found under wrappers, shells and substitutions; pure; `brains/claude_hooks.ts` asks it before each shell call.
- `history.ts`: what the Git pane shows of a repo: branches and tags (`listRefs`), commits (`listCommits`), one commit's files and diffs, what is not committed (`uncommittedFiles`); read only.
- `pdf.ts`: `pdfTool`: the tool `read_pdf`, the words of a PDF of the repo by page or where words stand in it (pdf.js, each read in a process of its own); `askedIn`: what the model reads of a question asked in a PDF.
- `repo.ts`: what the harness reads of a repo without a model: a `fingerprint` of its files, an id of their content that a commit does not change (`workingTreeId`) and a short map of them (`repoMap`), `searchFiles` for the composer's `@`, and the safe ways to call git (`gitRead`, `gitOutput`, `isSafeRef`, `isSafeRemote`); no git command runs a program the repo's own config names (`repoConfigRefusal`, `writeConfigRefusal`).
- `shadow.ts`: what a shell command changed in a git work tree (`ShellChangeWatcher`), found by git snapshots (a private git dir, the repo's own git state is never touched) before and after it.
- `sqlite.ts`: `readSqlite`: some rows of a table or view of a SQLite file, never written, each read in a process of its own that can be ended; `shapeOf`: its tables without a row; `eachRow`.
- `summary.ts`: `summaryOf`: what each column of a data file holds, counted over all its rows by the app itself.
- `tables.ts`: `readAll` (every row) and `readTable`: some rows of a data file of any size as text: CSV, TSV, a sheet of an Excel workbook, Parquet (`hyparquet`), a table of a SQLite file.
- `trust.ts`: whether its human trusts a repo (`Trust`, `/trust`; `on` grants only what was last listed), kept in the project's state and never in the repo: until then its CLAUDE.md, `.claude/` and checks are left out and what executes waits for a human; the checks file is pinned by its hash.
- `undo.ts`: the files a coder's task wrote, kept as they were before it so a Reject puts them back (`TaskUndo`), and the diffs of the change (`core/flow.ts` reads review hints from them); `patch` is one file as a unified diff and `edited` the files a Reject would leave, both for the Changes pane. Lines are compared without their endings, which are counted apart.
- `widgets.ts`: what a known CLI's output says (test counts, type errors, build time), read without a model: `reader` for a live command, `viewOf` for a finished output. Pure.
- `worktree.ts`: the git worktree a feature works in, from its creation inside a sandbox folder (and its `[git] setup`, run again when it never finished) to the commit and push that ships it (`createWorktree`, `commitAndPush`; and the local worktrees: an optimise run's, never pushed, and a task's, whose work `bringBack` puts into the repo's folder uncommitted and `takeIn` brings up to that folder); the host's token travels in the environment only, and every git call turns off hooks, fsmonitor and the `ext::` transport.

`brains/`: the model providers.
- `antigravity.ts`: the `google` provider: Google's Antigravity CLI `agy` (`AntigravityBrain`, a `CliBrain`) as a third brain for the roles that only read (one process per request, deny rules in its per-run settings), its key (`google.api_key` of `core/secrets.ts`, or the sign-in `agy` keeps) and `googleRoute`.
- `auth.ts`: Claude Code identity isolated from the host's `~/.claude` (`ClaudeAuth`); subscription or API key, one at a time; the subscription is signed in to in Claude Code's own window (`signIn`), and luxebots sees neither code nor token; the run's environment is built at each use from the secret store (`runEnv`), the key is never kept in a field.
- `brain.ts`: `Brain` = the model provider behind an agent (Strategy); `BrainError`, `UnsupportedRequestError` (the engine cannot serve the request; never retried), `Shaped` (a decorator: shapes a request and words a refusal for people), `FakeBrain`, `costLine`, and `ByModel`, which sends each request to the provider its model names (one `ProviderRoute` per extra provider); no SDK.
- `claude.ts`: `ClaudeBrain` over the Claude Agent SDK: the adapter that builds a run's options (with the owner's MCP servers of `core/mcp.ts`) and reads its messages, and keeps the ledger of session costs. The MCP server, the values, the hooks, the prompt and the trace lines are the five `claude_*` modules.
- `claude_cli.ts`: the Claude Code installed on this machine, which luxebots uses and never brings, installs or updates by itself: `findClaude` (`LUXEBOTS_CLAUDE`, PATH, `~/.local/bin`) and `ClaudeCli`: its version, why it cannot serve a run (missing, or older than `MIN_CLAUDE`), a newer stable one, and `update` (its own `claude update`, only when a human asks).
- `claude_hooks.ts`: what Claude Code runs around a tool call: `Budget`, `Crew`, the fence (luxebots' state and the repo's `.git`), the approval gates, the spawn guard of a run with a shell, the git and shell guards (`repo/git_guard.ts`), the web filter; `claudeHooks` assembles a run's hooks.
- `claude_models.ts`: which models a human can pick, asked of the machine's Claude Code (`ClaudeModels`, `choicesOf`).
- `claude_prompt.ts`: the follow-ups typed while a Claude run works (`FollowUps`), which are part of its prompt.
- `claude_sdk.ts`: what Claude's SDK is lent: the in-process MCP server for the harness's tools (`sdkServer`).
- `claude_trace.ts`: the SDK's messages of a Claude run as trace lines (`traceMessage`, `RunTrace`).
- `claude_values.ts`: what Claude's SDK messages carry, read as plain values: tool names (`MCP_PREFIX`, `unprefixed`), and a run's tokens and cost (`usageOf`, `promptTokens`, `runCostSince`).
- `cli.ts`: a provider that is a command-line program run once per request (Template Method `CliBrain`): what it refuses (`Notes`; `READ_ONLY_NOTES` is the table of the read-only engines), prompt, start, JSON lines to a fold (`Engine`, `ProcessPlan`, `Fold`, `conclude`), stop on abort; `CodexBrain` and `AntigravityBrain` extend it.
- `codex.ts`: the `openai` provider: Codex (`CodexBrain`, a `CliBrain`) as a second brain for the roles that only read (`codex exec`; the key `openai.api_key` of `core/secrets.ts`, or the ChatGPT sign-in of `codex`), and its `openaiRoute`.
- `meter.ts`: what the process may still use of its provider: `Meter` (the last quota reading any agent reported, and what the day has cost, in `<home>/spend.json`) and `Metered`, the brain `compose` gives every project, chat, routine and the inbox, which tells it and starts no run over the day's budget.
- `sessions.ts`: (channel, who) → provider session id, so an agent resumes its conversation (`SessionStore`, `JsonSessionStore`, `InMemorySessionStore`); a channel is a feature's id or a chat's, `who` a role or `department:<name>`.

`agents/`: the agents.
- `agents.ts`: `Agent` = a behaviour over a Brain (Template Method), roles = data (personas, `loadPersona`); the callbacks lent to a run are one `RunHooks`; the feature's kinds (`CoderAgent`, `ReviewAgent`, `TechLeadAgent`, `agentFor`); what a research squad's roles run with (`SQUAD_SEATS`: personas, rules, extra tools, write fence); `schema` and `WRITE_TOOLS` are shared with the lobby's agents.
- `lobby_agents.ts`: the agents behind the lobby: `DeveloperAgent` (with `CREW` and `skillWriter`; `SINGLE_AGENT_TRAITS` says what differs for each agent a Single can be: persona, whether it writes, has a crew, works in its own copy), `MethodReviewAgent`, `AsideAgent`, `DeskAgent`, `DepartmentAgent`, `RouterAgent` (`RoutingDecision`), `WatchdogAgent` (`WatchdogVerdict`) and `AnswerCheckAgent`.
- `model_output.ts`: checked readers of a model's structured output (`recordOf`, `textAt`, `listAt` and the rest).
- `roster.ts`: custom agents as files in `<home>/agents/<name>/` (`Roster`).
- `personas/`: agent prompts as files (`<role>/SOUL.md` + `BEHAVIOR.md`, shared `COMMON.md`; `adviser/` for the agents that read and advise, `method-review/` for the reviewer of a claim, `research/<role>/` for a research squad).

`memory/`: the project's memory, one package.
- `index.ts`: the entry point: `Memory` wires its parts over one SQLite file (`node:sqlite`; its options are `{ now, secrets }`); a caller takes the part it needs (`harness`, `agents`, `human`, `cleanup`).
- `model.ts`: the memory's types and constants, and `searchKeys`, the search keys of a fact.
- `memory_store.ts`: the SQL (`MemoryStore`).
- `rows.ts`: SQL row types and their checked readers.
- `search_index.ts`: the full-text index (`SearchIndex`).
- `file_hashes.ts`: hashes of repo files, and staleness (`FileHashes`).
- `entities.ts`: the things facts are about, repo paths among them (`Entities`).
- `notes.ts`: the notes' folder as part of the memory (`Notes`).
- `facts.ts`: `Facts`, the only writer of a fact; it counts how often a fact was briefed and what followed.
- `harness.ts`: what the gates and a chat's answers write (`HarnessMemory`: `chatAnswered`, `enforced`).
- `agent.ts`: what an agent recalls, remembers and is briefed with (`AgentMemory`).
- `human.ts`: what a human sees and changes (`HumanMemory`).
- `cleanup.ts`: lint, propose and apply (`MemoryCleanUp`).
- `scrub.ts`: what an agent must not write into the memory (a secret, invisible characters, an order to agents).
- `tools.ts`: the tools an agent remembers and recalls with (`recall`, `remember`, `forget`; `memoryTools`).
- `export.ts`: the graph written as an Obsidian vault (`exportVault`).

`mail/`: the owner's mail, read-only.
- `google.ts`: Google without the mail: `GoogleAuth` (Gmail's sign-in on `OAuth`) and the authenticated GET (`googleGet`); the Gmail source builds on it.
- `inbox.ts`: the service over `mailboxes.ts` (`Inbox`): reads the owner's Outlook and Gmail inboxes read-only (sign-in in the browser, PKCE) and sums mail up; a mailbox that fails does not stop the other; `InboxDesk` is its agent's side (desk tools, persona, MCP fallback) and answers mail questions.
- `inbox_config.ts`: `InboxConfig`, and reading and writing `inbox.json`.
- `mail_listing.ts`: one mail as the model reads it, the listing of a conversation, and the mail since the last digest.
- `mail_store.ts`: the inbox's store (`MailStore`): the mail kept in `inbox.db` (each with its mailbox), the summaries, each mailbox's cursor and the digest marks.
- `mailboxes.ts`: `Mailboxes`, the inbox's registry: which mailboxes exist (at most one of each kind; the mock stands alone), each one's `MailboxConfig`, sign-in and source, whose mail it is; one table says what differs by real kind.
- `microsoft_graph.ts`: Microsoft Graph without the mail: `GraphAuth` (Outlook's sign-in on `OAuth`) and the authenticated GET (`graphGet`); the inbox builds its Outlook source on it.
- `mime.ts`: the MIME text of a Gmail message: encoded words, charsets, HTML to text, address lists; pure.
- `oauth.ts`: the owner's sign-in to a mail provider as far as it is the same for all: authorization code with PKCE in the system browser, token cache kept in `core/secrets.ts` (`outlook.oauth`, `gmail.oauth`), refresh (`OAuth`).
- `source.ts`: where mail comes from: `MailSource` (`OutlookSource` through Microsoft Graph, `GmailSource`, `MockSource`, an MCP server for Outlook), `Mail`, `Meeting`, `InboxError`; no service.

`integrations/`: the APIs of Slack, Telegram, Discord and the git hosts; the chat windows are in `server/chat_apps/`.
- `chat_transport.ts`: what the chat APIs share: the web socket as they use it (`WebSocketLike`, the close codes), HTML escaping and the report of a handler that failed.
- `discord.ts`: Discord's REST calls (`Rest`, over `std/web_call.ts`), Gateway (`Gateway`: heartbeat, resume) and the 2000-character limit of a message (`MESSAGE_CHARS`).
- `fake_git_host.ts`: `FakeGitHost` for tests.
- `git_api.ts`: what both git hosts' adapters share: `HostApi` (the calls), checked readers of a payload's fields, the tail of a CI log.
- `git_contract.ts`: the port to a git host (`GitHost`, `MergeRequests`, `ProjectConversation`), its types and errors (`GitHostError`, `HostDownError`), the facts that differ by provider (`PROVIDER_FACTS`) and `scrubToken`; no token leaves in an error.
- `git_host.ts`: the table of the two hosts (`PROVIDERS`, `realHosts`) and a remote URL read as a project of one of them (`parseRemote`).
- `github_host.ts`: GitHub as a `GitHost`: the account behind a token and the pull requests of one project, with what the repo bot reads and says there (`GitHubHost`).
- `gitlab_host.ts`: GitLab as a `GitHost`, with its merge requests (`GitLabHost`).
- `slack.ts`: a note posted to a Slack channel through an incoming webhook (send only); `deliver` (post, notify on failure) and `connect` (check, test post, save) are the helpers its callers share.
- `slack_bot.ts`: Slack's Web API (`Web`: calls, file download) and Socket Mode (`Socket`: acks each envelope, reconnects), over `std/web_call.ts`; `slack.ts` stays the one-way webhook.
- `telegram.ts`: Telegram's Bot API (`TelegramBot`: calls, file download; `markdownToTelegramHtml`).

`orchestrator/`: the gated flow only, one package. The clock (`now`) is passed down to the conductor, the runner and `Shipping`.
- `state.ts`: the pure state machine (`Feature`, `step`; a feature's `squad`, software or research, and its steps `SQUAD_STEPS`); its handlers emit the bookkeeping actions too (`DropUndo`, `WriteRecord`, `DropWorktree`, `Repushed`); `FROZEN_WHILE_OFF` says which actions still run while the flow is off.
- `slips.ts`: the text of gate slips and review prompts, and the words of each kind of squad (`SQUAD_SLIPS`).
- `orchestrator.ts`: `Orchestrator`: event in → persist → step → actions (and `stopRun`: one agent run aborted alone, recorded as a failed agent; `retry`: a halted feature or a failed ship goes on; `fix`: a fix round on an open request, for its CI, its conflicts or what the human says; `cancel`).
- `runner.ts`: the agent job (`AgentRunner`: retry, quota wait, brief, checks, QA in the app) returning the event.
- `ship.ts`: a feature's git side (`Shipping`: its worktree, the push and the request to merge after the done gate, the look for the merge, the CI and the conflicts) returning its events.
- `bot.ts`: the repo bot (`RepoBot`: answers `@luxebots` in a repo's issues, which start a feature, and in reviews of its own requests, which start a fix round; polled with the merges).
- `conductor.ts`: the project's conductor (`Conductor`: which job holds which file until its change is decided, a plan task waiting its turn, a refused write, red checks while another job is mid-edit run again).
- `feed.ts`: what a feature's events teach the project's memory (`MemoryFeed`).
- `finish.ts`: what is left to do in the repo when a feature ends or starts over (its undo files dropped, the record of a deployed one written: `Finish`).
- `store.ts`: the event log, and which chat a feature answers to (`EventStore`).
- `ports.ts`: `Humans` (the port to a project's humans) and its fake `FakeHumans`.
- `record.ts`: the record a deployed feature leaves in its repo.

`chat/`: a chat and its developer's turn.
- `agent_picks.ts`: which agent a chat's Single is, for good (`AgentPicks`, `<project>/agent_picks.json`); the analyst is in `analyses.ts` and the software engineer is stored nowhere.
- `analyses.ts`: which chats are analysis tasks, for good (`Analyses`, `<project>/analyses.json`): their developer works as a data analyst, in the project's folder.
- `answer_check.ts`: the self-check of an analysis (`AnswerCheck`): before the analyst's turn ends, a reader without tools holds the answer against what the turn's commands printed; what does not agree sends it back once, then is said to the human.
- `approvals.ts`: tool calls that wait for a human before they run (`Approvals`, `/settings approval`): `tool` slips that show the whole call, grants for the rest of a chat (none for a member's or guest's call), a denial the model reads; and the chats that read the web, whose commands and kept things (a fact, a skill) wait whatever the mode.
- `autoresearch.ts`: the optimise loop of `/autoresearch` (`AutoResearch`): the developer tries one change at a time in a local git worktree on `autoresearch/<id>`, the harness measures a command's `METRIC <name>=<number>` line, the baseline several times, commits a change that improved it by more than the baseline's own spread and puts the files back when not (`verdictOf`: supported, not decided, no gain seen); never pushed or merged, one run per project, in memory.
- `canvas.ts`: the figures the project's agents made (`Canvas`, `<project>/canvas/`): what `show_figure` shows and the pictures a chat's developer leaves in its change (`collect`), each version kept by the hash of its bytes, and what the human changed by hand as the next one (`change`); QA's screenshots are listed with them. The Canvas pane reads it.
- `challenge.ts`: "Challenge this" in an analysis (`Challenges`): the claim read from the chat's log, the method reviewer's card, its answer, and the challenge that starts by itself when a `report.md` under `analysis/` is written (`<project>/challenges.json`).
- `change_slip.ts`: the words and data of the slip that puts a chat's change to a human (`changeSlip`): its files, what the checks said, what to look at first.
- `change_store.ts`: the `changes` table (`ChangeStore`).
- `changes.ts`: what a chat's developer left in the repo since a human last looked, kept as one change (`Changes`): passes on its own by `selfPass` or puts a `change` slip to a human, and Reject puts the files back; `view` and `diff` answer the Changes pane while the change is open, `putBack` puts one file back.
- `chat_search.ts`: `search_chats`, the owner's developer's read-only look into its other chats (`searchChatsTool`, `whenOf`), over `UiLog.find`; never a chat that holds web or mail text.
- `context.ts`: context windows = Claude sessions, one per (channel, role) (`Context`: `new`, `clear`, `compact`, and `fork`, a new chat from an earlier message of the human); touches no feature state or cost.
- `copies.ts`: the tasks that work in a copy of the code, a git worktree of their own (`Copies`, `<project>/copies.json`): made at a chat's first developer turn, brought into the folder (`bring`), made a request to merge (`request`), mixed with what changed in the folder (`mix`), thrown away (`discard`); a fork shares its chat's.
- `data_guard.ts`: an analysis's data originals for one turn (`DataGuard`).
- `department_answers.ts`: a message answered by a custom department or the inbox's desk (`DepartmentAnswers`).
- `developer.ts`: a turn of a chat's developer (`DeveloperTurn`): the chat's agent built with its tools, memory, approvals, checks and steering, and the change it leaves; the method reviewer's turn too (`review`).
- `developer_checks.ts`: the repo's checks at a turn's end, on the chat's side (`DeveloperChecks`).
- `developer_memory.ts`: the developer's memory tools, its brief and the notes' journal (`DeveloperMemory`).
- `figure_edits.ts`: what the human may change by hand, by figure kind (`EDITORS`).
- `figure_formats.ts`: the figure kinds, their limits and content checks (`KINDS`, `kindOf`).
- `fleet.ts`: the subagents a chat's developer has started, read off its `task` trace lines (and its log after a restart), and the control of its running request: what stops one of them (`Fleet`).
- `follow_up_queue.ts`: the follow-ups a human queued in a chat while its developer worked, kept by the server (`FollowUpQueue`, `<project>/queue.json`): one card is sent for each turn that ends `done`; it pauses when a turn stops or fails and after a restart.
- `gate_answers.ts`: a gate's lines in a chat, and a gate answered in words (`GateAnswers`, `gateAnswerText`).
- `humans.ts`: what the lobby says to the humans of a chat: the ports the chat modules declare piece by piece, put together (`ChatHumans`), and its in-memory fake (`FakeChatHumans`).
- `lobby.ts`: the one place a human types (`Lobby`): router, then developer, gated flow, gate answer or custom department (`say`, `stop`, `running`, `develop`, `answerSlip`, `aside`, `challenge`, `settleChallenge`); it keeps the agent picked for a chat and the kind of squad; its collaborators are required options, built by the composition of a project (`server/project.ts`).
- `message_routing.ts`: what a message runs on and where it goes (`MessageRouter`, `resolveRun`, `destinationOf`).
- `metrics.ts`: the metrics the human endorsed (`Metrics`, `<project>/metrics.json`): the brief of an analysis turn, the tool `endorse_metric` and the question it asks, and the lapse when a metric's script changes.
- `open_change.ts`: one open change and its summary (`OpenChange`).
- `originals.ts`: the data files as they were before an analysis works beside them (`Originals`, `<project>/originals/`): a copy of each, git's or ignored, and after each command which of them it changed.
- `rewinds.ts`: where each chat's developer stood just before each message its human typed (`Rewinds`: the session and its last message): what a fork continues from.
- `seats.ts`: who speaks in a chat and what each seat may do: one policy per seat (`SEATS`, `policyOf`, `modeFor`, `modelFor`), so a turn asks the table instead of branching on the seat; `ASK_ONLY`, the guest's `GUEST` kit.
- `shell_windows.ts`: the git snapshots around a developer's shell commands, so their changes join the chat's change (`ShellWindows`).
- `show_figure.ts`: the tool `show_figure` (`showFigureTool`): a picture, a PDF, a page, an SVG, a diagram kept as Mermaid's words or a chart kept as its values (Plotly's JSON), with the script and data files it was made from.
- `side_questions.ts`: `/btw`'s side question, which needs neither the chat's lock nor its idleness (`SideQuestions`).
- `steering.ts`: what the human types while a chat's developer works (`Steering`): each chat's queue (a message enters a turn only from that turn's seat), the steers not yet read (`tell`, which also denies the waiting tool calls through `denyForText`, `withdraw`, `unread`), the ones carried into its next turn, `delivered` when the model has read one, and the harness's own notes (the watchdog's) that are never the human's.
- `turn_aftermath.ts`: what happens when a developer's turn ends (`TurnAftermath`).
- `turn_checks.ts`: the repo's checks at the end of a chat developer's turn (`turnChecks`, its `before_stop`): red sends it back a few times.
- `turn_reader.ts`: what the readers of a running turn share: the bounded tail of its trace (`TraceTail`, `clip`) and the reader's bill (`ReaderBill`).
- `turns.ts`: the turns of the chats (`Turns`): one at a time per chat, which of them a Stop reaches (`stop`, `running`), and how a chat's last one ended.
- `watchdog.ts`: a cheap reviewer that reads a chat developer's running turn (`Watchdog`, over `WatchdogAgent`, no tools) and tells the human, the developer or both (`/settings watchdog`); a feature's coders are not watched.

`reports/`: what a project is told about itself.
- `retro.ts`: what keeps going wrong across the developer's changes and the features, with a rule or a check proposed for each, each citing the evidence lines it comes from (`Retro`, `/retro`).
- `routines.ts`: scheduled read-only runs of a project (`Routines`: look, clean-up, report, news, memory clean-up), reading only its repo; each may post to Slack, redacted.
- `stats.ts`: the scorecard: how the chat developer's changes and a project's features went, in numbers from its event logs (`scorecard`, `computeScorecard`).

`server/`: the app and every window on it, one package.
- `compose.ts`: the composition root: `compose` builds the inbox, the bots, the hub, the editor endpoint and `Projects` from `Parts`, which `personalParts`, `chatParts` and `serverParts` make (the ledger and the MCP config are held once).
- `server.ts`: the node:http app (`createApp(context, editor, options)`: routes, lifespan; `light`: nothing runs unasked).
- `server_record.ts`: the home's record `<home>/server.json`, who runs the app (`readRecord`, `claimHome`, `liveRecord`, `dropRecord`).
- `local_access.ts`: this computer's key, which a personal install asks of every caller (`LocalAccess`, kept as `local.access_key`; `holdsKey`, a client's check that an app holds it before it sends it).
- `http.ts`: request, reply and SSE plumbing: `router`, `authed`, `adminOnly` (the admin guard of a route), the host and origin checks, the headers that forbid framing and keeping, and `PROJECT_HEADER` (`x-luxebots-repo`).
- `projects.ts`: `Projects`, the registry of projects (`forRequest` picks one by the `x-luxebots-repo` header on a personal install; the home is no project; `connectionsChanged(isAdmin)` tells who hears that a chat app's connections changed).
- `project.ts`: `Project` and `buildProject`, which wires one project's chat side and its owner's parts; `steer` (the one way a typed message reaches a chat's developer, the editor endpoint's too), `shapedBy` (its brain) and `Channels` (a project's channels, its one `Humans`: it logs and sends to every subscriber, which is what the web's stream, the terminal chat, the chat apps and the editor endpoint are; `jobs` answers `GET /api/jobs`).
- `subagents.ts`: what a human does to one running agent beside the chat's Stop: `Subagents` stops, steers or revives a chat's subagent (the words go through the developer) and stops one task of a feature; the routes `POST /api/agents/stop|steer|revive` and `/subagent` both go through it.
- `slips.ts`: the slips waiting for a human, whose chat a slip is (`lobbySlips`, `kindOf`, `asking`), and the one funnel every answer goes through (`decide`; `takeCopy` and `dropCopy` for a task's copy).
- `lines.ts`: `ChatTranscriber` (a chat window's text; its messages are `ChannelMessage` of `core/wire.ts`; what `isLogged` leaves out is live only) and `SLIP`, the one table of what differs by slip kind (`SlipFacts`).
- `images.ts`: what a human may attach to a message: how many images and PDFs (`MAX_ATTACHMENTS`) and how large each is (`MAX_IMAGE_BYTES`, `MAX_PDF_BYTES`).
- `export.ts`: a channel's log as one Markdown file or one self-contained HTML page (`exportLog`: header, transcript, every string redacted by `std/redact.ts`, every string escaped in HTML); `routes/export.ts` serves it (`GET /api/export`, raw only for the admin).
- `routes/`: the handlers by area: `session.ts`, `features.ts`, `chat.ts`, `slips.ts`, `changes.ts`, `code.ts`, `repo.ts`, `canvas.ts`, `machine.ts` (the models, what the agents use), `challenge.ts`, `metrics.ts`, `memory.ts`, `settings.ts`, `export.ts`, `static.ts`.
- `commands/`: slash commands: `table.ts` (the one table `COMMANDS` with `secretRefusal` and `appBarred`, the rules about where a command is typed), `index.ts` (`Commands`), `part.ts` (the shape of a part, `reply` and `refuse`), and one file per area: `auth.ts`, `secrets.ts`, `setup.ts`, `update.ts`, `session.ts`, `fork.ts`, `subagent.ts`, `features.ts`, `inbox.ts` (also the parsing and wording of `/inbox` and `/routine`: `inboxCommand`, `routineCommand`), `git.ts`, `mcp.ts`, `retro.ts`, `autoresearch.ts`, `memory.ts`, `export.ts`, `apps.ts` (also `appChatCommands`: `/repo` and `/stop`, answered by the chat apps' bridges, listed by `/help` and the palette).
- `editor/`: VS Code: `endpoint.ts` (`EditorEndpoint`), `turn.ts` (one editor turn across requests), `completion.ts` (the request read once, the reply's JSON), `messages.ts` (how it reads an editor request's messages), `picker.ts` (every kind of slip as VS Code's question picker and back), `tools.ts` (VS Code runs the tools).
- `chat_apps/`: the messaging apps as chat windows.
  - `chat_bridge.ts`: the part that does not depend on the app (`ChatBridge`); `hub.ts`: what the server lends a bridge (`Hub`: the projects and the commands).
  - `outbox.ts`: what a bridge says to its chats (`Outbox`: one per chat, filled by a follower of every project's channel; `plainLinks`); `live_message.ts`: the message a running turn is shown in, edited at most every `EDIT_INTERVAL_MS` (`LiveMessage`, `LiveMessages`).
  - `bot_file.ts`: one bot's file `<root>/<name>.json`: who is allowed, who waits, the owner, the slips that survive a restart (`BotFile`); `bot_admin.ts`: the admin side of a bot: the tokens it follows in the store, what `/<name>` does with them, the users and the owner (`BotAdmin`); `bot_access.ts`: who may use and press what (`BotAccess`).
  - `chat_commands.ts`: the `/` commands a bridge answers itself: `/start`, `/repo`, `/stop`, `/steer` (`ChatCommands`); `slip_book.ts`: the slips sent with buttons, waiting, answered, kept over a restart (`SlipBook`).
  - `guest_limiter.ts`: the rate limits of a server channel's read-only guests (`GuestLimiter`); `image_download.ts`: an image's download with its cap (`downloadImages`); `failure_log.ts`: the bot's last failure (`FailureLog`); `bounded.ts`: caches that stay bounded (`rememberBounded`, `dropOldest`, `DirectMessageCache`).
  - `telegram_chat.ts` (Telegram), `discord_chat.ts` (Discord; what it says out is `discord_out.ts`, `DiscordOut`) and `slack_chat.ts` (Slack: DMs; commands go through `/lux`); `slack_channels.ts` says who the Slack bot is and which channel messages are for it, `slack_people.ts` the people it talks to (names, DMs, attached images), `slack_out.ts` what it says out (`SlackOut`).
- `tui/`: the terminal chat: `client.ts` (`Client`, the HTTP client with its reconnecting stream), `screen.ts` (the live area and the keys), `terminal_chat.ts` (`TuiChat`, `PrintChat`, `runChat`), `transcript.ts` (the finished text), `turn_status.ts` (the running turn's status and queue counts), `dock.ts` (the slips waiting for the human: the frame, the keys that answer, a Reject's reason; `SlipDock`), `own.ts` (the commands only the terminal has and Tab's completion; `OwnCommands`), `style.ts` (the ANSI painting).

Elsewhere:
- `ui/`: what a human sees, React + TS (Vite): the desktop app's window on a personal install and a browser's page on a company server (`src/server/` is the server behind it); dark theme by default; the projects and the tasks of the open one at the left, then panes the human arranges (Chat, with the files, web pages, the Git graph and the Office opened beside it as tabs of its own, and its tools Team, Files, Canvas, Git, a chat's change being a part of Git; drag a tab, drag a splitter, the View menu in the bar). Pure modules are checked by the node tests in `tests/ui/`; a component only draws. `ui/src/`:
  - At the root: the start and the shell: `main.tsx`, `App.tsx`, `types.ts`, `api.ts`, `shared.tsx`, `desktop.ts`, `asset_imports.d.ts`, `rendering.ts`, `bounded_map.ts`, `recent_map.ts`, `poll_loop.ts`, `format.ts`. `api.ts` drops a stale reply with `Latest`; `desktop.ts` is what the desktop app lends the page; `format.ts` is how the page writes a number, an agent's name or a check's result.
  - The app's state: `useAppModel.ts`, `useWorkspace.ts`, `useStatus.ts`, `useConversation.ts`, `useComposerPick.ts`, `useGitPaneState.ts`, `useMiddleColumn.ts`, `useSettingsSheet.ts`, `useTaskActions.ts`, `useScreenLayout.ts`, `useCtrlKey.ts`, `useStableList.ts`, `useStored.ts`, `useNav.ts`, `useSide.ts`, `useFloat.ts`, `floating_window.ts`, `usePanes.ts`, `pane_layout.ts`, `pane_dom.ts`, `useSlotOverlay.ts`, `useSplitterDrag.ts`. `pane_layout.ts` is the layout tree and its operations (pure), saved in `localStorage["layout"]`; `useStored` is localStorage state, written by its setter only.
  - The stream and its lists: `useFeed.ts`, `useFeedStream.ts`, `stream_routes.ts`, `event_stream.ts`, `useLists.ts`, `useChatView.ts`, `feed.ts`, `dock.ts`. `event_stream.ts` is the SSE connection, coalesced per frame; `stream_routes.ts` says what each message type does.
  - Composer and sending: `composer.ts`, `useComposerKeys.ts`, `useCommands.ts`, `usePalette.ts`, `useHistoryWalk.ts`, `useTextarea.ts`, `useFilePicker.ts`, `useImages.ts`, `useDropTarget.ts`, `useSending.ts`, `useQueues.ts`, `send_protocol.ts`, `steer_marks.ts`, `model_pick.ts`, `useModels.ts`, `command_lines.ts`, `challenge.ts`, `useChallenge.ts`, `number_source.ts`. The composer's bar holds Single and Squad (`components/WhoPicker.tsx`); `challenge.ts` says which answers can be challenged and which cards are settled, `number_source.ts` reads a number's source link; `composer.ts` holds the `KEYS` table; `send_protocol.ts` is what happens when the human sends, steers, queues, takes back or stops.
  - Slips, alerts, lists of tasks: `slips.ts`, `useSlipDock.ts`, `useSlipKeys.ts`, `useSlipAnswer.ts`, `slip_key_guard.ts`, `desktop_alerts.ts`, `useDesktopAlerts.ts`, `chat_list.ts`, `feature_stage.ts`, `agent_pick.ts`, `job_rows.ts`, `machine_usage.ts`, `useUsage.ts`, `project_tile.ts`, `useProjects.ts`. `slips.ts` is the slips waiting for the human and their table by kind; `agent_pick.ts` is what a new task picks (Single with its agent, or Squad with its kind).
  - The transcript and its tool blocks: `blocks.ts`, `tool_table.ts`, `markdown.ts`, `transcript_rows.ts`, `useTranscriptScroll.ts`, `pdf_citations.ts`, `useCopyFeedback.ts`, `blocks/BlockView.tsx`, `blocks/Frame.tsx`, `blocks/BashBlock.tsx`, `blocks/EditBlock.tsx`, `blocks/FigureBlock.tsx`, `blocks/FilesBlock.tsx`, `blocks/GenericBlock.tsx`, `blocks/MemoryBlock.tsx`, `blocks/ProcessBlock.tsx`, `blocks/ReadBlock.tsx`, `blocks/SearchBlock.tsx`, `blocks/Steps.tsx`, `blocks/TaskBlock.tsx`, `blocks/Thought.tsx`, `blocks/TodoBlock.tsx`, `blocks/WebBlock.tsx`, `blocks/clock.ts`, `blocks/openers.ts`, `blocks/expansion.tsx`, `blocks/expansion_store.ts`, `blocks/useFold.ts`. `blocks.ts` makes the tool blocks from the chat's lines (`entriesOf`), `blocks/` draws them; `tool_table.ts` (`TOOLS`) is the one table of what the page knows of a tool.
  - Files, tables, notebooks, Markdown pages: `file_tree.ts`, `editor_buffers.ts`, `editor_text.ts`, `monaco.ts`, `unsaved_text.ts`, `note_gutter.ts`, `useFileOnDisk.ts`, `useMonacoEditor.ts`, `useEditorBuffer.ts`, `useRevealLine.ts`, `useNoteGutter.ts`, `useFileSave.ts`, `useFileText.ts`, `useFileTag.ts`, `table_page.ts`, `table_refresh.ts`, `useTablePage.ts`, `useColumnSummary.ts`, `useCellNotes.ts`, `notebook.ts`, `ask_text.ts`, `page_export.ts`, `useLineNotes.ts`. `monaco.ts` loads Monaco with the first file; `unsaved_text.ts` keeps what was typed and not saved.
  - Change and Git: `change_view.ts`, `change_writes.ts`, `useChange.ts`, `useChangeDiff.ts`, `commit_graph.ts`, `commit_rows.ts`, `useGit.ts`, `useGraph.ts`, `git_hosts.ts`. `change_view.ts` is the open change, one file's diff and the notes on its lines (`Loader`).
  - PDF: `pdf_layout.ts`, `pdf_words.ts`, `pdf_questions.ts`, `pdf_reader.ts`, `pdf_spots.ts`, `pdf_pointer.ts`, `pdf_drafts.ts`, `usePdfDocument.ts`, `usePdfJumps.ts`, `usePdfPointer.ts`, `usePdfQuestions.ts`, `usePdfSearch.ts`, `usePdfViewport.ts`, `useReadingPlace.ts`, `useSheets.ts`.
  - Figures and charts: `canvas_view.ts`, `useFigures.ts`, `figure_history.ts`, `useEdits.ts`, `figure_parts.ts`, `figure_pictures.ts`, `useFigureContent.ts`, `useFigureNotes.ts`, `useFigureTools.ts`, `useFigureSend.ts`, `useStageEdit.ts`, `picture_marks.ts`, `mark_painting.ts`, `useMarkedPicture.ts`, `chart.ts`, `chart_drawing.ts`, `chart_hand_editing.ts`, `chart_edits.ts`, `chart_hit_test.ts`, `plotly.ts`, `mermaid.ts`, `mermaid_flowchart.ts`. Plotly and Mermaid load with the first chart and diagram; the test of `canvas_view.ts` is `tests/ui/canvas_view.test.ts`.
  - Web pages, memory and tabs: `middle_tabs.ts`, `useTabs.ts`, `preview_address.ts`, `useWebview.ts`, `page_overlay.ts`, `page_part_notes.ts`, `page_picture.ts`, `page_pointing.ts`, `usePagePointing.ts`, `memory_note.ts`, `useNoteEditor.ts`.
  - `components/`, every other component: shell and panes: `AppBar.tsx`, `AppRail.tsx`, `AppSettings.tsx`, `AppContexts.tsx`, `TopBar.tsx`, `ProjectRail.tsx`, `ProjectEntry.tsx`, `AddProject.tsx`, `Sidebar.tsx`, `UserCorner.tsx`, `SideGrip.tsx`, `PaneArea.tsx`, `PaneTree.tsx`, `PaneGroup.tsx`, `PaneTab.tsx`, `PaneTabMenu.tsx`, `MountedPaneLayer.tsx`, `Splitter.tsx`, `Middle.tsx`, `pane_bodies.tsx`, `middle_tab_body.tsx`, `chat_slot.ts`, `Icon.tsx`, `LogoMark.tsx`, `Face.tsx`, `Avatar.tsx`, `Login.tsx`, `Path.tsx`, `Elapsed.tsx`, `FieldForm.tsx`, `NameForm.tsx`, `CommandButton.tsx`, `CommandBox.tsx`, `WhoPicker.tsx`, `MetricsCard.tsx`, `NumberSourceButton.tsx`, `Challenge.tsx`; chat: `ChatPane.tsx`, `ChatHead.tsx`, `NewTaskIntro.tsx`, `FeatureSteps.tsx`, `FeatureRun.tsx`, `Transcript.tsx`, `TranscriptRow.tsx`, `TraceLine.tsx`, `HumanLine.tsx`, `LiveAnnouncer.tsx`, `MessageRail.tsx`, `Markdown.tsx`, `StatusLine.tsx`, `Shortcuts.tsx`, `Queue.tsx`, `Jobs.tsx`, `JobView.tsx`, `TodoPanel.tsx`, `Composer.tsx`, `ComposerBar.tsx`, `ComposerNotes.tsx`, `AttachmentList.tsx`, `Palette.tsx`, `FilePicker.tsx`, `ModelPill.tsx`, `SlipCard.tsx`, `SlipBodies.tsx`, `SlipDecision.tsx`, `SlipDetails.tsx`, `SlipQuestions.tsx`, `GateRecord.tsx`, `GateShots.tsx`, `Search.tsx`, `Bell.tsx`, `Usage.tsx`; team: `TeamPane.tsx`, `TeamBoard.tsx`, `Agents.tsx`, `Dag.tsx`, `TeamStrip.tsx`, `OfficePane.tsx`; files: `FilesPane.tsx`, `FileTree.tsx`, `FileRows.tsx`, `FileView.tsx`, `FileTab.tsx`, `FileNoteList.tsx`, `NotedLines.tsx`, `UnsentNotes.tsx`, `MarkdownPage.tsx`, `Notebook.tsx`, `AskNotes.tsx`, `DataTable.tsx`, `TableBar.tsx`, `TableGrid.tsx`, `TableFooter.tsx`, `ColumnHolds.tsx`; PDF tab: `PdfFile.tsx`, `PdfPage.tsx`, `PdfPages.tsx`, `PdfPicker.tsx`, `PdfTalk.tsx`, `PdfQuestionCard.tsx`, `PdfLoading.tsx`, `PdfToolbar.tsx`, `PdfFindBar.tsx`, `PdfFoot.tsx`, `PictureFile.tsx`; Git: `GitPane.tsx`, `ChangesPane.tsx`, `ChangeDiff.tsx`, `History.tsx`, `Uncommitted.tsx`, `Branches.tsx`, `GitGraph.tsx`, `CommitView.tsx`, `GitConnect.tsx`, `GitCard.tsx`; figures and web pages: `CanvasPane.tsx`, `FigureView.tsx`, `FigureBar.tsx`, `FigureToolbar.tsx`, `FigureStages.tsx`, `FigurePartBox.tsx`, `FigureSources.tsx`, `PartBox.tsx`, `PartControls.tsx`, `MarkedPicture.tsx`, `Chart.tsx`, `DiagramPicture.tsx`, `BrowserPane.tsx`, `PreviewPane.tsx`; settings and memory: `Settings.tsx`, `SettingsPanel.tsx`, `Connections.tsx`, `AppCard.tsx`, `InboxCard.tsx`, `McpCard.tsx`, `SecretsCard.tsx`, `Models.tsx`, `Account.tsx`, `Routines.tsx`, `Scorecard.tsx`, `Memory.tsx`, `MemoryList.tsx`, `NoteEditor.tsx`, `NoteHistory.tsx`. The Chat pane is built once and laid over its slot.
  - `components/deferred.tsx`: `deferred(load)`, a component loaded when first shown, with a `preload()`.
  - `components/deferred_views.ts`: the list of those parts (the Settings window, the panes beside the chat and Team, the file and web-page tabs, the forms of a file), and `preloadPane`.
  - `components/Later.tsx`: the boundary around such a part: what shows while it loads and when it did not load.
  - `office/`, the 3D office (three.js, every shape built in code, no asset files): `Office.tsx`, `office_scene.ts`, `office_renderer.ts`, `label_layer.ts`, `director.ts`, `figure_steps.ts`, `world.ts`, `room.ts`, `floor_plan.ts`, `furniture.ts`, `kit.ts`, `canvas.ts`, `badge.ts`, `colors.ts`, `chibi.ts`, `chibi_body.ts`, `chibi_poses.ts`, `city.ts`, `city_build.ts`, `city_skyline.ts`, `city_roof.ts`, `city_bridge.ts`, `city_night.ts`; `city.ts` and the `city_*` modules are the rooftop city around it.
  - `styles/`, the CSS: `app.css`, `blocks.css`, `canvas.css`, `challenge.css`, `changes.css`, `composer.css`, `data.css`, `dock.css`, `files.css`, `git.css`, `middle.css`, `panes.css`, `pdf.css`, `preview.css`, `shell.css`, `transcript.css`.
- `desktop/`: luxebots as an app for Windows and macOS (Electron), with its own `package.json`; its packages and everything they download stay in `desktop/node_modules` and `desktop/.cache`. `main.ts` the window, the icon beside the clock and Quit, and `sendAccessKey`, which puts this computer's key on the window's requests to the core; `core.ts` the core (`main` of `src/cli.ts`) in a utility process, stopped by a message; `identity.ts` the app ids, the origin and the message the core answers with once it listens, the key in it (port and stop budget are `src/core/defaults.ts`); `preload.cjs` what the page may ask of the app (`luxebotsApp.show`, `pickFolder`, `theme`); `build.ts` the packages: on Windows `release/luxebots-<version>-setup.exe` with `installer.nsh` (it asks where to install; an update or an uninstall removes only what it installed) and `release/luxebots-<version>-portable.exe` with `portable.nsi` (opened, it unpacks the app once into `luxebots-portable/` beside itself, then starts it). On macOS it makes `release/luxebots-<version>-portable-mac-arm64.zip`, unsigned. State in `data/` of the folder it is in (macOS: `luxebots-data/` beside `luxebots.app`). `try.ts` starts a built package, takes a picture and quits it; `.github/workflows/package.yml` builds and tries all three on GitHub's machines at every change of `main`. No test runs Electron: after a change, start the app and try it.
- `tests/`: `node:test` suite; `FakeBrain`, no network; test names are `test_` sentences. A file is named after what it tests (`<subject>.test.ts`); the server's tests are at the root, the web's pure modules' in `tests/ui/`, and `tests/support/` holds what they share: `setup.ts` (isolates `LUXEBOTS_HOME`, the temp folder and git), `helpers.ts` (servers, secrets, personal and chat parts, `eventually`), `scripts.ts` (scripted router, spec, plan and results), `hand.ts` and `writer.ts` (brains that call tools and write files), `fake_cli.ts`, `window_kit.ts`, `probes.ts`, `discord_kit.ts`, `slack_kit.ts`, `telegram_kit.ts`, `mailbox_server.ts`, `transcript.ts` (the page's transcript view of a chat's lines), `sealer.ts`, `tui_term.ts` (a virtual terminal), `standards.ts` (finds comments and one- or two-letter names; `standards.test.ts` runs it), `bench.ts` (measures the hot paths) and `fixtures/`.
- `NOTES.md`: what is left for later, and why (the routers that bring Auto back as the default).
- `docs/architecture/`: design docs; `docs/research/`: research notes and what is left to do; `docs/guide.html`: the user guide (one page); `docs/diagrams/`: the architecture as diagrams, one self-contained HTML file per diagram and one question per diagram (inline SVG, drawn by hand with the diagram-design skill's default skin). Their index and conventions (what each box and arrow means, the budget, the file rules) are in `docs/architecture/core.md`, section "Diagrams"; `tests/diagrams.test.ts` checks the file rules and that every source file a diagram names exists. Redraw one when what it shows changes; a new one goes into the index.

## Layers

A folder is an area, not a layer: the layers run across the folders, inner to outer.

1. `core/defaults`, `core/wire`, `repo/file_kinds`, `std`
2. `agents/model_output`, `chat/figure_formats`, `core/secrets`, `integrations/chat_transport`, `integrations/git_contract`, `repo/cache`
3. `chat/figure_edits`, `core/field_names_migration`, `core/flow`, `core/notes_journal`, `core/release`, `core/secrets_migration`, `integrations/discord`, `integrations/fake_git_host`, `integrations/git_api`, `integrations/slack`, `integrations/slack_bot`, `integrations/telegram`, `mail/mime`, `mail/oauth`, `repo/git_guard`, `repo/repo`, `repo/sqlite`, `repo/undo`, `repo/widgets`
4. `brains/claude_cli`, `chat/change_slip`, `chat/change_store`, `core/domain`, `core/home`, `core/users`, `integrations/github_host`, `integrations/gitlab_host`, `repo/checks`, `repo/cochange`, `repo/erd`, `repo/files`, `repo/shadow`, `repo/tables`
5. `brains/auth`, `brains/brain`, `brains/sessions`, `chat/agent_picks`, `chat/analyses`, `chat/approvals`, `chat/fleet`, `chat/follow_up_queue`, `chat/metrics`, `chat/open_change`, `chat/originals`, `chat/rewinds`, `chat/seats`, `chat/shell_windows`, `chat/show_figure`, `chat/steering`, `chat/turn_checks`, `chat/turns`, `core/mcp`, `core/settings`, `core/uilog`, `integrations/git_host`, `mail/google`, `mail/microsoft_graph`, `memory`, `repo/browser`, `repo/pdf`, `repo/summary`, `repo/trust`
6. `brains/claude_models`, `brains/claude_sdk`, `brains/claude_values`, `brains/cli`, `brains/meter`, `chat/canvas`, `chat/changes`, `chat/turn_reader`, `core/git_config`, `repo/worktree`
7. `brains/claude_prompt`, `brains/claude_trace`, `chat/copies`, `chat/data_guard`, `repo/history`
8. `brains/claude_hooks`, `repo/branches`
9. `brains/antigravity`, `brains/claude`, `brains/codex`, `mail/source`
10. `agents/agents`, `mail/mail_store`, `mail/mailboxes`
11. `agents/lobby_agents`, `mail/inbox_config`, `mail/mail_listing`
12. `agents/roster`, `chat/answer_check`, `chat/challenge`, `chat/chat_search`, `chat/watchdog`, `mail/inbox`
13. `chat/developer_memory`, `chat/message_routing`, `orchestrator`
14. `chat/department_answers`, `chat/developer_checks`, `chat/gate_answers`, `chat/side_questions`, `chat/turn_aftermath`
15. `chat/developer`
16. `chat/autoresearch`, `chat/context`, `chat/humans`, `reports/retro`, `reports/routines`, `reports/stats`
17. `chat/lobby`
18. `server` (with `cli.ts`)

A module imports only from layers before its own: never from an outer layer, and not from another module of its own layer either, though it sits in the same folder. `std`, `memory`, `orchestrator` and `server` are packages: their files may import each other, and `std` imports nothing outside `std`. `tests/layers.test.ts` enforces it: a new module goes into its `LAYERS`.

## Checks

From the repo root:
- `npm run check` (`tsc --noEmit`, TypeScript 7)
- `npm run lint` (Biome with the strict rules of `biome.json`)
- `npm run standards` (no comment in any file, no declared name of one or two letters; `tests/standards.test.ts` checks the same)
- `npm test` (`node --test`, one file: `node --test --import ./tests/support/setup.ts tests/<file>.test.ts`)

Web UI, in `ui/` (the director check is `tests/ui/director.test.ts`, part of `npm test`):
- `npm run build` (`tsc --noEmit`, then Vite to `ui/dist`, which the server serves)
- The Vite dev server reaches a personal install only with `LUXEBOTS_ACCESS_KEY` set to its key (`luxebots secret set local.access_key`, then start the server); without it `/api` answers 401.

`.github/workflows/checks.yml` runs `check`, `lint`, `standards`, the page's build and the tests on every pull request and every push to `main`.

Desktop app, in `desktop/` (after `npm install` there; Biome is the root's):
- `npm run check` (`tsc`), `npm start` (the app on this checkout, its data in `desktop/.cache/data`; it needs `ui/dist`), `npm run build` (the installer and the portable exe; on a Mac the zip)

## Run

- Personal install: `node src/cli.ts --port 8765` (`npm start`). It serves no page to a browser: the window is the desktop app (`cd desktop && npm start`). It needs Claude Code on the machine (`brains/claude_cli.ts`). A VS Code chat works in the workspace it has open; anything else works in `workspaces/` under the folder the server starts in (git-ignored).
- A repo starts untrusted: its human types `/trust on` once per repo (tests: `personalApp` trusts its project). The personal install answers only `127.0.0.1`, `localhost` and `[::1]` as `Host`.
- This computer's key (`local.access_key`, made at the first start): a personal install asks every caller for it as `Authorization: Bearer <key>`, on every route but `GET /api/hello`. The window gets it from the core, the terminal chat from the store (and asks `/api/hello` first), VS Code from its human (`apiKey` in `chatLanguageModels.json`; Settings, Keys & tokens, Copy for VS Code). `--open` works with `serve` only.
- Terminal chat: `npm run chat` (`node src/cli.ts chat`; `-p "text"` sends one message, `--continue` reopens the last one). It works in the folder it runs in and joins the app of this home, or builds a light one when none runs. It shows the gate slips of the features that answer to the chat (also after `--continue` or a reconnect), says `connection lost, retrying` once when the stream drops and `reconnected` when it is back, and shows a paused follow-up queue (`N queued, paused`; `/next` runs it again).
- One app per home: the process that runs the app records itself in `<home>/server.json` (it listens, claims the record, then starts); the default command and `serve` refuse to start beside a live record. A record is never written over unless it is judged stale. Do not start a second server on a home that already has one.
- Stopping an app (`App.stop`) aborts and waits for the turns and runs its requests started, in every project: a chat that built its own app leaves nothing running, and its cut-off work is picked up by the next start.
- Company server: `node src/cli.ts serve` (`npm run serve`); add a user with `node src/cli.ts user add <name> [--admin]`.
- Credentials (encrypted in `<home>/secrets.json`; a home moved to another machine or account opens none and is written by nothing until `<home>/secrets.key` is removed and they are set again): `node src/cli.ts secret list` (names and state, never a value), `secret set <name>` (the value from stdin or a hidden prompt; `--no-check` skips the provider check), `secret drop <name>`; with or without a server running (it picks a change up within seconds). Every older place is moved into `<home>/secrets.json` at the next start, the old files copied first to `<home>/pre-secrets/<time>/`; once the store is encrypted the kept values are taken out of those copies, so a rollback brings no key back.
- Data kept by an older version under snake_case field names is converted once at start (`src/core/field_names_migration.ts`), what it changes copied first to `<home>/pre-field-names/<time>/`; `<home>/data-format` records that it is done. While a home is still in that form and an older luxebots answers on the port `server.json` records, every command but `user` ends with a message to quit it first, and converts nothing (`refuseBesideAnOlderVersion` in `cli.ts`).

## Rules

- No third-party package beyond those in `package.json`, `ui/package.json` and `desktop/package.json`. Ask the human before installing anything; never `npm install -g`, `npm link` or `npx` an unknown package. A refused package freezes the part that needed it. Only npm packages are added or removed: no Docker and no other program on the machine without the human's word.
- Never restart a running luxebots or hrstcrew server without asking the human: it breaks their VS Code chats.
- Harness state lives in `.luxebots/` (git-ignored). Never delete `.luxebots/claude`, never run `/login` or `/logout`, never touch the host `~/.claude` or hrstcrew's `.hrstcrew/`.
- Agents never commit; the human does. Commit message: one line `type(scope): message`.
- What a change is reviewed against (tooling, layers, OOP and SOLID as used here, clean code, naming, tests, docs, and the commit, branch and pull request conventions on the host) is written down in `docs/standards.md`: read it before a pull request, and keep it true when a convention changes.
- Every file is LF (`.gitattributes`).
- Everything written is English: code, and `docs/` (markdown and HTML alike).
- No comment in any file: what a comment would say goes into a name, a type, an assertion, a test or `docs/architecture/`.
- A name says what the thing is: no one- or two-letter names, no abbreviations.
- Every function declares the types of its parameters and of what it returns.
- A function takes as few parameters as it needs and shows what goes in and what comes out: more than three, or two of the same type, become one named options object, and it returns named fields, never a positional tuple.
- The patterns in use, the four OOP principles and SOLID are applied as `docs/standards.md` sections 2 and 3 write them; a pattern already in use is reused before a new one is thought of.
- Never slower than before: `tests/support/bench.ts` is run before and after a change to a hot path, and a slower number is not merged.
- Own data fields are camelCase in code, on the wire and on disk; outside parties' payloads keep their owners' names; SQL columns and `checks.toml` keys stay snake_case.
- A lint rule is never silenced at a line. The full text of these rules is in `docs/standards.md`.
- Tests use `FakeBrain` and never the network.
- Product and feature names never contain "Claude".
- Web UI: no violet, one accent colour (gold, the human side); the gate slip is the only bold element.
- A behaviour change updates the matching file in `docs/architecture/`, and `docs/guide.html` when a user would see it.

## Architecture docs

Start at `docs/architecture/core.md` (layers, patterns, invariants, deliberate design decisions, the diagrams' index and conventions, index). Topic files: `agents.md`, `harness-loop.md`, `lobby-and-gates.md`, `vscode.md`, `chat-apps.md`, `web-ui.md`, `tui.md`, `office.md`, `auth-and-settings.md`, `company-server.md`, `inbox.md`, `orchestrator.md`. Diagrams: `docs/diagrams/` (start with `system-overview.html`).
