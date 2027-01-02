# What hurts developers: evidence from surveys and research

## Method

Read on 2027-01-02:

- Surveys, newest editions: [Stack Overflow 2026](https://survey.stackoverflow.co/2026) (plus 2025 and 2024 pages for questions 2026 does not ask), [JetBrains Developer Ecosystem 2026](https://devecosystem.jetbrains.com/) and its chart data files, [Atlassian State of Developer Experience 2026](https://www.atlassian.com/teams/software-development/state-of-developer-experience-2026), the [Atlassian AI SDLC Index](https://www.atlassian.com/blog/ai-sdlc-index) (DX data, updated November 2026), [GitHub Octoverse 2026](https://github.blog/news-insights/octoverse/octoverse-commits-pushes-reach-new-highs-in-2026-as-developers-build-with-agents/), [DORA 2025](https://cloud.google.com/blog/products/ai-machine-learning/announcing-the-2025-dora-report).
- Research from Microsoft, Google and universities, linked where used. Several studies are old (2016 to 2019) and are marked with their year.

Not read in full: the DORA 2025 PDF and the Atlassian 2026 report PDF (only their web summaries). Google's technical debt and build latency articles: paywalled, no figure taken.

Order: strongest evidence first. The order is my judgement.

## 1. Finding the context needed to do the task

Developers spend hours looking for information, and often learn the important part too late.

- 75% spend 5 or more hours a week looking for information; 11% spend 20 or more ([Stack Overflow 2026, n=12,006](https://survey.stackoverflow.co/2026/knowledge/data)).
- Barriers: information is incomplete 63.2%, lives in people's heads 60.9%, is outdated 56.5%, is spread across too many tools 53.4% ([same page](https://survey.stackoverflow.co/2026/knowledge/data)).
- Important context is discovered only after starting or finishing a task: very often 12.1%, often 23.4%, sometimes 43.1% ([same page](https://survey.stackoverflow.co/2026/knowledge/data)).
- Context handling is manual: 53.9% keep notes or prompts in a separate document, 45.0% restart AI sessions to reset context ([same page](https://survey.stackoverflow.co/2026/knowledge/data)).
- Information-seeking costs 55 hours per developer per year, self-reported ([Atlassian index](https://www.atlassian.com/blog/ai-sdlc-index)).

Who feels it most: developers in teams, where answers come from coworkers (71.9% name them as a top source, [Stack Overflow](https://survey.stackoverflow.co/2026/knowledge/data)).

Idea seeds:
- My thought: before a plan is written, a "what you should know first" step that pulls related commits, issues and memory notes, each with its source.
- My thought: mark a memory note as stale when the files it talks about change, and show that to the human.

## 2. Reviewing code, above all AI code

Writing got faster. Reading and correcting what was written did not.

- Top friction from AI tools: more time reviewing AI code and artifacts 58%; more time correcting or rewriting it 42%; difficulty spotting errors in it 32% ([JetBrains 2026 data](https://devecosystem.jetbrains.com/data/en__general__frictions.json)).
- 49% spent more than a quarter of their last work week reviewing AI output ([JetBrains data](https://devecosystem.jetbrains.com/data/en__general__time_over_25pct.json)).
- Pull requests reviewed per active reviewer per month went from 12.8 (January 2026) to 22.3 (October 2026) ([Atlassian index, 627 companies](https://www.atlassian.com/blog/ai-sdlc-index)).
- Median time to first human review is 31.2 minutes where AI writes 20-40% of code and 97.8 minutes where it writes 80% or more ([same](https://www.atlassian.com/blog/ai-sdlc-index)).
- 75% of developers say they have more responsibility for validating the quality and safety of AI output ([Atlassian DevEx 2026](https://www.atlassian.com/teams/software-development/state-of-developer-experience-2026)).

Who feels it most: reviewers in teams with heavy agent use.

Idea seeds:
- My thought: luxebots makes the human the reviewer, so this pain is its own. Order a change by risk and collapse the mechanical parts.
- My thought: for each part of a change, show the evidence (which test ran it, which requirement asked for it), so the human checks claims instead of reading every line.

## 3. Waiting on CI, tests and other people's reviews

- Per developer per year: CI wait 86.5 hours, review wait 86.5 hours, test wait 58 hours ([Atlassian index, 475 companies](https://www.atlassian.com/blog/ai-sdlc-index), self-reported).
- The top cause of a "bad day" among 214 Microsoft developers was a pull request delayed by things outside the team's control (flaky tests, build failure, unresponsive reviews): 4.22 on a 5-point scale ([Microsoft bad days study, 2024](https://arxiv.org/html/2410.18379v1)).
- In the same study, those who named code review as a cause had 48.8% higher time before a reviewer touched the pull request, in telemetry ([same](https://arxiv.org/html/2410.18379v1)).
- Slow feedback loops make developers wait or switch tasks, then interrupt them again when results arrive ([DevEx paper, 2023](https://queue.acm.org/doi/fullHtml/10.1145/3595878), qualitative).
- Google's guide sets one business day as the maximum time to answer a review request ([eng-practices](https://google.github.io/eng-practices/review/reviewer/speed.html), guidance, not a finding).

Who feels it most: developers in large repositories with shared pipelines.

Idea seeds:
- My thought: watch the pipeline and the review queue, and prepare the fix round before the human looks.
- My thought: pick the tests a change can affect and run them first, so red shows in seconds.

## 4. Understanding unfamiliar code

- 78 professionals, 3,148 hours tracked: about 58% of time went to program comprehension ([Xia et al., 2018](https://dl.acm.org/doi/epdf/10.1145/3180155.3182538)).
- Code comprehension costs 71.5 hours per developer per year, self-reported ([Atlassian index](https://www.atlassian.com/blog/ai-sdlc-index)). The two figures measure different things; do not compare them.
- "Understanding other people's code" is among the top five job challenges: 23% ([JetBrains 2026 data](https://devecosystem.jetbrains.com/data/en__general__job_challenges.json)).
- One Microsoft developer: onboarding to a new area means "last-minute documentation updates, or passing down tribal knowledge verbally"; they asked for diagrams generated from the actual code ([Time Warp, 2024 survey](https://arxiv.org/html/2502.15287)).

Who feels it most: newcomers to a codebase, maintainers of old systems, and (my inference) people who approve code an agent wrote.

Idea seeds:
- My thought: a guided tour of a repository or of one change: call path, data flow, diagram on the Canvas, every box linked to a line.
- My thought: a short "do you still understand this area" summary after agents have changed it many times.

## 5. Technical debt

- Top frustration at work for professional developers: technical debt, 62.4% ([Stack Overflow 2024](https://survey.stackoverflow.co/2024/professional-developers); the 2026 survey pages I read do not ask this).
- Developers reported wasting on average 23% of their time because of technical debt; in a quarter of the cases they were forced to add more ([Besker et al., 2019, 43 developers](https://research.chalmers.se/publication/511450/file/511450_Fulltext.pdf)).
- 23% name technical debt from AI-generated code as a friction, and 23% reduced confidence in the codebase ([JetBrains 2026 data](https://devecosystem.jetbrains.com/data/en__general__frictions.json)).
- More time on refactoring than now goes with higher reported productivity and satisfaction ([Time Warp](https://arxiv.org/html/2502.15287)).

Who feels it most: teams on long-lived codebases.

Idea seeds:
- My thought: a debt list built from evidence (files changed often and failing often), each item with a ready, small refactoring task.
- My thought: scheduled "pay down one item" runs that wait as an ordinary change for approval.

## 6. Unclear requirements

- The single factor that most made work harder: unclear priorities or requirements, 16.6%, the highest of all ([Stack Overflow 2026, n=18,214](https://survey.stackoverflow.co/2026/work/data)). AI was not a reason for 2,084 of the 3,009 who were also asked about AI.
- "Understanding user requirements" is a top-five challenge: 25% ([JetBrains data](https://devecosystem.jetbrains.com/data/en__general__job_challenges.json)).
- Project goals or requirements are the most needed context: 85.2% ([Stack Overflow 2026](https://survey.stackoverflow.co/2026/knowledge/data)).

Who feels it most: developers fed by tickets written by others.

Idea seeds:
- My thought: luxebots' spec step helps only in Squad. Offer a cheap "questions to ask before coding" pass for any task, with a ready message to send to the requester.
- My thought: keep each answer tied to the code it shaped, so "why is it like this" has a reply later.

## 7. Flaky tests

A test that passes and fails on the same code. The developer has to find out whether the failure is theirs.

- Google (2016): about 1.5% of test runs gave a flaky result, almost 16% of tests had some flakiness, and about 84% of pass-to-fail transitions involved a flaky test ([Google Testing Blog](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html)).
- Microsoft (2019): in five projects, 14% to 52% of failing builds contained a flaky failure; 58 developers ranked flaky tests second of ten reasons for slow deployments ([Lam et al.](https://www.microsoft.com/en-us/research/wp-content/uploads/2019/11/LamETAL19RootFinder.pdf)).

Who feels it most: teams with large integration or UI test suites.

Idea seeds:
- My thought: when a check is red, rerun only the failing test and say "flaky here" or "caused by this change". An agent must not "fix" code for a flaky failure.
- My thought: keep a flake history per test and offer a task to repair the worst one.

## 8. Context switching and interruptions

- Context switching is the top job challenge: 26%; by experience it goes from 10% (under 1 year) to 31% (16+ years) ([JetBrains data](https://devecosystem.jetbrains.com/data/en__general__job_challenges_code_yrs.json)).
- "Too many tasks that you have to switch between" hurts focus for 43-48% of developers with 3 or more years ([JetBrains data](https://devecosystem.jetbrains.com/data/en__general__ps_focus_code_yrs.json)).
- On good days, developers' longest uninterrupted coding stretch was 52.9 minutes, on bad days 39.3; interruptions numbered 4.30 against 5.24 (Microsoft, 5,971 responses, [Meyer et al., 2019](https://www.microsoft.com/en-us/research/wp-content/uploads/2019/04/devtime-preprint-TSE19.pdf)).

Who feels it most: senior developers.

Idea seeds:
- My thought: several parallel agents can make this worse. Batch approvals into one inbox and let the human choose when to be asked.
- My thought: a "where was I" card per task: what was asked, what happened, what waits for you.

## 9. Environment setup and tooling toil

- Environment toil costs 47.5 hours per developer per year ([Atlassian index](https://www.atlassian.com/blog/ai-sdlc-index)).
- Of 484 Microsoft developers, time above the ideal spent on the development environment went with lower productivity and satisfaction. Environment setup and maintenance was the second most requested automation: 66 mentions in 242 open answers ([Time Warp](https://arxiv.org/html/2502.15287)). One developer: "somewhat involved, time consuming, and brittle".
- Creating or configuring environments is one of the less AI-assisted tasks: 28.1% use AI for it ([Stack Overflow 2026](https://survey.stackoverflow.co/2026/ai/data)).

Who feels it most: new joiners and people switching between repositories.

Idea seeds:
- My thought: "make this repo run" as a first task: detect what is missing, propose each command, save the working recipe for worktrees and teammates.

## 10. Debugging

- Debugging was about 9% of the Microsoft developers' week, third largest activity, and they wanted less of it ([Time Warp](https://arxiv.org/html/2502.15287)).
- Production debugging is rated high impact and low favorability, a "Fix first" area ([Atlassian index](https://www.atlassian.com/blog/ai-sdlc-index)).
- 45.2% say debugging AI-generated code is more time-consuming; 66% are frustrated by answers that are "almost right, but not quite" ([Stack Overflow 2025](https://survey.stackoverflow.co/2025/ai/)).

Who feels it most: on-call developers and people debugging code they did not write.

Idea seeds:
- My thought: a bug task that must first produce a failing test or a reproduction before any edit is offered.
- My thought: paste a stack trace or log and get the recent commits that touched those lines.

## 11. Poor or outdated documentation

- Documentation is rated favorably by 60.4% (up from 47.7% in 2025) yet stays a "Fix first" area with high impact ([Atlassian index](https://www.atlassian.com/blog/ai-sdlc-index)).
- Documentation was the most requested automation: 82 mentions in 242 answers ([Time Warp](https://arxiv.org/html/2502.15287)).
- 56.5% say outdated information gets in their way ([Stack Overflow 2026](https://survey.stackoverflow.co/2026/knowledge/data)).

Who feels it most: newcomers.

Idea seeds:
- My thought: at each change, flag documents that now contradict the code, and offer the edit inside the same change.

## 12. Dependency upgrades

Evidence on developer pain is thin. The volume is clear.

- Developers merged more than 30 million Dependabot pull requests in the year, about double the 2025 pace ([Octoverse 2026](https://github.blog/news-insights/octoverse/octoverse-commits-pushes-reach-new-highs-in-2026-as-developers-build-with-agents/)).
- A leading LLM recommended non-existent upgrade versions at a 27.76% rate in Sonatype's test ([2026 Software Supply Chain report](https://www.sonatype.com/hubfs/1-2025_Website-Assets/SSCR_2025/SSCR_2026_final.pdf), a vendor selling the remedy).
- Patching and updating core components frustrated 25.1% ([Stack Overflow 2024](https://survey.stackoverflow.co/2024/professional-developers)).

Who feels it most: maintainers of many services or packages.

Idea seeds:
- My thought: a routine that upgrades one dependency in a worktree, reads the real registry and changelog, runs the checks, and asks for approval only when green.

## Not found or uncertain

- I saw no DORA 2026 annual report. A [third-party note](https://rjl.ai/notes/dora-survey-pause), seen only as a search excerpt, says the survey was not run. DORA 2025 reports that AI adoption has "a negative relationship with software delivery stability" and that 30% have little or no trust in AI-generated code ([announcement](https://cloud.google.com/blog/products/ai-machine-learning/announcing-the-2025-dora-report)).
- The Stack Overflow 2026 pages I read have no technical debt, flaky test or build wait question.
- Atlassian's 20% of work time lost to friction ([index](https://www.atlassian.com/blog/ai-sdlc-index)) is self-reported and from DX customers, not a random sample. Its developer experience scores mostly improved from 2025 to 2026, which cuts against "things are getting worse".
- Atlassian says only 28% of developers feel noticeably less friction than before AI ([DevEx 2026](https://www.atlassian.com/teams/software-development/state-of-developer-experience-2026)).
- No recent industry-wide figure for time lost to flaky tests or dependency upgrades.
- The flaky test, comprehension, debt and good-day studies predate coding agents. Their shares may have changed.
- Most surveys sell something (Atlassian, JetBrains, Stack Overflow, GitHub, Sonatype) and rely on self-report.
