## Done

- `src/agents/agents.ts`: `Agent`'s settings grouped into `Equipment`, `Restrictions` and `Limits`; `runOnce` split into `requestFor`, `mcpAccess`, `watched` and `waitWhileWorking`; `SPEND_LIMITS` table; `AgentError.cost` readonly and set by the constructor; spec, change and review are read through checked readers; built-in personas are cached (B5, B14, B18, B19, B41, B42, B43). Not split by role family: the file is data plus one template, a split would not remove tangle.
- `src/agents/model_output.ts`: new, the checked readers of a model's structured output (B14).
- `src/agents/lobby_agents.ts`: router verdict read through the readers, `parse` split; router flows and efforts are const tuples (B44, the public `flow` type stays `string`).
- `src/agents/roster.ts`: agent.json checked in small functions; a folder is re-read only when an mtime or size changes; `scan` returns `{ agents, skipped }`; agent.json written with `writeJson` (B6, part of B53).
- `src/reports/retro.ts`: one array of proposals with their decision keys; model answer checked; narrow `Pick<Orchestrator, …>` (B37, B38 in part, B39).
- `src/reports/routines.ts`: each kind's `brief` is a field of `KINDS`; git facts and checks are functions outside the class; `routines.json` written with `writeJson`; a stored routine without `lastRun` counts from load, and the due check is inside the `try`; model answer checked (B7, B14, B30, B33, B34, B39).
- `src/reports/stats.ts`: `compute` and `render` split into small functions; weekly grouping is one push-based function, no quadratic copy or `includes` (B35, B36, stats performance candidate).
- Tests: names, types, no comments. New: a schema mismatch is an `AgentError` with its cost; a routine without `lastRun` runs at its next slot.

Behaviour changes: a structured answer that does not match its schema is now an `AgentError` (with the cost) instead of a `TypeError` or silent garbage. The router still tolerates a missing `featureId`, `approved` or `reason`.

## For the architecture docs

- `agents/agents.ts`: agents are behaviour kinds over a `Brain` (Template Method), roles are data: the persona in `personas/<role>/` (SOUL.md first, then the other files by name). `COMMON.md` is appended after the persona so a copied persona cannot drop it. A department is where the router sends a message; a consultant is a subagent the tech lead may spawn; the crew are the developer's subagents.
- `agents/agents.ts`: every agent is told to think out loud, because a structured-output agent otherwise streams no text. A run is stopped after a long silence or a maximum time; the clock waits while `beforeStop` runs checks and while a call waits for a human. An agent with no role (department, desk) has its own name.
- `agents/agents.ts`: a coder's changed files are the writes it was seen making (failed calls dropped), never its own report. Coders and reviewers have no shell on purpose. Built-in personas are cached for the life of the process.
- `agents/agents.ts`: the coder is told the spec and plan were already approved, because it once stopped at a gate the planner had invented.
- `agents/lobby_agents.ts`: `save_skill` exists because Claude Code refuses an unattended write under `.claude/`; it is a write like a file tool's and something later sessions read. The developer's web access is Claude Code's own tools; an analyst works alone. The desk and the router load no repo settings. The router's lists are Maps because an all-digit feature id would reorder in an object; a misread feature id stays empty so the lobby asks which gate; an unknown department falls back to the first (IT); the router offers only low to high effort.
- `agents/roster.ts`: `<home>/agents/<name>/` holds the persona files and an optional `agent.json` (`role` replaces that role's persona; `description` and `tools` make a consultant; `department` makes a department). One broken `agent.json` costs its own folder only.
- `reports/retro.ts`: nothing is applied until the human picks a proposal; then the chat's developer makes that one edit. Proposals live in this process only.
- `reports/routines.ts`: each run is a fresh agent told its last report; nothing new means no note. A routine cannot change the repo or run a command; `cleanup` only opens gated features, at most three open at a time. Times missed while the server was off count once. The Slack webhook is a secret, kept in the store per project and routine. `routines.json` of older versions kept four booleans, of which memory wins over cleanup, report, news.
- `reports/stats.ts`: cache prices are in units of one uncached input token; a resumed run "expired" when it wrote back at least 80% of what its session held; an hour-long cache helps for gaps of 5 to 60 minutes. Cost per approved change counts everything spent.

## Proposed for shared names

| file | old | new | kind | why |
| --- | --- | --- | --- | --- |
| src/agents/roster.ts | `IT` | `IT_DEPARTMENT` | constant | two letters; the constant is already renamed inside, `export { IT_DEPARTMENT as IT }` is a temporary line to delete |
| src/agents/roster.ts | `persona(): [name, prompt]` | `{ name, prompt }` | method result | no tuples (chat/lobby, orchestrator/runner) |
| src/reports/routines.ts | `splitWhen(): [when, rest]` | `{ when, rest }` | function result | no tuples (server/commands/inbox) |
| src/reports/routines.ts | `RoutinesOptions` | `RoutinesDependencies` | type | it is a dependency bag |
| src/agents/lobby_agents.ts | `Verdict` | `WatchdogVerdict` | type | two verdicts exist (router, watchdog) |
| src/agents/lobby_agents.ts | `RoutingDecision.flow: string` | `"none" \| "start" \| "decide"` | type | tests/lobby.test.ts passes a `string` |
| src/agents/agents.ts | `AgentError.cost`, `AgentOutcome.cost`, `idleS`, `runS` | `costUsd`, `idleSeconds`, `maxRunSeconds` | fields | unit in the name |
| src/reports/stats.ts | `compute`, `render`, `card`, `report` | `computeScorecard`, `renderScorecard`, `scorecardOf`, `scorecardText` | functions | say the thing |
| src/reports/retro.ts | `decisions(text)`, `proposal(text)`, `request(text)` | take `number`, parsed by the command | methods | B38 |

## Needed elsewhere

| file | what | why |
| --- | --- | --- |
| src/core/domain.ts | one `writtenPaths(tool, input)` beside `FILE_WRITERS`, used here and in `brains/claude_hooks.ts` | B9: four readers that differ |
| tests/runner.test.ts | line 219 expects sessions `[null, null, "s2", "s1"]`, gets `s1, s2` | fails the same way on an untouched copy of HEAD |
| CLAUDE.md, docs/architecture/core.md, tests/layers.test.ts | register `agents/model_output` | new module |

## New modules

| path | layer | what it holds |
| --- | --- | --- |
| src/agents/model_output.ts | with `agents/agents` or any inner layer after `std/compat` (it imports only that); it must be before `agents/agents` | checked readers of a model's structured output |

## Not done

- B31 (split `Routines` into `Schedule`, `RoutineFile`, run): only the git and check facts left the class.
- B32 (parse `when` once): left, the stored and wire form is the string.
- B40 (`Secrets` default built inside `Routines`): the composition root is another slice.
- B45 (model ladder sentence built from `ALIASES`): it would change the prompt's wording or need an ordering table.
- B53: the two shared tuples are listed above.
- The watchdog and answer-check parsers keep their lenient local checks: a bad answer there means "nothing to say", not an error.

## Checks

From the checkout root, last run:

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write` and `npx biome lint` on the slice files and `src/agents/model_output.ts`: nothing reported.
- `node tests/support/standards.ts` on the same files: `0 comments, 0 short names`.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts <file>`, one at a time: agents 4, retro 3, roster 3, routines 6, stats 1, status_command 2, ui/agents 1: all pass.
- Earlier, tests of other slices that import these modules: all passed except `runner` (fails on HEAD too, above). `cli`, `autoresearch` and `orchestrator_git` failed or timed out under machine load; on rerun `cli` and `autoresearch` passed, and the `orchestrator_git` case (`failed_ci_and_conflicts`, once `halted` instead of `done_gate`) passed when rerun from a temporary copy of the file. The integrator should watch that one.
