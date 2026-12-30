# Codebase audit: standards and speed

(2026-12-30, on `main` at `443068f`, branch `refactor/standards-and-speed`.)

The whole system was read against the owner's rules: names that say what a thing is, functions whose inputs and outputs are plain, a declared type on every function and variable, clean code, clean architecture, the four principles of OOP, SOLID, patterns where they remove real complexity, no comment in any file, and a faster system that is never slower than before.

Fourteen readers each took one area and read every file of it. Their reports are in [`2026-12-30-audit/`](2026-12-30-audit/): findings with `file:line`, renames, the knowledge that comments hold today, and performance candidates. The numbers below were counted by tools (Biome with strict rules, a parser over every file) and timed by `tests/support/bench.ts`.

## 1. Where the code stands

The scores are against the new rules. They are lower than the audit of 2026-12-04 because that one judged the code by its own conventions, which allowed terse names and asked for JSDoc.

| Area | Naming | Function shape | Types | Clean code | Architecture | OOP, SOLID | Patterns | Speed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `src/std`, `src/core` | 2.0 | 3.0 | 3.0 | 3.0 | 3.5 | 3.5 | 3.5 | 3.0 |
| `src/repo`, `src/integrations` | 2.0 | 3.0 | 3.0 | 2.8 | 3.5 | 3.0 | 3.5 | 2.3 |
| `src/brains`, `src/agents`, `src/reports` | 2.0 | 2.5 | 3.0 | 2.8 | 3.8 | 3.0 | 3.8 | 2.8 |
| `src/memory`, `src/mail` | 2.4 | 3.0 | 3.0 | 3.4 | 3.5 | 3.0 | 3.6 | 2.3 |
| `src/orchestrator`, `src/cli.ts` | 2.0 | 2.8 | 3.2 | 3.0 | 3.6 | 2.9 | 3.8 | 3.2 |
| `src/chat` | 2.0 | 2.6 | 3.4 | 2.8 | 3.4 | 2.8 | 3.4 | 2.4 |
| `src/ui` (server, routes, commands) | 2.0 | 2.8 | 3.2 | 2.8 | 3.3 | 3.0 | 3.6 | 2.4 |
| `src/ui` (chat apps, terminal, editor) | 2.2 | 3.0 | 3.2 | 2.6 | 4.0 | 2.9 | 3.4 | 2.7 |
| `ui/src` (modules and hooks) | 1.5 | 2.5 | 2.5 | 2.5 | 3.5 | 3.0 | 3.5 | 2.0 |
| `ui/src/components` A to F, `blocks` | 1.8 | 2.4 | 3.0 | 2.6 | 3.3 | 2.9 | 3.4 | 2.7 |
| `ui/src/components` G to Z, `office`, CSS | 1.5 | 2.0 | 2.5 | 2.5 | 3.0 | 2.5 | 3.0 | 2.5 |
| `tests`, `desktop`, configs | 2.0 | 2.5 | 2.5 | 2.0 | 3.0 | 3.0 | 3.0 | 2.5 |
| **Mean** | **2.0** | **2.7** | **3.0** | **2.7** | **3.5** | **3.0** | **3.5** | **2.6** |

776 findings: 65 high, 332 medium, 379 low. About 1,400 concrete renames, 520 places where a comment knows something the code does not, 260 performance candidates.

What is good and stays: the layers hold (no module imports an outer layer, no import cycle), the state machine is pure, the providers are a Strategy, the policy tables (`SEATS`, `SLIP`, `PROVIDERS`) replace branches, heavy libraries of the page load lazily, and a streamed delta costs the server a constant amount.

## 2. Counted

| What | `src` | `ui/src` | `tests` | `desktop` |
| --- | --- | --- | --- | --- |
| Lines | 52,508 | 32,084 | 60,847 | 778 |
| Comments | 4,678 | 893 | 4,754 | 57 |
| Lint suppressions written as comments | 138 in all | | | |
| Names of one or two letters (declarations) | 2,541 | 1,324 | 2,876 | 10 |
| Variables without a declared type | 5,073 | 1,893 | 7,757 | 70 |
| Variables with a declared type | 513 | 61 | 507 | 5 |
| Functions without a declared return or parameter type | 548 | 1,418 | 1,104 | 17 |
| Functions more complex than 15 | 153 | 85 | 5 | 0 |
| Functions over 50 lines | 33 | 68 | 329 | 0 |
| Functions with more than 4 parameters | 56 | 26 | 17 | 0 |
| Magic numbers | 649 | 1,642 | 2,868 | 10 |
| Nested ternaries | 62 | 117 | 20 | 0 |
| Regular expressions compiled inside a function | 337 | 114 | 818 | 1 |
| Non-camelCase names (mostly wire and disk fields) | 966 | 91 | 2,037 | 9 |
| Unchecked `as` casts | 259 | 59 | 714 | 2 |

The most complex functions: `FigureView` (97), `jobrows.ts:102` (97), `md.ts:231` (74), `commands/setup.ts:22` (72), `office/city.ts:53` (65), `chat/canvas.ts:405` (59), `routes/chat.ts:156` (56).

## 3. Timed before any change

`node --import ./tests/support/setup.ts tests/support/bench.ts`, twice, same result within 2%:

| Measure | Before |
| --- | --- |
| Load `src/cli.ts` in a new process | 1,482 ms |
| Build the app and answer the first request | 1,568 ms |
| A message received until the model is asked (one agent, no router) | 7.5 ms |
| A turn of 2,000 deltas and 40 tool calls | 303 ms |
| `GET /api/status` | 58.7 ms |
| `GET /api/chats` | 4.4 ms |
| `GET /api/log`, 303 KB | 6.7 ms |
| `GET /api/slips`, `/api/features`, `/api/jobs` | about 1 ms |
| Stream sent to one page for 24,000 deltas | 4,777 KB |
| The whole test suite | 190 s |
| First chunk of the page | 666 KB |

Measured by the readers: one logged trace line blocks the server for 4.1 ms (0.06 ms with a write-ahead log); `GET /api/chats` takes 322 ms at 20,000 logged rows; `playwright-core` is 440 ms of the start.

## 4. The problems that repeat

### Names
1. Most parameters and locals are one or two letters: `p` (props, project, path, part), `d` (dependencies, dir, data), `r` (result, row, request, role), `s`, `t`, `m`, `e`. 4,249 of 6,801 declarations in `src` and `ui/src` after loop indexes are left out. 91 React components take `p`.
2. One word, several meanings. `at` has 11 (unix seconds, milliseconds, a date, a message id, a path, an index). `task` is a plan task, a subagent, an agent's assignment and a chat. `Copy` is a forked conversation in one file and a git worktree everywhere else. `channel` is a chat's id, the project's broadcast and a Slack channel.
3. One thing, several words. A feature id is `fid`, `feature_id`, `featureId`, `feature` and `channel`. A refusal's reason is `why`, `error`, `problem`, `reason` and `halted`.
4. 56 exported type names are declared more than once with different meanings (`Run` four times, `Route` four, `Spec` three, `Box` four). Two different classes are both named `Unreachable`. `export type Pick` hides TypeScript's own `Pick`.
5. File names follow three styles in the page (`pdfwords.ts`, `feedStream.ts`, `useFeed.ts`). `src/ui` is the server and `ui/` is the page. `compat.ts` is named after where its code came from and holds five jobs; its `pyStr`, `pyRepr`, `pyDumps` leak Python words (`None`, `True`) into text people and models read.
6. CSS classes mix two-letter prefixes (`.gt-`, `.cv-`, `.fl-`, `.th-`), glued names (`.ptab`, `.cdiff`) and bare words defined twice with different meanings (`.note`, `.role`, `.add`).
7. The page copies the server's vocabularies by hand (`Role`, `Mode`, `RunState`, `EFFORTS`), kept in step by comments; `EFFORTS` already differs.

### Function shape and types
8. Results as positional tuples and three-way `null | boolean`; bare boolean parameters that pick behaviour; dependency bags copied field by field (about 60 lines in the orchestrator alone).
9. Large units with several jobs: `App.tsx` (640 lines), `FigureView` (655), `PdfFile` (653, about 20 states), `PaneArea` (556), `FileTab` (368), `Lobby` (22 options), `DeveloperTurn` (25 dependencies), `Changes` (814 lines), `BrainRequest` (30 fields, five of them for one provider).
10. A model's structured output is cast to its type without a check in 9 places; SQL rows are typed by hand at each call, 21 times.

### Clean code
11. Rules in more than one home: token prefixes in three modules, the list of tools that write in three, "which file does this call write" worked out four ways, feature states in three tables of the page that already disagree.
12. The three chat-app bridges copy each other (the session loop, who may press a slip's button) instead of sharing `ChatBridge`.
13. Eight state files are written without the atomic `writeJson` the standards ask for (`links.json`, `bot.json`, a bot's file, `routines.json`, `inbox.json`, `approvals`, `queue.json`, an undo manifest): a crash in the middle of a write can stop a project or the server from starting.
14. In tests: a poll helper defined 10 times that gives up silently, fixtures copied into 27 files, fixed sleeps that copy the timers of the code under test (about 15 s of the suite).

### Defects found on the way (not style)
15. **Writes can reach another project.** The page's requests name no project; the server uses "the current one", which another tab or any VS Code turn changes. A message typed in the page can then start a turn with write tools in the other repo.
16. **Git runs without the hardened flags** in `repo/repo.ts`: a `core.fsmonitor` line in a repo's config would run a program at each turn end and each `@` keystroke.
17. **A request body has no size limit**, also before sign-in on a company server.
18. The editor endpoint sleeps 10 ms after every word of an answer. The mail cursor is saved before the history is fetched, so one failed fetch loses it for good. The desktop app's "Start again" empties the crash log it just asked the human to read. Slack can connect twice after `/slack token`. About 30 refused slash commands answer `ok: true`.

### Speed
19. **Before the first token:** a router model call on every message whose answer is thrown away by default (an estimated 2 to 6 s); a `claude auth status` process after 30 s idle; a git fingerprint (4 processes, every untracked file read) awaited before the model; for an analysis, every data file copied and hashed first; `claude` looked up on PATH three times per run.
20. **While an answer streams:** a disk sync per logged line; in the page every Markdown line of the chat is parsed again on every frame, the whole app re-renders, and the message list holds every chat opened in the session and is copied and scanned five times a frame.
21. **Opening a chat:** `/api/chats` parses the whole history on each call; `/api/features` reads `sessions.json` eight times per feature; `/api/log` sends the whole transcript; `/api/status` starts a git process (58 ms).
22. **At a turn's end:** the fingerprint is computed three times; an undo manifest is read from disk on every call; the conductor reads every open chat's manifest before every file write of every agent.
23. **At start:** `playwright-core` loaded eagerly, file permissions reset over the whole home, every known project built and replayed.
24. **Elsewhere:** memory's search table deletes by a column it does not index, two tables lack an index, a brief makes up to 100 single-row lookups; opening a file starts three git processes; the 3D office renders every frame also when nothing moves.

## 5. What "no comment" and "every type declared" mean in numbers

- **Comments.** 10,382 comments go. 520 of them hold knowledge (an invariant, a unit, an order that matters): each moves into a name, a type, a named constant, an assertion, a test or a line of `docs/architecture/`. The 138 lint suppressions are comments too: each cause is fixed, or the rule is set per file in `biome.json`. `docs/standards.md` section 6 and the "from its JSDoc" rule of `CLAUDE.md` are rewritten: the map of `CLAUDE.md` becomes the one place a module is described.
- **Types.** Functions, parameters, fields and exported values: about 3,100 places, enforced by Biome. Every local variable as well: 14,793 more. TypeScript refuses an annotation in `for (const x of xs)` and in `catch (error)`, so those two stay inferred under any rule.

## 6. Order of work

Each step ends with the type checks, the lint, the whole suite and the benchmark; a step that makes a number of section 3 worse is not kept.

1. **Net.** The benchmark (done), a `standards` test that fails on a comment, an undeclared type or a banned name, Biome's strict rules turned on area by area, a workflow that runs the checks on every pull request.
2. **Defects** of points 13 and 15 to 18.
3. **Vocabulary.** The glossary and the 13 naming rules of [`vocabulary.md`](2026-12-30-audit/vocabulary.md) into `docs/standards.md`; duplicate type names made unique; files renamed; then names area by area, inner layers first.
4. **Types** declared, with the casts of model output and SQL rows replaced by checked readers.
5. **Shape.** The large units of point 9 split; the duplicated rules of points 11 and 12 given one home; `compat.ts` split and its Python helpers removed.
6. **Comments** moved into code and docs, then stripped by a tokenizer.
7. **Speed**, in the order of section 4 points 19 to 24, each change measured.
8. **Tests** by the same rules, their shared fixtures and one `eventually`, the fixed sleeps removed.
