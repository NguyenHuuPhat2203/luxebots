# wave2-page-logic

## Done

- `markdown.ts` `Inline`/`MarkdownBlock` `t`, `v`, `c`: `type`, `text`, `children`.
- `notebook.ts` `Output.t/v`: `kind`, `text`.
- `chart_hit_test.ts` `ChartPart.k/i`: `kind`, `index`.
- `refill.n` and the ended turns' `n` (`dock.ts`, `desktop_alerts.ts`, `useQueues.ts`): `sequence`.
- `TaskRow.tool.ms`: `ageMs` (the diff line was already `kind`/`text`).
- `useImages` `pics`: `attachments`.
- Aliases `Me`, `Px`, `At`: gone; `ProjectAccess`, `PixelPoint`, `WordPlace` are exported and imported.
- Taken names: `Tab` is `ColumnTab`, `under` is `pickBeneath`, `Doc` is `LoadedPdf`.
- F15: `RunGroup` has `type: "run"`; no `"rows" in` probe is left.
- F2, F6, F9, F10: `Feed.channels` keeps the lines per channel; `readTranscriptView`, `sentLines`, `latestTodos`, `contextOf`, `threadsOf` take one chat's lines; `bellNotes` caches per channel list.
- F7: `unsaved.put` takes a getter read when written; `unsaved.has` answers yes/no without building the text.
- F24/F39: `Tabs.requestClose(id)` holds the unsaved question; Ctrl+W calls it; the `mclose-` DOM id is gone.
- F1/F20 copy: `TraceLine` `CopyButton` uses `useCopyFeedback`.
- F24 command lines: `commandLine(...)` in `command_lines.ts`, used by the Settings cards and `routineLine`.
- `useSpec(url, kept)`: `useChartSpec(url, { isFromCanvas })`, `specAt` the same.
- `plotly.ts` declares its own `Plotly` type; `chart_drawing.ts` has no `as never`.
- `useUsage` is in `useUsage.ts` and polls with `usePoll`.
- `hasNoteBeyondFold` is in `change_view.ts`; `ChangeDiff` uses `clipDiff`'s own `DIFF_FOLD_LINES`.
- `flattenMarks` and its painters are in `mark_painting.ts` (not `picture_marks.ts`: the tests type-check without the DOM library).
- The stream's project comparison is `streamStep` in `api.ts`, with `tests/ui/stream_step.test.ts`.
- Already done before this wave: `usePoll` skips a hidden page; `useGit` keeps an equal re-read; the six hooks export their return types; `parseMarkdown` caches.

## Not done

- One- and two-letter fields that no row of the lists names: `Row.n`/`LineNote.n`, `When.n`, `MarkAt.i`, `FlowSelection`/`OpenPart` `k`/`i`, `mermaid_flowchart` `k`, `PagePartNote.n`, `Word.i`, `JobRow.ms`, `Thought.ms`, the `w`/`h` of boxes.
- `lib` rows kept on disk or sent by others (`Box.w/h`, Plotly's `_size`, `FigureMark`): kept.
- F40 truncation helper: the two cuts differ (`max - 1` against `trimEnd`); no gain.
- F36 to F38 module splits, F3 (store with selectors): in no row as work to do here.
- F17/F43 (`usePopover`, `useRovingChoice`), `RUN_STATE_LABEL`, `FigureView`'s `ChartEdit` import and picture scaling: component files, restructured next.
- F21 Electron event map in `desktop.ts`: the events are typed in `useWebview.ts`; no gain.
- `types.ts` runtime copies of server constants: stay, as decided.

## For the architecture docs

- The page keeps one transcript per channel (`ChannelLines`); a batch copies only the channels it touches, and a chat's view is recomputed only when its own lines, its features' lines or the features change.
- An unsaved file text is read from the editor when it is stored (400 ms after typing stops, or when the page is left), not on every key.
- Closing a tab with unsaved text asks first, whether by its button, the Delete key or Ctrl+W (`Tabs.requestClose`).
- A stream message naming another project is delivered once and ends the stream; one naming the shown project is dropped (`streamStep`).
- `bellNotes` orders the notes of all channels by time.

## New modules

| path | imports from | what it holds |
|---|---|---|
| ui/src/mark_painting.ts | core/wire, canvas_view, picture_marks | a picture with its marks painted into it (DOM) |
| ui/src/useUsage.ts | core/wire, api, shared | what the agents use of the machine, polled |
| tests/support/transcript.ts | core/wire, ui/src/feed | `transcriptOf` for the transcript tests |

## Checks

- `npx tsc --noEmit -p .` and `cd ui && npx tsc --noEmit`: no error.
- `npx biome check --write` and `npx biome lint` on the touched files: nothing left.
- `node tests/support/standards.ts <touched files>`: 0 comments, 0 short names.
- Each of the 53 files of `tests/ui/` alone, one after another: all pass.
- No page build, and no component was looked at in a running app.
