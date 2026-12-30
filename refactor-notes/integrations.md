# Slice integrations

## Done

- `src/integrations/git_host.ts`: now only `parseRemote`, `PROVIDERS`, `realHosts`; re-exports the names other slices import from it. Split into the modules under "New modules" (R55).
- `git_host` split: a `HostApi` class for both hosts' requests and CI logs; a type per owner payload with a reading function (`gitlabMergeRequestOf`, `githubPullOf`, ...); `GitHost` = `MergeRequests` + `ProjectConversation` (R19); `GitHubHost`/`GitLabHost` take one settings object. R8 (a request just read by `getPR` is used by the next `health`, once, with a new test), R31 (logs fetched together), R32 (chunks trimmed by byte count, concatenated once), R38, R39, R40; speed: all three rows of `hot-paths` for this file except the `Range` header.
- `src/integrations/discord.ts`: `OPCODE` and `CLOSE` tables (R21), `Heartbeat` class, frames and payloads read through checking functions, `GatewayOptions` object (R54), `onError` for a failing handler, logged by default (R22).
- `src/integrations/slack_bot.ts`: `SlackAnswer`/`SlackFrame` readers, `SocketOptions` object (R54), `onError` (R22), `run` split.
- `src/integrations/slack.ts`: `CALL_TIMEOUT_MS` in place of its own 20 s (R56, the wait is now 30 s), shared `escapeHtmlText` (R42).
- `src/integrations/telegram.ts`: answers read through checking functions, shared `escapeHtmlText`.
- `chat_transport.ts`: one `WebSocketLike` (R43), close codes, HTML escape, handler-failure report.
- Tests: names, types, no comment; assertions added for the reported handler failures and for the single fetch per poll.

## For the architecture docs

- `git_api.ts`: a request with the token never follows a redirect (the token header would go wherever the host sent it). A job's log may live at a signed address elsewhere: the redirect is followed by hand, over https only, without the token. An unreadable log never fails the report. In a CI log, what follows GitHub's last `##[error]` line is its own cleanup and is dropped. Only 3 failed jobs are told with their logs: the rest seldom say more.
- `git_api.ts` `JustReadRequests`: the merge poll calls `getPR` then `health` on the same host object; the payload is handed over once, so a later `health` reads anew.
- `git_contract.ts`: a `GitHost` is made per operation. `comments` reads one page of 100 of each kind, which a poll interval never fills; the bot moves `since` on, so a busy project is read over several polls.
- `github_host.ts`: CI is GitHub Actions only; another CI reports check runs, which a fine-grained token cannot read (read `/commits/<sha>/check-runs` too once GitHub grants that). A token that may not read Actions is not an error. A workflow that runs for the push and for the pull request fails twice: only its newest run (listed first) is told. All runs skipped or cancelled says nothing. `author_association` is only a cheap first look; the permission decides who may write. A label the token may not set does not fail the shipping. A pull request's conversation is its issue's. Line comments of a review that asks for changes are told inside that review.
- `gitlab_host.ts`: just after a push `head_pipeline` is still the previous commit's; a merged-result pipeline has a commit of its own and is recognised by its `/merge` ref. The events API's `after` is a day, exclusive, so the day before is asked for and the exact time filtered here.
- `git_host.ts`: configured addresses are tried first, so a self-hosted host whose name says nothing still matches; an HTTP remote must match the port too, so a token never crosses origins; a self-hosted GitLab nobody connected is known by its name alone.
- `discord.ts`: the token stays out of every error. `MESSAGE_CONTENT` is privileged: a server's messages carry their words only when the owner turned it on. Fatal close codes mean the token or request is wrong. A missing heartbeat ACK means a dead link: close 4000 and resume. Events reach the handler one at a time, in order, and a failing handler does not drop the connection. After an invalid session Discord asks for 1 to 5 s before identifying again.
- `slack_bot.ts`: neither token is ever in an error; the bot token is sent only to `files.slack.com`; a `response_url` carries its own authority. Read methods take form fields only. A wrong token or missing scope gets a sign-in page, not an error code. Slack rotates connections (`warning`, `refresh_requested`); `link_disabled` ends the socket. A handler answers at once (Slack waits 3 s) and still gets its ack when it throws.
- `slack.ts`: the webhook URL is the secret and is never echoed; `& < >` are escaped so a mail cannot mention a channel or disguise a link.
- `telegram.ts`: 3500 characters leaves room under Telegram's 4096 after entity parsing; only a pair that opens and closes becomes a tag, so a draft cut mid-way still parses.

## Proposed for shared names

| file | old | new | kind | why |
| --- | --- | --- | --- | --- |
| git_contract.ts | `Hosts` | `ConnectedHosts` | type | audit |
| git_contract.ts | `CreatePRInput` | `NewMergeRequest` | type | abbreviation |
| git_contract.ts | `getPR`, `createPR`, `findOpenPR`, `PRHealth` | `mergeRequest`, `openMergeRequest`, `findOpenMergeRequest`, `MergeRequestHealth` | member, type | abbreviation |
| git_contract.ts | `HostComment.on`, `Reply.on` (fake) | `target` | field | V42 |
| git_contract.ts | `HostDownError.name = "HostDown"` | `"HostDownError"` | value | V51 |
| fake_git_host.ts | `lastPrs` | `lastRequestNumbers` | field | abbreviation |
| fake_git_host.ts | `markMerged(number, mergedBy, mergeCommit, mergedAt)` | `markMerged(number, { ... })` | signature | positionals |
| discord.ts, telegram.ts | `LIMIT` | `MESSAGE_CHARS` | const | says nothing |
| slack.ts | `check`, `post`, `deliver(send, url, text, failed)` | `checkedWebhook`, `postNote`, options object | function | names, 4 positionals |
| telegram.ts | `call(method, waitSeconds, params)` | `call(method, params, { timeoutS })` | signature | R27 |
| discord.ts, slack_bot.ts | `download(url, signal, limit)` | `download(url, { signal, limit })` | signature | positionals |

## Needed elsewhere

| file | what | why |
| --- | --- | --- |
| `tests/layers.test.ts`, `CLAUDE.md`, `docs/architecture/core.md` | register the new modules | layers |
| importers of `git_host.ts` | optionally import from `git_contract.ts` / `fake_git_host.ts`, then drop the re-exports | one home per name |
| `server/chat_apps/discord_chat.ts`, `slack_chat.ts` | pass `onError` to `Gateway`/`Socket` to log through the bridge | today the default writes to `console.error` |

## New modules

| path | layer | what it holds |
| --- | --- | --- |
| `src/integrations/chat_transport.ts` | 3, before or with no dependency on the others (imports `std/compat` only; `slack`, `telegram`, `discord`, `slack_bot` import it, so it must be an inner layer of theirs) | `WebSocketLike`, close codes, HTML escape, handler-failure report |
| `src/integrations/git_contract.ts` | new, inner to `git_api` | host types, errors, provider facts, `prRef`, `scrubToken` |
| `src/integrations/git_api.ts` | new, inner to the adapters | `HostApi`, payload field readers, CI log tail |
| `src/integrations/github_host.ts`, `gitlab_host.ts`, `fake_git_host.ts` | new, one layer, inner to `git_host` | the adapters and the fake |

Order: `core/wire`, `std/compat` < `chat_transport`, `git_contract` < `git_api` < `github_host`, `gitlab_host`, `fake_git_host` < `git_host` < `core/git_config`, `repo/worktree`. `chat_transport` and `git_contract` can join layer 2; `git_api` and the adapters need layers of their own between 2 and 3.

## Not done

- `Range` header for log tails (R32, second half): the fallback differs by storage (Azure ignores a suffix range), and the gain is bandwidth only.
- R27 and the shared renames above: callers are in other slices.
- `tests/support/slack_kit.ts`, `discord_kit.ts`: another slice's, not touched.
- R22, socket `error` listeners: they stay a named no-op, since a close event always follows and drives the reconnect.

## Checks

- `npx tsc --noEmit -p .`: clean.
- `npx biome lint <slice files and new modules>`: 16 files, nothing reported.
- `node tests/support/standards.ts <same>`: 0 comments, 0 short names.
- `node --test --test-timeout=... --import ./tests/support/setup.ts tests/<file>.test.ts`: discord 6/0, git_host 12/0, slack 2/0, slack_bot 6/0, telegram 2/0, git_config 6/0, git_commands 4/0, copies 5/0 (needs more than the 120 s per test on a loaded machine), connections 4/0, connections_api 6/0, discord_chat 14/0, slack_chat 19/0, telegram_chat 5/0, inbox 7/0, inbox_lobby 1/0, inbox_mailboxes 6/0, routines 5/0.
- `tests/orchestrator_git.test.ts`: 13 pass, 0 fail, run alone (an earlier run on an overloaded machine had 4 failures that do not reproduce).
- `tests/layers.test.ts` fails until the new modules are registered (expected).
