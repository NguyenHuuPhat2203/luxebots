# components-a-c

## Done
All 21 files: named `<Component>Props` types, full names, declared types, no comment, `ReactNode` returns, components under 100 lines, elements and class names kept.

- `Account.tsx`: split into SignInFacts, Versions, Subscription, ApiKey, SignOut.
- `Agents.tsx`: `useRowActions`, `AgentRow`, `AskForm`; only the `<time>` leaf (`RowTime`) redraws on the clock (performance candidate).
- `AppCard.tsx`: `APP_GUIDES` with named steps, `ConnectedBot`, the redundant `reply` prop gone (F32), request list split out.
- `AskNotes.tsx`: `NoteItem`, `SendRow`.
- `AttachmentList.tsx`: prop `remove` is now `onRemove` (only `Composer` uses it), stable keys without the index.
- `Avatar.tsx`: typed style, size constant.
- `Bell.tsx`: desktop alerts moved to `useDesktopAlerts` with deps (F34, F35), `usePanel`, `useReadMarks`, `BellPanel`, rows memoized.
- `Branches.tsx`: `branchFacts`, `BranchActions`, `locked`/`busy` instead of `still` (F48, F49).
- `BrowserPane.tsx`: split into `useWebview`, `usePagePointing`, `page_pointing`, `page_picture`; drafts bounded; `ERR_ABORTED` (F37 partly, F38).
- `CanvasPane.tsx`: `stacks()` memoized (F30), no ref written during render (F31), `TilePreview` switch.
- `ChangeDiff.tsx`: takes `diff: OpenDiff`.
- `ChangesPane.tsx`: split into `useChange`, `useChangeDiff` and child components; the diff is read again only when the open file is written, its numbers change or the turn/slip changes (F5); drafts bounded; note counts once per render (F50, F53).
- `Chart.tsx`: drawing in `chart_drawing.ts`, hand editing in the `ChartHandEditing` class (`chart_hand_editing.ts`), `Latest` instead of stale flags.
- `ChatHead.tsx`: `useChatMenu`, CopyItems, CommandItems, ExportItems, ExportForm.
- `ChatPane.tsx`: `workSummary` (F27), ChatStream, WorkDock, StartOptions, lists and sets memoized (F29).
- `CommandBox.tsx`: `usePicker`, `StepBody`, `ChoiceList` (F51).
- `CommitView.tsx`: `useCommit`, `CommitFacts`, `CommitActions`, `CommitFiles`; a failed clipboard write now says "Copy failed" (F36); `Latest`.
- `Composer.tsx`: `useComposerField`, `MessageBox`, `placeholderFor`; `useComposerKeys` gets only the callbacks it uses (F52).
- `ComposerBar.tsx`, `ComposerNotes.tsx`, `Connections.tsx`: names and types.

## For the architecture docs
- Account: the API key lives only in the form field's state; the field clears once the server answered and keeps the key only when the request failed; a refusal shows under the form.
- Agents (`OnAct`): null means the server took the action, otherwise the reason; the text is empty for a stop.
- AppCard: every button runs the same `/<app> <command>` as the chat command, one at a time; a card is polled only while open and connected. A company server maps members to server users, a personal install has an owner.
- Bell: desktop alerts wait for the first lists so that what was waiting at load is not news; they are raised only while the page is hidden or unfocused; `new Notification` throws on Android Chrome and an effect that throws would blank the app, so it is tried and alerts are switched off for the page when it fails; a page cannot open the desktop app's closed window, the app is asked to show it. `setSheet` and `titles` must stay stable for `memo` to hold.
- BrowserPane / useWebview: React must not write `src` again after the first load, later addresses go through the element; error code -3 means another address replaced the load; React drops a bare `true` on `allowpopups`, hence the string; a new page forgets the pointer overlay; a page that went away under the pointer ends the pointing silently.
- page_pointing / page_picture: an empty note makes room for a new one; a note keeps its number because the pictures show it; a picture whose notes are all on a newer one is dropped; one message takes 4 pictures; a transparent page is read on white.
- Drafts (ChangesPane, BrowserPane): kept while the page lives, at most 50 chats or tabs, the one written longest ago is forgotten first (`bounded_map`).
- ChangesPane: the change is asked again when the chat changes, a turn starts or ends, its slip comes or goes and a file is written (at most one request in 500 ms); the diff of the open file is read again only when that file's numbers or writes change, or on a turn or slip message. Sending notes leaves the change as it is, unlike the slip's "Ask for changes". The slip is the one place that answers a waiting change.
- chart_drawing: `uirevision` keeps what the human zoomed to while `fit` stays; `datarevision` makes Plotly recompute axis ends when only a title changed; an axis with a range set by hand shows it wherever it was zoomed; Plotly writes into ranges and traces, so it gets copies; `responsive: false` because the ResizeObserver knows the box; scroll zoom only when points are picked (else the wheel is the page's). `pins` must stay stable at every caller.
- chart_hand_editing: listens in the capture phase, before Plotly; `preventDefault` on pointerdown so Plotly hears nothing of a press that was taken.
- ChatHead: "keep secrets" is asked for each time; the menu closes after the click that starts the download.
- ChatPane: a new task is the composer in the middle; the composer is the same element in both layouts so typed text stays.
- CommandBox: a waiting feature is shown as `id · gate · task`; options are not tab stops, the box's keys choose.
- Composer: bare commands with a UI open it through `onOpen` (the app sends the line when the UI is not on offer); Enter steers and Ctrl+Enter or Ctrl+Q queues while a turn runs; `history` is oldest first; `refill` carries a new `n` each time; `slip.since` is ms from `Date.now()`. The composer box is a drop target, the `+` button is the keyboard way in.

## Proposed for shared names
| file | old | new | kind | why |
|---|---|---|---|---|
| components/Chart.tsx | `useSpec(url, kept)` | `useChartSpec(url, { isFromCanvas })` | function | bare boolean (F24), vague name |
| components/AskNotes.tsx | `whole` | `explainsWithoutNotes` | prop | vague |
| components/Branches.tsx | `Asked`, `asked`, `setAsked` | `NewBranchRequest`, `newBranchRequest`, `setNewBranchRequest` | type, props | vague |
| components/ChangesPane.tsx | `noted`, `rest` | `notesKey`, `uncommitted` | props | vague |
| components/GitPane.tsx | `Rest` | `Uncommitted` | type | vague |
| components/Composer.tsx (useTextarea refill) | `refill.n` | `refill.sequence` | field | short name |
| useCommands, useFilePicker, useHistoryWalk, useImages, usePalette, useTextarea | - | exported return types | type | `Composer` publishes `ReturnType<typeof ...>` for lack of them |

## Needed elsewhere
| file | what | why |
|---|---|---|
| biome.json | turn off `a11y/noNoninteractiveElementToInteractiveRole` and `a11y/useFocusableInteractive` for `components/CommandBox.tsx` (and for Palette, FilePicker, which have the same pattern) | the listbox pattern on `ul`/`li` with the keys on the container; comments are banned and the elements must stay. These 3 lint errors are the only ones left in the slice |
| components/FigureView.tsx | import `ChartEdit` from `chart_drawing.ts`, then drop `export type { ChartEdit }` in `Chart.tsx` | the type moved |
| plotly.ts | type `react`'s data and layout | `as never` in `chart_drawing.ts` (F20) |
| components/FigureView.tsx | use `pictureOfPage`'s scaling for its own copy | duplicated downscale to JPEG (F14) |

## New modules
| path | layer | what it holds |
|---|---|---|
| ui/src/bounded_map.ts | page, pure | a Map that forgets the entry set longest ago |
| ui/src/change_writes.ts | page, pure | how often each file was written since a change was watched |
| ui/src/page_pointing.ts | page, pure | the draft of notes and pictures on a web page |
| ui/src/page_picture.ts | page, DOM | the webview as a JPEG |
| ui/src/useWebview.ts, usePagePointing.ts, useChange.ts, useChangeDiff.ts, useDesktopAlerts.ts | page hooks | the I/O of BrowserPane, ChangesPane, Bell |
| ui/src/chart_drawing.ts, chart_hand_editing.ts | page, DOM | Plotly drawing; the pointer editing of a chart |
| tests/ui/bounded_map.test.ts, change_writes.test.ts, page_pointing.test.ts | tests | |

`tests/layers.test.ts` covers only `src/`, so nothing needs registering there.

## Not done
- F33: `APP_GUIDES` stays `Record<string, …>` because `BotStatus.app` is a `string` on the wire.
- F37: errors from the page are still ignored as "the page went away"; telling them apart is not possible from the rejection alone.
- F21: Electron events are typed in `useWebview.ts`, not in `desktop.ts` (not mine).
- Note list copied in AskNotes, BrowserPane, FileTab (systematic 4) and the `written` filter: FileTab is another slice.
- Performance candidate for `DataTable`, `FeatureRun`, blocks: other slices.

## Checks
From the checkout root, last run:
- `npx tsc --noEmit -p .` and `cd ui && npx tsc --noEmit`: clean.
- `npx biome check <slice and new files>`: only the 3 a11y errors in `CommandBox.tsx` named above.
- `node tests/support/standards.ts <same>`: 0 comments, 0 short names.
- `node --test --import ./tests/support/setup.ts tests/ui/{bounded_map,change_writes,page_pointing}.test.ts`: pass.
- `cd ui && npm run build`: not verified. The first run hit its 900 s limit at vite "transforming" while other slices were building on the same machine; the integrator builds once at the join.
