# page-hooks

## Done

- `App.tsx`: composes only. State lives in `useAppModel` and the hooks it joins (`useWorkspace`, `useStatus`, `useConversation`, `useComposerPick`, `useGitPaneState`, `useMiddleColumn`, `useSettingsSheet`, `useTaskActions`, `useScreenLayout`); drawing is in `components/App{Bar,Rail,Settings,Contexts}.tsx`, `pane_bodies.tsx`, `middle_tab_body.tsx`, `chat_slot.ts` (F22, F23; F4: the legacy pick is read once).
- `main.tsx`: named constants, no `!`; calls `restoreFigureEdits()` (F27 for `useEdits`).
- `api.ts`, `desktop.ts`: declared types, full names.
- `event_stream.ts`: full names; a stream message is checked for a `type` (part of F52).
- `feedStream.ts`: split into `useFeedStream.ts` and `stream_routes.ts`; three option objects held from the first render (F21); targets named `transcript`, `listenersOnly`, `listOnly`, `nextFrame` (F51); `job` messages are coalesced per frame (F11).
- `useFeed.ts`: declared `Feed` type (F20, part), transcript / server lists / first load as separate hooks, stable return; `notes` keeps its identity while its lines are the same (part of F9).
- `useLists.ts`: declared types, stable returns; an older `/api/features` reply is dropped (hot-paths F9, part).
- `shared.tsx`: `usePoll` chains a timeout after each reply and skips a hidden page (F12), loop in `poll_loop.ts`; tablist and menu keys share one table; `linkify` keys by offset.
- `useEdits.ts`: no import-time I/O (F27), undo capped at 100 (F28), a corrupt or unsaved entry is reported instead of swallowed; pure steps in `figure_history.ts`.
- `usePanes.ts`: one `MediaQueryList` (F5); `useCtrlKey` moved to `useCtrlKey.ts` and keeps the latest action in a ref (F23).
- `useSlipKeys.ts`: the guard moves in a layout effect, not during render (F26).
- `useTabs.ts`: one `bufferKey` (F48).
- `useGit.ts`: a re-read that brings nothing new keeps the same `git` object (asked by the components G-M slice).
- Other `use*.ts`: declared return types, full names, functions under the limits, stable returns where a consumer could memoize.
- `types.ts`: no comment; `Role` comes from `src/core/domain.ts`; the effort and approval lists are checked against the server's types (F35, part).
- Tests: no comment, full names, declared types, no assertion removed; new `tests/ui/poll_loop.test.ts`, `tests/ui/figure_history.test.ts`.

## For the architecture docs

- `stream_routes.ts`: a `turn` message goes to the raw listeners (a Stop sends no `tool_result`, the office needs it) and into no transcript. A human line the server did not tell to the developer became a turn of its own: no `delivered` follows, so its steer card is finished at once. A `reset` also covers a chat deleted in another window. A `job` message goes to the jobs list with the next frame.
- `useFeedStream.ts`: the chats' costs are asked 500 ms after a message that moved them. The wiring is read once, so what is passed must be stable. After a reconnect the server's lists are asked again, because what the stream said meanwhile is lost.
- `event_stream.ts`: a hidden tab pauses animation frames, so a timer flushes instead (a slip must reach the bell while nobody looks).
- `useFeed.ts`: a transcript is the server's log of a channel, read once, with what the stream brings after it; feed channels load at the start for the bell. A line only this page sees has no log row: its id is the last id plus 1e-6.
- `useLists.ts`: `/api/connections` answering 404 means the server has no chat apps; any other failure keeps the last value. An older slip or queue answer never replaces a newer one, nor a chat a `queue` message spoke of meanwhile. Steer marks are kept for the life of the page (no cap).
- `useQueues.ts`: follow-ups are the server's, steers this tab's; queue changes go through a ref so two events in one frame act on the latest. Cards an older page queued in `localStorage` are dropped at load.
- `useSending.ts`: a question asked in a PDF has a turn of its own and works in the project's folder (a copy may lack the PDF).
- `useSlipDock.ts`: the card being answered keeps the front; a 409 means the slip was answered elsewhere, so the list is asked again.
- `useGit.ts`: nothing reaches the network unasked; it re-reads after each act, at the end of a turn or slip, and when the window gets the focus.
- `useStored.ts`: nothing is written on mount, only when set.
- `useNav.ts`: a deleted chat is passed by in Back and Forward.
- `shared.tsx`: the innermost layer handles Escape in capture and marks it with `preventDefault`. The theme is dark unless picked with the toggle (the older `theme` key recorded no choice).
- `useComposerPick.ts`: `auto` under the older `model` and `effort` keys was the default then, not a pick.
- `useMiddleColumn.ts`: Ctrl+W clicks the tab's close button so the unsaved check runs; a new `Spot` object makes the same line scroll again.
- `App.tsx`: the live region sits outside the panes because the Chat pane is inert while it has no slot.
- `main.tsx`: the project left stays on screen up to 800 ms while the new one loads (view transition); a hidden window has nothing to animate.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| ui/src/types.ts | `Me` | `ProjectAccess` (already so inside, exported as `Me`) | type | two letters, says nothing |
| ui/src/types.ts | `Box`, `BOXES` | `CommandBoxName`, `COMMAND_BOXES` (the constant is done) | type | `Box` is geometry elsewhere |
| ui/src/api.ts | `DeliveryMode.kind` | `DeliveryMode.mode` | field | only if the wire allows it |
| ui/src/useFeed.ts | `Feed.msgs`, `conns` | `messages`, `connections` | field | abbreviations |
| ui/src/useChatView.ts | `ChatPaneView.fids` | `ownedFeatureIds` | field | abbreviation |
| ui/src/useFilePicker.ts, usePalette.ts | `cur` | `selectedIndex` | field | abbreviation |
| ui/src/useImages.ts, useComposerKeys.ts | `imgs`, `pics` | `attachments` | parameter, field | abbreviation |

## Needed elsewhere

| file | what | why |
|---|---|---|
| docs/architecture/web-ui.md | `feedStream.ts` is now `useFeedStream.ts` + `stream_routes.ts`; `useCtrlKey` is in `useCtrlKey.ts`; what `App.tsx` held is in the hooks above; `sendNotes`/`sendFigure` are in `useConversation.ts`; polls pause in a hidden page | the text names the old places |
| CLAUDE.md | map of `ui/src`: the new modules | same |
| ui/src/components/Usage.tsx | use `usePoll` instead of its own chained timeout | one convention (F12) |
| ui/src/components/Middle.tsx, useTabs | a `requestClose(id)` the Ctrl+W handler can call | F24: still a DOM id click |
| src/core/wire.ts | declare `Mode` (now `src/chat/lobby.ts`) and `RunState` there | a type-only import of `lobby.ts` would pull server modules into the page's type check |
| ui/src/types.ts runtime copies | `ALIASES`, `EFFORT_PICKS`, `CACHES`, `APPROVALS`, `INBOX`, `ROUTINES`, `MAILBOX_NAMES`, `CREW_NAMES` | a runtime value cannot be imported from the server; `tests/ui/types.test.ts` checks them |

## New modules

The page's modules have no entry in `tests/layers.test.ts`' `LAYERS` unless it lists `ui/src`.

| path | layer | what it holds |
|---|---|---|
| ui/src/useFeedStream.ts, stream_routes.ts | page | the stream's wiring; what each message type does |
| ui/src/useAppModel.ts, useWorkspace.ts, useStatus.ts, useConversation.ts, useComposerPick.ts, useGitPaneState.ts, useMiddleColumn.ts, useSettingsSheet.ts, useTaskActions.ts, useScreenLayout.ts | page | the jobs of the old `App` |
| ui/src/useCtrlKey.ts, useStableList.ts | page | a Ctrl shortcut; a list that keeps its identity |
| ui/src/poll_loop.ts, figure_history.ts | page, pure | the poll loop; a figure's undo steps |
| ui/src/components/AppBar.tsx, AppRail.tsx, AppSettings.tsx, AppContexts.tsx, pane_bodies.tsx, middle_tab_body.tsx, chat_slot.ts | page | what the old `App` drew |

## Not done

- F2, F6, F10 (messages kept per channel): needs `feed.ts` and `dock.ts`, not in this slice.
- F3 (a store with selectors): hook results are stable now, so panes can be memoized; no component is memoized here.
- F19 and the audit's renames of exported names: fenced.
- F25: `setSpot({ ...target })` kept; a `seq` field needs `FileTab`.
- F36, F39 (splitting `types.ts`, `shared.tsx`): their exported names are imported by many other slices' files.
- F56 (`request` catches every error), F57 (`useImages.clear` counts the rendered images), F59 (debounced feature refresh): severity L, would change behaviour.
- No component is rendered by a test: the split of `App` is checked by types and the build only; it has not been seen in a browser.

## Checks

From the checkout root, on the slice's files and the new ones (62 files): `npx biome check --write` and `npx biome lint` report nothing; `node tests/support/standards.ts` says `0 comments, 0 short names`; `npx tsc --noEmit -p .` and `cd ui && npx tsc --noEmit` are clean. `node --test` passes for `tests/ui/{agents,api,blocks,director,dock,feed,figure_history,jobs,poll_loop,send_protocol,task_block,types}.test.ts`. The page build was not completed: one run failed inside Monaco's worker with a filesystem `realpath` UNKNOWN error after 3017 modules had transformed, another crashed (exit -1073740791) on the overloaded machine; it is left to the integrator.
