# Styles: what the comments of the style sheets said

## app.css

- Design (2026-12-27): the app is a dark warm shell with cards on it. Down the left edge the projects as tiles and the tasks of the open one, each with the face of the agent whose work it is; on the cards the chat and its tools. Be Vietnam Pro for text (its Vietnamese marks are drawn for it), JetBrains Mono for data (paths, code, diffs). Dark is the default theme, `[data-theme=light]` the other. The one loud thing is the slip: a sheet of yellow paper with a folded corner, where the human signs. Gold marks the human's side only (what needs them, Send); green is an agent at work. No violet. This file holds what every part shares (tokens, buttons, fields, popovers, the sheets, the slip); shell.css the bar, the projects, the tasks and the new-task screen; panes.css, transcript.css, composer.css and dock.css their own area.
- the slip stays yellow in the dark: its ink stays dark
- buttons: a quiet fill; .primary is the one filled action in a view; .ghost has no fill; .ib is a square with an icon.
- with its name beside the icon, where there is room for it (shell.css takes it away)
- an agent's face, with a dot for how it stands: green at work, gold waiting for the human, hollow at rest
- the labels: drags go through to the scene
- a popover: its button, and the panel under it
- a card: one block of a Settings tab (an app, a routine, a table); a note: its muted line of text
- a folded card (Connections): its head is the summary, a chevron on the right; opened, its parts stack
- Git hosting: this repo's line, its left rule says whether features ship (green), wait for a host (amber) or stay in the repo; the connect panel
- the text colour, underlined: not the browser's blue, nor its visited violet, nor the human's gold
- Settings: a small window over the page, dragged by its head and sized at its corner (`useFloat` places it); on a narrow screen a sheet over the panes
- sign-in (company server)
- the Export item of that menu: format, the opt-in to keep secrets (warned), the download link
- a menu's items: the View menu, the tab menu of the panes (panes.css) and the plus of the middle column (middle.css)
- the same line of text everywhere: one muted colour, one size
- announced by screen readers, never seen
- dag: running is neutral (dashed, in the text colour), review is the human's
- the slip: the one sheet of paper on the desk, its corner folded
- what a plan gives to whom, or what the requirements ask
- the ways to answer: buttons in a row, the arrow keys move between them
- change and tool slips: the same paper and weights as a gate; the body is plain text on it
- fields
- team strip (lobby): a chip per role that works; running is neutral
- the slip that waits, under the transcript and over the composer, in the reading column

## blocks.css

- tool blocks: a card per call (a plain line and a tree for the light ones), a dot for its state, the card's left edge in the state's colour. No gold (that is the human side), no bold: the gate slip is the one bold element.
- a card: its head (dot, label), sections on a rule, a foot in the dim colour
- the state's dot; a turning ring while it runs
- rows
- no card: a status line, then a tree
- the cut mark and the buttons that look like text
- JetBrains Mono would join `|-` into a tee
- what a known CLI's output says
- the model's thinking: grey italics while it streams, one folded line after
- the Task block: a row for each subagent; its tool and its answer sit under the row, its own blocks one level in
- Todo: a done task is struck through and dim, the one in progress is in the main colour

## canvas.css

- The Canvas pane: tiles of figures; and one figure in the middle column, with its tools and its notes. A figure sits on white in both themes: charts are drawn for paper. The pins and the notes are the human's: gold.
- what can be taken hold of: a clear layer without a colour over the part under the mouse, a little darker over the picked one
- a figure in the chat: the picture as the agent drew it; a click opens it

## changes.css

- The Changes part of the Git pane: the open chat's change. The row that leads to the slip has the human's gold dot; the pane has no Approve or Reject, the slip is the one place that answers.
- what is not committed in the folder: folded under a change
- the open file's diff, under the list
- a line's number: the button that writes a note on it; the note's own number, in the human's gold, once it has one
- the notes that wait, under the pane

## composer.css

- composer: one raised box: thumbnails, the textarea, then the bar (attach, the model, for a new task who it goes to, Send)
- no room for both: the effort is told in the popover, and who works on it stays whole

## data.css

- Charts, tables, notebooks and pages to read. A chart sits on white in both themes, as the figures of the Canvas do.
- a view that is on
- what each column holds, under its name: it scrolls away with the rows

## dock.css

- The dock between the transcript and the composer (jobs panel, progress, queued messages) and the status line under the composer, both in the chat's reading column (--col, centred in the pane). Quiet: neutral surfaces, 12px text; gold stays with the human side.
- the progress panel: one header line, open for the rows
- the jobs panel: a terminal's lines (`[~] [agent] review: ... - 14 tools 0:41`, its step under it, a check's meter), in the mono face with its ligatures off so `|-` and `'-` stay what they are; running rows in the text colour, the ones that ended in the muted one; no gold, no bold
- the Team pane: people as rows with a face, then what the project's features need
- queued messages: a card each, its text cut at two lines, then Steer now, Edit, Delete
- status line: small, muted, parts apart by a middle dot

## files.css

- The Files pane: the tree.
- A file in the middle column: where it is, the editor, and the notes on its lines under it (canvas.css).
- a long path loses its beginning, not its name
- a line with a note, and where one can be written: the human's gold

## git.css

- The Git pane (the chat's change, the small history, the branches) and the Git graph, a tab of the middle column. Gold is where the human is; the lanes take the other hues. The files and diffs are the Changes part's (changes.css).
- the graph: the rows touch, so its lines run on from one to the next
- a commit of the small history: one line
- a pressed row would break the lines
- the Git graph: its columns, then the open commit beside them
- one commit
- a diff that is only read
- the branches

## middle.css

- The middle column: the strip of tabs (their pills are the panes', panes.css) over the one that is shown.
- the chat stays in sight, however many tabs
- only looked at: the next one takes its tab
- under the plus; to its left when the strip is full and there is no room
- it keeps its size: nothing in it moves while it is away

## panes.css

- The panes: a tree of splits and groups of tabs, each group a card on the shell. Tabs are pills; the gap between two cards is where they are resized. No gold here: the human's side is marked where the human acts.
- relative: the sheets sit over it
- the share of its split is the inline flex-grow
- splitters: the gap itself, a short line in it while it is pointed at or held
- a group: its tab strip, then the shown pane
- the kept pane (Chat): its content is always mounted and laid over the group's empty slot by PaneArea (inline left, top, width, height); above the groups, under the splitters' drop layers and the sheets; hidden and inert while it has no slot
- the tab's menu: over everything, at its ⋯ button
- dragging a tab: a layer over the body of every group it can land on, and the zone it would take (neutral)

## pdf.css

- A PDF to read and to ask about. The page is paper in both themes. What the mouse takes gets a clear layer, without a colour.
- one layer, one opacity: where two lines touch it is not darker
- pdf.js puts each run of words here, unseen, over its picture (as its own pdf_viewer.css does)

## preview.css

- A web page tab: an address bar over a frame that fills the rest, and the notes on its parts under it (canvas.css). The frame sits on a white page (the app brings its own look, in either theme).

## shell.css

- the screen: the bar over everything, the projects with the tasks of the open one on the shell, the panes as cards at the right
- the left column's edge: dragged to size it, a short line while it is pointed at or held
- the bar is the desktop app's title bar (its height is `BAR` of desktop/main.ts too): it drags the window, and leaves the system's own buttons their room: at the right on Windows, at the left on macOS
- the left column: a new task, the projects, and under the open one its tasks
- a project: its square, in a colour of its own, and its name
- what can be done to a row, over its end while it is pointed at
- the open one is a card that holds its tasks
- the column folded: the squares alone, a bar at the edge beside the open one
- the tasks
- the human, under both
- a new task: the composer in the middle of its card, under the team
- one of two: the picked one stands out of the groove
- the chat's head, and the way of its feature
- a narrow window: the task list is a drawer over the card
- the 3D room wants a large screen
- another project: the page that is left fades into the one that is opened

## transcript.css

- transcript: who works or speaks has their face in the margin (`--face` wide) and their words in the column; what they did between two things they said is one line that opens; the human's words are a bubble at the right
- the reading column: --col wide, centred in the pane
- the face, the name and when: the head of a stretch by one agent
- one line for a stretch of steps, or for a run of a feature's agent; opened, its blocks hang from a rule
- an agent's words: Markdown, the avatar and role above the first of a stretch, a copy button on hover
- the human: a bubble on the right; "steered" in small print under it
- a note (the page's own, or a feed's): a muted row with an icon; a failure in the danger colour
- the inbox chat is reading matter
- the end of a turn: cost and time in small print; a failed turn says why
- the message rail: a tick for each message the human sent
- life signs: only on things that are actually running, in the text colour
- Markdown: the agents' prose
- the text colour: not the browser's blue, nor its visited violet, nor the human's gold
- where a link goes when its words do not say
- a file named in the chat

