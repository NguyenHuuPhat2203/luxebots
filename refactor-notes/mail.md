# Slice mail

## Done

- `src/mail/inbox.ts`: `Inbox` and `InboxDesk` only; config and listings split out; F11 (the cursor is saved after the history of new conversations; a conversation whose history fails keeps its new mail back and is retried, the others arrive), F18 (no shared mutable mailbox object), F39, F47 (MCP secrets parsed inside the `try`, checked), F48 (`ReasonSaidOnce`), F27/F28/F29/F30 through the store; the model's answer is read by a checking function.
- `src/mail/inbox_config.ts` (new): reading (with the one-mailbox shape) and writing `inbox.json`; F12 (`writeJson`, mode 0600), F17.
- `src/mail/mail_listing.ts` (new): the mail as the model and the human read it; F17, F39, F54.
- `src/mail/mail_store.ts`: rows mapped to camelCase with real booleans (F25), cached statements (F26), one transaction per batch of summaries (F27), one query for earlier mails (F28), count and sender queries (F29, F30), options object (F53), WAL with `synchronous = NORMAL` (F5).
- `src/mail/mailboxes.ts`: one table `MAILBOXES` for all three kinds (F19); `Mailboxes` owns a copy and gives `snapshot()` (F18); options object.
- `src/mail/source.ts`: `ApiMailSource` for the shared transport (F45), `encodeComponent`/`encodePath` (F44), Gmail reads four messages at a time in list order (F13, F52), sample mails as data, mock files checked.
- `src/mail/oauth.ts`: redirect outcome as a union (F41), `login` split (F42), one refresh at a time (F43), named limits (F40), token cache checked; exports `isRecord`.
- `src/mail/google.ts`, `microsoft_graph.ts`, `mime.ts`: names, types, scope constants.
- `tests/*` of the slice: names, types, no comment, the former inline blocks are named functions; new tests for F11, F13, F43, F47.

## For the architecture docs

- inbox: reads Outlook and Gmail read-only; a poll every `intervalS` and on `/inbox`; nothing changed means no download and no model call. A mailbox that fails is said once per reason and stops neither the other nor the digest. Mail is untrusted text: the summary model gets no tools, no session, no repo settings and a cost cap. The inbox agent has the same three read-only tools whatever is behind them; an MCP server's own tools never reach a model. A skipped sender is never stored nor shown to the model; a mail is forgotten `keepDays` after it was fetched.
- inbox files: `inbox.json` (mailboxes, on, intervalS, digestAt as local time, skip, keepDays, mcp), `inbox.db`, `inbox-mock/`; secrets `outlook.oauth`, `gmail.oauth`, `gmail.client_secret`, `inbox.slack_webhook`, `inbox.mcp_headers`, `inbox.mcp_env`. The old single-mailbox shape of `inbox.json` and `inbox.db` is still read.
- inbox: the fetch cursor is saved only after the history of the fetch's new conversations was read; only earlier mails are taken as history, so later ones still arrive as new. At most 20 conversations are looked up per fetch.
- inbox: `digest_day` is written before the Slack post, so a failed post never brings a twin. No digest while every mailbox fails. The note of the same fetch is not repeated in the digest.
- inbox: the schedule runs on the wall clock, so a backward jump delays the next round by the jump.
- inbox: with one mailbox its own calendar order is kept; two are merged on UTC start text. Only Outlook is read through the MCP server.
- mail_store: a mail neither pending nor summed up is only history.
- source: a first fetch goes back 3 days. Calendars read the first 50 events, no paging. Graph answers in UTC unless asked otherwise. A Gmail history Google no longer keeps (404) starts again as a first fetch; the profile is read before the list, so a mail arriving meanwhile is read again. One MCP connection per call and Work IQ's `fetch` tool only; aborting closes the connection and the server process. The mock is a folder of JSON files, one per mail, plus `calendar/day.json` (same meetings every day).
- oauth: authorization code with PKCE, a localhost listener on a free port, `state` checked; the cache is read at each use and written by each refresh; `retire()` stops a sign-in in flight from writing over a swapped mailbox. A token is refreshed 60 s before it expires.
- microsoft_graph: the calendar scope is asked only on /authorize, so declining it does not stop sign-in.
- google: `access_type=offline` gives a refresh token, `prompt=consent` gives one every time; without the Gmail permission the sign-in is refused.
- mime: each encoded word is decoded on its own, so a character split across two words (forbidden by RFC 2047 §5) comes out garbled.

## Proposed for shared names

| file | old | new | kind | why |
|---|---|---|---|---|
| src/mail/mailboxes.ts | KINDS | MAILBOX_ORDER | constant | collides with memory `KINDS` |
| src/mail/inbox.ts | NoMailbox | NoMailboxError | class | an error class ends in `Error` |
| src/mail/inbox.ts | Inbox.real | Inbox.realMailboxes | method | says what it lists |
| src/mail/inbox.ts | Inbox.keepDays | Inbox.setKeepDays | method | a command is a verb |
| src/mail/source.ts | MailSource.changes returning `[Mail[], string]` | `{ mails, cursor }` | signature | F24; `tests/support/helpers.ts` implements it |
| src/mail/source.ts | Mail.to | Mail.recipients | field | a two-letter name |
| src/mail/oauth.ts | OAuthOptions.http / open / now | fetchFn / openUrl / nowMs | field | says what they are |
| src/mail/oauth.ts | isRecord | (move to std/compat.ts) | function | a general guard, used across mail |

## Needed elsewhere

| file | what | why |
|---|---|---|
| tests/layers.test.ts | register the two new modules | see below |
| CLAUDE.md | map line of `mail/`: add `inbox_config.ts`, `mail_listing.ts` | new modules |
| docs/architecture/inbox.md | the sentences above; the cursor/history rule | behaviour of F11 |

## New modules

| path | layer | what it holds |
|---|---|---|
| src/mail/inbox_config.ts | 11 (after mail/mailboxes, before mail/inbox) | `InboxConfig`, reading and writing `inbox.json` |
| src/mail/mail_listing.ts | 11 | the text of one mail for the model, the conversation listing, the mail since the last digest |

## Not done

- F24: `changes()` keeps its tuple, `tests/support/helpers.ts` implements it (proposed above).
- F46 (move the mock and the MCP client out of `source.ts`): severity L, no defect or complexity removed beyond file size.
- F57: `lowerCase` stays a plain `toLowerCase`; importing the memory package's `casefold` would change which senders a skip matches.
- Tool arguments `n`, `days`, `needsReply` and the summary schema's `n` keep their names (a contract with the model).

## Checks

From the checkout root, `F` = the files of `slices/mail.txt` plus the two new modules:

- `npx tsc --noEmit -p .`: clean.
- `npx biome check --write $F`, `npx biome lint $F`: nothing.
- `node tests/support/standards.ts $F`: 0 comments, 0 short names.
- `node --test --test-timeout=120000 --import ./tests/support/setup.ts <file>` for gmail, google, graph, inbox, inbox_mailboxes, mail_source, mime: all pass.
- The same for inbox_lobby, commands, server_routes, status_command, lobby, telegram_chat, discord_chat, slack_chat, chat_bridge, ui/types: all pass.
- `tests/layers.test.ts`: fails only because the two new modules are not registered (expected).
