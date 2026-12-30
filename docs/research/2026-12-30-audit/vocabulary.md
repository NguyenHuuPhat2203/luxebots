# Vocabulary audit: `src/` and `ui/src/`

## Summary
- The codebase has a rich, consistent *shape* vocabulary: wire fields are all snake_case (74 snake, 0 camel fields in `src/core/wire.ts`), constants are UPPER_SNAKE (202 exported vs 3 camel), and these name families are regular: `asX` parsers, `newX(init)` factories, `xOf` queries (169), `Fake*` twins and `Record<Kind,…>` tables.
- Its *word* vocabulary drifts. Of 6,801 declarations with 1- or 2-letter names (177 distinct), 4,249 are not exempt (the exempt ones are 2,447 one-expression lambda parameters and 56 `for` indexes). 56 exported type/class names are each defined in 2 to 4 files with different meanings.
- Core identifiers have several spellings. A feature id is `fid` / `feature_id` / `featureId` / `feature` / `channel`. A task id is `task_id` / `taskId` / `task`. The project is called `repo` on the wire. A slip is `ask` on the wire, and a session fork is a `Copy`.
- "task", "run", "job", "note", "line", "trace", "flow", "stage", "place", "copy" and "at" each carry 3 to 11 meanings (glossary below).
- The server/web boundary holds hand-copied vocabularies, kept in step by `(= … in src/…)` comments in `ui/src/types.ts`.
- The rest are convention splits: three DI styles with six bag suffixes, four result shapes, 588 bare booleans against 11 `is/has/can`, file names in four casings, and 227 of 797 web relative imports without the `.ts` ending.

## Scores
| axis | score | reason |
|---|---|---|
| naming | 2.0 | 4,249 non-exempt ≤2-letter declarations; 56 exported type names reused for different things; five spellings of a feature id |
| function shape | 3.0 | options objects are the rule, but there are four result shapes (`{ok,why}`, `{ok,error,status}`, `{ok}`/`{error}`, `string \| null` = why) and positional booleans survive (`RunAgent(role, instruction, task_id, undo = false)` state.ts:220) |
| types | 3.0 | wire types are imported, not copied, but `Role`, `Mode`, `RunState`, `Ended`, `EFFORTS` and `CREW` are hand-copied in `ui/src/types.ts`; ids are bare `string` (`role: string` 38 vs `role: Role` 26); some flags are `?: true` |
| clean code | 3.0 | the same concept is declared twice with drift (`Decision` memory/harness.ts:23 vs state.ts:366; `Standing` fleet.ts:10 = `RunState` types.ts:74) |
| architecture | 3.5 | wire.ts holds types only and domain.ts is pure. The cost: runtime constants the page needs (chat ids, lists) cannot cross, so they are copied. Two folders are both called `ui` (`src/ui/`, `ui/src/`) |
| OOP and SOLID | 3.5 | fakes sit beside the real code and variants live in tables. Names hide roles: `Channels extends Humans`, a `human: Humans` field, a class `Orchestrator` in `service.ts` |
| patterns | 3.5 | the named patterns are applied consistently (`asX`, `newX`, `xOf`, policy tables), though dependency injection comes in three styles (field-by-field `deps`, whole `d`/`deps`, positional + `opts`) |
| performance | 3.0 | not assessed in this area: renames cost nothing at run time, and no vocabulary choice was found on a hot path |

## Systematic problems

### 1. Terse names
- **Count:** 4,249 non-exempt declarations with 1- or 2-letter names, out of 6,801. The densest files are `ui/src/office/city.ts` (125), `src/orchestrator/state.ts` (124), `ui/src/office/world.ts` (87), `src/integrations/git_host.ts` (67) and `ui/src/chartedit.ts` (66).
- **Examples:** `src/orchestrator/state.ts:687` `advance(f: Feature, e: Event, limits)`; `src/ui/routes/chat.ts:96` `const p = cur(req)`; `src/agents/agents.ts:630` `const d = result.structured as SpecOut`.
- **Fix rule:** a name is a word of the glossary. One letter is allowed only for a loop index (`i`, `j`, `k`), for `_`, and for the parameter of a one-expression arrow. Coordinates `x`/`y`/`z` are allowed only as fields of a point type.

### 2. One exported type name, several meanings
- **Count:** 56 names, among them `Run`×4, `Route`×4, `Box`×4, `Spec`×3, `Note`×3, `Spot`×3, `View`×3, `Look`×3, `Verdict`×3, `Kind`×3 and `Part`×3.
- **Examples:** `src/brains/brain.ts:92` `Route` (a provider) vs `src/agents/lobby_agents.ts:224` `Route` (the router's verdict) vs `src/ui/http.ts:92` `Route` (an HTTP route); `src/core/domain.ts:688` `Spec` (the BA's spec) vs `ui/src/chart.ts:4` `Spec` (a Plotly figure).
- **Fix rule:** an exported type or class name is unique across `src/` and `ui/src/`; the area word comes first (`ProviderRoute`, `HttpRoute`, `ChartSpec`). A 10-line script over `export (interface|type|class)` can enforce it.

### 3. One concept, several names
- **Count:** at least 9 pairs or sets: feature id ×5, task id ×3, project/repo, slip/ask, fork/copy, brain/provider/engine/route, human/humans, lobby chat/chat, task/chat.
- **Examples:** `ui/src/feed.ts:255` `fid: m.channel`; `src/core/wire.ts:59-62` `repo` = "The project their UI shows"; `src/core/wire.ts:716` `SlipMsg = Extract<ChannelMsg, { type: "ask" }>`.
- **Fix rule:** one glossary entry per concept, one identifier spelling per boundary (camelCase in memory, snake_case on the wire and on disk), and no alias.

### 4. Vocabulary copied by hand across the server/web boundary
- **Count:** 9 copies.
- **Examples:** `ui/src/types.ts:3` `Role` (copy of domain.ts:24); `ui/src/types.ts:56` `Mode` (copy of lobby.ts:96); `ui/src/dock.ts:21` `Ended` (copy of turns.ts:5, which wire.ts:678 also repeats inline). The others are `ui/src/types.ts:25,27,74,79,81,91`.
- **Fix rule:** every literal union and every chat id either side names is declared once in `src/core/wire.ts` and imported with `import type`. The page's runtime arrays are checked against it with `satisfies readonly Role[]`.

### 5. Casing follows the code's origin, not the boundary it crosses
- **Count:** 494 snake_case fields outside wire.ts. Some are legitimate (external APIs, the event log on disk), but in-memory function fields are snake_case too.
- **Examples:** `src/core/domain.ts:349` `before_stop` vs `src/chat/developer.ts:83` `beforeStop` for the same callback; `src/agents/agents.ts:136` `maxCalls` vs `src/core/domain.ts:275` `max_calls`; `src/orchestrator/state.ts:220` parameter `task_id`.
- **Fix rule:** snake_case only for a field serialized to the wire or disk; camelCase for everything else, including every function-typed field.

### 6. Booleans named like nouns
- **Count:** 588 typed booleans with no prefix against 11 with `is`/`has`/`can`. The `on: boolean` field appears in 7 places.
- **Examples:** `src/core/wire.ts:84` `copies: boolean`; `src/core/wire.ts:95` `host: boolean`; `src/core/git_config.ts:36` `on: boolean`.
- **Fix rule:** a boolean starts with `is`, `has`, `can`, `should` or `was`, or is a past participle of a state (`approved`, `withdrawn`). Never a bare noun.

### 7. Parameter bags under six suffixes and five names
- **Count:** suffixes `Deps` 10, `Options` 24, `Opts` 4, `Args` 2, `Init` 2, `Parts` 1; parameter names `d`, `deps`, `opts`, `o`, `a`.
- **Examples:** `src/chat/canvas.ts:146` `private readonly d: CanvasDeps`; `src/ui/tui/chat.ts:56` `constructor(o: ChatOpts)`; `src/chat/lobby.ts:260` `opts: LobbyOptions` holding the required `conductor`.
- **Fix rule:** required collaborators are `deps: <Owner>Deps`, kept whole as `private readonly deps`. Optional settings are `options: <Function>Options`. Nothing else.

### Proposed naming standard (each rule checkable by a reviewer or a script)
1. **Files.** A server file or a web pure module is `snake_case.ts` (`chart_edit.ts`, not `chartedit.ts` or `feedStream.ts`). A React component file is `PascalCase.tsx`, named after the component it exports (`BashBlock.tsx`, not `blocks/bash.tsx`). A hook file is `useThing.ts` and holds that hook. No grab-bag file (`shared.tsx`). Two modules may share a basename only if they hold the same concept (`changes.ts` ✓; `lines.ts`, `flow.ts`, `graph.ts`, `stage.ts` ✗). The server folder is not called `ui`.
2. **Classes and types.** PascalCase noun phrases, unique across `src/` and `ui/src/` (rule 2 above), with the area word first (`ToolBlock`, `MarkdownBlock`). A type that is one version of a thing says so (`FigureVersion`). Error classes end in `Error` (`HostDownError`, `RemoteUnreachableError`). No Python names (`ValueError` → `InvalidValueError`).
3. **Functions.**
   - A command is a verb phrase (`startFeature`, `readTable`). A pure query is `xOf` or a noun (`stageOf`).
   - A boolean query is `isX`, `hasX` or `canX`.
   - No `Async` suffix (the code has none today: keep it that way).
   - An option or flag is a named field of an object, never a positional boolean.
4. **Variables and parameters.**
   - Full glossary words. Ids carry their subject: `chatId`, `featureId`, `taskId`, `paneId`.
   - A caught error is `error`; a DOM event is `event`; a `ChannelMsg` is `message`; a `Project` is `project`; a React element ref value is `element`.
   - Banned as names: `d`, `o`, `p`, `r`, `s`, `t`, `m`, `e`, `c`, `f`, `v`, `l`, `w`, `h`, `q`, `u`, `g`, `cb`, `fn`, `el`, `ev`, `ws`, `rl`, `re`, `db`, `pr`, `qs`, `at`, `to`, `of`, `on`, `by`, `go`, `up`, `me`.
   - The exceptions are rule 1 of the systematic problems (loop index, `_`, one-expression arrow, point coordinates).
5. **Time and units.**
   - A timestamp is `<event>At` (camel) or `<event>_at` (wire), in unix seconds, typed `UnixSeconds` (`sentAt`, `started_at`).
   - A duration or a millisecond time carries its unit (`timeoutMs`, `pollIntervalS`, `duration_ms`).
   - `at` alone is never a name.
6. **Booleans.** See systematic problem 6. Wire flags are `boolean`, never `?: true`.
7. **Constants.** A module-level immutable value or table is UPPER_SNAKE (already the rule). An enum object is PascalCase with UPPER keys (`Gate.SPEC`). Two constants of one name hold the same contents (`EFFORTS` ✗).
8. **React components.** A PascalCase noun. Props are a named `<Component>Props` type, destructured in the signature (never `p`). A callback prop is `on<Event>`; a boolean prop follows rule 6.
9. **Hooks.** `use<Noun>` or `use<Verb><Noun>`, one per file, outside component files.
10. **CSS classes.** kebab-case full words, prefixed by the component's block name (`.git-graph`, `.git-graph-body`, `.icon-button`, `.state-dot`). No abbreviation (`.ib`, `.gg`, `.gl`, `.nb`, `.lno` ✗).
11. **Wire and disk fields.**
    - snake_case. An id is `<subject>_id`.
    - One discriminant key per union kind: `type` for `ChannelMsg`, `kind` for every other union (no `k`, `t` or `do`). No one-letter field.
    - A new name for a persisted field is read with a fallback to the old one (the logs replay).
12. **Results.**
    - An expected refusal returns `{ ok: true, value } | { ok: false, reason }`.
    - A pure check returns `Refusal | null`, where `type Refusal = string`.
    - A fault throws an `…Error` class.
    - A reason field is always called `reason` (not `why`, `error`, `problem` or `halted`).
13. **Dependency bags.** See systematic problem 7.

## Findings

### Domain words: what the code implies, where it means something else, what to merge
| word | meaning the code implies (keep) | other meanings (file:line) | merge / rename |
|---|---|---|---|
| chat | a human's conversation with the developer; id `""`, `web:<8hex>`, `vscode:<8hex>`, `<app>:<chat>` (wire.ts:131) | "task" in the UI (ui/src/types.ts:55, wire.ts:145); "lobby chat" (domain.ts:27, inbox.ts:89); the terminal command `chat()` (cli.ts:566); a messaging app's chat (chat_apps/) | code: `chat`; the UI word "task" is user copy only; `chat()` → `runChatCommand`; drop "lobby chat" |
| channel | the id of a chat or of a feature: where a run's session and lines are kept (domain.ts:113-117, wire.ts:543) | the project's broadcast/Humans `Channels` (ui/project.ts:98); a Slack/Discord channel (slack_channels.ts:52); `WorkChannels` (bot_admin.ts:18) | `Channels` → `ProjectHumans`; app channels always prefixed (`slackChannel`, `discordChannel`) |
| task | a plan task of a feature (domain.ts:764 `PlanTask`, wire.ts:15) | one request to an agent `AgentTask` (domain.ts:116); a CLI subagent's task (wire.ts:526, fleet.ts:20 `TaskLine`, blocks.ts:38 `TaskGroup`, trace kind `task` wire.ts:647); a chat (wire.ts:809, ui/src/types.ts:55) | `AgentTask` → `AgentAssignment`; the subagent's `task_id` → `subagent_id`; wire.ts:809 `task` → `channel` |
| feature | a request through the gated flow (state.ts:442) | its id is `fid` (268 uses), `feature_id` (268), `featureId` (worktree.ts:102), `feature` (memory/model.ts:43, conductor.ts:27, facts.ts:32), `channel` (domain.ts:117) | `featureId` / `feature_id` |
| turn | one request of a chat's developer, from the human's message to its end (turns.ts:18, developer.ts:181) | a map of per-chat states `Turns` (ui/src/dock.ts:25); a count in `ChangeData.turns` (wire.ts:728) | ui `Turns` → `ChatTurnStates` |
| run | one request to a brain (domain.ts:392 `RunControl`, state.ts:380 `RunRecord`) | `Run` = a finished run with role (state.ts:391), a transcript group (ui/src/feed.ts:219), a pdf.js text run (pdfparts.ts:19), a card's action state (shared.tsx:262); `ChecksRun` = one pass of the checks (runner.ts:187); `RunAgent` is an action (state.ts:213) beside the collaborator `AgentRunner` | see Renames |
| job | a row of the jobs panel: a check, an agent, a shell (jobrows.ts:13, wire.ts:700) | the conductor's and runner's "job" = a holder of files (runner.ts:183-186, conductor.ts:23 `Holder`) | conductor prose and fields say `holder` |
| slip | a question put to a human (wire.ts:713) | `type: "ask"` on the wire (wire.ts:604), `AskHuman` (state.ts:228), `Humans.ask` (ports.ts:19), `decision` (wire.ts:633) | ask → slip everywhere in code |
| gate | a stop of a feature where a human signs (core/flow.ts:25) | `SlipKind "gate"` covers the feature's `change` gate (state.ts:79) while `SlipKind "change"` is a chat's change (wire.ts:713); `TaskSummary.status "gate"` = at the change gate (wire.ts:20) | `TaskSummary.status` → `"at_change_gate"`; `SlipKind` → `"feature_gate" \| "chat_change" \| "tool_call"` |
| change | what a chat's developer left since a human last looked (changes.ts:67) | a coder's report `Changeset` (domain.ts:699), `TaskChange` (state.ts:351), `FileChange` (undo.ts:292), `ShellChange` (shadow.ts:24), `Changed` (originals.ts:30); `RunRecord.changed` = model/tool differences (state.ts:387) | `RunRecord.changed` → `setup_diff` |
| copy | a git worktree a chat's task works in (wire.ts:88, chat/copies.ts) | a forked conversation `Copy` (domain.ts:249, agents.ts:176, rewind.ts:54 `copyOf`), which `BrainRequest.fork` (domain.ts:271) and `Rewinds.fork` (rewind.ts:62) call a fork | `Copy` → `SessionFork`, `copyOf` → `forkPointOf` |
| seat | who speaks in a chat besides the owner (seats.ts:11) | "the seat behind a desk" in the office (office/world.ts:12) | office: `DeskSpot` |
| role | a team member's title (domain.ts:24) | typed `string` 38× vs `Role` 26×; also includes `"human"` (memory/model.ts:42); hand copy (ui/src/types.ts:3) | `Role` everywhere; `"human"` as `Role \| "human"` |
| who | the agent a session belongs to inside a channel: a role or `department:<name>` (sessions.ts:2-3) | a class `Who` = the caller of a memory call (memory/model.ts:41); `slipWho` returns a role (ui/src/slips.ts:187) | sessions `who` → `agentName`; `Who` → `Caller`; `slipWho` → `slipRole` |
| agent | a persona over a brain (agents.ts) | subagent, crew, consultant, department, custom agent: five words for agent kinds (lobby_agents.ts:38, 202; roster.ts) | glossary: agent ⊃ subagent (spawned by an agent); crew and consultants are lists of subagents |
| brain | the strategy that runs a request (brain.ts) | "provider" (259 uses), `Engine` (cli.ts:102), `Route` (brain.ts:92) | brain = the strategy; provider = the vendor name; `Route` → `ProviderRoute` |
| project | one repo the install works on, with its state (ui/project.ts:319) | called `repo` on the wire and in the header (wire.ts:59-62, 104-105, 573; http.ts:123) | `project` on the wire and in the header |
| repo | the git repository on disk | see project | only for git |
| place | — | where an agent works (runner.ts:168), what a project takes from disk (ui/project.ts:562), `"copy" \| "folder"` (ui/src/types.ts:58) | `AgentWorkplace`, `ProjectDisk`, `TaskLocation` |
| lobby | the router of a human's words (lobby.ts:229) | "lobby chat" = chat (26 uses); `Who.inLobby()` = "no feature" (memory/model.ts:68) | lobby = the router only; `inLobby` → `isChatCall` |
| desk | the inbox agent's side (inbox.ts:292, `DeskAgent` lobby_agents.ts:180) | an office position (office/world.ts:12) | `InboxDesk`; office `DeskSpot` |
| humans | the port to a project's people (ports.ts:17) | held in fields named `human` (lobby.ts:233, service.ts:151, context.ts:29) | field `humans` |
| line | a logged message of a channel (src/ui/lines.ts:307) | a Settings command line (ui/src/lines.ts:4), stream setters `Lines` (feedStream.ts:77), a graph edge `Line` (graph.ts:9), `DiffLine` ×2 (blocks.ts:480, memory.ts:14), a trace line (fleet.ts:20) | see Renames |
| trace | one visible step of a run (domain.ts:572) | `Trace` = the listener function (domain.ts:599); `Trace` = the wire message (ui/src/types.ts:60); `Hear` = another listener (developer.ts:59); a Plotly series `TraceLook` (chartedit.ts:100) | `TraceListener`, `TraceMsg`, `PlotlySeriesStyle` |
| step | a stage of the flow (core/flow.ts:24 `STEPS`) | a trace line (wire.ts:642), folded tool calls `Steps` (blocks.ts:54), a pdf.js operator `Step` (pdfparts.ts:26) | `Steps` → `FoldedCalls`; `Step` → `PdfOperator` |
| block | a tool call's card (blocks.ts:17) | a markdown block (md.ts:16) | `ToolBlock`, `MarkdownBlock` |
| figure | one version of an agent-made picture, chart, diagram, PDF or page (wire.ts:1016) | the type is a version; the group is `of` (wire.ts:1022); `kind "image"` while code says "picture" (146 uses) | `FigureVersion`; `of` → `figure_key`; `"image"` → `"picture"` |
| canvas | the figures of a project and their pane (chat/canvas.ts:145) | the HTML canvas in the office (`getContext("2d")`, office/city.ts) | keep; HTML contexts named `context2d` |
| note | an agent's memory note (core/notes_journal.ts:42, memory/notes.ts:31) | a prompt note per request field (brains/cli.ts:44), a human's note on a figure (ui/src/canvas.ts:103), a bell item (ui/src/feed.ts:204), `LineNote` (changes.ts:82), `PartNote` (pointing.ts:16), the watchdog's `note` (lobby_agents.ts:335) | `FieldNote`, `FigureNote`, `BellItem`; keep "note" for memory and human annotations |

### Inconsistencies
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| V1 | src/core/wire.ts:653 | wire synonym | H | A `trace` message names the plan task `task` (653, 666), but `ask`, `decision` (610, 637) and `FeatureSummary.waiting` (35) in the same contract name it `task_id` | Rename the trace field to `task_id`; `src/core/uilog.ts` reads `task` from older log lines |
| V2 | src/core/wire.ts:809 | homonym | H | A branch row's `task?: string` holds a channel id (a chat or a feature), and `TraceInput.task_id` (526) is a CLI subagent's id: one word with three meanings on the wire | `task` → `channel`; `TraceInput.task_id` → `subagent_id` |
| V3 | ui/src/feed.ts:255 | synonym | H | A feature id is `fid` (268), `feature_id` (268), `featureId` (repo/worktree.ts:102), `feature` (memory/model.ts:43, orchestrator/conductor.ts:27) or `channel` (domain.ts:117); here `fid: m.channel` renames it inline | `featureId` in code, `feature_id` on wire and disk; `channel` only for "chat or feature" |
| V4 | src/core/wire.ts:59 | synonym | H | The project is called `repo` (`StatusBody.repo` "The project their UI shows", `repos`; `ProjectRow.repo` 105; `type: "project"` carries `repo` 573; `REPO_HEADER` http.ts:123 selects a project) | Use `project` / `projects` on the wire; `PROJECT_HEADER`; `repo` only for git |
| V5 | src/core/domain.ts:249 | homonym | H | `Copy` is a forked conversation, while "copy" is a git worktree everywhere else (wire.ts:88, chat/copies.ts, `CopyTo`, `StatusBody.copies`). The same fork is called `fork` in `BrainRequest.fork` (271) and `Rewinds.fork` (rewind.ts:62) | `Copy` → `SessionFork`, `AgentOptions.copy` (agents.ts:176) → `fork`, `copyOf` → `forkPointOf` |
| V6 | ui/src/types.ts:3 | hand copy | H | `Role` (3), `ROLES` (12), `ALIASES` (25), `Mode` (56), `RunState` (74), `INBOX` (79), `ROUTINES` (81) and `CREW` (91) are copied from the server, held in step by "(= … in src/…)" comments | Declare the unions and chat ids in `src/core/wire.ts` and `import type` them; check the runtime arrays with `satisfies` |
| V7 | ui/src/types.ts:27 | homonym | M | `EFFORTS` here includes `"auto"`; `EFFORTS` in src/core/domain.ts:59 does not. One name, two lists | Rename the page's list `EFFORT_PICKS` |
| V8 | ui/src/types.ts:91 | homonym | L | `CREW` is a `string[]` here and a `Subagent[]` in src/agents/lobby_agents.ts:38 | `CREW_NAMES`, typed from wire |
| V9 | src/chat/fleet.ts:10 | duplication | M | `Standing` is exactly `RunState` (ui/src/types.ts:74). The job status says `"cancelled"` (wire.ts:705) where every other state union says `"stopped"`. `Ended` is written 3 times (turns.ts:5, wire.ts:678, ui/src/dock.ts:21) | One `RunState` and `Ended = Exclude<RunState, "running">` in wire.ts; job `"cancelled"` → `"stopped"` |
| V10 | src/memory/harness.ts:23 | duplication | M | "A human's call at a gate" is declared twice with drift: `task` and `by: string` here, `task_id` and `by: By` in src/orchestrator/state.ts:366 | Move one `GateDecision` (and `By`) into src/core/flow.ts beside `GATES`; both import it |
| V11 | src/core/wire.ts:716 | synonym | M | A slip is `type: "ask"` on the wire, `AskHuman` in state.ts:228 and `Humans.ask` in ports.ts:19, but "slip" in 462 other places | `AskHuman` → `PutSlip`, `Humans.ask` → `putSlip`, wire `"ask"` → `"slip"`, with a read fallback for logged lines |
| V12 | src/core/wire.ts:20 | homonym | M | `TaskSummary.status "gate"` means "at the change gate". `SlipKind "gate"` (713) also covers the feature's change gate (state.ts:79), while `SlipKind "change"` is a chat's change | `"gate"` → `"at_change_gate"`; `SlipKind` values → `feature_gate \| chat_change \| tool_call` |
| V13 | src/core/wire.ts:145 | synonym | M | The UI says "task" for a chat (ui/src/types.ts:55 "Who a new task goes to", wire.ts:145 "an analysis task"), while `task` in code is a plan task, an `AgentTask` (domain.ts:116) or a subagent (fleet.ts:20) | Code says `chat`; "task" stays as user copy only; `AgentTask` → `AgentAssignment` |
| V14 | src/orchestrator/state.ts:391 | homonym | M | `Run` names a finished agent run here, a transcript group (ui/src/feed.ts:219), a pdf.js text run (ui/src/pdfparts.ts:19) and a card action (ui/src/shared.tsx:262) | `FinishedRun`, `RunGroup`, `PdfTextRun`, `CardAction` |
| V15 | src/brains/brain.ts:92 | homonym | M | `Route` is a provider here, the router's verdict at src/agents/lobby_agents.ts:224, an HTTP route at src/ui/http.ts:92 and a stream target at ui/src/feedStream.ts:13 | `ProviderRoute`, `RoutingDecision`, `HttpRoute`, `StreamTarget` |
| V16 | src/core/domain.ts:688 | homonym | M | `Spec` is the BA's spec here, an `/autoresearch` request at src/chat/autoresearch.ts:53 and a Plotly figure at ui/src/chart.ts:4 | `FeatureSpec`, `AutoresearchGoal`, `ChartSpec` |
| V17 | src/core/domain.ts:599 | homonym | M | `Trace` is a listener function here and a wire message at ui/src/types.ts:60. The same listener role is also called `Hear` (src/chat/developer.ts:59), and a Plotly series is `TraceLook` (ui/src/chartedit.ts:100) | `TraceListener`, `TraceMsg`, `ChatTraceListener`, `PlotlySeriesStyle` |
| V18 | src/brains/cli.ts:44 | homonym | M | `Note` is a prompt note per request field here, a figure note at ui/src/canvas.ts:103 and a bell item at ui/src/feed.ts:204, while "note" is also the memory's note (core/notes_journal.ts:42) | `FieldNote`, `FigureNote`, `BellItem` |
| V19 | src/orchestrator/runner.ts:168 | homonym | M | `Place` is where an agent works here, what a project takes from disk at src/ui/project.ts:562, and `"copy" \| "folder"` at ui/src/types.ts:58 | `AgentWorkplace`, `ProjectDisk`, `TaskLocation` |
| V20 | src/mail/inbox.ts:514 | homonym | M | Two classes `Unreachable` (here and src/repo/worktree.ts:83) with different bases: an `instanceof` on the wrong import misses silently | `MailboxUnreachableError`, `RemoteUnreachableError` |
| V21 | src/ui/project.ts:98 | naming | M | `Channels extends Humans`: the class is the project's Humans port and broadcast, but its name says "channel ids". Fields that hold a `Humans` are called `human` (src/chat/lobby.ts:233, src/orchestrator/service.ts:151, src/chat/context.ts:29) | `Channels` → `ProjectHumans`; fields → `humans` |
| V22 | src/brains/sessions.ts:3 | homonym | M | `who` is an agent name (a role or `department:<name>`) here, a caller class `Who` at src/memory/model.ts:41, and a role at ui/src/slips.ts:187 (`slipWho`) | `agentName`, `Caller`, `slipRole` |
| V23 | src/core/wire.ts:655 | units | H | `at` is unix seconds here; monotonic ms at src/brains/auth.ts:165 (`performance.now()`); a Date at src/chat/chat_search.ts:29; a message id at src/core/domain.ts:251 and src/chat/rewind.ts:19; a file path at src/repo/sqlite.ts:53 and src/repo/pdf.ts:15; an index at src/core/release.ts:28; a diff row at ui/src/changes.ts:81; a position at ui/src/canvas.ts:43; a path joiner at src/core/secrets_migration.ts:115; a server address at src/cli.ts:439; a repo location at src/orchestrator/bot.ts:151 | Use `<event>At: UnixSeconds` for times; `messageId`, `file`, `index`, `diffRow`, `position`, `homePath`, `address`, `location` elsewhere |
| V24 | src/core/domain.ts:90 | naming | M | `Image` is also a PDF ("An image or a PDF the human attached"); `MAX_IMAGES` (src/ui/images.ts:4) counts PDFs too | `Attachment`, `MAX_ATTACHMENTS` |
| V25 | src/agents/lobby_agents.ts:227 | homonym | M | "flow" is the gated flow (core/flow.ts), a router action `"start" \| "decide" \| "none"` (here), team mode on/off (`StatusBody.flows` wire.ts:80), a Mermaid flowchart (ui/src/flow.ts:5), a job kind (ui/src/jobrows.ts:13) and a gate passer (`By.FLOW` state.ts:85) | `Route.flow` → `action`; `flows` → `is_team_enabled`; ui/src/flow.ts → `mermaid_flowchart.ts`; job kind `"flow"` → `"feature_agent"` |
| V26 | ui/src/stage.ts:4 | homonym | L | "stage" is a feature's progress here, a three.js scene (ui/src/office/stage.ts), a picture with marks (ui/src/components/Stage.tsx) and a job's latest line (`JobView.stage` wire.ts:465) | `feature_progress.ts`, `office_scene.ts`, `MarkedPicture.tsx`, `latest_line` |
| V27 | ui/src/lines.ts:4 | homonym | L | `lines.ts` holds Settings command lines here and a chat window's text in src/ui/lines.ts:307; `Lines` is also stream setters (ui/src/feedStream.ts:77) and `Line` a graph edge (ui/src/graph.ts:9) | `settings_commands.ts`, `StreamSetters`, `GraphEdge` |
| V28 | ui/src/md.ts:16 | homonym | L | `Block` is a markdown block here and a tool call in ui/src/blocks.ts:17 | `MarkdownBlock`; `ToolBlock` |
| V29 | src/mail/store.ts:1 | homonym | L | Two classes named `Store` (mail/store.ts and memory/store.ts) beside `EventStore` and `SessionStore` | `MailStore`, `MemoryStore` |
| V30 | src/chat/approvals.ts:28 | homonym | L | Interface `Slips` declared twice with different members (here and src/chat/changes.ts:28); `Verdict` ×3 (approvals.ts:34, lobby_agents.ts:335, memory/model.ts:86) | `ToolSlips`, `ChangeSlips`; `ToolVerdict`, `WatchdogVerdict`, `FactVerdict` |
| V31 | src/std/aio.ts:204 | homonym | L | `Event` (an asyncio-style flag) shares its name with the orchestrator's domain `Event` (state.ts:112) | `Latch` |
| V32 | ui/src/canvas.ts:40 | homonym | L | `Spot` ×3 (here a point; ui/src/files.ts:79 a file location; ui/src/office/world.ts:8 a standing position); `Look` ×3; `View` ×3; `Box` ×4 | `PicturePoint`, `FileLocation`, `OfficeSpot`, with the area word first for the rest |
| V33 | src/memory/model.ts:68 | synonym | L | "lobby chat" (26 uses) means a chat; `inLobby()` means "no feature", while `Lobby` is the router | Say "chat"; `inLobby` → `isChatCall` |
| V34 | src/orchestrator/state.ts:387 | homonym | L | `RunRecord.changed` is the list of model/tool differences, not files, in a codebase where "change" means files | `setup_diff` (disk field, with read fallback) |
| V35 | src/orchestrator/runner.ts:183 | homonym | L | The runner's and conductor's "job" is a file holder, while "job" on the wire and in the panel is a check or a running activity (wire.ts:700, ui/src/jobrows.ts:13) | Call it `holder` in prose and names (the type is already `Holder`) |
| V36 | src/core/domain.ts:349 | casing | M | In-memory callbacks are snake_case (`on_delivered` 315, `on_control` 321, `before_write` 327, `before_stop` 349, `can_use_tool` 360), while the same callbacks are camelCase on the other side: `beforeStop` (src/chat/developer.ts:83), `onTrace` (developer.ts:168) | `BrainRequest` fields camelCase; snake only where serialized |
| V37 | src/agents/agents.ts:136 | casing | M | `maxCalls` / `maxBudgetUsd` here are `max_calls` / `max_budget_usd` in `BrainRequest` (domain.ts:275-276); `claudeCode` (src/reports/routines.ts:239) is `claude_code` (domain.ts:291) | One camelCase spelling per in-memory field |
| V38 | src/orchestrator/state.ts:220 | casing | L | snake_case parameters and locals: `task_id` (state.ts:220, 1095), `cost_usd` (runner.ts:403), `session_id` (brains/sessions.ts:52) | camelCase locals; snake only in object literals bound for disk or wire |
| V39 | src/ui/routes/chat.ts:132 | homonym | M | `ws` is a workspace here (also src/cli.ts:141, src/ui/chat_apps/hub.ts:12) and a WebSocket at src/integrations/discord.ts:192 and slack_bot.ts:262 | `workspace`, `socket` |
| V40 | src/orchestrator/runner.ts:490 | homonym | L | `rl` is a RateLimit here and a readline editor at src/ui/tui/screen.ts:318 | `rateLimit`, `lineEditor` |
| V41 | src/core/wire.ts:84 | boolean naming | M | Wire booleans named like nouns: `app` 66, `routines` 70, `updates` 76, `flows` 80, `copies` 84, `host` 95, `on` 173, 222, 346; `slack` 351. Standards §5 forbids `on()` | `is_app`, `has_routines`, `has_updates`, `is_team_enabled`, `can_use_copies`, `can_request_merge`, `is_enabled`, `posts_to_slack` |
| V42 | src/core/git_config.ts:36 | boolean naming | M | `on: boolean` here and at src/core/mcp.ts:30 and src/mail/inbox.ts:106, while `on` at src/integrations/git_host.ts:112 is `"issue" \| "pr"` and at discord.ts:243 a handler table | `isEnabled`; git_host's `on` → `target` |
| V43 | src/core/wire.ts:145 | flag type | L | Optional flags are `?: true` (`analysis` 145, `aside` 561, `fork` 592, `withdrawn` 639) but `?: boolean` elsewhere (`rejecting` 612) | `is_analysis: boolean` etc. |
| V44 | src/chat/canvas.ts:146 | DI naming | M | The whole bag is kept as `d` (also src/chat/copies.ts:86, src/chat/developer.ts:182), as `deps` (src/chat/autoresearch.ts:205, src/orchestrator/bot.ts:89), or copied field by field (src/orchestrator/runner.ts:269, src/orchestrator/ship.ts:114) | Keep the whole bag as `private readonly deps: <Owner>Deps` |
| V45 | src/ui/tui/chat.ts:56 | DI naming | M | Bags named `o` (here, 571), `a`/`d` (src/cli.ts:566, 381), `opts` (src/agents/agents.ts:683, src/chat/turns.ts:35); suffixes `Opts` (ExportOpts src/ui/export.ts:28, ChatOpts, RunOpts, ScreenOpts), `Args` (src/cli.ts:521), `Options` | `options: <Function>Options`; drop `Opts` and `Args` |
| V46 | src/chat/lobby.ts:260 | DI naming | L | `LobbyOptions` and `TurnsOptions` (turns.ts:35) carry required collaborators (`conductor`, `say`), so "Options" lies | `LobbyDeps`, `TurnsDeps` |
| V47 | src/chat/autoresearch.ts:141 | result shape | M | Four refusal shapes: `{ ok: false, why }` (here, ui/src/preview.ts:6), `{ ok: false, error, status }` (ui/src/api.ts:15), `{ ok: true }` vs `{ error }` replies (src/ui/routes/chat.ts:152, 336), and a bare `string \| null` = why (132 functions, e.g. src/orchestrator/runner.ts:176) | One `Result<T> = { ok: true; value: T } \| { ok: false; reason: string }`; `Refusal \| null` for checks |
| V48 | src/core/wire.ts:33 | naming | M | The reason a feature stopped is held in a field named `halted` (a state word). Reason fields are elsewhere `why` (53), `reason` (20), `error` (14), `problem` (3) | `stop_reason`; reason fields are `reason` |
| V49 | src/core/wire.ts:1042 | wire naming | M | One-letter wire fields `c`, `k`, `x`, `y`, `t`, `p` in `FigureMark` (1041-1044); `n` in `ProposalRow` (447) and `NoteVersion` (997) | `colour`, `kind`, `x_fraction`, `y_fraction`, `text`, `points`, `number` |
| V50 | src/core/wire.ts:768 | discriminant | L | Union discriminants are `type` (ChannelMsg), `kind` (SlipKind, Figure), `k` (FigureMark 1042), `do` (FileAct 768, GitAct 855), `t` (ui/src/md.ts:16) | `kind` for every union but `ChannelMsg.type` |
| V51 | src/std/compat.ts:19 | error naming | L | Python error names `ValueError`, `KeyError`, `OSError` (19-28; `SlackError extends OSError` slack_bot.ts:34). 10 of 30 error classes lack the `Error` suffix: `Unsupported` brain.ts:38, `HostDown` git_host.ts:54, `NoMailbox` inbox.ts:95, `Unreachable` ×2, `OnlyHere` branches.ts:308, `Misfit` routines.ts:174, `ForkRefused` context.ts:21, `HomeTaken` server_record.ts:83, `BadRequest` http.ts:12 | `InvalidValueError`, `MissingKeyError`, `IoError`; suffix `Error` on all |
| V52 | src/orchestrator/service.ts:74 | file naming | L | Class `Orchestrator` lives in `service.ts` and is held as `orch` (115 uses: src/chat/lobby.ts:230, src/reports/routines.ts:330); `FollowUpQueue` lives in queue.ts; `Rewinds` in rewind.ts | `orchestrator/orchestrator.ts`, field `orchestrator`; `follow_up_queue.ts`; `rewinds.ts` |
| V53 | ui/src/chartedit.ts:1 | file naming | L | Web file names in four styles: concatenated (`chartedit`, `chartparts`, `jobrows`, `pdfparts`, `pdftalk`, `pdfwords`, `slipkeys`), camelCase (`feedStream.ts`), lowercase components (`blocks/bash.tsx` … `web.tsx`), and a grab-bag `shared.tsx` | snake_case modules; `BashBlock.tsx` …; split `shared.tsx` by export |
| V54 | src/mail/graph.ts:1 | file naming | L | Same basename, different concepts: `graph.ts` (Microsoft Graph vs ui/src/graph.ts commit graph), `flow.ts`, `lines.ts`, `stage.ts`, `tools.ts` (memory/tools.ts, ui/editor/tools.ts, ui/src/tools.ts) | `microsoft_graph.ts`, `commit_graph.ts`, `tool_renderers.ts`, … |
| V55 | src/ui/server.ts:1 | folder naming | M | The server and terminal side is `src/ui/` and the page is `ui/src/`: two `ui` folders, and "ui" in the server means HTTP + TUI + chat apps + editor | `src/app/` |
| V56 | ui/src/App.tsx:3 | import convention | L | 227 of 797 relative imports in ui/src omit the extension (App.tsx 25, components/ChatPane.tsx 21, blocks/*), while standards §1 requires the `.ts` ending | Add the ending, or record the web exception in docs/standards.md |
| V57 | ui/src/shared.tsx:66 | hook placement | L | 17 hooks live outside `use*.ts` files (shared.tsx:66-233, ui/src/mermaid.ts:150-200, components/Chart.tsx:29, components/History.tsx:28, blocks/Frame.tsx:175) | One hook per `useThing.ts` |
| V58 | ui/src/blocks/Frame.tsx:69 | props naming | L | 54 components take props as `p` (also components/FilesPane.tsx:66, components/Log.tsx:55); 53 destructure; only 5 named `…Props` types | Destructure `{ … }: <Component>Props` |
| V59 | ui/src/styles/app.css:63 | CSS naming | L | Abbreviated classes: `.ib` (app.css:63), `.gg` (git.css:47), `.gl` (blocks.css:22, the state dot), `.nb` (data.css:44), `.lno` (changes.css:36), `.gut` (blocks.css:45), `.dt-box` (data.css:15), `.blk-wrap` (blocks.css:3), `.md` (transcript.css:92), `.ln` (blocks.css:33), `.seg` (shell.css:119) | `.icon-button`, `.git-graph`, `.state-dot`, `.notebook`, `.line-number`, `.gutter`, `.data-table-box`, `.block-wrap`, `.markdown`, `.line-text`, `.segmented` |
| V60 | src/core/domain.ts:116 | type naming | L | Ids are bare `string` everywhere: `role: string` 38× vs `role: Role` 26×; chat ids, feature ids and channel ids are all `string` | Branded or template types in wire.ts: `ChatId`, `FeatureId`, `ChannelId = ChatId \| FeatureId`, `Role` |

## Renames
E = exported (used by other areas; the rename touches its importers).

### Types, classes, files, fields
| old | new | kind | where | why |
|---|---|---|---|---|
| `src/ui/` | `src/app/` | folder (E) | src/ui | two folders called `ui` (V55) |
| `Copy` | `SessionFork` | type (E) | src/core/domain.ts:249 | "copy" is the worktree (V5) |
| `copyOf` | `forkPointOf` | function (E) | src/chat/rewind.ts:54 | V5 |
| `AgentTask` | `AgentAssignment` | type (E) | src/core/domain.ts:116 | "task" is a plan task (V13) |
| `Channels` | `ProjectHumans` | class (E) | src/ui/project.ts:98 | it is the Humans port (V21) |
| `human` | `humans` | field | src/chat/lobby.ts:233, src/orchestrator/service.ts:151, src/chat/context.ts:29 | it holds a `Humans` |
| `Run` | `FinishedRun` | type (E) | src/orchestrator/state.ts:391 | V14 |
| `Run` | `RunGroup` | type (E) | ui/src/feed.ts:219 | V14 |
| `Run` | `PdfTextRun` | type (E) | ui/src/pdfparts.ts:19 | V14 |
| `Run` | `CardAction` | type (E) | ui/src/shared.tsx:262 | V14 |
| `Route` | `ProviderRoute` | type (E) | src/brains/brain.ts:92 | V15 |
| `Route` | `RoutingDecision` | type (E) | src/agents/lobby_agents.ts:224 | V15 |
| `Route` | `HttpRoute` | type (E) | src/ui/http.ts:92 | V15 |
| `Route` | `StreamTarget` | type (E) | ui/src/feedStream.ts:13 | V15 |
| `Route.flow` | `action` | field (E) | src/agents/lobby_agents.ts:227 | V25 |
| `Spec` | `FeatureSpec` | type (E) | src/core/domain.ts:688 | V16 |
| `Spec` | `AutoresearchGoal` | type (E) | src/chat/autoresearch.ts:53 | V16 |
| `Spec` | `ChartSpec` | type (E) | ui/src/chart.ts:4 | V16 |
| `Trace` | `TraceListener` | type (E) | src/core/domain.ts:599 | V17 |
| `Trace` | `TraceMsg` | type (E) | ui/src/types.ts:60 | V17 |
| `Hear` | `ChatTraceListener` | type (E) | src/chat/developer.ts:59 | V17 |
| `TraceLook` | `PlotlySeriesStyle` | type (E) | ui/src/chartedit.ts:100 | V17 |
| `Note` | `FieldNote` | type (E) | src/brains/cli.ts:44 | V18 |
| `Note` | `FigureNote` | type (E) | ui/src/canvas.ts:103 | V18 |
| `Note` | `BellItem` | type (E) | ui/src/feed.ts:204 | V18 |
| `isNote` | `isBellItem` | function (E) | ui/src/feed.ts:211 | V18 |
| `Place` | `AgentWorkplace` | type (E) | src/orchestrator/runner.ts:168 | V19 |
| `Place` | `ProjectDisk` | type | src/ui/project.ts:562 | V19 |
| `placeOf` | `projectDiskOf` | function | src/ui/project.ts:578 | V19 |
| `Place` | `TaskLocation` | type (E) | ui/src/types.ts:58 | V19 |
| `Unreachable` | `MailboxUnreachableError` | class (E) | src/mail/inbox.ts:514 | V20 |
| `Unreachable` | `RemoteUnreachableError` | class (E) | src/repo/worktree.ts:83 | V20 |
| `HostDown` | `HostDownError` | class (E) | src/integrations/git_host.ts:54 | V51 |
| `Unsupported` | `UnsupportedRequestError` | class (E) | src/brains/brain.ts:38 | V51 |
| `ValueError` | `InvalidValueError` | class (E) | src/std/compat.ts:19 | V51 |
| `Who` | `Caller` | class (E) | src/memory/model.ts:41 | V22 |
| `inLobby` | `isChatCall` | method (E) | src/memory/model.ts:68 | V33 |
| `who` | `agentName` | parameter | src/brains/sessions.ts:12-52, src/chat/rewind.ts:17 | V22 |
| `slipWho` | `slipRole` | function (E) | ui/src/slips.ts:187 | V22 |
| `Decision` | `GateDecision` (one, in core/flow.ts) | type (E) | src/memory/harness.ts:23, src/orchestrator/state.ts:366 | V10 |
| `Standing` | `RunState` (from wire) | type (E) | src/chat/fleet.ts:10 | V9 |
| `Standing` | `ChatStanding` | type (E) | ui/src/chats.ts:50 | name clash |
| `Turns` | `ChatTurnStates` | type (E) | ui/src/dock.ts:25 | V-glossary turn |
| `Lines` | `StreamSetters` | type (E) | ui/src/feedStream.ts:77 | V27 |
| `Line` | `GraphEdge` | type (E) | ui/src/graph.ts:9 | V27 |
| `DiffLine` | `EditDiffLine` / `NoteDiffLine` | type (E) | ui/src/blocks.ts:480, ui/src/memory.ts:14 | name clash |
| `Block` | `MarkdownBlock` | type (E) | ui/src/md.ts:16 | V28 |
| `Block` | `ToolBlock` | type (E) | ui/src/blocks.ts:17 | V28 |
| `Steps` | `FoldedCalls` | type (E) | ui/src/blocks.ts:54 | "step" is a flow step |
| `Step` | `PdfOperator` | type (E) | ui/src/pdfparts.ts:26 | same |
| `Store` | `MailStore` | class (E) | src/mail/store.ts | V29 |
| `Store` | `MemoryStore` | class (E) | src/memory/store.ts | V29 |
| `Slips` | `ToolSlips` / `ChangeSlips` | type (E) | src/chat/approvals.ts:28, src/chat/changes.ts:28 | V30 |
| `Verdict` | `ToolVerdict` / `WatchdogVerdict` / `FactVerdict` | type (E) | approvals.ts:34, lobby_agents.ts:335, memory/model.ts:86 | V30 |
| `Event` | `Latch` | class (E) | src/std/aio.ts:204 | V31 |
| `Spot` | `PicturePoint` / `FileLocation` / `OfficeSpot` | type (E) | ui/src/canvas.ts:40, ui/src/files.ts:79, ui/src/office/world.ts:8 | V32 |
| `Desk` | `InboxDesk` | class (E) | src/mail/inbox.ts:292 | glossary desk |
| `Desk` | `DeskSpot` | type (E) | ui/src/office/world.ts:10 | glossary desk |
| `Figure` | `FigureVersion` | type (E) | src/core/wire.ts:1016 | it is one version |
| `Figure.of` | `figure_key` | wire field (E) | src/core/wire.ts:1022 | `of` says nothing |
| `Image` | `Attachment` | type (E) | src/core/domain.ts:93 | it holds PDFs (V24) |
| `MAX_IMAGES` | `MAX_ATTACHMENTS` | constant (E) | src/ui/images.ts:4 | V24 |
| `EFFORTS` | `EFFORT_PICKS` | constant (E) | ui/src/types.ts:27 | V7 |
| `CREW` | `CREW_NAMES` | constant (E) | ui/src/types.ts:91 | V8 |
| `INBOX` / `ROUTINES` | `INBOX_CHAT` / `ROUTINES_CHAT` (one declaration) | constant (E) | ui/src/types.ts:79,81 | they repeat src/mail/inbox.ts:89 and src/reports/routines.ts:49 under other names |
| `StatusBody.repo` / `repos` | `project` / `projects` | wire field (E) | src/core/wire.ts:59-62 | V4 |
| `ProjectRow.repo` | `project` | wire field (E) | src/core/wire.ts:105 | V4 |
| `REPO_HEADER` | `PROJECT_HEADER` | constant (E) | src/ui/http.ts:123 | V4 |
| trace `task` | `task_id` | wire field (E) | src/core/wire.ts:653, 666 | V1 |
| branch `task` | `channel` | wire field (E) | src/core/wire.ts:809 | V2 |
| `TraceInput.task_id` | `subagent_id` | wire field (E) | src/core/wire.ts:526 | V2 |
| `FeatureSummary.halted` | `stop_reason` | wire field (E) | src/core/wire.ts:33 | V48 |
| `StatusBody.flows` / `copies` / `updates` / `routines` / `app` | `is_team_enabled` / `can_use_copies` / `has_updates` / `has_routines` / `is_app` | wire field (E) | src/core/wire.ts:66-84 | V41 |
| `CopyView.host` | `can_request_merge` | wire field (E) | src/core/wire.ts:95 | V41 |
| `on` (bool) | `is_enabled` / `isEnabled` | field (E) | wire.ts:173,222,346; core/git_config.ts:36; core/mcp.ts:30; mail/inbox.ts:106 | V42 |
| `FigureMark.c/k/t/p` | `colour/kind/text/points` | wire field (E) | src/core/wire.ts:1041-1044 | V49 |
| `RunRecord.changed` | `setup_diff` | disk field | src/orchestrator/state.ts:387 | V34 |
| `before_stop`, `on_delivered`, `on_control`, `before_write`, `watch_shell`, `can_use_tool` | `beforeStop`, `onDelivered`, `onControl`, `beforeWrite`, `watchShell`, `canUseTool` | field (E) | src/core/domain.ts:315-360 | V36 |
| `AskHuman` | `PutSlip` | class (E) | src/orchestrator/state.ts:228 | V11 |
| `Humans.ask` | `putSlip` | method (E) | src/orchestrator/ports.ts:19 | V11 |
| `service.ts` | `orchestrator.ts` | file (E) | src/orchestrator/service.ts | V52 |
| `orch` | `orchestrator` | field/parameter | src/chat/lobby.ts:230, src/reports/routines.ts:330, src/reports/retro.ts:117, src/chat/developer.ts:138 | abbreviation |
| `queue.ts` / `rewind.ts` | `follow_up_queue.ts` / `rewinds.ts` | file (E) | src/chat | file holds `FollowUpQueue` / `Rewinds` |
| `ui/src/lines.ts` | `settings_commands.ts` | file | ui/src | V27 |
| `ui/src/flow.ts` | `mermaid_flowchart.ts` | file | ui/src | V25 |
| `ui/src/stage.ts` | `feature_progress.ts` | file | ui/src | V26 |
| `ui/src/office/stage.ts` | `office_scene.ts` | file | ui/src/office | V26 |
| `components/Stage.tsx` | `MarkedPicture.tsx` | file | ui/src/components | V26 |
| `ui/src/graph.ts` | `commit_graph.ts` | file | ui/src | V54 |
| `src/mail/graph.ts` | `microsoft_graph.ts` | file (E) | src/mail | V54 |
| `chartedit`, `chartparts`, `jobrows`, `pdfparts`, `pdftalk`, `pdfwords`, `slipkeys`, `feedStream` | `chart_edit`, `chart_parts`, `job_rows`, `pdf_parts`, `pdf_talk`, `pdf_words`, `slip_keys`, `feed_stream` | file | ui/src | V53 |
| `blocks/bash.tsx` … `blocks/web.tsx` | `BashBlock.tsx` … `WebBlock.tsx` | file | ui/src/blocks | V53 |
| `d` | `deps` | field | src/chat/canvas.ts:146, src/chat/copies.ts:86, src/chat/developer.ts:182 | V44 |
| `o` | `options` | parameter | src/ui/tui/chat.ts:56, 571 | V45 |
| `a`, `d` | `args`→`options`, `deps` | parameter | src/cli.ts:566, 381 | V45 |
| `ExportOpts`, `ChatOpts`, `RunOpts`, `ScreenOpts`, `ChatArgs` | `ExportOptions`, `TuiChatOptions`, `RunChatOptions`, `ScreenOptions`, `ChatCommandOptions` | type (E) | src/ui/export.ts:28, src/ui/tui/chat.ts:21,556, src/ui/tui/screen.ts:52, src/cli.ts:521 | V45 |
| `LobbyOptions`, `TurnsOptions` | `LobbyDeps`, `TurnsDeps` | type (E) | src/chat/lobby.ts:177, src/chat/turns.ts:9 | V46 |
| `ws` | `workspace` / `socket` | variable | src/ui/routes/chat.ts:132, src/cli.ts:141 / src/integrations/discord.ts:192 | V39 |
| `rl` | `rateLimit` / `lineEditor` | variable | src/orchestrator/runner.ts:490 / src/ui/tui/screen.ts:318 | V40 |
| `cur` | `projectOfRequest` | function | src/ui/routes/chat.ts:96 | says nothing |
| `.ib` `.gg` `.gl` `.nb` `.lno` `.gut` `.md` `.ln` `.seg` | `.icon-button` `.git-graph` `.state-dot` `.notebook` `.line-number` `.gutter` `.markdown` `.line-text` `.segmented` | CSS class | ui/src/styles (V59) | abbreviations |

### The fifty most frequent short identifiers (declarations: variables, parameters, bindings; counted with the TypeScript parser over 396 files)
| name | declared | read | usually stands for (top declared types; examples) | full name to use |
|---|---|---|---|---|
| `e` | 571 | 1976 | DOM `Event` 31, caught `unknown` 23, `Entry` 12, map value (agents.ts:444, outbox.ts:160) | `event`, `error`, `entry` |
| `p` | 433 | 2471 | `Project` 28, path `string` 13, props, callback item (routes/chat.ts:96, chart.ts:128) | `project`, `path`, `props` |
| `r` | 413 | 1698 | callback row/result/reply (agents.ts:663, blocks.ts:652) | `row`, `result`, `reply` |
| `f` | 390 | 1896 | `Feature` 66 + `Readonly<Feature>` 13, `Flow` 13, file (state.ts:687, repo.ts:217) | `feature`, `flow`, `file` |
| `m` | 347 | 1733 | `ChannelMsg` 25, `MarkAt` 10 (agents.ts:658, FeatureRun.tsx:25) | `message`, `mark` |
| `id` | 339 | 1984 | id `string` 140, `PaneId` 25 (claude.ts:239, useTabs.ts:88) | `<subject>Id` (`paneId`, `chatId`) |
| `s` | 329 | 1367 | `string` 41, `Spec` 30, `Size` 8 (agents.ts:234, chartedit.ts:31) | `text`, `spec`, `size` |
| `a` | 294 | 1112 | sort left 33, `SlipMsg` 16 (agents.ts:87, useSlipKeys.ts:12) | `left` (in a comparator), `slip` |
| `i` | 281 | 1307 | index (brain.ts:151) | exempt as index; else `index` |
| `n` | 280 | 1070 | `number` 54, count (agents.ts:86, useTextarea.ts:40) | `count`, `lineNumber` |
| `c` | 280 | 1274 | `Completion` 10, `HostComment` 7, char (agents.ts:634, editor/chat.ts:429) | `completion`, `comment`, `character` |
| `t` | 261 | 1157 | `Tree` 9, task, text, tab (agents.ts:232, Thought.tsx:8) | `tree`, `task`, `text`, `tab` |
| `x` | 250 | 1124 | `unknown` 33 (parsers), number 25 (agents.ts:793, chats.ts:199) | `value`; `x` only as a point field |
| `at` | 229 | 1242 | time (`number` 19), path/message id (`string` 12), position `V3`/`Spot`, `Resolved` (V23) | `<event>At`, `position`, `messageId`, `location` |
| `b` | 225 | 1100 | sort right 33, `Block` 14, `Box` 13 (blocks.ts:292) | `right`, `block`, `box` |
| `d` | 142 | 717 | deps bag, `Draft` 8, `Interaction` 8, `Json` 7, `Date` 5 (agents.ts:630, stats.ts:47) | `deps`, `draft`, `parsed`, `date` |
| `v` | 140 | 531 | `unknown` value 40 (useStored.ts:14, routes/repo.ts:17) | `value` |
| `l` | 128 | 451 | `Layout` 14, line, live (canvas.ts:58, usePanes.ts:208) | `layout`, `line` |
| `k` | 111 | 452 | key (inbox.ts:101, useEdits.ts:35) | `key` |
| `w` | 106 | 550 | width, a chat's watch entry (approvals.ts:178, useFloat.ts:11) | `width`, `watch` |
| `to` | 103 | 447 | target path/host/Object3D (copies.ts:232, secrets_migration.ts:122) | `target`, `destination`, `host` |
| `h` | 94 | 543 | height, `Holder` 8 (claude_trace.ts:233, useFloat.ts:11) | `height`, `holder` |
| `o` | 78 | 348 | object, options (claude_trace.ts:62, tui/chat.ts:56) | `object`, `options` |
| `y` | 66 | 506 | coordinate, year (release.ts:27, marks.ts:54) | point field only; `other` in release.ts |
| `q` | 65 | 208 | `Queue` 10, query (DataTable.tsx:168, useQueues.ts:82) | `queue`, `query` |
| `on` | 62 | 337 | boolean 25, trace listener (developer.ts:254, lobby.ts:463) | `isEnabled`, `onTrace` |
| `fn` | 54 | 91 | callback (changes.ts:469, GitGraph.tsx:24) | name the event: `onMessage`, `task` |
| `g` | 49 | 256 | canvas 2D context, `THREE.Group`, git (city.ts:521, useGit.ts:38) | `context2d`, `group`, `git` |
| `el` | 48 | 227 | element (browser.ts:211, useTextarea.ts:61) | `element` |
| `j` | 47 | 204 | inner index, `JobUpdate` 3 (developer.ts:496) | index exempt; `jobUpdate` |
| `_` | 45 | 45 | unused | exempt |
| `u` | 35 | 153 | URL, usage (antigravity.ts:307, usage.ts:16) | `url`, `usage` |
| `by` | 34 | 138 | decider, sort key (changes.ts:757, canvas.ts:85) | `decidedBy`, `sortKey` |
| `ev` | 27 | 96 | `TraceEvent` 19 (agents.ts:282, lobby.ts:633) | `traceEvent` |
| `ms` | 22 | 104 | milliseconds (aio.ts:45) | `delayMs`, `elapsedMs` |
| `z` | 22 | 94 | coordinate, `Zone` (PaneArea.tsx:357, world.ts:442) | point field only; `zone` |
| `of` | 21 | 155 | cache key (claude_cli.ts:89, claude_models.ts:103), grouping key (canvas.ts:103) | `cacheKey`, `groupKey` |
| `ok` | 17 | 247 | success boolean (flow.ts:130) | `isOk` / `passed` |
| `go` | 16 | 67 | action closure (PdfFile.tsx:128, usePalette.ts:36) | `navigate`, `submit` |
| `pr` | 14 | 132 | `FeaturePR` (copies.ts:140, ship.ts:432) | `mergeRequest` |
| `ws` | 13 | 52 | workspace / WebSocket (V39) | `workspace`, `socket` |
| `up` | 13 | 46 | pointer-up handler, cursor-up (SideGrip.tsx:16, tui/client.ts:210) | `onPointerUp`, `cursorUp` |
| `re` | 11 | 34 | `RegExp` (autoresearch.ts:74, redact.ts:493) | `pattern` |
| `me` | 11 | 57 | own bot id, own holder (conductor.ts:119, discord_chat.ts:578) | `ownId`, `ownHolder` |
| `xs` | 10 | 23 | list (cleanup.ts:34, stats.ts:160) | `values`, `findings` |
| `px` | 9 | 28 | pixels (chartedit.ts:9) | `pixels` |
| `ch` | 8 | 28 | character (cli.ts:356, tui/style.ts:152) | `character` |
| `ln` | 8 | 18 | line (flow.ts:139, notes.ts:25) | `line` |
| `rl` | 7 | 59 | RateLimit / readline (V40) | `rateLimit`, `lineEditor` |
| `i1` `i2` `j1` `j2` | 7 each | 20-26 | difflib opcode bounds (difflib.ts:87, undo.ts:326, browser.ts:195) | `oldStart`, `oldEnd`, `newStart`, `newEnd` |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| src/core/wire.ts:655 | `at` is unix seconds when the channel pushed the line | `type UnixSeconds = number` in wire.ts on every time field; name `pushed_at` |
| src/core/wire.ts:131 | a chat id is `""`, `web:<8hex>`, `vscode:<8hex>`, `<app>:<chat>`, `web:inbox`, `web:routines` | a template-literal `ChatId` type in wire.ts; `INBOX_CHAT` / `ROUTINES_CHAT` as its literal members |
| src/core/domain.ts:113-114 | `channel` is a feature's id or a chat's | `ChannelId = FeatureId \| ChatId` |
| src/brains/sessions.ts:2-3 | `who` is a role or `department:<name>` | `type AgentName = Role \| \`department:${string}\``; parameter `agentName` |
| src/memory/model.ts:42-46 | `role` may be `"human"`; `feature` is `""` in a chat; `gated` is a mode whose writes wait at the next gate | `role: Role \| "human"`; `feature: FeatureId \| null`; `gated` → `writesWaitForGate` |
| src/core/wire.ts:29-32 | `halted` holds the reason for halted, ship_failed or declined | field `stop_reason` |
| src/core/wire.ts:19 | `status: "gate"` means waiting at the change gate | value `"at_change_gate"` |
| src/core/domain.ts:90 | an `Image` may be a PDF | type `Attachment` |
| src/core/domain.ts:246-251 | a `Copy` is a session up to message `at`; null = all of it | `SessionFork { sessionId; upToMessageId: string \| null }` |
| src/orchestrator/state.ts:376-382 | `start` and `at` are epoch seconds: start and end | `startedAt`, `endedAt: UnixSeconds` |
| src/orchestrator/state.ts:89-104 | each `EventKind`'s payload fields | already `Payloads` (state.ts:120): the trailing comments repeat it and go |
| ui/src/types.ts:24-27, 78-81, 90 | "(= ALIASES / EFFORTS / INBOX_CHAT / ROUTINES_CHAT / CREW in src/…)": the copy must stay in step | the union in wire.ts and `satisfies` on the page's array (V6) |
| ui/src/jobrows.ts:15 | job times are unix seconds | `started?: UnixSeconds` |
| ui/src/blocks.ts:16 | `at` is the call's unix seconds | `calledAt: UnixSeconds` |
| ui/src/slipkeys.ts:6 | `at` is when the slip came up, in ms | `shownAtMs` |
| src/core/wire.ts:1040 | a mark's colour `c` is `#rrggbb`; positions are shares of width and height | `colour: HexColour`; `x_fraction`, `y_fraction` |
| src/core/domain.ts:616-617 | `cache_write_1h` is part of `cache_write`, not added to it | a line in docs/architecture/harness-loop.md, plus a test that sums `Usage` |
| src/core/flow.ts:24-25 | `STEPS` run in this order; `GATES` are where a human signs | `STEPS_IN_ORDER`, `HUMAN_GATES` |
| src/std/aio.ts:203 | the event stays set once set | class `Latch` |

## Performance candidates
| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| none | — | The vocabulary area found no run-time cost: renames, casing and file names change no executed work. The 227 extension-less imports in ui/src are resolved by Vite at build time, not at run time | — | — | — |

## Keep
- `src/core/wire.ts`: snake_case only (74 snake fields, 0 camel), types only, imported by the page with `import type`.
- UPPER_SNAKE constants (202 exported, 3 camel) and enum objects as `Name = { UPPER: "snake" } as const` with a same-named type (`Gate`, `By`, `EventKind`, state.ts:76-91).
- The name families: `asX(x: unknown)` parsers (12, e.g. domain.ts asRole), `newX(init)` factories (14), `xOf` pure queries (169), `Fake<Real>` twins (`FakeBrain`, `FakeHumans`, `FakeChatHumans`, `FakeGitHost`), `Record<Kind, …>` tables named by the concept (`SLIP`, `SEATS`, `PROVIDERS`, `REAL`).
- No `Async` suffix on the 588 async functions, and no `Manager`/`Helper`/`Util` class.
- Unit suffixes where they exist: `*_ms`, `*Ms`, `*_MS`, `*_s`, `*S` (`duration_ms` 47, `CALL_TIMEOUT_MS`, `poll_interval_s`, `idleS`).
- `test_` sentence test names and `<subject>.test.ts` files.
- Error kinds as classes with a hierarchy (`HostDown extends GitHostError`, `Unsupported` beside `BrainError`): keep the classes, rename only.
- Persisted values (`EventKind` values, logged `ChannelMsg` fields): every rename above keeps a read fallback so old logs replay.
