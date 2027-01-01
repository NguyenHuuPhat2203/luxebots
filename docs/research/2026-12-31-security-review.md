# Security review (2026-12-31)

## Method

Six read-only reviewers each took one layer (the HTTP edge; the agents' fence, git and the repo; what is kept on disk; outside connections; the page and the desktop app; information that leaves). The findings come from reading the code. The fixes followed, with tests written beside them (the desktop app has none that runs).

Tried for real: the `Grep` and `Glob` behaviour behind BOX-1 (Claude Code 2.1.358, `claude mcp serve`, no model), DPAPI on Windows, and the tests of the `info` slice against the old sources, where they failed. Read only, or not tried: everything that needs a model turn (the changed `Grep` input, the `ask` of an approval hook, the credential scrub of subprocesses), the page's content policy in a browser, VS Code's question field, the macOS and Linux key file on those systems, and the packaged desktop app.

States: **fixed** (with the test that pins it), **partly** (the rest is in `NOTES.md`), **open** (in `NOTES.md`), **accepted**. No finding was found not to hold; of BOX-1, one variant (`**/secrets.json` with git and an ignored home) did not.

## The HTTP edge

| Id | Severity | Finding | State |
| --- | --- | --- | --- |
| EDGE-1 | high | Another site could open folders as projects with a GET | fixed: `test_a_request_another_site_caused_reaches_no_api_route_by_any_method` |
| EDGE-2 | high | The Git pane could run programs a repo's config names | fixed: `test_a_repo_whose_own_config_names_a_filter_has_no_git_read_run_in_it` |
| EDGE-3 | high | The page could be framed | fixed: `test_an_answer_may_not_be_framed_kept_or_sniffed` |
| EDGE-4 | medium | A personal install is open to the machine's other accounts, its state included | fixed: the home is no project (`test_the_home_is_no_project_and_a_project_around_it_does_not_show_it`), and in 0.10.0 every route asks this computer's key (`test_a_personal_install_answers_only_hello_to_a_caller_without_this_computers_key`); a program of the same account can open the store, open |
| EDGE-5 | medium | The terminal chat trusts whatever answers; `/export` overwrote files | fixed: no overwrite (`test_a_paste_a_history_tab_completion_the_keys_and_model_commands_and_export_work_as_the_composer_says`), and since 0.10.0 the key is sent only to an app that proves at `/api/hello` that it holds it (`test_a_chat_sends_its_key_to_no_port_that_does_not_prove_it_holds_it`, `test_hello_proves_the_key_for_the_port_it_listens_on_so_a_relay_on_another_port_proves_nothing`) |
| EDGE-6 | medium | Two users' editor chats could share tools | fixed: `test_two_users_whose_chats_have_the_same_id_keep_their_own_editor_tools` |
| EDGE-7 | medium | One editor request could freeze the server | fixed: `test_a_megabyte_of_unclosed_tags_is_read_in_one_pass`; body limit open |
| EDGE-8 | medium | Asset requests could fill memory | fixed: `test_an_asset_is_served_only_under_the_exact_name_it_is_listed_by_and_the_page_has_a_policy` |
| EDGE-9 | low | A removed user kept the live stream | fixed for streams: `test_an_open_stream_ends_when_its_users_key_stops_being_valid`; non-streamed reply open |
| EDGE-10 | low | A stalled stream queued without limit | fixed: `test_a_stream_nobody_reads_is_cut_off_before_its_messages_pile_up`; no cap per user |
| EDGE-11 | low | Private answers could be cached or sniffed | fixed: `test_an_answer_may_not_be_framed_kept_or_sniffed` |
| EDGE-12 | low | Names that share a folder on Windows | fixed: `test_a_name_that_would_open_another_folder_is_refused` |

## The agents' fence, git and the repo

| Id | Severity | Finding | State |
| --- | --- | --- | --- |
| BOX-1 | high | A search could read luxebots' state | fixed: `test_a_search_of_a_folder_holding_luxebots_state_is_narrowed_past_it` |
| BOX-2 | high | A subagent ran commands with no slip | fixed: `test_a_subagents_command_waits_for_the_human_as_the_main_agents_does`, `test_a_run_with_a_shell_spawns_only_its_own_subagents` |
| BOX-3 | high | A file write could plant a program git or Claude Code runs | fixed: `test_no_file_tool_writes_into_the_repos_git_folder`, `test_a_write_of_the_repos_claude_settings_waits_for_the_human_as_a_command_does`; a nested `.git` and shell writes open |
| BOX-4 | high | A repo's settings could switch the slip off | fixed: `test_in_the_asking_modes_a_call_that_executes_reaches_the_gate_whatever_claude_allows` |
| BOX-5 | high | `/trust` did not show settings that run programs | fixed: `test_trust_lists_the_settings_whole_and_says_which_skills_and_agents_carry_hooks` |
| BOX-6 | high | A Git read could run a repo's filter | fixed: `test_a_repo_whose_own_config_names_a_filter_has_no_git_read_run_in_it`; the shadow snapshot of nested repos open |
| BOX-7 | medium | Windows programs started by bare name | fixed: `test_no_program_of_the_folder_luxebots_starts_in_stands_in_for_one_of_windows` |
| BOX-8 | medium | Commands inherited the API key and environment | partly: `test_commands_an_agent_runs_are_not_handed_luxebots_credentials`; checks and metrics open |
| BOX-9 | medium | A dangling link led a write outside the repo | fixed: `test_a_link_to_what_does_not_exist_resolves_to_where_it_points` |
| BOX-10 | medium | A chat grant covered other members | fixed: `test_a_grant_for_the_chat_is_neither_offered_to_nor_used_for_a_held_seat` |
| BOX-11 | medium | A tiny workbook could freeze the app | fixed: `test_a_small_workbook_that_claims_a_huge_sheet_is_refused_at_once` |
| BOX-12 | low | Forms the git guard missed | fixed: `test_the_guard_refuses_every_form_of_a_git_command_that_changes_history_or_escapes` |
| BOX-13 | low | `/trust on` granted what was not shown | fixed: `test_a_grant_is_refused_when_what_it_would_grant_is_not_what_was_listed` |

## What is kept on disk

| Id | Severity | Finding | State |
| --- | --- | --- | --- |
| STORE-1 | high | A repo's own `icacls.exe` could run at start | fixed: `test_no_program_of_the_folder_luxebots_starts_in_stands_in_for_one_of_windows` |
| STORE-2 | medium | Any account on the machine can use a personal install | fixed in 0.10.0: every request needs this computer's key (as EDGE-4) |
| STORE-3 | medium | The desktop app sealed only part of its data | partly: the data folder is sealed (no test); the agents' fence covers the home only |
| STORE-4 | medium | Web tab cookies are stored unencrypted | open |
| STORE-5 | medium | Migration backups kept live keys | fixed by taking the kept values out of the copies: `test_the_kept_keys_are_taken_out_of_the_copies_older_starts_left_and_everything_else_stays`; values the store does not hold stay |
| STORE-6 | medium | Two users could share a notes folder | fixed: `test_company_users_whose_names_differ_only_in_punctuation_get_their_own_notes` |
| STORE-7 | low | A removed user's stream kept running | fixed: `test_an_open_stream_ends_when_its_users_key_stops_being_valid` |
| STORE-8 | low | A name could lead to an old folder | fixed: `test_a_name_that_would_open_another_folder_is_refused` |
| STORE-9 | low | The seal was weaker than described | partly: `test_every_command_seals_the_home_the_one_that_adds_users_too`; explicit rights and the hidden warning open |
| STORE-10 | low | MCP headers over plain http | fixed: `test_an_address_in_plain_http_is_taken_only_for_this_machine_and_a_saved_one_is_refused` |
| STORE-11 | low | A broken store quoted a key | fixed: `test_a_broken_store_is_refused_without_quoting_what_is_in_it`; the OAuth cache message open |
| STORE-12 | low | A failed write left a copy of the secrets | fixed: `test_a_write_whose_rename_fails_leaves_no_temporary_file` |
| STORE-13 | low | Deleted chats and mail stayed on disk | partly: `test_the_words_of_a_cleared_chat_are_no_longer_in_the_database_files`; mail store and transcripts open |
| STORE-14 | low | The Anthropic key in the agent's environment | fixed: `test_commands_an_agent_runs_are_not_handed_luxebots_credentials` |
| (no id) | | Encryption at rest | done: `test_a_value_kept_with_a_key_is_not_on_disk_in_the_clear_and_is_read_back_by_the_same_key` |

## Outside connections

| Id | Severity | Finding | State |
| --- | --- | --- | --- |
| NET-1 | high | A repo's config could make git run a program | fixed: `test_a_config_that_names_a_signing_program_a_gc_hook_or_a_redirect_stops_the_writes` |
| NET-2 | medium | One HTML mail could freeze the app | fixed: `test_a_megabyte_of_hostile_html_or_addresses_is_read_in_under_a_second` |
| NET-3 | medium | A stranger's comment could freeze the app | fixed: `test_a_megabyte_of_hostile_comment_is_cleaned_in_under_a_second` |
| NET-4 | medium | A routine could read any file and post it | fixed: `test_a_routine_reads_only_its_repo_takes_commits_as_data_and_posts_no_secret` |
| NET-5 | medium | MCP credentials over plain http | fixed: `test_an_address_in_plain_http_is_taken_only_for_this_machine_and_a_saved_one_is_refused`, `test_the_inboxes_mcp_server_is_not_sent_its_headers_over_plain_http` |
| NET-6 | low | Invisible issue text reached agents | fixed: `test_what_the_issue_page_does_not_show_never_reaches_an_agent`, `test_the_issues_text_reaches_the_agents_fenced_as_a_strangers` |
| NET-7 | low | A request during sign-in stopped the app | fixed: `test_a_request_line_that_is_no_url_is_answered_404_while_a_sign_in_waits` |
| NET-8 | low | Git could follow a redirect with the token | open: the setting that stopped it broke ordinary remotes and was taken out |
| NET-9 | low | Removing a mailbox revoked nothing | fixed: `test_a_removed_gmail_sign_in_is_revoked_at_google_and_the_token_is_dropped_even_offline` (Outlook: the owner is told where) |
| NET-10 | low | A raw error on a public issue | fixed: `test_a_failed_start_says_a_fixed_sentence_in_public_and_the_reason_to_the_owner` |
| NET-11 | low | Strangers could push a request off the list | fixed: the access-request tests of `tests/chat_bridge.test.ts` and `tests/connections.test.ts` |

## The page and the desktop app

| Id | Severity | Finding | State |
| --- | --- | --- | --- |
| PAGE-1 | high | The page could be framed | fixed: `test_an_answer_may_not_be_framed_kept_or_sniffed` |
| PAGE-2 | medium | A chart or diagram could send data out when drawn | fixed: `test_a_chart_fetches_no_picture_shape_file_or_map_style_that_it_names`, `test_a_diagram_that_would_load_something_from_elsewhere_is_refused_by_the_server_and_the_page` |
| PAGE-3 | medium | No content security policy | fixed: `test_an_asset_is_served_only_under_the_exact_name_it_is_listed_by_and_the_page_has_a_policy` |
| PAGE-4 | medium | A page's or document's text sent as the owner's words | partly: `test_what_a_page_answers_for_a_part_is_strings_cut_to_length_and_never_names_its_own_address`; the rest open |
| PAGE-5 | medium | The installed app on a second drive is writable by others | partly: the data folder is sealed (no test); the program folder open |
| PAGE-6 | low | The portable unpacker trusts what is beside it | open |
| PAGE-7 | low | Debugging switches stay on | open |

## Information that leaves

| Id | Severity | Finding | State |
| --- | --- | --- | --- |
| INFO-1 | high | A member's message ran with the owner's rights | fixed: `test_a_members_message_never_reaches_the_owners_running_turn`, `test_a_change_a_member_asked_for_is_redone_as_the_member_after_a_reject` |
| INFO-2 | high | The first `WebFetch` asked nothing | fixed: `test_a_chats_first_web_fetch_of_an_address_nobody_gave_asks` |
| INFO-3 | high | A fork dropped the web mark | fixed: `test_a_fork_of_a_chat_that_read_the_web_counts_as_having_read_it` |
| INFO-4 | medium | An untrusted repo could write the memory | fixed: `test_an_untrusted_repo_keeps_nothing_without_the_owner`; shell writes open |
| INFO-5 | medium | A slip hid part of the call | fixed: `test_a_slip_shows_every_field_the_whole_command_and_hidden_characters`, `test_a_long_call_is_shown_whole_below_a_question_that_says_how_much_it_hides` |
| INFO-6 | medium | A commit message could steer a routine | fixed: `test_a_routine_reads_only_its_repo_takes_commits_as_data_and_posts_no_secret` |
| INFO-7 | medium | Requests and commits published known secrets | fixed: `test_text_that_is_published_loses_every_credential_and_stored_value_the_export_finds` |
| INFO-8 | medium | An issue title could get a gate approved | fixed: `test_the_router_passes_a_gate_only_on_the_owners_own_word_and_reads_no_issue_title`; English words only |
| INFO-9 | medium | One quoted word made a fact "said" | fixed: `test_a_said_fact_needs_several_quoted_words_and_an_order_in_it_must_be_quoted_too` |
| INFO-10 | medium | `search_chats` carried web and mail text | fixed: `test_search_chats_returns_nothing_from_chats_that_hold_web_or_mail_text`; desk answers in ordinary chats open |
| INFO-11 | low | Values inside JSON secrets not redacted | fixed: `test_the_strings_inside_a_stored_json_secret_are_redacted_one_by_one`; dotted unquoted values open |
| INFO-12 | low | Stopped runs missing from the budget | partly: `test_what_a_stopped_run_had_reported_as_spent_is_added_to_the_day` |
| INFO-13 | low | Deleted mail stayed in transcripts and logs | partly: `test_a_stateless_request_keeps_no_session_on_disk`, `test_inbox_remove_in_the_app_empties_the_inbox_feed` |
| INFO-14 | low | One mail could forge another's summary | fixed: `test_each_mail_reaches_the_summary_call_fenced_so_one_cannot_pose_as_another` |
| INFO-15 | low | The memory filter missed characters and writers | fixed: `test_every_format_character_and_variation_selector_is_refused`, `test_a_secret_written_by_the_harness_never_lands_in_the_memory` |

## Review of the fixes

Two reviewers then read the whole diff of the fixes. What they found, by kind:

- a key that was set aside and replaced on any read of it that failed, which lost every kept value;
- a start stopped by one listed project on a share that was gone;
- regular expressions that hostile text made slow (redaction, the diagram check);
- guards that refused ordinary use (git reads of ordinary repo configs, commands that mention `git`, fetch from a GitLab remote, diagram labels, geographic charts, `/mcp add` arguments, published prose);
- holes left in the fixes (a submodule hidden by `core.worktree`, `env` with a later `-S`, hooks in skill, agent and command files, a quote without words).

They were fixed in the same change, except what `NOTES.md` says is open.

## Known and accepted

- A company server has no cost quota or cap on turns, listens on `127.0.0.1` over plain HTTP behind a proxy, does not limit wrong keys, and keeps the key itself in an HttpOnly cookie for 30 days.
- `WebFetch` judges a name and a literal address, with no DNS lookup. After a web read, an address a page returned opens without a slip.
- `CLAUDE.md` and `.claude/` are not pinned after trust. Scripts and `node -e` pass the git guard, which prevents accidents and is no boundary.
- A research squad's commands never ask, and shell writes of reviewers and advisers are not fenced (`NOTES.md`). The reviewers would not accept this for repos with outside contributors.
- Codex reads the whole machine, so it is refused for untrusted repos and confined chats. VS Code asks about its own terminal.
- Everyone in a Discord server or Slack channel with the bot may ask read-only questions; slips and a member's output are visible to everyone in a work channel; a mail digest may go to a Slack webhook.
- The installers are unsigned. An agent's HTML figure may load `https:` scripts and pictures. Redaction is no guarantee.
- Two processes writing `secrets.json` at the same instant lose one change. A key typed into VS Code may already have left the machine.

## Checked and found sound

- **Edge:** cross-origin writes and reads of answers, the `Host` check, key lookup, one user naming another's data, admin routes, path handling of repo files and assets, sandboxed agent-made pages, export, body limits.
- **Fence and git:** the hooks deny when they throw, path resolution, the lent tools, the trust record, git writes with a token, the shadow snapshots, no `shell: true`, SQLite and PDF read in processes of their own.
- **Disk:** how atomic writes create files, the typed-key commands are not logged, no status answer returns a secret, no secret on a command line, company keys, OAuth state and PKCE, SQL values bound.
- **Outside:** TLS verification, fixed service hosts, API redirects, the git token never in a URL or argument, outbound-only chat events, who may press a slip button, guest limits, the repo bot's permission check.
- **Page:** no HTML sinks with agent text, link and picture handling, Mermaid `strict`, SVG and HTML figures isolated, pdf.js and Monaco, Electron's window, web tabs and navigation, the CI workflows.
- **Information:** a company user reaches only their own project, owner-only feeds, regexes of redaction, fencing of untrusted text, the terminal strips control characters, chat apps do not ping or hide links.
