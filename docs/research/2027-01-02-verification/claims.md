# Claim contracts: what plays the part of a specification for a research claim

## Method

Written on 2027-01-02. Read with method and limits: Scheel et al., Lakens et al., Hofman et al., Vaccaro, Kirgis et al., Alfaqeeh et al. (all linked below). Mayo and Spanos, the Microsoft articles, the Kohavi slides, Lipsitch, statcheck, GRIM and the masque vignette I read only as search excerpts of the source page. The journal version of Lakens' "Sample Size Justification" was blocked; I used his textbook chapter, which says it is largely identical. I did not open the GSN standard or Mayo's book.

## Deciding before looking

A preregistration is "a time-stamped protocol of their hypotheses, methods, and analysis plan before data collection". A registered report adds peer review before the data, and the journal commits to publish whatever comes out ([Scheel et al. 2021](https://journals.sagepub.com/doi/full/10.1177/25152459211007467)). Many also require high power and "outcome-neutral control conditions" that show the data are usable ([same](https://journals.sagepub.com/doi/full/10.1177/25152459211007467)).

In psychology, 146 of 152 ordinary papers (96.05 percent) supported their first hypothesis, against 31 of 71 registered reports (43.66 percent) ([Scheel et al. 2021](https://journals.sagepub.com/doi/full/10.1177/25152459211007467)). The authors say what this does not show: it was not an experiment, coders were not blind, and registered reports may be chosen for riskier hypotheses.

Machine learning has tried it:

- The NeurIPS 2020 Preregistration Workshop reviewed proposals with no results. It received 73, accepted 38, got 25 results papers and accepted 23 ([preface, 2021](http://proceedings.mlr.press/v148/bertinetto21a/bertinetto21a.pdf)). A pilot, not a measure of effect.
- Hofman et al. propose two stages: fix the question, data split, metrics and baselines before training; fix the model before touching the test set ([preprint, 2023](https://arxiv.org/html/2311.18807)). In their study of six PhD students, three still described steps that would reuse the test set after a poor result.
- Vaccaro argues for preregistering experiments with AI agents ([ICML 2026 position paper](https://proceedings.mlr.press/v306/vaccaro26a.html), [preprint text](https://arxiv.org/html/2606.11217)). The template fixes models, prompts, seeds, budgets, the primary metric, the decision rule, exclusion rules and the pilot history. It admits the weak spot: nothing stops a researcher from exploring widely and then registering only what worked.

My reading: deciding before looking is the nearest thing to a specification. A program cannot prove the claim; it can check that the conclusion follows from the agreed rule on the recorded data.

## Three answers, not two

Reading "no effect seen" as "no effect" is a known error. A non-significant result may come from a study too weak to tell ([Lakens et al. 2018](https://journals.sagepub.com/doi/full/10.1177/2515245918770963)).

**Equivalence testing (TOST).** First name the smallest effect size of interest (SESOI). Then two one-sided tests try to reject effects at least that large. At alpha 0.05 this is the same as the 90 percent interval lying inside the bounds. Failing both this and the test against zero means "there is insufficient data to draw conclusions" ([Lakens et al. 2018](https://journals.sagepub.com/doi/full/10.1177/2515245918770963)). A one-sided form asks only whether a gain as large as the SESOI can be rejected. Limits stated by the authors: rejecting a meaningful effect "does not imply that there is no effect at all", and bounds chosen after seeing the data make the test "meaningless".

**Power and minimum detectable effect.** A power analysis picks the number of observations from an assumed effect, an error rate and a wanted power. Its error guarantee is conditional on that effect ([Lakens, textbook](https://lakens.github.io/statistical_inferences/08-samplesizejustification.html)). The minimal statistically detectable effect is the smallest observed effect that would come out significant at a given size; with 15 per group it is about d = 0.75 ([same](https://lakens.github.io/statistical_inferences/08-samplesizejustification.html)). It also warns that small pilots are too imprecise to plan from.

**Severity.** Mayo and Spanos: H passes a severe test with data x if x agrees with H and, with very high probability, the test would have given a result agreeing less well with H if H were false ([2011](https://errorstatistics.com/wp-content/uploads/2015/11/error_statistics_2011.pdf)). Applied here (my reading): "the idea fails" is warranted only if the run would very probably have shown success had the idea worked. A three-epoch run on 2 percent of the data usually would not.

**Sequential analysis.** Looking early and stopping is fine only if planned. Uncorrected looks at a 5 percent level raise the false-positive rate to 14.2 percent after 5 looks and 37.4 percent after 100 ([Lakens, textbook](https://lakens.github.io/statistical_inferences/10-sequential.html)). Group sequential designs lower the level at each look. [Johari et al. (preprint, 2015)](https://arxiv.org/abs/1512.04922) give "always valid" p-values for continuous monitoring. This matters for agents that watch loss curves.

**Noise in machine learning.** Data sampling, initialisation and hyperparameter choice all move results markedly; the authors recommend randomising as many sources as possible and accounting for variance, not just comparing means ([Bouthillier et al., MLSys 2021](https://proceedings.mlsys.org/paper_files/paper/2021/file/0184b0cd3cfb185989f858a1d9f5c1eb-Paper.pdf); five case studies, mainly supervised learning).

**What must be fixed before a negative conclusion is allowed** (my summary): the claim and its direction; the metric; the SESOI; the error rate; the number of runs or a sequential stopping rule; what is randomised; and the conditions (data, training length) the conclusion is about.

**Agents do exactly this wrong.** In two "shadow evaluations", agents given six days each on unpublished NeurIPS questions "falsified those hypotheses using small, hand-curated or synthetic datasets" and "presented underpowered negative results as substantive findings" ([Kirgis et al., preprint 2026](https://arxiv.org/html/2607.27191)). Only two papers, and reviewers knew the work was by AI. In a separate study of 117 agent-written papers, 49.6 percent were flagged as underpowered (25.6 percent for Claude Code, 41.0 for Codex, 82.1 for Kimi Code) ([How Far Are We From True Auto-Research?, preprint 2026](https://arxiv.org/html/2605.19156v2)). "Underpowered" there means too few datasets, sizes or seeds.

## Controls

- A **negative control** is a case where no effect should appear. Laboratory science uses it to catch spurious causes, and epidemiologists were urged to use it more ([Lipsitch et al. 2010](https://journals.lww.com/00001648-201005000-00017)). An ML example: explanation methods were run on a model with random weights and on shuffled labels, and some gave output independent of both ([Adebayo et al., NeurIPS 2018](http://proceedings.neurips.cc/paper_files/paper/2018/file/294a8ed24b1ad22ec2e7efea049b8737-Paper.pdf)).
- A **positive control** or **planted effect** is a case where an effect of known size must appear. The [masque R package](https://stat.ethz.ch/CRAN/web/packages/masque/vignettes/controls.html) permutes the treatment column to make a null, then adds a declared shift; the share of detections is the pipeline's sensitivity. It notes that such controls cannot show confounding.
- An **A/A test** runs two identical arms through the whole system. Microsoft recommends it as an end-to-end test ([ExP article](https://www.microsoft.com/en-us/research/group/experimentation-platform-exp/articles/data-quality-fundamental-building-blocks-for-trustworthy-a-b-testing-analysis)). Over many A/A tests a correct system finds a significant difference about 5 percent of the time ([Kohavi, 2017](https://exp-platform.com/Documents/2017-05-17EmetricsControlledExperimentsPitfallsKohaviNR.pdf)).
- A **sample ratio mismatch** check compares the planned split with the observed one before anyone reads results. About 6 percent of Microsoft experiments showed one ([Fabijan et al., KDD 2019](https://exp-platform.com/Documents/2019_KDDFabijanGupchupFuptaOmhoverVermeerDmitriev.pdf)), and about 10 percent of one kind of LinkedIn test ([Microsoft Research](https://www.microsoft.com/en-us/research/articles/diagnosing-sample-ratio-mismatch-in-a-b-testing)). Such results are generally viewed as untrustworthy.

For training runs (my thought), planned against finished seeds is the same check.

## Structured arguments from claim to evidence

**Goal Structuring Notation** comes from safety engineering. An assurance case is a directed acyclic graph: claims are goals, evidence items are solutions, and strategy, context, assumption and justification nodes explain the links; version 3 is current ([Momcilovic et al., preprint 2025](https://arxiv.org/html/2506.11023v2)). The same paper presents [OntoGSN](https://w3id.org/OntoGSN/), which encodes the standard as an ontology with rules and queries, plus JavaScript utilities (from its repository; npm not checked). Such checks cover structure: is every claim backed, is a link missing. They do not judge whether the evidence is strong enough. (My reading.)

**GRADE** rates a body of medical evidence as high, moderate, low or very low. Certainty is lowered for risk of bias, inconsistency, indirectness, imprecision and publication bias, and can be raised on further grounds for non-randomised studies ([Cochrane Handbook ch. 14](https://www.cochrane.org/authors/handbooks-and-manuals/handbook/current/chapter-14)). The ratings are reviewer judgments. Two domains carry over well (my view): **imprecision** (the interval is too wide) and **indirectness** (the test was not on the thing claimed, such as a small subset standing in for the full data).

## Checking reported numbers by recomputing

- **statcheck** recomputes p-values from reported test statistics. Half of psychology papers using significance tests had at least one inconsistent p-value, and one in eight had one that may have changed the conclusion, over more than 250,000 p-values from 1985 to 2013 ([Nuijten et al. 2016](https://link.springer.com/article/10.3758/s13428-015-0664-2)). It reads mainly APA-style text, finds roughly 60 percent of reported tests and can flag false positives ([Nuijten and Wicherts 2024](https://journals.sagepub.com/doi/full/10.1177/25152459241258945)). An R package; R is a **separate program**.
- **GRIM** asks whether a reported mean is possible given the sample size, for integer data. Of 71 testable articles, 36 had at least one impossible mean and 16 had several ([Brown and Heathers, 2017](http://www.psych.purdue.edu/~gfrancis/Classes/PSY392/BrownHeathers2016.pdf)). Easy to code.
- **Provenance checking.** In 256 hand-labelled numbers from agent papers, about four in five unsupported numbers existed in the agent's files but came from the wrong run, metric or experiment. Plain "is this value anywhere in the outputs" accepted 87 to 95 percent of those. A model-free checker that also matches context certified 85 claims, 78 correctly (92 percent), but covered only 23 percent ([Alfaqeeh et al., preprint 2026](https://arxiv.org/html/2610.38691)). The authors warn that "not verified" is not "false", and that certification says nothing about whether the experiment was sound. One benchmark only.
- **Re-running code.** CORE-Bench's best agent reached 60 percent on the easiest level and 21 percent on the hardest, with 2024 models ([Siegel et al.](https://arxiv.org/html/2409.11363)). It kept only repositories verified to run, and uses Docker, so it is not a luxebots part. It cites 82 of 255 ML papers that could not be reproduced computationally ([same, Table 1](https://arxiv.org/html/2409.11363)).

## Mathematical claims

Lean's kernel checks a proof against a theorem statement ([Hubert et al., Nature 2026](https://www.nature.com/articles/s41586-025-09833-y)), so a real specification exists. Writing it correctly is the hard part.

- **AnnalsChallenge** hand-wrote 50 main theorems from Annals of Mathematics papers since 2020 ([Browning et al., workshop paper 2026](https://arxiv.org/html/2610.18301)). Of 207 papers, 30 got the hardest rating for merely stating them. Writing the 50 took ten months. An AI audit then found errors in 11 of their own formal statements, and gaps that made 7 published statements false as written (mostly trivial). Proofs were accepted for 40 of 50 within weeks; the best single system did 40. Open community submissions, not a controlled test.
- **Autoformalisation** of statements from text: on 178 graduate and research problems, Claude Code with a Lean agent compiled 61.8 percent but was semantically right on 11.2 percent ([ShadowBench, EMNLP 2026](https://arxiv.org/html/2608.29270v3)). Compiling is not meaning.
- **AlphaProof** solved three of five non-geometry IMO 2024 problems from expert-written statements, in 2 to 3 days each ([Nature](https://www.nature.com/articles/s41586-025-09833-y)).
- **AlphaProof Nexus** reports solving 9 of 353 open Erdos problems and 44 of 492 OEIS conjectures, at a few hundred dollars per Erdos problem (vendor's claim; I read only the [preprint abstract, 2026](https://arxiv.org/abs/2605.22763)).

**Is checking a paper's proof practical?** My answer: sometimes, where mathlib has the definitions and a human who reads Lean checks the statement.

**Install:** a **separate program** (needs the owner's word): `git`, `curl`, then the `elan` version manager; a mathlib project is then fetched with `lake` ([install docs](https://lean-lang.org/install/manual/)). It is not on npm: the [`lean4` name was unpublished](https://registry.npmjs.org/lean4).

## Specification languages for experiments

| Tool | What it declares | Decision rule | Install |
| --- | --- | --- | --- |
| DVC | stages, dependencies, params, metric files in `dvc.yaml` ([docs](https://doc.dvc.org/user-guide/project-structure/dvcyaml-files)) | none in that file | pip in the project |
| Hydra | composed configs and multi-runs ([docs](https://hydra.cc/docs/intro/)) | none described | pip in the project |
| MLflow | tracking and evaluation; `validate_evaluation_results` with `MetricThreshold` ([docs](https://mlflow.org/docs/latest/ml/evaluation/)) | yes, thresholds on a metric; the examples show no variance or power | pip in the project |
| W&B sweeps | search space, metric, target, Hyperband early stop ([docs](https://docs.wandb.ai/models/sweeps/sweep-config-keys)) | stops weak runs; decides no claim | pip in the project; hosted service |
| PlanOut | assignment in online experiments ([Bakshy et al. 2014](https://arxiv.org/abs/1409.3174)) | not in the abstract | not checked |
| Spotify's framework | success, guardrail, deterioration and quality metrics with a rule and power correction ([Schultzberg et al., preprint 2024](https://arxiv.org/abs/2402.11609)) | yes, the closest model | a paper, not a package |

Early stopping of weak runs is a way to search, not a ground for saying an idea fails (my view). I found no common ML tool whose config carries a SESOI, a run count, controls and a three-way verdict together. The search was not exhaustive.

For the verdict maths, `statsmodels` has TOST and power functions ([docs](https://www.statsmodels.org/stable/generated/statsmodels.stats.weightstats.ttost_ind.html); **pip in the project**); [`jstat`](https://registry.npmjs.org/jstat) is on **npm**.

## A sketch

This section is mine, and untested.

A **claim contract** is a small file. The human signs it before the first confirming run. The harness, not the agent, measures the values and computes the verdict.

| Field | Plain meaning | Why (source) |
| --- | --- | --- |
| claim | one sentence: change, baseline, metric, direction | preregistration (Scheel; Hofman) |
| scope | data, split, size, model, training length the sentence is about | indirectness (GRADE); small synthetic data (Kirgis) |
| metric | the script that computes it, pinned by hash | metrics fixed in advance (Hofman) |
| smallest gain that matters | the SESOI, with a reason | TOST (Lakens) |
| runs | per arm, what varies between them, the noise assumed and the power it gives | power (Lakens); variance (Bouthillier) |
| looks | one final look, or the interim looks and their levels | sequential analysis |
| baseline effort | tuning budget for each arm | unequal tuning inflates gains (Hofman) |
| controls | one planted loss that must be detected; one A/A pair that must not be | outcome-neutral controls (Scheel); A/A (Kohavi) |
| exclusions | which runs may be dropped, and why | exclusion rules (Vaccaro); ratio check (Fabijan) |
| pilot history | what was tried before signing | Vaccaro |

**Verdict rule.** Let D be the gain of the change over the baseline, with its 90 percent interval.

1. **Not decided (invalid)** if the metric hash or scope differs from the contract, runs are missing, a look was not planned, or a control failed.
2. **Refuted** if the upper end of the interval is below the smallest gain that matters. Wording forced on the report: "a gain of at least S is ruled out under this scope". If the lower end is also above zero, add "a smaller gain is real".
3. **Supported** if not refuted and the lower end is above zero. Wording: "better than baseline", with the estimate and interval. Claiming the gain is at least S needs the lower end above S.
4. **Not decided** otherwise, with the number of further runs needed. Adding them needs a new signature, and the added look must be paid for in the error rate.

**Filled example.**

- Claim: warm restarts give higher test accuracy than one cosine schedule.
- Scope: ResNet-18, full CIFAR-100, official test split, 200 epochs.
- Metric: `eval.py` (hash recorded), top-1 accuracy at the last epoch.
- Smallest gain that matters: 0.5 points, because a smaller one would not change our default.
- Runs: 12 per arm, new seed for initialisation, data order and augmentation. Assumed standard deviation 0.4 points, so about 90 percent power at one-sided 5 percent (my normal-approximation calculation). More noise than assumed means more runs.
- Looks: one.
- Baseline effort: the same learning-rate grid for both arms.
- Controls: training on half the data must lower accuracy by more than 0.5 points; two seed groups of the baseline must not differ "significantly".
- Exclusions: only crashed runs, rerun with the same seed.
- Pilot history: two 3-epoch smoke runs on 5 percent of the data, code checks only.

What this does to the owner's case: the 5 percent, 3-epoch run is outside the scope. Rule 1 gives "not decided". The agent cannot write "does not work".

**What a program can guarantee:** the rule was fixed first, the stated conditions were run, no planned run is missing, and the verdict words match the numbers.

**What it cannot:** that the SESOI is sensible, that the implementation of the idea is correct (a buggy idea can be "refuted"), that data do not leak, or that the result holds outside the scope. One A/A pair is a smoke test; it cannot measure a 5 percent false-positive rate. Cheap screening stays allowed, labelled exploratory.

## What this means for luxebots

All are my proposals.

1. **Claim contract as a gate in the research squad.** The Plan gate signs the contract; the Report gate shows the computed verdict. It fits endorsed metrics and the `METRIC` line of `/autoresearch`. *Needs:* a few statistics functions in TypeScript, or `jstat` (**npm**; a new dependency needs the owner's word). *Guarantees:* verdicts follow the signed rule on harness-measured values. *Cannot:* judge the design. *Risk:* cost (24 full trainings in the example, more with controls), so users skip it or sign large SESOIs.
2. **Forbid unwarranted words.** The answer check and method reviewer reject "does not work" or "no effect" without a "refuted" verdict. *Needs:* nothing. *Guarantees:* only on verdict fields the harness renders. *Cannot:* catch every phrasing in free text. *Risk:* false alarms.
3. **Screening label in `/autoresearch`.** A change that did not improve the metric is still discarded, but recorded as "not decided". *Needs:* nothing. *Guarantees:* no false refutation in project memory. *Risk:* the keep rule may still keep noise, since it tries many changes.
4. **Provenance in the answer check.** Match each number to its run and metric; show "not traced" as unknown. *Needs:* nothing. *Cannot:* show soundness; coverage was 23 percent in the source. *Risk:* treating unknown as false.
5. **Control templates.** Ready-made planted-effect and A/A jobs the method reviewer can require. *Needs:* the user's own packages (**pip in the project**). *Cannot:* find confounding or leakage. *Risk:* a control too easy to pass proves little.
6. **Lean for theory users.** An optional check that a project's Lean files build without unproved gaps. *Needs:* Lean, a **separate program**; the owner's word. *Guarantees:* the proof proves the stated theorem. *Cannot:* show the statement matches the paper; a human signs that. *Risk:* false confidence.

## Not found or uncertain

- No study measures whether a signed contract lowers false negatives by AI agents. That is the key untested bet.
- No measured effect of preregistration on result rates in machine learning.
- I found no agreed way to pick the SESOI for ML ideas. Seed noise must be estimated per task.
- The interval rule assumes well-behaved run values; I did not study heavy tails.
- Not researched: Bayesian decision rules, e-values.
