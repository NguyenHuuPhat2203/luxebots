# Slice `outside`

## Fixed

| Finding | What the code does now | Test |
| --- | --- | --- |
| NET-2 | `htmlText` reads at most 200,000 characters with patterns that never rescan (an unclosed `head`, `style`, `script` or comment ends at the end); `addresses` cuts the header to 100,000 characters and splits it into words; a Gmail sender's address is cut at the first `>` without a pattern | `tests/mime.test.ts` `test_a_megabyte_of_hostile_html_or_addresses_is_read_in_under_a_second` (before: did not finish in 40 s) |
| NET-3 | The mention and `canWrite` come before any cleaning of a comment; `cleanText` reads at most 65,536 characters, in linear passes, at most 8 times (text that still changes then is dropped whole) | `tests/bot.test.ts` `test_a_megabyte_of_hostile_comment_is_cleaned_in_under_a_second` |
| NET-4, INFO-6 | A routine runs with `readRoot` set to its repo; git log and git status enter the instruction fenced; the routine persona says they are data; the Slack text goes through `redact` with the store's secrets | `tests/routines.test.ts` `test_a_routine_reads_only_its_repo_takes_commits_as_data_and_posts_no_secret` |
| NET-5, STORE-10 | `cleartextRefusal` (`core/mcp.ts`): `http:` only for `localhost`, `127.0.0.1`, `[::1]`; refused on add; a saved one is listed off with `(refused: …)` after its address and is in no run; the inbox's MCP transport throws | `tests/mcp.test.ts` `test_an_address_in_plain_http_is_taken_only_for_this_machine_and_a_saved_one_is_refused`, `tests/mail_source.test.ts` `test_the_inboxes_mcp_server_is_not_sent_its_headers_over_plain_http` |
| NET-6 | `cleanText` drops link reference definitions (to the next blank line), image alt text, link titles, and everything after an unclosed hidden element; the issue's body reaches the agents fenced (its title stays the one-line head of the request) | `tests/bot.test.ts` `test_what_the_issue_page_does_not_show_never_reaches_an_agent`, `test_the_issues_text_reaches_the_agents_fenced_as_a_strangers` |
| NET-7 | The redirect listener uses `URL.parse` and answers 404 | `tests/oauth.test.ts` `test_a_request_line_that_is_no_url_is_answered_404_while_a_sign_in_waits` |
| NET-9 | `OAuth.retire` posts the refresh token to Google's revoke address (best effort, through `fetchFn`); `/inbox remove outlook` says where to remove the app's access | `tests/oauth.test.ts` `test_a_removed_gmail_sign_in_is_revoked_at_google_and_the_token_is_dropped_even_offline`, `tests/inbox_mailboxes.test.ts` `test_removing_a_mailbox_empties_the_feeds_log_and_says_where_outlooks_access_is_removed` |
| NET-10 | A failed start posts a fixed sentence; the reason goes to stderr, the git host's `error` and the waiting features' notices | `tests/bot.test.ts` `test_a_failed_start_says_a_fixed_sentence_in_public_and_the_reason_to_the_owner` |
| NET-11 | A full waiting list refuses the newcomer (silently; asked again once a place is free) | `tests/chat_bridge.test.ts`, `tests/connections.test.ts` (assertions changed) |
| INFO-14 | Each mail (with its earlier block) is fenced in the summary call; the inbox persona says what is between the marks is data | `tests/inbox_mailboxes.test.ts` `test_each_mail_reaches_the_summary_call_fenced_so_one_cannot_pose_as_another` |
| INFO-13 (partly) | `/inbox remove` calls `forgetFeed`; **not wired until the line under "Needed elsewhere" is in** | the inbox_mailboxes removal test |

Assertions changed in existing tests: `tests/routines.test.ts` (fences in the git facts), `tests/inbox_mailboxes.test.ts` (Gmail removal answer), `tests/chat_bridge.test.ts` and `tests/connections.test.ts` (newest refused), `tests/orchestrator_git.test.ts` (fenced issue body).

## Not borne out

None.

## Left open

- INFO-13: only the log line part was in this slice; Claude's session files are not touched.
- A routine with `readRoot` also no longer gets the project's memory notes folder mounted (`claude.ts` mounts it only when `readRoot` is null). Taken as the safer option.

## Needed elsewhere

`src/server/project.ts`, in the commands list (import `INBOX_CHAT` from `../mail/inbox.ts` if it is not there):

```ts
inboxCommands(shared.inbox, apps, () => project.log.clear(INBOX_CHAT)),
```

The whole Inbox chat's log is cleared: its lines mix the mailboxes. Once wired, `forgetFeed` can be made a required parameter.

## Docs to change

- `docs/architecture/chat-apps.md` (Strangers become requests): at most 20; when the list is full a newcomer is refused and may ask again later.
- `docs/architecture/orchestrator.md` (the repo bot): the writer check comes before a comment is cleaned; link definitions, image alt text and link titles are dropped; the issue's body reaches the agents fenced; a failed start answers with a fixed sentence and only the owner sees the reason.
- `docs/architecture/inbox.md`: each mail is fenced in the summary call; removing Gmail asks Google to revoke the sign-in; removing Outlook names where to remove the access; removing a mailbox empties the Inbox chat's log; the MCP server must be `https:` unless it is on this machine.
- `docs/architecture/harness-loop.md` (routines): a routine reads only inside its repo, gets git facts fenced, and its Slack post is redacted.
- The MCP page of `docs/architecture/` and `docs/guide.html`: an MCP address is `https://`, or `http://` for localhost, 127.0.0.1 and [::1].
