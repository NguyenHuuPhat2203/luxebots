# Challenge this: the method reviewer in an analysis chat

## What it does

In a data analysis, an answer of the analyst that holds a number has a button `Challenge this` under it, once the chat is idle. A second agent, the method reviewer, then tries to break the answer by running code. It reads the project, runs commands (asked about as `/settings approval` says) and writes only into `review/` folders. Stop stops it.

It answers with a card: `Challenge: N objections` (or `Challenge: nothing found`), each objection led by `Blocks the claim.` or `Weakens it.`, then what it tried and found clean. `Send to the analyst` sends the objections as your next message and asks for an answer to each by its number; `Dismiss` closes the card. The card stays in the chat and in exports. The terminal chat and the chat apps show it as plain text, without the buttons.

When a turn of the analyst writes or changes a `report.md` under `analysis/`, the challenge starts by itself right after that turn, once per version of the report, and the card says the app started it. `/settings challenge off` turns that off (`on` again brings it back); the button keeps working. A challenge is paid like any run of the chat and uses the model picked in the composer.

## How it works

- `src/agents/lobby_agents.ts` `MethodReviewAgent`: persona `method-review`, structured result (objections with weight, what was checked), tools Read, Glob, Grep, Edit, Write, Bash, no subagents, its own session `method-review` per chat (cleared with the chat).
- `src/chat/developer.ts` `DeveloperTurn.review`: the same turn machinery as the developer's (conductor, changes, data guard, shell watch, approvals gate, web watch, fleet control, trace under the role `method-review`, slots, aftermath). The write fence is checked first (`review/` folder inside the chat's folder), then the analysis's own guard (an existing data file is not edited, claims of other jobs).
- `src/chat/challenge.ts` `Challenges`: builds the claim from the chat's log (the request, the commands and their output, the files written with Write/Edit, the answer), runs the reviewer, publishes the card, settles it, and watches `analysis/**/report.md` around a developer turn. The log is the only state of a card; a card is settled by a later notice that names its id, so both survive a reload and a fork.
- `src/chat/lobby.ts`: `challenge` starts it through `Turns` (so it is the chat's running turn and Stop reaches it); the automatic one runs inside the developer's turn, so a queued follow-up waits for it.
- The card is a `notify` message with a `challenge` field, not a new message type: every other surface shows its `text`.
- `src/server/routes/challenge.ts`: `POST /api/challenge {chat,row,model,effort}`, `POST /api/challenge/answer {chat,card,choice,model,effort}`.
- Page: `ui/src/challenge.ts` (pure), `useChallenge.ts`, `components/Challenge.tsx`, `styles/challenge.css`; a context in `ChatPane.tsx`, used by `TranscriptRow.tsx`.

## New modules and their layer

- `chat/challenge`: the layer of `chat/answer_check` (added to `tests/layers.test.ts`).
- `server/routes/challenge`: `server`.
- `chat/turn_reader.ts` gained `printedEntry`, used by the self-check and the challenge.

## Stored data

- `<project>/challenges.json`: a list of `"analysis/<topic>/report.md:<sha256>"` already challenged on its own. Absent means none.
- `settings.json`: `"challenge": {"on": false}` when switched off. Absent means on.
- The chat log: `notify` messages may carry `challenge {card, objections[{weight, lead, text}], checked, startedBy}` or `settles` (a card's id). Older logs have neither.

## Not done or left open

- The sketch shows `Explain` beside the button. No button under an answer existed (`Explain` is on figures and PDFs), so only `Challenge this` was added.
- Only Write and Edit are fenced. A shell command can write anywhere the chat's commands can; what it changes is watched and lands in the chat's change, and changed data files are reported.
- What the reviewer writes is part of the chat's change, so a waiting change slip is put again with it.
- A report version is marked as challenged when its run starts: a run that fails or is stopped is not repeated on its own.
- Two chats working in one folder: a report one writes during the other's turn is challenged in the other.
- Not tried in a browser.

## BUG?

Nothing noticed.
