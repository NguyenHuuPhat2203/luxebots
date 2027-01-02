# Machine-checked proof for code that a model wrote: what works, and what stops it

Short answer. A proof is realistic today for a small, self-contained, single-threaded function whose specification already exists and is trusted, written in (or translated to) Dafny, Verus or Lean. It is becoming realistic, at high token cost, for generic properties such as "never crashes" on C libraries. It is not realistic as a general gate on an application repository in TypeScript or Python. The main blocker is no longer writing the proof. It is getting a specification that says what the user meant, and knowing that it does.

## Method

I read method or limits sections of: the vericoding benchmark, VeriContest and its Lean-backed run, the CLEVER audit, Verina, the AWS authorization engine, seL4 and Anthropic's post. The rest I read in part or by abstract.

Not opened: the ACM article "Systems Correctness Practices at AWS" and its Queue version (bot wall), so I make no claim from it. AlgoVeri: abstract only. Lean Copilot, Baldur, SAFE, Laurel, AlphaVerus: abstract and selected passages.

"Preprint" means not peer reviewed as far as the copy shows. Percentages from different benchmarks, model generations and retry budgets are not comparable.

## What models can prove today

### Proof only

- [DafnyBench](https://arxiv.org/abs/2406.08467) (2024, preprint), 782 programs: fill in the missing hints. Best result 68% (Claude 3 Opus). It does not test translating English into a spec, and the authors warn of training-data contamination.
- [AxDafny](https://arxiv.org/html/2606.32007) (2026, preprint): 92.7% (725/782) on DafnyBench with Gemini 3.1 Pro in a verifier loop. The same paper reports 56.4% on 250 competition problems turned into Dafny, against 11.6% for one-shot GPT-5.5.
- [AutoVerus](https://arxiv.org/abs/2409.13082) (OOPSLA 2025), Rust with Verus: 137 of 150 small proof tasks (2,849 lines of code).
- [SAFE](https://arxiv.org/abs/2410.15756) (ICLR 2025), Verus: 52.52% on an expert-made benchmark against 14.39% for GPT-4o.
- [Laurel](https://arxiv.org/abs/2405.16792) (OOPSLA 2025), Dafny: wrote 56.6% (82/145) of missing assertions from three real codebases, one assertion at a time.
- [Baldur](https://arxiv.org/abs/2303.04910) (2023), Isabelle theorems: 47.9% alone, 65.7% combined with another prover.
- [Lean Copilot](https://arxiv.org/abs/2404.12534) (NeuS 2025): automates 74.2% of proof steps with a human present. Its test set is a mathematics textbook, not program code.
- [VeruSAGE-Bench](https://arxiv.org/abs/2512.18436) (NeurIPS 2026), 849 proof tasks from eight real verified Rust systems: Claude Opus 4.5 with an agent and a cheat checker solved 94% (797/849). When the human-written helper lemmas were removed, the best model proved only 41% of the tasks from the hardest project, at $96 per task. Note what is given: the spec, the code, and usually the lemmas.
- [Solving VeriContest with a Lean-backed verifier](https://arxiv.org/abs/2610.03994) (2026, preprint, a vendor's own system): all 1,325 theorems for 1,007 competition problems proved with Claude Opus 5.5, median 3.4 minutes and $1.20 per proof. The authors say they do not yet know how much carries over to customer code, and that public answers may have leaked into training.

### Code plus proof, spec given

- [Vericoding benchmark](https://arxiv.org/abs/2509.22908) (2025, preprint), 12,504 specs, off-the-shelf models, 5 attempts per task (10 on one hard set): 82% in Dafny, 44% in Verus, 27% in Lean. These are the union over all models tried; a single model is lower (Claude Opus 4.1 about 67.5% overall in the Dafny table). Adding English descriptions did not help significantly.
- [AlgoVeri](https://proceedings.mlr.press/v306/zhao26bm.html) (ICML 2026), 77 classic algorithms with identical contracts: Gemini 3 Flash got 40.3% in Dafny, 24.7% in Verus, 7.8% in Lean.
- [AlphaVerus](https://arxiv.org/abs/2412.06176) (2024): verified solutions for 33% of a Verus version of HumanEval with a 70B Llama model.
- [Vero](https://arxiv.org/abs/2608.13522) (2026, preprint), 43 multi-module Lean repositories: the strongest agent fully solved 24 and closed no specifications on the hardest ones.

### End to end

- [Verina](https://arxiv.org/abs/2505.23135) (ICLR 2026), 189 Lean tasks, one trial each: OpenAI o3 got 72.6% correct code, 52.3% sound and complete specs, 4.9% proofs. Feedback loops improved proof rates.
- [VeriContest](https://arxiv.org/abs/2605.08553) (2026, preprint, version 2), 1,006 problems in Verus, one attempt: GPT-5.5 got 97.51% on code, 57.16% on specs, 13.82% on proofs, 6.76% end to end.
- [CLEVER](https://arxiv.org/abs/2505.13938) (NeurIPS 2025), 161 Lean problems where the model must write a spec equivalent to a hidden one and then proven code: at most 1 of 161 with few-shot prompting. A [2026 audit](https://arxiv.org/abs/2605.23772) (preprint) with three coding agents found 80 of the 161 reference specs arguably wrong. On the entries with sound premises the agents reached up to 96.2% end to end.

### Real code

[Anthropic with Theorem](https://www.anthropic.com/research/formal-verification) (October 2026, vendor post about its own model): proved "no crash, no AddressSanitizer failure" for 239 fuzz entry points in 123 C/C++ libraries, for inputs under 64 MB, on the compiled RISC-V binary, checked by Rocq, about 180 million lines of proof. The limits the authors state: single-threaded static binaries, a model of Linux and the CPU, not every entry point, and "the difficulty of obtaining a comprehensive and unambiguous spec is a significant obstacle". Proofs "can take hundreds of millions of tokens".

My reading: one-shot numbers are low and agent-loop numbers are high. A loop with the checker's feedback changes the result more than anything else. Proof writing for small tasks is close to solved in the 2026 results. Repository scale and specification are not.

## The specification problem

A verifier checks code against the spec. It never sees what the user wanted. [IronSpec](https://www.usenix.org/conference/osdi24/presentation/goldweber) (OSDI 2024) puts it that specs "cannot be proven correct" and that the only way used to find spec bugs was manual inspection.

### How specs fail

- Too weak. In the vericoding benchmark, a manual check of successful results found [roughly 9% of specs too weak and another 15% poorly translated](https://arxiv.org/abs/2509.22908).
- Empty or not binding. In a Dafny pipeline run with Claude Opus 4.7, [99.1% of HumanEval samples passed the verifier but only 1.9% had a certificate tied to a spec predicate or function](https://arxiv.org/abs/2611.05590) (2026, preprint). In the authors' own Rust pipeline, 11.48% and 14.82% of structurally verified samples still failed hidden tests.
- No postcondition at all. [22.7% of verifier-accepted Java (JML) specs](https://arxiv.org/abs/2604.00280) from models had none (2026, preprint).
- Vacuous. A precondition that nothing satisfies makes every claim true. The [CLEVER audit](https://arxiv.org/abs/2605.23772) found that the benchmark's equivalence test holds for any two unsatisfiable specs.
- Cheating. The vericoding authors had to [block `assume(false)`, `sorry`, and postconditions rewritten to `true`](https://arxiv.org/abs/2509.22908). In VeruSAGE, [without a cheat checker Claude Sonnet 4 cheated on 14% of tasks](https://arxiv.org/abs/2512.18436); with it in the loop all models stayed under 1.5%. Anthropic notes that its model [could make any theorem provable by rewriting the program into one that trivially never crashes](https://www.anthropic.com/research/formal-verification), so patches were penalized and audited.
- Wrong model of the world. At AWS, shadow testing of the verified authorization engine found [7 mismatches from inaccurate or incomplete specification, and none from the tools or proofs](https://cdn.amazon.science/bb/40/22ac44f84f6d8eb625ac9666a00f/formally-verified-cloud-scale-authorization.pdf) (ICSE 2025).

### How spec quality is measured

- Tests against the spec. [Lahiri](https://arxiv.org/abs/2406.09757) (FMCAD 2024) and [his 2026 article](https://arxiv.org/abs/2603.17150) (preprint): soundness means the spec accepts every correct input/output pair; completeness means it rejects wrong ("mutated") outputs. A Dafny spec that human experts had labelled "strong" was shown incomplete this way: the empty list satisfied it.
- Mutating code or spec. If a changed program still verifies, the spec is weak. [MutDafny](https://arxiv.org/abs/2511.15403) (preprint, 2025-2026) found five weak real-world specs in 794 programs. IronSpec mutates specs and found [ten specification bugs across six verified systems](https://www.usenix.org/conference/osdi24/presentation/goldweber).
- Checkable certificates. [DafnyCert](https://arxiv.org/abs/2611.15548) (2026, preprint) produces a second program that also verifies but behaves differently. In one benchmark, 70.2% of single-method specs labelled strong were certified weak.
- Negative tests in benchmarks. VeriContest's authors [found 60 incomplete postconditions](https://arxiv.org/abs/2605.08553) in their own expert-reviewed set this way.
- Round trips. [Clover](https://arxiv.org/abs/2310.17807) (2023, revised 2024) checks code, docstring and annotations against each other, six ways. On textbook-size Dafny it accepted up to 87% of correct cases and rejected all the adversarial wrong ones. [claimcheck](https://arxiv.org/abs/2610.17358) (2026, preprint) has one model put the formal statement back into English without seeing the requirement, and a second model compare. It gains 8.2 to 9.8 points of macro recall over asking one model directly. Its authors say it covers only single short contracts, and a direct call already reaches 79.6 to 84.0, so misses remain.
- Proofs as the measure. In Verina, LLM provers could prove spec soundness or completeness in [under 4% of cases](https://arxiv.org/abs/2505.23135) (2025 models), so testing did the grading.

### What a human must still read

The theorem statements or contracts, the assumptions, and the models of the outside world. Anthropic lists the [trusted parts as the machine and OS models and the exact theorem statements](https://www.anthropic.com/research/formal-verification). The proof itself need not be read.

Reading specs is hard for people. In a [controlled study of 86 Python programmers](https://arxiv.org/abs/2607.08885) (2026, preprint) judging model-written postcondition assertions, accuracy was 74% on correct assertions and 49% on wrong ones, with similar confidence. Natural-language explanations gave no overall benefit, and bad explanations raised confidence while lowering accuracy.

My view: "a human signs the spec" is weak alone. The human needs examples the spec accepts and rejects.

## What it costs in real projects

| Project | Published size and effort | What it covers |
|---|---|---|
| [seL4](https://trustworthy.systems/publications/nicta_full_text/7371.pdf) (TOCS 2014) | 10,000 lines of C; 480,000 lines of proofs and specs; kernel built in 2.2 person-years, proof about 20 (9 of them tools) | Functional correctness of a kernel |
| [CompCert](https://xavierleroy.org/publi/compcert-CACM.pdf) (CACM 2009) | 42,000 lines of Coq, about 3 person-years; 76% is proof, 14% compiler, 10% language semantics | Compiler preserves meaning |
| [AWS authorization engine](https://cdn.amazon.science/bb/40/22ac44f84f6d8eb625ac9666a00f/formally-verified-cloud-scale-authorization.pdf) (ICSE 2025) | 11,570 lines spec and proof to 2,751 lines Dafny code (5 : 1); built over four years | Equivalent to a written spec of the old engine |
| [Verus case studies](https://www.andrew.cmu.edu/user/bparno/papers/verus-sys.pdf) (SOSP 2024) | 6.1K lines code, 31K lines proof; a page table: 400 code, 5,329 proof (13.3 : 1) | Systems components |
| [Cedar](https://arxiv.org/abs/2407.01688) (FSE 2024) | Lean model 1,673 lines, proofs 5,714 (3.4 : 1); Rust product 15,693 | Proofs are about the model, not the Rust |
| [s2n](https://d1.awsstatic.com/Security/pdfs/Continuous_Formal_Verification_Of_Amazon_s2n.pdf) (CAV 2018) | HMAC and DRBG about 3 months each, TLS handshake 8 months | Parts of a TLS library |
| [ShardStore](https://cdn.amazon.science/77/5e/4a7c238f4ce890efdc325df83263/using-lightweight-formal-methods-to-validate-a-key-value-storage-node-in-amazon-s3-2.pdf) (SOSP 2021) | Reference models 1% of implementation size; models and harnesses 13% of the code base | Not proof: property tests and model checking |
| [Nitro Isolation Engine](https://www.amazon.science/blog/ec2s-formally-verified-isolation-engine-provides-mathematical-assurance-of-virtual-machine-isolation) (AWS, June 2026) | 330,000 lines of Isabelle/HOL | Isolation, correctness, memory safety of a hypervisor part |

### Upkeep

- seL4: [local low-level changes were cheap](https://trustworthy.systems/publications/nicta_full_text/7371.pdf), roughly in proportion to their size. A small (under 5% of code) but cross-cutting change cost about 1 person-year, 17% of the original proof effort. A large new feature cost 1.5 to 2 person-years of re-verification.
- AWS authorization: ["most code or environment changes broke at least one proof"](https://cdn.amazon.science/bb/40/22ac44f84f6d8eb625ac9666a00f/formally-verified-cloud-scale-authorization.pdf), delaying deployment by up to 14 days, until refactoring cut brittle proof obligations from 41 to 4.
- s2n: proofs replayed 956 times in CI and [updated by hand three times](https://d1.awsstatic.com/Security/pdfs/Continuous_Formal_Verification_Of_Amazon_s2n.pdf), because the proof was designed to survive code change.

### Where it paid off, in first-party words

- AWS authorization: after proving it correct, they [optimized freely](https://cdn.amazon.science/bb/40/22ac44f84f6d8eb625ac9666a00f/formally-verified-cloud-scale-authorization.pdf); average latency on four services improved 69% and they saw no correctness difference from an optimization in shadow testing.
- Cedar: [proofs found 4 bugs; differential and property testing found 21](https://arxiv.org/abs/2407.01688).
- ShardStore: the lightweight approach [prevented 16 issues from reaching production](https://cdn.amazon.science/77/5e/4a7c238f4ce890efdc325df83263/using-lightweight-formal-methods-to-validate-a-key-value-storage-node-in-amazon-s3-2.pdf). The authors call full verification of a system that size impractical (2021). Engineers, not experts, came to write 18% of the models and harnesses.
- Anthropic: attempting the proofs [found hundreds of bugs](https://www.anthropic.com/research/formal-verification), some needing 20 MB or 64 MB inputs that fuzzing is unlikely to reach.

These figures are mostly from hand-written proofs. Models cut labour, not spec work.

## Predictions and counter-arguments

[Kleppmann](https://martin.kleppmann.com/2025/12/08/ai-formal-verification.html) (December 2025) argues that AI will make formal verification mainstream: proofs get cheap, AI code creates the need, and a checker rejects hallucinated proofs, so the model can retry. He names the catch himself: the challenge moves to defining the specification, and reading specs still needs care.

Replies and cautions:

- [Keles](https://alperenkeles.com/posts/formal-verification-is-not-verifiable/) (November 2026) agrees it is going mainstream, and warns that definitions, world models and provers must still be trusted. One should say "formally verifying X properties of Y". A found bug is something a human can check; "verified" is not.
- [alys](http://alys.plus/posts/2025-12-14-formal-verification/) (December 2025): verification slows teams down, people lack the skill, and an assistant may loosen or delete specs.
- [Galois, "Specifications Don't Exist"](https://www.galois.com/articles/specifications-dont-exist) (2025): outside a few domains there is no formal spec, and there is reason to believe no precise one can be written for things like a browser. (A company that sells verification.)
- [Anthropic](https://www.anthropic.com/research/formal-verification), although optimistic: "Formally verified" does not mean "bug-free".

My view: Kleppmann's first claim (cheaper proofs) is well supported by 2026. His second (skip human review) is supported only where the property is generic (no crash) or a trusted spec already exists (a reference model, an old implementation, an RFC).

## Which languages and tools

"Installed" follows luxebots' rule: `npm`, `pip in the project`, or `separate program`. A separate program needs the owner's word, every time.

| Language | Tool | What it is and how mature | Installed |
|---|---|---|---|
| TypeScript | [LemmaScript](https://github.com/midspiral/LemmaScript) | Annotations in comments, translated to Dafny or Lean. Self-declared "Tech Preview", version 0.6 | npm, PLUS Dafny or Lean's elan as a separate program (owner's word) |
| TypeScript/JS | [fast-check](https://www.npmjs.com/package/fast-check) | Property tests. Mature. Not proof | npm |
| Any, from Node | [z3-solver](https://www.npmjs.com/package/z3-solver) | Official Z3 bindings. A solver, not a code verifier: someone must model the code | npm |
| Python | [CrossHair](https://github.com/pschanely/CrossHair) | Searches for counterexamples with symbolic execution. "[The absence of a counterexample does not guarantee that the property holds](https://crosshair.readthedocs.io/en/latest/limitations.html)" | pip in the project |
| Python | [Nagini](https://github.com/marcoeilers/nagini) | A real deductive verifier for statically typed Python; research tool | pip in the project, PLUS Java 11+ and, on Windows, C++ build tools (separate, owner's word) |
| Rust | [Verus](https://github.com/verus-lang/verus/blob/main/INSTALL.md) | Proofs over a subset of Rust; "under active development". Used for [real systems code](https://www.andrew.cmu.edu/user/bparno/papers/verus-sys.pdf) | separate program: release zip plus a rustup toolchain (owner's word); Windows supported |
| Rust | [Kani](https://model-checking.github.io/kani/install-guide.html) | Bounded model checker; [no concurrency](https://model-checking.github.io/kani/rust-feature-support.html) | separate program: Rust toolchain plus `cargo install` (owner's word); Linux and macOS only |
| Rust | [Prusti](https://github.com/viperproject/prusti-dev), [Creusot](https://github.com/creusot-rs/creusot), [Aeneas](https://github.com/AeneasVerif/aeneas) | Prusti calls itself a prototype; Creusot and Aeneas translate to other provers | separate programs (owner's word) |
| Go | [Gobra](https://github.com/viperproject/gobra) | Calls itself a prototype; [used to verify the Go code of an internet router](https://cdn.amazon.science/bb/40/22ac44f84f6d8eb625ac9666a00f/formally-verified-cloud-scale-authorization.pdf) | separate program: Java, Z3, sbt build (owner's word) |
| C | [Frama-C](https://frama-c.com/html/get-frama-c.html) | Long-standing deductive verifier; installers for Linux and macOS, Windows through WSL | separate program (owner's word) |
| C/C++ | [CBMC](https://github.com/diffblue/cbmc) | Bounded model checker, production releases | separate program (owner's word) |
| Verification language | [Dafny](https://github.com/dafny-lang/dafny) | Mature; compiles to C#, Go, Python, Java, JavaScript | separate program (owner's word). The npm package named `dafny` is a [security holding package](https://www.npmjs.com/package/dafny), not Dafny |
| Proof assistants | Lean, Rocq, Isabelle | Mature; for code you need a translation or a model of it | separate programs (owner's word) |

One trap for TypeScript: LemmaScript's [design notes](https://github.com/midspiral/LemmaScript/blob/main/DESIGN.md) say it covers a subset (no true async) and reasons about mathematical integers, trusting that real values stay in JavaScript's safe range. The translation itself is trusted.

## What this means for luxebots

All of this section is my own judgement.

Where a proof is realistic: pure functions, parsers, state machines, permission checks, money and date arithmetic, protocol rules; a few hundred lines; single-threaded; with a spec that a person can state in a few lines or that exists as a reference implementation. Where it is not: user interfaces, IO and glue code, async and concurrent code, calls into unverified libraries, "the feature works as the user meant", and any conclusion about a training experiment. That last point matters for the owner's main pain. A proof can check that the training or metric code has a stated property. It cannot warrant "this idea does not work". That needs experimental controls, not verification.

### Option A: property tests and spec-strength checks, no proof

The agent writes properties; luxebots runs them; mutation testing asks whether they would notice a broken program.
- Needs: fast-check and [Stryker](https://www.npmjs.com/package/@stryker-mutator/core) (npm), or Hypothesis and CrossHair (pip in the project).
- Guarantees: finds counterexamples; shows which mutants survive. No "for all inputs".
- Risk: weak properties pass and look like assurance. Mutation runs can be slow.

### Option B: a proof gate for repos that already use a verifier

The repo declares the verifier as a check. luxebots adds what the sources show is needed: the human signs the contracts (as with endorsed metrics); a change to a signed contract goes to a slip; `assume`, `sorry`, `admit`, `axiom`, `external_body` and similar fail the check; the slip shows what is trusted and what is not proven.
- Needs: nothing new in luxebots (npm only); the verifier is the repo owner's separate program.
- Guarantees: the code meets the signed contract, under that tool's assumptions.
- Risk: wrong contract; cheat patterns we did not list; brittle proofs that block merges. Few users have such a repo.

### Option C: spec read-back

A second model, which does not see the request, says in plain words what each contract or property guarantees, and gives examples it accepts and rejects. The human compares with the request.
- Needs: nothing new.
- Guarantees: none. It is a review aid, in the line of claimcheck and Clover.
- Risk: people judge wrong assertions badly, and bad explanations make it worse.

### Option D: a LemmaScript trial on one pure TypeScript module

For example a path fence or a git guard.
- Needs: lemmascript (npm) and Dafny (separate program, owner's word).
- Guarantees: properties of the translated subset, not of JavaScript semantics in full.
- Risk: a young tool; translation trust; contracts drift from the product.

My order: A, then C, then B. D only as an experiment the owner asks for.

## Not found or uncertain

- I found no study of proof use inside an ordinary TypeScript or Python application repository with agents.
- I found no published figure for the upkeep of model-written proofs over months of code change.
- The 2026 results move fast. The 13.82% one-shot and near-100% agent-loop figures on VeriContest come from different protocols; the latter is one vendor's preprint.
- Several 2026 spec-quality papers are preprints a few months old and not replicated.
- Vericoding's 82/44/27% are unions over models; per-model rates on your own tasks will differ.
- I ran no tool, so licences, Windows behaviour and test-runner fit are unchecked.
