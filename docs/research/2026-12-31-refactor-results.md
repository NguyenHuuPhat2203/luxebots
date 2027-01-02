# Refactor results: standards and speed

(2026-12-31, branch `refactor/standards-and-speed`, against `main` at `443068f`. The audit it answers is [`2026-12-30-codebase-audit.md`](2026-12-30-codebase-audit.md); what each area did, left and proposed is in [`2026-12-31-refactor-notes/`](2026-12-31-refactor-notes/).)

Everything below was counted by the repo's own tools or measured on the same Windows machine (16 cores, 16 GB). What was only read and not measured says so.

## 1. Standards

| What | Before | After | Counted by |
| --- | --- | --- | --- |
| Comments in `src`, `ui/src`, `tests`, `desktop` and the configs | 11,565 | 0 | `npm run standards` |
| Declared names of one or two letters (variables, parameters, functions, classes, members) | 5,160 | 0 | `npm run standards` |
| Short field names in our own types | not counted | 0, and 21 kept because they are already stored or sent, or belong to somebody else's payload | `npm run standards` (`KEPT_FIELD_NAMES`) |
| Errors of the strict lint rules (declared types, complexity 15, 50 lines a function, no nested conditional, no `any`, no non-null `!`, no shadowing, unused code) | 3,735 | 0 | `npx biome check .` (799 files) |
| Lint rules silenced by a comment at a line | 138 | 0 | `biome.json` holds the few per-file exceptions, each with its reason in `docs/standards.md` |
| Type errors (`tsc --noEmit`: root, `ui`, `desktop`) | 0 | 0 | |
| Tests | 722 (719 pass, 2 flaky, 1 skipped) | 772 (771 pass, 0 fail, 1 skipped) | `node --test`, the whole suite, about 250 s |
| Test files | 181 | 193 | |
| Lines in `src` / `ui/src` / `tests` | 52,508 / 32,084 / 60,847 | 58,060 / 43,031 / 67,467 | declared types and one-job functions add lines; about 10,400 lines of comments left |
| Layers in `tests/layers.test.ts` | 17 | 18 (`std` is one package) | |
| Whole change | | 1,077 files, +127,976 / -94,414 lines, 128 commits | `git diff --shortstat 443068f` |

Names changed: 106 files renamed or moved (`src/ui` is `src/server`), 106 own data fields to camelCase with a one-time conversion of older data, 378 exported declarations in the first round and 381 shared names in the second, 204 CSS classes, about 100 short fields of our own types (`at` to `sentAt`, `w` to `width`), and every local, parameter and private member inside each area.

The checks run on every pull request and every push to `main` (`.github/workflows/checks.yml`): types, lint, the standards check, the page build, the suite.

## 2. Speed

`tests/support/bench.ts`. "Before" is the first commit of the branch (the benchmark on top of `main`'s code). The first two columns were measured on a quiet machine, two runs each; the last two on a busier evening, the two trees one after the other, because one measure (`GET /api/log`) was too close to call the first time.

| Measure | Before, quiet | After, quiet | Before, busy | After, busy |
| --- | --- | --- | --- | --- |
| Load `src/cli.ts` in a new process | 1,482 ms | 1,150 to 1,250 ms | 1,599 to 1,788 ms | 1,408 to 1,492 ms |
| Build the app and answer the first request | 1,568 ms | 1,276 to 1,330 ms | 1,625 to 1,824 ms | 1,472 to 1,621 ms |
| Message received until the model is asked | 7.5 ms | 1.9 to 2.5 ms | 8.2 to 9.1 ms | 2.5 to 3.0 ms |
| Turn of 2,000 deltas, first | 303 to 315 ms | 37 to 39 ms | 334 to 360 ms | 40 to 50 ms |
| Turn of 2,000 deltas, after 11 turns | not measured | 14 to 15 ms | 311 to 336 ms | 17 to 22 ms |
| `GET /api/status` | 58.7 ms | 1.9 ms | 67 to 80 ms | 4.9 to 5.2 ms |
| `GET /api/chats` | 4.4 ms | 0.8 to 0.9 ms | 5.1 to 6.3 ms | 0.9 to 1.0 ms |
| `GET /api/log` (303 KB) | 6.7 ms | 6.8 to 7.1 ms | 9.2 to 11.7 ms | 8.8 to 9.2 ms |
| `GET /api/slips`, `/api/features`, `/api/jobs` | about 1 ms | 0.7 to 0.9 ms | 0.7 to 4.8 ms | 0.8 to 1.1 ms |
| Stream sent to one page | 4,777 KB | 4,776 KB | 4,777 KB | 4,776 KB |
| First JavaScript chunk of the page | 666 KB | 522 KB | | |
| Page style sheet | 110 KB | 113 KB (full-word class names) | | |

`GET /api/log` is the one measure that did not move: it parses every stored line and writes it out again, and that work is the same. After the quiet runs its statement was prepared once and the copy of each row dropped; the busy columns include that and show it no slower than before, not faster by more than the noise.

Changed on the path a human waits on, and not in the benchmark: no router model call when nothing it could say would change where a message goes (the audit estimated 2 to 6 s per message; not measured with a real model); the git fingerprint is not awaited before the model starts; an analysis does not wait for its data files to be copied; the router's text is no longer streamed and dropped; Claude Code is found once; the sign-in check answers from a cache and refreshes in the background; settings, sessions, users, the roster, the checks file and the undo manifest are read once and again only when the file changed; SQL statements are prepared once; the UI log uses write-ahead logging; the page loads the Settings window, the figure view, the PDF reader, the tables and the Git pane when first shown.

## 3. Defects found by the audit and fixed

- A write could reach another project: every request of the page now names its project (the `x-luxebots-repo` header, or `?repo=` where no header can be set), and a personal install refuses a write that names none. A read that names none still answers for the project shown last.
- `repo/repo.ts` ran git without the hardened flags (`core.fsmonitor`, hooks): it uses the same flags as every other git call.
- Request bodies had no size limit: a larger one is answered 413.
- The editor endpoint slept 10 ms per word: removed.
- The mail cursor was saved before the history was fetched: it is saved after.
- Eight state files were written in place (`links.json`, the repo bot's state, a chat bot's file, `routines.json`, `inbox.json`, the approvals' list, `queue.json`, the undo manifest): each is written to a temporary file and renamed.
- Slack could connect twice: one connection per bot.
- About 30 refused slash commands answered `ok: true`: a refusal answers `ok: false`.
- "Start again" emptied the crash log: it keeps it.
- A start while an older luxebots still runs on the home converted its files under it: refused with a message, nothing converted.
- A pre-Gmail `inbox.json` lost its client and tenant ids in the conversion: the reader accepts both spellings.

## 4. Tried by hand

- **The page on a sample project**, beside the same sample on the old code: the same screens; no error in the console on a message and its answer, the Files pane, a Markdown file, a CSV with its column summary, a source file in the editor, the Git pane and its history, the Canvas pane, the Settings window, the command palette, the file picker.
- **The packaged portable app (0.7.0, built on this machine) placed beside a copy of the owner's 0.6.0 portable folder and opened**: it upgraded the folder in place and started in 18 s; the conversion ran once (`data-format` is 2, the old `events.db` is in `pre-field-names/<time>/`) and not again at the second start; the window came back with the old layout, tabs and name from the old `localStorage`; the 0.6.0 analysis chat showed its thoughts, tool blocks, tables, costs, its open change and its figure with two versions and a mark.
- **Real turns with Claude Code in that packaged app** (Sonnet medium, about 0.18 USD in all, in a throwaway repo): a task in its own copy read a file and answered (0.08 USD, 3.3 s); a thought showed its words; `py -3.12 -m venv .venv` and `.venv/Scripts/python -c …` each waited on an "Allow this step?" slip; Approve, Deny with a reason, and typing a message instead each did what they say, and the model read the reason. `git status --short --branch` and `node --version` ran without a slip.
- **A web page tab in the desktop app** opened and refused the app's own address, as it should.
- **The desktop app from the checkout** with a home of its own: window, model list, Settings, Connections; quit cleanly.

## 5. Known and left

- **Commands that only read run without asking, in the default "ask before commands" mode.** `git status` and `node --version` did. The slip is asked through Claude Code's permission callback, and Claude Code does not call it for commands on its own read-only list. Not compared with 0.6.0 in a real run; the wiring is unchanged.
- **One slip was approved that nothing in the trial approved.** The first `py -3.12 -m venv .venv` of the trial shows "approved Bash" about 16 s after it was asked, and the script that drove the page sent no key and no click in that time. Three later slips were watched for 40 s to several minutes and stayed waiting; a fourth and fifth were answered through the page and each answer was seen as one request from the page. In the code only an answer sent to the server approves a slip (`Approvals.answer`, reached from the slip routes, `/approve`, a chat app's button, the editor and the terminal chat); nothing approves by itself. The app's window was visible on the desktop and it listened on the usual port 8765, so a click by a person, or an answer from another window that knows that port, is possible; neither was proven. Treat as open.
- **A virtual environment made inside a task's own copy becomes part of its change**: 861 files in the slip, a notice that lists every one of them, and review hints read from pip's sources. The repo of the trial did not ignore `.venv`, and the agent wrote `.venv/.gitignore` only after the command that made the files. Not compared with 0.6.0.
- At the width the owner keeps the tools pane (278 px), the Git pane's "Branches" tab runs under the graph button and "Write a report" in the Canvas pane wraps to three lines. The style rules are the same as in 0.6.0.
- The browser console shows `ResizeObserver loop completed with undelivered notifications` once or twice in a session. Not compared with 0.6.0.
- A plan gate that waits across the upgrade shows `dependsOn:` where its chat-app button was made from `depends_on:`: that one old button no longer answers; the gate itself still does, in the app.
- Going back to 0.6.0 after the conversion needs the backup folder `<home>/pre-field-names/<time>/` put back and the file `<home>/data-format` deleted.
- 21 short field names stay because they are on disk, in `localStorage`, in a request an older page sends, or in somebody else's payload (`at`, `by`, `on`, `to`, `pr`, `of`, `n`, a figure mark's `c`, `k`, `p`, `t`, Discord's `s`, `d`, `op`, Slack's `ts`, Plotly's `w`, `h`, `l`, …). Renaming the stored ones needs a second conversion of old data.
- Not seen in a browser: the PDF reader, the notebook view, pane drag and drop, a real page in the web page tab, a team run with real models. No test renders a component.
- The installer (`setup.exe`) was built and not run: it changes the machine.
- macOS: neither the suite nor the app was run there after the refactor.
- Suspected defects that the audit marked and nobody fixed: `formatDuration(NaN)`, `clock(NaN)`, `sentLines(…, 0)`, `shipsThrough`, a trailing `\r` in `about()`, an empty chat-app notice, `/telegram TOKEN x`, `readMetric` accepting `1e999`.
