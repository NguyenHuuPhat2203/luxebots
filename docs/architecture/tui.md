# Chat trong terminal

`luxebots chat`: một cửa sổ chat trong terminal, cùng chat với web và VS Code.
Quay lại [core.md](core.md).
Sơ đồ: [runtime](../diagrams/runtime.html), [channels](../diagrams/channels.html).

(2026-11-24; `src/ui/tui/` gồm `client.ts`, `screen.ts`, `chat.ts`, `style.ts`; `src/ui/server_record.ts`; lệnh `chat` trong `src/cli.ts`; test `tests/tui.test.ts`, `tests/tui_style.test.ts`, `tests/cli.test.ts`.)

## Là gì và không là gì

- TUI là **một client của HTTP API** mà web dùng (`/api/stream`, `/api/lobby`, `/api/slips`, `/api/chats`, `/api/log`, `/api/files`, `/api/status`). Nó không import `Lobby`, `Orchestrator` hay `Brain`; mọi thứ nó biết về một lượt đến từ tin `ChannelMsg` của luồng SSE, và chữ của tin được `Lines` (`ui/lines.ts`) dựng, cùng bộ dựng với chat app.
- TUI **không phải một `Humans`**. `Humans` là cổng một chiều từ hệ thống ra người (`ask`, `notify`, `slip`...), và mỗi project có đúng một cái: `Channels` (`ui/project.ts`), ghi log và phát tin cho mọi nơi đang nghe. Web, VS Code, app chat đều chỉ `subscribe()` vào nó, không cái nào kế thừa `Humans`. Lớp con thứ hai thì orchestrator phải nói với hai channel và log bị ghi hai lần. TUI cũng là một người nghe, nằm ngoài process server (hay trong process của chính nó, xem "Một app cho mỗi home"). Tin người gõ và câu trả lời phiếu không đi qua cổng này: chúng vào `lobby.say`/`lobby.tell` và phễu `answer` (`ui/slips.ts`).
- Nhờ vậy hàng đợi follow-up, steer, phiếu và `/stop` chạy y như ở web: server giữ, TUI chỉ gọi.
- Chat id là `tui:<8 hex>`; `chatSource` của `core/uilog.ts` nhận `tui`, nên chat hiện ở pane Chats của web với nhãn "Terminal".
- Thư mục chạy `luxebots chat` là repo của chat: nó gửi header `x-luxebots-repo` (xem "Project theo header" trong [auth-and-settings.md](auth-and-settings.md)). Không có cờ `--repo`.

## Lớp

- `Client` (`client.ts`): các lời gọi API (`status`, `say`, `slips`, `answer`, `stop`, `chats`, `log`, `files`, `features`, `queues`, `next`) và luồng SSE tự nối lại. Mỗi lời gọi mang header repo (đường dẫn mã hoá `%`, vì header chỉ chứa Latin-1). `status()` hết hạn sau 3 giây. Luồng thử lại với chờ 1x, 2x … tới 16x và bắt đầu lại sau một lần nối tốt; mỗi lần luồng lên lại nó gọi `up(again)`, và khi một luồng đã lên mà mất thì gọi `down()` đúng một lần cho lần mất đó. Lần nối đầu bị 4xx thì `ready` bị từ chối kèm lý do của server.
- `Screen` (`screen.ts`): terminal. Chữ đã xong đi vào scrollback của chính terminal; bên dưới là một vùng sống (dòng trạng thái, các dòng của tin đang soạn, dòng nhập) được vẽ lại mỗi lần in chữ phía trên. `node:readline` chỉ là bộ sửa dòng (phím, con trỏ, chữ rộng), đầu ra của nó bị bỏ; `Screen` tự vẽ. Phím đến qua sự kiện `keypress`; dán dùng bracketed paste. Đo bằng ô terminal (`style.ts` `cells`, `width`, `clip`: chữ Đông Á rộng và emoji 2 ô, dấu kết hợp 0). Đổi cỡ cửa sổ thì vẽ lại. Không có terminal (`live` tắt) thì không có vùng sống và không nhập, chỉ ghi chữ.
- `TuiChat` (`chat.ts`): ghép hai thứ trên: tin của server thành chữ, phím thành việc (gửi, steer, xếp hàng, dừng, trả lời phiếu), và các lệnh riêng của terminal. `PrintChat` (cùng file) là lớp con của nó cho chế độ in: không gõ lại tin của người, kết thúc khi lượt xong hay khi có phiếu không ai ở đây trả lời được (`once`, `dropped`); lớp nền để lại ba chỗ cho nó (`echoes`, `shown`, `onTurn`). `Screen` nhận các hàm phím của chat qua `onKeys(keys)`, không có trường công khai để gán.
- `style.ts`: sơn markdown nhẹ mà `Lines` và model viết thành ANSI. Vàng chỉ cho phía người (dấu nhắc, khung phiếu); `[+]` xanh, `[-]` đỏ. Không phải terminal hay có `NO_COLOR` thì không một mã escape nào. Thuần.
- `runChat` (`chat.ts`): chọn chế độ (xem dưới) và luôn đóng `Screen`, kể cả khi có lỗi (in `error: …`, mã 1). `Screen` cũng trả terminal về như cũ khi process thoát (`?2004l`, tắt raw mode).

## Màn hình

- Dòng trạng thái (chữ mờ) đổi theo lúc: nhàn rỗi là `<tên thư mục> · <model> <effort> · /keys` (model `auto` khi chưa chọn); hàng đợi follow-up đang tạm dừng (lượt cuối lỗi, bị dừng, hay server vừa khởi động lại) thì thêm `3 queued, paused · /next sends` trước `/keys`; đang chạy là `<việc đang làm> 12s · 2 queued · 1 not read yet · Esc stops · Enter steers · Alt+Enter queues`; có phiếu chờ là `needs you: <tiêu đề> · <phím>`; đang nhập lý do Reject là `reject: say what to change · Enter sends · Esc cancels`.
- Dấu nhắc vàng; tin đang soạn nhiều dòng có dấu nhắc `… `, lý do Reject là `reject> `.
- Chữ của model hiện theo từng dòng đã trọn; dòng trống không hiện hai lần liền. Phiếu hiện một lần thành một khung (tiêu đề, nội dung, các lựa chọn đánh số, phím).
- Mở chat cũ (`--continue`, `/chats <n>`) thì hiện lại 20 dòng cuối của nó, và các tin một dòng của nó là lịch sử cho ↑. Hàng đợi follow-up của chat (`GET /api/queues`) và các feature của nó cũng được đọc ngay, không đợi tin kế tiếp.
- (2026-12-03.) **Terminal không bao giờ nhận ký tự điều khiển mà chat không tự viết.** Chữ từ server (dòng đầu của đầu ra một lệnh lỗi, chữ của model, nội dung và tiêu đề phiếu, dòng trạng thái, thông báo, tên chat, thẻ hàng đợi) có thể chứa chuỗi escape: `ESC ] 52` ghi vào clipboard, `ESC [ 3 A ESC [ J` xoá các dòng phía trên, OSC 8 tạo link có chữ khác đích. `parseServer` của `client.ts` (nơi duy nhất mọi JSON từ server đi qua, cả luồng lẫn trả lời HTTP) bỏ ký tự C0 và C1 trừ `\n` và `\t` khỏi mọi chuỗi trước khi `TuiChat` thấy; màu của chính TUI thêm sau đó nên vẫn còn. Chế độ in cùng đường đó. Test: `tests/tui.test.ts`.
- (2026-12-03.) **Chữ của model không thể giả làm dòng tool.** Model bị một trang web dắt có thể viết `` `[+] Bash npm test - 214 passed` ``; trong mọi cửa sổ dùng `Lines` (TUI, Telegram, Discord, Slack, VS Code) dòng đó trông như một lệnh đã chạy. Nên `Lines` đổi dòng văn xuôi (`text` hay `delta`) bắt đầu như dòng tool (khoảng trắng, backtick hay không, rồi `[+]`, `[-]`, `[#]` hoặc `[/]`) thành `(+) Bash …`; đầu dòng bị chia giữa hai delta thì được giữ lại tới khi biết (và nhả khi khối kết thúc), dòng tool thật và chữ chỉ nhắc `[+]` giữa dòng thì không đổi. Nội dung phiếu (`slipText`) cũng qua phép đổi này. Vì vậy `CALL` của `style.ts` chỉ khớp dòng do `Lines` viết, và bộ tô màu vẫn chỉ nhìn chữ.
- Terminal có `TERM=dumb`, hoặc không phải TTY, thì không vào được chế độ tương tác: dùng `-p`.

## Phím

| Phím | Làm gì |
|---|---|
| Enter | gửi; đang có lượt chạy thì steer |
| Alt+Enter, Ctrl+Enter | xếp follow-up: gửi khi lượt xong (Windows Terminal dùng Alt+Enter cho toàn màn hình nên có thêm Ctrl+Enter) |
| `\` rồi Enter | xuống dòng trong tin (dán nhiều dòng cũng vậy) |
| Esc | đang nhập lý do Reject: huỷ; có lệnh tool đang chờ: từ chối ngay; không thì dừng lượt, tin chưa đọc về ô nhập |
| Ctrl+C | xoá dòng và tin đang soạn; dòng trống thì bấm lần nữa trong 2 giây để thoát |
| Ctrl+D | thoát khi dòng trống; có tin soạn dở thì chỉ báo "a message is half written" |
| Tab | điền lệnh `/` hay đường dẫn sau `@` (`GET /api/files`) |
| ↑ ↓ | các tin đã gửi |
| Ctrl+L | vẽ lại |

Lệnh riêng của terminal (phần còn lại của dòng `/…` đi tới server như ở web): `/quit`, `/keys` (bảng phím), `/chats` (liệt kê tối đa 15 chat terminal của thư mục này; `/chats <n>` mở một cái), `/model [tên|auto] [effort]`, `/next` (gửi `POST /api/queue/next`: hàng đợi follow-up đang tạm dừng chạy lại, thẻ đầu gửi ngay nếu không có lượt nào chạy; có trong `/keys`).

## Phiếu

- Phiếu đang chờ của chat (và của feature chat sở hữu) hiện thành khung có các lựa chọn đánh số. Phiếu đứng đầu là phiếu mà phím trả lời. Chat biết feature nào là của mình từ `GET /api/features` (`watchFeatures`: feature có `chat` là chat này được đưa vào `Lines.watch`, như editor và các app chat đọc `links.chat`), không chỉ từ tin `state` sống: đọc khi luồng lên (mở chat, `--continue`, `/chats <n>`, nối lại, nên feature bắt đầu lúc luồng mất cũng được thấy), và ở chế độ in ngay trước khi xét phiếu cuối.
- Một dòng **chỉ gồm** một chữ số, `y` hay `n` (không phân biệt hoa thường), rồi Enter, là câu trả lời: số `k` là lựa chọn thứ k, `y` là lựa chọn đầu (Approve), `n` là lựa chọn cuối. Phím đầu tiên không trả lời gì; chữ số không có lựa chọn thì báo `there is no choice 4: 1-3, or y/n` và phiếu vẫn chờ.
- Lựa chọn Reject mở ô lý do (`reject> `); Enter gửi kèm lý do.
- Mọi chữ khác: với phiếu tool là từ chối kèm tin đó (như Enter có chữ ở web), với phiếu khác là một tin steer. Esc từ chối ngay lệnh tool đang chờ.
- Câu trả lời đi qua `POST /api/slips/answer`; 409 (phiếu không còn chờ) thì phiếu bị bỏ khỏi hàng.

## Chế độ in (`-p`)

- `luxebots chat -p "chữ"`, hay chữ đưa vào stdin khi stdin không phải terminal: gửi một tin, in các dòng của lượt, rồi thoát. Không gõ lại tin của người.
- Mã thoát: 0 khi lượt xong (`done`); 1 khi lượt lỗi hay bị dừng, khi lệnh bị từ chối, khi có phiếu chờ mà không ai ở đây trả lời được, hay khi nối mất giữa chừng và lượt đã kết thúc lúc đó (không thấy cách nó kết thúc). Với phiếu tool, lượt đang chờ nó bị dừng (`error: a tool call waits for a human …`); với phiếu khác, báo trả lời ở web hay `luxebots chat`.
- Một lệnh `/…` không tạo lượt thì thoát 0 sau khi server đã trả lời.

## Cờ

`luxebots chat [--port PORT] [--continue] [--model MODEL] [--effort EFFORT] [-p TEXT]`; `npm run chat` là `node src/cli.ts chat`.

- `--continue`: mở chat terminal mới nhất của thư mục này (không có thì chat mới, có ghi chú).
- `--model`, `--effort` (một trong `EFFORTS`; sai thì `UsageError`, thoát 2): như pill model của web, gửi kèm mỗi tin.
- `--port`: xem dưới.

## Một app cho mỗi home

(`src/ui/server_record.ts`; test `tests/cli.test.ts`.)

- Process đang giữ một home ghi mình vào `<home>/server.json` (`ServerRecord` = `{pid, port, kind}`, `kind` là `server` hay `chat`) khi nó nghe xong, và tự xoá bản ghi của chính nó khi dừng (`dropRecord(pid)` chỉ xoá bản của pid đó). `bind` làm theo thứ tự **nghe, ghi bản ghi (`claimHome`), rồi mới `app.start()`**: người thua không nhặt lại việc nào bị cắt ngang. Một request đến trước `start` vẫn được trả lời (project của nó được dựng khi cần; `openKnown` bỏ qua project đã dựng). Bản ghi được tạo bằng ghi độc quyền (`wx`) nên hai process khởi động cùng lúc không thể cùng ghi: người thua đóng server của mình. Bản ghi tên đúng cổng mà process này vừa bind là cũ bất kể pid. Người khởi động không bao giờ ghi đè hay xoá bản ghi mà nó không xét là cũ: bản ghi của người khác vừa ghi thì để nguyên, và sau ba lần mất file vào tay các người khởi động khác `claimHome` ném lỗi nêu `server.json` (`cannot claim this home: …`) thay vì ghi đè.
- **Còn sống** = pid tồn tại (`process.kill(pid, 0)`; EPERM cũng tính là còn) **và** luxebots trả lời ở cổng đó (`/api/status`, 401 cũng tính). Bản ghi chết (kill cứng, cổng bị server khác lấy) thì coi như không có.
- `luxebots chat` không `--port`: đi tới cổng của bản ghi còn sống; không có thì nó tự dựng **app nhẹ** ở cổng mặc định 8765, ghi bản ghi `kind: chat`, và dừng app khi thoát. `--port N` nghĩa là đúng cổng đó. Nó chỉ bị từ chối (`this home is served on port P: drop --port`) khi không có luxebots nào trả lời ở N mà bản ghi còn sống của home nêu cổng khác P; nếu luxebots trả lời ở N thì chat nối vào đó. Nếu không nghe được (cổng bận) thì hỏi `rival` tối đa 3 giây: bản ghi còn sống, hay luxebots đang trả lời ở cổng, rồi nối vào đó (xử lý hai chat khởi động cùng lúc, hay server cũ chưa có bản ghi). Có `--port` thì `rival` không đọc bản ghi: chỉ xem cổng đó.
- **App nhẹ** (`compose(..., light = true)`, `chatApp(cwd)`): repo của nó là thư mục đang chạy (không có `workspaces/`), không có inbox, không có app chat, và không có gì chạy khi không ai gọi (không chạy tiếp việc bị cắt ngang, không đồng hồ routine, không digest). Nó chỉ trả lời request, và dừng cùng chat.
- **Lệnh mặc định (`luxebots`) và `serve` từ chối khởi động** cạnh bản ghi còn sống, nói ai đang giữ: `luxebots: this home is already served by a terminal chat (pid 1234) on port 8765`, mã 1. Đây là thay đổi hành vi của server (lý do: hai process trên một home thì routine và digest gửi hai lần, và hai app ghi cùng `events.db`).
- SIGINT, SIGTERM, SIGHUP dừng app trong process rồi kết thúc process (mã 130 với chat); bản ghi cũng bị xoá khi process thoát.
- **Dừng app là dừng việc mà request của nó đã khởi**: `App.stop()` huỷ đồng hồ và app chat, rồi `Projects.stop()` huỷ và chờ mọi lượt lobby và lượt chạy feature của từng project đã dựng (`Background.stop()`: huỷ tới khi không còn task, kể cả task do lúc kết thúc mới sinh ra), trong giới hạn thời gian của `shutdown` (5 giây). Nên `/quit`, Ctrl+C hai lần, Ctrl+D, lệnh mặc định thoát và `app.stop()` của một test đều không để lại gì chạy tiếp (không còn ghi file sau khi người dùng đã đi). Việc bị huỷ không ghi sự kiện nào: nó là việc bị cắt ngang, lần khởi động sau nhặt lại như sau một lần kill. Process con của một lượt vẫn có thể sống lâu hơn giới hạn đó, nên khi chat tự dựng app, `run()` còn kết thúc process như đường tín hiệu (xả stdout và stderr rồi `process.exit`, chạy bộ xử lý thoát của SDK, nó giết các process `claude` con).
- Server công ty (401) không được hỗ trợ: terminal không có khoá cá nhân để gửi; `luxebots chat` báo `port N is a company server, which is not supported yet` và thoát 1.

## Giới hạn

- Không gửi ảnh từ TUI.
- Tin mà luồng bỏ lỡ lúc mất kết nối không được phát lại. Mất luồng thì có dòng `connection lost, retrying` (một lần cho mỗi lần mất, dù thử lại bao lâu), lên lại thì `reconnected`; khi đó trạng thái đang chạy, các phiếu đang chờ, hàng đợi follow-up và các feature của chat được đọc lại.
- Tin một dòng của chat cũ mới vào lịch sử ↑; tin nhiều dòng thì không.
- Chỉ hiện chat terminal của chính thư mục này ở `/chats`.
- Ctrl+Enter và Alt+Enter cùng xếp follow-up; terminal nào giữ một phím cho mình (Windows Terminal lấy Alt+Enter cho toàn màn hình) thì dùng phím kia. Chưa thử trên mọi terminal.
- SIGINT, SIGTERM, SIGHUP trong process thật chưa được test (chỉ bằng test với bộ xử lý dùng chung). Đường thoát của `run()` (chat tự dựng app thì `process.exit` sau khi xả stdout và stderr) cũng chưa có test: nó cần một process thật.
