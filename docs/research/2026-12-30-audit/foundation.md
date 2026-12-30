# Audit: foundation (`src/std/`, `src/core/`)

## Summary
26 files, 7,559 lines, all read in full. Layers hold: no file imports an outer layer. `Secrets`, `NotesJournal`, `Redactor`, `Slots` and the `KNOWN`/`PRIO` tables are solid.
The main debt is vocabulary. `std/compat.ts` is a grab bag named after its origin (a Python port), not after what it holds. Six of its Python helpers leak Python words into text people and models read (`None`, `True`, `'x' is not a valid Role`, `int() argument must be…`). Terse names (`s`, `i`, `t`, `e`, `m`, `r`, `o`, `d`) appear in every file, and in-memory domain types use snake_case fields.
The second debt is duplicated rules: two definitions of `Approval`, `SecretInfo`/`SecretRow` and the trace kinds, three lists of token prefixes, four copies of the ENOENT check and two atomic writers.
The third is per-call I/O on hot paths: `UiLog.append` prepares SQL and runs a JS JSON writer for every trace line, `Settings` and `Users` re-read their file on every getter or request, and `UiLog.chats` scans every lobby row on each list request.

## Scores
| Axis | Score | Reason |
|---|---|---|
| naming | 2.0 | one/two-letter names in every file (toml `s`/`i`, difflib `alo`/`b2j`, redact `m`/`s`), Python names (`pyStr`, `ValueError`, `KeyError`), generic types (`Kind`, `Data`, `Entry`, `Found`, `Proc`), module `compat`, `Event`/`spawn` shadow Node names |
| function shape | 3.0 | most functions short; but bare booleans (`fnmatch(…, ignoreCase)`, `status(url, bot)`, `add(name, admin)`, `before_stop(wroteFile, said)`), a 30-field `BrainRequest`, `migrateSecrets` and `UiLog.chats` well over a screen |
| types | 3.0 | signatures declared everywhere, but ~70 unchecked `as` casts (20 in `secrets_migration.ts` alone), `readJson<T>` and `jsonCall` return unchecked parses, `Flow.steps: string[]` despite literal `STEPS`, three types defined twice |
| clean code | 3.0 | duplicated rules (token prefixes ×3, ENOENT ×5, atomic write ×2, local `Json`), non-atomic writes in the migration, unexplained magic numbers in `xlsx.ts`/`home.ts`, legacy shapes migrated on every read |
| architecture | 3.5 | layers respected and pure modules mostly pure; but `domain.ts` uses `node:crypto`, `flow.ts` (checks.toml values) also owns token redaction, `GitConfig` (a network service) sits in `core/`, and docs have drifted (`processes.ts` missing from CLAUDE.md, `modelOf` listed but absent) |
| OOP and SOLID | 3.5 | good encapsulation (`Secrets` hides values, `NotesJournal` hides its log); `BrainRequest` is a fat interface that every provider must satisfy, `UiLog` has four jobs, and `Settings` is one class with eleven getter/setter pairs over one untyped file |
| patterns | 3.5 | Strategy-as-data used well (`KNOWN`, `PRIO`, `APPROVAL_NOTE`, `SecretCheck`); the stamp-cache of `Secrets` is not reused by `Settings`/`Users`; `xlsx.kindOf` needs a table it does not have |
| performance | 3.0 | SQL prepared per call, `pyDumps` per logged message, a sync file read per `Settings` getter (per orchestrator action) and per company-server request, a full log scan per chat list, journal rewrites of all notes past 50 versions, a quadratic map build in `usageOf` |

## Systematic problems
1. **Terse names.** About 400 occurrences in the area (estimate: every loop and callback, plus fields). Examples: `src/std/toml.ts:46` (`i`, `s` as the parser's cursor and source), `src/std/difflib.ts:43` (`alo, ahi, blo, bhi, besti, j2len`), `src/core/domain.ts:851` (`d`, `o`, `k`, `v`, `t` in `planFromDict`). Rule: a name says what it holds (`cursor`, `source`, `aStart`); a single letter only for an index or a one-expression lambda.
2. **Python vocabulary and semantics kept after the port.** 11 exports of `compat.ts` (`pyRepr`, `pyReprJson`, `pyStr`, `pyType`, `pyInt`, `pyG`, `pyDumps`, `fixed`, `KeyError`, `ValueError`, `OSError`) plus `domain.member`, `domain.describe`, `flow.fnmatch` and `compat.comparePaths`/`splitLines`/`byCodePoint`, used from 40+ files. Examples: `src/std/compat.ts:84` (`pyStr(undefined)` gives "None", which reaches the UI through `brains/claude_trace.ts:417`), `src/core/domain.ts:906` (`True`/`False` in plan text shown to humans), `src/core/domain.ts:16` (`'x' is not a valid Role`). Rule: a helper is named after what it does in this program. Its output is plain English or JSON, and Python's byte-for-byte behaviour is kept only where a reader depends on it (half-even money rounding does; `repr` quoting does not).
3. **snake_case fields on objects that never leave memory.** About 70 fields: `BrainRequest` (30), `BrainResult`, `HarnessTool.read_only`, `Subagent`, `SandboxPolicy`, `McpAccess.read_only`, `HoldRules.max_files`. Examples: `src/core/domain.ts:260` (`system_prompt`), `src/core/domain.ts:349` (`before_stop`), `src/core/flow.ts:100` (`max_files`). Rule (standards §5): snake_case only for a field written to disk or sent over the wire; camelCase otherwise.
4. **One rule in several places.** Examples: `src/core/flow.ts:149` vs `src/std/redact.ts:155` vs `src/core/secrets.ts:64,131` (token prefixes); `src/core/wire.ts:54` vs `src/core/domain.ts:192` (`Approval`); `src/core/notes_journal.ts:62,120,140,151` and `src/std/compat.ts:293` (the ENOENT check). Rule (standards §2, "one home for one rule"): the rule lives in the innermost module and the others import it.
5. **Unchecked casts after `JSON.parse`.** About 35 casts. Examples: `src/core/secrets_migration.ts:214-227`, `src/core/git_config.ts:124-139`, `src/std/web_call.ts:49`. Rule: one `isObject(x): x is Record<string, unknown>` guard in `std` (it already exists four times: `settings.ts:47`, `mcp.ts:56` as `isStringMap`, `domain.ts:911` as `isContainer`, inline in `secrets.ts`), and every parse goes through it.
6. **Re-reading a file per call.** 4 classes. Examples: `src/core/settings.ts:245`, `src/core/users.ts:30`, `src/core/mcp.ts:132`. Rule: the stamp cache (`stamp`, `sync`) from `src/core/secrets.ts:261,330` moves into `std` and every file-backed store uses it.

## Findings
| ID | file:line | category | severity | problem | concrete fix |
|---|---|---|---|---|---|
| F1 | src/core/uilog.ts:103-106 | performance | H | `append` runs for every logged trace line of a running turn (`ui/project.ts:114`); each call re-prepares the INSERT and serialises with `pyDumps`, a recursive JS walker | prepare the INSERT once in the constructor (a private field); serialise with `JSON.stringify` |
| F2 | src/core/settings.ts:245 | performance | H | every getter reads and parses `settings.json` synchronously; `flowsOn()` runs per orchestrator action (`orchestrator/service.ts:798`), `role()`/`approval()` per turn | cache the parsed `Data` behind the file stamp used by `Secrets` (re-read only when mtime or size changes); writes update the cache |
| F3 | src/core/secrets_migration.ts:78,361 | clean code / security | H | the old config files are rewritten with a bare `writeFileSync` (not atomic); `routines.json` is also written without mode 0600 and without a final newline. Breaks standards §4 (`writeJson`) | use `writeJson(file, obj, { mode: 0o600 })`; drop `INDENT` (indent is cosmetic, and the backup is in `pre-secrets/`) |
| F4 | src/std/compat.ts:1-357 | architecture / naming | H | one module, five jobs (errors, Python formats, dates, files/PATH, chat text); its name says where the code came from, not what it holds; 30+ importers | split into `std/errors.ts` (`ValueError`, `OSError`, `errorText`, `isOSError`), `std/files.ts` (`readJson`, `writeJson`, `readText`, `isFile`, `isDir`, `which`, `resolveReal`, `relativeTo`, `comparePaths`, `sha256Hex`), `std/dates.ts`, `std/text.ts` (`splitLines`, `pieces`, `decimals`, `byCodePoint`); remove the `py*` helpers (F18–F23) |
| F5 | src/core/uilog.ts:206-249 | performance | H | `chats()` reads and JSON-parses every lobby row of the project on each `GET /api/chats` (`ui/routes/chat.ts:244`); `LIKE '%:%'` cannot use the index | keep a `chats(id, title, updated, cost_usd)` table updated inside `append` (one UPSERT); `chats()` becomes one indexed SELECT |
| F6 | src/core/domain.ts:259-374 | OOP/SOLID (ISP) / naming | H | `BrainRequest`: 30 snake_case fields; nine are callbacks and five are honoured only by Claude's engine (`claude_code`, `fork`, `cache_ttl`, `can_use_tool`, `mcp`); every provider and every caller sees all of them | camelCase fields; group them as `limits {maxCalls, maxBudgetUsd}`, `hooks {steers, onDelivered, onControl, beforeWrite, beforeStop, canUseTool, web, watchShell}`, `access {readRoot, trusted, sandbox, mcp, approval}` |
| F7 | src/core/flow.ts:149-175 | architecture / duplication | H | token prefixes live in `flow.ts` (a module about checks.toml), apart from `redact.ts` `CREDENTIALS` (155) and the prefix checks in `secrets.ts` (64, 87, 131, 207) | move `TOKEN_PREFIXES` and `redactTokens` into `std/redact.ts` (layer 1); `secrets.ts` checks use `TOKEN_PREFIXES.anthropic[0]`; `CREDENTIALS` is built from the same table where shapes agree |
| F8 | src/core/wire.ts:54 | types / duplication | M | `Approval` is declared in `wire.ts` and again in `domain.ts:192-193`; nothing ties the two together | `domain.ts`: `import type { Approval } from "./wire.ts"; export const APPROVALS = ["yolo","exec","always-ask"] as const satisfies readonly Approval[]` |
| F9 | src/core/secrets.ts:234-244 | types / duplication | M | `SecretInfo` repeats `wire.ts:195` `SecretRow` field for field | delete `SecretInfo`; `list(): SecretRow[]` (secrets.ts, layer 2, may import a type from wire, layer 1) |
| F10 | src/core/domain.ts:557-565 | types / duplication | M | `TraceKind` repeats the trace kinds in `wire.ts:647,665` | `type TraceKind = Extract<ChannelMsg, { type: "trace" }>["kind"]` |
| F11 | src/core/notes_journal.ts:184-189 | performance | M | once a note has 50 versions, every new version rewrites the whole journal (every note's full before/after text) synchronously; `log.filter` scans the whole log on each record | keep `Map<name, Entry[]>`; append always; compact the file only when it holds more than 2×`KEEP` entries for one note |
| F12 | src/core/users.ts:30-31,59-67 | performance / clean code | M | `who` (every company-server request, `ui/http.ts:106`) reads and parses `users.json` synchronously and scans every user; bare `JSON.parse` gives no file name in its error | stamp-cached `Map<hash, User>`; `readJson(this.path, {})` |
| F13 | src/std/processes.ts:141 | performance | M | `under.set(p.parent, [...(under.get(p.parent) ?? []), p])` copies the child array for every child: quadratic per parent, run on every `/api/usage` poll over all machine processes | `const list = under.get(p.parent); if (list) list.push(p); else under.set(p.parent, [p]);` |
| F14 | src/core/uilog.ts:143-146,162-165 | performance | M | `said`/`recent` load the whole channel with `.all()`, then stop after `limit` rows | `.iterate(channel)`, as `lastSlip` (126) already does |
| F15 | src/core/uilog.ts:189-196 | performance | M | `fork` inserts the copied rows one by one in autocommit: one SQLite commit per line | wrap the loop in `this.db.exec("BEGIN")` … `COMMIT` (ROLLBACK on throw) |
| F16 | src/std/compat.ts:84-87 | clean code | M | `pyStr(undefined/null)` returns "None"; it reaches people and logs: `brains/claude_trace.ts:417` shows `None: …`, `brains/claude_hooks.ts:94` records a subagent called "None" | replace with `textOf(value): string` (string as is, null/undefined → "", else `JSON.stringify`); migrate its 8 importers |
| F17 | src/std/compat.ts:170-188 | performance / clean code | M | `pyDumps` re-implements `JSON.stringify` with Python's separators for every UI-log row (`uilog.ts:106`) and event payload (`orchestrator/store.ts:100`); the readers are `JSON.parse`, so the format is not needed | `JSON.stringify`; the one Map caller (`orchestrator/store.ts:78`) passes `Object.fromEntries(this.of)`; `slips.ts:14` `dump` = `JSON.stringify(x, null, 2)` |
| F18 | src/std/compat.ts:155-167 | clean code | M | `pyG` (Python `%g`) has 2 callers that format durations (`agents/agents.ts:126`, `orchestrator/runner.ts:406`) | `String(Number(x.toPrecision(6)))`; delete `pyG` |
| F19 | src/std/compat.ts:99-113 | naming | M | `pyInt` checks integers from agent output and memory tools; its errors (`int() argument must be a string, a real number…`) reach the model | rename to `toInteger(value: unknown): number`; errors `not an integer: "x"` |
| F20 | src/std/compat.ts:59-97 | clean code | M | `pyRepr`, `pyReprJson`, `pyType` exist only to word error messages the Python way (5, 1 and 1 callers) | `JSON.stringify(value)` for quoting; delete all three; `memory/tools.ts:16` words its own type error |
| F21 | src/std/compat.ts:116-149 | naming | M | `fixed(x, n)` (43 call sites, money and percent) says nothing about half-even rounding; `pyRound` and `ndigits` are Python names | rename to `decimals(value, digits)`, `pyRound` → `roundHalfEvenTo`; keep the logic (the `Intl.NumberFormat` `roundingMode: "halfEven"` option rounds the shortest decimal form, not the binary value, so ties like 2.675 differ) |
| F22 | src/std/compat.ts:23-26 | clean code | L | `KeyError` is thrown in 3 places and never caught by type | throw `ValueError` (or a plain `Error`); delete the class |
| F23 | src/std/compat.ts:48-56 | clean code | M | the regex is lint-clean only because of a `biome-ignore` comment, which the comment strip will remove; it also copies Python `splitlines` breaks (`\v \f \x1c-\x1e \x85`) that no caller needs | `const LINE_END = /\r\n\|[\n\r\u2028\u2029]/` (no control characters, no directive) |
| F24 | src/core/domain.ts:905-909 | clean code | M | `describe` writes `True`/`False` into plan and spec text for humans | `x === true ? "yes" : x === false ? "no" : String(x)`; rename `describeForHumans` |
| F25 | src/core/domain.ts:14-18 | naming | M | `member` words its error as Python does (`'x' is not a valid Role`) and needs `pyReprJson` for it | `enumMember(kind, values, x)` with `` `${JSON.stringify(x)} is not a ${kind}` `` |
| F26 | src/core/domain.ts:508-511 | architecture | M | `fenced` takes randomness from `node:crypto` in the module that is meant to hold data only | move `fenced` to `agents/agents.ts` (its users fence untrusted text there) or take `mark` as a parameter |
| F27 | src/std/web_call.ts:49 | types | M | `json = JSON.parse(text)` is typed `Json` without a check; an array or number body passes as an object | `const parsed: unknown = JSON.parse(text); json = isObject(parsed) ? parsed : {}` |
| F28 | src/std/aio.ts:204 | naming | M | the exported class `Event` shadows Node's global `Event` in its importers (`brains/claude_prompt.ts:5`, `orchestrator/conductor.ts:19`) | rename to `Latch` (set once, stays set) |
| F29 | src/std/aio.ts:229 | naming | M | `spawn` has the name of `child_process.spawn`, which `std/proc.ts` imports; `Handle` says nothing about what it handles | `startTask`, `TaskHandle` |
| F30 | src/std/aio.ts:45-54 | clean code | L | `timeout` builds its error by `Object.assign(new Error, { name })`; standards §3 wants an error class | `export class TimeoutError extends Error { override name = "TimeoutError" }`; rename `timeout` → `withTimeout` |
| F31 | src/std/proc.ts:68 | performance | L | `fresh()` allocates a new 64 KiB buffer on every poll (every 500 ms for each running command) | allocate the buffer once per `sink` |
| F32 | src/core/secrets_migration.ts:32,61-71,340-347 | duplication | M | a local `type Json` copies `std/compat` `Json`; `readObject` and the parse in `routines` repeat `readJson` | import `Json`; `readObject` = `readJson` plus the object guard |
| F33 | src/core/secrets_migration.ts:249-261 | clean code | L | `chatToken` calls `words.find` twice per prefix, with casts | `const appToken = words.find(…); const botToken = words.find(…);` then spread the ones that exist |
| F34 | src/core/notes_journal.ts:62,120,140,151 | duplication | M | `(e as NodeJS.ErrnoException).code === "ENOENT"` four times here and once in `compat.ts:293` | `isMissingFile(error: unknown): boolean` in `std` |
| F35 | src/core/notes_journal.ts:196-202 | duplication | M | a second atomic writer (temp file, then rename) beside `writeJson` | `writeTextAtomic(file, text, { mode })` in `std`; `writeJson` calls it |
| F36 | src/core/flow.ts:28-41 | types | M | `Flow.steps`/`gates` are `readonly string[]`, so a typo in a step compiles | `export type Step = (typeof STEPS)[number]; type Gate = …`; `readonly steps: readonly Step[]` |
| F37 | src/core/flow.ts:134 | naming | M | every importer renames the export `text` to `checksText` (6 files); `FILE` (10) names nothing | rename at the source: `checksText`, `CHECKS_FILE` |
| F38 | src/core/flow.ts:49 | function shape | L | `fnmatch(name, pattern, ignoreCase: boolean)`: a bare boolean at every call | `fnmatch(name, pattern, { ignoreCase })` |
| F39 | src/core/git_config.ts:257 | function shape | L | `status(remoteUrl?, bot = false)`: a bare boolean | `status({ remoteUrl, botOn })` |
| F40 | src/core/users.ts:42 | function shape | L | `add(name, admin = false)`: a flag argument | `add(name, { admin })` |
| F41 | src/core/domain.ts:349,403-404 | function shape | M | the callbacks take bare booleans: `before_stop(wroteFile, said?)`, `ShellWatch.before(id, background)`, `after(id, over?)` | one object each: `beforeStop({ wroteFile, lastWords })`, `before({ id, background })`, `after({ id, finished })` |
| F42 | src/core/settings.ts:114 | function shape | L | `set(name, model, effort = null)`: positional nullable values, and `set` does not say what it sets | `setRoleModel(name, { model, effort })` |
| F43 | src/core/settings.ts:214-243 | performance / clean code | L | `describe` reads the file three times (`load`, `approval()`, `flowsOn()`) | derive the approval and flows lines from the one `data` |
| F44 | src/core/domain.ts:524-527 | naming | M | `Toolkit` has a field called `readonly`, declared `readonly readonly: boolean`; `swap` and `lend` are vague | `lendsNoWriters`, `replacements`, `lentNames(tools)` |
| F45 | src/core/domain.ts:93 | naming | M | the type `Image` also holds a PDF (`media_type: … \| typeof PDF`) | `Attachment` (20 files) |
| F46 | src/core/uilog.ts:38-51 | performance / clean code | M | every read of every row runs the migration of two old log shapes (`feature_id`, untyped `ask`) again | migrate once in the constructor (`UPDATE log SET msg = json_set(…)` guarded by `user_version`); `row` becomes `JSON.parse` |
| F47 | src/core/uilog.ts:237 | clean code | L | the literal `"router"`, though `Role` is imported (line 7) | `Role.ROUTER` |
| F48 | src/core/uilog.ts:91 | OOP/SOLID (S) | M | `UiLog` stores rows, searches them (`search`, `find`), builds the chat list (`chats`, `title`) and migrates old shapes | keep storage in `UiLog`; move `chats`/`title`/`find`/`search` into a `ChatIndex` over the same database |
| F49 | src/core/home.ts:61-62 | clean code | L | `*S-1-5-18` and `*S-1-5-32-544` are unexplained without the comment | `const SYSTEM_SID = "*S-1-5-18"`, `const ADMINISTRATORS_SID = "*S-1-5-32-544"` |
| F50 | src/std/xlsx.ts:134-165 | clean code | M | zip offsets are bare numbers (`22`, `46`, `28`, `30`, `42`, `65_557`); the OLE signature is a hex string | `END_RECORD_SIZE = 22`, `CENTRAL_ENTRY_SIZE = 46`, `LOCAL_HEADER_SIZE = 30`, `END_RECORD_SEARCH = 22 + 0xffff`, `OLE_SIGNATURE` |
| F51 | src/std/xlsx.ts:101-113,118-131 | patterns / clean code | M | built-in format ids are id ranges inside `if`s; the date math has `25_569`, `1462` and `60` | `const BUILTIN_FORMATS: Record<number, Kind>`; `EXCEL_UNIX_EPOCH_SERIAL = 25_569`, `MAC_1904_OFFSET_DAYS = 1462`, `FAKE_LEAP_DAY_SERIAL = 60` |
| F52 | src/std/redact.ts:251-256 | clean code | L | `pairs` drives module-level global regexes through `lastIndex`: temporal coupling between `KEY` and `VALUE` | make both regexes local to `pairs` (or copy them with `new RegExp(KEY)`) |
| F53 | src/core/secrets.ts:303,359 | duplication | L | `(e as Error).message` while `errorText` exists | `errorText(e)` |
| F54 | src/std/web_call.ts:14 | naming | L | the parameter `base_ms` is snake_case | `baseMs` |
| F55 | src/core/git_config.ts:1-22 | architecture | L | `GitConfig` makes network calls through `Hosts` and depends on `integrations/git_host.ts`, yet sits in `core/` | move it to `integrations/git_config.ts` (still layer 4) |
| F56 | src/std/processes.ts:1 | architecture (docs) | L | `std/processes.ts` is in `LAYERS` but missing from the map and layer list of `CLAUDE.md`; `CLAUDE.md` lists `modelOf` in `domain.ts`, which has none | add `processes.ts` to the map and layer 3; drop `modelOf` from the `domain.ts` line |
| F57 | src/std/compat.ts:190-192 | performance | L | `byCodePoint` allocates two Buffers per comparison inside `sort` | compare with a `codePointAt` loop (or plain `<` when neither string has a surrogate) |
| F58 | src/core/domain.ts:828 | performance | L | `ids.includes(d)` inside a loop over tasks | `const idSet = new Set(ids)` |
| F59 | src/core/domain.ts:851-889 | naming | M | `planFromDict(d)` with helpers over `o`, `k`, `v`, `t`; "dict" is a Python word | `parsePlan(json)`, `planToJson(plan)`; `record`, `key`, `value`, `task` |
| F60 | src/core/release.ts:26-30 | naming | L | `older(a, b)`: which one is older? | `isOlderVersion(version, than)` |

## Renames
| old | new | kind | where | why |
|---|---|---|---|---|
| `compat.ts` | split: `errors.ts`, `files.ts`, `dates.ts`, `text.ts` | file | src/std | names its contents, not the Python port it came from (exported, 30+ importers) |
| `pyStr` | `textOf` | function | std/compat.ts:84 | exported (8 files); says what it gives |
| `pyInt` | `toInteger` | function | std/compat.ts:99 | exported (3 files) |
| `pyG` | delete (`String(Number(x.toPrecision(6)))`) | function | std/compat.ts:155 | exported (2 files) |
| `pyRepr`, `pyReprJson`, `pyType` | delete (`JSON.stringify`, `typeof`) | function | std/compat.ts:59,70,89 | exported; error wording only |
| `pyDumps` | delete (`JSON.stringify`) | function | std/compat.ts:170 | exported (4 files) |
| `fixed` | `decimals` | function | std/compat.ts:145 | exported (43 sites); `fixed` reads like an adjective |
| `pyRound` / `ndigits` | `roundHalfEvenTo` / `digits` | function / parameter | std/compat.ts:124 | says the rounding rule |
| `two` | `twoDigits` | function | std/compat.ts:194, std/xlsx.ts:115 | duplicate helper too: keep one in `dates.ts` |
| `reason` | `networkFailureText` | function | std/compat.ts:337 | exported (5 files); "reason" of what? |
| `pieces` | `splitForMessages` | function | std/compat.ts:346 | exported |
| `KeyError` | delete | class | std/compat.ts:23 | exported; never caught by type |
| `ValueError` | `InvalidValue` | class | std/compat.ts:19 | exported (24 files, 21 `instanceof`); a Python name |
| `OSError` | `SystemFailure` | class | std/compat.ts:28 | exported (12 files); a Python name |
| `byCodePoint` | `compareCodePoints` | function | std/compat.ts:190 | exported; a comparator is named as one |
| `Event` | `Latch` | class | std/aio.ts:204 | exported; shadows the global `Event` |
| `spawn` / `Handle` | `startTask` / `TaskHandle` | function / type | std/aio.ts:229,221 | exported; clashes with `child_process.spawn` |
| `timeout` | `withTimeout` | function | std/aio.ts:45 | exported (31 files); a noun for an action |
| `abortable` | `untilAborted` | function | std/aio.ts:34 | exported |
| `park` / `Waiter` | `waitInLine` / `LineWaiter` | function / type | std/aio.ts:60,57 | says what happens |
| `Slots.away` | `lendPlaceWhile` | method | std/aio.ts:147 | exported use (ui/project.ts:760) |
| `p` (aio), `x` | `promise`, `value` | parameter | std/aio.ts:34,45,173 | terse |
| `sink` | `outputFile` | function | std/proc.ts:50 | exported (3 files) |
| `fresh` / `read` | `readNew` / `readAll` | field | std/proc.ts:52-53 | says what each returns |
| `hand` | `handOverOutput` | variable | std/proc.ts:216 | verb with an object |
| `exec` | `runToEnd` | function | std/proc.ts:204 | exported; `exec` suggests a shell |
| `ms` (exec opts) | `timeoutMs` | field | std/proc.ts:210 | unit and meaning |
| `stop` | `stopProcessTree` | function | std/proc.ts:168 | exported |
| `exited` | `whenExited` | function | std/proc.ts:151 | exported; reads as a boolean |
| `Proc` | `ProcessInfo` | type | std/processes.ts:11 | exported |
| `Proc.ms` / `ram` / `line` / `parent` | `cpuMs` / `ramBytes` / `commandLine` / `parentPid` | field | std/processes.ts:12-17 | units and meaning |
| `psTime` | `psTimeToMs` | function | std/processes.ts:40 | exported |
| `nameOf` | `displayNameOf` | function | std/processes.ts:114 | exported |
| `BIG` / `BUSY` / `ROWS` / `END` / `LISTER` | `BIG_RAM_BYTES` / `BUSY_CPU_PERCENT` / `MAX_ROWS` / `ANSWER_END` / `PROCESS_LIST_SCRIPT` | constant | std/processes.ts:126-128,23,25 | unit and meaning |
| `Usage` | `MachineUsage` | class | std/processes.ts:177 | exported; collides in meaning with `domain.Usage` (tokens) |
| `Kind` / `Counts` | `RedactionKind` / `RedactionCounts` | type | std/redact.ts:14,40 | exported; generic |
| `PRIO` / `prio` | `OVERLAP_PRIORITY` / `priority` | constant / field | std/redact.ts:55,48 | abbreviation |
| `made` / `seen` / `numbers` / `named` / `known` | `replacementCounts` / `lastNumberByKind` / `numberByValue` / `secretNameByForm` / `knownSecretsPattern` | field | std/redact.ts:361-367 | say what they map |
| `each` / `keep` / `forms` / `mail` / `pairs` / `secretKey` | `eachAccepted` / `nonOverlapping` / `encodingsOf` / `isPersonalEmail` / `findSecretAssignments` / `secretKeyStrength` | function | std/redact.ts | say what they do |
| `ctx` | `context` | parameter | std/redact.ts:368,517 | abbreviation |
| `closed` / `end` / `line` | `fieldWasQuoted` / `endField` / `endRow` | field / method | std/csv.ts:28,67,73 | meaning |
| `b2j`, `alo/ahi/blo/bhi`, `besti/bestj/bestsize`, `j2len`, `ntest`, `elt`, `idxs` | `positionsInB`, `aStart/aEnd/bStart/bEnd`, `bestA/bestB/bestSize`, `runLengthByB`, `popularThreshold`, `line`, `positions` | variable / field | std/difflib.ts | Python's names, abbreviations |
| `getOpcodes` / `Opcode` | `edits` / `Edit` | method / type | std/difflib.ts:98,6 | domain words |
| `s` / `i` / `t` / `q` / `p` | `source` / `cursor` / `table` / `quote` / `part` | field / variable | std/toml.ts:46-47,117,213 | single letters |
| `blank` / `space` | `skipBlanks` / `skipSpaceAndComments` | method | std/toml.ts:63,71 | verbs |
| `Rows` | `RowSink` | type | std/xlsx.ts:21 | exported; it takes rows |
| `Kind` / `kinds` | `NumberFormatKind` / `formatKindByStyle` | type / field | std/xlsx.ts:28,175 | generic |
| `read` / `inner` / `plain` | `attrValue` / `elementContent` / `xmlText` | function | std/xlsx.ts:62-72 | `read` says nothing |
| `NOT_ONE` | `NOT_A_WORKBOOK` | constant | std/xlsx.ts:30 | meaning |
| `END` / `ITEM` | `END_RECORD_SIGNATURE` / `CENTRAL_ENTRY_SIGNATURE` | constant | std/xlsx.ts:31-32 | the comment is the name |
| `pause` | `sleepQuietly` | function | std/web_call.ts:11 | exported; says it never throws |
| `res` (jsonCall result) | `response` | field | std/web_call.ts:39 | exported shape |
| `DPAPI` / `dpapi` | `DPAPI_UNPROTECT_SCRIPT` / `unprotectWithDpapi` | constant / function | std/seal.ts:9,20 | what it does |
| `member` | `enumMember` | function | core/domain.ts:14 | exported (many files) |
| `Image` | `Attachment` | type | core/domain.ts:93 | exported (20 files); holds PDFs |
| `TTLS` / `Ttl` | `CACHE_TTLS` / `CacheTtl` | constant / type | core/domain.ts:72-73 | exported; TTL of what |
| `Copy` | `SessionCopy` | type | core/domain.ts:249 | exported; "copy" is also the git worktree (`Copies`) |
| `INSTRUCTION` | `INSTRUCTION_READ` | constant | core/domain.ts:110 | exported; it marks a delivery |
| `BrainRequest.*` snake_case | camelCase (`systemPrompt`, `beforeStop`, `canUseTool`, `readRoot`, …) | field | core/domain.ts:259-374 | exported; in memory only (standards §5) |
| `HarnessTool.read_only`, `Subagent`, `McpAccess.read_only` | `readOnly` … | field | core/domain.ts:376,487 | exported; in memory only |
| `fenced` | `fenceUntrusted` | function | core/domain.ts:508 | exported (10 files) |
| `Toolkit.readonly` / `swap` / `lend` | `lendsNoWriters` / `replacements` / `lentNames` | field / method | core/domain.ts:524-553 | exported |
| `Trace` | `TraceSink` | type | core/domain.ts:599 | exported (28 files); a callback, not a trace |
| `Verify` | `Verifier` | const / type | core/domain.ts:662 | exported; a noun for who verifies |
| `Report` | `ReviewReport` | type | core/domain.ts:745 | exported |
| `Verified.shot` | `screenshot` | field | core/domain.ts:737 | abbreviation (wire/disk: check the QA output schema) |
| `norm` | `normalizedPath` | function | core/domain.ts:758 | abbreviation |
| `disjoint` | `filesDisjoint` | function | core/domain.ts:798 | exported; says of what |
| `planFromDict` / `planToDict` | `parsePlan` / `planToJson` | function | core/domain.ts:851,891 | exported; Python word |
| `describe` / `scalarStr` | `describeForHumans` / `scalarText` | function | core/domain.ts:918,905 | exported |
| `mayWrite` | `canWriteOrRun` | function | core/domain.ts:387 | exported; matches `writesOrRuns` |
| `FILE` | `CHECKS_FILE` | constant | core/flow.ts:10 | exported (10 files) |
| `text` | `checksText` | function | core/flow.ts:134 | exported; every importer aliases it already |
| `verdict` | `checkVerdict` | function | core/flow.ts:130 | exported |
| `Flow.about` | `description` | field | core/flow.ts:31 | meaning |
| `HoldRules.held` / `max_files` | `reasonsToHold` / `maxFiles` | method / field | core/flow.ts:100,108 | exported |
| `matches` | `matchesPattern` | function | core/flow.ts:83 | says against what |
| `SHOWN` | `MAX_SILENCED_SHOWN` | constant | core/flow.ts:191 | meaning |
| `selfPass(j)` / `Judged.auto` | `selfPass(judged)` / `autoApprove` | parameter / field | core/flow.ts:262,250 | terse |
| `home` | `homeDir` | function | core/home.ts:45 | exported; a noun for a path |
| `own` | `unclaimedDirFor` | function | core/home.ts:98 | says what it returns |
| `slug` | `slugOf` | function | core/home.ts:89 | exported |
| `ws` | `workspace` | parameter | core/home.ts:137 | abbreviation |
| `who` | `userOfKey` | method | core/users.ts:59 | exported |
| `LOCAL` / `NAME` / `Data` | `LOCAL_USER` / `USER_NAME_PATTERN` / `UsersFile` | constant / type | core/users.ts:9,16,18 | exported (`LOCAL`) |
| `call` | `probeKey` | function | core/secrets.ts:42 | says what it does |
| `oneLine` / `plain` | `requireOneWord` / `oneWord` | function | core/secrets.ts:57,138 | it refuses whitespace, not line breaks |
| `stamp` / `seen` / `told` | `fileStamp` / `readStamp` / `announcedValues` | function / field | core/secrets.ts:261,273,275 | meaning |
| `Secrets.in` / `on` / `known` | `inHome` / `onChange` / `knownOrThrow` | method | core/secrets.ts | exported |
| `SecretInfo` | delete (use wire `SecretRow`) | type | core/secrets.ts:234 | duplicate |
| `cb` | `listener` | parameter | core/secrets.ts:356,529 | abbreviation |
| `Found` / `open` / `at` / `keep` / `stale` / `text` | `OldSecretSource` / `unsealBlob` / `inHome` / `backUp` / `renamedNames` / `trimmedText` | type / variable / function | core/secrets_migration.ts | meaning |
| `PARALLEL` | `DEFAULT_PARALLEL` | constant | core/settings.ts:28 | exported |
| `read` / `held` / `under` | `parseSettings` / `fileContents` / `rolesEntry` | function / variable | core/settings.ts:56 | meaning |
| `role` / `set` / `watchdog` / `describe` / `unpicked` | `roleModel` / `setRoleModel` / `watchdogModel` / `summary` / `defaultApproval` | method / field | core/settings.ts | exported |
| `Resolved` / `StoredFile` | `ResolvedRemote` / `GitConfigFile` | type | core/git_config.ts:43,37 | exported (`Resolved`) |
| `McpWhere` / `Server` / `reads` | `McpEndpoint` / `McpServer` / `readOnly` | type / field | core/mcp.ts:24,28,33 | exported (`McpWhere`); `reads` in `mcp.json` needs a read-time alias |
| `RESERVED` / `secretOf` / `mapOf` | `RESERVED_SERVER_NAME` / `secretNameOf` / `stringMapSecret` | constant / function | core/mcp.ts:18,51,233 | exported |
| `hash` / `KEEP` / `OUTSIDE` | `noteHash` / `VERSIONS_KEPT` / `CHANGED_OUTSIDE` | function / constant | core/notes_journal.ts:31,21,24 | exported |
| `look` / `put` / `holds` / `last` / `Seen` | `recordIfChanged` / `writeNote` / `isUnchangedSince` / `lastKnownText` / `FileStamp` | method / type | core/notes_journal.ts | meaning |
| `older` / `hourly` / `REPO` | `isOlderVersion` / `hourlyLookup` / `GITHUB_REPO` | function / constant | core/release.ts:26,37,14 | exported |
| `row` / `content` / `around` / `Stored` | `messageOfRow` / `searchableText` / `snippetAround` / `LoggedMessage` | function / type | core/uilog.ts:38,53,67,30 | meaning |
| `FORK` / `SEARCH` | `FORK_TITLE_PREFIX` / `SEARCH_NOTE_PREFIX` | constant | core/uilog.ts:24,27 | exported (`SEARCH`) |
| `said` / `recent` / `find` | `ownerWords` / `recentExchange` / `findInChats` | method | core/uilog.ts:143,162,290 | exported |
| `Hit` / `Chat` | `SearchHit` / `ChatRow` | type | core/wire.ts:149,132 | exported (wire, type only) |
| `FeaturePR` / `PRState` | `MergeRequest` / `MergeRequestState` | type | core/wire.ts:1082 | exported; the code base says "request to merge" |
| `TraceInput.add` / `del` | `lines_added` / `lines_removed` | field | core/wire.ts:515-516 | wire and log; old rows need a read-time alias in `row` |
| `FigureMark.c` / `k` / `t` / `p` / `x2`,`y2` | `color` / `shape` / `text` / `points` / `toX`,`toY` | field | core/wire.ts:1041-1045 | wire and `canvas.json`; migrate on read in `chat/canvas.ts` `marksIn` |
| `ColumnSummary.odd` / `low` / `high` / `top` | `unparsable` / `min` / `max` / `most_common` | field | core/wire.ts:280 | wire only |
| `UsageRow.ram` / `UsageBody.total`,`free` | `ram_bytes` / `total_bytes`,`free_bytes` | field | core/wire.ts:260,272 | units |

## Knowledge held by comments
| file:line | what the comment knows | how the code carries it instead |
|---|---|---|
| src/std/compat.ts:47-48 | the control characters are intended; the lint rule is waived | drop those characters (F23); no directive needed |
| src/core/flow.ts:190 | the `CONFIG` array is packed on purpose (`biome-ignore format`) | let Biome format it; the packing carries no meaning |
| src/std/aio.ts:125 | whoever wakes a parked `Slots` waiter has already counted its place | private method `handPlaceTo(waiter)` doing `taken += 1` and the wake together; test `test_a_woken_waiter_holds_its_slot` |
| src/std/aio.ts:233 | the `.then` marks the task's promise handled so an unawaited failure does not crash the process | name it: `markHandled(promise)` helper in aio |
| src/std/background.ts:11-12 | the task removes itself inside its body, because a settle callback runs a tick late and `waitIdle` would see a finished task | a test that `waitIdle` resolves in the same tick a task ends; a line in `core.md` |
| src/std/proc.ts:31,90 | cmd.exe re-reads `%`, `^`, `&`: quoting is incomplete | constant `CMD_UNSAFE = /[%^&]/` and a refusal (`OSError`) for such arguments, or a line in `docs/architecture/core.md` "Known ceilings" |
| src/std/proc.ts:59 | the reader needs its own handle, so the child's file position does not move | field name `privateReader` |
| src/std/proc.ts:165 | the group gets SIGKILL even if the leader ended in time | doc line in `harness-loop.md`; a test with a child that ignores SIGTERM |
| src/std/proc.ts:222 | a throw in `onOutput` is ignored on purpose | name the wrapper `callIgnoringListenerFailure` |
| src/std/processes.ts:23 | a tab cannot appear in a command line because the script replaces tabs: it ends an answer safely | `ANSWER_END` constant and a test of `asProc` on a line holding a tab |
| src/std/processes.ts:82 | `PSModulePath` is dropped so Windows PowerShell finds its own modules when started from pwsh 7 | `const WITHOUT_PWSH7_MODULES = …` helper name |
| src/std/processes.ts:194 | a share is valid only from a look within `IDLE_MS` | constant `MAX_SHARE_GAP_MS` (separate from `IDLE_MS`, which is the lister's lifetime) |
| src/std/redact.ts:7-10,89,222,328 | redaction ceilings: no country table for IBANs, 400-character quoted values, base64 only at a 3-byte boundary | "Known ceilings" section in `docs/architecture/core.md` ("Security and injection review"); `MAX_QUOTED_VALUE = 400` constant |
| src/std/redact.ts:44 | a lower priority wins an overlap | name `OVERLAP_PRIORITY` (lower wins) and the sort in `nonOverlapping`; the table test already asserts overlaps |
| src/std/toml.ts:8-9 | `10.0` reads as an integer | a test; a line in `harness-loop.md` (checks.toml) |
| src/std/toml.ts:44-47 | which tables may be extended (inline, header-declared, dotted, arrays of tables) | field names `neverExtended`, `declaredByHeader`, `madeByDottedKey`, `arraysOfTables` |
| src/std/xlsx.ts:31-34,123,147 | zip record ids, the 65,557-byte search window, Excel's fake 29 Feb 1900 | named constants (F50, F51) |
| src/std/xlsx.ts:20 | skipping a row with `pass` is ten times faster | method name `skip(widthInColumns)`; the speed note goes to `web-ui.md` (tables) |
| src/core/domain.ts:1-4 | `fenced` is the one impure call in domain | move `fenced` out (F26); the comment then has nothing to say |
| src/core/domain.ts:448 | a field passed as `undefined` keeps its default | helper `withoutUndefined(init)` and a test |
| src/core/domain.ts:213 | `SendMessage` resumes a subagent, so it executes | test `tierOf("SendMessage") === "exec"` |
| src/core/home.ts:7-31 | the whole layout of `<home>` | a "Home layout" section in `docs/architecture/core.md`; constants for each file name (`SECRETS_FILE` exists, add `SETTINGS_FILE`, `USERS_FILE`, …) |
| src/core/home.ts:60-62 | the SIDs mean SYSTEM and Administrators | `SYSTEM_SID`, `ADMINISTRATORS_SID` (F49) |
| src/core/users.ts:28 | users.json is read on every request so `user add` needs no restart | stamp cache (F12); the comment's reason disappears |
| src/core/secrets.ts:400 | two processes writing at once lose one write | "Known ceilings" line in `auth-and-settings.md` |
| src/core/secrets_migration.ts:195 | order matters: copies first, then the store, then strip | three named steps `backUpOldFiles`, `storeMissing`, `stripOldFiles` called in order from `migrateSecrets` |
| src/core/settings.ts:60-63 | three legacy formats still read (roles beside switches, `"true"`, `write` = `exec`) | `parseLegacySettings` as its own function; a table test with one row per legacy shape |
| src/core/notes_journal.ts:154 | an edit keeping mtime and size is missed | "Known ceilings" line in `docs/architecture/core.md` |
| src/core/uilog.ts:88-89 | the column is still `feature_id` for older builds | constant `CHANNEL_COLUMN = "feature_id"` used in every SQL string |
| src/core/uilog.ts:186,204,252,287 | scan ceilings and the cost a fork inherits | fix F5; the rest goes to the "Known ceilings" lines in `web-ui.md` |
| src/core/flow.ts:24-25 | `STEPS` is in run order; `GATES` are where a human signs | types `Step`, `Gate` (F36); the order is the tuple's |
| src/core/flow.ts:180-181 | the source of the silenced-check heuristic | a line in `harness-loop.md` |

## Performance candidates
| file:line | why hot | what is wasted | change | expected gain | risk |
|---|---|---|---|---|---|
| src/core/uilog.ts:103-106 | every logged trace line of every running turn | SQL compiled per insert; recursive JS serialiser | prepared INSERT in a field; `JSON.stringify` | several times faster per line [INFERENCE]; less GC during turns | none (readers use `JSON.parse`) |
| src/core/settings.ts:245 | `flowsOn()` per orchestrator action, `approval()`/`role()` per turn and per `/api/status` | sync `readFileSync` and parse per getter | stamp-cached `Data` | no disk read on the hot path; only a `stat` | a write by another process must change mtime or size (it does: `writeJson` renames) |
| src/core/users.ts:59 | every authenticated request on a company server | sync read, parse, linear scan | stamp-cached `Map<hash, User>` | O(1) lookup, no parse | same as above |
| src/core/uilog.ts:206 | `GET /api/chats` after stream events | full scan and parse of all lobby rows | summary table updated on append | O(chats) instead of O(rows) | a migration that fills the table once from the log |
| src/core/uilog.ts:143,162 | `said` per web-call check and PDF question; `recent` per `/btw` | whole channel materialised | `.iterate()` | memory and time bounded by `limit` | none |
| src/core/uilog.ts:38 | every row read (load, search, find, chats) | legacy migration logic per row | one-time UPDATE at open | less work per row | the migration must be idempotent (guard on `PRAGMA user_version`) |
| src/core/uilog.ts:189 | each fork of a long chat | one commit per copied row | one transaction | one fsync instead of N | none |
| src/core/notes_journal.ts:184 | every memory-note write by an agent or a human once a note has 50 versions | whole journal rewritten; full-log `filter` per record | per-name index; compact past 2×KEEP | append-only on the common path | the file grows up to 2× before compaction |
| src/std/processes.ts:141 | every `/api/usage` poll, over all machine processes | quadratic array copies | push into the existing array | linear | none |
| src/std/proc.ts:68 | every 500 ms per running command with `onOutput` | new 64 KiB buffer per poll | one buffer per sink | less GC | none |
| src/std/compat.ts:190 | comparators in sorts (`users.all`, `memoryFiles`, `comparePaths`) | two Buffer allocations per comparison | code-point loop | no allocation | must keep UTF-8 order (code-point order is the same) |
| src/core/settings.ts:214 | `/settings` | three file reads | one read | small | none |

## Keep
- `Secrets`: values only through `get`, never in another field; stamp-based hot reload; listener isolation; `KNOWN` as the one table of names, labels and checks.
- `writeJson`: atomic temp-then-rename with an optional mode. Make it the only writer (F3, F35).
- `std/aio.ts` `Slots`: a priority queue whose limit can change at run time, plus `hold`/`away`; `isAbort`/`abortError` as the one abort vocabulary.
- `std/proc.ts`: output gathered in a file so a grandchild holding a pipe cannot hang `exec`, and process-tree stop with a grace period.
- `std/redact.ts`: one numbering across an export, overlap resolution by priority table, linear-time scans, plus the honest `ponytail:` ceilings (move them to docs).
- `std/xlsx.ts` and `std/csv.ts`: streaming, so a large file is never held whole.
- `std/toml.ts`: `__proto__`-safe `put` via `defineProperty`, and errors that give line and column.
- `core/notes_journal.ts`: optimistic write keyed by content hash (`base`), so a stale editor tab cannot overwrite.
- `core/secrets_migration.ts`: backup, then store, then strip (expand/contract), and idempotence.
- `core/flow.ts` `selfPass`, `signals`, `gateKey`/`gateOfKey`: pure and table-tested; one key format for every slip.
- `core/domain.ts`: `Role`/`Verify`/`BugKind` as const objects with same-named types, `Plan` validating on construction, and `planFromDict`, which treats human-edited JSON as untrusted.
- `core/wire.ts`: types only, shared by server and page through `import type`.
