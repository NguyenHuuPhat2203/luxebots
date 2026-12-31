# Research squad

## What it does

Pick Squad, then Research. The team walks five steps, each waiting for you:

1. **Question**: what is asked, the hypotheses, what would count as an answer. You sign it.
2. **Plan**: the experiments, data, baselines, seeds and the budget. You sign it.
3. **Experiments**: each one a script and its results under `research/<topic>/`; the last one writes
   `research/<topic>/report.md`. A change that needs your eye is shown to you as for software.
4. **Method review**: a reviewer runs code of its own (only under `research/<topic>/review/`) to break
   the report's claims. An objection either blocks the claim or weakens it. When one blocks it, you
   choose: **Send back to fix** (all objections are fixed), **Accept as it is** (go to the report, the
   objections are listed as not fixed) or **Reject the work** (the feature ends; say why).
5. **Report**: you sign the reviewed report. It then ships like a software feature.

There is no security step. In the terminal, the chat apps and VS Code the review has approve (send back
to fix) and reject with a reason (the reviewer looks again); `/cancel` ends the work.

A research squad runs commands in your folder without asking: it starts only in a trusted folder
(`/trust on`), never on a company server.

## How it works

- `Feature.squad` (`software` | `research`) comes from the `requested` event; same state machine.
  `SQUAD_STEPS` (`orchestrator/state.ts`): research is `spec, plan, code, qa`. A repo's `checks.toml`
  flow is not applied to research (its steps and gates are about the software team).
- Words and slip data by kind: `SQUAD_SLIPS` (`orchestrator/slips.ts`); gate names for the terminal,
  chat apps and VS Code: `gateName` (`core/flow.ts`); the page: `ui/src/feature_stage.ts` and
  `ui/src/slips.ts`. A research gate slip's data carries `squad: "research"`; the method review's data is
  `MethodReviewData` (`core/wire.ts`).
- Cast: `SQUAD_SEATS` (`agents/agents.ts`): persona folders, run rules, extra tools, subagents, write
  fence. `Roster.persona(role, squad)`: a custom agent that overrides a role still does; the research
  run rules and tools apply to it too.
- Coders and the reviewer get `Bash`, also in a feature's worktree (software agents there have none). The
  git guard hook, the denied commands, the confined reads and the isolated repo settings still apply.
- The reviewer's file tools write only `research/<topic>/review/` (`writeGuard` in `runner.ts`).
- No app and no browser for the research reviewer, and no "declares its app" note for the analyst seat.
- The bugs gate's three answers are the existing approve and reject events, with `output.answer`
  `accept` (approve) or `drop` (reject). Without it they mean what they meant.
- A research bugs round sends back every objection of the report, not only the blocking ones; the gate
  itself is raised only by a blocking one (priority 0-1, confidence 0.8 or more).

## New modules and their layer

None. New persona folders `agents/personas/research/<role>/`. New tests `tests/research_squad.test.ts`,
`tests/ui/research_squad_page.test.ts`.

## Stored data

- Event `requested`: optional `squad: "research"`; absent (every older log, and every software feature)
  means `software`.
- Events `approved`/`rejected` of the bugs gate may carry `output: {answer: "accept" | "drop"}`.

## Not done or left open

- A shell write is not fenced: the reviewer's persona and rules say `review/` only, the fence holds for
  Edit and Write. The same holds for a coder writing outside the worktree from a command.
- Commands of a research feature are not put to a human, whatever `/settings approval` says (feature
  agents never were). Owner's call whether research should ask.
- Files a script writes (results, figures) ship with the branch, but the change slip lists only what was
  written with Edit/Write, and a Reject puts back only those.
- A run silent for 20 minutes is stopped; a long experiment in one command could hit that.
- `/feature` in the terminal and the repo bot always start a software feature.
- Team views name the reviewer "QA" (the role is unchanged).

## BUG?

- Nothing found.
