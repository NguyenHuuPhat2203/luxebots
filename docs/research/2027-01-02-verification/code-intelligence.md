# Code intelligence for agents run through Claude Code and the Agent SDK

## Method

Read on 2027-01-02: the Claude Code docs, its changelog, the official plugin marketplace file, the Agent SDK TypeScript docs, npm registry records, project install docs, research papers on arXiv, two first-hand field reports from 2026, and vendor docs.

Read in detail (method and limits): the 2026 LSP-versus-grep token study, SWELSP, SWE-agent (ablation table), monitor-guided decoding, RepoGraph (limits), Scott Spence's LSP test. Read only in part: LocAgent, CodePlan, AutoCodeRover. Type-constrained decoding: abstract only.

Could not open or got nothing useful from: the Amp manual and the Junie docs (no statement about indexing or language servers in the text I received). The web search tool returned model-written summaries, so I used it only to find pages and cite only pages I fetched.

One local check: in the luxebots repo, `tsc --lsp --stdio` from TypeScript 7.0.2 with closed input exited with code 0. I sent no request.

## What Claude Code already has

**The LSP tool.** "Code intelligence via language servers: jump to definitions, find references, report type errors and warnings" ([tools reference](https://code.claude.com/docs/en/tools-reference), 2026). It can also give type information, list file and workspace symbols, find implementations and trace call hierarchies. It is inactive until a code intelligence plugin is installed. The docs say it is read-only ([code intelligence](https://code.claude.com/docs/en/plugins/code-intelligence)). So there is **no rename**.

**Diagnostics after edits.** After Claude edits a file a server handles, it "receives the errors and warnings the server reports" ([same page](https://code.claude.com/docs/en/plugins/code-intelligence)). The server "starts the first time Claude edits a file with one of the plugin's extensions". In [cloud sessions](https://code.claude.com/docs/en/tools-reference) plugin language servers are not started.

**Official plugins.** C/C++ (`clangd`), C# (`csharp-ls`), Go (`gopls`), Java (`jdtls`), Kotlin (`kotlin-lsp`), Liquid (by Shopify), Lua, PHP (`intelephense`), Python (`pyright-langserver`), Ruby (`ruby-lsp`), Rust (`rust-analyzer`), Swift (`sourcekit-lsp`), TypeScript and JavaScript (`typescript-language-server`) ([table](https://code.claude.com/docs/en/plugins/code-intelligence)). There is none for Svelte or Vue. The user installs the server binary; it must be on `PATH`.

**Configuration.** A plugin holds `.lsp.json`, or `lspServers` in `plugin.json`. Required: `command`, `extensionToLanguage`. Optional: `args`, `transport`, `env`, `initializationOptions`, `settings`, `workspaceFolder`, `startupTimeout`, `shutdownTimeout`, `requestTimeout`, `restartOnCrash`, `maxRestarts`, `diagnostics` ([manifest reference](https://code.claude.com/docs/en/plugins/manifest-reference)). `diagnostics` is "Whether to push diagnostics into context after edits. Defaults to `true`". `command` may have "No spaces unless the value starts with `/`". Each extension gets one server ([components](https://code.claude.com/docs/en/plugins/components)).

**Memory, start-up, limits.** "Language servers such as `rust-analyzer` and `pyright` index the whole project"; the docs' remedy for high memory is to disable the plugin ([troubleshooting](https://code.claude.com/docs/en/plugins/troubleshooting)). Requests time out after 60000 ms by default ([manifest](https://code.claude.com/docs/en/plugins/manifest-reference)). The docs give no memory figure. In monorepos a badly configured server can report false unresolved imports.

**Known defects.**
- [Issue 76870](https://github.com/anthropics/claude-code/issues/76870), open, 2026: the first query can run before indexing ends and returns a truncated result; files changed by Bash, `git checkout` or a formatter can stay unseen. A comment reports the first problem still on 2.1.296.
- [Spence, 2026](https://scottspence.com/posts/revisiting-lsp-in-claude-code) (one developer, one small project): the first call of a session was wrong "in 18 of the first 19 sessions". Setting `initializationOptions.tsserver.useSyntaxServer` to `never` fixed all twelve test sessions. Diagnostics were late: in two short sessions a type error went unreported; in a longer one it arrived "about 30 seconds later".
- Fixed: LSP in SDK sessions ([SDK issue 123](https://github.com/anthropics/claude-agent-sdk-typescript/issues/123), closed 2026) and LSP missing in interactive subagents ([issue 84125](https://github.com/anthropics/claude-code/issues/84125), "fixed in Claude Code 2.1.280").

**What a host program can do** ([SDK TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript), [SDK plugins](https://code.claude.com/docs/en/agent-sdk/plugins), 2026):
- `plugins: [{ type: "local", path: "..." }]` loads a plugin folder for one run. `"local"` is the only type.
- `reloadPlugins({ addPlugins: [...] })` adds one mid-session. Its held-back response has `lsp_tool_change`.
- `settingSources: []` skips user, project and local settings. `plugins` is a separate option.
- `createSdkMcpServer({ name, tools, alwaysLoad })` and `tool(name, description, schema, handler, { annotations, searchHint, alwaysLoad })` make in-process tools, passed in `mcpServers`. They are deferred behind tool search unless `alwaysLoad: true`.
- A `PostToolUse` hook can set `additionalContext` to append text to a tool result ([SDK hooks](https://code.claude.com/docs/en/agent-sdk/hooks)).
- `env` replaces the subprocess environment, so spread `process.env` when adding to `PATH`.

I found no SDK option that takes an LSP configuration directly. The route is a plugin. [My inference] luxebots restricts built-ins with `tools:`, so `"LSP"` would have to be in that list. I did not test whether diagnostics arrive without it.

## Language servers and analysers on npm

Versions and dates are the npm `latest` on 2027-01-02.

| Package (install: npm) | Version | Also needs, and notes |
| :- | :- | :- |
| [`typescript`](https://www.npmjs.com/package/typescript) | 7.1.2 (Dec 2026) | Nothing else. Native binary with its own LSP mode |
| [`typescript-language-server`](https://www.npmjs.com/package/typescript-language-server) | 6.1.0 | Its readme says to install `typescript@6`; Node >=22.22.2 |
| [`@typescript/native-preview`](https://www.npmjs.com/package/@typescript/native-preview) | 7.0.0-dev.20260707.2 | Exists; the former preview channel of TypeScript 7 |
| [`pyright`](https://www.npmjs.com/package/pyright) | 1.1.414 | 19 MB unpacked. Needs a Python environment to resolve imports |
| [`basedpyright`](https://www.npmjs.com/package/basedpyright) | 1.40.3 | 28 MB. Its docs [recommend the pip package](https://docs.basedpyright.com/latest/installation/command-line-and-language-server/) |
| [`vscode-langservers-extracted`](https://www.npmjs.com/package/vscode-langservers-extracted) | 4.10.0 (May 2024) | HTML, CSS, JSON, ESLint, Markdown. [My note] ESLint needs the project's ESLint |
| [`bash-language-server`](https://www.npmjs.com/package/bash-language-server) | 5.8.1 | Node >=20. Linting needs [`shellcheck`](https://github.com/bash-lsp/bash-language-server) (separate program) |
| [`yaml-language-server`](https://www.npmjs.com/package/yaml-language-server) | 2.0.0 | Node >=22.13 |
| [`@vue/language-server`](https://www.npmjs.com/package/@vue/language-server) | 3.4.5 | Peer `typescript` |
| [`svelte-language-server`](https://www.npmjs.com/package/svelte-language-server) | 0.19.3 | Peer `typescript ^5.9.2 \|\| ^6.0.2`, so not TypeScript 7 |
| [`intelephense`](https://www.npmjs.com/package/intelephense) | 1.18.5 | [Freemium](https://intelephense.com/): diagnostics, definition, references free; rename is paid |

**TypeScript 7 matters here.** [TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) (Jul 2026) shipped "support for the language server protocol" and "does not ship with an API"; [7.1](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/) (Dec 2026) added a new API. The official `typescript-lsp` plugin still starts `typescript-language-server`, which runs `tsserver` from TypeScript 6 or older. A replacement is a small plugin that runs `tsc --lsp --stdio`. [Byron Wall](https://byroni.us/blog/one-typescript-server-per-agent-session) (2026, one machine) did this: one process instead of four, 414 MB against 996 MB, first diagnostics 0.4 s against 3.2 s. He also found that TypeScript 7 stops at removed tsconfig options (`baseUrl`, `moduleResolution: "node"`, `target: "es5"`) and then type-checks nothing.

**Not available from npm** (each is a separate program and needs the owner's word):
- `rust-analyzer`: [rustup or a binary](https://rust-analyzer.github.io/book/installation.html). The npm name is a "security holding package".
- `gopls`: [`go install`](https://go.dev/gopls/). The npm name is a security holding package.
- `clangd`: [LLVM or a system package manager](https://clangd.llvm.org/installation). The npm package `clangd` is an old 0.0.0 upload from 2020; do not use it.
- `jdtls`: [needs Java 25 or newer](https://github.com/eclipse-jdtls/eclipse.jdt.ls).
- `ruff`: [pip in the project](https://docs.astral.sh/ruff/installation/). The npm name `ruff` is unrelated. Astral publishes a WASM build, [`@astral-sh/ruff-wasm-nodejs`](https://www.npmjs.com/package/@astral-sh/ruff-wasm-nodejs) 0.17.8 (npm), which I did not try.

## Without a language server

**tree-sitter (npm).** [`web-tree-sitter`](https://www.npmjs.com/package/web-tree-sitter) 0.27.3 runs parsers as WASM; each grammar is a separate `.wasm` file ([readme](https://github.com/tree-sitter/tree-sitter/blob/master/lib/binding_web/README.md)). Prebuilt grammar sets: [`@vscode/tree-sitter-wasm`](https://www.npmjs.com/package/@vscode/tree-sitter-wasm) (npm, 22 MB) and [`tree-sitter-wasms`](https://www.npmjs.com/package/tree-sitter-wasms) (npm, 52 MB). It parses syntax. It does not resolve types or imports.

**Aider's repository map** (Aider itself is a Python program, pip). It [parses files with tree-sitter to extract definitions](https://aider.chat/2023/10/22/repomap.html), then runs "a graph ranking algorithm" on a graph where "each source file is a node and edges connect files which have dependencies", and keeps what fits a token budget, [1k tokens by default](https://aider.chat/docs/repomap.html). Sources: 2023 post and current docs.

**SCIP indexers (npm).** [`@sourcegraph/scip-typescript`](https://github.com/sourcegraph/scip-typescript) 0.6.2 (Nov 2026, Node >=22.23.4, bundles its own `typescript`) and [`@sourcegraph/scip-python`](https://github.com/sourcegraph/scip-python) 0.6.8 (a pyright fork, Python 3.10+). They write a batch index. The scip-python readme warns of out-of-memory errors and suggests an 8 GB heap. [My view] Wrong shape for code that changes every minute.

**Stack graphs.** Dead: the [repository](https://github.com/github/stack-graphs) is archived, "no longer supported or updated by GitHub".

**ast-grep** ([readme](https://github.com/ast-grep/ast-grep)): search and rewrite by syntax pattern. `@ast-grep/cli` or `@ast-grep/napi` (npm), or `ast-grep-cli` (pip). It matches syntax, so it cannot tell two same-named symbols apart by type.

## Does it help agents: evidence

**Feedback on edits helps.**
- [SWE-agent](https://arxiv.org/abs/2405.15793) (2024). Its edit command rejects an edit that a linter says introduces a syntax error. Pass@1 on 300 SWE-bench Lite tasks: 18.0% with the linter, 15.0% without. This is syntax only, not types, with GPT-4 Turbo. Search mattered more: a summarized search scored 18.0%, no search tool 15.7%, a one-result-at-a-time search 12.0%.
- [CodePlan](https://arxiv.org/abs/2309.12499) (2023, GPT-4-32k). Dependency analysis plans which files to edit next. It got 5 of 6 repositories to pass validity checks; the baselines, including "build, read the errors, fix", got none. Small sample, C# and Python migrations.

**Checking while the model generates helps, but a host cannot do it.**
- [Monitor-guided decoding](https://arxiv.org/abs/2306.10763) (2023, Java method completion): compilation rate up by a relative 21.77% to 24.69%. The authors say it gives no guarantee of functional correctness.
- [Type-constrained decoding](https://arxiv.org/abs/2504.09246) (2025, TypeScript): "reduces compilation errors by more than half" on HumanEval and MBPP.
- [My note] Both steer token choice. The Claude API does not give a host that control.

**Code graphs for finding where to edit.**
- [RepoGraph](https://arxiv.org/abs/2410.14684) (2024): "average relative improvement of 32.8%". GPT-4 series, Python, SWE-bench Lite only.
- [LocAgent](https://arxiv.org/abs/2503.09089) (2025, Python). Its own ablation, run with a fine-tuned 7B model, is sobering. Function-level accuracy@10: 71.53 full, 66.06 without graph traversal, 60.22 without the keyword index, 53.28 without entity search. The plain search parts count for more than the graph.
- [AutoCodeRover](https://arxiv.org/abs/2404.05427) (2024): searches the syntax tree for classes and methods; 19% on SWE-bench Lite. I found no ablation of that search against text search.

**LSP tools against grep: small or no gain.**
- [Xu, token study](https://arxiv.org/abs/2608.13568) (2026 preprint). Tiny: a few small libraries, about 6 tasks per class. Claude Opus 4.8, Sonnet 4.6, Haiku 4.5.
  - Finding files to change (Opus): all succeeded; tokens-to-success 920 grep only, 971 LSP only. With both offered, the agent made 0 LSP calls.
  - Listing call sites: F1 0.706 grep, 0.778 LSP; precision 0.76 against 1.00; recall the same (0.66); LSP used 19% more tokens.
  - The gain follows name collisions, not language. It is nil where names are distinctive.
  - Multi-file renames: grep passed 1.00, location-only LSP 0.67, LSP with the source line in each result 0.83. Comments and strings are not references.
  - A cold pyright returned only the definition until the referencing files had been opened.
  - Limits stated: small N, small likely-memorised libraries, no large repositories.
- [Spence](https://scottspence.com/posts/revisiting-lsp-in-claude-code) (2026, Opus 5.5, 54 sessions): grep only, LSP only and both all got references right; grep was fastest and cheapest (9 to 15 s against 16 to 29 s LSP only). His verdict: "Diagnostics are the reason to have it."

**A positive 2026 result needs an adapted interface.** [SWELSP](https://arxiv.org/abs/2612.29124) (Dec 2026 preprint) adds symbol addresses to grep output and tracebacks. API cost fell 10.1 to 21.3% on SWE-bench Multilingual with pass rate kept. In the same paper, adding Serena or an Aider-style map to OpenHands *increased* tokens and cost, because they added to shell search and did not replace it. Models were DeepSeek and GPT-5.5, not Claude.

**Vendor statements.**
- Boris Cherny of Anthropic (2025, vendor): ["In our testing we found that agentic search out-performed RAG"](https://news.ycombinator.com/item?id=43164253). On the [Latent Space podcast](https://latent.space/p/claude-code/) he called the evidence "mostly vibes". This is about embedding indexes, not language servers.
- Anthropic's [large-codebase post](https://claude.com/blog/how-claude-code-works-in-large-codebases-best-practices-and-where-to-start) (May 2026, vendor) says LSP gives "symbol-level precision" and that grep for a common name in a large codebase "returns thousands of matches". No figures for LSP.
- [Cursor](https://cursor.com/blog/semsearch) (2025, vendor): semantic search added to grep gave "12.5% higher accuracy" on codebase questions, but code retention rose only 0.3% (2.6% above 1,000 files). Embeddings, not LSP.

[My reading] Diagnostics have the best case. Navigation by LSP pays only when names collide or repositories are large, and nobody has measured the large case well. None of these studies measures verification or wrong conclusions.

## What other tools do

| Tool | What its docs say | Kind |
| :- | :- | :- |
| Cursor | [Semantic search with its own embedding model, plus grep](https://cursor.com/blog/semsearch). The [current docs page](https://cursor.com/docs/context/codebase-indexing) describes a local "Instant Grep" index | Index and search |
| Copilot cloud agent and VS Code | [Semantic code index](https://docs.github.com/en/copilot/concepts/context/repository-indexing); VS Code agents also have [grep and "Usages"](https://code.visualstudio.com/docs/copilot/reference/workspace-context) (references, implementations, definition) | All three |
| Copilot CLI | [Uses configured LSP servers](https://docs.github.com/en/copilot/concepts/agents/copilot-cli/lsp-servers) in preference to text search; includes Rename | Language server |
| Zed | Tools include [`diagnostics` and `grep`](https://zed.dev/docs/ai/tools); its docs pair renames with grep | Diagnostics and search |
| JetBrains Junie | I found no statement in its docs | Unknown |
| Codex | Open request for [LSP in the CLI](https://github.com/openai/codex/issues/8745). A user report (Dec 2026) shows the Codex App [starting a bundled Kotlin language server](https://github.com/openai/codex/issues/69575), which used far too much memory | Partly |
| Amp | Manual did not yield text | Unknown |
| Serena | An [MCP server](https://oraios.github.io/serena/01-about/035_tools.html) with reference search, rename and diagnostics over [40+ languages](https://github.com/oraios/serena). [Installed with `uv`](https://oraios.github.io/serena/02-usage/010_installation.html) (separate program) from a Python package | Language server |

## Options

Everything in this section is my synthesis.

### A. Claude Code's plugin mechanism, with servers luxebots brings from npm

The app writes a plugin folder with `.lsp.json` and passes it in `plugins`.
- **Needs:** npm: `typescript` (for `tsc --lsp`), `pyright`. The project's `.venv` for Python imports. Nothing separate.
- **Gives:** diagnostics after edits; definition, references, hover. No rename.
- **Cost:** little code. One server set per agent process. TypeScript: about 414 MB per session with one file open (Wall), 725 to 935 MB with the old server (Spence). I have no figure for pyright.
- **Cannot guarantee:** that diagnostics arrive before the agent says "done", or that a reference list is complete.
- **Main risk:** the open cold-start and stale-file defects. A lesser one: `command` may not contain spaces on Windows paths, so the app needs a shim on `PATH`.

### B. Language servers in the host, tools through the in-process MCP server

- **Needs:** npm: the servers and an LSP client library or a small JSON-RPC client.
- **Gives:** everything, including rename; one warm server per workspace shared by agents; waiting for indexing; source lines inline in results; re-reading changed files.
- **Cost:** the most code: lifecycle, restarts, file sync, worktrees.
- **Cannot guarantee:** that the model uses the tools. The token study saw 0 LSP calls where grep was enough.
- **Main risk:** a large subsystem for a gain that evidence shows is small in the common case. MCP tools are also deferred by tool search unless `alwaysLoad` is set.

### C. Diagnostics only, by running the compiler's checker

After the agent's edits, the host runs the checker and hands back only the new errors for changed files, through a `PostToolUse` or turn-end hook.
- **Needs:** npm: `typescript` (`tsc --noEmit -p`), `pyright` ([`--outputjson`, `--pythonpath`](https://github.com/microsoft/pyright/blob/main/docs/command-line.md), file list). No server.
- **Gives:** a deterministic answer that reads the disk, so shell edits and `git checkout` are covered. No index to warm. Nothing stays in memory.
- **Cost:** one check per batch. TypeScript 7 full builds took 1.47 s for playwright and 10.6 s for vscode on Microsoft's machine, with about 0.9 GB and 4.2 GB peak ([7.0 post](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/), vendor). Run once per batch of edits, not per edit.
- **Cannot guarantee:** behaviour. It proves only that the checker is silent. No navigation.
- **Main risk:** noise from errors that were there before. Take a baseline before the first edit and report the difference.

### D. A tree-sitter symbol map for other languages

- **Needs:** npm: `web-tree-sitter` plus a grammar set and tag queries.
- **Gives:** an outline and candidate definitions for many languages. No types, no reliable references.
- **Cost:** parsing on demand; 22 to 52 MB of grammars to ship.
- **Main risk:** in SWELSP an Aider-style map raised cost. I would not build it now.

### Recommended first step: C

1. luxebots already runs the repo's checks at turn end and owns its hooks. C extends a pattern it has: an earlier, narrower check.
2. The best evidence for gain is feedback on edits (SWE-agent, and Spence's verdict). The evidence for navigation tools is weak.
3. It is the only option whose answer does not depend on server timing. That fits the owner's aim: no conclusion without warrant. [My view] "Not checked" and "checked, no errors" must be shown as different states: a missing `.venv`, a rejected tsconfig, or no checker for the language must never read as a pass.
4. It needs only npm packages and no resident process.

Two cautions. Use the checker binary that luxebots ships, not the one in the repository's `node_modules`: the latter is repository code that would run outside the approval gate. And this cannot check a TypeScript 6 project whose tsconfig uses removed options; there, say "not checked" or rely on the repo's own check command.

Then measure: how often the turn-end check still fails, and turns and cost per task, with and without. Add A (with the `tsc --lsp` plugin, not the official TypeScript one) only if navigation on large repositories proves to be a real cost. Keep B for the day rename or a shared warm index is needed.

## What this means for luxebots

| Option | Installed how | Can guarantee | Cannot guarantee | Main risk |
| :- | :- | :- | :- | :- |
| C: checker after edits | npm | The checker ran and this is what it said | Correct behaviour | Baseline noise |
| A: LSP plugin | npm, plus project `.venv` | Nothing firm; best-effort diagnostics and navigation | Timing, completeness | Open Claude Code defects |
| B: host MCP tools | npm | What the host code enforces, such as waiting for the index | That the agent calls them | Size of the subsystem |
| D: symbol map | npm | Syntax-level outline | References, types | Adds tokens |
| Go, Rust, C/C++, Java via A | separate program (owner's word) | As A | As A | Install burden, memory |

One more point for the product [my view]: if a user has installed the official `typescript-lsp` plugin, check how it behaves in a TypeScript 7 repository such as luxebots itself before relying on it.

## Not found or uncertain

- No study measures LSP diagnostics alone, with a current Claude model, on large repositories.
- No published memory or start-up figures from Anthropic for language servers.
- I did not run any Claude Code session with a plugin, so plugin behaviour under luxebots' exact options (`tools`, `settingSources: []`, `canUseTool`) is untested.
- I did not measure `tsc --noEmit` or pyright time on luxebots or on any project.
- Whether diagnostics are reliably delivered in SDK runs: the reports of lateness come from the terminal client.
- Whether `tsc --lsp` gives all the operations the LSP tool uses. Wall confirmed hover, go to definition and diagnostics.
- TypeScript 7.1 with the Vue and Svelte servers: not checked.
- The LSP studies are small, and several 2026 ones are preprints. The field reports are single developers.
- The Cursor docs page I received mentions "Grok Build"; I could not tell why, so treat that row with care.
