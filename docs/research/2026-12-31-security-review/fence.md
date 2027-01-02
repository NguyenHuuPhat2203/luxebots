# Slice `fence`

Tests are in `tests/fence.test.ts`. Code: `src/brains/claude_hooks.ts`, `src/brains/claude.ts`, `src/core/domain.ts`.

## Fixed

- **BOX-1**: a `Grep` from a folder that contains the home gets `!**/<home's folder name>/**` appended to its `glob` (hook `updatedInput`, `permissionDecision: "allow"`), and a `Glob` from such a folder has the home's files taken out of its result (`PostToolUse` `updatedToolOutput`). The owner's own turns get deny rules for the home too, entry by entry around the notes folder, so the notes stay readable. Test `test_a_search_of_a_folder_holding_luxebots_state_is_narrowed_past_it`, `test_the_owners_turn_is_denied_the_reads_of_luxebots_state_but_not_of_its_notes`.
  - Narrowing was chosen over refusing: a refusal would block every search from the root of the luxebots checkout.
  - Tried on the installed Claude Code 2.1.358, no model (`claude mcp serve` and its embedded ripgrep 14.1.1, scratch folder, own `CLAUDE_CONFIG_DIR`): `Grep` with `glob: "**"` or `"*"` reads a gitignored `.luxebots/secrets.json` (without git, `**/secrets.json` does too); the appended negation keeps it out in every case; `Glob` lists the file's name; a `Read` deny rule in settings files changed neither tool's result there, so the deny rules are not what protects.
  - `[INFERENCE]`: that a real run applies a hook's `updatedInput` to `Grep` and `updatedToolOutput` to `Glob` (the SDK's types say so; no turn was run).
  - A search that contains the home also leaves out other folders of the same name (e.g. another project's `.luxebots/` under a shared parent).
- **BOX-2** (parts 1, 2): a subagent's `Bash`, `PowerShell`, `Monitor` or owner-MCP call reaches the gate (`yolo` hook and permission handler; `agent_id` and `agentID` are in the SDK's types). In a run with a shell, `Agent`/`Task` with a `subagent_type` not among the run's subagents (or none) is refused. Tests `test_a_subagents_command_waits_for_the_human_as_the_main_agents_does`, `test_a_run_with_a_shell_spawns_only_its_own_subagents`. `tests/claude.test.ts` pinned the old pass of a subagent's command and was updated.
- **BOX-3**: a file tool cannot write where the first segment under the repo is `.git` (any case, trailing dots or spaces, a stream suffix), by the path as named or as resolved. A write of `.claude/settings.json` or `settings.local.json` asks `canUseTool` with tier `exec` in every mode. Tests `test_no_file_tool_writes_into_the_repos_git_folder`, `test_a_write_of_the_repos_claude_settings_waits_for_the_human_as_a_command_does`. `always-ask` also sends every other built-in write to the gate (`ask`), so an allow rule of the repo does not skip it.
- **BOX-4**: in `exec` and `always-ask` a `PreToolUse` hook answers `ask` for the exec-tier tools and the owner's MCP tools. `Monitor` is now exec tier (it ran commands with no slip in any mode). Test `test_in_the_asking_modes_a_call_that_executes_reaches_the_gate_whatever_claude_allows`.
  - That `ask` reaches `canUseTool` rests on strings of the installed `claude.exe` (the permission request carries "a PreToolUse hook asked about this call") and the SDK's types; not run with a model.
- **BOX-8 / STORE-14**: `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` is set for every Claude Code process. The variable exists in 2.1.358; its own help text: it "strips Anthropic and cloud provider credentials from subprocess environments and forces permission mode to `default`. It does not scrub arbitrary secrets such as `GITHUB_TOKEN` or `NPM_TOKEN`." Test `test_commands_an_agent_runs_are_not_handed_luxebots_credentials`.
  - **Check on a real run before release**: with the forced `default` mode, a `yolo` run has no `canUseTool`, so anything not in `allowedTools` that Claude Code would ask about is refused. The binary also mentions a subprocess sandbox with this variable on Linux; whether it needs bubblewrap there was not checked.
- **INFO-13** (`persistSession`): a stateless request passes `persistSession: false`. Test `test_a_stateless_request_keeps_no_session_on_disk`. This covers every stateless agent (router, aside, routines, retro), not only the inbox.

## Not borne out

- BOX-1, in part: with git and a `.gitignore` entry for the home, `glob: "**/secrets.json"` finds nothing (the ignored folder is not entered). `glob: "**"` does read it, so the hole is real.

## Left open

- BOX-3: only the first segment is refused, as assigned; a nested repo's `sub/.git/` is still writable.
- A shell command can still write `.git/` and `.claude/settings.json`, and read the home, in `yolo` before a web read.
- BOX-8: checks and metric commands still get the whole environment (`repo/checks.ts`).

## Needed elsewhere

- `src/chat/approvals.ts` (done by its owner, per message): a tier `exec` call of a write tool neither uses nor gives a chat grant. BOX-2 part 3 (`detailOf` shows the subagent's type and prompt) is that file's.
- `src/repo/files.ts`: has its own `/^\.git(\/|$)/i`. It is in the same layer as `core/domain.ts`, so it cannot import `GIT_OWN_PATH`; to share it the pattern has to move to `std/` (or `files.ts` to a later layer).

## Docs to change

- `docs/architecture/agents.md`, "Approval": in `yolo`, a subagent's call passes only when the tool cannot run a program. In `exec` and `always-ask`, a `PreToolUse` hook answers `ask` for every `exec`-tier call, so the repo's allow rules do not skip the slip. A subagent's `Bash`, `PowerShell`, `Monitor` or owner-MCP call waits like the developer's own.
- `docs/architecture/agents.md`, tiers: `Monitor` is `exec`.
- `docs/architecture/agents.md`, crew: a run with a shell spawns only its own listed subagents.
- `docs/architecture/agents.md`, "No file tool opens luxebots' state": `Grep` and `Glob` over a folder that holds the home are narrowed past it; the owner's turns have deny rules for the home except the notes.
- `docs/architecture/orchestrator.md` (line 192 area) / `harness-loop.md`: file tools refuse the repo's `.git`; a write of `.claude/settings(.local).json` waits for a human as a command does.
- `docs/architecture/auth-and-settings.md`: commands an agent runs do not get the Anthropic and cloud credentials.
- `docs/architecture/inbox.md`: a stateless run keeps no Claude Code session on disk.
- `docs/guide.html`, approval: editing the repo's `.claude/settings.json` asks in every mode that asks about commands.
