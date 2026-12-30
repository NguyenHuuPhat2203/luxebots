# tests-only-3

## Done
- tests/lines.test.ts: each commented block is a named function; one `traceLine` builder replaces 15 copies of a local `tr`; `printedCall` takes a `ToolCall` object; `LooseMessage` replaces `Record<string, any>` and its biome-ignore (part of F18); no comment, no short name.
- tests/cli.test.ts: named functions for blocks; `CommandOutcome`, `PrintChat`, `SecretCli` types; `untilWelcomed` fails with a message instead of the silent poll (F24); named timeouts; `freshHome()` instead of the hand-written resets (F11, minimum form).
- tests/subagents.test.ts: named functions for blocks; typed `CrewRig`; one `postJson`; the halt wait is bounded by time, not a count.
- tests/chat_ui.test.ts: named functions for blocks; typed response shapes read through `jsonOf` instead of `any`; no comment.

## For the architecture docs
- server/lines: a feature the chat follows shows each agent as two lines (start; finish with tools, cost, time); its words, tools and diffs stay in the web UI, and a result text that repeats the gate slip is not printed again.
- server/lines: Claude streams text deltas, the tool call's JSON as deltas, then the whole text block and a tool_use marker; the chat window shows the words once and the tool as a marker, never the JSON, also when parallel calls interleave (a Read's tool_use landing while Grep's JSON streams).
- server/lines: the log keeps a call's text and result whole for the web blocks; a chat window sees one line per call.
- server/editor: Copilot sends no conversation id, so the first request names the chat. Ask mode wraps the words in `<prompt>` next to `<attachments>` and may name no workspace: the known repo holding an attached file is the one. In agent mode VS Code draws its own tools' calls, so they get no marker. A company server takes the workspace folder as written (it is on the user's machine).
- server/server_record: a killed server's pid can belong to another live process, so a record whose port does not answer is replaced.

## Proposed for shared names
| file | old | new | kind | why |
| --- | --- | --- | --- | --- |
| src/cli.ts | ChatDeps.err, SecretDeps.err/out | errorOutput, output | field | abbreviation |
| src/server/lines.ts | fmtDur, fmtTok, fids | formatDuration, formatTokens, featureIds | export/field | abbreviations |

## Needed elsewhere
| file | what | why |
| --- | --- | --- |
| tests/support/helpers.ts | `postJson(url, body, key?)` and a `TestServer` type as `startServer`'s return type | chat_ui and subagents each build the same JSON post |
| tests/support/helpers.ts | `eventually(what, condition, timeoutMs)` (F1, F24) | would replace `untilWelcomed` and the halt wait |
| tests/support/scripts.ts | shared `ROUTE` (F2) | copied in cli, subagents, chat_ui |

## New modules
None.

## Not done
- F11 "one `test()` per block": blocks stay grouped under the existing test names (standards section 7: few, deep tests).
- F2, F16-F18 shared fakes and `Json`: need `tests/support`.
- `sleep(ABORTED_RUN_SETTLE_MS)` in cli.test stays: it proves that nothing is written afterwards, so there is no condition to wait for.

## Checks
From the checkout root, on the four files: `npx biome lint` (clean), `node tests/support/standards.ts` (0 comments, 0 short names), `npx tsc --noEmit -p .` (no error in them), `node --test --test-timeout=120000 --import ./tests/support/setup.ts <file>` (lines 6/6, cli 7/7, subagents 3/3, chat_ui 3/3).
