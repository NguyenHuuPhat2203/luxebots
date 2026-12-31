# Pictures for words

## What it does

Controls that were words only, or a typed character standing for a picture, now show a picture beside the word.

- The Git pane's tabs Changes, History and Branches have an icon each. In a narrow pane only the icons stay; hovering one shows its word.
- The Chat tab of the middle column has an icon.
- The arrow after "Thought for ..." and between the levels of a command box's header is a drawn chevron.
- Your corner at the bottom left shows a face in your gold instead of a letter.
- A running job's progress is a drawn bar, green for what is done.
- Word and Paragraph under a PDF, This task and All tasks on the Canvas, and the Table, Picture, Notebook, Page and Text switch of a file have an icon each.

## How it works

- `ui/src/styles/shell.css`: a `.segmented` label is an inline flex row, so an `Icon` or an `Avatar` may stand before its word; the icon is 16px. An `Avatar` takes its size from the caller.
- Git tabs: each radio has an `aria-label`, so hiding the word (container query, pane 400px or narrower, in `git.css`) does not change its name; the label has the `title`.
- `Avatar` has an optional `color`; `UserCorner` passes the accent gold. The face's look still comes from the name (`office/colors.ts`).
- `meterBar` (block characters) is now `meterPercent` in `ui/src/blocks.ts`; `JobView.tsx` draws the bar. It is used by the page only: nothing sends those characters to a terminal or a chat app.
- New icons (Lucide style): `table`, `notebook`, `whole-word`, `pilcrow`.

Changed: `GitPane.tsx`, `Middle.tsx`, `Thought.tsx`, `CommandBox.tsx`, `UserCorner.tsx`, `Avatar.tsx`, `JobView.tsx`, `blocks.ts`, `PdfFoot.tsx`, `CanvasPane.tsx`, `FileView.tsx`, `Icon.tsx`, `shell.css`, `git.css`, `blocks.css`, `canvas.css`.

Kept as they are, on purpose:

- The two letters of a project's tile.
- Keyboard keys written as words ("Enter choose", "Esc back").
- The percent or Fit of the PDF zoom.
- `+12 -3` line counts.
- Separators in running text (for example "Settings › Connections" and the keys line of the command box).
- The Bell's tabs.
- The Canvas figure's version switch (v1, v2) and the choices of the part box: they are values, not places.

## New modules and their layer

None.

## Stored data

None.

## Not done or left open

- The composer's Single and Squad belong to another slice.
- Nothing was looked at in a browser; the 400px width at which the Git tabs drop their words is computed, not measured.

## BUG?

None seen.
