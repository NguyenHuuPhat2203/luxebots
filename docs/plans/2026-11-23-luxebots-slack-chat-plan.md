# Slack hai chiều: chat riêng với bot như Telegram và Discord

Ngày: 2026-11-23. Repo: luxebots, gốc `4a5e7a2`.

## Ý định

Chủ repo muốn Telegram, Slack và Discord là những chỗ giao việc cho agent coding, như web UI và VS Code: nhắn việc ở chat nào thì kết quả về đúng chat đó, hiện kiểu VS Code (chữ chạy, mỗi tool một dòng). Telegram và Discord đã làm vậy (`ChatBridge`, `Lines(box=True)`). Slack hiện chỉ gửi một chiều qua webhook (`src/slack.ts`: bản tóm tắt inbox, báo cáo routine). Việc này thêm Slack hai chiều.

Chủ repo đã chốt (2026-11-23): chỉ nhắn riêng (DM) với bot; không gọi @bot trong kênh; hiện kiểu VS Code.

## Không làm

- Kênh, thread, @mention trong kênh Slack; server công ty (như Telegram, Discord: chỉ bản cá nhân).
- API stream gốc của Slack (`chat.startStream`); tin "đang viết" sửa bằng `chat.update` như Discord.
- Đổi webhook hiện có: `src/slack.ts`, `/inbox slack`, `slack` của routine giữ nguyên.
- Thư viện mới: dùng `fetch` và `WebSocket` có sẵn của Node 24, như `discord.ts`.

## Quyết định đã chốt

1. **File.** `src/slack_bot.ts` là transport, như `src/discord.ts`: lớp `Web` (Web API qua `fetch`, `Authorization: Bearer`, 429 chờ `Retry-After` rồi thử lại một lần, lỗi là `OSError` bằng lời Slack, không bao giờ chứa token) và lớp `Socket` (Socket Mode). `src/ui/slack_chat.ts` là `SlackChat extends ChatBridge<string>`, như `discord_chat.ts`. Thêm `slack_bot` vào `LAYERS` của `tests/layers.test.ts` cùng tầng với `discord`.
2. **Token.** Slack cần hai token: app-level `xapp-…` (scope `connections:write`, cho Socket Mode) và bot `xoxb-…`. `/slack token xapp-… xoxb-…` (thứ tự nào cũng được, thiếu một thì từ chối, nói thiếu cái nào). Lưu cả hai trong trường `token` của `slack.json` (hai từ cách nhau một dấu cách); `SlackChat` tách khi dùng. `connect` kiểm `auth.test` bằng bot token (tên bot = `user`) và `apps.connections.open` bằng app token; lỗi bằng lời Slack, không có token. Link = `https://slack.com/app_redirect?app=<app_id>&team=<team_id>` (`app_id` từ `bots.info?bot=<bot_id>`; gọi lỗi thì link `""`, token vẫn lưu).
3. **Socket Mode** (`docs.slack.dev/apis/events-api/using-socket-mode`): `apps.connections.open` → URL `wss` → `hello`. Mỗi envelope (`events_api`, `slash_commands`, `interactive`) được ack ngay bằng `{envelope_id}` (trước mọi việc chậm: Slack chỉ chờ 3 giây). `disconnect` (`warning`, `refresh_requested`, `link_disabled`) và socket đóng thì mở URL mới; lỗi mạng thì thử lại có giãn cách; `invalid_auth`/`not_authed` thì dừng và ghi lỗi như token sai của Discord (`gateway`/`poll` kind theo chỗ hợp với `ChatBridge`). Seam cho test như `Gateway` của Discord: `socket: (url) => WebSocketLike`, `fetchFn`, thời gian chờ chỉnh được.
4. **Nhận tin.** `events_api` với `event.type === "message"`, `channel_type === "im"`, không có `bot_id`, `subtype` rỗng hoặc `file_share`. Chat là `slack:<channel id>` (DM bắt đầu bằng `D`). Ảnh: `files` png, jpeg, gif, webp, tối đa 5 MB, tải `url_private_download` với bot token (scope `files:read`); caption là chữ.
5. **Lệnh `/`.** Slack giữ mọi tin bắt đầu bằng `/` cho lệnh của Slack, nên lệnh của luxebots đi qua một lệnh Slack khai trong manifest, `/lux`: payload `slash_commands` → `"/" + text` như người đó gõ trong DM `channel_id`. Không phụ thuộc tên lệnh (người dùng đổi manifest vẫn chạy). Gọi ngoài DM (`channel_id` không bắt đầu bằng `D`) thì ack kèm câu riêng (ephemeral) "use /lux in a direct message with the bot", không chạy gì. `/lux` trơn = `/help`.
6. **Gửi.** `chat.postMessage` với `blocks: [{type: "markdown", text}]` và `text` cùng nội dung làm bản dự phòng (thông báo). Markdown block nhận Markdown chuẩn (đậm, nghiêng, code, bảng, danh sách việc), giới hạn 12.000 ký tự mỗi tin, nên không cần đổi sang mrkdwn. `limit` = 3500 ký tự một tin (`split` của lớp cha).
7. **Tin đang viết.** Như Discord: phần cuối chưa xong nằm trong một tin thật có nút **Stop** (khối `actions`, `action_id: "stop"`), sửa bằng `chat.update` tối đa mỗi 1,5 s; `sendText` kế tiếp tiếp quản tin đó (sửa thành chữ ấy, bỏ nút); hết lượt mà không còn gì để gửi thì `writing` sửa tin thành nội dung cuối, bỏ nút. Bấm Stop thì huỷ lượt như `/stop`.
8. **Phiếu cổng.** Tin markdown + nút Approve (`style: "primary"`, `action_id: "a<key>"`) và Reject (`style: "danger"`, `r<key>`). Cùng quy tắc với Discord: Approve sửa tin bỏ nút, chỉ khi sửa được mới `takeSlip` rồi `orch.decide`; Reject mở modal (`views.open` với `trigger_id`, `callback_id: "why<key>"`, ô nhập nhiều dòng "What should change?"); `view_submission` chạy `refused` (bí mật trong lý do thì trả `response_action: "errors"` trên ô nhập, modal ở lại, không decide), không thì sửa tin bỏ nút, `takeSlip`, từ chối với lý do. Người không được phép bấm: `chat.postEphemeral` "not allowed". Phiếu từ trước khi khởi động lại: câu riêng nói dùng `/lux approve <feature>` hay `/lux reject <feature> <what to change>`, bỏ nút.
9. **Báo cáo.** `reportChat(user)`: `conversations.open` (`users=<id>`, scope `im:write`) một lần mỗi user, nhớ trong bộ nhớ.
10. **Người dùng.** `parseUser`: id Slack `U…` hoặc `W…` (chữ hoa và số). Tên người lạ: `users.info` (`real_name`, rồi `display_name`, rồi id; scope `users:read`). Người lạ, allow, deny, ignore, on/off, reports, disconnect: phần chung của `ChatBridge`, không đổi.
11. **Manifest.** `docs/slack-app-manifest.json`: bot user; `app_home.messages_tab_enabled: true`, `messages_tab_read_only_enabled: false`; lệnh `/lux`; scope bot `chat:write`, `im:history`, `im:write`, `users:read`, `files:read`, `commands`; `event_subscriptions.bot_events: ["message.im"]`; `interactivity.is_enabled: true`; `socket_mode_enabled: true`. `noBot` và thẻ Slack ở tab Connections nói các bước: tạo app từ manifest này, cài vào workspace, tạo app-level token có `connections:write`, dán `xapp-… xoxb-…`.
12. **Nối dây** (mục "Thêm một app chat" của `docs/architecture/chat-apps.md`): `new SlackChat(root, hub)` vào `bots` của `realParts` (`cli.ts`); hàng `appRow("slack", …)` trong `COMMANDS`; `"/slack": "connections"` trong `OPENS` (`web/src/types.ts`); `APPS.slack` trong `web/src/Connections.tsx` (các bước, cách tìm bot; ô token nhãn và placeholder đúng hai token: thêm tuỳ chọn theo app nếu thẻ đang cứng `"<label> bot token"`).
13. **Bí mật.** `secretRefusal` từ chối thêm chữ có `xoxb-`, `xoxp-`, `xapp-` ở mọi đường vào trừ web ("Slack tokens go in the web UI (Settings)"), để token Slack không đi qua Telegram, Discord hay Copilot.

## Việc

### Task 1: Slack hai chiều

- [ ] `src/slack_bot.ts` (`Web`, `Socket`) và test `tests/slack_bot.test.ts`: gọi API (ok, lỗi bằng lời Slack, 429, không lộ token); Socket Mode (hello, ack mỗi envelope trước khi xử lý, disconnect mở URL mới, token sai thì dừng) với socket giả.
- [ ] `src/ui/slack_chat.ts` và test `tests/slack_chat.test.ts` (theo mẫu `discord_chat.test.ts`): DM chữ thành lượt lobby; người lạ thành yêu cầu; ảnh; `/lux` thành lệnh, ngoài DM bị từ chối; tin đang viết sửa có giãn cách, Stop huỷ lượt; phiếu Approve, Reject qua modal, bí mật trong lý do, người không được phép, phiếu trước khởi động lại; báo cáo mở DM một lần; token thiếu một nửa bị từ chối.
- [ ] Nối dây theo mục 12, bí mật theo mục 13, manifest theo mục 11.
- [ ] Docs tiếng Việt có dấu: mục `## Slack` trong `docs/architecture/chat-apps.md` (cài, nhận, gửi, phiếu cổng, chưa làm), câu đầu trang và bảng "Thêm một app chat" nhắc Slack; một gạch đầu dòng trong danh sách khác hrstcrew của `docs/architecture/core.md`; `CLAUDE.md` (tiếng Anh): dòng map cho `slack_bot.ts` và `ui/slack_chat.ts`.

**Acceptance:** `npm run check` sạch; Biome sạch trên file đã đổi; các test Slack mới, `chat_apps.clean`, `chat_bridge.clean`, `discord_chat`, `telegram*`, `layers`, `commands*` xanh; `npm run build` trong `web/` qua; docs khớp mã. Chạy thật với Slack thật cần token của chủ repo: ghi vào "Chưa làm".
