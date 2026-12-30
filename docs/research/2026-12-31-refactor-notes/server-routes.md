# server-routes

## Done

Every file of the slice lost its comments and short names and got declared types.

| file | change in shape | audit findings, performance |
|---|---|---|
| `routes/chat.ts` | handlers are module functions; `parseLobbyMessage` (returns the message or a `Refusal` with its status), `runSlashCommand`, `lobbyRefusal`, `chooseCopy`; `DELIVERIES` table by kind, `AGENT_ACTIONS` table by verb; named limits | F16, F24, F31, F32; F9 (`/api/status` asks Claude Code's version, the sign-in and the copy support together) |
| `routes/code.ts` | `withChatFolder` wrapper, one function per route, `FILE_ACTS` table | |
| `routes/features.ts` | `FEATURE_ACTS` table builds the four routes; `taskSummaries`, `sessionsOf` | |
| `routes/settings.ts` | generic `AreaSpec<Status>` and `areaRoutes`; `isAvailable` is a query; areas grouped | F46, F47 |
| `routes/repo.ts` | `isGitAct` type guard over `ACT_NEEDS`, `refsShown`, `commitLimit`, `gitActHandler` | |
| `routes/memory.ts`, `routes/export.ts`, `routes/slips.ts` | handlers per function; `postedAnswer` reads the body of an answer | F45 (the casts of these files) |
| `routes/static.ts` | `BuiltFiles` keeps each file's bytes by modification time and reads without blocking; hashed assets are `immutable` for the browser, the page is `no-cache`; `staticRoutes(folder)` takes the folder | performance: assets |
| `routes/canvas.ts`, `changes.ts`, `machine.ts`, `session.ts` | named handlers and constants | |
| `commands/part.ts` | a handler returns `Promise<boolean>`; `reply` and `refuse` are the two ways to answer; the `biome-ignore` is gone | F6 |
| `commands/setup.ts` | `SETTINGS_HANDLERS` table, one function per subcommand | F25, F45 |
| `commands/inbox.ts` | `INBOX_HANDLERS` and `ROUTINE_HANDLERS` tables; each handler says whether it refused | F6 |
| `commands/git.ts`, `mcp.ts`, `memory.ts`, `subagent.ts` | a table of subcommands each | F6 |
| `commands/features.ts` | the slip answer is parsed into a `SlipCommand`, then one function per case | F6 |
| `commands/table.ts` | `SECRET_RULES` table, first match wins | |
| `commands/index.ts`, `apps.ts`, `auth.ts`, `autoresearch.ts`, `export.ts`, `fork.ts`, `retro.ts`, `secrets.ts`, `session.ts`, `update.ts` | refusals answer `false`; functions split | F6 |
| `tests/*` of the slice | step comments became named functions, assertion comments became assertion messages | |

Behaviour changed on purpose: a refused command answers `ok: false` (usage lines, "not available in this app", `/compact` with nothing open, `/logout <provider>` with no key kept, `/secret drop` of a name not set, `/mcp drop` of an unknown server, `/subagent` whose action failed, `/autoresearch` with no argument or nothing to stop). The reply texts are unchanged. New tests: `test_a_refused_command_answers_false_and_one_that_ran_answers_true` (`commands.test.ts`) and `tests/static_routes.test.ts`.

## For the architecture docs

- `server/commands` (`part.ts`, `index.ts`): a command answers in its chat unless the call brings its own `say` (the Settings forms and the editor collect the reply); `signal` stops a command that waits for the developer's turn; `origin` is where the web UI was reached, for an answer that is a link. `run` answers true only when the command ran to its end, so a caller tells a refusal from a reply without reading its words. A command is in exactly one part.
- `server/commands/index.ts`: from a chat app's chat `/logout` and the apps' own commands are refused, since they would sign the harness out or put a token on that app's servers; the web UI may type into an app's chat and is refused nothing.
- `server/commands/table.ts`: `ADMIN` commands change what everyone on a company server uses, show the account or the server's folders, run a command the repo declares (`/autoresearch`) or act on a running agent (`/subagent`). `secretRefusal` treats any unknown `/<word> token` as a chat app's, so an app added later is covered where the list of apps is not at hand.
- `server/commands/mcp.ts`: the arguments of `/mcp add` split on whitespace, so none holds a space (a wrapper script covers that).
- `server/commands/memory.ts`: a fact's id is ASCII digits only. `/memory rm <file>` needs no graph.
- `server/commands/features.ts`: `/reject`'s first word that names no feature and no slip is the reason when the chat has something to answer; `/approve` reads no reason, so a typo cannot approve the one waiting gate. A Reject of a change sends the developer to do it again, so Ask mode refuses it; a gate's answer would move a feature onto this chat's tools, so Ask mode refuses that too.
- `server/commands/retro.ts`: a check stops its problem for good (a written rule did not, in the studies), so the decisions a `check` proposal came from are retired.
- `server/commands/update.ts`: Windows may hold the program of a running agent, so `/update` waits for none.
- `server/routes/chat.ts`: a message's `id` is the client's own and `delivered` names it; a follow-up waits in the queue, a steer is read by the running turn and lets a paused queue run again. `stop` reads the unread steers before the abort, which would lose them, and drains the follow-ups first so the `stopped` end finds the queue empty. On a personal install a project is any folder given by full path (Explorer's "Copy as path" quotes are dropped); a relative path is refused.
- `server/routes/code.ts`: a company server's repo is on its user's machine. 423 = another program holds the file (Windows). A PDF gets no sandbox policy because the browser's PDF reader does not open in one and runs no script of the page's origin.
- `server/routes/canvas.ts`: a figure is immutable because it is named by its hash. An agent wrote it, so it never acts as the page: it is sandboxed and its scripts call no server.
- `server/routes/repo.ts`: a folder inside somebody else's repository has no git view of its own. `POST /api/repo`: 409 = not done, with why; `{ok: false, only}` = a delete that would lose that many commits asks to be sure. An agent that starts while git runs is not held back (a shared lock if it is ever seen).
- `server/routes/features.ts`: old features are hidden while the flow is off (no gate dock, bell rows, DAG or office figures). A git host's or git's own refusal is a 409 with why. `sessions` is the conversation each role resumes.
- `server/routes/settings.ts`: an area accepts only the first words it names; a bare `/inbox` is a fetch and a bare `/mcp` a list, not settings; `/retro apply` starts a developer turn, so the scorecard takes `/retro` alone. An area is the admin's alone when one of its commands is.
- `server/routes/session.ts`: the key goes into a cookie scripts cannot read and other sites cannot send, because the browser's EventSource takes no header.
- `server/routes/export.ts`: the account is one of several identities to redact; when the CLI cannot say it the rest still go.
- `server/routes/machine.ts`: a company server's processes are nobody's business, so it has no `/api/usage`.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| `server/commands/part.ts` | `partition` | `splitFirstWord` | function | says what it does |
| `server/commands/part.ts` | `words` | `splitWords` | function | a verb phrase for a function |
| `server/commands/part.ts` | `ForkFn` (`fork.ts`), `SteerFn` (`session.ts`) | `ForkChat`, `SteerChat` | type | no `Fn` suffix |
| `server/commands/table.ts` | `ADMIN`, `ROUTE` | `ADMIN_COMMANDS`, `TYPE_IN_WEB_UI` | constant | say what they hold |

## Needed elsewhere

| file | what | why |
|---|---|---|
| `brains/sessions.ts`, `orchestrator/orchestrator.ts` | a snapshot of a feature's (or all) sessions read once, e.g. `orchestrator.sessionsOf(featureId)` or `sessionSnapshot()`; `routes/features.ts` `sessionsOf` then uses it | `GET /api/features` still reads `sessions.json` once per role per feature; the store's `entries()` is protected, so the route cannot take the snapshot (or cache the store by modification time) |
| `server/http.ts` | `sendFile` could take over the content types and `SANDBOXED_CSP` (F35) | `routes/static.ts` holds its own content-type table now, because `http.ts` does not export `TYPES`; export it and drop the copy |
| `ui/src/feedStream.ts` with `routes/chat.ts` | F2: send a `project` message first on every stream connect and have the page compare it | the server half alone changes what the page does on reconnect |

The Settings forms already read `ok` (`FieldForm`, `GitConnect`): a refused command now keeps what was typed and shows the reply; no change needed.

## New modules

None (`tests/static_routes.test.ts` is a new test file).

## Not done

- `GET /api/features` sessions snapshot: see Needed elsewhere.
- F1, F2: the project of a request is `projects.ts`'s and the page's.
- F4, F37, F38: the cost is in `core/uilog.ts`, `core/notes_journal.ts` and `brains/auth.ts`.
- F36, F43: they change the HTTP contract with the page.
- `projects.known` in `/api/status` (F9's second half) is `projects.ts`'s.

## Checks

From the checkout root:

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write <slice files> tests/static_routes.test.ts` and `npx biome lint <the same>`: 40 files, nothing reported.
- `node tests/support/standards.ts <the same>`: 0 comments, 0 short names.
- `node --test --test-timeout=600000 --import ./tests/support/setup.ts tests/<name>.test.ts`, one after another, for `auth`, `autoresearch`, `checks_gates`, `commands`, `fork`, `memory_routine`, `secret_commands`, `static_routes`: 25 tests pass, 0 fail.
- Test files of other slices: in an earlier run beside the other agents 266 of 276 passed and 10 timed out (`copies`, `orchestrator_git`, `repo_api`, `runner`, git-heavy, on a loaded machine); they were not run again, the integrator runs them at the join.
