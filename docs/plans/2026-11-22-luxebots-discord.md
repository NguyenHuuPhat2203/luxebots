# Discord làm ô chat

Ngày: 2026-11-22. Trạng thái: **đã code xong, chưa chạy với bot thật.** Người dùng bỏ điều kiện "chờ Telegram xong". Thêm so với spec, sau review cuối: `/discord token` trả link mời bot vào server (DM chỉ mở được khi hai bên chung một server); click nút được trả lời ngay, không chờ sau tin đang xử lý. Mô tả đúng với code nằm ở `docs/architecture/chat-apps.md`.

## Mục tiêu

Người dùng nhắn riêng (DM) cho bot Discord như với Telegram: gõ yêu cầu, xem trả lời hiện dần, lái developer đang làm, gửi ảnh, chạy lệnh `/`, duyệt cổng bằng nút, nhận phiếu cổng, việc của feature, digest inbox và báo cáo routine như thông báo.

Chỉ bản cá nhân. Chỉ DM: không kênh server, không thread, không lệnh slash đăng ký với Discord (lệnh `/` gõ như chữ, như Telegram).

## Không làm

- Kênh trên server Discord, @nhắc bot, thread: người dùng chọn chỉ DM.
- Thư viện ngoài (`discord.js`…): Node 24 có `WebSocket` và `fetch`.
- Quyền đặc biệt Message Content: DM gửi cho bot đọc được nội dung không cần quyền này.

## Cấu hình

`<home>/discord.json`: `token`, `name`, `on`, `allow` (user id Discord dạng chuỗi, vì snowflake vượt số an toàn của JS), `reports`. Lệnh `/discord`, chỉ gõ được ở web UI hoặc VS Code:
- `/discord`: bot nào, bật hay tắt, ai được dùng, lỗi gần nhất.
- `/discord token <token>`: kiểm bằng `GET /users/@me`, lưu, bật. Không bao giờ echo token.
- `/discord allow <user id>` / `deny <user id>`, `/discord on|off`, `/discord reports on|off`.

Người lạ nhắn tới: bot trả một lần (mỗi lần chạy server) id của họ và câu "chủ server gõ `/discord allow <id>`".

## Kết nối

- **Gateway** `wss://gateway.discord.gg/?v=10&encoding=json`, intent `DIRECT_MESSAGES` (1 << 12):
  - HELLO thì heartbeat theo `heartbeat_interval` (lần đầu có jitter), không nhận ACK thì nối lại;
  - IDENTIFY lần đầu, RESUME (`resume_gateway_url`, `session_id`, `seq`) khi nối lại;
  - op 7 nối lại, op 9 nối lại (resume nếu được);
  - đóng với 4004 (token sai) thì dừng và ghi lỗi tới khi có token mới; lỗi khác thử lại có độ chờ tăng dần.
- **REST** `https://discord.com/api/v10`, header `Authorization: Bot <token>`; 429 thì chờ `retry_after` rồi thử lại một lần; lỗi thành `OSError` không chứa token.
- Gửi tin: `allowed_mentions: { parse: [] }` (không ping ai); tối đa 2000 ký tự, cắt ở xuống dòng; markdown để nguyên (Discord tự hiện).

## Chat

- Mỗi DM channel là một chat lobby `discord:<channel_id>`. `chat_source` trả `"discord"`; web UI liệt kê như chat thường.
- Project: project đang active (như Telegram), `/repo [n]` đổi.
- Tin chữ của người được phép: như Telegram (`human` vào log, `Lobby.tell` khi developer đang làm, không thì `Lobby.say`). Ảnh: attachment có `content_type` `image/*`, tải bằng `fetch`, thành `Image`.
- `/login`, `/code`, `/logout`, `/telegram`, `/discord` bị từ chối. `/start` không có ở Discord; `/help` như lệnh khác. `/stop` huỷ lượt.

## Gửi

- Phần không phụ thuộc kênh dùng chung với Telegram (`src/ui/chat_bridge.ts`): định tuyến message của mọi project tới chat (feature theo `orch.links`, report tới mọi user được phép), `_Lines`, hộp gửi xả mỗi giây, phiếu cổng, chờ lý do Reject, `/repo`, `/stop`, người lạ, lệnh bị từ chối, lệnh cấu hình.
- Lượt đang chạy: gửi một tin "đang làm" có nút **Stop**, sửa nó (PATCH) tối đa mỗi 1,5 giây với phần cuối đang viết; hết lượt thì sửa thành nội dung cuối, bỏ nút, phần dài hơn gửi thành tin mới. Bấm Stop: huỷ lượt như `/stop`.
- Phiếu cổng: tin có nút **Approve** (xanh) và **Reject** (đỏ). Approve: `orch.decide` đúng (gate, task), nút biến mất. Reject: Discord mở một modal "What should change?" (ô nhập dài); gửi modal là từ chối với lý do đó. Phiếu từ trước khi khởi động lại: "dùng /approve".
- Digest và báo cáo: tới DM của từng user được phép (mở DM bằng `POST /users/@me/channels`), tắt bằng `/discord reports off`.

## Mã

- `src/discord.ts` (tầng 1, cạnh `telegram`): `Rest` (gọi API, tải file), `Gateway` (vòng kết nối, heartbeat, resume; nhận `WebSocket` qua tham số để test), `pieces` 2000.
- `src/ui/chat_bridge.ts`: phần chung tách từ `telegram_chat.ts`; `TelegramChat` dựng trên nó, hành vi không đổi.
- `src/ui/discord_chat.ts`: `DiscordChat` dựng trên `chat_bridge`; nối vào `ui/server.ts` như Telegram; `/discord` trong `ui/commands.ts`.

## Kiểm

- Test với Gateway và REST giả, không mạng: IDENTIFY đúng intent, heartbeat, resume sau khi rớt, 4004 dừng; DM thành lượt lobby và tin được sửa dần rồi chốt; người lạ; lệnh bị từ chối; Approve; Reject qua modal; Stop; report tới DM; token không lọt vào lỗi; cắt 2000.
- Test Telegram hiện có vẫn xanh sau khi tách phần chung.
- Chạy thật khi người dùng đưa token bot.
