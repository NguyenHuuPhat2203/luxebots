# Checked claims: program verification, enforced rules and code intelligence (2027-01-02)

The owner asked three things: whether program verification can be used to check code and then to help researchers, whose agents reject a training idea after a tiny run; how a correction becomes an enforced rule (idea 3 of the [pain points note](2027-01-02-developer-pain-points.md)); and what to do about code intelligence (idea 10). This note answers from sources and proposes what to build. Nothing is built and nothing is agreed.

## Method

Six readers each wrote one file, every figure linked to the page it was read on:

- [`code-proofs.md`](2027-01-02-verification/code-proofs.md): machine-checked proof of code a model wrote.
- [`light-methods.md`](2027-01-02-verification/light-methods.md): checks between example tests and proof.
- [`ml-experiments.md`](2027-01-02-verification/ml-experiments.md): when a small negative result is evidence, and how research agents fail.
- [`claims.md`](2027-01-02-verification/claims.md): what plays the part of a specification for a research claim.
- [`linters.md`](2027-01-02-verification/linters.md): rule engines and rules made from corrections.
- [`code-intelligence.md`](2027-01-02-verification/code-intelligence.md): language servers, checkers and the evidence that they help agents.
- [`lint-feedback.md`](2027-01-02-verification/lint-feedback.md), added after the owner's question: the repo's own linter and type checker as the feedback after an edit.

Read again by hand at the source: the vericoding success rates, the logic-bug study's 11 of 21, LintBench's figures, the per-agent "underpowered" rates, and that the shadow evaluation paper exists and discusses underpowered experiments. The other figures were read by the readers only. No tool named here was installed or run. Many 2026 sources are preprints, and several come from vendors.

Read in luxebots itself: the research squad's personas, the method reviewer's persona, `chat/autoresearch.ts`, `reports/retro.ts`, the hooks of `brains/claude_hooks.ts` and the standards check.

## Short answer

1. **Proof of code: only in a narrow place.** A machine-checked proof is realistic for a small, single-threaded function whose specification is already trusted, in Dafny, Verus or Lean, all of them separate programs. It is not realistic as a gate on a TypeScript or Python application. What stops it is the specification, not the proof: among successful results of one benchmark about 9% of specifications were too weak and 15% badly translated ([vericoding](https://arxiv.org/abs/2509.22908)), and 86 programmers judged wrong assertions correctly only 49% of the time ([study](https://arxiv.org/abs/2607.08885)).
2. **For ordinary code, lighter checks do the work.** Property tests, "can this test fail" by mutation, and old-against-new comparison install from npm or with pip in the project. In one vendor study plain review by an agent found 11 of 21 old logic bugs with no hint, and symbolic execution driven by a model found none ([Anthropic](https://www.anthropic.com/research/finding-logic-bugs)).
3. **For research, the idea carries over in shape, not in tool.** No proof can warrant "this training idea does not work". What carries over is the order of verification: the claim, the evidence it needs and the rule that decides it are written and signed before the run, and a program checks afterwards that the words of the conclusion follow. The owner's pain is measured: agents given real research questions "falsified those hypotheses using small, hand-curated or synthetic datasets" and reported underpowered negatives as findings ([Kirgis et al., preprint](https://arxiv.org/html/2607.27191)); among agent-written papers, 25.6% (Claude Code), 41.0% (Codex) and 82.1% (Kimi Code) were flagged as underpowered ([preprint](https://arxiv.org/html/2605.19156v2)).
4. **The bet is untested.** No source measures whether a signed contract lowers an agent's false negatives. luxebots would have to measure it itself (see "How to know it works").

## What luxebots does today

- The research squad already asks in words for a baseline, more than one seed, "the result that would refute the hypothesis" and "the size of difference that matters". A persona is advice: nothing checks it.
- The experimenter is told "A result that refutes the hypothesis is a result: report it as it is", and the method reviewer "When settling a doubt needs a long run (training again, a full sweep), do not start it". Both push toward a conclusion from a small run.
- `/autoresearch` keeps a change when one measurement is better than the best so far (`improves`) and puts the files back otherwise. One run, no noise floor: the owner's pain as a rule.
- `/retro` proposes a rule or a check. A rule becomes one or two lines in the repo's `CLAUDE.md`, which is advice.
- The fence and the git guard already refuse a path or a command before it happens.

## One principle for all three

Every check has three answers: **passed**, **failed**, **not checked** (with the reason). An agent proposes the rule, the property or the contract; a human signs it; the harness, not the agent, runs the check and writes the words of the verdict. The change slip and the report say which checks stood behind a claim.

## Task 1: warranted conclusions

### For code

| Step | What | Needs | Size |
| --- | --- | --- | --- |
| C1 | Property tests as a step of the developer or QA: the rules in words, where each came from, the inputs left out, the seed and any counterexample on the slip | `fast-check` (npm) or `hypothesis` (pip), in the user's project, on approval | M |
| C2 | "Can this test fail?": mutation on the changed lines only, survivors listed | Stryker (npm) or `mutmut` (pip), in the user's project | M |
| C3 | Read-back of a property or contract by a second reader that has not seen the request, with examples it accepts and rejects | nothing | S |
| C4 | A proof gate only for a repo that already has a verifier: the human signs the contracts, and `assume`, `sorry`, `admit` and the like fail the check | nothing in luxebots | later |

Not proposed: Dafny, Lean, Verus, TLA+ or Z3 inside luxebots. Each is a separate program or has no clear job yet.

### For research

| Step | What | Needs | Size |
| --- | --- | --- | --- |
| R1 | Three verdicts, written by the harness: **supported**, **no gain of at least D seen (scope)**, **not decided**. "Does not work" is not a verdict. A negative verdict shows its scope (data, steps, seeds) and the budget left unused. The two persona sentences above change. `/autoresearch` measures the baseline several times first and records a change inside that spread as "not decided", not as a failure | nothing | S |
| R2 | A claim contract signed at the Plan gate: the claim, the scope it is about, the metric (an endorsed one, pinned by hash), the smallest gain that matters, the runs per arm, the looks, the tuning each arm gets. A run ledger written by the harness. The verdict computed from the ledger by an interval on the paired difference | nothing (the interval is a few lines of TypeScript) | M |
| R3 | Probes the human signs like a metric: the change is really switched on, the loss at the start is what theory says, one batch can be overfitted, the baseline reaches its known number, and a positive control (this small setup sees a change already known to work) | the project's own packages; `torchtest2` (pip) is optional | M |
| R4 | Escalation instead of rejection: when the curves still fall or the ranking changes between two sizes, the harness proposes the next larger run with its cost and the human decides | nothing | S |

What this guarantees: the rule was fixed first, the stated runs were made, none is missing, and the words match the numbers. What it cannot: that the smallest gain is sensible, that the idea was implemented correctly, that the result holds outside its scope. A 3-epoch run on 5% of the data is outside the scope of a claim about full training, so its verdict is "not decided", and the report must say what run would decide it.

The positive control is the one check to keep if only one is allowed: if the small setup cannot see a change known to work, its silence about a new idea means nothing.

### How to know it works

Take ideas the literature already shows to work at full scale, give them to the squad at a small budget, and count how often the answer is a negative, with the gate and without it. Also count how often the gate says "not decided" on an idea known not to work. This is the measurement no source has made.

## Task 2: rules that are enforced (idea 3)

A correction becomes the most certain kind of rule that can express it:

| Rung | Kind | Carried by | Human approves |
| --- | --- | --- | --- |
| 1 | Path ("do not touch folder Z") | the fence luxebots has | the globs |
| 2 | Command ("never run C") | the guard luxebots has | the command and the message |
| 3 | Import or layer ("do not import X here") | the repo's own linter where it has one | the two sets |
| 4 | Syntax pattern ("never write Y like this") | ast-grep | the rule, one bad and one good example |
| 5 | Type | the repo's type checker | the type change, as a diff |
| 6 | Test | the repo's tests | the test, which must fail on the corrected code |
| 7 | Advice | a line for the agents | the sentence, labelled "not enforced" |

**ast-grep is the first choice for rung 4.** It is on npm and luxebots already uses `@ast-grep/napi` 0.51.4 for its own standards check; a rule is data, so a rule a model wrote cannot run code inside luxebots; one format covers TypeScript, Python and more; a rule carries its own valid and invalid examples. It sees syntax only: no types, nothing across files.

Five conditions, each from a source in [`linters.md`](2027-01-02-verification/linters.md):

1. The bad example is the code the human corrected. A rule that does not flag it is not offered. (Of generated checks that compiled but failed, 87% missed what they were written for: [LintBench, preprint](https://arxiv.org/abs/2611.28159).)
2. Before it is switched on, the rule runs over the whole repo. What it already matches is a baseline or is fixed; only new matches count.
3. The message says what to do instead.
4. An agent cannot change a rule, the baseline or add a comment that silences it without a slip. Fewer findings after a deletion is not a pass. (Agents cleared a warning and kept the bug in 22.5% to 75.0% of trap cases: [Chen et al., preprint](https://arxiv.org/html/2612.02421).)
5. Every hit and what the human did with it is recorded; a rule often overruled goes back to draft.

Where it runs: right after an edit, as feedback to the agent, and again over the real diff when the turn ends, because a file a shell command rewrote passes no edit hook. Steps: rungs 1 and 2 from a correction or a Reject's reason (S); ast-grep rules proposed by a correction or by `/retro` (M); import bans written into the repo's own linter (S).

## Task 3: code intelligence (idea 10)

The evidence changed the proposal. Feedback on edits helps: an edit command that refuses a syntax error solved 18.0% against 15.0% of 300 tasks ([SWE-agent](https://arxiv.org/abs/2405.15793)). Navigation through a language server mostly ties with text search: finding files cost 920 tokens with grep and 971 with a language server, and it won only where names collide ([token study, preprint](https://arxiv.org/abs/2608.13568)). Claude Code's own language-server tool has no rename and an open defect about a cold start and files changed by the shell.

| Step | What | Needs | Size |
| --- | --- | --- | --- |
| K1 | The checker after a batch of edits: `tsc --noEmit` or `pyright` on the project, a baseline taken before the first edit, and only the new errors handed to the agent and shown on the slip. Three states: clean, errors, not checked (no checker for the language, no `.venv`, a config the checker refuses) | `typescript` shipped with the app (today a development package), `pyright` (npm, new) | S to M |
| K2 | Navigation through Claude Code's plugin mechanism with a small plugin that runs `tsc --lsp`, only if K1's numbers show that finding code is a real cost on large repos | the same packages | M |
| K3 | Language servers in the host with rename | an LSP client | not now |

K1 reads the disk, so a shell edit is covered, nothing stays in memory and the answer does not depend on a server's timing. It runs the checker luxebots ships, never the one in the repo's `node_modules`, which would be repo code outside the approval gate. Go, Rust, C and Java have no checker on npm.

### Changed after reading about the repo's own tools

The owner asked whether the repo's own linter and type checker could be the checker. [`lint-feedback.md`](2027-01-02-verification/lint-feedback.md) says yes, and that K1 above should not ship its own:

- A shipped checker disagrees with the repo's: another TypeScript version rejects options the repo uses, and pyright in a mypy repo reports other findings. The repo's own tool says what its build says.
- luxebots already has the safe way to run a repo's command: a check declared in `.luxebots/checks.toml`, which a human reads and trusts, which runs when a turn ends and whose red result goes back to the agent. A second way to run commands would need a second trust rule.
- So K1 becomes two small things: a declared check can report **only the findings that are new** since the last run on the same files (keyed on file, rule and message, never on the line, because an edit moves lines), and a repo with no checks file is **told which checkers it has** and the lines that declare them. No package ships.
- Evidence for the feedback itself is modest: a repair rate from 28.5% to 34.1% with static analysis fed back ([Maddila et al., preprint](https://arxiv.org/html/2507.18755v1)), and no effect when the linter was a tool the agent could choose to call ([Mehta, preprint](https://arxiv.org/abs/2608.28795)). A harness that runs the check itself removes "never called it".
- What a clean list means: "no new findings", never "the change is correct". A comment that silences a finding hides it from any baseline, so such comments and edits to a checker's config stay findings of their own (luxebots already holds a change for both).

## Packages this would ask for

Each needs the owner's word before it is installed:

- In luxebots: `@ast-grep/napi` and `typescript` as packages the app ships (both are development packages today), `pyright` (new, about 19 MB). How a native package behaves inside the packaged app on Windows and macOS is not checked. After "Changed after reading about the repo's own tools", K1 needs none of them: only `@ast-grep/napi` is left, for the rules of task 2.
- In the user's project, installed by the agent on approval: `fast-check`, Stryker, `hypothesis`, `mutmut`, `torchtest2`.
- No separate program.

## Proposed order

1. **R1 and K1.** Both small, independent of each other, and R1 answers the owner's own pain at once.
2. **Rules: rungs 1 and 2, then ast-grep.**
3. **R2 and R3**, with the measurement of "How to know it works" alongside.
4. **C1 to C3.**

## For the owner to decide

- Where a project's rules and contracts live: in the repo (`.luxebots/`, shared through git, read only after `/trust`) or in luxebots' own state (private to this machine).
- Whether `/autoresearch` may spend several baseline runs before its first try.
- The smallest number of seeds below which a negative verdict is never given (the readers found no sourced number; five is a guess).
- Whether the three packages may ship.

## Not checked

- Nothing was prototyped. Every size is a guess.
- How Claude Code's hooks deliver a finding after an edit under luxebots' exact options.
- Whether the three-verdict wording holds in an agent's free text: the harness controls only the fields it writes.
