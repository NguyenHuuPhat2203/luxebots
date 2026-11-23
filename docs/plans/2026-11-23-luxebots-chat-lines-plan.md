# Dòng tool của VS Code và app chat giống đầu khối của web: plan

Ngày: 2026-11-23. Làm sau Slack hai chiều (`docs/plans/2026-11-23-luxebots-slack-chat-plan.md`), vì cùng chạm `Lines` và các test của app chat.

## Ý định

Chủ repo hỏi giao diện mới của web có đồng bộ được cho VS Code, Telegram, Slack, Discord không, và đã chọn (2026-11-23) phần làm được: dòng của mỗi tool trong VS Code và app chat giống phần đầu khối của web (dấu trạng thái, con số chính, thời gian), subagent một dòng giống một hàng của khối Task. Không đồng bộ nguyên giao diện (khung tự cập nhật, gập mở, bảng job): các bề mặt này chỉ nhận chữ markdown.

Hiện nay (`src/ui/lines.ts`): lúc developer gọi tool, `Lines` in `` `⌁ Read <tóm tắt>` ``, không bao giờ in kết quả; agent của feature in `▸ **role** · fid` lúc đầu và `✓ role · fid · 3 tools · $0.020 · 5s` lúc xong.

## Quyết định đã chốt

1. **Khi nào in.** Một dòng cho mỗi lệnh gọi tool của developer (dòng `parent` rỗng), in khi tool xong: dòng `tool_result` hay `diff` có `call` khớp. Lúc `tool_use` chỉ ghi nhớ `call → {tool, input}`. Tool VS Code cho mượn trong lượt (`drawn`) vẫn bỏ qua như cũ. Bước của subagent vẫn bỏ qua.
2. **Dạng dòng.** `` `[+] <Tool> <target> - <glance> - <time>` ``: inline code, mỗi dòng một đoạn như bây giờ. Dấu: `[+]` xong, `[-]` lỗi (`is_error`), `[#]` bị dừng (`interrupted`, hay lượt hết khi call chưa có kết quả). Phần trống thì bỏ cùng dấu nối.
3. **target**, theo đúng luật `target()` của `web/src/blocks.ts`:
   - Read, Edit, Write, MultiEdit: `file_path`; NotebookEdit: `notebook_path`.
   - Grep, Glob: `pattern`; WebFetch: `url`; WebSearch: `query`.
   - Bash: `description`, không có thì `command` (một dòng, cắt 80 ký tự).
   - Tool khác: `file_path`, `path`, `url`, `query` hay `pattern`.

   Đường dẫn nằm trong repo viết từ gốc repo (`relativeTo` của `compat.ts`); ngoài repo giữ nguyên. `Lines` nhận thêm `root` (repo của project) từ `ChatBridge` và `editor_chat.ts`.
4. **glance**, từ các trường C1 của `tool_result`/`diff` (`TraceInput` trong `src/wire.ts`):
   - Read: `<lines> lines`; đọc một đoạn (`from_line` > 1 hay `total` > `lines`) thì `lines <a>-<b> of <total>`; ảnh: `image`.
   - Grep: `<matches> matches in <files> files`, không có `matches` thì `<files> files`; `truncated` thêm `+` sau số.
   - Glob: `<files> files` (`+` khi `truncated`).
   - Edit, MultiEdit, Write (dòng `diff`): `+<add> -<del>`; file mới: `new, <add> lines`.
   - Bash: `view.glance` khi bộ đọc CLI có (ví dụ `38 passed`); chạy nền: `in background`; hết giờ: `timed out`; lỗi: `exit <exit_code>`, không có thì `exit_note`, không có nữa thì `failed`.
   - WebFetch: `<http_status>` và cỡ (`fmtBytes` của web); WebSearch: `<n> results`.
   - TodoWrite: `<xong>/<tổng> done` từ `todos` của `tool_use`.
   - Tool khác (MCP, tool của harness): chỉ dấu, tên, target và thời gian.
   - Dòng lỗi thêm câu đầu của chữ lỗi (một dòng, cắt 80 ký tự) sau glance.
5. **Subagent.** Lệnh `Agent` của developer in như một hàng của khối Task: `` `[+] <subagent_type>: <description> - <tool_uses> tools - <total_tokens> tok - <time>` `` (số token viết như `fmtTok` của web: `32.1K`). Agent chạy nền (`async` của kết quả) in `` `[/] <subagent_type>: <description> - in background` `` lúc trả về, rồi dòng xong khi dòng `task` kết thúc của call đó tới (`completed` → `[+]`, `failed` → `[-]`, `killed`/`stopped` → `[#]`).
6. **Thời gian.** `duration_ms` của kết quả, viết đúng như `fmtDur` của web (`184ms`, `1.2s`, `1m28s`). Bản server nằm cạnh `Lines`. Một test so hai bản trên một dãy giá trị (như test so hằng số server với web), để chúng không lệch nhau. `fmtTok` và `fmtBytes` cũng vậy nếu server cần.
7. **Lượt hết.** Call của developer chưa có kết quả khi dòng `result` của lượt tới thì in `` `[#] <Tool> <target>` ``.
8. **Agent của feature.** Dòng bắt đầu `` `[/] <role> <fid>` ``; dòng xong `` `[+] <role> <fid> - <tools> tools - $<cost> - <time>` `` (`[-]` khi lỗi). Thay `▸ **role** · fid` và `✓ role · fid · …`. Phiếu cổng giữ nguyên.
9. **Không đổi.** Chữ của developer (delta, text), dòng cuối lượt (`result`: `_role · <costLine>_`), suy nghĩ (vẫn không in), phiếu cổng, `notify`.

## Task 1: dòng tool kiểu đầu khối

- [ ] `src/ui/lines.ts` theo các mục 1 đến 9; `ChatBridge` và `editor_chat.ts` truyền `root` vào `Lines`.
- [ ] Test trong `tests/lines.test.ts` cho mỗi tool ở mục 4, subagent thường và chạy nền, lỗi, call bị dừng, tool `drawn`, agent của feature, đường dẫn tương đối; test so `fmtDur` (và `fmtTok`, `fmtBytes` nếu dùng) của server với của web. Sửa test của app chat và VS Code đang ghim dạng `⌁` cũ.
- [ ] Docs tiếng Việt có dấu: dòng `tool_use -> ⌁ Read x` của `docs/architecture/vscode.md`, mục "Gửi" của Telegram, Discord và Slack trong `docs/architecture/chat-apps.md`, một gạch đầu dòng trong danh sách khác hrstcrew của `docs/architecture/core.md`.

**Acceptance:** `npm run check` sạch; Biome sạch; các test `lines`, app chat, VS Code (`ui*`, `editor*`), `layers` xanh; docs khớp mã.
