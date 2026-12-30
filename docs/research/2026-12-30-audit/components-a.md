# Audit: components-a (`ui/src/components/[A-F]*.tsx`, `ui/src/blocks/*`)

## Summary
31 component files (6,038 lines) and 16 block files (1,381 lines), all read in full. The drawing code is strict TypeScript, takes its server shapes from `core/wire.ts`, and keeps most rules in pure modules (`blocks.ts`, `changes.ts`, `chart.ts`, `feed.ts`). The weak spots are names, the size of the big panes, and copied code. 43 component functions take `p`, the blocks take `b`, and about 112 locals have one or two letters. Five components are over 250 lines and each does several jobs: `FigureView` (655 lines in one function), `FileTab` (368), `DataTable` (316), `ChangesPane` (259), `BrowserPane` (220). The same code appears in several places: the note list (3 copies), "fold to N lines plus a More button" (10), downscaling a picture to JPEG (2), and draft maps held at module level (8). On the hot paths, `DataTable` draws 10,000 cells again on every key typed in a note. A running `FeatureRun` or `TaskView` builds its whole tree again 10 times a second. Any single Expand draws every block of the transcript again.

## Scores
- Naming: **1.8**. `p`, `b`, `r`, `s`, `c`, `q`, `k`, `g` throughout. Many names are words that do not say what the thing is: `hands`, `noted`, `ofNotes`, `beside`, `still`, `apart`, `doIt`, `press`, `made`, `goneOpen`, `turn`, `go`, `keep`, `left`, `down`, `can`.
- Function shape: **2.4**. One 655-line component, four more over 220 lines. There are positional tuples (`FORMS`, `TABS`), bare booleans (`useSpec(url, true)`, `address(text, own, true)`, `onOpen(path, true)`), and an 11-prop `Branch`.
- Types: **3.0**. `strict` holds and no `any`. But no component declares its return type (about 70 functions), there are about 20 unchecked `as` casts (`as never` given to Plotly, `edits.now as Spec|string|FigureMark[]`), and parts are named by strings (`"box:"`, `"mark:"`, `"arrow:"`).
- Clean code: **2.6**. Copied code (listed above), nested ternaries 3 to 5 deep (7 places), magic pixel and colour values, 6 hand-written `stale` flags where `Latest` should be used, and errors swallowed (`.catch(() => {})` ×5).
- Architecture: **3.3**. Wire types are imported correctly. But 8 components call `call`/`post` themselves, `blocks/Frame.tsx` is a grab bag that 16 components import, and blocks and components import each other (`blocks/task` → `components/Transcript`, `components/FeatureRun` → `blocks/task`).
- OOP and SOLID: **2.9**. `FigureView`, `FileTab`, `DataTable` and `BrowserPane` each have 4 to 6 reasons to change. `holdOf` is a 135-line pile of closures over mutable `let`s. `ChartEdit` and the context ports (`OpenFile`, `OpenFigure`) are good seams.
- Patterns: **3.4**. Good tables: `VIEWS` in BlockView, `FORMS`, `APPS`, `KINDS`, `HINTS`, `PEN_ICONS`, and `Loader` is reused. Missing: one `NoteList`, one `Folded`, one draft store. The type switch in `describePart` should be a table.
- Performance: **2.7**. Each hot spot is in "Performance candidates": the `DataTable` cell loop, whole components drawn on every clock tick, the Expand context drawing everything again, the diff and the column summary fetched again on every diff trace, and the whole file text built on every keystroke.

## Systematic problems
1. **Terse names: props as `p`, blocks as `b`, locals of one or two letters.** About 43 component functions take `(p: …)`, 15 blocks take `{ b }`, and about 112 `const`/`let` have one or two letters. Examples: `components/Agents.tsx:29` (`p`), `blocks/bash.tsx:24` (`const r = inp(b.result)`), `components/BrowserPane.tsx:325-329` (`k`, `c`, `g`). Fix: props are destructured by name in the signature, and every local outside a one-expression lambda gets a word (see Renames).
2. **No component declares its return type.** About 70 functions (every component, `holdOf` excepted, and helpers such as `layout` in Dag and `procId`). Examples: `components/Account.tsx:9`, `blocks/Frame.tsx:69`, `components/FieldForm.tsx:10`. Fix: every component returns `: ReactNode` (or `: JSX.Element | null`); a Biome rule (`useExplicitType`) holds it.
3. **Drafts kept in maps at module level, keyed by hand, never pruned.** 9 maps: `BrowserPane.tsx:26`, `ChangesPane.tsx:31`, `DataTable.tsx:24-27` (3), `FigureView.tsx:24`, `FileTab.tsx:26`, `FileView.tsx:28`, `FilesPane.tsx:11`. Each writes "set the map and set the state" by hand (`DataTable.tsx:112`, `FigureView.tsx:128`, `BrowserPane.tsx:53`). Fix: one `useDraft<T>(key, empty)` hook over one bounded store (it drops a key when its tab closes). It also removes the hand-made `[, redraw] = useState(0)` (`BrowserPane.tsx:51`, `FilesPane.tsx:69`).
4. **The note list is copied.** The list itself (pin number, textarea, delete button) is in `AskNotes.tsx:35-61`, `BrowserPane.tsx:275-315` and `FileTab.tsx:350-389`. The filter `written = notes.filter(n => n.text.trim() !== "")` is in `AskNotes.tsx:22`, `BrowserPane.tsx:136`, `ChangesPane.tsx:124` and `FileTab.tsx:281`. Fix: one `NoteList` component (with Ctrl+Enter to send and Esc to drop an empty note) and `writtenNotes()` in `ask.ts`.
5. **The fold-and-More pattern is copied in the blocks.** `useExpand(b.key)` + `open ? lines : clip(lines, N).shown` + `{shown.length < lines.length && <More …/>}` appears 10 times: `bash.tsx:30-33,67-69,79-84`, `edit.tsx:19-33`, `files.tsx:8-27`, `generic.tsx:18-44`, `memory.tsx:21-63`, `proc.tsx:15-39`, `read.tsx:28-46`, `web.tsx:23-58,68-92`, `Frame.tsx:241-249`. Fix: one `<Folded id lines max from="head|tail" lineClass>` in Frame, which also draws the `KEPT` line.
6. **Hand-written stale flags where the standard says `Latest`.** 6 places: `Chart.tsx:33`, `Chart.tsx:332`, `ChangesPane.tsx:96`, `CommitView.tsx:34`, `CommitView.tsx:191`, and the `left` flag at `Chart.tsx:98`. Fix: `Latest` from `api.ts` (docs/standards.md §9), or one `useFetched(url)` hook that owns it.
7. **Components do their own I/O.** `call`/`post` in `ChangesPane.tsx:67,98,116`, `CommitView.tsx:35,192`, `DataTable.tsx:127,169,191`, `FileTab.tsx:68,256`, `FilesPane.tsx:27,93`, `FigureView.tsx:158,210`, `ChatPane.tsx:101`. Fix: each loader becomes a hook beside the existing `useGit`/`useFigures` (`useChange`, `useChangeDiff`, `useTablePage`, `useColumnSummary`, `useFileOnDisk`, `useCodeListing`); the component only draws (standards §9).
8. **A clock tick draws the whole component again.** `useClock` in `Agents.tsx:34`, `FeatureRun.tsx:36`, `bash.tsx:26` and `task.tsx:155` draws the whole component, and its derived lists, 10 times a second, only to update a duration. Fix: an `<Elapsed since={ms} />` leaf that alone calls `useClock`.
9. **Nested ternaries 3 to 5 deep.** `ChatPane.tsx:108-122`, `FeatureRun.tsx:27-35`, `Composer.tsx:144-154`, `FigureView.tsx:269-276`, `CanvasPane.tsx:107-117`, `FigureView.tsx:511-517`, `ChangesPane.tsx:257-259`. Fix: a named pure function (`workSummary`, `runState`, `placeholderFor`) or a `Record` table.
10. **Two conventions for import endings.** `ChatPane.tsx:1-23`, `Agents.tsx:2-5` and every block import without `.ts(x)`; most other files import with it. Fix: one rule (with the ending, as the server does) and a Biome check (`useImportExtensions`).

## Findings
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| F1 | components/DataTable.tsx:308-332 | performance | H | 100 rows × 100 columns (`PAGE`, `WIDE`) per render; each cell runs `notes.findIndex` with `nameOf(i)` (a `trim`) and gets a new closure. Every key typed in a note (`onText` at :387 → `keep`) draws the whole grid again | Build `Map<"row|column", index>` once per render with `useMemo([notes])`; move the body into a `memo` `TableRow` that receives only its own row's notes |
| F2 | components/FeatureRun.tsx:24-47,61 | performance | H | While running, `useClock` (:36) draws again 10×/s and runs `filter`/`findLast` over every trace row each time. When open, it passes a new `own.filter(...)` array to `Nested`, so `entries()` (`task.tsx:33`) runs again 10×/s | `useMemo` for `own`, `result`, `tools` and the filtered rows on `[run.rows, gateTexts]`; the timer becomes an `<Elapsed>` leaf |
| F3 | blocks/task.tsx:151-162 | performance | M | `TaskView` runs `taskRow` for every block and draws every `Row` 10×/s while one subagent runs | Memoize `rows` on `[blocks, steps, live]` without `now`; the elapsed times go into an `<Elapsed>` leaf |
| F4 | blocks/Frame.tsx:203-211 | performance | M | The context value changes on every single `open`, so every `useExpand` consumer (each block of the transcript) draws again and the `memo` comparators in `BlockView`/`Steps`/`Thought` are bypassed | Keep the open keys in an external store; `useExpand(key)` = `useSyncExternalStore(subscribe, () => all || some.has(key))`, so only the opened block draws again |
| F5 | components/ChangesPane.tsx:93-107 | performance | M | The diff is fetched again every time `change` is fetched again, i.e. on every `diff` trace of the turn, even when the open file did not change (the exhaustive-deps rule is suppressed) | Depend on the open file's `added`/`removed` (or a hash the server sends) instead of the whole `change` object |
| F6 | components/DataTable.tsx:162-186 | performance | M | The column summary counts the whole table again on the server for every `diff` trace of the chat, even when another file was written | Poke the loader only when the trace's file is `file`, or when the turn ends |
| F7 | components/FileTab.tsx:189-200 | performance | M | Every keystroke runs `textOf` (whole `getValue` + `plain`) for `unsaved.put`, which only writes 400 ms later | Hand `unsaved` a getter (`() => textOf(kit, b)`) that it calls inside its debounced `write` |
| F8 | components/FigureView.tsx:60-714 | function shape / SRP | H | A 655-line component with six jobs: notes, edits and save, send with pictures, keyboard, toolbar, part description (`picked`), the flowchart tools | Split: `useFigureNotes`, `useFigureSave` (save/send/remove), `FigureToolbar`, `describePart.ts` (pure, tested), `figurePictures.ts` (`marked`/`drawn`) |
| F9 | components/FileTab.tsx:39-406 | function shape / SRP | H | 368 lines: file loader, Monaco lifecycle, buffer sync, note decorations, gutter mouse, save and conflict, note list | `useFileOnDisk`, `useMonaco(host, id)`, `useNoteDecorations`, `<NoteList>` (systematic 4); save and conflict as `useSave` |
| F10 | components/DataTable.tsx:94-410 | function shape | M | 316 lines: page loader, summary loader, ERD, notes, grid, footer | `useTablePage`, `useColumnSummary`, `<TableGrid>` (memo, F1), `<PageControls>` |
| F11 | components/Chart.tsx:189-324 | OOP / clean code | M | `holdOf` is 135 lines of closures over the mutable `hold` and `due`, plus the module counter `holds` (:185); magic pixel numbers (:144 `±8`, :229-232 `-5/-3/+10/+6`, :276 `6`/`4`, :301 `40`/`10`) | A `ChartPointer` class in `chartPointer.ts` with named constants (`HIT_SLOP_PX`, `DRAG_THRESHOLD_PX`, `PEN_THRESHOLD_PX`, `OUTLINE_PAD_PX`) |
| F12 | blocks/Frame.tsx:1-262 | architecture / SRP | M | One file holds the app clock, the Expand context, four app-wide contexts (`OpenFigure`, `OpenChangedFile`, `OpenFile`, `RepoRoot`), `Path`, and the block chrome. 16 components import a block module for `useClock`/`Path`/`useOpenFile` | `ui/src/clock.ts` (`useClock`), `ui/src/openers.tsx` (the contexts and `useRel`), `components/Path.tsx`; Frame keeps only block chrome |
| F13 | components/FeatureRun.tsx:4 & blocks/task.tsx:18 | architecture | M | Import cycle: a component imports `blocks/task`'s `Nested`, and `blocks/task` imports `components/Transcript` | Move `Nested` to `components/Nested.tsx`, which both import |
| F14 | components/BrowserPane.tsx:317-336 & components/FigureView.tsx:798-838 | duplication | M | Two copies of "image → canvas on white → JPEG → strip the data-URL prefix", the same `SIDE = 1600` twice, and qualities 0.9 vs 0.92 | One `toJpegPic(img, { maxSide, name, upscale })` in `compose.ts`, with `MAX_PICTURE_SIDE_PX` and `JPEG_QUALITY` |
| F15 | components/ChangeDiff.tsx:7 & blocks/edit.tsx:15 | duplication | L | `DIFF = 40` defined twice; the comment "as in the transcript" is the only link between them | Export `DIFF_FOLD_LINES` from `blocks.ts` and use it in both |
| F16 | components/Agents.tsx:17-22 & components/FeatureRun.tsx:11-16 | duplication | L | Two copies of the same `Record<RunState,string>` (Working/Finished/Failed/Stopped) | `RUN_STATE_LABEL` in `fmt.ts` |
| F17 | components/BrowserPane.tsx:28 | duplication | L | `PICTURES = 4` repeats `MAX_ATTACHED` (`compose.ts:6`) and the server's `MAX_IMAGES` | Export `MAX_ATTACHED` and import it |
| F18 | components/FigureView.tsx:269-295,735-741 | types | M | Parts are named by strings (`"box:id"`, `"mark:i"`, `"arrow:name"`) and parsed back with `slice(indexOf(":"))` (:278) | A discriminated union `StagePart = {k:"box",id}|{k:"mark",i}|{k:"arrow",name}` shared with `Stage.tsx` |
| F19 | components/FigureView.tsx:97-112,150-157 | types | M | `useEdits<Edited>` returns a union that is cast at 6 sites (`as Spec`, `as string`, `as FigureMark[]`) | A tagged `Edited = {kind:"chart",spec}|{kind:"diagram",text}|{kind:"image",marks}`, narrowed once |
| F20 | components/Chart.tsx:124 | types | L | `as never` twice turns off type checking of the Plotly call | Type `react(el, data: Data[], layout: Partial<Layout>, config)` in `plotly.ts` |
| F21 | components/BrowserPane.tsx:59-85,206 | types | L | Electron's events are cast in place 3 times (`e as Event & {...}`), the element with `el as Web`, and `"true" as unknown as true` | One `WebviewEvents` map in `desktop.ts` plus a typed `on(view, name, fn)`; a `WEBVIEW_ALLOW_POPUPS = "true"` const with a JSX attribute type |
| F22 | components/FigureView.tsx:252,262 | types | L | `tool in PENS ? (tool as Pen)` twice | `isPen(tool): tool is Pen` in `marks.ts` |
| F23 | components/FileView.tsx:17-25 | function shape | L | Positional tuple `[RegExp, string, render]` with `""` meaning "no text switch" | `{ matches: RegExp; textSwitchLabel: string | null; render }[]` |
| F24 | components/Chart.tsx:29 + callers FigureView.tsx:95,758, Chart.tsx:328 | function shape | L | `useSpec(url, true)`: a bare boolean that every caller passes as `true` | Drop the parameter (YAGNI), or `{ fromCanvas: true }` |
| F25 | components/FilesPane.tsx:139-140,217 | function shape | L | `onOpen(path, true/false)`: the bare boolean means "loose" | `onOpen(path, { keepTab: boolean })` |
| F26 | components/BrowserPane.tsx:91 | function shape | L | `address(text, own, true)`: a bare boolean | `address(text, { origin: own, anyHost: true })` |
| F27 | components/ChatPane.tsx:108-122 | clean code | M | A 5-level ternary for the "about" line, inside a component | `workSummary({feature, copy, starts, chat, repo, source})` in `chats.ts`, with a table test |
| F28 | components/FeatureRun.tsx:27-35 | clean code | L | A 4-level ternary for the run state | `runStateOf(run, result)` in `feed.ts` |
| F29 | components/ChatPane.tsx:153-154,194 | performance | L | `new Set(...)` ×2 and `features.map` on every render; `contextOf` (:229) scans every message on every render (ChatPane draws again on every SSE message) | `useMemo` on `[s.queue, selected]`, `[feed.slips]`, `[feed.features]`, `[feed.msgs, selected]` |
| F30 | components/CanvasPane.tsx:37,144-145 | performance | L | `stacks()` groups every figure on every render (twice in `FigureTab`, plus `find` and `filter`) | `useMemo(() => stacks(figures ?? [], null), [figures])` |
| F31 | components/CanvasPane.tsx:146-147 & components/FigureView.tsx:106-107 | clean code | L | A ref is mutated during render (`last.current = …`, `lastSpec.current = …`) | `useState` with the "set state during render on change" pattern already used at FigureView.tsx:87 |
| F32 | components/AppCard.tsx:157-159,236-238,288-290 | duplication | L | `const { run } = ctl; const busy = !!ctl.busy` copied in 3 components; `reply` is passed beside `kit` although `kit.ctl.reply` is the same value | Put `busy` and `run` on `Kit`; drop the `reply` prop |
| F33 | components/AppCard.tsx:19 | OOP (O of SOLID) | L | `APPS: Record<string, …>` with a `GENERIC` fallback, while standards §3 asks for `Record<Kind,…>` | Key by the wire's app union (`BotStatus["app"]`, if it is a union); a missing app is then a compile error |
| F34 | components/Bell.tsx:97-139 | SRP | M | The bell's list and the desktop notifications (permission, `broke`, `memory`, the `goNow` ref, an effect with no deps) are in one component | `useDesktopAlerts(rowsNeed, ended, titles, ready, open)` in its own file |
| F35 | components/Bell.tsx:111-129 | clean code | L | The effect has no dependency array, so it runs after every render | Deps `[p.ready, rows.need, p.ended, p.titles, on]`, with `rows` memoized |
| F36 | components/CommitView.tsx:102-105 | clean code | L | A clipboard failure is swallowed: the human clicks and nothing happens | Set `copied` to `"failed"` and show "Copy failed" |
| F37 | components/BrowserPane.tsx:126-134,145 | clean code | L | `catch {}` and `.catch(() => {})` ×3 hide every failure, not only "the page went away" | One `runInPage` that returns `null` when the page was replaced and rethrows anything else |
| F38 | components/BrowserPane.tsx:83 | magic value | L | `errorCode !== -3`; only the comment says it means "aborted" | `const ERR_ABORTED = -3` |
| F39 | components/FileTab.tsx:31 | magic value | L | `STAYS = 1` copies a Monaco enum by hand | `made.kit.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges` |
| F40 | components/FigureView.tsx:819-833 | magic value | L | `/70`, `11`, `1.2`, `#ffcb47`, `#2a1e00` (the accent gold hard-coded) | Named constants (`PIN_RADIUS_SHARE`, `PIN_MIN_RADIUS_PX`), with the colours read from the CSS variables (`getComputedStyle`) |
| F41 | components/FilesPane.tsx:138,184 | duplication / magic | L | `paddingLeft: 10 + depth * 16` twice | `indentOf(depth)` with `TREE_INDENT_PX`, `TREE_BASE_PX` |
| F42 | components/FilesPane.tsx:11,75-78 | clean code | L | A module-level `Set` is mutated during render. It is keyed by path only, so a folder opened in one chat or project opens the same path in every other | Key by `chat` (systematic 3), mutated in an effect |
| F43 | components/Dag.tsx:23-42 | performance / YAGNI | L | `depth` calls `nodes.find` inside recursion (O(n²)) and has no cycle guard. The general `DagView` is only used for a star (developer → subagents) | A `Map` id→node; or draw the star directly and delete the column layout |
| F44 | components/Dag.tsx:13,58 | naming / dead code | L | The exported `Node` is used nowhere else and shadows the DOM `Node`; the marker `id="arr"` is a global id, duplicated if two DAGs render | Unexport and rename it `DagNode`; marker id from `useId()` |
| F45 | blocks/Frame.tsx:124-129 | dead code | L | `ExpandApi.all` and `toggleAll` are read by no consumer (only `isOpen` and `open` are) | Remove them from the context value |
| F46 | blocks/proc.tsx:22-26 | duplication | L | `Proc` copies the markup of `Plain` only to draw a different glyph state | `Plain` takes `glyph?: BlockState | "info"` |
| F47 | blocks/memory.tsx:33,43 | clean code | L | `foundCount(text)` is computed twice | `const found = foundCount(text)` |
| F48 | components/Branches.tsx:177 | clean code | L | `ago(r.at)` is called twice in one expression | `const age = ago(r.at)` |
| F49 | components/Branches.tsx:151-167 | function shape | L | `Branch` has 11 props, two of them derivable (`still` = `locked || busy`) | Pass `locked` and `busy` and derive `still` inside; or group them as `actions: {act, onShow, onTask}` |
| F50 | components/ChangesPane.tsx:183-185 | performance | L | `notes.filter(n => n.file === f.file).length` per file (O(files·notes)) | Count per file once with `useMemo` |
| F51 | components/CommandBox.tsx:18-57 | naming | L | `first()` builds the first step of a picker; `slip()` builds a label | `firstStepOf(command, …)`, `waitingLabel(w)` |
| F52 | components/Composer.tsx:89-99 | ISP | L | `useComposerKeys` receives the whole `props: p` (19 fields) | Pass only the callbacks it uses (`onSend`, `onFollowUp`, `onDequeue`, `onApprove`, `onStop`, `slip`, `turnRuns`, `queued`) |
| F53 | components/ChangesPane.tsx:60,77 | clean code | L | `reload` is a ref to a no-op that the effect overwrites (temporal coupling) | `useChange(chat, subscribe)` returns `reload` (systematic 7) |
| F54 | components/FieldForm.tsx:19-28 | clean code | L | `go()` is a floating promise; if `send` rejects, the rejection is unhandled | `void go()` with `try/finally`, as `NameForm.send` does |
| F55 | blocks/task.tsx:97-99 / blocks.ts:562-566 | naming (exported) | L | `TaskRow` fields `desc`, `req`, `tok` | `description`, `requests`, `tokens` |

## Renames
Every component: the props parameter `p` becomes a destructured list of named props. Not repeated below.

| old | new | kind | where | why |
|---|---|---|---|---|
| `b` | `block` | parameter | every `blocks/*.tsx`, `BlockView.tsx:35` | a one-letter name for the main subject |
| `inp` | `resultFacts` | function (**exported**, `blocks.ts:67`) | bash, read, search, web, edit, generic, proc | "inp" says nothing; it reads a trace's input as facts |
| `r` (= `inp(...)`) | `facts` | variable | `bash.tsx:24`, `read.tsx:57,93`, `search.tsx:24`, `web.tsx:69` | one letter |
| `st` | `stat` | variable | `edit.tsx:43` | abbreviation |
| `es` | `entryList` | variable | `task.tsx:33` | abbreviation |
| `Row` | `SubagentRow` / `ReadRow` | function | `task.tsx:91`, `read.tsx:91` | two different things share one name |
| `cut` | `folded` | variable | `task.tsx:96` | says what it is |
| `shown`/`show` | `stepsOpen`/`setStepsOpen` | variable | `task.tsx:92` | `shown` means "visible lines" elsewhere |
| `TaskRow.desc/req/tok` | `description/requests/tokens` | field (**exported**) | `blocks.ts:562-566` | abbreviations |
| `GREP`, `GLOB` | `GREP_ROWS`, `GLOB_ROWS` | const | `search.tsx:15-16` | say they are row limits |
| `procId` | `processIdOf` | function | `proc.tsx:8` | abbreviation |
| `clipText`, `strings` | `truncate`, `stringItems` | function | `memory.tsx:15-16` | `strings` is no verb |
| `mine` | `chosenByHuman` / `openedHere` | variable | `Steps.tsx:16`, `Thought.tsx:10` | vague |
| `same` | `sameSteps` | function | `Steps.tsx:46` | vague |
| `all` | `expandedByAll` | variable | `Thought.tsx:9` | vague |
| `Frame.tsx` | split: `clock.ts`, `openers.tsx`, `BlockChrome.tsx` | file (**exported** symbols) | `blocks/Frame.tsx` | the file holds 4 jobs (F12) |
| `tick`, `watch`, `watchers` | `clockTick`, `subscribeClock`, `clockListeners` | variable/function | `Frame.tsx:16-19` | module-level names that are too general |
| `Bar`, `Body`, `More`, `Lines`, `Err` | `SectionLabel`, `BlockBody`, `ExpandButton`, `TextLines`, `ErrorLines` | function (**exported**) | `Frame.tsx:58-252` | `Bar`/`Body`/`Err` say nothing |
| `cls` | `lineClass` | parameter | `Frame.tsx:216` | abbreviation |
| `dash`, `lead`, `TREE` | `joinWithDashes`, `treeLead`, `TREE_GLYPHS` | function/const (**exported**) | `Frame.tsx:99-101,255` | verb and noun |
| `Figures`, `AnyFile`, `Repo`, `ChangedFiles` | `OpenFigureContext`, `OpenFileContext`, `RepoRootContext`, `OpenChangedFileContext` | const | `Frame.tsx:138-153` | they are contexts |
| `x` | `expandApi` | variable | `Frame.tsx:176` | one letter |
| `some` | `openKeys` | state | `Frame.tsx:187` | vague |
| `OVER` | `RUN_STATE_LABEL` (shared) | const | `Agents.tsx:17`, `FeatureRun.tsx:11` (`LABEL`) | one concept, one name (F16) |
| `c` | `cells` | variable | `Agents.tsx:60` | one letter |
| `open` | `askingFor` | state | `Agents.tsx:37` | it is the row being asked about |
| `said`, `why` | `message`, `refusal` | variable | `Agents.tsx:42,45` | vague |
| `rl`, `own`, `claude` | `rateLimit`, `luxebotsRelease`, `claudeCode` | variable | `Account.tsx:12-14` | abbreviations |
| `s` | `bot` | prop | `AppCard.tsx:93` and below | one letter |
| `a` | `appGuide` | variable | `AppCard.tsx:94` | one letter |
| `ctl` | `command` | variable | `AppCard.tsx:95` | abbreviation |
| `APPS`, `App`, `GENERIC`, `Kit`, `Shell` | `APP_GUIDES`, `AppGuide`, `GENERIC_GUIDE`, `ConnectedBot`, `ConnectedCard` | const/type/function | `AppCard.tsx:19-148` | `App` and `Kit` say nothing |
| `said`, `ask`, `of`, `whole` | `placedOrWritten`, `askWith`, `notesToSend`, `explainsWithoutNotes` | variable/prop | `AskNotes.tsx:15-24` | vague |
| `last`, `read`, `looked`, `go` | `newestNoteAt`, `markNotesRead`, `infoTabSeen`, `openTarget` | variable/function | `Bell.tsx:63-85` | vague |
| `why`, `on`, `memory`, `goNow`, `broke`, `stored`, `setPerm`, `ids` | `alertsBlockedReason`, `alertsOn`, `alertMemory`, `openTargetRef`, `notificationsBroken`, `alertsWanted`, `bumpPermission`, `idPrefix` | variable | `Bell.tsx:62-108` | vague and boolean names |
| `q` | `query` | state | `Branches.tsx:25`, `FilesPane.tsx:68` | one letter |
| `open`, `here`, `start`, `rows` | `expandedRef`, `currentBranch`, `newBranchBase`, `branchList` | variable | `Branches.tsx:26-30` | vague |
| `Asked`, `setAsked` | `NewBranchRequest`, `setNewBranchRequest` | type (**exported**)/prop | `Branches.tsx:10,18` | "asked" says nothing |
| `go`, `real` | `switchAfterCreate`, `validName` | state/variable | `Branches.tsx:102-103` | vague |
| `r`, `on`, `still`, `apart`, `says` | `gitRef`, `isCurrent`, `folderLocked`, `checkedOutElsewhere`, `facts` | prop/variable | `Branches.tsx:152-178` | vague |
| `Web`, `Shot`, `Kept`, `NONE`, `drafts` | `WebviewElement`, `PageShot`, `PointingDraft`, `EMPTY_DRAFT`, `draftsByTab` | type/const | `BrowserPane.tsx:10-26` | vague |
| `moved`, `text`, `why`, `down`, `can`, `web`, `first` | `onMovedRef`, `addressInput`, `addressError`, `loadError`, `canGo`, `webview`, `initialSrc` | variable | `BrowserPane.tsx:42-50` | vague |
| `keep`, `attach`, `went`, `load`, `ask`, `numbers`, `point`, `stop`, `change` | `updateDraft`, `attachWebview`, `onNavigate`, `submitAddress`, `runInPage`, `noteNumbersJson`, `startPointing`, `stopPointing`, `replaceNotes` | function | `BrowserPane.tsx:53-135` | verbs that say what they do |
| `Go`, `off`, `onGo` | `NavButton`, `disabled`, `onPress` | function/prop | `BrowserPane.tsx:255-259` | vague |
| `SIDE`, `k`, `c`, `g` | `MAX_PICTURE_SIDE_PX`, `scale`, `canvas`, `context` | const/variable | `BrowserPane.tsx:317-329`, `FigureView.tsx:798-814` | unit and one-letter names |
| `span`, `all`, `list`, `s`, `of` | `figureScope`, `showsAllTasks`, `figureStacks`, `stack`, `taskTitle` | variable/prop | `CanvasPane.tsx:27-97` | vague |
| `last`, `now` | `lastShown`, `shownStack` | variable | `CanvasPane.tsx:146-148` | `now` is not a time |
| `Shown` | `OpenDiff` | type (**exported**) | `ChangeDiff.tsx:10`, `ChangesPane.tsx:23` | names what it is |
| `on` | `notedLinesProps` | variable | `ChangeDiff.tsx:17` | vague |
| `noted`, `why`, `mine`, `open`, `sum`, `marks`, `mineHere` | `notesKey`, `loadError`, `openInChange`, `openFile`, `lineTotals`, `fileFlags`, `notesInFile` | prop/variable | `ChangesPane.tsx:44-185` | vague |
| `Rest`, `rest` | `Uncommitted`, `uncommitted` | type (**exported**, GitPane)/prop | `ChangesPane.tsx:24,51` | names what it is |
| `useSpec`, `kept` | `useChartSpec`, (drop) | function (**exported**)/parameter | `Chart.tsx:29` | F24 |
| `got`, `left` | `loaded`, `cancelled` | variable | `Chart.tsx:30-40,98` | vague |
| `host`, `over`, `pick`, `edit`, `shown`, `draws`, `clicks`, `P` | `plotElement`, `hoverOutline`, `onPickRef`, `editRef`, `specRef`, `drawCount`, `picksPoints`, `Plotly` | variable | `Chart.tsx:83-100` | vague |
| `holdOf`, `holds`, `Hold`, `due`, `veil`, `i` | `attachHandEditing`, `holdCount`, `PointerHold`, `frameRequest`, `outlineHit`, `outline` | function/variable/type | `Chart.tsx:185-222` | vague |
| `shut`, `raw`, `box`, `button`, `MENU`, `DISCARD` | `closeMenu`, `keepSecrets`, `menuRoot`, `menuButton`, `CHAT_COMMANDS`, `DISCARD_COPY_QUESTION` | function/state/const | `ChatHead.tsx:8-43` | vague |
| `s`, `about`, `starts`, `onAgents` | `sending`, `workSummary`, `showsStart`, `showTeamPane` | variable | `ChatPane.tsx:89-107` | one letter, vague |
| `Opt`, `Step`, `slip`, `first`, `cur`, `opts`, `box` | `Choice`, `ChoiceStep`, `waitingLabel`, `firstStepOf`, `activeIndex`, `choices`, `command` | type/function/state/prop | `CommandBox.tsx:7-75` | abbreviations |
| `Waiting` | `WaitingFeature` | type (**exported**) | `CommandBox.tsx:15`, `Composer.tsx:21` | `chats.ts` already has `WaitingSlip` |
| `WORD`, `FOLD`, `ask`, `still`, `onto`, `all` | `STATUS_WORD`, `DIFF_FOLD_LINES`, `confirmAndAct`, `actsBlocked`, `currentBranch`, `showsAll` | const/function/variable | `CommitView.tsx:14-189` | vague |
| `ta`, `imgs`, `walk`, `stop`, `drop`, `box` | `textarea`, `attachments`, `historyWalk`, `showsStop`, `dropTarget`, `commandBox` | variable | `Composer.tsx:57-100` | abbreviations |
| `W`, `H`, `GX`, `GY`, `PAD` | `NODE_WIDTH`, `NODE_HEIGHT`, `COLUMN_GAP`, `ROW_GAP`, `PADDING` | const | `Dag.tsx:7-11` | one or two letters |
| `Node`, `layout`, `col`, `u`, `a`/`b` | `DagNode`, `layoutColumns`, `columnOf`, `usage`, `fromPos`/`toPos` | type/function/variable | `Dag.tsx:13-135` | shadows the DOM `Node` |
| `n`, `Holds`, `c`, `KINDS` | `formatCount`, `ColumnFacts`, `column`, `KIND_LABEL` | function/component/prop | `DataTable.tsx:29-87` | one letter |
| `book`, `key`, `from`, `turn`, `go`, `summed`, `left`, `figure`, `draw` | `fileKey`, `pageKey`, `firstRow`, `switchSheet`, `goToRow`, `summaryShown`, `abort`, `openFigure`, `drawErd` | variable/function | `DataTable.tsx:103-197` | vague |
| `right`, `mark`, `spot`, `has`, `at`, `partOf` | `numericColumns`, `toggleCellNote`, `cellLabel`, `existing`, `noteIndex`, `subTableWord` | variable/function | `DataTable.tsx:90-317` | vague |
| `rel`, `own`, `info`, `ms`, `at`, `what`, `said` | `relative`, `ownRows`, `resultFacts`, `elapsedMs`, `currentTool`, `toolTarget`, `lastText` | variable | `FeatureRun.tsx:23-47` | vague |
| `go`, `send`, `submit` | `submitValues`, `onSubmit`, `submitLabel` | function/prop | `FieldForm.tsx:12-19` | `submit` is a label, not a function |
| `f`, `at`, `look`, `beside`, `noted`, `ofNotes`, `open`, `Open`, `from` | `version`, `versionIndex`, `viewport`, `compareUrl`, `notesKey`, `notesKeyShown`, `openPart`, `OpenPart`, `joinFrom` | variable/type | `FigureView.tsx:48-85` | vague |
| `hands`, `base`, `words`, `keep`, `pick`, `press`, `doIt`, `made`, `goneOpen`, `picked`, `other` | `editable`, `savedContent`, `diagramSource`, `saveNotes`, `toggleTool`, `toolButton`, `actionButton`, `sourceFileLink`, `closePart`, `describePart`, `compared` | variable/function | `FigureView.tsx:97-426` | they read as words, not names |
| `marked`, `drawn` | `pictureWithPins`, `chartWithPins` | function | `FigureView.tsx:801,841` | `drawn` is also a field of `Figure` |
| `made`, `disk`, `theirs`, `settle`, `here`, `latest`, `dots`, `write`, `spots`, `plus`, `typed`, `STAYS` | `editorSession`, `onDisk`, `newerOnDisk`, `moveNotesToText`, `notesInFile`, `latestRef`, `noteDecorations`, `addNoteAtLine`, `noteLinesKey`, `hoverDecoration`, `onTyped`, (Monaco enum) | variable/function | `FileTab.tsx:31-189` | vague |
| `FORMS`, `draw`, `text`, `seen`, `pick`, `asText` | `READ_FORMS`, `render`, `showsText`, `lastAt`, `chooseView`, `textChosen` | const/variable | `FileView.tsx:17-48` | vague |
| `Files`, `code`, `again`, `naming`, `flip`, `act`, `make`, `leaf`, `rows`, `unfolded`, `go` | `FilesPaneProps`, `listing`, `reload`, `renaming`, `toggleFolder`, `fileAction`, `createFile`, `fileRow`, `treeRows`, `openFolders`, `submitLabel` | type/variable/function | `FilesPane.tsx:11-258` | `Files` clashes with `blocks/files.tsx` |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| blocks/Frame.tsx:15,24 | the shared clock ticks every 100 ms and only while something runs | `const CLOCK_TICK_MS = 100`; the "only while" rule in a `clock.ts` test |
| components/Bell.tsx:51,53 | `setSheet` and `titles` must stay stable or the `memo` breaks | a line in `docs/architecture/web-ui.md`; or `useCallback`/`useMemo` at the caller with a test that counts renders |
| components/Bell.tsx:54,112 | alerts wait for the first lists, so what was waiting at load is not news | the prop name `firstListsLoaded` |
| components/Bell.tsx:99,127 | `new Notification` throws on Android Chrome, and an effect that throws blanks the app | a named `tryNotify()` in `alerts.ts` that returns `false`, with a test |
| components/Bell.tsx:57 | `seen` holds the `at` of the newest note read | rename it `lastReadNoteAt` |
| components/BrowserPane.tsx:50 | React must not write `src` again after the first load | name it `initialSrcOnly`; in `web-ui.md` |
| components/BrowserPane.tsx:84 | error code −3 means another address replaced the load | `ERR_ABORTED = -3` (F38) |
| components/BrowserPane.tsx:206 | React drops a bare `true` on `allowpopups` | `const WEBVIEW_ALLOW_POPUPS = "true"` typed in the JSX declaration |
| components/BrowserPane.tsx:113,122 | an empty note makes room for a new one; a shot whose notes all appear on a newer shot is dropped | pure `addPointedNote` and `pruneShots` in `pointing.ts`, with table tests |
| components/BrowserPane.tsx:331, FigureView.tsx:816 | transparent pages are read on white | `fillWhite` inside the shared `toJpegPic` (F14) |
| components/Chart.tsx:108-110,116,123 | the `uirevision`/`datarevision` rules; Plotly writes into the ranges and the traces, so copies are needed | named helpers `keepZoomRevision(fit)` and `plotlyOwnedCopy(spec)` in `chart.ts`, with tests |
| components/Chart.tsx:127-129 | `responsive:false` (the observer knows the box); `scrollZoom` only when picking | a `PLOT_CONFIG` const per mode in `plotly.ts` |
| components/Chart.tsx:241 | `preventDefault` on pointerdown stops Plotly hearing the press | a method name `swallowPointerForPlotly` |
| components/ChangeDiff.tsx:7, blocks/edit.tsx:15 | 40 lines in at most 8 hunks, the same as the transcript | a shared `DIFF_FOLD_LINES` (F15) |
| components/Composer.tsx:41-54 | the units and meaning of each prop: `since` in ms from `Date.now()`, `history` oldest first, a new `refill.n` each time | `sinceMs: number`; a `RefillRequest` type with `sequence`; `historyOldestFirst` |
| components/DataTable.tsx:164 | aborting stops the server counting for a table nobody looks at | an `abortOnLeave` variable name; in `web-ui.md` |
| components/FigureView.tsx:76 | two versions with the same bytes share one address, so `findLastIndex` is used | a `versionIndexOf(versions, url)` in `canvas.ts`, with a test |
| components/FigureView.tsx:80 | a file written again keeps its notes (key = stack key, not url) | `notesKeyOf(stack, version, onCanvas)` in `canvas.ts` |
| components/FileTab.tsx:31 | `1` = Monaco's `NeverGrowsWhenTypingAtEdges` | the enum itself (F39) |
| components/FileTab.tsx:241 | a flush came from disk; an undo sets its version only after the event, so `queueMicrotask` | `afterUndoSettles(fn)` helper name |
| components/FileTab.tsx:142 | a tab picked again does not scroll (`reached` WeakSet) | name it `alreadyRevealed` |
| components/FilesPane.tsx:296 | the selection covers the name itself, not its folder or its ending | `nameSelectionRange(path)` in `files.ts`, with a test |
| components/Agents.tsx:7 | `OnAct` returns null when the server took it, else the reason | the return type `Promise<Refusal | null>` with `type Refusal = string` |
| blocks/task.tsx:74 | a custom agent's colour is never gold and never violet | a test of `colorFor` in `tests/ui/` |
| components/Dag.tsx:110-112 | per-subagent USD is the turn's total split by tokens (an estimate) | `estimateSubagentCost()` in `feed.ts`, with a test |
| components/ChatHead.tsx:46 | "keep secrets" is asked for each time | reset it inside `closeMenu`; a line in `web-ui.md` |
| components/ChatHead.tsx:171 | the menu closes only after the click started the download | `closeAfterDownloadStarts()` |
| components/Connections.tsx:11 | an open card polls every 2 s | the comment repeats `CARD_POLL_MS`; delete it |

## Performance candidates
| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| components/DataTable.tsx:308-332 | every render of an open table; every key in a note re-renders | 10,000 buttons with `findIndex` + `trim` each, new closures | index `Map` + `memo` row component (F1) | typing stays O(notes), not O(cells·notes) | low |
| components/FeatureRun.tsx:24-47,61 | 10 Hz while a feature agent runs, per run on screen | `filter`/`findLast` over all trace rows; `entries()` again when open | `useMemo` on `run.rows`; `<Elapsed>` leaf (F2) | about 10 × O(rows)/s removed per run | low |
| blocks/task.tsx:151-162 | 10 Hz while any subagent runs | `taskRow` × blocks and every `Row` re-render | memoize rows; `<Elapsed>` (F3) | the Task frame draws only on new traces | low |
| components/Agents.tsx:34-60, blocks/bash.tsx:26 | 10 Hz while running | whole list / whole Bash frame (`linesOf` of the command) | `<Elapsed>` leaf | only a `<time>` re-renders | low |
| blocks/Frame.tsx:203-211 | each expand click and each Ctrl+O, over the whole transcript | every `useExpand` consumer re-renders, past `memo` | per-key subscription (F4) | one block re-renders instead of N | medium (Ctrl+O must still reach all) |
| components/ChangesPane.tsx:93-107 | every `diff` trace of a running turn (each file write) | one `GET /api/changes/diff` plus a re-parse even when the open file did not change | key the effect on the file's numbers (F5) | about half the requests during a turn | low |
| components/DataTable.tsx:162-186 | every `diff` trace of the chat while a table is open | a whole-table recount on the server | filter on the trace's file (F6) | removes server CPU per write | low |
| components/FileTab.tsx:189-200 | every keystroke in the editor | full-model `getValue` + `plain` (O(file)) | lazy getter in `unsaved` (F7) | typing in large files stays O(1) | low |
| components/ChatPane.tsx:94,153-154,194,229 | every SSE message (ChatPane re-renders with `feed`) | `flatMap`, 2 Sets, `map`, `contextOf` scan | `useMemo` (F29) | small, steady | low |
| components/CanvasPane.tsx:37,144 | each render of the Canvas pane and a figure tab | `stacks()` grouping all figures | `useMemo` (F30) | small | low |
| components/Chart.tsx:95-156 | each change of `spec`/`pins`/`tool`/`fit` | `P.react` with a full copy of the traces; correct, but `pins` must stay memoized at every caller | document in `web-ui.md` that `pins` must be stable, or compare it by value inside | prevents silent redraw loops | low |
| components/Dag.tsx:23-32 | each render of `OfficePane` | O(n²) `find` inside recursion | `Map` lookup (F43) | negligible at today's n | low |

## Keep
- The renderer tables: `VIEWS` (`blocks/BlockView.tsx:18`), `FORMS` (`FileView.tsx:17`), `APPS` (`AppCard.tsx:19`), `KINDS`, `HINTS`/`PEN_ICONS`, `SAYS` (Face), `LABEL` (Frame). A new tool or form is one entry.
- The `memo` comparators on the blocks (`sameBlock`, `sameReads`, `sameThought`, `sameTasks`, `Steps.same`). They make a long transcript cheap; keep them once F4 is fixed.
- The shared clock in `Frame.tsx:16-40`: one `setInterval` for the whole page that stops when nothing runs, through `useSyncExternalStore`.
- `Loader` (from `changes.ts`) with cooldown and stop, reused by ChangesPane, DataTable, FileTab and FilesPane. Build the new hooks (systematic 7) on it.
- The context ports `OpenFile`, `OpenFigure`, `OpenChangedFile` and `RepoRoot`: components ask for a capability and test for null, instead of importing App. Move them out of Frame, but keep them.
- `ChartEdit` (`Chart.tsx:60`) as the narrow port between FigureView and Chart, and the refs that keep Plotly handlers on the latest callbacks without redrawing.
- FileTab's buffers outliving the tab (`buffers.ts`), the save that sends `base` with a 409 → reload, and the conflict UI ("Show the new one" / "Save mine over it").
- Wire types only by `import type` from `src/core/wire.ts`; no copied shapes.
- The accessibility: the listbox pattern with `aria-activedescendant` (CommandBox, FilePicker, Composer), the tablist in Bell, the menu keys in ChatHead, `role="alert"`/`status` on every message, labelled icon buttons.
- `ChatPane`'s props as `Pick<…>` of the hooks' APIs: an honest narrow interface per collaborator.
