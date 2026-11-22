# Discord: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** DM với bot Discord là một chat lobby của luxebots, như Telegram.

**Architecture:** Tách phần không phụ thuộc kênh của `telegram_chat.ts` thành `chat_bridge.ts` (Template Method: lớp chung giữ định tuyến, hộp gửi, phiếu cổng; lớp con lo vận chuyển). Thêm `discord.ts` (REST bằng `fetch`, Gateway bằng `WebSocket` có sẵn) và `discord_chat.ts` dựng trên phần chung.

**Tech Stack:** Node 24 (`WebSocket`, `fetch`, `node:test`), Discord API v10. Không gói mới.

**Spec:** [2026-11-22-luxebots-discord.md](2026-11-22-luxebots-discord.md). Quy ước code: [2026-11-22-luxebots-porting-rules.md](2026-11-22-luxebots-porting-rules.md) (R2–R21 vẫn áp dụng: tên, lỗi `OSError`, huỷ bằng `AbortSignal` và `abort()` không đối số, test `node:test`).

## Global Constraints

- Không gói ngoài, không `npx`, không lệnh git đổi trạng thái, không commit (controller commit).
- Không mạng trong test: Gateway và REST giả.
- Token bot không bao giờ nằm trong thông báo lỗi, log hay câu trả lời.
- Chỉ DM (channel type 1); tin từ server Discord bị bỏ qua.
- Snowflake là chuỗi, không bao giờ đổi sang `number`.
- Code tiếng Anh; `docs/` tiếng Việt; LF.

## Review Focus

- **Gateway rớt kết nối:** mất mạng, Discord đóng kết nối, op 7/9. Người dùng chờ bot tự nối lại (resume nếu được), không lượt nào bị mất hay lặp. Test ở Task 2.
- **Token sai:** đóng 4004 thì dừng thử lại và `/discord` báo lỗi, không lặp vô tận. Test ở Task 2.
- **Rate limit 429:** sửa tin quá nhanh. Chờ `retry_after` rồi gửi tiếp, không bỏ nội dung. Test ở Task 2 (REST) và Task 3 (sửa tin không quá mỗi 1,5 giây).
- **Hành vi Telegram không đổi sau khi tách:** mọi test Telegram hiện có xanh, không sửa assert. Test ở Task 1.
- **Tắt server:** đóng websocket, không treo, không để timer. Test ở Task 3.

---

### Task 1: tách phần chung của Telegram

**Files:** Create `src/ui/chat_bridge.ts`; modify `src/ui/telegram_chat.ts`. Tests: `tests/telegram.t20.test.ts` không đổi assert (chỉ đổi import nếu tên chuyển chỗ).

**Interfaces — Produces:** `abstract class ChatBridge` (đặt tên method rõ, liệt kê đủ trong báo cáo vì Task 3 dựng trên nó) giữ:
- `Config` (token, name, on, allow, reports) với `allow` kiểu chuỗi do lớp con quy định; đọc/ghi file cấu hình theo tên lớp con đưa vào;
- `Hub` (như hiện tại), `Out` (hộp gửi một chat);
- theo dõi project (`follow`, bơm message, `take`: định tuyến, report tới user được phép, `live`, tách phiếu cổng);
- vòng xả mỗi giây có signal, `flush` chung gọi các hook của lớp con;
- lõi nhận tin: người lạ (một lần), lệnh bị từ chối, `/repo`, `/stop`, chờ lý do Reject, chưa đăng nhập, `tell`/`say`;
- `decide`, `stop`, `repo`, lệnh cấu hình (`token`, `allow`, `deny`, `on`, `off`, `reports`; kiểm token qua hook).

Hook lớp con (tên do task chọn): nhận tin của kênh, gửi chữ, cập nhật/kết thúc tin đang viết, gửi phiếu cổng có nút, hỏi lý do Reject, tải ảnh, khoá chat từ id của kênh, kiểm token, tạo kênh report cho một user.

- [ ] Chạy test Telegram trước khi sửa: ghi số qua.
- [ ] Tách; `TelegramChat extends ChatBridge`.
- [ ] Chạy lại `tests/telegram.t20.test.ts`, `tests/telegram.test.ts`, `tests/ui.t19.test.ts`, `tests/layers.test.ts`: cùng số qua, không sửa assert; `npm run check`, `npm run lint` sạch.
- [ ] Báo cáo (bảng method của `ChatBridge` và hook ở đầu báo cáo).

### Task 2: transport Discord

**Files:** Create `src/discord.ts`, `tests/discord.test.ts`; thêm `discord` vào tầng 1 của `tests/layers.test.ts`.

**Interfaces — Produces:**
```ts
export const API = "https://discord.com/api/v10";
export const GATEWAY = "wss://gateway.discord.gg/?v=10&encoding=json";
export const DIRECT_MESSAGES = 1 << 12;
export const LIMIT = 2000;
export class Rest { constructor(token: string, fetchFn?: typeof fetch); call(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<any>; download(url: string, signal?: AbortSignal): Promise<Uint8Array> }
export class Gateway { constructor(token: string, intents: number, onEvent: (type: string, data: any) => void | Promise<void>, socket?: (url: string) => WebSocketLike); run(signal: AbortSignal): Promise<void>; error: string }
export function pieces(text: string, limit?: number): string[];
```
- `Rest.call`: JSON body, header `Authorization: Bot <token>` và `User-Agent: DiscordBot (luxebots, 1.0)`; 429 thì chờ `retry_after` giây (có signal) rồi thử lại một lần; HTTP lỗi thành `OSError("Discord answered <status> <message>")`; mạng lỗi thành `OSError("Discord unreachable: …")`; không bao giờ có token.
- `Gateway.run`: như mục "Kết nối" của spec; mỗi DISPATCH gọi `onEvent(t, d)`, lỗi trong `onEvent` không làm rớt kết nối; `signal` huỷ thì đóng socket và trả về.
- Tests (WebSocket giả và fetch giả): IDENTIFY có đúng `token`, `intents`, `properties`; heartbeat đúng chu kỳ (giả lập thời gian bằng `interval` nhỏ); rớt rồi RESUME với `session_id` và `seq` cuối; op 9 không resume được thì IDENTIFY lại; 4004 dừng và đặt `error`; 429 chờ rồi thử lại; lỗi không chứa token; `pieces` ≤ 2000 cắt ở xuống dòng.
- [ ] Test đỏ. - [ ] Viết module. - [ ] Xanh, check, lint. - [ ] Báo cáo (bảng export ở đầu).

### Task 3: DiscordChat, nối vào server, lệnh, tài liệu

**Files:** Create `src/ui/discord_chat.ts`, `tests/discord_chat.test.ts`; modify `src/ui/server.ts` (dựng và chạy như Telegram), `src/ui/commands.ts` (`/discord`, HELP), `src/orchestrator/store.ts` (`chatSource` nhận `discord`), `web/src/types.ts` (`source` thêm `"discord"`), `web/src/Composer.tsx` (dòng `/discord`), `docs/architecture/chat-apps.md` (mục Discord, tiếng Việt), `CLAUDE.md` (dòng cho `discord.ts`, `discord_chat.ts`).

**Interfaces — Consumes:** `ChatBridge` và hook của Task 1 (báo cáo Task 1), `Rest`, `Gateway`, `pieces` của Task 2.

**Hành vi:** như mục "Chat" và "Gửi" của spec. Thêm:
- tin đang viết: một tin có nút Stop (`custom_id` `stop`), sửa không quá mỗi 1,5 giây, hết lượt thì sửa thành nội dung cuối và bỏ nút;
- phiếu cổng: nút `a<key>` (style 3) và `r<key>` (style 4); Approve trả interaction type 7 bỏ nút rồi `decide`; Reject trả type 9 (modal `why<key>`, text input style 2, label "What should change?"); MODAL_SUBMIT là từ chối với lý do; key không còn: "This slip is from before a restart: /approve <feature> or /reject <feature> <what to change>.";
- interaction từ user không được phép: trả type 4 ephemeral (`flags: 64`) "not allowed" và bỏ qua;
- report: mở DM bằng `POST /users/@me/channels {recipient_id}`, nhớ trong bộ nhớ.

**Tests:** người được phép nhắn thì thành lượt lobby, tin được sửa rồi chốt; người lạ được báo id một lần; `/login` bị từ chối; phiếu cổng Approve; Reject qua modal và lý do tới tech-lead; Stop huỷ lượt; report tới DM của user được phép; `/discord token` không echo token và từ chối token sai; server tắt thì Gateway đóng không treo.

- [ ] Test đỏ. - [ ] Viết. - [ ] Xanh; chạy cả `npm test`, `npm run check`, `npm run lint`, `web: npm run build`. - [ ] Báo cáo.
