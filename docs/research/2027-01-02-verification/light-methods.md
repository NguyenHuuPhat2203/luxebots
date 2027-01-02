# Checks between example tests and full proof, for TypeScript and Python

## Method

Written 2027-01-02 from papers, first-party posts, official docs and the npm and PyPI registry records.

Read in some depth, including method or limits where the source has them: the [agentic property-based testing paper](https://arxiv.org/html/2510.09907) and [Anthropic's post on it](https://www.anthropic.com/research/property-based-testing), [Anthropic's logic-bug post](https://www.anthropic.com/research/finding-logic-bugs), a [multi-domain study of LLM property tests](https://arxiv.org/html/2610.34487v1), [TLA+-Bench](https://arxiv.org/html/2607.23425), the [ShardStore paper](https://www.cs.utexas.edu/~bornholt/papers/shardstore-sosp21.pdf), [MongoDB's conformance account](https://emptysqua.re/blog/mongodb-conformance-checking/) and [torchtest2](https://arxiv.org/html/2611.23273).

Read only in part: [PBT-Bench](https://arxiv.org/html/2605.15229), the [Python PBT corpus study](https://dl.acm.org/doi/10.1145/3764068), the [AWS article](https://queue.acm.org/doi/10.1145/3712057) and the [ESBMC competition paper](https://arxiv.org/pdf/2612.26325). Only the abstract: SysMoBench, ACH, Logic-LM, and the metamorphic, Alloy and postcondition studies. I ran no tool.

"My view" marks my own thoughts. Everything else is what a source says.

## Property-based testing

You state a rule that must hold for all inputs. The library generates inputs, looks for a counterexample and shrinks it. Tools: [fast-check](https://www.npmjs.com/package/fast-check) for TypeScript (`npm`; version 5.0.1 asks for Node 22.12 or newer) and [Hypothesis](https://pypi.org/project/hypothesis/) for Python (`pip in the project`; version 6.179.0 asks for Python 3.11 or newer).

**Guarantees.** A failure comes with a concrete input. A pass means only that no sampled input broke the stated rule.

**Misses.** Rules nobody wrote. Inputs the generator never produces. Behaviour the program does not show to the test: the multi-domain study calls this [low observability](https://arxiv.org/html/2610.34487v1).

**Finds real bugs.** The [fast-check project](https://fast-check.dev/docs/introduction/track-record/) lists confirmed issues it found in Jest, Jasmine and Underscore (its own claim). A [2025 study of Python projects](https://dl.acm.org/doi/10.1145/3764068) (OOPSLA) ran mutation testing on 40 projects: "each property-based test kills about 50 times as many mutants as the average unit test", and 76% of the caught mutants were caught within the first 20 inputs. Limits it states: this is a correlation, and unit tests were 98.4% of all tests, so in total they found more.

**Agents finding real bugs.** Anthropic and co-authors (2025 workshop paper, vendor research) had Claude Opus 4.1 read code and docs, write Hypothesis tests and triage failures, [on 100 Python packages](https://arxiv.org/html/2510.09907):

- 984 bug reports over 933 modules. In a sample of 50 (drawn from the top 80% by an LLM score), 56% were valid bugs and 32% worth reporting.
- Of the 21 top-scoring reports, 86% were valid.
- At most about 9.93 US dollars per valid bug.
- What it does not show: most reports were never reviewed; the false discovery rate has a 95% interval of 30.2% to 57.8%; the agent "cannot distinguish intentional design violations from bugs".

A [2026 preprint](https://arxiv.org/html/2610.34487v1) took the same agent to compilers, databases, system tools and serving engines. It filed 180 reports; 44 were already reported by others; of the other 136, maintainers confirmed 65, fixed 23 and rejected 3. In a sample of 30 unique failures only 9 (30%) were true positives. Only 24 of the 180 bugs were crashes or hangs, so the rest needed a written rule to be seen. The rule came from documentation in 78% of tests.

**Models writing properties.** [PBT-Bench](https://arxiv.org/html/2605.15229) (preprint, 2026; 365 bugs injected into 40 libraries) reports recall from 42.1% to 83.4% across models when told to write property tests. One frontier model (Opus 4.8) found 39.3% with an open request and 81.2% when told to use Hypothesis and cover the whole documented specification. These bugs were chosen to suit the method.

## Symbolic execution and bounded checking

The tool runs code on symbols, not values, and asks a solver whether some input breaks a condition.

**CrossHair** (Python, [`pip in the project`](https://pypi.org/project/crosshair-tool/), `crosshair-tool` 0.0.119) checks typed functions with contracts. It is also an [optional Hypothesis backend](https://hypothesis.readthedocs.io/en/latest/extensions.html) (`pip install hypothesis[crosshair]`), which the docs call "particularly effective at satisfying difficult checks in your code". Its [limits page](https://crosshair.readthedocs.io/en/latest/limitations.html) says: "absence of a counterexample does not guarantee that the property holds"; only deterministic code; and "CrossHair will actually run your code", with protections against disk and network access that are "not perfect". I found no study measuring how many real bugs it finds, or how well models use it.

**ESBMC-Python** (`separate program`; [release archives](https://github.com/esbmc/esbmc/releases) include Windows, Linux and macOS; there is no `esbmc` package on PyPI) is a bounded model checker. In the 2026 competition it [scored 2364 points with no incorrect results and ranked third of four](https://arxiv.org/pdf/2612.26325) (authors' own paper). Of the 536 tasks it left unsolved, more than half were rejected during conversion and about a third ran out of memory or time. The [docs warn](https://esbmc.github.io/docs/python/limitations/) that by default `int` is a 64-bit value that wraps silently, so it can report success for a property that fails in CPython, and that many string methods are approximated.

**For contrast.** [Kani](https://github.com/model-checking/kani) (Rust) and [CBMC](https://github.com/diffblue/cbmc) (C, C++) are `separate program` installs and do not apply here.

**TypeScript.** This is the weak spot.

- [ExpoSE](https://github.com/ExpoSEJS/ExpoSE) is a research engine built from source with clang and Python (`separate program`).
- [VerifyScript](https://www.npmjs.com/package/verifyscript) (`npm`, formerly RattleScript) reads contracts in JSDoc comments and asks Z3 about every permitted input. Its [docs](https://verifyscript.org/docs/verification) (author's claim) say a pass holds only "in the verifier's model": postconditions cover normal returns, not throws, and package contracts are assumed, not checked. It was first published on npm on 2026-12-29 and is at 0.0.25. My view: too new to gate anything on. Watch it.

**The evidence against leading with this.** Anthropic's [December 2026 study](https://www.anthropic.com/research/finding-logic-bugs) (vendor research) tried to rediscover 21 historical logic bugs in SQLite, zstd, brotli and a PNG library. With no hints: plain agentic code review found 11, informal written proofs 8, LLM-driven symbolic execution 0, fuzzing with LLM-written assertions 0. When the violated invariant was given: 20, 21, 13 and 1. The symbolic runs that did succeed came from the model reading the source. The targets are C and Rust, and some bugs may be in training data. Their advice: try review and informal proofs before special tooling.

## Contracts and runtime checks

Conditions written as code and checked as it runs.

- [icontract](https://pypi.org/project/icontract/) and [deal](https://pypi.org/project/deal/) (`pip in the project`). deal can also generate tests from contracts and has [a built-in verifier](https://deal.readthedocs.io/basic/verification.html) that it calls "experimental and always will be", working "only for some simple cases".
- [beartype](https://pypi.org/project/beartype/) (`pip in the project`) checks type hints at run time. To stay constant-time it checks [one random item per level of a container](https://beartype.readthedocs.io/en/latest/faq/), so a bad element can pass on a given call.
- [Zod](https://zod.dev/) (`npm`) validates data against a schema at run time.

**Guarantees.** A violated condition stops the run, on the paths that actually ran. **Misses.** Paths not run, and any condition nobody wrote. My view: contracts matter most as oracles for the other methods. A property test or CrossHair can drive them.

**Evidence.** A [2023 study](https://arxiv.org/abs/2310.01831) (published at FSE 2024) had models turn natural-language intent into postconditions; they were generally correct and caught 64 real historical bugs from the Java set Defects4J.

## SMT solvers directly

[z3-solver](https://www.npmjs.com/package/z3-solver) exists (`npm`, 5.5.0, December 2026, MIT). It is the Z3 project's own [TypeScript binding](https://github.com/Z3Prover/z3/blob/master/src/api/js/PUBLISHED_README.md), with Z3 compiled to WebAssembly. Limits from that page: it needs threads (`SharedArrayBuffer`); only one long-running call at a time per module; in Node you must call `killThreads` or the process does not exit. The unpacked package is about 41 MB ([registry](https://registry.npmjs.org/z3-solver/5.5.0)). Python has [z3-solver on PyPI](https://pypi.org/project/z3-solver/) (`pip in the project`).

**Guarantees.** "unsat" means the formulas you wrote have no solution. It says nothing about whether the formulas match the code.

**Use for an agent.** My view: finite constraint questions. Can two permission rules both match? Are two conditions equivalent? The weak step is the translation by hand, and JavaScript numbers are not mathematical integers.

**Evidence.** [Logic-LM](https://arxiv.org/abs/2305.12295) (2023, old models) gained 39.2% on logic puzzles by pairing a model with a solver. That is not code.

## Model checking a design before coding

You write a small model of states and steps. A checker explores the interleavings and returns a trace that breaks an invariant.

**Guarantees.** For the model, within the checked bounds, no reachable sequence breaks the stated invariant. **Misses.** The code is not the model. Unstated properties are not checked.

Installs: TLA+ is a `separate program` ([Java 11+](https://github.com/tlaplus/tlaplus) and a jar); Alloy a `separate program` ([Java 17+](https://github.com/AlloyTools/org.alloytools.alloy)); P a `separate program` ([.NET SDK 8](https://github.com/p-org/P/blob/master/Docs/docs/getstarted/install.md)); FizzBee a `separate program` ([binaries for macOS and Linux](https://github.com/fizzbee-io/fizzbee)); Quint `npm`, with a JDK for checking.

**Quint** installs from npm as [@informalsystems/quint](https://www.npmjs.com/package/@informalsystems/quint) (0.35.1, Node 18+). Its [CLI manual](https://github.com/informalsystems/quint/blob/main/docs/content/docs/quint.md) shows the TypeScript backend as the default for simulation and the REPL, so `quint run` needs no JVM. `quint verify` is the exhaustive or bounded check: "Both backends require a compatible installation of OpenJDK". The default backend, Apalache, is [downloaded automatically](https://quint.sh/docs/model-checkers), is bounded (10 steps by default) and handles temporal properties only partly. So: simulate with npm alone; verify needs the owner's word for Java and the download.

**Industry reports.**

- AWS (2025) says [P helped remove design bugs](https://queue.acm.org/doi/10.1145/3712057) before S3 moved to strong consistency, that many engineers struggled with TLA+, and that it now checks production logs against P specifications (PObserve).
- MongoDB (2025 retrospective) [generated 4913 tests from a TLA+ model](https://emptysqua.re/blog/mongodb-conformance-checking/) of array merge rules. They reached 100% branch coverage, against 21% for handwritten tests and 92% for a fuzzer, and the modelling found an infinite-recursion bug. The other experiment, checking server traces against an existing spec, failed after 10 weeks: the spec was too abstract for the code.
- Datadog (2026, vendor) [generates TLA+ specs from design records](https://www.datadoghq.com/blog/ai/harness-first-agents/) and puts the "mental overhead" of explicit invariants at "roughly 2-3x" that of writing the code.

**Models writing specs.** [TLA+-Bench](https://arxiv.org/html/2607.23425) (preprint, December 2026 version) asked 11 models for a spec from an English description, in one attempt, with no feedback. With the default prompt the best results were 46% passing the checker and 32% having the same behaviours as the reference. With reference names supplied: 69% and 41%. With descriptions that state only intent (the way an engineer asks), one of the two description sets gave at most 1.8% correct. The key finding: a checker pass "overstates how often LLMs write correct specifications", because the model also wrote the properties. Limits: no repair loop, which an agent would have, and agreement with one reference can reject a valid alternative. [SysMoBench](https://arxiv.org/abs/2509.23130) (2025) also scores conformance to real code. A [2025 Alloy study](https://arxiv.org/abs/2502.15441) on 11 known specifications found models "generally perform well" at writing formulas.

## Mutation testing

The tool plants small faults in the code and runs the tests. A fault that survives is something the tests cannot see.

**Guarantees.** A measured answer to "can this suite fail at all". **Misses.** It does not show the code is right. Some mutants are equivalent to the original and cannot be killed. A [high score on generic faults is not a high score on the faults you care about](https://arxiv.org/abs/2501.12862).

- [Stryker](https://www.npmjs.com/package/@stryker-mutator/core) (`npm`, 10.3.0, Node 22+). Its [incremental mode](https://stryker-mutator.io/docs/stryker-js/incremental/) reuses results and reruns only what changed; the docs' example reuses 3731 of 3965. It detects no changes outside mutated and test files. Its runner table has Jest, Vitest, Mocha and others, but not `node:test`; the generic command runner cannot detect test changes.
- [mutmut](https://pypi.org/project/mutmut/) (`pip in the project`). [On Windows it starts a new Python process for every mutant](https://github.com/boxed/mutmut), which its docs list as the slowest way.
- [cosmic-ray](https://pypi.org/project/cosmic-ray/) (`pip in the project`), an alternative.

**Cost.** Test runs grow with the number of mutants; the corpus study [sampled 100 per project](https://dl.acm.org/doi/10.1145/3764068) because full runs were too expensive. My view: mutate only the changed lines.

**With models.** Meta (2025, vendor) [generated targeted mutants and tests with an LLM](https://arxiv.org/abs/2501.12862): 10,795 Kotlin classes, 9,095 mutants, 571 tests, 73% accepted by engineers.

## Differential and metamorphic testing

**Differential:** compare two things that should agree (old and new code, a simple model and the fast one). **Metamorphic:** change the input in a known way and check how the output must change. Neither needs the correct answer.

**Guarantees.** A disagreement is a real inconsistency on that input. **Misses.** Two sides wrong in the same way, and inputs not tried.

**Evidence.** Of the agent-written property tests in the multi-domain study, [19.3% were differential and 21.3% metamorphic](https://arxiv.org/html/2610.34487v1). AWS compared Cedar's Rust code with a [proved Dafny version](https://queue.acm.org/doi/10.1145/3712057), and fuzzed a sharded database against the unsharded engine. A 2018 study found metamorphic relations [caught 71% of implementation bugs](https://arxiv.org/abs/1808.05353) in two image classifiers.

**Training code.** This bears on the owner's pain. [torchtest2](https://arxiv.org/html/2611.23273) (preprint, October 2026, one author testing their own tool; [`pip in the project`](https://pypi.org/project/torchtest2/), 0.1.0) runs 18 checks on one batch: all parameters get gradients and are in the optimizer, samples in a batch do not affect each other, every input influences the output, and so on. On injected silent bugs in 103 models it detected 78%, against 24% for "overfit one batch" and 3% for a smoke run. Its limit is large: of 28 reproduced real PyTorch bugs only 3 were within reach of a pre-training model tester, and of 18 real silent training errors from another set only 3. Data pipelines, metrics and loop errors are mostly outside it.

My view: "the loss went down a bit" or "did not go down" after a short run says little. Before an agent may conclude an idea fails, the run itself should pass checks: can the pipeline fit a planted signal, does a known-good baseline beat chance in this same setup, were enough seeds run. A failed check means "instrument broken or too weak", not "idea wrong".

## Industry accounts of lightweight formal methods

**ShardStore** (AWS S3, [SOSP 2021](https://www.cs.utexas.edu/~bornholt/papers/shardstore-sosp21.pdf)). Engineers wrote small executable reference models (about 1% of the implementation) in Rust, the same language as the code. Property tests compared real code with model over random operation sequences, crashes included; a stateless model checker covered concurrency. It kept 16 issues out of production. Experts started it; 18% of the model and test code was later written by other engineers. What it does not claim: "reporting success does not mean the code is correct, only that they could not find a bug". Concurrent crashes were not checked.

**Deterministic simulation.** The system runs in one thread with time, scheduling and message order under test control, so failures replay. AWS calls it [widely used](https://queue.acm.org/doi/10.1145/3712057). Datadog (vendor) reports it caught a [log truncated in memory before the disk sync](https://www.datadoghq.com/blog/ai/harness-first-agents/). The code must be designed for it, so it is not something to retrofit (my view).

## What this means for luxebots

All of these run in the user's project, so luxebots itself needs no new package for options 1 to 4.

**1. Property tests as a step of the coder or QA agent.** The agent states the rules in words, writes the tests, runs them; the change slip shows rules, example count, seed and any counterexample. Install: fast-check `npm`; hypothesis `pip in the project`. Can: show a concrete failing input. Cannot: show correctness. Risk: trivial or wrong properties, and generators quietly narrowed until the test passes. The multi-domain study saw a final test [stop generating the input that had failed](https://arxiv.org/html/2610.34487v1). Show excluded inputs, and cite where each rule came from.

**2. "Can this test fail?" on the changed lines.** Run mutation testing only on what the change touched and list survivors. Install: Stryker `npm`; mutmut or cosmic-ray `pip in the project`. Can: expose tests that assert nothing. Cannot: prove the code right. Risk: minutes of wait, noise from equivalent mutants, and `node:test` projects fall to the slow command runner.

**3. A warrant for a negative experiment result.** "Does not work" needs: sanity checks passed, a positive control found, seeds and a stated smallest effect the run could have seen; otherwise the only verdict allowed is "not tested". Install: nothing for the rule; torchtest2 `pip in the project` for PyTorch. Can: block conclusions from a run that could not have shown success. Cannot: show the idea works. Risk: a control that is easier than the idea gives false trust. My own proposal, untested.

**4. Reference-model or old-against-new comparison** for refactors and rewrites, driven by fast-check or Hypothesis. Install: as in option 1. Can: find behaviour changes on sampled inputs. Cannot: judge which side is right. Risk: noise where behaviour is meant to change.

**5. CrossHair as a second, harder look** on small pure Python functions. Install: `pip in the project`. Can: find inputs random search misses. Cannot: prove. Risk: it executes the code; many functions will not analyse. It should go through the same approval gate as any command.

**6. Design models for protocols and state machines** (the tech lead's plan step). Install: Quint `npm`; checking needs a JDK, a `separate program` that needs the owner's word. Can: find bad interleavings in a model. Cannot: check the code. Risk: a pass on properties the same agent wrote; the human should sign the invariants, as with endorsed metrics.

**Not now:** z3-solver inside luxebots (`npm`, but no clear job yet), ESBMC, TLA+, Alloy, P, FizzBee (all `separate program`), VerifyScript (`npm`, too new).

**Review first.** Given the [logic-bug study](https://www.anthropic.com/research/finding-logic-bugs), strengthen the method reviewer before adding any solver: have it list the claims a change depends on and turn each unproven one into a test input.

### Ranked short list to wire in first

| Rank | Check | Install, verified on the registry |
| --- | --- | --- |
| 1 | Agent-written property tests with visible rules and exclusions | `npm` [fast-check 5.0.1](https://registry.npmjs.org/fast-check/5.0.1); `pip in the project` [hypothesis 6.179.0](https://pypi.org/project/hypothesis/6.179.0/) |
| 2 | Experiment warrant (controls and sanity checks before "does not work") | none; `pip in the project` [torchtest2 0.1.0](https://pypi.org/project/torchtest2/0.1.0/) for PyTorch |
| 3 | Mutation check on changed lines | `npm` [Stryker 10.3.0](https://registry.npmjs.org/@stryker-mutator/core/10.3.0); `pip in the project` [mutmut 3.10.0](https://pypi.org/project/mutmut/3.10.0/) |
| 4 | Differential and metamorphic checks for rewrites | same packages as rank 1 |
| 5 | Runtime schemas and contracts as oracles | `npm` [zod 4.6.7](https://registry.npmjs.org/zod/4.6.7); `pip in the project` [icontract 2.7.3](https://pypi.org/project/icontract/2.7.3/) or [deal 4.24.6](https://pypi.org/project/deal/4.24.6/) |
| 6 | CrossHair through Hypothesis | `pip in the project` [hypothesis-crosshair 0.0.34](https://pypi.org/project/hypothesis-crosshair/0.0.34/) |
| 7 | Quint simulation of designs | `npm` [quint 0.35.1](https://registry.npmjs.org/@informalsystems/quint/0.35.1); checking needs a JDK |

## Not found or uncertain

- No study of models writing fast-check properties in TypeScript. The evidence on agents and properties is almost all Python.
- No measured evaluation of CrossHair or VerifyScript on real bugs, or of models using them.
- No study of these checks as gates in a human-approved agent workflow.
- No source tests whether the experiment warrant (option 3) reduces false "does not work" conclusions.
- I installed and ran none of the packages, on Windows or elsewhere.
