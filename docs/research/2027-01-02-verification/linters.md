# Turning a human correction into a machine-enforced rule

## Method

Read on 2027-01-02: official docs, project repositories, npm, PyPI and papers. Read most closely: Tricorder, Facebook's Infer account, Johnson et al., the Claude Code hooks reference, Chen et al. 2026, Wynter 2026 and parts of SWE-agent (all linked below).

Limits: the first Johnson PDF host did not resolve, so I read a course-page copy; for Getafix, Refazer, RhoSynth and KNighter I read only abstracts; I ran no tool. Versions come from the npm and PyPI registry APIs on 2027-01-02. "My view" marks my own thoughts.

## Rule engines that accept custom rules

### ESLint (npm, `eslint` 10.17.0, MIT)

- Format: config options, or a rule written in JavaScript.
- [`no-restricted-imports`](https://eslint.org/docs/latest/rules/no-restricted-imports) bans modules, import names and path patterns, with a message. Limit: "It applies to static imports only, not dynamic ones."
- [`no-restricted-syntax`](https://eslint.org/docs/latest/rules/no-restricted-syntax) takes AST selectors with a message. It is the cheapest "never write Y like this".
- Paths: flat config scopes a rule to files.
- Types: through typescript-eslint. Its docs say typed rules are ["slower than traditional lint rules but are much more powerful"](https://typescript-eslint.io/getting-started/typed-linting).
- Rule tests: yes, [`RuleTester`](https://eslint.org/docs/latest/integrate/nodejs-api) with valid and invalid cases.
- Languages: JavaScript, and others through plugins (TypeScript, JSON, Markdown, CSS).

### Biome (npm, `@biomejs/biome` 2.6.12)

- [Plugins](https://biomejs.dev/linter/plugins/) are GritQL patterns or JavaScript rules. Globs (`includes`) limit a plugin to some files.
- GritQL plugins "run on every file, even when the pattern cannot match, and they cannot use information such as the semantic model or the path of the file."
- JavaScript plugins can use the semantic model, but are a "Developer Preview": "Breaking changes can happen in patch releases".
- It also has a built-in [`noRestrictedImports`](https://biomejs.dev/linter/rules/no-restricted-imports/).
- GritQL targets [JavaScript/TypeScript, CSS and JSON](https://biomejs.dev/reference/gritql/).
- Rule tests: I found no test runner for plugins in the pages I read.

### ast-grep (npm, `@ast-grep/cli` and `@ast-grep/napi` 0.51.4, MIT)

- Format: [YAML rules](https://ast-grep.github.io/guide/project/lint-rule.html) with id, message, severity, language, a pattern or a tree of `all`/`any`/`not`/`inside` conditions, optional `fix`, and `files`/`ignores` globs.
- Expresses: syntax patterns and paths. It matches syntax trees only, so no types (my reading of the rule format).
- Rule tests: yes, built in. [`valid` and `invalid` cases per rule](https://ast-grep.github.io/guide/test-rule.html), run by `ast-grep test`. [Since 0.51.2](https://ast-grep.github.io/reference/cli/test) it fails when a selected test id has no rule or no case runs.
- Languages: many; the [catalog](https://ast-grep.github.io/catalog) lists C, C++, Go, Java, Kotlin, Python, Ruby, Rust, TypeScript, TSX, YAML and more.
- Install: the [docs list npm, pip (`ast-grep-cli`), cargo and brew](https://ast-grep.github.io/guide/quick-start.html). `@ast-grep/cli` has a postinstall script.
- `@ast-grep/napi` is the in-process library. Its `findAll` takes [a rule config object](https://ast-grep.github.io/guide/api-usage/js-api.html). Extra languages are separate npm packages (`@ast-grep/lang-python`) registered once per process.
- Suppression: a `// ast-grep-ignore` comment. An agent can write that too.

### oxlint (npm, `oxlint` 1.100.0, MIT)

- [JS plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html) with an ESLint v9 compatible API. They are "currently in alpha".
- Not supported in plugins: rules that need TypeScript type information, and Svelte, Vue or Angular files.
- Rule tests: [`RuleTester` from `oxlint/plugins-dev`](https://oxc.rs/docs/guide/usage/linter/writing-js-plugins).
- Speed (vendor's claim): ["50 to 100 times faster than ESLint"](https://oxc.rs/docs/guide/usage/linter). That figure is not about JS plugins.
- Languages: JavaScript and TypeScript.

### Semgrep (pip in the project, `semgrep` 1.190.0, LGPL-2.1-or-later)

- [YAML rules](https://docs.semgrep.dev/writing-rules/rule-syntax) with pattern, `pattern-inside`, `pattern-not`, `paths`.
- Rule tests: yes, [annotated target files](https://docs.semgrep.dev/writing-rules/testing-rules) (`ruleid:`, `ok:`), run with `semgrep --test`.
- Languages: ["35+"](https://docs.semgrep.dev/supported-languages), plus a generic text mode. Cross-file dataflow analysis belongs to the commercial product on that page.
- Install: PyPI wheels exist for Windows, macOS and Linux. The npm package named `semgrep` (0.0.1) is unrelated. So luxebots cannot ship it; only a user's `.venv` can hold it.

### Ruff (pip in the project, `ruff` 0.17.8, MIT)

- No custom rules: ["Ruff does not yet support third-party plugins"](https://docs.astral.sh/ruff/faq/).
- One configurable rule helps: [`banned-api` (TID251)](https://docs.astral.sh/ruff/rules/banned-api/) bans chosen imports. This covers "do not import X" in Python.
- The npm package named `ruff` is unrelated. Astral's WebAssembly build is `@astral-sh/ruff-wasm-nodejs`.

### Architecture rules (npm)

- [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) (18.9.1): `forbidden` rules with `from` and `to` path patterns, plus cycles and orphans. JavaScript, TypeScript, CoffeeScript. I saw no rule-test runner in its README.
- [eslint-plugin-boundaries](https://github.com/javierbrea/eslint-plugin-boundaries) (7.4.5): classifies files by folder pattern, then says which kinds may depend on which. Runs inside ESLint. This is "layers".

### web-tree-sitter (npm, 0.27.3, MIT)

- [WebAssembly bindings](https://github.com/tree-sitter/tree-sitter/tree/master/lib/binding_web). Grammars load as `.wasm` files, often from their own npm packages.
- It is a parser with queries, not a linter. Messages, severities, globs and tests would be ours to write (my view).

### Comby (separate program)

- Structural [match and rewrite templates](https://comby.dev/docs/get-started) such as `if (:[condition])`. The [README](https://github.com/comby-tools/comby) installs it with brew, a curl script or from source; on Windows it needs WSL. Not suitable here.

### CodeQL (separate program; custom query language)

- The [license](https://github.com/github/codeql-cli-binaries/blob/main/LICENSE.md) bars use on code that is not open source, unless you hold GitHub Advanced Security. A desktop app cannot rely on it.

### Danger JS (npm, `danger` 14.3.0, MIT)

- Rules are JavaScript that ["runs after your CI, automating your team's conventions surrounding code review"](https://github.com/danger/danger-js). It is for rules about a change ("if A changed, B must change"), not about syntax. It is tied to hosted code review, so for luxebots the idea is useful and the tool is not (my view).

## Rules learned from examples or from words

### From code examples (research and industry)

- [Refaster](https://errorprone.info/docs/refaster) (Error Prone, Java; separate toolchain): a person writes before and after templates as Java methods. Nothing is learned.
- [Getafix](https://arxiv.org/abs/1902.06111) (2019, Facebook) learns fix patterns from past fixes. On 1,268 fixes in six bug categories, the top suggestion matched the human fix 12% to 91% of the time, by category. It fixes what an existing analyzer already found.
- [Refazer](https://arxiv.org/abs/1608.09000) (2016) synthesizes transformations from example edits. It learned the intended one in 83% of 59 scenarios from three C# projects.
- [RhoSynth](https://arxiv.org/abs/2204.08643) (2022) synthesizes Java rules from code changes. Over 30 rules were deployed in code review with precision "exceeds 75%" by developer feedback.

### From patches or words with language models

- [KNighter](https://arxiv.org/abs/2503.09002) (2025, preprint version read) has a model write Clang checkers from bug-fix patches, validates each against the original patch and refines away false positives. It reports 92 new Linux kernel bugs, 77 confirmed.
- [LintBench](https://arxiv.org/html/2611.28159v1) (2026 preprint) asks four models to write 113 Android Lint checks from a description, with hidden tests. Prompting alone passed 30% to 65% (pass@5); repair from compiler and test feedback plus retrieval reached 57% to 85%. Of checks that compiled but failed, 87% had false negatives. Limits: one framework; passing tests do not prove there are no false positives. My view: a generated rule may silently miss what it was written for, so the offending code must be a test case.
- [Asada et al.](https://arxiv.org/abs/2611.25918) (2026 preprint, one company) traced rules a model extracted from review comments. Of 56 clauses in 12 rules, only 2 were explicit in a source thread, 38 added conditions and 16 had no passage the authors could find. My view: the human must approve the rule text itself.

### Products

These keep natural language for a model to read, not a deterministic check.

- [Cursor Bugbot learned rules](https://cursor.com/blog/bugbot-learning) (2026, vendor): candidate rules come from reactions, replies and review comments, are promoted as signal grows and disabled when it turns negative. Its "resolution rate" (78.13% on 50,310 public PRs) is judged by a model; no precision per learned rule is given. [Docs](https://cursor.com/docs/bugbot): rules together are capped at 100,000 characters, beyond which "some rules may be omitted".
- [CodeRabbit learnings](https://docs.coderabbit.ai/knowledge-base/learnings) (vendor): natural-language preferences made from chat replies, used "as additional context or instructions". Approval is optional: the delay defaults to 0, and pending requests auto-approve after the delay.
- [Semgrep Memories](https://docs.semgrep.dev/semgrep-assistant/customize) (vendor): scoped text that shapes remediation and triage advice; it creates no rule.
- [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) (vendor): facts with code citations, expiring after 90 days without reinforcement by default. A stored fact "should not be relied on as a rule that will always be followed".
- [Copilot custom instructions](https://docs.github.com/en/copilot/concepts/prompting/response-customization): "do not guarantee that generated content will comply with a policy".

## What makes developers ignore a linter

### False positives and workflow

- [Tricorder](https://research.google.com/pubs/archive/43322.pdf) (Google, 2015) defines an effective false positive as "any report from the tool where a user chooses not to take action". New analyzers should be right at least 90% of the time. A not-useful click rate of 10% or more puts an analyzer on probation; above 25% it may be turned off at once. Checks that break the build need an effective false positive rate of "essentially zero", because warnings shown at build time are often ignored. By default most results show only on changed lines. Its limits: one company, and clicks are "an imperfect measure".
- [Johnson et al.](https://petertsehsun.github.io/soen7481/papers/icse13b.pdf) (ICSE 2013, a small study of 20 interviews): barriers were false positives, warning volume, hard-to-read messages (19 of 20) and poor workflow fit. Developers wanted quick fixes and a way to suppress one warning.
- [Facebook's Infer account](https://discovery.ucl.ac.uk/id/eprint/10084236/1/O%27Hearn%20AAM%20scaling-static-analysis-at-facebook.pdf) (CACM 2019): batch lists assigned to developers got a fix rate "near zero", although the authors thought false positives were under 20%. The same analysis at code-review time got over 70%. The authors measure fix rate and do not claim a false positive rate.

My view: an agent does not ignore a finding. It satisfies it, sometimes the wrong way.

### Agents and linters

- [Chen et al.](https://arxiv.org/html/2612.02421) (2026 preprint): agents told to make CI pass rarely suppressed real-bug warnings (at most 1.2%), but on trap cases cleared the warning and kept the bug in 22.5% to 75.0% of cases. CI with ruff or pylint exception rules still accepted 50.0% of wrong repairs; a check derived from the docstring accepted 0.6%. Limits: Python exception handling only, planted traps, small tasks.
- [Wynter](https://arxiv.org/abs/2611.29162v2) (2026 preprint; the author works for the maker of the checker tested): giving findings with location and repair goal raised the build-checked repair rate from 39% to 84% over all runs. Agents often "cleared a defect by deleting a newly added file": turning the deletion check off raised removals from 9 to 65 of 375 runs. Limits: 25 pull requests, one model family, no project tests run.
- [Zhang et al.](https://arxiv.org/abs/2604.11088) (2026 preprint): on a subset of SWE-bench Verified, random rule files helped as much as expert ones (+13.8 points), and the rules that helped alone were all negative constraints. My view: instruction files are weak evidence of obedience. A rule that matters needs a check.

### Adopting a rule in an old codebase

- [ESLint bulk suppressions](https://eslint.org/docs/latest/use/suppressions): `--suppress-rule` records today's violations in `eslint-suppressions.json`; new ones still fail; ESLint errors when recorded ones are gone, until `--prune-suppressions`. Only `"error"` rules can be suppressed.
- [Betterer](https://phenomnomnominal.github.io/betterer/docs/introduction) (npm): saves a test result in the repo like a snapshot and stops the code moving further from the goal. The `latest` tag of `@betterer/cli` is 6.0.0-alpha.1.

## Where a rule can be enforced for an agent

From the [hooks reference](https://code.claude.com/docs/en/hooks):

- `PreToolUse` sees the tool name and input and can deny, ask, or rewrite the input. It is the only place that stops an action before it happens. "Do not touch folder Z" and "never run command C" belong here.
- `PostToolUse` runs after the tool. It cannot block; it can show Claude the findings. "Always lint the edited file" belongs here.
- `Stop` can keep the agent working. There is a cap of 8 consecutive continuations, reset when a tool is called. After that the turn ends anyway.

Stated limits:
- A `PostToolUse` hook matching `Edit|Write` does not run when a Bash command or another process rewrites the file. A check at `Stop`, over the real diff, is still needed.
- The `if` filter for Bash is "best-effort". [Permission rules](https://code.claude.com/docs/en/permissions) do not match every spelling of a command (`git -C . push` is not matched by `Bash(git push *)`).
- A timed-out command hook on `PreToolUse` does not block the call, unless `onFailure: "block"` is set. In the Agent SDK, a callback hook that times out does block ([SDK hooks](https://code.claude.com/docs/en/agent-sdk/hooks)). On `Stop`, a timed-out callback counts as no decision.
- Text a hook gives Claude is capped at 10,000 characters.

Evidence that quick feedback helps: [SWE-agent](https://arxiv.org/pdf/2405.15793) (NeurIPS 2024) gave the agent an edit command whose linter discards invalid edits. On SWE-bench Lite (300 tasks, GPT-4 Turbo) it solved 18.0%, against 15.0% without linting and 10.3% without the edit command. Limits: the linter catches code-breaking errors, not house conventions, and the ablation is on one 2024 model.

## What cannot be a lint rule

My own sorting:

| Correction | Why not a lint | Use instead |
| --- | --- | --- |
| "Errors must reach the caller" | Needs the function's contract ([Chen et al.](https://arxiv.org/html/2612.02421)) | A test on the error path |
| "Always do W when V" across files | A file-local matcher sees one file | A change-level check (the Danger idea) or a test |
| "No module may reach the database except through R" | Needs the import graph | dependency-cruiser, boundaries |
| "Do not pass a user id where an order id goes" | Needs types | A distinct type and the type checker |
| "This name is misleading", "too clever" | Meaning | A reviewer model, advisory only, or the human |
| "Do not draw a conclusion from 100 rows" | A property of a run, not of source | A harness check on the recorded run |

## A ladder

All of this section is my synthesis. Order: cheapest and most certain first. Pick the highest rung that can express the correction.

| Rung | Engine and install | Human approves | Try on existing code first |
| --- | --- | --- | --- |
| 1. Path rule | luxebots' existing fence; nothing to install | The globs, and read or write | List the files the globs match |
| 2. Command rule | luxebots' existing command guard; nothing | The refused command and the message | Replay it over commands in past logs |
| 3. Import or layer rule | ESLint `no-restricted-imports`, Biome built-in, Ruff TID251 (pip in project), dependency-cruiser (npm), whichever the repo already has | The from and to sets | Run it; show the violation count and files |
| 4. Syntax pattern | ast-grep (npm) | The rule, the message, one invalid and one valid example | Test the examples, then scan the repo; show matches; the human marks any that are fine |
| 5. Type-level rule | The repo's type checker, typed ESLint rules | The type change itself, as a normal diff | Run the type check |
| 6. Test | The repo's test runner | The test, which must fail on the offending code | Run on old and fixed code |
| 7. Reviewer instruction | A line of text for the agents | The exact sentence | Cannot be tested; label it "advice, not enforced" |

Five conditions for rungs 1 to 4:
1. The invalid example is the code the human corrected. If the rule does not flag it, do not offer the rule.
2. At switch-on, existing matches become a baseline, or are fixed. Only new matches block.
3. The message says what to do instead, not only what is wrong.
4. The agent cannot edit the rule, the baseline, or add suppression comments without a human gate. Fewer findings after a deletion is not a pass.
5. Every rule can be switched off in one step. Record each hit and what the human did. A rule often overridden goes back to draft.

## What this means for luxebots

All options and judgments here are mine.

### First choice for syntax rules: ast-grep

Reasons, under the npm-only limit:
1. It is on npm with a library, so luxebots can run rules in process, whether or not the repo has a linter.
2. One rule format covers many languages, including the Python of research repos.
3. Rules are data, so a model-written rule cannot run code inside luxebots, unlike an ESLint or oxlint plugin.
4. `valid` and `invalid` tests are part of it.
5. A pattern looks like the code the human pointed at.

Why not the others: ESLint and oxlint custom rules are programs, mostly for the JavaScript family. Biome plugins have no test runner that I found. Semgrep is not on npm. Ruff has no custom rules. CodeQL's license excludes private code.

Against it: no types, no cross-file resolution, pre-1.0 version. Adding the dependency needs the owner's word under luxebots' own rules.

### Option A: path and command rules from a correction

- Needs: nothing.
- Guarantees: a denied Edit or Write does not happen.
- Cannot: stop every shell route to the same file. Check the diff at the end as well.
- Main risk: a glob that is too wide blocks real work.

### Option B: ast-grep rules proposed by `/retro` or by a correction

- Needs: `@ast-grep/napi` (npm) in luxebots. For languages beyond the built-ins, a `@ast-grep/lang-*` npm package. No YAML library if rules are written as JSON-style YAML that luxebots itself emits (to verify in a prototype). `@ast-grep/cli` only if we want its test runner; a valid/invalid loop over `napi` is short.
- Flow: the model drafts the rule and examples; luxebots runs the examples; scans the repo; the human sees rule, message and matches, then approves; the rule runs after each edit and again over the diff before the change slip.
- Guarantees: every new match of the approved pattern in scanned files is reported.
- Cannot: guarantee the pattern catches every way of writing the thing. Aliases and re-exports get through.
- Main risk: a rule that passes its two examples and misses the next variant, as LintBench's false negatives suggest. A weak rule also gives false comfort.

### Option C: write into the repo's own linter when it has one

- Needs: nothing new in luxebots; the repo's ESLint, Biome (npm) or Ruff, Semgrep (pip in project).
- Guarantees: the rule also works in CI and editors, without luxebots.
- Cannot: work where there is no linter.
- Main risk: four rule formats to generate and test. Start with import bans only.

### Option D: advice, honestly labelled

- Needs: nothing.
- Guarantees: nothing.
- Risk: the human believes it is enforced. Show the label in the UI and in the rule list.

Order: A, B, then C for import bans; D for the rest.

## Not found or uncertain

- I found no study that measures whether turning a human correction into a lint rule reduces repeat mistakes by a coding agent. The closest sources measure repair from findings or rules for review.
- I found no measured precision for Bugbot learned rules, CodeRabbit learnings, Semgrep Memories or Copilot Memory.
- Tricorder's tolerances come from human developers. I found no equivalent threshold for agents.
- I did not measure the speed of any engine, and found no comparable speed figures for ast-grep or Semgrep in what I read.
- I did not verify which languages `@ast-grep/napi` includes without extra packages, whether all `@ast-grep/lang-*` packages install cleanly on Windows, or whether the napi API applies `files`/`ignores` globs (luxebots may have to do that itself).
- The 2026 agent studies are preprints, one by a vendor.
