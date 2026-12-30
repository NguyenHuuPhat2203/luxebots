# Audit: `src/chat/` (22 files, 5,796 lines)

## Summary
The chat area has sound bones: seats are one policy table, `classify`/`asked`/`changeSlip` are pure, and the area talks to its neighbours through narrow `Pick<>` ports. Its Stop and abort handling is careful.
Its weaknesses repeat across the files: names of one or two letters everywhere (`e`, `l`, `o`, `on`, `t`, `w`, the field `d`), call signatures of five positional parameters or bare booleans, and three god objects (`Lobby` with 22 options, `DeveloperTurn` with 25 dependencies, `Changes` at 814 lines).
Latency is the main problem. Before the developer's first token, every message waits for a full router model call, even when the call cannot change where the message goes (flows off, no department, no desk, explicit model; flows are off by default).
It also waits for a git fingerprint of the whole work tree (4 git processes, the full `git diff --binary`, a hash of every untracked file), and for about 8 synchronous reads of `settings.json` and 2–3 roster scans. Analysis chats also wait for a copy of every data file.
Several stores grow without bound or rewrite whole files non-atomically (`approvals.ts`, `queue.ts`, against `docs/standards.md` §56). The `/compact` run ignores the app's Stop.

## Scores
- Naming: 2.0. About 150 one- or two-letter names; the field `d` in three classes; the same interface names (`Waiting` ×3, `Slips` ×2, `Rec`, `Row`, `Entry` ×2) mean different things in different files; verbs like `word`, `owed`, `away`, `again` and `beside` do not say what they do.
- Function shape: 2.6. `(task, kit, signal, seat, id)` is passed through 3 layers; constructors take 7 and 8 positional parameters; bare booleans (`begin(chat, held)`, `leave(…, signal.aborted)`); `Lobby.turn` is 80 lines and `DeveloperTurn.run`'s `finally` does 8 steps.
- Types: 3.4. Strict and almost free of `any`, but SQL rows are cast with `as unknown as Row` ×6, there are `as string`/`as QueueItem` casts after checks made elsewhere, some lambdas have no return type, and `""` and `null` are used as sentinels for "none".
- Clean code: 2.8. Duplication: role-model fallback ×5, fallback route ×2, abort/fail/notify ×3, map get-or-create ×6, `billed` ×2. Catches are swallowed in `originals.ts`. `FollowUpQueue.save` both saves and notifies.
- Architecture: 3.4. Layers are respected (`tests/layers.test.ts`), but `Lobby` builds `DeveloperTurn` and `Turns` itself and wires the conductor in its constructor. Composition is not at the root, and dependency bags are copied field by field.
- OOP and SOLID: 2.8. Good ports (`Slips`, `Places`, `DataFiles`, `Reports`, `WatchHost`, turn_checks `Host`), but `DeveloperTurn` and `Changes` each have 5+ reasons to change, and `LobbyOptions`/`DeveloperDeps` are fat interfaces.
- Patterns: 3.4. The `SEATS` table, the Template-Method agents, and Strategy brains are used well. `Destination` mixes an object variant with string variants. `Canvas.change` and `Canvas.tool` are kind-switch ladders that want a table.
- Performance: 2.4. A serial router call, a git fingerprint, and repeated synchronous reads of settings, roster, sessions and the UI log on every message. Every kept file is re-hashed on each `Changes.files`. `Canvas.collect` blocks the event loop. Watch and answer-check buffers grow without bound.

## Systematic problems
1. **Terse names.** About 150 non-index one- or two-letter variables, parameters and fields. Examples: `src/chat/changes.ts:268` (`e` for an open change, while `e` is also the caught error in the same class, line 472); `src/chat/lobby.ts:462` (`o` for a role's override, ×5 in the area); `src/chat/developer.ts:182` (field `d` for all 25 dependencies; also `copies.ts:86`, `canvas.ts:146`). Rule: a name says what the value is (`openChange`, `liveTurn`, `roleOverride`, `deps`); one letter only for an index or a one-expression lambda.
2. **Disk read again on every getter.** Settings, the roster, sessions, the UI log and the undo manifest are re-read on each call. There are about 20 calls on the message→first-token path. Examples: `src/chat/lobby.ts:458` (`flowsOn()` reads `settings.json`, `core/settings.ts:246`); `src/chat/lobby.ts:622` (`departments()` scans the roster folder, `agents/roster.ts:153`); `src/chat/changes.ts:273` (`files()` reads the manifest and hashes every kept file, `repo/undo.ts:154`). Rule: read once per turn or request into a value and pass it on; the inner store caches by file mtime.
3. **Positional, boolean and sentinel parameters.** About 15 sites. Examples: `src/chat/developer.ts:200` (`run(task, kit, signal, seat, id)`, where `id` `""` means none); `src/chat/changes.ts:173` (7 positional parameters, 3 nullable defaults); `src/chat/context.ts:41` (8 positional parameters, default `process.cwd()`). Rule (`docs/standards.md` §55): one options object per call with named fields; `null`, not `""`, for "none".
4. **Fat dependency bags copied by hand through layers.** Examples: `src/chat/lobby.ts:177` (22 options, copied one by one at 295-325); `src/chat/developer.ts:133` (25 dependencies); `src/chat/autoresearch.ts:173` (the whole `Settings` and `Approvals` where a `Pick` would do). Rule: the composition root builds the collaborators; a class gets the built object, not the parts of its parts.
5. **One name for different things.** Examples: `Waiting` at `src/chat/approvals.ts:42`, `src/chat/steering.ts:18` and `src/chat/queue.ts:31`; `Slips` at `approvals.ts:28` and `changes.ts:28` (renamed on import in `humans.ts:4-5`); `Rec` at `copies.ts:41` and `canvas.ts:73`. Rule: one concept, one name, and that name is unique in the area.
6. **Get-or-create boilerplate on a `Map`.** Six copies: `src/chat/turns.ts:94-98`, `src/chat/copies.ts:363-369`, `src/chat/changes.ts:241-248` (also `queue.ts:136-142`, `fleet.ts:57-65`, `approvals.ts:199`). Rule: one helper `getOrCreate(map, key, make)` in `std/compat.ts`.
7. **Errors swallowed, with the reason kept only in a comment.** Examples: `src/chat/originals.ts:184` (`catch {}` around `copyFile` also hides ENOSPC); `src/chat/watchdog.ts:192-195`; `src/chat/originals.ts:201`. Rule: catch only the named error codes the comment means; rethrow the rest.

## Findings
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| F1 | src/chat/lobby.ts:461 | performance | H | Every message waits for the router's model call (`route`, 604-644) before anything else runs. With flows off (the default, `core/settings.ts:140`), no custom department, no desk and an explicit model and effort, `classify` returns `developer` and `runsOn` ignores `route.model`/`route.effort`: the call cannot change the outcome. The same holds for mode `team`/`analysis` with an explicit model, because `asked` (171-175) overrides the department and the flow. | Compute `routerDecides = flows \|\| desk !== null \|\| departments.size > 1 \|\| t.model === AUTO \|\| t.effort === AUTO \|\| t.mode === "one"`, and otherwise use a constant `DEVELOPER_ROUTE` without calling the router. |
| F2 | src/chat/developer.ts:486 | performance | H | `fingerprint(task.cwd)` is awaited before the agent starts, on every turn in a repo with a checks file. It runs 4 git processes, including a full `git diff --binary`, and reads and hashes every untracked file (`repo/repo.ts:120-147`). | Start the fingerprint before the router call (lobby) and pass the promise into `turnChecks`. Or, when `changes !== null`, use the change's `undo.stamp()`, which already sees every file-tool and shell write, and drop the fingerprint. |
| F3 | src/chat/developer.ts:213 | performance | H | For an analysis chat, `originals.begin()` walks every data file, stats it, copies the new ones (up to 256 MB each) and hashes the moved ones before the model starts (`originals.ts:90-101`). | Start `begin()` without awaiting it, and await it inside the first `watch_shell.before`/`before_write`: no script can write before that point. |
| F4 | src/chat/lobby.ts:320 | correctness | M | Steers carried after a run are run through `this.turn` again: a second router call, a possible detour to a department or a new feature for words typed into a running developer turn, and `model: null, effort: null` switches to `DEFAULT_MODEL` instead of the turn's model. | Make `again` call `work()` with the outer task's `model`/`effort`/`cwd` and the carried text; no routing. |
| F5 | src/chat/context.ts:120 | correctness | M | `background.spawn(() => this.compactOne(…))` drops the signal, and `brain.run(req)` (133) gets none. `App.stop` waits for a whole `/compact` run, and the `isAbort` branch (140) is dead code. | `spawn((signal) => this.compactOne(channel, who, signal))`, then `this.brain.run(req, undefined, signal)`. |
| F6 | src/chat/watchdog.ts:136 | performance | M | Once `looks >= MOST` or `spent >= CAP_USD`, `due()` is false for good, yet `see` keeps pushing every trace line (up to 4 KB each, `lineOf`) for the rest of the turn. The buffer grows without bound. | Return at the top of `see` when `looks >= MAX_LOOKS \|\| spent >= MAX_TURN_COST_USD`, or keep only the last `SHOWN_LINES` lines. |
| F7 | src/chat/answer_check.ts:63 | performance | M | The full text of every `tool_result` is kept for the whole turn, but only the last 48 KB is ever read (`look`, 104). | Clip on entry and keep a rolling tail of `SHOWN_BYTES`. |
| F8 | src/chat/copies.ts:167 | performance | M | Every turn of a chat in a copy parses `checks.toml` and spawns `git config --get remote.*.url` (`host`, 377-380) before the `ready(dir)` check, only to refresh `rec.host`. | Return at once when `ready(dir)`; refresh `host` in `view`/`request`. |
| F9 | src/chat/lobby.ts:622 | performance | M | `roster.departments()` and `roster.persona(ROUTER)` each do a full `scan()` (readdir, stat, `agent.json` and the persona Markdown), and `department()` (690) does a third, all synchronous on each message. | Load the roster once per turn (`const agents = roster.load()`) and derive both, or cache in `Roster` by the folder's mtime. |
| F10 | src/chat/lobby.ts:458 | performance | M | `settings.json` is read and parsed about 8 times per message: 458, 462, 614, `developer.ts:289`, 352 (once per crew member), 353, and `watchdog.ts:85`. | Take a settings snapshot (`settings.read()`) once in `Lobby.turn` and pass the values; or have `Settings` cache by mtime. |
| F11 | src/chat/changes.ts:273 | performance | M | `files(chat)` re-reads the manifest and reads and sha256-hashes every kept file (`repo/undo.ts:154-157`). It is called twice in `developer.ts:222/227`, once per reported data file (`developer.ts:565`, in a loop), on each `before_stop` (`developer.ts:500`) and in `lobby.ts:422`. | Compute once per call site (`const files = changes.files(chat)` in `run`), and memoize `Undo.changed()` by stat signature as `diffs()` already does (`undo.ts:224-235`). |
| F12 | src/chat/changes.ts:298 | performance | M | `view` runs on every Changes-pane poke, which `touches` fires on every `diff` trace line. Each call parses `checks.toml` again and hashes all files synchronously, blocking the event loop that streams every chat. | Cache `checks.loadOrNone` by mtime; build `files` from the memoized `diffs()` (no second hashing in `changed()`). |
| F13 | src/chat/canvas.ts:283 | performance | M | `collect` runs in the turn's `finally` (`developer.ts:222`). It synchronously reads up to 30 files of up to 20 MB each and sha256-hashes them, blocking every chat's stream. | Use async `readFile`; skip a file whose `size:mtime` matches the last kept version of that file. |
| F14 | src/chat/approvals.ts:116 | clean code | M | `save` writes `web.json` with `mkdirSync` and `writeFileSync`. That is not atomic, against `docs/standards.md` §56; a crash leaves a truncated file, and `readJson` then throws at start. | `writeJson(this.file, [...this.web])`. |
| F15 | src/chat/queue.ts:146 | clean code | M | `save` is not atomic (same rule), rewrites every chat's queue, prunes empty queues and calls `hooks.changed`: three jobs, and a query-like name that has side effects. | `writeJson`; move the pruning into the mutators; call `changed` at the call sites. |
| F16 | src/chat/lobby.ts:295 | architecture | M | `Lobby` builds `DeveloperTurn` and `Turns` itself, copying 22 options field by field (295-325). It also wires `conductor.watch`/`changes.noting` in its constructor (269-275). Composition is not at the root, and there is temporal coupling. | `ui/project.ts` builds `Turns`, `DeveloperTurn` and the conductor wiring, and passes them to `Lobby`; `LobbyOptions` shrinks to what the lobby itself calls. |
| F17 | src/chat/developer.ts:133 | SOLID | M | `DeveloperDeps` has 25 fields, and `DeveloperTurn` changes for memory, data originals, canvas, checks, watchdog, steering, approvals, overlap notes and journaling. | Split out `DataGuard` (`dataKept`/`dataSeen`/`shellOf`, 510-575) and `TurnAftermath` (the `finally` at 219-240); `DeveloperTurn` keeps only the agent's wiring. |
| F18 | src/chat/developer.ts:219 | function shape | M | The `finally` block runs 8 steps whose order matters: data before canvas, canvas before `end` ("before the change may pass"), `end` before `wake`. The order is held only by comments. | Extract `settleTurn(chat, cwd, ended)` with one named step per line, and add a test that asserts the canvas sees the change's files before it can pass. |
| F19 | src/chat/changes.ts:130 | SOLID | M | `Changes` (814 lines) is a SQL repository, undo bookkeeping, shell windows, slip raiser and gate decision in one class. | Extract `ChangeRows` (`save`/`read`/`opened`/`forget`/the `sealed` updates) and `ShellWindows` (`shellWatch`/`release`/`windowOf`/`guarded`). |
| F20 | src/chat/changes.ts:173 | function shape | M | 7 positional constructor parameters, 3 of them nullable defaults. | `new Changes({ db, stateDir, repo, slips, memory, places, data })`. |
| F21 | src/chat/context.ts:41 | function shape | M | 8 positional parameters; the default `where = () => process.cwd()` hides a wrong folder when a caller forgets it. | An options object with `where` required. |
| F22 | src/chat/developer.ts:200 | function shape | M | `run(task, kit, signal, seat, id)` is repeated in `lobby.ts:373` and called again at 392; `id` uses `""` for "none". | `run(turn: DeveloperRun, signal)` with `DeveloperRun { task, kit, seat, clientId: string \| null }`. |
| F23 | src/chat/lobby.ts:435 | function shape | M | `turn` is 80 lines: inbox shortcut, gate lines, routing, model resolution, task building, dispatch. | Split into `inboxTurn`, `resolveRun(t, route)` and `dispatch(destination, …)`. |
| F24 | src/chat/lobby.ts:402 | duplication | M | "Role override, else default" is written 5 times: lobby 402-408, 548/557, 462/471, `autoresearch.ts:427/441`, `developer.ts:582-583`. | `Settings.runOf(role, fallback): { model; effort }`, used everywhere. |
| F25 | src/chat/lobby.ts:587 | performance | M | When flows are on, `chatFeatures` returns every feature of the project for a chat that has none (`orchestrator/service.ts:601`), with a `store.mark` query per feature, on each message. | Ask only the chat's own features (`links.features(chat)`); a fresh chat has none to gate. |
| F26 | src/chat/fleet.ts:63 | performance | M | The first developer turn per chat per process parses the chat's whole UI log (`ui/project.ts:763`, `uilog.load`) synchronously, before the first token (`developer.ts:255`). | Merge history lazily in `list()`/`find()` (only a Stop or steer of a subagent needs it), not in `watch`. |
| F27 | src/chat/developer.ts:340 | performance | L | `typed()` calls `log.said(chat)`, which loads and parses every row of the chat (`core/uilog.ts:143-156`), on each `WebFetch` to a new address (`approvals.ts:259`). | Memoize `typed` per turn (the human's words do not change during it), or query only human rows with a `LIMIT`. |
| F28 | src/chat/lobby.ts:140 | patterns | L | `Destination` mixes `{ desk }` with string variants, so a `typeof` check (480-483) comes before the `switch`. | A discriminated union `{ kind: "desk"; desk } \| { kind: "developer" } …` and one `switch`. |
| F29 | src/chat/lobby.ts:613 | duplication | L | The fallback route is built twice (613, 642). | `const DEVELOPER_ROUTE = newRoute({ department: IT, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT })`. |
| F30 | src/chat/lobby.ts:383 | duplication | L | "Rethrow an abort, mark the turn failed, say why" appears 3 times: 383-390, 741-747, `developer.ts:316-320`. | `Turns.failWith(signal, chat, text)`, called from a `catch` helper. |
| F31 | src/chat/lobby.ts:421 | magic value | L | The `"tool:"` key prefix is spelled again here; the key is made in `approvals.ts:152`. | Export `toolKey(id)`/`isToolKey(key)` from `approvals.ts`, beside `changeKey`. |
| F32 | src/chat/lobby.ts:62 | duplication | L | `ROUTER_DEFAULT` has the same values as `CHEAP` (`seats.ts:126`). | `const ROUTER_DEFAULT = CHEAP`. |
| F33 | src/chat/developer.ts:541 | duplication | L | "First 5 and N more" re-implements `listed` (`copies.ts:81-83`). | Move `listed` to `std/compat.ts` and use it in both places. |
| F34 | src/chat/watchdog.ts:153 | duplication | L | `billed`/`paid`/`spent` is identical in `answer_check.ts:67-71`; `developer.ts:280` uses both only through their shape. | `interface TurnReader { see; billed; cost }` and one `Billing` helper class. |
| F35 | src/chat/turns.ts:94 | performance | L | `locks` keeps a `Lock` for every chat ever seen. The same happens in `copies.ts:89` and in `DeveloperTurn.overlaps`/`warned` (`developer.ts:184-186`). | Delete a chat's lock in `settled` when its last handle goes; delete an `overlaps` entry when its notes are empty. |
| F36 | src/chat/canvas.ts:185 | performance | L | `list()` does a recursive `readdirSync` and one `statSync` per screenshot on every `GET /api/canvas`. | Cache the shot list by the folder's mtime. |
| F37 | src/chat/canvas.ts:331 | performance | L | The next id comes from `Math.max(0, ...this.recs.map(...))`: O(n), and the spread hits the call-stack limit on a very large list. | Keep a `nextId` field, set once at load. |
| F38 | src/chat/canvas.ts:405 | function shape | M | A 58-line tool handler with a 4-level nested ternary (433-440) for the drawn kinds. | `const DRAWN: Record<"chart"\|"diagram"\|"svg"\|"html", { ext; prepare(text): string }>` and a loop to find the one given. |
| F39 | src/chat/canvas.ts:246 | patterns | L | `change` branches on the figure kind with an if/else ladder. | A per-kind table of `(rec, edit) => made \| reason`. |
| F40 | src/chat/originals.ts:172 | performance | L | `renew` sums every other copy's size on each call, which makes `list()` O(n²) over data files. | Keep a running `copiedBytes` total. |
| F41 | src/chat/originals.ts:184 | clean code | L | `catch {}` hides every error, ENOSPC included. | Catch only `EBUSY`/`EPERM`/`ENOENT` and rethrow the rest. |
| F42 | src/chat/changes.ts:797 | types | L | SQL rows are cast with `as unknown as Row[]`; the same in `changes.ts:198/204` and `rewind.ts:57/87/107`. | One typed `rows<T>(stmt, …)` helper in `std/compat.ts` that checks the column names once. |
| F43 | src/chat/fleet.ts:35 | types | L | `Control` is derived through 4 nested utility types; `fleet.ts:70` casts `line.input` without a check. | Name `RunControl` in `core/domain.ts`; narrow `input` with a type guard. |
| F44 | src/chat/queue.ts:113 | types | L | `w.items.shift() as QueueItem`. | `const [item] = w.items.splice(0, 1)` and check `item !== undefined`. |
| F45 | src/chat/copies.ts:209 | types | L | `rec.from as string` (also 283) relies on a null check made in `job` (327). | `job` hands `fn` a narrowed `{ rec, from: string, … }`. |
| F46 | src/chat/watchdog.ts:84 | types | L | `seat: string \| null` instead of `Seat \| null`. | Import `Seat` from `seats.ts`. |
| F47 | src/chat/developer.ts:211 | function shape | L | Bare booleans: `begin(chat, held)`; also `steering.leave(chat, heard, signal.aborted)` (`steering.ts:139`), `settle(…, stopped)` (158), `whenOf(text, now, end)` (`chat_search.ts:22`), `onTurn(chat, true)` (`turns.ts:51`). | Options objects: `begin(chat, { heldForHuman })`, `leave(chat, heard, { stopped })`, `whenOf(text, now, { bound: "end" })`. |
| F48 | src/chat/developer.ts:466 | performance | L | `isNote` resolves the real path of `memoryDir` on every write. | Resolve once in the constructor. |
| F49 | src/chat/rewind.ts:85 | performance | L | `prepare` on every call; 3-4 statements per turn on the latency path (`mark`). The same in `changes.ts:775`. | Prepare the statements once in the constructor. |
| F50 | src/chat/changes.ts:324 | performance | L | `diff` hashes every kept file only to test that one name is in the list. | `e.undo.files().includes(file)`; `patch` already returns null when the file is unchanged. |
| F51 | src/chat/changes.ts:504 | performance | L | `end` awaits `settle()` of every folder's shadow, other chats' copies included, before the turn's end reaches the human and the follow-up queue. | Settle only `this.shadowOf(chat)`, or run the settle in `background`. |
| F52 | src/chat/approvals.ts:42 | naming | M | `Waiting` names a pending call here, a port in `steering.ts:18` and a chat's queue in `queue.ts:31`; `Slips` is two different ports (`approvals.ts:28`, `changes.ts:28`). | `PendingCall`, `WaitingCalls`, `ChatQueue`; `ToolSlipSink`, `ChangeSlipSink`. |
| F53 | src/chat/autoresearch.ts:180 | SOLID | L | It depends on the whole `Settings` and `Approvals`, but uses `role`/`approval`/`cacheTtl` and `gate`/`denyAll`. | `Pick<Settings, "role" \| "approval" \| "cacheTtl">`, `Pick<Approvals, "gate" \| "denyAll">`. |
| F54 | src/chat/answer_check.ts:22 | dead code | L | `sentBack` is exported but used only in this file. | Drop the `export`. |
| F55 | src/chat/chat_search.ts:34 | clean code | L | A nested ternary for the speaker. | `const SPEAKER: Record<string, …>`, or an early-return function. |

## Renames
| old | new | kind | where | why |
|---|---|---|---|---|
| `Said` | `ChatMessage` | type | lobby.ts:126 | It is one message with its picks |
| `t` | `message` | variable | lobby.ts:336, 435 | Says what it is |
| `Wanted` | `ModelPick` | type | lobby.ts:110 | Same name as `ui/src` |
| `runsOn` | `resolveRun` | function | lobby.ts:116 | It resolves model and effort |
| `asked` (exported) | `routeForMode` | function | lobby.ts:171 | A route adjusted by mode |
| `classify` (exported) | `destinationOf` | function | lobby.ts:157 | It returns a destination |
| `Surroundings` (exported) | `RoutingContext` | type | lobby.ts:143 | What routing depends on |
| `Needed` | `OrchestratorNeeds` | type | lobby.ts:227 | Says whose needs |
| `orch` | `orchestrator` | field | lobby.ts:230, developer.ts:138 | No abbreviation |
| `o` | `roleOverride` | variable | lobby.ts:402, 462, 548, 614; autoresearch.ts:427; developer.ts:582 | Says what it is |
| `on` | `pickedRun` / `traceSink` | variable | lobby.ts:451, 463 / 739; developer.ts:254 | Two meanings, one letter |
| `dest` | `destination` | variable | lobby.ts:475 | No abbreviation |
| `fid` | `featureId` | variable | lobby.ts:496, 659 | No abbreviation |
| `a` | `customAgent` | variable | lobby.ts:690 | Says what it is |
| `own` | `explicitPick` | function | lobby.ts:450 | Keeps only a human's explicit pick |
| `work` | `runInChatFolder` | function | lobby.ts:373 | What it does |
| `beside` | `answerAside` | function | lobby.ts:531 | What it does |
| `gates` | `featureLines` | function | lobby.ts:584 | Returns lines, not gates; return `{ waiting, open }` |
| `mail` | `answerFromDesk` | function | lobby.ts:714 | Verb |
| `answer` (private) | `answerInOwnSession` | function | lobby.ts:728 | Clashes with `answerSlip` |
| `Hear` (exported) | `TraceSink` | type | developer.ts:59 | What it is |
| `Carried` (exported) | `CarriedSteers` | type | developer.ts:62 | What is carried |
| `again` (exported field) | `runCarriedTurn` | field | developer.ts:178 | What it does |
| `d` | `deps` | field | developer.ts:182, copies.ts:86, canvas.ts:146 | No one-letter field |
| `Wiring` | `DeveloperWiring` | type | developer.ts:74 | Whose wiring |
| `overlaps` | `lastOverlapNotes` | field | developer.ts:184 | What it holds |
| `warned` | `toldUntrusted` | field | developer.ts:186 | Which warning |
| `remembering` | `withMemory` | function | developer.ts:423 | Returns the task and tools with memory |
| `g` | `memory` | variable | developer.ts:428 | One letter |
| `beside` | `sideReaders` | variable | developer.ts:280 | The watchdog and the answer check |
| `told` | `instruction` | variable | developer.ts:269 | It is the instruction plus owed notes |
| `traced` | `traceToAll` | variable | developer.ts:281 | What it does |
| `dev` | `agent` | variable | developer.ts:300 | No abbreviation |
| `dataKept` | `snapshotDataFiles` | function | developer.ts:535 | Verb |
| `dataSeen` | `reportChangedDataFiles` | function | developer.ts:556 | Verb |
| `journaled` | `syncNotesJournal` | function | developer.ts:450 | Verb |
| `shellOf` | `shellWatchFor` | function | developer.ts:510 | What it returns |
| `ownModel` | `withRoleModel` | function | developer.ts:581 | What it does |
| `Entry` | `OpenChange` | type | changes.ts:99 | Same name as fleet's `Entry` |
| `e` (open change) | `open` | variable | changes.ts:211, 268, 296 … (≈20) | Clashes with caught `e` |
| `l` | `liveTurn` | variable | changes.ts:339, 405, 426, 513 | One letter |
| `live` | `runningTurns` | field | changes.ts:141 | What it holds |
| `rec` | `record` | field | changes.ts:100 | No abbreviation |
| `Row` | `ChangeRow` / `RewindRow` | type | changes.ts:114, rewind.ts:22 | Unique in the area |
| `TAIL` | `CHECK_OUTPUT_TAIL_CHARS` | constant | changes.ts:92 | Unit and subject |
| `take` | `keepFiles` | function | changes.ts:394 | What it does |
| `keep` (exported) | `beforeWrite` | function | changes.ts:354 | The hook it serves |
| `begin`/`end` (exported) | `turnBegan`/`turnEnded` | function | changes.ts:338, 502 | Events, not commands |
| `noting` (exported) | `onSlipNotes` | function | changes.ts:262 | A registration |
| `others` | `slipNotesFromOtherJobs` | field | changes.ts:165 | What it gives |
| `grew` | `shadowMayHaveGrown` | field | changes.ts:160 | A boolean says what is on |
| `told` | `lastShellWarning` | field | changes.ts:162 | What it holds |
| `measure`/`describe` | `summarize`/`refreshSummary` | function | changes.ts:605, 639 | What they do |
| `fresh` | `currentCheckResults` | function | changes.ts:711 | What it returns |
| `opened` | `openChange` | function | changes.ts:716 | Verb |
| `win` | `window` | field | changes.ts:152 | No abbreviation |
| `Slips` (exported) | `ChangeSlipSink` / `ToolSlipSink` | type | changes.ts:28, approvals.ts:28 | One name each |
| `Waiting` | `PendingCall` | type | approvals.ts:42 | Unique name |
| `w` | `pending` | variable | approvals.ts:191; queue.ts:57 … (`queue`) | One letter |
| `put` | `askHuman` | function | approvals.ts:144 | What it does |
| `away` | `lendSlotWhile` | field | approvals.ts:96 | What it does |
| `web` | `chatsThatReadWeb` | field | approvals.ts:94 | What it holds |
| `seen` | `addressesSeen` | field | approvals.ts:98 | What it holds |
| `SHOWN` / `SEEN` | `DETAIL_MAX_CHARS` / `MAX_SEEN_ADDRESSES` | constant | approvals.ts:53, 57 | Unit |
| `wary` | `mustAsk` | variable | approvals.ts:137, 250 | What it decides |
| `Heard` (exported) | `RunInbox` | class | steering.ts:30 | What it is |
| `Waiting` (exported) | `WaitingCalls` | type | steering.ts:18 | Unique name |
| `words` | `owedNotes` | field | steering.ts:118 | What it holds |
| `word` (exported) | `noteOrOwe` | function | steering.ts:186 | What it does |
| `owed` (exported) | `takeOwedNotes` | function | steering.ts:191 | A query with a side effect |
| `f` / `s` | `steer` / `inbox` | variable | steering.ts:60, 84 / 170, 179 | One letter |
| `alone` | `runExclusive` | function | turns.ts:89 | What it does |
| `h` / `mine` | `handle` / `chatHandles` | variable | turns.ts:47, 48 | Says what it is |
| `quiet` | `droppedSilently` | field | turns.ts:29 | What it holds |
| `RANK` | `ENDED_SEVERITY` | constant | turns.ts:7 | What it ranks |
| `Rec` | `CopyRecord` / `FigureVersion` | type | copies.ts:41 / canvas.ts:73 | Unique names |
| `decl` | `gitDecl` | variable | copies.ts:167 | No abbreviation |
| `to` | `gitHost` | variable | copies.ts:232 | Says what it is |
| `at` | `paths` | parameter | copies.ts:321 | It holds three folders, not a time |
| `of` | `recordOf` / `figureKey` | function | copies.ts:351 / canvas.ts:103 | Says what it returns |
| `listed` / `NAMED` | `listFiles` / `FILES_NAMED` | function / constant | copies.ts:81, 79 | Verb, subject |
| `text` | `trimmedText` | function | canvas.ts:127 | Clashes with `text` locals |
| `named` | `fileNameIn` | function | canvas.ts:130 | What it returns |
| `same` | `unchangedVersion` | variable | canvas.ts:322 | What it is |
| `known` / `note` / `mine` | `subagentsOf` / `record` / `subagents` | function / function / variable | fleet.ts:57, 68, 58 | What they are |
| `Entry` | `SubagentRecord` | type | fleet.ts:30 | Unique name |
| `r` / `p` | `row` / `point` | variable | rewind.ts:55, 114 | One letter |
| `EVERY` / `MOST` / `CAP_USD` | `RESULTS_PER_LOOK` / `MAX_LOOKS` / `MAX_TURN_COST_USD` | constant | watchdog.ts:19, 21, 23 | Subject and unit |
| `flying` / `paid` / `spent` | `runningReview` / `billedUsd` / `spentUsd` | field | watchdog.ts:108-110 | Unit, what it holds |
| `cut` | `clip` | function | watchdog.ts:42, answer_check.ts:18 | Two versions; one helper |
| `before` | `lastSentBack` | field | answer_check.ts:38 | What it holds |
| `seen` / `told` / `red` | `lastPassedFingerprint` / `lastSkipReason` / `redRoundPrompt` | variable / function | turn_checks.ts:65, 67, 18 | What they hold |
| `Seen` / `at` | `FileState` / `mtimeMs` | type / field | originals.ts:17, 19 | Unit |
| `bare` (exported field) | `uncopied` | field | originals.ts:35 | What it lists |
| `a` / `t` / `UNIT` | `args` / `normalized` / `SECONDS_PER_UNIT` | variable / constant | chat_search.ts:70, 23, 11 | One letter, unit |
| `Try` / `t` / `m` / `go` | `Attempt` / `attempt` / `measured` / `runToSummary` | type / variable / function | autoresearch.ts:130, 353, 382, 313 | Say what they are |
| `CHEAP` (exported) | `CHEAP_RUN` | constant | seats.ts:126 | It is a model and an effort |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| src/chat/lobby.ts:581 | Feature ids can be all digits, so `Map`, not object | A type `FeatureLines = Map<FeatureId, string>` plus a test with an all-digit id |
| src/chat/lobby.ts:425 | An approved change to the checks file is the one that counts: pin trust | A method `pinChecksFileIfApproved(chat, files)` |
| src/chat/lobby.ts:267-268 | A chat's open change holds its files until decided; the slip says what other trees change | Wiring moved to the composition root; a line in `docs/architecture/lobby-and-gates.md` |
| src/chat/lobby.ts:523-524 | Stop does not reach `/btw`, and it reads a session that may be written | A line in `docs/architecture/lobby-and-gates.md` (known limit) |
| src/chat/lobby.ts:556 | The copy's folder may not exist yet | A name `folderOrRepo = isDir(at) ? at : this.cwd` |
| src/chat/lobby.ts:692 | The router names only known departments; the roster changed since | Keep the message; a test of a removed department |
| src/chat/lobby.ts:697 | The agent is built inside the guarded call so a broken persona is said in the chat | A test for a persona that cannot be read; the name `buildInsideGuard` |
| src/chat/developer.ts:210 | A change in a copy always waits for a human | `const heldForHuman = policy.held \|\| inCopy` passed as `{ heldForHuman }` |
| src/chat/developer.ts:222 | Canvas collects before the change may pass | `settleTurn` steps in order, plus a test (F18) |
| src/chat/developer.ts:225 | `wake` because the change may have freed its files | A step name `freeHeldFiles()` |
| src/chat/developer.ts:322 | A review still reading is dropped with its answer | `Watch.end()` renamed `dropPendingReview()` |
| src/chat/developer.ts:356 | A seat with its own tools gets those and no more | A `SeatPolicy` field `extraTools: boolean` instead of `kit === null` |
| src/chat/changes.ts:60, 92 | A result's output is its last 300 characters | `CHECK_OUTPUT_TAIL_CHARS` |
| src/chat/changes.ts:74, copies.ts:59, canvas.ts:89 | A time is in unix seconds | Field names `openedAtUnixS`, `committedAtUnixS`, `atUnixS`, or a `UnixSeconds` type alias |
| src/chat/changes.ts:214-217 | After a restart no turn writes into a reloaded change, and no round covers its files | Named constants in a factory `reloadedEntry(rec)` |
| src/chat/changes.ts:402, 409 | Unsealed since the last write; a restart must seal it; `turns` is saved now for a restart mid-turn | A restart test (exists: `tests/changes.test.ts`); a `markUnsealed(e)` method |
| src/chat/changes.ts:457-458 | A file kept by a file tool after a window opened was kept as the command left it | The field `fresh` renamed `keptByFileToolWhileOpen` |
| src/chat/changes.ts:517-519, 524 | No await after the last look, so no window outlives the turn | A test of a `before` finishing during `end`; a line in `docs/architecture/lobby-and-gates.md` |
| src/chat/changes.ts:540 | A chat has no flow that could keep none | A named constant `CHAT_KEEPS_GATE = true` |
| src/chat/approvals.ts:177 | A developer has one place, whatever number of its calls wait | A method `firstWaitOf(chat)` and a name `lendSlotWhile` |
| src/chat/approvals.ts:268 | The oldest addresses go first; a real LRU only if needed | A line in `docs/architecture/lobby-and-gates.md` |
| src/chat/canvas.ts:111 | A mark may reach up to 10 picture widths beside it | `MARK_REACH = 10` |
| src/chat/canvas.ts:251 | A chart's hand edits add up; a diagram's source says all | Per-kind table entry `accumulatesHand: boolean` (F39) |
| src/chat/copies.ts:42 | `id` never changes: the agent's session is bound to the path | `readonly id` in `CopyRecord` |
| src/chat/copies.ts:302 | The old branch may still be on the host | The name `freshBranchTag` |
| src/chat/turns.ts:102, 106, 110 | A turn dropped while waiting never begins; it rejects later; Stop during an uninterruptible step | Tests exist for Stop; names `beginOrDrop`, `ignoreLateRejection` |
| src/chat/turn_checks.ts:24 | `\b` and `\d` must be Unicode-aware (R12) | A test with Vietnamese digits/letters on `NOISE` |
| src/chat/originals.ts:129 | `Infinity` means no turn works | `const since = this.turns.size === 0 ? Number.POSITIVE_INFINITY : …` |
| src/chat/originals.ts:182-186 | A clone that shares blocks; a held or vanished file is known by size and time only | `tryCopy(file): Promise<boolean>` that catches only `EBUSY`/`ENOENT`/`EPERM` |
| src/chat/watchdog.ts:136, 141, 189, 193 | Subagents are not watched; a call after a steer means it was acted on; a late review is about a past turn; a failed review never fails the turn | Predicates `isTopLevel(ev)`, `steerActedOn()`; a test of a review throwing |
| src/chat/fleet.ts:72 | A background shell has a task id too and is no subagent | A predicate `isSubagentTask(input)` |
| src/chat/fleet.ts:62 | The whole log is read once per chat and process | F26; a line in `docs/architecture/lobby-and-gates.md` |
| src/chat/steering.ts:116, 213 | Notes owed while nobody listens are lost on restart; carried steers are not yet in a run | A line in `docs/architecture/lobby-and-gates.md`; the name `carriedNotYetRun` |
| src/chat/chat_search.ts:30 | `2026-02-31` rolls over into March: not a date | A helper `isCalendarDate(y, m, d)` and a table test |
| src/chat/autoresearch.ts:255 | The run is taken before anything is awaited, so a second start finds it | A test of two concurrent starts (exists in `tests/autoresearch.test.ts`); the name `claimRun()` |
| src/chat/autoresearch.ts:432 | The web is closed because nobody watches | `UNWATCHED_DENIED = ["WebSearch", "WebFetch"]` |
| src/chat/queue.ts:41 | A queue found in the file at start was not sent: paused `restart` | Already carried by `paused: "restart"`; drop the comment |

## Performance candidates
**From a human's message in `lobby.ts` to the developer model's first token (each step in order).** Costs are [INFERENCE] from the code, not measured.

| # | file:line | step | what it costs | verdict |
|---|---|---|---|---|
| 1 | src/chat/lobby.ts:348 | `analyses.add` | One atomic JSON write, only for a chat's first analysis message | ok |
| 2 | src/chat/lobby.ts:349 | `approvals.denyForText` | A scan of the waiting calls in memory | ok |
| 3 | src/chat/lobby.ts:350 → turns.ts:100 | The chat's `Lock` | Waits only for the chat's own running turn (by design) | ok |
| 4 | src/chat/lobby.ts:437-439 | `policyOf`, `desk.ready()` | In memory | ok |
| 5 | src/chat/lobby.ts:458 | `settings.flowsOn()` | `readFileSync` and parse of `settings.json` | waste (F10) |
| 6 | src/chat/lobby.ts:459 → 587 | `gates` → `chatFeatures` | Flows on only: one SQL mark per feature, all of the project's for a chat without features | waste (F25) |
| 7 | src/chat/lobby.ts:614 | `settings.role(ROUTER)` | Settings read again | waste (F10) |
| 8 | src/chat/lobby.ts:622 | `roster.departments()` | readdir, stat, persona and `agent.json` reads per custom agent | waste (F9) |
| 9 | src/chat/lobby.ts:624 | `roster.persona(ROUTER)` | A second scan, plus the built-in persona read (`agents/agents.ts:97`) | waste (F9) |
| 10 | src/chat/lobby.ts:638 | `router.run` | A whole model request: a provider process starts and a small model answers. The largest step, about 1–4 s [INFERENCE], and serial | skip when it cannot matter (F1) |
| 11 | src/chat/lobby.ts:462 | `settings.role(SE)` | Settings read again | waste (F10) |
| 12 | src/chat/lobby.ts:475 | `classify` | Pure | ok |
| 13 | src/chat/lobby.ts:382 → copies.ts:166-173 | `copies.enter` | Copy chats: lock, TOML parse and a `git config` process every turn; the first turn also creates the worktree (by design) | waste after the first turn (F8) |
| 14 | src/chat/developer.ts:211 | `changes.begin` | In memory | ok |
| 15 | src/chat/developer.ts:213 | `dataKept` → originals.ts:98-99 | Analysis only: walk, stat, copy and hash of the data files | defer (F3) |
| 16 | src/chat/developer.ts:215 | `conductor.running` | In memory, no wait | ok |
| 17 | src/chat/developer.ts:255 → fleet.ts:63 | `fleet.watch` | First turn per chat per process: the whole chat log loaded and parsed | defer (F26) |
| 18 | src/chat/developer.ts:259 → 445 | memory brief | A few FTS queries | ok |
| 19 | src/chat/developer.ts:263 | `sessions.get` + `rewinds.mark` | Whole `sessions.json` read (`brains/sessions.ts:94-96`) and 3-4 freshly prepared statements | small (F49) |
| 20 | src/chat/developer.ts:266-267 | `steering.listen`/`owed` | In memory | ok |
| 21 | src/chat/developer.ts:272 → watchdog.ts:85 | `watchdog.watch` | Settings read | waste (F10) |
| 22 | src/chat/developer.ts:289 | `settings.approval()` | Settings read | waste (F10) |
| 23 | src/chat/developer.ts:484-486 | `checks.fileOf` + `fingerprint` | 4 git processes, the full binary diff, every untracked file read and hashed; the second-largest step | overlap with the router or drop (F2) |
| 24 | src/chat/developer.ts:298 | `NOT_TRUSTED` notify | Once per chat for an untrusted repo | ok |
| 25 | src/chat/developer.ts:346 | `rewinds.copyOf` | One SQL query | ok |
| 26 | src/chat/developer.ts:352-353 | `ownModel` per crew member, `cacheTtl` | 3 more settings reads | waste (F10) |
| 27 | agents/lobby_agents.ts:143 | `promptFor("developer")` | Persona folder: readdir and file reads every turn | cache built-in personas at load (outside this area) |
| 28 | src/chat/developer.ts:314 | `slots.hold` | No wait | ok |
| 29 | src/chat/developer.ts:314 → `dev.run` | Brain → provider process start → first token | By design | — |

| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| src/chat/lobby.ts:461 | Every message | A model call whose answer is ignored (flows off by default) | Skip the router when it cannot change the destination or the model (F1) | The whole router time per message, about 1–4 s [INFERENCE] | A wrong skip rule would misroute; cover it with a table test of `classify`/`asked` |
| src/chat/developer.ts:486 | Every developer turn in a repo with checks | 4 git processes, the full diff and untracked-file hashing before the first token | Start it beside the router call, or use the undo stamp (F2) | Its full duration, hundreds of ms on large repos [INFERENCE] | Started too late, it can miss a write made before it ends; start it before the agent |
| src/chat/developer.ts:213 | Every analysis turn | A copy and hash of every data file before the first token | Await it at the first write or shell hook (F3) | Seconds on big data folders [INFERENCE] | A script must not start before `begin` ends; the hook awaits it |
| src/chat/lobby.ts:458 et al. | Every message, about 8× | A synchronous JSON read and parse of `settings.json` | One snapshot per turn (F10) | 7 file reads per message | A settings change made during a turn takes effect next turn |
| src/chat/lobby.ts:622, 624, 690 | Every message | 2–3 roster folder scans | One `load()` per turn (F9) | 1–2 directory walks per message | None |
| src/chat/copies.ts:167 | Every turn of a copy chat | A TOML parse and a git process | Return early when `ready` (F8) | One process spawn per turn | `rec.host` refreshes only when shown |
| src/chat/fleet.ts:63 | First turn per chat after a restart | Parse of the whole log | Lazy merge in `list` (F26) | Proportional to the log's size | A Stop of a subagent right after a restart reads the log then |
| src/chat/changes.ts:273 | Turn end, every `before_stop`, each data report | Manifest re-read and every kept file re-hashed | Memoize by stat signature, call once (F11) | N×files hashes per turn end | The memo must miss when the size or mtime moves |
| src/chat/changes.ts:298 | Every Changes-pane poke during a running turn | A TOML parse and hashing, synchronous on the shared event loop | Cache the checks by mtime; reuse the `diffs()` memo (F12) | Less stutter on every chat's stream | None |
| src/chat/canvas.ts:283 | Every turn end with pictures | Up to 600 MB read and hashed synchronously | Async, skip unchanged by stat signature (F13) | The event loop stays free | None |
| src/chat/watchdog.ts:136, answer_check.ts:63 | Every trace line of a running turn | Unbounded string buffers | Cap at what a look reads (F6, F7) | Memory stays bounded on long turns | None |
| src/chat/approvals.ts:259 → developer.ts:340 | Every `WebFetch` to a new address | The whole chat log parsed | Memoize `typed` per turn (F27) | One log parse per fetch | None |
| src/chat/changes.ts:504 | Every turn end | Settling the shadows of other folders before the turn reports its end | Settle only this chat's shadow (F51) | Faster "turn ended", so the next queued card starts sooner | None |

## Keep
- `SEATS`/`policyOf`/`modelFor`/`modeFor` (`seats.ts:86-142`): one policy table per seat; turns ask the table and do not branch on the seat.
- `classify` and `asked` (`lobby.ts:157-175`) are pure and exhaustive (the `never` check at 509-511): keep them pure when adding the router-skip rule.
- `Turns` (`turns.ts`): one turn per chat; a Stop says `stopped` once (`begun`/`quiet`); the worst ending is reported when the chat's last turn ends.
- The narrow ports declared by the consumer: `approvals.Slips`, `changes.Slips`/`Places`/`DataFiles`/`ChangeMemory`, `steering.Reports`, `watchdog.WatchHost`, `turn_checks.Host`, and the `Pick<…>` dependencies in `DeveloperDeps`.
- Abort discipline: every `catch` rethrows `isAbort(e)` first; `Turns.fail` marks a turn failed without throwing.
- `Approvals`' read-the-web rules (`watch`, `ask`): once a chat has read the web, it asks for everything that executes or keeps, and opens a page only at an address the human typed or a result returned.
- `Changes`' restart path (sealed/unsealed, `resume`) and Reject restoring files through `Undo`; `changeSlip` as a pure function.
- Content-addressed figure storage in `Canvas` (hash-named bytes; a version survives a rewrite or a discarded copy).
- Atomic `writeJson` in `Copies`, `Canvas`, `Originals`, `Analyses`: make `Approvals` and `FollowUpQueue` use it too.
- `turnChecks` stops after the same failure twice (`NOISE`-normalised) and never edits the checks file in the same change.
- `Rewinds`' three small tables and `Context.fork`'s refusals with human-readable reasons.
