# Security review fixes: wiring

## Fixed

| Finding | What is connected | Test |
| --- | --- | --- |
| INFO-7 | The store's values reach `Copies`, `Shipping` and `Finish`; `project.ts` supplies them | `test_a_request_to_merge_a_copy_from_the_app_carries_no_stored_credential`, `test_a_features_request_commit_and_record_from_the_app_carry_no_stored_credential` |
| INFO-13 | `/inbox remove` clears the Inbox chat's log | `test_inbox_remove_in_the_app_empties_the_inbox_feed` |
| BOX-10 | `ToolData.once`; the page, the terminal, the chat apps and VS Code offer no grant for the chat | `test_a_call_allowed_once_only_is_offered_no_grant_for_the_chat_in_any_window`, `test_a_call_allowed_once_only_is_offered_no_grant_for_the_chat` |
| INFO-5 | VS Code's question is cut to 200 characters (the `maxLength` of `question` in VS Code's `vscode_askQuestions` schema) and says so; a cut tool call is whole in the question's `message`, fenced | `test_a_long_call_is_shown_whole_below_a_question_that_says_how_much_it_hides` |
| INFO-8 | The router's feature lists are in the user turn, fenced | `test_the_router_reads_feature_titles_in_the_fenced_user_turn_never_in_its_system_prompt` |
| approvals.md, extra | A typed text is a reject's reason only from someone who may answer that slip (the owner; on a company server the project's user) | `test_only_who_may_answer_the_slip_gives_a_reject_its_reason_a_guests_or_members_words_stay_their_own` |

## Left open

- VS Code's `message` field is read from the upstream source (`askQuestionsTool.ts`), not tried: no VS Code on this machine. An older VS Code that ignores it still shows the statement that the rest is hidden.
- A member's `/stop` or `/start` while a reason is awaited still drops the pending Reject (`chat_commands.ts`).

## Needed elsewhere

- `ui/src/components/SlipCard.tsx`: the `isOnce` filter and its cast are now dead; delete them.
- `src/chat/approvals.ts`: `ShownData` can be `ToolData`.
- `src/server/commands/inbox.ts`: `forgetFeed` can be required.

## Docs to change

- `docs/architecture/vscode.md`: a question over 200 characters says it is cut; a long tool call is shown whole under it.
- `docs/architecture/lobby-and-gates.md`: the router reads the waiting and open features fenced in the user turn.
- `docs/architecture/chat-apps.md`: only who may answer a slip gives its Reject a reason.
