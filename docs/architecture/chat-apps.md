# Ứng dụng chat

Telegram làm ô chat; Discord làm sau.
Quay lại [core.md](core.md).

## Telegram

(2026-11-22, `src/telegram.ts`, `src/ui/telegram_chat.ts`, spec `docs/plans/2026-11-22-telegram.md`):

Chat riêng với bot là một chat lobby như chat VS Code. Chỉ bản cá nhân; server công ty chưa bật (`Commands` báo "not available").

**Cài:**
1. Tạo bot với @BotFather, lấy token.
2. Ở web UI hoặc VS Code: `/telegram token <token>` (kiểm bằng `getMe`, lưu `<home>/telegram.json`, không echo).
3. Nhắn bot từ Telegram: bot trả id của mình; `/telegram allow <id>`.

`/telegram` xem trạng thái (và lỗi gần nhất: poll, theo dõi hay gửi), `deny <id>`, `on`/`off`, `reports on|off`.

**Nhận** (`TelegramChat.run`, chạy trong `lifespan` cạnh đồng hồ inbox/routine):
- Long polling `getUpdates` (`timeout` 10 s): không cần URL công khai, không thư viện mới (`fetch` của Node, như `slack.ts`; mỗi lời gọi nhận `AbortSignal` hết hạn sau thời gian chờ). `Bot.call` nhận thời gian chờ HTTP là `wait`, để `timeout` là tham số của Telegram (bản đầu trùng tên, vòng poll chết ngay lần gọi đầu mà không báo; test `test_the_bot_polls_and_answers_while_the_server_runs` chạy chính vòng này).
- Không lỗi nào dừng được bot: poll lỗi (mất mạng, token sai) thì thử lại sau 5 s; một update, một message hay một lần gửi lỗi thì bỏ qua cái đó và ghi vào lỗi gần nhất. Gọi thật Bot API với token giả: `poll: Telegram answered 401 Unauthorized`, vòng vẫn chạy.
- Chỉ chat riêng của user được phép. Người lạ nhận id của họ một lần mỗi lần chạy server, không gì chạy.
- Chat `telegram:<chat_id>`; topic trong chat riêng (chế độ topic của bot) là `telegram:<chat_id>-<topic_id>`. `chatSource` trả `"telegram"`, web UI liệt kê như chat thường.
- Chữ: giống `POST /api/lobby` (dòng `human` vào log, `Lobby.tell` khi developer đang làm, không thì `Lobby.say`). Ảnh: ảnh lớn nhất qua `getFile`, caption là chữ.
- Project = project đang active của web UI; `/repo` liệt kê repo đã mở, `/repo <n>` đổi (web UI đổi theo).
- `/login`, `/code`, `/logout`, `/telegram` bị từ chối: key và token không đi qua server Telegram. `/start` chào, `/stop` huỷ lượt đang chạy; lệnh khác qua `Commands.run`.

**Gửi:**
- Mỗi project đã dựng có một subscriber trên channel của nó (`follow`, `pump`). Message đi tới chat Telegram nếu chat đó là `feature_id`, hoặc `orch.links` nói feature thuộc chat đó; note của `web:inbox`/`web:routines` tới mọi user được phép khi `reports` bật.
- Chữ qua `Lines(box=True)` như VS Code: developer đầy đủ, agent của feature một dòng lúc đầu và một dòng lúc xong.
- Hộp gửi xả mỗi giây (`flush`). Developer đang viết (lượt của chat, hay lượt do lệnh như `/learn` mở): phần cuối hiện bằng `sendMessageDraft` (có nút Stop; draft sống 30 s nên gửi lại mỗi 20 s; draft lỗi thì bỏ qua, tin thật vẫn đến), hết lượt thì `sendMessage`. Lượt đã xong thì không còn draft dù không thấy dòng `result`. Ngoài lượt: gom rồi gửi; Telegram từ chối thì phần đó bỏ, không gửi lại.
- Markdown sang HTML (`telegram.html`): khối code, code, đậm, nghiêng; chỉ cặp đủ mới thành thẻ nên draft cắt dở vẫn hợp lệ, `_`/`*` dính chữ (`__init__`, `a_b_c`) giữ nguyên. Telegram vẫn từ chối HTML thì gửi lại chữ thô. Dài quá 3500 ký tự thì cắt ở xuống dòng.
- Người bấm Stop trên draft: update `stopped_message_generation` huỷ lượt như `/stop`.

**Phiếu cổng:** message `ask` thành tin riêng có nút Approve / Reject (chữ trước đó gửi xong trước).
- Approve: `orch.decide` đúng (gate, task) của phiếu; câu hỏi mở của spec giữ câu khuyến nghị.
- Reject: bot hỏi "What should change…" (ForceReply), tin chữ kế tiếp là lý do; gõ lệnh thì huỷ.
- Nút biến mất sau khi bấm. Phiếu từ trước khi khởi động lại (khoá nằm trong bộ nhớ) trả lời "dùng /approve".
- Trả lời bằng lời, `/approve`, `/reject` vẫn đi qua lobby.

**Chưa làm:** Rich Messages (Bot API 10.1) cho bảng biểu; file, voice; group; chạy thật với bot thật (cần token của người dùng).

## Discord

Làm sau Telegram. Nhận tin chat riêng cần giữ kết nối Gateway (websocket); phần chung (bơm message, hộp gửi, phiếu cổng) tách khỏi `telegram_chat.ts` lúc đó.
