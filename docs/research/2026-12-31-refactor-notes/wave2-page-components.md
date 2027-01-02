# wave2-page-components

## Done

Lint tricks, site by site. (a) the cause is fixed, (b) plain JSX and the rule off for that file in `biome.json` (reasons in `docs/standards.md`).

| site | choice |
|---|---|
| `SideGrip` alias `FocusableSeparator`, `Splitter` `separatorProps` | b: a focusable, draggable separator; `<hr>` cannot replace it without new CSS |
| `SlipDecision` aliases `Listbox`, `ListboxOption` | b: listbox whose keys are on the list |
| `SlipQuestions` alias `RadioToggle`, `ModelPill` `radioState` spread | b: styled button that is a radio |
| `CommandBox` (3 errors), `Palette` `optionProps`/`listProps`, `FilePicker` `LISTBOX`/`optionProps` | b: listbox patterns; the `tabIndex={-1}` wave 1 added to FilePicker's options is gone |
| `autoFocus` spreads: `AddProject`, `NameForm`, `PdfFindBar`, `PartBox` | a: `ref={focusOnMount}`, the page's existing way |
| `autoFocus` spreads: `NotedLines`, `FileNoteList` | a: `ref={focusIfEmpty}` (moved from `AskNotes` to `rendering.ts`) |
| `autoFocus` spread: `PdfTalk` | a: an effect focuses the field it already holds a ref to |
| `NotedLines` `rowHandlers`, `PaneGroup` `slotProps`/`stripHandlers`/`layerHandlers`, `MountedPaneLayer` `focusHandlers`, `PdfFile` `hostProps`/`handlers` | b: written on the element |
| `PdfTalk` `cardHandlers` | a: written on the element, no rule objects |
| `MarkedPicture` `keyboardGroup` | b |
| `BrowserPane` `addEventListener` for Esc (stood in for `onKeyDown`) | b: `onKeyDown` again; ref, effect and `onEscapeRef` gone |
| `keyOfPlace` (8 blocks, `TableGrid`) | b: `key={index}`; `ui/src/place_key.ts` deleted |
| `placed()` of `rendering.ts` (`Markdown`, `MarkedPicture`, `HumanLine`, `NoteHistory`) | b: `key={index}`; `placed` deleted |
| `.map(... => ({x, place}))` (`TodoPanel`, `SlipQuestions`) | b: `key={index}` |
| template keys `row ${index}` (`NotedLines`), `output ${index}` (`Notebook`) | b: `key={index}` |
| template key `was ${index}` (`PdfPicker`) | a: the thread's id |
| `page ${n}` (`PdfPages`), `cell ${n}` (`Notebook`) | a: the page's and the cell's number are their identity: `key={pageNumber}`, `key={cellNumber}` |

Rows:

- `blocks/*` props `b`, `t`: `BlockProps` (in `blocks/Frame.tsx`) with `block`, `ThoughtViewProps` with `thought` (`steps` was done).
- `GateShots({ seen })`: `GateShots({ screenshots })`, with `gateScreenshots` in `components/GateShots.tsx`.
- `Palette` `pick`: `onPick`.
- `FilesPane` `onOpen(file, { keepTab })` (`FileOpenOptions`, `FileTree.tsx`).
- `PartBox` `onSend`/`onKeep`; `FigurePartBox` and `FigureStages` the same instead of `(note, isNow)`.
- F18: `FigureView`'s `others`, `titles`, `onOpen`, `onChanged`, `isCanvas` are one optional `canvas?: CanvasContext`.
- F16: one `RUN_STATE_LABEL` in `format.ts`.
- F14: `paintedCanvas` in `page_picture.ts` is the one scaling onto a white canvas; `figure_pictures.ts` uses it.
- F12: `blocks/Frame` re-exports are gone.
- `ChartEdit` is imported from `chart_drawing.ts`; `Chart.tsx` no longer re-exports it.
- PdfTalk stable `pdf`/`show`: memoized in `PdfPages` and `PdfTalk`; `showAnswerPage` of `usePdfJumps` is a `useCallback`.
- Already done before this area: `requestClose` in `Middle`, the office names, `useUsage`, `useCopyFeedback`, `memo(Prose)`, the Markdown parse, the `message`/`hasHeader`/`figure`/`source` props.

## Not done

- F50 (memoised pane context) and F32 (cached rectangle in `PdfPicker`): need a new design.
- F3/F6 of the office (merged meshes, cached pills): as decided before.
- Focus by `ref={focusOnMount}` at the sites wave 1 moved there is left: it is a ref that says what it does, not an attribute hidden from a rule.
- `Transcript`/`TaskBlock` keys `live${index}`, `n${index}`: the fallback of a line without an id, as before wave 1.
- No component is rendered by a test and none was looked at in a browser. Worth a look: focus on opening (add project, file name form, find bar, note fields, part box, PDF question), pane drag and drop, Esc in the browser pane, the canvas and picture views, PDF answers' page links.

## For the architecture docs

- `FigureView` takes `canvas` only in the Canvas; without it a picture file has no toolbar, saving or other versions.

## New modules

| path | imports from | what it holds |
|---|---|---|
| ui/src/components/GateShots.tsx | core/wire, api | a gate's screenshots and which gates have them |

## Checks

- `npx biome lint .`, `npx biome check .`: nothing reported.
- `npx tsc --noEmit -p .`, `cd ui && npx tsc --noEmit`: no error.
- `node tests/support/standards.ts ui/src`: 0 comments, 0 short names.
- Every file of `tests/ui/`, one after another: 53 pass. `tests/standards.test.ts` and `tests/layers.test.ts` pass.
- No page build.
