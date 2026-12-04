# What is left after the naming and logic cleanup (groups A–D)

Date: 2026-11-24. Branch `main`, not committed. After the cleanup: `npm run check` and `npm run lint` are clean, `npm test` gives 1328 passed / 0 failed / 1 skipped, and `web` builds.
The cleanup's rename table is in the `docs/architecture/` files. This file lists only what is **not done**, or what only got a new name and doc while the logic stayed as it was.

## 1. Only renamed or re-documented, logic unchanged

| Item | Where | Done | Left |
|---|---|---|---|
| Approval for the editor's tools | `src/brains/claude.ts` (`lentWriters`, `permit`), `needsApproval` in `src/core/domain.ts` | Closed: at `always-ask`, a lent tool that writes files (`HarnessTool.writes`) becomes a `tool` slip before it writes. Tested at the level of `ClaudeBrain.options` and `Approvals` | Not run in a real VS Code yet: try one file edit at `always-ask` (the slip shows in the picker, and on Approve the file is written). The editor's terminal is still left to VS Code to ask |
| One `events.db` file for three stores | `src/ui/project.ts` (`STATE_DB`): `UiLog`, `EventStore`, `Changes` | Added the constant and a comment | Splitting the file needs a migration; old installs and `Projects.current` read this file |
| The company server's memory sits outside the user folder | header of `src/core/home.ts` | Wrote the layout down | Folder not moved yet |
| The staging and deploy steps do nothing | `BringUpStaging`, `Deploy` in `src/orchestrator/` | Fixed the wording (no more "deployed to prod"), marked them as placeholders | The state and the action stay so that old event logs can replay |
| The `devops-engineer` role is really a security reviewer | `src/core/domain.ts` (`Role`) | Fixed the doc | The role name stays (it is in `settings.json`, the persona, the event log) |
| The chat's developer runs under `Role.SOFTWARE_ENGINEER` | `src/agents/agents.ts` (`DeveloperAgent`) | Marked as deliberate | The trace label, `/settings` and the session are still shared with the flow's coder |
| `classify`: the doc and the direction of the flag do not match | `src/chat/lobby.ts:115` | Renamed the parameter to `remote` | The doc has not been checked against the logic again |

## 2. Not touched yet

**Server**
- Provider choice is spread over three places: `PREFIX` and `isCodex` in `src/brains/codex.ts`, `ALIASES` in `src/core/domain.ts`.
- The word "sandbox" has several meanings (`src/agents/agents.ts`, `src/brains/claude.ts`, `src/brains/codex.ts`, `src/core/domain.ts`).
- A steer carried into the next turn and a follow-up card in the queue run with different `kit`s.
- `src/core/domain.ts` still holds `planFromDict`, `describe`, `Toolkit` (not pure domain data).
- Memory still prints the word "waiting …" for a fact that waits for a gate.

**Mail**
- The `seen` column of the `mail` table (`src/mail/inbox.ts`): the name does not say it is the "time of sync".
- How `sync()` and `tick()` count, and the error handling in `Desk`.

**Chat apps and editor**
- The Reject lifecycle differs per app; the names `live`/`draft`.
- The gateway code duplicated between Discord and Slack.
- `src/ui/editor/chat.ts:304` calls `lobby.tell` directly, not through `steer()`, because its flow is different.

**Web**
- The discriminator of `Run`; the names `feed`/`useFeed`; the pane verbs.
- `Queue.follow` in `web/src/dock.ts` and `Queue.tsx`; the CSS classes `.ask-*`.

## 3. Names kept on purpose

- The wire string `type: "ask"`: only the type, the route and the file names became "slip".
- The `/delete` command and the TOML table `[change_gate]`: users are used to them.
- The "Needs you" group in the chat list and in the bell (the Work pane was changed to "Waiting for you").
- The SQLite column `feature_id` of the UI log: it reads out as `channel`.

## 4. Docs not verified

- `agents.md`: the sentence "Stop from VS Code, Telegram, Discord, Slack calls `Lobby.stop` without `unread`" has not been checked against the code.
- `core.md`, `agents.md`: the "40 turns" limit of `DepartmentAgent` has not been checked against `max_calls`.
- `web-ui.md` (lines 139, 202): mentions `Lobby.tell`, not checked.
- `orchestrator.md`: the sketch of the Slack adapter `{feature_id}|{gate}|{task_id}` stays as it is (there `feature_id` really is a feature).
- The docs edited by sub-agents have not been re-read line by line.

## 5. Not tried

- Real `.luxebots/` data: each old shape (UI log, `sessions.json`, `settings.json`, `routines.json`) has a read test, but none was run on real data.
- The other direction: an old build of the code cannot read a file written by the new build.
