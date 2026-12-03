# VS Code

Copilot Chat làm ô chat, tool Agent mode chạy trong VS Code, tool theo nơi gửi request, lệnh `/`.
Quay lại [core.md](core.md).
Sơ đồ: [editor-tools](../diagrams/editor-tools.html), [channels](../diagrams/channels.html).

## VS Code Copilot Chat làm ô chat

(2026-11-06, `ui/editor/chat.ts` `POST /v1/chat/completions`):
luxebots xuất hiện trong model picker của Copilot Chat qua BYOK Custom Endpoint (`docs/vscode.chatLanguageModels.json`, dán vào `%APPDATA%/Code/User/chatLanguageModels.json`).

Server nghe trên máy người dùng nên mọi tab trình duyệt đều với tới được nó. `SameOrigin` (2026-11-16, middleware của `createApp`)
từ chối (403) mọi request ghi (`POST`, `DELETE`) có header `Origin` khác host mà request được gửi tới, tức là do trang của site khác gửi.
VS Code và script không gửi `Origin` nên đi qua; web UI gửi `Origin` của chính nó. Trước đó một `POST` dạng `text/plain` từ trang bất kỳ được nhận như lệnh.

- Một request = một lượt lobby: lấy `messages[-1]` (user), bỏ system prompt + history của Copilot (session nằm ở luxebots), `reasoning_effort` -> effort.
- Stream = mọi message của chat trong lúc `Lobby.say()` chạy (`Background.spawn` trả task), cắt thành chunk từng từ (10 ms/chunk, Copilot vẽ cả cục nếu delta lớn), SSE tách dòng bằng `\n`:
  - `delta` nguyên văn,
  - `text` chỉ khi không có delta trước đó,
  - `tool_use` chỉ ghi nhớ lời gọi; khi tool xong (`tool_result` hay `diff` cùng `call`) in một dòng như đầu khối tool của web: `` `[+] Read web/src/a.tsx - 58 lines - 0.4s` `` (`[+]` xong, `[-]` lỗi thêm dòng lỗi đầu, `[#]` bị dừng hay lượt hết khi chưa có kết quả). Target theo `target()` của web, đường dẫn trong repo viết từ gốc repo (`Lines` nhận `root`); glance theo tool (số dòng, số khớp, `+add -del`, `38 passed`, `2/3 done`...); thời gian theo `fmtDur` của web (`fmtDur`, `fmtTok`, `fmtBytes` của server có test so với web). Agent con là một hàng như khối Task (`` `[+] scout: Map - 5 tools - 32.1K tok - 1.2s` ``), agent chạy nền in `[/] … - in background` rồi dòng xong khi `task` kết thúc. Trừ tool VS Code cho mượn trong lượt (`_Lines.drawn`): VS Code tự vẽ lời gọi của nó, thêm dòng thì mỗi lời gọi hiện hai lần (2026-11-11),
  - `result` -> dòng cost,
  - `notify` -> *in nghiêng* nếu một dòng; note nhiều dòng (danh sách của `/stats`, `/search`, `/memory`...) để nguyên markdown, vì dấu `*` bọc quanh danh sách thành ký tự lạc (2026-11-17).
- Phiếu cổng duyệt được ngay trong chat bằng lời (xem "Flow có cổng từ chat" trong [lobby-and-gates.md](lobby-and-gates.md)) hoặc trên web UI.

## Agent mode: tool chạy trong VS Code

(2026-11-11, `ui/editor/tools.ts`, `domain.Toolkit`):

1. Request Copilot có `tools` -> `toolkit()` cho `DeveloperAgent` một bộ tool thay built-in trong lượt đó.
   - Tool gọi ra -> response kết thúc bằng `tool_calls` + `finish_reason: "tool_calls"`, VS Code chạy (diff Keep/Undo, xác nhận của nó).
   - Request sau mang `role: tool` -> `Bridge.resolve` trả kết quả cho call đang chờ, cùng session Claude chạy tiếp (lượt treo trong `waiting` theo `tool_call_id`; không quay lại sau `WAIT` 10 phút -> call báo lỗi, lượt bị bỏ).
2. `Bridge.take` gửi các call khi đã 0,5 s không có call mới: các lệnh đọc của cùng một câu trả lời (tới cách nhau ~0,3 s) và call của subagent song song đi chung một response.
3. Tool đọc (`READS`: đọc, tìm, `get_errors`, `get_changed_files`, `test_search`) mang MCP `readOnlyHint` (`HarnessTool.read_only` -> `brain.sdkServer`) nên Claude Code chạy chúng cùng lúc.
   - Thiếu hint thì Claude Code chạy từng call, mỗi call một vòng Copilot (đo 2026-11-11: 6 `read_file` mất 5,3 s; xem `docs/research/2026-11-11-batch-read-write.md`).
4. Ghi file và terminal đi từng call, theo thứ tự: `multi_replace_string_in_file` và `apply_patch` không bao giờ được cho mượn, kể cả khi Copilot đưa (quyết định 2026-11-11).
   - Mỗi tool ghi file (`replace_string_in_file`, `insert_edit_into_file`, `create_file`, file ở `filePath`; `vscode_edit`, `vscode_write` của `wrap`, file ở `file_path`) nêu file nó ghi (`HarnessTool.writes`): `brain.sdkServer` đưa file cho `before_write` trước khi call đi tới VS Code (2026-11-23). Nhờ đó thay đổi của developer trong chat VS Code có phiếu `change` như trên web, Reject trả file về, và một coder của feature chạy từ VS Code cũng được hoàn tác (xem "Reject là hoàn tác thật" và "Thay đổi của developer ở lobby" trong [harness-loop.md](harness-loop.md)). Keep/Undo của VS Code vẫn dùng được: file đã Undo giống bản trước nên Reject không còn gì để trả. Chưa chạy thật với VS Code: điều này dựa vào việc VS Code ghi bản sửa xuống đĩa (lệnh kiểm của lượt cũng dựa vào đó) và tự tải lại file mà Reject ghi lại khi người chưa sửa nó trong editor.
5. Chế độ `LUXEBOTS_EDITOR_TOOLS` (CLI đọc biến một lần ở `realParts`, đổi thành union `"mcp" | "wrap" | "native"` (`EditorTools` của `ui/editor/tools.ts`) rồi đưa vào `EditorEndpoint` làm option `tools`; không đọc lại mỗi request; biến rỗng hay không đặt là `mcp`, một giá trị khác ba chữ đó là lỗi dùng sai (mã 2, câu nêu ba giá trị), không còn lặng lẽ thành `wrap`; `tests/editor_tools.test.ts` kiểm cả ba chế độ, `tests/cli.test.ts` kiểm lỗi và biến rỗng):
   - `mcp` (mặc định, kiểu OpenCode/Amp: tắt mọi built-in file tool, tool của VS Code giữ nguyên tên/schema qua MCP in-process; crew nhận tool thay thế theo `STANDS_IN`, vd Read -> `read_file`, Bash -> `run_in_terminal`),
   - `wrap` (fallback: Read/Glob/Grep built-in, `vscode_edit`/`vscode_write` nhận tham số kiểu Edit/Write rồi gọi `replace_string_in_file`/`create_file`; terminal giữ schema của nó),
   - `native` (bỏ qua tool VS Code, sửa thẳng đĩa như cũ).
6. Chỉ **tool file và terminal** của VS Code được chuyển (`ALLOWED`: đọc, tìm, `get_errors`, `get_changed_files`, `test_search`, sửa/tạo file, `run_in_terminal` thay Bash từ 2026-11-11):
   - VS Code hiện từng lệnh và chạy khi người cho phép hoặc luật auto-approve của nó cho qua;
   - VS Code không gửi terminal thì không có shell; Ask mode không có shell;
   - `run_in_terminal` là lệnh shell (`HarnessTool.shell`; `isBackground` đánh dấu lệnh chạy nền, 2026-11-24): `claude.sdkServer` gọi `watch_shell.before` trước khi gửi call cho VS Code và `after` khi call trả về (kể cả lỗi), nên file lệnh đó đổi vào thay đổi của developer và Reject trả lại như với tool ghi file. Lệnh chạy nền được theo dõi tới hết lượt. Cửa sổ mở trước khi người bấm Allow trong VS Code, nên file người tự sửa tay trong lúc lệnh chờ phép cũng bị tính. Chỉ có tác dụng khi repo của server là git work tree; trên server công ty đường dẫn nằm trên máy người dùng, nên không có gì được giữ (như với tool ghi file);
   - không task, test, notebook, `run_vscode_command`, không plumbing agent của Copilot, không MCP server của người dùng (lần chạy thật 2026-11-11: một git MCP trả 257 KB, và schema mọi tool đi kèm mỗi lần gọi model).
7. Mỗi vòng tool là một request Copilot, tính vào giới hạn `chat.agent.maxRequests` của VS Code.
8. Chính sách: đã đối chiếu legal page + Agent SDK overview ngày 2026-11-10 (binary không sửa, không đụng credential, tool qua MCP không bị điều khoản nào giới hạn); triển khai cho người khác dùng subscription cần Anthropic duyệt, đường sạch là `/login api`.

## VS Code: chat, ngữ cảnh, ảnh, token, Stop

(2026-11-11, `ui/editor/chat.ts`):

- Mỗi cuộc hội thoại Copilot = một chat `vscode:<sha1(workspace + request đầu)[:8]>` (`chat_id`; Copilot không gửi id hội thoại; trùng câu mở đầu trong cùng workspace thì chung chat, Copilot tóm tắt history dài thì sang chat mới).
- Developer nhận thêm `<editorContext>`, `<attachments>`, `<tagged_files>` của tin cuối (file đang mở, vùng chọn, `#file`/`#sym`) nối sau yêu cầu; router chỉ thấy yêu cầu.
- Ảnh dán vào (`image_url` data URL) → `AgentTask.images` → `ClaudeBrain` gửi một user message streamed gồm block image + text; URL ngoài bỏ qua.
- `stream_options.include_usage` → chunk `usage` cuối (`prompt_tokens` = input của lần gọi model top-level cuối, gồm cache = context đang dùng; `completion_tokens` = output cả lượt), từ `context_tokens`/`output_tokens` trong cost của trace `result`.
- **Stop**:
  - Copilot đóng response giữa lượt → `stop()` huỷ lượt (`AbortSignal`) (claude dừng, session giữ lượt trước đó, chat ghi `stopped`);
  - lượt treo chờ tool mà không quay lại sau `WAIT` cũng bị huỷ.
  - đóng socket của response → `node:http` bắt `close` của response và abort lượt cùng đường đó.

## Lái khi đang làm

(2026-11-17, `chatCompletions`, `Lobby.tell`), cùng cơ chế với chat web (xem "Lái khi đang làm" trong [agents.md](agents.md)):

- VS Code (từ 2/2026) cho gõ tin khi agent đang làm, nút Send có ba lựa chọn. Đọc từ Copilot 0.73 cài kèm VS Code: vòng tool của nó xét `yieldRequested` ở đầu mỗi vòng, tức là sau khi các call của response trước đã chạy, rồi dừng request đó và gửi tin thành request mới; history của request mới mang kết quả các call đó (`renderOneToolCallRound` chỉ giữ call có kết quả).
  - **Steer with message** (mặc định): response của luxebots dừng ở `tool_calls` thì lượt treo trong `waiting`; request mới đến thì mỗi call đang treo của chat nhận kết quả của nó trong history, developer đang làm nhận tin qua `Lobby.tell` (kèm `<editorContext>`; tin có ảnh thì thành lượt sau), và response mới mang tiếp lượt đó (`turn` = gather các task đang treo + việc tin mới mở). Dòng `human` có `told`.
  - Call không có kết quả trong request mới (VS Code huỷ call đang chờ người cho phép, hoặc "Stop and send") nhận `NOT_RUN`: "no result came back: the human sent a new message instead (the call may not have run)". Trước đây lượt treo 10 phút (`WAIT`) và tin mới chờ sau nó.
  - **Add to queue**: VS Code gửi khi lượt xong, thành lượt mới như thường.
  - **Stop and send**: response đang mở bị đóng thì lượt bị huỷ (Stop) rồi tin mới thành lượt mới; nếu lượt đang treo ở `tool_calls` thì như Steer, call nhận `NOT_RUN`.
- Response đang stream (không treo ở call nào) thì VS Code giữ tin tới khi response xong: Ask mode và chế độ `native` không có ranh giới tool nên tin chờ hết lượt.
- Lệnh `/` gõ lúc lượt treo: các call vẫn nhận kết quả, lệnh chạy, response mới mang cả hai.
- Đã chạy thật (2026-11-17, haiku, request dựng theo dạng Copilot qua endpoint thật): yêu cầu đọc ba file, response đầu dừng ở `read_file` a.ts; request Steer mang kết quả + "đừng đọc file nào nữa, trả lời một từ" → agent trả "HELLO", không gọi thêm tool, dòng tin có `told`. Chưa thử bằng chính VS Code.

## Phiếu trong hộp chọn của VS Code

(2026-11-23, `ui/editor/picker.ts`, `ui/editor/chat.ts`, `ui/lines.ts`; phiếu và phễu: [lobby-and-gates.md](lobby-and-gates.md)):

Mọi phiếu của chat (cổng của feature, `change` của developer, lệnh `tool` đang chờ phép) ra cùng một đường: `Lines` (`box`) giữ phiếu, `EditorTurn` gửi mỗi phiếu thành một lời gọi `vscode_askQuestions`, kết quả quay về theo `tool_call_id` (`EditorTurn.slips` → `answerSlips` → `answerSlip`).
- **Câu hỏi và lựa chọn theo `kind`** (`slipQuestion`): gate như cũ (câu hỏi mở của spec rồi Approve/Reject); change: Approve, Reject (câu hỏi `Approve Change #n: …?`); tool: `Approve`, `Approve <tool> for this chat`, `Deny` (câu hỏi `Allow Bash? npm test`). `allowFreeformInput: false` ở mọi câu của phiếu: chỉ một lựa chọn được bấm mới quyết, free text là auto-reply nên không quyết gì.
- **Đọc câu trả lời theo `key`, không theo cổng.** Tiêu đề của câu hỏi suy ra từ `key` của phiếu (`headerOf`): cổng là `<feature> · <gate>[:<task>]` (cổng spec: `f1 · spec`), change và tool là chính `key` (`change:2`, `tool:ab12cd34`); câu "cần sửa gì" của Reject là `<tiêu đề của phiếu> · what to change`, tức `<feature> · <gate>[:<task>] · what to change` với cổng, `change:2 · what to change` hay `tool:ab12cd34 · what to change` với phiếu của chat (`whyHeader`). `asPicked` đọc đúng tiêu đề đó. Trước đây tiêu đề là `<feature> · <gate>`, nên hai phiếu của cùng một feature (hai cổng change của hai task) dùng chung một tiêu đề.
- **Trả lời qua phễu** `answer` của `ui/slips.ts` với `{approved, reason, scope, output, chat, kit}` (`kit` = bộ tool editor cho mượn của chat; `reason` là chữ của hộp "cần sửa gì"), rồi `outcomeText(ask, kết quả)` nói với chat như các app chat. Approve cho chat là `scope: "chat"`. Reject (gate hoặc change) gửi thêm hộp "cần sửa gì": có chữ thì trả lời, bỏ qua thì quay lại hộp đầu. Bỏ qua hộp đầu, hay trả lời không là lựa chọn nào, thì phiếu còn chờ và chat nhắc cách khác (`/approve`, `/reject …`; phiếu change và tool không có id feature trong lời nhắc). Tool call chờ phép mà người gõ tin khác thì không có nhắc: chính tin đó từ chối lệnh.
- **Tin gõ khi còn lệnh chờ phép**: "Steer with message" huỷ call đang chờ người cho phép (không kết quả), nên hộp chọn của lệnh nhận `NOT_RUN`; sau đó `startJobs` gọi `Lobby.tell` (hay `say`), nơi từ chối mọi lệnh chờ của chat với "the human sent a message instead: <tin>" rồi tin steer lượt đang chạy. Thứ tự này là của lobby; editor không từ chối lệnh nào riêng.
- **Phiếu có sẵn khi editor lần đầu thấy một chat**: server khởi động lại (hay chat do nơi khác mở) thì không có gì đẩy phiếu nạp lại tới editor. Request đầu tiên của một chat mà lần chạy này chưa thấy (`EditorEndpoint.editors` chưa có chat đó) và có `vscode_askQuestions` đọc `chatSlips(p, chat)` (`ui/slips.ts`: các phiếu của chính chat đó và của feature thuộc chat đó, trong `listSlips(p)`) và đưa chúng vào hộp chọn của lượt, kể cả khi request chỉ là một lệnh `/`. Các request sau của chat không đọc lại: phiếu mới tới theo channel như thường, và một lượt mới của developer rút phiếu change đang chờ rồi dựng lại khi lượt xong.
- Phiếu đã trả lời ở nơi khác trước khi hộp chọn lấy nó (một `decision` cùng `key` đi qua `Lines`) thì bị bỏ; hộp đã hiện mà trả lời muộn thì phễu nói không còn chờ.
- Giới hạn: không `native` hay Ask mode (không có `vscode_askQuestions`) thì phiếu chỉ còn là chữ trong chat kèm cách trả lời bằng lệnh (`Lines` không `box`: `/approve`, `/reject <…>`; phiếu cổng nêu id feature, change và tool thì không).
- **Duyệt tool trong Agent mode.** Tool editor cho mượn là `mcp__luxebots__*`. Với `/settings approval always-ask`, tool sửa file của editor thành phiếu `tool` trước khi ghi (`Allow create_file?` + đường dẫn; trả lời trong hộp chọn như mọi phiếu tool), rồi VS Code hiện Keep/Undo như thường. Terminal thì harness không hỏi: VS Code tự hỏi Allow theo cài đặt của nó. Với `exec`, chỉ việc sinh subagent (`Agent`) mới thành phiếu. Xem "Duyệt tool trước khi chạy" trong [agents.md](agents.md).

## Sửa sau lần chạy thật trong VS Code

(2026-11-11):

1. Coder dừng "ở gate" do tech-lead tự đặt trong task → `CoderAgent.rules` nói rõ spec + plan đã được người duyệt, câu hỏi mở thì tự chọn cách đơn giản nhất; persona tech-lead cấm đặt điều kiện/duyệt trong task, BA ghi lựa chọn mặc định thành giả định thay vì chờ xác nhận; QA biết không có shell.
2. "ok" duyệt nhầm feature khác → router chỉ thấy feature của chat đó (`Links.features(chat)`, mới chạm gần nhất đứng đầu; chat chưa có feature thì xét mọi feature) và không còn đoán id (xem "Flow có cổng từ chat" trong [lobby-and-gates.md](lobby-and-gates.md)).
3. Tin gõ lỗi mở thêm feature → router thấy feature còn mở của chat và không `start` lại thứ lặp/tiếp/viết sai của nó.
4. Ask mode: lời người dùng nằm trong `<prompt>`, bỏ `<attachments>`/`<context>`/… khỏi lời (router, log, tiêu đề chat); không có dòng workspace thì lấy repo đã biết chứa file mà prompt nhắc tới (`editorCwd(..., known_repos())`).
5. Stop lúc router đang chạy cũng ghi `stopped`.
6. JSON tham số tool lọt ra chat khi `tool_use` của call trước tới muộn → mảnh JSON giờ mang cờ `input.json` nên luôn bị bỏ.

## Lệnh `/` từ VS Code

(2026-11-11, `chatCompletions`):

- Tin bắt đầu bằng `/` chạy `p.commands.run(text, { chat, kit, admin, via: "editor", signal })` của project đó trong chat VS Code; câu trả lời (note) stream về Copilot và nằm trong log chat nên web UI cũng thấy; lệnh không ghi thành dòng `human` (như web). Có `signal` nên lệnh nhờ developer làm một lượt (`/learn`, `/retro apply`, và `/steer <text>` khi không lượt nào đang chạy để nhận tin) giữ response mở tới khi lượt xong và dừng lượt đó khi response đóng, nên tool call của lượt đó có response để đi ra; web và chat app không đưa `signal`, lượt chạy tiếp sau khi lệnh trả về.
- Mỗi workspace là một project, và project mới chưa được tin (2026-12-03): chat đầu tiên trong một workspace nhận câu `this folder is not trusted yet: …`; gõ `/trust` rồi `/trust on` ngay trong chat VS Code. Trong Agent mode terminal vẫn do VS Code hỏi Allow, nên khi chưa tin, phần đổi nhìn thấy là không có `CLAUDE.md`, không lệnh kiểm, và việc sinh subagent thành phiếu.
- Chính sách bí mật là một hàm `secretRefusal(text, via)` trong `ui/commands/table.ts`, dùng chung với bridge Telegram/Discord (`via` là `"editor"` hay `"app"`; web là chủ nên không bị từ chối gì); editor thêm ", not the editor." và `LEAKED` sau câu của nó, trạng thái 400 giữ nguyên.
- Vẫn từ chối (400) `/login`, `/code` và mọi tin chứa `sk-ant-`, trước mọi việc khác. Guard giữ bí mật **ngoài harness** (không chạy lệnh, không ghi log) và báo người dùng; nó không giữ được bí mật ngoài GitHub: Copilot đặt tiêu đề chat mới từ tin đầu tiên trước khi gọi server, nên tin đầu đã có thể tới model của GitHub. Mọi câu từ chối bí mật có chung đoạn cuối `LEAKED` nói điều đó và bảo thay bí mật ("replace it").
- Cũng từ chối (400) `/<tên> token …` của mọi app chat (như `/telegram token …`, `/discord token …`) với câu "luxebots: bot tokens go in the web UI (Connections), not the editor." + đoạn cuối chung: token bot vào harness theo cùng đường. Các lệnh con khác (`allow`, `deny`, `ignore`, `on`, `off`, `disconnect`) vẫn chạy từ editor.
- Cũng từ chối (400) mọi tin chứa `hooks.slack.com/` ("luxebots: Slack webhook URLs go in the web UI (Settings), not the editor." + đoạn cuối chung), dù là `/inbox slack …`, `/routine slack …` hay lời thường: URL webhook là bí mật (ai có nó cũng gửi được vào kênh). Không chạy gì; guard không giữ được URL ngoài GitHub, chỉ giữ nó ngoài harness.
- Cũng từ chối (400) mọi tin chứa `xoxb-`, `xoxp-` hay `xapp-` ("luxebots: Slack tokens go in the web UI (Settings), not the editor." + đoạn cuối chung), dù là lệnh hay lời thường (`/slack token …` đã bị luật `/<tên> token` ở trên chặn trước): token Slack là bí mật như token bot, và luật này cũng chặn nó ở Telegram, Discord và Slack.
- Cũng từ chối (400) `/inbox gmail …` và mọi tin chứa `GOCSPX-` ("luxebots: Google client secrets go in the web UI (Settings › Connections), not the editor." + đoạn cuối chung; ở app chat thì "… not Telegram" và tương tự): client secret của Google là bí mật như token. Không chạy gì; `/inbox outlook <client-id> <tenant-id>` và `/inbox login gmail` vẫn chạy từ editor vì không mang bí mật.
- Chữ `/help` (lệnh lạ, hay `/search` khi chưa có log) nay dựng từng dòng từ bảng lệnh chung `COMMANDS` của `ui/commands/table.ts` (dạng `tên đối số (mô tả)`, thứ tự của palette web), không còn là một chuỗi viết tay; `/inbox mock` và một `/inbox login …` đã đăng nhập kết thúc bằng "Fetch now with /inbox." khi gõ ở VS Code (và ở Telegram, Discord).
- `/clear`, `/new`, `/help` có thể bị chính VS Code giữ lại; chat Copilot mới đã là session mới.
- Thay cho ô tìm và nút sách của web UI (2026-11-17):
  - `/search <text>`: dòng khớp của mọi chat và feature (`UiLog.search`), mỗi dòng kèm tên chat; câu trả lời bắt đầu bằng `/search ` và search bỏ qua note đó, nếu không lần tìm sau sẽ thấy chính câu trả lời trước.
  - `/memory`: tổng quan đồ thị bộ nhớ (số fact theo loại, bao nhiêu fact có file đã đổi, thực thể nhiều fact nhất) cộng link `file:///` tới từng file auto memory, bấm là mở trong editor. Lệnh con: `/memory <file|feature id|topic|#id>` xem fact và liên kết của một thứ; `/memory forget <id> [why]` đóng fact; `/memory keep <id>` giữ lại fact đang chờ thôi đúng; `/memory apply <n>` làm một đề xuất của routine dọn bộ nhớ; `/memory rm <id|file.md>` xoá fact hoặc file; `/memory export` ghi vault Obsidian vào `<project>/vault` (không có trên server công ty). Xem "Bộ nhớ của agent" trong [agents.md](agents.md).

## Tool theo nơi gửi request

(2026-11-11, `Toolkit`, `AgentOptions.kit`, `Links`, option `editorKit` của `Orchestrator`, `Lobby`):

- Request từ VS Code → mọi agent nó kích hoạt dùng tool VS Code: developer, và BA/tech-lead/coder/QA của feature mà tin đó mở hoặc trả lời cổng; request từ web (chat web, nút Approve) → built-in của Claude Code.
- `AgentOptions.kit` (áp trong constructor của `Agent`, trước `functions`) đổi từng built-in file tool sang tool VS Code tương ứng (`Toolkit.swap`, giữ phạm vi đọc/ghi: QA chỉ nhận tool đọc) và chuyển chúng sang MCP; tool khác (Agent, và từ 2026-12-03 `WebSearch`, `WebFetch` của developer, cả ở Ask mode) giữ nguyên, subagent cũng được đổi.
- **`Links`** (`projects/<slug>/links.json`, sống qua restart): feature → chat sở hữu (chat mở hoặc duyệt nó gần nhất) + cờ editor; một chỗ thay cho `Lobby.mine` và `Orchestrator.editor` cũ.
- Mỗi chat VS Code có một `EditorChat` trong RAM (`Bridge` sống qua mọi request + tool request Agent mode gần nhất mời):
  - lời gọi tool của agent nền đi ra trong bất kỳ response nào đang mở của chat đó có mời tool (lượt mới của chat theo luôn các feature đang chạy của nó);
  - không có response mở thì chờ tới tin kế (tối đa `WAIT`);
  - restart thì lời gọi đang treo mất.
- Ask mode (Copilot không gửi tool) = `editor_tools.ASK`: developer chỉ đọc, không mở feature và không trả lời cổng (`domain.ASK_ONLY`); một tin Ask trong chat đang Agent không đổi tool của feature. `/approve` và `/reject` vẫn trả lời phiếu `tool` và Approve phiếu `change` của chính chat (Ask mode giữ `Agent`, nên với `/settings approval exec` hay `always-ask` mỗi lần sinh subagent là một phiếu `tool` và hộp chọn không có để bấm); Reject một phiếu `change` bị từ chối bằng `ASK_ONLY` (nó trả file về rồi mở lượt "làm lại" mà bộ tool chỉ đọc không ghi được: phiếu và file giữ nguyên, không có lượt nào); việc trả lời một cổng của feature cũng bị từ chối bằng `ASK_ONLY`.
- `LUXEBOTS_EDITOR_TOOLS=native` tắt cả cơ chế (đọc một lần lúc khởi động).
- `EditorEndpoint` chỉ biết `EditorHost = { projects, loggedIn, nothing }` và một option `{ tools }`; `newTurn` gọi `admit` (tin có chữ, không lộ bí mật, đã đăng nhập: không thì trả lỗi 400/409), `chatOf` (`EditorChat` của chat, và tool request mời), `startJobs` (dòng `human`, lệnh hoặc lượt developer), `watched` (các feature chat đang chạy, để `Lines` đi theo) và `reply` (stream hay một khối). Các hàm đọc tin của editor (`lastUserText`, `editorCwd`, `chatId`, `environment`, `editorContext`, `images`, kiểu `EditorMessage`) nằm ở `ui/editor/messages.ts`; `tools` có kiểu `ToolDef` (`ui/editor/tools.ts`).
- Web UI có thẻ chạy agent (`FeatureRun.tsx`, kiểu omp) cho feature có `chat` là chat đang mở.
- Probe `last_request.json` đã gỡ (2026-11-15); `chat_id` vẫn băm câu mở đầu.
