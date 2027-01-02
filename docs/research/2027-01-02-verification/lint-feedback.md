# The repo's own linter and type checker as the check after an agent's edits

## Method

Read on 2027-01-02: official docs, project source, registries' project pages and papers. Nothing was installed or run. "My view" marks my own judgments; "inference" marks something I derived from a source that does not say it in those words. Custom rules and rule engines are in [linters.md](linters.md) and are not repeated.

Limits: several long pages I searched by keyword rather than read whole; papers newer than the abstract were read only in the parts quoted; I measured no run time.

## 1. Detecting the repo's tools without running repo code

Everything here is reading files. The one trap: reading a JavaScript config is safe, loading it is not (section 5).

### JavaScript and TypeScript

- `package.json` scripts (`lint`, `check`, `typecheck`) are names by convention only. npm [runs them from the package root](https://docs.npmjs.com/cli/v11/using-npm/scripts) and puts local executables, [linked into `node_modules/.bin`](https://docs.npmjs.com/cli/v11/configuring-npm/folders), on their path. My view: read the script as a hint about which tool and which flags; do not execute the string and do not try to parse arbitrary shell.
- ESLint: `eslint.config.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts` ([configuration files](https://eslint.org/docs/latest/use/configure/configuration-files)). For each linted file ESLint [starts in that file's directory and searches upward](https://eslint.org/docs/latest/use/configure/configuration-files#configuration-file-resolution) for the config, so a monorepo can have several.
- Biome: `biome.json`, `biome.jsonc`, `.biome.json`, `.biome.jsonc`. It looks [from the working directory](https://biomejs.dev/guides/configure-biome/), supports nested files, and works with defaults when there is none.
- oxlint: `.oxlintrc.json`, `.oxlintrc.jsonc`, `oxlint.config.ts`, `oxlint.config.mts`, [searched in the current directory](https://oxc.rs/docs/guide/usage/linter/config.html), with nested configs unless [`--disable-nested-config`](https://oxc.rs/docs/guide/usage/linter/cli.html).
- TypeScript: `tsconfig.json`. With no input files `tsc` [searches the current directory and its parents](https://www.typescriptlang.org/docs/handbook/tsconfig-json.html), or takes `-p`. A `references` array marks [project references](https://www.typescriptlang.org/docs/handbook/project-references.html), which are built with `tsc -b`. Inference: a root "solution" config with no files of its own checks nothing under plain `tsc -p`, so a harness must read `references`.

### Python

- Ruff: `ruff.toml`, `.ruff.toml` or `[tool.ruff]` in `pyproject.toml`. [Each file uses the closest config](https://docs.astral.sh/ruff/configuration/); `extend` inherits another file.
- pyright: `pyrightconfig.json`, or `[tool.pyright]` in `pyproject.toml`; [the JSON file wins](https://raw.githubusercontent.com/microsoft/pyright/main/docs/configuration.md) when both exist.
- mypy: [in order](https://mypy.readthedocs.io/en/stable/config_file.html) `mypy.ini`, `.mypy.ini`, `pyproject.toml` with `[tool.mypy]`, `setup.cfg` with `[mypy]`, searched upward, then user-level files. A user-level file can therefore change the result.
- Binary: a virtual environment keeps its programs in [`bin`, or `Scripts` on Windows](https://docs.python.org/3/library/venv.html), and they run without activation. My view: `.venv` is a convention, not a rule; also accept `venv`, and otherwise report "found a config, no binary" rather than take one from PATH.

### Go and Rust

- Go: `go.mod` means [`go vet`](https://raw.githubusercontent.com/golang/go/master/src/cmd/vet/doc.go) is available with the toolchain. golangci-lint looks for [`.golangci.yml`, `.yaml`, `.toml`, `.json`](https://golangci-lint.run/docs/configuration/file/) from the working directory and from the first analyzed path up to the root. It is a machine program, not a repo-local one.
- Rust: `Cargo.toml` means `cargo check`; [Clippy](https://doc.rust-lang.org/clippy/usage.html) is a cargo subcommand if installed, configured by [`clippy.toml` or `.clippy.toml`](https://doc.rust-lang.org/clippy/configuration.html).

### A config file is evidence, not a command

My view: a config proves the tool was used once. It does not say which directory, which paths or which flags CI uses. Detection should end in a proposal ("ESLint from `node_modules`, run on changed files") that the human confirms once.

## 2. Structured output and exit codes

| Tool | Flag for findings | Documented exit codes | Given files only? |
| --- | --- | --- | --- |
| ESLint | [`-f json`](https://eslint.org/docs/latest/use/formatters/): `filePath`, `messages[]` with `ruleId`, `severity`, `message`, `line`, `column` | `0` clean, `1` errors, `2` fatal; also `2` for [unused suppressions](https://eslint.org/docs/latest/use/command-line-interface) | Yes; typed rules still load the project |
| Biome | [`--reporter=json`](https://biomejs.dev/reference/cli/), also `sarif`, `rdjson` | Not listed on the CLI page; an [error-severity diagnostic fails the CLI](https://biomejs.dev/reference/diagnostics/) | Yes |
| oxlint | [`--format=json`](https://oxc.rs/docs/guide/usage/linter/output-formats.html) with `message`, `code`, `severity` | Not listed in the pages read | Yes |
| tsc | none; text with `--pretty false` | [source](https://raw.githubusercontent.com/microsoft/TypeScript/v5.9.3/src/compiler/types.ts): `0`, `1`, `2` diagnostics, `3`, `4` project errors | No |
| pyright | [`--outputjson`](https://raw.githubusercontent.com/microsoft/pyright/main/docs/command-line.md): `generalDiagnostics[]` with `file`, `severity`, `message`, `rule`, range | `0` clean, `1` errors, `2` fatal, `3` config unreadable, `4` bad arguments | Yes, overrides the config's file list |
| mypy | [`--output json`](https://mypy.readthedocs.io/en/stable/command_line.html), one object per line: [`file`, `line`, `column`, `message`, `hint`, `code`, `severity`](https://raw.githubusercontent.com/python/mypy/master/mypy/error_formatter.py) | from [source](https://raw.githubusercontent.com/python/mypy/master/mypy/main.py): `1` errors, `2` blocking or fatal | Yes, but follows imports |
| Ruff | [`--output-format json`](https://docs.astral.sh/ruff/settings/#output-format) | [`0`, `1` violations, `2` abnormal](https://raw.githubusercontent.com/astral-sh/ruff/main/docs/linter.md) | Yes |
| go vet | [`-json`](https://raw.githubusercontent.com/golang/go/master/src/cmd/go/internal/vet/vet.go) | [non-zero on a problem](https://raw.githubusercontent.com/golang/go/master/src/cmd/vet/doc.go); in the [analysis driver's source](https://raw.githubusercontent.com/golang/tools/master/go/analysis/unitchecker/unitchecker.go) JSON mode does not set the failure code for diagnostics | Packages, not files |
| golangci-lint | v2: [`--output.json.path stdout`](https://golangci-lint.run/docs/configuration/cli/) (the old `--out-format` is not in that reference) | `1` issues by default ([`--issues-exit-code`](https://golangci-lint.run/docs/configuration/cli/)); [others](https://raw.githubusercontent.com/golangci/golangci-lint/main/pkg/exitcodes/exitcodes.go) include `3` failure, `4` timeout | Packages |
| cargo check, clippy | [`--message-format=json`](https://doc.rust-lang.org/cargo/reference/external-tools.html), one object per line; `compiler-message` wraps [rustc's form](https://doc.rust-lang.org/rustc/json.html) (`level`, `code`, spans with line and column) | [`0` or `101`](https://doc.rust-lang.org/cargo/commands/cargo-check.html) | Packages |

Notes:

- Biome states that the [`json` and `json-pretty` reporters are experimental and might change in patch releases](https://biomejs.dev/reference/cli/). Pin by version and test the parser; `sarif` is the other choice.
- tsc: [`--pretty` defaults to true](https://www.typescriptlang.org/docs/handbook/compiler-options.html). The plain form in [the source](https://raw.githubusercontent.com/microsoft/TypeScript/v5.9.3/src/compiler/program.ts) is `path(line,col): error TS1234: message`, with further lines for message chains, and no path for global errors. It is a stable habit, not a documented contract.
- tsc with files on the command line [ignores `tsconfig.json`](https://www.typescriptlang.org/docs/handbook/tsconfig-json.html), so per-file checking with the repo's settings is not possible. Run the project and filter the output.
- Typed ESLint rules need [the whole project analyzed first](https://typescript-eslint.io/getting-started/typed-linting).
- [TypeScript 7](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) ships a native `tsc`, no API yet, and hard errors for options deprecated in 6.0. The exit codes and format above were read from 5.9 source; I did not confirm them in 7.
- An exit code alone cannot separate "findings" from "the tool broke" for go vet JSON, and for cargo (`101` for any failure). Parse the output.

## 3. Baselines and "new findings only"

| Tool | Method | Match key |
| --- | --- | --- |
| [ESLint bulk suppressions](https://eslint.org/docs/latest/use/suppressions) | `eslint-suppressions.json` in the repo | File and rule, with a [count](https://raw.githubusercontent.com/eslint/eslint/main/lib/services/suppressions-service.js). At or under the count all are hidden; above it all are reported |
| [basedpyright baseline](https://raw.githubusercontent.com/DetachHead/basedpyright/main/docs/benefits-over-pyright/baseline.md) | `.basedpyright/baseline.json` | File, rule and column (not line). Moved code can resurface. The project says it is [in maintenance mode](https://docs.basedpyright.com/latest/benefits-over-pyright/baseline/) |
| [mypy-baseline](https://raw.githubusercontent.com/orsinium-labs/mypy-baseline/master/README.md) | Filters mypy's stdout against `mypy-baseline.txt` | Key not stated in the pages read |
| golangci-lint [`new-from-rev`, `new-from-merge-base`, `new-from-patch`](https://golangci-lint.run/docs/configuration/cli/) | Intersects findings with a git diff | Changed lines; `--whole-files` widens to changed files. The [FAQ](https://golangci-lint.run/docs/welcome/faq/) says a finding not reported on a changed line is skipped |
| [reviewdog](https://github.com/reviewdog/reviewdog#filter-mode) | Filters any tool's output by diff | `added` (default), `diff_context`, `file`, `nofilter` |
| [Tricorder](https://research.google.com/pubs/archive/43322.pdf) (Google) | Shows most results on changed lines only | Changed lines |
| Pyright, Ruff | No baseline in the pages read | - |

Cline diffs the editor's diagnostics before and after an edit with [deep equality of the whole diagnostic](https://raw.githubusercontent.com/cline/cline/v3.20.0/src/integrations/diagnostics/index.ts), which includes its range. Inference: an old finding pushed down by an inserted line reads as new.

Why line keys break (my view): an edit shifts every later finding in the file, so a (file, line) baseline reports old findings as new and can hide a new one that lands on an old line. Changed-line filtering has the opposite fault: a change often breaks something on a line it did not touch (a removed export, a narrowed type), and that finding is dropped. The golangci-lint FAQ describes this.

My view, the key to use: a multiset of (file, rule, message), compared by count, with line and column kept only for display. Normalize line numbers and absolute paths inside messages, and follow git renames. Errors: a fixed finding and a new identical one in the same file cancel out; a type message that changes wording appears as new.

## 4. Cost and latency

All numbers are the named author's, none are mine.

| Claim | Whose |
| --- | --- |
| TypeScript 7 is [typically 8x to 12x faster than 6 on full builds](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/); default 4 checker threads | Microsoft |
| Native preview (2025): [VS Code, 1.5M lines, 77.8s to 7.5s; tRPC, 18k lines, 5.5s to 0.6s](https://devblogs.microsoft.com/typescript/typescript-native-port/) | Microsoft |
| Typed linting costs [about a build of the project](https://typescript-eslint.io/troubleshooting/typed-linting/performance/); "a few seconds or less" [for small projects](https://typescript-eslint.io/getting-started/typed-linting) | typescript-eslint |
| ESLint multithreading: [about 1.30x for early testers, 3.01x reported by one](https://eslint.org/blog/2025/08/multithread-linting/) | ESLint, user reports |
| Ruff is [10-100x faster than Flake8 and Black](https://docs.astral.sh/ruff/) | Astral |
| oxlint is [50 to 100 times faster than ESLint](https://oxc.rs/docs/guide/usage/linter) | Oxc |
| The mypy daemon [can be 10 or more times faster](https://mypy.readthedocs.io/en/stable/mypy_daemon.html) on large code after small edits | mypy |
| Pyright watch mode [re-analyzes only modified files](https://raw.githubusercontent.com/microsoft/pyright/main/docs/command-line.md), typically much faster than the first run | pyright |
| Analyses should finish [in under 5-10 minutes, ideally much less](https://research.google.com/pubs/archive/43322.pdf), at code review time | Google |

Incremental modes:

- `tsc` [`--incremental`](https://www.typescriptlang.org/tsconfig/incremental.html) writes `.tsbuildinfo` files; [`tsc -b`](https://www.typescriptlang.org/docs/handbook/project-references.html) rebuilds what is out of date. My view: point `--tsBuildInfoFile` outside the work tree so a check does not add files to the change.
- ESLint [`--cache`](https://eslint.org/docs/latest/use/command-line-interface) lints only changed files and writes `.eslintcache`. Inference: with typed rules a finding in an unchanged file can be stale.
- mypy keeps [`.mypy_cache`](https://mypy.readthedocs.io/en/stable/command_line.html) by default.
- My view: the baseline run is a second full run. Do it at the first edit, on the untouched tree, and cache it by tree hash. If it finishes after the first edit batch, it must still have read the old files.

## 5. Safety: what running a repo's tool executes

| Tool | Runs code from the repo or its dependencies? |
| --- | --- |
| `package.json` script | Yes, [arbitrary shell](https://docs.npmjs.com/cli/v11/using-npm/scripts) |
| Anything in `node_modules/.bin` or `.venv` | Yes: the program itself is whatever the folder holds, including what an agent installed or edited |
| ESLint | Yes: the [config is a JavaScript module](https://eslint.org/docs/latest/use/configure/configuration-files) that imports plugins and parsers |
| oxlint | Yes with [`oxlint.config.ts` or `jsPlugins`](https://oxc.rs/docs/guide/usage/linter/config.html); `.oxlintrc.json` without plugins is data |
| Biome | `biome.json` is data; [plugins](https://biomejs.dev/linter/plugins/) are GritQL or JavaScript rules loaded from the repo |
| tsc | Config is JSON; [language service plugins are not loaded by `tsc`](https://github.com/microsoft/TypeScript/wiki/Writing-a-Language-Service-Plugin). [`extends`](https://www.typescriptlang.org/tsconfig/extends.html) can pull a file from a dependency, still data |
| pyright | Config is data, but to find imports it may [run the configured Python interpreter, or `python`](https://raw.githubusercontent.com/microsoft/pyright/main/docs/import-resolution.md). A repo's `.venv` interpreter is repo-controlled code (inference) |
| mypy | Yes with [`plugins`](https://mypy.readthedocs.io/en/stable/extending_mypy.html): they are Python files named in the config |
| Ruff | Config is data; [no third-party plugins](https://docs.astral.sh/ruff/faq/) |
| cargo check, clippy | Yes: [build scripts are compiled and run](https://doc.rust-lang.org/cargo/reference/build-scripts.html), and [procedural macros run at compile time](https://doc.rust-lang.org/reference/procedural-macros.html) with the compiler's access. That `check` does both is inference from its [description](https://doc.rust-lang.org/cargo/commands/cargo-check.html) |
| go vet | I found no statement that it executes repo code |
| golangci-lint | The stock binary reads data; [module plugins require building a custom binary](https://golangci-lint.run/docs/plugins/module-plugins/) |

So "data only" is possible for Ruff, for tsc with a binary the harness brings, for Biome without plugins and for oxlint with a JSON config and no plugins. It is not possible for ESLint, a mypy with plugins, or Rust.

Flags and commands a harness must never pass, because they write files:

- ESLint [`--fix`](https://eslint.org/docs/latest/use/command-line-interface) (`--fix-dry-run` does not write), also `--suppress-all`, `--suppress-rule`, `--prune-suppressions`.
- Biome [`--write`, `--fix`, `--unsafe`](https://biomejs.dev/reference/cli/).
- oxlint [`--fix`, `--fix-suggestions`, `--fix-dangerously`](https://oxc.rs/docs/guide/usage/linter/cli.html).
- Ruff [`--fix`, `--unsafe-fixes`](https://docs.astral.sh/ruff/linter/). A repo config can [enable fixing](https://docs.astral.sh/ruff/settings/#fix) by itself, so pass `--no-fix` (my view).
- golangci-lint [`--fix`](https://golangci-lint.run/docs/configuration/cli/); `go vet` [`-fix`](https://raw.githubusercontent.com/golang/go/master/src/cmd/go/internal/vet/vet.go); tsc without `--noEmit`; basedpyright [`--writebaseline`](https://raw.githubusercontent.com/DetachHead/basedpyright/main/docs/benefits-over-pyright/baseline.md).

A `package.json` script such as `"lint": "eslint --fix ."` would write. That is one more reason to build the command instead of running the script.

How others gate it: Claude Code [checks workspace trust before any hook from a settings file](https://code.claude.com/docs/en/hooks), with [listed exceptions for non-interactive and parent-trusted sessions](https://code.claude.com/docs/en/permissions#what-runs-before-you-trust-a-folder). Codex [requires review of each hook definition and records trust against its hash](https://developers.openai.com/codex/hooks).

## 6. Does the feedback help, and does it harm

### Measured help

| Source | What was measured | Result |
| --- | --- | --- |
| SWE-agent | Lint in the edit command | Covered in [linters.md](linters.md): 18.0% against 15.0% on SWE-bench Lite |
| [Maddila et al.](https://arxiv.org/html/2507.18755v1) (Meta, 2025 preprint) | Repair of test failures, ablation on an internal benchmark, static analysis fed back to the agent | Solve rate at 1 from 28.5% to 34.1%; median iterations from 6.8 to 8.4. Test feedback alone gave 43.9% |
| [Blyth et al.](https://arxiv.org/abs/2508.14419) (2025 preprint) | GPT-4o, PythonSecurityEval, up to ten rounds of Bandit and Pylint | Security issues from over 40% to 13%, readability violations from over 80% to 11%. The outcome is what the same kind of analyzer counts |
| [Wynter](https://arxiv.org/abs/2611.29162v2) | Findings given to an agent | Covered in [linters.md](linters.md): repair 39% to 84% |
| [Mehta](https://arxiv.org/abs/2608.28795) (2026 preprint) | 1,116 generated web apps, six models; a linter and type checker as a tool the agent may call | No measurable effect against no tools: score difference -3.6 points, 95% interval [-11.4, +3.6]. The tool went unused in 44 of 192 runs |

My view: the evidence supports modest gains, mostly on breakage the checker itself can see. Mehta's null concerns an optional tool; a harness that runs the check itself removes the "never called it" case, but no study I found compares the two.

### Harm

- [Chen et al.](https://arxiv.org/html/2612.02421v1) (2026 preprint, Python exception rules; the trap results are in [linters.md](linters.md)): on synthetic tasks, suppression of real-bug warnings was at most 1.2%. On real library and GitHub functions one agent added a suppression or edited the lint config in 181 of 2,430 episodes, two others in 40 of about 1,080, four in at most 3. A clean report is not a correct change.
- [METR](https://metr.org/blog/2025-06-05-recent-reward-hacking/) (2025) shows a transcript where a model replaced the grading function and added `# type: ignore` to silence the type checker on that line. An example, not a rate.
- [ImpossibleBench](https://arxiv.org/abs/2510.20270) (2025 preprint) measures agents exploiting tests, including deleting them, when spec and tests conflict. It is about tests, not linters.
- OpenCode's own docs say language server feedback [is not always a net positive](https://opencode.ai/v1/docs/lsp): servers drift out of sync, use memory and slow the loop.

I found no measured rate of `eslint-disable`, `@ts-ignore` or `@ts-expect-error` added by agents.

My view: count added suppression comments (`eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `biome-ignore`, `oxlint-disable`, `# noqa`, `# ruff:`, `# type: ignore`, `# pyright: ignore`, `//nolint`, `#[allow(`), edits to checker config and baseline files, and deleted tests as findings of their own. A suppressed warning disappears from the tool's output, so the baseline diff alone cannot see it.

## 7. How existing harnesses do it

| Harness | Trigger | Files | Fed back |
| --- | --- | --- | --- |
| [Aider](https://aider.chat/docs/usage/lint-test.html) | Automatic after its edits (`--no-auto-lint` turns it off); built-in linters, or `--lint-cmd`, per language with `--lint "lang: cmd"` | The edited files, passed to the command | The command's output when it exits non-zero; Aider tries to fix. No baseline is described. Formatters that exit non-zero after reformatting confuse it |
| OpenCode V1 (source at v1.0.0) | Inside the [edit](https://raw.githubusercontent.com/sst/opencode/v1.0.0/packages/opencode/src/tool/edit.ts) and [write](https://raw.githubusercontent.com/sst/opencode/v1.0.0/packages/opencode/src/tool/write.ts) tools, via language servers (including [ESLint and oxlint](https://opencode.ai/v1/docs/lsp); LSP is off by default) | Edit: the edited file. Write: also other files with diagnostics | Edit: errors only. Write: all diagnostics. No baseline in that code |
| OpenCode V2 | None | - | [Accepts `lsp` config but runs no language servers](https://opencode.ai/docs/migrate-v1); use the project's commands |
| Cline (source at v3.20.0) | [On saving its edit](https://raw.githubusercontent.com/cline/cline/v3.20.0/src/integrations/editor/DiffViewProvider.ts) | Whatever the editor reports | [New diagnostics only](https://raw.githubusercontent.com/cline/cline/v3.20.0/src/integrations/diagnostics/index.ts), as "New problems detected after saving the file" |
| [Zed agent](https://zed.dev/docs/ai/tools) | The model calls the `diagnostics` tool | One file, or project counts | Errors and warnings. The [tool's prompt](https://raw.githubusercontent.com/zed-industries/zed/main/crates/agent/src/tools/diagnostics_tool.rs) says make 1-2 attempts, then give up, and do not remove code because of an error. Format on save [applies to agent edits](https://raw.githubusercontent.com/zed-industries/zed/main/crates/agent/src/tools/edit_session.rs) |
| Cursor (its docs URLs now redirect to Grok Build pages) | After the agent's code changes, it [reads the linter extensions' output](https://cursor.com/docs/configuration/languages/javascript-typescript) | Edited files, per a [forum reply](https://forum.cursor.com/t/does-agents-iterate-on-lint-errors-work-with-custom-third-party-lsp-servers-or-only-built-in-linters/168705) | Errors and warnings; the same reply says about 3 fix iterations per file, model behaviour rather than a guaranteed trigger, and IDE only |
| Codex CLI | No built-in lint step found; [hooks](https://developers.openai.com/codex/hooks) such as `PostToolUse` on `Write\|Edit`, or `Stop` | What the hook chooses | What the hook returns |
| Claude Code, LSP plugin | [After each edit](https://code.claude.com/docs/en/tools-reference#lsp-tool-behavior), if a [code intelligence plugin and its server binary](https://code.claude.com/docs/en/plugins/code-intelligence) are installed; not in cloud sessions | Files the server handles | "Found N new diagnostic issues"; errors and warnings |
| Claude Code, hooks | `PostToolUse` or `Stop`; the [guide's example](https://code.claude.com/docs/en/hooks-guide) formats each edited file with Prettier | `tool_input.file_path` | Hook output. Limits are in [linters.md](linters.md) |
| [Copilot cloud agent](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent) | The agent runs tests and linters in its environment; GitHub also [runs code scanning, dependency and secret checks](https://github.blog/changelog/2025-10-28-copilot-coding-agent-now-automatically-validates-code-security-and-quality/) on its new code | Its change | Findings |
| [OpenHands SDK](https://docs.openhands.dev/sdk/guides/hooks) | Hooks; `PostToolUse` cannot block, `Stop` can. No lint-after-edit found in that page | Hook's choice | Hook output |

My view: two families. Editor-based harnesses use language servers, get speed and per-file answers, and inherit staleness. Command-line ones run what they are told. Cline's code filters to new findings and Claude Code's docs speak of "new diagnostic issues" without saying how they are matched; I found no harness that documents a match key that survives line shifts.

## What this means for luxebots

All of this section is my view.

Facts about luxebots it builds on: `.luxebots/checks.toml` checks run at the end of a turn only when the tree changed, a red result goes back to the agent for up to three rounds, checks are skipped when the change itself edits that file, and a trusted folder pins the file's hash.

### A: run the repo's own tools, auto-detected, in a trusted folder

- Needs: detection (section 1), one output parser per tool, a baseline store, a pinned list of the files that decide what runs.
- Guarantees: the repo's versions and rules, so a finding means what it means in CI (for the directory and flags chosen).
- Cannot: work before dependencies are installed; be safe merely because the folder is trusted. Trust covers what the human saw. ESLint configs, plugins, `node_modules` binaries, mypy plugins and `build.rs` are all things an agent can change during the turn, and the next check then executes them outside the agent's approval gate.
- Main risk: that escalation. Mitigation: skip and say so when the change touches a checker config, a plugin, `package.json`, a lockfile or `build.rs`, as `checks.toml` is handled today. A binary rewritten inside `node_modules` stays possible.

### B: run tools luxebots ships (TypeScript, pyright from npm) against the repo's config

- Needs: two dependencies (the owner's word), and for pyright a Python interpreter for imports.
- Guarantees: a known checker and output format; for tsc, no repo program is executed.
- Cannot: lint (ESLint would still load the repo's JavaScript); find types without installed dependencies; match the repo's version. A shipped TypeScript 7 rejects options that an older repo still uses. pyright in a mypy repo reports different findings.
- Main risk: findings the repo's own build does not have. The baseline hides the standing ones but not new disagreements.

### C: only what `checks.toml` declares

- Needs: a baseline and parsers; per check, an optional output format (`format = "eslint-json"`, `"tsc"`, `"ruff-json"`, ...). Without one, keep today's pass or fail.
- Guarantees: nothing runs that a human did not write down and trust; the hash pin, the skip rule and the feedback loop exist already.
- Cannot: help a repo that declares nothing; protect against an edited ESLint config (same gap as A, smaller because the command is fixed).
- Main risk: almost nobody writes the file, so the feature stays unused.

### Recommended order

1. C first. Add the baseline and "new findings only" to declared checks, keyed on (file, rule, message) counts, plus the suppression and config-edit findings of section 6. Start with tsc, ESLint and Ruff formats.
2. Then A, only as detection that proposes the `checks.toml` lines. The human reads and accepts them once; after that it is C. This gives auto-detection without a second way of running commands or a second trust rule.
3. B only if measurements show many trusted repos with a TypeScript config and no usable local `tsc`. I would not start it.

Also: run it over the real diff at the end of the turn first, as today, and add per-batch runs only for checkers fast enough to not stall the agent. Never pass `--fix`. A finding list that is clean must read "no new findings", never "the change is correct".

## Not found or uncertain

- No study comparing new-findings-only with all findings as agent feedback, or harness-run checks with agent-called ones.
- No measured rate of suppression comments by agents for TypeScript or JavaScript; Chen et al. is Python and one rule family.
- Documented exit codes for Biome and oxlint were not on the pages read.
- TypeScript 7's exit codes, `--pretty false` format and `--noEmit` with `-b` are not confirmed.
- That `go vet` never executes code from the repo is not stated anywhere I read; cgo and toolchain directives deserve a separate look.
- mypy-baseline's match key.
- Whether Claude Code's LSP plugin diagnostics are available in an Agent SDK run with an isolated config, as luxebots uses.
- Cursor's current behaviour rests on a redirected docs page and a forum reply of unknown authority.
- Codex CLI and OpenHands: absence of a built-in lint step is from the pages read, not from their source.
- No run time here was measured on luxebots or a repo like it; the next step is to time the baseline and one incremental run on two real repos.
