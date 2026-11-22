# Connections: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Telegram và Discord được nối, quản lý và cho phép người dùng từ một bảng Connections trên web UI, vẫn giữ lệnh `/telegram`, `/discord`; người lạ thành yêu cầu chờ Allow.

**Architecture:** `ChatBridge` giữ thêm yêu cầu và tên người dùng, trả `status()` có cấu trúc, và có hai lệnh con mới. Server mở `GET/POST /api/connections` gọi đúng `status()` và `command()` đó, rồi đẩy tin `connections` khi danh sách đổi. Web UI có bảng Connections và dòng yêu cầu trong chuông. Đường VS Code chặn lệnh `token`, ở luxebots và hrstcrew.

**Tech Stack:** Node 24, `node:test`, React + Vite (web). hrstcrew: Python 3.12, pytest. Không gói mới.

**Spec:** [2026-11-22-luxebots-connections.md](2026-11-22-luxebots-connections.md). Quy ước code: [2026-11-22-luxebots-porting-rules.md](2026-11-22-luxebots-porting-rules.md) và `CLAUDE.md`.

## Global Constraints

- Không gói ngoài, không `npx` gói chưa cài, không lệnh git đổi trạng thái, không commit (controller commit).
- Không mạng trong test; không chạm `.hrstcrew`, `.luxebots` thật, không đụng server hrstcrew đang chạy (cổng 8765/8766).
- Token không bao giờ nằm trong `status()`, câu trả lời API, log, hay lỗi.
- Code tiếng Anh; `docs/` tiếng Việt; luxebots LF; hrstcrew giữ CRLF của file nó sửa.
- Web UI: không màu tím, một màu nhấn (vàng), phiếu cổng là thứ in đậm duy nhất.

## Review Focus

- **Token lộ:** qua `status()`, câu trả lời API, chat VS Code, hay log. Test ở Task 1 (status), Task 2 (API, VS Code), Task 4 (hrstcrew).
- **Người lạ spam:** một người nhắn nhiều lần hay bị Ignore rồi nhắn lại không được thành nhiều yêu cầu hay nhiều câu trả lời; tối đa 20 yêu cầu. Test ở Task 1.
- **Allow từ yêu cầu:** tên giữ, yêu cầu mất, lời chào tới đúng chat; Telegram id là số, Discord id là chuỗi, mà API luôn dùng chuỗi. Test ở Task 1 và Task 2.
- **Tin `connections` không rò vào transcript hay log,** kể cả transcript Telegram, Discord, VS Code. Test ở Task 2 (server), Task 3 (UI bỏ qua nó).
- **Hành vi cũ không đổi:** lệnh cũ, phiếu cổng, lượt chat. Test hiện có vẫn xanh; test nào đổi chỉ vì câu trả lời người lạ hay câu `/discord token` mới thì sửa assert theo spec.

---

### Task 1: yêu cầu, tên, status và hai lệnh con trong ChatBridge

**Files:** Modify `src/ui/chat_bridge.ts`, `src/ui/telegram_chat.ts`, `src/ui/discord_chat.ts`, `src/ui/commands.ts` (dòng HELP của `/telegram`, `/discord`), `docs/architecture/chat-apps.md` (mục Telegram và Discord: yêu cầu, Allow/Ignore, lệnh mới); create `tests/connections.test.ts`; sửa test hiện có chỉ ở chỗ spec đổi câu chữ (`tests/telegram.t20.test.ts`, `tests/discord_chat.test.ts`, …).

**Interfaces — Produces (Task 2 và Task 3 dựng trên đây, giữ đúng tên):**
```ts
export interface Person { id: string; name: string }
export interface Request extends Person { text: string; at: number; chat: string }
export interface Status {
  app: string; connected: boolean; name: string; link: string; on: boolean; reports: boolean;
  error: string; allow: Person[]; requests: { id: string; name: string; text: string; at: number }[];
}
// Config<Id> thêm: link: string; names: Record<string, string>; requests: Request[]
// Hub thêm: changed: () => void   // gọi khi requests, allow hoặc names đổi, và sau mỗi lệnh đổi config
// Incoming<Id> thêm: who: string  // tên hiện của người gửi
// ChatBridge: status(): Status; command(arg) thêm "ignore <id>" và "disconnect"
// hook: connect(token): Promise<{ name: string; link: string }>; drop(): void (quên client)
```
- Telegram `link` là `https://t.me/<name>`. Một config cũ có `name` mà chưa có `link` thì điền lúc khởi tạo.
- Discord `link` là link mời từ `GET /applications/@me`, hoặc `""`. Câu trả lời `/discord token` vẫn có link và các bước như hiện nay.
- Hành vi như mục "Người lạ thành yêu cầu" và "Lệnh" của spec. Lời chào khi Allow đi qua `sendText`; lỗi gửi thì ghi `error`, không ném.

- [ ] Test đỏ trong `tests/connections.test.ts`, phủ mục "Kiểm" của spec phần bridge, cho cả Telegram và Discord (fake client như các test hiện có).
- [ ] Viết code. - [ ] Xanh: file mới và mọi test Telegram/Discord/commands; `npm run check`; lint/fmt file của mình.
- [ ] Báo cáo (bảng interface ở đầu; test cũ nào đổi assert và vì sao).

### Task 2: API Connections, tin `connections`, chặn token ở VS Code

**Files:** Modify `src/ui/server.ts`, `docs/architecture/vscode.md` (chặn `token`), `docs/architecture/chat-apps.md` (mục API ngắn); create `tests/connections_api.test.ts`.

**Interfaces — Consumes:** Task 1 (`status()`, `command()`, `Hub.changed`). **Produces:** `GET /api/connections`, `POST /api/connections/:app {command}` → `{reply, status}`; tin SSE `{type: "connections", feature_id: ""}`, không lưu (thêm vào danh sách "live" của `WebHumanChannel.push`).
- `chatHub.changed` đẩy tin đó lên `current("").channel`.
- 404 trên company server (cả hai route), và khi `<app>` lạ. Body thiếu `command` (không phải chuỗi) thì 400.
- Route dùng `authed` như các route khác.
- VS Code: lời người dùng có từ đầu là `/telegram` hoặc `/discord` và từ thứ hai là `token` thì trả 400 với câu của spec, trước mọi việc khác (như `/login`).

- [ ] Test đỏ:
  - GET trả hai status, không có token;
  - POST `allow`/`token` chạy, trả `reply` và `status` mới;
  - 404 company server và app lạ, 400 body sai;
  - tin `connections` tới subscriber mà không vào `UiLog`;
  - Lines của VS Code/Telegram không in gì cho nó;
  - VS Code từ chối `token` và không chạy lệnh.
- [ ] Viết. - [ ] Xanh; `npm run check`; lint/fmt file của mình. - [ ] Báo cáo.

### Task 3: bảng Connections và chuông

**Files:** Create `web/src/Connections.tsx`; modify `web/src/App.tsx`, `web/src/Bell.tsx`, `web/src/Composer.tsx` (gợi ý), `web/src/types.ts` (kiểu `Status`), `web/src/app.css`, `docs/architecture/web-ui.md`.

**Interfaces — Consumes:** API của Task 2 (đúng hình ở spec mục "API cho web UI"); có thể code trước khi server xong.
- Hành vi như mục "Bảng Connections" của spec:
  - App giữ dữ liệu `/api/connections`, mở hoặc đóng bảng, chuyển yêu cầu cho Bell;
  - tin `{type: "connections"}` trên stream làm App tải lại và không đi vào transcript nào;
  - 404 thì ẩn nút.
- Ô token `type="password"`, `autocomplete="off"`, xoá sau khi gửi. Không lưu gì vào `localStorage`.

- [ ] Viết. - [ ] `npm run build` và `node src/office/director.check.ts` trong `web/` xanh. - [ ] Báo cáo (không chạy server; controller kiểm bằng trình duyệt).

### Task 4: hrstcrew chặn token Telegram ở VS Code

**Files (repo `D:/Work/hrst-ai-multi-agent-coding`):** Modify `hrstcrew/ui/server.py` (điều kiện chặn cạnh `/login`, `/code`) và test VS Code tương ứng trong `tests/`; một dòng trong `docs/architecture/vscode.md` (tiếng Việt).
- Lời người dùng có từ đầu `/telegram` và từ thứ hai `token` thì trả 400 "hrstcrew: /login, /code, bot tokens and keys go in the web UI, not the editor" (hoặc câu cũ mở rộng như vậy), không chạy lệnh.
- Giữ CRLF của từng file sửa. Không chạm `tests/test_workspace_count.py`, `.hrstcrew/`, server đang chạy.

- [ ] Test đỏ. - [ ] Sửa. - [ ] `.venv/Scripts/python.exe -m pytest -q <file test> -p no:cacheprovider`, `ruff format` và `ruff check` trên file đã sửa. - [ ] Báo cáo.
