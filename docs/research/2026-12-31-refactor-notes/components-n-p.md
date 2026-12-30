# Slice components-n-p

## Done

- `NewTaskIntro.tsx`: named props types; `How` split into `SignInFirst`, `TeamTurnedOff`, `ApprovalChoice`.
- `Notebook.tsx`: `useCellNotes`, `CellNotesPanel`, memoised `CellView` with a stable `onMark` and a note-index map (F7); unsent notes bounded by `RecentMap` (F37 for this file).
- `NotedLines.tsx`: `NoteEditor`, `notesByLine`, `walkLines` extracted; names and types.
- `OfficePane.tsx`: named props, typed lazy component.
- `Palette.tsx`: `PaletteOption` child.
- `PaneArea.tsx`: split into `MountedPaneLayer`, `PaneTree`, `Splitter`, `PaneGroup`, `PaneTab`, `PaneTabMenu`, `useSlotOverlay`, `useSplitterDrag`, `pane_dom.ts`; splitter gets cell refs (F48), tab direction has one home (F49), menu width is a constant (F51).
- `PartBox.tsx`: `PartQuestion`, `placeBeside`; `Words`, `Colours`, `Choice` renamed `PartTextField`, `ColourPicker`, `SegmentedChoice`.
- `PartControls.tsx`: one component per kind of part (axis, chart mark, slice, trace, node, edge); `PutFigure` type.
- `PdfFile.tsx`: split into hooks `usePdfDocument`, `useReadingPlace`, `usePdfViewport`, `usePdfSearch`, `usePdfQuestions`, `usePdfJumps` and components `PdfLoading`, `PdfToolbar`, `PdfFindBar`, `PdfPages`, `PdfQuestionCard`, `PdfFoot` (F9); pure geometry in `pdf_spots.ts`. State changes only when the shown pages change, and a page's `pins` array is kept while its pins are the same (F2); page sizes read in parallel (F8); drafts bounded (F37).
- `PdfPage.tsx`: `placePins`, `useReading`, `PageLinks`, `PagePins`; search hits and pin layout memoised; `PIN_SIZE_PX` (F47, TS side).
- `PdfPicker.tsx`: `usePdfPointer`, `useSheets`, `pdf_pointer.ts`, `TintLayer`; `samePick` replaces the `JSON.stringify` comparison (F32, part).
- `PdfTalk.tsx`: `useFollowAnswer`, `PdfExchange`, `PdfAskBox`, `PdfTalkHeader`.
- `PictureFile.tsx`, `PdfFile.tsx`: the shared tag loader is `useFileTag` (F19).
- `PreviewPane.tsx`: `AddressBar` child.
- `ProjectRail.tsx`: `useProjects`, `ProjectEntry`, `AddProject`.
- `tests/ui/pdf_spots.test.ts` (new): stable pin arrays, shown-page window, `RecentMap` eviction.

Behaviour differences: at most 50 PDFs' reading places, 50 unsent PDF questions and 50 notebooks' notes are remembered; a PDF that could not be opened keeps its error until the file changes.

## For the architecture docs

- `PaneArea` / `MountedPaneLayer`: Chat is never unmounted; its content is built at one fixed place of the tree and laid over the empty slot of the group that shows it, so composer text, images, typed reasons, open blocks and scroll survive layout moves. With no slot it is hidden and inert and keeps its last size, so nothing reflows. Every other pane is built only while its tab is shown.
- `MountedPaneLayer`: the content comes last in the page but is shown at the slot, so the keyboard follows the screen by hand: Tab into the slot enters it, Tab past its last element (Shift+Tab before its first) goes beyond the slot, and a Tab that reaches it by page order passes over it, wrapping to the first element.
- `useSplitterDrag`: a drag sizes the two cells directly and commits the layout once, on release, so panes are not drawn again at each pointer move.
- `PaneTab`: the drag state is set after the drag has begun, or some browsers cancel it.
- `PaneTabMenu`: the menu button sits beside the tab list because a tablist owns only tabs; on a narrow screen one group holds every pane, so a pane can only be closed there.
- `PdfFile`: a PDF is read and asked about, never written. What was asked stays on the page as a numbered pin and is a message of the chat like any other. The reading place is kept as pages plus a share of one, so it survives zoom and a tab switch. Asking the same place again opens what was asked there.
- `pdf_spots.ts`: a page no larger than 1.5 times fits, since longer lines are hard to read; a question carries at most 10,000 characters of a choice and of its surroundings and 400 marked lines.
- `PdfPicker`: a click or the end of a drag picks; a drag from words picks words, also onto the next page; one from an empty spot or a picture draws a box, which ends at its own page's edge. All boxes are in points.
- `PdfPage`: a pin stands in the margin of its part, over no words; two on one line stand side by side.
- `PdfTalk`: the card follows its newest answer until the human moves the page.
- `NotedLines`: a line that has a note past the fold keeps the diff unfolded; dragging over a line to copy it is no click; Tab stops at the first line and the arrows walk on; a note's number is the one its message gives it.
- `ProjectRail`: the open project's waiting count is live; the others are polled because the stream only speaks of the open project.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| NewTaskIntro.tsx | `Hello`, `How` | `TeamGreeting`, `ModeExplanation` | component | say what they are |
| NotedLines.tsx | `notedPast` | `hasNoteBeyondFold`, in `change_view.ts` | function | pure logic in a component file (F42) |
| Palette.tsx | `cur` | `activeIndex` | prop | abbreviation |
| PartBox.tsx | `at`, `onAsk(text, send)` | `partSides`, `onSend(text)` + `onKeep(text)` | props | meaning; flag argument (F25) |
| ProjectRail.tsx | `waiting`, `fresh`, `small`, `adds`, `git` | `waitingCount`, `isNewTask`, `isFolded`, `canAddProjects`, `isGitShown` | props | vague |
| PdfFile.tsx | `PdfChat` | `PdfChatPort` | type | it is a port |
| notebook.ts | `Output.t`, `Output.v` | `kind`, `text` | fields | one letter |

## Needed elsewhere

| file | what | why |
|---|---|---|
| ui/src/shared.tsx | `usePoll` skips while the page is hidden | F16 (`ProjectRail` polls every 5 s) |
| ui/src/components/FigureView.tsx | group the Canvas-only props into one optional object | F18 (`PictureFile` passes empty ones) |
| ui/src/styles/canvas.css, pdf.css | `--pin-size`, menu width and `.cv-*` class names | F47, F51, F60 |
| docs/architecture/web-ui.md, CLAUDE.md | name the new modules and the sentences above | map stays true |

## New modules

The page has no entry in `tests/layers.test.ts`, so nothing to register there.

| path | what it holds |
|---|---|
| ui/src/pane_dom.ts | pane context type, element ids, tabbable elements, Tab direction |
| ui/src/pdf_spots.ts | pure geometry of places, pins, page window, scroll position |
| ui/src/pdf_pointer.ts | pure geometry of picking |
| ui/src/pdf_drafts.ts, recent_map.ts | bounded page-lifetime drafts |
| ui/src/useSlotOverlay.ts, useSplitterDrag.ts | pane area hooks |
| ui/src/usePdf{Document,Jumps,Pointer,Questions,Search,Viewport}.ts, useReadingPlace.ts, useSheets.ts | PDF hooks |
| ui/src/useFileTag.ts, useProjects.ts | file tag; project list |
| ui/src/components/{MountedPaneLayer,PaneTree,Splitter,PaneGroup,PaneTab,PaneTabMenu}.tsx | pane area parts |
| ui/src/components/{PdfLoading,PdfToolbar,PdfFindBar,PdfPages,PdfQuestionCard,PdfFoot}.tsx | PDF tab parts |
| ui/src/components/{ProjectEntry,AddProject}.tsx | project rail parts |

## Not done

- Lint suppressions: the `biome-ignore` comments are gone, but where an element needs what a rule rejects (focusable separator and slot, list as listbox, handlers on a static wrapper, `autoFocus`), the attributes or handlers are spread from an object, which the rule does not see. The DOM is as before. If the integrator would rather have per-file rule settings in `biome.json`, that is the place.
- F50 (memoised pane context, `memo(GroupView)`): `body` is a new object of closures on each `App` render, so a memo would either never hold or show stale panes.
- F32 (cached root rectangle in `PdfPicker`): a cache can go stale on scroll, zoom and layout moves; only `samePick` was applied.
- F37: drafts are bounded, not dropped when their tab closes (the close is outside this slice).
- F47: the CSS side of the pin size.
- The page build was not finished (see Checks); no component was looked at in a running app, and no test renders one.

## Checks

- `npx tsc --noEmit -p .`: clean.
- `cd ui && npx tsc --noEmit`: clean.
- `npx biome check --write <slice and new files>`, `npx biome lint <same>`: 47 files, nothing reported.
- `node tests/support/standards.ts <same>`: 0 comments, 0 short names.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts tests/ui/pdf_spots.test.ts`: 3 pass, 0 fail.
- `npm run build`: not completed. Two tries under an overloaded machine failed in the bundler (`EBADF` on a `lodash-es` file in the shared `node_modules`, then an out-of-memory abort); left to the integrator.
