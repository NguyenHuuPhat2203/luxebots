# page-modules-b

## Done

Every file of the slice: comments removed, full names, declared types.

- `mermaid_flowchart.ts`: line parser split into `FlowLineReader`, writer into `FlowWriter`, statements dispatched by a `STATEMENT_READERS` table.
- `middle_tabs.ts`: `tabName` and `parsedOrNull` extracted; the empty `catch` is gone (F55).
- `model_pick.ts`: the router's effort limit is a named constant.
- `monaco.ts`: editor colours are a table of page variables; diagnostics options are named. `/// <reference types="vite/client">` replaced by `asset_imports.d.ts`.
- `notebook.ts`: `imageOf`, `cellOf`, `cellsOfText`; no `biome-ignore` (the colour pattern is built with `RegExp`).
- `page_export.ts`: three steps as functions.
- `page_overlay.ts`: the injected function is a self-contained class `PageOverlay`; `overlay.toString()` returns its source.
- `page_part_notes.ts`: `noteText`, `numbersOnPictures`.
- `pane_layout.ts`: `editSplit` shared by `resize` and `even`; saved layout read by `readGroup`, `readSplit`, `savedLayout`.
- `pdf_citations.ts`: `splitAtPages` out of `inWords`.
- `pdf_layout.ts`: `partsOf` split into captioned figures, framed drawings, formulas, turned text; `DrawingCollector`; thresholds named (F44). Running right edge per block and index scan for the usual gap (F46).
- `pdf_words.ts`: word building and question target split into named steps.
- `pdf_questions.ts`: `ThreadReader`; positional tuple removed.
- `pdf_reader.ts`: `PageDrawing`, `linkOf`, page-reference guard instead of `as never` (F53).
- `picture_marks.ts`: one path builder per shape.
- `plotly.ts`: `canvasSpec` and `fileSpec`; spec cache capped at 50 entries (F29); typed Plotly figure (F53).
- `preview_address.ts`: `parsedAddress`, `refusalOf`.
- `project_tile.ts`, `send_protocol.ts`, `slip_key_guard.ts`, `steer_marks.ts`, `table_page.ts`, `tool_table.ts`: names and types.
- `slips.ts`: choices per kind as functions in the `SLIP` table; `as unknown` probes replaced by guards.
- `unsaved_text.ts`: `UnsavedTexts` class; nothing runs at import (localStorage is read at first use, `pagehide` is added at the first edit) (F27, this file's half). A stored entry of the wrong shape is removed like an unreadable one; a failed write now warns on the console.
- `tests/ui/*` of the slice: names and types; comments became assertion messages where one followed.

## For the architecture docs

- `mermaid_flowchart.ts`: it reads what agents write; a chart with anything it does not know (`linkStyle`, `click`, `@{…}`) is not edited box by box, its words are.
- `monaco.ts`: the editor knows one file, not the project, so semantic diagnostics are off; no schema request, since nothing there reaches the network; no violet, which VS Code's themes use for keywords and bracket pairs.
- `page_overlay.ts`: its source is sent into the previewed page as text, so `PageOverlay` uses nothing of its module. The host is a manual popover, so it stays over an open dialog. A disabled button gets no click, so a part is picked on `pointerup`. `innerText` is read on purpose: the words as they show.
- `pane_layout.ts`: invariants: a pane is in the tree at most once, `chat` is always in it, no group is empty, no split has fewer than two kids, a split's shares sum to 1, a pane is in the tree or in `closed`. A pane unknown to a saved layout joins behind the tab shown.
- `pdf_layout.ts`: the largest letters of a line say where it is; a root or sum sign hanging between lines is no line; the last words of a figure are no part of its caption; page header and footer are never part of a figure; a lone line apart from the rest is not the figure's; a page's tables have their captions on one side; an equation number names the formula and is not part of its box.
- `pdf_words.ts`: a ligature has one width; the page number is no word of a selection spanning pages; a selection inside one formula is the formula.
- `pdf_questions.ts`: an answer is what the agent wrote after its last tool call or the app's last note.
- `send_protocol.ts`: a line that is no command makes the chat busy before the server says so; a withdraw waits for the steer's own request; `stop` takes the queue before the server answers, because the steers' images are only there.
- `preview_address.ts`: in a browser only loopback addresses are framed, and never the page itself.

## Proposed for shared names

| file | old | new | kind | why |
| --- | --- | --- | --- | --- |
| `pdf_words.ts` | `At` | `WordPlace` | type | two letters; already the local name, exported as `At` only for `PdfPicker.tsx` |
| `pdf_words.ts` | `PdfPick` | `PdfSelection` | type | it is a selection |
| `pdf_words.ts` | `under`, `bare` | `pickAt`, `searchableText` | function | say what they return |
| `pdf_reader.ts` | `Doc` | `PdfDocument` | type | abbreviation |
| `picture_marks.ts` | `begun`, `grown`, `slight`, `shifted` | `startMark`, `extendMark`, `isAccidentalMark`, `moveMark` | function | verbs and a predicate |
| `table_page.ts` | `PAGE`, `WIDE`, `beside`, `numeric` | `ROWS_PER_PAGE`, `MAX_COLUMNS`, `resolveRelative`, `numericColumns` | constant, function | meaning |
| `pane_layout.ts` | `open`, `close`, `move`, `even`, `beyond` | `openPane`, `closePane`, `movePane`, `evenSplit`, `nextOutsidePane` | function | meaning |
| `slips.ts` | `shown` | `dockedSlips` | function | "shown" has several meanings |
| `send_protocol.ts` | `Ports`, `QueueOps` | `SendDependencies`, `QueueOperations` | type | abbreviation |
| `middle_tabs.ts` | `Tab`, `after`, `keep` | `MiddleTab`, `tabAfterClosing`, `keepTab` | type, function | clashes and meaning |

Short wire-like fields (`t`, `v`, `k`, `c` of pieces and marks) are unchanged.

## Needed elsewhere

| file | what | why |
| --- | --- | --- |
| `ui/src/markdown.ts` (page-modules-a) | cache repeated parses of the same text | assigned to this slice, but the file is not in it; asked the owner, no answer |
| `ui/src/job_rows.ts` (page-modules-a) | split the complex function | same |
| `ui/src/components/PdfPicker.tsx` | import `WordPlace`, then drop the `At` export alias | the standards forbid aliases |

## New modules

| path | layer | what it holds |
| --- | --- | --- |
| `ui/src/asset_imports.d.ts` | page declarations | types of Vite's `?worker` and `?url` imports; another slice that declares the same must be merged with it |

## Not done

- F45: the formula merge still restarts after each merge (now `mergeOnce`); a union-find could change which pieces merge.
- F34: the overlay still redraws every frame while marks exist; event-driven redraw changes what the guest page shows.
- F40, F41: the truncations of `slips.oneLine` and `pdf_questions.labelOf` stay; their shared home (`fmt.ts`) is not in this slice.
- The page build was not run (the integrator runs it). `page_overlay.ts` was checked only by minifying that one file with esbuild and running the result on a stub page: after the build, try pointing at parts in a web page tab.
- `page_overlay.ts` reads `innerText` through `Reflect.get`, because `useDomNodeTextContent` cannot hold there.
- Some test comments that only described a helper or a table row had no assertion after them and were dropped.

## Checks

From the checkout root, last run, all clean:

- `npx tsc --noEmit -p .` and `cd ui && npx tsc --noEmit`: exit 0.
- `npx biome check --write` and `npx biome lint` on the slice files and `ui/src/asset_imports.d.ts`: 43 files, nothing reported.
- `node tests/support/standards.ts @../../audit-report/slices/page-modules-b.txt`: `0 comments, 0 short names`.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts <file>`, the 17 test files of the slice one by one: 52 tests pass, 0 fail.
