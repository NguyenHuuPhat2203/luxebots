# Audit: orchestrator (`src/orchestrator/*`, `src/cli.ts`)

## Summary
The gated flow is sound at its core: a pure, table-driven `step` over an append-only SQLite log, collaborators that return events (`AgentRunner`, `Shipping`, `RepoBot`), and a `Conductor` mediator. What hurts is the surface: terse names everywhere (`f`, `e`, `p`, `h`, `a`, `o`, `own`, `same`, `signs`), tuples for results, bare boolean parameters, and dependency bags copied field by field (about 60 lines of `this.x = deps.x`).
Event store: each event is one INSERT, two `mark` queries and one deep copy of the feature, and nothing is replayed in steady state (one replay per feature per process start). Reads cost more: every `feature()` compiles and runs a `COUNT/MAX` query, `features()` is a full `GROUP BY` scan plus N of those, and `named()` and `restart()` do the full scan just to test that an id exists.
The worst hot path is `Conductor.refuse`, which runs before every file write of every agent. Each call does synchronous `readFileSync`+`JSON.parse` of every open chat's undo manifest plus a `realpathSync` per held file.
Two harness JSON files (`links.json`, `bot.json`) are written without the atomic write. A torn `links.json` makes `new Links` throw a bare `SyntaxError`, and the project no longer opens.
`compose` (cli.ts) is a real composition root, but it branches on `users ?` in five places. The `Orchestrator` constructor is a second, hidden composition root: it `new`s six collaborators.

## Scores
- naming: 2.0. About 600 one- or two-letter identifiers (272 matches in `state.ts` alone), snake_case parameters (`feature_id`, `task_id`: 82 declarations), one word for three things (`own`), two concepts named `Event`, Python names (`deepcopy`, `pyDumps`).
- function shape: 2.8. Long functions with many exits (`attempts` ~70 lines, `chat` ~75, `onChangeDone`, `onReviewDone`, `advance`), tuples as results, boolean and positional parameters (`RunAgent(..., undo)`, `decide(id, approved)`, `rival(port, named, repo)`).
- types: 3.2. Strict and almost free of `any`, but `look(): Promise<unknown>` is a tri-state, an APPROVED payload is typed `Payloads["rejected"]`, `HANDLERS` is a `Map<string, Handler>` keyed by a template string, there are 31 `?: T | null` fields, and `identity`, `personalBase` and `parse` declare no return type.
- clean code: 3.0. Duplicated pieces (re-start notes, "put back" wording, workplace resolution, holder resolution, the `FLOWS_OFF` guard ×4), CQS broken in `Conductor.refuse`, swallowed errors (`shutdown`, `RepoBot` constructor), UI wording returned from `decide`, a dead fallback in `run`.
- architecture: 3.6. Layers hold. But the pure `state.ts` imports `integrations/git_host.ts` (the HTTP client module) for two label functions, the Orchestrator builds its own collaborators, and `repos: Partial<Record<Role,string>>` is generality nobody uses (every caller maps all roles to one repo).
- OOP and SOLID: 2.9. `Feature` has 37 public mutable fields plus a 37-field `FeatureInit` copy. `Orchestrator` has 20 options and six reasons to change. `track` switches on the action kind, and `advance` holds four cross-state special cases ahead of the table.
- patterns: 3.8. State+Command, Mediator, Strategy-as-table, Port/Adapter and event sourcing are used correctly. Missed: a two-level `Record<State, Record<EventKind, Handler>>`, a company/personal policy in `compose`, and one "restarted run" builder.
- performance: 3.2. Agent runs dominate wall time, but the per-write hook does synchronous disk I/O, every read path re-prepares SQL, and `featureIds()` scans the whole log. Polls spawn git once per waiting feature, and the memory feed upserts and re-indexes the feature entity on every event.

## Systematic problems
1. **Terse identifiers** (estimate ~600 across the area: 53 functions take `f: Feature`, 14 `const p = payloadOf`, plus `e`, `a`, `o`, `h`, `d`, `t`, `c`, `x`, `n`). Examples: `src/orchestrator/state.ts:689` (`const p`), `src/orchestrator/runner.ts:436` (`const o = this.settings.role(role)`), `src/orchestrator/conductor.ts:240` (`const p = graph.pair(a, b)`). Rule: a parameter or local is named after its type or role (`feature`, `event`, `payload`, `holder`, `roleSettings`, `pair`). Single letters only for an index or a one-expression lambda.
2. **Tuples and bare booleans as interfaces** (about 12 tuples, 10 boolean parameters). `src/orchestrator/store.ts:122` (`mark(): [number, number]`), `src/orchestrator/runner.ts:804` (`Promise<[CheckResult[], boolean]>`), `src/orchestrator/state.ts:220` (`RunAgent(role, instruction, task_id = null, undo = false)`). Others: `waitingGates`, `spans`, `_features`, `DecideOptions.at`, `FakeHumans.asked`, `Links.touch(chat, fid, editor)`, `rival(port, named, repo)`, `serve(build, port, open)`, `runSecret(action, name, noCheck, d)`. Rule: a result with more than one part is a named object type, and a boolean or a run of same-typed positional parameters becomes an options object.
3. **Dependency bags copied field by field** (≈60 lines). `src/orchestrator/runner.ts:269-299` (25 fields), `src/orchestrator/ship.ts:114-125`, `src/orchestrator/service.ts:216-245` (the Orchestrator hand-forwards 20 options to the runner). Rule (standards §4): keep the deps object (`private readonly deps: RunnerDeps`) and resolve defaults once in one `withDefaults(deps)`. Do not re-declare every field.
4. **Optional-and-null fields** (31: `state.ts` 15, `service.ts` 11, `runner.ts` 4, `ports.ts` 1). `src/orchestrator/service.ts:80` (`shots?: string | null`), `src/orchestrator/runner.ts:203` (`canvas?: … | null`), `src/orchestrator/state.ts:396-434` (`FeatureInit`). Rule (standards §4): one absent-value spelling per field.
5. **The same feature read many times in one operation.** `runner.ts` calls `this.feature(fid)` at 11 sites per run, and `service.decide` reads it 3 times (`src/orchestrator/service.ts:673,689,693`); every read is a `mark` query. `src/orchestrator/runner.ts:435,509,722`. Rule: read the `Readonly<Feature>` once per operation and pass it down.
6. **Repeated rules in two places.** The "restarted run" note (`state.ts:849` vs `runner.ts:94`), the "put back / left as is" wording (`service.ts:531-532` vs `runner.ts:660-661`), workplace resolution with a `process.cwd()` fallback (`service.ts:433`, `runner.ts:295`, `ship.ts:185`), holder resolution (`runner.ts:420` vs `runner.ts:817`), and the `FLOWS_OFF` guard (`service.ts:441,614,671` plus `named`). Rule (standards §2): one home per rule.

## Findings
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| F1 | src/orchestrator/store.ts:36,78 | clean code / robustness | H | `links.json` is written with a bare `writeFileSync` (not atomic) and read with `JSON.parse(...) as LinksFile`. After a torn write, `new Links` throws a nameless `SyntaxError` and `buildProject` (`ui/project.ts:664`) cannot open the project. | Use `writeJson` and `readJson<LinksFile>(file, {order: [], of: {}})` from `std/compat.ts` (atomic, and the error names the file). |
| F2 | src/orchestrator/bot.ts:124-128 | clean code | M | `bot.json` is written with a bare `writeFileSync(pyDumps(...))`, against standards §4. A torn file is then swallowed by the constructor (`bot.ts:106`) and silently overwritten, losing `seen`. | `writeJson(file, this.state)`. In the constructor, keep the bot off but `notify`/log why the file was refused. |
| F3 | src/orchestrator/conductor.ts:119-127,145-153 | performance | H | `refuse` runs before every file write of every agent. Each call rebuilds `holds()`: `Changes.held()` → `Undo.files()` → `readFileSync`+`JSON.parse` per open chat, then `keyOf` → `realpathSync` per held file. All of it is synchronous I/O inside the tool hook. | Cache the chat holds as keyed sets, refreshed when `Changes` keeps a file or closes a change (it already has to `wake()`). `refuse` then compares against precomputed keys. |
| F4 | src/orchestrator/conductor.ts:145-167 | clean code (CQS) | M | `refuse` is a query by name, but it also takes the hold, stamps `lastWrite` and records the tree. A caller cannot ask "may I write?" without claiming the file. | Split into `refusal(holder, file, cwd): string \| null` and `claim(holder, file, cwd): void`, or name it `claimWrite` and return `{ refused: string } \| { claimed: true }`. |
| F5 | src/orchestrator/store.ts:97-144 | performance | M | Every method calls `db.prepare(...)`, so SQL is compiled on every `feature()` read. That is about 11 reads per agent run and N per `GET /api/features` or `GET /api/slips`. | Prepare the six statements once in the constructor and keep them as fields. |
| F6 | src/orchestrator/store.ts:114-119; service.ts:442,706 | performance | M | `featureIds()` is `GROUP BY 1 ORDER BY MIN(id)` over the whole, never-pruned log. It runs for every `features()`, `named()` (every `/retry`, `/cancel`, `/fix`, `/urgent`), `restart`, `chatFeatures`, `/api/features` and `/api/slips`, just to list or test ids. | Keep the ordered id list in memory: load it once, push on a REQUESTED append, drop on `delete`. `named` becomes a `Set.has`. |
| F7 | src/orchestrator/service.ts:306-315 | performance | M | `feature()` runs `mark` (`COUNT(*)`, `MAX(id)`) on every read to detect writes nobody makes. The Orchestrator is the only writer in the process; only tests append behind its back (`tests/flows_switch.test.ts:155`, `tests/memory_routine.test.ts:76`). | Trust the cache. Invalidate it in `handle` and `restart`, and make those tests write through `handle` or build a fresh Orchestrator. |
| F8 | src/orchestrator/state.ts:34 | architecture | M | The "pure" state machine imports `integrations/git_host.ts` (GitLab/GitHub HTTP clients, `fetch`) for `prLabel`/`prRef`. It also loads `slips.ts`, `oneLine` and `title` (wording) into the machine. | Move `prLabel`/`prRef` (and the `PROVIDERS` label part) to `core/wire.ts` or `core/flow.ts`. Move `oneLine`/`title` to `slips.ts`. |
| F9 | src/orchestrator/state.ts:1387-1414,720 | types / patterns | M | `HANDLERS` is `Map<string, Handler>` keyed by a `${state}\|${kind}` string. A typo or an impossible pair compiles, and a lookup builds a string each time. | `const HANDLERS: { readonly [S in State]?: { readonly [K in EventKind]?: Handler } }` and `HANDLERS[f.state]?.[e.kind]`. |
| F10 | src/orchestrator/state.ts:687-733 | OOP / patterns | M | `advance` puts four special cases ahead of the table (AGENT_FAILED, URGENT, CANCELLED, AGENT_FINISHED cost/halt). It mixes "any state" handlers with bookkeeping and the gate-answer recording. | Add an `ANY_STATE: Partial<Record<EventKind, Handler>>` table checked first, and an `account(feature, event)` step for cost/runs. `advance` becomes: account → any-state → table. |
| F11 | src/orchestrator/state.ts:736-780 | clean code | M | The keys of `open` mix JSON agent keys with EventKind strings. The `else open.delete(e.kind)` branch works only because staging/deploy keys happen to equal their answering event's kind, and `PR_FAILED` needs a special case. | Add one `answeredBy: Record<Action["kind"], (a) => string \| null>` (the key an action waits on), next to `FROZEN_WHILE_OFF`, plus one `keyAnswered(event)`. |
| F12 | src/orchestrator/state.ts:213-225,227-240 | function shape | M | `RunAgent(role, instruction, task_id = null, undo = false)` and `AskHuman(gate, text, task_id, data)` are positional with a flag. Call sites read `new RunAgent(t.role, said, a.task_id, false)`. | Constructors take `{ role, instruction, taskId?, undoFirst? }` and `{ gate, text, taskId?, editable? }`. |
| F13 | src/orchestrator/state.ts:442-551 | OOP | M | `Feature` exposes 37 mutable public fields. `FeatureInit` repeats all 37 (used only by tests), and a 30-line constructor copies them. | Use field initializers for the defaults, `constructor(id, init: Partial<FeatureFields> = {}) { Object.assign(this, init) }`, and give readers `Readonly<Feature>` (already the case). |
| F14 | src/orchestrator/state.ts:471,509 | naming / types | M | `halted` holds both the halt reason and a decline reason. `stopped: null` means both "not halted" and "log cannot be replayed" (comment at 502). | Rename to `stop_reason` (wire field). Make `stopped` a union: `{ kind: "running" } \| { kind: "halted", state, late } \| { kind: "unreplayable" }`. |
| F15 | src/orchestrator/state.ts:845-857; runner.ts:94-96 | clean code | M | Two copies of "restart a run with a note and `undo:false`" (`RETRIED` in `onRetry`, `CUT_OFF` in `cutOff`). The invariant "the undo already ran" sits in two comments. | Add one `restartedRun(action: RunAgent, note: string): RunAgent` in `state.ts`, used by both. |
| F16 | src/orchestrator/service.ts:186-260 | architecture (DIP) | M | The Orchestrator constructor `new`s `Conductor`, `AgentRunner`, `Shipping`, `RepoBot`, `MemoryFeed` and `Finish`, wiring closures back into itself. It is a second composition root that tests cannot substitute, and it takes 6 positional parameters plus 20 options. | Build the collaborators in `buildProject` (`ui/project.ts`) and pass them in one `OrchestratorParts`. The Orchestrator keeps `handle`/`execute`. |
| F17 | src/orchestrator/service.ts:152,432-437; runner.ts:292-298; ship.ts:185 | architecture / YAGNI | M | `repos: Partial<Record<Role, string>>`: every production caller maps all roles to one repo (`ui/project.ts:704`). `mainRepo()` guesses, and three places fall back to `process.cwd()`, which would let agents write into the server's folder. | Replace with `repo: string \| null`. Have one `workplace(feature): Place` in the Orchestrator, and give the runner that function only. |
| F18 | src/orchestrator/runner.ts:348-417 | function shape | M | `attempts` is ~70 lines: place, admission, brief, the retry loop with `attempt -= 1` (`:392`) to undo the loop increment, the cost check and the instruction rewrite. | Split out `admitted(...)`, `retryDelay(error, attempt, spent): number \| null` and `retriedBrief(brief, reason)`. Make the over-budget case a `while` inside `inTurn`, not a counter fix. |
| F19 | src/orchestrator/runner.ts:804-825 | function shape | M | `gateChecks` returns `[CheckResult[], boolean]` and recomputes the holder by hand (`:817`), duplicating `holderOf` (`:420`). | Return `{ results, autoApprove }` and pass `this.holderOf(feature_id, action)`. |
| F20 | src/orchestrator/runner.ts:739-790 | types | M | `finished` tells outputs apart with `instanceof Plan`, `"verified" in output` and `"status" in output`, and builds `out: TaskChange \| Review \| Spec \| Json`. | Add type guards in `agents.ts` (`isReport`, `isChangeset`) and a `Record<Role, (output) => Json>` of output shapers. |
| F21 | src/orchestrator/runner.ts:653-675; service.ts:515-537 | clean code | M | Two implementations of "undo the files, word what was put back / left". | Have one `undoneText({put, left}): string` in `slips.ts`, used by both. |
| F22 | src/orchestrator/service.ts:666-697 | clean code (standards §4) | M | `decide` returns UI wording (`"plan approved"`, `"change (task x) rejected: …"`). The business layer should return data. | Return `{ gate, taskId, approved } \| null`, and let `ui/commands` and `ui/slips.ts` word it. |
| F23 | src/orchestrator/service.ts:685 | types | L | An APPROVED event's payload is declared `Payloads["rejected"]`, with `redo` allowed. | Build `Payloads["approved"]` and `Payloads["rejected"]` in their own branches. |
| F24 | src/orchestrator/service.ts:394-418 | performance | L | Each event: `mark` (inside `feature`), a `deepcopy` of the whole feature (runs, decisions, reports, plans; grows with the feature), an INSERT, and `mark` again. | With F7 both `mark`s go. Keep the copy (readers hold the object across awaits), but name it `cloneFeature`. |
| F25 | src/orchestrator/feed.ts:42-43 | performance | M | `MemoryFeed.feed` runs on every event and always calls `harness.feature()`: an upsert transaction plus `indexEntity` re-index, even when neither title nor request changed (most events). | Pass `titleBefore` with `before`/`planned`, and call `h.feature` only when `title(f)` or the request changed. |
| F26 | src/orchestrator/ship.ts:423-427 | performance | L | `poll` calls `host(remote)` per waiting feature, which spawns `git remote get-url` and resolves the host each time. It also iterates `features()` over every feature ever (replay check per id). | Resolve once per distinct remote per poll (`Map<string, Resolved \| null>`) and iterate only open features. |
| F27 | src/orchestrator/ship.ts:142-144 | performance | L | `declared()` re-reads and re-parses `checks.toml` in `snapshot`, `worktree`, `push`, `remoteUrl` and `resolved` (each bot poll). | Read once per operation: pass the `GitDecl` down from `ship`/`poll`. |
| F28 | src/orchestrator/conductor.ts:197-207 | performance | L | `admit` spawns `git rev-parse` (through `cochange`) on every wake of every waiting task, and a wake happens at every run end, check start and settle. | Hoist `cochange(cwd)` out of the loop and refresh it only when `blocked` is about to return a coupling reason. |
| F29 | src/orchestrator/conductor.ts:220-247 | performance / nesting | L | `blocked` nests 6 loops deep, and `[...mine.keys()]` allocates an array per held file of every other job. | Hoist `const mineKeys = [...mine.keys()]`. Extract `coupling(ours, theirs, graph): Pair \| null`. |
| F30 | src/orchestrator/conductor.ts:63-68 | correctness | L | `keyOf` lower-cases every path, so on a case-sensitive file system `A.ts` and `a.ts` hold each other. | Lower-case only when `process.platform === "win32" \|\| "darwin"`, as a named `CASE_INSENSITIVE_FS` constant. |
| F31 | src/orchestrator/conductor.ts:356 | types | L | `(e as Error).name === "TimeoutError"` is an unchecked cast. | `e instanceof DOMException && e.name === "TimeoutError"`, or an `isTimeout` helper in `std/aio.ts` next to `isAbort`. |
| F32 | src/orchestrator/conductor.ts:19; state.ts:112 | naming | M | Two concepts are named `Event`: `std/aio` `Event` (a wake-up flag) and the feature's log `Event`. | Rename the log type `FeatureEvent` (exported) or aio's `Event` to `Flag` (exported). |
| F33 | src/orchestrator/state.ts:802; runner.ts:171; service.ts:804; bot.ts:223 | naming | M | `own` means four things: a gate passed without a human, a worktree of its own, a run's stop handle, and the feature whose PR a comment is on. | Use `passWithoutHuman`, `Place.ownWorktree`, `runStop`, `commentedFeature`. |
| F34 | src/orchestrator/service.ts:705 | naming | M | `restart` implements `/delete` (its own messages say "cannot delete", and `service.ts:466` says "/delete starts it anew"). | Rename to `startAnew` (exported; callers in `ui/commands`). |
| F35 | src/cli.ts:119-198 | architecture (composition root) | M | The company/personal choice is re-decided by `users ?` in 5 places (`:131,147,164,165,190`). The `shell`/`server` split (`:187-188`) is a dead intermediate. | Build one `Mode` value in `serverParts`/`personalParts` (`{ defaultKit, parallel, usage, user? }`) and pass it in `Parts`. Spread one object into `createApp`. |
| F36 | src/cli.ts:132-176 | clean code (temporal coupling) | M | `let projects` and the `editor` closures are read before assignment. A bridge constructor that calls `hub.projects()` synchronously (`botFactory?.(hub)` at `:161`) would throw, and the hazard is held only by the JSDoc. | Build `projects` before the bridges: make the bridges after `new Projects`, and give `shared.apps` a setter or pass `apps` lazily. Then only the editor cycle remains as a closure. |
| F37 | src/cli.ts:532-541,566-640 | types / function shape | M | `look` returns `Promise<unknown>` (null, ApiError, or anything), and `chat` is ~75 lines of branches on it. | Return `{ kind: "luxebots" } \| { kind: "other", error: ApiError } \| { kind: "unreachable", error: unknown }`, and split `chat` into `findOrBuildApp` + `runChat`. |
| F38 | src/cli.ts:762-779 | clean code | L | `secrets` is nullable only because `user` skips migration. `cmd === "secret" && secrets` and `secrets ?? Secrets.in(home())` exist only to narrow a type, and the fallback is dead. | Return early for `user` before `moved()`, then make `const secrets = await moved()` non-null. |
| F39 | src/cli.ts:809 | clean code | L | `shutdown` swallows every error of `stop()`, not just the timeout. | Catch only the timeout error and let the others reach `main`'s caller. |
| F40 | src/cli.ts:213,223,235,645 | types | L | `identity`, `personalBase`, `editorToolsFromEnv` and `parse` declare no return type. | Declare `Identity`, `PersonalBase` and `ParsedArgs` interfaces. |
| F41 | src/orchestrator/service.ts:441,614,671 | clean code | L | The `flowsOn` guard with `FLOWS_OFF` is copied in `named`, `startFeature` and `decide`. | One `private requireFlowsOn(): void`. |
| F42 | src/orchestrator/service.ts:634,683 | clean code | L | `links.touch` runs before `handle`. When the snapshot or the step throws (for example, an edited spec refused), the link to a feature that never started stays on disk. | Touch after `handle` succeeds. |
| F43 | src/orchestrator/store.ts:43-50 | performance | L | `Links` never forgets a feature. Each `touch` is an `indexOf`+`splice` and a full rewrite of the file. | Drop the entry in `delete`/`startAnew`. Use a `Map` (insertion-ordered: delete+set moves it last) instead of `order`. |
| F44 | src/orchestrator/bot.ts:302 | performance / ISP | L | `fix` replays every feature (`deps.features().find`) to read one. | Add `feature: (id) => Readonly<Feature>` to `BotDeps`. |
| F45 | src/orchestrator/bot.ts:192-194 | performance | L | `seen.includes` runs per fresh comment over up to 500 ids. | `const seen = new Set(this.state.seen)` once per round. |
| F46 | src/orchestrator/service.ts:177 | types | L | `jobs` declares an inline `{ abort(): void; promise: Promise<void> }` instead of aio's `Handle`. | `Map<string, Set<Handle>>`. |
| F47 | src/orchestrator/service.ts:164,184,279-281 | naming | L | Underscore fields `_remote` and `_features`, plus a getter that only re-exposes `_remote`. | `readonly companyServer: boolean` (public) and `private readonly cache`. |
| F48 | src/orchestrator/service.ts:678-684 | clean code | L | An empty `if (this._remote) { /* comment */ } else if …` branch. | `if (!this.companyServer) this.relink(feature_id, chat, editor)`. |
| F49 | src/orchestrator/state.ts:928; record.ts:59 | naming | L | Locals shadow imported or exported functions: `title` in `readSpec`, `verdict` in `record`. | Rename the locals `specTitle` and `answer`. |
| F50 | src/orchestrator/state.ts:320-337 | naming | L | `retry_backoff_s` is documented as "provider errors before HALTED", but `Shipping.push` uses it too. Its length is the retry count. | Rename to `retry_delays_s` and document it once in `orchestrator.md`. |
| F51 | src/orchestrator/runner.ts:515-552 | function shape | L | `build(role, feature_id, task_id, extra)`: `extra` is a `Pick & { before_write?; own }` with a flag. | `buildAgent({ role, featureId, taskId, place, functions, beforeWrite })`. |
| F52 | src/orchestrator/runner.ts:608-618 | types | L | `inApp`'s first parameter is an inline 6-field object type. | Name it `QaRun` (interface). |
| F53 | src/orchestrator/runner.ts:80,694; record.ts:13; finish.ts:45 | clean code | L | String templates with `.replace("{files}")` / `.replace("{id}")`. | Functions `repoMapNote(files)` and `recordPath(id)`. |
| F54 | src/orchestrator/runner.ts:458-470 | performance | L | `Slots.run`'s `first` callback is `() => this.feature(feature_id).urgent`, a `mark` query each time a place frees, for every waiter. | With F7 it becomes a map lookup. Or read `urgent` once per `inTurn` loop. |
| F55 | src/orchestrator/service.ts:64-72 | naming | L | `deepcopy` "Python's copy.deepcopy" is generic, but it is only used on a `Feature`. | `cloneFeature(feature: Readonly<Feature>): Feature`. |
| F56 | src/orchestrator/state.ts:869-875 | naming | L | `same(a, b)` duplicates `oneLine`'s whitespace collapse. | `sameFindingTitles(left, right)` using `oneLine(title, Infinity).toLowerCase()`. |
| F57 | src/cli.ts:433-437 | robustness | L | `server.once("error", listening.reject)` stays as the only error listener after listening succeeded. A second runtime `error` is unhandled. | `server.off("error", listening.reject)` after `await listening.promise`, then attach a logging listener. |
| F58 | src/cli.ts:162-165 | clean code | L | The comment "a company server … no limit of its own" sits above `models`, not above `most`. | A named constant `COMPANY_PARALLEL = Number.POSITIVE_INFINITY` (see F35). |

## Renames
| old | new | kind | where | why |
|---|---|---|---|---|
| `f` / `e` / `p` / `out` | `feature` / `event` / `payload` / `actions` | parameter, variable | state.ts (53 functions), slips.ts, ship.ts, record.ts | one-letter names (Systematic 1) |
| `feature_id`, `task_id` (parameters and locals) | `featureId`, `taskId` | parameter | all orchestrator files (82 declarations) | snake_case is for disk/wire fields only (standards §5) |
| `Event` (state.ts) | `FeatureEvent` | type, **exported** | state.ts:112; ui, chat, reports | clashes with `std/aio` `Event` |
| `Feature.halted` | `stop_reason` | field, **exported (wire)** | state.ts:471; core/wire.ts:33 | holds the decline reason too |
| `Feature.stopped` | `halt` (union, F14) | field | state.ts:509 | null has two meanings |
| `Feature.pushed` | `pushed_changes` | field | state.ts:497 | a count, not a flag |
| `Feature.open` | `unanswered` | field | state.ts:507 | what it holds is work not yet answered |
| `Feature.asked` | `human_fix_request` | field | state.ts:501 | what a human asked to fix |
| `Feature.planned` | `approved_plan` | field | state.ts:473 | reads as a boolean |
| `own()` | `passWithoutHuman` | function | state.ts:802 | `own` means four things |
| `signs()` | `humanSignsAt` | function | state.ts:791 | says what it asks |
| `same()` | `sameFindingTitles` | function | state.ts:869 | says what is compared |
| `edited()` | `humanEdit` | function | state.ts:864 | returns the edit or null |
| `track()` | `trackUnanswered` | function | state.ts:740 | names the bookkeeping |
| `agentKey` | `unansweredRunKey` | function | state.ts:736 | key of `open` |
| `advance` | `applyEvent` | function | state.ts:687 | what it does |
| `oneLine`, `title` | move to slips.ts as `oneLine`, `featureTitle` | function, **exported** | state.ts:658,664 | wording, not state |
| `blocks` | `isBlocking` | function, **exported** | slips.ts:51 | a predicate |
| `dump` | `promptJson` | function, **exported** | slips.ts:14 | what it is for |
| `qa()` | `lastQaReport` | function | slips.ts:70 | what it returns |
| `leftBy` | `earlierReviewNotes` | function, **exported** | slips.ts:201 | what it builds |
| `restart` | `startAnew` | method, **exported** | service.ts:705 | it is `/delete` |
| `named` | `commandedFeature` | method | service.ts:440 | the feature a command names |
| `where` | `workplace` | method | service.ts:432 | `placeOf` exists in ui/project.ts |
| `fixUnasked` | `autoFixRound` | method | service.ts:552 | what it starts |
| `_features` | `cache` | field | service.ts:184 | no underscore convention |
| `_remote` + getter `remote` | `companyServer` | field, **exported** | service.ts:164,284 | what the flag means |
| `frozen` | `heldWhileOff` | field | service.ts:172 | what it holds |
| `halts` / `over()` | `runStops` / `forgetRunStop` | field / method | service.ts:179,777 | what they are |
| `spawn` | `startJob` | method | service.ts:750 | avoids aio `spawn` |
| `deepcopy` | `cloneFeature` | function | service.ts:64 | one use |
| `CUT_OFF`, `MAP`, `APP` | `CUT_OFF_NOTE`, `REPO_MAP_NOTE`, `QA_APP_NOTE` | constant | runner.ts:76-84 | say what they are |
| `once` / `inTurn` / `stage` / `heard` / `build` / `task` / `lane` / `recalled` / `finished` | `runOnce` / `inSlotWithQuota` / `declaredApp` / `humanWords` / `buildAgent` / `agentTask` / `conversationLane` / `memoryBrief` / `finishedEvent` | method | runner.ts | verbs or nouns that say it |
| `Ran` | `RunOutcome` | type | runner.ts:139 | a noun |
| `marks` | `heldAndHints` | function | runner.ts:113 | what it returns |
| `outside` | `outsideWorktreeRefusal` | function | runner.ts:175 | returns a refusal |
| `spent` | `failedAttemptsCost` | variable | runner.ts:380 | unit and scope |
| `o` | `roleSettings` | variable | runner.ts:436 | one letter |
| `refuse` | `claimWrite` (F4) | method, **exported** | conductor.ts:145; brains/claude_hooks, chat | it claims |
| `h` | `holder` | parameter | conductor.ts (all methods) | one letter |
| `moved` | `nextMove` | field | conductor.ts:94 | replaced each move |
| `keyOf` / `clash` / `dirty` / `within` | `holdKey` / `overlaps` / `hasHalfDoneWork` / `writesIn` | function | conductor.ts | say what they test |
| `Holds` | `HeldFiles` | type | conductor.ts:55 | a noun |
| `Links` | `FeatureChats` | class, **exported** | store.ts:27; ui/project.ts, reports | what it maps |
| `Links.of` / `order` / `web()` | `byFeature` / `latestFirst` / `decidedOnWeb` | field / method | store.ts:29-60 | say what they are |
| `mark()` | `version()` returning `{ count, lastId }` | method | store.ts:122 | tuple |
| `marked` / `redescribed` | `luxebotsSection` / `withLuxebotsSection` | function, **exported** | ship.ts:64,67 | what they make |
| `stands` / `trouble` / `tell` | `healthEvent` / `requestProblems` / `tellOnce` | method | ship.ts | what they do |
| `at`, `to` (locals) | `worktreeAt`, `target` | variable | ship.ts:238,244 | prepositions |
| `c` / `read` / `say` / `fix` | `comment` / `triage` / `reply` / `startFixRound` | parameter / method | bot.ts | say what they do |
| `look` / `rival` / `moved` | `probeServer` / `rivalPort` / `migratedSecrets` | function | cli.ts:532,546,654 | say what they do |
| `a`, `d` | `args`, `deps` | parameter | cli.ts:377,566 | one letter |
| `nothing` / `most` | `defaultKit` / `defaultParallel` | variable | cli.ts:131,165 | say what they are |
| `p` (hub.command) | `project` | parameter | cli.ts:137 | one letter |
| `Parts` | `ProcessParts` | type | cli.ts:92 | a process is made of them |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| src/orchestrator/state.ts:52-56 (`// gate 1..5`) | which states are gates, in order | `GATE_AT` already holds it; delete |
| src/orchestrator/state.ts:89-105 (EventKind payload comments) | each kind's payload (several are stale: REQUESTED carries much more) | `Payloads` holds it; delete |
| src/orchestrator/state.ts:118 | a payload must be a type alias, not an interface, to be a `Json` | `satisfies { [K in EventKind]: Json }` check on a sample, or a type test `type _ = Assert<Payloads[EventKind] extends Json>` |
| src/orchestrator/state.ts:322 | the length of `retry_backoff_s` is the number of retries, in seconds | name `retry_delays_s`; line in `docs/architecture/orchestrator.md` |
| src/orchestrator/state.ts:324-327 | priority ≤1 = P0/P1 blocks, confidence ≥0.8 | named constants `BLOCKS_AT_PRIORITY = 1 // P1`, `BLOCKS_AT_CONFIDENCE` |
| src/orchestrator/state.ts:376-384 | `start`/`at` are epoch seconds | type `EpochSeconds` (branded); field names stay (persisted in logs) |
| src/orchestrator/state.ts:453-457 | a lane is one task's conversation at a time | `orchestrator.md`; the test of `dispatchReady` |
| src/orchestrator/state.ts:508-509 | `stopped === null` also means "unreplayable" | union type (F14) |
| src/orchestrator/state.ts:691 | a run stopped by a cancel is no failure | `if (f.state === State.DECLINED) return []` as an any-state handler named `failedAfterCancel` |
| src/orchestrator/state.ts:739 | a failed run stays in `open` for `/retry` | `answeredBy` table (F11) whose `agent_failed` entry is `null` |
| src/orchestrator/state.ts:850 | re-running a reject's undo would undo the rework | `restartedRun` (F15) forcing `undoFirst: false`, with its test |
| src/orchestrator/state.ts:1146 | a fix task named like an earlier one must not replace its shipped change | `shippedKey(feature, taskId)` function |
| src/orchestrator/state.ts:1370 | a git feature's record was already committed during ShipPR | `FROZEN_WHILE_OFF`-like table or test `test_a_git_feature_writes_its_record_once` |
| src/orchestrator/service.ts:61-63 | `structuredClone` would drop the `Plan` prototype | name `cloneFeature` and a test that a cloned plan's `ready()` works |
| src/orchestrator/service.ts:402 | the cached feature may be held by a reader during an await, so step a copy | `cloneFeature` name and the `Readonly<Feature>` return type (already) |
| src/orchestrator/service.ts:406-408 | step before append: a refused event is never written | test `test_an_event_step_refuses_is_never_written` |
| src/orchestrator/service.ts:347-348 | held actions run even with a job in flight; the log cannot tell them | `orchestrator.md` |
| src/orchestrator/runner.ts:399-402 | which errors are transient (AgentError, BrainError), and bad output is not retried | `isTransient(error): boolean` function |
| src/orchestrator/runner.ts:392 | an over-budget refusal is not an attempt | restructure (F18); no counter fix |
| src/orchestrator/runner.ts:544,546 | in a worktree: the host's CLAUDE.md is not trusted; shells are denied because deny rules can be bypassed | named constant `WORKTREE_LIMITS = { isolated: true, confined: true, denied: ["Bash","PowerShell"] }` plus a line in `docs/architecture/core.md` (security) |
| src/orchestrator/runner.ts:752 | the plan is a class, the other outputs plain objects | output-shaper table (F20) |
| src/orchestrator/conductor.ts:1-16 | the whole holding protocol | `docs/architecture/orchestrator.md` (Conductor section); delete from code |
| src/orchestrator/conductor.ts:93 | `moved` is replaced at each move so waiters look again | name `nextMove` |
| src/orchestrator/conductor.ts:208 | hold before any await, so nothing takes the files in between | one synchronous `tryHold(holder, mine, graph, cwd): string \| null` that checks and holds together |
| src/orchestrator/conductor.ts:63 | keys are lower case (Windows) | `CASE_INSENSITIVE_FS` constant (F30) |
| src/orchestrator/ship.ts:239-241 | `hasChanges` is asked before the record is written | test `test_a_feature_that_changed_nothing_opens_no_request` |
| src/orchestrator/ship.ts:206 | a worktree made anew in a fix round starts from what was pushed | named variable `startFrom = pr ? git.branch : undefined` |
| src/orchestrator/bot.ts:36-44 | `since` is ISO; `seen` exists because a host's `since` filters by edit time | type `IsoTime`; line in `orchestrator.md` |
| src/orchestrator/bot.ts:204 | a comment that threw stays unseen, and the cursor stays before it | test `test_a_comment_whose_handling_throws_is_tried_again` |
| src/orchestrator/bot.ts:301 | the fix round is counted when stepped, and the planner may have moved on | read `fix_round` from `feature(id)` right after `handle` (F44) |
| src/orchestrator/store.ts:29-30 | `order` is latest first; `of` holds `{chat, editor}` (Python-shaped comment) | names `latestFirst`, `byFeature` (typed already) |
| src/orchestrator/store.ts:121 | the mark changes on every append or delete | `version(): { count; lastId }` |
| src/cli.ts:113-117 | two cycles stay as closures (hub→projects, projects→editor) | F36; `docs/architecture/core.md` |
| src/cli.ts:162 | a company server has no parallel limit of its own | `COMPANY_PARALLEL` constant |
| src/cli.ts:438-462 (bind) | listen, claim, then start: a loser picks up no work | `docs/architecture/company-server.md`; existing order test |
| src/cli.ts:468,480 | `process.exit` runs the SDK's handler that kills child `claude` processes | `docs/architecture/core.md` (shutdown) |
| src/cli.ts:761 | migration runs before anything reads a credential | `run` takes `Secrets` only from `migratedSecrets()` (F38) |

## Performance candidates
| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| src/orchestrator/conductor.ts:145-153 (+119-127) | before every Write/Edit of every agent (`before_write`) | sync `readFileSync`+`JSON.parse` of each open chat's undo manifest and a `realpathSync` per held file, per write | keep chat holds as precomputed key sets, refreshed by `Changes` on keep/close | removes O(chats × files) sync syscalls from each tool call; frees the event loop during parallel runs | a stale hold if `Changes` misses an update: route all its writes through one `held` notifier |
| src/orchestrator/store.ts:97-144 | every `feature()` read (≈11 per agent run, N per `/api/features`, `/api/slips`) | SQL compile per call | prepare statements once | ~one compile per read gone | none |
| src/orchestrator/store.ts:114 / service.ts:442,706 | every command (`named`), list request, poll, `features()` | full `GROUP BY` scan of the never-pruned log | in-memory ordered id list | O(events) → O(1) per call | tests writing to the store directly |
| src/orchestrator/service.ts:306-315 | every read | `COUNT/MAX` per read to catch writes that do not happen | trust the cache; invalidate in `handle`/`startAnew` | one query per read gone; `/api/features` becomes pure memory | tests appending behind the Orchestrator (flows_switch, memory_routine) must change |
| src/orchestrator/feed.ts:42-43 | every event of every feature | upsert + `indexEntity` re-index of the feature entity | only when title or request changed | one write transaction per event saved | none |
| src/orchestrator/runner.ts:435,509,722 + 458-470 | per agent run; `Slots` `first` callback per waiter on every slot release | repeated `feature()` reads | read once per run; pass the feature | ~10 queries per run, more under contention | the feature may move during a run: re-read only where freshness matters (`finished`) |
| src/orchestrator/ship.ts:423-427 | every poll interval, per waiting feature | `git remote get-url` spawn + resolve per feature; `features()` over all features | resolve per remote once per poll; iterate open features | K−1 process spawns per poll | none |
| src/orchestrator/conductor.ts:197-207 | each wake of each waiting task | `git rev-parse` spawn per wake | read the graph once per admit, refresh lazily | spawns per wake gone | coupling against a HEAD that moved during the wait: refresh before returning a coupling reason |
| src/orchestrator/bot.ts:192,302 | every bot poll | O(n·500) `includes`; full feature list to read one | `Set`; `feature(id)` | small | none |
| src/orchestrator/store.ts:43-50 | every start and decision | `indexOf`+`splice`; full rewrite of an ever-growing file | `Map` order; prune on delete | small | none |

## Keep
- `step(feature, event) -> Action[]` is pure and table-driven, with actions as data, and `FROZEN_WHILE_OFF` as a policy table with an exhaustive `never` switch in `track` and `execute`.
- Replay safety: `Feature.replay` halts only the bad feature; `cleanSpec`/`readSpec` never throw on a stored log, while `specFromDict` refuses at the boundary. Step-before-append keeps refused events out of the log.
- Randomness (`randomBytes` ids, branch suffix), the budget and the flow are snapshotted into the REQUESTED event in the service, so a replay is deterministic.
- Collaborators return events and never append: `AgentRunner.run`, `Shipping.ship`, `RepoBot` through `handle`.
- The feature cache that replays only when the log moved: replays happen once per process start, never per event.
- Per-feature `Lock` for ordered events; cross-feature concurrency; `stopRun` aborting one run as a recorded failure.
- `Conductor` as a Mediator with an injected clock and `quiet` timeout; `taskHolder`/`chatHolder` value constructors.
- `cleanText` in `bot.ts`: the single sanitizer a stranger's text passes before a prompt; `BOT_MARKER` self-detection; `scrub` on every host error.
- `outside()` worktree fence and the shell denial in worktrees (`runner.ts:175,546`).
- `bind`'s order: listen → claim → start, and `shutdown`'s bounded wait.
