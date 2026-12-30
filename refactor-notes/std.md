# Slice std

## Done
Every file: full names, declared types, no comment, functions within the lint limits.
- `aio.ts`: `TimeoutError` class (F30), `Waiter` with named `isUrgent`, `Slots.release`/`handPlaceTo`.
- `background.ts`: one private `settle` for `waitIdle` and `stop`.
- `compat.ts`: `pyDumps` and `pyG` split into small functions; `textOf(null|undefined)` is `""` (F16); `splitLines` breaks only on CR/LF/U+2028/U+2029 (F23, lint directive gone); `compareCodePoints` allocates nothing (F57, performance candidate).
- `csv.ts`: the reader split into `consume`/`openQuote`/`closeQuote`.
- `difflib.ts`: named `Block`/`Ranges` instead of tuples inside; the public `Opcode` tuple is kept.
- `proc.ts`: shared `whenSpawned`; POSIX and Windows tree kill apart; one 64 KiB read buffer per output file (F31, performance candidate).
- `processes.ts`: `ProcessInfo` fields carry units; child map built by push (F13, performance candidate); `MAX_SHARE_GAP_MS` apart from `LISTER_IDLE_MS`.
- `redact.ts`: the finders are one table of `Rule`s run by one `collectSpans`.
- `seal.ts`: names and types only.
- `toml.ts`: parser methods split; fields say which tables may not be extended.
- `web_call.ts`: a JSON body that is not an object or array reads as `{}` (F27; arrays stay, Discord answers them); `baseMs` (F54).
- `xlsx.ts`: named zip and date constants (F50), built-in format table (F51), `entriesOf`/`rows`/`eachElement` split.
- Tests: names, types, no comments. `compat.test.ts` expectations changed for F16 and F23 only.

## For the architecture docs
- `std/aio.ts`: whoever wakes a waiter of `Slots` has already counted its place. A task started by `spawn` has its promise marked handled, so a failure nobody awaits does not crash the process.
- `std/background.ts`: a task removes itself inside its own body, because a settle callback runs a tick late and `waitIdle` would still see it.
- `std/proc.ts`: output goes to a file, not a pipe, because a pipe a grandchild keeps open never ends; the reader has its own handle so the child's file position does not move. A `.cmd`/`.bat` runs through cmd.exe with doubled quotes; known ceiling: cmd.exe may still read `%` and `^` in arguments, and `openConsole` cannot start a path with `&` or `%`. On POSIX the process group gets SIGKILL after the grace even if its leader ended in time. A throw of an `onOutput` listener is ignored on purpose; `onOutput` is called every 500 ms, with `""` when nothing is new.
- `std/proc.ts` `recycle`: a drive with no Recycle Bin is refused because Windows would delete for good; ceiling: Windows only, and a file larger than the bin, or a bin switched off, is deleted for good.
- `std/processes.ts`: `PSModulePath` is dropped so Windows PowerShell finds its own modules when started from PowerShell 7. A tab ends one answer of the lister: the script replaces tabs in command lines. A CPU share is told only from a look within 20 s. Ceiling: a command that outlives the shell that started it hangs under no one and is not counted.
- `std/redact.ts` (security): it lowers the risk, no guarantee. Not found: a person's name the context does not hold, a postal address, free words, a secret neither known nor shaped like a credential, a value split over two strings or in an unlisted encoding. Base64 is matched only where the whole value starts on a 3-byte boundary. A quoted value is looked for up to 400 characters, to keep one pass linear. The IBAN check is mod 97 and a length of 15 to 34, not each country's length. A lower priority number wins an overlap. A cut private key runs to the end of the text.
- `std/seal.ts`: nothing seals any more; it stays only while `core/secrets_migration.ts` needs `unseal`.
- `std/toml.ts`: `10.0` reads as the integer 10. Date and time values are not read. A key named `__proto__` is data.
- `std/xlsx.ts`: a row a sink does not want is only counted, which is about ten times faster. Excel counts a 29 February 1900 that never was.
- `std/compat.ts`: `which` does not look in the current folder first on Windows, which may be an untrusted repo. `splitForMessages` cutting inside a code block shows its fences as text.

## Proposed for shared names
Split of `std/compat.ts` (F4), all layer 1:

| file | old | new | kind | why |
|---|---|---|---|---|
| std/compat.ts | `InvalidValueError`, `OperatingSystemError`, `isOSError`, `errorText`, `networkFailureText` | `std/errors.ts`: `InvalidValueError`, `SystemFailureError`, `isSystemFailure`, `errorText`, `networkFailureText` | move/rename | Python names |
| std/compat.ts | `MissingKeyError` | delete; throw `InvalidValueError` | class | never caught by type (F22) |
| std/compat.ts | `readJson`, `writeJson`, `readText`, `isFile`, `isDir`, `which`, `resolveReal`, `relativeTo`, `comparePaths`, `sha256Hex` | `std/files.ts`, same names | move | file and path helpers |
| std/compat.ts | `isoDate`, `isoSeconds`, `hourMinute`, `dayMonthTime`, `unixNow` | `std/dates.ts`, same names | move | dates |
| std/compat.ts | `splitLines`, `compareCodePoints`, `decimals`, `splitForMessages`, `textOf`, `toInteger`, `Json` | `std/text.ts`, same names (`Json` may go beside an `isJsonObject` guard) | move | text and values |
| std/compat.ts | `pyG` | delete; `String(Number(x.toPrecision(6)))` | function | Python helper (F18; agents, runner) |
| std/compat.ts | `pyDumps` | delete; `JSON.stringify` (`Object.fromEntries` for the Map in `orchestrator/store.ts`) | function | F17, speed per logged line; check no SQL `LIKE` or test depends on `", "`/`": "` |
| std/compat.ts | `pyRepr`, `pyReprJson`, `pyType` | delete; `JSON.stringify`, `typeof` | function | error wording only (F20); changes texts that tests pin |
| std/compat.ts | `toInteger` error texts | `not an integer: "x"` | wording | F19; `tests/memory_tools.test.ts` pins the Python wording |
| std/aio.ts | `Handle`, `spawn` | `TaskHandle`, `startTask` | type/function | clashes with `child_process.spawn` (F29) |
| std/aio.ts | `Slots.run(task, signal, beforeWait, isUrgent)` | `run(task, { signal, beforeWait, isUrgent })` | signature | positional optionals |
| std/aio.ts | `Slots.away` | `lendPlaceWhile` | method | says what it does |
| std/difflib.ts | `getOpcodes`, `Opcode` tuple, third constructor argument | `edits()` returning `{ tag, aStart, aEnd, bStart, bEnd }`, `{ isAutojunk }` | method/type | tuple result, bare boolean |
| std/proc.ts | `ms` (run options), `runToEnd` result `code` | `timeoutMs`, `exitCode` | field | units and meaning |
| std/proc.ts | `outputFile().fresh` / `read` | `readNew` / `readAll` | member | says what each returns |
| std/web_call.ts | `jsonCall` result `res` | `response` | field | abbreviation |
| std/web_call.ts | `sleepQuietly` home | with `backoff`, unchanged | - | - |
| std/redact.ts | `Counts`, `luhn`, `ibanValid` | `RedactionCounts`, `passesLuhn`, `isValidIban` | type/function | generic or noun names |
| std/xlsx.ts | `RowSink.pass(wide)`, `wants`, `Workbook.with` | `skip(width)`, `isWanted`, `Workbook.use` | member | says what each does |

## Needed elsewhere
| file | what | why |
|---|---|---|
| brains/claude_hooks.ts | the comment "a call without one is recorded as \"None\"" is now wrong: it records `""` | F16 |
| brains/claude_cli.ts, repo/worktree.ts | keep the path `which` found and re-check it with `isFile` | hot-paths item 4; the callers own the cache |
| core/notes_journal.ts, core/secrets_migration.ts | use `writeJson` and one `isMissingFile` / `writeTextAtomic` in `std/files.ts` once it exists | F34, F35, F3 |
| CLAUDE.md | add `std/processes.ts` to the map and layer 3 (F56) | map drift |

## New modules
None.

## Not done
- F4, F17, F18, F19, F20, F22, F28/F29 names, F38: they change exported names, signatures or texts other slices pin; proposed above.
- F25-F26, F32-F33, F36-F49, F53, F55, F58-F60 and F1-F3, F5-F15: files of other slices.
- F52: the shared `lastIndex` of `KEY`/`KEY_VALUE` stays inside one synchronous function; copying the regexes would allocate per text.
- hot-paths F27 (drop `CommandLine` from the process query): rows are grouped by command line, so it changes what Usage shows.
- `readJson<T>` still returns an unchecked parse (signature fenced; it is the boundary each caller would check at).
- No test for F27: `std/web_call.ts` has no test file in this slice.

## Checks
From the checkout root:
- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write <slice files>` then `npx biome lint <slice files>`: nothing.
- `node tests/support/standards.ts <slice files>`: `0 comments, 0 short names`.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts <each slice test>`: aio 5, compat 6, csv 2, difflib 1, proc 3, processes 3, redact 9, toml 3 passed, 0 failed.
- Tests of other slices that reach these modules (undo, undo_endings, tables, export, memory_tools, memory_cleanup, slack_bot, discord_chat, trace, trace_blocks, chat_search, home, secrets_migration, widgets: 66; autoresearch 4; checks_gates, browser_qa, steering, conductor, jobs: 14; shadow 6): all passed, none edited. `autoresearch` and `shadow` need more than 120 s on a loaded machine.
