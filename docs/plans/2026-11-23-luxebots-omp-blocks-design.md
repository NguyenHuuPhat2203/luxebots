# Thiết kế: khung chat hiện việc của agent như TUI của omp

Ngày: 2026-11-23. Repo: luxebots, gốc `06d63a6` (sau kế hoạch khung chat `docs/plans/2026-11-23-luxebots-chat-ui-plan.md`).

Chủ repo muốn web chat hiện việc của agent như giao diện terminal (TUI) của oh-my-pi (omp):
- mỗi lời gọi tool là một khối riêng, mỗi loại tool một dáng;
- giao việc cho subagent hiện thành một khối, subagent đang chạy có bảng;
- job chạy nền có dòng trạng thái và vài dòng widget (`tests passed 0/0`, `TS errors 0 · …`);
- thinking hiện chữ nghiêng.

## Chủ repo đã chọn (form 2026-11-23)

1. **Bố cục omp:** mỗi tool một khối, luôn hiện, thân bị cắt ở một số dòng, Ctrl+O mở hết. Bỏ dòng "Worked for" kiểu Orca.
2. **Khung kiểu TUI, ký hiệu ASCII** như omp của chủ repo (preset `ascii`): `[+] [-] [~] [ ] [!] [#] [i]`, cây `|-` `'-`, phân cách ` - `, thanh khung `+--- … ---+`.
3. **Subagent:**
   - khối Task trong chat (các lời gọi Agent liền nhau gộp một khối, mỗi subagent một hàng);
   - bảng job phía trên ô soạn tin, thay dải "N running";
   - bảng Agents đầy đủ, mở từ bảng job.
4. **Widget dựng sẵn** cho các CLI hay dùng: node --test / npm test, pytest, tsc, biome / ruff / eslint, vite build. Không gọi model.
5. **Thinking:** chữ nghiêng xám khi đang nghĩ; xong thì gập thành `Thought for Ns ›`.
6. Làm luôn, không chờ duyệt thiết kế.

## Nguồn tham khảo

- Mã omp `github.com/can1357/oh-my-pi` tại `31ffee5` (MIT). Renderer TUI ở `packages/tui/src/tools/*`, `chat/*`, `overlays/*`. Bản web của chính omp ở `packages/collab-web/src/tool-render/*`. Ta chỉ đọc để lấy quy tắc, không chép mã.
- `omp gallery -w 100` (omp v19.1.0 của chủ repo, preset ascii): mọi khối tool ở 4 trạng thái (đang nhận tham số, đang chạy, xong, lỗi), cả bản mở rộng.
- `omp --export` một phiên subagent thật: trình xem web của omp (thẻ read, bash, edit, grep).
- Bốn báo cáo nghiên cứu (khối tool, subagent và job, bản web của omp, dữ liệu luxebots còn thiếu) cùng ảnh và gallery nằm trong `.superpowers/sdd/2026-11-23-luxebots-omp-blocks-plan/refs/`.

## Điều đã học từ omp

- **Gộp lời gọi với kết quả.** Một khối cho mỗi `call`, gồm tham số, kết quả và trạng thái.
- **Có khung:** bash, edit, write, read một file, todo, web search, fetch, task. **Không khung** (dòng cây gọn): grep, glob, nhiều read liền nhau (`Read (N)`), proc, các tool lạ.
- **Thanh trên** là `<ký hiệu> <tên>: <đích> - <meta>`. Thanh mục là `Output`, `Sources`. **Thanh dưới** là `t: 184ms/30.0s - [-] 2`. Viền đổi màu theo trạng thái.
- **Thân bị cắt** theo số dòng cố định rồi có dấu `… N more lines [Ctrl+O: Expand]`; Ctrl+O mở mọi khối. Số dòng ở mục "Ngưỡng" của kế hoạch.
- **Khối Task:**
  - mỗi subagent một hàng: `[+] AuthLoader: Load auth middleware [done] - 6 req - 41.9s`;
  - dòng tool đang chạy dưới hàng: `'- Read: path - 7.2s`;
  - 3 dòng kết quả;
  - dòng tổng `[1 succeeded - 6 req - 48.2s]`;
  - tối đa 4 hàng, hàng lỗi giữ chỗ trước.
- **Ảnh của chủ repo là thẻ chờ job của omp:**
  - `[+] FinalReviewUI done - 1m26s` là job đã xong;
  - `[~] [bash] final checks ·… tests passed 0/0 1m28s` là job đang chạy, kèm khối widget.
  Widget của omp do một model nhỏ viết (quy tắc regex và khối meter/stat/stage), rồi chạy cố định không cần model. Ta thay bằng bộ đọc dựng sẵn.

## Giới hạn phía luxebots

- **Output Bash.** Claude Code không truyền output của Bash trong lúc lệnh chạy, chỉ trả khi xong. Vì vậy:
  - Bash của agent: đồng hồ khi chạy, rồi khối Output và dòng widget tóm tắt khi xong;
  - check của harness (luxebots tự chạy process): có tiến độ sống.
- **Shell nền** (`run_in_background`): chỉ có trạng thái và thời gian. Không đọc file output của nó (ngoài phạm vi).
- **Số liệu subagent.** SDK chỉ cho số tool, token và thời gian. Số request và context do server tự đếm từ các message có `parent_tool_use_id`. Không có giá tiền theo subagent.

## Giao diện

### Khối (frame)

- Mọi khối dùng chữ mono (JetBrains Mono); lời agent vẫn là Inter.
- Thanh trên, thanh mục và thanh dưới vẽ bằng chữ: `+--- nhãn ` + gạch nối tới cuối + `+`. Hai cạnh bên là đường 1px cùng màu, nằm thẳng dưới dấu `+`.
- **Màu viền:**
  - đang chạy: `--muted`;
  - xong: `--border2`;
  - lỗi: `--danger`;
  - cảnh báo: `--warning`;
  - bị dừng: `--dim`.
  Vàng vẫn chỉ cho phía người, và không có tím.
- **Ký hiệu:**
  - xong `[+]` (xanh lá), lỗi `[-]` (đỏ), cảnh báo `[!]`, thông tin `[i]`, chờ `[ ]`, bị dừng `[#]`;
  - đang chạy là spinner `[|] [/] [-] [\]`, hoặc `[~]` khi người dùng bật giảm chuyển động;
  - ký hiệu riêng của tool: `$` bash, `~` edit, `+f` write, `[/]` tìm kiếm, `[x]` todo, `web` web search, `>>>` task, `mem` bộ nhớ.
- Dấu cắt `… N more lines [Ctrl+O: Expand]` là nút: bấm thì mở riêng khối đó.
  - Ctrl+O mở hoặc gập mọi khối.
  - Phần server đã cắt khi lưu thì hiện `… N more lines not kept`, không mở thêm được.

### Từng tool

Bảng đầy đủ (thanh trên, thân, thanh dưới, số dòng) nằm ở mục "Khối từng tool" của kế hoạch.

- **Bash:**
  - thanh trên là `description` của lệnh;
  - thân: `$ lệnh`, rồi mục `Output` lấy đuôi 10 dòng;
  - thanh dưới: `t: 1.2s/2m0s - [+]`, kèm dòng widget khi biết CLI.
- **Read:**
  - một file là khung code có cột số dòng, 12 dòng;
  - nhiều read liền nhau là cây `* Read (N)`.
- **Edit/Write:** diff 40 dòng, hoặc 6 dòng đầu của file mới.
- **Grep/Glob:** dòng cây gọn, 6 hoặc 8 hàng.
- **Todo, Web Search, Fetch, Task, proc, bộ nhớ của harness:** theo omp.
- **Tool lạ (MCP):** tên, một dòng tham số, 4 dòng kết quả.

### Thinking

- Đang nghĩ: chữ nghiêng xám chạy theo luồng.
- Nghĩ xong: một dòng `Thought for 12s ›`; bấm để đọc.
- Bản bị nhà cung cấp ẩn: `Thought (redacted)`.

### Bảng job (thay dải "N running")

Phía trên ô soạn tin, tối đa 8 hàng:

```
[~] [agent] review: Review the export - 14 tools - 0:41
    '- Read: web/src/export.ts - 3s
[~] [check] tests - tests passed 312 - 1:28
    tests passed ████████░░░░ 312/?
    fail 0 - skipped 1
    ✔ test_agents_use_the_tools...
[+] [flow] F12 business-analyst done - 1m26s
```

- Các loại job:
  - `[agent]`: subagent của lượt;
  - `[bash]`: shell nền;
  - `[flow]`: agent của feature;
  - `[check]`: check của harness.
- Hàng đã xong còn lại 60 giây. Bấm hàng thì nhảy tới khối của nó.
- Nút `Agents` mở bảng Agents.

### Bảng Agents

- Bảng gồm các cột: trạng thái, agent, loại, việc đang làm, tools, req, tok, ctx, thời gian.
- Có lead của chat, mọi subagent của chat và agent của các feature thuộc chat.
- Hàng đang chạy lên trước. Bấm hàng thì nhảy tới khối.

## Dữ liệu server (chi tiết ở hợp đồng C1, C2 của kế hoạch)

- **`tool_result`:**
  - giữ 40 dòng hoặc 8 KB, thay cho 400 ký tự (đuôi cho Bash, đầu cho tool khác);
  - Read giữ nội dung file, không kèm số dòng;
  - thêm các trường có cấu trúc của SDK (dòng của Read, số khớp của Grep/Glob, mã HTTP của Fetch, nguồn của Web Search, số liệu của Agent, cờ của Bash);
  - thêm thời gian gọi đo ở server.
- **`diff`:** có `call`; cắt 200 dòng hoặc 16 KB; `input` chỉ còn `{file, add, del, create}` (bỏ cả bản file gốc).
- **Thinking:** `delta` sống và `text` lưu (`input.thinking`).
- **Subagent:**
  - `task_progress.summary`, `task_type`, `task_updated` (killed, paused);
  - số request và context mỗi subagent do server đếm.
- **Widget:** module mới `src/widgets.ts`, thuần, đọc output thành `JobView` (meter, stats, stage).
  - Bash xong: `input.view`.
  - Check của harness: tin `job` sống mỗi giây, và `GET /api/jobs`.

## Hành vi đổi

- Web:
  - bỏ "Worked for";
  - AgentCard thành khối Task;
  - dải "N running" thành bảng job.
- Chat app (Telegram, Discord) vẫn chỉ thấy kết quả tool cắt ở 400 ký tự.
- Check của harness báo tiến độ sống cho web.

## Ngoài phạm vi

- Widget do model viết; đọc file output của shell nền.
- Giá tiền theo subagent; cây agent theo cha (tree view của omp).
- Tô màu cú pháp code (không thêm thư viện).
- Bản Unicode của ký hiệu (chủ repo chọn ASCII).
