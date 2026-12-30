# Slice brains-claude

## Done

- `src/brains/claude.ts`: `Ledger` -> `CostLedger`, bounded to `MAX_LEDGER_SESSIONS` (B4, F21 size); run split into `RunReading` + `drain`; options split into repo/limit/permission/MCP parts (B20, B21); `MACHINE_TOOLS` built from the one writer list (B10).
- `src/brains/claude_sdk.ts`: split into `refusalOf`, `runWatched`, `callLentTool`; the Ajv validator is built only when a lent tool is called (B25, partly).
- `src/brains/claude_values.ts`: one home for the file a write call names (`writtenFileOf`, B9 inside the slice), the builtin writers, `Bash` and `StructuredOutput`; `truthy/usage/since/inputOf` -> `holdsAnything/usageOf/runCostSince/objectOf`.
- `src/brains/claude_hooks.ts`: `Fence` class; `Crew` hook registered only when the run needs its edits, with a matcher (B8); PreToolUse/PostToolUse matcher builders; `localHost` -> `localHostOf` with a range table.
- `src/brains/claude_prompt.ts`: named follow-up state; `nextSteer` split out.
- `src/brains/claude_trace.ts`: `RunTrace` class (B47), recognizer table for tool results (B48), `RunTotals` object (B11), diff text built only up to the clip limits (B13), result view read once per message (B22), inputs copied only where a string is cut (B23); a `tool_use_result` without string `filePath` and array `structuredPatch` is no longer cast blindly.
- `tests/claude.test.ts`, `tests/trace.test.ts`, `tests/trace_blocks.test.ts`: rules applied; sub-blocks are `scenario(label, steps)`; two new tests (ledger limit, crew matcher).

## For the architecture docs

brains/claude:
- Claude Code counts a resumed session's cost and `max_budget_usd` since the session began (measured on CLI 2.1.322), so the ledger keeps each session's total; a run's cost is the total minus it, and the budget passed is it plus the turn's. A copy of a session (fork) counts from nothing.
- The ledger keeps the 2000 sessions recorded most recently. A forgotten (or pre-ledger) session resumed later is charged its whole past once, and that past counts against its budget.
- Only an error of the SDK's stream becomes a `BrainError` (retryable). A failed trace sink or ledger write after a result passes through, or a paid run would be run again. The SDK's own abort error is turned into ours.
- The stream is drained to its end: returning mid-iteration leaves the SDK generator unclosed.
- Sandbox needs bubblewrap/seatbelt (off on native Windows); it never falls back to unsandboxed.
- `CLAUDECODE` is removed from the child environment so a run started inside Claude Code is not nested.
- Repo settings, CLAUDE.md and repo skills count only in a trusted repo; bundled skills stay hidden (some edit settings or schedule work). Auto memory is the owner's own turns only. The login's claude.ai connectors never reach an agent. Agents never commit: git instructions are off.
- MCP env and headers travel with `initialize`, never on the command line.
- WebFetch fetches from this machine (so it is a machine tool); WebSearch at the provider. Subagents never spawn their own (the CLI default nests 3 deep).
- Hard stop is 1.5x the call budget, plus 2 turns for a structured answer. Under `exec` edits are accepted, under `always-ask` they reach `canUseTool`.

brains/claude_hooks:
- The SDK lets a call go ahead when its hook throws or times out: guards deny on a throw, a hook that waits for a human has a day's limit and refuses by itself 60 s earlier. A `before_stop` check gets an hour (default 60 s).
- The fence runs before the undo hook, so a refused write is never kept. No file tool opens luxebots' state (except the run's notes); writes stay in the repo; with `readRoot` reads do too.
- Deny rules have no exception, so `sealedStateRules` is only for a run that keeps no notes.
- `localHostOf` judges by name and literal address only; a public name resolving to a private address passes (known ceiling; belongs in core.md "Security").
- The `.gitignore` written into a new `.venv/` is setup, not a change.
- A background shell command stays watched after its result; a failure or denial ends the watch.
- The budget hook sends one wrap-up notice after the main agent's soft limit of model calls (`agent_id` marks a subagent's call).

brains/claude_prompt:
- The instruction carries a uuid so Claude Code stamps replies with consumed uuids. Without the list, a follow-up counts as read at the first main-agent message after the one being written when it was sent.
- The API refuses an empty or whitespace-only text block. Claude Code drops a PDF the API refuses and tells the model why.

brains/claude_trace:
- `StructuredOutput` is the SDK's final-answer call; its result is not shown. A background Agent launch has no `totalDurationMs`, so the call's own time stays. Bash-like outputs keep their tail. A known CLI's view is read from the whole output.

brains/claude_sdk:
- `createSdkMcpServer` wants Zod, so the MCP server is built by hand; `readOnlyHint` lets calls overlap. A call that throws ran no command: its watch ends.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| src/brains/claude_sdk.ts | `sdkServer(functions, beforeWrite, watch, ask)` | `sdkServer(functions, { beforeWrite, watch, ask })` | signature | four positionals; used by editor_tools and shadow tests |
| src/brains/claude.ts | `QueryFn` | `QueryFunction` | type | abbreviation |
| src/core/domain.ts | `ShellWatch.after(id, over?)` | `after(id, { ended })` | signature | bare boolean (B17) |

## Needed elsewhere

| file | what | why |
|---|---|---|
| src/core/domain.ts, chat/developer.ts, orchestrator/runner.ts, src/brains/claude.ts | `BrainRequest.liveText` (default false), then `includePartialMessages: request.liveText` | B2: the router's token deltas are streamed and dropped |
| src/brains/claude_cli.ts, claude.ts | `problem()` returns the found path, `find()` cached; shared `hostEnv()` | B1, F14, B46 |
| src/core/domain.ts | export `BUILTIN_WRITERS` and one `writtenPaths(tool, input)`; use it in agents.ts and claude_values.ts | B9, B10 across slices |
| src/brains/brain.ts | `clipText` without splitting all lines; `toolResultInput` | B24, B29 |
| src/core/domain.ts | `BrainRequest.stateless`, so the ledger skips sessions never resumed | F21 |
| tests/support/helpers.ts | `scenario(label, steps)` | the same helper is in three test files of this slice |

## New modules

None.

## Not done

- B1, B2, B24, B29, B46: need files outside the slice (see above).
- B16: the rename was already done; the pin test belongs to the slice of lobby_agents.
- B17: the interface is in domain.
- B25: no module-wide validator: Ajv caches every compiled schema object, so a shared instance would keep per-turn schemas for good.
- F13 (shadow snapshots per shell call): outside the slice.

## Checks

From the checkout root, all clean or passing:
- `npx tsc --noEmit -p .`
- `npx biome lint` on the nine slice files
- `node tests/support/standards.ts` on the nine files: 0 comments, 0 short names
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts tests/<t>.test.ts` for claude, trace, trace_blocks, approvals, chat_ui, claude_cli, image_only, editor_tools, shadow, layers
