# Project standards

(2026-12-04. Written from `CLAUDE.md`, the tool configuration, the tests that guard rules, the 324 commits on `origin/main`, the first four pull requests, and the review of PR #4.)

This is the list a change is reviewed against. Each rule names its source:

- **[tool]**: a tool or a test stops it; breaking it is red.
- **[rule]**: written in `CLAUDE.md`.
- **[habit]**: written nowhere, but the whole code base does it. Departing from it makes a second convention.

Where a rule here contradicts `CLAUDE.md`, `CLAUDE.md` is right and this file is fixed.

## 1. Tools and checks

| What | Command | Rule |
| --- | --- | --- |
| Types | `npm run check` (`tsc --noEmit`) | [tool] `strict`; `erasableSyntaxOnly`, so no `enum`, no `namespace`, no parameter property; `verbatimModuleSyntax`, so a type is an `import type`; an import carries its `.ts` ending |
| Format and lint | `npm run lint` (Biome) | [tool] indent of 2 spaces, lines of 100 columns, the `recommended` rule set and the strict rules `biome.json` adds; fix with `npx biome check --write <file>` |
| Comments and names | `npm run standards` | [tool] no comment in any file, no declared name of one or two letters; `tests/standards.test.ts` checks the same |
| Tests | `npm test`, one file: `node --test --import ./tests/support/setup.ts tests/<file>.test.ts` | [tool] |
| Web UI | `cd ui && npm run build` | [tool] `tsc --noEmit && vite build` into `ui/dist` |
| Mobile PWA | `cd mobile && npm run build` | [tool] `tsc --noEmit && vite build` into `mobile/dist` |
| Desktop | `cd desktop && npm run check` | [tool] `tsc` over the desktop app |
| Line endings | `.gitattributes` | [tool] every file is LF |

- [tool] `.github/workflows/checks.yml` runs `check`, `lint`, `standards`, the page's build and the tests on every pull request and every push to `main`.
- [rule] Node 24 runs the TypeScript directly; the server has no build step.
- [rule] No package beyond those in `package.json`, `ui/package.json`, `mobile/package.json` and `desktop/package.json`. Ask the repo's owner before adding one. Only npm packages are added or removed: no Docker and no other program installed on the machine without the owner's word.
- [rule] Never restart a running luxebots server without asking; never touch `.luxebots/claude` or `~/.claude`.

## 2. Architecture

- [tool] **Layers.** `src/` is folders by area, and the layers run across the folders. A module imports only modules of the layers before its own: never an outer layer, and not a module of its own layer either, though it sits in the same folder. `std`, `memory`, `orchestrator` and `server` are packages whose files may import each other; `std` imports nothing outside `std`. `tests/layers.test.ts` (`LAYERS`) enforces it.
- [rule] **A new module** goes into `LAYERS`, into the layer list and the map of `CLAUDE.md`, and into `docs/architecture/core.md` (section "Layers").
- [tool] **The page shares only the wire types.** `ui/src` imports from `src/` nothing but `core/wire.ts`, and `core/wire.ts` imports nothing: the page is built where the server's packages are not installed (the packaging on GitHub), so a type both sides need is declared there and the server's module takes it from there (`Role`, `Effort`). `tests/layers.test.ts` checks it.
- [rule] **Where a thing lives:** what touches `events` or state is in the Orchestrator; a session id in Context; a free prompt in the Lobby; sign-in in Auth; a command's string in `server/commands` (`/inbox` and `/routine` too: `Inbox` and `Routines` have typed methods and no `command`).
- [habit] **A pure module stays pure.** `orchestrator/state.ts` is a pure state machine: no I/O, no clock, no random number (what is random is made in the service and written into the event, so a replay is deterministic). `core/flow.ts` and `orchestrator/slips.ts` are pure. `core/wire.ts` holds types only. `core/domain.ts` holds data only and imports no SDK.
- [habit] **The state machine grows by its table.** A new state or event goes through the `HANDLERS` table, its payload is declared in `Payloads`, and an action is plain data that `orchestrator.ts` carries out. An old log must still replay: a new field is optional and has a branch for the log that lacks it.
- [habit] **A collaborator returns an event.** A long piece of the flow's work lives in a class of its own that returns an event, and `Orchestrator` only calls `handle`: `AgentRunner` (one agent job), `Conductor` (which job holds which file), `Shipping` (the git part). New work of that size is a new collaborator, not a new method on `Orchestrator`.
- [habit] **The patterns in use**, to be reused before a new one is thought of: Strategy (`Brain`, `GitHost`), Strategy as data, a policy table (`SEATS`, `SLIP`, `PROVIDERS`, `PROVIDER_FACTS`, `FROZEN_WHILE_OFF`), Template Method (`Agent`, `CliBrain`, `ChatBridge`), Decorator (`Shaped`), Parameter Object (`RunHooks`, `ProcessPlan`, `Launch`), Chain of Responsibility (the hooks of a Claude run), State + Command (`state.ts` and its actions, including the bookkeeping ones), Mediator (`Conductor`), Facade (`Memory`), Observer (`Channels`), event sourcing (`EventStore`), Port/Adapter (`Humans`).
- [habit] **One home for one rule.** When two modules need the same check (a git ref's name, a feature's id), the rule lives in the inner-layer module and both import it. A regex copied into a second file is a bug: the copy drifts.

## 3. OOP and SOLID, as this project applies them

- **S.** A class has one reason to change. The signs that it must be split: it takes on fields and a lock of its own for a new job, or its line in the map of `CLAUDE.md` no longer describes it.
- **O.** What differs between variants sits in one `Record<Kind, …>` table, not in `x === "a" ? … : …` spread over many files. Example: `PROVIDER_FACTS` in `integrations/git_contract.ts`. A new variant is a new entry, and a missing one is a compile error.
- **L.** A fake implements the real interface and lives in the main code beside it: `FakeBrain`, `FakeHumans` and `FakeChatHumans`, `FakeGitHost`.
- **I.** An interface is as narrow as its user needs. Having to make up an argument to call a method (a project `"_/_"` to ask for the account) means the method sits on the wrong interface. `Humans` is only `ask`, `notify` and `job`; the chat's other ports (`ToolSlipSink`, `ChangeSlipSink`, `Reports`, `DeveloperHumans`) are declared by the chat modules that need them, and `ChatHumans` joins them.
- **D.** What reaches outside is passed in: `fetchFn`, `sleep`, `now`, `hosts`, `query`. No direct `Date.now()` or `fetch` where a test needs to steer it: the clock is an injected `now` down to the runner, the conductor and the sign-in.
- **Secrets stay enclosed.** A credential is kept only in `core/secrets.ts`. It is read only at the point of use (`Secrets.get`: the code that starts a process or signs a request), never kept in a field of another class, never returned by a `status()`, and scrubbed from error text where the error is made. A secret leaves its module as what the job needs (`git_config.resolve()` gives `auth` and `scrub`); `Secrets.redactable()` is the export redactor's one bulk read.
- **An error is a class, not a flag.** Each kind of error has its class (`BrainError` and `UnsupportedRequestError`, `WorktreeError` and `RemoteUnreachableError`, `GitHostError` and `HostDownError`). No `true/false` passed to a constructor to say whether the error is worth a retry.
- **Values do not change.** Data types use `readonly`; state that changes lives inside the class that keeps it and is not exposed.

## 4. Clean code

- [tool] A function does one thing. Its cognitive complexity is at most 15 and it is at most 50 lines long (a React component: 100); longer or more tangled, it is split into functions that each have a name for what they do.
- [tool] No nested conditional expression (`a ? b : c ? d : e`): an `if`, a small function or a table.
- [rule] A function takes as few parameters as it needs, and a reader of a call can tell what each one is. More than three, or two of the same type, become one named options object. No bare boolean and no `null` placeholder at a call (`poll(true)` becomes `poll({ force: true })`).
- [rule] What a function returns says what its parts are: an object with named fields, never a positional tuple, never `true | false | null` standing for three outcomes. A function either changes something or answers a question, not both.
- [rule] A number or a string that carries a meaning (a limit, a period, a size, a key) is a named constant with its unit in the name (`CORE_STOP_MS`, `MAX_ATTACHMENTS`).
- [rule] No duplication: the same shape of logic in two places becomes one function, and one rule has one home in the innermost layer that needs it.
- [rule] Nothing written ahead of a need: no optional parameter that every caller passes, no field that is both `?` and `| null`, no dead code.
- [rule] A JSON file the harness keeps is written with `writeJson` (atomic: a temporary file, then a rename) and read with `readJson`, never with a bare `writeFileSync` or `JSON.parse`.
- [rule] An error is never swallowed: a `catch` handles it, converts it or rethrows it. When ignoring it is right, the function that does so is named for it (`removeFolderIfPossible`).
- [rule] The business layer holds no wording for people: the orchestrator throws or returns data, and `server/commands` writes the answer.
- [rule] A bug is fixed at its root, in the function every caller goes through, not at each caller.
- [rule] Speed is part of correctness. A request, a trace line of a running turn and a frame of the page do work in proportion to what changed, never to the whole history; nothing blocks the event loop with disk or a child process where an answer is waited for; `tests/support/bench.ts` is run before and after a change to such a path, and a slower number is not merged.

## 5. Naming

A name says what the thing is or does to a reader who has not seen the code around it.

| What | Convention | Example |
| --- | --- | --- |
| File of the server, or a module of the page that is not a component | `snake_case.ts`, named after what it holds | `git_config.ts`, `pdf_words.ts` |
| React component file | `PascalCase.tsx`, named after the component it exports | `Sidebar.tsx`, `BashBlock.tsx` |
| Hook file | `useThing.ts`, holding that hook | `useFeed.ts` |
| Class, interface, type | `PascalCase` noun phrase, one meaning in the whole code base; no `Manager`, `Helper`, `Util`; an error class ends in `Error` | `Shipping`, `ProviderRoute`, `HostDownError` |
| Function | `camelCase`; a command is a verb phrase, a query is a noun or `xOf`, a yes/no question starts with `is`, `has`, `can` or `should` | `startFeature`, `stageOf`, `isWorktreeReady` |
| Variable, parameter, field | `camelCase`, a full word of the glossary below; an id says whose (`chatId`, `featureId`) | `project`, `message`, `retryDelayMs` |
| Boolean | reads as a statement that is true or false | `isRunning`, `isDeletable` |
| Time and size | a timestamp ends in `At`, a duration or a size carries its unit | `sentAt`, `timeoutMs`, `maxBytes` |
| Constant | `UPPER_SNAKE` | `UNWATCHED_DENIED`, `FEATURE_ID` |
| Field written to disk or sent between server and page | `camelCase`; a name once released is changed only together with a conversion of what is already on disk, as `core/field_names_migration.ts` does | `costUsd`, `pollIntervalS` |
| SQL table and column, a key of `checks.toml` | `snake_case` (their languages' custom); a store maps a row to a `camelCase` object at its boundary | `feature_id`, `auto_approve_change` |
| A field of somebody else's payload (an SDK, GitHub, Slack, OAuth) | as its owner writes it, in a type that is named for that owner | `tool_use_id`, `thread_ts` |
| State, event, kind | an `UPPER_SNAKE` constant with a `snake_case` value | `WAITING_MERGE: "waiting_merge"` |
| React props | a named `<Component>Props` type, destructured in the signature | `function Sidebar({ chats, onPick }: SidebarProps)` |
| CSS class | `kebab-case` full words, starting with its component's block name; a state is an attribute or `aria-*`, not a class | `.git-graph-row`, `[aria-current]` |
| Test | `test_` and one sentence that states one behaviour | `test_a_lock_lets_one_holder_in_at_a_time_in_arrival_order_and_is_freed_by_a_throw_or_an_abort` |
| Test file | `<what it tests>.test.ts` | `worktree.test.ts` |

- [tool] No name of one or two letters. The exceptions: `i`, `j` for an index, `x`, `y`, `z` for a coordinate, `id`, `ok`, a module named by its package (`fs`, `os`), `_` for what is not used, and the parameter of an arrow function that is one expression (`rows.map((row) => row.id)` is still better). The rule covers the fields of interfaces and type literals and the members of enums too.
- [tool] A field keeps a short name only when somebody else fixes it or it is already stored or sent; `KEPT_FIELD_NAMES` of `tests/support/standards.ts` is the list, and such a name is allowed on any field, so a new field of our own that only lives in memory gets a full word all the same (that part is [rule]):
  - somebody else's: `op`, `t`, `s`, `d` (Discord's gateway), `ts` (Slack), `w`, `h`, `l`, `t` (Plotly's plot size), `on` (Plotly), `to`, `cc` (mail headers);
  - kept or sent: `at` (logged messages, `canvas.json`, `copies.json`, the originals' index, `bot.json`, the notes journal, retirement requests, feature events), `by` (retirement requests, the notes journal, replies read from stores), `on` (the switches of `git.json`, `mcp.json`, `settings.json`, `inbox.json`, `trust.json`, `bot.json`, the bot's state, feature events), `to` (the answer to a copy's slip, a file's new name), `pr` (`copies.json`), `of` (the features' links file), `do`, `go` (request bodies the page sends), `n` (the notes journal), `c`, `k`, `t`, `p` (figure marks in `canvas.json`), `w`, `h` (the floating window's box in `localStorage`).
- A later conversion of stored data could rename `at`, `by`, `on`, `to`, `pr`, `of`, `n`, `c`, `k`, `t`, `p`, `w` and `h`, together with `do` and `go` once no older page sends them.
- [rule] No abbreviation that is not a word people say: `message` not `msg`, `request` not `req`, `error` not `err` or `e`, `event` not `ev`, `element` not `el`, `database` not `db`, `dependencies` not `deps` or `d`, `options` not `opts` or `o`, `properties` are destructured, never `p`.
- [rule] One concept, one name; one name, one concept. No alias (`type PR = FeaturePR`), no three words for one thing, no word with two meanings: the [glossary of `docs/architecture/core.md`](architecture/core.md#glossary) is the list.
- [rule] Product and feature names never contain "Claude".
- [rule] A command's answer and an error message: English, lower case, no full stop at the end, saying plainly what happened and what to do (`usage: /cancel <feature> [<why>]`, `checks not run: <why>`).

## 6. Types and comments

- [tool] Every function declares the type of each parameter and of what it returns. Every field of a class and every exported value has a declared type. A local variable has one when its type cannot be read from the line it is made on (`const total: number = sum(rows)` needs none; `const reply = await call(url)` does).
- [tool] No `any`, no non-null `!`. An `as` cast is for a narrowing the compiler cannot follow, at one place, in a function whose name says what was checked; what comes from outside (a file, a request body, a model's answer, a SQL row) goes through a reader that checks it.
- [tool] **No comment in any file**: no line comment, no block comment, no JSDoc, in code, styles, configuration or tests. What a comment would say is carried by a name, a type, a named constant, an assertion or a test; a reason, a history or a design decision is written in `docs/architecture/`, where the module is described. `tests/standards.test.ts` fails on a comment.
- [rule] A lint rule is never silenced at a line, and never hidden from by a tag held in a constant, attributes spread from an object or a key that is the index under another name. Its cause is fixed, or the rule is set for the file in `biome.json` with the reason here. Today `biome.json` sets: React components (`ui/src/**/*.tsx`) may be 100 lines long; tests have no length limit and may shadow a name, since a test is a scenario told in one function; and these, per file of `ui/src/`:
  - `suspicious/noArrayIndexKey` off where a list has no identity but the place and is never reordered (lines, cells and parts that may repeat): `blocks/BashBlock.tsx`, `blocks/EditBlock.tsx`, `blocks/Frame.tsx`, `blocks/MemoryBlock.tsx`, `blocks/ProcessBlock.tsx`, `blocks/ReadBlock.tsx`, `blocks/SearchBlock.tsx`, `blocks/TodoBlock.tsx`, `components/HumanLine.tsx`, `components/Markdown.tsx`, `components/MarkedPicture.tsx`, `components/NoteHistory.tsx`, `components/Notebook.tsx`, `components/NotedLines.tsx`, `components/SlipQuestions.tsx`, `components/TableGrid.tsx` (two columns may have one name), `components/TodoPanel.tsx`.
  - `a11y/noNoninteractiveElementToInteractiveRole` and `a11y/useFocusableInteractive` off for a listbox on a list, whose keys are on the list or on a text field that keeps the focus, so its options are no tab stops (the WAI-ARIA combobox and listbox patterns): `components/CommandBox.tsx`, `components/FilePicker.tsx`, `components/Palette.tsx`, `components/SlipDecision.tsx`.
  - `a11y/useSemanticElements` off where the native element cannot do the job or take the look: `components/SideGrip.tsx` and `components/Splitter.tsx` (a focusable separator; `<hr>` holds no drag or keys), `components/ModelPill.tsx` and `components/SlipQuestions.tsx` (a button that is a radio, with the button's look), `components/MarkedPicture.tsx` (a picture moved with the keys is a group, not a fieldset).
  - `a11y/noStaticElementInteractions` off where a wrapper only hears what its children do or takes a pointer the keyboard has another way for: `components/BrowserPane.tsx` (Esc from any field), `components/MountedPaneLayer.tsx` (Tab and focus passing through), `components/NotedLines.tsx` (a click on a line; its number is the button), `components/PaneGroup.tsx` (drop targets and the slot that hands the focus on; the tab menu moves tabs by keyboard), `components/PdfFile.tsx` (Ctrl+F and copy over the whole tab).
  - `a11y/useKeyWithClickEvents` off for `components/NotedLines.tsx` (the line's number is the button for the keyboard).
  - `a11y/noNoninteractiveTabindex` off where the keys act on what is not a control: `components/MarkedPicture.tsx` (move and zoom), `components/PaneGroup.tsx` (the stop in the tab order that stands for the kept pane), `components/PdfFile.tsx` (scroll).
- [rule] Everything written is English: code and docs.
- [rule] A module is described once, by its line in the map of `CLAUDE.md`; a new module adds its line there and its entry in the layers.

## 7. Tests

- [rule] `node:test`, with `FakeBrain`, never the network. A temporary git repo and a bare remote on disk are fine.
- [tool] `tests/support/setup.ts` isolates `LUXEBOTS_HOME`; a test never writes into the real home.
- [rule] A file is named after what it tests; the server's tests are at the root of `tests/`, the web's pure modules' in `tests/ui/`, shared helpers in `tests/support/`.
- [tool] `setup.ts` also gives each test process a temp folder of its own under `<temp>/lxt` (Windows keeps files of still-open databases, so later runs remove folders older than an hour), and keeps git away from the system's and the developer's config and from the network (`GIT_ALLOW_PROTOCOL=file`: a remote is a local path).
- [rule] A test waits with `eventually(what, condition, timeoutMs)` of `tests/support/helpers.ts`, which fails naming `what`.
- [rule] What stands in for the machine stays apart from it: `FakeAuth` uses a fresh folder (a key in the store of the folder the tests run in would make the real auth sign the subscription out); the fake `claude` of `fake_cli.ts` is node itself (a `.cmd` cannot be spawned directly on Windows), with `NODE_OPTIONS --require` loading the script; the virtual terminal of `tui_term.ts` covers only what readline and the screen write.
- [habit] Few tests, each deep (2026-12-06; the suite went from 2126 tests to about 590 with no line or branch of `src/` and `ui/src/` left uncovered). A test is one behaviour a user of the module can see, walked as a scenario: one setup (a repo, a server, a fake transport, a feature) and every step of it asserted; a step that needs a word is a function with a name, or an assertion with a message. A pure function gets one test with a table of cases, each assertion naming its case; the table holds the edges (empty, one, the limit and one past it, CRLF, Vietnamese and emoji, duplicates, ties, the error path). A behaviour two modules share (the chat apps' bridge, the CLI brains) is tested once, looped over them. No subtests; no test of wiring, of source text, of an incidental default, or of "does not throw".
- [habit] A merge or a cut of tests keeps coverage: every line covered before is covered after, and no line gains an uncovered branch (`lcov` of `node --test --experimental-test-coverage`, before and after).
- [habit] A behaviour the feature's spec names has a test at that layer; the error path and the restart path count too.
- [habit] When what a function returns changes, the tests of its callers are run.

## 8. Documentation

- [rule] `docs/` is written in English, markdown and HTML alike, specs and plans included.
- [rule] A behaviour change updates the matching file in `docs/architecture/`, and `docs/guide.html` when a user would see it.
- [habit] An entry in the architecture docs opens with its date and its symbols in brackets, for example "(2026-12-03, `src/repo/trust.ts` `Trust`)", then states the behaviour and the reason.
- [tool] Diagrams are in `docs/diagrams/`: one diagram per file, one question per diagram, SVG drawn by hand, self-contained. `tests/diagrams.test.ts` checks the file rules and that every source file a diagram names exists.
- [rule] A code change that makes a diagram wrong redraws that diagram; a new diagram goes into the index in `core.md`, section "Diagrams".

## 9. Web UI

- [rule] No violet. One accent colour, gold, the human side. The gate slip is the only bold element.
- [habit] The type of what the server sends comes by `import type` from `src/core/wire.ts`, never copied by hand.
- [habit] Logic lives in a pure module with tests in `tests/ui/`; a component only draws. A stale reply is dropped by `Latest` (`api.ts`), not by a hand-written counter.
- [tool] The server serves `ui/dist`, so a change in `ui/src` needs a build.

## 10. Security

- A token, a key or a webhook URL is typed only in the web UI (or given to `luxebots secret set` on stdin); `secretRefusal` (`server/commands/table.ts`) refuses it in the editor and in the chat apps. A credential is kept only in `core/secrets.ts`'s one file, `<home>/secrets.json`, by a known name of its `KNOWN` table, never in a config file, a key file or the environment, and no module reads one from anywhere else.
- A file that holds a secret is written with mode `0600`; a secret is never printed to a log, an error, an event or an answer.
- A guard hook that breaks refuses the call. It never lets it through.
- A stranger's words (a web page, a repo not yet under `/trust`, anyone but the owner) make nothing run and nothing kept on their own. The details are in `docs/architecture/core.md`, section "Security and injection review".

## 11. Git and the host (GitHub)

Host: `github.com/NguyenHuuPhat2203/luxebots`, default branch `main`, no branch protection yet.

### Commits

- [rule] One line: `type(scope): message`. No body. All 319 non-merge commits on `main` have this form.
- **`type`** (times used so far): `fix` 128, `feat` 70, `refactor` 53, `docs` 47, `test` 16, `chore` 4, `style` 1. No other type is used.
- **`scope`**: one lower-case word, the area or module that changed: `ui`, `chat`, `orchestrator`, `inbox`, `discord`, `checks`, `git`, `security`…
- **`message`**: English, lower case, no full stop at the end. It states the behaviour after the change, not how it was made. It is as long as its meaning needs: the average in the history is 115 characters, and there is no limit of 72.
- One commit is one whole change that passed `check`, `lint`, `standards` and the tests.
- [rule] Agents never commit on their own; a commit is made only when the repo's owner says so.
- Never commit `.luxebots/`, `ui/dist/`, `mobile/dist/`, `workspaces/`, or a secret (`.gitignore` already lists them).

Examples from the history:

```
fix(brains): agents never get the login's claude.ai connectors, so a chat app's guest cannot reach the owner's meetings, docs or store
refactor(ui): rename WebHumanChannel to ProjectChannel, the one channel of a project that every surface subscribes to
docs(readme): add the README and the MIT license
```

### Branches

- Cut from `origin/main`, named `feat/<topic>` or `fix/<topic>` (used so far: `feat/conductor`, `feat/chat-web`, `fix/claudeai-connectors-off`, `feat/git-hosting-pr`).
- Before a pull request: fetch `origin/main` and merge it into the branch, resolve a conflict by keeping what both sides meant, then run all the checks again.

### Pull requests

- The title is the main commit's line, in the same `type(scope): message` form.
- The body has three parts: **Why** (the problem, with what was observed), **What** (the change, by behaviour), **Verification** (each command that was run with its numbers, and what was **not** checked).
- A pull request that changes behaviour carries the architecture docs, `guide.html` and the diagrams it affects in the same pull request, not later.
- It is merged with a **merge commit** whose title is the pull request's title and its number (`type(scope): message (#N)`) and whose message lists what changed (`gh pr merge N --merge --subject … --body-file …`). No squash: the history keeps each commit.
- No force-push to `main`. A direct push to `main` happens only when the repo's owner decides it, and it must be a fast-forward.

### The commits luxebots makes in a user's repo

These are not this project's own commits. When a feature ships, luxebots commits on the branch `luxebots/<fid>-<4 hex>[-<slug>]` with the first line `feat(<fid>): <the feature's title>` and a body of one line per task (`commitText` in `src/orchestrator/ship.ts`). A push after a fix round is `fix(<fid>): <its first change>` with a line for each change of that push only.

## 12. Before opening a pull request

1. `npm run check`, `npm run lint`, `npm run standards`, `npm test` and `cd ui && npm run build` are all green.
2. A new module is in `LAYERS`, `CLAUDE.md` and `core.md`.
3. No branch on a variant outside its table; no regex or rule copied into two places.
4. Names: one concept one name, no new abbreviation, a test is a sentence of one behaviour.
5. No comment anywhere, and no lint rule silenced at a line.
6. Every behaviour in the spec has a test, the error path and the restart path included.
7. The architecture docs, `guide.html` and the diagrams are up to date, and in English.
8. No secret in the diff, in a log or in an answer.
9. The commits and the pull request's title are `type(scope): message`; the body has Why, What and Verification.
