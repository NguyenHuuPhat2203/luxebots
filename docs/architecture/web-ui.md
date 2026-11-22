# Web UI

Thiết kế, bố cục, composer, stream và subagent, lịch sử, icon, chuông.
Quay lại [core.md](core.md).

## Design

(2026-11-16, thay bản graphite tối 2026-11-06; `app.css`):

- Chủ đề = một văn phòng sáng nhìn từ ngoài vườn, bên cạnh là bàn của người ký duyệt việc của team AI.
- Mặc định sáng (`:root`): nền xanh trời nhạt `--bg`, khối trắng bo tròn. Theme tối (`[data-theme=dark]`) là cùng văn phòng lúc chạng vạng; chỉ bật khi người dùng bấm nút (`localStorage["theme-pick"]`).
- Bo góc theo cấp: khối càng lớn góc càng tròn (`--r-sm` 10px ô nhập/nút, `--r-md` 14px card/popover, `--r-lg` 18px phiếu cổng, `--r-xl` 24px sân khấu và panel); chip và nút Send là viên thuốc.
- Dữ liệu (id, cost, tool call, DAG, team strip) bằng Azeret Mono, văn xuôi agent bằng Instrument Sans 15px (`.line.prose`).
- Điểm nhấn duy nhất: **gate slip** = tờ giấy nhớ vàng (`--paper`), tiêu đề đọc được ("The plan is ready for your review"), Approve = nút mực đen, sau khi quyết có dấu Approved/Rejected; chỉ nó trượt vào.
- Vàng hướng dương (`--accent`) chỉ cho phía con người (lead, Send, cursor, bong bóng tin của người); chỗ vàng là chữ hoặc viền focus thì dùng `--accent-ink` cho đủ tương phản. Không tím.
- Không `·` nối meta, không uppercase, không emoji.
- Fonts từ Google Fonts, fallback system.

## Bố cục

(2026-11-06, bo khối 2026-11-16):

- Hai khối bo tròn trên nền, cách nhau 12px: văn phòng 3D là sân khấu chính (3/4, `.stage`, xem [office.md](office.md)), chat là panel phải (`minmax(380px, 25vw)`): đầu panel = wordmark + tìm + bộ nhớ + kết nối + chuông + picker repo + quota; giữa = transcript + gate slip; cuối = composer.
- DAG/team strip nhỏ (node 150×34, 11px) nổi như HUD mờ ở góc trên-trái sân khấu.
- Không còn `#office` riêng.

## Đầu panel

Picker repo + thanh quota (2026-11-10: bỏ ô chọn kênh Lead/feature và DAG pipeline của feature), dưới đó **danh sách chat** (2026-11-11, `ChatList.tsx`):

- một `<select>` các chat (`GET /api/chats`: tiêu đề = câu đầu, nguồn web/vscode, thời gian, chi phí) + nút New chat (`web:<8hex>` tạo phía client).
- Chọn chat → transcript của chat đó (`GET /api/log?channel=`), gửi tin/lệnh kèm `chat` để chat tiếp đúng session đó, kể cả chat bắt đầu từ VS Code.
- TeamStrip hiện thêm tên agent custom khi nó chạy.

**Tìm** (2026-11-17, `Search.tsx`, `GET /api/search?q=`, `UiLog.search`):

- mọi dòng đã lưu của project (chat và feature, trừ delta và quota), không phân biệt hoa thường với mọi chữ (`re.IGNORECASE`, nên "đăng NHẬP" khớp "Đăng nhập"), mới nhất trước, tối đa 30, mỗi kết quả một đoạn ~160 ký tự quanh chỗ khớp, chỗ khớp tô màu vàng nhạt;
- bấm kết quả → mở chat của nó (của feature thì mở chat sở hữu feature); dòng đó có trên màn hình (`data-row`) thì cuộn tới và nháy; dòng nằm trong thẻ feature thì chỉ mở chat;
- quét log từ mới về cũ tới khi đủ (`ponytail`: FTS5 của SQLite khi log lớn).

**Bộ nhớ** (2026-11-17, `Memory.tsx`): nút sách mở popover có hai phần. Phần **Facts** (chỉ hiện khi có fact, 2026-11-20) liệt kê fact sống của đồ thị bộ nhớ, mới trước: id, câu, `about`, ai ghi, nguồn; huy hiệu chữ `changed since` (file nguồn đã đổi) hoặc `waiting` (chờ cổng); hai nút chữ `Forget` (đóng fact, giữ làm lịch sử) và `Delete` (xoá hẳn, có hỏi `confirm`), gọi `POST /api/memory/facts/{id}/forget` và `DELETE /api/memory/facts/{id}`. Phần dưới là danh sách file auto memory, sửa hoặc xoá từng file; xem "Bộ nhớ của agent" trong [agents.md](agents.md).

**Kết nối** (`Connections.tsx`): nút phích cắm cạnh nút bộ nhớ, mở popover có hai thẻ Telegram và Discord, cùng chạy lệnh `/telegram` và `/discord` qua `POST /api/connections/<app>` `{command}` → `{reply, status}`. App giữ `GET /api/connections` (`{telegram: Status, discord: Status}`, id là chuỗi, không có token), tải lại khi mở trang, mỗi 2 giây khi popover mở, và khi stream đẩy `{type: "connections"}`; tin này App bắt ngay ở `onmessage`, không vào `msgs`, transcript hay office. 404 (company server) thì ẩn nút.
- Thẻ chưa nối: các bước cài kèm link (@BotFather; Developer Portal), ô token `type=password` `autocomplete=off`, nút Connect. Token chỉ nằm trong state của ô, xoá ngay khi gửi, không vào `localStorage`; câu trả lời (vd. token bị từ chối) hiện dưới ô.
- Thẻ đã nối: `@name` và on/off hoặc lỗi cuối; "How to reach" (link `t.me`, hoặc link mời Discord kèm cách nhắn bot); hộp Bot và Reports (`on|off`, `reports on|off`); "Waiting for you" với Ignore và Allow (`ignore|allow <id>`); "Can talk" với Remove (`deny <id>`); Disconnect có `confirm`.
- Số trên nút = số yêu cầu đang chờ. Palette lệnh vẫn có `/telegram` và `/discord`, gợi ý thêm "or Connections in the header".

Bốn popover (tìm, bộ nhớ, kết nối, chuông) đóng cùng một cách: bấm ra ngoài hoặc Esc (`useDismiss` trong `Bell.tsx`).

## Icon = asset

(2026-11-10):

- Không dùng ký tự (☀ ✓ ⚙ …) làm icon.
- SVG Lucide (ISC, `LICENSE` kèm theo) lưu trong repo ở `web/public/assets/icons/`, Vite chép vào `dist/assets/icons/`, server serve qua mount `/assets`.
- `Icon.tsx` vẽ bằng CSS `mask` + `background: currentColor` nên icon ăn theo màu chữ và theme.
- Thêm icon: tải file SVG vào thư mục đó, thêm tên vào `IconName`.

## Composer

Model sonnet/opus/haiku + effort.
Gõ `/` mở bảng lệnh (`COMMANDS` trong `Composer.tsx`, phản chiếu `HELP` của `ui/commands.ts`): ↑↓ chọn, Tab/Enter điền, Enter lần nữa gửi.
Composer không khoá khi agent đang làm: tin gửi lúc đó (chat web, hoặc chat VS Code đang mở trên web) đi thẳng vào lượt của developer và hiện nhãn `while it works` (xem "Lái khi đang làm" trong [agents.md](agents.md)).

## Lệnh có lựa chọn → menu từng bước

(2026-11-10, `CommandBox.tsx`):

- Chọn `/login`, `/settings`, `/agents`, `/delete` trong palette (hoặc gõ đủ tên rồi Enter) mở một danh sách phía trên ô nhập, cùng kiểu với palette: ↑↓ di chuyển, Enter chọn (mục có `›` mở bước tiếp), Esc lùi một bước hoặc đóng.
- Mọi lệnh khai báo bằng một cây dữ liệu `Step` (`options` hoặc `input`), ví dụ `/settings` → role → model → effort, `/login` → subscription (gửi lệnh rồi hỏi code) hoặc API key (ô password).
- Mỗi nhánh kết thúc bằng 1 lệnh text gửi qua `POST /api/lobby` như cũ.
- Lệnh không có lựa chọn (`/status`, `/logout`, `/clear`, `/new`, `/compact`) gửi thẳng.

## Streaming & subagent UI

(2026-11-06):

- `TraceEvent` có `call` (id tool call) và `parent` (id Agent call mà bước đó chạy bên trong).
- Stream: `content_block_start` → delta `{start:true}` mở dòng live (mảnh JSON tham số tool mang `{json:true}`, thấy prompt đang được gõ); `text` thay dòng live text, `tool_use` thay dòng live cùng `call`.
- Subagent native của Claude Code không stream token (chỉ AssistantMessage có `parent_tool_use_id`), nhưng CLI phát `Task*` → `TraceEvent(kind=task)` với tiến độ ("Reading test_calc.ts") và `summary` khi xong.
- Agent chạy nền trả `tool_result` ngay (`input.async`, từ `isAsync` của SDK) nên card chỉ "done" khi task về trạng thái terminal.
- UI:
  - `AgentCard` (avatar, mô tả, dot nhấp nháy + bước đang làm, 2 bước gần nhất, kết quả),
  - `TeamStrip` ở lobby (lead + team, sáng khi đang chạy, ✓ khi xong),
  - dòng mới trượt vào (`rise`), card đang chạy "thở" (`breathe`); tắt khi `prefers-reduced-motion`.

## Delta song song

UI gộp delta theo (feature, role), tìm ngược dòng live gần nhất.

## Lịch sử

Mọi message UI (trừ `delta`, `state`, `decision`) ghi bảng `log` trong `events.db` kèm `id`; `GET /api/log?channel=<chat hoặc fid>`.
UI nạp một lần/kênh, dedupe theo `id` với SSE.
Restart server không mất transcript.

## Chuông: hộp "cần anh"

(2026-11-15, ba tab từ 2026-11-16; `web/src/Bell.tsx`, `App.tsx`, `Sidebar.tsx`)

Một chỗ cho mọi thứ đang muốn con người, dù đang mở chat nào. Chỉ nằm trong trang web, không có thông báo ở mức hệ điều hành.

- **Needs you**: feature đang chờ ở cổng (`Feature.waiting` từ `GET /api/features`), được đếm cho tới khi cổng được trả lời;
  và feature tự dừng (`state: halted`, lý do ở `Feature.halted`), được đếm cho tới khi được mở một lần (`localStorage["bell-ack"]`).
- **For your info**: ghi chú có `at` của các chat trong `FEEDS` (`web:inbox`, `web:routines`).
  Chưa đọc cho tới khi tab này đã được nhìn rồi đóng danh sách, hoặc chat đó đang ở trên màn hình.
- **Done**: ghi chú đã đọc, feature dừng đã mở, và feature đã `deployed`.
- Mỗi yêu cầu của người lạ (từ `Connections`) là một dòng trong Needs you: "<name> wants to chat on <App>" kèm câu đầu; bấm thì mở bảng Connections. Hết khi yêu cầu được Allow hoặc Ignore.
- Số trên chuông = Needs you + For your info. Số trên tiêu đề tab trình duyệt vẫn là số cổng đang chờ.
- Bấm một cổng: `App.openGate` đặt `front` = feature đó (phiếu ở `gate-dock` ưu tiên `front`) và mở chat sở hữu nó.
  Bấm ghi chú hoặc feature: mở chat của nó.
- `GET /api/features` có thêm `title` (tiêu đề spec, chưa có thì đầu request) và `halted`.
- Đã thử trên trình duyệt (2026-11-16): 2 cổng spec + 1 feature dừng + 1 báo cáo routine → số 4;
  mở feature dừng thì còn 3 và nó sang Done; nhìn tab For your info rồi đóng thì báo cáo sang Done.
