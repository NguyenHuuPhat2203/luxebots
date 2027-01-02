# Audit: memory-mail (`src/memory/`, `src/mail/`, 5,587 lines)

## Summary
- Both packages sit in the right layers, keep their invariants well (a kept fact is never deleted, mail is read-only, secrets are read only where they are used) and use the patterns the repo names (Facade `Memory`, Strategy `MailSource`, Template Method `OAuth`, the policy table `REAL`).
- The slow paths are in SQL. The FTS table `search` is deleted from by an UNINDEXED `ref`, which scans the whole table on every fact or entity write. `about(entity)` and `edge(dst)` have no index. The brief each agent run gets does up to 100 single-row lookups, and then two separate commits with one UPDATE per fact. `GET /api/memory` runs about two queries per current fact, plus a `statSync` for each file.
- The mail side: the Gmail fetch reads one message at a time. The mail store prepares every statement again on each call and commits each summary on its own. `inbox.json` is written without the atomic write (`writeJson`). The history of a new conversation is lost for good when the lookup fails once.
- Naming is the weakest point: about 140 locals of one or two letters, about 190 short parameters, `fid` 49 times, `eid`/`st`/`rm`/`one`, two classes named `Store`, two exported `KINDS`.
- Types: no `any` and no `!`. But there are about 25 unchecked `as` casts, every SQL row is cast to whatever type the caller writes by hand (21 hand-written `Pick<FactRec,…>`), several results are positional tuples, and SQLite integers are passed on as booleans.
- `inbox.ts` (914 lines) and `Entities` each have several reasons to change. Two rules exist in two copies across areas: the feature-id shape and the skill-name rule.

## Scores
| area | score | reason |
|---|---|---|
| naming | 2.4 | the domain words are consistent, but there are ~140 one/two-letter locals, ~190 short parameters, `fid`/`eid`/`st`/`rm`/`one`/`Found`/`Gist`/`Said`, two `Store` classes and two `KINDS` |
| function shape | 3.0 | functions are mostly short; but bare booleans pick behaviour (`visible`, `answered`, `memoryTools`, `mails`, `add`, `list`), results are tuples (`Found`, `path()`, `changes()`), and `OAuth.login` is 57 lines |
| types | 3.0 | no `any` or `!`; ~25 unchecked casts; 397 locals have no declared type against 56 that do; SQL rows are cast to the caller's type; integers stand in for booleans |
| clean code | 3.4 | errors are classes and dead code is rare; but there are magic values (the summary model and budget, 300/140/139/60/300_000), the own-pending predicate is written twice, `inbox.json` is written non-atomically, and the "say once per reason" logic is copied three times |
| architecture | 3.5 | the layers are respected and `memory` is pure of SDKs; but slash-command wording sits in `HumanMemory`, the MCP SDK and the mock live in the module that declares `Mail`, and the feature-id and skill-name rules are copied |
| OOP and SOLID | 3.0 | Facade and Strategy are clean; `Entities` and `inbox.ts` have several reasons to change; the inbox config is one mutable object shared by `Inbox`, `Desk` and `Mailboxes`; the mock is handled by type switches outside `REAL` |
| patterns | 3.6 | Facade, Strategy, Template Method and a policy table are used correctly; the table is incomplete (mock), and `Outlook`/`GmailSource` repeat the same transport code |
| performance | 2.3 | the FTS delete scans the whole table, indexes are missing, the brief and `/api/memory` are N+1, there is one UPDATE and one commit per fact, Gmail is fetched serially, there is no statement cache in the mail store, and the database runs in rollback-journal mode |

## Systematic problems
1. **Terse names.** About 140 `const`/`let`/`for` bindings of 1–2 letters and about 190 such parameters outside one-expression lambdas. Examples: `src/memory/store.ts:75` (`let s`), `src/memory/entities.ts:67` (`const m`), `src/mail/inbox.ts:723` (`const x: Partial<Summary>`). Rule: a binding that lives past one expression names its role (`statement`, `lineMatch`, `summary`); `fid` becomes `featureId` and `eid` becomes `entityId`.
2. **N+1 over SQLite and the file system.** At least 14 loops run one query (or `statSync`) per item: `src/memory/agent.ts:392-402`, `src/memory/human.ts:180-187`, `src/memory/entities.ts:193-205` (also `facts.ts:316-336`, `cleanup.ts:199`, `human.ts:85-88`, `human.ts:232-244`, `inbox.ts:213`, `inbox.ts:248`). Rule: a list is read with one query (`IN (SELECT value FROM json_each(?))` or a JOIN) and grouped in a `Map`; each file is stat-ed once per call.
3. **Behaviour picked by a bare boolean or a positional tuple.** About 12 places: `src/memory/facts.ts:161` (`withRetired`), `src/memory/facts.ts:339` (`approved` picks the column), `src/mail/source.ts:497` (`inboxOnly`); also `tools.ts:145` (`write`), `harness.ts:59` (tuple tasks), `harness.ts:132`, `mail/store.ts:117` (`pending`), `inbox.ts:228` (`many, waiting`), `entities.ts:37,65`, `source.ts:118`. Rule: an options object or the existing union type (`Verdict`); a result object with named parts.
4. **SQL rows typed by hand at each caller.** About 60 `store.all/get/one<…>` calls, 21 of them with a hand-written `Pick<FactRec,…>` that must match the SELECT list. Examples: `src/memory/store.ts:85`, `src/memory/facts.ts:182`, `src/mail/store.ts:144`. Rule: declare each query once, as a constant that holds the SQL and its row type together (`const FACT_LINE = query<LineRec>("SELECT …")`), so the cast exists in one function only.
5. **One commit per row.** About 6 loops write row by row, each in its own or a separate transaction: `src/memory/facts.ts:316-325`, `src/memory/facts.ts:329-336`, `src/mail/inbox.ts:720-725` (via `src/mail/store.ts:132`). Rule: one set-based statement inside one `tx` per logical operation.
6. **Magic values and units carried only in comments.** About 25: `src/mail/inbox.ts:701-705`, `src/mail/source.ts:23`, `src/memory/entities.ts:39-40`. Rule: a named constant whose name carries the unit (`MCP_ANSWER_TIMEOUT_MS`, `MAX_TOPIC_NAME_CHARS`).

## Findings
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| F1 | src/memory/store.ts:24 | performance | H | `search` is `fts5(ref UNINDEXED, body)`, and `DELETE FROM search WHERE ref = ?` (entities.ts:189, 231; facts.ts:284) reads every row of the FTS table. That happens on every `facts.add` → `indexFact`, every new entity, every `erase`, and on each fact a merge moves (cleanup.ts:479). A write costs O(size of the memory). | Add `CREATE TABLE search_ref(ref TEXT PRIMARY KEY, row INTEGER NOT NULL)`. `index()` inserts into `search`, then `INSERT OR REPLACE INTO search_ref VALUES (?, last_insert_rowid())`. Deletes become `DELETE FROM search WHERE rowid = (SELECT row FROM search_ref WHERE ref = ?)`. |
| F2 | src/memory/store.ts:20-23 | performance | H | `about` is keyed `(fact, entity)` and `edge` `(src, rel, dst)`, but most reads filter by `about.entity` (entities.ts:199, agent.ts:326, agent.ts:381, human.ts:263, cleanup.ts:458, harness.ts:239) or by `edge.dst` (entities.ts:214, agent.ts:340, human.ts:281, facts.ts:282). Each such read is a full scan, run per neighbour in recall and per file in a coder's brief. | Add to `SCHEMA`: `CREATE INDEX IF NOT EXISTS about_entity ON about(entity, fact); CREATE INDEX IF NOT EXISTS edge_dst ON edge(dst, rel);` |
| F3 | src/memory/agent.ts:392-402 | performance | H | `briefRequest` (once per agent run, runner.ts:731, and per developer turn, developer.ts:445) runs one `get` for each of up to 100 FTS refs. | Use one query: `SELECT f.id, f.confirmed, f.source, f.used FROM search s JOIN fact f ON f.id = CAST(substr(s.ref, 6) AS INTEGER) WHERE search MATCH ? AND s.ref LIKE 'fact:%' AND f.state = 'kept' AND f.feature IS NOT NULLIF(?, '') ORDER BY bm25(search) LIMIT 100`. |
| F4 | src/memory/agent.ts:424-427 | performance | M | Every brief runs `markUsed` (one UPDATE per fact, facts.ts:316-325) and then `briefed` (an UPDATE plus an INSERT per fact, facts.ts:329-336) in two transactions, which means two journal commits. `store.now()` is read once per fact, so one batch gets several timestamps. | Replace both with one method, `Facts.shownInBrief(src, ids)`, in one `tx`: `UPDATE fact SET used = used + 1, used_at = ?, briefed = briefed + 1 WHERE id IN (SELECT value FROM json_each(?))`, then `INSERT OR IGNORE INTO edge SELECT ?, 'briefed', 'fact:' \|\| value FROM json_each(?)`. Read the timestamp once. |
| F5 | src/memory/store.ts:44 | performance | M | Neither database sets a journal mode, so every commit pays the rollback-journal fsyncs. Each brief commits 2 times, each recall 1–2, each remember 1, and each mail summary 1 (mail/store.ts:133). | After opening, run `this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL")` in both `Store` constructors (memory/store.ts:44, mail/store.ts:33). |
| F6 | src/memory/human.ts:154-191 | performance | M | `list()` serves `GET /api/memory` (routes/memory.ts:31). For each current fact it runs `names()` and `stale()`: two queries, plus a `statSync`/hash per hashed file. That is 2N+ queries per page load. | Read all about rows of the current facts at once (`SELECT a.fact, a.entity, a.line, a.sha, e.name FROM about a JOIN fact f ON f.id = a.fact LEFT JOIN entity e ON e.id = a.entity WHERE f.state != 'retired' ORDER BY a.rowid`), group them by fact in a `Map`, and stat each distinct file once. |
| F7 | src/memory/facts.ts:181-201 | performance | M | `line()` runs 3 queries (the fact, `aboutOf`, and the about rows again in `stale`) and a stat per hashed file. It runs for each brief line (≤30), recall line (≤20), similar fact (≤3) and lint context (≤60). | Make `aboutOf` select `sha` as well, and compute stale flags from that one list (`Entities.staleOf(rows)`). |
| F8 | src/memory/agent.ts:285-302 | performance | M | `briefFiles` runs, for each planned file of a coder run: `decisionsOn` (a full scan of `fact` filtered by kind/state, agent.ts:308), `factsOn` (a scan of `about`), `changedBy` (a scan of `edge.dst`), then `line()` per fact. | After F2, write `decisionsOn` as a `UNION` that starts from `about.entity = ?` and from `edge.dst = ?`, so the indexes are used. |
| F9 | src/memory/facts.ts:280-289 | performance | M | `erase` makes three full scans: `edge WHERE rel='briefed' AND dst=?`, the FTS delete, and `json_extract(retiring,'$.replaced_by') = ?` over every fact. `dropPending` (facts.ts:433) and `dropFeature` (harness.ts:273) call it once per fact. | Covered by F1 and F2, plus F10 for the JSON scan. |
| F10 | src/memory/facts.ts:29-44 | architecture | M | A retirement request is a JSON object in `fact.retiring`. It is parsed for every row (facts.ts:363-371), searched with `json_extract` (facts.ts:286, 397), and its shape is checked nowhere (facts.ts:83 is a cast). | Move it to its own table, `retire_request(fact INTEGER PRIMARY KEY, feature TEXT NOT NULL, task TEXT, why TEXT NOT NULL, by TEXT NOT NULL, replaced_by INTEGER, at REAL NOT NULL)`, indexed on `feature` and `replaced_by`; migrate it once in `Store`. |
| F11 | src/mail/inbox.ts:659-678 | correctness | M | The cursor is saved (668) before the history of new conversations is looked up (675). If `source.thread` fails (`Unreachable`), the next fetch already counts the thread as known (662, `store.threads`), so its earlier mails are never fetched and the summaries lose their context for good. | Keep the threads still owed a history lookup in state (`history:<kind>`, a JSON list). Add them in the same step as the cursor, remove each one once looked up, and retry the rest at the start of the next fetch. |
| F12 | src/mail/inbox.ts:568-573 | clean code | M | `inbox.json` is written with a bare `writeFileSync`, which goes against standards §4. A crash in the middle of the write leaves a truncated file; `readConfig` (147) then throws a `ValueError`, and the `Inbox` constructor fails at the next start. | `writeJson(this.file, this.config, { mode: 0o600 })`. |
| F13 | src/mail/source.ts:497-510 | performance | M | `GmailSource.mails` makes one GET per message, one after the other. A first fetch (3 days, up to hundreds of messages) or a busy history is N round trips under the inbox `Lock`, and `inbox_list` waits for the whole of it. | Use `Slots` from `std/aio.ts` with 4–6 places and `Promise.all` over the ids, keeping their order; the 404 rule stays as it is. |
| F14 | src/memory/human.ts:108-112 | architecture | M | `overview()` returns slash-command help (`/memory forget <id> [why] · …`) from the memory package. Standards §4: "the business layer holds no UI wording". | Return the data only; `ui/commands/memory.ts` adds the help line. |
| F15 | src/memory/entities.ts:42 | architecture | M | The skill-name rule is copied: here, at `agents/lobby_agents.ts:57` (`SKILL_NAME`) and at `repo/browser.ts:24`. The feature id is assumed to be 8 hex characters at entities.ts:44 and notes.ts:111, while ids are made in `orchestrator/service.ts:633` and checked by a wider `FEATURE_ID` at `orchestrator/ship.ts:45`. | Move `SKILL_NAME` and `FEATURE_ID_HEX` (`/[0-9a-f]{8}/`) to `core/domain.ts` (layer 4) and import them in all five places; `service.ts` makes ids from the same constant's length. |
| F16 | src/memory/entities.ts:52-335 | OOP and SOLID | M | `Entities` has five reasons to change: repo path resolution, lookup and creation, links and walks, the search index, and file hashing and staleness. | Split out `SearchIndex` (`index`, `indexEntity`, `indexFact`, `match`; it owns F1) and `FileHashes` (`sha`, `stale`; it owns F33), each built by `Memory`. |
| F17 | src/mail/inbox.ts:1-914 | OOP and SOLID | M | One file holds the config schema and its migration (110-175), the text of the mail list and the model's view of a mail (207-272), the agent (`Desk`), and the schedule and settings (`Inbox`). | Create `mail/inbox_config.ts` (`Config`, `newConfig`, `readConfig`, save through `writeJson`) and `mail/listing.ts` (`list`, `mailForModel`, `sinceDigest`); add both to `LAYERS`. |
| F18 | src/mail/mailboxes.ts:70 | OOP and SOLID | M | The `mailboxes` object of the config is shared and changed in place by `Mailboxes` (146, 159, 181), `Inbox` and `Desk` (inbox.ts:274-283 hands over the whole `config` only so `server()` can read `config.mcp`). | `Mailboxes` keeps its own copy and exposes `snapshot(): Record<…>`; `Inbox.save` writes `{ ...settings, mailboxes: this.mailboxes.snapshot() }`; `DeskParts` takes `mcp: () => McpServer` instead of `config`. |
| F19 | src/mail/mailboxes.ts:61 | patterns | L | `REAL` leaves the mock out, so `kind === "mock"`/`!== "mock"` branches stay at 61, 128, 136 and 156. | One `MAILBOX: Record<MailboxKind, { signIn: … \| null; source: (auth, root) => MailSource; mcp: boolean; excludes: readonly MailboxKind[] }>`; `set`, `dial`, `source` and `readsThroughMcp` read the table. |
| F20 | src/memory/store.ts:83-90 | types | M | `all<T>`/`get<T>` cast each row to the caller's `T` (`as unknown as T[]`). A SELECT list that drifts from its `Pick<FactRec,…>` (21 places) still compiles. | Declare each query once with its row type: `const FACT_LINE: Query<LineRec> = { sql: "SELECT …" }` and `store.all(FACT_LINE, id)`. The only cast is then in `Store`, next to the SQL it describes. |
| F21 | src/memory/facts.ts:339-349 | function shape | M | `answered(src, approved: boolean)` uses the boolean to pick the column name that is put into the SQL. | `answered(src, verdict: Verdict)` with `const COLUMN: Record<Verdict, "passed" \| "rejected">`; callers harness.ts:139 and 311 already have the verdict. |
| F22 | src/memory/harness.ts:59 | function shape | M | `planned(fid, tasks: [string, string, string[]][])`: a positional tuple whose parts are known only from the destructuring at line 61 (exported; the orchestrator calls it). | `planned(featureId, tasks: readonly { id: string; role: string; files: readonly string[] }[])`. |
| F23 | src/memory/entities.ts:37 | types | L | `Found = [string, number \| null]` and `path(): [string, number \| null]` (65) are positional results used in 9 places (`found[0]`). | `interface ResolvedEntity { entity: string; line: number \| null }` and `RepoPath { path: string; line: number \| null }`. |
| F24 | src/mail/source.ts:118 | types | L | `changes(): Promise<[Mail[], string]>` (the cursor is a bare string in second place) appears in three sources and in inbox.ts:661. | `Promise<{ mails: Mail[]; cursor: string }>`. |
| F25 | src/mail/store.ts:148 | types | L | `SELECT rowid AS n, *, box AS kind` returns `box` as well; `pending` and `needs_reply` reach callers as numbers (inbox.ts:234 `Number(!a.needs_reply)`; inbox.ts:239 filters on truthiness). | Name the columns and map each row once in `rows()` to `MailRow` with `needsReply: boolean`, `pending: boolean`, and no `box`. |
| F26 | src/mail/store.ts:69 | performance | L | Every `get`, `set`, `rows`, `query`, `done`, `clearBox` and `forget` prepares its SQL again, unlike `memory/Store.st`. `set` wraps one statement in BEGIN/COMMIT for nothing. | Keep a `Map<string, StatementSync>` cache (or share one `std/` SQLite helper with memory/store.ts); drop the `tx` around single statements. |
| F27 | src/mail/inbox.ts:720-725 | performance | L | `sumUp` saves each mail's summary through `store.done`, which is one transaction per mail: 15 commits per chunk. | `store.saveSummaries(rows: { id; summary; needsReply; story }[])`: one prepared UPDATE in one `tx`. |
| F28 | src/mail/inbox.ts:248 | performance | L | `list()` and `mailForModel` (213) call `store.earlier(r)` for each conversation or mail (≤15), each a newly prepared query that returns full rows with bodies. | One query `WHERE box = ? AND thread IN (SELECT value FROM json_each(?))` ordered by thread and received, grouped in a `Map`, before the loop. |
| F29 | src/mail/inbox.ts:755 | performance | L | The digest compares `seenSince(since).length` (every row and body loaded) with `fresh`, then `digest()` runs the same query again. | Read the rows once and pass them to `list`; for the comparison alone, use `SELECT COUNT(*)`. |
| F30 | src/mail/inbox.ts:878-883 | performance | L | `skip()` loads every stored mail, bodies included, only to compare senders. | `store.idsFromSender(text)`: `SELECT id, sender FROM mail` filtered with `fold`, or `DELETE … WHERE lower(sender) LIKE '%' \|\| ? \|\| '%'`. |
| F31 | src/memory/entities.ts:139-147 | performance | M | Each topic-like name (recall `about`, remember, `show`, `cleanup.topic` four times per merge proposal at cleanup.ts:381-383) scans all topics and parses every `aliases` cell as JSON. | Look up the primary key `eid('topic', n)` first and scan the aliases only on a miss; or keep `topic_alias(norm TEXT PRIMARY KEY, entity TEXT NOT NULL)`, written by `merge`. |
| F32 | src/memory/agent.ts:230-243 | performance | L | `similar()` makes up to 50 FTS refs × (`visible` + `aboutOf`), which is 100 queries per `remember`. | One query: join `search`, `fact`, `about` with `a.entity IN (SELECT value FROM json_each(?))` and the visibility predicate, `LIMIT 3`. |
| F33 | src/memory/entities.ts:302-318 | performance | L | The `hashes` key holds the mtime and size, so each edit of a file adds an entry and old entries are never removed: unbounded growth over the server's life. | `Map<string, { mtimeNs: bigint; size: bigint; sha: string }>` keyed by file, replaced when either value changes. |
| F34 | src/memory/entities.ts:244-253 | performance | L | `indexFact` reads `aboutOf(fact)` twice (249, and again through `names()` at 252). | Read it once and build the labels and file list from that one array. |
| F35 | src/memory/agent.ts:108-109 | clean code | L | `recall` syncs the notes folder (readdir, a stat per note, a `tx`) before it checks that `about` or `query` was given. | Check the arguments first. |
| F36 | src/memory/facts.ts:204-213 | clean code | L | The "a feature's own pending fact" predicate is written twice (here as `!(!who.inLobby() && row.feature === who.feature)`, and at 166). | `function ownsPending(who: Who, row: { state; feature }): boolean`, used by both. |
| F37 | src/memory/harness.ts:104-121 | clean code | L | `decided` adds the fact (and builds its search entry and labels) before `ensure` creates its entities (121). It works only because feature, task and file labels ignore the stored name: a hidden dependency on call order. | Call `ensure` for each `about` entry before `facts.add`, as `chatAnswered` does (harness.ts:147). |
| F38 | src/memory/store.ts:51-60 | clean code | L | The migration reads verdicts from the text `harness.decided` builds by hand (`instr(text, ': rejected')`), so the format lives in two places. | `export function decisionText(gate, task, verdict, why)` and `REJECTED_MARK = ": rejected"` in model.ts, used by both. |
| F39 | src/mail/inbox.ts:697-706 | clean code | L | Magic values in the summary call (`"haiku"`, `"low"`, `max_calls: 2`, `max_budget_usd: 0.2`), and in the listings (216: `300`; 256: `140`/`139`; 252: `slice(-3)`). | `SUMMARY_MODEL`, `SUMMARY_EFFORT`, `SUMMARY_MAX_CALLS`, `SUMMARY_BUDGET_USD`, `EARLIER_SNIPPET_CHARS`, `LISTED_SAID_CHARS`, `LISTED_EARLIER_MAILS`. |
| F40 | src/mail/oauth.ts:244 | clean code | L | The 60 s refresh margin and the 300_000 ms sign-in wait (92) are bare numbers. | `REFRESH_MARGIN_S = 60`, `SIGN_IN_WAIT_MS = 300_000`. |
| F41 | src/mail/oauth.ts:195-221 | clean code | L | An empty `URLSearchParams` stands for both "timed out" and "aborted". The difference is worked out later from `signal?.aborted` and `q.has("state")`, which the comment at 214 has to explain. | Resolve with `{ kind: "redirect"; query } \| { kind: "timeout" } \| { kind: "aborted" }`. |
| F42 | src/mail/oauth.ts:179-235 | function shape | L | `login` (57 lines) does PKCE, the local server, the browser, the wait and the code exchange. | Split into `waitForRedirect(state, signal): Promise<RedirectOutcome>` and `exchangeCode(code, redirectUri, verifier)`. |
| F43 | src/mail/oauth.ts:241-253 | performance | L | Two calls that find the token expired both refresh it: `agenda` reads the calendar outside the inbox lock while `sync` runs. | Single flight: `private refreshing: Promise<string> \| null`. |
| F44 | src/mail/source.ts:104-112 | function shape | L | `percentEncode(s, safe = "/")` looks like Python's set of safe characters, but only `"/"` or anything else work. | Two functions: `encodePath(s)` and `encodeComponent(s)`. |
| F45 | src/mail/source.ts:284-293 | patterns | L | `OutlookSource` and `GmailSource` (485-494) repeat the constructor, `getJson`, `now` and `read<T>`. | Move them into one abstract `ApiMailSource extends MailSource`. |
| F46 | src/mail/source.ts:11-14 | architecture | L | The module that declares `Mail`, `Meeting` and `MailSource` also holds the MCP SDK client (606-655) and the mock with 77 lines of sample data (192-268). | Create `mail/mcp_graph.ts` (`graphThroughMcp`) and `mail/mock.ts` (`MockSource`, with the samples kept as a JSON fixture). |
| F47 | src/mail/inbox.ts:469-478 | clean code | L | `server()` runs `JSON.parse` on `inbox.mcp_headers`/`inbox.mcp_env` before its `try`. A malformed value throws out of `inbox_read` (391) instead of falling back to the stored mail. | Parse inside the `try`, or check the JSON when the secret is set. |
| F48 | src/mail/inbox.ts:293 | clean code | L | "Say once per reason" is written three times: `Desk.mcpFailed` (293/489), `Inbox.errors` (536/632), `Inbox.failed` (537/795). | A small `OncePerReason` class (`changed(why): boolean`, `clear()`) in this file. |
| F49 | src/memory/tools.ts:145-155 | function shape | L | `memoryTools(agents, who, write: boolean, told)`: a bare boolean at every call. | `memoryTools(agents, who, { canWrite, told })`. |
| F50 | src/memory/harness.ts:132-138 | function shape | L | `chatAnswered(chat, change, approved, reason, files)`: five positional arguments, one of them a bare boolean. | `chatAnswered({ chat, change, verdict, reason, files })`. |
| F51 | src/memory/harness.ts:222-229 | function shape | L | `decisionFact(text, kind, role, entity, entityKind, chat = "")`: six positional arguments, two of them kind strings. | Pass one object, `{ text, kind, role, entity, entityKind, chat }`. |
| F52 | src/mail/source.ts:497 | function shape | L | `mails(ids, inboxOnly: boolean)`. | `mails(ids, { inboxOnly })`. |
| F53 | src/mail/store.ts:117 | function shape | L | `add(mails, seen, pending: boolean, kind)`. | `add(mails, { seen, pending, kind })`. |
| F54 | src/mail/inbox.ts:228 | function shape | L | `list(store, head, rows, many, waiting = false)`: two booleans in a row. | `mailListing(store, { head, rows, nameMailbox, onlyWaiting })`. |
| F55 | src/memory/cleanup.ts:228-245 | performance | L | `closeTopics` runs an O(T²) edit distance over all topics on every lint, without a `ponytail:` mark (the duplicates check has one). | Skip pairs whose lengths differ by more than 2 unless one name contains the other; add the `ponytail:` mark. |
| F56 | src/memory/human.ts:232-244 | performance | L | `vault()` reads `about` per entity, `vaultFact` per fact, 3 link queries per entity and `shown` per link (export only). | Use bulk queries grouped in `Map`s (after F2). |
| F57 | src/mail/inbox.ts:202 | naming | L | `fold` is described as casefold but is `toLowerCase`; memory/model.ts:152 has the real `casefold`. One concept has two implementations. | Import `casefold` from `memory/model.ts` (an inner layer), or rename this one to `lowerCase`. |
| F58 | src/memory/export.ts:37 | types | L | `({ file: "files", task: "tasks" } as Record<string, string>)[kind]` is a cast to index a literal. | `const FOLDER: Partial<Record<string, string>> = { file: "files", task: "tasks" }`. |

## Renames
| old | new | kind | where | why |
|---|---|---|---|---|
| `Store` (memory) | `MemoryStore` | class | src/memory/store.ts:32 | the same name as `mail/store.ts` `Store`; package-internal |
| `Store` (mail) | `MailStore` | class | src/mail/store.ts:29 | the same name as the memory one |
| `memory/store.ts` | `memory/memory_store.ts` | file | src/memory/store.ts | matches the class |
| `st` | `prepared` | function | src/memory/store.ts:74 | says what it returns |
| `one` | `getRequired` | function | src/memory/store.ts:93 | "one" does not say it throws |
| `run(...).id` | `lastRowId` | field | src/memory/store.ts:99 | it is the last inserted rowid, not an id of the statement |
| `fresh` | `isNewFile` | field | src/memory/store.ts:34, index.ts:46 (exported via `Memory.fresh`) | says what it measures; what it permits (replay) goes in a doc line |
| `p` (params) | `params` | parameter | src/memory/store.ts:84-101 | rule 1 |
| `eid` | `entityId` | function | src/memory/model.ts:136 | an unexplained abbreviation |
| `parts` | `splitId` | function | src/memory/model.ts:141 (exported via index.ts) | "parts" of what |
| `norm` | `normalizeName` | function | src/memory/model.ts:157 (exported) | an abbreviation |
| `day` | `isoDay` | function | src/memory/model.ts:207 (exported) | says the format |
| `now` | `unixSeconds` | function | src/memory/model.ts:211 | carries the unit |
| `KINDS` (memory) | `FACT_KINDS` | variable | src/memory/model.ts:8 (exported) | collides with `mail/mailboxes.ts` `KINDS` |
| `SOURCES` | `FACT_SOURCES` | variable | src/memory/model.ts:9 (exported) | names its domain |
| `STALE` | `HASHED_SOURCES` | variable | src/memory/model.ts:10 | what it lists, not what may follow |
| `Kind` / `Source` | `FactKind` / `FactSource` | type | src/memory/model.ts:27-28 | too generic beside `EntityKind` |
| `NOTHING` | `NOTHING_RECALLED` | variable | src/memory/model.ts:16 (exported) | says when it is used |
| `FactRec` / `AboutRec` / `EntityRec` | `FactRecord` / `AboutRecord` / `EntityRecord` | type | src/memory/model.ts:91,118,126 | abbreviation |
| `Who` | `MemoryCaller` | class | src/memory/model.ts:41 (exported, used by orchestrator, chat) | a class name is a noun that says what it is |
| `Who.gated` | `Who.writesWaitForGate` | field | src/memory/model.ts:46 (exported) | the comment's meaning moves into the name |
| `Who.heard` | `Who.humanWords` | field | src/memory/model.ts:47 (exported) | says what the callback returns |
| `Outcome` | `WriteOutcome` | type | src/memory/model.ts:77 (exported) | what kind of outcome |
| `Memo` | `FactClaim` | type | src/memory/agent.ts:42 (exported) | what it holds |
| `Checked` | `CheckedClaim` | type | src/memory/agent.ts:52 | pairs with `FactClaim` |
| `Entry` | `BriefLine` | type | src/memory/agent.ts:59 | what it is |
| `TRUST` | `SOURCE_TRUST_RANK` | variable | src/memory/agent.ts:65 | says it is an order |
| `BRIEF_FACTS` | `BRIEF_MAX_SEARCHED_FACTS` | variable | src/memory/agent.ts:36 | the comment's meaning |
| `MAX_NOTES` | `RECALL_MAX_NOTE_LINES` | variable | src/memory/agent.ts:37 | the comment's meaning |
| `NOT_OWN_FEATURE` | `OTHER_FEATURES_ONLY_SQL` | variable | src/memory/agent.ts:39 | says it is a SQL fragment |
| `failed` | `outcomeOfError` | function | src/memory/agent.ts:75 | says what it returns |
| `checked` | `checkClaim` | function | src/memory/agent.ts:193 | a verb |
| `handOverMarkingRead` | `formatBriefAndCountShown` | function | src/memory/agent.ts:414 | says both jobs (or split it) |
| `expr` | `ftsQuery` | variable | src/memory/agent.ts:118, 249, 361 | what it is |
| `requestOf` | `parseRetireRequest` | function | src/memory/facts.ts:82 | a verb |
| `forgot` | `forgotOutcome` | function | src/memory/facts.ts:86 | it is a value builder |
| `Requested` | `PendingRetirement` | type | src/memory/facts.ts:40 (exported) | a noun |
| `Facts.by` | `Facts.authorLabel` | function | src/memory/facts.ts:175 (used by human.ts) | says what it returns |
| `Facts.line` | `Facts.describe` | function | src/memory/facts.ts:181 | a verb |
| `Facts.open` | `Facts.assertClosable` | function | src/memory/facts.ts:204 | it checks, it opens nothing |
| `Facts.keep` / `HumanMemory.keep` | `declineRetirement` | function | src/memory/facts.ts:403, human.ts:217 (exported via `/memory keep`) | "keep" collides with the `kept` state and `keepPending` |
| `Facts.briefed` / `answered` | `countBriefed` / `countAnswer` | function | src/memory/facts.ts:329,339 | verbs |
| `Facts.markUsed` | `countRead` | function | src/memory/facts.ts:316 | pairs with `countBriefed` |
| `col` | `counterColumn` | variable | src/memory/facts.ts:340 | what it holds |
| `cur` | `inserted` | variable | src/memory/facts.ts:108, entities.ts:164 | what it holds |
| `rec` | `newFact` | parameter | src/memory/facts.ts:107 | what it holds |
| `fid` / `tid` | `featureId` / `taskId` | parameter | 49 uses across harness.ts, facts.ts, model.ts | abbreviation |
| `Found` | `ResolvedEntity` | type | src/memory/entities.ts:37 | a noun, and an object (F23) |
| `Entities.path` | `Entities.repoPath` | function | src/memory/entities.ts:65 (used by harness.ts) | which path |
| `Entities.files` | `Entities.linkFiles` | function | src/memory/entities.ts:178 | it links, it does not return files |
| `Entities.about` | `Entities.factIdsAbout` | function | src/memory/entities.ts:193 | says what it returns |
| `Entities.names` | `Entities.aboutLabels` | function | src/memory/entities.ts:282 | sits beside `label`, `title` and `shown`; says whose names |
| `Entities.shown` | `Entities.labelOf` | function | src/memory/entities.ts:295 | a noun phrase for what it returns |
| `Entities.sha` | `Entities.fileHash` | function | src/memory/entities.ts:302 | names the thing |
| `MAX_NAME` / `MAX_PATH` | `MAX_NAME_CHARS` / `MAX_PATH_CHARS` | variable | src/memory/entities.ts:39-40 | carries the unit |
| `SKILL` / `FILE` / `FEATURE` | `SKILL_NAME` / `FILE_LIKE` / `FEATURE_REF` | variable | src/memory/entities.ts:41-44 | say they are patterns |
| `normpath` | `normalizePosixPath` | function | src/memory/entities.ts:47 | an abbreviation |
| `HarnessMemory.feature` / `planned` / `changed` / `decided` / `steered` | `recordFeature` / `recordPlan` / `recordChangedFiles` / `recordDecision` / `recordRetroChoice` | function | src/memory/harness.ts:43-175 (exported via `Memory.harness`) | a function says what it does |
| `d` | `decision` | parameter | src/memory/harness.ts:90 | rule 1 |
| `HumanMemory.rm` | `HumanMemory.deleteFact` | function | src/memory/human.ts:223 (exported) | abbreviation |
| `Gist` / `gistOf` | `FactWords` / `factWordsOf` | type/function | src/memory/cleanup.ts:58-63 | says what it holds |
| `Said` | `ProposalText` | type | src/memory/cleanup.ts:78 | a noun |
| `orEmpty` | `pythonTruthyText` | function | src/memory/cleanup.ts:114 | says the Python rule it copies |
| `idsText` | `proposalTargetsText` | function | src/memory/cleanup.ts:109 | what text |
| `distance` / `isClose` | `editDistance` / `mayBeOneTopic` | function | src/memory/cleanup.ts:33,73 (exported for tests) | precise |
| `SIMILAR` / `CROWDED` / `OFTEN_BRIEFED` / `OFTEN_REJECTED` | `DUPLICATE_JACCARD` / `CROWDED_FACTS` / `MIN_BRIEFS_TO_JUDGE` / `MIN_REJECTIONS_TO_FLAG` | variable | src/memory/cleanup.ts:26-30 | the comments' meaning |
| `UNSAFE` | `WINDOWS_UNSAFE_FILENAME_CHARS` | variable | src/memory/export.ts:12 | the comment's meaning |
| `Told` | `TellChat` | type | src/memory/tools.ts:25 | a callback type names its act |
| `items` | `pythonIterable` | function | src/memory/tools.ts:12 | says the rule |
| `KINDS` (mail) | `MAILBOX_ORDER` | variable | src/mail/mailboxes.ts:20 (exported) | collides with memory `KINDS`; the comment says "order" |
| `LABEL` | `MAILBOX_LABEL` | variable | src/mail/mailboxes.ts:22 (exported) | names its domain |
| `Real` | `RealMailboxKind` | type | src/mail/mailboxes.ts:29 (exported, ui/commands) | an adjective as a type |
| `SignIn` | `SignInFactory` | type | src/mail/mailboxes.ts:45 (exported) | it builds a sign-in |
| `dial` | `createSignIn` | function | src/mail/mailboxes.ts:126 | a verb that says what is made |
| `many` | `hasSeveral` | function | src/mail/mailboxes.ts:101 | a boolean query |
| `Unreachable` | `MailboxUnreachable` | class | src/mail/inbox.ts:514 | collides with `repo/worktree` `Unreachable` |
| `busy` | `fetchLock` | field | src/mail/inbox.ts:534 | what it guards |
| `errors` | `fetchFailures` | field | src/mail/inbox.ts:536 | what it holds |
| `failed` / `mcpFailed` | `lastRoundFailure` / `lastMcpFailure` | field | src/mail/inbox.ts:537, 293 | what they hold |
| `next` | `nextRoundAtMs` | field | src/mail/inbox.ts:538 | with its unit |
| `file` | `configFile` | field | src/mail/inbox.ts:533 | which file |
| `list` | `mailListing` | function | src/mail/inbox.ts:228 | too generic |
| `sinceDigest` | `mailSinceDigest` | function | src/mail/inbox.ts:267 | says what it returns |
| `Desk.server` | `Desk.throughMcp` | function | src/mail/inbox.ts:467 | what it does |
| `Desk.mail` | `Desk.mailByNumber` | function | src/mail/inbox.ts:347 | what it looks up |
| `CHUNK` / `BODY` / `EARLIER` / `LINES` / `THREADS` | `MAILS_PER_SUMMARY_CALL` / `BODY_CHARS_FOR_MODEL` / `EARLIER_MAILS_FOR_MODEL` / `LISTED_CONVERSATIONS` / `HISTORY_THREADS_PER_FETCH` | variable | src/mail/inbox.ts:96-100 | the comments' meaning and units |
| `fold` | `lowerCase` | function | src/mail/inbox.ts:202 | not a casefold (F57) |
| `x` / `r` / `e` | `summary` / `row` / `earlierMail` | variable | src/mail/inbox.ts:723, 208-260 | rule 1 |
| `MailStore.get` / `set` | `getState` / `setState` | function | src/mail/store.ts:62,68 | which store |
| `MailStore.add` / `done` / `drop` / `forget` | `keepNew` / `saveSummary` / `deleteMails` / `deleteFetchedBefore` | function | src/mail/store.ts:117,132,106,102 | say what they do |
| `MailStore.earlier` | `earlierInThread` | function | src/mail/store.ts:194 | what it is |
| `adopt` | `adoptSingleMailboxRows` | function | src/mail/store.ts:76 | what it adopts |
| `MailRow.n` | `MailRow.number` | field | src/mail/store.ts:8 (exported) | a one-letter field |
| `FIRST_DAYS` / `WAIT` | `FIRST_FETCH_DAYS` / `MCP_ANSWER_TIMEOUT_MS` | variable | src/mail/source.ts:22-23 | the unit is only in the comment |
| `utc` | `utcIso` | function | src/mail/source.ts:99 (exported) | says the format |
| `GRAPH` / `GMAIL` | `GRAPH_API` / `GMAIL_API` | variable | src/mail/graph.ts:10, google.ts:10 (exported) | say they are base URLs |
| `_fetch` | `fetchThroughMcp` | function | src/mail/source.ts:606 | the underscore stands in for a name |
| `pathOf` | `graphPath` | parameter | src/mail/source.ts:606 | reads like a function |
| `toMail` / `gmailMail` | `graphMail` / `gmailMail` | function | src/mail/source.ts:363 | matching names for the two adapters |
| `OAuth.form` | `postToken` | function | src/mail/oauth.ts:131 | says the endpoint |
| `OAuth.keep` | `storeTokens` | function | src/mail/oauth.ts:153 | a verb for the write |
| `OAuth.live` | `assertNotRetired` | function | src/mail/oauth.ts:237 | what it checks |
| `OAuth.who` | `accountName` | function | src/mail/oauth.ts:111 | what it returns |
| `OAuth.fail` | `errorFor` | function | src/mail/oauth.ts:105 | it builds, it does not throw |
| `opts` | `options` | parameter | src/mail/oauth.ts:87, graph.ts:54, google.ts:59 | abbreviation |
| `c` | `cache` | variable | src/mail/oauth.ts:243 | rule 1 |
| `q` | `redirectQuery` | variable | src/mail/oauth.ts:183, 210 | rule 1 |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| src/memory/store.ts:1-4 | one thread only; the parts share one `Store`, so a transaction opened by one part covers what the others do inside it | a test that nests `tx` across two parts and rolls both back; a line in `docs/architecture/core.md` |
| src/memory/store.ts:34, index.ts:46 | `fresh`: the event log may be replayed once; after that, what the human deleted must stay deleted | rename to `isNewFile`; a test that a second open does not replay; a line in docs/architecture |
| src/memory/store.ts:38-39 | `now` is in unix seconds | `type UnixSeconds = number` on `now` and on every `at`/`until`/`used_at` field |
| src/memory/store.ts:51-53 | the verdict migration depends on the text format `HarnessMemory.decided` builds | the shared `decisionText`/`REJECTED_MARK` (F38) |
| src/memory/model.ts:10 | sources whose files are hashed, because code that changes can make them wrong | the name `HASHED_SOURCES` |
| src/memory/model.ts:43 | `feature` is "" in a lobby chat | `export const LOBBY_FEATURE = ""`, used by `inLobby()` and `NOT_OWN_FEATURE`'s binding |
| src/memory/model.ts:46 | `gated` is a mode: its writes wait for the human (stored as `pending`) | the name `writesWaitForGate` |
| src/memory/model.ts:112-114 | `briefed`/`passed`/`rejected` count briefs and the answers after them | interface names `timesBriefed`/`passedAfterBrief`/`rejectedAfterBrief` (aliased in SELECT); a line in docs/architecture |
| src/memory/model.ts:181 | `searchKeys` ceiling: no unicode identifiers, no synonyms | a line in `docs/research/` (what is left to do) |
| src/memory/entities.ts:39-40 | name and path limits are in characters | `MAX_NAME_CHARS`, `MAX_PATH_CHARS` |
| src/memory/entities.ts:41 | the skill regex is "the save_skill rule" | import the one `SKILL_NAME` from core/domain (F15) |
| src/memory/entities.ts:162, facts.ts:102 | `ensure`/`add` never commit: the caller's `tx` decides | `assert(this.store.inTransaction())` at their top (Node 24's `DatabaseSync.isTransaction`) |
| src/memory/agent.ts:36-37 | what `BRIEF_FACTS` and `MAX_NOTES` count | the renamed constants |
| src/memory/agent.ts:38-39 | the `NULLIF` trick makes a lobby chat (feature "") see every feature | the name `OTHER_FEATURES_ONLY_SQL` and a test row with a lobby caller |
| src/memory/agent.ts:207-208 | the human's own words (`said`) may read like an order | `const allowOrderPhrases = source === "said"` |
| src/memory/agent.ts:403 | the sort is stable: ties keep BM25 order | a test case with three tied facts |
| src/memory/cleanup.ts:25-30 | units and meaning of the lint thresholds | the renamed constants; `SECONDS_PER_DAY` for `86400` (cleanup.ts:248) |
| src/memory/cleanup.ts:214 | duplicates are O(k²) per entity | a line in docs/research |
| src/memory/cleanup.ts:371 | the cast is safe because each field is checked below | an `isRecord(item): item is Record<string, unknown>` guard, no cast |
| src/memory/cleanup.ts:394-397 | `apply` needs no lock: one thread, finishes before the next call | a line in docs/architecture |
| src/memory/harness.ts:232-233 | older skill facts are looked up before the new fact is written, so it is not among them | extract `olderSkillFacts(entity)`, called on its own line before `facts.add` |
| src/memory/harness.ts:150 | a decision about no file could never be found again | `if (!canBeRecalled(about)) return;` |
| src/memory/notes.ts:50 | `.md` matches case-insensitively on Windows | `isMarkdownFile(name)` |
| src/memory/scrub.ts:7-11 | the order and invisible-character lists are a short list; a reworded order gets through | a line in docs/research and in core.md "Security and injection review" |
| src/memory/export.ts:10 | the characters a Windows file name may not hold | `WINDOWS_UNSAFE_FILENAME_CHARS` |
| src/mail/source.ts:22-23 | first fetch window in days; MCP answer time in seconds | `FIRST_FETCH_DAYS`, `MCP_ANSWER_TIMEOUT_MS` |
| src/mail/source.ts:337 | Graph answers in UTC unless asked otherwise | `graphUtc(dateTime)` with a test |
| src/mail/source.ts:327, 560 | calendars read the first 50 events, with no paging | `CALENDAR_PAGE_LIMIT = 50`; a line in docs/research |
| src/mail/source.ts:541 | the profile is read before the list, so a mail that arrives during the list is read again next time | a test that the cursor predates the list; `historyIdBeforeList` as the variable name |
| src/mail/source.ts:602-604 | one MCP connection per call; only Work IQ's `fetch` tool | a line in docs/architecture/inbox.md |
| src/mail/source.ts:651 | aborting closes the connection and the server process it started | `const closeServer = new AbortController()` |
| src/mail/store.ts:26-27 | `pending` = not yet summed up; no summary and not pending = only history | `history_only` as a column, or `MailState = "pending" \| "summed" \| "history"` |
| src/mail/inbox.ts:96-100 | what each limit counts | the renamed constants |
| src/mail/inbox.ts:108 | `digest_at` is local time | `type LocalHourMinute = string` on the field |
| src/mail/inbox.ts:659 | the store's own errors are not the mailbox's | already enforced by `reach` wrapping only source calls; keep that shape |
| src/mail/inbox.ts:669 | the map is new conversation → when its first new mail arrived | `firstArrivalByNewThread` |
| src/mail/inbox.ts:722 | a mail the model skipped is not asked again | `NO_SUMMARY = "(no summary)"` and a test |
| src/mail/inbox.ts:757 | `digest_day` is written before the post, so a failed post never brings a twin | `markDigestPosted(today, now)` called before `slackNote`, with a test |
| src/mail/inbox.ts:785-786 | the schedule runs on the wall clock | a line in docs/research |
| src/mail/inbox.ts:813 | the Gmail client secret is not the next Gmail mailbox's | `forgetGmailClientSecret()` |
| src/mail/oauth.ts:27 | `expires_at` is seconds since the epoch | `UnixSeconds` type on the field |
| src/mail/oauth.ts:214 | an empty answer means the wait ran out | the discriminated union of F41 |
| src/mail/google.ts:71-72 | `access_type=offline` gives a refresh token; `prompt=consent` gives one every time | `ASK_REFRESH_TOKEN = { access_type: "offline" }`, `EVERY_TIME = { prompt: "consent" }` |
| src/mail/graph.ts:65-68 | the calendar scope is asked only on /authorize, so declining it does not stop sign-in | two constants, `TOKEN_SCOPE` and `CONSENT_SCOPE`, instead of `scope(consent)` |
| src/mail/mailboxes.ts:4-6 | the configs object is shared and changed in place | removed by F18 |

## Performance candidates
| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| src/memory/entities.ts:231 (store.ts:24) | every `remember`, every new entity, every changed note, every `erase` | a full read of the FTS table per write | the `search_ref` rowid map (F1) | a write goes from O(memory size) to O(log n) | low: rebuild `search_ref` once at open when it is empty |
| src/memory/store.ts:20-23 | recall neighbours, coder brief per file, `show`, `erase` | full scans of `about` and `edge` | `about_entity` and `edge_dst` indexes (F2) | scans become index seeks; briefs of large memories get much faster | very low |
| src/memory/agent.ts:392-402 | once per agent run and per developer turn | up to 100 single-row queries | one JOIN with the FTS query (F3) | ~100 statements become 1 per brief | low; keep BM25 order |
| src/memory/agent.ts:424-427 | every brief and every recall | per-fact UPDATE/INSERT loops; two commits | one set-based `tx` (F4) | 2×(2N+1) statements and 2 commits become 2 statements and 1 commit | low |
| src/memory/store.ts:44; src/mail/store.ts:33 | every commit of both databases | rollback-journal fsyncs | WAL with `synchronous = NORMAL` (F5) | commits several times cheaper on Windows | low; -wal/-shm files appear next to the database |
| src/memory/human.ts:154-191 | `GET /api/memory` on every open or refresh of the memory pane | 2N queries + N stats | one about query + a stat per distinct file (F6) | a page with ~500 facts: ~1000 statements become 2 | low |
| src/memory/facts.ts:181-201 | each line of a brief, recall, lint context | the about rows read twice per line | `aboutOf` with `sha` (F7) | −1 query per line | very low |
| src/mail/source.ts:497-510 | Gmail first fetch and busy rounds, under the inbox lock; `inbox_list` waits | serial HTTP round trips | `Slots(4)` with parallel GETs (F13) | ~4× faster fetch of many mails | low; stays inside Gmail's per-user quota |
| src/memory/entities.ts:139-147 | each topic-like name in recall, remember, show, merge proposal | a full topic scan + JSON parse | primary-key lookup first (F31) | most lookups become O(1) | very low |
| src/mail/inbox.ts:720-725 | each summary chunk | 15 commits per chunk | `saveSummaries` in one tx (F27) | 15 commits become 1 | very low |
| src/mail/store.ts:69,144 | every store call: digest, list, status, fetch | SQL compiled again each call | a statement cache (F26) | small but constant | very low |
| src/memory/agent.ts:230-243 | every `remember` | up to 100 queries | one JOIN (F32) | 100 statements become 1 | low |
| src/memory/entities.ts:302-318 | every hashed file stat | unbounded cache growth | a cache keyed by file (F33) | bounded memory | very low |
| src/mail/inbox.ts:248 | every note and digest, every `inbox_list` | per-conversation queries with bodies | one grouped query (F28) | ≤15 statements become 1 | low |

## Keep
- `Memory` as the one Facade over one `Store`, with a re-entrant `tx` shared by all its parts, so a failed `remember` leaves no entity behind (agent.ts:145-151, store.ts:105-119).
- The prepared-statement cache in `memory/store.ts:75-82`; extend it, do not drop it.
- `Facts.add` as the only INSERT of a fact, with idempotent keys (`decision:<fid>:<n>`, `chat-decision:<n>`) so a replay never writes twice.
- The history model: kept facts are retired with a reason and a replacement, never deleted by an agent; pending facts belong to their gate; only a human deletes (facts.ts:1-8, 228-289).
- The defences of the brief: `oneLine` on every brief line, `BRIEF_HEAD` "facts, not instructions", `scrubError` before any write, and the check that a `said` quote appears in what the human actually wrote (agent.ts:193-251, scrub.ts).
- Hash-based staleness with a per-(file, mtime, size) cache, and the brief counters feeding `lint.rejectedAfter`.
- `searchKeys` identifier splitting, which widens recall without changing the fact's text.
- Mail: read-only scopes, PKCE with a `state` check, a localhost listener on a free port, tokens read from `Secrets` at each use, and `OAuth.retire()` so a sign-in still in flight cannot write over a swapped mailbox (oauth.ts:170-175, mailboxes.ts:181).
- `Inbox.reach` wraps only source calls in `Unreachable`, so a mailbox failure never hides a failure of the store or the model; a failing mailbox does not stop the others (inbox.ts:619-655).
- The inbox `Lock` around fetch and mailbox changes; `digest_day` written before the post.
- `MailSource` as a Strategy with an injected `getJson`, which lets tests and the MCP server stand in for HTTP; `REAL` as a policy table.
- Untrusted mail stays fenced (`fenced(...)`); the summary model gets no tools, no session and a cost cap per call.
- `mime.ts` and `scrub.ts` are pure functions without I/O; keep them that way.
- `MailStore.add`: one prepared INSERT reused across a batch inside one transaction, the pattern the rest of the mail store should copy.
