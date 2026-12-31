# Security review fixes: slice `info`

## Fixed

| Finding | What the code does now | Test |
| --- | --- | --- |
| INFO-7 | `redactTokens` applies the token prefixes, the export's credential rules, the secret-assignment finder and the store values it is given; overlapping finds are merged. `Copies` (branch name, commit subject, request title and body) and `Shipping` (commit, request title and body, CI report) redact before they cut a line. `record` and `prBody` take the store values. **Store values reach them only after the wiring under "Needed elsewhere".** | `test_text_that_is_published_loses_every_credential_and_stored_value_the_export_finds`, `test_a_request_to_merge_a_commit_and_a_branch_name_carry_no_secret_the_redactor_can_find`, `test_a_features_request_commit_and_record_carry_no_secret_even_where_a_line_is_cut` |
| INFO-9 | `said` needs a quote of at least 3 whole words found in the human's words; an order phrase in the text passes only if the quote holds it; a feature from an issue does not count the issue's text. | `test_a_said_fact_needs_several_quoted_words_and_an_order_in_it_must_be_quoted_too`, `test_the_words_of_an_issue_are_not_the_humans_words_for_a_fact` |
| INFO-11 | A stored JSON secret is also searched for by each string in it (and without a `Bearer`/`Basic`/`token` scheme). Done in `redact.ts`, so `core/secrets.ts` needs no change. | `test_the_strings_inside_a_stored_json_secret_are_redacted_one_by_one` |
| INFO-12 (part) | `Metered.run` adds the spend in a `finally`: the result's cost, or what the run's result events had reported. See "Left open". | `test_what_a_stopped_run_had_reported_as_spent_is_added_to_the_day` |
| INFO-15 | The filter refuses every `Cf` character, U+034F and the variation selectors. `Facts.insert` (text, quote), a retirement's reason and a feature's name and request go through `redactTokens` with the store values, so no writer puts a secret into the memory. The harness writers redact rather than throw, so a gate answer is not lost. | `test_every_format_character_and_variation_selector_is_refused`, `test_a_secret_written_by_the_harness_never_lands_in_the_memory` |
| STORE-13 (my stores) | `PRAGMA secure_delete = ON` in `uilog.ts`, `orchestrator/store.ts`, `memory/memory_store.ts`, `change_store.ts`, `rewinds.ts`. | `test_the_words_of_a_cleared_chat_are_no_longer_in_the_database_files` |
| PAGE-2 | Layout, template layout and template data are stripped of remote images, `geojson` addresses, map style addresses and styles given as objects, and map layers with a source address; `tracesOf` does the same for the traces on both draw paths (`plotly.ts`, `chart_drawing.ts`). A diagram with `img` or an escape after `@{`, `<img>`/`<image>`, a `src`/`srcset`/`poster`/`background` attribute or `url(` is refused by `diagramProblem` and not drawn by the page. | `test_a_chart_fetches_no_picture_shape_file_or_map_style_that_it_names`, `test_a_diagram_that_would_load_something_from_elsewhere_is_refused_by_the_server_and_the_page` |
| PAGE-4 (clip only) | `partFrom` takes strings and finite numbers only, cuts `what` to 120 and `selector`/`html` to 300, and takes the address from the webview. | `test_what_a_page_answers_for_a_part_is_strings_cut_to_length_and_never_names_its_own_address` |

The new tests were run against the original sources and failed. The three web ones (chart, diagram, page part) failed there because the function they call did not exist.

STORE-13 cost, median of 7 rounds, 5000 inserts of a 400-character line (WAL, `synchronous = NORMAL`): insert 53.38 µs off, 53.77 µs on; deleting 1000 rows 27.1 ms off, 26.2 ms on.

The diagram check is a text filter and can refuse a harmless diagram (for example the word `img` in a label after an `@{`). The page CSP (PAGE-3) is the general guard.

## Not borne out

None.

## Left open

- INFO-12: a Claude run stopped in the middle of a turn reports no cost at all (`brains/claude.ts` learns it only from the result message), so Stop before the end of a turn still adds nothing. Codex always reports 0. Closing it needs an estimate from token usage in `claude.ts` (and prices for `codex.ts`), emitted as a `result` trace event or added on abort.
- INFO-11: an unquoted dotted value (`password=correct.horse.battery`) is still read as code.
- STORE-13: `mail/mail_store.ts` and deleting a session's transcript in `Context.clear` are not mine.
- PAGE-4: marking the chat as having read the web and keeping the quoted part out of `typed` are not mine.

## Needed elsewhere

- `src/server/project.ts`, `copiesOf`: add to `new Copies({...})`: `secrets: () => base.place.secrets?.redactable() ?? {},` (use whatever `Base.place` holds the `Secrets` in; it is what `memoryOf` uses).
- `src/orchestrator/orchestrator.ts`: add `secrets?: () => Readonly<Record<string, string>>` to its dependencies and pass `secrets: this.dependencies.secrets` in `createShipping`; hand the same function to `Finish`. `src/server/project.ts` passes `secrets: () => place.secrets?.redactable() ?? {}`.
- `src/orchestrator/finish.ts`: `record(feature, limits, this.secrets?.() ?? {})`.

Until then the pattern rules apply, but a stored value with no recognisable shape is not removed from requests, commits and records.

## Docs to change

- `docs/architecture/web-ui.md`: "A chart is drawn without fetching anything it names: no remote image (layout or template), no `geojson` address, no map style or layer source address; a diagram that names a picture is refused. A map's built-in styles still fetch their tiles."
- `docs/architecture/web-ui.md` (pointing at a page): "What the page answers is cut to length by the app, and the address is the webview's own."
- `docs/architecture/harness-loop.md` (memory): "A `said` fact needs a quote of three words or more that the human typed; an order in its text must be in the quote; an issue's text is not the human's words. No writer puts a secret into the memory."
- `docs/architecture/orchestrator.md`: "A commit, a request to merge and a feature's record are redacted with the export's credential rules and the store's values."
- `docs/architecture/auth-and-settings.md`: "The day's spend counts what a failed or stopped run had reported."

## Second round

| Review item | Change | Test |
| --- | --- | --- |
| Edge 3 | `AUTHORIZATION` matches forward with a capture group. | `test_redacting_published_text_stays_fast_on_long_runs_of_one_character` |
| Edge 5, Hooks 6 | A string inside a stored JSON secret counts only when its key passes `secretKeyStrength` or ends in `password`/`passwd`/`secret`/`token`/`apikey` (`PGPASSWORD`), when it carries an authorization scheme, or when it looks random (12 characters or more, no space, a part with letters and digits mixed). Addresses, paths and words such as `disabled` do not. The whole stored value stays a secret. | `test_only_the_secret_strings_inside_a_stored_json_secret_are_redacted` |
| Edge 8a | `/mcp add` uses `holdsCredential`: token prefixes, the credential rules and stored values; no assignments. | `test_mcp_add_refuses_what_is_shaped_like_a_credential_and_accepts_arguments_that_only_name_one` |
| Edge 8b | `redactTokens` takes an assignment only when the value is quoted, is 8 digits or more, or has 6 characters or more with letters and a digit or symbol. The export (`Redactor`) is unchanged. | `test_published_prose_loses_an_assignment_only_when_its_value_looks_like_a_secret` |
| Edge 4, 10 | Server and page: more than 500,000 characters is refused first; `@{` is found once with `indexOf`; `url(` counts only in style statements (`style`, `classDef`, `linkStyle`, C4 `Update*Style`) and as the colour of a sequence `rect`/`box`. | `test_both_diagram_checks_draw_the_word_url_in_a_label_and_stay_fast` |
| Hooks 5 | A quote without a word is refused; under three words it passes only as a whole line of at least two. | `test_a_quote_without_words_or_a_one_word_line_proves_nothing_said` |

Left open: a password with letters only (`password=correcthorse`) stays in published prose, while a word with a digit after a secret-named key (`auth: OAuth2`) is removed. A JSON secret string of letters only under an unnamed key (`PGKEY`) is found only as part of the whole stored value. A language written without spaces cannot give a `said` quote of two words.

Docs sentences that now differ from those above: "a `said` fact needs a quote of three words or more, or a whole line of two"; "a commit, a request to merge and a feature's record lose an assignment only when its value looks like a secret"; "a diagram may say `url (` in a label; a style statement may not load one".
