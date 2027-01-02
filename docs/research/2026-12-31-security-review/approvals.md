# Security review, slice `approvals`

New tests are in `tests/approvals_security.test.ts`. They were written with the fixes, not run against the old code first, so "failed before" rests on the code paths the reports describe (the four older tests that asserted the old behaviour did fail after the change and were updated).

## Fixed

- INFO-1: `Steering.listen` keeps the seat of the run and `tell` refuses another seat, so the message becomes that sender's own turn. `Lobby.say` denies the waiting calls only for the owner or the seat of the running turn. `Changes` keeps who asked for a change (`change_seats.json`, over restarts) and the redo after a Reject runs as that seat. `test_a_members_message_never_reaches_the_owners_running_turn`, `test_a_change_a_member_asked_for_is_redone_as_the_member_after_a_reject`.
- INFO-2: `WebFetch` asks for any address the owner did not type and no search returned, the first call included. `test_a_chats_first_web_fetch_of_an_address_nobody_gave_asks`.
- INFO-3: `Approvals.inherit`, called by `Context.fork`; it also covers a chat whose mark `/new` dropped while its old session can still be forked. `test_a_fork_of_a_chat_that_read_the_web_counts_as_having_read_it`.
- INFO-4: in an untrusted repo `keep` calls ask and a memory note is refused. `test_an_untrusted_repo_keeps_nothing_without_the_owner`.
- INFO-5 and BOX-2 (part 3): one field only for the shell tools, `checks`, `Write`, `Edit`, `MultiEdit`, `NotebookEdit` and `WebFetch`; everything else shows every field. Nothing is cut: a call over 20,000 characters is refused with the reason. `Cf` characters show as `⟨U+202E⟩`. The page shows a detail of more than one line whole, in a scrolling box, without a Details button. `test_a_slip_shows_every_field_the_whole_command_and_hidden_characters`.
- BOX-10: a held seat's call never uses a chat grant and its slip carries `once`. `test_a_grant_for_the_chat_is_neither_offered_to_nor_used_for_a_held_seat`.
- For `FixFence`: a tier `exec` call of a file-writing tool (a repo's Claude settings) never uses or gives a grant and shows every field. `test_a_grant_for_writes_does_not_cover_a_write_that_runs_something`.
- INFO-8 (my files): an issue's feature is listed to the router by id, gate and state only; an approval from the router passes only with an approving word or the feature's id in the typed text. `test_the_router_passes_a_gate_only_on_the_owners_own_word_and_reads_no_issue_title`.
- INFO-10: `search_chats` drops lines of chats that hold web text (now or before `/new`, `web.json.past`) and of `web:inbox` and `web:routines`; the hits are fenced. `test_search_chats_returns_nothing_from_chats_that_hold_web_or_mail_text`.

## Not borne out

None.

## Left open

- INFO-10: an inbox desk answer given inside an ordinary chat is mail text and is still searchable. `search_chats` looks at the newest 500 matches before it filters.
- INFO-8: the approving words are English only; `/approve <id>` always works.
- INFO-4: a shell command writing into the memory folder is not covered by the note refusal (in an untrusted repo every command already waits).

## Needed elsewhere

- `src/core/wire.ts`, `ToolData`: add `once?: boolean;`. Then drop the `ShownData` type in `chat/approvals.ts` and the cast in `SlipCard.tsx`.
- `ui/src/slips.ts` (`toolChoices`) and `src/server/lines.ts` (`isDefinition`, about line 289): offer no "for this chat" when `data.once`. The web card already hides it; chat apps, the terminal and VS Code still offer it (choosing it approves once and says so).
- `src/server/editor/picker.ts`, about line 112: the question is cut to 200 characters, so VS Code's picker does not show a long call whole. Refuse to offer Approve there, or show the whole text.
- `src/agents/lobby_agents.ts`, `RouterAgent`: move the waiting and open lists out of `rules` into the instruction, inside `fenceUntrusted` (INFO-8).
- `src/server/chat_apps/chat_bridge.ts`, `route`: seen while tracing, not in my findings: a guest's text in a thread with a pending Reject is taken as the owner's reason (`rejectWithReason` runs before the seat is looked at).

## Docs to change

- `docs/architecture/agents.md` "Web": `WebFetch` asks for an unknown address from the first call on, for everyone. An untrusted repo's `remember`, `forget`, `save_skill` ask and its memory notes are refused. A fork inherits the mark. A held seat gets and uses no grant for the chat.
- `docs/architecture/agents.md` "Steering while it works": a message enters the running turn only from the seat the turn runs for; another seat's message waits as its own turn and denies nothing. A redo after a Reject runs as the seat that asked for the change.
- `docs/architecture/agents.md` "`search_chats`": it returns nothing from chats that hold web text nor from the inbox and routines feeds, and fences what it returns.
- `docs/architecture/core.md`, "A chat that has read the web": "`WebFetch` opens by itself only an address the owner typed or one that a search returned, in every chat, from the first call."
- `docs/architecture/lobby-and-gates.md`: the router passes a gate only on an approving word or the feature's id, and sees no title of an issue's feature. A tool slip shows the whole call.
- `docs/guide.html`, "Opening an unfamiliar address": any chat, not only one that has read the web. "Approve <tool> for this chat" is not offered for a member's call. A call too long to show is refused.
