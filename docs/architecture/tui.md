# Chat trong terminal

`luxebots chat`: một cửa sổ chat trong terminal, cùng chat với web và VS Code.
Quay lại [core.md](core.md).

(2026-11-24; `src/ui/tui/` gồm `client.ts`, `screen.ts`, `chat.ts`, `style.ts`; `src/ui/held.ts`; lệnh `chat` trong `src/cli.ts`; test `tests/tui.test.ts`, `tests/tui_style.test.ts`, `tests/cli.clean.test.ts`.)

## Là gì và không là gì

- TUI là **một client của HTTP API** mà web dùng (`/api/stream`, `/api/lobby`, `/api/asks`, `/api/chats`, `/api/log`, `/api/files`, `/api/status`). Nó không import `Lobby`, `Orchestrator` hay `Brain`; mọi thứ nó biết về một lượt đến từ tin `ChannelMsg` của luồng SSE, và chữ của tin được `Lines` (`ui/lines.ts`) dựng, cùng bộ dựng với chat app.
- TUI **không phải một `HumanChannel`**. `WebHumanChannel` (`ui/project.ts`) là hub duy nhất của project: ghi log và phát tin cho mọi nơi đang nghe, và web, VS Code, app chat đều chỉ `subscribe()` vào hub, không cái nào kế thừa `HumanChannel`. Lớp con thứ hai thì orchestrator phải nói với hai channel và log bị ghi hai lần. TUI cũng là một người nghe, nằm ngoài process server (hay trong process của chính nó, xem "Một app cho mỗi home").
- Nhờ vậy hàng đợi follow-up, steer, phiếu và `/stop` chạy y như ở web: server giữ, TUI chỉ gọi.
- Chat id là `tui:<8 hex>`; `chatSource` của `uilog.ts` nhận `tui`, nên chat hiện ở pane Chats của web với nhãn "Terminal".
- Thư mục chạy `luxebots chat` là repo của chat: nó gửi header `x-luxebots-repo` (xem "Project theo header" trong [auth-and-settings.md](auth-and-settings.md)). Không có cờ `--repo`.

## Lớp

- `Client` (`client.ts`): các lời gọi API (`status`, `say`, `asks`, `answer`, `stop`, `chats`, `log`, `files`) và luồng SSE tự nối lại. Mỗi lời gọi mang header repo (đường dẫn mã hoá `%`, vì header chỉ chứa Latin-1). `status()` hết hạn sau 3 giây. Luồng thử lại với chờ 1x, 2x … tới 16x và bắt đầu lại sau một lần nối tốt; mỗi lần luồng lên lại nó gọi `up(again)`. Lần nối đầu bị 4xx thì `ready` bị từ chối kèm lý do của server.
- `Screen` (`screen.ts`): terminal. Chữ đã xong đi vào scrollback của chính terminal; bên dưới là một vùng sống (dòng trạng thái, các dòng của tin đang soạn, dòng nhập) được vẽ lại mỗi lần in chữ phía trên. `node:readline` chỉ là bộ sửa dòng (phím, con trỏ, chữ rộng), đầu ra của nó bị bỏ; `Screen` tự vẽ. Phím đến qua sự kiện `keypress`; dán dùng bracketed paste. Đo bằng ô terminal (`style.ts` `cells`, `width`, `clip`: chữ Đông Á rộng và emoji 2 ô, dấu kết hợp 0). Đổi cỡ cửa sổ thì vẽ lại. Không có terminal (`live` tắt) thì không có vùng sống và không nhập, chỉ ghi chữ.
- `TuiChat` (`chat.ts`): ghép hai thứ trên: tin của server thành chữ, phím thành việc (gửi, steer, xếp hàng, dừng, trả lời phiếu), và các lệnh riêng của terminal.
- `style.ts`: sơn markdown nhẹ mà `Lines` và model viết thành ANSI. Vàng chỉ cho phía người (dấu nhắc, khung phiếu); `[+]` xanh, `[-]` đỏ. Không phải terminal hay có `NO_COLOR` thì không một mã escape nào. Thuần.
- `runChat` (`chat.ts`): chọn chế độ (xem dưới) và luôn đóng `Screen`, kể cả khi có lỗi (in `error: …`, mã 1). `Screen` cũng trả terminal về như cũ khi process thoát (`?2004l`, tắt raw mode).

## Màn hình

- Dòng trạng thái (chữ mờ) đổi theo lúc: nhàn rỗi là `<tên thư mục> · <model> <effort> · /keys` (model `auto` khi chưa chọn); đang chạy là `<việc đang làm> 12s · 2 queued · 1 not read yet · Esc stops · Enter steers · Alt+Enter queues`; có phiếu chờ là `needs you: <tiêu đề> · <phím>`; đang nhập lý do Reject là `reject: say what to change · Enter sends · Esc cancels`.
- Dấu nhắc vàng; tin đang soạn nhiều dòng có dấu nhắc `… `, lý do Reject là `reject> `.
- Chữ của model hiện theo từng dòng đã trọn; dòng trống không hiện hai lần liền. Phiếu hiện một lần thành một khung (tiêu đề, nội dung, các lựa chọn đánh số, phím).
- Mở chat cũ (`--continue`, `/chats <n>`) thì hiện lại 20 dòng cuối của nó, và các tin một dòng của nó là lịch sử cho ↑.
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

Lệnh riêng của terminal (phần còn lại của dòng `/…` đi tới server như ở web): `/quit`, `/keys` (bảng phím), `/chats` (liệt kê tối đa 15 chat terminal của thư mục này; `/chats <n>` mở một cái), `/model [tên|auto] [effort]`.

## Phiếu

- Phiếu đang chờ của chat (và của feature chat sở hữu) hiện thành khung có các lựa chọn đánh số. Phiếu đứng đầu là phiếu mà phím trả lời.
- Một dòng **chỉ gồm** một chữ số, `y` hay `n` (không phân biệt hoa thường), rồi Enter, là câu trả lời: số `k` là lựa chọn thứ k, `y` là lựa chọn đầu (Approve), `n` là lựa chọn cuối. Phím đầu tiên không trả lời gì; chữ số không có lựa chọn thì báo `there is no choice 4: 1-3, or y/n` và phiếu vẫn chờ.
- Lựa chọn Reject mở ô lý do (`reject> `); Enter gửi kèm lý do.
- Mọi chữ khác: với phiếu tool là từ chối kèm tin đó (như Enter có chữ ở web), với phiếu khác là một tin steer. Esc từ chối ngay lệnh tool đang chờ.
- Câu trả lời đi qua `POST /api/asks/answer`; 409 (phiếu không còn chờ) thì phiếu bị bỏ khỏi hàng.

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

(`src/ui/held.ts`; test `tests/cli.clean.test.ts`.)

- Process đang giữ một home ghi mình vào `<home>/server.json` (`{pid, port, kind}`, `kind` là `server` hay `chat`) khi nó nghe xong, và tự xoá bản ghi của chính nó khi dừng (`dropHeld(pid)` chỉ xoá bản của pid đó). Bản ghi được tạo bằng ghi độc quyền (`wx`, `claimHeld`) nên hai process khởi động cùng lúc không thể cùng ghi: người thua đóng server của mình. Bản ghi tên đúng cổng mà process này vừa bind là cũ bất kể pid; người khởi động không bao giờ xoá bản ghi mà người khác vừa ghi.
- **Còn sống** = pid tồn tại (`process.kill(pid, 0)`; EPERM cũng tính là còn) **và** luxebots trả lời ở cổng đó (`/api/status`, 401 cũng tính). Bản ghi chết (kill cứng, cổng bị server khác lấy) thì coi như không có.
- `luxebots chat` không `--port`: đi tới cổng của bản ghi còn sống; không có thì nó tự dựng **app nhẹ** ở cổng mặc định 8765, ghi bản ghi `kind: chat`, và dừng app khi thoát. `--port N` nghĩa là đúng cổng đó, và bị từ chối (`this home is served on port P: drop --port`) khi một bản ghi còn sống nêu cổng khác. Nếu không nghe được (cổng bận) thì hỏi `rival` tối đa 3 giây: bản ghi còn sống, hay luxebots đang trả lời ở cổng, rồi nối vào đó (xử lý hai chat khởi động cùng lúc, hay server cũ chưa có bản ghi).
- **App nhẹ** (`compose(..., light = true)`, `chatApp(cwd)`): repo của nó là thư mục đang chạy (không có `workspaces/`), không có inbox, không có app chat, và không có gì chạy khi không ai gọi (không chạy tiếp việc bị cắt ngang, không đồng hồ routine, không digest). Nó chỉ trả lời request, và dừng cùng chat.
- **Lệnh mặc định (`luxebots`) và `serve` từ chối khởi động** cạnh bản ghi còn sống, nói ai đang giữ: `luxebots: this home is already served by a terminal chat (pid 1234) on port 8765`, mã 1. Đây là thay đổi hành vi của server (lý do: hai process trên một home thì routine và digest gửi hai lần, và hai app ghi cùng `events.db`).
- SIGINT, SIGTERM, SIGHUP dừng app trong process rồi kết thúc process (mã 130 với chat); bản ghi cũng bị xoá khi process thoát.
- Server công ty (401) không được hỗ trợ: terminal không có khoá cá nhân để gửi; `luxebots chat` báo `port N is a company server, which is not supported yet` và thoát 1.

## Giới hạn

- Không gửi ảnh từ TUI.
- Tin mà luồng bỏ lỡ lúc mất kết nối không được phát lại; trạng thái đang chạy và các phiếu đang chờ thì được đọc lại khi luồng lên (và có dòng `reconnected`).
- Tin một dòng của chat cũ mới vào lịch sử ↑; tin nhiều dòng thì không.
- Chỉ hiện chat terminal của chính thư mục này ở `/chats`.
- Ctrl+Enter và Alt+Enter cùng xếp follow-up; terminal nào giữ một phím cho mình (Windows Terminal lấy Alt+Enter cho toàn màn hình) thì dùng phím kia. Chưa thử trên mọi terminal.
- SIGINT, SIGTERM, SIGHUP trong process thật chưa được test (chỉ bằng test với bộ xử lý dùng chung).
