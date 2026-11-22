# Ứng dụng chat

Telegram và Discord làm ô chat, dựng chung trên `ChatBridge`. Server giữ chúng trong một map `apps` theo tên (xem "Thêm một app chat" cuối trang).
Quay lại [core.md](core.md).

## Telegram

(2026-11-22, `src/telegram.ts`, `src/ui/telegram_chat.ts`, spec `docs/plans/2026-11-22-telegram.md`):

Chat riêng với bot là một chat lobby như chat VS Code. Chỉ bản cá nhân; server công ty chưa bật (`Commands` báo "/<lệnh> is not available on a company server yet": mảng `inboxCommands(null)`, `routineCommands(null)` và `appCommands` không có app trả lời bằng một hàm `unavailable` cho `/inbox`, `/routine`, `/telegram`, `/discord`).

**Cài:**
1. Tạo bot với @BotFather, lấy token.
2. Ở tab Connections của Settings trong web UI (nút phích cắm hoặc bánh răng; hoặc gõ `/telegram token <token>` ở ô chat của web UI; VS Code từ chối) (kiểm bằng `getMe`, lưu `<home>/telegram.json`, không echo).
3. Nhắn bot từ Telegram: bot báo đã hỏi chủ bot; chủ bấm Allow (hay `/telegram allow <id>`) và bot nhắn lại.

`/telegram` xem trạng thái (và lỗi gần nhất: poll, theo dõi, xử lý một update (`event: …`) hay gửi, và `waiting:` khi có yêu cầu), `deny <id>`, `ignore <id>`, `disconnect`, `on`/`off`, `reports on|off`.

**Nhận** (`TelegramChat.run`, chạy trong `lifespan` cạnh đồng hồ inbox/routine):
- Long polling `getUpdates` (`timeout` 10 s): không cần URL công khai, không thư viện mới (`fetch` của Node, như `slack.ts`; `Bot` nhận `fetchFn` như `Rest` của Discord, và mỗi lời gọi nhận `AbortSignal` hết hạn sau thời gian chờ). `Bot.call` trả `unknown` và nhận thời gian chờ HTTP là `wait`, để `timeout` là tham số của Telegram (bản đầu trùng tên, vòng poll chết ngay lần gọi đầu mà không báo; test `test_the_bot_polls_and_answers_while_the_server_runs` chạy chính vòng này; token không bao giờ có trong lỗi, test `test_bot_calls_return_result_and_errors_name_telegrams_words_without_the_token`).
- Không lỗi nào dừng được bot: poll lỗi (mất mạng, token sai) thì thử lại sau 5 s; một update, một message hay một lần gửi lỗi thì bỏ qua cái đó và ghi vào lỗi gần nhất. Gọi thật Bot API với token giả: `poll: Telegram answered 401 Unauthorized`, vòng vẫn chạy.
- Chỉ chat riêng của user được phép. Người lạ thành yêu cầu chờ chủ bấm Allow hay Ignore (xem "Người lạ thành yêu cầu" ở phần Discord, chung cho cả hai); tên là `first_name last_name`, hay `@username`, hay id. `link` là `https://t.me/<name>` (config cũ có `name` mà chưa có `link` được điền và ghi vào file lúc khởi tạo).
- Chat `telegram:<chat_id>`; topic trong chat riêng (chế độ topic của bot) là `telegram:<chat_id>-<topic_id>`. `chatSource(channel, apps)` trả `"telegram"` (tên app trong map `apps`), web UI liệt kê như chat thường.
- Chữ: giống `POST /api/lobby` (dòng `human` vào log, `Lobby.tell` khi developer đang làm, không thì `Lobby.say`). Ảnh: ảnh lớn nhất qua `getFile`, caption là chữ.
- Project = project đang active của web UI; `/repo` liệt kê repo đã mở, `/repo <n>` đổi (web UI đổi theo).
- Bí mật không đi qua server Telegram: `secretRefusal(text, via)` của `ui/commands/table.ts` (chính sách chung cho mọi đường vào; bridge hỏi với `"app"`) chặn mọi tin có `sk-ant-`, `hooks.slack.com/`, `/login`, `/code` và `/<tên> token` khi `<tên>` là một app chat hoặc không phải lệnh nào trong `COMMANDS` (token bot của app nào cũng vậy, kể cả app chưa có; `/search token` vẫn là tìm kiếm, `/learn token …` vẫn chạy), dù là lệnh hay lời thường: không chạy gì, không đưa tới agent, không ghi log, chỉ trả "… go in the web UI, not Telegram". Lệnh `/logout` và `/<app>` của bất kỳ app nào, gõ trong chat của một app *qua bridge*, thì `Commands.run` từ chối nguyên lệnh ("`<lệnh>`: type it in the web UI (keys stay off Telegram)"): đó là `appBarred(lệnh, tên các app)` của `table.ts`, một luật riêng, hỏi lúc chạy lệnh với tên các app trong tay (bridge hỏi bí mật sớm hơn, trước khi tin là lệnh, nên không nêu tên app, để `/start`, `/repo`, `/stop` và việc bỏ lý do Reject đang chờ vẫn chạy trước). Chỉ đường bridge bị chặn: `hub.command` (chỉ bridge gọi) truyền `via: "app"` cho `p.commands.run`. Ô chat của web UI (`POST /api/lobby`, `via: "web"`) và VS Code (`via: "editor"`) chạy các lệnh đó như thường, dù đang chọn một chat của app (thanh bên liệt kê chat của app như chat khác; web là của chủ máy). `/start` chào, `/stop` huỷ lượt đang chạy; lệnh khác qua `Commands.run`.

**Gửi:**
- Mỗi project đã dựng có một subscriber trên channel của nó (`follow`, `pump`). Message đi tới chat Telegram nếu chat đó là `feature_id`, hoặc `Project.links` nói feature thuộc chat đó; note của `web:inbox`/`web:routines` tới mọi user được phép khi `reports` bật.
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

(2026-11-22, `src/discord.ts`, `src/ui/chat_bridge.ts`, `src/ui/discord_chat.ts`, spec `docs/plans/2026-11-22-luxebots-discord.md`):

Chat riêng (DM) với bot là một chat lobby `discord:<channel_id>`. Chỉ bản cá nhân, chỉ DM: tin từ server Discord (có `guild_id`) và tin của bot khác bị bỏ qua; không đăng ký lệnh slash với Discord (lệnh `/` gõ như chữ). `chatSource` trả `"discord"`.

**Phần chung:** `ChatBridge` (`chat_bridge.ts`, tách từ `telegram_chat.ts`) giữ mọi thứ không phụ thuộc app: định tuyến message của project tới chat, hộp gửi xả mỗi giây, `Lines` (`takeAsks`, `follow`), phiếu cổng (`slip`/`takeSlip`), `/repo`, `/stop`, người lạ, lời bị từ chối (`secretRefusal(text, "app")` của `ui/commands/table.ts`: key, mã, token, URL webhook), lệnh cấu hình `/<app>`. `name` (`telegram`) và `label` (`Telegram`) của bridge là công khai: tên là khoá trong map `apps`, nhãn là chữ người dùng đọc (`Status.label`). Móc `reach` của lớp con (mặc định `""`) là các bước để chạm tới bot: lớp cha nối nó vào câu "connected as" và dòng trạng thái khi chưa ai được phép (Discord đặt link mời và các bước ở đó). `follow()` chạy ở đầu mỗi vòng xả. `DiscordChat` chỉ mang phần của Discord.

**Người lạ thành yêu cầu** (`receive`, chung cho cả hai app): người chưa được phép nhắn lần đầu thì thành một yêu cầu `{id, name, text, at, chat}` trong `<home>/<app>.json` (tên hiện của họ từ `Incoming.who`; `text` 200 ký tự đầu hoặc `(a photo)`; tối đa 20, bỏ cái cũ nhất). Bot trả đúng một lần: "I asked the owner of this bot to let you in…". Họ nhắn thêm khi yêu cầu còn chờ (kể cả sau khi server khởi động lại, yêu cầu vẫn nằm trong file), hay sau khi bị Ignore trong cùng lần chạy: bot im lặng, không thêm yêu cầu (`strangers` trong bộ nhớ, Ignore không lưu lâu dài).
- `allow <id>`: id vào `allow`, tên vào `names`, yêu cầu mất, bot nhắn lời chào ở `chat` của yêu cầu bằng `sendText` (lỗi gửi ghi vào `error`, không ném). Allow id không có yêu cầu thì như trước, không nhắn ai. Allow cũng bỏ id khỏi `strangers`, nên người bị Remove rồi nhắn lại trong cùng lần chạy thành yêu cầu mới.
- `ignore <id>`: yêu cầu mất, không nhắn gì; người đó im tới hết lần chạy server này, kể cả khi yêu cầu có từ trước khi khởi động lại. `deny <id>`: bỏ khỏi `allow` và `names`.
- `disconnect`: quên token, tên, link và client (`drop`), xoá các yêu cầu đang chờ (thẻ chưa nối không hiện được, bot mới không nhắn chào được), tắt bot; `allow` và `names` ở lại cho token sau.
- Người được phép mà chưa có tên trong `names` thì tên được ghi lại. `/<app>` không đối số thêm `; waiting: <name> (<id>), …`.
- `status()` (`Status`, id luôn là chuỗi) là thứ bảng Connections hiển thị: không bao giờ có token và không có `chat` của yêu cầu. `Hub.changed()` được gọi sau mỗi lần ghi file (yêu cầu, `allow`, `names` hay một lệnh đổi config) để server báo web UI. Hook của app: `who`, `connect` trả `{name, link}`, `drop`.
- File config và danh sách user nằm trong `BotFile<Id>` (cùng `chat_bridge.ts`): token, tên, link, `on`, `reports`, `allow`, `names`, yêu cầu, và `strangers` trong bộ nhớ. `knock` cho biết một tin là của người được phép (`in`), của người lạ lần đầu (`asked`) hay lặp lại (`quiet`); `answer(allow|deny|ignore, id)`, `connected`, `disconnected`, `set` đổi và ghi file. `ChatBridge` chỉ đọc câu lệnh `/<app>`, gửi lời chào và định tuyến; test danh sách user chỉ cần `new BotFile(file, () => {})`.
- Lỗi gần nhất là một chỗ duy nhất (`kind` là `poll`, `gateway`, `event`, `send` hay `follow`, cộng chữ), `error` đọc ra `<kind>: <chữ>`. `clear(kind)` chỉ xoá lỗi đúng loại đó; vòng theo dõi Gateway của Discord không ghi đè một lỗi `send:` hay `event:` đang hiện.

**Cài:**
1. Tạo ứng dụng và bot trong Discord developer portal. Không cần intent đặc quyền nào và không cần Interactions Endpoint URL (nút và modal đến qua Gateway).
2. Ở tab Connections của Settings trong web UI (hoặc gõ `/discord token <token>` ở ô chat của web UI; VS Code từ chối): kiểm bằng `GET /users/@me`, lưu `<home>/discord.json`, không echo; token sai thì trả đúng lời Discord, không có token. Rồi `GET /applications/@me` lấy id ứng dụng và trả link mời `https://discord.com/oauth2/authorize?client_id=<id>&scope=bot&permissions=0` (gọi lỗi thì vẫn lưu token, trả các bước không có link).
3. Bot mới chưa chung server nào với người dùng nên chưa nhắn riêng được (và report DM lỗi 50007): mở link, thêm bot vào một server bạn có mặt (không cần quyền gì), mở hồ sơ bot ở đó rồi nhắn cho nó; bot báo đã hỏi chủ bot, và chủ bấm Allow (hay `/discord allow <id>`). Các bước này cũng nằm trong câu trả lời khi chưa có bot và trong `/discord` khi chưa ai được phép.

User id là chuỗi (snowflake vượt số an toàn của JS), không bao giờ đổi sang số. `/discord` xem trạng thái và lỗi gần nhất (`gateway: …`, `event: …`, `send: …`), `deny`, `ignore`, `disconnect`, `on`/`off`, `reports on|off`. Link mời lưu ở `link` của `discord.json` (`""` khi `GET /applications/@me` lỗi hay config cũ), `status()` đưa nó ra.

**Nhận:** `serve` chạy một `Gateway` cho mỗi token (intent `DIRECT_MESSAGES`), nghe `MESSAGE_CREATE` và `INTERACTION_CREATE`. Gateway giao event từng cái một, nên `INTERACTION_CREATE` không được chờ: nó chạy ngay (lỗi ghi vào `event: …`), vì Discord chỉ cho 3 giây để trả lời mà một tin chậm phía trước (lệnh, tải ảnh, kiểm đăng nhập) có thể ăn hết. Token đổi hoặc `off` thì phiên cũ đóng, phiên mới mở trong khoảng 0,5 s. Mất kết nối thì Gateway tự nối lại và `/discord` hiện `gateway: closed <code>, reconnecting` (1006 khi không tới được Discord) cho tới khi READY/RESUMED. Chỉ khi dừng hẳn vì token sai (4004…) mới ghi `gateway: …` và không thử lại tới khi có token mới. Tắt server thì abort đóng websocket, không treo. Ảnh: attachment có `content_type` `image/*`, tải bằng `Rest.download` (CDN không cần token).

**Gửi:** mọi tin gửi với `allowed_mentions: {parse: []}`, cắt 2000 ký tự.
- Tin đang viết: phần cuối chưa xong nằm trong một tin thật có nút **Stop**, sửa (PATCH) tối đa mỗi 1,5 s. Tin chữ kế tiếp của chat (`sendText`) tiếp quản tin đó: sửa nó thành chữ ấy, bỏ nút, quên nó, nên phần đã xong hay câu trả lời cuối không hiện hai lần. Hết lượt mà không còn gì để gửi thì `writing` tự sửa tin thành nội dung cuối, bỏ nút. Sửa/mở tin lỗi mạng thì bỏ qua (ghi `send:`), tin thật vẫn đến.
- Stop: interaction type 6 rồi huỷ lượt như `/stop`.
- Report (digest inbox, routine): `POST /users/@me/channels` mở DM một lần, nhớ trong bộ nhớ.

**Phiếu cổng:** tin có nút Approve (xanh, `a<key>`) và Reject (đỏ, `r<key>`).
- Approve: tra phiếu (`slip`), trả type 7 bỏ nút, và chỉ khi trả lời được mới lấy phiếu (`takeSlip`) rồi `orch.decide`; trả lời lỗi thì phiếu còn nguyên, bấm lần nữa vẫn quyết được. Hai lần bấm sát nhau chỉ quyết một lần (chỉ lần lấy được phiếu mới quyết). Bấm lại sau khi đã quyết thì chỉ bỏ nút.
- Reject: chỉ đọc phiếu (`slip`) và mở modal `why<key>` ("What should change?", ô nhập dài). Đóng modal thì nút vẫn dùng được; gửi modal thì trước hết chạy `secretRefusal(lý do, "app")` như mọi tin của bridge (`ChatBridge.refused`, cùng câu "luxebots: … not Discord: it would keep it on its servers."): nếu có bí mật thì trả riêng (type 4, ephemeral cờ 64), phiếu và nút giữ nguyên, không `decide`, khoá không vào log hay prompt của coder. Không thì trả type 7 trước, rồi mới lấy phiếu và từ chối với lý do đó (cùng quy tắc như Approve).
- User không được phép bấm: type 4 ephemeral "not allowed", không gì chạy. Phiếu từ trước khi khởi động lại (khoá nằm trong bộ nhớ): type 4 ephemeral "This slip is from before a restart: /approve <feature> or /reject <feature> <what to change>." và bỏ nút của tin đó.

**Chưa làm:** chạy thật với bot thật (cần token của người dùng).

## Thêm một app chat

Server không biết tên app nào: nó giữ `apps: ReadonlyMap<string, ChatBridge>` (trường của `Shared`) do `compose` trong `cli.ts` dựng từ `Parts.personal.bots`, và mọi chỗ cần danh sách app đọc map đó:

| Chỗ | Đọc map để |
|---|---|
| `server.ts` | chạy `app.run` trong lifespan; `GET /api/connections` (`{<tên>: Status}`); `POST /api/connections/<tên>`; `GET /api/commands` (thêm hàng `/<tên>` nếu `COMMANDS` chưa có); `chatSource` của `POST /api/lobby` |
| `commands/` | `appCommands(apps)`: `/<tên> …` chạy `bridge.command`, và `unavailable` cho hàng app của `COMMANDS` mà map không có; `Commands.run` từ chối `/logout` và `/<app>` gõ trong chat của app khi đi qua bridge (`via: "app"`); `inboxCommands` và `memoryCommands` nhận tên app để `chatSource` cho gợi ý của `/inbox` và tên chat của `/search`; `APP_ARGS` (dòng cách dùng của `/<tên>`, bridge dùng lại) |
| `uilog.ts` | `chatSource(channel, apps)` và `UiLog.chats(apps)`: nguồn của chat `<tên>:<chat>` |
| web | `Connections`, `Bell`, `Sidebar` lặp qua `GET /api/connections` và dùng `Status.label` |

Để thêm app thứ ba:
1. Viết một lớp con của `ChatBridge<Id>` (các móc `serve`, `sendText`, `limit` (số ký tự một tin; `split` ở lớp cha dùng nó), `writing(chat, slipNext, tail, running)`, `sendSlip`, `reportChat`, `parseUser`, `connect`, `drop`, `noBot`, `hello`; tên truyền cho `super`). File config là `<home>/<tên>.json`. Lớp con ghi lỗi bằng `fail(kind, text)` và xoá bằng `clear(kind)`, báo lỗi một sự kiện bằng `failed(e, tell)`, hỏi quyền bằng `allowed(id)`.
2. Thêm bridge vào danh sách trong `cli.ts` (`bots` của `realParts`): `[new TelegramChat(root, hub), new DiscordChat(root, hub), new MyChat(root, hub)]`; khoá của map là `bridge.name`.
3. Tuỳ chọn: một hàng trong `COMMANDS` nếu muốn câu mô tả riêng (không có thì palette hiện "chat from <nhãn>"); các bước lấy token và lời nhắc cách tới bot ở `APPS` của `web/src/Connections.tsx` (không có thì thẻ hiện các bước chung); `OPENS` trong `web/src/types.ts` nếu muốn `/<tên>` trơn mở tab Connections.

Test `tests/chat_apps.clean.test.ts` chứng minh: một lớp con nhỏ trong test xuất hiện ở `/api/connections`, trả lời `/<tên>`, bị chặn token ở VS Code, mà không sửa `server.ts` hay `commands/`. Tên file `<tên>.json` và các câu trả lời không đổi.

## API cho tab Connections

- `GET /api/connections` -> `{<tên app>: Status}`, theo thứ tự map (`telegram`, `discord`); `Status.label` là tên hiển thị (`ChatBridge.status()`, không có token).
- `POST /api/connections/<app> {command}` -> `{reply, status}`: `command` là phần sau `/<app>` (`allow 7`, `token <t>`, `disconnect`...), cùng `ChatBridge.command` với lệnh `/telegram`, `/discord`. App lạ: 404; `command` không phải chuỗi: 400.
- Server công ty: cả hai route trả 404 (không có bot). Cả hai dùng `authed` như các route khác.
- Mỗi lần `Hub.changed` (request, allow, tên, lệnh đổi config) đẩy `{type: "connections", feature_id: ""}` lên kênh SSE của project hiện tại; tin này là live (không vào `UiLog`) và `Lines` không in nó, nên tab chỉ việc `GET` lại.
- Token chỉ nhận qua web UI: VS Code từ chối `/<tên> token` của mọi app, như `/telegram token` và `/discord token` (xem [vscode.md](vscode.md)).
