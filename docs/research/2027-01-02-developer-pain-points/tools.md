# Developer pains that current AI coding tools answer, and where gaps remain

## Method

Read on 2027-01-02: official docs and changelogs (undated pages are read as current) and open issues in the vendors' GitHub trackers. Reaction and comment counts were read from the GitHub API that day. They show interest, not how many users are affected.

Notes on sources:
- `cursor.com/docs` now brands the product "Grok Build". "Cursor" is used here.
- [Cascade is legacy](https://docs.windsurf.com/windsurf/cascade/cascade) inside Devin Desktop. [Crystal was deprecated](https://github.com/stravu/crystal) in February 2026 and replaced by Nimbalyst. [Vibe Kanban's company shut down](https://vibekanban.com/blog/shutdown); the project stays open source.
- Could not open the Sculptor GitHub page. [Imbue's article](https://imbue.com/sculptor/) was read instead (updated 2026-04-30).

The ranking is a judgement from the weight of the evidence: how many vendors ship an answer, how strong the tracker signal is, and how clear the gap is.

## 1. Reviewing agent output is the bottleneck

**What hurts:** agents write faster than people can check, and the AI reviewers say themselves that they miss things.

Evidence:
- Amp: "[The bottleneck in coding agents is no longer writing code, but reviewing it.](https://ampcode.com/news/review)" Its review panel gives a summary, a suggested reading order and editable diffs, and is called "still early and experimental".
- [Claude Code Review](https://code.claude.com/docs/en/code-review) runs several agents and a verify step. It works "without building or running your code", "may miss bugs", and needs GitHub and a Team or Enterprise plan. A local [`/code-review`](https://code.claude.com/docs/en/code-review-local) also exists, and [`/eval-builder`](https://code.claude.com/docs/en/eval-builder) shows which past bugs it would miss.
- [Cursor Bugbot](https://cursor.com/docs/bugbot) reviews pull requests and can autofix. It skips PRs over its size limit, and findings do not block a merge by default.
- [Copilot code review](https://docs.github.com/en/copilot/concepts/agents/code-review): "not guaranteed to spot all problems"; "Supplement Copilot's feedback with a human review."
- [Codex GitHub review](https://developers.openai.com/codex/integrations/github) flags only P0 and P1 issues. An open report says [fork PRs are silently ignored](https://github.com/openai/codex/issues/47577) (33 reactions).
- [Devin Review](https://docs.devin.ai/work-with-devin/devin-review) does not analyze lockfiles, generated or vendored files, or very large PRs. Its [Autoapprover](https://docs.devin.ai/work-with-devin/devin-review/autoapprover) approves low-risk PRs without a person.
- Line comments sent back to the agent: [Orca Annotate AI Diff](https://www.onorca.dev/docs/review/annotate-ai-diff). Keep or reject per hunk: [Zed](https://zed.dev/docs/ai/agent-panel).
- A request for an accept or reject diff UI in [Claude Code's VS Code extension](https://github.com/anthropics/claude-code/issues/33932) is open with 331 reactions.

**Who feels it most:** reviewers on teams, and anyone running several agents.

Idea seeds:
- Thought: a guided review order for one change, with each hunk tied to the request and to the check that covers it. Show the uncovered hunks first.
- Thought: a reviewer that may run code, and must attach a failing command or test to a finding.
- Thought: an honest "not reviewed" list (lockfiles, binaries, huge files) on the change slip.

## 2. Usage limits and cost run out without warning

**What hurts:** work stops mid-task, and parallel agents burn quota fast.

Evidence:
- Claude Code issues: ["Instantly hitting usage limits with Max subscription"](https://github.com/anthropics/claude-code/issues/16157) (729 reactions, 1504 comments) and [session limits exhausted abnormally fast](https://github.com/anthropics/claude-code/issues/38335) (546 reactions, 888 comments).
- Codex: an open request about [December 2026 usage limits](https://github.com/openai/codex/issues/58530) has 394 reactions.
- [Agent view](https://code.claude.com/docs/en/agent-view) doc: ten parallel agents use quota "roughly ten times as fast". [Costs doc](https://code.claude.com/docs/en/costs): agent teams use about 7x more tokens when teammates run in plan mode.
- Answers: Claude Code [continues automatically when a limit resets](https://code.claude.com/docs/en/changelog); [Orca usage tracking](https://www.onorca.dev/docs/agents/usage-tracking) shows windows, reset times and an 80% warning, and marks its cost figures as estimates.

**Who feels it most:** subscription users running agents in parallel or for long periods.

Idea seeds (luxebots already has cost limits):
- Thought: before a task or Squad starts, show the likely share of the current window from past runs on this project.
- Thought: when a limit nears, finish the current step, save a handoff note, and resume after the reset.

## 3. Several accounts: work and personal

**What hurts:** switching account means signing out and losing context.

Evidence:
- [Multiple accounts in Claude Desktop](https://github.com/anthropics/claude-code/issues/18435): 1766 reactions, 302 comments.
- [Codex multi-account profiles](https://github.com/openai/codex/issues/4432): 157 reactions.
- Orca lists Codex account hot-swap in its [docs](https://www.onorca.dev/docs), and users still ask for a [per-project Claude account](https://github.com/stablyai/orca/issues/23227) (70 reactions).

**Who feels it most:** consultants, freelancers, people with an employer plan and their own plan.

Idea seeds:
- Thought: one account per project, chosen once and shown beside the project name. luxebots already keeps its own isolated sign-in.

## 4. Undo is partial

**What hurts:** "restore" does not put everything back, so people cannot trust it after a bad run.

Evidence:
- [Claude Code checkpoints](https://code.claude.com/docs/en/checkpointing): files changed only by shell commands are not restored, most subagent edits are not, and restoring "can discard changes you or another session made".
- [Cursor checkpoints](https://cursor.com/docs/agent/overview) revert files only, not the conversation, and are for undoing Agent changes only.
- [Cascade reverts](https://docs.windsurf.com/windsurf/cascade/cascade) are "currently irreversible".
- [Conductor checkpoints](https://www.conductor.build/docs/reference/checkpoints) snapshot each turn in a private Git ref. The page describes viewing changes, not restoring.
- Codex users ask to [bring `/undo` back](https://github.com/openai/codex/issues/9203) (571 reactions) and for [`/rewind` that also reverts code](https://github.com/openai/codex/issues/11626) (237).

**Who feels it most:** people working in their real checkout, with untracked files.

Idea seeds (luxebots already has Reject with shell-change detection):
- Thought: undo to any turn, not only the whole change, covering shell and subagent edits, and itself undoable.
- Thought: say plainly what undo cannot reach (database, installed packages, network calls), listed from the commands that ran.

## 5. Agents lack real code intelligence

**What hurts:** agents navigate by text search and learn of type errors late.

Evidence:
- The most-reacted open Codex issue read here asks for [LSP support](https://github.com/openai/codex/issues/8745) (625 reactions).
- Orca users ask for [LSP](https://github.com/stablyai/orca/issues/14872) (52 reactions).
- Claude Code answers with [code intelligence plugins](https://code.claude.com/docs/en/plugins/code-intelligence): diagnostics and go-to-definition. The user installs a language server per language. Cloud sessions do not start them, and the doc lists high memory use as a symptom.

**Who feels it most:** large typed codebases.

Idea seeds:
- Thought: ship language servers that are npm packages (TypeScript first), turned on per project with no setup, and show new diagnostics on the change slip.

## 6. Parallel worktrees are not ready to run, and cleanup is risky

**What hurts:** a new worktree lacks `.env`, dependencies and a free port. Old ones pile up or get deleted with work inside.

Evidence:
- Answers: [Claude Code worktrees](https://code.claude.com/docs/en/worktrees) with `.worktreeinclude`; [Cursor worktrees](https://cursor.com/docs/configuration/worktrees) with setup scripts; Conductor [Files to copy](https://www.conductor.build/docs/guides/use-files-to-copy), a port variable and [Spotlight testing](https://www.conductor.build/docs/concepts/testing); [Zed](https://zed.dev/docs/ai/parallel-agents) and [Orca](https://github.com/stablyai/orca) worktree threads; [Sculptor](https://imbue.com/sculptor/) uses containers to avoid reinstalling per worktree.
- Cursor's cleanup "does not read git status": a worktree with [uncommitted or unpushed work is removed](https://cursor.com/docs/configuration/worktrees) once past the cap (default 25).
- Conductor: [testing automates one service at a time](https://www.conductor.build/docs/concepts/testing), and [file copy does not run for cloud workspaces](https://www.conductor.build/docs/guides/use-files-to-copy).
- Claude Code: [stale worktrees are never cleaned up](https://github.com/anthropics/claude-code/issues/26725) is still open (36 reactions). The [changelog](https://code.claude.com/docs/en/changelog) lists recent fixes for lost uncommitted changes and left-behind worktrees.
- Cloud tools move the problem to environment setup. Cursor calls it "[the most important step](https://cursor.com/docs/cloud-agent)"; [Jules](https://jules.google/docs/environment/) uses setup scripts and snapshots; a [Copilot cloud agent](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent) session on Actions stops at 59 minutes and works only with GitHub; [Amp orbs](https://ampcode.com/manual/orbs) are cloud sandboxes.

**Who feels it most:** full-stack developers with databases and several services.

Idea seeds:
- Thought: a "worktree doctor" that boots the app once in a new copy, reports what is missing, and gives each copy its own port and database file.
- Thought: a disk view of copies that never deletes unshipped work without asking.

## 7. Permission prompts versus safety

**What hurts:** many prompts tire people, so they switch to modes that ask less.

Evidence:
- [Claude Code auto mode](https://code.claude.com/docs/en/permission-modes) targets "prompt fatigue" but "does not guarantee safety". A [sandbox](https://code.claude.com/docs/en/sandboxing) can also auto-allow commands.
- [Compound bash commands prompt on `cd`](https://github.com/anthropics/claude-code/issues/28240) instead of the real command (210 reactions).
- [Agent teams](https://code.claude.com/docs/en/agent-teams): teammates start with the lead's mode, including `bypassPermissions`.
- [Zed tool permissions](https://zed.dev/docs/ai/tool-permissions) use regex allow, deny and confirm rules that the user writes.

**Who feels it most:** anyone on long tasks or away from the screen.

Idea seeds:
- Thought: show each request in plain words (what it writes, reaches and deletes) and offer a narrow rule from the ones the user keeps approving.

## 8. "Done" is claimed without proof

**What hurts:** the agent says it works, and the person finds out it does not.

Evidence:
- [`/goal`](https://code.claude.com/docs/en/goal) has a second model judge completion, but it "does not call tools" and judges only what the agent surfaced.
- [Hooks](https://code.claude.com/docs/en/hooks-guide) can block a stop, but Claude Code overrides a Stop hook after eight blocks in a row with no tool call.
- Proof features: [`/verify`](https://code.claude.com/docs/en/best-practices) runs the app; [Devin](https://docs.devin.ai/essential-guidelines/when-to-use-devin) records the screen while testing; [Amp orbs](https://ampcode.com/manual/orbs) return "the proof"; [Antigravity artifacts](https://antigravity.google/docs/artifacts) include browser recordings.
- A recent report, with little traction so far: [unverified "verified" claims](https://github.com/anthropics/claude-code/issues/117169) (5 reactions).

**Who feels it most:** people who delegate UI and integration work.

Idea seeds (luxebots already runs checks and has a QA browser):
- Thought: an evidence line per claim ("tests pass" links to the run), with unbacked claims marked.
- Thought: ask for a test that fails before the change and passes after it.

## 9. Written instructions are not reliably followed

**What hurts:** rules files are advice, and adherence drops as they grow or after compaction.

Evidence:
- [Claude Code memory](https://code.claude.com/docs/en/memory): CLAUDE.md is context, "no guarantee of strict compliance"; target under 200 lines.
- Open issues: [CLAUDE.md forgotten after compaction](https://github.com/anthropics/claude-code/issues/6354) (30 reactions) and [security rules ignored](https://github.com/anthropics/claude-code/issues/2142) (10).
- Answers: [Claude skills](https://code.claude.com/docs/en/skills), [Cursor rules](https://cursor.com/docs/context/rules) ("keep rules under 500 lines"; not your only security control), Bugbot [learned rules](https://cursor.com/docs/bugbot), [Copilot Spaces](https://docs.github.com/en/copilot/concepts/context/spaces), and [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory), which checks citations but is "a judgment Copilot makes, rather than a guarantee".

**Who feels it most:** teams with strict conventions or security rules.

Idea seeds (luxebots already has memory and `/retro`):
- Thought: turn a broken rule into a deterministic check with one click, and count how often each rule is broken.

## 10. Long sessions lose context and history

**What hurts:** after compaction, the user cannot see what was discussed before.

Evidence:
- [No working way to review history after compaction](https://github.com/anthropics/claude-code/issues/27242) (94 reactions).
- Answers: [targeted summarize](https://code.claude.com/docs/en/checkpointing), [subagents](https://code.claude.com/docs/en/sub-agents) to keep noise out, and [Cursor side chats](https://cursor.com/docs/agent/overview).
- The vendor says [running out of context is now rare](https://code.claude.com/docs/en/best-practices), so this pain may be shrinking.

**Who feels it most:** people on multi-day tasks.

Idea seeds:
- Thought: a decision log per task, built from the gates and human answers, that survives compaction and is searchable.

## Standard now, and still open

- Standard (three or more tools above): plan first, checkpoints, rules files, worktrees, AI PR review, app testing by the agent. Plan first: [Claude Code](https://code.claude.com/docs/en/permission-modes), [Cursor](https://cursor.com/docs/agent/plan-mode), [Junie](https://junie.jetbrains.com/docs/junie-cli-plan-mode.html), [Jules](https://jules.google/docs/review-plan/).
- Also common: delegating away from the desk and running many agents ([Codex cloud](https://developers.openai.com/codex/cloud), [Cursor cloud](https://cursor.com/docs/cloud-agent), [Conductor](https://www.conductor.build/docs/concepts/parallel-agents), [Vibe Kanban](https://github.com/BloopAI/vibe-kanban)), and fixing CI and review comments ([PR Steward](https://code.claude.com/docs/en/pr-steward), [Devin Auto-Fix](https://docs.devin.ai/work-with-devin/devin-review/work-on-a-reviewed-pr)).
- Still open: review that a person can finish, complete undo, ready-to-run copies, and limit forecasting.

## Not found or uncertain

- Found no vendor study that measures review time or undo failures. The evidence is docs and tracker interest.
- Plan alignment is left out: luxebots already has signed gates. One contrast: [Jules auto-approves a plan](https://jules.google/docs/review-plan/) on a timer if you navigate away.
- CI-failure fixing is left out: luxebots already covers it.
- Codex checkpoints, hooks and cloud limits were not checked in docs. The Codex undo gap rests on the two open issues.
- Devin Desktop's new agent, JetBrains IDE pages for Junie, and Nimbalyst were not studied.
- Tracker counts skew to Claude Code and Codex, whose trackers are public and large. Cursor, Copilot, Devin, Amp and Jules have no comparable signal here.
