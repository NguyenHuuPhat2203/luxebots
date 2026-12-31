# Security review fixes: edge

## Fixed

| Finding | What the code does now | Test |
| --- | --- | --- |
| EDGE-1 | `SameOrigin` refuses any method on `/api/` and `/v1/` when `Sec-Fetch-Site` is `cross-site` or `same-site`. `?repo=` names only the start project or one already known, decided before the folder is touched. | `test_a_request_another_site_caused_reaches_no_api_route_by_any_method`, `test_the_query_names_only_a_project_that_is_already_open` |
| EDGE-4 (second fix) | A folder that is the home or inside it is no project (task copies under `projects/<name>/worktrees/` stay allowed), by file identity, so a junction or `\\localhost\C$` spelling is refused too. Every way of building a project goes through it. A project around the home: `/api/code*` and `/api/files` leave the home out, file routes answer 404 for a path in it. | `test_the_home_is_no_project_and_a_project_around_it_does_not_show_it` |
| EDGE-3, PAGE-1, EDGE-11 | Every routed answer: `frame-ancestors 'none'`, `x-frame-options: DENY`, `nosniff`, `no-referrer`. `sendFile` (figures, pictures, PDFs, screenshots): `frame-ancestors 'self'` added to the sandbox policy, `SAMEORIGIN`. `sendJson`/`sendPlain`: `no-store`, `nosniff`. | `test_an_answer_may_not_be_framed_kept_or_sniffed`; updated asserts in `canvas.test.ts`, `code_api.test.ts` |
| PAGE-3 | The page is sent with the policy below. | `test_an_asset_is_served_only_under_the_exact_name_it_is_listed_by_and_the_page_has_a_policy` |
| EDGE-5 (`wx` only) | `/export` in the terminal never overwrites a file. | `test_a_paste_a_history_tab_completion_..._export_...` (tui) |
| EDGE-6 | Editor conversations (tools, relay, open calls) are kept per user, project folder and chat id; ids are unchanged. `toolkitOf(chat)` without a project takes the one project with a feature in that chat, and lends nothing when there are two. | `test_two_users_whose_chats_have_the_same_id_keep_their_own_editor_tools` |
| EDGE-7 | Tagged blocks are read in one forward pass; trailing punctuation of a path is cut by a loop. | `test_a_megabyte_of_unclosed_tags_is_read_in_one_pass` (the old regex took 960 ms for 108 KB) |
| EDGE-8 | An asset is served only under a name in the listing of `ui/dist/assets`, listed again when a name is missing. | the static test above |
| EDGE-9, STORE-7 | At each 15 s ping a stream whose key no longer names the user is destroyed (an editor turn stops with it). A check that throws ends it too. | `test_an_open_stream_ends_when_its_users_key_stops_being_valid` |
| EDGE-10 | `/api/stream` is cut off when 10 000 messages wait unread (`Queue.boundTo`, unbounded for everyone else). | `test_a_stream_nobody_reads_is_cut_off_before_its_messages_pile_up`, `test_a_bounded_queue_says_when_more_waits_than_it_may` |
| EDGE-12, STORE-8 | `Users.add` refuses a trailing dot, Windows device names, and a new name whose `users/<name>/` folder exists. | `test_a_name_that_would_open_another_folder_is_refused` |

### The page policy, directive by directive

| Directive | Needed by |
| --- | --- |
| `default-src 'self'` | everything not named below |
| `script-src 'self' 'wasm-unsafe-eval'` | the built bundle; pdf.js WebAssembly decoders |
| `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com` | inline styles of Monaco, Mermaid, Plotly, React; the font stylesheet |
| `font-src 'self' data: https://fonts.gstatic.com` | Monaco's codicon; pdf.js `data:font` fallback; the two Google fonts |
| `img-src 'self' data: blob:` | figures, pictures, canvas exports, inline SVG icons |
| `connect-src 'self'` | API, event stream, pdf.js assets |
| `worker-src 'self' blob:` | Monaco and pdf.js workers |
| `frame-src 'self' http(s)://localhost:* http(s)://127.0.0.1:*` | figure frames; the preview pane |
| `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'` | nothing needs more |

To try in a browser ([INFERENCE], not run): every Plotly chart type, WebGL ones above all (the built bundle holds only a guarded `new Function("return this")`), the PDF viewer, Monaco, a diagram, the office, a PDF figure in its frame, and the desktop `<webview>`.

## Not borne out
None.

## Left open
- EDGE-4 first fix and EDGE-5 proof of identity: the owner's decision.
- EDGE-7: the 256 MiB body limit of `/v1/chat/completions` is unchanged.
- EDGE-10: streams per user are not capped.
- EDGE-9: a non-streamed editor reply has no ping, so it runs to its end.
- A preview at `http://[::1]:port` is blocked by the policy: CSP has no spelling for an IPv6 host.
- The Git pane of a project that holds the home shows whatever git does not ignore there (the checkout ignores `.luxebots/`).

## Needed elsewhere
Nothing required. `standards.test.ts` fails on `src/chat/approvals.ts:283 short-name to`, which is not of this slice.

## Docs to change
- `docs/architecture/core.md` or `web-ui.md`: the page is sent with a content security policy; remote images, fetches and map tiles do not load; a preview must be on `localhost` or `127.0.0.1`.
- `docs/architecture/core.md`: `/api/` and `/v1/` refuse requests another site caused; `?repo=` names only a known project; the home is no project.
- `docs/architecture/company-server.md` (line about removal) and `docs/guide.html`: removing a user or changing a key ends their open streams within 15 seconds; a removed user's name is refused until its folder is moved or deleted.
- `docs/architecture/vscode.md`: editor tools are kept per user, project and chat.
- `docs/guide.html`: `/export` in the terminal does not overwrite a file of the same name.
