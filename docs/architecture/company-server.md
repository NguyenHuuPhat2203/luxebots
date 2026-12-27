# Company server mode

Many users on one server: personal keys, a project per (user, workspace), a web UI per user.
Back to [core.md](core.md).
Diagrams: [runtime](../diagrams/runtime.html), [state-on-disk](../diagrams/state-on-disk.html).

## Company server mode, step 1

(2026-11-12; `core/users.ts`, `cli.ts` (`compose`), `ui/{server,projects,http}.ts`, `ui/editor/tools.ts`, `brains/brain.ts`):
`luxebots serve [--port]` runs for many users and still listens on `127.0.0.1` (it sits behind a reverse proxy).
The personal install `luxebots` behaves as before.

1. **Personal keys** (`Users`, `<home>/users.json`):
   - `luxebots user add <name> [--admin]` prints the `hc_…` key once and stores only its SHA-256;
   - `user add` again = change the key, `user remove` = revoke it, effective at once (the file is read on every request).
   - The users' keys are not credentials luxebots uses: `users.json` keeps only their hashes. The server's own credential, the Anthropic API key (`/login anthropic api-key`), is `anthropic.api_key` in `<home>/secrets.json` like on a personal install (`luxebots secret set anthropic.api_key` works too, and the server picks it up within seconds); there is no Keys & tokens card, no `/secret` and no OpenAI or Google here.
   - Every `/api/*` route and `/v1/chat/completions` needs `Authorization: Bearer <key>` (`authed(users, routes)` of `ui/http.ts`), a wrong key gets 401; `/` and `/assets` stay open.
2. **A project per (user, workspace)** (`Projects.for`):
   - the workspace is taken verbatim from VS Code's prompt (`editorCwd(remote=True)`, the server's disk is not checked);
   - state lives in `<home>/users/<name>/projects/<slug>/`, and `claude`'s working folder is `…/cwd`, always empty;
   - "the open project" becomes per user (`Projects.active`, through `Projects.current(user)` and `use(p)`).
   - The chat id hashes the whole `cwd` path, so two users with the same workspace name and the same opening sentence do not share a chat; a tool result is accepted only from the owner of the turn (anyone else gets 410).
3. **No tool touches the server's disk**:
   - `new ClaudeBrain({ disk: false })` puts Read/Write/Edit/MultiEdit/NotebookEdit/Glob/Grep/Bash into `disallowedTools` for every turn (the last barrier, measured: the main agent, a self-defined subagent and `general-purpose` all answer "No such tool available"); since 2026-12-03 `WebFetch` too, because the page would be fetched from the server (`WebSearch` runs on the model provider's side, so it stays usable);
   - above that, the server always uses `mcp` mode, and when the editor lends nothing (Ask mode, web, a request without streaming, a chat not seen since a restart) the agent gets `NO_TOOLS` (all built-in file/shell tools dropped, `readonly`, so it opens no feature and answers no gate with a command).
4. **Workspace note** (`Toolkit.note`, `remoteNote`, `AgentOptions.kit`): appended to the system prompt of every agent and subagent:
   - the workspace root,
   - Copilot's `<environment_info>` block (OS, shell; guessed from the form of the path when missing),
   - "the process's folder is an empty folder on the server",
   - "read `CLAUDE.md` before editing".
5. **Admin commands** (`commands.ADMIN`): `/login`, `/code`, `/logout`, `/status`, `/update`, `/settings`, `/agents`, `/secret`, `/slack`, `/subagent`, `/autoresearch` only for a user with `--admin`. The right to each Settings area follows from it (an area with a command in `ADMIN` answers 403 to anyone else), declared once.
6. **Shared Slack bot** (2026-12-04, `cli.ts`, `ui/routes/settings.ts`, `ui/chat_apps/slack_chat.ts`): `luxebots serve` runs one Slack bot configured by an admin in Settings › Connections (or `/slack`). The admin maps each Slack member ID to a server user with `/slack map <member id> <user>` (or `none` to unmap). Mapped users DM the bot to chat in their own active project with `NO_TOOLS` (readonly) and coordinate gate slips for their features. A DM chat is bound to the Slack member who wrote in it (`chats` in `slack.json`, kept across restarts) and its output goes only to the server user that member is mapped to; a channel or thread is never delivered on a company server. Allowing a member who is not yet mapped tells them an admin still has to map them to a server account. `ClaudeBrain({ disk: false })` denies the built-in file, shell and web-fetch tools in every turn, so none of these chats, `/btw` included, reads the server's disk. Non-admins get 403 on `/api/connections`; the web's MCP card, like the Inbox, Git and Secrets cards, hides itself on 403/404.
7. The approve button for a gate on the web keeps the feature at the tool of the VS Code chat that opened it (the server has no built-in tool to fall back to).
8. The barriers of the personal install (2026-12-03) here: a project is always trusted (`Trust` has no file: the repo is on the user's machine, the server reads no `CLAUDE.md` or `checks.toml`), so `/trust` changes nothing; the `Host` rule applies only to the personal install, the company server sits behind a reverse proxy with its own name and every route needs a key; the home is still sealed (`sealHome`) when `serve` starts.

The `last_request.json` probe is off in server mode.

Not done yet (steps 2-5 of the spec): cost quota, a cap on turns, web UI sign-in, deployment, a try from a second machine.

## Company server mode, step 3: web UI per user

(2026-11-13, `ui/server.ts`, `web/src/{main,Login,TopBar}.tsx`, `orchestrator/service.ts`):

1. **Web sign-in**:
   - `authed` takes the key from the Bearer header or the cookie `luxebots_key`;
   - `POST /api/session {key}` sets the cookie (HttpOnly, SameSite=Strict, Secure when the request is HTTPS, 30 days), `DELETE /api/session` clears it; a cookie because the browser's `EventSource` cannot send a header.
   - `main.tsx` calls `/api/status` once per page load: 401 → `Login`, anything else → `App` takes that body as it is (the personal install never answers 401); `App` and `useFeed` do not call it again.
   - `/api/status` adds `user`, `admin`; `TopBar` shows the name and a Sign out button when `user` is not empty, and the picker is hidden while there is no workspace.
2. **The project a user is viewing** (`Projects.current(user)`):
   - the first time after a restart it is the workspace with that user's most recently modified `events.db`;
   - an editor request that names no workspace also uses this project (personal install: the default project `workspaces/` as before).
3. **`Orchestrator.remote`** (a constructor option, `buildProject` turns it on for every project that has an `owner`, replacing the separate patch on the web button of step 1):
   - `decide` does not change `Links`, so a feature keeps the VS Code chat that opened it even when the gate is answered on a web slip, with `/approve`/`/reject` or with words typed in the web;
   - `Lobby` and `Commands.gate` therefore only block `readonly` when opening a new feature (or when not `remote`).
4. `/status` goes into `commands.ADMIN` (it prints the server's folder and the key's account).

Tried in a browser on a temporary server: a wrong key, a right key, the HttpOnly/Strict cookie not readable from `document.cookie`, a command typed on the web answered over SSE, Sign out.

Not done yet: step 2 (quota, cap on turns), 4 (deployment), 5 (a try from a second machine).
