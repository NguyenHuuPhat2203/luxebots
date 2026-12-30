# Wave 2: short field names

`tests/support/standards.ts` now checks interface fields, type-literal members, method signatures and enum members; the names that stay are its `KEPT_FIELD_NAMES`.

## Renamed (old -> new)

| File | Line before | Old | New |
| --- | --- | --- | --- |
| `src/chat/change_store.ts` | 23 | `by` | `closedBy` |
| `src/chat/rewinds.ts` | 7 | `at` | `messageId` |
| `src/chat/rewinds.ts` | 12 | `at` | `messageId` |
| `src/core/domain.ts` | 215 | `at` | `messageId` |
| `src/core/domain.ts` | 220 | `at` | `messageId` |
| `src/core/uilog.ts` | 137 | `at` | `sentAt` |
| `src/core/wire.ts` | 197 | `at` | `askedAt` |
| `src/core/wire.ts` | 613 | `at` | `committedAt` |
| `src/core/wire.ts` | 621 | `at` | `committedAt` |
| `src/memory/cleanup.ts` | 90 | `op` | `operation` |
| `src/memory/cleanup.ts` | 91 | `op` | `operation` |
| `src/memory/facts.ts` | 40 | `at` | `retiredAt` |
| `src/memory/facts.ts` | 53 | `at` | `writtenAt` |
| `src/memory/harness.ts` | 20 | `by` | `decidedBy` |
| `src/memory/human.ts` | 26 | `at` | `writtenAt` |
| `src/memory/human.ts` | 34 | `to` | `target` |
| `src/memory/rows.ts` | 25 | `at` | `writtenAt` |
| `src/orchestrator/orchestrator.ts` | 112 | `at` | `expectedGate` |
| `src/repo/erd.ts` | 10 | `to` | `target` |
| `src/repo/undo.ts` | 27 | `to` | `into` |
| `src/server/chat_apps/slack_channels.ts` | 34 | `dm` | `isDirect` |
| `src/server/export.ts` | 40 | `at` | `sentAt` |
| `src/server/export.ts` | 46 | `at` | `sentAt` |
| `src/server/project.ts` | 135 | `at` | `sentAt` |
| `src/server/project.ts` | 403 | `at` | `typedAt` |
| `src/server/routes/features.ts` | 19 | `on` | `isUrgent` |
| `src/std/proc.ts` | 55 | `fd` | `descriptor` |
| `tests/chat_bridge.test.ts` | 38 | `n` | `count` |
| `tests/claude_cli.test.ts` | 27 | `to` | `updatesTo` |
| `tests/difflib.test.ts` | 46 | `nj` | `withoutJunk` |
| `tests/support/fake_cli.ts` | 37 | `js` | `script` |
| `tests/support/mailbox_server.ts` | 15 | `to` | `recipient` |
| `ui/src/blocks/expansion.tsx` | 32 | `on` | `isListening` |
| `ui/src/blocks.ts` | 20 | `at` | `startedAt` |
| `ui/src/blocks.ts` | 40 | `ms` | `durationMs` |
| `ui/src/blocks.ts` | 47 | `at` | `startedAt` |
| `ui/src/blocks.ts` | 49 | `of` | `members` |
| `ui/src/blocks.ts` | 384 | `at` | `rowId` |
| `ui/src/blocks.ts` | 385 | `at` | `rowId` |
| `ui/src/blocks.ts` | 474 | `to` | `until` |
| `ui/src/blocks.ts` | 605 | `on` | `filled` |
| `ui/src/canvas_view.ts` | 106 | `at` | `spot` |
| `ui/src/change_view.ts` | 51 | `n` | `lineNumber` |
| `ui/src/change_view.ts` | 73 | `n` | `lineNumber` |
| `ui/src/change_view.ts` | 74 | `at` | `rowIndex` |
| `ui/src/chart.ts` | 35 | `to` | `end` |
| `ui/src/chart_edits.ts` | 7 | `at` | `valueAt` |
| `ui/src/chat_list.ts` | 76 | `at` | `updatedAt` |
| `ui/src/command_lines.ts` | 33 | `n` | `count` |
| `ui/src/commit_graph.ts` | 5 | `to` | `into` |
| `ui/src/components/MarkedPicture.tsx` | 51 | `on` | `selectedPart` |
| `ui/src/components/PartControls.tsx` | 261 | `k` | `kind` |
| `ui/src/components/ProjectRail.tsx` | 15 | `me` | `access` |
| `ui/src/components/TopBar.tsx` | 7 | `on` | `isOn` |
| `ui/src/components/TraceLine.tsx` | 19 | `at` | `sentAt` |
| `ui/src/composer.ts` | 40 | `at` | `position` |
| `ui/src/feature_stage.ts` | 12 | `at` | `step` |
| `ui/src/feed.ts` | 313 | `at` | `rowId` |
| `ui/src/figure_parts.ts` | 11 | `k` | `kind` |
| `ui/src/figure_parts.ts` | 13 | `at` | `sides` |
| `ui/src/figure_parts.ts` | 14 | `k` | `kind` |
| `ui/src/figure_parts.ts` | 15 | `k` | `kind` |
| `ui/src/figure_parts.ts` | 16 | `k` | `kind` |
| `ui/src/figure_parts.ts` | 19 | `at` | `spot` |
| `ui/src/job_rows.ts` | 28 | `ms` | `durationMs` |
| `ui/src/job_rows.ts` | 30 | `at` | `startedAt` |
| `ui/src/mermaid.ts` | 69 | `w` | `width` |
| `ui/src/mermaid.ts` | 69 | `h` | `height` |
| `ui/src/mermaid.ts` | 212 | `of` | `source` |
| `ui/src/mermaid_flowchart.ts` | 2 | `k` | `kind` |
| `ui/src/mermaid_flowchart.ts` | 2 | `to` | `target` |
| `ui/src/mermaid_flowchart.ts` | 3 | `k` | `kind` |
| `ui/src/mermaid_flowchart.ts` | 4 | `k` | `kind` |
| `ui/src/mermaid_flowchart.ts` | 5 | `k` | `kind` |
| `ui/src/mermaid_flowchart.ts` | 9 | `k` | `kind` |
| `ui/src/note_gutter.ts` | 6 | `n` | `lineNumber` |
| `ui/src/page_part_notes.ts` | 5 | `w` | `width` |
| `ui/src/page_part_notes.ts` | 6 | `h` | `height` |
| `ui/src/page_part_notes.ts` | 9 | `n` | `number` |
| `ui/src/pdf_citations.ts` | 14 | `to` | `end` |
| `ui/src/pdf_layout.ts` | 1 | `w` | `width` |
| `ui/src/pdf_layout.ts` | 1 | `h` | `height` |
| `ui/src/pdf_layout.ts` | 21 | `to` | `end` |
| `ui/src/pdf_layout.ts` | 40 | `to` | `end` |
| `ui/src/pdf_questions.ts` | 100 | `to` | `end` |
| `ui/src/pdf_reader.ts` | 50 | `to` | `destination` |
| `ui/src/pdf_spots.ts` | 6 | `w` | `width` |
| `ui/src/pdf_spots.ts` | 6 | `h` | `height` |
| `ui/src/pdf_words.ts` | 19 | `to` | `end` |
| `ui/src/pdf_words.ts` | 263 | `to` | `end` |
| `ui/src/slip_key_guard.ts` | 1 | `at` | `since` |
| `ui/src/transcript_rows.ts` | 4 | `at` | `sentAt` |
| `ui/src/useNav.ts` | 12 | `at` | `index` |
| `ui/src/useNoteGutter.ts` | 26 | `n` | `lineNumber` |
| `ui/src/usePdfViewport.ts` | 27 | `w` | `width` |
| `ui/src/usePdfViewport.ts` | 27 | `h` | `height` |
| `ui/src/useQueues.ts` | 27 | `of` | `stateOf` |
| `ui/src/useScreenLayout.ts` | 12 | `on` | `isOn` |
| `ui/src/useSettingsSheet.ts` | 18 | `to` | `target` |
| `ui/src/useTranscriptScroll.ts` | 62 | `at` | `rowId` |
| `ui/src/useFeed.ts` | 44 | `me` | `access` |
| `ui/src/blocks.ts` | 605 | `off` (with `on`) | `empty` |

SQL columns behind `messageId`, `closedBy`, `operation`, `writtenAt` are unchanged (`at`, `closed_by`, `op`, `at`); the model still answers `op` to the clean-up.
`tests/support/fixtures/memory_transcript.txt`: the vault dump's line follows `writtenAt` and `target` (in memory only, written out as Markdown).

## Kept, with the writer

| Name | Where it is kept or whose it is |
| --- | --- |
| `at` | `chat/canvas.ts:267`, `chat/copies.ts:430`, `chat/originals.ts:238` (writeJson); `chat/change_store.ts:117` (rounds JSON); `core/uilog.ts:224` (log messages); `core/notes_journal.ts:170`; `memory/facts.ts:263` (retiring JSON); `server/chat_apps/bot_file.ts:317`; `orchestrator/store.ts:153` (RunRecord in event payload); wire replies read from these |
| `by` | `memory/facts.ts:263`, `core/notes_journal.ts:170`; wire `FactRow`, `withoutHuman` are read from the memory database and the event logs |
| `on` | `core/git_config.ts:256`, `core/mcp.ts:245`, `core/settings.ts:256`, `mail/inbox_config.ts:88`, `orchestrator/bot.ts:146`, `server/chat_apps/bot_file.ts:317`, `repo/trust.ts`, `orchestrator/store.ts:153` (`urgent`); Plotly's `on()` |
| `to` | slip answer sent by the page (`server/slips.ts`, `ui/src/slips.ts`), `FileAct` request body (`core/wire.ts`), mail header |
| `cc` | mail header, printed into the mail kept in `inbox.db` (`mail/source.ts`) |
| `pr` | `chat/copies.ts:430` |
| `of` | `orchestrator/store.ts:80` |
| `do`, `go` | request bodies `FileAct`, `GitAct` (an older page sends them) |
| `n` | `core/notes_journal.ts:170` |
| `c`, `k`, `t`, `p` | `FigureMark`: `chat/canvas.ts:267`, `ui/src/useEdits.ts` (localStorage) |
| `t`, `s`, `d`, `op` | Discord gateway payload (`integrations/discord.ts`) |
| `ts` | Slack payload; also saved in `bot.json` (`bot_file.ts:317`) |
| `w`, `h` | `ui/src/useFloat.ts` (localStorage box); Plotly `_size` (`ui/src/chart_hit_test.ts`) |
| `l` | Plotly `_size` |

## Judgement calls

- A wire reply field that mirrors a stored value keeps its name (`SearchHit.at`, `FactRow.at/by`, `FigureVersion.at`, `CopyView.pr`, the `on` of status replies): treated as stored.
- `OutputFile.fd` was our own type, not Node's payload: renamed to `descriptor`.
