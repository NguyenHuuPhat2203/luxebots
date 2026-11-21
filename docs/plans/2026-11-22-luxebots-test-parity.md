# Đối chiếu test: hrstcrew (Python) và luxebots

188 hàm test của hrstcrew (không tính `test_workspace_count.py`, không thuộc hrstcrew). Task sở hữu một test là task muộn nhất trong số các module test đó dùng: test được chuyển ở task đó, cùng tên (quy ước R19). Kết quả 2026-11-22: cả 188 tên đều có trong `tests/*.test.ts` (đếm bằng tên test), không bỏ test nào; luxebots có thêm các test riêng (aio, compat, toml, difflib, importer, cli…).

| Task | Tests |
| --- | --- |
| T1 | 1 |
| T2 | 4 |
| T3 | 2 |
| T4 | 1 |
| T5 | 4 |
| T6 | 10 |
| T7 | 11 |
| T8 | 52 |
| T9 | 1 |
| T10 | 6 |
| T11 | 1 |
| T12 | 9 |
| T13 | 16 |
| T14 | 15 |
| T15 | 3 |
| T16 | 10 |
| T17 | 5 |
| T18 | 12 |
| T19 | 21 |
| T20 | 4 |

| Python file | Test | Owner | Modules | luxebots test file |
| --- | --- | --- | --- | --- |
| test_auth.py | `test_api_key_replaces_the_subscription_and_masks_host_credentials` | T4 | auth | |
| test_auth.py | `test_login_command_takes_the_method_and_never_echoes_the_key` | T18 | ui.commands | |
| test_browser_qa.py | `test_a_write_from_another_sites_page_is_refused` | T19 | ui.server | |
| test_browser_qa.py | `test_the_repos_app_runs_for_as_long_as_the_block_and_no_longer` | T5 | checks | |
| test_browser_qa.py | `test_the_browser_acts_by_ref_says_what_changed_and_stays_on_the_app` | T9 | browser | |
| test_browser_qa.py | `test_the_done_gate_shows_what_qa_saw_in_the_app_and_stops_asking_the_human_for_it` | T13 | domain, orchestrator.record, orchestrator.state | |
| test_browser_qa.py | `test_qa_is_believed_only_for_screenshots_the_harness_saw_it_take` | T14 | brain, checks, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_checks.py | `test_failed_checks_go_back_to_the_coder_before_a_human_is_asked` | T13 | domain, orchestrator.state | |
| test_checks.py | `test_a_change_gate_passes_on_its_own_only_with_green_checks_and_the_repos_opt_in` | T13 | domain, orchestrator.state | |
| test_checks.py | `test_what_a_change_touches_keeps_its_gate_for_a_human` | T13 | checks, domain, orchestrator.state | |
| test_checks.py | `test_declared_checks_run_from_the_repo_and_report_how_they_ended` | T5 | checks | |
| test_checks.py | `test_a_feature_runs_the_repos_checks_and_leaves_its_record_in_the_repo` | T14 | brain, checks, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_checks.py | `test_a_flow_picks_the_steps_a_feature_runs_and_the_gates_a_human_signs` | T13 | domain, orchestrator.state | |
| test_checks.py | `test_flows_are_read_from_the_repos_file_and_must_keep_the_done_gate` | T5 | checks | |
| test_checks.py | `test_the_flow_command_starts_a_feature_on_a_declared_flow` | T18 | brain, checks, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions, ui.commands | |
| test_checks.py | `test_a_check_that_passed_is_not_run_again_on_the_same_files` | T5 | checks | |
| test_checks.py | `test_the_repo_map_shows_as_many_levels_as_fit` | T2 | repo | |
| test_codex.py | `test_is_codex` | T7 | codex | |
| test_codex.py | `test_events_become_trace_and_usage` | T7 | codex, domain | |
| test_codex.py | `test_new_run_argv_and_prompt` | T7 | codex, domain | |
| test_codex.py | `test_resume_argv` | T7 | codex, domain | |
| test_codex.py | `test_structured_output` | T7 | codex, domain | |
| test_codex.py | `test_failed_turn_is_an_error_result` | T7 | codex, domain | |
| test_codex.py | `test_nothing_started_raises` | T7 | brain, codex, domain | |
| test_codex.py | `test_refuses_writer_tools` | T7 | brain, codex, domain | |
| test_codex.py | `test_missing_binary` | T7 | brain, codex, domain | |
| test_codex.py | `test_with_codex_routes_and_keeps_sessions_apart` | T7 | brain, codex, domain | |
| test_core.py | `test_qa_agent_parses_and_resumes_its_own_session` | T10 | agents, brain, domain, sessions | |
| test_core.py | `test_a_change_lists_the_files_its_coder_was_seen_writing` | T10 | agents, brain, domain, sessions | |
| test_core.py | `test_brain_error_becomes_agent_error_but_session_is_kept` | T10 | agents, brain, domain, sessions | |
| test_core.py | `test_json_session_store_roundtrip` | T7 | domain, sessions | |
| test_core.py | `test_plan_rejects_invalid_graphs` | T3 | domain | |
| test_core.py | `test_plan_agent_turns_invalid_plan_into_agent_error` | T10 | agents, brain, domain, sessions | |
| test_describe.py | `test_describe_renders_nested_output_as_plain_text` | T3 | domain | |
| test_inbox.py | `test_a_fetch_sums_up_new_mail_and_links_a_reply_to_its_conversation` | T12 | brain, domain, inbox | |
| test_inbox.py | `test_a_failed_summary_is_retried_and_the_digest_comes_once_a_day` | T12 | brain, domain, inbox | |
| test_inbox.py | `test_the_digest_goes_to_slack_too_once_and_a_post_that_fails_is_a_note` | T12 | brain, domain, inbox, slack | |
| test_inbox.py | `test_the_mock_mailbox_stands_in_until_outlook_is_connected` | T12 | brain, domain, inbox | |
| test_inbox.py | `test_graph_source_pages_through_the_delta_and_keeps_its_cursor` | T12 | inbox | |
| test_inbox.py | `test_a_skipped_sender_is_never_kept_and_a_mail_is_forgotten_after_its_days` | T12 | brain, domain, inbox | |
| test_inbox.py | `test_mail_questions_go_to_an_agent_that_only_reads_mail` | T16 | brain, domain, inbox, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions | |
| test_inbox.py | `test_the_inbox_tools_read_through_an_mcp_server_and_without_it_when_it_fails` | T12 | brain, domain, inbox | |
| test_inbox.py | `test_the_digest_opens_with_the_days_meetings` | T12 | brain, domain, inbox | |
| test_inbox.py | `test_graph_source_reads_the_meetings_of_a_day` | T12 | inbox | |
| test_layers.py | `test_an_inner_layer_never_imports_an_outer_one` | T1 |  | |
| test_lines.py | `test_lines_hide_tool_json_and_repeated_text` | T19 | ui.server | |
| test_lines.py | `test_a_feature_agent_shows_as_one_start_and_one_finish_line_then_its_gate` | T19 | ui.server | |
| test_lines.py | `test_rate_limit_trace_does_not_end_a_streamed_block` | T19 | ui.server | |
| test_lines.py | `test_agent_mode_wrapper_yields_only_the_user_request` | T19 | ui.server | |
| test_lines.py | `test_agent_mode_workspace_is_found_in_the_first_user_message` | T19 | ui.server | |
| test_lines.py | `test_one_chat_per_copilot_conversation_with_its_editor_context` | T19 | ui.server | |
| test_lines.py | `test_a_late_tool_use_does_not_leak_the_next_calls_json` | T19 | ui.server | |
| test_lines.py | `test_calls_the_editor_draws_itself_get_no_marker` | T19 | ui.server | |
| test_lines.py | `test_ask_mode_words_and_workspace` | T19 | ui.server | |
| test_memory.py | `test_a_rejected_change_is_recalled_from_the_file_it_touched` | T8 | memory | |
| test_memory.py | `test_a_decision_written_twice_is_one_fact` | T8 | memory | |
| test_memory.py | `test_bare_approvals_and_automatic_passes_are_not_facts` | T8 | memory | |
| test_memory.py | `test_search_finds_words_without_their_accents` | T8 | memory | |
| test_memory.py | `test_dropping_a_feature_forgets_its_decisions` | T8 | memory | |
| test_memory.py | `test_the_auto_memorys_notes_are_found_too` | T8 | memory | |
| test_memory.py | `test_recall_needs_something_to_look_for` | T8 | memory | |
| test_memory.py | `test_a_failed_write_leaves_no_entity_behind` | T8 | memory | |
| test_memory.py | `test_a_planned_file_that_is_not_on_disk_cannot_be_remembered_about` | T8 | memory | |
| test_memory.py | `test_remember_checks_what_it_is_given` | T8 | memory | |
| test_memory.py | `test_a_fact_read_in_the_code_is_flagged_once_the_code_changes` | T8 | memory | |
| test_memory.py | `test_what_the_human_said_is_never_flagged_stale` | T8 | memory | |
| test_memory.py | `test_a_replaced_fact_stays_in_the_history` | T8 | memory | |
| test_memory.py | `test_remember_points_at_facts_it_may_repeat` | T8 | memory | |
| test_memory.py | `test_forget_closes_a_fact_and_says_so_in_the_chat` | T8 | memory | |
| test_memory.py | `test_a_coders_brief_leads_with_rejections_on_its_files` | T8 | memory | |
| test_memory.py | `test_a_brief_for_a_request_names_close_features_and_their_decisions` | T8 | memory | |
| test_memory.py | `test_replaces_listing_a_fact_twice_is_one_replacement` | T8 | memory | |
| test_memory.py | `test_a_request_brief_hides_the_readers_own_decisions` | T8 | memory | |
| test_memory.py | `test_a_topic_named_like_a_file_is_no_file_in_a_coders_brief` | T8 | memory | |
| test_memory.py | `test_a_coder_hears_why_a_change_to_its_file_was_rejected_before` | T14 | brain, domain, memory, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_memory.py | `test_gate_answers_reach_the_memory_and_a_restart_rebuilds_them` | T14 | brain, domain, memory, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_memory.py | `test_the_lobby_developer_can_remember_and_is_told_what_is_known` | T16 | brain, domain, lobby, memory, orchestrator.ports, orchestrator.service, orchestrator.store, sessions | |
| test_memory.py | `test_ui_log_said_returns_the_humans_words_only` | T13 | orchestrator.store | |
| test_memory.py | `test_a_bypass_feature_links_a_rejected_change_to_its_planned_file` | T14 | brain, domain, memory, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_memory.py | `test_overview_counts_by_kind_and_what_changed` | T8 | memory | |
| test_memory.py | `test_show_lists_facts_history_and_links` | T8 | memory | |
| test_memory.py | `test_a_human_forgetting_carries_out_a_waiting_retirement` | T8 | memory | |
| test_memory.py | `test_rm_deletes_a_fact_for_good` | T8 | memory | |
| test_memory.py | `test_the_vault_links_point_at_pages_that_exist` | T8 | memory | |
| test_memory.py | `test_the_memory_command_shows_forgets_and_exports` | T19 | brain, context, domain, lobby, memory, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.server | |
| test_memory.py | `test_the_memory_api_lists_forgets_and_deletes_facts` | T19 | brain, context, domain, lobby, memory, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.server | |
| test_memory.py | `test_a_crafted_skill_name_is_refused_and_never_leaves_the_vault` | T8 | memory | |
| test_memory.py | `test_erasing_a_replacing_fact_clears_the_retirement_that_named_it` | T8 | memory | |
| test_memory.py | `test_show_groups_outgoing_and_incoming_links` | T8 | memory | |
| test_memory.py | `test_a_features_pending_fact_is_its_own_until_the_gate` | T8 | memory | |
| test_memory.py | `test_approving_keeps_and_rejecting_drops` | T8 | memory | |
| test_memory.py | `test_a_gate_that_passes_on_its_own_keeps_facts_but_not_retirements` | T8 | memory | |
| test_memory.py | `test_a_human_approval_carries_out_a_retirement_and_a_rejection_drops_it` | T8 | memory | |
| test_memory.py | `test_two_features_cannot_both_retire_a_fact` | T8 | memory | |
| test_memory.py | `test_a_decision_about_another_feature_stays_with_that_feature` | T8 | memory | |
| test_memory.py | `test_a_pending_writer_may_name_a_fact_twice_in_replaces` | T8 | memory | |
| test_memory.py | `test_the_gate_slip_lists_what_the_run_asks_to_remember` | T14 | brain, domain, memory, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_memory.py | `test_a_restart_does_not_settle_old_gates_again` | T14 | brain, domain, memory, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_memory.py | `test_a_task_less_item_goes_with_the_next_gate_of_any_kind` | T8 | memory | |
| test_memory.py | `test_a_waiting_retirement_the_developer_closes_is_not_waiting_any_more` | T8 | memory | |
| test_memory.py | `test_a_steer_the_human_applied_is_a_decision_about_the_file_it_edits` | T8 | memory | |
| test_memory.py | `test_a_saved_skill_is_a_fact_linked_to_its_chat` | T10 | agents, memory | |
| test_memory.py | `test_steer_apply_records_the_fact_even_when_develop_does_nothing` | T18 | brain, memory, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, steer, ui.commands | |
| test_memory.py | `test_saving_a_skill_again_retires_its_earlier_fact` | T8 | memory | |
| test_memory.py | `test_saving_a_skill_again_leaves_other_facts_about_it` | T8 | memory | |
| test_memory.py | `test_lint_finds_one_of_each_kind` | T8 | memory | |
| test_memory.py | `test_lint_says_when_an_entity_is_crowded` | T8 | memory | |
| test_memory.py | `test_a_clean_graph_has_nothing_to_lint` | T8 | memory | |
| test_memory.py | `test_a_retired_fact_is_not_linted_and_context_shows_live_lines` | T8 | memory | |
| test_memory.py | `test_proposals_retire_rewrite_and_merge_when_applied` | T8 | memory | |
| test_memory.py | `test_a_new_run_of_proposals_replaces_the_old` | T8 | memory | |
| test_memory.py | `test_the_memory_routine_proposes_and_apply_carries_one_out` | T18 | brain, domain, memory, orchestrator.ports, orchestrator.service, orchestrator.store, routines, sessions, settings, ui.commands | |
| test_memory.py | `test_the_memory_routine_asks_nothing_of_a_clean_memory` | T18 | brain, memory, orchestrator.ports, orchestrator.service, orchestrator.store, routines, sessions, settings, ui.commands | |
| test_memory.py | `test_propose_never_raises_on_what_a_model_wrote` | T8 | memory | |
| test_memory.py | `test_a_decision_the_human_deleted_stays_gone_after_a_restart` | T14 | brain, domain, memory, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_memory.py | `test_a_graph_is_fresh_only_when_its_file_is_new` | T8 | memory | |
| test_memory.py | `test_names_and_reasons_keep_to_their_caps` | T8 | memory | |
| test_memory.py | `test_apply_changes_all_of_a_proposal_or_nothing` | T8 | memory | |
| test_memory.py | `test_a_file_path_keeps_to_its_cap_even_without_a_repo` | T8 | memory | |
| test_memory.py | `test_context_holds_the_facts_every_lint_line_concerns` | T8 | memory | |
| test_memory.py | `test_the_memory_routine_shows_the_model_the_facts_of_close_topics` | T18 | brain, domain, memory, orchestrator.ports, orchestrator.service, orchestrator.store, routines, sessions, settings, ui.commands | |
| test_memory_search.py | `test_search_ignores_case_and_script_newest_first` | T13 | orchestrator.store | |
| test_memory_search.py | `test_search_snippet_is_cut_around_the_match` | T13 | orchestrator.store | |
| test_memory_search.py | `test_memory_endpoints` | T19 | brain, context, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.server | |
| test_memory_search.py | `test_search_endpoint` | T19 | brain, context, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.server | |
| test_memory_search.py | `test_search_and_memory_commands_answer_in_the_chat` | T19 | brain, context, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.server | |
| test_orchestrator.py | `test_gated_happy_path_with_dag_parallelism_and_service_fix_loop` | T13 | domain, orchestrator.state | |
| test_orchestrator.py | `test_integration_finding_replans_and_used_up_rounds_reach_the_done_gate` | T13 | domain, orchestrator.state | |
| test_orchestrator.py | `test_a_fix_round_that_changes_none_of_the_findings_moves_on` | T13 | domain, orchestrator.state | |
| test_orchestrator.py | `test_findings_below_the_bar_do_not_block_and_reach_the_done_gate` | T13 | domain, orchestrator.state | |
| test_orchestrator.py | `test_coders_run_together_only_on_disjoint_files_and_different_roles` | T13 | domain, orchestrator.state | |
| test_orchestrator.py | `test_cost_limit_halts_and_unknown_event_is_ignored` | T13 | domain, orchestrator.state | |
| test_orchestrator.py | `test_service_runs_agents_and_replays_from_store` | T14 | brain, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_orchestrator.py | `test_provider_error_is_retried_then_halts` | T14 | brain, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_orchestrator.py | `test_lobby_it_work_goes_to_the_developer_and_its_crew` | T16 | agents, brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions | |
| test_orchestrator.py | `test_a_chat_takes_one_turn_at_a_time_while_other_chats_run_alongside` | T16 | brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions | |
| test_orchestrator.py | `test_a_chats_developer_hears_what_the_human_types_while_it_works` | T16 | brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions | |
| test_orchestrator.py | `test_the_developer_works_until_the_repos_checks_pass_or_the_same_failure_comes_twice` | T16 | brain, checks, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions | |
| test_orchestrator.py | `test_router_starts_the_gated_flow_and_answers_its_gate_in_words` | T16 | brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_orchestrator.py | `test_settings_override_role_model_for_the_dev_and_the_flow` | T16 | brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions, settings | |
| test_orchestrator.py | `test_context_and_delete` | T15 | brain, context, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_orchestrator.py | `test_declining_deploy_halts_the_feature` | T13 | orchestrator.state | |
| test_orchestrator.py | `test_a_gate_is_never_decided_on_a_guess` | T18 | brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions, ui.commands | |
| test_orchestrator.py | `test_agents_use_the_tools_of_where_their_request_came_from` | T16 | brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions | |
| test_orchestrator.py | `test_on_a_company_server_a_feature_keeps_its_editor_whoever_answers_its_gates` | T18 | brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.editor_tools | |
| test_orchestrator.py | `test_ask_mode_answers_but_never_starts_a_feature` | T18 | agents, brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.editor_tools | |
| test_orchestrator.py | `test_a_run_is_stopped_once_it_shows_no_sign_of_work_or_runs_too_long` | T10 | agents, brain, domain, sessions | |
| test_orchestrator.py | `test_which_chat_a_feature_answers_to_survives_a_restart` | T13 | orchestrator.store | |
| test_orchestrator.py | `test_work_cut_off_by_a_restart_is_started_again` | T14 | brain, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_orchestrator.py | `test_the_scorecard_counts_a_humans_first_answer_at_each_gate` | T15 | domain, orchestrator.state, stats | |
| test_orchestrator.py | `test_agent_runs_record_their_cache_use_and_a_first_turn_gets_the_repo_map` | T14 | brain, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions, settings | |
| test_orchestrator.py | `test_the_scorecard_tells_whether_an_hour_long_cache_would_pay` | T15 | orchestrator.state, stats | |
| test_roster.py | `test_custom_persona_and_consultant_from_files` | T14 | brain, domain, orchestrator.ports, orchestrator.service, orchestrator.store, roster, sessions | |
| test_roster.py | `test_router_picks_department_and_model_silently` | T16 | brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, roster, sessions | |
| test_roster.py | `test_copy_template_makes_a_live_editable_persona` | T11 | domain, roster | |
| test_routines.py | `test_when_a_routine_is_due` | T17 | routines | |
| test_routines.py | `test_a_routine_reports_only_what_is_new_and_is_told_its_last_report` | T17 | brain, checks, domain, orchestrator.ports, orchestrator.service, orchestrator.store, routines, sessions | |
| test_routines.py | `test_a_cleanup_routine_opens_gated_features_a_few_at_a_time` | T17 | brain, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, routines, sessions | |
| test_routines.py | `test_a_news_routine_reads_only_the_web_and_a_report_is_handed_the_work_since_the_last` | T17 | brain, checks, domain, orchestrator.ports, orchestrator.service, orchestrator.store, routines, sessions | |
| test_routines.py | `test_a_report_reaches_slack_escaped_and_a_post_that_fails_is_a_note` | T17 | brain, domain, orchestrator.ports, orchestrator.service, orchestrator.store, routines, sessions, slack | |
| test_routines.py | `test_steer_groups_what_went_wrong_and_the_pick_goes_to_the_developer` | T18 | brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions, settings, steer, ui.commands | |
| test_routines.py | `test_a_skill_is_saved_only_inside_the_repos_skills_folder` | T18 | agents, brain, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.editor_tools | |
| test_telegram.py | `test_a_telegram_chat_is_a_lobby_chat_its_owner_alone_can_use` | T20 | brain, domain, inbox, ui.server, ui.telegram_chat | |
| test_telegram.py | `test_the_bot_polls_and_answers_while_the_server_runs` | T20 | brain, domain, ui.server, ui.telegram_chat | |
| test_telegram.py | `test_a_gate_slip_is_answered_with_its_buttons` | T20 | brain, domain, orchestrator.state, ui.server, ui.telegram_chat | |
| test_telegram.py | `test_the_telegram_command_checks_the_token_and_never_echoes_it` | T20 | ui.telegram_chat | |
| test_telegram.py | `test_html_tags_only_whole_pairs_and_pieces_cut_at_line_ends` | T2 | telegram | |
| test_trace.py | `test_edit_result_becomes_unified_diff` | T6 | brain | |
| test_trace.py | `test_fresh_write_shows_whole_file_as_added` | T6 | brain | |
| test_trace.py | `test_plain_tool_result_stays_tool_result` | T6 | brain | |
| test_trace.py | `test_text_delta_streams_as_delta_event` | T6 | brain | |
| test_trace.py | `test_tool_json_and_background_agents_are_flagged_not_read_from_text` | T6 | brain | |
| test_trace.py | `test_a_failed_tool_is_flagged_on_its_result` | T6 | brain | |
| test_trace.py | `test_the_main_agent_is_told_once_to_wrap_up_past_its_request_budget` | T6 | brain | |
| test_trace.py | `test_a_changed_file_sends_the_agent_back_once_to_spawn_its_missing_crew` | T6 | brain | |
| test_trace.py | `test_a_resumed_session_is_charged_and_budgeted_for_this_run_only` | T6 | brain, domain | |
| test_trace.py | `test_follow_ups_stream_in_after_the_instruction_until_the_runs_result` | T6 | brain, domain | |
| test_ui.py | `test_ui_flow` | T19 | auth, brain, context, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.server | |
| test_ui.py | `test_chat_completions_streams_one_lobby_turn` | T19 | auth, brain, context, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.server | |
| test_ui.py | `test_agent_mode_runs_tools_in_the_editor_across_requests` | T19 | auth, brain, context, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.server | |
| test_ui.py | `test_a_message_typed_while_the_agent_works_in_vscode_steers_it` | T19 | auth, brain, context, domain, lobby, orchestrator.ports, orchestrator.service, orchestrator.store, sessions, ui.server | |
| test_ui.py | `test_a_gate_in_agent_mode_is_answered_in_vscodes_question_picker` | T19 | auth, brain, domain, orchestrator.state, ui.server | |
| test_ui.py | `test_company_server_keeps_users_apart_and_its_own_disk_out_of_reach` | T19 | auth, brain, domain, ui.server, users | |
| test_ui.py | `test_the_editor_lends_reads_to_run_together_and_edits_one_call_at_a_time` | T18 | ui.editor_tools | |
| test_undo.py | `test_undo_puts_back_what_the_task_wrote_and_leaves_what_changed_after_it` | T2 | undo | |
| test_undo.py | `test_signals_point_at_an_edited_test_a_silenced_check_and_check_config` | T2 | undo | |
| test_undo.py | `test_a_rejected_change_is_undone_before_its_coder_reworks_it` | T14 | brain, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
| test_undo.py | `test_a_change_to_a_held_path_waits_for_a_human_though_its_checks_pass` | T14 | brain, checks, domain, orchestrator.ports, orchestrator.service, orchestrator.state, orchestrator.store, sessions | |
