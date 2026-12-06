# Agent memory: other harnesses, the papers, and what luxebots should take

Read 2026-12-06 against `main` `e75e475`. Sources: omp's own docs, OpenMausBot, Hermes Agent, Claude Code and Letta docs, and 35 papers (2023 to Nov 2026). Each claim links its source. `[abs]` means only the abstract was read; `[INFERENCE]` means a conclusion, not something read.

## 1. What luxebots has today (checked in the code)

| Piece | Where | What it does |
|---|---|---|
| Auto memory notes | Claude Code, `autoMemoryDirectory` = `<home>/projects/<slug>/memory/` | the agent writes `MEMORY.md` plus topic files; owner turns only; a chat that read the web may not write one |
| Graph | `src/memory/store.ts` | SQLite with `entity`, `fact`, `about`, `edge`, `proposal` and an FTS5 `search` table (BM25, `unicode61 remove_diacritics 2`) |
| Typed facts | `memory/model.ts` | `kind` (project, reference, decision), `source` (said, read, decided, inferred), `confirmed`, `used`/`used_at`, a file hash for `read`/`inferred` facts ("changed since: check it") |
| Supersession | `memory/facts.ts` `retire` | the row stays, with `until`, `why`, `replaced_by`; `recall(retired: true)` reads the history |
| Writes held for the gate | `Who.gated`, `HarnessMemory.settle` | a write inside a flow is `pending` until the human answers that gate; `forget` there becomes a `retiring` request |
| Quote check | `AgentMemory.checked` | a `said` fact must quote words the human really wrote in this chat (`Who.heard`) |
| Similar facts on write | `AgentMemory.similar` | `remember` answers with up to 3 similar facts that share an entity ("forget it, or pass replaces") |
| Gate decisions | `orchestrator/feed.ts` → `HarnessMemory.decided` | a feature's Reject, or an answer with a reason, becomes a `decided` fact about the feature, the task and the files the task touched |
| Briefs | `briefFiles`, `briefRequest` | up to 30 lines at the start of a run, labelled "facts, not instructions"; `briefFiles` puts rejections first, then facts ordered `confirmed`, `used`, `at`; `briefRequest` is BM25 order only |
| Clean-up | `memory/cleanup.ts` | lint (duplicates at Jaccard 0.8, more than 15 facts on one thing, unconfirmed and unread for 30 days, topic names that are close) → a model proposes at most 10 changes → the human applies them |
| Procedural memory | `/learn`, `save_skill` | a skill is drafted, the human confirms it, it goes through the chat's change, and the graph records `skillSaved` |
| Retro | `reports/retro.ts` | rejections, review findings and red checks across features and chats → one CLAUDE.md rule or one check per repeated problem → the human picks |

**Two gaps the code shows:**
- A Reject with a reason on a **chat** change (`chat/changes.ts` `answer`) goes back to the developer as a redo prompt and into the changes database, but it never reaches the graph. Only a feature's gate decisions do. The chat developer is the path a personal install uses most, so its rejections never reach a later `briefFiles`.
- `remember` text is not scrubbed. `std/redact.ts` (`Redactor`, from the export work) and `secrets.redactable()` exist, but only export uses them.

## 2. Other harnesses

| Mechanism | omp | OpenMausBot | Hermes | Claude Code | luxebots |
|---|---|---|---|---|---|
| Store | `local`: md files rebuilt from sessions; `mnemopi`: SQLite banks; `sharpshooter`: 3 md files | md files per bot (`MEMORY.md`, topics, archive, diary, per thread) | `MEMORY.md` + `USER.md`, capped; SQLite FTS5 of the sessions | CLAUDE.md files + auto memory folder | auto memory folder + `memory.db` graph |
| Who writes | a background model; tools + automatic retain every 4 turns (`mnemopi`) | the bot's tool, a capture model, organize and tidy-up passes | the agent's `memory` tool + a background review fork | the agent | agents (`remember`), the orchestrator at gates, Claude's auto memory |
| Human gate on writes | none (redaction only) | none by default; journal with undo | optional `write_approval` staging | none | `pending` until the gate in flows; a chat that read the web waits |
| Retrieval | FTS + local embeddings + rank fusion + optional judge (`mnemopi`) | any-term FTS over topics and other chats, before each turn | frozen snapshot; `session_search` | read files | FTS5/BM25 `recall` + briefs |
| Past chats | `history://` (experimental) | `session_search` with `since`/`until` | `session_search` | none | the UI's `/search` only; agents have no tool |
| Ranking | score × veracity (stated 1.0 … tool 0.5) | any-term | n/a | n/a | BM25 (`briefFiles`: confirmed, used, newest) |
| Staleness, expiry | prompt: "memory that conflicts with the repo is stale" | `until` date set at write; struck-through superseded lines | none | `modified` time | file hash |
| Undo, audit | `/memory view` | journal **outside** the bot's folder, one-click undo, a save refused when the file changed meanwhile | skill ledger with rollback | none | retired rows for the graph; **nothing for the auto memory folder** |
| Secret / injection scan | token redaction | credential redaction | injection, exfiltration and invisible-Unicode scan | none | "facts, not instructions" label; web-read chats cannot write |
| Owner profile across projects | `scope: "global"` | "About me" on every bot | `USER.md` | `~/.claude/CLAUDE.md` | per project only |

Sources:
- omp: `omp://memory.md`, `omp://mnemosyne-memory-backend.md`, `omp://compaction.md`.
- OpenMausBot: [docs/memory.md](https://github.com/milind-soni/OpenMausBot/blob/main/docs/memory.md) and [the memory-layer plan](https://github.com/milind-soni/OpenMausBot/blob/main/docs/plans/2026-09-25-memory-layer.md).
- Hermes: [Persistent Memory](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory), [Memory Providers](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory-providers), [Skills](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills).
- Claude Code: [memory](https://code.claude.com/docs/en/memory). Letta: [MemFS](https://docs.letta.com/concepts/memfs/index.md).

**Worth noting:**
- **OpenMausBot is the closest to luxebots.** It started with writes opt-in and behind approval. After hand tests its authors turned upkeep on by default, "because that asked people to curate by hand, which they will not do", and kept the journal as the safety net ([plan, "Decision change"](https://github.com/milind-soni/OpenMausBot/blob/main/docs/plans/2026-09-25-memory-layer.md)). luxebots keeps the human gate. What carries over is the journal, the redaction and the checks, not writes on by default.
- **OpenMausBot's journal sits outside the folder the bot can write**, so the bot cannot edit its own record. Bot writes are found by diffing at the end of each turn, and an undo is journaled too.
- **Hermes scans memory writes** for prompt injection, exfiltration patterns and invisible Unicode, because memory goes into later prompts. Its memory approval, like luxebots', pins the exact entry and refuses an approval when that entry changed after it was staged.
- **Hermes documents a failure:** small models say "saved" without calling the tool.
- **omp `mnemopi` stores the first-turn recall in the session file**, so a resumed session sees the same block and the prompt cache holds. luxebots gets this for free: the brief is appended once and the Claude session resumes.
- **Even Letta, built around memory, ships keyword search by default.** Vectors are an optional add-on.
- **No harness publishes a measured effect** for any of its memory mechanisms. OpenMausBot has replays of 3 or 4 cases.

## 3. What the papers say

### Taxonomy

| Type | Content | luxebots |
|---|---|---|
| Working | the context window now | the Claude session per (channel, role); briefs; the steering queue |
| Episodic | what happened | event log, `uilog`, changes database; `/search` in the UI only |
| Semantic | facts, entities, decisions | graph facts, entities, edges; auto memory notes |
| Procedural | how to do things | `/learn` skills, CLAUDE.md through `/retro`, `checks.toml` |

### Papers

| Paper | Year | Mechanism | Measured | For luxebots |
|---|---|---|---|---|
| [MemGPT](https://arxiv.org/abs/2310.08560) | 2023 | main context and external memory, paged by tool calls | DMR 93.4% vs 35.3% for fixed context | Claude already pages its own context |
| [Generative Agents](https://arxiv.org/abs/2304.03442) | 2023 | score = recency + importance + relevance; reflection when summed importance passes 150 | ablations lower believability | importance and decay: skip; a rank blend: maybe |
| [Reflexion](https://arxiv.org/abs/2303.11366) | 2023 | a verbal reflection after a failure, carried into the next try | HumanEval 91% vs 80% | within a task: `turn_checks` already does this |
| [Voyager](https://arxiv.org/abs/2305.16291) | 2023 | a verified skill library | 3.3× more unique items | already has (`/learn`) |
| [ExpeL](https://arxiv.org/abs/2308.10144) | 2023 | insights with ADD/UPVOTE/DOWNVOTE/EDIT from successes and failures | beats ReAct on 3 benchmarks | `/retro` is the manual form |
| [MemoryBank](https://arxiv.org/abs/2305.10250) | 2023 | Ebbinghaus decay, reinforced by recall | qualitative | skip: project facts do not fade with time; the file hash is the right signal |
| [HippoRAG](https://arxiv.org/abs/2405.14831) | 2024 | a knowledge graph + Personalized PageRank | up to +20 points multi-hop | skip (needs embeddings) |
| [LongMemEval](https://arxiv.org/abs/2410.10813) | 2024 | benchmark; facts with extra keys | key expansion +9.4% recall@k, +5.4% accuracy | **apply**: search keys in FTS5 |
| [Agent Workflow Memory](https://arxiv.org/abs/2409.07429) | 2024 | workflows induced from successful runs | +24.6% Mind2Web, +51.1% WebArena (relative) | only human-approved work; `/learn` |
| [Zep / Graphiti](https://arxiv.org/abs/2501.13956) | 2025 | temporal graph; a contradicted edge is invalidated, not deleted | LongMemEval 71.2% vs 60.2%, 1.6k vs 115k tokens | already has supersession |
| [A-MEM](https://arxiv.org/abs/2502.12110) | 2025 | linked notes; a new note rewrites old ones | beats MemGPT on LoCoMo | skip the rewriting (unaudited) |
| [Mem0](https://arxiv.org/abs/2504.19413) | 2025 | extract facts, then ADD/UPDATE/DELETE/NOOP against similar memories | +26% relative vs OpenAI memory; 90% fewer tokens | already has the similar-facts hint |
| [Memory-R1](https://arxiv.org/abs/2508.19828) | 2025 | an RL-trained memory manager | +30% J vs Mem0 | skip (training) |
| [MIRIX](https://arxiv.org/abs/2507.07957), [MemOS](https://arxiv.org/abs/2507.03724) | 2025 | six memory agents; an OS-style memory layer | LoCoMo 85.4% (MIRIX) | skip |
| [Dynamic Cheatsheet](https://arxiv.org/abs/2504.07952) | 2025 | the whole cheatsheet rewritten after each answer | AIME +27 to 30% | skip (closed-form tasks; collapse when rewritten) |
| [ACE](https://arxiv.org/abs/2510.04618) | 2025 | a playbook of items; small changes merged by code, never rewritten | +10.6% AppWorld | the shape `fact` + `proposal` already has |
| [ReasoningBank](https://arxiv.org/abs/2509.25140) | 2025 | strategies from successes and failures, judged by an LLM | up to +20% relative incl. SWE-Bench-Verified | the human's verdict replaces the self-judgement |
| [TellOnce](https://arxiv.org/abs/2606.13174) | 2026 | a correction compiled into a scoped rule with a check | 70.1% compliance vs 42.5% for a Mem0 store | **apply**: chat Rejects to file-scoped facts; retire a fact once a check enforces it |
| [Notary-gated retro](https://arxiv.org/abs/2611.29727) | 2026 | a retro agent proposes rules, a notary admits them | 880 PRs: **no held-out gain** (62 → 56 of 240, p = 0.21) | **apply**: measure before trusting |
| [RBC](https://arxiv.org/abs/2610.18427) [abs] | 2026 | each lesson valued by a randomized on/off trial | 66.9 vs 54.1 with none; agent-picked lessons 53.8 | self-picked lessons are no better than none |
| [Cortex](https://arxiv.org/abs/2610.14216) [abs] | 2026 | a rule is kept only if runs with and without it show a gain | rules did most of the work; skills helped only when offered with the files a task touches | supports file-scoped briefs |
| [Lessons Outlive Their Failures](https://arxiv.org/abs/2610.32578) [abs] | 2026 | 118 failures over six weeks | a mechanical check stopped the recurrence every time; a written rule did not | **apply**: retire on check |
| [Treude & Baltes](https://arxiv.org/abs/2610.34938) [abs] | 2026 | harness changes Claude Code proposed for itself | 2 of 7 removed the problem; 18 of 43 were generic | do not let a model write rules unchecked |
| [REM](https://arxiv.org/abs/2610.27377) [abs] | 2026 | phase-structured experience; the costly record only once the agent struggles, then evicted | resolution 27.6% vs 24.9%, 17% cheaper; a summary or raw trace does not help | maybe: failure history on the second red |
| [Stratum](https://arxiv.org/abs/2610.36153) | 2026 | repo graph: structure + co-change + root-cause notes | root-cause file 21/24 vs 6/24; 47.3% of co-edited pairs have no static link | maybe: co-change neighbours in `briefFiles` |
| [VibeMemBench](https://arxiv.org/abs/2609.23570) [abs] | 2026 | memory systems on 90 repos | **11 of 12** system/solver pairs no better than no memory | generic memory is not a win by default |
| [MemDev-Bench](https://arxiv.org/abs/2610.27524) [abs] | 2026 | relevance-labelled history | unrelated memory breaks solvable tasks | keep briefs narrow and labelled |
| [SWE-ContextBench](https://arxiv.org/abs/2602.08316) [abs] | 2026 | related-task benchmark | well-chosen experience helps; unfiltered experience hurts | as above |
| [Evaluating AGENTS.md](https://arxiv.org/abs/2602.11988) [abs] | 2026 | context files | no success gain, +20% cost; overviews are not useful | **apply**: do not store what the code says |
| [Why does CLAUDE.md keep growing?](https://arxiv.org/abs/2608.11095) [abs] | 2026 | 247,694 instruction lifetimes | +226% growth; deletions fade because the reason is lost | keep the reason with the rule |
| [Accumulated behavioral rules](https://arxiv.org/abs/2607.13091) [abs] | 2026 | each accepted review comment becomes a rule | 0% recurrence, tiny sample | `/retro` already does this |
| [Memory in the Age of AI Agents](https://arxiv.org/abs/2512.13564) [abs] | 2025 | survey | taxonomy | the taxonomy above |

**What this evidence says:**
- **Conversational benchmarks reward almost any memory** (LoCoMo, LongMemEval).
- **Coding results are mixed.** Generic memory systems often do no better than none, or worse (VibeMemBench, MemDev-Bench). Self-written rules did not move outcomes (Notary, RBC, Treude & Baltes).
- **What helps** is narrow, curated and scoped: corrections compiled into rules with checks (TellOnce), experience kept in a structured form (REM, Stratum), and mechanical checks over written rules (Lessons Outlive).
- **luxebots already sits on that side:** a human verdict instead of self-judgement, file-scoped briefs, `/retro` to a check.
- **The missing piece is measurement.** Nothing tells whether a fact handed to a run helped.

## 4. Proposals

Implemented on 2026-12-06 on branch `feat/memory-upgrades`: all nine, as described in "Agent memory" of [agents.md](../architecture/agents.md). Where the build differs from the table: #3 uses the `std/redact.ts` patterns and the store's secret values in `memory/scrub.ts`; #4 retires through `HarnessMemory.enforced` with `why = "enforced by check: <proposal>"`; #8 is `chat/chat_search.ts` over `UiLog.find` (a scan, FTS5 not done) and the tool is given by `DeveloperTurn`, not `chat/seats.ts`; #9 is `core/notes_journal.ts` (a version per changed note, compared by mtime and size, not a `repo/shadow.ts` snapshot).

Ordered by value over effort. None adds a package, and every one keeps the human at the gate.

| # | Change | Why (source) | Where | Size |
|---|---|---|---|---|
| 1 | **A chat change's Reject with a reason becomes a `decided` fact about its files** | the gap in §1; TellOnce; path-scoped notes surface in `briefFiles` | `chat/changes.ts` `answer` → `HarnessMemory` (a `chatDecided`, or `decided` with a chat key), the changed files from the `Undo` | S |
| 2 | **Measure the briefs:** an edge `task --briefed--> fact` when a brief is built; at `settle`, count per fact `passed`/`rejected`; show the counts in `/memory` and a lint finding (often briefed, mostly rejected) | Notary, RBC, VibeMemBench: memory that is not measured is often useless | `handOverMarkingRead`, `settle`, `edge`, `cleanup.lint`, `reports/stats.ts` | S–M |
| 3 | **Scrub what an agent writes** (`remember` text, quote): secrets through `Redactor` with `secrets.redactable()`; refuse invisible/bidi Unicode and text shaped like instructions | Hermes scan, omp and OpenMausBot redaction; memory feeds later prompts | `AgentMemory.checked` | S |
| 4 | **Retire on check:** when a `/retro` proposal applied is a check, retire the decided facts it came from with `why = "enforced by check <name>"` | Lessons Outlive, CLAUDE.md growth | `ui/commands/retro.ts`, `HarnessMemory.steered`, `facts.retire` | S |
| 5 | **Search keys:** paths, basenames and backticked identifiers of a fact go into its FTS row | LongMemEval key expansion, +9.4% recall@k | where facts are indexed into `search` (`facts.ts`/`entities.ts`) | S |
| 6 | **Trust order in `briefRequest`** (confirmed, then source said/decided > read > inferred, then used, then BM25), as `briefFiles` already does | omp veracity weights; the 30-line cut decides | `briefRequest` | XS |
| 7 | **"Do not store what the code says"** in the `remember` description and in BEHAVIOR.md | AGENTS.md study; Claude's own guidance | `memory/tools.ts`, `personas/` | XS |
| 8 | **`search_chats` for owner turns:** a read-only tool over `uilog` (query, `since`/`until`), labelled as quoted history; never for members, guests or a web-read chat; move `uilog.search` to FTS5 (its own `ponytail:` note) | Hermes and OpenMausBot `session_search`; MemDev-Bench: raw history saves more steps than summaries | `core/uilog.ts`, `memory/tools.ts`, `chat/seats.ts` | M |
| 9 | **A journal of the auto memory folder:** a snapshot at each turn end through `repo/shadow.ts`, kept outside the folder; History and Restore in the book panel; `PUT /api/memory/<file>` sends a hash and gets 409 when an agent wrote the file meanwhile | OpenMausBot journal and stale-save refusal; Letta commit per edit | `repo/shadow.ts`, `ui/routes/memory.ts`, web memory panel | M |

**Maybe, after #2 can measure them:**
- Top co-change neighbours of a task's files in `briefFiles`, from `repo/cochange.ts` (Stratum).
- A reflection at the done gate that writes `pending`, `inferred` facts from the feature's rejections, red checks and QA findings, settled with that gate; items merged by code, never rewritten (ACE, ReasoningBank). Risk: generic rules (Treude & Baltes).
- Failure history held back until checks go red a second time, then shown once (REM).
- An `until` date set when a fact is written ("freeze until Friday") (OpenMausBot).
- A conflict pass in lint: facts on the same entity that cannot both hold → a proposal to retire the older (OpenMausBot tidy-up, capped).
- A short owner profile across projects, human-confirmed, owner turns only (Hermes `USER.md`, omp global scope). Risk: one poisoned line reaches every project.
- Skill hygiene: show existing skills to `/learn` so it updates rather than duplicates; show "unused for N days" from the trace (Hermes curator).
- A load gauge in the memory panel: "N of 200 lines of MEMORY.md load" (OpenMausBot).

**Skip:**
- Embeddings, vector search, rank fusion, an LLM relevance judge: they need packages or a resident model, and there is no evidence they help coding work.
- Importance scores and time decay.
- Silent rewriting of old facts (A-MEM, Dynamic Cheatsheet).
- Nightly organizing or "dreaming" that writes without a human.
- Honcho user modelling.
- RL-trained memory managers (Memory-R1), MemOS, MIRIX.
- Capped always-on files that error when full.

**Suggested order:** 1, 3, 6, 7 (small, independent), then 2 (so the rest can be judged), then 4 and 5, then 8 and 9. Decide the Maybe list from what #2 shows.

## 5. Open points

- Hermes: the memory doc says `session_search` returns raw messages; the README says "with LLM summarization". Not settled from source.
- The 2026 coding papers marked `[abs]` were read from the abstract only. Their numbers are as the abstracts state them.
- Mem0's own LoCoMo row is ambiguous in the extracted table (about 67 to 68% J) `[INFERENCE]`.
