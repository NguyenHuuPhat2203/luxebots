# Notes

What is left for later, and why. A note goes when its work is done.

## Routers, and back to Auto

Since 0.6.0 a message with no pick runs on the newest **Sonnet at medium effort** (`DEFAULT_MODEL`, `DEFAULT_EFFORT` in `src/core/domain.ts`; `DEFAULTS` in `ui/src/model_pick.ts`). **Auto** can still be picked: the router then chooses the model and the effort for each message. The goal is a set of routers good enough to make Auto, for both, the default again.

What there is now:

- One router (`RouterAgent` in `src/agents/lobby_agents.ts`, persona `src/agents/personas/router/`), one call of Haiku at low effort for every message. It chooses the department, the model, the effort, and whether a feature starts or a gate is answered.
- It picks from `sonnet`, `opus` and `haiku`, and from `low`, `medium` and `high`. Fable, `xhigh` and `max` are a human's pick: Fable costs twice what Opus does.
- It sees the message alone: not what the chat was about, how large the files are, or whether the last answer was sent back.

What to do:

1. **Split the decisions.** Where a message goes (department, feature, gate) is one question, what it runs on is another. With a model picked, one department, no mailbox and the feature flow off, the first has one answer: skip the call then, which saves its time and cost on every message.
2. **A router for the model and effort** that knows the kind of task (code, analysis, a question about a PDF), the turns before it and the efforts the model takes (`ModelChoice.efforts`). An analysis needs rules of its own.
3. **Measure it.** Keep what each message was given and how it ended (accepted, sent back, corrected by the self-check, its cost and time), and compare Auto with Sonnet at medium on the same tasks.
4. **Turn it on.** When Auto is no worse and costs less, make `AUTO` the default in both places above, and the tests that name the default say so.

## Small defects the tests pin

The tests assert today's answer; change both together.

- `formatDuration(NaN)` reads `NaNmNaNs` and `minutesSeconds(NaN)` reads `NaN:NaN`.
- A chat app's notice with no text is sent as an empty italic pair.
- A memory note saved with CRLF keeps the `\r` on its first line.
- `sentLines(messages, chat, 0)` returns every line (`slice(-0)`).

## Single and Squad, the research squad, Challenge this, endorsed metrics (2026-12-31)

- A chat's agent is named in the transcript by the page (`developer` of `Transcript.tsx`): the trace lines themselves, and so the terminal chat and the chat apps, still carry the role `software-engineer`.
- An adviser has no writing tool, but a shell command can still write: the shell watch puts it to the human after the fact.
- An adviser gets the developer's MCP servers: they are handed out by the run's role, which stays `software-engineer`.
- `/btw` uses the software engineer's model setting in every chat.
- A shell write of the research reviewer or of a coder is not fenced: only `Edit` and `Write` are.
- A research feature's commands are never put to a human, whatever `/settings approval` says; the owner's call whether research should ask.
- What a research script writes ships with the branch, but the change slip lists only `Edit`/`Write` and a Reject puts back only those.
- A run silent for 20 minutes is stopped, which a long experiment in one command could hit.
- `/feature` in the terminal and the repo bot always start a software feature.
- Team views name the research reviewer "QA": the role is unchanged.
- A research objection of priority 0 or 1 reads "Blocks the claim." even when its confidence is too low to block, so the done gate's notes can list one.
- "Explain" from the sketch is not under an answer: no button was there before, only Challenge this was added.
- Only `Write` and `Edit` are fenced to `review/` in a challenge: what a shell command changes lands in the chat's change.
- What the method reviewer writes joins the chat's change, so a waiting change slip is put again with it.
- A report version counts as challenged when its run starts: a failed or stopped run is not repeated on its own.
- Two chats in one folder: a report one writes during the other's turn is challenged in the other.
- The harness does not check that the analyst ran a metric's script in this turn; it trusts the passed line.
- A metric lapses by the bytes of its script only, not of what it imports; a line-ending change counts.
- The Metrics card is read again at a slip's answer and a turn's end, not while a script is edited mid-turn.
- Not seen in a browser: Single and Squad's new pictures, the challenge card, the Metrics card and the number's popover; the 400px at which the Git tabs drop their words is computed, not measured.

## Security review (2026-12-31): left open

The results, finding by finding, are in `docs/research/2026-12-31-security-review.md`.

### The server, the desktop app, the disk

- **STORE-5.** The older plain copies keep what is not a value the store holds now (an older or losing value of a key, one shorter than 4 characters, other secrets in an `.env`), and databases and files over 4 MB are not read. Only the kept values can be told apart from a user's own lines.
- **PAGE-3.** A geographic chart makes the page fetch country outlines from `https://cdn.plot.ly`. Serving Plotly's outline files from the app was not done; it would mean shipping them.
- **EDGE-4, STORE-2.** Fixed in 0.10.0: a personal install asks this computer's key of every caller. What stays open: a program that runs as the same account can open the credential store and take the key.
- **EDGE-5.** Fixed in 0.10.0: the terminal chat sends the key only to an app that proves at `GET /api/hello` that it holds it.
- **EDGE-7.** The 256 MiB body limit of `/v1/chat/completions` is unchanged. The quadratic reading is gone; the limit itself was not revisited.
- **EDGE-9.** A non-streamed editor reply runs to its end after the user's key stops being valid. It has no ping to check the key on.
- **EDGE-10.** The number of streams per user is not capped. Only the messages waiting on each one are.
- **PAGE-3.** A web page on `[::1]` is not shown in the browser's preview. A content security policy has no spelling for an IPv6 host.
- **EDGE-4.** The Git pane of a project that holds the home shows whatever git does not ignore there. The checkout ignores `.luxebots/`; other places were not handled.
- **STORE-3.** The agents' file tools are fenced from the home, not from the desktop app's `data/window/` and log beside it. The fence knows only the home.
- **STORE-4.** Cookies of sites opened in the desktop web tab are stored without Electron's cookie-encryption fuse. It needs a packaged build to try, with the keychain prompt of an unsigned macOS app.
- **PAGE-5.** Accounts that may write to the folder the app is installed or unpacked in can replace the program. The installer was not changed, since it cannot be run where the fixes were made.
- **PAGE-6.** The portable unpacker starts a `luxebots.exe` already beside it. Same reason as PAGE-5.
- **PAGE-7.** Electron's debugging switches stay on in a packaged app. Same reason as PAGE-5.
- **STORE-9.** Rights other accounts were already granted by name on the home are not reset, and a seal that fails is said only on stderr (the desktop app's log). No safe way to reset them was tried.
- **STORE-11.** An OAuth token cache that is not JSON is still reported with the parser's own message (`OAuth.readCache`). Only `secrets.json` was changed.
- **STORE-13.** `inbox.db` does not overwrite deleted rows, and clearing a chat does not delete its Claude Code transcript. Neither was part of the fixes made.
- **Encryption at rest.** macOS Keychain and Linux `secret-tool` are not used as keepers, so the key file under `~/.config/luxebots/keys/` is copied with a copy of the whole user profile. Neither could be tried.
- **Encryption at rest.** `inbox.db`, `events.db`, `memory.db` and Claude Code's files in `<home>/claude/` are not encrypted. Search needs the text, and `claude/` is not luxebots'; disk encryption covers them.

### Agents, approvals, information

- **NET-8.** Git follows a redirect on its first request while it carries the host's token. Switching redirects off broke fetch and push for GitLab remotes without `.git` and for renamed repos, so it was taken out again.
- A commit, fetch or push in a repo with `include.path`, `extensions.worktreeConfig` (sparse checkout) or `git lfs install --local` is refused, and the refusal's advice to move the key to the global config does not fit `extensions.worktreeConfig`. Writes keep the whole list of keys on purpose.
- A partial clone with its own `core.sshCommand` or `credential.helper` has its reads refused. A read there can fetch, and git before 2.45 cannot be told not to.
- A repo's own `.claude/agents` are not spawned in a run with a shell. Which of them have no shell is not read; `/trust` says so.
- A password of letters only (`password=correcthorse`) stays in published text, while a word with a digit after a secret-named key (`auth: OAuth2`) is removed; a letters-only string inside a JSON secret under an unnamed key is found only as part of the whole value. Telling such words from secrets was not solved.
- A `said` fact cannot quote two words of a language written without spaces. Words are counted by the gaps between them.
- **BOX-1, BOX-4, BOX-8.** Not run with a model: that Claude Code applies a hook's changed `Grep` input and `Glob` result, that a hook's `ask` reaches `canUseTool`, and what `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` does to a `yolo` run (its help says it forces permission mode `default`, so a call not allowed ahead of time may be refused) or needs on Linux. Try a real run before release.
- **BOX-3.** Only the repo's first path segment `.git` is closed to file tools (a nested repo's is not), and a shell command may still write `.git/` and `.claude/settings.json` or read the home where it runs unasked. The fence covers file tools only.
- **BOX-6, EDGE-2.** The shadow snapshot of `repo/shadow.ts` can still run a filter of a nested repo or submodule. It runs only around a shell command that was already allowed.
- **BOX-8, STORE-14.** Checks and metric commands get the whole environment. Only Claude Code's own subprocesses were changed.
- **PAGE-4.** A note on a pointed page part or a number's source is still sent as the owner's typed words and does not mark the chat as having read the web. Only the length and type of what a page answers were fixed.
- **INFO-4.** A shell command that writes into the memory folder is not covered by the note refusal. In an untrusted repo every command already waits.
- **INFO-8.** The words that approve a gate through the router are English only. `/approve <id>` always works.
- **INFO-10.** An inbox desk answer given inside an ordinary chat is still searchable, and `search_chats` sifts only the newest 500 matches. The desk's answers are not marked as mail text.
- **INFO-11.** An unquoted dotted value after a secret's name is read as code and not redacted. Telling the two apart was not solved.
- **INFO-12.** A Claude run stopped in the middle of a turn reports no cost, and Codex always reports 0. Closing it needs an estimate from token use and prices.
- **INFO-13.** Session files Claude Code already keeps, and those of chats that are not stateless, still hold removed or expired mail. luxebots deletes none of them.
- **INFO-5.** VS Code's `message` field, which holds a long call whole, is read from VS Code's source and not tried. No VS Code was on the machine; an older one still says the rest is hidden.
- A member's `/stop` or `/start` while a Reject waits for its reason drops that Reject. It was seen while the reason was fixed and is not a finding of the review.
- A routine no longer gets the project's memory notes folder mounted, since it reads only its repo. Taken as the safer choice.

### Dependencies

- `npm audit` (2027-01-01) still names `tar`, `minimatch` and `semver` through `electron-builder` in `desktop/` (build time only): the fix npm offers is an older `electron-builder` or a `tar` of the next major, neither taken. The root and `ui/` report nothing since `vite`, `cross-spawn` and `hono` were upgraded and `ui/package.json` overrides `dompurify` to 3.5, which is the copy `mermaid` draws with. `monaco-editor` 0.58.0 does not use that package: it carries its own copy of `dompurify` 3.4.17 in its source (`esm/vs/base/browser/dompurify/`), which no override reaches and `npm audit` no longer shows; it never turns on `SAFE_FOR_TEMPLATES`, the option the advisory is about. Drop the override once `monaco-editor` asks for 3.5 or later.

## Plan graph (2027-01-02): left open

- A box of the graph has no Stop: Stop stays on the agent's row.
- A drag does not scroll the graph at its edge.
- The link handle is not in the tab order; the Runs after checkboxes are the keyboard way.
- A task can go only to the three coder roles. Custom agents and read-only roles as task owners are agreed and come next.
- A human cannot add or change a task after the plan is approved, and one failed task still halts the feature. Both are agreed, for later.
- A Single's helpers (`CREW`: review, test) cannot be chosen or added yet. Agreed, for later.
- The drag, the arrow's Remove and the narrow layout were tried in Chromium only, by hand, with a scripted model.

## Three verdicts and only-new checks (2027-01-02): left open

What `docs/research/2027-01-02-verification.md` proposed is built only in its first steps (R1 and the checker of idea 10).

- **A research squad's three ways to end a hypothesis are instructions to the agents.** Nothing in the harness checks that a report keeps to them. The claim contract signed at the Plan gate, the run ledger and the computed verdict (step R2), the probes and the positive control (R3) and the proposal of a larger run (R4) are not built.
- **`/autoresearch` measures each try once.** The baseline's spread stands for the noise of every later measurement; a try is not measured again, so a real gain smaller than the spread stays "not decided". Nobody has measured whether the three verdicts lower the rate of wrong negatives: the research note says how to.
- **A `new_only` check has no run before the change.** It compares with the last run on the same files, kept in memory: the first run in a folder, the first after a restart and the first after files changed outside a run list everything once. A run before the first edit would need the write hook to wait for a command and for an approval, and a hook has a time limit.
- **The baseline of a feature coder's task** is taken in `AgentRunner` and no test drives that path; the chat's path is tested.
- **Findings are lines that name a place.** A checker that prints its findings over several lines with a code frame (Biome's default, ESLint with some formatters) is compared line by line, and a frame that shows line numbers makes an old finding look new. Only tsc, pyright, mypy and ruff are proposed; ESLint and Biome would need their JSON output read.
- **The proposal looks only at the folder's top**: `tsconfig.json` without `references`, `.venv` or `venv`. A monorepo, project references, Go and Rust are not proposed. The path it writes (`.venv/Scripts/...` on Windows) is this machine's.
- **A line that silences a finding** holds the change for a human, but is not counted against the check: "no new findings" can be reached with `@ts-ignore`.
- Rules made from a correction (idea 3: path and command rules, then ast-grep) and the packages they need are not started.
