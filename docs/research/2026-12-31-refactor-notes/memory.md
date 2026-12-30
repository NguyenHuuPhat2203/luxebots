# Slice memory

## Done

- `src/memory/rows.ts` (new): one checked reader per SQL row type (`factRecordOf`, `aboutNameOf`, column readers), camelCase `FactRecord` (`replacedBy`, `usedAt`, `timesBriefed`...), `aboutLabel`. F20; the hand-written `Pick<FactRec,...>` lists are gone.
- `src/memory/search_index.ts` (new): the FTS table's writes and queries, split from `Entities`. F1 (`search_ref`, ref to rowid), F16, F34.
- `src/memory/file_hashes.ts` (new): file hashes and staleness, split from `Entities`. F16, F33 (one cache entry per file), F7 (stale flags from the about rows already read).
- `src/memory/memory_store.ts`: rows come back as `SqlRow`; `all`/`get`/`getRequired`/`run`/`transaction`. F2 (`about_entity`, `edge_dst`), F5 (WAL, synchronous NORMAL), F38 (`REJECTED_MARK`), `search_ref` filled once for an older file. Partial indexes `fact_retiring` (F9, F10's scan) and `fact_decision` (F8).
- `src/memory/model.ts`: `gateDecisionText`/`REJECTED_MARK` (F38), checked `aliasesOf`, `FactKind`/`FactSource`.
- `src/memory/entities.ts`: `ResolvedEntity`/`RepoPath` objects (F23), name lookup split per kind (`resolve` = `named` + `ensure`, `find` = `named` + `has`), topic primary key first (F31).
- `src/memory/facts.ts`: `record`/`records` readers, `Retirement` options object, checked retirement-request reader, `ownsPending` (F36), `countShownInBrief` set-based in one transaction (F4), `countAnswer(reader, verdict)` with a column table (F21).
- `src/memory/agent.ts`: brief and similar facts read with one query each (F3, F28, F32), recall reads its facts at once and checks its arguments before it syncs the notes (F35).
- `src/memory/harness.ts`: entities ensured before the decision is written (F37), `addStoodBehind` takes one object (F51), `earlierSkillFacts`.
- `src/memory/cleanup.ts`: `apply` and `proposalFrom` split per operation, `isRecord` guard instead of a cast, `mayBeOneTopic` skips names whose lengths differ too much (F55).
- `src/memory/human.ts`: `list`, the overview's stale count and the vault use bulk queries and stat each file once (F6, F56).
- `src/memory/notes.ts`, `export.ts`, `scrub.ts`, `tools.ts`, `index.ts`: split into small functions, typed; no control-character `biome-ignore` (F58 fixed: `FOLDERS` table).
- `tests/memory*.test.ts` of the slice: comments turned into named scenario functions or assertion messages, names, types; adapted to the new internal shapes. Added: an older database without `search_ref` still deletes its search entries.

Small observable differences: a fact that appears twice in one brief is counted as read once; `recall` with neither `about` nor `query` no longer syncs the notes; a topic whose own id matches now wins over an earlier topic's alias.

## For the architecture docs

- `memory_store.ts`: one thread only; all parts share one store, so a transaction one part opens covers what the others do inside it. `isNewFile`/`Memory.fresh`: the event log may be replayed into the memory once; later, what the human deleted must stay deleted. All timestamps are unix seconds. The verdict column of an older file is filled from the text a gate wrote (`gateDecisionText`).
- `search_index.ts`: `search.ref` is not indexed by FTS5, so `search_ref` maps a ref to its rowid. A delete checks both, so an older version writing without the map can only leave a duplicate entry, never cause another one to be deleted.
- `entities.ts`/`facts.ts`: `ensure` and `add` never commit; the caller's transaction decides, so a failed write leaves no entity behind.
- `agent.ts`: a brief never shows the reader's own feature; a lobby chat has feature `""`, and `NULLIF` makes the filter let every fact through. Facts equal on trust keep BM25 order (stable sort). The human's own words (`said`, quote checked) may read like an order.
- `harness.ts`: a chat's decision about no file is not written, since it could not be found again. Older facts of a skill are read before the new one is written.
- `cleanup.ts`: `apply` needs no lock (one thread, finishes before the next call). Duplicates are compared pairwise per entity, O(k²) of its facts.
- `model.ts` (`searchKeys`): search keys only widen what finds a fact; letters and digits only, no synonyms.
- `scrub.ts`: the order phrases and invisible characters are a short list; a reworded order or a secret of unknown shape gets through. A joiner is allowed, emoji use it.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| src/memory/human.ts | `HumanMemory.rm` | `deleteFact` | method | abbreviation; the one short name left in the slice (server/commands/memory.ts, server/routes/memory.ts call it) |
| src/memory/human.ts | `HumanMemory.keep` | `declineRetirement` | method | collides with the `kept` state |
| src/memory/model.ts | `Caller.gated`, `Caller.heard` | `writesWaitForGate`, `humanWords` | fields | say what they mean |
| src/memory/model.ts | `KINDS` | `FACT_KINDS` | constant | collides with mail's `KINDS` |
| src/memory/harness.ts | `feature`, `planned`, `changed`, `decided`, `steered` | `recordFeature`, `recordPlan`, `recordChangedFiles`, `recordDecision`, `recordRetroChoice` | methods | verbs |
| src/memory/harness.ts | `planned(id, tuples)` | `planned(featureId, {id, role, files}[])` | signature | F22 (caller: orchestrator/feed.ts) |
| src/memory/harness.ts | `chatAnswered(chat, change, approved, reason, files)` | `chatAnswered({chat, change, verdict, reason, files})` | signature | F50 (chat/changes.ts) |
| src/memory/tools.ts | `memoryTools(agents, who, canWrite, told)` | `memoryTools(agents, who, {canWrite, told})` | signature | F49 (chat/developer.ts, orchestrator/runner.ts) |
| src/memory/agent.ts | `recall(who, query, about, {retired})` | `recall(who, {query, about, retired})` | signature | positional (tests/memory_flow.test.ts calls it) |

## Needed elsewhere

| file | what | why |
|---|---|---|
| src/core/domain.ts, agents/lobby_agents.ts, repo/browser.ts, memory/entities.ts, memory/notes.ts | one `SKILL_NAME` and one feature-id pattern | F15 |
| src/server/commands/memory.ts + src/memory/human.ts | move the `/memory ...` help line out of `overview()` | F14; both sides must change together |

## New modules

| path | layer | what it holds |
|---|---|---|
| src/memory/rows.ts | package `memory` | SQL row types and their checked readers |
| src/memory/search_index.ts | package `memory` | the full-text index |
| src/memory/file_hashes.ts | package `memory` | hashes of repo files and staleness |

`tests/layers.test.ts` passes as it is. The map in `CLAUDE.md` needs the three in the `memory` entry.

## Not done

- F10 (a `retire_request` table): the cell stays JSON; its shape is now checked and its scans use a partial index, so no data migration was needed.
- F14, F15, F22, F49, F50: see the tables above.
- F57 is in the mail slice.
- `node tests/support/standards.ts` reports `rm` (see the first proposed name).

## Checks

From the checkout root, `S` = the slice's files plus the three new modules:

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write $S`, `npx biome lint $S`: nothing reported.
- `node tests/support/standards.ts $S`: `0 comments, 1 short names` (`src/memory/human.ts` `rm`).
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts <file>` for every `tests/memory*.test.ts` and `tests/layers.test.ts`: all pass; `flows_switch`, `commands`, `retro`, `runner`, `ui/types` also passed.
