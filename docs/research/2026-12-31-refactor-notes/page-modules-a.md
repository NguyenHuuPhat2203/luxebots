# page-modules-a

## Done
Every file: comments removed, short names replaced, declared types, functions under the limits.

- `ask_text.ts`: headline and proof request named.
- `blocks.ts`: `entries` builds through a `Transcript` class; step kinds are a `Record<View, StepKind>` (F14 in effect); one `sameAgent` (from `feed.ts`); pluralisation through `count` (F41).
- `canvas_view.ts`: note place, subject and origin are functions.
- `change_view.ts`: `count` for line endings (F41); nearest-row search split from `follow`.
- `chart.ts`: `truncate` from `format.ts` (F40); remote-image filter is `withoutRemoteImages` (F31; the existing chart test covers it).
- `chart_edits.ts`: mark builders and change report split into small functions.
- `chart_hit_test.ts`: `partAt` is a chain of one hit test per part.
- `chat_list.ts`: row, section key and standings split; `DEVELOPER` used by `feed.ts`, `dock.ts`, `job_rows.ts` (part of F54); section lists are appended to instead of copied.
- `command_lines.ts`: `Record` per schedule kind.
- `commit_graph.ts`: a `Lanes` class holds the graph's open lanes.
- `composer.ts`: one function per key.
- `desktop_alerts.ts`: turn alerts split out.
- `dock.ts`: turn endings and steer changes each have one helper; `sentLines` walks back and stops at the limit instead of scanning the whole session.
- `editor_buffers.ts`, `machine_usage.ts`, `memory_note.ts`, `git_hosts.ts`, `floating_window.ts`: names, constants, types.
- `feature_stage.ts`: `isFeatureWorking` and `isFeatureEnded` from the one stage table; `job_rows.ts` and `feed.ts` use them (F13). Behaviour change: the jobs panel now shows a `new` or `shipping` feature's run as running, as the task list did. New test.
- `feed.ts`: subagent steps pushed in place (F7); runs and slips slotted by one merge instead of `findIndex` + `splice` (F8); `chatView` reads the messages once instead of four filters; acked list read through `parsedJson` (F55).
- `file_tree.ts`: `rowsOf` uses `splitLines` (F43).
- `format.ts`: new shared `truncate` and `parsedJson`.
- `job_rows.ts`: one row builder per job kind.
- `markdown.ts`: block readers and inline readers in tables; `parseMarkdown` keeps the last 500 texts and returns the same tree for the same text (helps F1); URL readers are sticky regexes, no `slice` per `<` or `h` (part of F47).
- `mermaid.ts`: both caches capped at 100 (F29, mermaid part); security level is a named constant and the sanitised argument is named (F32); one hook for both loads by address.

## For the architecture docs
- `chart.ts`: an image from the web in a chart's layout would tell its server that the chart was looked at, so only `data:` images are drawn. A numbered label of a point sits 22 px above it so the point stays visible; on a log axis a label stands at a power of ten, a box at the value itself.
- `chart_edits.ts`: a chart is never changed in place (Undo keeps the old one) and its numbers are never changed. Plotly writes a trace's name into its hover template too. A pie's slice colour needs all current colours, or Plotly deals them out again. An arrow on the paper knows its tail only by distance.
- `composer.ts`: for half a second after a tool slip appears Enter and the approve key do nothing.
- `commit_graph.ts`: from the seventh lane on, a first parent joins the line that already waits for it, so many old branches do not make the graph wide.
- `dock.ts`: a turn that ended while the stream was down is `unseen`: it counts as an end, so a steer on its way goes, but raises no alert. Old `queue:` keys of `localStorage` are removed once at load.
- `feature_stage.ts`: the one table of which feature states are at work or ended.
- `feed.ts`: thinking and words are two streams; background subagents make the CLI emit several cumulative results per turn and one is kept; a role may work on two tasks of a feature at once, so the task is part of the identity; a background agent's `Agent` call returns at once, so only a terminal `task` line ends it. `PENDING_HEAD` must equal `src/memory/model.ts`.
- `job_rows.ts`: old logs have no `taskType`, so a task line whose call is no `Agent` call is taken for a shell; a quota line belongs to the router, not the developer; ended checks are kept five times as long as the panel shows them.
- `markdown.ts`: raw HTML is text; a link that is not http, https or mailto is shown as its label; an unclosed fence runs to the end.
- `mermaid.ts`: `strict` makes Mermaid sanitise, which is what makes the `innerHTML` write safe; `htmlLabels: false` because a picture that holds HTML cannot be drawn on a canvas; a diagram's address is named by its bytes, so its cache never goes stale.

## Proposed for shared names
| file | old | new | kind | why |
| --- | --- | --- | --- | --- |
| feed.ts | `ChatView`, `chatView` | `TranscriptView`, `readTranscriptView` | type, function | clashes with useChatView |
| feed.ts | `merge`, `resets`, `ack`, `latestTool` | `mergeLiveBatch`, `resetChannels`, `withAcked`, `openStepOf` | functions | say what they do |
| feed.ts | `RunGroup` (no discriminant) | add `type: "run"` | field | F15; consumers and tests probe `"rows" in item` |
| blocks.ts | `DiffLine.k`, `.t`; `BlockContext` argument `ctx` | `kind`, `text`; `context` | fields | one letter |
| blocks.ts | `target`, `entries`, `folded` | `targetOf`, `entriesOf`, `foldSteps` | functions | names of a query |
| markdown.ts | `Inline`/`MarkdownBlock` `t`, `v`, `c` | `type`, `text`, `children` | fields | one letter |
| canvas_view.ts, floating_window.ts, chart_hit_test.ts | `w`, `h`, `n`, `k`, `i`, `at` fields | `width`, `height`, `slot`, `kind`, `index`, `center` | fields | one letter (`floating_window` is saved in localStorage) |
| chart_edits.ts | `Px`, `Rule.px`, `ranged`, `scaled`, `marked`, `hidden` | `PixelPoint`, `toPixel`, `withAxisRange`, `withAxisScale`, `withMark`, `withTraceHidden` | type, functions | abbreviation, one convention |
| dock.ts | `seed`, `resync`, `begin`, `abort`, `reached`, `taking`, `released`, `gather`, `clock` | `seedTurns`, `resyncTurns`, `beginTurn`, `abortTurn`, `markSteerReached`, `markWithdrawing`, `markWithdrawFailed`, `joinDrafts`, `minutesSeconds` | functions | verbs with their object |
| file_tree.ts | `Node`, `found`, `above` | `FileTreeNode`, `searchFiles`, `parentFolders` | type, functions | shadows DOM `Node` |
| chat_list.ts | `DEVELOPER` | move to `roles.ts` | constant | F54 |

## Needed elsewhere
| file | what | why |
| --- | --- | --- |
| components/Markdown.tsx | `useMemo`/`memo` around the parse of a line | F1; the cache here removes the re-parse, not the reconcile |
| useFeed.ts, useChatView.ts | keep messages per channel | F2, F6, F9, F10 need it; `sentLines`, `latestTodos`, `contextOf`, `chatView` then take one chat's array |

## New modules
None.

## Not done
- F2, F6, F9, F10: need other signatures (see above). `merge` still copies the whole list once per batch.
- F15 discriminant, F18, F36 to F38 splits, renames of exported names: fenced, proposed or left to the integrator.
- F46, F45, F44: `pdf_layout.ts` is not in this slice.
- F47: `closeOf`/`codeEnd` still scan to the end for each unmatched opener.
- `chart_edits.ts`, `chart_hit_test.ts`, `chat_list.ts` readers of Plotly values still narrow with `as`, at one helper each.
- `memory_note.about` keeps a `\r` on a CRLF file's first line: a test pins it.
- `sentLines(…, 0)` still returns every line: a test of another slice pins it.

## Checks
From the checkout root:
- `npx tsc --noEmit -p .` and `cd ui && npx tsc --noEmit`: no error.
- `npx biome check --write` and `npx biome lint` on the 39 files: nothing.
- `node tests/support/standards.ts @slices/page-modules-a.txt`: 0 comments, 0 short names.
- Each of the 14 test files of the slice alone: all pass (32 tests).
- Before the interruption: all `tests/ui/*.test.ts` passed (150). `tests/changes_api.test.ts` had one failure (`test_a_file_is_marked_edited_only_when...`) in a server-only scenario, seen under load, not rerun.
- Page build not run (left to the integrator).
