# VS Code

Copilot Chat as the chat window, Agent mode tools that run in VS Code, tools by where the request came from, `/` commands.
Back to [core.md](core.md).
Diagrams: [editor-tools](../diagrams/editor-tools.html), [channels](../diagrams/channels.html).

## VS Code Copilot Chat as the chat window

(2026-11-06, `ui/editor/chat.ts` `POST /v1/chat/completions`):
luxebots shows up in Copilot Chat's model picker through a BYOK Custom Endpoint (`docs/vscode.chatLanguageModels.json`, pasted into `%APPDATA%/Code/User/chatLanguageModels.json`).

The server listens on the user's machine, so every browser tab can reach it. `SameOrigin` (2026-11-16, middleware of `createApp`)
refuses (403) every write request (`POST`, `DELETE`) whose `Origin` header differs from the host the request was sent to, that is, one sent by another site's page.
VS Code and scripts send no `Origin`, so they pass; the web UI sends its own `Origin`. Before, a `text/plain` `POST` from any page was accepted as a command.

- One request = one lobby turn: it takes `messages[-1]` (user), drops Copilot's system prompt + history (the session lives in luxebots), and `reasoning_effort` -> effort.
- The stream = every message of the chat while `Lobby.say()` runs (`Background.spawn` returns the task), cut into chunks one word at a time (10 ms/chunk, Copilot draws a big delta in one lump), SSE split lines with `\n`:
  - `delta` verbatim,
  - `text` only when there was no delta before it,
  - `tool_use` only remembers the call; when the tool is done (`tool_result` or `diff` with the same `call`) it prints one line like the head of the web's tool block: `` `[+] Read web/src/a.tsx - 58 lines - 0.4s` `` (`[+]` done, `[-]` error plus the first error line, `[#]` stopped or the turn ended with no result yet). The target follows the web's `target()`, a path inside the repo is written from the repo root (`Lines` takes `root`); the glance depends on the tool (line count, match count, `+add -del`, `38 passed`, `2/3 done`...); the time follows the web's `fmtDur` (the server's `fmtDur`, `fmtTok`, `fmtBytes` are tested against the web's). A subagent is one row like the Task block (`` `[+] scout: Map - 5 tools - 32.1K tok - 1.2s` ``), and a background agent prints `[/] … - in background` and then a done line when its `task` ends. Except the tools VS Code lent in the turn (`_Lines.drawn`): VS Code draws its own calls, and adding a line would show each call twice (2026-11-11),
  - `result` -> the cost line,
  - `notify` -> *printed in italics* if one line; a multi-line note (the list of `/stats`, `/search`, `/memory`...) is left as markdown, because the `*` wrapped around a list becomes stray characters (2026-11-17).
- A gate slip can be approved right in the chat in words (see "The gated flow from chat" in [lobby-and-gates.md](lobby-and-gates.md)) or on the web UI.

## Agent mode: tools that run in VS Code

(2026-11-11, `ui/editor/tools.ts`, `domain.Toolkit`):

1. A Copilot request that has `tools` -> `toolkit()` gives `DeveloperAgent` a set of tools in place of the built-ins for that turn.
   - A tool is called -> the response ends with `tool_calls` + `finish_reason: "tool_calls"`, and VS Code runs it (diff Keep/Undo, its own confirmation).
   - The next request carries `role: tool` -> `Bridge.resolve` returns the result to the waiting call, and the same Claude session goes on (the turn hangs in `waiting` by `tool_call_id`; if it does not come back after `WAIT`, 10 minutes -> the call reports an error, the turn is dropped).
2. `Bridge.take` sends the calls once 0.5 s has passed with no new call: the read commands of one answer (up to ~0.3 s apart) and the calls of parallel subagents go out in one response.
3. Read tools (`READS`: read, search, `get_errors`, `get_changed_files`, `test_search`) carry the MCP `readOnlyHint` (`HarnessTool.read_only` -> `brain.sdkServer`) so Claude Code runs them at the same time.
   - Without the hint Claude Code runs the calls one by one, each call a Copilot round (measured 2026-11-11: 6 `read_file` took 5.3 s; see `docs/research/2026-11-11-batch-read-write.md`).
4. File writes and the terminal go one call at a time, in order: `multi_replace_string_in_file` and `apply_patch` are never lent, even when Copilot offers them (decision 2026-11-11).
   - Each file-writing tool (`replace_string_in_file`, `insert_edit_into_file`, `create_file`, the file in `filePath`; `vscode_edit`, `vscode_write` of `wrap`, the file in `file_path`) names the file it writes (`HarnessTool.writes`): `brain.sdkServer` hands the file to `before_write` before the call goes to VS Code (2026-11-23). So the developer's changes in a VS Code chat get a `change` slip as on the web, Reject puts the file back, and a feature coder run from VS Code can also be undone (see "Reject is a real undo" and "The lobby developer's changes" in [harness-loop.md](harness-loop.md)). VS Code's Keep/Undo still work: a file that was Undone matches the earlier copy, so Reject has nothing left to put back. Not yet run for real with VS Code: this relies on VS Code writing the edit to disk (the turn's checks rely on it too) and reloading by itself a file that Reject writes back when the human has not edited it in the editor.
5. The mode `LUXEBOTS_EDITOR_TOOLS` (the CLI reads the variable once in `realParts`, turns it into the union `"mcp" | "wrap" | "native"` (`EditorTools` of `ui/editor/tools.ts`) and passes it to `EditorEndpoint` as the option `tools`; it is not read again on each request; an empty or unset variable is `mcp`, a value other than those three words is a usage error (code 2, the message names the three values), and no longer quietly becomes `wrap`; `tests/editor_tools.test.ts` checks all three modes, `tests/cli.test.ts` checks the error and the empty variable):
   - `mcp` (the default, OpenCode/Amp style: turn off every built-in file tool, VS Code's tools keep their names/schemas through the in-process MCP; the crew gets replacement tools by `STANDS_IN`, e.g. Read -> `read_file`, Bash -> `run_in_terminal`),
   - `wrap` (fallback: built-in Read/Glob/Grep, `vscode_edit`/`vscode_write` take Edit/Write-style parameters and then call `replace_string_in_file`/`create_file`; the terminal keeps its schema),
   - `native` (skip VS Code's tools, edit the disk directly as before).
6. Only VS Code's **file and terminal tools** are passed along (`ALLOWED`: read, search, `get_errors`, `get_changed_files`, `test_search`, edit/create file, `run_in_terminal` in place of Bash since 2026-11-11):
   - VS Code shows each command and runs it when the human allows it or its auto-approve rules let it through;
   - when VS Code sends no terminal there is no shell; Ask mode has no shell;
   - `run_in_terminal` is a shell command (`HarnessTool.shell`; `isBackground` marks a command running in the background, 2026-11-24): `claude.sdkServer` calls `watch_shell.before` before sending the call to VS Code and `after` when the call returns (also on error), so the files that command changed go into the developer's change and Reject puts them back as with a file-writing tool. A background command is watched to the end of the turn. The window opens before the human clicks Allow in VS Code, so a file the human edits by hand while the command waits for permission is counted too. It only takes effect when the server's repo is a git work tree; on the company server the paths are on the user's machine, so nothing is held (as with the file-writing tools);
   - no task, test, notebook, `run_vscode_command`, no Copilot agent plumbing, no MCP server of the user (real run 2026-11-11: a git MCP returned 257 KB, and the schema of every tool came with each model call).
7. Each tool round is one Copilot request, and counts toward VS Code's `chat.agent.maxRequests` limit.
8. Policy: checked against the legal page + Agent SDK overview on 2026-11-10 (the binary is not modified, no credential is touched, tools through MCP are limited by no term); deploying for others to use a subscription needs Anthropic's approval, the clean way is `/login anthropic api-key`.

## VS Code: chat, context, images, tokens, Stop

(2026-11-11, `ui/editor/chat.ts`):

- Each Copilot conversation = one chat `vscode:<sha1(workspace + first request)[:8]>` (`chat_id`; Copilot sends no conversation id; the same opening sentence in the same workspace shares a chat, and when Copilot summarises a long history it moves to a new chat).
- The developer also gets `<editorContext>`, `<attachments>`, `<tagged_files>` of the last message (the open file, the selection, `#file`/`#sym`) appended after the request; the router sees only the request.
- A pasted image (`image_url` data URL) → `AgentTask.images` → `ClaudeBrain` sends one streamed user message made of image blocks + text; an outside URL is ignored.
- `stream_options.include_usage` → a final `usage` chunk (`prompt_tokens` = the input of the last top-level model call, including cache = the context in use; `completion_tokens` = the output of the whole turn), from `context_tokens`/`output_tokens` in the cost of the `result` trace.
- **Stop**:
  - Copilot closes the response mid-turn → `stop()` cancels the turn (`AbortSignal`) (claude stops, the session keeps the earlier turn, the chat records `stopped`);
  - a turn hanging for a tool that does not come back after `WAIT` is cancelled too.
  - closing the response's socket → `node:http` catches the response's `close` and aborts the turn by the same path.

## Steering while it works

(2026-11-17, `chatCompletions`, `Lobby.tell`), the same mechanism as the web chat (see "Steering while it works" in [agents.md](agents.md)):

- VS Code (since 2/2026) lets you type a message while the agent works, and the Send button has three choices. Read from Copilot 0.73 shipped with VS Code: its tool loop checks `yieldRequested` at the start of each round, that is, after the calls of the previous response have run, then stops that request and sends the message as a new request; the history of the new request carries the results of those calls (`renderOneToolCallRound` keeps only a call that has a result).
  - **Steer with message** (default): when luxebots's response stops at `tool_calls` the turn hangs in `waiting`; when the new request arrives, each hanging call of the chat gets its result from the history, the developer at work receives the message through `Lobby.tell` (with `<editorContext>`; a message with an image becomes the next turn), and the new response carries that turn on (`turn` = gather the hanging tasks + the job the new message opens). The `human` line has `told`.
  - A call with no result in the new request (VS Code cancels a call waiting for the human's permission, or "Stop and send") gets `NOT_RUN`: "no result came back: the human sent a new message instead (the call may not have run)". Before, the turn hung for 10 minutes (`WAIT`) and the new message waited behind it.
  - **Add to queue**: VS Code sends it when the turn is done, and it becomes a new turn as usual.
  - **Stop and send**: the open response is closed so the turn is cancelled (Stop) and then the new message becomes a new turn; if the turn is hanging at `tool_calls` it is like Steer, and the calls get `NOT_RUN`.
- A response that is streaming (not hanging at any call): VS Code holds the message until the response is done: Ask mode and the `native` mode have no tool boundary, so the message waits until the end of the turn.
- A `/` command typed while the turn hangs: the calls still get their results, the command runs, and the new response carries both.
- Run for real (2026-11-17, haiku, a request built in Copilot's form through the real endpoint): a request to read three files, the first response stopped at `read_file` a.ts; the Steer request carried the result + "don't read any more files, answer in one word" → the agent answered "HELLO", called no more tools, and the message line has `told`. Not yet tried with VS Code itself.

## Slips in VS Code's picker

(2026-11-23, `ui/editor/picker.ts`, `ui/editor/chat.ts`, `ui/lines.ts`; slips and the funnel: [lobby-and-gates.md](lobby-and-gates.md)):

Every slip of a chat (a feature's gate, the developer's `change`, a `tool` command waiting for permission) goes out by one path: `Lines` (`box`) holds the slip, `EditorTurn` sends each slip as one `vscode_askQuestions` call, and the result comes back by `tool_call_id` (`EditorTurn.slips` → `answerSlips` → `answerSlip`).
- **Question and choices by `kind`** (`slipQuestion`): gate as before (the spec's open questions and then Approve/Reject); change: Approve, Reject (the question `Approve Change #n: …?`); tool: `Approve`, `Approve <tool> for this chat`, `Deny` (the question `Allow Bash? npm test`). `allowFreeformInput: false` on every question of a slip: only a choice that is clicked decides, free text is an auto-reply and so decides nothing.
- **Read the answer by `key`, not by gate.** The question's header is derived from the slip's `key` (`headerOf`): a gate is `<feature> · <gate>[:<task>]` (the spec gate: `f1 · spec`), a change and a tool are the `key` itself (`change:2`, `tool:ab12cd34`); the Reject's "what to change" question is `<title of the slip> · what to change`, that is `<feature> · <gate>[:<task>] · what to change` for a gate, `change:2 · what to change` or `tool:ab12cd34 · what to change` for a chat's slip (`whyHeader`). `asPicked` reads exactly that header. Before, the header was `<feature> · <gate>`, so two slips of the same feature (two change gates of two tasks) shared one header.
- **Answer through the funnel** `answer` of `ui/slips.ts` with `{approved, reason, scope, output, chat, kit}` (`kit` = the editor tool set lent to the chat; `reason` is the text of the "what to change" box), and then `outcomeText(ask, result)` tells the chat as the chat apps do. An Approve for the chat is `scope: "chat"`. A Reject (gate or change) sends one more "what to change" box: with text it is answered, skipped it goes back to the first box. When the first box is skipped, or the answer is none of the choices, the slip stays waiting and the chat reminds in another way (`/approve`, `/reject …`; the reminder for a change or tool slip has no feature id). A tool call waiting for permission when the human types another message gets no reminder: that message itself refuses the command.
- **A message typed while a command still waits for permission**: "Steer with message" cancels the call waiting for the human's permission (no result), so the command's picker gets `NOT_RUN`; after that `startJobs` calls `Lobby.tell` (or `say`), which refuses every waiting command of the chat with "the human sent a message instead: <message>" and then steers the running turn with the message. This order is the lobby's; the editor refuses no command by itself.
- **Slips already there when the editor first sees a chat**: when the server restarts (or the chat was opened somewhere else) nothing pushes the reloaded slips to the editor. The first request of a chat that this run has not seen (`EditorEndpoint.editors` does not have that chat yet) and that has `vscode_askQuestions` reads `chatSlips(p, chat)` (`ui/slips.ts`: the slips of that chat itself and of the features that belong to that chat, in `listSlips(p)`) and puts them into the turn's picker, even when the request is only a `/` command. Later requests of the chat do not read again: a new slip arrives by channel as usual, and a new developer turn pulls the waiting change slip and rebuilds it when the turn is done.
- A slip answered somewhere else before the picker takes it (a `decision` with the same `key` passes through `Lines`) is dropped; a picker that is already shown and answered late: the funnel says it is no longer waiting.
- Limit: without `native` or Ask mode (no `vscode_askQuestions`) a slip is only text in the chat with how to answer by command (`Lines` without `box`: `/approve`, `/reject <…>`; a gate slip names the feature id, a change and a tool do not).
- **Approving tools in Agent mode.** The tools the editor lends are `mcp__luxebots__*`. With `/settings approval always-ask`, an editor file-editing tool becomes a `tool` slip before it writes (`Allow create_file?` + the path; answered in the picker like any tool slip), and then VS Code shows Keep/Undo as usual. For the terminal the harness does not ask: VS Code asks Allow itself by its own settings. With `exec`, only spawning a subagent (`Agent`) becomes a slip. See "Approving a tool before it runs" in [agents.md](agents.md).

## Fixes after the real run in VS Code

(2026-11-11):

1. The coder stopped "at the gate" that the tech-lead put in the task itself → `CoderAgent.rules` says plainly that the spec + plan were approved by the human, and an open question is settled by choosing the simplest way; the tech-lead persona forbids putting conditions/approvals in a task, the BA writes the default choice as an assumption instead of waiting for confirmation; QA knows there is no shell.
2. "ok" approved the wrong feature → the router sees only that chat's features (`Links.features(chat)`, the most recently touched first; a chat with no feature considers every feature) and no longer guesses the id (see "The gated flow from chat" in [lobby-and-gates.md](lobby-and-gates.md)).
3. A message with a typo opened an extra feature → the router sees the chat's open features and does not `start` again what is a repeat/continuation/misspelling of one of them.
4. Ask mode: the user's words are in `<prompt>`, drop `<attachments>`/`<context>`/… from the text (router, log, chat title); with no workspace line, take the known repo that contains the file the prompt mentions (`editorCwd(..., known_repos())`).
5. Stop while the router is running also records `stopped`.
6. Tool-parameter JSON leaked into the chat when the `tool_use` of the earlier call arrived late → the JSON fragment now carries the flag `input.json` so it is always dropped.

## `/` commands from VS Code

(2026-11-11, `chatCompletions`):

- A message that starts with `/` runs `p.commands.run(text, { chat, kit, admin, via: "editor", signal })` of that project in the VS Code chat; the reply (a note) streams back to Copilot and is in the chat log so the web UI sees it too; a command is not written as a `human` line (as on the web). With a `signal`, a command that asks the developer to do a turn (`/learn`, `/retro apply`, and `/steer <text>` when no turn is running to receive the message) keeps the response open until the turn is done and stops that turn when the response closes, so the tool calls of that turn have a response to go out through; the web and the chat apps pass no `signal`, and the turn keeps running after the command returns.
- Each workspace is a project, and a new project is not yet trusted (2026-12-03): the first chat in a workspace gets the sentence `this folder is not trusted yet: …`; type `/trust` and then `/trust on` right in the VS Code chat. In Agent mode the terminal is still asked about by VS Code with Allow, so while it is not trusted, what visibly changes is that there is no `CLAUDE.md`, no checks, and spawning a subagent becomes a slip.
- The secret policy is one function `secretRefusal(text, via)` in `ui/commands/table.ts`, shared with the Telegram/Discord bridge (`via` is `"editor"` or `"app"`; the web is the owner so nothing is refused there); the editor adds ", not the editor." and `LEAKED` after its sentence, and the 400 status stays.
- Still refuses (400) `/login`, `/code` and every message that contains `sk-ant-`, before anything else. The guard keeps the secret **outside the harness** (runs no command, writes no log) and tells the user; it cannot keep the secret away from GitHub: Copilot sets the title of a new chat from the first message before it calls the server, so the first message may already have reached GitHub's model. Every secret refusal shares the final part `LEAKED` that says so and tells the user to replace the secret ("replace it").
- Also refuses (400) `/<name> token …` of every chat app (such as `/telegram token …`, `/discord token …`) with the sentence "luxebots: bot tokens go in the web UI (Connections), not the editor." + the shared final part: a bot token goes into the harness by the same path. The other subcommands (`allow`, `deny`, `ignore`, `on`, `off`, `disconnect`) still run from the editor.
- Also refuses (400) `/secret …` ("luxebots: keys and tokens go in the web UI (Settings › Connections) or `luxebots secret set`, not the editor." + the shared final part): the command that sets a stored credential is typed only in the web UI.
- Also refuses (400) every message that contains `hooks.slack.com/` ("luxebots: Slack webhook URLs go in the web UI (Settings), not the editor." + the shared final part), whether it is `/inbox slack …`, `/routine slack …` or plain words: a webhook URL is a secret (whoever has it can post into the channel). Nothing runs; the guard cannot keep the URL away from GitHub, it only keeps it outside the harness.
- Also refuses (400) every message that contains `xoxb-`, `xoxp-` or `xapp-` ("luxebots: Slack tokens go in the web UI (Settings), not the editor." + the shared final part), whether it is a command or plain words (`/slack token …` is already stopped earlier by the `/<name> token` rule above): a Slack token is a secret like a bot token, and this rule also blocks it at Telegram, Discord and Slack.
- Also refuses (400) `/inbox gmail …` and every message that contains `GOCSPX-` ("luxebots: Gmail client secrets go in the web UI (Settings › Connections), not the editor." + the shared final part; in a chat app it is "… not Telegram" and so on): a Gmail client secret is a secret like a token. A message that contains `AIza` (a Google API key) is refused the same way: "Google API keys go in the web UI". Nothing runs; `/inbox outlook <client-id> <tenant-id>` and `/inbox login gmail` still run from the editor because they carry no secret.
- The `/help` text (an unknown command, or `/search` when there is no log yet) is now built line by line from the shared command table `COMMANDS` of `ui/commands/table.ts` (in the form `name argument (description)`, in the web palette's order), and is no longer a hand-written string; `/inbox mock` and an `/inbox login …` that is already signed in end with "Fetch now with /inbox." when typed in VS Code (and in Telegram, Discord).
- `/clear`, `/new`, `/help` may be held back by VS Code itself; a new Copilot chat is already a new session.
- In place of the web UI's search box and book button (2026-11-17):
  - `/search <text>`: the matching lines of every chat and feature (`UiLog.search`), each line with the chat's name; the reply starts with `/search ` and search skips that note, otherwise the next search would find the earlier reply itself.
  - `/memory`: an overview of the memory graph (the number of facts by kind, how many facts have a file that changed, the entities with the most facts) plus a `file:///` link to each auto memory file, click it to open in the editor. Subcommands: `/memory <file|feature id|topic|#id>` shows the facts and links of one thing; `/memory forget <id> [why]` closes a fact; `/memory keep <id>` keeps a fact that is waiting to stop being right; `/memory apply <n>` carries out one proposal of the memory clean-up routine; `/memory rm <id|file.md>` deletes a fact or file; `/memory export` writes an Obsidian vault into `<project>/vault` (not available on the company server). See "Agent memory" in [agents.md](agents.md).

## Tools by where the request came from

(2026-11-11, `Toolkit`, `AgentOptions.kit`, `Links`, the `editorKit` option of `Orchestrator`, `Lobby`):

- A request from VS Code → every agent it triggers uses VS Code's tools: the developer, and the BA/tech-lead/coder/QA of the feature that the message opens or whose gate it answers; a request from the web (web chat, the Approve button) → Claude Code's built-ins.
- `AgentOptions.kit` (applied in the constructor of `Agent`, before `functions`) swaps each built-in file tool for the matching VS Code tool (`Toolkit.swap`, keeping the read/write scope: QA gets only read tools) and moves them to MCP; other tools (Agent, and since 2026-12-03 the developer's `WebSearch`, `WebFetch`, also in Ask mode) stay as they are, and subagents are swapped too.
- **`Links`** (`projects/<slug>/links.json`, survives a restart): feature → the chat that owns it (the chat that opened or approved it most recently) + an editor flag; one place in place of the old `Lobby.mine` and `Orchestrator.editor`.
- Each VS Code chat has an `EditorChat` in RAM (a `Bridge` that lives across all requests + the latest Agent mode tool request that offered tools):
  - a background agent's tool calls go out in any open response of that chat that offers tools (a new turn of the chat also follows the features it has running);
  - with no open response it waits for the next message (at most `WAIT`);
  - on a restart the hanging calls are lost.
- Ask mode (Copilot sends no tools) = `editor_tools.ASK`: the developer only reads, opens no feature and answers no gate (`domain.ASK_ONLY`); an Ask message in a chat that is in Agent mode does not change the feature's tools. `/approve` and `/reject` still answer a `tool` slip and Approve a `change` slip of the chat itself (Ask mode keeps `Agent`, so with `/settings approval exec` or `always-ask` each subagent spawn is a `tool` slip and there is no picker to click); a Reject of a `change` slip is refused with `ASK_ONLY` (it would put the files back and then open a "redo" turn that the read-only tool set cannot write: the slip and files stay as they are, and no turn happens); answering a feature's gate is also refused with `ASK_ONLY`.
- `LUXEBOTS_EDITOR_TOOLS=native` turns off the whole mechanism (read once at startup).
- `EditorEndpoint` knows only `EditorHost = { projects, loggedIn, nothing }` and one option `{ tools }`; `newTurn` calls `admit` (a message with text, no leaked secret, signed in: otherwise it returns a 400/409 error), `chatOf` (the chat's `EditorChat`, and the tool request that offers), `startJobs` (the `human` line, a command or a developer turn), `watched` (the features the chat has running, so `Lines` follows them) and `reply` (a stream or one block). The functions that read the editor's messages (`lastUserText`, `editorCwd`, `chatId`, `environment`, `editorContext`, `images`, the type `EditorMessage`) are in `ui/editor/messages.ts`; `tools` has the type `ToolDef` (`ui/editor/tools.ts`).
- The web UI has an agent-run card (`FeatureRun.tsx`, omp style) for a feature whose `chat` is the open chat.
- The `last_request.json` probe was removed (2026-11-15); `chat_id` still hashes the opening sentence.
