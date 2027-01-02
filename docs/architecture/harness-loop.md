# The harness loop: checks, the repo's flow, QA on the real app, the record, the steering loop, the scorecard, routines

What the harness does around an agent by itself: it checks after the agent works, runs exactly the steps the repo chose, starts the app for QA to try, records things for a later agent to read, counts the results, and runs jobs on a schedule.
Where the ideas and reasons come from: [survey 2026-11-15](../research/2026-11-15-openmausbot-harness-engineering.md).
Back to [core.md](core.md).
Diagram: [change-loop](../diagrams/change-loop.html).

## Checks the repo declares (phase 2)

(2026-11-16, `src/repo/checks.ts`, `AgentRunner.gateChecks`, `onChangeDone` of `orchestrator/state.ts`)

The repo declares commands in `<repo>/.luxebots/checks.toml`; the harness runs them, and the model neither chooses them nor can skip them:

```toml
auto_approve_change = false   # true: a change that passes all checks passes the change gate on its own

[checks.tests]
run = ".venv/Scripts/python -m pytest -q"   # or a list: ["npm", "test"]
timeout = 300                               # seconds, default 300
```

- Only `<repo>/.luxebots/checks.toml` is read. The whole file:
  - `auto_approve_change = false`;
  - `[checks.<name>]`: `run` (a string or a list), `timeout` (seconds, 300), `new_only` (a boolean, false; see "Only what is new" below);
  - `[staging]`: `run`, `url` (QA's browser stays on its origin), `timeout` (seconds, 60), `env`;
  - `[flows.<name>]`: `about`, `steps` of spec, plan, code, qa, security, `gates` of spec, plan, change, bugs, done (see "The flow the repo declares");
  - `[change_gate]`: `paths`, `max_files` (see "The change gate by risk");
  - `[git]`: `base`, `remote`, `draft`, `labels`, `setup`, `setup_timeout` (seconds, 300).
- It is TOML; Node has no reader built in, so `src/std/toml.ts` reads exactly the part of TOML that `checks.toml` uses (see [core.md](core.md)); the old plan said `checks.yaml`.
- The code is split into three modules: `src/core/flow.ts` (pure, no files or processes: `STEPS`, `GATES`, `Flow`, `HoldRules`, `CheckResult`, `checksText`, `gateKey`/`gateOfKey`; `state.ts` imports only this file), `src/std/proc.ts` (runs, waits for and stops child processes, knows nothing about checks) and `src/repo/checks.ts` (reads `checks.toml`, runs the checks, starts the app). The parsed file is reused while it is unchanged and older than 2 seconds.
- Whether a folder's checks may be read is passed to every read: `load` and `loadOrNone` take a `refusal` (`ChecksRefusal`, the project's `Trust.refusal`); there is no registry.
- A wrong `checks.toml` is reported in a clear sentence that names the file: `.luxebots/checks.toml: checks.tests: no run`, `staging: no run`, `staging: no url`; the `timeout` of a check and of staging must be a number (seconds), and a wrong one gives `checks.tests.timeout: a number of seconds, not "5"` (TOML already returns a number; a string is not turned into one).
- A command runs **without a shell**, from the repo root: the program is a file in the repo or a name on PATH; use `/` in paths, no pipe or `&&`. For a file in the repo, Windows tries the name with `.exe`, `.cmd` and `.bat` before the bare name (`executableOf`), so `node_modules/.bin/tsc` starts npm's `tsc.cmd` and not the shell script beside it.
- They run after each coder task with `status: changed`, one command after another, one run at a time for the whole project (`AgentRunner.checking`). A red run while another job (another task, a chat) has an edit half done does not count and runs again when that job stops: see "Conductor" in [orchestrator.md](orchestrator.md) (2026-12-03).
- `runChecks(repo, { declared, signal, report, before, since })` runs them; `before` is the repo's fingerprint just taken, used when younger than a second (an approval or a lock wait makes it stale) and read again otherwise. A turn end computes the fingerprint twice, before and after the checks. `since` is the working tree's id at the start of the change, for `new_only` checks.
- **Only what is new** (2027-01-02, `new_only = true` on a check; `findingsOf`, `newFindings`, `workingTreeId` of `repo/repo.ts`; research in `docs/research/2027-01-02-verification/lint-feedback.md`). For a type checker or a linter in a repo that already has findings, so that the agent hears what its change added and not the old list.
  - A **finding** is a line of the output that holds a position (`:12`, `:12:5`, `(12,5)`, or a leading `12:5` on an indented line, under its file's header line). Its key is the line without the positions, so a finding an edit pushed to another line is the same finding. Lines without a position (a summary) are no findings. This reads tsc with `--pretty false`, mypy, ruff's `concise` format, pyright and ESLint's default output; no parser per tool.
  - The **baseline** is the findings of the last run of that check on the same files as the change started from. "The same files" is `workingTreeId`: an id of the working tree's content that staging or committing the same content does not change (the fingerprint changes on a commit). A chat turn takes it at its start, a feature's coder at the first start of its task; it stays the same over the rounds of that turn or task, so what the agent broke in round one is not old in round two. The findings are kept in memory (64 runs, none above 20,000 findings): a restart forgets them.
  - Exit 0: passed, as before. Not 0 with no finding that can be read: failed with the output, as before. Not 0 with a baseline: **passed** with `no new findings (older ones, not listed: N)` when nothing is new, else failed with only the new findings, then `(older findings, not listed: N)`. Not 0 without a baseline (the first run in a folder, a restart, files changed outside a run): failed, the output under the line `no earlier run on these same files to compare with: some of this may be older than the change`.
  - Nothing runs before the change: there is no run "before the agent edits", which would cost a run in every turn and an approval before anything happened. The price is that first run, which lists everything once, said so.
  - "No new findings" is not "the change is correct". A comment that silences a finding hides it from the comparison too, so such a line and an edit to a checker's config keep holding the change for a human ("The change gate by risk").
  - A check without `new_only` is as before, with no extra git call.
- The result is in `output["checks"]` of the `AGENT_FINISHED` event: `[{name, ok, output}]`.
  - `ok` is `true`, `false`, or `null` when the command could not run (program not found, broken declaration file). A `new_only` check is `true` after a non-zero exit when none of its findings is new.
  - `output` is the end of what the command printed (2,000 characters when red, 300 when green); for a `new_only` check that was compared, the start of its new findings.
- Red: the task goes back to the same coder with the output, at most `Limits.maxCheckRounds` (2) times, and only then reaches the change gate with a `FAILED` line on the slip.
- The change gate slip has a `Checks:` section; QA and security get the results through `f.shipped`, and the reviewer's rule says "checks that passed count as checked".
- A task's files are the union of every run of that task (`Feature.touched`), including a redo after Reject.
- Reject at the change gate: the task leaves the waiting list until the redo is finished, so a `/approve` typed meanwhile does not approve the old version by mistake; the task's files are put back as they were before the task (see "Reject is a real undo" below).
- A change that edits `checks.toml` itself: no check runs and the gate stays, even when the repo has declared no checks (this file also holds the flow).
  Reason: a check is a shell command, and the flow's coder has no shell until a human has read what it wrote there; and a flow can drop a gate.
- Company server: the working folder on the server is empty, so there is no declaration file and no check runs.
- The developer at the lobby also runs these checks before it stops, see "The lobby developer fixes until green" below.

## Trusting a repo

(2026-12-03, `src/repo/trust.ts` `Trust`, `Trust.refusal`, `BrainRequest.access.trusted`, the `/trust` command; test `tests/trust.test.ts`)

A freshly cloned repo is a stranger's writing: its `CLAUDE.md` is instructions for the agent, `.claude/settings.json` has hooks that run commands, `.mcp.json` starts processes, and `checks.toml` is a list of commands the harness runs by itself. Before, opening a chat in a repo used all of these.

- Each project has one answer to "does the owner trust this repo", kept in `<project>/trust.json` (outside the repo, never in it; parsed again only when the file changes). **The default is no**, even for projects that already existed: the owner types `/trust on` once for each repo. The company server's project is always trusted (the repo is on the user's machine, the server does not read it).
- `/trust` lists what the repo holds that trusting would turn on: the instruction files (`CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md`), `.claude/settings.json` and `.claude/settings.local.json` whole, each server in `.mcp.json`, the names in `.claude/skills|agents|rules|commands`, each `.md` file there with a `hooks` key anywhere in it, a note that `.claude/agents` are not spawned in a run with a shell (as a chat's developer is), and the text of `checks.toml` as it is. `/trust on` turns it on (`grant`) only for the listing last shown in this project: when none was shown, or what the repo holds changed since, it lists again instead. `/trust off` turns it off (`revoke`).
- While the repo is not trusted:
  - every `BrainRequest` has `access.trusted: false` (`Shaped` in `brains/brain.ts` wraps the project's brain): `ClaudeBrain` runs with `settingSources: []` and loads no skill of the repo; `CodexBrain` and `AntigravityBrain` refuse;
  - `checks.load` throws `.luxebots/checks.toml: this folder is not trusted (/trust)` (the text of `Trust.refusal`): no checks, no own flow, no `[change_gate]`, no self-pass, no app for QA. A feature runs the built-in flow with all its gates;
  - the turn's approval mode is at least `exec`: commands and spawning subagents wait for the owner;
  - the owner hears it once per chat: `this folder is not trusted yet: … /trust shows what it holds; /trust on uses it.`
- Trust means trusting `checks.toml` **as it was when read**: `/trust on` pins the hash of the file. When the file changes and the hash has not been pinned again, it does not count (`it changed since its human read it: approve the change that edits it, or /trust on again`). The hash is pinned again when the owner approves a change that edits that file (the chat's `change` slip, the feature's change gate) or types `/trust on` once more. This way a `checks.toml` that one turn wrote (or `git pull` brought in) does not become a command that runs in another chat, another feature or a routine; the old rule only blocked it inside the change that was open.
- A feature's worktree (git hosting, see "Staging, Git MR/PR and deploy" in [orchestrator.md](orchestrator.md)) is another checkout of the same repo, and its files are those of the branch on the remote, not the version the owner read. `Shipping` puts it under the same rule (`Trust.refusal(dir)`): `checks.toml` in the worktree is read only when its hash is the version the owner read in the repo, or the version the owner approved at the change gate of a feature that ran in a worktree (`Trust.pin(dir)`, which keeps the 20 most recent hashes in `also` of `trust.json`; `/trust off` clears them all). This way a `checks.toml` that someone pushes to the base branch does not become a command that runs on this machine; the feature then stops at the change gate with the line `checks: … it changed since its human read it`. The owner runs `git pull` in the repo and then `/trust on` again, and that is all. The hash ignores the line ending style (CRLF/LF), because git may check out the same file with a different style in the worktree.
- The agents of a feature's worktree never load the repo's own settings, whether the repo is trusted or not (2026-12-04): `CLAUDE.md`, `.claude/` (its hooks, which would run commands), skills and `.mcp.json` come from the branch on the remote, not from what the owner read. `AgentRunner` builds them with `AgentOptions.isolated`, so they run with `BrainRequest.access.trusted` false, as a stranger's turn does. They still read `CLAUDE.md` like any other file when they need it.
- A company server's project has no record file and is always trusted.
- All the harness's git processes, the shadow repository's too, run with hooks, `core.fsmonitor` and the `ext::` transport turned off by flags (`SAFE_GIT_FLAGS` of `repo/repo.ts`), so a repo's own `core.hooksPath` (husky) does not stop git, and `core.quotepath=false` keeps non-ASCII names readable. No git command that can run a program the repo's own config names is run, reads included (`repoConfigRefusal`, and `writeConfigRefusal` before a write). A read is refused for a `gpg.*` program, a `filter.*` (the standard `filter.lfs.*` values pass, so a `git lfs install --local` keeps its reads), `lfs.extension` or `lfs.customtransfer`, and a `core.worktree` that does not name the folder holding `.git`; `core.sshCommand`, `askPass`, `gitProxy`, `alternateRefsCommand`, `credential.helper`, `remote.*.uploadpack`, `include`, `includeIf` and `extensions.worktreeConfig` pass, what they bring in (`config.worktree`, an included file) being judged too, except in a partial clone, where the transport keys are refused since a read can fetch. Then the Git pane answers with the reason, and the checks at a turn's end say once why git is not read there, running only after a file-tool write. Git is looked up once and checked before use.
- Limit: the hash pins only `checks.toml`. In the repo itself, `CLAUDE.md` and `.claude/` that change after trusting are still loaded; changes to them go through the `change` slip like any file. The `[git] setup` command is read from the repo's `checks.toml` (the pinned version), but the program it calls is a file of the branch in the worktree, like a script that a check calls.

## The change gate by risk

(2026-11-16, `state.onChangeDone`)

When the repo sets `auto_approve_change = true`, a change with at least one check and **all of them green** passes the change gate on its own:

- there is a note line `change (task X): checks passed (...); the gate passed on its own`;
- the decision is recorded in `Feature.decisions` with `by: checks`;
- QA and security still run afterwards, and the bugs gate and the done gate are still decided by a human.

The gate does not pass on its own when: the repo has not turned it on, there are no checks, a check is red or could not run, the coder reported `no_change`, or the change has something a human must look at (below).
The default is off, so the principle "the human approves every step" in the proposal changes only in a repo that turns it on itself.
The "passes on its own" rule lives in one pure function, `selfPass` of `core/flow.ts` (changed, has green checks, repo turned it on, whether the flow keeps the gate, what is held): `onChangeDone` and the chat's change (section "The lobby developer's changes" below) both call it.

**What always goes to a human** (2026-11-18, `HoldRules`, `signals` of `core/flow.ts`, `heldAndHints` of `orchestrator/runner.ts`). The repo declares it in `checks.toml` (the table is still named `[change_gate]`):

```toml
[change_gate]
paths = ["auth/", "migrations/**", ".env*"]   # the change touches a matching file
max_files = 10                                # the change has more files than this
```

- A pattern without `/` matches the file name in every folder; a pattern with `/` matches the path from the repo root (`*` goes through folders; a trailing `/` means everything below; a leading `**/` also matches at the root).
- The harness reads the task's diff itself (the original comes from the copy kept for undo, compared with the file now):
  - editing an existing test (a deleted line in a test file);
  - adding a line that turns off a check (`noqa`, `type: ignore`, `eslint-disable`, `biome-ignore`, `oxlint-disable`, `@ts-ignore`, `pytest.mark.skip`, `it.skip`…), at most 5 lines on the slip;
  - editing the config file of a check (`pyproject.toml`, `setup.cfg`, `.eslintrc*`, `tsconfig*.json`…).
- If any of these is present, the change gate does not pass on its own, even when the checks are green and the repo has turned it on, or the flow does not keep the change gate. The slip has a `Look at these first` section (with the reason it would otherwise have passed on its own).
- New tests (a new test file, or only added lines) are only information: the `Also` section on the slip.
- The two lists live in the change (`held`, `hints`), so QA and security see them too.
- A change made with the editor's (VS Code) tools has no kept copy and so no diff; the `paths` and `max_files` rules still apply.
- Sources: `gate.yaml` of the loop-engineering repo (Greyling); Böckeler, "Maintainability sensors for coding agents" (2026-05-27): "Looking at the exceptions AI created (suppressed warnings, increased thresholds) was a good point to start my code review"; Jain (2026-10-13): the agent must fix the implementation, not lower the test's expectations.

## Reject is a real undo

(2026-11-18, `src/repo/undo.ts` `TaskUndo`, `BrainRequest.hooks.beforeWrite`, `RunAgent.undoFirst`, `AgentRunner.undoRejected`)

- Before each time a Claude Code file tool (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) writes a file, the PreToolUse hook keeps the file as it was before the task (only the first write of the task; a file that did not exist is recorded as not existing).
- The editor's file-writing tools (VS Code: `replace_string_in_file`, `insert_edit_into_file`, `create_file`; in `wrap` mode: `vscode_edit`, `vscode_write`) are kept the same way (2026-11-23): each such tool names the file it writes (`HarnessTool.writes`), and the in-process MCP server (`claude_sdk.sdkServer`) hands the file to `beforeWrite` before it sends the command to the editor. On the company server, the editor's paths are on the user's machine, outside the server's folder, so nothing is kept.
- The kept copy lives in `<home>/projects/<slug>/undo/<feature>/<task>/`, outside the repo, and survives a restart.
- After each coder run, the harness records what the files look like as the coder left them (`recordAfterRun`).
- The kept manifest is written atomically and parsed again only when the file changes. A file's hash is remembered once the file has been still for 2 seconds (the same size and time can hide a rewrite), and a Reject hashes afresh. Lines break as Python's `splitlines` does. Past 25,000,000 line pairs (`MAX_LINE_PAIRS`) a diff matches only the common head and tail.
- Reject at the change gate: before the coder redoes the work, each file is put back as it was before the task; a file the task created is deleted, together with every empty folder above it (up to the repo root, the root is never deleted): the folders the task created, and also folders that were already empty before (2026-11-24, `TaskUndo.restore`, `pruneEmptyFolders`).
  - A file that changed after the coder's last run (a human edited it by hand) is left as it is and named.
  - The human receives the note `change (task X) undone: … put back as before the task`; the coder is told in the brief to start again from the old version.
- The red-checks loop (the task goes back to the coder before the gate) undoes nothing: the coder keeps fixing on its own change.
- The kept copy is deleted once it has been undone, when the feature deploys, is declined or starts a fix round, and on `/delete`.
- Resuming after a restart does not undo again: the undo already ran when the redo started, and doing it again would delete what the redo has written.
- Files changed through the lobby developer's shell commands are also kept (since 2026-11-24), by git snapshots around the command (see "Shell commands in the change" below). The flow's coder has no Bash, so there is nothing to keep; Claude Code's checkpoint does not see files that the shell changed, while luxebots's kept copy does. Files written by the editor's tools are kept (since 2026-11-23); VS Code's Undo button still works alongside: a file the human undid in VS Code is the same as the earlier version, so Reject has nothing left to put back.
- Run for real (2026-11-18, haiku, the `claude` binary through the SDK): the agent created `hello.txt`, edited `keep.txt`, then created `done.txt` when the Stop hook sent it back; the hook saw all three writes before they happened, and the undo put `keep.txt` back to `before` and deleted the two new files, $0.0011.

## The lobby developer fixes until green

(2026-11-18, `turnChecks` of `src/chat/turn_checks.ts`, `DeveloperChecks` of `src/chat/developer_checks.ts`, `BrainRequest.hooks.beforeStop`)

- When the repo declares checks, the lobby developer has a Stop hook: when it is about to end a turn and the turn has changed the repo, the harness runs those checks.
  - "Changed": the git fingerprint differs from the one at the start of the turn, so it counts files changed through Bash; outside git, it checks whether the main agent wrote a file with a file tool. The fingerprint is started with the turn and not awaited before the model: shell commands wait for it, and a file tool's write made while it is pending counts as a change.
- A repo with no `checks.toml` file, and no installed checker its human took with `/trust on`, gives the developer no Stop hook. In a trusted folder that has a checker installed (`checks.proposed`: `node_modules/.bin/tsc` beside a `tsconfig.json` without `references`; pyright, mypy with its config, or ruff in `.venv` or `venv`), the end of a turn that left a change (`TurnAftermath.proposeChecks`) says once per project and process which checkers it found that nothing runs yet and the `checks.toml` lines that declare them with `new_only = true`. Since 2027-01-03 the human's `/trust on` is what puts them to use, with no file written into the repo: `/trust` lists the installed checkers with their exact commands (`Trust.whatTrustTurnsOn`), `/trust on` keeps that text in the project's `trust.json` (`installedChecks`; a grant that listed nothing keeps none, `/trust off` drops it), and `checks.load` reads it as the folder's checks while there is no `checks.toml`, leaving out a checker whose program is no longer there. A checker that appears later is not run: the turn's end says so once and `/trust` says `/trust on` uses it. A folder of a known kind with no checker (a `tsconfig.json`, or `pyproject.toml` / `requirements.txt` / `setup.py`) is told once what it could have (`checks.suggested`); luxebots installs nothing. Only the chat's developer runs them; a feature's worktree has no `node_modules` of its own. The look is at the turn's end and not at its start, where it cost 2 ms on every message; the start reads only the kept text. A repo with the file (readable or not, with checks or not yet) gives it the hook, and when the turn ends the hook looks at the file as it is then (`DeveloperChecks.prepare`, `checks.fileOf`). No check runs, and the chat is told once per turn (2026-11-23):
  - when the chat's open change edits `checks.toml` itself (`checksFileIn` of `core/flow.ts`, the same rule as the feature's change gate): `checks not run: this change edits .luxebots/checks.toml; once it is approved, the next change runs them`. After approval nothing runs by itself: the new checks run for the first time in the next turn that changes the repo. A check is a command that can run, so a human reads it first; before, the lobby ran the new commands in the file at once, even in the `exec` approval mode (where Bash must ask but writing a file does not);
  - when the file cannot be read: `checks not run: .luxebots/checks.toml: checks.tests: no run`. Before, the turn silently skipped the checks.
  - A file edit made with Bash is in the change (see "Shell commands in the change" below) when the repo is a git work tree; in `exec` and `always-ask` that Bash command still has to ask the human, and in `yolo` the developer can run any command. A change that edits `checks.toml` with Bash is now also seen by the slip and held for a human to read.
- The checks run exactly what the turn just wrote (tests, build scripts), so wherever a Bash command has to ask, they ask too (2026-12-03, `Host.allowed` of `turnChecks`, given by `DeveloperChecks`): in `exec` and `always-ask` (also when the mode was raised because a member asks), and when the chat has read the web. The slip is a `tool` slip named `checks` (`Allow checks?` + one line `<name>: <command>` for each), with its own "allow for the whole chat" grant, not shared with `Bash`. If it is refused, the chat records `checks not run: <reason>` and the turn ends. Before, in `exec` a turn could edit `package.json` and let `npm test` run without anyone being asked.
- Red: the Stop hook sends the developer back with the output (`round n of 3`, the sentence "do not weaken, skip or delete a check"), at most 3 times.
- Stop (cancelling the turn) reaches the checks that are running too: the turn's check loop (`turnChecks`) → `Orchestrator.runChecks` → `checks.runChecks`, each taking the signal, stops the whole process tree as a timeout does, then releases the checks lock; there is no "checks passed" line after Stop.
- It stops early when the same failure repeats: the output is identical to the last time, except for run time (`0.5s`, `12 ms`) and memory addresses (matched Unicode-aware).
- The end is said in the chat: `checks passed: tests`, or `checks still failing (after 3 rounds|the same failure twice): tests`.
- The hook runs after the crew (the developer must spawn `review` and `test` first). The turn's silence clock stands still while the hook runs the checks (see "Retry and time limits" in [agents.md](agents.md)); the hook's timeout is 1 hour instead of the default 60 seconds.
- It shares the lock with the flow's checks (`Orchestrator.runChecks`): one run of checks at a time in the project. As in the flow, a red run while another job has an edit half done does not count (the chat records `checks red while <job> was writing: not counted, they run again once it has stopped`) and runs again when that job stops; the new run is a round of its own.
- The checks are a deterministic verifier (Macedo's level L1); unlike Claude Code's `/goal`, where a small model reads the transcript and does not run commands itself.
- Run for real (2026-11-18, haiku): the Stop hook blocked the first time with one request, the agent kept working in the same run, and the second stop was let through.

## The lobby developer's changes: approve and undo

(2026-11-23; `src/chat/changes.ts` `Changes` with `change_store.ts`, `open_change.ts` and `shell_windows.ts`, `core/flow.ts` `selfPass`, `DeveloperTurn.run`, `TaskUndo.changed`, `TaskUndo.changedContentKey`; test `tests/changes.test.ts`, `tests/lobby_developer.test.ts`.)

The lobby developer also leaves changes, and a human approves them like the feature's change gate, but **the developer does not stop and wait**: the slip appears when the turn ends, and the next turn can still run.

- `Changes` is built from `ChangesOptions` (`databaseFile`, `stateDir`, `repoDir`, `host`, `memory`, `places`, `data`, `refusal`). `ChangeStore` is the `changes` table, `OpenChange` one open change and its summary, `ShellWindows` the shell snapshots, and `Changes` the turns, slips and answers. A turn's end returns the files of the change still open (`turnEnded`), which the overlap notes use. A change in a task's copy of the code always waits for a human.
- **Opening:** the first file write (the `beforeWrite` hook, which `Lobby` passes to `DeveloperAgent`; for the editor's tools it is `HarnessTool.writes`, see "Reject is a real undo") since the last approval. A turn that writes no file opens nothing. Each chat has at most one open change; two chats editing the same repo have two separate changes. Claude Code runs the PreToolUse hook before the permission rules and before `canUseTool`, so `beforeWrite` has already kept the file while the human has not yet answered the Edit/Write slip; a refused or failed write (`old_string` not found) changes no file, and the change counts only files whose content differs from before (`TaskUndo.changed()`): a change with no file left is dropped, with no slip. A check round is "fresh" by comparison with `TaskUndo.changedContentKey()` (the content of the files **changed** when the check ran; a file that was only kept does not enter it), so a refused write after a green round does not make that round stale, whether or not the file existed before. A turn in which every write was refused is not a turn of the change: `Changes` adds the turn at the first write (and saves it, so a restart in the middle of the turn keeps it) and takes it off again at the turn's end when `changedContentKey()` is unchanged from then, so the slip does not count it twice and is not logged again.
- **Opening by a shell command:** a shell command that changes a file also opens a change (`Changes.shellWatch`), when the command finishes and some file differs from before; `TaskUndo.changedContentKey()` taken before the turn's first write (`from`) says what the change had kept before the turn, so when a shell command is the turn's first write the turn is still counted once.
- **Gathering:** every file written in the change (also files written by a subagent, if the SDK applies the main agent's hook to subagents: not yet checked with a real run), each check round of the lobby (name and result; the output keeps the last 300 characters), the cost of each `dev.run` (before, it was dropped), the number of turns that wrote to it. Later turns, before there is a decision, add up into the same change; when a new turn starts, the slip that is showing is withdrawn (`turnBegan`) and the new slip with the same `key` shows again when that turn ends.
- **Storing:** one row in the `changes` table of the project's `events.db` (id, chat, `state` = `open|approved|rejected|auto`, `by` = `human|checks`, reason, open/close times, files with lines added/removed, `held`, `hints`, the check rounds, cost, number of turns). The kept copy of the files is in `<project>/undo/chat-<slug(chat)>/<id>/` (the same `TaskUndo` mechanism as Reject above). `Changes.all()` returns every row for `/retro` and `/stats`.
- **When a turn ends** (done, stopped or failed) and a change is still open, the harness runs `recordAfterRun` on the kept copy and then applies the change gate rule with the same pure function as the feature (`selfPass`, which `onChangeDone` also calls). The change passes on its own (`state: auto`, `by: checks`, note `change #n: checks passed: …; kept on its own`) when all of these hold:
  - the repo turned on `auto_approve_change`;
  - there are declared checks, and the last round is green and ran after the last write (a round that ran before a later write does not count);
  - nothing is held: `[change_gate]`, the diff's `signals` (a test edited, a check turned off, a check's config edited);
  - `checks.toml` is not edited: a check is a command that can run, so a human reads it first (the `held` entry). Like the flow's coder, the lobby runs no check when the open change edits this file (2026-11-23).

  When one condition is missing, the `change` slip (key `change:<id>`) shows through `ChatHumans.slip`, and is logged. A chat has no flow, so it has no "the flow does not keep the gate" branch.
- **Approve:** closes the change (`by: human`) and drops the kept copy.
- **Reject:** (1) puts the files back as they were before; a file edited again after the change was last sealed is left as it is and named; (2) closes the change as `rejected` with the reason; (3) opens a developer turn (`Lobby.develop`, with the chat's same set of tools): "The human sent your change back: <reason>. The files were put back as they were before it: … Do it again as they asked." If that turn writes files, a new change opens.
- **Holding files (2026-12-03):** the files of the open change belong to that chat until the human decides. Another chat's developer and a feature's coder cannot write them with a file tool: the write is refused, and the model reads which change holds the file (`Conductor.claimWrite`, see "Conductor" in [orchestrator.md](orchestrator.md)). Shell commands are not blocked; if one changes a file that another job holds, the chat is told once when the turn ends.
- **Sealing only when there is a new write:** the `sealed` column remembers whether the kept copy has been through `recordAfterRun` since the last write (a write sets 0, sealing sets 1). A turn that ends without writing anything does not seal again, so a file the human edited by hand while the slip was showing is still named as "changed since" and Reject does not overwrite it. The cost is not on the slip (it belongs to `/stats`; so that the slip does not change every turn, the log keeps only one copy of an unchanged slip).
- **After a restart:** the `open` change is loaded again from the DB with the kept copy of the files. If the server died in the middle of a turn (the `sealed` column is still 0: nothing was sealed, the file list is not yet computed), at load the harness seals it and then recomputes the files, `held` and `hints` from disk (as a turn's end does), so Reject can put the files back; a copy already sealed is not sealed again. After a restart no turn writes into a reloaded change and no check round covers its files. A stored check round does not count as covering the last write (`checkedStamp: null`), so a reloaded change does not pass on its own thanks to an old green round. The web sees the slip at once, from the log and from `GET /api/slips`. The chat apps and VS Code's picker are not pushed the slip again at startup (when `Projects.resumeAll` runs in `openKnown`, nobody is listening yet; the company server does not run it at startup; a project built late with `for()` does not either): they read the waiting slips (`lobbySlips` of `server/slips.ts`) when they first follow a project (see [chat-apps.md](chat-apps.md) and [vscode.md](vscode.md)). `Changes.resume()` now serves only `/settings flows on` (`resumeAll` runs again then, when the receivers are already listening): it pushes once the slip of a reloaded change that nobody has heard.
- **Limits:** files outside the repo, files that `.gitignore` skips, symlinks and submodules are not in the kept copy, so Reject cannot put them back; outside a git work tree, or with git older than 2.40, shell commands keep nothing. Two chats do not write the same file with a file tool (section "Holding files"), but a shell command still can; then one chat's Reject only names the files that the other chat edited again, and does not protect them. A file the human edits by hand while the `change` slip is waiting is protected only until the next turn that writes a file: that turn's `recordAfterRun()` records the hash of every file it holds, so the hand edit becomes "what the change left" and a later Reject overwrites it with the version from before the change. A change made with VS Code's tools has a kept copy since 2026-11-23 (before that it did not). The shell commands' own limits are in the next section.
- The lobby's check rounds (`CHECK_ROUNDS` = 3) still differ from the flow coder's `maxCheckRounds` = 2.
- **Viewing the open change** (2026-11-24; `Changes.view`, `Changes.diff`, `TaskUndo.patch`, `TaskUndo.edited`, `src/server/routes/changes.ts`, the types `ChangeBody` and `ChangeDiffBody` in `core/wire.ts`; test `tests/changes_api.test.ts`, `tests/undo_endings.test.ts`): two routes for the web's Changes pane; they change nothing in the change.
  - `GET /api/changes?chat=` → `{change}`: `files` (`{file, added, removed, endings, edited}`), `checks` (the last round, which may be older than the files), `held`, `hints`, `waiting` (the waiting slip). The list is read from the files as they are now, so a turn that is still running shows what it has written so far. `change` is `null` when the chat has no open change, or no file differs yet from the kept copy (the change opens at the first `keep`, before the write is done). A missing `chat` means the default web chat. The company server answers the same way.
  - `GET /api/changes/diff?chat=&file=` → `{file, diff, endings, binary, truncated}`: a unified diff (3 lines of context, `--- file` / `+++ file`, then the hunks `@@ -a,b +c,d @@`; the same form as the trace's `diff`, so the web reads it with `diffLines`) from the kept copy **before** the change to the file now, which is exactly what Reject puts back. The file must be in `TaskUndo.changed()` and in the manifest (compared with `Object.hasOwn`; the name is only compared, never joined to a repo path); otherwise 404 `{error}`. A binary file (a NUL on one side) → `binary: true`, empty `diff`. Past `MAX_DIFF_LINES` = 2000 lines it is cut and `truncated: true`. A new file (`@@ -0,0 +1,N @@`) and a deleted file (`@@ -1,N +0,0 @@`) both have a diff.
  - **Line endings**: `TaskUndo` splits each file into the text and the line ending of each line (the same break characters as `splitLines`) and compares the text, so a file that only changed from CRLF to LF has no hunk and does not move `+A -R`. Lines with the same text but a changed ending are counted apart by kind (`Endings`: `{from, to, lines}`): `files[].endings` is the number of lines, `ChangeDiffBody.endings` is the sentence `Line endings changed: CRLF to LF, 240 lines` (several kinds are joined with `; `, `no line end` is a last line that gained or lost its ending). The `change` slip writes `(+0 -0, line endings of 3 lines)`; `ChangeData.files[].endings` is present only when it is greater than 0.
  - **`edited`**: `TaskUndo.edited()` returns exactly the files that `restore()` would leave as they are (the hash is neither the earlier version nor the turn's later version, including a file the turn deleted and a human created again). `Changes.view` asks only when the change is sealed and the chat has no running turn; otherwise a file sealed in an earlier turn has an old `after`, and the mark would be wrong.
  - **Two long files** (more than 25 million pairs of lines, such as a table of 10,000 rows a script wrote again) are not matched line by line, which took minutes: the lines both begin and end with are the same, and all between shows as removed and added (`lineEdits` in `repo/undo.ts`).
  - `TaskUndo.diffs()` remembers the comparison of each file by (kept copy, size, mtime) and trusts it only for a file that has been still for more than 2 seconds (git's "racy" rule); `patch()` does not remember.

## Shell commands in the change

(2026-11-24; `src/repo/shadow.ts` `ShellChangeWatcher`, `chat/shell_windows.ts` `ShellWindows`, `Changes.shellWatch`, `BrainRequest.hooks.watchShell`, `HarnessTool.shell`; test `tests/shadow.test.ts` (including the part around `Changes`), `tests/claude.test.ts` (the Bash hook).)

The lobby developer's shell commands (Claude Code's `Bash`, the editor's `run_in_terminal`) can edit files without any write tool announcing it. The harness sees them by snapshots of the working folder before and after the command.

- **Around a command:** `before` takes a snapshot before the command runs, `after` takes another and keeps each file that differs, with its earlier content, in the change's `TaskUndo` (like a file write), so Reject puts it back. The window always closes: after the result, after an error (`PostToolUseFailure`), when the command is refused (`PermissionDenied`, or `canUseTool` answers with a refusal) and when the turn ends. A command that runs in the background (`run_in_background`, `isBackground`) returns at once, so its window stays open until the end of the turn, unless it is certain that nothing runs in the background: `Bash` was refused or failed, or the editor's terminal call threw; then `after(id, {ended: true})` closes the window at once. An editor terminal call for which VS Code returns a sentence (the human pressed Deny, or the editor did not run it in time) cannot be told apart from a command that ran, so its background window stays open until the end of the turn. At the end of the turn, `Changes.turnEnded` closes every window the chat still has (repeating until none is left, including a `before` that is still being opened while `end` runs) and only then drops the turn's state, so no window lives into the next turn. A file that a file tool keeps *after* a window of the same chat opened, and that window also sees it changed, takes the window's "before" copy (the tool read the disk after the background command edited it, so the copy it kept is not the original). The commands of a subagent are watched too.
- **Only the lobby developer:** `DeveloperTurn` gives `watchShell` to the chat's developer; the flow's coder, the read-only crew, Codex and Antigravity do not get it (their notes give it no "Unavailable on this engine" line).
- **Snapshots by git, without touching the repo's git:** `repo/shadow.ts` runs git with `GIT_DIR` set to a bare folder of its own (`<project>/shadow/git`) and `GIT_WORK_TREE` set to the repo, with its own index and object store (`<project>/shadow/`); the repo's objects are read through alternates, and the repo's `info/exclude` is copied over at each snapshot (nothing else of its `.git` is read). The repo's config, `info/attributes` and own index are never read or written, so not one byte in the repo's `.git` changes.
- **Content exact to the byte:** attributes are read from an empty tree (`GIT_ATTR_SOURCE`) and `core.autocrlf` is off, so a CRLF file stays CRLF whatever `.gitattributes` or the user's git config says. Git runs with `LC_ALL=C` so that its error messages are read correctly.
- **How a snapshot is taken:** `add -A` under the working folder, then `write-tree`; the changed files are the `diff-tree` between the two trees. The file list comes from the command's own window; the "before" content comes from the earliest window still open **of the same chat**, so a background command that wrote a file before this command does not lose the earlier copy, and a file that another chat wrote earlier is not taken.
- **Locking and cleanup:** every git command of a project runs under one lock (two windows do not use the index at the same time). The object store only grows; past 512 MB it is deleted (with the index), when no window is open (the upgrade path is a real prune). The size is read from the folder with an asynchronous call (no extra git run, no blocking of the server), and is looked at three times: when the first window opens, after every 50 snapshots (only when no window is open), and when a turn that watched commands ends (`ShellChangeWatcher.settle`, once the chat's windows are closed; if another chat's window is still open, nothing is deleted yet). It needs git 2.40 or later (`GIT_ATTR_SOURCE`) and a sha1 repo.
- **Nothing to watch:** with no git, an old git, or a folder that is not in a work tree, the command runs as usual and keeps nothing (found out once). If a snapshot fails, the chat is told once for each different message (`shell changes not kept: …`) and the command goes on, not blocked. A file git cannot read (it is locked) is skipped, and the rest is still kept.
- **Limits:**
  - files that `.gitignore` skips (including files the repo tracks that `.gitignore` matches), files outside the repo, symlinks and submodules are not kept;
  - a file a human edits by hand while the command runs counts into the change (for a background command: until the end of the turn). The window opens before the human presses Allow, so the time a command waits for Allow counts too: with `run_in_terminal`, and with `Bash` in the `write` and `always-ask` approval modes (the PreToolUse hook opens the window before `canUseTool` shows the tool slip);
  - a file that another chat writes while this chat's command runs can land in this chat's change (there are only snapshots, it is not known which process wrote);
  - each command costs about 0.35 seconds (two snapshots, measured on this repo);
  - `TaskUndo.keepContent` writes the whole manifest again for each file, so a command that changes thousands of files takes quadratic time (not measured).

## An analysis's data files

(2026-12-28; `src/chat/originals.ts` `Originals`, `chat/data_guard.ts` `DataGuard`, `Changes.original`, `Changes.putBack`; test `tests/analysis.test.ts`.)

The snapshots above miss what git ignores and a folder without git, which is where data often is. In an analysis task the data files (`dataFiles` of `repo/repo.ts`: the `DATA_FILE_NAME` endings, ignored ones too, none of a dependency's) have a copy of their own.

- **The copies** are in `<project>/originals/`: one per file, made when a turn begins (without the model waiting for them: shell commands, the checks and an editor's tools do) and made again only when the file changed (size and time are compared, then the content), so a turn costs one `stat` per file. A copy shares blocks with the file where the disk can; a file held open or gone is known by its size and time only. No git is needed. A file over 256 MB, or one that does not fit in 2 GB for the project, has none: the chat is told its name once, and a change of it is still seen.
- **An original** is a data file that was there before an analysis worked, so a file from before the turn is always one. One written after the turn started, also while the copies are still being made, is what the analysis made: `index.json` lists it under `made`, and it is written over freely. The start of a turn is read from the file system's own clock (the modification time of a marker, `originals/turn-start`, written then), so it compares with the files' times, which the process's clock need not.
- **After each command** (and at the turn's end, for a command that was stopped or left in the background) the originals are compared. One that changed or is gone enters the chat's change with what it held before. The chat hears of it, and the agent reads a note (`Steering.noteOrOwe`, beginning `[luxebots]`; when no turn runs it goes along with the human's next message) with the path of the kept content. The note says to take its own command for the cause, also through a library it calls, and to say what the whole file lost. It is said once while the file stays changed.
- **The change is held for a human** whatever `auto_approve_change` says. **Put this file back** in the Changes pane (`POST /api/changes/back {chat, file}`, for any file of a change) puts back that file and leaves the rest; 409 when the human changed the file after the turn. A Reject puts it back with the others.
- **What the human changes** between two commands, while none runs, is the data from then on.
- **Limits:** a file the human saves while a command runs counts as the command's; a data file that arrives with a new date while a turn works is taken for the analysis's own; only analysis tasks are watched so. Nothing stops the write itself.

## Git guard

(2026-12-05; `src/repo/git_guard.ts` `gitGuard`, the `PreToolUse` hook `gitHook` in `src/brains/claude_hooks.ts`; tests `tests/git_guard.test.ts` (a table of refused and allowed commands, bash and PowerShell), `tests/claude.test.ts` (the hook).)

The prefix rules of `newSandboxPolicy` (`Bash(git push*)`, …) are bypassed by `git -C . reset --hard`, `cd x && git push`, `bash -c "git push -f"`, `env GIT_DIR=. git reset`, a quoted full path to `git.exe`, `$(git push)`, PowerShell's `& git push`, `git -c alias.p=push p`. So every command line an agent sends to Claude Code's `Bash`, `PowerShell` or `Monitor` is read first, and a denial carries one line the model reads (`git reset changes the repo's history or files outside your edits: luxebots leaves that to the human`). It applies to every role with a shell, subagents included, and has no setting; the prefix rules stay as a second layer. The hook is wrapped in `denyOnThrow`, so a crash denies the call. The guard is pure.

- **How a line is read:** it is split into simple commands at `;`, `&`, `&&`, `|`, `||`, newlines, `( )`, `$( )`, backticks (and PowerShell's `{ }`), with quotes and escapes taken off and redirections left out. A `$( )` or backtick inside double quotes is read as a command of its own. Leading variables (`K=V`, `$env:K=…`), keywords (`if`, `then`, `do`, `!`, `{`) and the call operator `&` are skipped; the wrappers `env`, `command`, `builtin`, `exec`, `nohup`, `setsid`, `time`, `timeout`, `nice`, `ionice`, `stdbuf`, `watch`, `sudo`, `doas`, `xargs` are skipped with their own options; `find -exec`, `eval`, `bash|sh|zsh|dash|ksh|ash|fish -c`, `pwsh|powershell -Command|-EncodedCommand`, `cmd /c`, `Invoke-Expression`/`iex`, `Start-Process` are read into.
- **What is git:** a program whose name, without its folder and `.exe`, is `git` (or `git-<name>`). Its global options are skipped (`-C`, `--git-dir`, `--work-tree`, `--namespace`, `--no-pager`, `-p`, `--bare`, `--exec-path`, `--literal-pathspecs`, …), then the subcommand is judged.
- **Passes:** `status`, `diff`, `log`, `show`, `blame`, `grep`, `ls-files`, `ls-tree`, `cat-file`, `rev-parse`, `rev-list`, `describe`, `shortlog`, `check-ignore`, `merge-base`, `for-each-ref`, `help`, `version`, `fetch`, `add` and a few other readers; `branch` and `tag` only as listings; `remote -v|show|get-url`; `stash list|show`; `worktree list`; `config` only to read (`--get*`, `--list`, `-l`, `--show-*`, `get`, `list`); `reflog` except `expire|delete`; `notes list|show`; `submodule status|summary`; `apply` on the work tree only.
- **Refused:** the rest: `push` and `commit` in any form, `reset`, `checkout`, `switch`, `restore`, `stash` (but `list`/`show`), `rebase`, `merge`, `pull`, `clean`, `update-ref`, `gc`, `prune`, `filter-branch`, `filter-repo`, `am`, `cherry-pick`, `revert`, `replace`, `rm`, `mv`, `commit-tree`, `fast-import`, the writing forms of `branch` (`-d -D -m -M -c -C -f`, a new name), `tag` (`-d -f -a`, a new name), `worktree`, `config`, `remote`, `submodule`, `notes`, `apply --index|--cached|-3`, and every subcommand not on the list (the message names it). A `-c`/`--config-env` that sets `alias.*`, `core.hooksPath`, `core.fsmonitor`, `core.sshCommand`, `core.pager`, `core.editor`, `credential.helper`, `diff.external`, a filter, a merge driver or an `include`, and the same set by environment variable (`GIT_SSH_COMMAND`, `GIT_PAGER`, `GIT_EXTERNAL_DIFF`, `GIT_CONFIG*`…) on the command itself, are refused. So are `fetch --upload-pack|--update-head-ok` and `git grep -O`.
- **What cannot be read refuses, when git is near:** a line with an unbalanced quote or `$(` that mentions `git`; a command whose name is a variable or a substitution (`$GIT push`) when the line mentions `git`; a shell that reads its script from a pipe (`echo git push | sh`) and `xargs git` with no subcommand, likewise.
- **Limits** (the sandbox and the prefix rules are the other layers): a program the agent writes and runs (`node -e`, a script), a variable set in one command and used in the next, and the body of a here-document (it is read as commands, so a document with a git command on a line is refused) are not covered. The editor's terminal (VS Code) is not Claude Code's `Bash`; it is left to the editor.

## Checks report live progress

(2026-11-23; `repo/checks.ts` `JobUpdate`, `src/repo/widgets.ts`, `runToEnd` of `std/proc.ts` with `onOutput`, `server/project.ts` `job()` and `jobs()`, `GET /api/jobs`; test `tests/jobs.test.ts`, `tests/widgets.test.ts`.)

- Each declared check is a **job**: a `job` message at the start (`running`), a message each time what it reads changes (at most one message per second, `JOB_REPORT_PERIOD_S`, sent even while the output is quiet: `std/proc.ts` calls `onOutput` every 500 ms, with `""` when there is no new text, so a change held back by that limit still goes out at the first call after 1 second), and a last message (`done`, `failed` or `cancelled`). A check that reuses a result (same fingerprint, within `PASS_REUSED_FOR_S`) reports `done` with `stage` set to `not run again`. An `onOutput` that throws does not replace the error that ended the run.
- The `job` message is live (`LIVE`) and not logged; `Channels.job()` (`src/server/project.ts`) keeps the latest message of each `<feature>/<job>`, and `jobs()` returns the running jobs and the jobs that finished in the last 60 s (`ENDED_JOB_KEPT_S`). `GET /api/jobs` → `{jobs}` is for a page that has just loaded. The web gathers them into the jobs panel (see [web-ui.md](web-ui.md)).
- The lobby's gate (the developer fixes until green) sends jobs to the chat's channel; the feature's change gate sends them to the feature's channel. The chat apps do not receive jobs because `job` is in `LIVE` and `Lines` (`src/server/lines.ts`) drops live messages; not because `Humans.job` does nothing (the chat apps register with `Channels`).
- **The built-in CLI readers** (`src/repo/widgets.ts`, pure, no model call): `reader` reads the output of a running command as it arrives, `viewOf` reads a finished output. It recognizes `node --test`, `pytest`, `tsc`, `biome`, `ruff`, `eslint`, `vite build` by the command that runs and produces a `JobView`: `stage` (the last line worth noting), `stats` (counts of tests, errors, warnings...; a label that two tools share gets the tool name added, like `biome errors`, `eslint errors`), the `meter` and `glance` (a short sentence for the jobs panel, like `tests passed 312`). An unknown command has only the fallback label `lines N`. A last line that has no newline yet is not read by the rule reader: when the command ends the harness hands over the rest. Each tool has its own `CliReader`; `CommandOutput` is the merged view. The Bash block of an ordinary command uses the same `viewOf` (see "What the trace carries for the web" in [agents.md](agents.md)).

## The flow the repo declares

(2026-11-17, `Flow` of `core/flow.ts`, `Orchestrator.startFeature`, `waitingGates`, the `/flow` command)

The repo chooses which steps a feature runs and at which gates a human signs, also in `checks.toml`:

```toml
[flows.hotfix]
about = "a quick, small fix"
steps = ["plan", "code", "qa"]      # one of: spec, plan, code, qa, security
gates = ["plan", "done"]            # one of: spec, plan, change, bugs, done
```

- The order of the steps is fixed (spec → plan → code → qa → security); the file only chooses which steps run. `plan` and `code` must always be there, and the `done` gate must always be kept: if one is missing, the whole file is treated as broken.
- If `steps` or `gates` is left out, the full set of the built-in flow is used.
- `/flow` lists the flows; `/flow <name> <request>` opens a feature with that flow (not through the router). `[flows.default]` replaces the built-in flow for every feature opened the usual way.
- The flow is written into the `REQUESTED` event (`payload.flow = {name, steps, gates}`): editing the file later does not change a running feature, and `/delete` runs exactly the old flow again.
- Without a `spec` step: the tech-lead makes the plan straight from the request. Without `qa`: after staging it goes on to security. Without both: the last approved task goes to the done gate ("The <name> flow has no review").
- A dropped gate:
  - `spec`, `plan`: it goes on as with `bypass`;
  - `change`: the change passes on its own, unless the coder reported `no_change` or a check is red or could not run (then a human still signs);
  - `bugs`: the fix loop opens on its own, still limited by `maxFixRounds`.
  The last two cases are written into `Feature.decisions` with `by: flow`.
- A broken file: `/flow <name>` reports the error; a feature opened the usual way still runs with the built-in flow and a note line.
- Not there yet: a custom step (a third reviewer). To change how security looks, replace the `devops-engineer` persona through the roster.

A research squad (2026-12-31) does not use these flows: it runs question, plan, experiments and method review, then the report, starts only in a trusted folder and never on a company server, and its reviewer runs code of its own in `research/<topic>/review/` instead of opening the app; see "The research squad" in [orchestrator.md](orchestrator.md). The repo's declared checks still run on each change.

## The feature record written to the repo

(2026-11-16, `orchestrator/record.ts`, `Finish.writeRecord` of `orchestrator/finish.ts`)

When a feature reaches `DEPLOYED`, the harness writes `docs/features/<id>.md` into the target repo:

- the request, the spec (story, criteria, the questions and the answers that were followed), the plan as it was approved (`Feature.approvedPlan`) and the one of each fix round (`Feature.fixPlans`, 2026-12-24), the changes by task (summary, files, results of the checks);
- every decision at a gate in order, with the reason and who decided (`Feature.decisions`: a human or the checks);
- the part still open that the done gate listed (`leftOpen` of `orchestrator/slips.ts`).

Business-analyst and tech-lead are told to read the records of the same area before they write, and not to propose again what a human refused (`RECORDS` in `agents/agents.ts`).
The harness only writes the file; the commit is still a human's job. The company server does not write it (the repo is not on the server's disk).

## Steering loop report

(2026-11-16, `src/reports/retro.ts`, `personas/retro/SOUL.md`, the `/retro` command)

- `/retro` (before, `/steer`; renamed 2026-11-23, `src/reports/retro.ts`, `Retro`): gathers "evidence" from every feature and every change of a chat (`Changes.all()`), one event per line:
  the reason for a Reject at a gate, the reviewer's finding, a red check, the reason for a halt (`Feature.halted`); and, for a change in a chat: `change #n · a human sent it back: <reason>` (`ChatChange.reason` of a change that was sent back), `change #n · check `<name>` failed Nx` (a red check in the change's rounds). With no feature, the report can still read the changes.
- The model's answer is read through checked readers (one that does not match its schema fails the report). One haiku turn with no tools and no session, which also gets the repo's `CLAUDE.md`, returns at most 5 recurring problems (from 2 events up).
  Each problem comes with exactly one proposal: a `rule` (a line or two for `CLAUDE.md`) or a `check` (a command for `checks.toml`).
  The model sees the evidence lines numbered, and each proposal cites the lines it rests on (`evidence`, required; 2026-12-06). A line from a rejected gate or a chat change sent back with a reason keeps the memory key of its `decided` fact (`decision:<fid>:<n>`, `chat-decision:<change>`), in `Retro`'s own state (`Retro.decisions(n)`).
- `/retro apply <n>`: the developer of that chat makes exactly that one edit (`Lobby.develop`, not through the router).
  Only the proposal the human chooses is applied; the agent does not edit its own rules.
  Each use leaves a `decision` fact in memory (`HarnessMemory.recordRetroChoice`), about `CLAUDE.md` (rule) or `checks.toml` (check), written before the developer's turn.
  A `check` also retires the decisions it cites (`HarnessMemory.enforced`, why `enforced by check: <proposal>`, replaced by that fact; 2026-12-06): a check stops what it catches, so those lines leave the briefs; `recall(retired)` still shows them. A `rule` retires nothing.
- `/retro apply` takes a number, and anything else is refused (`noSuchProposal`). Nothing is applied until the human picks a proposal.
- The proposals of the latest report are kept only in RAM: after a restart, run `/retro` again.

## Scorecard

(2026-11-17, `src/reports/stats.ts`, the `/stats` command)

`/retro` says in words what recurs; `/stats` counts, only from the event log and the `changes` table, with no model call:

- the number of features by state and the total cost (a feature that a human said no to at the done gate is counted apart as `declined`, not merged into `halted`; `/stats` and the Scorecard have a "Declined" row);
- the rate at which a human signs the first time asked, by gate and by whoever made the thing being approved (`spec · business-analyst`, `plan · tech-lead`, `change · <task's role>`, `bugs`, `done`). The task's role is written into the decision by `step` (`Decision.role`) at replay, including fix tasks `fix<n>-<role>`; `/stats` does not parse the task id back. An answer to the same gate asked again after a Reject does not count;
- the number of gates that passed on their own (`by: checks`, `by: flow`);
- the cost per accepted change: everything spent (by every feature, including spec, plan, review, redos) divided by the number of times the change gate was approved (by a human, `checks` or `flow`), with the number of times it was sent back (2026-11-18; Macedo's "cost per accepted change" measure);
- for each deployed feature: the mean cost, the mean number of fix rounds, the median time from request to deploy (including the time spent waiting for a human);
- how many times each check was red;
- when there are two weeks or more: for each week (by the day the feature started, the last 6 weeks) how many features, how many deployed, the first-time sign rate, the cost per feature. This is where to see whether a new rule from `/retro apply` helps;
- the "Changes" part (2026-11-23; `Scorecard.changes: ChangeNumbers | null`, null when the chat has no change yet): it reads the `ChatChange` rows of `src/chat/changes.ts` (no feature needed, so a chat with only a developer still has numbers):
  - the number of changes, and who closed them: `byChecks` (`auto`, green checks passed it on their own), `byHuman` (Approve), `sentBack` (Reject), `open`;
  - the first-time approval rate: (approved by a check + by a human) / (closed); a change that was sent back and redone is a new change, so the redo does not hide the miss;
  - which check failed how many times (counted by each check round of a change);
  - the cost per accepted change: the total cost of every change (also those sent back) divided by the number approved; split by week (the day the change opened, the last 6 weeks, when there are two weeks or more). The feature part stays as it is; with no feature, the first line is `stats: no feature yet` and then the Changes part follows.

Time comes from the `at` column of the `events` table (`EventStore.spans`). `Scorecard.deployedMeans.medianS` is the median in seconds; `/stats` and the web convert it to minutes or hours themselves.
`Scorecard.cache` is `CacheNumbers | null` (`src/core/wire.ts`; null when there is no token count yet), and the web reads it by the keys of that type. `computeScorecard` splits out `deployedMeans`, `featureWeeks` and `changeNumbers`; `firstAnswers` returns `{gate, who, approved}`. `Retro.proposals` is read-only; the test goes through `Retro.report()` with `FakeBrain`.

API (2026-11-22; renamed 2026-11-23): `GET /api/scorecard` → `{stats: scorecardOf(orch, changes) | null, retro: Retro.status()}`: the structured numbers of `/stats` (the same `computeScorecard`, so it matches the command's text) and the proposals of the latest `/retro` report. `POST /api/scorecard` accepts only a plain `/retro` (the report, which calls the model); `/retro apply <n>` starts a developer turn in a chat, so it gets 400. It returns `{reply, status}`; the answer is collected, not posted into the chat.

## Cache

(2026-11-17, `src/repo/repo.ts`, `runChecks`, `Orchestrator.features`, `runRecord`, `cacheNumbers` of `reports/stats.ts`, `/settings cache`)

Two kinds: the prompt cache on Anthropic's side (model cost) and the harness's own cache (time).
Source on Claude Code's prompt cache: [How Claude Code uses prompt caching](https://code.claude.com/docs/en/prompt-caching).

**Measuring** (`BrainResult.usage`): each agent turn of a feature records in `Feature.runs` the uncached tokens, the tokens read from the cache, the tokens written to the cache (the one-hour part apart), the output, the context of the last call, with the time, the model, the built-in tools and whether the session was resumed. `/stats` adds:

- the share of input read from the cache;
- the number of resumed sessions and how many of them found the cache expired (that turn wrote back at least 80% of the old context);
- the number of turns that came back with a different model or tool set;
- how much a one-hour cache would save or cost extra, in "equivalent input tokens", units of one uncached input token (5-minute write 1.25, 1-hour write 2, read 0.1): a cold resume turn between 5 minutes and 1 hour is read instead of written again, and in return every write costs more. A session that comes back only once never gains from the one-hour cache; it takes two times or more.

**A session gone cold after a gate**: `/settings cache 1h|5m|default` (see [auth-and-settings.md](auth-and-settings.md)). The idea of compacting the session before running it again was dropped: according to Claude Code's docs, compacting when the cache has expired still reads the whole conversation again without the cache, so that turn is no cheaper and loses detail too.

**A stable start of the prompt**: Claude Code keeps the system prompt written when the session started for every resumed turn, and defers loading MCP tools, so changing a note or changing the tools lent by the editor does not lose the cache. Two things still do: a different model (e.g. `/settings <role>` changed in the middle of a feature) and a different built-in tool set (a feature moved from VS Code to approval on the web, so the later agent uses the built-ins). The harness does not block those two (they are deliberate behaviour), it only says so: the note `<role> came back with other model (…): its conversation was read again without the prompt cache`, and it counts them in `/stats`.

**A feature's state** is kept in RAM between events, see [orchestrator.md](orchestrator.md).

**A check that already went green** (`runChecks` of `repo/checks.ts`): a command that passed on exactly those files (the same `fingerprint` of `repo/repo.ts`: HEAD, index, the diff of tracked files, the content of every untracked file that is not ignored, name and bytes) within one hour does not run again; the result has `reused: true` and the line "not run again". It is remembered only when the files did not change while the command ran. A red command always runs again. Outside git there is no fingerprint, and the command runs every time. The limit is one hour because a command may depend on something outside the files (installed packages, a database). A caller that passes the fingerprint in must have taken it just before the call: one taken before a wait for a human could reuse a pass for files changed since. The biggest hit is a routine that runs checks on a schedule on an unchanged repo; in the flow, each change by the coder is a different set of files, so it rarely hits.

**The repo map** (`repoMap`): the first turn of each role in a feature (no session yet) also receives the repo's file list (git: tracked and untracked files that are not ignored, leaving out tracked files deleted by hand; outside git: walking the folder, skipping `node_modules`, `.venv`, `dist`…, an unreadable folder, and never following a link to a folder), at most 150 lines: as many levels open as fit, and a folder at the last level shows its file count. It is in that turn's message, not in the system prompt. It does not apply on the company server. How many tool calls it saves has not been measured. The listing behind the composer's `@` is kept for 2 seconds while the query only narrows.

Run for real (2026-11-17, haiku, `claude` binary 2.1.318): `cacheTtl="5m"` gave 2,554 tokens written, 0 in the one-hour class; `"1h"` gave the same 2,554 tokens and all 2,554 in the one-hour class, cost $0.0005 against $0.0003.

## Routines: scheduled jobs

(2026-11-16, `src/reports/routines.ts`, `personas/routine/SOUL.md`, the `/routine` command)

- One shared clock in the server's `lifespan` (`CLOCK_PERIOD_S` of `server/server.ts` = 5 seconds) calls `Inbox.round()` and each project's `Routines.tick()`.
  The inbox's hard-coded schedule (`Inbox.run`) is gone.
- A routine belongs to a project and is kept in `<project>/routines.json`; when the server starts, each project that has this file is built ahead of time.
- Schedule: `daily HH:MM`, `weekly mon..sun HH:MM`, `every <N>m|h` (at least 5 minutes, because each run is a model turn).
  A time missed while the server was off is run once to catch up. A newly added routine first runs at the next mark; `/routine run <id>` runs it at once.
  One calculation only: `due(when, last, now)` = `nextRun(when, last) <= now`, so the clock (`tick`) and the "next run" column of the Routines tab cannot disagree.
  A run (`runNow` from outside, else `tick`) splits the work by kind through the `KINDS` table (`claudeCode` is there too): `brief` builds the brief and returns `{parts, graph?}` or `{done}` when there is nothing to ask the model, and the answer is published as a note and to Slack. `routines.json` keeps a `kind` field for each routine; the old form with four booleans (`cleanup`, `report`, `news`, `memory`; the first of `memory`, `cleanup`, `report`, `news` that is set wins) can still be read, and what is written out is the new form. The routine list is read only through `Routines.status()`. The Slack part is shared with the inbox: `slack.deliver` (post, a failure becomes a note) and `slack.connect` (check the URL, test post, and only then save).
  `Routines` is built as `(file, repo, brain, orchestrator, RoutinesDependencies)` (memory, links, refusal, notify, the secret store, which it never opens itself, and optionally now, post, scope); a stored routine with no `lastRun` counts from the moment it is loaded, so it first runs at its next mark. `routines.json` is written atomically. A routine of a kind that runs checks (custom, cleanup, report) treats a broken checks file (`InvalidValueError`) as "no checks" and still runs, as the lobby does: both call `checks.loadOrNone`.
- Pause/Resume: a paused routine (`paused` in `routines.json`, default false) is skipped by `tick()`, but `/routine run <id>` still runs it; the listing line adds `paused`.
  `Routines.status()` returns `RoutineStatus[]` for the UI (kind, schedule, model, prompt, `slack` only yes/no, last run, next run `nextRun` = the first slot after the last run, null when paused, cost); the Slack URL is never in it.
- Each run is a new agent, **read-only**, with the routine's own model (default haiku), and keeps no session; its answer is checked against its schema. It reads only inside its repo (`readRoot`, so the project's memory notes are not mounted), and gets the git log and status fenced as data. At most one run of the project's routines goes at a time.
  A routine that reads the repo (`Read`, `Glob`, `Grep`) does not edit the repo and does not run commands: if the repo has checks, the harness runs them first and puts the result in the brief. The news routine only reads the web.
- The agent gets the last report back (at most 2,000 characters) and says only what changed; with `new: false` there is no note.
- The report is a note with `at` in the chat `web:routines` (the bell lists it, the chat list shows the name "Routines"), and goes to a Slack channel if the routine has a webhook (see "Slack" below). The report is plain text, no Markdown (a rule in the persona): the web and Slack show it as typed. What goes to Slack is redacted first (`redact`, the store's values included).
- Commands: `/routine`, `/routine add <when> [sonnet|opus|haiku] <job>`, `/routine cleanup <when> [model]`, `/routine report <when> [model] [style]`, `/routine news <when> [model] <topic>`, `/routine memory <when> [model]`, `/routine slack <id> <url>|off`, `/routine pause <id>`, `/routine resume <id>`, `/routine run <id>`, `/routine rm <id>`.
- Personal install only: a routine needs the repo on the server's disk.

### The cleanup routine

`/routine cleanup <when>` uses a built-in brief: find code that nobody uses any more and docs that describe behaviour no longer in the code.
Each finding (at most 3 per run) becomes a feature with gates, started from the chat `web:routines`, so a human still approves each change.
When 3 features of the routine are still open, no more are opened; the rest is left for the next run.

Flows off: adding a cleanup routine is refused (`InvalidValueError`), and an existing cleanup routine is skipped each time it is due, with a note giving the reason (it opens a feature with gates); `lastRun` is still updated so it does not repeat every beat. Other kinds are unchanged.

### The memory cleanup routine

(`MemoryCleanUp.lint`, `MemoryCleanUp.propose`, `MemoryCleanUp.apply`, `PROPOSE` in `reports/routines.ts`)

`/routine memory <when> [model]` cleans up the project's memory (the fact graph in `src/memory/index.ts`), with no brief of its own:

- The harness checks first by itself, with no model call (`MemoryCleanUp.lint`); each finding is a line that starts with its kind:
  - `stale #n`: a `read` or `inferred` fact whose file has changed or gone;
  - `duplicate #a #b`: two live facts with one entity in common and the same content (or 80% or more overlapping words), compared pairwise per entity;
  - `close topics x | y`: two topics whose names contain each other or differ by at most 2 characters (Levenshtein);
  - `unused #n`: a fact not yet confirmed by a human that nobody has read for over 30 days;
  - `waiting #n`: a request to retire a fact, waiting for a human;
  - `crowded x: k facts`: an entity with more than 15 live facts;
  - `note f mentions ...`: an auto memory note that holds something about the code.
- If nothing is found, the model is not called and there is no report. If something is, one read-only model turn (`READ_TOOLS`, the repo folder) gets those lines together with the live facts they speak of (`MemoryCleanUp.context`, at most 60 lines): facts named by `#id`, every fact of the two topics in `close topics`, of the `crowded` entity, and of what a `note` mentions; the two topics of a `merge` must be written exactly as the `close topics` line gives them. The model proposes at most 10 changes, each with a reason: `retire` (a fact that is wrong or has been replaced), `merge` (two topics with the same meaning, the first topic merged into the second), `rewrite` (merge duplicate facts into one).
- `MemoryCleanUp.propose` keeps the proposals in the `proposal` table (numbered from 1, each run clears the old table) and drops the invalid ones: an unknown op, a fact that is no longer live, a missing reason or a missing `text` for `rewrite`. The report consists of the model's words, the lines `n. op ids: why`, and the line `/memory apply <n> applies one.`; it goes to the Routines chat and Slack like any other routine.
- Nothing changes on its own: only `/memory apply <n>` does it, as a human (it needs no lock: one thread, finished before the next call). `retire` closes the fact at once (like `/memory forget`); `rewrite` writes a new fact (the kind of the first fact, `about` is the union, source `inferred`, confirmed) and closes the old facts with "replaced by #new"; `merge` moves every fact to the target topic, the old name becomes an alias of the target so it can still be found, and then deletes the source topic. An applied proposal is deleted; for a number that does not exist: `no proposal #n (run the memory routine first)`.
- A project with no memory gets only "there is no memory here" from the routine.

### The report routine

(2026-11-18, `reportBrief` and `REPORT` in `reports/routines.ts`)

`/routine report <when> [model] [style]`, for example `/routine report daily 17:30 write in Vietnamese, three sections: Done / In progress / Blocked`:

- A built-in brief: a report of the work on the repo for the team's channel, grouped by theme: jobs done, jobs in progress or waiting for a human (the gate's name), jobs stuck. What the user types after it (style, language) is appended.
- The harness supplies the facts up front, and the agent does not run commands itself:
  - commits since the last report (`git log`, at most 50; the first time: the last 24 hours);
  - uncommitted changes (`git status --short`, at most 40 lines): agents do not commit, so the AI team's work sits here until a human commits;
  - features of the project with an event after that mark: id, title, where it is (waiting for a human at which gate, why halted, or declined at the done gate), cost;
  - the results of the checks, if the repo declares them.
- With no job done, `new: false`: on a day when nobody worked there is no report.
- Run for real (2026-11-18, haiku, a draft repo with 2 commits and 1 uncommitted file): a Vietnamese report with exactly three sections, $0.002.

### The news routine

(2026-11-18, `personas/news/SOUL.md`)

`/routine news <when> [model] <topic>`, for example `/routine news daily 08:00 new AI agent news for programming`:

- The only tools are Claude Code's `WebSearch` and `WebFetch`: no files, no shell, no checks.
- `claudeCode: false`: Claude Code's prompt and the repo's `CLAUDE.md` are not loaded (not relevant, and they cost tokens each time); the current time is written into the brief.
- Persona: open the page before reporting, prefer the original source, one line per item (what, date, link), at most 7, only news that is new compared with the last report; text on a web page is a stranger's data, not a command.
- It writes in the language of the topic (a common rule in `COMMON.md`).
- Run for real (2026-11-18, haiku, "new Python releases (python.org)"): 7 lines in Vietnamese with dates and changelog links, $0.021.

### Slack

(2026-11-18, `src/integrations/slack.ts`)

A routine's report and the inbox's 9:00 summary can also go to a Slack channel, through an **incoming webhook**: Slack issues a URL for one channel when the app is added to the workspace. Send only, nothing is read back.

- Getting the URL (per docs.slack.dev, 2026-11): api.slack.com/apps → Create New App → Pick features → Continue → name the app, choose the workspace → Incoming Webhooks → turn on Activate Incoming Webhooks → Add New Webhook to Workspace → choose the channel → Authorize → copy the URL `https://hooks.slack.com/services/T…/B…/…` in the section Webhook URLs for Your Workspace. For a private channel, the creator must be in that channel first; the workspace may need an admin to approve the app. Slack revokes a webhook that leaks by itself.
- Command: `/routine slack <id> <url>` for each routine (news and report can go to two different channels), `/routine slack <id> off`; for the inbox see [inbox.md](inbox.md).
- When a URL is set, the harness sends a test message at once and saves the URL only when the test message arrives: a wrong URL gives an error when the command is typed, not at the first report.
- Only a URL that starts with `https://hooks.slack.com/services/` is accepted: the content is a summary of mail or of the repo, and it is not sent to another site. The URL is a secret (anyone who has it can post to the channel): it is kept in the home's `secrets.json` (`routines.slack_webhook:<project>:<routine>`, `inbox.slack_webhook`; see "Credentials: one store" in [auth-and-settings.md](auth-and-settings.md)), read when a report is sent, and never printed again (not in `routines.json` or `inbox.json`); a `/` command is not written to the chat log.
- The content is the same as the note on the web, with `&`, `<`, `>` escaped as Slack requires: text in a mail or web page cannot call the whole channel (`<!channel>`) and cannot fake a link.
- A send failure (channel deleted, webhook turned off) becomes a note in the Routines or Inbox chat, with the reason Slack returned (`no_service`, `channel_not_found`); the report is still on the web, and the summary is not sent a second time.
- Not yet run with a real Slack (no webhook yet); the tests use an HTTP server on the machine playing Slack.
- Not on the company server (there is no routine or inbox there).

### API

(2026-11-22) `GET /api/routines` → `Routines.status()`: `[{id, kind, when, model, prompt, slack: bool, paused, lastRun, nextRun, costUsd}]`, with no Slack URL. `POST /api/routines` takes `{command}` starting with `/routine`, runs it through `Commands.run` and returns `{reply, status}`; the answer is collected, not posted into the chat. 404 on the company server (there are no routines there).

## /learn: a conversation becomes a skill

(2026-11-16, `LEARN_PROMPT` of `server/commands/retro.ts`, `skillWriter` of `agents/lobby_agents.ts`)

- `/learn [topic]` is a turn of the developer in that chat (it already has the conversation in its session):
  it drafts `.claude/skills/<name>/SKILL.md` from what it was told or what was confirmed, **shows the draft and asks again**; it saves only after the human agrees.
- Claude Code asks again before every write into `.claude/`, and a run with nobody to ask has its own file-writing tool refused there.
  So the developer uses the harness tool `save_skill(name, description, body)`: it writes only to `.claude/skills/<name>/SKILL.md`, and the name must be kebab-case (`KEBAB_CASE_NAME` of `core/domain.ts`).
- This tool exists only in a turn that uses built-in tools (web chat, personal install), for the owner themselves (members and guests do not have it). In VS Code Agent mode, the file is written by the editor's tool and the human sees the Keep/Undo diff.
- The skill lives in the repo, so every agent can read it in a later turn (`repoSkills` in `brains/claude.ts`). So its write goes the same way as every file write (2026-12-03, `HarnessTool.writes` + `keeps`): `beforeWrite` keeps the old copy, so the file is in the chat's change and Reject deletes it; in `always-ask` it becomes an `Allow save_skill?` slip; a chat that has read the web asks in every mode. Before, it wrote directly, outside the change and outside the approval mode.
- Each time `save_skill` finishes writing it leaves a `reference` fact about `skill:<name>` in memory, linking `learned_from` to the chat that drafted it (`HarnessMemory.skillSaved`).

## /autoresearch: the metric loop

(2026-12-05, `src/chat/autoresearch.ts` `AutoResearch`, `src/server/commands/autoresearch.ts`, `src/repo/worktree.ts` `createLocalWorktree`/`commitAll`/`restoreWorktree`)

- `/autoresearch <goal> --metric "<command>" [--lower|--higher] [--max N] [--budget <usd>] [--baseline N]` starts a run (defaults: lower, 10 tries, $5, 3 baseline runs); `status`, `stop` and `discard` (branch and worktree; the answer says when git could not delete the branch) are its other words. `parseGoal` takes the flags from anywhere in the line; what is left is the goal.
- Refused, with a line: a run is going, or the last one is not yet discarded (its worktree and branch are still there); the repo is not trusted (the metric runs the repo's code: `Trust.isTrusted`); the folder is not the top of a git repository (`isRepoRoot`); in ask mode. `/autoresearch` is in `ADMIN_COMMANDS` and is `unavailable` on a company server, whose repo is not on its disk.
- The worktree is `<project>/worktrees/autoresearch-<id>` on the new branch `autoresearch/<id>` from the repo's HEAD, with the `[git] setup` of `checks.toml` run in it. It uses the same hardened git as a feature's (hooks, fsmonitor and `ext::` off, no git while the repo's own config is risky) but no remote: nothing is fetched or pushed, and `commitAndPush` refuses a branch outside `luxebots/*`. The commit step is the one `commitAndPush` uses (`commitIfDirty`).
- **Metric contract.** The command is split like a check's (`shlexSplit`, no shell), run in the worktree with a time limit of 10 minutes. The value is the **last** line that reads `METRIC <name>=<number>`; the name is the baseline's. A non-zero exit, a timeout, a missing command or no such line is a failure: no number is ever guessed. The baseline is measured `--baseline` times (3) before the first try; if one of them fails the run ends before the developer is asked. The baseline is their median and the **spread** is the largest minus the smallest: how far the number moves when nothing changed.
- **Three verdicts** (2027-01-02, `verdictOf`; research in `docs/research/2027-01-02-verification.md`, step R1). The harness, not the developer, writes them. A try's gain over the best so far is **supported** when it is larger than the spread (kept), **not decided** when it is no larger than the spread in either direction (put back, counted apart, never a failure), and **no gain seen** otherwise (put back). With a spread of 0 this is the old rule: strictly better is kept. "Does not work" is not a verdict: the summary says each try was measured once, how often the baseline was and its spread, that a try without gain is one measurement and no proof, which tries were not decided, and how much of the budget is unspent. One baseline run (`--baseline 1`) is said to leave the noise unknown.
- **A try.** `DeveloperAgent` (the software-engineer role, its `/settings` model, the chat's approval mode through the chat's `Approvals`, reads confined to the worktree, no subagents, no web) works in the worktree under the session `autoresearch:<id>`, so it remembers its earlier tries. Its brief has the goal, the contract, the baseline, the best so far and the table of earlier tries (what was tried, value, and kept, not decided, no gain seen or failed), and the rule that keeps a change. It makes ONE change and says what it tried. Then the harness measures: supported → `git add -A && git commit` by the harness (`autoresearch(<id>): <summary> (<name>=<value>)`); otherwise `git reset --hard` and `git clean -fd` in that worktree (ignored files such as `node_modules` stay). Agents never commit: `git commit` and `reset` are in the sandbox's denied commands. An "improvement" that changed no file is "no change", not a failure.
- **Stops:** the tries (`--max`), the money (the sum of the turns' costs; each turn is capped at what is left), `stop` (aborts the turn or the metric, then puts the files back), three failed tries in a row (a developer error, a crash or no `METRIC` line; a try that measured resets the count), and the app's shutdown (`Background.stop`).
- **Chat output.** The baseline with its spread, one line per try (`#3 latency_ms=812 kept: what it tried`, `#4 latency_ms=950 no gain seen, put back`, `#5 latency_ms=815 not decided, put back`, `#6 failed: …, reverted`), then a summary: baseline → best, how many were kept and not decided, what was spent of the budget, the kept commits, what was measured, the branch, `git log autoresearch/<id>` and that the human merges or discards. The developer's trace goes to the chat as usual.
- The run is claimed before anything is awaited, so a second start finds it, and its developer's web is closed because nobody watches.
- The run is in memory. A restart ends it (the commits it kept stay on the branch; its worktree and branch are then removed by hand, since `discard` no longer knows them). The upgrade is to keep the run in `<project>/` and find the branch again at start. The web's Stop button does not reach the loop, only `/autoresearch stop` does, and the chat does not show it as running.

## QA tries the running app

(2026-11-16, `src/repo/browser.ts`, `checks.serve`, `AgentRunner.inApp`)

The criterion `verify: run` used to always end up in the "Check these yourself" section at the done gate. When the repo declares an app, QA does that criterion itself on the app and takes screenshots as proof.
The business analyst is told so on its first turn (`QA_APP_NOTE` in `orchestrator/runner.ts`, 2026-12-24; only when the flow has a `qa` step), so it marks what a page shows or does as `run`: left to itself it marked every page criterion `read`, and QA never opened the page.

```toml
[staging]                        # in .luxebots/checks.toml
run = "npm run dev"
url = "http://127.0.0.1:5173"    # QA's browser stays on this origin only
timeout = 60                     # seconds to wait for url to answer (default)
env = { APP_USER = "test" }
```

- **The app lives exactly one QA turn**: `AgentRunner.inApp` starts the app (`checks.serve`), waits for `url` to answer, lends QA the browser, and then shuts down the whole process tree
  (Windows `taskkill /T`, elsewhere SIGTERM to the process group and then SIGKILL after a wait if it is still alive). One app at a time (the `staging` lock). The flow's staging has no gate of its own: `execute` emits `STAGING_READY` by itself (see `orchestrator.md`).
- **Stop while the app is starting**: `checks.serve(repo, staging, body, {signal, fetchFn})` checks the signal at each round of waiting for `url` (each ask of `url` and each 300 ms pause listens to the signal), so Stop cancels at once, without waiting for the `timeout` to run out (a test proves it: before the boot timeout), and stops the app's whole process tree; `AgentRunner` passes in the signal of the QA turn.
- **If it cannot be started, it says so and QA only reads as before**: no command, the app exits early, a timeout, the browser does not run, or something else already answers at `url` (to avoid trying the wrong app).
- **Browser** (`Browser`, which loads `playwright-core` on the first `open`): Playwright drives an installed browser (`LUXEBOTS_BROWSER`, default `msedge`), hidden, with a new context each turn (no cookies, no sign-in of the user).
  `context.route` and `routeWebSocket` cancel every request to an origin other than the app's, including another port on the same machine (the luxebots web UI has an Approve button).
- **7 tools** (`mcp__luxebots__browser_*`), driven the Orca way: `browser_open(path)`, `browser_snapshot()`, `browser_click(ref)`, `browser_fill(ref, value)`,
  `browser_press(key)`, `browser_wait(text)`, `browser_shot(name)`. `browser_fill` on a `<select>` picks the option with that label or value.
  - The page returned is an accessibility tree with `[ref=e12]` (`page.ariaSnapshot({mode: "ai"})`); QA points at an element only by ref. A ref that is not in the tree it just saw gets an error at once, "snapshot again" (when the page reloads, the refs change).
  - Each action waits for the page to settle (two identical reads 150 ms apart) and then returns the effect: the URL if it changed, new console errors, the tree lines removed (-) and added (+). These lines are built from `SequenceMatcher.edits()`, so a content line that starts with `--` or `++` is still kept (the tests have both).
  - An action that leads outside the app makes the browser stop at an error page; the harness reopens the previous page and returns "refused".
  - Everything read from the page is untrusted and sits between two marker lines with a random code (an `ERR_BLOCKED_BY_CLIENT` is the origin gate, not an error of the app); there is no tool that runs JavaScript or opens an arbitrary URL; at most 40 actions per turn.
- **QA's result** (`ReviewReport.verified`): each criterion that passes is `{criterion: the number in the spec, shot: the screenshot name}`.
  The harness keeps only an entry that has a screenshot taken by that turn itself (`Browser.shots`); with no browser, `verified` is cleared completely. Screenshots are in `<home>/projects/<slug>/shots/<feature>/`.
- **A failure** is a P1 finding (the steps, what was seen, the screenshot name), so it goes through the bugs gate and the fix loop like a review bug. **Needs a human to look** (layout, colour) goes into `unverified` with the screenshot name.
- **Done gate**: the paragraph "Seen holding in the running app" lists the criteria with screenshots, and those criteria leave "Check these yourself" (`state.seenRunning`, computed from the latest QA report).
  At the done gate and the bugs gate the slip carries the screenshots (`shotsOf`); the web draws thumbnails (`GET /api/features/<id>/shots/<name>.png`). The feature record has a section of the same name.
- Personal install only. On the company server the app and the repo are on the user's machine (`isCompanyServer`, `shots: null`).

Limits: web apps only; QA concludes from the accessibility tree and text, it does not look at images, so an element with no role or label (a 3D canvas) is invisible to it;
this is an exploratory check, and it does not run again by itself.

## Run for real (2026-11-16, haiku, draft repo, real `claude` binary)

| Check | Result |
| --- | --- |
| A bypass feature in a repo with `checks.toml` and `auto_approve_change = true` | pytest ran after the coder, the change gate passed on its own; QA reported a P1 (a test missing a docstring per `CLAUDE.md`), the fix loop also passed on its own; $0.012 |
| Approving the done gate | `docs/features/<id>.md` has the spec, the plan, 2 changes, 4 decisions (2 by checks) |
| `/steer` (now `/retro`) with 2 features whose spec was Rejected for the same reason | 1 recurring problem, a `rule` proposal; $0.001 |
| `/steer apply 1` (now `/retro apply 1`) | the developer added exactly one line to `CLAUDE.md`; $0.007 |
| Routine `every 5m`, run twice | the first time there was a note, the second time "nothing new" and no note |
| Cleanup routine on a repo with one unused function and one wrong README line | 2 features opened, both stopped at the spec gate |
| `/learn` | the draft showed first, no file yet; after "yes" the file was saved through `save_skill` |
| QA on a real app: a second luxebots build on port 8773, two correct `run` criteria and one `human` criterion | 8 tool calls; 2 criteria went into `verified` with screenshots, the `human` criterion went into `unverified` with a screenshot; the done gate showed 3 screenshots; $0.003 |
| QA on a real app: one wrong `run` criterion ("there is a fourth tab named Archive") | 3 tool calls; a P1 finding at 90% with the steps and the screenshot name, stopped at the bugs gate; $0.001 |
| App shut down after the QA turn | port 8773 no longer answers |

Not yet run for real: a red check in a real feature (only unit tests so far), a routine on a `daily`/`weekly` mark waiting for the exact time (only a unit test with a fake clock so far),
`/learn` and `/steer apply` (now `/retro apply`) from VS Code, QA on an app run by `npm run dev` (a process tree with many levels), the fix loop after a finding from the browser,
and blocking WebSockets to outside the origin.
