# Audit: brains (src/brains, src/agents, src/reports)

## Summary
The provider layer is well shaped (Strategy `Brain`, decorators `Shaped`/`Metered`/`ByModel`, Template Method `CliBrain` with a compile-checked `Notes` table, guard hooks that deny on throw), but it pays for it at run start: every Claude run walks PATH synchronously three times, re-reads the session store, and rewrites an ever-growing cost ledger.
The per-message path (`claude.ts` loop, `claude_trace.ts`, `claude_hooks.ts`) does no I/O per message. Its waste is turning on token streaming for runs that throw the deltas away (the router on every lobby message), two hook callbacks on every tool call that most roles never need, full-file diffs built and then clipped, and deep copies of every tool input.
Naming is the weakest axis: about 120 one- or two-letter names that are not lambdas, and seven names that mean two different things (`Route`, `Plan`, `CREW`, `SKILL_NAME`, `Run`).
Model output is cast without a check in 9 places. The same rule (the file a write call names, the list of tools that write) is written in 4 to 6 places.
`reports/routines.ts` writes `routines.json` without the atomic write, and it does seven jobs in one class.

## Scores
| axis | score | reason |
|---|---|---|
| naming | 2.0 | about 120 terse non-lambda names (`cb`, `d`, `c`, `k()`, `t`, `g`); 7 names used for two concepts; hook factories named `stop`, `keep`, `gate`, `strict` |
| function shape | 2.5 | sibling functions take two numbers in opposite orders (`traceMessage` vs `toResult`); bare booleans (`watch.after(id, true)`, `view(again)`, `new Run(bool, …)`); tuple results; `ClaudeBrain.run` 77 lines, `options` 86 |
| types | 3.0 | strict TS, return types mostly declared; 9 unchecked casts of model output; `Json` bags everywhere in the trace; `flow`, `when`, `effort` typed as plain strings |
| clean code | 2.8 | write-path extraction written 4×, writer list 3×, `CLAUDECODE` stripping 3×, week grouping 2×; non-atomic save; magic limits (`30`, `5.0`, `1.5x`, `+2`, `0.8`, `300..3600`); mutable `AgentError.cost` set after construction |
| architecture | 3.8 | layers respected (checked imports against `tests/layers.test.ts`); reports depend on the concrete `Orchestrator`; `Secrets.in(home())`/`ClaudeCli` built inside classes; `claude_models.ts` missing from CLAUDE.md |
| OOP and SOLID | 3.0 | `Agent` has 25 fields and a ~20-field options bag; `Routines` has 7 reasons to change; `RunTrace` is 5 maps mutated by free functions; the Brain hierarchy itself is clean |
| patterns | 3.8 | Strategy, Template Method and Decorator used correctly; codex's `items` table is good; `Routines.brief` switches on the kind beside its `KINDS` table; `fieldsOf` sniffs shapes in 7 if-blocks |
| performance | 2.8 | 3 synchronous PATH walks, 2 session-file parses and 3 whole-file writes per run; persona and roster files re-read per message; token streaming for runs that drop it; one Ajv instance per run |

## Systematic problems
1. **Terse names.** About 316 lines in the area hold a one- or two-letter identifier. Roughly 120 of them are not one-expression lambdas: `src/brains/claude_trace.ts:105` (`cb`), `src/reports/stats.ts:64` (function `k`), `src/reports/routines.ts:409` (`k`), plus `claude_trace.ts:121 d`, `:188 c`, `:395 i`, `agents.ts:630 d`, `routines.ts:478 g`, `stats.ts:88 t`. Rule: a variable outside a one-expression lambda names its role (`contentBlock`, `delta`, `pendingCall`, `rateLimitInfo`, `kindSpec`, `memory`).
2. **One name, two concepts.** 7 cases: `Route` (`src/brains/brain.ts:92` provider route, `src/agents/lobby_agents.ts:224` router verdict), `Plan` (`src/brains/cli.ts:115` process plan, `core/domain.ts` task DAG), `CREW` (`src/brains/claude_hooks.ts:61` message template, `lobby_agents.ts:38` subagents), `SKILL_NAME` (`claude.ts:398` and `lobby_agents.ts:57`, two different regexes), `Run` (`codex.ts:153`, `antigravity.ts:208`, `orchestrator/state.ts`). Rule: an exported or module-level name is unique across `src/`. Renames below.
3. **Model output cast without a check.** 9 sites: `src/agents/agents.ts:630`, `src/agents/lobby_agents.ts:308`, `src/reports/routines.ts:443`, plus `agents.ts:734,792,877`, `lobby_agents.ts:367,390`, `retro.ts:176`. Rule: each output schema has one typed reader that checks the shape (Ajv is already a dependency through the MCP SDK) and throws `AgentError` with the run's cost.
4. **Positional same-typed parameters and bare booleans.** About 12: `claude_trace.ts:71-77` `(message, trace, context, spent, run)` vs `claude.ts:358-362` `(message, spent, context)`; `claude_hooks.ts:406,433` and `claude_sdk.ts:74` `watch.after(id, true)`; `codex.ts:88` `new Run(bool, trace, scrub)`; `codex.ts:231` `item(completed, item)`; `claude_hooks.ts:214` `refusal(p, write, from)`; `brain.ts:231` `runCost(usage, cost, ms, is_error, window)`; `claude_models.ts:101` `view(again)`. Rule: two or more parameters of one type, or any boolean, go into a named object.
5. **Tool-name knowledge scattered.** About 10 places spell tool lists or names that `core/domain.ts` already owns: `claude_hooks.ts:165` `WRITES` (copy of domain's private `BUILTIN_WRITERS`), `:183` `READS` (vs `agents.ts:68 READ_TOOLS`), `:93` `"Agent" or "Task"`, `:51` and `claude_trace.ts:161` `"StructuredOutput"`, `claude.ts:384-394` `DISK`, `claude_hooks.ts:367-369` `SHELL`/`COMMANDS`. Rule: one tool table in `core/domain.ts`, and matchers derived from it with `[...set].join("|")`, as `SPAWNS` already does (`claude_hooks.ts:368`).
6. **Files re-read per request that change rarely or never.** 6 sites: `src/brains/sessions.ts:127` (whole session file per get), `src/agents/agents.ts:97` (built-in personas per Agent), `src/agents/roster.ts:118` (whole roster per call), `claude.ts:75` (whole ledger per result), `claude_cli.ts:42` (PATH walk 3× per run), `brains/cli.ts:292` (whole stderr file). Rule: load once, then refresh on a stat change or write through.
7. **Same logic in sibling modules.** `codex.ts:41-44,341-346` vs `antigravity.ts:53-66` (owns plus route); `codex.ts:279-285,304` vs `antigravity.ts:263-269` vs `claude_trace.ts:304-312` (tool_result input); `retro.ts:57-63` vs `stats.ts:229-234`; `stats.ts:186-190` vs `:235-239`; `claude.ts:120`, `claude_cli.ts:139`, `claude_models.ts:39` (`CLAUDECODE` stripping); `agents.ts:653`, `claude_hooks.ts:89,176,238` (write path). Rule: the inner-layer module holds the one copy (standards §2, "one home for one rule").

## Findings
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| B1 | src/brains/claude.ts:217 | performance | H | Every Claude run walks PATH synchronously three times on the event loop: `cli.problem()` calls `find()` (claude_cli.ts:108), then `version()` calls `find()` again plus `statSync` (claude_cli.ts:86-88), then `options()` calls `this.cli?.bin()` (claude.ts:149), which calls `find()` a third time. On Windows each walk is up to dirs × PATHEXT `statSync` calls | `problem()` returns `{ bin } or ClaudeProblem`; `run` passes `bin` into `options`; `find()` caches its answer keyed by `PATH` + `LUXEBOTS_CLAUDE` and re-checks with one `statSync` |
| B2 | src/brains/claude.ts:189 | performance | M | `includePartialMessages: trace !== undefined` streams every token of any traced run. The router (chat/lobby.ts:633-635) keeps only `rate_limit` lines, yet on every lobby message each delta is parsed by the SDK, turned into an event (claude_trace.ts:102-130), and pushed through Metered, IdleClock and the lobby's filter before it is dropped | add `BrainRequest.live_text: boolean` (default false); the developer turn and the feature runner set it; `includePartialMessages: request.live_text` |
| B3 | src/brains/sessions.ts:94 | performance | M | `JsonSessionStore.get/set/clear` each re-read and parse the whole file and run the `currentKey` regex on every key (`load`, :127-129). One agent run costs 2 reads, 2 parses and 1 write | load once into a `Map` in the constructor (one app per home), migrate legacy keys once, write through on `set` and `clear` |
| B4 | src/brains/claude.ts:72-76 | performance | M | `Ledger` keeps every session id it ever saw, and `set` rewrites the whole file synchronously after each run: the file grows without bound and each write costs O(all sessions) | keep the total beside the session id in `SessionStore` (dropped with it), or evict entries by age; never rewrite unknown sessions |
| B5 | src/agents/agents.ts:97-99 | performance | M | Built-in personas are read from disk (`readdirSync` + 2 `readFileSync`) on every construction: the router per lobby message (roster.ts:137), the developer per turn (lobby_agents.ts:143), the watchdog per look (:359), every routine and retro run (`personaPrompt`). The files ship with the source and never change at runtime | memoize `promptFor` in a module `Map<string, string>` |
| B6 | src/agents/roster.ts:118-131 | performance | M | Every `load()` rescans `<home>/agents` and reads every persona and `agent.json`. `lobby.ts:622,624` scans twice per message (`departments()`, `persona()`), `runner.ts:524,547` once or twice per flow agent | cache the scan keyed by the folder's and each file's `mtimeMs`; or one `snapshot()` that answers `departments`, `persona` and `consultants` from one scan |
| B7 | src/reports/routines.ts:355-357 | clean code | M | `save()` uses a bare `writeFileSync`, against standards §4 (`writeJson`). A crash mid-write truncates `routines.json`; the constructor's `readJson` (:352) then throws and the project does not load | `writeJson(this.file, this.items)` |
| B8 | src/brains/claude_hooks.ts:476 | performance | M | The PostToolUse entry `[budget.hook, crew.tool]` has no matcher, so every tool call of every run makes two CLI-to-node hook callbacks. `crew.tool` only matters when `after_edits` is non-empty or `before_stop` reads `crew.edited`, which never happens for feature coders, reviewers or the tech lead | register `crew.tool` only when `after_edits.length > 0` or `before_stop !== null`, with a matcher built from `FILE_WRITERS` plus `Agent` and `Task` (with and without `MCP_PREFIX`) |
| B9 | src/agents/agents.ts:653-670 | clean code | M | The file a write call names is read four ways: here (`file_path`, `filePath`, `notebook_path`, `replacements`, `apply_patch`), `claude_hooks.ts:89` (`file_path` or `filePath`), `:176` (`file_path` or `notebook_path`), `:238` (`text("file_path")` or `text("notebook_path")`). The copies already differ | one `writtenPaths(tool, input): string[]` in `core/domain.ts` beside `FILE_WRITERS`, used by all four |
| B10 | src/brains/claude_hooks.ts:165 | clean code | M | `WRITES = "Edit,Write,MultiEdit,NotebookEdit"` (as a pipe-joined string) copies domain's private `BUILTIN_WRITERS`. `keep` (:177) and `fence` (:237) call `WRITES.split("|")` on every hook call. `claude.ts:384-394 DISK` repeats the list a third time | export `BUILTIN_WRITERS`; matcher `[...BUILTIN_WRITERS].join("|")`; `BUILTIN_WRITERS.has(input.tool_name)` in the hooks; `DISK` built from `BUILTIN_WRITERS`, `READ_TOOLS`, `"Bash"`, `"WebFetch"` |
| B11 | src/brains/claude_trace.ts:71-77 | function shape | M | `traceMessage(message, trace, context, spent, run)` and `traceResult(m, trace, context, spent)` take two numbers in one order; `toResult(message, spent, context)` (claude.ts:358-362) takes them in the other. A swap compiles and misprices the run | one `RunTotals { contextTokens: number; spentBeforeUsd: number }` passed to all three; make `run` required (its default `newRunTrace()` silently drops durations and shows hidden StructuredOutput results) |
| B12 | src/brains/codex.ts:275-295 | security | M | Tool output is traced without `scrub`: `commandDone` (:276-278) and `mcpDone` (:298-303) put `aggregated_output` and results into the trace, while `scrub` is applied only to errors (:178, :180). The key is in the child's environment (:85), so whether a read-only command can print it depends on Codex's own shell-environment policy, not on luxebots | run `this.scrub` over every text traced (`say`, `think`, `commandDone`, `mcpDone`); the same in `antigravity.ts:262` with `redact` |
| B13 | src/brains/claude_trace.ts:440-471 | performance | M | A fresh `Write` turns the whole new file into `+` lines and joins a full unified diff, then `clipText` (:270) splits it again to keep 200 lines / 16 KB. A 5 MB write builds and splits about 10 MB of strings to show 16 KB | count `add`/`del` over the hunks, build text only until `DIFF_LINES`/`DIFF_BYTES`, set `total_lines` from the count |
| B14 | src/agents/agents.ts:630 | types | M | `result.structured as SpecOut` (and :734, :792, :877; lobby_agents.ts:308; retro.ts:176; routines.ts:443) is trusted without a check. Codex and agy outputs are only `JSON.parse`d (codex.ts:320, antigravity.ts:301). A malformed answer throws a `TypeError` from `d.findings.map` instead of an `AgentError`, so the run's cost is not recorded (agents.ts:445) | one checked reader per schema (compile the schema already declared in `outputSchema`) that throws `this.failure("output does not match its schema: …")` |
| B15 | src/brains/brain.ts:92 | naming | M | `Route` is exported for a provider route here and for the router's verdict at `lobby_agents.ts:224`; `cli.ts:115 Plan` collides with domain `Plan`; `claude_hooks.ts:61 CREW` with `lobby_agents.ts:38 CREW` | renames: `ProviderRoute`, `RouterVerdict`, `ProcessPlan`, `crewReminder` (see Renames) |
| B16 | src/brains/claude.ts:398 | clean code | L | `SKILL_NAME` here (`[\p{L}\p{N}_.-]+`, what is loaded) and `lobby_agents.ts:57` (kebab-case, what is saved) are two rules under one name, in two layers | `LOADABLE_SKILL_NAME` here; `SAVED_SKILL_NAME` in lobby_agents; one comment-free test pins that every saved name is loadable |
| B17 | src/brains/claude_hooks.ts:406 | function shape | M | `watch.after(id, true)` (also :433, claude_sdk.ts:74; interface `core/domain.ts:404 after(id, over?)`) is a bare boolean saying "nothing runs any more" | `ShellWatch.after(id, { ended: true })`, or two methods `after(id)` and `abandon(id)` |
| B18 | src/agents/agents.ts:341-432 | OOP/SOLID | M | `Agent` holds 25 fields; `AgentOptions` (:131-185) has ~20 optional fields that each kind passes through in part; the constructor is 40 lines | group into `Equipment` (tools, functions, subagents, note, denied, from `equipped`), `Limits` (maxCalls, maxBudgetUsd, idleS, runS), `Continuity` (session, copy, onSession, stateless); `Agent` takes those three |
| B19 | src/agents/agents.ts:460-508 | function shape | M | `runOnce` builds a 30-field request, keeps the session, maps an error result and calls `onSession`: four jobs in 48 lines | `requestFor(task): BrainRequest` (pure) + `runOnce` that runs, persists and maps |
| B20 | src/brains/claude.ts:212-289 | function shape | M | `run` (77 lines) does the preflight, budget, ledger, abort wiring, task control, stream drain, auth detection and result building; `options` (124-210) is 86 lines | extract `drain(stream, state)` with a `RunState { context, tail, result, spent }`; split `options` into `permissionsOf(request)` and `mcpOf(request)` |
| B21 | src/brains/claude.ts:181-194 | clean code | L | `request.output_schema !== null && truthy(request.output_schema)` is evaluated twice; `Math.floor(max_calls / 2)` and `+ 2` are magic | `const structured = …` once; `HARD_STOP_FACTOR = 1.5`, `STRUCTURED_ANSWER_EXTRA_TURNS = 2` |
| B22 | src/brains/claude_trace.ts:297 | performance | L | `fieldsOf(meta)` runs once per `tool_result` block, though `meta` is the message's and is the same for every block; `said` is joined even when `own.text` replaces it | hoist `fieldsOf(meta)` above the loop; compute `said` only when `own.text === undefined` |
| B23 | src/brains/claude_trace.ts:52-59 | performance | L | `capStrings` deep-copies every tool input on every `tool_use` (:165), even when no string reaches `STRING_CAP`; a `Write` of a large file is copied whole first | return the same object when nothing was cut (copy only the path to a cut string) |
| B24 | src/brains/brain.ts:146-147 | performance | L | `clipText` splits the whole text into lines before cutting, so a tail clip of a 10 MB Bash output allocates every line to keep 40 | walk with `indexOf` from the head or `lastIndexOf` from the tail until `lines`/`bytes`; count the total lines with a counting loop |
| B25 | src/brains/claude_sdk.ts:38 | performance | L | Each run with lent tools builds a new `AjvJsonSchemaValidator`, which means a new Ajv instance plus `ajv-formats`, and recompiles each schema on first use (Ajv caches per instance) | one module-level validator, with a `WeakMap<schema, validate>` so tool objects built per turn do not leak |
| B26 | src/brains/cli.ts:292 | performance | L | `readFileSync(saidFile)` reads the CLI's whole stderr synchronously to keep its last 800 characters | read only the last `TAIL * 4` bytes (`fs.read` at `size - n`) |
| B27 | src/brains/cli.ts:215 | performance | L | `mkdtempSync` and `rmSync({ recursive })` run synchronously on every Codex and agy request | `fs/promises` `mkdtemp`/`rm` |
| B28 | src/brains/codex.ts:41-44 | clean code | L | `isOpenAI`/`openaiRoute` (:341-346) and `isGoogle`/`googleRoute`/`modelOf` (antigravity.ts:53-66) have the same shape; `"google/"` is spelled 3 times | `cliRoute({ name, model: "google", sessionPrefix })` in `cli.ts`, which derives `owns` and `modelName` |
| B29 | src/brains/codex.ts:279-285 | clean code | L | The `tool_result` input (`is_error`, `duration_ms`, clip fields, `view`) is assembled by hand 4 times (also :304, antigravity.ts:263-269, claude_trace.ts:304-312) | `toolResultInput({ failed, durationMs, clip, fields })` in `brain.ts` |
| B30 | src/reports/routines.ts:462-497 | patterns | M | `brief` switches on the kind beside the `KINDS` table (:231-304), so a new kind is a table entry plus a switch case, and a missing case falls into `default` silently | make `brief` a field of each `KINDS` entry (`brief: (ctx) => Promise<RunPlan>`) |
| B31 | src/reports/routines.ts:325-623 | OOP/SOLID | M | `Routines` parses schedules, keeps and migrates the file, runs agents, runs checks, gathers git facts, opens features and posts to Slack: seven reasons to change in 300 lines | `Schedule` (a parsed `when`), `RoutineFile` (load, migrate, save), `WorkFacts` (git log, status, moved features); `Routines` keeps the run |
| B32 | src/reports/routines.ts:189-225 | types | L | `when` is kept as a string and re-parsed with `split`/`slice` in `everyMs` and `nextRun` on every `status()` and `tick()` | parse it once at `add` and load into `type Schedule = { every_ms } or { daily: time } or { weekly: day, time }` |
| B33 | src/reports/routines.ts:386 | correctness | L | `fromIso(r.last_run)` runs in the `if` condition, outside the `try`. A stored routine without `last_run` (`newRoutine` defaults it to `""`, :147) throws out of `tick`, so the routines after it never run; `status()` (:375) throws too | default `last_run` to now in `loadRoutine`; move the due check inside the `try` |
| B34 | src/reports/routines.ts:145 | clean code | L | `"haiku"` default model at :145, :583 and retro.ts:166; `"low"` effort at routines.ts:433 and retro.ts:167 | `ROUTINE_MODEL`, `REPORT_EFFORT` constants beside `ROUTINE_RUN` |
| B35 | src/reports/stats.ts:229-234 | clean code | L | Counting a change's failed checks is the same loop as `retro.ts:57-63 failedChecks` | use `failedChecks` (or move it to `chat/changes.ts`) |
| B36 | src/reports/stats.ts:186-190 | performance | L | Grouping by Monday copies the array on each insert (`[...(weeks.get(key) ?? []), f]`, quadratic), is written twice (:235-239), and `deployed.includes(f)` (:201) is O(n·m) | `groupBy(items, mondayOf)` that pushes; a `Set` of deployed ids |
| B37 | src/reports/retro.ts:122-124 | clean code | L | `kept` and `cites` are parallel arrays that must stay index-aligned (written together at :178-186) | one array of `{ proposal, decisionKeys }` |
| B38 | src/reports/retro.ts:210-222 | function shape | L | `decisions(n: string)` and `proposal(n: string)` parse the human's text inside the report class | take `index: number`; `ui/commands/retro.ts` parses and words the error |
| B39 | src/reports/retro.ts:117 | architecture | L | `Retro` (also `Routines` :330, `stats.ts:427 card`) depends on the concrete `Orchestrator` for 2 to 5 methods | `Pick<Orchestrator, "features" or "spans" or "flowsOn" or "feature" or "startFeature">` as a named port type per class |
| B40 | src/reports/routines.ts:350 | architecture | L | `Secrets.in(home())` is built inside the class when not passed (also auth.ts:88 `Secrets.in`, auth.ts:91 `new ClaudeCli`, roster.ts:106 `home()`): composition outside the root | required constructor parameters, built in `cli.ts` `compose` |
| B41 | src/agents/agents.ts:106-115 | clean code | L | `AgentError.cost` is a public mutable field filled after construction (:445, :503): temporal coupling | `new AgentError(who, message, { costUsd })`; `failure(message, costUsd = 0)` |
| B42 | src/agents/agents.ts:527 | types | L | `let finished = false as boolean` casts to defeat narrowing, because the flag is written in a callback | `const state = { finished: false }`, or race `settled` against the tick |
| B43 | src/agents/agents.ts:407-408 | clean code | L | Default limits `30` calls, `5.0` USD, `20 * 60` and `3 * 60 * 60` s (:429-430), TechLead `40`/`2.0` (:869-870), lobby kinds `60`, `20`, `1.0`, `0.1`, `0.05` are inline | a `LIMITS: Record<AgentKindName, Limits>` table in agents.ts |
| B44 | src/agents/lobby_agents.ts:224-232 | types | L | `Route.flow: string`, though the schema allows only none/start/decide; the effort enum literal `["low","medium","high"]` (:264) sits apart from `EFFORTS` | `type RouterFlow = "none" or "start" or "decide"` from a const tuple used by the schema; `ROUTER_EFFORTS = EFFORTS.slice(0, 3)` |
| B45 | src/agents/agents.ts:848-849 | clean code | L | "haiku is the cheapest … then sonnet, then opus" restates `ALIASES` as prose (personas/router/BEHAVIOR.md does too), while the schema enum is built from `ALIASES`; the prose drifts on the next model | build the sentence from `ALIASES` |
| B46 | src/brains/claude.ts:120 | clean code | L | `const { CLAUDECODE: _nested, ...host } = process.env` is written 3 times (also claude_cli.ts:139, claude_models.ts:39) | `hostEnv(): NodeJS.ProcessEnv` in `claude_cli.ts` (layer 4), used by all three |
| B47 | src/brains/claude_trace.ts:21-33 | OOP/SOLID | L | `RunTrace` is five public maps that the free functions `finished`, `agentStats`, `traceTask` and `traceAssistant` mutate directly | class `RunTraceState` with `startCall`, `finishCall`, `countSubagentRequest`, `taskCall` |
| B48 | src/brains/claude_trace.ts:201-259 | patterns | L | `fieldsOf` recognizes 7 result kinds by probing keys in an if-chain | a table of `{ matches(meta), fields(meta) }` recognizers, as `codex.ts:199 items` already does |
| B49 | src/brains/claude_hooks.ts:444 | naming | L | The hook factories `stop`, `keep`, `gate`, `strict`, `chain` and the variable `heard` do not say what they do | `stopHook`, `beforeWriteHook`, `approvalHook`, `denyOnThrow`, `firstAnswer`, `approvalGate` |
| B50 | src/brains/auth.ts:121-126 | clean code | L | The `writing` flag is set around `secrets.set` so that the `follow` listener (:105-108) skips its logout: two methods coupled through a field and the call order | let the Secrets listener receive the change's origin (`set(…, { verified, origin: "auth" })`) and skip by origin |
| B51 | src/brains/claude_models.ts:101 | function shape | L | `view(again = false)` is a flag argument | `view()` and `refresh()` |
| B52 | src/brains/codex.ts:231 | function shape | L | `item(completed: boolean, item)`: the caller maps the event type to a boolean, and the method maps it back to `Phase` | `item(phase: Phase, item)` |
| B53 | src/agents/roster.ts:118 | function shape | L | `scan()` returns the tuple `[CustomAgent[], [string, string][]]`, and `persona()` (:135) returns `[string, string]`; `readAgent` returns `CustomAgent or string or null` with a string meaning error | `{ agents, skipped: { folder, why }[] }`; `{ name, prompt }`; `{ agent } or { broken: why } or null` |
| B55 | CLAUDE.md (brains map) | architecture | L | `src/brains/claude_models.ts` is in `tests/layers.test.ts:89` (layer 6) but missing from the CLAUDE.md map and its layer list (standards §2 requires both) | add its line and its layer |

## Renames
| old | new | kind | where | why |
|---|---|---|---|---|
| `Route` (exported) | `ProviderRoute` | type | src/brains/brain.ts:92; codex.ts, antigravity.ts, cli.ts compose | collides with the router's `Route` |
| `Route` (exported) | `RouterVerdict` | type | src/agents/lobby_agents.ts:224; chat/lobby.ts | it is the router's decision, not a path |
| `newRoute` (exported) | `newRouterVerdict` | function | lobby_agents.ts:234; chat/lobby.ts | follows the type |
| `Plan` (exported) | `ProcessPlan` | type | src/brains/cli.ts:115; codex.ts, antigravity.ts | collides with domain `Plan` (task DAG) |
| `Run` | `CodexFold` | class | src/brains/codex.ts:153 | it implements `Fold`; `Run` is the orchestrator's run record |
| `Run` | `AgyFold` | class | src/brains/antigravity.ts:208 | same |
| `CREW` | `crewReminder` | function | src/brains/claude_hooks.ts:61 | collides with lobby's `CREW` subagents; it builds a message |
| `WRAP_UP` | `wrapUpNotice` | function | claude_hooks.ts:20 | it is a function, not a constant |
| `SKILL_NAME` | `LOADABLE_SKILL_NAME` | constant | src/brains/claude.ts:398 | two rules under one name |
| `SKILL_NAME` | `SAVED_SKILL_NAME` | constant | src/agents/lobby_agents.ts:57 | same |
| `stop` | `stopHook` | function | claude_hooks.ts:444 | says nothing; shadows `std/proc.stop` elsewhere |
| `keep` | `beforeWriteHook` | function | claude_hooks.ts:172 | it refuses writes, it keeps nothing |
| `gate` | `approvalHook` | function | claude_hooks.ts:272 | names what it asks |
| `strict` | `denyOnThrow` | function | claude_hooks.ts:134 | says the guarantee |
| `chain` | `firstAnswer` | function | claude_hooks.ts:120 | says the rule (first non-empty answer wins) |
| `heard` | `approvalGate` | variable | claude_hooks.ts:489 | it is the hook, not a past event |
| `pre` | `preToolUse` | variable | claude_hooks.ts:482 | full event name |
| `fenced` | `fenceHook` | variable | claude_hooks.ts:480 | it is a hook |
| `Around` | `HookContext` | type | claude_hooks.ts:460 | says what it is |
| `WRITES` | `BUILTIN_WRITER_MATCHER` | constant | claude_hooks.ts:165 | it is a matcher derived from `BUILTIN_WRITERS` |
| `READS` | `BUILTIN_READER_MATCHER` | constant | claude_hooks.ts:183 | same |
| `ASK_S` | `HUMAN_HOOK_TIMEOUT_S` | constant | claude_hooks.ts:146 | says whose limit and the unit |
| `NOBODY` | `NO_ANSWER_REFUSAL` | constant | claude_hooks.ts:147 | it is a refusal text |
| `strings` | `allStringsOf` | function | claude_hooks.ts:351 | it collects strings |
| `p` | `toolPath` | parameter | claude_hooks.ts:214 | the path as the tool got it |
| `v6` / `v4` | `ipv6Literal` / `ipv4Parts` | variable | claude_hooks.ts:298, :309 | what they hold |
| `a`, `b` | `firstOctet`, `secondOctet` | variable | claude_hooks.ts:311 | same |
| `allowed` | `preallowedTools` | function | src/brains/claude.ts:297 | it returns the allow list |
| `copies` | `resumesACopy` | function | claude.ts:354 | a predicate reads as one |
| `ttl` | `cacheTtlEnv` | function | claude.ts:378 | it returns env vars |
| `DISK` | `MACHINE_TOOLS` | constant | claude.ts:384 | the tools that touch this machine |
| `LIMITS` | `SPAWN_LIMIT_ENV` | constant | claude.ts:396 | env of spawn limits |
| `cc` | `claudeCode` | variable | claude.ts:131 | no abbreviation |
| `own` | `repoTrusted` | variable | claude.ts:137 | what it means |
| `owned` | `ownerMcpServers` | variable | claude.ts:133 | whose servers |
| `fns` | `lentToolNames` | variable | claude.ts:339 | what it holds |
| `start` / `spent` | `spentBeforeUsd` / `sessionTotalUsd` | variable | claude.ts:222-223 | unit and meaning |
| `calls` | `runTrace` | variable | claude.ts:232 | it is a `RunTrace`, not calls |
| `denied` | `deniedMachineTools` | field | claude.ts:88 | what is denied |
| `Of` | `SdkMessageOf` | type | src/brains/claude_trace.ts:14 | says what it selects |
| `finished` | `takeFinishedCall` | function | claude_trace.ts:184 | it also forgets the call |
| `defined` | `withoutUndefined` | function | claude_trace.ts:62 | says what it does |
| `diff` | `unifiedDiffOf` | function | claude_trace.ts:440 | a noun clash with the trace kind |
| `summarize` | `toolUseSummary` | function | claude_trace.ts:415 | what it summarizes |
| `fieldsOf` | `toolResultFields` | function | claude_trace.ts:201 | same |
| `TAILED` | `TAIL_CLIPPED_TOOLS` | constant | claude_trace.ts:46 | says why it is listed |
| `STRING_CAP` | `INPUT_STRING_CAP_CHARS` | constant | claude_trace.ts:47 | unit |
| `cb`, `d`, `ev` | `contentBlock`, `delta`, `streamEvent` | variable/parameter | claude_trace.ts:105, :121, :102 | rule 1 |
| `c`, `a`, `h`, `i`, `m`, `x`, `o` | `pendingCall`, `subagentStats`, `hunk`, `rateLimitInfo`, `resultMessage`, `value`, `fields` | variable/parameter | claude_trace.ts:188, :196, :463, :395, :378, :52, :62 | rule 1 |
| `since` (brains-wide export) | `runCostSince` | function | src/brains/claude_values.ts:49; claude.ts, claude_trace.ts | `since` reads as a time |
| `usage` (brains-wide export) | `usageOf` | function | claude_values.ts:28 | collides with the variable name everywhere |
| `truthy` (brains-wide export) | `holdsAnything` | function | claude_values.ts:7 | says what it tests |
| `named` (brains-wide export) | `noteIfSet` | function | src/brains/cli.ts:49 | what it returns |
| `scrubbing` (brains-wide export) | `keyScrubber` | function | cli.ts:141 | it makes a scrubber |
| `TAIL` | `STDERR_TAIL_CHARS` | constant | cli.ts:29 | unit and source |
| `o` | `outcome` | parameter | cli.ts:171 | rule 1 |
| `sid`, `req` | `sessionId`, `routedRequest` | variable | src/brains/brain.ts:119, :121 | rule 1 |
| `SNIPPET` (exported) | `TRACE_SNIPPET_CHARS` | constant | brain.ts:130; codex, antigravity, claude_trace | unit |
| `e`, `u` | `event`, `usage` | variable | src/brains/codex.ts:172, :183 | rule 1 |
| `argsOf(arguments_)` | `mcpArgumentsOf(rawArguments)` | function/parameter | codex.ts:47 | trailing underscore name |
| `s`, `r`, `u`, `e` | `step`, `result`, `reportedUsage`, `event` | parameter/variable | src/brains/antigravity.ts:241, :287, :307, :231 | rule 1 |
| `asText` | `jsonText` | function | antigravity.ts:205 | says the format |
| `k` | `credentialVar` | variable | src/brains/auth.ts:90 | rule 1 |
| `seen` | `loginCache` | field | auth.ts:64 | what it is |
| `OWN` | `CLAUDE_PATH_ENV` | constant | src/brains/claude_cli.ts:18 | what it names |
| `read` | `lastVersion` | field | claude_cli.ts:56 | `read` reads as a verb |
| `ask` | `askVersion` | method | claude_cli.ts:96 | what it asks |
| `UNKNOWN` | `FALLBACK_CHOICES` | constant | src/brains/claude_models.ts:22 | what it is used for |
| `FRESH_S` | `MODELS_TTL_S` | constant | claude_models.ts:19 | whose freshness |
| `m` / `k` | `legacyMatch` / `key` | variable | src/brains/sessions.ts:71 | rule 1 |
| `currentKey` (export, tests) | `migratedSessionKey` | function | sessions.ts:70 | says it migrates |
| `span` | `durationWords` | function | src/agents/agents.ts:125 | returns words for a duration |
| `equipped` / `gear` / `stand` / `lent` | `equipmentFor` / `equipment` / `standInsByName` / `lentTools` | function/variable | agents.ts:217, :409, :229, :230 | rule 1 |
| `Done` (exported) | `AgentOutcome` | type | agents.ts:246; orchestrator, chat | `Done` reads as a state |
| `Kind` | `KindDefaults` | type | agents.ts:210 | what it holds |
| `stranger` | `ignoresRepoSettings` | field | agents.ts:361 | a boolean names what is on |
| `sig`, `ms` | `runSignal`, `tickMs` | variable | agents.ts:526, :541 | rule 1 |
| `d`, `x`, `ka`, `kb` | `answer`, `finding`, `aIsNotSoul`, `bIsNotSoul` | variable | agents.ts:630, :734, :792, :793, :88-89 | rule 1 |
| `written` | `writtenPaths` | function | agents.ts:653 | a noun list |
| `Make` / `KIND` | `AgentFactory` / `AGENT_BY_ROLE` | type/constant | agents.ts:888, :907 | says what they are |
| `agent` (exported) | `agentFor` | function | agents.ts:918; orchestrator/runner.ts | a verb or noun phrase that does not shadow variables named `agent` |
| `argStr` | `stringArg` | function | src/agents/lobby_agents.ts:60 | no abbreviation |
| `fid`, `depts` | `featureId`, `departmentList` | variable | lobby_agents.ts:317, :300 | rule 1 |
| `list` | `describeMap` | function | lobby_agents.ts:298 | what it does |
| `sub` | `asSubagent` | function | src/agents/roster.ts:51 | what it does |
| `cfg` | `metaFile` | variable | roster.ts:67 | what it holds |
| `Trail` | `EvidenceLine` | type | src/reports/retro.ts:66 | what it is |
| `kept` / `cites` | `lastProposals` / `citedDecisionKeys` | field | retro.ts:122, :124 | what they hold |
| `k` | `kiloTokens` | function | src/reports/stats.ts:64 | rule 1 |
| `t` / `tot` | `total` / `totals` | function/variable | stats.ts:88, :86 | rule 1 |
| `took` | `durationText` | function | stats.ts:60 | returns text |
| `rate` | `ratioText` | function | stats.ts:56 | returns text |
| `count` | `increment` | function | stats.ts:28 | it mutates |
| `compute` / `render` (exported) | `computeScorecard` / `renderScorecard` | function | stats.ts:297, :364; ui/routes/settings.ts, tests | module-level names that say the thing |
| `card` / `report` (exported) | `scorecardOf` / `scorecardText` | function | stats.ts:427, :431; ui/commands/retro.ts | `report` collides with `Retro.report` |
| `c`, `f`, `fs`, `w`, `d` | `numbers`, `feature`, `weekFeatures`, `week`, `means` | parameter/variable | stats.ts:130, :173, :196, :286, :391 | rule 1 |
| `k`, `g`, `r`, `m`, `w`, `n` | `kindSpec`, `memory`, `routine`, `match`, `waiting`, `interval` | variable | src/reports/routines.ts:409, :478, :398, :178, :633, :190 | rule 1 |
| `show` | `gitOutput` | function | routines.ts:626 | what it returns |
| `Misfit` (exported) | `RoutineMisfit` | class | routines.ts:174; ui/commands/inbox.ts | scope |
| `OPEN` | `MAX_OPEN_CLEANUP_FEATURES` | constant | routines.ts:56 | what it limits |
| `LISTED` | `STATUS_LINES_SHOWN` | constant | routines.ts:81 | same |
| `REMEMBER` | `LAST_REPORT_CHARS` | constant | routines.ts:55 | unit |
| `SHORTEST` | `MIN_EVERY_MINUTES` | constant | routines.ts:54 | unit |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| src/brains/claude.ts:52-56 | Claude Code reports a resumed session's cumulative cost (measured on CLI 2.1.322), so a run's cost is total minus the past | name `sessionTotalUsd`; a test of `runCostSince`; one line in docs/architecture/agents.md |
| src/brains/claude.ts:95-96 | the sandbox needs bubblewrap/seatbelt and is off on native Windows | `sandbox` option typed `"os-sandbox" or "none"`, chosen in `compose` by `process.platform` |
| src/brains/claude.ts:120 | `CLAUDECODE` is removed so a run inside Claude Code is not treated as nested | `hostEnv()` with a named constant `NESTED_SESSION_ENV` |
| src/brains/claude.ts:135-141 | repo settings count only when trusted; auto memory only for the owner's own turns | names `repoTrusted`, `ownersTurn` |
| src/brains/claude.ts:144-145 | `always-ask` maps to `default` permission mode, `exec` to `acceptEdits` | `PERMISSION_MODE: Record<Approval, PermissionMode>` |
| src/brains/claude.ts:176 | `mcpServersDelivery: "initialize"` keeps env and headers off the command line | constant `SECRETS_OFF_ARGV = "initialize"` |
| src/brains/claude.ts:180 | hard stop is 1.5x the budget, plus 2 turns for a structured answer | `HARD_STOP_FACTOR`, `STRUCTURED_ANSWER_EXTRA_TURNS` |
| src/brains/claude.ts:257-258 | an error after `next()` (trace sink, ledger) must not become a `BrainError`, or a paid run is retried | a test that a throwing trace rejects with its own error, not `BrainError` |
| src/brains/claude.ts:330-331 | never fall back to an unsandboxed run | a test on `sandboxOf` output |
| src/brains/claude.ts:377 | the cache TTL env needs Claude Code 2.1.242+ | dead: `MIN_CLAUDE` is 2.1.330; drop it |
| src/brains/claude.ts:382-383 | WebFetch fetches from this machine, WebSearch at the provider | the name `MACHINE_TOOLS` |
| src/brains/claude.ts:395 | subagents may not spawn their own (CLI default nests 3) | `SPAWN_LIMIT_ENV` |
| src/brains/claude.ts:401-402 | bundled skills stay hidden because some edit settings or schedule work | a line in docs/architecture/agents.md |
| src/brains/claude_hooks.ts:130-133 | the SDK lets a call through when its hook throws; a guard must deny | name `denyOnThrow`; a test exists for the fence, extend it to every guard |
| src/brains/claude_hooks.ts:144-146 | the SDK lets a call through when its hook times out; `answered` refuses 60 s earlier | `HUMAN_HOOK_TIMEOUT_S`, `ANSWER_GRACE_S = 60` |
| src/brains/claude_hooks.ts:90 | the `.gitignore` written into a new `.venv/` is setup, not a change | predicate `isEnvironmentSetup(path)` |
| src/brains/claude_hooks.ts:94 | a call without `subagent_type` is recorded as "None" | read it as `string or null` and skip null |
| src/brains/claude_hooks.ts:286-287 | the host check is by name only; DNS to a private address passes | known ceiling; a line in docs/architecture/core.md, section "Security" |
| src/brains/claude_hooks.ts:468-469 | the fence runs before `keep`, so a refused write is never kept for undo | a test asserting a fenced write never reaches `before_write` |
| src/brains/claude_hooks.ts:477 | `before_stop` checks need more than the 60 s default | `STOP_HOOK_TIMEOUT_S = 3600` |
| src/brains/claude_trace.ts:22-31 | the units and meaning of each `RunTrace` map (`t0` is the server clock in ms) | field names `startedAtMs`, `hiddenStructuredOutputCalls`, `thinkingStartedAtMs` |
| src/brains/claude_trace.ts:162 | `StructuredOutput` is the SDK's final-answer call; its result is not shown | constant `STRUCTURED_OUTPUT_TOOL` shared with claude_hooks.ts:51 |
| src/brains/claude_trace.ts:253 | a background Agent launch has no `totalDurationMs` | type the result as an optional field and name `backgroundLaunch` |
| src/brains/claude_prompt.ts:38 | a uuid on the first message makes Claude Code stamp replies with consumed ids | a named helper `stampedUserMessage` |
| src/brains/claude_prompt.ts:112 | the API refuses an empty or whitespace text block | a test on `blocks` |
| src/brains/claude_sdk.ts:46 | `readOnlyHint` lets calls overlap | constant `PARALLEL_SAFE = { readOnlyHint: true }` |
| src/brains/cli.ts:275 | a stdin error is ignored because the exit code says why | named handler `ignoreEarlyExit` |
| src/brains/codex.ts:94-97 | `exec resume` takes no `-s`/`-C`; the user's config is never read | a table of argv by mode (`fresh`, `resume`) |
| src/brains/codex.ts:117 | the prompt goes on stdin because argv is short on Windows | constant `PROMPT_FROM_STDIN = "-"` |
| src/brains/codex.ts:178 | an `error` event ("Reconnecting...") is not a failure | field name `lastTransientError` |
| src/brains/antigravity.ts:157 | `xhigh`/`max` map to agy's highest, `high` | `AGY_EFFORT: Record<Effort, string>` |
| src/brains/auth.ts:33-34 | `loggedIn` is cached because every chat message asks and each ask runs the binary | name stays; a line in docs/architecture/auth-and-settings.md |
| src/agents/agents.ts:117-120 | structured-output agents stream no text without the narrate instruction | name `NARRATE_FOR_WATCHERS` |
| src/agents/agents.ts:541 | the idle check ticks every min(30 s, idleS/2) | `IDLE_TICK_MAX_S = 30` |
| src/agents/agents.ts:672 | Bash is off for coders on purpose | `CODER_TOOLS` with a test that it holds no shell |
| src/agents/lobby_agents.ts:277 | the router's lists are Maps because an all-digit feature id would reorder in an object | already a `ReadonlyMap` type; a test with an all-digit id |
| src/agents/lobby_agents.ts:311 | an unknown department falls back to the first, IT | `fallbackDepartment()` |
| src/reports/stats.ts:73 | cache prices are in units of one uncached input token | names `CACHE_WRITE_5M_X`, `CACHE_WRITE_1H_X`, `CACHE_READ_X` |
| src/reports/stats.ts:104-107 | "expired" = rewrote at least 80% of the held context; an hour-long cache helps for gaps of 300 to 3600 s | `EXPIRED_REWRITE_SHARE = 0.8`, `FIVE_MINUTES_S`, `ONE_HOUR_S` |
| src/reports/routines.ts:220 | the weekday index has Monday as 0 | `mondayFirstWeekday(date)` |
| src/brains/sessions.ts:66-69 | the legacy key format of departments | a one-time migration function `migrateLegacyKeys`, run at load |

## Performance candidates
Per-message path of a running Claude turn, judged line by line (`claude.ts:247-279`, then `claude_trace.ts`, then the hooks):

| file:line | per what | verdict |
|---|---|---|
| src/brains/claude.ts:250 | message | needed: the SDK iterator |
| src/brains/claude.ts:260-261 | message | clean: two field reads |
| src/brains/claude.ts:262 (`Budget.count`) | message | clean: one type test; Set insert on top-level assistant messages only |
| src/brains/claude.ts:263-266 | message | clean: reads `message_start` only |
| src/brains/claude.ts:267 (`traceMessage`) | message | the cost lives here, see rows below; the `"parent_tool_use_id" in message` test is free |
| src/brains/claude.ts:268-272 (`FollowUps.seen`) | assistant message | clean: loops over unread follow-ups only (usually 0) |
| src/brains/claude.ts:273-278 | result | `ledger.set` rewrites the whole file synchronously: B4 |
| src/brains/claude_trace.ts:102-130 | token delta | 2 object allocations per delta (`newTraceEvent` spreads its init) plus a fresh `input` literal; fine for the developer, wasted entirely for runs whose trace drops deltas: B2 |
| src/brains/claude_trace.ts:146-181 | assistant message | `capStrings` deep-copies every tool input: B23; text blocks re-sent whole after their deltas (by design: the final line replaces the live one) |
| src/brains/claude_trace.ts:261-325 | user message | `diff` builds full text for writes: B13; `fieldsOf` per block: B22; `clipText` splits all lines: B24; `viewOf` runs 7 CLI parsers over every Bash output (repo/widgets.ts:298-315), by design ("read from all of it") |
| src/brains/claude_trace.ts:328-372 | task message | clean: map lookups |
| src/brains/claude_hooks.ts:476 | tool call | two IPC callbacks per call for every role: B8 |
| src/brains/claude_hooks.ts:229-254 (`fence`) | Read/Grep/Glob/write call | one `resolveReal` (realpath walk) per call, needed for link safety; `WRITES.split("|")` per call: B10 |
| src/brains/claude_hooks.ts:376-382 (`gitBefore`) | shell call | needed: parses the command |
| src/agents/agents.ts:281-286 (`IdleClock.watching`) | trace line | clean: one `performance.now()` |
| src/brains/meter.ts:110-115 | trace line | clean: one kind test |

| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| src/brains/claude.ts:217 and :149, claude_cli.ts:85-88, :108 | start of every Claude run (each chat turn, each feature agent, router per message) | 3 synchronous PATH walks (dirs × PATHEXT `statSync`) + 1 `statSync` on the event loop | resolve the bin once per run; cache `find()` keyed by `PATH`/`LUXEBOTS_CLAUDE`, re-validated by one stat | on Windows with ~40 PATH dirs and 12 extensions: from ~1,400 stats to 1 per run [INFERENCE: depends on where `claude` sits in PATH] | an install moved mid-session: the one stat catches it |
| src/brains/claude.ts:189 | every lobby message (the router), and every traced run that drops deltas | the CLI streams each token event; the SDK parses it; the trace allocates it; 3 wrappers forward it; the filter drops it | `BrainRequest.live_text` set only by callers that render deltas | the router's run goes from hundreds of stdio JSON lines to a few; lower CPU on the first-message path | a caller forgets to set it and its UI stops streaming: set it in `developer.ts` and the runner |
| src/brains/sessions.ts:94-129 | 1 get + 1 set per agent run; `open`/`clearAll` per command | whole-file read + parse + regex per key, twice per run | in-memory map, write-through, legacy keys migrated once | O(sessions) parse removed from every run | a second process writing the same home: excluded by "one app per home" |
| src/brains/claude.ts:58-77 | every run's result | whole-file synchronous rewrite of a file that only grows | keep the total next to the session id in the session store, or evict by age | bounded file; O(1) write | an evicted session resumed later is charged its whole past (the same as today for a session older than the ledger) |
| src/agents/agents.ts:97-99 | router per message, developer per turn, watchdog per look, routine and retro per run | readdir + 2 file reads per construction | module-level memo of built-in personas | 3 sync syscalls per agent build removed | none: built-ins are source files |
| src/agents/roster.ts:110-132 | 2 scans per lobby message; 1 or 2 per flow agent | readdir + stat per folder + persona and `agent.json` reads | cache by mtimes, or one snapshot per message | O(custom agents) sync I/O removed from the message path | an edit within the mtime resolution is missed until the next change |
| src/brains/claude_hooks.ts:476 | every tool call of every run | one or two CLI-to-node hook round trips that return `{}` | register `crew.tool` only when used, with a writer/Agent matcher | one IPC round trip per tool call for feature roles | a missing matcher name means a crew never counts an edit; derive the matcher from `FILE_WRITERS` |
| src/brains/claude_trace.ts:440-471 | each Write/Edit result | full-diff string build and re-split for large files | stop building at the clip limits | O(file) to O(16 KB) strings per write | `total_lines` must still be the full count |
| src/brains/claude_trace.ts:52-59 | each tool call | deep copy of the input | copy on write | fewer allocations per call (large for Write) | none |
| src/brains/brain.ts:140-164 | each tool result (Claude, Codex, agy) | split of the whole output | scan from the needed end | O(kept) instead of O(output) allocation | line counting must stay exact |
| src/brains/claude_sdk.ts:38 | each run with lent tools (every developer turn with memory tools) | a new Ajv + formats, schemas recompiled | shared validator + `WeakMap` cache | a few ms and the GC churn per run [INFERENCE: not measured] | a shared `Map` cache would leak per-turn schemas; use the `WeakMap` |
| src/brains/cli.ts:292, :215, :224 | each Codex/agy run | whole stderr read; sync temp dir create and delete | tail read; async fs | event loop not blocked by a chatty CLI | none |
| src/reports/stats.ts:186-207 | `/stats` and the settings page's scorecard | quadratic array copies, O(n·m) `includes` | push-based grouping, `Set` | negligible at today's sizes; linear as projects grow | none |

## Keep
- `Brain` as Strategy, with `Shaped` (refusal wording), `Metered` (day budget, quota) and `ByModel` (provider routing, a session never crosses providers) as decorators: one interface, composition at the root (`src/brains/brain.ts:48-127`, `meter.ts:92-120`).
- `CliBrain` as Template Method with `READ_ONLY_NOTES` `satisfies Notes`: a new `BrainRequest` field does not compile until every CLI engine says what it does with it (`cli.ts:62-99`).
- Codex's `items: Record<kind, Partial<Record<Phase, Show>>>` table (`codex.ts:199-229`): the model for `fieldsOf` and `Routines.brief`.
- Guards that deny on failure (`strict`, `claude_hooks.ts:134-142`) and on time-out (`answered`, :150-163, a minute before the SDK's own limit); the fence resolves real paths and refuses `..` in globs.
- Secrets read at the point of use only: `ClaudeAuth.runEnv` (`auth.ts:96-98`), `CodexBrain.plan` (`codex.ts:81`); `scrubbing` applied to every error text.
- Caches that know when they are stale: `ClaudeCli.version` keyed by path, mtime and size (`claude_cli.ts:85-94`); `ClaudeAuth.loggedIn` with a generation counter (`auth.ts:155-168`); `ClaudeModels` sharing one in-flight promise (`claude_models.ts:101-112`).
- `FollowUps` delivery tracking (`claude_prompt.ts:70-89`): it states exactly when a typed steer counts as read.
- `IdleClock`, which pauses while a human is asked or checks run (`agents.ts:263-333`), and `KIND: Record<FlowRole, Make>`, where a new role does not compile without a kind (`agents.ts:907-915`).
- `FakeBrain` beside the interface it fakes (`brain.ts:167-200`); `parseEvent` as the single cast at the program boundary (`cli.ts:147-155`).
- `stats.ts` split into a pure `compute` and a `render`; `routines.ts` `KINDS` as a policy table.
