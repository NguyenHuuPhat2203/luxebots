# Developer pain points and what luxebots could do about them (2027-01-02)

## Method

Three readers each took one kind of source and wrote one file, every figure linked to the page it was read on:

- [`surveys.md`](2027-01-02-developer-pain-points/surveys.md): the large developer surveys and the research on developer time (Stack Overflow 2026, JetBrains 2026, Atlassian and DX 2026, Octoverse 2026, DORA 2025, Microsoft and Google studies).
- [`ai-coding.md`](2027-01-02-developer-pain-points/ai-coding.md): what is measured about coding with assistants and agents (Sonar 2027, Faros 2026, GitClear 2026, METR, and papers on agent sessions and agent pull requests).
- [`tools.md`](2027-01-02-developer-pain-points/tools.md): what the current coding tools ship against each pain and what their own docs and issue trackers say is left undone.

Checked again by hand against the source pages: the JetBrains friction figures, the Stack Overflow 2026 knowledge figures, the Faros April 2026 review figures and the three Atlassian tables used below. The other figures were read by the readers only.

Most sources sell something and rely on self-report; several studies are preprints. The ideas are proposals, not findings. None is built, none is agreed.

## The pains, strongest evidence first

| Pain | Key figure | Source |
| --- | --- | --- |
| Review cannot keep up with what agents write | 76% agree "we generate AI code faster than we can verify it"; median time in review up 441.5% with high AI adoption | [Sonar 2027](https://www.sonarsource.com/developer-survey-report-2027.pdf), [Faros, April 2026](https://www.faros.ai/blog/ai-acceleration-whiplash-takeaways) |
| Reviewing AI output eats the gain | 58% spend more time reviewing AI code; reviews per reviewer per month went from 12.8 to 22.3 in ten months | [JetBrains 2026](https://devecosystem.jetbrains.com/data/en__general__frictions.json), [Atlassian index](https://www.atlassian.com/blog/ai-sdlc-index) |
| Agents say "done" when it is not | 37.24% of 435 sampled work reports held at least one unfaithful claim | [Yang et al.](https://arxiv.org/abs/2611.25760) |
| Agents break explicit instructions | the most common failure, 38.33% of 16,118 episodes; compaction drops "do not" rules about 6 times more than "what to build" | [Tang et al.](https://aclanthology.org/2026.emnlp-main.1011.pdf), [Salle et al.](https://arxiv.org/abs/2610.31778) |
| Finding the context for a task | 75% spend 5 or more hours a week looking for information | [Stack Overflow 2026](https://survey.stackoverflow.co/2026/knowledge/data) |
| Waiting on CI, tests and reviews | 86.5 h CI wait, 86.5 h review wait and 58 h test wait per developer per year, self-reported | [Atlassian index](https://www.atlassian.com/blog/ai-sdlc-index) |
| Losing one's grip on the codebase | 58% are very or extremely concerned that over-reliance erodes understanding | [Sonar 2027](https://www.sonarsource.com/developer-survey-report-2027.pdf) |
| Flaky tests | about 84% of pass-to-fail transitions involved a flaky test (Google, 2016) | [Google Testing Blog](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html) |
| Parallel agents collide | 27.67% of agent pull requests had merge conflicts; 23% of sampled rejected ones were duplicates | [Ogenrwot and Businge](https://arxiv.org/abs/2604.03551), [Ehsani et al.](https://arxiv.org/html/2601.15195) |
| Cost and limits surprise | 39% hit usage limits before completing a task; 34% say cost they cannot estimate limits the autonomy they give | [Wu et al.](https://arxiv.org/html/2611.10058), [SlashData](https://www.slashdata.co/blog/agent-autonomy-pricing-problem) |

## Ideas

Size is a guess: S is days, M is a week or two, L is more.

| # | Idea | Pain it answers | What luxebots would do | Already there | Size |
| --- | --- | --- | --- | --- | --- |
| 1 | A change you can finish reviewing | Review cannot keep up | The change slip orders the files by risk, folds the mechanical edits (renames, formatting, lock files), ties each part to the sentence of the request that asked for it and to the check that ran it, shows the parts no check covers first, and lists what nobody reviewed. | The Changes pane and its diffs; review hints read from a diff (`signals` in `core/flow.ts`); the checks' results | M |
| 2 | Proof beside every claim | "Done" when it is not | When a turn ends, a reader without tools holds each claim of the developer's summary against what the turn's commands printed: "tests pass" links to the run, a claim with no matching command is marked as not backed and goes back once. | The same check for an analyst's numbers (`chat/answer_check.ts`); the turn's checks | S |
| 3 | Rules that are enforced | Broken instructions | A correction or a Reject's reason can become a rule the harness checks (a path not to touch, a command not to run, a pattern not to write). The rules of a project are one visible list, sent again after a compaction, with a count of how often each was broken. | The hooks around every tool call; `/retro`, which already proposes a rule or a check; the memory | M |
| 4 | Reproduce first | Debugging; fixes without proof | A bug task: the developer must first show the bug failing (a test or a command), and only then edits. The slip shows red before and green after. | The checks; QA's browser | S |
| 5 | Flaky, or mine? | Flaky tests; waiting | When a check turns red after an agent's work, the failing test alone runs again on the code as it was before. The slip then says "fails without this change too" or "caused by this change", and an agent is not sent to fix code for the first kind. A history of flaky tests per project. | Checks as live jobs; the rerun of red checks while another job edits (`orchestrator/conductor.ts`) | S |
| 6 | A tour of a change or an area | Finding context; losing one's grip | "Explain this": the path of a call and the flow of the data as a diagram on the Canvas, every box opening its lines; and a map of the repo that marks what agents changed and no human has opened. | Diagrams on the Canvas; the co-change graph (`repo/cochange.ts`); the Files pane | M |
| 7 | Overlap warning between tasks | Parallel agents collide | Before a task starts, and while it works, say that another open task touches the same files or asks for the same thing. One button merges every open copy in a scratch copy and runs the checks on the result. | The conductor does this inside a Squad; tasks' copies and `mix` | M |
| 8 | A forecast, and a clean stop at the limit | Cost and limits | Before a task or a Squad starts, a range of what it will use, from this project's past runs. Near the limit the run finishes its step, writes a hand-over note and goes on after the reset. | The meter and the day's budget; the wait on a quota in a Squad's runner | M |
| 9 | A copy that runs | Environment toil | A first task "make this repo run" that records the working recipe: what to copy into a task's copy (`.env`), what to install, a port of its own. A list of the copies and what each holds on disk. It would also end the case where a `.venv` made in a copy becomes a change of hundreds of files. | `[git] setup` in `checks.toml`; the copies | M |
| 10 | Code intelligence for the agents | Agents search by text | The TypeScript language service (an npm package) answers definitions and references for the agents and puts new type errors on the change slip. Other languages later, each only if it is an npm package. | Nothing | L |
| 11 | An upgrade routine | Dependency upgrades | A routine upgrades one package in a copy, reads the changelog, runs the checks and asks for approval only when green. | Routines (read-only today); the copies | M |

## Proposed order

1. **Ideas 1, 2 and 3 first.** They answer the three pains with the strongest evidence, they are about the human's gate, which is what luxebots is built around, and each reuses a part that exists. Idea 2 is the smallest and makes idea 1 better.
2. **Then 5 and 4**, both small, both about not wasting a turn on the wrong thing.
3. **7, 8 and 9** when several tasks at once become the usual way of working.
4. **6, 10 and 11** are larger or rest on thinner evidence.

## What the tools already ship

Plan first, checkpoints, rules files, worktrees, review of pull requests by a model and app testing by the agent are standard in three or more tools ([`tools.md`](2027-01-02-developer-pain-points/tools.md)). Their own docs say what is left: a review a person can finish, an undo that puts everything back, copies that are ready to run, and a forecast of limits. Ideas 1, 8 and 9 sit in those gaps.

## Left out

- Several accounts for one app (work and personal): much asked for elsewhere, but not a pain of coding.
- Undo to any turn: a Reject already puts a whole change back, shell changes included.
- Anything that needs Docker or an outside service.
