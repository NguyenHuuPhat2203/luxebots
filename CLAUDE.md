# luxebots

`luxebots` is a human-gated multi-agent software team harness: AI agents with roles (business analyst, tech lead, coders, QA, ...) run on a model provider, and a human approves each gate.
TypeScript on Node 24 (run directly, no build step for the server), source in `src/`, React web UI in `web/`, tests in `tests/`.

It is the TypeScript port of hrstcrew (`D:/Work/hrst-ai-multi-agent-coding`, Python, frozen: bug fixes only). The port is in progress: spec `docs/plans/2026-11-22-luxebots-port.md`, plan `docs/plans/2026-11-22-luxebots-port-plan.md`, porting rules `docs/plans/2026-11-22-luxebots-porting-rules.md` (read them before touching `src/`).

## Map

`src/` mirrors hrstcrew's modules one to one (`hrstcrew/x.py` → `src/x.ts`), plus:
- `aio.ts`: what asyncio gave Python: `Lock`, `Queue`, `Event`, `sleep`, `timeout`, cancellation with `AbortSignal` (`spawn`, `Handle`, `isAbort`).
- `compat.ts`: Python behaviours the port must keep (`isoSeconds`, `pyRound`, `which`, `ValueError`, `KeyError`).
- `toml.ts`: the TOML a repo's `.luxebots/checks.toml` uses (Node has no TOML parser).
- `importer.ts`: `luxebots import`, a copy of hrstcrew's home that leaves the source untouched.
- `personas/`: agent prompts as files (`<role>/SOUL.md` + `BEHAVIOR.md`, shared `COMMON.md`).

## Layers

`aio/compat/toml → repo/undo/slack/telegram → domain/home/settings/users/background/checks/auth → brain/sessions/browser/memory → codex → agents → roster/inbox → orchestrator → lobby/context/routines/steer/stats → ui/cli`.
An inner layer never imports an outer one. `tests/layers.test.ts` enforces it: a new module goes into its `LAYERS`.

## Checks

From the repo root:
- `npm run check` (`tsc --noEmit`, TypeScript 7)
- `npm run lint` (Biome)
- `npm test` (`node --test`, one file: `node --test --import ./tests/setup.ts tests/<file>.test.ts`)

Web UI, in `web/`:
- `node src/office/director.check.ts`
- `npm run build` (to `web/dist`, which the server serves)

## Run

- Personal install: `node src/cli.ts --port 8765` (`npm start`). A VS Code chat works in the workspace it has open; anything else works in `workspaces/` under the folder the server starts in (git-ignored).
- Company server: `node src/cli.ts serve`; add a user with `node src/cli.ts user add <name> [--admin]`.
- Data from hrstcrew: `node src/cli.ts import [<hrstcrew home>]` (copies, never modifies the source).

## Rules

- No third-party package beyond the approved list in the spec. Ask the human before installing anything; never `npm install -g`, `npm link` or `npx` an unknown package. A refused package freezes the part that needed it.
- Never restart a running luxebots or hrstcrew server without asking the human: it breaks their VS Code chats.
- Harness state lives in `.luxebots/` (git-ignored). Never delete `.luxebots/claude`, never run `/login` or `/logout`, never touch the host `~/.claude` or hrstcrew's `.hrstcrew/`.
- Agents never commit; the human does. Commit message: one line `type(scope): message`.
- Every file is LF (`.gitattributes`).
- Code, comments and docstrings in English; `docs/` in Vietnamese.
- Tests use `FakeBrain` and never the network.
- Product and feature names never contain "Claude".
- Web UI: no violet, one accent colour (gold, the human side); the gate slip is the only bold element.
- A behaviour change updates the matching file in `docs/architecture/`.

## Architecture docs

Start at `docs/architecture/core.md`. Topic files: `agents.md`, `harness-loop.md`, `lobby-and-gates.md`, `vscode.md`, `chat-apps.md`, `web-ui.md`, `office.md`, `auth-and-settings.md`, `company-server.md`, `inbox.md`, `orchestrator.md`. They still describe hrstcrew's Python files until the port's last task rewrites their paths.
