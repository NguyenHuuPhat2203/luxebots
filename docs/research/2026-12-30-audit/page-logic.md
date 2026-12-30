# Audit: page-logic (`ui/src/*.ts`, `ui/src/*.tsx`, 89 files, 11,305 lines)

## Summary
The pure-module/hook split works: most logic is pure, table-driven, and has node tests. Stale replies are dropped by `Latest`/`Loader`, and the stream is coalesced to one `setMsgs` per frame.
The hot path wastes most of its work. Every frame with a delta re-renders `App` and runs `chatView`, `jobRows`, `sentLines`, `notes` and `entries` over the whole transcript of every channel opened this session. `Markdown` then re-parses every prose line that is on screen, not just the live one.
Names are the weakest axis. One- and two-letter identifiers are the norm (`p`, `d`, `m`, `r`, `a`, `t`, `l`, `g`, `b`, `f`, `s`). Four unrelated `Box` types, two `ChatView`s, two `Sending`s, three `plain`s, and a `Pick` type that shadows TypeScript's own `Pick`.
Types are strict, but about 150 exported functions declare no return type. Hook contracts are inferred with `ReturnType<typeof useX>`, roles and feature states are bare `string`, and the `Run` item has no discriminant, so 23 `"rows" in m` probes stand in for one.
`App.tsx` is a 640-line god component, and four grab-bag modules (`dock.ts`, `feed.ts`, `types.ts`, `shared.tsx`) each have several reasons to change.
File names mix three styles (`pdfwords.ts`, `feedStream.ts`, `useFeed.ts`). Proposed rule: plain module `snake_case.ts` as in `src/`; a hook's file is named after the hook; a component is `PascalCase.tsx`.

## Scores
- naming: 1.5. One-letter names everywhere, the same name for unrelated concepts (`Box` ×4, `ChatView` ×2, `Sending` ×2, `plain` ×3, `Item` ×3, `Run` ×3), `Pick` shadows the TS utility, and file names don't follow one style.
- function shape: 2.5. Pure helpers are short. But `partsOf` is 165 lines, `jobRows` 120, `chatView` 40 with a splice loop, and the `App` body is about 560. Bare booleans: `openFile(at, loose = true)`, `open(l, id, front = true)`, `tokenPage(..., owner, classic)`, `address(input, own, anywhere)`.
- types: 2.5. `strict` is on and unions are used well in places. But about 150 exported functions have no return type, about 70 unchecked `as` (four `as never`, two `as unknown as`), role and state are `string` although `Role` exists, and `Run` has no discriminant.
- clean code: 2.5. Duplication: string truncation ×4, pluralisation ×6 beside `fmt.count`, `right`/`foot`/`holds`/`Box` copied, three feature-state tables that drift. Four bare `catch {}` and three ref-dance copies in `App`.
- architecture: 3.5. Layering is right (wire types only, pure modules under hooks). Against it: `App` composes and decides everything, module-level singletons do I/O at import (`useEdits`, `unsaved`, `useGit.pokes`, `useModels.held`), and `projects.ts` reaches into `office/`.
- OOP and SOLID: 3.0. `Loader`, `Latest` and the `Ports` of `sending.ts` are clean. But `Feed` is a 23-field fat interface passed whole, `deed()` is an if-chain beside the `TOOLS` table, and `useFeedStream` takes 17 functions.
- patterns: 3.5. Good policy tables (`SLIP`, `TOOLS`, `PANES`, `STAGE`, `makeHandlers`), Observer (`subscribe`), Ports/Adapter, a throttled loader. Feature state is split over three tables that already disagree.
- performance: 2.0. Per-frame work is O(total transcript): whole-array copies, filters, a sort, and Markdown re-parse of every unchanged line. One `App` render per frame, plus a `localStorage` read and a `matchMedia` call on each. Uncoalesced `own` messages, and `setInterval` polls that run in hidden tabs.

## Systematic problems
| Problem | Count | Examples | Rule that fixes all |
|---|---|---|---|
| One- or two-letter names for values with meaning (props `p`, slip `a`, message `m`, result `r`, layout `l`, deps `d`) | ≈600 bindings across all 89 files | `App.tsx:78` `p`; `feedStream.ts:27` `makeHandlers(d: Moves)`; `slips.ts:187` `slipWho = (a: SlipMsg, …)` | A name says what the value is (`props`, `slip`, `message`, `reply`, `layout`, `moves`). One-letter names only for an index or inside a one-expression lambda. |
| One name for unrelated concepts | 17 pairs or triples | `Box`: `float.ts:4`, `mermaid.ts:63`, `pdfparts.ts:4`, `types.ts:132` (a command box); `ChatView`: `feed.ts:290` vs `useChatView.ts:49`; `plain`: `md.ts:327`, `buffers.ts:27`, `flow.ts:40` | One concept, one name, one home. `Rect` lives once (geometry module); each other name gets the noun of its meaning (`CommandBox`, `ChatTranscriptView`, `ChatPaneView`, `inlineText`, `withLfEndings`, `unquoteLabel`). |
| No declared return type on exported functions and hooks | ≈150 (38 hooks, ≈80 arrows, ≈38 function declarations) | `useFeed.ts:30` (contract is `ReturnType<typeof useFeed>`); `blocks.ts:342` `clip`; `slips.ts:18` `slipId` | Every exported function declares its return type. A hook returns a named type written before it (`type Feed = {…}`), never `ReturnType<typeof …>`. |
| Unchecked casts of `input`/`data`, with the "one place that casts it" repeated | 9 cast sites for trace input alone; ≈70 `as` overall | `blocks.ts:67` `inp`; `feed.ts:34-36` `agentInput`/`taskInput`/`resultInput`; `jobrows.ts:189`, `dock.ts:266`, `pdftalk.ts:62` | One typed reader per wire shape, in one module (`trace_input.ts`), used everywhere; `as never`/`as unknown as` replaced by a type guard. |
| `Run` has no discriminant, so its type is probed structurally | 23 probes (`"rows" in m` / `"type" in e`) | `blocks.ts:111`, `feed.ts:323-324`, `jobrows.ts:105` | Add `type: "run"` to `Run` (`feed.ts:219`); branch on `item.type`. |
| Re-implemented helpers | truncation ×4, pluralisation ×6, `right`/`foot` ×2, `holds` ×2, `linesOf` ×2 with different meanings, `count` ×2 with different meanings | `jobrows.ts:61` `clip`, `chart.ts:50` `cut`, `slips.ts:209` `oneLine`; `changes.ts:46`, `jobrows.ts:314`, `blocks.ts:646` plurals; `pdfparts.ts:38-39` & `pdfwords.ts:89-90` | One home per rule: `fmt.ts` owns `truncate(text, max)` and `count`; a `rect.ts` owns `Rect`, `rightOf`, `bottomOf`, `contains`, `union`. |
| Hidden module-level mutable state, some of it doing I/O at import | 9 modules | `useEdits.ts:11-29` (scans `localStorage`, adds `pagehide` at import); `unsaved.ts:9-17`; `useGit.ts:15` `pokes` | State lives in an object created by the composition root (or a hook). Import has no side effect. |
| Comments are the only carrier of invariants (see "Knowledge held by comments") | ≈45 places | `chart.ts:235` remote images are a tracking leak; `overlay.ts:13` must close over nothing; `types.ts:24-91` mirrors of server constants | Each becomes a name, a type, a constant, a test or a line in `docs/architecture/web-ui.md`. |

## Findings
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| F1 | components/Log.tsx:217, components/Transcript.tsx:62, components/Markdown.tsx:229 (fed by `useChatView.ts:20`) | performance | H | Each frame with a delta re-renders `LogBody`. `Prose` is not memoised and `Markdown` calls `parse(p.text)` on every render, so every prose line in the open chat is re-parsed per frame, not only the live one. | `export default memo(Prose)` (the `m` objects keep identity until `merge` replaces them), and `useMemo(() => parse(text), [text])` in `Markdown`. |
| F2 | useFeed.ts:31, feed.ts:302-340 | performance/architecture | H | `msgs` is one flat array of every channel ever opened, never trimmed. `chatView` filters it 4× (`307`, `311`, `315`, `321`) on every frame, for one chat. | Keep `Record<channel, ChannelMsg[]>`. `applyBatch` copies only the touched channels; `chatView` reads `byChannel[selected]` plus the owned feature channels. |
| F3 | App.tsx:81 | performance/architecture | H | `useFeed` lives in `App`, so each flush (one per frame while streaming) re-renders `App` and every pane. `ChatPane`, `WorkPane` and `Middle` are not memoised, and `feed` is a new object each render (`useFeed.ts:106`). | Put the feed in a context/store with selectors (`useSyncExternalStore`). Panes subscribe to the slices they read; `App` renders on layout changes only. |
| F4 | App.tsx:109-110, App.tsx:65-68 | performance | M | `older("model")` and `older("effort")` run `localStorage.getItem` on every `App` render (the argument is evaluated even though only `useState`'s initialiser uses it). That is two synchronous storage reads per stream frame. | Pass a loader: `useStoredText("model-pick", () => legacyPick("model"))`, evaluated once. |
| F5 | usePanes.ts:32, usePanes.ts:97 | performance | L | `isNarrow` calls `matchMedia(NARROW)` on every `getSnapshot`, i.e. every render of `App` (every frame). | Create the `MediaQueryList` once at module level; `getSnapshot = () => narrowQuery.matches`. |
| F6 | feed.ts:67-68 | performance | M | `merge` copies the whole transcript (`prev.slice()`) per batch. | Follows from F2: copy only the touched channel's array. |
| F7 | feed.ts:156 | performance | M | `steps.set(m.parent, [...(steps.get(m.parent) ?? []), m])` copies the subagent's step list for each step: O(k²) per subagent, on every frame (inside `chatView`). | `const list = steps.get(parent) ?? []; list.push(step); steps.set(parent, list);`. |
| F8 | feed.ts:322-326 | performance | M | Each run and gate is slotted with `findIndex` + `splice` into `items`: O(items × runs) per frame. | Both lists are sorted by row id: merge them in one linear pass. |
| F9 | useFeed.ts:74 | performance | M | `notes` = filter + sort over every message on each frame. The new array defeats `memo(Bell)`, which then recomputes `bellRows` per frame. | Derive notes only from the feed channels (`byChannel[INBOX]`, `byChannel[ROUTINES]`) plus watchdog blockers kept in their own list, updated by the stream. |
| F10 | useChatView.ts:35-36, dock.ts:246-268 | performance | M | `sentLines` and `latestTodos` rescan all channels' messages each frame, and the history walk needs this only on Up/Down. | Read from the selected channel's array (F2). Compute `sentLines` lazily when the walk starts. |
| F11 | feedStream.ts:139-143 | performance | M | `job`, `turn`, `queue` and `delivered` (`own`/`heard`) call `setState` per message outside the coalescing. Each check update (every 500 ms per running job) is one more full `App` render. | Route every message through `coalesce` and apply the list moves inside `flushOf` in one batch. |
| F12 | shared.tsx:89-95 | performance/clean code | M | `usePoll` uses `setInterval`: it fires in hidden tabs, overlaps when a reply takes longer than the period, and restarts when `fn` changes identity. `components/Usage.tsx:23` already does it right with a chained timeout: a second convention. | One `usePoll(fn, ms)`: chain `setTimeout` after the reply, skip while `document.hidden`, keep `fn` in a ref. Delete the hand-rolled loop in `Usage.tsx`. |
| F13 | stage.ts:16-35, jobrows.ts:41-49, feed.ts:231 | patterns/clean code | H | Feature states live in three tables that already disagree. `STAGE.works` marks `new` and `shipping` as working; `jobrows.WORKING` lacks both, so the jobs panel and the task list differ for those states. | `STAGE` is the one table. Add `ended: true` to `deployed`/`declined`/`halted`, derive `WORKING` and `ENDED` from it, key it by a `FeatureState` union exported from `wire.ts`. |
| F14 | blocks.ts:213-221, tools.ts:21-70 | OOP/patterns | M | `deed()` is an if-chain over `view` that restates the `TOOLS` table; a new tool view needs an edit in two places. | Add a `deed` field to `Tool` (or a `Record<View, Deed>`); `deed = (tool) => DEED_OF_VIEW[toolInfo(tool)?.view] ?? "other"`. |
| F15 | feed.ts:219-227 | types | H | `Run` has no discriminant, so every consumer probes `"rows" in m` (23 sites, e.g. `blocks.ts:111`, `jobrows.ts:105`, `chats.ts:25`). | `type Run = { type: "run"; … }`; switch on `item.type`. |
| F16 | pdfwords.ts:18 (imported by components/PdfPicker.tsx:18) | naming/types | H | `export type Pick` shadows TypeScript's built-in `Pick<T, K>` in every module that imports it. | Rename to `PdfSelection`. |
| F17 | float.ts:4, mermaid.ts:63, pdfparts.ts:4, types.ts:132 | naming/duplication | M | Three identical `Box` geometry types plus a fourth `Box` meaning a step-by-step command box. | One `Rect` in a geometry module; `types.ts` `Box` → `CommandBox`. |
| F18 | feed.ts:290, useChatView.ts:49 | naming | M | Two exported `ChatView` types with different shapes (the transcript reading vs the pane's view). `jobrows.ts:8` imports one, components the other. | `feed.ts` → `TranscriptView`; `useChatView.ts` → `ChatPaneView` (declared, not `ReturnType`). |
| F19 | api.ts:68, useSending.ts:114 | naming | M | `Sending` names both how a line is sent (`{kind, id, about}`) and the hook's return. | `api.ts` → `DeliveryMode`; `useSending.ts` → `MessageActions`. |
| F20 | useFeed.ts:30-133, useFeed.ts:133 | OOP/types | M | `Feed` is a 23-field object whose type is `ReturnType<typeof useFeed>`, passed whole to `useChatView`, `WorkPane` and `OfficePane` (fat interface, inferred contract). | Declare `type Feed` explicitly and split it into the ports consumers need (`TranscriptSource`, `SlipSource`, `TurnState`…). Consumers take `Pick<…>` as `useSlipDock.ts:15` already does. |
| F21 | feedStream.ts:114-176 | function shape | M | `useFeedStream` takes an intersection of four types with 17 functions, destructures them by hand and lists 17 deps, and requires them all to be "stable". | Pass two objects (`moves`, `resync`) and hold them in a ref updated each render: no stability rule, no 17-item dependency list. |
| F22 | App.tsx:78-640 | architecture/SOLID | H | `App` owns nav, panes, tabs, settings sheet, Git pane tab, open files per chat, file finder, PDF talk wiring, office toggle, approval POST and the flows POST. It is a 640-line component with several reasons to change. | Extract `useGitPaneState`, `useSettingsSheet`, `useComposerPick` and `useMiddleTabs` hooks, plus a `panes.tsx` body table. `App` composes only. |
| F23 | App.tsx:157-162, 220-227, 302-309 | clean code | M | The "latest function in a ref" dance is copied three times, because `useCtrlKey` re-registers when `fn` changes. `useDismiss` (`shared.tsx:67`) already solves it internally. | Make `useCtrlKey` keep `fn` in a ref like `useDismiss`; pass plain functions; delete the three refs. |
| F24 | App.tsx:222 | clean code/architecture | M | Ctrl+W closes a tab by `document.getElementById("mclose-${active}")?.click()`: coupling to a DOM id, and the unsaved-check lives in another component's click handler. | Expose `tabs.requestClose(id)` that runs the same unsaved check; call it directly. |
| F25 | App.tsx:204 | clean code | L | `setSpot({ ...at })` relies on a new object identity to re-trigger a scroll to the same line (temporal trick hidden in a spread). | `setSpot({ ...at, seq: seq + 1 })` with a named field the consumer watches. |
| F26 | useSlipKeys.ts:15 | clean code | M | Writes a ref and reads `Date.now()` during render. A render React discards still moves the 500 ms guard's start time. | Move `seeSlip` into a `useEffect` keyed by the slip id (or a `useState` initialiser keyed by id). |
| F27 | useEdits.ts:11-29, unsaved.ts:9-17 | architecture | M | Import-time I/O: both scan all `localStorage` keys and register a `pagehide` listener when the module is first imported. Corrupt entries are dropped silently (`useEdits.ts:19` `catch {}`). | Create the stores in one `restoreDrafts()` called by `main.tsx`; report a corrupt entry with a named function. |
| F28 | useEdits.ts:43 | performance | L | The undo stack keeps every whole `Spec`/marks copy with no cap. | Cap at a named `MAX_UNDO` (e.g. 100) and drop the oldest. |
| F29 | plotly.ts:18, mermaid.ts:121, mermaid.ts:135 | performance | L | Module caches `specs`, `sources` and `kept` grow without bound for the life of the page. | A small bounded LRU (`MAX_CACHED_FIGURES`) or a `WeakRef` cache. |
| F30 | useGit.ts:15 | architecture | L | A module-level `pokes` set links every `useGit` instance through hidden global state. | Lift into a `GitRefresh` object provided by context, or a `subscribe` channel on the feed. |
| F31 | chart.ts:235-238 | security/knowledge | M | A security rule (a web image in a chart's layout would tell its server the chart was viewed) exists only as a comment on a filter expression. | Name it `withoutRemoteImages(layout)` and test that a remote `source` is dropped. |
| F32 | mermaid.ts:70 | security/knowledge | M | `host.innerHTML = svg` is safe only because `securityLevel: "strict"` is set at line 14; the link is a comment. | Assign `const MERMAID_SECURITY = "strict"` and assert it next to the `innerHTML` write (or parse with `DOMParser` as `asPicture` already does). |
| F33 | overlay.ts:15 | architecture | M | `overlay()` is sent into a foreign page as text and must not close over anything in its module. Only a comment guards this; one import or helper breaks it at runtime in the guest page only. | A test that runs `new Function(`(${overlay})()`)` in a DOM without the module, plus a header line in `docs/architecture/web-ui.md`. |
| F34 | overlay.ts:47-58 | performance | L | A `requestAnimationFrame` loop calls `getBoundingClientRect` for every mark on every frame while marks exist, for the life of the guest page. | Redraw on `scroll`/`resize` (capture) and a `ResizeObserver`/`MutationObserver`; stop the loop. |
| F35 | types.ts:24-91, feed.ts:281, models.ts:8 | architecture/knowledge | M | Server constants are copied by hand with "= X in src/..." comments: `ALIASES`, `EFFORTS`, `CACHES`, `APPROVALS`, `INBOX`, `ROUTINES`, `MAILBOX_NAMES`, `CREW`, `PENDING_HEAD`, `DEFAULTS`. They drift silently. | Import them from `src/core/domain.ts` (pure, no Node). Where that is not possible, one `tests/ui/mirrors.test.ts` asserts each copy equals its source. |
| F36 | types.ts:1-132 | naming/SOLID | M | `types.ts` holds runtime constants (roles, efforts, approvals, Settings tabs, command tables), not types. | Split: `roles.ts`, `settings_tabs.ts`, `commands_ui.ts`; the remaining types go where they are used. |
| F37 | dock.ts:19-313 | SOLID | M | `dock.ts` holds turns, the follow-up queue, sent lines, todos, the clock, the context meter and `repoName` (imported by `projects.ts:2`): five reasons to change. | Split into `turns.ts`, `follow_up_queue.ts`, `status_line.ts`; `repoName` goes to `fmt.ts`. |
| F38 | feed.ts:1-520 | SOLID | M | `feed.ts` holds the transcript merge, subagent reading, feature runs, the chat view, bell rows, acked storage parsing and `diffStat`. | Split into `transcript.ts` (merge, applyBatch, withHistory), `subagents.ts`, `chat_view.ts`, `bell_rows.ts`. |
| F39 | shared.tsx:1-262 | naming/SOLID | M | `shared.tsx` is a grab-bag: theme, linkify, `ago`, dismissal, polling, resource fetch, a component (`TabStatus`), lock, command runner, tablist and menu keys. | One file per hook (`usePoll.ts`, `useResource.ts`, `useDismiss.ts`, `useTablist.ts`, `useMenuKeys.ts`, `useRun.ts`), `theme.ts`, `components/TabStatus.tsx`. |
| F40 | jobrows.ts:61, chart.ts:50, slips.ts:209 | clean code | L | String truncation with "…" written three times (plus `pdftalk.ts:110`). | `fmt.truncate(text, max)`. |
| F41 | changes.ts:46, jobrows.ts:314, blocks.ts:646, chart.ts:146, pointing.ts:29 | clean code | L | Pluralisation re-implemented beside `fmt.count` (`fmt.ts:17`). | Use `count(n, "line")` etc.; for "1 point" use `count`. |
| F42 | md.ts:324, fmt.ts:17 | naming | L | Two functions named `count`: one counts occurrences, one pluralises. | `md.ts` → `occurrences(text, char)`. |
| F43 | blocks.ts:334, pdfparts.ts:145, files.ts:72 | naming/duplication | L | `linesOf` means "split text" in `blocks.ts` and "group PDF runs into lines" in `pdfparts.ts`. `files.rowsOf` re-implements `blocks.linesOf`. | `blocks.linesOf` → `splitLines`, reused by `files.rowsOf`; `pdfparts.linesOf` → `textLinesOf`. |
| F44 | pdfparts.ts:246-410 | function shape | M | `partsOf` is 165 lines with nested closures and about 25 unnamed thresholds (`0.6`, `0.065`, `0.95`, `40`, `36`, `24`, `14`, `1500`). | Split into `captionedFigures`, `framedDrawings`, `mergedFormulas`, `turnedText`; thresholds become named constants (`FIGURE_MIN_W_PT`, `PAGE_HEADER_SHARE`…). |
| F45 | pdfparts.ts:370-398 | performance | L | The formula-merge loop restarts from scratch after each merge (`break` + `again`), O(n³) on dense pages, and runs on the main thread. | A union-find over neighbour pairs computed once, or run `read()` in pdf.js's worker side. |
| F46 | pdfparts.ts:219-223, 232 | performance | L | `sorted.slice(i + 1).find(...)` per line, and `Math.max(...b.map(right))` inside `findLast` per candidate block: O(n²) allocations per page. | Keep a running `right` per block; scan forward with an index, no slice. |
| F47 | md.ts:282, 289, 292 | performance | L | `s.slice(i)` per `<` or `h` character and `closeOf`/`codeEnd` scans to the end for each unmatched opener: quadratic on long lines. This matters because the live line is re-parsed every frame. | Use sticky regexes with `lastIndex = i`; remember "no closer after j" per delimiter. |
| F48 | useTabs.ts:37, 47, 60, 83 | clean code | L | The buffer key `${key}|${file}` is built in four places. | `const bufferKey = (tabKey, file) => …` in `tabs.ts`, used everywhere (and by `App.tsx:402`). |
| F49 | lines.ts:19, dock.ts:97 | naming | L | `Kind = RoutineKind` and `Pause = QueuePause` are aliases, which the standards forbid. | Use the wire names directly. |
| F50 | lines.ts:1-49 | naming | L | `lines.ts` holds the Settings forms' command builders; "lines" also names `Lines` in `feedStream.ts:77` and the server's `Lines`. | Rename to `command_lines.ts`. |
| F51 | feedStream.ts:13 | naming | L | `Route = "line" \| "heard" \| "own"`: the values say nothing without the comment. | `"transcript" \| "listenersOnly" \| "listOnly"`. |
| F52 | feedStream.ts:141, stream.ts:17 | types | L | `handlers[m.type] as (m: ChannelMsg) => Route` and `JSON.parse(...) as ChannelMsg` are unchecked. | A typed `dispatch<K>(message: Extract<…, {type: K}>)` helper; `parseChannelMessage` checks `type` is a known key. |
| F53 | plotly.ts:54-55, pdf.ts:118, pdfparts.ts:125, overlay.ts:16 | types | L | `as never` ×3 and `as unknown as` ×2. | Type the Plotly arguments with its `Data`/`Layout` types; a guard `isNumberArray` for `transform`. |
| F54 | chats.ts:11, dock.ts:294, feed.ts:337, jobrows.ts:239, slips.ts:94, slips.ts:188 | types/clean code | M | `"software-engineer"` is repeated as a literal; roles are `string` everywhere although `Role` exists (`types.ts:3`). | `export const DEVELOPER: Role` in `roles.ts`, used everywhere; type `role: Role` in `Standing`, `JobRow`, `STAGE`. |
| F55 | tabs.ts:92, blocks.ts:390 | clean code | L | `catch {}` swallows a parse failure with no name saying why that is fine. | `parseJsonOr(raw, fallback)` in one place, used by `tabs.readTabs`, `float.readBox`, `feed.readAcked`, `panes.parse`. |
| F56 | api.ts:45 | clean code | L | `call`'s catch-all turns any exception (also a bug in a caller-supplied `get`) into "The server did not answer.". | Catch only `TypeError` from `fetch`/abort; rethrow the rest. |
| F57 | useImages.ts:53-56 | clean code | L | `clear` subtracts the `images.length` captured at render: a send right after an `add` resolved in the same tick leaves `held` too high. | `setImages((cur) => { held.current -= cur.length; return []; })`. |
| F58 | projects.ts:3 | architecture | L | A page-logic module imports `office/colors.ts` for `hash`. | Move `hash` to a shared pure module (`fmt.ts` or `hash.ts`); office imports it. |
| F59 | feedStream.ts:100 | performance | L | Any batch with a non-trace message (every `human`/`notify` line, every `state`) triggers `GET /api/features`. | Refresh only on `state`/`decision`/`reset`/`result`, debounced like `refreshSoon`. |
| F60 | api.ts:20-25 | performance | L | `quiet` polls every 20 ms on a project switch (up to `HOLD_MS` = 800). | Resolve on the counter reaching zero via a promise that `call` settles; keep `most` as the timeout. |

## Renames
Exported = used outside its file (components, blocks, office or tests). File renames apply the rule: plain module `snake_case.ts`; a file whose export is one React hook is named after it; a component is `PascalCase.tsx`. Each rename carries its `tests/ui/<subject>.test.ts` along.

| old | new | kind | where | why |
|---|---|---|---|---|
| `pdfwords.ts` | `pdf_words.ts` | file | ui/src | one rule with `src/` |
| `pdfparts.ts` | `pdf_layout.ts` | file | ui/src | it reads the page's layout (parts) |
| `pdftalk.ts` | `pdf_questions.ts` | file | ui/src | holds the questions asked in a PDF |
| `pdf.ts` | `pdf_reader.ts` | file | ui/src | loader + page reading |
| `chartedit.ts` | `chart_edits.ts` | file | ui/src | rule |
| `chartparts.ts` | `chart_hit_test.ts` | file | ui/src | finds the part under the pointer |
| `jobrows.ts` | `job_rows.ts` | file | ui/src | rule |
| `slipkeys.ts` | `slip_key_guard.ts` | file | ui/src | holds the half-second guard state |
| `feedStream.ts` | `useFeedStream.ts` + `stream_routes.ts` | file | ui/src | hook named after itself; `makeHandlers` is pure |
| `stream.ts` | `event_stream.ts` | file | ui/src | the SSE connection and coalescing |
| `md.ts` | `markdown.ts` | file | ui/src | no abbreviation |
| `fmt.ts` | `format.ts` | file | ui/src | no abbreviation |
| `flow.ts` | `mermaid_flowchart.ts` | file | ui/src | "flow" is also the feature flow |
| `mermaid.ts` | `mermaid_loader.ts` + `useMermaid.ts` | file | ui/src | holds three hooks besides the loader |
| `lines.ts` | `command_lines.ts` | file | ui/src | F50 |
| `types.ts` | `roles.ts`, `settings_tabs.ts`, `ui_commands.ts` | file | ui/src | holds constants, not types (F36) |
| `shared.tsx` | `usePoll.ts`, `useResource.ts`, `useDismiss.ts`, `useTablist.ts`, `useMenuKeys.ts`, `useRun.ts`, `theme.ts`, `linkify.tsx`, `components/TabStatus.tsx` | file | ui/src | grab-bag (F39) |
| `dock.ts` | `turns.ts`, `follow_up_queue.ts`, `status_line.ts` | file | ui/src | F37 |
| `feed.ts` | `transcript.ts`, `subagents.ts`, `chat_view.ts`, `bell_rows.ts` | file | ui/src | F38 |
| `stage.ts` | `feature_stage.ts` | file | ui/src | which stage |
| `git.ts` | `git_hosts.ts` | file | ui/src | holds the host table and token page |
| `graph.ts` | `git_graph.ts` | file | ui/src | which graph |
| `files.ts` | `file_tree.ts` | file | ui/src | holds the tree and file search |
| `page.ts` | `page_export.ts` | file | ui/src | makes one HTML file |
| `preview.ts` | `preview_address.ts` | file | ui/src | holds address rules |
| `pointing.ts` | `page_part_notes.ts` | file | ui/src | holds notes on page parts |
| `overlay.ts` | `page_overlay.ts` | file | ui/src | runs inside the guest page |
| `ask.ts` | `ask_text.ts` | file | ui/src | builds the message text |
| `float.ts` | `floating_window.ts` | file | ui/src | its subject |
| `table.ts` | `table_page.ts` | file | ui/src | paging of a data table |
| `usage.ts` | `machine_usage.ts` | file | ui/src | its subject |
| `memory.ts` | `memory_note.ts` | file | ui/src | reads one memory note |
| `marks.ts` | `picture_marks.ts` | file | ui/src | "marks" also means steer marks |
| `canvas.ts` | `canvas_view.ts` | file | ui/src | stacks and zoom |
| `changes.ts` | `change_view.ts` | file | ui/src | holds the Changes pane's logic and `Loader` |
| `cites.ts` | `pdf_citations.ts` | file | ui/src | its subject |
| `tools.ts` | `tool_table.ts` | file | ui/src | the `TOOLS` table |
| `buffers.ts` | `editor_buffers.ts` | file | ui/src | Monaco buffers |
| `unsaved.ts` | `unsaved_text.ts` | file | ui/src | its subject |
| `compose.ts` | `composer.ts` | file | ui/src | the composer's rules |
| `alerts.ts` | `desktop_alerts.ts` | file | ui/src | which alerts |
| `models.ts` | `model_pick.ts` | file | ui/src | what a pick means |
| `projects.ts` | `project_tile.ts` | file | ui/src | the rail's tile |
| `steer.ts` | `steer_marks.ts` | file | ui/src | holds `Marks` |
| `sending.ts` | `send_protocol.ts` | file | ui/src | the protocol behind `useSending` |
| `chats.ts` | `chat_list.ts` | file | ui/src | the task list |
| `panes.ts` | `pane_layout.ts` | file | ui/src | the layout tree |
| `tabs.ts` | `middle_tabs.ts` | file | ui/src | which tabs |
| `Pick` | `PdfSelection` | type (exported) | pdfwords.ts:18 | shadows TS `Pick` |
| `Box` | `Rect` (one home) | type (exported) | float.ts:4, mermaid.ts:63, pdfparts.ts:4 | three copies |
| `Box` | `CommandBox` | type (exported) | types.ts:132 | not geometry |
| `BOXES` | `COMMAND_BOXES` | variable (exported) | types.ts:131 | same |
| `ChatView` | `TranscriptView` | type (exported) | feed.ts:290 | clashes with useChatView's |
| `ChatView` | `ChatPaneView` | type (exported) | useChatView.ts:49 | clash; declare it |
| `chatView` | `readTranscriptView` | function (exported) | feed.ts:302 | verb |
| `Sending` | `DeliveryMode` | type (exported) | api.ts:68 | clash |
| `Sending` | `MessageActions` | type (exported) | useSending.ts:114 | clash |
| `Item` | `TranscriptItem` | type (exported) | feed.ts:283 | clashes with md `Item`, flow `Item` |
| `Item` | `ListItem` | type (exported) | md.ts:15 | same |
| `Item` | `FlowLine` | type | flow.ts:7 | same |
| `Run` | `AgentRun` | type (exported) | feed.ts:219 | clashes with pdfparts `Run`, shared `Run` |
| `Run` | `PdfTextRun` | type (exported) | pdfparts.ts:19 | same |
| `Run` | `CommandRunner` | type (exported) | shared.tsx:262 | same |
| `Block` | `MarkdownBlock` | type (exported) | md.ts:16 | clashes with blocks.ts `Block` |
| `Block` | `ToolBlock` | type (exported) | blocks.ts:17 | same |
| `DiffLine` | `NoteDiffLine` | type (exported) | memory.ts:14 | clashes with blocks.ts `DiffLine` |
| `DiffLine.k`, `.t` | `kind`, `text` | field (exported) | blocks.ts:480 | one-letter fields |
| `Note` | `BellNote` | type (exported) | feed.ts:204 | clashes with canvas `Note` |
| `Note` | `FigureNote` | type (exported) | canvas.ts:103 | same |
| `Spot` | `FileSpot` | type (exported) | files.ts:79 | clashes with canvas `Spot` |
| `Spot` | `PicturePoint` | type (exported) | canvas.ts:40 | same |
| `View` | `ToolView` | type (exported) | tools.ts:4 | clashes with tabs `View` |
| `View` | `MiddleView` | type (exported) | tabs.ts:6 | same |
| `Tab` | `SettingsTab` | type (exported) | types.ts:95 | App imports tabs' `Tab as MiddleTab` to cope |
| `Tab` | `MiddleTab` | type (exported) | tabs.ts:12 | same |
| `Choice` | `SlipChoice` | type (exported) | slips.ts:248 | clashes with pdfwords `Choice` |
| `Choice` | `PdfQuestionTarget` | type (exported) | pdfwords.ts:21 | same |
| `Mark` | `MarkedSpot` | type (exported) | ask.ts:7 | clashes with pdfwords `Mark` |
| `Line` | `GraphLine` | type (exported) | graph.ts:9 | clashes with pdfparts `Line` |
| `plain` | `inlineText` | function (exported) | md.ts:327 | three meanings |
| `plain` | `withLfEndings` | function (exported) | buffers.ts:27 | same |
| `plain` | `unquoteLabel` | function | flow.ts:40 | same |
| `count` | `occurrences` | function | md.ts:324 | clashes with fmt `count` |
| `linesOf` | `splitLines` | function (exported) | blocks.ts:334 | clashes with pdfparts |
| `linesOf` | `textLinesOf` | function | pdfparts.ts:145 | same |
| `clip` | `truncate` (move to fmt) | function | jobrows.ts:61 | clashes with blocks `clip` |
| `cut` | `truncate` | function | chart.ts:50 | duplicate |
| `clip` | `clipRows` | function (exported) | blocks.ts:342 | says what is clipped |
| `shown` | `dockedSlips` | function (exported) | slips.ts:54 | "shown" has four meanings |
| `shown` | `valueText` | function | chart.ts:48 | same |
| `shown` | `bestOutput` | function | notebook.ts:26 | same |
| `inp` | `traceInput` | function (exported) | blocks.ts:67 | abbreviation |
| `fmtDur` | `formatDuration` | function (exported) | blocks.ts:351 | abbreviation |
| `fmtBytes` | `formatBytes` | function (exported) | blocks.ts:704 | abbreviation |
| `deed` | `stepKindOf` | function | blocks.ts:213 | says what it returns |
| `made` | `createdBlocks` | variable | blocks.ts:114 | meaning |
| `sameBlock` | `blockLooksSame` | function (exported) | blocks.ts:277 | predicate reads as a sentence |
| `rowIndex` | `entryIndexByRowId` | function (exported) | blocks.ts:316 | says the key |
| `taskRow` | `subagentRow` | function (exported) | blocks.ts:577 | it is a subagent's |
| `merge` | `mergeLiveBatch` | function (exported) | feed.ts:67 | which merge |
| `resets` | `resetChannels` | function (exported) | feed.ts:115 | noun of what it returns |
| `again` | `isRepeatedChangeSlip` | variable | feed.ts:124 | predicate |
| `SKIP` | `NOT_RUN_LINES` | variable | feed.ts:228 | what is skipped |
| `ENDED` | (derive from `STAGE`) | variable | feed.ts:231 | F13 |
| `fids` | `ownedFeatureIds` | variable | feed.ts:309, useChatView.ts:18 | abbreviation |
| `latestTool` | `openStepOf` | function (exported) | feed.ts:176 | returns the step without a result |
| `ack` | `withAcked` | function (exported) | feed.ts:375 | returns a list |
| `p` | `props` | parameter | App.tsx:78 (and every component) | one letter |
| `d` | `moves` / `lines` | parameter | feedStream.ts:27, 88 | one letter |
| `es` | `source` | variable | stream.ts:11 | abbreviation |
| `raf` | `frameRequest` | variable | stream.ts:29 | abbreviation |
| `go` | `flushPending` | variable | stream.ts:31 | says what it does |
| `hide` | `rescheduleWhenHidden` | variable | stream.ts:43 | says what it does |
| `coalesce` | `perFrameBatcher` | function (exported) | stream.ts:24 | noun of what it returns |
| `Route` | `MessageRoute` | type (exported) | feedStream.ts:13 | clashes with server `Route` |
| `Lines` | `TranscriptSinks` | type (exported) | feedStream.ts:77 | clashes with server `Lines` |
| `rl` | `rateLimitLine` | variable | feedStream.ts:95 | abbreviation |
| `own` / `line` | `listOnly` / `toTranscript` | variable | feedStream.ts:30-31 | F51 |
| `latest` | `latestMessages` | variable | useFeed.ts:51 | meaning |
| `loaded` | `channelsWithHistory` | variable | useFeed.ts:53 | meaning |
| `a` | `slip` | parameter | slips.ts (≈20 sites), chats.ts, feed.ts:389 | one letter, legacy "ask" |
| `m` | `message` | parameter | feed.ts, blocks.ts, dock.ts, jobrows.ts (≈150 sites) | one letter outside one-expression lambdas |
| `r` | `reply` | variable | useLists.ts, App.tsx, useSending.ts, sending.ts (≈40) | one letter |
| `t` | `turns` | parameter | dock.ts:33-85 | one letter |
| `l` | `layout` | parameter | panes.ts:132-287 | one letter |
| `g` | `group` | parameter | panes.ts:88-196 | one letter |
| `c` | `child` | variable | panes.ts:68 | one letter |
| `f` | `feature` / `figure` | parameter | feed.ts:269, canvas.ts:12 | ambiguous |
| `s` | `spec` | parameter | chartedit.ts (≈40) | one letter |
| `el` | `plotElement` | parameter | chartparts.ts (≈20) | which element |
| `n` | `pageNumber` | parameter | pdf.ts:60, 75, 145 | one letter |
| `of` | `pageReadings` | variable | pdf.ts:61 | `of` is a keyword-like word |
| `a` | `options` | parameter | useSending.ts:27 | one letter |
| `older` | `legacyPick` | function | App.tsx:65 | says what it reads |
| `seen` | `chatPaneLayout` | variable | App.tsx:329 | not a set of seen things |
| `stands` | `chatStandings` | variable | App.tsx:278 | meaning |
| `talk` | `pdfQuestionContext` | variable | App.tsx:372 | meaning |
| `body` | `paneBodies` | variable | App.tsx:450 | meaning |
| `middle` | `middleTabBody` | variable | App.tsx:383 | function, says what it builds |
| `gone` | `hiddenSettingsTabs` | variable | App.tsx:265 | meaning |
| `canTool` / `tools` | `toolsToggleAllowed` / `toolsToggle` | variable | App.tsx:297-301 | meaning |
| `Moves`, `Resync` | `ListMoves`, `ListResync` | type (exported) | feedStream.ts:16, 105 | which lists |
| `change` | `updateTurns` | variable | useLists.ts:107 | verb + object |
| `at` | `queueClockByChat` | variable | useLists.ts:87 | meaning |
| `seed`, `resync`, `begin`, `abort` | `seedTurns`, `resyncTurns`, `beginTurn`, `abortTurn` | function (exported) | dock.ts:50-85 | say the object |
| `reached` | `markSteerReached` | function (exported) | dock.ts:172 | verb |
| `taking`, `released` | `markWithdrawing`, `markWithdrawFailed` | function (exported) | dock.ts:183-186 | verbs |
| `clock` | `minutesSeconds` | function (exported) | dock.ts:278 | says the format |
| `Ended` | `TurnEnd` | type (exported) | dock.ts:21 | noun |
| `When.n` | `When.count` | field (exported) | lines.ts:25 | one letter |
| `When.every` value `"every"` | `"interval"` | field value | lines.ts:22 | field named like its value |
| `Kind` | (use `RoutineKind`) | type (exported) | lines.ts:19 | alias |
| `Pause` | (use `QueuePause`) | type (exported) | dock.ts:97 | alias |
| `own` (deps) | `listOnly` | function | feedStream.ts:31 | F51 |
| `WORKING` | (derive from `STAGE`) | variable | jobrows.ts:41 | F13 |
| `cap` | `capRows` | function (exported) | jobrows.ts:299 | verb |
| `jobs` | `panelJobs` | function (exported) | jobrows.ts:271 | noun clash with `jobs` state |
| `Checks` | `JobsByKey` | type (exported) | jobrows.ts:373 | they are jobs |
| `stepOf` | `stepRow` | function | jobrows.ts:66 | returns a row |
| `seeSlip`, `claimAnswer` | `trackFrontSlip`, `claimKeyAnswer` | function (exported) | slipkeys.ts:11, 18 | meaning |
| `NO_SLIP` | `NO_KEY_GUARD` | variable (exported) | slipkeys.ts:8 | meaning |
| `held` | `cachedModels` | variable | useModels.ts:6 | meaning |
| `pokes` | `gitReloaders` | variable | useGit.ts:15 | meaning |
| `kept` | `unsavedFigureEdits` | variable | useEdits.ts:11 | meaning |
| `drawn` (reducer) | `forceRender` | variable | useEdits.ts:34 | meaning |
| `MOST` | `MAX_SAVED_EDIT_CHARS` | variable | useEdits.ts:13 | unit and subject |
| `LATER` | `SAVE_DELAY_MS` | variable | unsaved.ts:7 | unit |
| `told` | `notifyWatchers` | function | unsaved.ts:36 | verb |
| `TYPING` | `REDRAW_DELAY_MS` | variable | mermaid.ts:166 | unit |
| `kept` / `sources` | `drawnByUrl` / `sourceByUrl` | variable | mermaid.ts:121, 135 | meaning |
| `said` | `errorText` | function | mermaid.ts:147 | meaning |
| `specs` | `specByUrl` | variable | plotly.ts:18 | key |
| `P` | `plotlyLib` | variable | plotly.ts:51 | one letter |
| `num` | `numberOr` | function | plotly.ts:43 | says the fallback |
| `SIDE` | `QUESTION_PICTURE_MAX_PX` | variable | pdf.ts:185 | clashes with float's `SIDE` |
| `MOST_PIXELS` | `MAX_CANVAS_PIXELS` | variable | pdf.ts:125 | meaning |
| `EXTRAS` | `PDFJS_ASSETS_URL` | variable | pdf.ts:32 | meaning |
| `SIDE` | `TASK_LIST_WIDTH` | variable (exported) | float.ts:39 | meaning |
| `TOP`, `EDGE` | `TOP_BAR_PX`, `WINDOW_MARGIN_PX` | variable | float.ts:8-9 | unit |
| `OWN` | `LANES_KEPT_APART` | variable | graph.ts:6 | meaning |
| `room` | `lanesRoomPerRow` | function (exported) | graph.ts:58 | meaning |
| `TOOLS` | `TOOLS_SHARE` | variable | panes.ts:47 | clashes with tools.ts `TOOLS` |
| `EDGE` | `EDGE_PANE_SHARE` | variable | panes.ts:45 | meaning |
| `read` | `readTree` | function | panes.ts:294 | which read |
| `parse` | `parseLayout` | function (exported) | panes.ts:324 | clashes with md `parse` |
| `parse` | `parseMarkdown` | function (exported) | md.ts:36 | same |
| `open`, `close`, `move`, `even` | `openPane`, `closePane`, `movePane`, `evenSplit` | function (exported) | panes.ts:168-240 | usePanes renames them on import already |
| `AS_WHOLE` / `AS_CHANNEL` | `WHOLE_PAGE_PANES` / `CHANNEL_PAGE_PANES` | variable | usePanes.ts:40, 47 | meaning |
| `apiOf` | `panesApi` | function | usePanes.ts:174 | noun |
| `NEAR` | `HIT_RADIUS_PX` | variable | chartparts.ts:62 | unit |
| `rule` / `frame` | `axisRule` / `frameOfAxes` | function | chartparts.ts:66, 82 | meaning |
| `lay` | `withLayout` | function | chartedit.ts:20 | verb |
| `lined` / `pxLined` | `valueAtPixel` / `pixelOfValue` | function | chartedit.ts:142-143 | meaning |
| `spot` | `pathSafeValue` | function | chartedit.ts:144 | meaning |
| `obj` / `list` | `asObject` / `asObjectList` | function | chartedit.ts:15-17 | verb |
| `ranged`, `scaled`, `marked`, `hidden` | `withAxisRange`, `withAxisScale`, `withMark`, `withTraceHidden` | function (exported) | chartedit.ts | one convention for "spec with change" |
| `r` | `round2` | function | marks.ts:59 | one letter |
| `begun`, `grown`, `slight`, `shifted` | `startMark`, `extendMark`, `isAccidentalMark`, `moveMark` | function (exported) | marks.ts:33-57 | verbs, predicate reads as one |
| `ids` | `nextMermaidId` | variable | mermaid.ts:110 | meaning |
| `chain` | `readChainLine` | function | flow.ts:92 | verb |
| `SAID` | `LABELLED_ARROWS` | variable | flow.ts:33 | meaning |
| `named`, `added`, `joined`, `rewired`, `without`, `filled` | `withNodeText`, `withNode`, `withEdge`, `withEdgeChanged`, `withoutNode`, `withNodeFill` | function (exported) | flow.ts:218-283 | one convention |
| `gather` | `joinDrafts` | function (exported) | dock.ts:223 | verb |
| `PAGE` | `COMMITS_PER_PAGE` / `ROWS_PER_PAGE` | variable (exported) | useGit.ts:10, table.ts:4 | clash, unit |
| `WIDE` | `MAX_COLUMNS` | variable (exported) | table.ts:6 | meaning |
| `beside` | `resolveRelative` | function (exported) | table.ts:26 | meaning |
| `about` | `noteSummary` | function (exported) | memory.ts:4 | noun |
| `shortOf` | `memoryHog` | function (exported) | usage.ts:16 | meaning |
| `noAlerts` | `whyAlertsUnavailable` | function (exported) | alerts.ts:49 | returns a reason |
| `tints` | `projectColours` | function (exported) | projects.ts:20 | meaning |
| `found` | `searchFiles` | function (exported) | files.ts:60 | verb |
| `above` | `parentFolders` | function (exported) | files.ts:50 | noun |
| `Node` | `FileTreeNode` | type (exported) | files.ts:5 | shadows DOM `Node` |
| `Kit` | `MonacoModule` | type (exported) | buffers.ts:6 | meaning |
| `open` | `openBuffers` | variable | buffers.ts:23 | meaning |
| `takeDisk` | `reloadFromDisk` | function (exported) | buffers.ts:52 | verb |
| `typed` / `late` | `unsavedById` / `pendingWrites` | variable | unsaved.ts:9, 21 | meaning |
| `ago` | `timeAgo` | function (exported) | shared.tsx:36 | noun |
| `Called` | `CallResult` | type (exported) | api.ts:15 | noun |
| `asking` | `requestsInFlight` | variable | api.ts:17 | meaning |
| `quiet` | `untilRequestsSettle` | function (exported) | api.ts:20 | says what it waits for |
| `call` | `request` | function (exported) | api.ts:30 | noun/verb of HTTP |
| `get` | `fetchFn` | parameter | api.ts:33, feed.ts:189, slips.ts:44 | the standards' own name (`fetchFn`) |
| `l` (Loader) | `loader` | variable | useGit.ts:31, useFigures.ts:16, useFileText.ts:29 | one letter |
| `Loader` | `ThrottledLoader` | class (exported) | changes.ts:141 | says what is special |
| `touches` | `touchesChange` | function (exported) | changes.ts:11 | which touch |
| `Row` | `DiffRow` | type (exported) | changes.ts:63 | meaning |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| stream.ts:21-23, 45 | A hidden tab pauses rAF, so a timer must run instead, or a slip never reaches the bell; a frame scheduled before hiding must be moved. | Name `rescheduleWhenHidden`; a test with a fake `document.hidden`. |
| stream.ts:17 | The stream sends only `ChannelMsg` JSON. | `parseChannelMessage(data): ChannelMsg` that checks `type`. |
| feedStream.ts:10-13 | What each route value means. | Self-explaining values (F51). |
| feedStream.ts:46 | A Stop sends no `tool_result`, so the office needs the `turn` message. | Line in `docs/architecture/office.md`; test that a `turn` reaches listeners. |
| feedStream.ts:49-50 | A human line not told to the developer becomes its own turn, so no `delivered` follows. | Function `endUnsteeredCard(line)` (wrapping `unsteered`). |
| feedStream.ts:113, useFeed.ts:29 | The functions passed must be stable. | Hold them in a ref (F21); the rule disappears. |
| feedStream.ts:126 | 500 ms after a cost moved, the chats are asked. | `CHAT_COST_REFRESH_DELAY_MS = 500`. |
| useFeed.ts:67 | A local line has no log row: id = last + 1e-6. | `LOCAL_LINE_ID_STEP`, and a `local: true` field on the message type. |
| useLists.ts:152 | 404 means "no chat apps on this server"; other failures keep the last value. | `const NO_CHAT_APPS = 404`; a branch named `serverHasNoChatApps`. |
| useLists.ts:157-158 | `marks` grow without bound (ponytail ceiling). | Line in `docs/architecture/web-ui.md`, plus `MAX_MARKS` when it is raised. |
| feed.ts:73, blocks.ts:245 | A role may work on two tasks of one feature at once (task is part of identity). | One `sameAgent` exported from one module, used by `merge` too. |
| feed.ts:89-90 | Thinking and words are two streams; JSON pieces extend a tool block. | Named predicates `extendsToolArgs`, `extendsSameTextStream`. |
| feed.ts:100 | Background subagents make the CLI emit several cumulative results per turn; keep one. | `replaceCumulativeResult` named step; test exists, cite it. |
| feed.ts:250 | Parallel tasks of a feature are separate runs. | `runKeyOf(trace)`. |
| feed.ts:280 | `PENDING_HEAD` must equal `src/memory/model.ts`. | Import it (F35). |
| types.ts:24-91, models.ts:7 | Each constant mirrors one in `src/`. | Import or equality test (F35). |
| blocks.ts:573 | A tool open 5 s shows its time. | `SLOW_TOOL_MS = 5000`. |
| blocks.ts:396 | A cut `\u12` escape is kept as far as it got. | Named fallback `partialStringValue`; test case. |
| jobrows.ts:183 | Old logs have no `task_type`: guess shell by not-an-Agent-call. | `isShellTask(task, agentCalls)` with a test of the old shape. |
| jobrows.ts:212 | The wire says `cancelled`, the page says `stopped`. | `WIRE_JOB_STATUS: Record<JobStatus, RunState>`. |
| jobrows.ts:230 | A quota line belongs to the router, not the developer. | Filter named `isDeveloperLine`. |
| jobrows.ts:380 | Checks are kept 5 minutes after ending. | `CHECK_KEPT_S = 5 * SHOW_DONE`. |
| md.ts:71 | An unclosed fence runs to the end. | Test case (if missing) plus a named branch. |
| md.ts:278 | A link to `javascript:`/`data:`/relative is shown as its label only (security). | `SAFE_HREF` is named; add a test per scheme. |
| api.ts:23 | 20 ms gives React time to draw what came. | `SETTLE_POLL_MS` or F60. |
| main.tsx:43 | A hidden window has nothing to animate, so the rejection is ignored. | `ignoreHiddenWindowTransition` named handler. |
| App.tsx:108 | `"auto"` under the old keys was the default, not a pick. | `legacyPick` (F4) with a test. |
| App.tsx:204 | A new object makes the same line scroll again. | `seq` field (F25). |
| App.tsx:222 | Clicking the close button asks about unsaved text. | `tabs.requestClose` (F24). |
| App.tsx:520 | The live region sits outside the panes because the Chat pane is inert while slotless. | Line in `docs/architecture/web-ui.md`. |
| useStored.ts:3-4 | Never written on mount, only when set. | Test "a default is not persisted". |
| useQueues.ts:25-26, useLists.ts:105-110 | State goes through a ref so two events in one frame act on the latest. | A `useLatestState` hook shared by both, named for the guarantee. |
| dock.ts:231-233 | Old `queue:` keys are removed once at load (migration). | `docs/architecture/web-ui.md` entry with a removal date; name `dropPre2026QueueKeys`. |
| sending.ts:42 | A withdraw must wait for the steer's own request (ordering). | Type `inflight: Map<SteerId, Promise<boolean>>` named `steerRequests`; test exists, keep. |
| sending.ts:153 | Snapshot before the server answers: steers' images exist only here. | Parameter named `queueBeforeStop`. |
| useEdits.ts:9-10, unsaved.ts:1 | Up to 1 MB per edit survives a reload; quota errors are tolerated. | `MAX_SAVED_EDIT_CHARS`; `tryPersist()` returning a boolean. |
| chart.ts:204 | `yshift` 22 puts the label above its point. | `PIN_LABEL_OFFSET_PX`. |
| chart.ts:235 | A web image would tell its server the chart was seen. | `withoutRemoteImages` + test (F31). |
| mermaid.ts:14-16, 70 | `strict` sanitises; `htmlLabels: false` because a picture with HTML cannot be drawn on a canvas; `innerHTML` safe because of `strict`. | Constants plus an assertion at the write (F32). |
| overlay.ts:13 | The function must use nothing of its module. | Test (F33). |
| shared.tsx:63-65, useComposerKeys.ts:60-63 | Escape protocol: the innermost layer handles it in capture and marks it with `preventDefault`. | `markEscapeHandled(e)` / `escapeHandled(e)` helpers used by both. |
| panes.ts:4-5 | The tree's invariants (pane at most once, chat present, no empty group, shares sum to 1). | `assertLayout(layout)` used by tests after every operation. |
| usePanes.ts:26 | Under 900 px panes are one group (must match CSS). | One `NARROW_MAX_PX` used in CSS via a custom property, or a test. |
| graph.ts:4-6 | Six lanes run on alone before joining a waiting line. | `LANES_KEPT_APART` (rename) with the reason in `docs/architecture/web-ui.md`. |
| pdfparts.ts:163-170, 237, 285, 320, 352, 364, 386 | Each geometric heuristic's reason (largest letters set the line, a root sign hangs between lines, page header band, frame around words…). | Named constants and one function per heuristic (F44); the reasons go in `docs/architecture/web-ui.md`. |
| pdfwords.ts:187 | 14 pt beside a line still means the line. | `BESIDE` → `LINE_GRAB_MARGIN_PT`. |
| useImages.ts:4 | The tsconfig predates `Promise.withResolvers`. | Raise the lib target; delete the reason. |
| monaco.ts:25, 39, 72 | Semantic diagnostics off (one file, not the project); no schema requests (no network); no violet. | Named option objects `SINGLE_FILE_DIAGNOSTICS`, `OFFLINE_JSON`; the violet rule is in `CLAUDE.md` already. |
| useGit.ts:19 | Nothing reaches the network unasked. | Line in `docs/architecture/web-ui.md`; no `fetch` action in `act` without a human call. |
| git.ts:45 | `actions: read` is needed to see the CI. | `CI_READ_RIGHT` constant. |

## Performance candidates
**Path of one streamed delta, and the work it costs:**
1. `stream.ts:17`: `JSON.parse` per message (necessary).
2. `feedStream.ts:141`: `handlers[m.type]` (O(1)). For `route !== "own"` every raw listener runs per message, not per frame (`feedStream.ts:142`: Log's `spoken`, office, `useGit`, `useFigures`, `useFileText`, Changes). Each is a cheap filter.
3. `stream.ts:51-53`: pushed; one `go` per animation frame. This is good: at most one `setMsgs` per frame for lines. The `job`, `turn`, `queue` and `delivered` messages bypass it (F11).
4. `feedStream.ts:93`: `applyBatch`, then `merge`, which copies all channels' messages (`feed.ts:68`, O(N_all)) and finds the live line by scanning back (cheap). One `setMsgs` per frame.
5. `feedStream.ts:94-100`: `applySlipBatch` (cheap unless slips are touched); `refreshFeatures` only when a non-trace message is in the batch.
6. React re-renders `App` (`App.tsx:81`) with a new `feed` object. On that render: two `localStorage.getItem` (F4), `matchMedia` (F5), `notes` filter+sort over N_all (F9), `Bell` re-render.
7. `useChatView.ts:20`: `chatView` makes 4 passes over N_all (`feed.ts:307, 311, 315, 321`), runs `subagents` with O(k²) step copies (`feed.ts:156`) and O(items×runs) splices (`feed.ts:322-326`). Then `jobRows` (`useChatView.ts:23`), `sentLines` and `latestTodos` over N_all (`useChatView.ts:35-36`), and `contextOf` over N_all (`components/ChatPane.tsx:229`).
8. `components/Log.tsx:63-68`: `entries`, `folded` and `rowIndex` are rebuilt over all items of the chat (O(items)), plus `humans` flatMap with a regex split per human line (`Log.tsx:139`).
9. Memoised `BlockView`, `Thought`, `Steps` and `TaskView` skip unchanged blocks (good: `blocks.ts:277-312`). But every `Prose` re-renders, and `Markdown` re-parses every agent text in the chat (`Markdown.tsx:229`, F1). The live line's re-parse is inherent, O(len) per frame and O(len²) over a long answer, and made worse by F47.

| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| components/Transcript.tsx:62, components/Markdown.tsx:229 | every frame while streaming | parse of every unchanged prose line | `memo(Prose)` + `useMemo(parse)` | per-frame Markdown work drops from O(all prose chars) to O(live line); the largest single win | low: `m` identity is already the change signal |
| useFeed.ts:31, feed.ts:67-68, 302-340 | every frame | O(N_all) copy + 4 filters, scaling with every chat opened this session | messages by channel (F2) | per-frame cost proportional to the open chat, not the session | medium: `withHistory`, resets, `notify` and all `msgs` readers change |
| App.tsx:81 | every frame | whole-app render, new closures, new `talk`/`body` | feed store with selectors (F3) | only Chat/Log re-render while streaming | medium: wide refactor |
| App.tsx:109-110 | every App render | 2 synchronous `localStorage` reads | lazy initial (F4) | removes sync I/O from the frame | none |
| usePanes.ts:32 | every App render | a `MediaQueryList` per call | cache it (F5) | small | none |
| feed.ts:156 | every frame, inside `chatView` | O(k²) array copies per subagent | push in place (F7) | linear | none |
| feed.ts:322-326 | every frame | O(items × runs) splice | linear merge (F8) | linear | low |
| useFeed.ts:74 | every frame | sort of all notes; defeats `memo(Bell)` | notes from feed channels (F9) | Bell stops re-rendering per frame | low |
| useChatView.ts:35-36 | every frame | two full scans | per-channel arrays, lazy history (F10) | small–medium | low |
| feedStream.ts:139-143 | per `job` message (500 ms per running check) | one full App render per message | coalesce all messages (F11) | at most one render per frame | low |
| shared.tsx:89-95 | ProjectRail every 5 s forever; open cards every 2 s | polls in hidden tabs, overlapping requests | chained timeout, pause when hidden (F12) | fewer requests, no pile-up | low |
| feedStream.ts:100 | each batch with a human/notify/state line | `GET /api/features` per such batch | refresh on state-changing types, debounced (F59) | fewer requests during chat | low |
| pdfparts.ts:219-223, 232, 370-398 | once per PDF page, on the main thread | O(n²)–O(n³) loops with allocations | index-based scans, one-pass merge (F45, F46) | no stall on dense pages | low (pdfparts tests) |
| md.ts:282-292 | the live line, every frame | `slice` per `<`/`h`, rescans per unmatched delimiter | sticky regexes (F47) | removes the quadratic case | low (md tests) |
| overlay.ts:47-58 | every frame in the guest page while marks exist | `getBoundingClientRect` per mark per frame | event/observer-driven redraw (F34) | idle when nothing moves | low |
| useEdits.ts:43, plotly.ts:18, mermaid.ts:121/135 | grows over a session | unbounded memory | caps (F28, F29) | bounded memory | none |

**Every `usePoll` and timer** (in the area; callers elsewhere marked):
| where | kind | period | when it runs |
|---|---|---|---|
| stream.ts:41 | `requestAnimationFrame` | 1 frame (~16 ms) | while messages are pending, tab shown |
| stream.ts:40 | `setTimeout` | 0 ms | while messages are pending, tab hidden |
| feedStream.ts:126 | `setTimeout` debounce | 500 ms | after a human line, a feed notify, a result, a turn end or a reset → `GET /api/chats` |
| changes.ts:170 (`Loader`) | `setTimeout` cooldown | 500 ms (`COOLDOWN`) | after each poke (Git pane, Canvas, file text, Changes) |
| api.ts:23 (`quiet`) | `setTimeout` loop | 20 ms, up to 800 ms (`HOLD_MS`, main.tsx:14) | on a project switch |
| useFilePicker.ts:17 | `setTimeout` debounce | 120 ms | while typing an `@word` → `GET /api/files` |
| mermaid.ts:183 (`useDrawing`) | `setTimeout` debounce | 0 ms first, then 180 ms (`TYPING`) | while a diagram's words change |
| unsaved.ts:49 | `setTimeout` debounce | 400 ms (`LATER`) | after typing in a file tab → `localStorage` |
| shared.tsx:173 (`useLock`) | `setTimeout` | 4000 ms default | after a locked button click |
| shared.tsx:92 (`usePoll`) | `setInterval` | caller's `ms` | see the callers below |
| shared.tsx:114 (`useCard`, via `useResource`) | `usePoll` | 2000 ms (`CARD_POLL_MS`) while the card is open | components/GitCard.tsx:20, InboxCard.tsx:16, McpCard.tsx:105, SecretsCard.tsx:16 |
| components/AppCard.tsx:97 | `usePoll` | 2000 ms while open and connected | Telegram/Discord/Slack card |
| components/ProjectRail.tsx:39 | `usePoll` | 5000 ms (`POLL_MS`), always, hidden tab too | project list |
| `useResource` with `every = 0` | none | no polling | Account.tsx:10, Memory.tsx:22/25, Models.tsx:17, Routines.tsx:26, Scorecard.tsx:196 |
| overlay.ts:57 | `requestAnimationFrame` loop | 1 frame | inside the guest page while picking or marks exist |
| overlay.ts:177 | double `requestAnimationFrame` | 2 frames | per `show()` |
| (outside) blocks/Frame.tsx:21 | shared `setInterval` | 100 ms | while any spinner or running time is shown |
| (outside) components/Usage.tsx:23 | chained `setTimeout` | 3000 ms (`EVERY_MS`) | while the usage view is open |
| (outside) components/Jobs.tsx:33 | `setTimeout` | until a finished job leaves (≤ 60 s, `SHOW_DONE`) | jobs panel |
| (outside) components/PdfFile.tsx:337, Search.tsx:41, Log.tsx:119, Markdown.tsx:115, Transcript.tsx:50, MarkdownPage.tsx:47 | one-shot timeouts | 250 ms, debounce, 1600 ms, 1500 ms, 1500 ms, 60 s | UI feedback |

## Keep
- The pure-module/hook split, and node tests for every pure module (`feed`, `blocks`, `dock`, `slips`, `panes`, `chats`, `pdf*`, `chart*`, `flow`, `md`).
- `coalesce` (`stream.ts:24`): one transcript update per frame, with the hidden-tab fallback.
- `makeHandlers` as a `Record<ChannelMsg["type"], …>` (`feedStream.ts:27`): a new message type is a compile error.
- `Latest` (`api.ts:54`) and `Loader` (`changes.ts:141`): stale-reply dropping and throttled re-asks in one place.
- `call` never throws; `Called<T>` is a discriminated result.
- `sending.ts` over `Ports`: the send/steer/withdraw/stop protocol is testable without React, race and all.
- Policy tables: `SLIP` (`slips.ts:126`), `TOOLS` (`tools.ts:30`), `PANES` (`panes.ts:15`), `STAGE` (`stage.ts:16`), `KEYS` (`compose.ts:141`), `HOSTS` (`git.ts:6`).
- Identity-preserving memo comparators (`blocks.ts:277-312`): the reason unchanged tool blocks don't redraw.
- `panes.ts` as an immutable layout tree with explicit invariants and a defensive `parse`.
- Safety rules already in code: `SAFE_HREF` and the visible host in `linkHost` (`md.ts:347`), the loopback-only `address` (`preview.ts:13`), Markdown drawn as React elements (never `innerHTML`).
- Lazy loading of pdf.js, Plotly, Mermaid and Monaco (`pdf.ts:21`, `plotly.ts:8`, `mermaid.ts:10`, `buffers.ts:18`), with retry after a failed load.
- `readPage` cached per document in a `WeakMap` (`pdf.ts:57`).
