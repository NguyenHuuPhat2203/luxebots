# Slice components-d-f

## Done

All files: named `<Component>Props`, destructured, declared return types, no comment, no short name.

| file | change | findings, performance |
|---|---|---|
| components/Dag.tsx | `DagEdge`, `DagBox`, `ArrowMarker`; node lookup by `Map`; `estimateSubagentCost`; `DagNode` no longer exported | F43, part of F44 |
| components/DataTable.tsx | `useTablePage`, `useColumnSummary`, `useCellNotes`; `TableBar`, `TableGrid` with a memoized row, `TableFooter`, `ColumnHolds`; notes looked up by row and column | F1, F6, F10 |
| components/DiagramPicture.tsx, Face.tsx, FeatureSteps.tsx, FieldForm.tsx, FilePicker.tsx | names and types; `void` on the form's promise | part of F54 |
| components/FeatureRun.tsx | run facts memoized on the run; only `Elapsed` follows the clock | F2, F28 |
| components/FigureView.tsx | split into `useFigureContent`, `useFigureNotes`, `useFigureTools`, `useFigureSend`, `useStageEdit`, `figure_parts`, `figure_pictures`, `FigureBar`, `FigureToolbar`, `FigureStages`, `FigurePartBox`, `FigureSources` | F8, F18 (parsed in one place), F19 (narrowed, no casts), F22, F40 (named constants) |
| components/FileTab.tsx | split into `useFileOnDisk`, `useMonacoEditor`, `useEditorBuffer`, `useRevealLine`, `useNoteGutter`, `useFileSave`, `note_gutter`, `editor_text`, `FileNoteList` | F9, F39 |
| components/FileView.tsx | `FORMS` is a table of named fields; `ViewSwitch`, `useTextView` | F23 |
| components/FilesPane.tsx | `FileTree`, `FileRows`, `NameForm`; named tree indents | F41 |
| blocks/Frame.tsx | chrome only; clock, openers, expansion and `Path` moved out, re-exported for other slices; each block subscribes to its own key | F4, F12, F45, F46 |
| blocks/TaskBlock.tsx | rows memoized, memoized `SubagentRow`; only elapsed times and the running footer follow the clock | F3 |
| blocks/BashBlock.tsx | `Command`, `Output`; only the running duration follows the clock | |
| other blocks | split under the limits; `useFold` replaces the repeated fold code | part of F47 |

New test: `tests/ui/table_refresh.test.ts` (the column summary is counted again only for a write of the open table, a write that names no file, or a turn event).

## For the architecture docs

- blocks/clock.ts: one clock for the whole page ticks every 100 ms and runs only while something listens. Only small elapsed-time components should subscribe.
- blocks/expansion.tsx: Ctrl+O opens or folds every block; it takes over the browser's "open a file", in the composer too. It listens only while the transcript is on screen (the transcript stays mounted while its pane is hidden).
- blocks/openers.ts: components ask for a capability (open a figure, a file, a changed file) and test for null; a path inside the open repo is shown from its root.
- blocks (TaskBlock): a folded Task block keeps 4 rows, failures first and running ones last; a custom agent's colour is never gold or violet.
- components/DataTable.tsx: aborting the summary request stops the server counting for a table nobody looks at; a page that got shorter moves to its last page; marks and the page are kept per chat, file and sheet for a tab picked again.
- components/FigureView.tsx: two versions with the same bytes share one address, so the last one is taken; a file written again keeps its notes (keyed by the stack, not the address); a newer version takes the place of the newest one on screen unless it has notes or unsaved changes; sending saves unsaved changes first, so the agent sees what the human sees; transparent pictures are read on white.
- components/FileTab.tsx: a text with nothing unsaved follows the file on disk, one with changes is left alone and the human picks; a line that was asked for is scrolled to once; a model flush comes from the disk, and an undo sets its version only after the change event (hence `queueMicrotask`).
- components/FilesPane.tsx: open folders are kept while the page lives; a new name's selection covers the name, not its folder or ending.
- components/Dag.tsx: a subagent's USD is the turn's cost split by tokens (an estimate).

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| blocks.ts | `TaskRow.desc/req/tok` | `description/requests/tokens` | fields | abbreviations (F55) |
| blocks.ts | `traceInput` | `resultFacts` | function | it reads a trace's facts |
| blocks/* and users | prop `b`, `t`, `s` | `block`, `thought`, `steps` | props | one letter |
| blocks/openers.ts users | `OpenFigure`, `OpenFile`, `OpenChangedFile`, `RepoRoot` | `…Provider` | exports | they are providers |
| components/FilePicker.tsx | `cur`, `pick` | `chosenIndex`, `onPick` | props | names |
| components/FigureView.tsx | `canvas` | `isCanvas` | prop | boolean |
| components/FileTab.tsx, FileView.tsx | `at` | `openedAt` | prop | `at` is no name |
| components/FilesPane.tsx | `open`, `typed`, `find`, `onOpen(file, boolean)` | `openFile`, `hasUnsaved`, `shouldFocusFind`, `onOpen(file, { keepTab })` | props | F25 |
| components/Dag.tsx, ChangeDiff | the fold of 40 diff lines | `DIFF_FOLD_LINES` in blocks.ts | const | F15 |

## Needed elsewhere

| file | what | why |
|---|---|---|
| every importer of `blocks/Frame` outside this slice | import from `components/Path`, `blocks/clock`, `blocks/openers`, `blocks/expansion` and drop the re-exports of Frame | F12, no shim should remain |
| unsaved_text.ts, editor_buffers.ts, useTabs.ts | let `unsaved.put` take a getter read at write time | F7: the whole text is still built on every keystroke (a getter on the object alone would outlive its disposed model) |
| biome.json | allow `noArrayIndexKey`, `a11y/noAutofocus` and the listbox a11y rules where they cannot hold, then remove the workarounds below | see Not done |
| components/Agents.tsx | share `RUN_STATE_LABEL` with FeatureRun | F16 |
| components/Chart.tsx | drop `useSpec`'s always-true second argument | F24 |

## New modules

The page is outside `tests/layers.test.ts`, so there is nothing to register. All under `ui/src/`, layer "page".

| path | what it holds |
|---|---|
| blocks/clock.ts, openers.ts, expansion.tsx, expansion_store.ts, useFold.ts | the parts of Frame and the fold hook |
| components/Path.tsx, Elapsed.tsx | a repo path; a ticking duration |
| components/TableBar.tsx, TableGrid.tsx, TableFooter.tsx, ColumnHolds.tsx | parts of DataTable |
| useTablePage.ts, useColumnSummary.ts, useCellNotes.ts, table_refresh.ts | DataTable's state |
| components/FigureBar.tsx, FigureToolbar.tsx, FigureStages.tsx, FigurePartBox.tsx, FigureSources.tsx | parts of FigureView |
| useFigureContent.ts, useFigureNotes.ts, useFigureTools.ts, useFigureSend.ts, useStageEdit.ts, figure_parts.ts, figure_pictures.ts | FigureView's state and pure parts |
| useFileOnDisk.ts, useMonacoEditor.ts, useEditorBuffer.ts, useRevealLine.ts, useNoteGutter.ts, useFileSave.ts, note_gutter.ts, editor_text.ts, components/FileNoteList.tsx | parts of FileTab |
| components/FileTree.tsx, FileRows.tsx, NameForm.tsx | parts of FilesPane |
| place_key.ts | `keyOfPlace`, see below |

## Not done

- Lint rules dodged, not fixed, instead of `biome-ignore` comments: `keyOfPlace(index)` hides index keys from `noArrayIndexKey` (lines that repeat, where the place is the identity); FilePicker spreads `role` and `aria-selected`; NameForm and FileNoteList spread `autoFocus`. The integrator may prefer rule overrides.
- One attribute changed: FilePicker's options now have `tabIndex={-1}`.
- F7 and F15, F16, F24, F25: need files of other slices (above).
- F13: FeatureRun still imports `Nested` from blocks/TaskBlock.
- F40: the pin colours are named constants, not read from the CSS variables.
- F42: open folders are still keyed by path only and filled during render (severity L; changing it changes behaviour).
- F44: the SVG marker id `arr` is still global (severity L).
- No component is rendered by any test: the splits are checked by types and lint only. Worth a look by hand: the Canvas figure view (tools, save, send), the file tab (notes, save conflict), the data table, the files tree, Ctrl+O.

## Checks

From the checkout root; files = the slice file plus every new or changed `.ts`/`.tsx`.

| command | result |
|---|---|
| `npx tsc --noEmit -p .` | clean |
| `cd ui && npx tsc --noEmit` | clean |
| `npx biome check --write <files>`, `npx biome lint <files>` | 69 files, nothing reported |
| `node tests/support/standards.ts <files>` | 0 comments, 0 short names |
| `node --test --test-timeout=120000 --import ./tests/support/setup.ts tests/ui/table_refresh.test.ts` | 2 pass |
| earlier the same session: all of `tests/ui/*.test.ts` and `tests/layers.test.ts` | 154 pass |
| `npm run build` in `ui/` | NOT verified: one attempt died with "memory allocation failed" in vite (overloaded machine), not repeated on the integrator's instruction |
