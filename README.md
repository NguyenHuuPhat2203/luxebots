# luxebots

A desktop app for Windows and macOS in which AI agents work in your repository with a human in the loop. One agent or a squad plans, writes, tests and reviews code, analyses data and does research, and nothing is kept until you approve it.

You work in the app's window. A terminal, VS Code, Telegram, Discord and Slack are chat channels into the same app and the same chats. The packages are on the [releases page](https://github.com/NguyenHuuPhat2203/luxebots/releases).

## What it does

- **Single or Squad.** A task goes to one agent picked from eight (four write, four read and advise) or to a Squad. By default a chat has one developer: you give it work, steer it while it runs, and keep or reject what it changed.
- **Data analysis.** Give the agent a question about your CSV files: it computes in Python and draws charts whose points you click to have them explained or a problem traced to the data, the calculation or the drawing. Tables, notebooks and reports open in the app.
- **Changes wait for you.** What a turn left in the repo is one change with its diff and the result of the repo's checks. Approve keeps it; Reject puts every file back as it was.
- **A Squad with gates.** A software request runs through spec (business analyst), plan (tech lead), code (engineers), QA and a security review. You sign at the gates: spec, plan, change, bugs, done. A repo can declare shorter flows of its own. A research squad walks Question, Plan, Experiments, Method review and Report the same way.
- **Challenge this.** Under an analyst's answer, a method reviewer attacks the result by running code of its own. You endorse how a metric is computed, and a number in an answer links to its source.
- **Checks the repo declares.** The harness runs your test, lint and build commands after an agent's work and sends a red result back to the agent before it reaches you.
- **QA in the running app.** The QA agent gets a browser on your app, started for the length of its run.
- **Tool approval.** Agents ask before they run commands by default; you choose how much they may do on their own.
- **Memory.** Agents recall and record facts about the project in a local graph; you can read, change and export it.
- **Inbox and routines.** Read-only summaries of Outlook and Gmail, and scheduled read-only runs of a project that can post to Slack.
- **A company server.** One server for several people, each with a personal key.

## Requirements

- Node.js 24 or later. The server runs the TypeScript sources directly; there is no build step for it.
- [Claude Code](https://code.claude.com/docs/en/setup) on the machine. luxebots uses the one you have, with a sign-in of its own, and never installs or updates it by itself.
- A Claude subscription or an Anthropic API key. You sign in from the app.
- Optional: the Codex CLI, as a second provider for the roles that only read.
- Optional: Microsoft Edge, Chrome or Chromium for QA's browser (`LUXEBOTS_BROWSER`, default `msedge`).

## Quick start

```sh
npm install
cd ui && npm install && npm run build && cd ..
cd desktop && npm install
npm start                 # the app's window, on this checkout
```

The page is built once into `ui/dist`, and again after each update of the code. `npm start` in the root folder (`npm start -- --port 8766` for another port) runs the server without a window, for VS Code and the terminal chat.

The server listens on `127.0.0.1` only and answers only those who send this computer's key. The app's window and the terminal chat have it by themselves; a browser that opens `http://127.0.0.1:8765` gets a short refusal instead of a page.

To make the packages yourself: `cd desktop && npm run build` makes the installer, `release/luxebots-<version>-setup.exe`, and the same app as one file to open without installing, `release/luxebots-<version>-portable.exe`. It keeps its data in `data\` of its own folder. The same command on a Mac with an Apple chip makes `release/luxebots-<version>-portable-mac-arm64.zip`. GitHub Actions builds all three at every change of `main`. A machine that runs a package needs Claude Code, but no Node.

In the app, go to Settings, Account, and sign in with a subscription or an API key (one at a time). With a subscription you sign in to Claude Code itself, in the window it opens. Keys and bot tokens are entered in the app only, and are kept encrypted.

A chat typed in the app works in `workspaces/` under the folder the server started in. To work in another repo, press + under the projects at the left (Add a project).

## Where you can chat

**Terminal.** The same chats and the same developer, in the folder you run it from:

```sh
node /path/to/luxebots/src/cli.ts chat                  # interactive
node /path/to/luxebots/src/cli.ts chat --continue       # reopen the last chat of this folder
node /path/to/luxebots/src/cli.ts chat -p "run the tests"  # one message, print, exit
```

It joins the app that already runs for this home, or builds a light one when none does.

**VS Code (Copilot Chat).** With the app running, copy the entry of `docs/vscode.chatLanguageModels.json` into your user `chatLanguageModels.json`, put this computer's key as its `apiKey` (Settings, Connections, Keys & tokens, Copy for VS Code) and pick the `luxebots` model. In Agent mode the developer edits files and runs commands through VS Code's own tools, in the workspace VS Code has open.

**Telegram, Discord, Slack.** Connect a bot in Settings, Connections. A direct message to the bot is a chat; slips arrive as buttons.

## Declaring your repo

Everything the harness reads about a repo is in `.luxebots/checks.toml`:

```toml
auto_approve_change = false   # true: a change whose checks all pass skips its gate

[checks.tests]
run = ["npm", "test"]         # run without a shell, from the repo root
timeout = 300                 # seconds

[change_gate]                 # what always waits for a human
paths = ["auth/", "migrations/**", ".env*"]
max_files = 10

[staging]                     # the app QA tests in a browser
run = "npm run dev"
url = "http://127.0.0.1:5173"

[flows.hotfix]
about = "small urgent fix"
steps = ["plan", "code", "qa"]     # of: spec, plan, code, qa, security
gates = ["plan", "done"]           # of: spec, plan, change, bugs, done
```

A change that edits a test, silences a check or touches a path of `[change_gate]` is always put to a human, whatever the checks say.

## The feature flow

Turn it on with `/settings flows on`, then:

```
/flow                      list the repo's flows
/flow <name> <request>     start a feature
/approve <feature>         answer the waiting gate
/reject <feature> <why>
```

Each gate is a slip in the chat that started the feature. Approving the done gate ends the feature; the deploy itself is yours.

## Commands

| Command | What it does |
| --- | --- |
| `/login`, `/logout`, `/status` | Sign in and out, see who is signed in and the quota left |
| `/update` | Update the Claude Code installed on the machine |
| `/settings` | Model and effort per role, prompt cache, feature flow, tool approval |
| `/agents` | Custom personas; copy a built-in one to edit |
| `/new`, `/clear`, `/compact` | Start over, or shorten, a chat's conversation |
| `/steer` | Tell the running turn something now |
| `/flow`, `/approve`, `/reject` | Start a feature on one of the repo's flows, answer its gates |
| `/retry`, `/fix`, `/cancel` | Start again what failed in a feature, fix its open pull request, or end it |
| `/delete` | Wipe a feature and restart it |
| `/memory`, `/search` | The project's memory; search every chat and feature of the project |
| `/learn` | Turn what a chat taught the developer into a repo skill |
| `/retro`, `/stats` | What keeps going wrong, and the scorecard |
| `/inbox`, `/routine` | Mail summaries and scheduled runs |

## Company server

```sh
npm run user -- add alice --admin   # prints a personal key once
npm run user -- add bob
npm run serve                       # refuses to start without a user
```

Each person signs in with their key in the web UI, or sets it as the `apiKey` of the `luxebots` model in VS Code. A company server has no chat apps, inbox, routines, repo checks or Codex, and runs nothing on the server's own disk.

## State

luxebots keeps its own state in `.luxebots/` under the install folder (override with `LUXEBOTS_HOME`): sign-in, sessions, event logs, memory, undo copies. It is git-ignored. One app runs per home; a second one refuses to start.

## Development

```sh
npm run check    # tsc --noEmit
npm run lint     # Biome
npm test         # node --test, no network
cd ui && npm run build
```

Sources are in `src/` (server, TypeScript on Node 24), `ui/` (React and Vite) and `tests/`. `CLAUDE.md` has the module map, the layer rule and the house rules.

## Documentation

- `docs/guide.html`: the user guide, one page.
- `docs/architecture/`: design documents, starting at `core.md`.
- `docs/diagrams/`: the architecture as diagrams, starting at `system-overview.html`.

## License

MIT. See `LICENSE`.
