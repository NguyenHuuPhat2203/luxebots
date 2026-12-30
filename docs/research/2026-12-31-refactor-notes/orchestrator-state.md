# Slice orchestrator-state

## Done

- `src/orchestrator/state.ts`: handler table keyed by state, then event kind, typed by `AcceptedEvents` (a wrong pair does not compile; F9); handlers take their payload, not the event; `ANY_STATE` table and `accountRun` ahead of it (F10); `AWAITED_EVENT` and `answeredKey` for the unanswered work (F11); `restartedRun` (F15, the orchestrator's half); `Feature` takes a `Partial<Feature>` and uses field initializers, `FeatureInit` gone (F13); long handlers split, spec reading in `SpecFields`; limits as named constants; renames from the audit (F49, F56).
- `src/orchestrator/slips.ts`: `doneText`, `leftOpen`, `reviewText`, `prBody` split into one function per section; `dump` -> `promptJson`, `blocks` -> `isBlocking`, `leftBy` -> `earlierReviewNotes`, `qa` -> `lastQaReport`.
- `src/orchestrator/record.ts`: one function per section of the record.
- `src/orchestrator/ports.ts`: comments removed.
- `src/orchestrator/store.ts`: statements prepared once (F5); ids and versions kept in memory, no count query per read and no log scan per id list (F6, the store side of F7); `links.json` read with `readJson` plus a shape check and written with `writeJson` (F1); `Links` keeps one insertion-ordered `Map` (part of F43). The file format is unchanged.
- Tests: comments turned into assertion messages or removed, short names replaced, types declared, unused helpers removed. One assertion added: a torn `links.json` is refused with its name.

## For the architecture docs

`orchestrator/state.ts`
- The feature lifecycle is a pure, table-driven state machine: `step(feature, event)` changes the feature and returns actions; no I/O, so a feature is rebuilt by replaying its log.
- Gates in order: spec (1), plan (2), change per task (3), bugs (4), done (5). `shipping` pushes a feature that has a branch of its own; `ship_failed` waits for a human to fix the cause and `/retry`; `waiting_merge` waits for a merge on the host. `halted` is a failure a human may retry (failed agent, cost limit) or a log that cannot be replayed; `declined` is a human's no, not a failure.
- A payload is a `Json`, so payload types are type aliases, not interfaces. Older logs: `rejected` without `redo` declines; a requested event without an issue or budget is valid.
- `Limits.retryBackoffS` is the delays of the retries in seconds; its length is their number (runner and shipping). A finding blocks at priority P1 or better and confidence 0.8 or better; others are notes for the done gate.
- A conversation (lane) is one task's at a time: parallel tasks of a role get one each, sequential ones share; a task keeps its lane until its change is approved.
- Tasks run together only when their files are disjoint.
- A run stopped by a cancel is no failure. A run that finishes after a halt is kept for `/retry`; its cost and run record were counted when it came in.
- A restarted run is told once that its last attempt ended early and never undoes again (the undo ran when the rework first started).
- A fix plan may reuse an earlier round's task id: its check rounds and files start anew, and the earlier shipped change is kept (the new one is stored as `<id> (fix n)`).
- A git feature's record is committed during shipping, so `deployed` writes a record only without git.
- A sent-back change waits at no gate until the rework is in.
- `bringUpStaging` and `deploy` are placeholders for work nobody does: the service answers at once.
- A log that cannot be replayed halts only its own feature; `cleanSpec` never throws, `specFromDict` refuses at the boundary; plain-string criteria of older logs are dropped without refusal.

`orchestrator/slips.ts`
- Each reviewer's last report counts: it is asked to repeat what still holds (`earlierReviewNotes`). QA's sightings are as old as its last review.
- `Closes #n` closes the issue on both hosts when the request is merged.

`orchestrator/record.ts`
- The harness's log never reaches an agent; the record in the repo does, so a later feature's analyst and tech lead can read what was decided and why.

`orchestrator/ports.ts`
- `Humans` is only `ask`, `notify`, `job`; `Channels` of the server is the real one; an answer to `ask` arrives later as an event.

`orchestrator/store.ts`
- `links.json` says which chat a feature answers to and whether its agents borrow an editor's tools, so a restart forgets neither; a decision on the web card returns to built-in tools.
- `EventStore` is the only writer of its database in a process: ids and versions are read once at open.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| state.ts | `By` | `DecisionSource` (and `Decision.by` -> `passedBy`, wire) | const/type | two-letter name; standards check flags it |
| state.ts | `Feature.pr` | `request` or `mergeRequest` | field (wire) | two-letter name; standards check flags it |
| state.ts | `Event` | `FeatureEvent` | type | clashes with DOM and aio `Event` (F32) |
| state.ts | `RunAgent(role, instruction, taskId, undo)` | one options object, `undoFirst` | constructor | positional flag (F12) |
| state.ts | `AskHuman(gate, text, taskId, data)` | one options object, `editable` | constructor | positional (F12) |
| state.ts | `Feature.halted` / `stopped` | `stopReason` (wire) / union `running, halted, unreplayable` | field | F14 |
| state.ts | `Feature.pushed`, `open`, `asked`, `planned` | `pushedChanges`, `unanswered`, `humanFixRequest`, `approvedPlan` | field | say what they hold |
| state.ts | `Limits.retryBackoffS` | `retryDelaysS` | field | F50 |
| state.ts | `waitingGates`/`waitingGate` tuples | `{ gate, taskId }` | return | no tuples |
| state.ts | `title`, `oneLine` | `featureTitle`, `oneLine`, both in slips.ts | function | wording, not state (F8) |
| store.ts | `Links` (`web`, `features`, `chat`, `editor`) | `FeatureChats` (`decidedOnWeb`, `featuresOf`, `chatOf`, `editorOf`) | class | say what they are |
| store.ts | `touch(chat, id, editor)` | options object | method | bare boolean |
| store.ts | `mark()`, `spans()` tuples | `version(): { count, lastId }`, `{ firstAt, lastAt }` | method | no tuples |
| ports.ts | `FakeHumans.asked` / `notices` tuples | named objects | field | no tuples |
| record.ts | `PATH` | `recordPath(featureId)` | function | F53 |

## Needed elsewhere

| file | what | why |
|---|---|---|
| integrations/git_host.ts -> core/wire.ts or core/flow.ts | move `prLabel`, `prRef` and the labels they read | the pure state machine imports the HTTP client module for two label functions (F8) |
| orchestrator/runner.ts | use `restartedRun` where a cut-off run is started again | F15, one home for the rule |
| orchestrator/orchestrator.ts, runner.ts | one `undoneText` in slips.ts (both callers must change) | F21 |
| orchestrator/orchestrator.ts + store.ts | call a `Links.forget(featureId)` on delete/start anew, then add it | F43, the pruning half; not added without a caller |
| orchestrator/orchestrator.ts | the feature cache may drop its `mark` comparison | rest of F7 |
| tests that append with a second `EventStore` | none today; a store opened earlier does not see such writes | the in-memory index |

## New modules

None.

## Not done

- `state.ts` is not split into modules (allowed, not required): handlers, actions and `Feature` reference each other, and the split needs new layer entries.
- The three remaining short names (`By` twice, `Feature.pr`) are used outside the slice; see the proposals.
- F8, F12, F14, F21, F50, F53: need edits outside the slice (above).
- `Feature.replay` and the handlers keep mutating one `Feature`; making its fields read-only would change its users.

## Checks

From the checkout root, `T` = the files of the slice list:

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write $T`, `npx biome lint $T`: nothing reported.
- `node tests/support/standards.ts $T`: `0 comments, 3 short names` (`By`, `By`, `pr`; fenced, see above).
- Each slice test file, one after another (`node --test --test-timeout=900000 --import ./tests/support/setup.ts <file>`): browser_qa 2, flows_switch 5, memory_flow 3, orchestrator_events_and_slips 5, orchestrator_flow 3, orchestrator_git 13, orchestrator_lifecycle 8; all passed, 0 failed.
- The other test files that import these modules (`node --test --test-timeout=900000 ...`): 127 passed; 7 files failed to load with `Error: UNKNOWN: unknown error, read` under load, and passed on a rerun (`--test-concurrency=2`: 27 passed, 0 failed).
