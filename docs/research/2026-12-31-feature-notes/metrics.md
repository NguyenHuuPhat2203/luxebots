# Endorsed metrics and the source of a number

## What it does

- In an analysis task the analyst can propose a metric: a name, what it means in one sentence and the script that computes it. A card asks "Keep this definition?" with today's value. Keep keeps it; Change it sends it back with your words; No drops the proposal. It always asks, whatever the approval setting.
- From then on every analysis turn of the project is told the endorsed metrics and has to use their scripts.
- When the script changes, the metric is marked "changed" and is no longer endorsed until you keep it again.
- The Team pane has a Metrics card (metric, meaning, last value) with a button that drops one after asking.
- A number the analyst's answer rests on has a dotted gold underline. Click it: what it means, the script that computes it, the data it is from, and Open the script, Open the rows, Run again.
- In the terminal, chat apps and exports the number is plain text (exports keep the Markdown link).

## How it works

- `src/chat/metrics.ts` `Metrics`: the store, the brief of a turn, and the `endorse_metric` tool with the question it asks. The analyst passes the printed `METRIC <slug>=<number>` line; the harness runs nothing.
- `ToolQuestion` (`core/domain.ts`): a lent tool's own question. `Approvals.gate(chat, mode, questions)` puts it to the human whatever the mode or grants, and never turns it into a grant for the chat. It goes through `canUseTool`, so the run's idle timer is held while it waits. Invalid input is refused without asking.
- The script's hash is taken when the human is asked and checked again when kept, so what was read is what is endorsed.
- Endorsements are in the project's state, not the repo, so a change to the repo cannot forge one.
- A definition's slip is a tool slip with `ToolData.definition`: Approve/Deny only in chat apps, terminal and VS Code; Keep/Change it/No on the page.
- `DeveloperTurn` appends the brief to the instruction of an analysis turn and lends the tool only there, to seats without a kit of their own.
- Source link: `[value](source:<script>?data=a,b&metric=<slug> "note")`, read by `ui/src/number_source.ts` (relative paths only, no `..`, no `:`) and drawn by `components/NumberSourceButton.tsx`. A file is offered to open or run only when `GET /api/code` lists it. `plainLinks` and the terminal painter leave only the value.
- Routes: `GET /api/metrics`, `DELETE /api/metrics/<slug>` (`server/routes/metrics.ts`).
- `readMetric` moved from `chat/autoresearch.ts` to `std/metric_line.ts`.

## New modules and their layer

- `std/metric_line` (package `std`, layer 1).
- `chat/metrics` (the layer of `chat/approvals`; in `tests/layers.test.ts`).
- `server/routes/metrics` (package `server`).
- Page: `number_source.ts`, `components/NumberSourceButton.tsx`, `components/MetricsCard.tsx`.

## Stored data

- `<project>/metrics.json`: a list of `{slug, name, means, script, scriptHash, value, endorsedBy, endorsedAt}`; `value` is the shown text ("1,204,300 USD"), `endorsedAt` unix seconds, `endorsedBy` empty on a personal install (the page says "you"). No file: no metrics.

## Not done or left open

- The page was not seen in a browser (no build in this slice).
- The harness does not verify that the analyst ran the script in this turn; it trusts the passed line.
- A lapse is by the bytes of the metric's script only, not of what it imports. A line-ending change counts.
- The Metrics card refreshes on a slip's answer and a turn's end, not while a script is edited mid-turn.

## BUG?

- None seen.
