# Audit: server (`src/ui/*.ts`, `src/ui/routes/`, `src/ui/commands/`)

## Summary
The node:http app is small and sound at its edges (route table, 405/HEAD, SameOrigin, OwnHostOnly, one slip funnel, one `SLIP` table, one `Commands` registry). Its weak points: every request finds its project through a per-user implicit "current project" (`Projects.active`), and that can send a write to the wrong repo. Several routes scan and JSON-parse whole logs on every call while the page calls them after every turn. `Channels.push` serializes each message 1 + N times (pyDumps for SQLite, then `JSON.stringify` per SSE subscriber). Request bodies are read with no size limit, and `/api/session` reads one before any key check.
Names are terse throughout (about 420 one- or two-letter identifiers). Refusals are reported by text, not by type: about 30 command refusals answer `ok: true`. A `biome-ignore` that holds lint green would be lost when comments are stripped.

## Scores
- naming: 2.0, single letters for core objects everywhere (`p`, `s`, `w`, `m`, `q`, `r`, `e`, `t`, `cur`, `ws`, `fid`), and methods named `for`, `of`, `use`, `all`, `line`, `call`
- function shape: 2.8, mostly short, but `say` (80 lines), `settingsCmd` (110), `chatSide` (115), `Lines.line` (55) and `gate` (55) do several jobs; there are flag and tri-state arguments
- types: 3.2, strict and almost no `any`, but about 18 unchecked `as` casts, `unknown` status in `area()`, and a few functions with no declared return type (`chatSide`, `ownerOnly`, `hint`); `LIVE` is a `string[]`
- clean code: 2.8, duplicated rules (`tool:` prefix, `events.db`, the project key format), refusals detected by string equality, temporal coupling in `chatSide`, an unused export
- architecture: 3.3, layering holds (ui is outermost), but chat-domain rules (`deleteChat`, `fork`, `steer`) live in `ui/project.ts`, and the request-to-project binding is hidden mutable state
- OOP and SOLID: 3.0, `Channels` and `Projects` each have 3–4 reasons to change; `Project` is a 27-field bag, though the narrow `Pick<Project,…>` parameters soften that
- patterns: 3.6, Observer, Command registry, policy table and route table are used well; if-chains that want tables remain (`settingsCmd`, export renderers, `Lines.line`, `agent` verbs)
- performance: 2.4, whole-log scans per request, 1+N serializations per message, synchronous file reads for every asset with no caching, a 5 s disk poll per tab, serial process spawns on page start

## Systematic problems
1. **Terse names.** About 420 identifiers of one or two letters across the area (a regex count over params, consts and lambdas). Examples: `src/ui/project.ts:729` (`w: Base`), `src/ui/projects.ts:67` (`for(user, ws)`, `p`), `src/ui/lines.ts:33` (`const s = (k) => …`), `src/ui/routes/chat.ts:87` (`cur`), `src/ui/export.ts:109` (`m`, `d`, `b`, `h`). Rule: a name says what the value is (`project`, `base`, `message`, `trace`, `block`, `header`, `workspace`, `featureId`). Single letters only for an index or a one-expression lambda.
2. **Implicit project per request.** About 40 calls of `s.projects.of(req)`, with the same `cur` helper copied into 6 route files (`routes/chat.ts:87`, `routes/features.ts:53`, `routes/settings.ts:22`; also memory, slips, and the `here`/`inFolder` wrappers). The request never says which project it means, so the answer depends on what another tab or VS Code did last. Rule: the page names its project in each request (`REPO_HEADER`, already honoured for the terminal chat), and a single `withProject(handler)` route decorator resolves it once.
3. **Refusals carried as text.** About 30 command paths word a refusal and return `void`, so `Commands.run` reports success (`commands/setup.ts:35`, `commands/mcp.ts:83`, `commands/inbox.ts:57`). Errors are recognised by comparing message text (`slips.ts:237`). "why or null" `string | null` results sit next to `{ok, note}` and `{error, status}` (`projects.ts:185`, `project.ts:476`). Rule: a handler returns a typed outcome (`{ done: true } | { refused: string }`), and an error kind is a field or a class, never text.
4. **Whole-log reads on hot paths.** `log.load`, `log.chats`, `lastSlip` and `said` parse every row of a channel or of all chats: `routes/chat.ts:239`, `routes/chat.ts:244`, `project.ts:234`, `slips.ts:65`, `project.ts:739`, `project.ts:763`. Rule: a route reads an index or a bounded page, never a whole log; derived lists (chat titles, costs, last slip per key) are kept up to date on `append`.
5. **Flag and positional arguments.** `push(msg, keep)` (`project.ts:109`), `turn(chat, running, ended?)` (`project.ts:279`), `settle(…, approved: boolean | null)` (`project.ts:246`), `takeCopy(p, chat, to, key = …, kit?)` (`slips.ts:114`), `inFolder(fn(req, res, root, copy))` (`routes/code.ts:31`): about 10. Rule: an options object or two named methods; a three-way state is a string union.
6. **Magic values that hold a rule.** `"tool:"` (`slips.ts:84`), `"events.db"` (`projects.ts:114`), `slice(7)` (`http.ts:104`), `15000` (`http.ts:284`), `40`/`39` (`lines.ts:251`), `tries === 3` (`server_record.ts:110`), `"5 MB"`/`"20 MB"` (`routes/chat.ts:171`), and the PDF limits `64`, `1000`, `12_000`, `200` (`routes/chat.ts:58-79`). Rule: a named constant in the one module that owns the rule, imported by the others.

## Findings
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| F1 | src/ui/projects.ts:132-151 | architecture / bug | H | A request without `REPO_HEADER` goes to `current(user)`, which any other tab's `POST /api/project` or any VS Code turn (`editor/chat.ts:596` calls `projects.use`) changes. A second tab, or the same tab before it reloads, then sends `POST /api/lobby`, `POST /api/repo` (git switch, merge, delete) and `POST /api/code/file` (create, rename, delete) to the other project. `chatSource` accepts any `web:` id, so a typed message starts a developer turn with write tools in the wrong repo. | The page sends `REPO_HEADER` with every call, and `/api/stream?repo=` carries it too. `of(req)` honours it on both kinds of install (on a company server only if it is one of the user's `known` workspaces). `use()` only sets the default for a page that names none, and the editor's turn stops calling `use`. |
| F2 | src/ui/routes/chat.ts:264-266 | bug | H | `stream` subscribes to the project that is current when it connects. If the stream is down when `use()` pushes `project` (only to the old project's channels, `projects.ts:148`), the reconnect lands on the new project without a `project` message. The page's `onReopen` (`ui/src/feedStream.ts:146`) then resyncs chats, slips and queues from project Y and shows them under X's name. | Send a first `{type:"project", repo: label}` message on every stream (re)connect, and have the page call `onProject` when it differs from `status.repo`. With F1 the stream is bound to the named project anyway. |
| F3 | src/ui/http.ts:215-218 | security / perf | H | `Req.json()` buffers the whole body with no limit. `/api/session` (`routes/session.ts:11`) is outside `authed`, so on a company server anyone can make the process hold a body of any size in memory. | Stop reading past a `MAX_BODY_BYTES` (about 4 × `MAX_PDF_BYTES` × 4/3 for `/api/lobby`, 64 KB elsewhere: a per-route limit) and answer 413. Check `content-length` first. |
| F4 | src/ui/routes/chat.ts:242-251 | perf | H | `GET /api/chats` calls `log.chats()`, which JSON-parses every row of every lobby chat, tool outputs included, on each call. Every tab calls it 500 ms after every `result` trace, turn end, human line and reset (`ui/src/feedStream.ts:44-67`). The cost grows with the project's whole history, once per turn per tab. | Keep a `chats` table (id, title, updated, cost) updated in `UiLog.append`, or cache the rows by the last log id and fold in only the newer rows. |
| F5 | src/ui/project.ts:109-115 | perf | H | Per message: `LIVE.includes`, a hand-walked `pyDumps`, a fresh `prepare` and a synchronous INSERT (`core/uilog.ts:104-106`), then for each SSE subscriber another `JSON.stringify` (`routes/chat.ts:269`). That is 1 + N serializations of the same object on the event loop for every trace line of a running turn. | Serialize once in `push` (`JSON.stringify`, which `row()` parses back the same), pass the string to the log, and put `{ message, json }` on the queues so the SSE writes `json`. Cache the INSERT statement in `UiLog`. |
| F6 | src/ui/commands/part.ts:34-38 | bug / clean code | M | The "refusal returns `false`" convention is followed in 10 places and missed in about 30 (`setup.ts:35-123`, `secrets.ts:25`, `mcp.ts:49,64,83`, `inbox.ts:49-94` returning `INBOX_USAGE`, `features.ts:109,176`, `fork.ts:22`, `auth.ts:40,62`). `AreaReply.ok` is then `true`: `FieldForm` (`ui/src/components/FieldForm.tsx:22`) clears the fields of a refused `/inbox outlook …`. The `biome-ignore` that keeps `void \| false` lint-clean is a comment and will be stripped. | `type Ended = { refused: string } \| undefined`, or handlers return `Promise<boolean>` always. Make usage replies go through `refuse(say, text)`, which returns `false`. This drops the `void` union and the directive. |
| F7 | src/ui/projects.ts:89-100,171-179 | perf | M | `GET /api/projects` is polled every 5 s by every tab (`ui/src/components/ProjectRail.tsx:13`). Each call runs `readdirSync` plus, per project folder, `isFile`, `existsSync` and `readFileSync(repo.txt)`, then `isDir` for each repo, then `listSlips` per built project (a `lastSlip` log scan per waiting gate). | Keep `known` in memory (filled at start, updated by `for`/`remove`) and keep a waiting-slip count per project updated on `ask` and `decision`. The poll then touches no disk. |
| F8 | src/ui/http.ts:252-264 | perf | M | `sendFile` reads the whole file synchronously on every request and sends it uncompressed. `routes/static.ts:14-19` sends Vite's hashed bundles (Monaco, Plotly, three.js) with no `cache-control`, so every page load re-reads them from disk and transfers them again. The same path serves PDFs and pictures of any size. | `createReadStream(file).pipe(res)` with `stat` for the length. Use `cache-control: public, max-age=31536000, immutable` for `/assets/*`, and serve a pre-built `.br`/`.gz` when `accept-encoding` allows. |
| F9 | src/ui/routes/chat.ts:95-118 | perf | M | `/api/status` (the page waits for it at start and on every project switch) awaits `auth.cli.view()` (version probe) and only then `auth.loggedIn()` (`claude auth status`, cached for its TTL), one after the other. It also runs `projects.known` (disk scan) and `loadOrNone` (reads and parses `checks.toml`), and calls `cur(req)` twice (line 107). | `Promise.all([auth.cli.view(), auth.loggedIn(), copies])`, use `p.routines` from the first lookup, and keep `known` in memory (F7). |
| F10 | src/ui/http.ts:287-291 | perf / robustness | M | SSE ignores `res.write`'s return value. A tab that stops reading (a sleeping laptop with the socket open) makes Node buffer every message in memory with no bound, and the subscriber's `Queue` (`std/aio.ts:172`) has no bound either. | `if (!res.write(chunk)) await once(res, "drain", { signal })`, and drop a subscriber whose queue passes a cap (it reconnects and resyncs, as `onReopen` already does). |
| F11 | src/ui/projects.ts:114 | clean code | M | `"events.db"` is hard-coded here. `project.ts:617` defines `STATE_DB` for the same file and says `Projects.current` reads its date, but does not export it. | Export `STATE_DB` (or a `stateDbOf(dir)`) from `project.ts` and use it here. |
| F12 | src/ui/projects.ts:70,91,175,186 | clean code | M | The registry key `${user}\u0000${workspace}` is built or parsed in four places. `remove` builds `\u0000${repo}`, which only works because the personal user is `""`. | `private static key(user: string, workspace: string): string` used everywhere, and `remove` calls `key("", repo)`. |
| F13 | src/ui/slips.ts:84 | clean code | M | The `tool:` key prefix rule is copied in three modules (`chat/approvals.ts:152` makes it, `chat/lobby.ts:421` and here test it). | `toolKey(id)` and `isToolKey(key)` in `core/flow.ts` beside `gateKey`/`gateOfKey`, imported by all three. |
| F14 | src/ui/lines.ts:157-167 | types / OCP | M | `LIVE` is an untyped `string[]`. A new `ChannelMsg` type is silently logged and shown in chat apps until someone remembers this list. It is also a linear `.includes` on two hot paths (`project.ts:111`, `lines.ts:397`). | `export const KEPT: Record<ChannelMsg["type"], boolean> = {…}`, so a missing type is a compile error, and look it up with `KEPT[msg.type]`. |
| F15 | src/ui/slips.ts:237 | clean code | M | `outcomeText` recognises "the flow is off" by comparing `done.error === FLOWS_OFF`. | Add `reason: "flows_off" \| "nothing_waits" \| "invalid"` to the error arm of `AnswerResult` and branch on it. |
| F16 | src/ui/routes/chat.ts:171 | clean code | M | The 413 text says "5 MB" and "20 MB" by hand. Changing `MAX_IMAGE_BYTES`/`MAX_PDF_BYTES` (`images.ts:7,10`) makes the message lie. | Build it from the constants: `` `an image is over ${MAX_IMAGE_BYTES / 2**20} MB, or a PDF over ${MAX_PDF_BYTES / 2**20} MB` ``. |
| F17 | src/ui/project.ts:786-793 | clean code | M | Temporal coupling: the lobby's `onTurn` closes over `queue`, declared after the `Lobby` (TDZ if `onTurn` ever fires during construction). The "after the `turn` message" order lives only in a comment. `chatSide` (`:729`) and `ownerOnly` (`:831`) declare no return type. | Build `FollowUpQueue` first with a late-bound `busy`, or give `Lobby` an `onTurn` setter. Declare `ChatSide` and `OwnerOnly` interfaces as the return types. |
| F18 | src/ui/project.ts:797-811 | duplication | M | The queue's `send` repeats `steer`: `channels.human`, then `askedIn(about, text, log.said(chat, 10))`, then `lobby.say` (`:416-440`). | Have `send` call `steer(...)` with `{ followUp: true, fork: true }`, or extract `startTurn(project, chat, item)`, which both call. |
| F19 | src/ui/project.ts:444-505 | architecture | M | `fork` and `deleteChat` hold chat-domain rules (which copies are discarded, when a change blocks deletion, what a fork is told) in the composition root, and `steer` composes PDF questions. None of these are UI concerns. | Move them to a `chat/` module (e.g. `chat/chat_lifecycle.ts`, layer 16), with `ui/project.ts` only wiring them. |
| F20 | src/ui/project.ts:98-309 | SRP | M | `Channels` is the Observer subject, the log writer, the job registry (`latest`, `jobs()`) and 12 message factories. Its job board changes for reasons unrelated to fan-out. | Extract `JobBoard` (`record(update)`, `current()`) and let `Channels.job` delegate to it. |
| F21 | src/ui/projects.ts:39-243 | SRP | M | `Projects` is the registry, the per-user "shown project" state, the disk listing (`known`, `remove`'s marker file, `current`'s mtime scan) and the lifecycle (`openKnown`, `resumeAll`, `stop`). | Split `ProjectFolders` (disk: known, removed, last-used) from `Projects` (built, lifecycle). The "shown" map goes away with F1. |
| F22 | src/ui/project.ts:294-308 | CQS / perf | M | `job()` calls the query `jobs()` only for its side effect of pruning, and allocates a throw-away array on each job update (every 500 ms per running check). | `private pruneEnded(now)`, called by both; `jobs()` stays a pure read. |
| F23 | src/ui/project.ts:246 | function shape | M | `settle(chat, kind, key, approved: boolean \| null)` is a tri-state, with `null` meaning withdrawn. `turn(chat, running, ended?)` (`:279`) and `push(msg, keep = true)` (`:109`) are flag arguments. | `settle(…, outcome: "approved" \| "rejected" \| "withdrawn")`; `turnStarted(chat)` and `turnEnded(chat, how)`; `push(msg)` plus `pushUnlogged(msg)`. |
| F24 | src/ui/routes/chat.ts:156-235 | function shape | M | `say` validates 9 fields, branches into commands, auth, flows and copy, then queues or steers, all in 80 lines. | `parseLobbyBody(body): LobbyMessage \| { error, status }` (pure, testable), then `runCommand` and `sendMessage`. |
| F25 | src/ui/commands/setup.ts:22-132 | patterns | M | `settingsCmd` is an 11-branch if/else on `parts[0]`, and each branch repeats the same "usage or set, then describe" shape. | A `Record<string, (args, settings) => Reply>` of subcommands (the same shape `Part` already uses), with the role branch as the fallback. |
| F26 | src/ui/export.ts:252-292,351-376 | patterns | L | `markdown` and `section` are parallel if-chains over `Block.t`. A new block kind must be added in both places, and nothing reports a missing one. | `const MD: { [K in Block["kind"]]: (b: Extract<Block,{kind:K}>) => string[] }` and an `HTML` table to match; rename `t` to `kind`. |
| F27 | src/ui/export.ts:118-120 | perf | L | `traced` runs the redactor on `m.role` twice per trace line (into `facts.roles`, then `role`). The redactor runs many regexes per string. | `const role = scrub(m.role); if (role !== "") facts.roles.add(role);`. |
| F28 | src/ui/server_record.ts:34-37 | dead code | L | `writeRecord` is used only by `tests/cli.test.ts`; the app claims with `claimHome`. | Delete it; the test writes the fixture with `claimHome` or `writeJson`. |
| F29 | src/ui/server.ts:97-99 | clean code | L | `stop()` awaits `projects.stop()` twice. Why (a clock round may start a run as it ends) is said only in a comment. | `await Promise.allSettled(tasks); await s.projects.stop();`: stop the clock first, then the projects once. |
| F30 | src/ui/http.ts:104,284 | magic values | L | `slice(7)` is `"Bearer ".length`, and `15000` is the SSE keep-alive period. | `const BEARER = "Bearer "`, `header.slice(BEARER.length)`; `const SSE_PING_MS = 15_000`. |
| F31 | src/ui/routes/chat.ts:31-49 | types | L | `attached` returns `Image[] \| string \| null`: an error text means 400 and `null` means 413, so the meaning is carried by the type of the value. | Return `{ images } \| { error: string; status: 400 \| 413 }`. |
| F32 | src/ui/routes/chat.ts:327-333 | patterns | L | A nested ternary chooses among `stopTask`, `stop`, `steer` and `revive`. | `const ACT: Record<Verb, (channel, id, text) => Promise<Answer>>`, with `stopTask` chosen first for a feature channel. |
| F33 | src/ui/projects.ts:108-124 | CQS / perf | L | `current()` reads like a query but may scan the disk, build a project (mkdir, open SQLite) and set `active`. It also calls `statSync` twice per file (115-116). | `const { mtimeMs } = statSync(f)`; move first-visit resolution into `of()` as an explicit `activate`. |
| F34 | src/ui/projects.ts:193-194 | resource leak | L | `remove()` drops the project from `built` but never closes its SQLite handles (`UiLog`, `EventStore`, `Memory`, `Rewinds`) or its subscribers. Working in the folder again opens a second set on the same files. | Give `Project` a `close()` that closes its stores, and call it in `remove`. |
| F35 | src/ui/routes/code.ts:22 | architecture | L | `code.ts` imports the CSP constant `APART` from the canvas route module. | Move `APART` (as `SANDBOXED_CSP`) to `http.ts`, next to `sendFile`. |
| F36 | src/ui/routes/features.ts:55-59 | perf | L | `GET /api/features` rebuilds every feature's summary, finished ones included, and the page calls it after every batch that holds a non-trace line (`ui/src/feedStream.ts:100`). | Answer only open features plus the ones linked to the open chat, or send `state` messages with the summary so the page needs no refetch. |
| F37 | src/ui/routes/memory.ts:27-43 | perf | L | Every `GET /api/memory` runs `journal.sync` (reads every note) and then reads, stats and hashes every memory file again. | Have `sync` return the texts and hashes it read, and build the body from them. |
| F38 | src/ui/routes/settings.ts:111-121 | perf | L | The Account area's status spawns `claude auth status` (uncached `auth.status()`) on every GET and after every POST. The export route does the same per export (`routes/export.ts:21`). | Use the cached `auth.loggedIn()` plus a cached email, refreshed on `/login` and `/logout`. |
| F39 | src/ui/http.ts:289-291 | perf | L | One `res.write` (one syscall and one TCP segment) per message. A streaming turn produces dozens of deltas a second per subscriber. | Drain everything already queued (`q.size`) into one chunk of `data:` events per wake. |
| F40 | src/ui/lines.ts:9,24 | duplication | L | `fmtDur` and `fmtBytes` are copies of the web's `ui/src/blocks.ts`/`fmt.ts`, kept equal only by a test. | Put them in a pure module under `src/core/` that the web imports by value (it already imports `src/core/wire.ts`). |
| F41 | src/ui/lines.ts:271-276,326-337 | encapsulation | L | `Calls` exposes four mutable maps, and `Lines` copies each into a field of its own. | Make `Calls` a class with methods (`start`, `finish`, `skip`, `clear`); `Lines` holds `private readonly calls: Calls`. |
| F42 | src/ui/slips.ts:114-120 | function shape | L | `takeCopy(p, chat, to, key = p.changes.asking(chat), kit?)`: five positional parameters, and the default reads from another one. | `takeCopy(p, chat, { to, key, kit })`, with the default applied inside. |
| F43 | src/ui/routes/chat.ts:238-240 | perf | L | `GET /api/log` returns a channel's whole log, every row parsed, each time a chat is opened. | `?before=<id>&limit=` paging, read newest first. |
| F44 | src/ui/projects.ts:34 | naming / architecture | L | The type of "what the routes get" is called `Server` (the same name as `http.Server`) and lives in `projects.ts`, not `server.ts`. | Rename it to `AppContext` and declare it in `server.ts`. |
| F45 | src/ui/routes/chat.ts:35,53 | types | L | About 18 unchecked casts: `raw as …[]`, `raw as Record<…>`, `export.ts:117,149,151`, `lines.ts:501,537`, `setup.ts:119,121,185` (`as Role`), `routes/slips.ts:41`. | Type guards (`isRole(x): x is Role`, `isTraceResult`), or narrow `TraceInput` per trace kind in `core/wire.ts`. |
| F46 | src/ui/routes/settings.ts:36 | types | L | `status(p): unknown \| Promise<unknown>`, so an area's reply body is untyped. | `area<S>(name, spec: { status(p): S \| Promise<S> })`, answering `AreaReply<S>`. |
| F47 | src/ui/routes/settings.ts:42-48 | CQS | L | `refused()` both sends a 404 and returns a boolean. | `available(p): boolean` (query), and the handler sends the 404. |
| F48 | src/ui/projects.ts:72 | perf | L | `for()` creates a `resume` closure on every call, even when the project is already built (and it is called on every header-carrying request). | Create the closure only inside `if (p === undefined)`, or bind `resumeAll` once in the constructor. |

## Renames
| old | new | kind | where | why |
|---|---|---|---|---|
| `Projects.for` (exported) | `projectOf` | function | projects.ts:67 | `for` is a keyword; say what it returns |
| `Projects.of` (exported) | `forRequest` | function | projects.ts:132 | reads as a preposition |
| `Projects.use` (exported) | `showInWebUi` | function | projects.ts:145 | says what it changes |
| `Projects.current` (exported) | `shownTo` | function | projects.ts:108 | the project the user's page shows |
| `Projects.all` (exported) | `built` | function | projects.ts:199 | what "all" means |
| `Projects.known` (exported) | `workspacesOf` | function | projects.ts:89 | it returns workspace names |
| `Projects.label` (exported) | `displayName` | function | projects.ts:166 | what the UI names it by |
| `Projects.remote` (exported) | `isCompanyServer` | field | projects.ts:62 | a boolean says what is on |
| `active` | `shownByUser` | field | projects.ts:44 | the map's meaning |
| `ws` | `workspace` | parameter | projects.ts:67, routes/chat.ts:133 | abbreviation |
| `at` | `folderKey` | variable | projects.ts:69 | what it stands for |
| `Server` (exported) | `AppContext` | type | projects.ts:34 | clashes with http.Server |
| `s` | `context` | parameter | server.ts:46, every routes/*.ts | one letter |
| `cur` | `projectOf` (or remove via `withProject`) | function | routes/chat.ts:87 and 5 more | abbreviation |
| `p` | `project` | parameter | ~150 sites in area | one letter |
| `w` | `base` | parameter | project.ts:697,729,831 | one letter |
| `talk` | `chatParts` | variable | project.ts:871 | says what it holds |
| `built` | `parts` | variable | project.ts:878 | not "built" yet: lacks commands |
| `Channels.push` (exported) | `publish` | function | project.ts:109 | Observer verb |
| `keep` | (split into `publishUnlogged`) | parameter | project.ts:109 | flag argument |
| `subs` | `subscribers` | field | project.ts:100 | abbreviation |
| `latest` | `jobBoard` | field | project.ts:102 | says what it holds |
| `q` | `subscription` | variable | routes/chat.ts:266 | one letter |
| `Channels.settle` (exported) | `slipClosed` | function | project.ts:246 | what happened |
| `Channels.turn` (exported) | `turnStarted` / `turnEnded` | function | project.ts:279 | removes the flag |
| `Steered` (exported) | `SteerResult` | type | project.ts:406 | a result type |
| `HELD` | `FORK_LEAVES_CHANGE_NOTE` | variable | project.ts:445 | says what text it is |
| `SHARED` | `FORK_SHARES_COPY_NOTE` | variable | project.ts:449 | clashes with type `Shared` |
| `Place` | `ProjectSite` | type | project.ts:562 | what of the disk it describes |
| `chatSide` | `buildChatParts` | function | project.ts:729 | a function says what it does |
| `ownerOnly` | `buildOwnerParts` | function | project.ts:831 | same |
| `openBase` | `openProjectBase` | function | project.ts:657 | which base |
| `kept` | `secrets` | variable | project.ts:663 | what it is |
| `LIVE` (exported) | `KEPT_IN_LOG` (inverted, as Record) | variable | lines.ts:157 | F14 |
| `Lines` (exported) | `ChatTranscriber` | class | lines.ts:307 | it turns messages into text |
| `Lines.call` (exported) | `textOf` | function | lines.ts:374 | "call" is a tool call here |
| `Lines.line` | `render` | function | lines.ts:380 | says what it does |
| `Calls` (exported) | `OpenToolCalls` | class | lines.ts:271 | what it tracks |
| `para` | `toolLine` | function | lines.ts:129 | not a paragraph |
| `head` | `heldLineStart` | field | lines.ts:323 | what is held |
| `open` | `lineUnterminated` | field | lines.ts:321 | boolean says what is on |
| `runs` | `featureAgentToolCounts` | field | lines.ts:324 | what the number is |
| `glanceOf` | `resultSummary` | function | lines.ts:68 | what it returns |
| `targetOf` | `callTarget` | function | lines.ts:32 | — |
| `fmtDur` / `fmtTok` / `fmtBytes` (exported) | `formatDuration` / `formatTokens` / `formatBytes` | function | lines.ts:9,17,24 | abbreviation |
| `Verb` value `"chat"` (exported) | `"approve_for_chat"` | type | lines.ts:170 | "chat" is not a verb |
| `answerOf` (exported) | `answerForVerb` | function | lines.ts:173 | — |
| `nothing` | `nothingWaits` | function | slips.ts:51 | says the result |
| `refusal` (exported) | `editedOutputRefusal` | function | slips.ts:40 | which refusal |
| `at` | `gateAndTask` | variable | slips.ts:186 | a tuple's meaning |
| `answer` (exported) | `answerSlip` | function | slips.ts:179 | what it answers |
| `decide` (exported) | `answerAndTell` | function | slips.ts:217 | says both steps |
| `said` | `replyWith` | function | commands/features.ts:19 | it speaks |
| `gate` | `answerWaitingSlip` | function | commands/features.ts:29 | it handles changes and tool calls too |
| `mine` | `chatSlipKeys` | variable | commands/features.ts:38 | — |
| `named` | `firstWordIsId` | variable | commands/features.ts:46 | boolean says what is on |
| `settingsCmd` | `runSettingsCommand` | function | commands/setup.ts:22 | abbreviation |
| `parts` | `words` | parameter | commands/setup.ts:24 | clashes with `Part` |
| `g` | `graph` | parameter | commands/memory.ts:71 | one letter |
| `m` (regex) | `forgetMatch` | variable | commands/memory.ts:83 | one letter |
| `hint` | `withFetchHint` | function | commands/inbox.ts:134 | says what it does |
| `by` | `cliSignIn` | variable | commands/auth.ts:61,79 | preposition |
| `BY_CLI` | `CLI_SIGN_IN` | variable | commands/auth.ts:17 | — |
| `Ended` | `CommandOutcome` | type | commands/part.ts:35 | F6 |
| `partition` / `words` (exported) | `splitFirstWord` / `splitWords` | function | commands/part.ts:55,61 | Python names |
| `Asked` (exported) | `CommandCall` | type | commands/part.ts:28 | — |
| `area` | `settingsArea` | function | routes/settings.ts:32 | — |
| `here` / `inFolder` | `withRepoOnDisk` / `withChatFolder` | function | routes/repo.ts:48, routes/code.ts:30 | say what they wrap |
| `one`, `does` | `commitDetail`, `runGitAct` | variable | routes/repo.ts:97,112 | — |
| `LIMIT`, `MOST` | `DEFAULT_COMMITS`, `MAX_COMMITS` | variable | routes/repo.ts:14-15 | what they bound |
| `ROWS` | `MAX_TABLE_ROWS` | variable | routes/code.ts:25 | — |
| `APART` (exported) | `SANDBOXED_CSP` | variable | routes/canvas.ts:11 | says what it is |
| `attached` | `parseAttachments` | function | routes/chat.ts:31 | — |
| `spotOf` | `parsePdfSpot` | function | routes/chat.ts:51 | — |
| `say` (route) | `postLobbyMessage` | function | routes/chat.ts:156 | clashes with `Say` |
| `Block.t` | `Block.kind` | field | export.ts:49 | one letter |
| `read` | `blocksOf` | function | export.ts:74 | not I/O |
| `traced` | `addTraceBlock` | function | export.ts:109 | — |
| `h`, `b`, `d`, `m` | `header`, `block`, `diffInput`, `message` | parameter | export.ts:252,351,151,109 | one letter |
| `text_` | `textLines` | variable | export.ts:315 | trailing underscore |
| `CLOCK` | `CLOCK_PERIOD_S` | variable | server.ts:23 | unit |
| `period` | `periodSeconds` | field | server.ts:41 | unit |
| `file` | `recordFile` | function | server_record.ts:18 | — |
| `alive` | `processExists` | function | server_record.ts:59 | — |
| `seen`, `there` | `recordBefore`, `liveHolder` | variable | server_record.ts:115-116 | — |
| `one` | `subagent` | variable | subagents.ts:74,91,107 | — |
| `named` | `subagentLabel` | function | subagents.ts:31 | — |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| src/ui/commands/part.ts:34 | the `biome-ignore` directive that keeps `void \| false` lint-clean | remove the need for it: `CommandOutcome = { refused: string } \| undefined` (F6) |
| src/ui/server.ts:23 | `CLOCK` is in seconds | `CLOCK_PERIOD_S`, `periodSeconds` |
| src/ui/server.ts:80 | a clock round waits for its slowest job | a line in `docs/architecture/core.md` (lifespan), and a test that one slow job delays the next round |
| src/ui/server.ts:97 | a round may start one more run as it ends, so projects are stopped after the clock | the order in code (`await tasks; await projects.stop()`, F29) and a test |
| src/ui/http.ts:104 | 7 = `"Bearer ".length` | `const BEARER = "Bearer "` |
| src/ui/http.ts:117 | the repo header is percent-encoded (headers are Latin-1) | `repoFromHeader(req)` next to `REPO_HEADER`, used by `Projects.of` |
| src/ui/http.ts:284,287 | 15 s ping; no backpressure | `SSE_PING_MS`; `drain` handling (F10) |
| src/ui/projects.ts:42-44 | key format `user\0workspace`; `active` = what the web UI shows | `Projects.key()` (F12); field `shownByUser` |
| src/ui/projects.ts:138 | a header with a bare `%` is used as sent | `decodeOrRaw(sent)` helper with a named fallback |
| src/ui/projects.ts:20 | a "full" path on Windows needs a drive | the name `hasDriveOrIsPosixAbsolute`, and the table test |
| src/ui/project.ts:103 | `latest` holds running jobs and jobs ended within `JOB_KEPT_S` | `JobBoard` with `pruneEnded` (F20/F22) |
| src/ui/project.ts:113 | a tool slip waits only in this run, so it is not logged | `SLIP[kind].kept` is already the rule; name the predicate `isLogged(msg)` |
| src/ui/project.ts:231-233 | a slip put again is not logged twice; `lastSlip` scans the log | `isRepeatOfLastSlip(chat, key, text, data)`, and a test; index (perf candidate) |
| src/ui/project.ts:426 | only the owner's own non-steered turn is a fork point | `const isForkPoint = !told && opts.seat === undefined` |
| src/ui/project.ts:610-617 | the SQLite file holds four stores; `Projects.current` reads its mtime; legacy name | export `STATE_DB`, use it in projects.ts (F11); store list in `docs/architecture/core.md` |
| src/ui/project.ts:682 | `remember` refuses the home's secret values | a test in memory's scrub suite (already the memory's rule): name the option `refusedSecrets` |
| src/ui/project.ts:689 | the journal is outside the notes folder so an agent cannot rewrite history | a named constant `JOURNAL_OUTSIDE_NOTES` path helper in `core/home.ts`, plus a test that an agent's write under `memoryDir` cannot reach it |
| src/ui/project.ts:691 | a company server lends no own command to ask about (approval "yolo") | `place.remote ? COMPANY_APPROVAL : PERSONAL_APPROVAL` named constants |
| src/ui/project.ts:724 | a company server never resumes; its graph is rebuilt from the log | `if (place.remote) orch.rebuildGraphFromLog()` (method name says it) |
| src/ui/project.ts:788 | `queue.ended` must run after the `turn` message | one method `endTurn(chat, ended)` that does both in order (F17/F23) |
| src/ui/routes/chat.ts:97 | `copies.can()` is started early so the page does not wait | `Promise.all` (F9) makes the parallelism explicit |
| src/ui/routes/chat.ts:162 | `id` is the client's own id, echoed by `delivered` | field name `clientId` in the parsed `LobbyMessage` |
| src/ui/routes/chat.ts:284 | `back` must be read before the abort, which would lose it | `const unreadSteers = steering.takeUnread(chat)` (one call returns and clears), then `lobby.stop` |
| src/ui/routes/canvas.ts:26 | a figure is immutable because it is named by its hash | `IMMUTABLE_BY_HASH` header constant beside `Canvas.path` |
| src/ui/routes/code.ts:115 | the browser's PDF reader does not run in a sandbox, so no CSP for PDFs | `const NEEDS_SANDBOX = /\.(png\|…\|svg)$/` (PDF excluded by name) |
| src/ui/routes/features.ts:57 | old features are hidden while the flow is off | `orch.visibleFeatureIds()` that encodes the rule |
| src/ui/routes/settings.ts:131,142,160 | a bare `/inbox` is a fetch, a bare `/mcp` the list, `/retro apply` starts a turn | `accepts: hasSubcommand` / `accepts: isReportOnly` named predicates |
| src/ui/routes/repo.ts:117 | an agent that starts while git runs is not held back | a line in `docs/architecture/web-ui.md` (Git pane) and the `BUSY` check named `refuseWhileAgentsWork` |
| src/ui/lines.ts:8 | `fmtDur` must equal the web's; a test pins them | one shared module (F40) |
| src/ui/lines.ts:251 | Discord takes 80 characters in a label, Slack 75 | `MAX_TOOL_NAME_IN_LABEL = 40`, with the reason in `docs/architecture/chat-apps.md` |
| src/ui/lines.ts:374 | a `rate_limit` line never ends a streamed block | a test case in the Lines table |
| src/ui/lines.ts:501 | a `rate_limit` line is not a call's result | a typed `ToolResultInput` narrowed by kind |
| src/ui/lines.ts:548 | a role may work on two tasks at once, so the run key includes the task | `featureRunKey(fid, role, task)` |
| src/ui/slips.ts:125 | a slip that is up means its chat's turn is over | `const busy = (c) => c !== chat \|\| key === null ? lobby.running(c) : false` named `copyBusy` |
| src/ui/commands/index.ts:59 | an app's chat must not run `/logout` or a bot's own command | already in `appBarred`; the doc line in `chat-apps.md` |
| src/ui/commands/table.ts:216 | unknown words count as apps so a new app's token is refused | a test case in `secretRefusal`'s table test |
| src/ui/commands/mcp.ts:37 | arguments split on whitespace, none holds a space | the usage text says it; a test |
| src/ui/commands/memory.ts:74 | ASCII digits only | `const FACT_ID = /^#?([0-9]+)$/` named constant |
| src/ui/server_record.ts:107-110 | three tries, then give up; a record naming this port is stale | `MAX_CLAIM_TRIES = 3`; `isStale(record, ourPort)` |

## Performance candidates
| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| src/ui/project.ts:109-115 | every trace, notify, ask and state message of every running turn and feature | `pyDumps` walk + `prepare` + sync INSERT, then `JSON.stringify` once per SSE subscriber | serialize once with `JSON.stringify`, reuse the string for the log and for every SSE subscriber; cache the INSERT statement | from 1 + N serializations to 1; a prepare per message saved; less event-loop time during streaming | stored text loses the `", "` spacing; readers use `JSON.parse`, so no reader breaks |
| src/ui/routes/chat.ts:244 | each tab calls it 500 ms after every result, turn end, human line and reset | parses every row of every lobby chat (tool outputs included) per call | `chats` summary table updated on append, or a cache by last row id | O(history) → O(1) per call; turn-end UI refresh stops growing with project age | a summary must follow `clear`, `fork` and delete |
| src/ui/projects.ts:171-179 | `/api/projects` every 5 s per tab | readdir + 2–3 sync fs calls per project folder + `isDir` per repo + `listSlips` scans | in-memory `known` list and per-project waiting count updated on ask/decision | the poll does no disk I/O and no log scans | a folder deleted outside luxebots shows until the next check (could check on `use`) |
| src/ui/http.ts:257 + routes/static.ts:11,18 | every page load, every asset, every picture or PDF tab | sync whole-file read, no caching, no compression of multi-MB bundles | streaming read, `immutable` caching for `/assets/*`, pre-compressed `.br` | second and later page loads take no asset transfer; the event loop is never blocked by a large PDF | old bundles stay cached, which is correct with hashed names |
| src/ui/routes/chat.ts:98-99 | `/api/status`, which the page waits for at start and on each project switch | `cli.view()` (version probe) and `loggedIn()` (process) run one after the other | `Promise.all` with `copies` | start latency = slowest probe, not the sum | none |
| src/ui/http.ts:289-291 | every SSE message per subscriber during streaming | one write and one syscall per delta | drain the queue into one chunk per wake | fewer syscalls and segments during deltas | none; the page already coalesces per frame |
| src/ui/project.ts:234 | each kept slip put (changes after every developer turn, gates) | `lastSlip` parses the chat's rows newest first until a match | keep the last slip per `(channel,key)` in a map filled on append | O(rows) → O(1) | the map must be rebuilt on start (one scan), or use an indexed column |
| src/ui/slips.ts:65 | `/api/slips`, the 5 s `/api/projects` poll, `remove`, `chatSlips` (the editor) | the same `lastSlip` scan per waiting gate | same map as above | same | same |
| src/ui/routes/chat.ts:239 | every chat opened, and after each reset | whole channel parsed and sent | paging `?before&limit` | first paint of long chats no longer scales with their length | the page must load older rows on scroll |
| src/ui/routes/settings.ts:112 | Account tab GET and every POST of it | spawns `claude auth status` | cached status (as `loggedIn` already is) | one process per tab view saved | a stale email for the cache TTL |
| src/ui/routes/features.ts:58 | after every non-trace batch on every tab | summaries of all features, finished included | open features only, or `state` messages carrying the summary | smaller replies; no refetch storm | the done list needs its own route |
| src/ui/routes/memory.ts:29-40 | each Memory pane open | files read twice (sync, then again) and hashed | reuse what `sync` read | half the reads | none |
| src/ui/project.ts:294-308 | every job update (500 ms per running check) | throw-away array from `jobs()` | `pruneEnded()` without building an array | an allocation per update | none |
| src/ui/export.ts:118-120 | every trace row of an export | the redactor runs twice on the role | scrub once | fewer regex passes | none |

## Keep
- The route table (`Route = [methods, pattern, handler]`) with `router`'s 405/`Allow`, HEAD-as-GET and `BadRequest` → 400 (`http.ts:139-159`).
- `SameOrigin` and `OwnHostOnly` (DNS rebinding guard) as handler decorators (`http.ts:47-79`), and `authed`/`adminOnly` as route decorators.
- `sse`'s abort-on-close signal passed into the generator (`http.ts:270-297`).
- `Channels` as the one Observer that every surface subscribes to, with "what happened is in fields, never in text".
- `SLIP: Record<SlipKind, SlipFacts>` (`lines.ts:204`) and `NEEDS: Record<GitAct["do"], …>` (`routes/repo.ts:19`) as policy tables.
- The single answer funnel `answer`/`decide` in `slips.ts`, shared by the web card, `/approve`, chat app buttons and VS Code.
- `Commands` as a registry of `Part`s that refuses a duplicate name at construction, with `ADMIN`, `appBarred` and `secretRefusal` as one home for where a command may run.
- `Subagents`, shared by the routes and `/subagent`, so both say the same things.
- Narrow `Pick<Project, …>` parameters on the free functions (`steer`, `fork`, `listSlips`, `answer`).
- `unmark` and `Lines.prose` holding back lines that look like tool lines (prompt-injection guard).
- `exportLog`: every string redacted in reading order and escaped through the single `esc` function; raw export reserved for the admin.
- `claimHome` with `wx` and the stale-record re-check.
- `light` mode (no clock, no resume) for the terminal chat's own app.
