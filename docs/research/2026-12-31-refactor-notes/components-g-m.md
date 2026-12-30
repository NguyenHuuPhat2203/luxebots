# components-g-m

## Done

Every file of the slice: full names, named `<Component>Props` types, declared types, functions under the limits, no comment.

- `GateRecord.tsx`: `shotsOf` checks the shape instead of casting (F33); the receipt is memoized.
- `GitCard.tsx`: `HostRow`, `connectionSummary`, `shippingText`, `repoState` split out; command buttons through `CommandButton` (F23).
- `GitConnect.tsx`: `useTokenSender`, `TokenForm`, `TokenSteps`.
- `GitGraph.tsx`: `GraphHeader`, `CommitTable`; the row comparator is structural (F57 / F15).
- `GitPane.tsx`: `RemoteBar`, `RemoteButtons`, `RemoteButton` with named props (F28), `GitTabs`, `GitNotice`, `HistoryBranchSelect`.
- `History.tsx`: `useGraph` moved to `useGraph.ts`, `graphWidth` to `commit_rows.ts` (F42); no `JSON.stringify` per row (F15).
- `HumanLine.tsx`: `ResendField`, `ForkActions`; no autofocus ignore.
- `Icon.tsx`, `JobView.tsx`, `Jobs.tsx`, `Login.tsx`, `LogoMark.tsx`: names, types, small pieces.
- `InboxCard.tsx`: `MailboxRow`, `GmailSteps`; command buttons through `CommandButton`.
- `Markdown.tsx`: the text is parsed once (`useMemo`) and the component is memoized (F1, the Markdown half); one component per node kind.
- `MarkdownPage.tsx`: `usePageSaver`, `download`.
- `MarkedPicture.tsx`: gestures, zoom events and frame size in `useMarkedPicture.ts`; `Undrawn`, `NotePins`, `MarkLayer`; named constants (F29).
- `McpCard.tsx`: `McpServerRow` split into switches, roles form and secret form.
- `Memory.tsx`: split into `useNoteEditor`, `NoteEditor`, `NoteHistory` (diffs memoized), `MemoryList` (F11).
- `MessageRail.tsx`: `useTicks`; one pass over the rows per measure; sizes observed on the scroller and its children, mutations only on its children (F14).
- `Middle.tsx`: `MiddleTab`, `TabStrip`, `AddTabMenu`; `TAB_ICONS` table (F38).
- `ModelPill.tsx`: `usePillPopover`, `RadioGroup`, `ModelGroup`, `ModelsSource`.
- `Models.tsx`: one `SettingRow` table and one `SettingSelect` (F21); one import of `format.ts` (F22).

## For the architecture docs

- `Markdown.tsx`: the tree has no ids and never reorders under the reader, so a node's place is its key. A picture is drawn only where a `Pictures` provider draws it (a repo's Markdown page); in a chat it is a link or its words, because loading one from the web would tell its server the text was read. A picture alone on a line is not put in a paragraph, since a chart may stand there.
- `MarkdownPage.tsx`: a Markdown file is a page to read with the repo's own pictures and charts in place; it can be saved as one HTML file that needs nothing else.
- `Memory.tsx` / `useNoteEditor.ts`: the list is asked each time the popover opens and after each change. A note keeps the hash it was opened with and sends it with a save, so a newer note is never overwritten; a 409 asks the human.
- `GitPane.tsx`: a page whose code is elsewhere (a company server's) has the changes alone.
- `GitCard.tsx` / `GitConnect.tsx`: no token ever comes back from `GET /api/git`; the token goes only into the `/git <host>` line and stays in the field when the host refused it.
- `History.tsx`, `GitGraph.tsx`: a re-read brings equal rows as new objects, so a row re-renders only when what it shows changed. Row heights in TS (28, 30) equal those of `git.css`. A graph wider than 9 (pane) or 16 (graph tab) lanes is cut.
- `HumanLine.tsx`: only a message whose turn kept a fork point (never a steer) offers Fork from here and Edit & resend.
- `Jobs.tsx`: a finished job leaves at the end of its minute; one timer wakes then.
- `Middle.tsx`: the chat and web pages stay built while another tab is shown. `App` presses the `mclose-<id>` button for Ctrl+W; on a tab, Delete does it, so the button is out of the tab order.
- `MarkedPicture.tsx`: a diagram or SVG without a size counts as 300 by 150; flattening draws on white because the page shows a transparent picture on white; an SVG is flattened with a long side of 2000 px.
- `MessageRail.tsx`: ticks show with at least three messages and a transcript longer than its frame.
- `ModelPill.tsx`: the popover's lists get the room above the pill less its foot and padding (74 px), between 150 and 460 px.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| components/GateRecord.tsx | `shotsOf`, `GateShots({ seen })` | `gateScreenshots`, `GateShots({ screenshots })`, in `GateShots.tsx` | function/prop | used by SlipCard; meaning |
| components/HumanLine.tsx | prop `m` | `message` | prop | Transcript passes it |
| components/MarkedPicture.tsx | `FigureStage` props `f`, `src`; `StageEdit`; `flatten` | `figure`, `source`; `MarkEdit`; `flattenMarks` | prop/type/function | used by FigureView |
| components/GitPane.tsx | `Rest` | `UncommittedChanges` | type | used by App, ChangesPane |

## Needed elsewhere

| file | what | why |
|---|---|---|
| ui/src/useGit.ts | keep the previous `git` object when a re-read is equal | the Git pane and graph still re-render on an unchanged read (rows are spared by the comparator) |
| ui/src/components/Transcript.tsx, TraceLine.tsx | `memo(Prose)`; use `useCopyFeedback` | rest of F1 and F20 |
| ui/src/components/PdfTalk.tsx | stable `pdf` / `show` | `Markdown`'s memo is defeated by the new function each render (parsing is still memoized) |
| ui/src/picture_marks.ts | take `flatten` from `MarkedPicture.tsx` | F30 |
| ui/src/command_lines.ts | one `commandLine(...)` for the cards | F24 |
| ui/src/shared.tsx | `usePoll` skips a hidden page | F16/F58 |
| ui/src/middle_tabs.ts, App.tsx | `closeButtonId(tabId)` | F39 |
| ui/src/styles/git.css | heights from a `--row` custom property | F45 |

## New modules

The page is not in `tests/layers.test.ts`'s server layers.

| path | layer | what it holds |
|---|---|---|
| ui/src/commit_rows.ts | page, pure | graph width, equality of graph rows and chips |
| ui/src/rendering.ts | page | `placed` (key by place), `focusOnMount` |
| ui/src/useCopyFeedback.ts | page hook | copy to the clipboard with "Copied" |
| ui/src/useGraph.ts | page hook | rows and chips of a history |
| ui/src/useNoteEditor.ts | page hook | the open memory note |
| ui/src/useMarkedPicture.ts | page hook | gestures and zoom of a picture |
| ui/src/components/CommandButton.tsx | component | a button that runs one command line |
| ui/src/components/MemoryList.tsx, NoteEditor.tsx, NoteHistory.tsx | components | parts of the Memory popover |
| tests/ui/commit_rows.test.ts | test | equality of rows and chips |

## Not done

- F15 alternative (stable row objects from `graphRows`): the structural comparator is enough.
- F43/F44 (`useRovingChoice`, measured popover chrome) and the `usePopover` hook: `shared.tsx` is another slice's.
- CSS class renames and the `--row` property: style sheets are not this slice's.
- `ModelPill`: the roving handler stays local.

## Checks

From the checkout root, the last run:

- `npx biome check --write <slice files and new modules>`: no fixes; `npx biome lint` of the same: no diagnostics.
- `node tests/support/standards.ts @../../audit-report/slices/components-g-m.txt` and of the new files: 0 comments, 0 short names.
- `npx tsc --noEmit -p .`: clean. `cd ui && npx tsc --noEmit`: clean.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts tests/ui/commit_rows.test.ts`: 1 pass (the slice file lists no test; this one is new).
- `cd ui && npm run build`: not verified. One run ran out of memory and one timed out in `transforming` while other agents' builds ran on the machine; left to the integrator.
- Also not verified: no component is rendered by any test.

The Git pane and graph still re-render on an equal re-read: that needs `ui/src/useGit.ts` (under Needed elsewhere).
