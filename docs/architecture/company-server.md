# Chế độ server công ty

Nhiều người dùng một server: khoá cá nhân, project theo (người, workspace), web UI theo người dùng.
Quay lại [core.md](core.md).
Sơ đồ: [runtime](../diagrams/runtime.html), [state-on-disk](../diagrams/state-on-disk.html).

## Chế độ server công ty, bước 1

(2026-11-12; `core/users.ts`, `cli.ts` (`compose`), `ui/{server,projects,http}.ts`, `ui/editor/tools.ts`, `brains/brain.ts`):
`luxebots serve [--port]` chạy cho nhiều người, vẫn nghe `127.0.0.1` (đứng sau reverse proxy).
Bản cá nhân `luxebots` không đổi hành vi.

1. **Khoá cá nhân** (`Users`, `<home>/users.json`):
   - `luxebots user add <tên> [--admin]` in khoá `hc_…` một lần, chỉ lưu SHA-256;
   - `user add` lại = đổi khoá, `user remove` = thu hồi, có hiệu lực ngay (file đọc mỗi request).
   - Mọi route `/api/*` và `/v1/chat/completions` cần `Authorization: Bearer <khoá>` (`authed(users, routes)` của `ui/http.ts`), sai → 401; `/` và `/assets` để mở.
2. **Project theo (người, workspace)** (`Projects.for`):
   - workspace lấy nguyên văn từ prompt của VS Code (`editorCwd(remote=True)`, không kiểm tra đĩa server);
   - state ở `<home>/users/<tên>/projects/<slug>/`, thư mục làm việc của `claude` là `…/cwd` luôn trống;
   - biến "project đang mở" thành theo từng người (`Projects.active`, qua `Projects.current(user)` và `use(p)`).
   - Chat id băm cả đường dẫn `cwd` nên hai người cùng tên workspace, cùng câu mở đầu không chung chat; kết quả tool chỉ được nhận từ đúng chủ lượt (khác → 410).
3. **Không tool nào chạm đĩa server**:
   - `new ClaudeBrain({ disk: false })` đưa Read/Write/Edit/MultiEdit/NotebookEdit/Glob/Grep/Bash vào `disallowedTools` cho mọi lượt (chặn cuối, đã đo: main agent, subagent tự định nghĩa và `general-purpose` đều "No such tool available"); từ 2026-12-03 cả `WebFetch`, vì trang được tải từ server (`WebSearch` chạy ở phía nhà cung cấp model nên vẫn dùng được);
   - phía trên, server luôn dùng mode `mcp`, và khi editor không cho mượn gì (Ask mode, web, request không stream, chat chưa thấy sau restart) agent nhận `NO_TOOLS` (bỏ hết built-in file/shell, `readonly` nên không mở feature hay trả lời cổng bằng lệnh).
4. **Ghi chú workspace** (`Toolkit.note`, `remoteNote`, `AgentOptions.kit`): nối vào system prompt của mọi agent và subagent:
   - gốc workspace,
   - khối `<environment_info>` của Copilot (OS, shell; thiếu thì đoán theo dạng đường dẫn),
   - "thư mục của process là thư mục trống trên server",
   - "đọc `CLAUDE.md` trước khi sửa".
5. **Lệnh admin** (`commands.ADMIN`): `/login`, `/code`, `/logout`, `/status`, `/settings`, `/agents` chỉ người có `--admin`. Quyền của từng khu Settings suy ra từ đó (khu có lệnh trong `ADMIN` thì 403 với người khác), không khai lần hai.
6. Nút duyệt cổng trên web giữ feature ở tool của chat VS Code đã mở nó (server không có built-in để lùi về).
7. Các rào của bản cá nhân (2026-12-03) ở đây: project luôn được tin (`Trust` không có file: repo nằm ở máy người dùng, server không đọc `CLAUDE.md` hay `checks.toml` nào), nên `/trust` không đổi gì; luật `Host` chỉ áp cho bản cá nhân, server công ty đứng sau reverse proxy với tên riêng và mọi route cần khoá; home vẫn được niêm (`sealHome`) lúc `serve` khởi động.

Probe `last_request.json` tắt ở chế độ server.

Chưa làm (bước 2-5 của spec): hạn mức chi phí, trần số lượt, đăng nhập web UI, triển khai, thử từ máy thứ hai.

## Chế độ server công ty, bước 3: web UI theo người dùng

(2026-11-13, `ui/server.ts`, `web/src/{main,Login,TopBar}.tsx`, `orchestrator/service.ts`):

1. **Đăng nhập web**:
   - `authed` nhận khoá từ header Bearer hoặc cookie `luxebots_key`;
   - `POST /api/session {key}` đặt cookie (HttpOnly, SameSite=Strict, Secure khi request là HTTPS, 30 ngày), `DELETE /api/session` xoá; cookie vì `EventSource` của trình duyệt không gửi được header.
   - `main.tsx` gọi `/api/status` một lần mỗi lần tải trang: 401 → `Login`, còn lại → `App` nhận luôn body đó (bản cá nhân không bao giờ 401); `App` và `useFeed` không gọi lại.
   - `/api/status` thêm `user`, `admin`; `TopBar` hiện tên và nút Sign out khi `user` khác rỗng, picker ẩn khi chưa có workspace.
2. **Project đang xem theo người** (`Projects.current(user)`):
   - lần đầu sau restart là workspace có `events.db` sửa gần nhất của người đó;
   - request editor không nêu workspace cũng dùng project này (bản cá nhân: project mặc định `workspaces/` như cũ).
3. **`Orchestrator.remote`** (option của constructor, `buildProject` bật cho mọi project có `owner`, thay cách vá riêng ở nút web của bước 1):
   - `decide` không đổi `Links`, nên feature giữ chat VS Code đã mở nó dù cổng được trả lời ở phiếu web, `/approve`/`/reject` hay câu chữ gõ trong web;
   - `Lobby` và `Commands.gate` vì vậy chỉ còn chặn `readonly` khi mở feature mới (hoặc khi không `remote`).
4. `/status` vào `commands.ADMIN` (in thư mục server và tài khoản của key).

Đã thử bằng trình duyệt trên server tạm: sai khoá, đúng khoá, cookie HttpOnly/Strict không đọc được từ `document.cookie`, lệnh gõ ở web trả lời qua SSE, Sign out.

Chưa làm: bước 2 (hạn mức, trần số lượt), 4 (triển khai), 5 (thử từ máy thứ hai).
