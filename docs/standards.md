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
| Format and lint | `npm run lint` (Biome) | [tool] indent of 2 spaces, lines of 100 columns, the `recommended` rule set; fix with `npx biome check --write <file>` |
| Tests | `npm test`, one file: `node --test --import ./tests/support/setup.ts tests/<file>.test.ts` | [tool] |
| Web UI | `cd ui && npm run build` | [tool] `tsc --noEmit && vite build` into `ui/dist` |
| Mobile PWA | `cd mobile && npm run build` | [tool] `tsc --noEmit && vite build` into `mobile/dist` |
| Line endings | `.gitattributes` | [tool] every file is LF |

- [rule] Node 24 runs the TypeScript directly; the server has no build step.
- [rule] No package beyond those in `package.json`, `ui/package.json`, `mobile/package.json` and `desktop/package.json`. Ask the repo's owner before adding one.
- [rule] Never restart a running luxebots server without asking; never touch `.luxebots/claude` or `~/.claude`.

## 2. Architecture

- [tool] **Layers.** `src/` is folders by area, and the layers run across the folders. A module imports only modules of the layers before its own: never an outer layer, and not a module of its own layer either, though it sits in the same folder. `memory`, `orchestrator` and `ui` are packages whose files may import each other. `tests/layers.test.ts` (`LAYERS`) enforces it.
- [rule] **A new module** goes into `LAYERS`, into the layer list and the map of `CLAUDE.md`, and into `docs/architecture/core.md` (section "Layers").
- [rule] **Where a thing lives:** what touches `events` or state is in the Orchestrator; a session id in Context; a free prompt in the Lobby; sign-in in Auth; a command's string in `ui/commands` (`/inbox` and `/routine` too: `Inbox` and `Routines` have typed methods and no `command`).
- [habit] **A pure module stays pure.** `orchestrator/state.ts` is a pure state machine: no I/O, no clock, no random number (what is random is made in the service and written into the event, so a replay is deterministic). `core/flow.ts` and `orchestrator/slips.ts` are pure. `core/wire.ts` holds types only. `core/domain.ts` holds data only and imports no SDK.
- [habit] **The state machine grows by its table.** A new state or event goes through the `HANDLERS` table, its payload is declared in `Payloads`, and an action is plain data that `service.ts` carries out. An old log must still replay: a new field is optional and has a branch for the log that lacks it.
- [habit] **A collaborator returns an event.** A long piece of the flow's work lives in a class of its own that returns an event, and `Orchestrator` only calls `handle`: `AgentRunner` (one agent job), `Conductor` (which job holds which file), `Shipping` (the git part). New work of that size is a new collaborator, not a new method on `Orchestrator`.
- [habit] **The patterns in use**, to be reused before a new one is thought of: Strategy (`Brain`, `GitHost`), Strategy as data, a policy table (`SEATS`, `REAL`, `SLIP`, `PROVIDERS`, `FROZEN_WHILE_OFF`), Template Method (`Agent`, `CliBrain`, `ChatBridge`), Decorator (`Shaped`), Parameter Object (`RunHooks`, `Plan`, `Launch`), Chain of Responsibility (the hooks of a Claude run), State + Command (`state.ts` and its actions, including the bookkeeping ones), Mediator (`Conductor`), Facade (`Memory`), Observer (`Channels`), event sourcing (`EventStore`), Port/Adapter (`Humans`).
- [habit] **One home for one rule.** When two modules need the same check (a git ref's name, a feature's id), the rule lives in the inner-layer module and both import it. A regex copied into a second file is a bug: the copy drifts.

## 3. OOP and SOLID, as this project applies them

- **S.** A class has one reason to change. The signs that it must be split: it takes on fields and a lock of its own for a new job, or the file's header no longer describes it.
- **O.** What differs between variants sits in one `Record<Kind, …>` table, not in `x === "a" ? … : …` spread over many files. Example: `PROVIDERS` in `integrations/git_host.ts`. A new variant is a new entry, and a missing one is a compile error.
- **L.** A fake implements the real interface and lives beside it in the main code: `FakeBrain`, `FakeHumans` and `FakeChatHumans`, `FakeGitHost`.
- **I.** An interface is as narrow as its user needs. Having to make up an argument to call a method (a project `"_/_"` to ask for the account) means the method sits on the wrong interface. `Humans` is only `ask`, `notify` and `job`; the chat's other ports (`Slips`, `Reports`, `DeveloperHumans`) are declared by the chat modules that need them, and `ChatHumans` joins them.
- **D.** What reaches outside is passed in: `fetchFn`, `sleep`, `now`, `hosts`, `query`. No direct `Date.now()` or `fetch` where a test needs to steer it: the clock is an injected `now` down to the runner, the conductor and the sign-in.
- **Secrets stay enclosed.** A credential is kept only in `core/secrets.ts`. It is read only at the point of use (`Secrets.get`: the code that starts a process or signs a request), never kept in a field of another class, never returned by a `status()`, and scrubbed from error text where the error is made. A secret leaves its module as what the job needs (`git_config.resolve()` gives `auth` and `scrub`); `Secrets.redactable()` is the export redactor's one bulk read.
- **An error is a class, not a flag.** Each kind of error has its class (`BrainError` and `Unsupported`, `WorktreeError` and `Unreachable`, `GitHostError` and `HostDown`). No `true/false` passed to a constructor to say whether the error is worth a retry.
- **Values do not change.** Data types use `readonly`; state that changes lives inside the class that keeps it and is not exposed.

## 4. Clean code

- A function does one thing. A function longer than a screen, with several exits that look alike, is split (already split this way: `ship` and `push`).
- No duplication: the same shape of logic in two places becomes one function.
- No second convention. `repo.gitRun` exists for git queries, so it is used; a runner of another kind says why in its JSDoc.
- Nothing written ahead of a need: no optional parameter that every caller passes, no field that is both `?` and `| null`.
- A bare boolean argument at a call (`poll(true)`) becomes an object (`poll({ force: true })`): `classify`, `Toolkit`, `Approvals.watch` and `Inbox.agenda` take options objects. The callbacks a caller lends an agent are one `RunHooks` object, spread into the request; a parameter group passed through several layers is an object, not a field copied by hand at each layer.
- A JSON file the harness keeps is written with `writeJson` (atomic: a temporary file, then a rename), never with a bare `writeFileSync`.
- What Slack's and Discord's clients share (a JSON call that retries once on a 429, a capped download, the reconnect back-off) is `std/web_call.ts`, not a copy in each.
- No dead code, and no `catch {}` that swallows an error without saying why it may be ignored.
- The business layer holds no UI wording: the orchestrator throws or returns data, and `ui/commands` writes the answer.
- A deliberate simplification with a ceiling is marked `// ponytail: <the ceiling>, <when to raise it>`.
- A bug is fixed at its root, in the function every caller goes through, not at each caller.

## 5. Naming

| What | Convention | Example |
| --- | --- | --- |
| Server file | `snake_case.ts`, named after what it holds | `git_config.ts`, `turn_checks.ts` |
| Web file | a component is `PascalCase.tsx`, a pure module `lowercase.ts` | `Sidebar.tsx`, `chats.ts` |
| Class, type | `PascalCase`, a noun; no `Manager`, `Helper`, `Util` | `Shipping`, `Conductor`, `Place` |
| Function, variable | `camelCase`, short, says what it is or does | `fence`, `sealed`, `hostingOn()` |
| Constant | `UPPER_SNAKE` | `WORKTREE_DENIED`, `FEATURE_ID` |
| Field written to disk or sent over the wire | `snake_case` | `read_root`, `poll_interval_s`, `merged_by` |
| State, event | an `UPPER_SNAKE` constant with a `snake_case` value | `WAITING_MERGE: "waiting_merge"` |
| Test | `test_` and one sentence that states one behaviour | `test_a_Lock_is_released_when_its_function_throws` |
| Test file | `<what it tests>.test.ts` | `worktree.test.ts` |

- [habit] One concept, one name. No alias (`type PR = FeaturePR`), and no three words for one thing.
- [habit] No abbreviation the code base does not already use (`wtLocks`). A boolean's name says what is on (`flowsOn()`, `hostingOn()`), not `on()`.
- [rule] Product and feature names never contain "Claude".
- [habit] A command's answer and an error message: English, lower case, no full stop at the end, saying plainly what happened and what to do (`usage: /cancel <feature> [<why>]`, `checks not run: <why>`).

## 6. Comments and JSDoc

- [rule] Everything written is English: code, comments, docstrings and docs.
- [rule] A module opens with a JSDoc that says what the module **is**, in one or two plain sentences. Its line in the map of `CLAUDE.md` comes from that sentence. A header is not a list of features.
- [habit] A comment says **why**. It does not retell the code or the history of a change.
- [habit] The JSDoc of a field or a parameter is short and lower case, and says what a special value means (`null: nothing here to trust`).

## 7. Tests

- [rule] `node:test`, with `FakeBrain`, never the network. A temporary git repo and a bare remote on disk are fine.
- [tool] `tests/support/setup.ts` isolates `LUXEBOTS_HOME`; a test never writes into the real home.
- [rule] A file is named after what it tests; the server's tests are at the root of `tests/`, the web's pure modules' in `tests/ui/`, shared helpers in `tests/support/`.
- [habit] Few tests, each deep (2026-12-06; the suite went from 2126 tests to about 590 with no line or branch of `src/` and `ui/src/` left uncovered). A test is one behaviour a user of the module can see, walked as a scenario: one setup (a repo, a server, a fake transport, a feature) and every step of it asserted, with a comment line per step. A pure function gets one test with a table of cases, each assertion naming its case; the table holds the edges (empty, one, the limit and one past it, CRLF, Vietnamese and emoji, duplicates, ties, the error path). A behaviour two modules share (the chat apps' bridge, the CLI brains) is tested once, looped over them. No subtests; no test of wiring, of source text, of an incidental default, or of "does not throw".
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

- A token, a key or a webhook URL is typed only in the web UI (or given to `luxebots secret set` on stdin); `secretRefusal` (`ui/commands/table.ts`) refuses it in the editor and in the chat apps. A credential is kept only in `core/secrets.ts`'s one file, `<home>/secrets.json`, by a known name of its `KNOWN` table, never in a config file, a key file or the environment, and no module reads one from anywhere else.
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
- One commit is one whole change that passed `check`, `lint` and the tests.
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
- Before a pull request: fetch `origin/main` and merge it into the branch, resolve a conflict by keeping what both sides meant, then run all four checks again.

### Pull requests

- The title is the main commit's line, in the same `type(scope): message` form.
- The body has three parts: **Why** (the problem, with what was observed), **What** (the change, by behaviour), **Verification** (each command that was run with its numbers, and what was **not** checked).
- A pull request that changes behaviour carries the architecture docs, `guide.html` and the diagrams it affects in the same pull request, not later.
- It is merged with a **merge commit** whose title is the pull request's title and its number (`type(scope): message (#N)`) and whose message lists what changed (`gh pr merge N --merge --subject … --body-file …`). No squash: the history keeps each commit.
- No force-push to `main`. A direct push to `main` happens only when the repo's owner decides it, and it must be a fast-forward.

### The commits luxebots makes in a user's repo

These are not this project's own commits. When a feature ships, luxebots commits on the branch `luxebots/<fid>-<4 hex>[-<slug>]` with the first line `feat(<fid>): <the feature's title>` and a body of one line per task (`commitText` in `src/orchestrator/ship.ts`). A push after a fix round is `fix(<fid>): <its first change>` with a line for each change of that push only.

## 12. Before opening a pull request

1. `npm run check`, `npm run lint`, `npm test` and `cd ui && npm run build` are all green.
2. A new module is in `LAYERS`, `CLAUDE.md` and `core.md`.
3. No branch on a variant outside its table; no regex or rule copied into two places.
4. Names: one concept one name, no new abbreviation, a test is a sentence of one behaviour.
5. A new file's JSDoc header says what it is; a comment says why.
6. Every behaviour in the spec has a test, the error path and the restart path included.
7. The architecture docs, `guide.html` and the diagrams are up to date, and in English.
8. No secret in the diff, in a log or in an answer.
9. The commits and the pull request's title are `type(scope): message`; the body has Why, What and Verification.
