# Web UI

Thiết kế, bố cục, composer, hàng đợi và dock, transcript, stream và subagent, API, lịch sử, icon, chuông.
Quay lại [core.md](core.md).

## Design

(2026-11-23, thay bản sáng 2026-11-16; `app.css`):

- Chủ đề = chat kiểu Orca Bot màu xám trung tính là màn chính, bàn của người ký duyệt việc của team AI; văn phòng trên sân thượng một thành phố (xem [office.md](office.md)) nằm ở view Office, cạnh chat.
- Mặc định tối (`:root`). Theme sáng là `[data-theme=light]`, chỉ khi người dùng đã bấm nút và `localStorage["theme-pick"]` là `light` (`initialTheme()` trong `shared.tsx` trả `dark` cho mọi giá trị khác).
- Token: nền `--bg`, `--surface`, `--surface-2`, `--raised`; chữ `--fg`, `--prose`, `--muted`, `--dim`; viền `--border`, `--border2`; cỡ chữ `--t-prose` 14px, `--t-ui` 13px, `--t-label` 12px, `--t-meta` 11px, `--t-mono` 12.5px; khoảng cách `--s-1` đến `--s-6` (4 đến 32px).
- Bo góc theo cấp: `--r-xs` 5px, `--r-sm` 8px (ô nhập, nút), `--r-md` 12px (card, popover), `--r-lg` 14px, `--r-xl` 18px (sân khấu và panel); chip là viên thuốc, nút Send và Stop tròn. Nút cao 32px (`--btn-h`); nút icon là ghost 28px (không viền, chỉ hiện nền khi trỏ hay mở).
- Chữ: Inter cho giao diện, JetBrains Mono cho dữ liệu (id, cost, tool call, code); văn xuôi agent không có khung, màu `--prose`.
- Điểm nhấn duy nhất: **gate slip** = tờ giấy nhớ vàng (`--paper`, giữ vàng cả trong theme tối, mực vẫn đen), tiêu đề đọc được ("The plan is ready for your review"), Approve = nút mực đen, sau khi quyết có dấu Approved/Rejected; chỉ nó trượt vào.
- Vàng hướng dương (`--accent`) chỉ cho phía con người (lead, Send, cursor, bong bóng tin của người, "needs you"); chỗ vàng là chữ hoặc viền focus thì dùng `--accent-ink` cho đủ tương phản. "Đang chạy" là trung tính (màu chữ): chấm, chip, node DAG, card, con trỏ. Không tím. Màu vai trò của agent không dùng vàng đó: ai-engineer là xanh chanh (`--lime`, `#84cc16` trong office), agent custom bỏ dải hue vàng, tím, đỏ và xanh lá (`colorFor`, để tên agent không giống một dấu trạng thái); riêng tech-lead còn vàng, chờ chủ repo quyết. Link trong Settings dùng `--fg` kèm gạch chân, không phải `--accent-ink`.
- Không `·` nối meta, không uppercase, không emoji. Chỗ dùng `·`: dòng trạng thái, pill model và chuỗi `$0.042 · 31s` (hết lượt). Khối tool và bảng job nối bằng ` - `.
- Fonts từ Google Fonts (Inter 400/500/600, JetBrains Mono 400/500), fallback system.

## Bố cục

(2026-11-06, bo khối 2026-11-16, tối 2026-11-23):

- Hai view (2026-11-23), đổi bằng công tắc `Chat | Office` ngay sau wordmark (`<fieldset class="views">`, hai nút `aria-pressed`) hay phím **Ctrl+\\** ở bất cứ đâu, kể cả trong composer (bắt ở pha capture như Ctrl+O, chặn phím của trình duyệt nếu có); view chọn được nhớ trong `localStorage["view"]`, mặc định `chat`; `.app` mang `data-view`.
  - **Chat** (mặc định): chỉ có panel chat, một khối bo tròn ở giữa, rộng tối đa 960px. Ô chọn workspace và ô chọn chat co theo chữ của chúng; New chat và ⋯ vẫn ở mép phải. Settings và bảng Agents phủ lên chính panel này (`.panel` là `position: relative`).
  - **Office**: hai khối bo tròn trên nền, cách nhau 10px: văn phòng 3D là sân khấu bên trái (`.stage`, xem [office.md](office.md)), chat là panel phải (`minmax(400px, 30vw)`), như trước. Sân khấu chỉ dựng khi view này mở: chunk three tải lần đầu mở, rời view thì giải phóng (`Stage.dispose`).
  - Popover của hàng đầu (tìm, bộ nhớ, chuông) rộng tối đa 400px, bám mép phải, nên ở view Chat vẫn cỡ như panel cạnh office.
  - Trên điện thoại, view Chat vừa màn hình; wordmark nhường chỗ (cắt `…`) khi hàng đầu không đủ.
- Panel, từ trên xuống: đầu panel (wordmark, công tắc `Chat | Office`, nút icon ghost: tìm, bộ nhớ, kết nối, Settings, chuông, theme; ô chọn repo; hàng chat = ô chọn "tiêu đề ⌄", nút New chat, menu ⋯); khung chat (transcript + gate slip); `.dock` (bảng job, bảng tiến độ, hàng đợi); composer; dòng trạng thái. Thanh quota không còn ở đầu panel: nó là một phần của dòng trạng thái.
- DAG/team strip nhỏ (node 150×34, 11px) nổi như HUD mờ ở góc trên-trái sân khấu (chỉ ở view Office; ở view Chat, bảng job và khối Task cho thấy cùng điều đó).
- Không còn `#office` riêng.

## Đầu panel

Picker repo (2026-11-10: bỏ ô chọn kênh Lead/feature và DAG pipeline của feature; 2026-11-23: thanh quota chuyển xuống dòng trạng thái), dưới đó **danh sách chat** (2026-11-11, `ChatList.tsx`):

- một `<select>` các chat trong khung `.chat-pick` có mũi tên (`GET /api/chats`: chữ của mục là tiêu đề = câu đầu, đầy đủ; CSS cắt bằng dấu `…` theo bề rộng của ô đóng; nguồn web/vscode, thời gian và chi phí nằm ở `title` của mục) + nút icon New chat (`web:<8hex>` tạo phía client, có `aria-label`).
- Chọn chat → transcript của chat đó (`GET /api/log?channel=`), gửi tin/lệnh kèm `chat` để chat tiếp đúng session đó, kể cả chat bắt đầu từ VS Code.
- TeamStrip hiện thêm tên agent custom khi nó chạy.

**Tìm** (2026-11-17, `Search.tsx`, `GET /api/search?q=`, `UiLog.search`):

- mọi dòng đã lưu của project (chat và feature, trừ delta và quota), không phân biệt hoa thường với mọi chữ (`re.IGNORECASE`, nên "đăng NHẬP" khớp "Đăng nhập"), mới nhất trước, tối đa 30, mỗi kết quả một đoạn ~160 ký tự quanh chỗ khớp, chỗ khớp tô màu vàng nhạt;
- bấm kết quả → mở chat của nó (của feature thì mở chat sở hữu feature); dòng đó có trên màn hình (`data-row`) thì cuộn tới và nháy; dòng nằm trong thẻ feature thì chỉ mở chat;
- quét log từ mới về cũ tới khi đủ (`ponytail`: FTS5 của SQLite khi log lớn).

**Bộ nhớ** (2026-11-17, `Memory.tsx`): nút sách mở popover có hai phần. Phần **Facts** (chỉ hiện khi có fact, 2026-11-20) liệt kê fact sống của đồ thị bộ nhớ, mới trước: id, câu, `about`, ai ghi, nguồn; huy hiệu chữ `changed since` (file nguồn đã đổi) hoặc `waiting` (chờ cổng); hai nút chữ `Forget` (đóng fact, giữ làm lịch sử) và `Delete` (xoá hẳn, có hỏi `confirm`), gọi `POST /api/memory/facts/{id}/forget` và `DELETE /api/memory/facts/{id}`. Phần dưới là danh sách file auto memory, sửa hoặc xoá từng file; xem "Bộ nhớ của agent" trong [agents.md](agents.md).

**Settings** (2026-11-22, `Settings.tsx`, `App.tsx`): nút bánh răng (và nút phích cắm, mở thẳng tab Connections) mở một tấm che lên sân khấu (`.settings`, `inset` 12px, trên office và HUD) và khung chat bên phải vẫn dùng được; ở view Chat tấm che phủ lên panel chat. Đóng bằng nút Close hoặc Escape; Escape đóng thứ ở trong cùng trước: popover (`useDismiss` nghe ở `document`, pha capture, và gọi `preventDefault()` khi đóng), ô composer và hộp lệnh (cũng `preventDefault()`: Escape gõ trong composer chỉ đóng palette, không bao giờ đóng Settings), rồi mới tới Settings, nghe ở `window`, pha bubble, và bỏ qua phím đã `defaultPrevented`. Không dựa vào tên class CSS. Năm tab, mỗi tab tải khi được mở và sau mỗi thao tác:

| Tab | GET | Gửi (`POST {command}` → `{reply, status}`) |
|---|---|---|
| Account (`Account.tsx`) | `/api/account` | `/login subscription`, `/code <code>`, `/login api <key>`, `/logout` (hỏi `confirm`) |
| Models (`Models.tsx`) | `/api/settings` | `/settings <role> <model> [effort]`, `/settings <role> default`, `/settings cache <default\|5m\|1h>`, `/settings flows on\|off`, `/settings approval yolo\|write\|always-ask` |
| Connections (`Connections.tsx`) | `/api/connections`, `/api/inbox` | `/telegram`, `/discord`, `/slack` qua `POST /api/connections/<app>`; `/inbox …` qua `POST /api/inbox` |
| Routines (`Routines.tsx`) | `/api/routines` | `/routine run\|pause\|resume\|rm\|slack <id> …`, và form Add |
| Scorecard (`Scorecard.tsx`) | `/api/scorecard` | `/retro` (Refresh) |

- Tab ẩn nếu server không cho: trang chỉ hỏi `/api/status` một lần mỗi lần tải (`main.tsx`; 401 → `Login`) và chuyển body xuống `App`. Account và Models là tab của admin nên ẩn khi `admin` là false (`hiddenTabs` trong `types.ts`, không probe nữa); chỉ Routines còn probe `/api/routines` một lần, 403 hoặc 404 (company server) thì bỏ tab; Connections ẩn khi `GET /api/connections` là 404. Lệnh trơn mà tab của nó bị ẩn thì không mở gì mà gửi dòng trơn qua chat như trước (vd. `/status` của người không phải admin).
- Tab chỉ gửi đúng dòng lệnh người ta gõ tay, không ghi vào chat, không ghi log. Dòng ghép từ form nằm ở `lines.ts` (`settingsLine`, `routineLine`; test `tests/web_lines.test.ts`).
- Ô bí mật (API key, URL Slack): `type=password`, `autocomplete=off`, chỉ nằm trong state của ô và xoá khi server đã trả lời (còn nguyên chỉ khi request hỏng: không có trả lời, hoặc 4xx/5xx như 403, 404), không vào `localStorage`. Lỗi mạng hay lỗi của server thành dòng trả lời của tab (`useRun` dựng trên `call` của `api.ts`), không ném lên console. Mỗi thẻ Telegram/Discord cũng chạy qua `useRun`: nút khoá tới khi có câu trả lời, lỗi của server (`error`) hiện dưới thẻ. Nút đang chạy bị khoá và hiện `working…` tới khi có trả lời. Mỗi tab dưới đây kết thúc bằng một `TabStatus` (`shared.tsx`): lỗi tải, dòng `Loading…` khi chưa có dữ liệu, và câu trả lời của lệnh vừa chạy; đều là vùng `role=status` hoặc `alert`.
- Account: đang đăng nhập hay không, bằng gì, email, quota. Chưa đăng nhập thì sau Use subscription hiện link đăng nhập (từ câu trả lời) và ô code. Không bao giờ hiện key.
- Models: bảng mọi vai trò và subagent, ô model (mặc định, các model server cho, `codex` chỉ cho vai trò server báo `codex: true` = vai trò này được dùng Codex; model đang lưu mà không có trong danh sách vẫn hiện), ô effort (khoá khi model là mặc định, vì lệnh cần model), ô cache, ô "Feature flow" (on/off, gửi `/settings flows on|off`, hiện trạng thái từ `settingsStatus.flows`; mặc định off; khi off, `GET /api/features` rỗng nên không có phiếu cổng, chuông, DAG hay hình người ở cổng trong văn phòng).
  - Ô "Tool approval" (yolo, write, always-ask; gửi `/settings approval <chế độ>` như ô Feature flow, đọc `SettingsStatus.approval`): dòng nhỏ bên cạnh nói developer của chat hỏi anh trước những gì (`APPROVALS` trong `types.ts`, một test so với `APPROVALS` của server). Đổi có hiệu lực từ lượt chạy kế của developer.
- Connections: thẻ Telegram, Discord, Slack (như dưới đây) và thẻ **Outlook inbox**: nguồn (Microsoft, mock, chưa cài), hộp thư, giờ digest, số ngày giữ, Slack có hay không (không bao giờ URL), chi phí; nút Setup (client id, tenant id), Use mock, Sign in (mở trình duyệt trên máy chạy server), Turn on/off, Skip và Remove người gửi, Keep n ngày, Slack (password) và Off, **Fetch now** gửi `/inbox` vào chat `web:inbox` như gõ ở đó rồi chuyển sang chat đó (nút khoá vài giây sau mỗi lần bấm, tránh gửi đôi).
- Routines: mỗi routine có loại, lịch, model, nội dung, Slack, lần chạy trước, lần chạy tới (`due` khi đã quá giờ, `none` khi đang dừng), chi phí; Run now, Pause/Resume, Delete (`confirm`), Slack; nội dung chỉ hiện với custom, report, news (cleanup và memory dùng prompt nội bộ của agent). Form Add ghép `/routine add|cleanup|report|news|memory <when> [model] [what]`.
- Scorecard: số liệu `/stats` có cấu trúc (tổng, theo tuần, tỉ lệ ký lần đầu, cổng qua không cần người, chi phí mỗi thay đổi, trung bình feature đã deploy, check hỏng, cache; card "Changes" cho các thay đổi của chat developer: đóng bởi check hay người, bị trả lại, check hỏng, chi phí mỗi thay đổi được duyệt, theo tuần; card "Features" ẩn khi chưa có feature) và đề xuất của `/retro` (trường `retro` của body): Refresh gửi `/retro` (một lần gọi model, có chi phí), Apply n gửi `/retro apply n` vào chat đang mở như gõ ở đó (nút khoá vài giây sau mỗi lần bấm).

**Kết nối** (`Connections.tsx`, nay là một tab của Settings): một thẻ cho mỗi app trong `GET /api/connections` (hiện là Telegram, Discord và Slack), cùng chạy lệnh `/telegram`, `/discord` và `/slack` qua `POST /api/connections/<app>` `{command}` → `{reply, status}`. Ô token của thẻ chưa nối mặc định là "<nhãn> bot token"; `APPS` có thể đặt nhãn và placeholder riêng cho một app (`token`): thẻ Slack hỏi cả hai token trong một ô (`xapp-… xoxb-…`, cách nhau một dấu cách) và các bước của nó nhắc tới `docs/slack-app-manifest.json`. App giữ `GET /api/connections` (`{<tên app>: Status}`, `Status.label` là tên hiển thị, id là chuỗi, không có token), tải lại khi mở trang, mỗi 2 giây khi tab mở, và khi stream đẩy `{type: "connections"}`; tin này App bắt ngay ở `onmessage`, không vào `msgs`, transcript hay office. 404 (company server) thì ẩn nút phích cắm và tab.
- Thẻ chưa nối: các bước cài kèm link (@BotFather; Developer Portal), ô token `type=password` `autocomplete=off`, nút Connect (hiện `working…` khi đang chạy). Token chỉ nằm trong state của ô, xoá khi server đã trả lời (còn nguyên chỉ khi request hỏng), không vào `localStorage`; câu trả lời (vd. token bị từ chối, vẫn HTTP 200) hiện dưới ô bằng `TabStatus`.
- Thẻ đã nối: `@name` và on/off hoặc lỗi cuối; "How to reach" (link `t.me`, hoặc link mời Discord kèm cách nhắn bot); hộp Bot và Reports (`on|off`, `reports on|off`); "Waiting for you" với Ignore và Allow (`ignore|allow <id>`); "Can talk" với Remove (`deny <id>`); Disconnect có `confirm`.
- Số trên nút phích cắm = số yêu cầu đang chờ; bấm nút (hay một dòng của chuông) mở Settings ở tab Connections. Không còn popover Connections. Palette lệnh vẫn có `/telegram`, `/discord` và `/slack`, gợi ý thêm "or Connections in the header".

**Menu ⋯ của chat** (`ChatList.tsx`): cạnh nút New chat, một popover cho chat đang mở; mỗi mục gửi qua chat như gõ ở đó: New session (`/new`), Compact (`/compact`), Clear history (`/clear`, hỏi `confirm`), Save as skill (`/learn`).

Các popover (tìm, bộ nhớ, ⋯, chuông, và nút phích cắm, bánh răng) dùng chung class `.pop` (nút + vùng chứa), `.pop-panel` (tấm bên dưới), `.pop-list` (danh sách); khối của tab Settings là `.card`, dòng chữ mờ của nó là `.note`, danh sách trong khối là `.card-list` (chữ trong chat vẫn là `.line.note`). Các popover đóng cùng một cách: bấm ra ngoài hoặc Esc (`useDismiss` trong `shared.tsx`, cùng chỗ với `ago`, `initialTheme`, `quotaText`, `useTablist`, `useRun`, `useResource`, kiểu `Subscribe`; `jsonInit`, `call` và `post` ở `api.ts`).

## Lỗi, cổng bị từ chối, trợ năng

(2026-11-22)

- **`call(url, init?)`** (`api.ts`, thuần, không React; `feed.ts` dùng được) là cách trang nói với server: không bao giờ ném, trả `{ok: true, body}` hoặc `{ok: false, error, status}` (`error` của server; `error <status>` khi thân không phải JSON, như 500 dạng chữ; hay "The server did not answer." với `status` 0). `status` cho chỗ cần 401, 403, 404. Mọi lời gọi của trang đi qua nó: `useRun`, `useResource` (403/404 thành "This server does not offer this.", lỗi khác hiện lý do của server), `loadConns` (404 → không có nút kết nối), `loadHistory`, danh sách lệnh của Composer, `Login` (401 → "This server does not know that key.", lỗi khác hiện lý do của server), `main.tsx` (401 → `Login`), `send`, `answer`, Memory, Search, đổi repo (hiện lỗi dưới ô chọn, vd. "unknown workspace"), `refresh`, `refreshChats` và `fetchAsks`. Ngoại lệ: luồng SSE (`EventSource`) và icon SVG (`badge.ts`).
- **Câu trả lời bị từ chối**: `onAnswer` của `AskCard` trả `Promise<string | null>` (`null` khi server nhận, không thì lý do bị từ chối). Phiếu chỉ đóng dấu Approved/Rejected (Denied với lệnh tool) khi server nhận; khi server từ chối (vd. `400 invalid plan: …` cho kế hoạch sửa tay, `409 nothing waits at …`) lý do hiện ngay trên phiếu (dòng `.ask-err`, `role=alert`, xoá ở lần thử kế tiếp) và thành một dòng trong chat đang mở; phiếu và ô sửa giữ nguyên để sửa rồi gửi lại. Trong lúc chờ, bấm lần hai bị bỏ qua.
- **Phiếu sống và bản ghi**: `AskCard` chỉ là phiếu sống (ở `gate-dock`); phiếu trong transcript là `GateRecord` (tiêu đề, nội dung, ảnh chụp), cùng dùng `GateHead` và `GateShots`. Câu hỏi của spec đọc từ `SpecData` (`wire.ts`). Chi tiết ở "Phiếu (slip)".
- **Memory**: lỗi của server hiện trong popover (`.pop-note`, `role=alert`); sửa file lỗi thì ô sửa và chữ đang gõ còn nguyên, chỉ đóng khi server nhận. Mọi form một-hai ô của Settings (`FieldForm.tsx`: Account, thẻ Telegram/Discord, Outlook inbox, Slack của routine) cắt khoảng trắng, không gửi khi ô trống, và xoá ô khi server đã trả lời; chữ gõ chỉ còn nguyên khi request hỏng (không có trả lời, hoặc 4xx/5xx như 403, 404). Lệnh mà server từ chối bằng chữ trong câu trả lời (vd. "not an Anthropic API key") vẫn trả HTTP 200 nên ô vẫn xoá; lý do hiện dưới form. Form Add của Routines thì chỉ xoá ô "what" khi `run` báo ok, cùng quy tắc.
- **`App` / `Log`**: `App` giữ điều hướng (chat đang mở, phiếu ở phía trước, Settings), hành động (`deliver`, `onSend`, `onFollowUp`, `onDequeue`, `onStop`, `approve`, `answer`), hàng đợi (`useQueues`) và bố cục; phần thuần của transcript là `chatView(msgs, features, selected)` trong `feed.ts` (`items` với các lượt chạy của feature xen theo `id` dòng, `slips`, `steps`/`results`/`tasks`/`activity`, `turnCalls`, `turnResult`, `leadBusy`; test `tests/web_feed.test.ts`). Phiếu không còn nằm trong `chatView`: xem "Phiếu (slip)". `Log.tsx` giữ cuộn: dính đáy khi có dòng mới trừ khi người dùng cuộn lên, dính lại khi dòng cuối là của người, và nhảy tới dòng của kết quả tìm rồi nháy. Prop `running` của `Log` bắt buộc và là `busy` của `App`, tức trạng thái lượt do server nói (xem "Stream và subagent"); prop `marks` là dấu `delivered`/`back` của `useFeed` (nhãn của tin steer, xem "Transcript").
- **`Sidebar({me, children})`** chỉ dựng đầu panel; `App` đưa vào Search, Memory, nút phích cắm, nút bánh răng và chuông làm children. `ThemeToggle.tsx` tự giữ theme. `Settings` chỉ giữ khung (các tab, Close, Escape) và để `App` vẽ tab đang mở (`children(tab)`), nên không chuyền prop chỉ để chuyền tiếp.
- **Dạng của `input` một trace** (`TaskInput`, `ResultInput`, `AgentInput` trong `types.ts`) được đọc ở một chỗ: `agentName`, `agentInput`, `taskInput`, `resultInput` trong `feed.ts`; `subagentDone` và `subagentState` cũng ở đó, và office (`director.ts`) dùng lại chúng; một cách ghi thời lượng duy nhất là `fmtDur` trong `blocks.ts` (`184ms`, `1.2s`, `1m28s`, `1m02s`), dùng ở transcript, khối Thought và office. `subagentState(task, result)` là `running`, `done` hay `failed`, một cách đọc cho card, DAG và office: `failed` khi dòng `task` kết thúc bằng bất cứ gì khác `completed` (failed, killed, stopped); agent chạy nền mà dòng `task` cuối là `running` rồi `tool_result` về bình thường là `done`.
- **Trợ năng**: tablist của chuông và của Settings dùng chung hook `useTablist` (`shared.tsx`): mũi tên trái phải, Home, End, đi vòng, tab chọn nhận focus; chuông còn có tabpanel; palette lệnh là combobox (`aria-controls`, `aria-activedescendant`); danh sách quyết định của phiếu và hộp lệnh có `aria-activedescendant`; ô chọn chat và ô chọn workspace có `aria-label`; vùng `role=status` của `Log` đọc tin của chat đang mở mà `subscribe` của `useFeed` đưa tới (câu của developer, kết quả, ghi chú; luồng SSE và các dòng riêng của trang như lỗi 409, do `notify` báo cho cùng người nghe), còn lịch sử nạp bằng `load` không đi qua đó nên không bao giờ bị đọc lên; vùng khác đọc cổng vừa tới; đóng Settings thì focus về nút bánh răng.

## Icon = asset

(2026-11-10):

- Không dùng ký tự (☀ ✓ ⚙ …) làm icon.
- SVG Lucide (ISC, `LICENSE` kèm theo) lưu trong repo ở `web/public/assets/icons/`, Vite chép vào `dist/assets/icons/`, server serve qua mount `/assets`.
- `Icon.tsx` vẽ bằng CSS `mask` + `background: currentColor` nên icon ăn theo màu chữ và theme.
- Thêm icon: tải file SVG vào thư mục đó, thêm tên vào `IconName`.
- Bộ hiện có (2026-11-23, 40 icon): `sun`, `moon`, `check`, `x`, `chevron-right`, `chevron-down`, `wrench`, `hourglass`, `corner-down-right`, `bell`, `search`, `book-open`, `plug`, `settings`, `ellipsis`, `arrow-up`, `square`, `plus`, `image`, `copy`, `list-checks`, `list-tree`, `at-sign`, `keyboard`, `pencil`, `trash-2`, `terminal`, `file-pen`, `file-search`, `globe`, `bot`, `circle`, `circle-check`, `circle-x`, `circle-dot`, `loader-circle`, `clock`, `triangle-alert`, `git-branch`, `eye`.
- **Avatar** (`Avatar.tsx`): đầu chibi bằng SVG nhỏ, mặt lấy từ `lookFor(name)` của `office/colors.ts` (cùng gương mặt với figure 3D), cổ áo màu role (`colorFor`); agent custom lấy mặt từ hash tên.

## Composer

(2026-11-23; `Composer.tsx`, `compose.ts` phần thuần, `ModelPill.tsx`, `FilePicker.tsx`, `composer.css`; test `tests/web_composer.test.ts`.)

- Ô nhập là `textarea`, tự cao tới `max-height: 40vh` rồi cuộn. Kiểu `Draft = {text, images: Shot[]}`, `Shot = {media_type, data, name}` (`data` là base64 không có tiền tố `data:`); props `onSend(draft)`, `onFollowUp(draft)`, `onDequeue()`, `onApprove(approved)`, `onStop()`, và `queued`, `slip` (phiếu tool đang chờ và từ lúc nào).

| Phím | Làm gì |
|---|---|
| Enter | gửi; `App` steer khi agent đang làm (thẻ steer chờ `delivered`). Dòng `/` luôn qua `onSend`, không ảnh |
| Shift+Enter | xuống dòng |
| Ctrl/Cmd+Enter, Ctrl+Q | đang làm: follow-up (`onFollowUp`, hàng đợi của web); không thì gửi. Có lệnh tool đang chờ và ô trống: duyệt lệnh |
| Alt+Up, Shift+Up | tin xếp hàng cuối cùng về ô soạn (steer thì `withdraw` trước); không có gì xếp hàng thì phím không bị nuốt |
| ↑ ↓ | ô trống: duyệt các dòng đã gửi (`history`), và còn duyệt tiếp khi một dòng gọi lại đang hiện; không khi giữ Alt hay Shift |
| Esc | đóng danh sách `@`, rồi palette `/`, rồi: có lệnh tool đang chờ thì từ chối nó, không thì dừng lượt nếu đang làm và đưa hàng đợi về ô soạn; luôn `preventDefault`, bỏ qua phím popover đã xử lý hay lúc gõ IME |

- **Ảnh**: dán, thả, hoặc nút `+`. Tối đa 4 ảnh, mỗi ảnh tối đa 5 MB, png, jpeg, gif hay webp (`IMAGE_TYPES`, `IMAGE_LIMITS`); ảnh hiện thumbnail 48px có nút ×; lỗi hiện dưới composer, còn khi đã đính ảnh thì chỗ đó hiện dòng giới hạn. Số ảnh đang đọc cũng được đếm nên hai lần thêm nhanh không vượt 4. Tin có ảnh lái được như tin chữ (steer có ảnh, server nhận); ảnh về ô soạn cùng chữ khi tin quay lại (Esc, Alt+Up, Edit). Gom nhiều tin về một ô có thể vượt 4 ảnh: server từ chối lúc gửi và nói lý do.
- **`@` file**: gõ `@từ` mở danh sách file của repo (`GET /api/files?q=` qua `call`, trễ 120 ms, câu trả lời cũ bị bỏ); ↑↓ chọn, Enter hay Tab chèn `đường-dẫn ` tại con trỏ, Esc đóng cho tới khi từ `@` đổi (`keepClosed`); `aria-activedescendant` ở `textarea`.
- **Pill model** (`ModelPill`): một nút `sonnet 5.5 · high` (hoặc `auto` khi cả hai là mặc định) mở popover có hai nhóm radio Model và Effort; ↑↓ đổi, Esc đóng và trả focus về pill. Thay hai ô chọn cũ.
- **Nút tròn**: Send (vàng, mũi tên; khoá khi chưa có chữ) hoặc Stop (vuông, trung tính) khi agent đang làm và ô trống; Stop gọi `onStop`.
- `refill` (từ `Edit`, Alt+Up, Esc hay một steer bị server từ chối): `{text, images, n}`; chữ đặt vào ô **trước** chữ đang gõ (cách một dòng trống, `joinDraft`), ảnh thêm vào ảnh đang đính, focus, con trỏ về cuối.

Gõ `/` mở bảng lệnh (Composer lấy bảng `[tên, đối số, mô tả]` từ `GET /api/commands`, cần đăng nhập; đó là `COMMANDS` của `ui/commands/table.ts`, chính bảng dựng ra chữ `HELP`; mỗi dòng hiện tên, đối số và mô tả): ↑↓ chọn, Tab/Enter điền, Enter lần nữa gửi. Nếu `GET /api/commands` lỗi thì palette trống cho tới lần gõ `/` kế tiếp (gõ lại thì hỏi lại, không có vòng lặp thử lại). Chữ `/help` cũng dựng từng dòng từ bảng này (`tên đối số (mô tả)`). Với lệnh trơn có giao diện (bên dưới), Tab chỉ điền `/lệnh ` để gõ đối số; Enter hay bấm mới mở giao diện. Model và effort (`pick`) do `App` giữ (và lưu `localStorage["model"]`, `["effort"]`), vì mọi dòng `App` gửi đều mang chúng (chat, Fetch now, `/retro apply`); Composer chỉ hiện và đổi chúng qua pill, và báo `App` khi ô nhập có chữ (`onTyping` → `composerBusy`, để phiếu cổng mới mở không giành focus).
**Lệnh trơn mở giao diện** (2026-11-22): bảng `OPENS` trong `types.ts`, Enter và palette cùng đọc: gõ hoặc chọn `/status`, `/login` → Settings › Account; `/settings` → Models; `/telegram`, `/discord`, `/slack`, `/inbox` → Connections; `/routine` → Routines; `/stats`, `/retro` → Scorecard; `/search` → ô tìm; `/memory` → bảng Memory. `/steer` không có trong bảng: `/steer <text>` là lệnh gửi tin vào lượt đang chạy, nên đi thẳng tới server (test `tests/web_types.clean.test.ts`). `/lệnh đối số` vẫn gửi và chạy như cũ; `/logout`, `/clear`, `/new`, `/compact`, `/learn`, `/flow` trơn vẫn chạy.
Composer không khoá khi agent đang làm, và đọc phím như omp (quyết định thuần ở `composerKey` của `compose.ts`, test `tests/web_composer.test.ts`):

- **Enter** là steer: `POST /api/lobby` với `kind: "steer"`, `id` do client đặt và cả ảnh; thẻ hiện `waiting for the developer` tới khi tin `delivered` mang `client` đó tới. **Ctrl/Cmd+Enter** và **Ctrl+Q** là follow-up: giữ trong hàng đợi của web, mỗi lượt kết thúc gửi một cái với `kind: "follow_up"`. Lệnh `/` đi ngay; khi chat không chạy thì Enter, Ctrl+Enter, Ctrl+Q đều chỉ gửi một dòng.
- **Alt+Up** và **Shift+Up** đưa tin xếp hàng cuối cùng về ô soạn: follow-up cuối nếu có, không thì steer cuối chưa bị đánh dấu `reached` hay `taking`. Steer gọi `POST /api/lobby/withdraw` trước (chờ lời gọi gửi nó xong, để withdraw không chạy trước); thẻ đánh dấu `taking` ngay lúc bấm, nên bấm lần nữa khi withdraw chưa trả lời không gửi lại cho cùng tin đó (lần hai lấy steer trước nó, nếu có); không có câu trả lời thì bỏ dấu. `removed: false` nghĩa là developer đã nhận, thẻ ở lại với nhãn `with the developer` (không rút được nữa) và chat có một dòng nói vậy. Khi không có gì xếp hàng thì hai phím này không bị nuốt (Shift+Up vẫn chọn chữ).
- **Esc** (sau khi menu `@` và palette đã nhận phần của chúng) dừng lượt: `POST /api/lobby/stop`; mọi follow-up và mọi steer trong `back` về ô soạn (trước chữ đang gõ, cách một dòng trống), kèm ảnh của chúng, web giữ ảnh theo `id` vì `back` không có ảnh (ảnh chụp hàng đợi lúc bấm, `giveBack`).
- **Up/Down** đi lại lịch sử, nhưng không khi giữ Alt hay Shift.
- Khi **một lệnh tool đang chờ** trong chat đang mở (`slip` = phiếu tool đứng đầu): ô soạn trống thì **Ctrl+Enter** duyệt, **Esc** từ chối (qua `POST /api/asks/answer`, một lần cho mỗi phiếu tới khi server trả lời); **Enter** có chữ gửi tin đó, server đổi thành từ chối cộng steer, và nút gửi, tooltip và dòng ghi chú dưới ô đọc `Deny and send message`. Nửa giây đầu (`ARM_MS`) sau khi phiếu hiện, Enter và phím duyệt bị bỏ qua (Esc thì không), để một phím bấm cho việc khác không trả lời phiếu. Ctrl+Enter có chữ vẫn là follow-up (lệnh vẫn chờ).

## Lệnh có lựa chọn → menu từng bước

(2026-11-10, `CommandBox.tsx`):

- Chọn `/agents`, `/delete`, `/approve`, `/reject` trong palette (hoặc gõ đủ tên rồi Enter) mở một danh sách phía trên ô nhập, cùng kiểu với palette: ↑↓ di chuyển, Enter chọn (mục có `›` mở bước tiếp), Esc lùi một bước hoặc đóng.
- Mọi lệnh khai báo bằng một cây dữ liệu `Step` (`options` hoặc `input`), ví dụ `/agents` → copy a template → role, `/reject` → feature → lý do. `/login` và `/settings` không còn ở đây: tab Account và Models của Settings thay chỗ.
- Mỗi nhánh kết thúc bằng 1 lệnh text gửi qua `POST /api/lobby` như cũ.
- Lệnh không có lựa chọn và không có giao diện (`/logout`, `/clear`, `/new`, `/compact`) gửi thẳng.

## Streaming & subagent UI

(2026-11-06):

- `TraceEvent` có `call` (id tool call) và `parent` (id Agent call mà bước đó chạy bên trong).
- Stream: `content_block_start` → delta `{start:true}` mở dòng live (mảnh JSON tham số tool mang `{json:true}`, thấy prompt đang được gõ); `text` thay dòng live text, `tool_use` thay dòng live cùng `call`.
- Subagent native của Claude Code không stream token (chỉ AssistantMessage có `parent_tool_use_id`), nhưng CLI phát `Task*` → `TraceEvent(kind=task)` với tiến độ ("Reading test_calc.ts") và `summary` khi xong.
- Agent chạy nền trả `tool_result` ngay (`input.async`, từ `isAsync` của SDK) nên card chỉ "done" khi task về trạng thái terminal.
- UI (2026-11-23; `Log.tsx`, `Transcript.tsx`, `blocks.ts`, `blocks/`, `FeatureRun.tsx`, `feed.ts`): mỗi lần gọi tool là một khối kiểu TUI của omp, không còn một dòng gập các bước của lượt.
  - **`entries(items, live, ctx)`** (`blocks.ts`, thuần, test `tests/web_blocks.test.ts`) đổi các item của chat thành `Entry`: `tool_use`, `tool_result`, `diff` và `task` cùng `call` thành một `Block`; hai `Read` liền nhau của một agent thành `ReadGroup`; các `Agent` liền nhau của một agent thành `TaskGroup` (một lệnh lẻ là nhóm một); suy nghĩ của model thành `Thought`. Dòng quota và tin không có dòng nào (`state`, `turn`...) bị bỏ và không cắt nhóm. `ctx` = hai map `tasks` và `results` của `chatView` (dòng tiến độ và kết quả của subagent không nằm trong `items`). Một `diff` không có `call` (log cũ) về lệnh sửa file còn mở cuối cùng.
  - **Sáu trạng thái** (`blockState`): `pending` (tham số còn đang stream), `running` (lượt của chat chạy; `running` là `busy` của `App`, do server nói), `done`, `failed` (`is_error`), `warning` (Grep/Glob không có kết quả, bị cắt, hết giờ), `cancelled` (bị ngắt, hoặc lệnh không có kết quả của lượt đã hết hay đã bị Stop). Một `Agent` đứng như subagent của nó (`subagentState`).
  - **Khung ASCII** (`blocks/Frame.tsx`, `blocks.css`): thanh `+--- nhãn ---+` chạy tới mép, hai cạnh `|`, cây `|- ` / `'- ` / `|  `; màu khung theo trạng thái (lớp `st-<state>`). Ký hiệu: `[+]` xong, `[-]` lỗi, `[!]` cảnh báo, `[i]` thông tin, `[ ]` chờ, `[#]` bị ngắt, `[~]` đang chạy (quay `[|] [/] [-] [\]` theo một đồng hồ chung 100 ms, chỉ chạy khi có gì đang chạy; đứng yên khi `prefers-reduced-motion`), `>>>` cho khối Task đang chạy. Ký hiệu có `role="img"` và `aria-label`. Không ligature (`font-variant-ligatures: none`). Khối không dùng `·`.
  - **Ngưỡng gập** (số dòng hiện trước khi gập): Bash lệnh 6, kết quả 10 (lỗi 8, giữ đuôi); Read file 12; sửa file 40 dòng diff trong tối đa 8 hunk, file mới 6; Proc (`BashOutput`, `TaskOutput`) 3, mở ra 12; kết quả của tool lạ 4; TodoWrite 8 việc; WebSearch 8 nguồn (3 dòng chữ khi không có nguồn); WebFetch 12 dòng; `recall` 8 fact, `remember` và `forget` 3 dòng; FileChange (Codex) 8 đường dẫn. Dòng cắt đọc `… 7 more lines [Ctrl+O: Expand]`; khi giữ đuôi (Bash, Proc) dòng đó đứng trên các dòng đã hiện: `… (7 earlier lines, showing 10 of 17) [Ctrl+O: Expand]`. Phần server đã cắt (`clip`) hiện `… N more lines not kept` hay `… N earlier lines not kept`.
  - **Ctrl+O** (`ExpandProvider` trong `Log`) mở mọi khối của transcript hay gập lại, và chặn Ctrl+O của trình duyệt; nút ở dòng cắt chỉ mở khối đó (`useExpand(key)`). `jump` tới một dòng nằm trong khối thì mở khối (`rowIndex` cho `at` và các `keys` cần mở).
  - **Suy nghĩ gập**: `Thought` (`blocks/Thought.tsx`) đang chạy hiện chữ xám nghiêng và con trỏ; xong thì một dòng `Thought for 12s ›` (tối thiểu 1 s), bấm hay Ctrl+O mở chữ; đoạn nhà cung cấp giấu hiện `Thought (hidden by the provider)`. Trình đọc màn hình không đọc suy nghĩ (`spoken` bỏ `input.thinking`), figure ở office cũng không nói nó.
  - **`merge()`**: suy nghĩ và lời của model là hai luồng riêng (một `delta` có `input.thinking` chỉ nối vào dòng suy nghĩ); `subagents()` không giữ `delta` trong `steps`; `latestTool(steps)` là bước cuối của subagent còn chưa có kết quả.
  - **Khối Task** (`blocks/task.tsx`; số liệu ở `taskRow`, `foldTasks`, `taskFooter` của `blocks.ts`): một khung cho mỗi `TaskGroup`, đầu `Task N agents`, mỗi subagent một dòng (dấu trạng thái, tên, mô tả). Số liệu: `tools` từ `tool_uses` của dòng `task` hay của kết quả, không có thì đếm `tool_use` của nó; `req` từ `requests`; `tok` từ `total_tokens`; thời gian từ `duration_ms`, không có thì từ `at` của lệnh tới `at` cuối (tới giờ khi đang chạy). Dòng tool `'- Tool: target` là bước đang mở (`latestTool`), thêm thời gian khi nó mở quá 5 s. Dòng đã xong có kết quả dưới nó: 3 dòng, mở ra 12; dòng lỗi gập chỉ còn dòng lỗi đầu. Gập còn 4 dòng (lỗi lên đầu, đang chạy xuống cuối, số bị giấu được đếm); chân khung `[1 succeeded - 1 failed - 12 req - 1m02s]` chỉ ghi số khác 0. Bấm tên agent thì mở các khối của nó (`Nested`, thụt một cấp; một `Agent` lồng cũng là khối Task). Subagent của lượt đã dừng là `[#]` (stopped), trừ agent chạy nền đã có dòng tiến độ. Tên role có màu `r-<role>`; tên khác (`review`, agent custom) lấy `colorFor(name)`, bỏ vàng, tím, đỏ và xanh lá để tên không giống một trạng thái.
  - **Renderer** (`blocks/BlockView.tsx`: tool → renderer, tool lạ là `Generic`): `Bash`, `Read`, `Edit` (cả `MultiEdit`, `NotebookEdit`, `Write`), `Search` (`Grep`, `Glob`), `Todo`, `WebSearch`, `WebFetch`, `Proc` và `Kill` (`BashOutput`, `TaskOutput`, `KillShell`, `TaskStop`), `Memory` (`recall`, `remember`, `forget`), `FileChange` (Codex). Bash vẽ thêm `JobView` khi kết quả có `input.view` (bộ đọc CLI quen: xem `src/widgets.ts` trong [harness-loop.md](harness-loop.md)).
  - **Đường dẫn trong repo** (`relPath(path, root)` của `blocks.ts`, thuần, test `tests/web_blocks.test.ts`): Claude Code gửi đường dẫn tuyệt đối, nên đường dẫn nằm trong repo đang mở hiện tính từ gốc repo (`status.repo` / `me.repo` của `App`), thư mục mờ và tên file sáng (`Path` của `blocks/Frame.tsx`); đường dẫn ngoài repo giữ nguyên. Gốc đi xuống một lần qua context (`RepoRoot` do `App` cấp, đọc bằng `useRel` hay `useRepoRoot`), không đi qua từng prop. Hai kiểu dấu `/` và `\` đều khớp, phần còn lại giữ dấu của chính nó; gốc có dấu `/` cuối vẫn khớp; gốc kiểu Windows (ổ đĩa hay UNC) không phân biệt hoa thường, gốc POSIX thì có; gốc chính nó là `.`. Dùng ở đầu `Read`, nhóm `Read`, `Edit`/`Write`, cây của `Grep`/`Glob`, dòng tool của khối Task, của `FeatureRun`, của bảng job và của bảng Agents (`stepText`, `agentCells`).
  - **Thước đo chưa biết tổng**: `meter.total` là `null` thì `JobView` không vẽ thanh (một thanh rỗng đọc như 0 %), chỉ ghi `nhãn số` (`tests passed 11`); có tổng thì `nhãn ████░░░░░░░░ 3/10` như cũ (`meterBar` trả `null` khi chưa có tổng).
  - **Tên lớp CSS của khối** có tiền tố `blk-` (`blk-bar`, `blk-bar-label`, `blk-bar-fill`, `blk-body`, `blk-dim`) hay nằm dưới `.blk`, và dấu tool đã xong là `.gl.sym`, để không đụng lớp của trang (`.bar` và `.bar .tool` của composer, `.dim` của transcript); `composer.css` giới hạn `.bar` trong `.composer`.
  - Hàng `recall` bỏ dấu đầu dòng `- ` hay `* ` của kết quả (`unbullet`), vì cây đã vẽ dấu của nó.
  - **`FeatureRun`** (lượt chạy của feature trên kênh feature) là một dòng trong khung, trong `blk-wrap` mang `data-row`: `>>> role fid` khi chạy (`[+]` hay `[-]` khi xong), bước đang làm, chân `N tools - $0.12 - 1m04s`; bấm tên thì mở các khối của lượt chạy. Một lượt chạy không có `result` chỉ còn "đang chạy" khi feature của nó vẫn đang làm: không chờ ở cổng (`waiting`), không `halted`, không `deployed`. Không xét nó có phải lượt chạy cuối hay không, vì bước execute chạy song song nhiều task coder của một feature. Agent chết hay bị Stop thì quay tiếp tới khi feature chờ cổng hay dừng (chấp nhận được); lúc đó mọi lượt chạy của nó hiện như đã kết thúc. Quy tắc là hàm thuần `runLive` (`feed.ts`, test `tests/web_feed.test.ts`); `chatView` điền `Run.live`.
  - **Lượt chạy kết thúc ở cổng**: một lượt chạy không có dòng `result` mà feature của nó đang chờ ở cổng (`waiting`) hay đã `deployed` là đã xong, hiện `[+]` (brain thật luôn gửi `result`, nhưng đường BA ở cổng spec có thể không có). Chỉ feature `halted` hay lượt bị dừng mới cho `[#]`. Quy tắc là hàm thuần `runDone` (`feed.ts`, test `tests/web_feed.test.ts`); `chatView` điền `Run.done`; `FeatureRun` đọc `result`, rồi `live`, rồi `done`.
  - `TeamStrip` ở lobby (lead + team, sáng khi đang chạy, ✓ khi xong),
  - dòng mới trượt vào (`rise`); tắt khi `prefers-reduced-motion`.
  - `jump` (từ kết quả tìm hay bảng job) tới một dòng nằm trong một khối thì mở khối đó rồi cuộn tới; khối mang `data-row` của dòng đầu nó.
  - `Log` giữ cuộn ở đáy khi chính chiều cao của nó đổi (bảng job hiện ra hay cao lên làm khung log thấp đi) và đang dính đáy (`stick`): một `ResizeObserver` trên phần tử log kéo nó về cuối, nên các dòng cuối không bị bảng che cho tới khi người dùng cuộn.
  - dòng bấm được để mở (dòng cắt, tên agent của khối Task và `FeatureRun`, đầu `Thought`, dòng `tool_use` và `tool_result` dài của `Transcript`) là `<button>` có `aria-expanded`, dùng được bằng bàn phím; pill model và ô nhập của composer có `aria-label`.

## Transcript

(2026-11-23; `Transcript.tsx`, `Log.tsx`, `Markdown.tsx`, `md.ts`, `Rail.tsx`, `GateRecord.tsx`, `transcript.css`.)

- Văn xuôi của agent là markdown (và chỉ nó; dòng của người, ghi chú, kết quả tool vẫn là chữ): `md.ts` đọc (thuần, test `tests/web_markdown.test.ts`) ra cây, `Markdown.tsx` dựng thành phần tử React, không bao giờ `innerHTML`. Có tiêu đề, đoạn, đậm, nghiêng, gạch, code inline, khối code (nút Copy), danh sách lồng và đánh số, ô checkbox, trích dẫn, bảng có căn lề, đường kẻ; HTML thô hiện như chữ. Link chỉ nhận `http`, `https`, `mailto` (kể cả URL trần và `<https://…>`); `javascript:`, `data:`, đường dẫn tương đối và `#anchor` hiện nhãn thuần, không có `<a>`.
- Đoạn văn xuôi đầu của một chặng có đầu dòng avatar + tên role (`Avatar`); chặng mới bắt đầu sau dòng của người, ghi chú, cổng hay một lượt chạy (không phải sau nhóm hay card, nên "chữ, bước, chữ" chỉ có một đầu dòng). Rê chuột hiện nút copy (chép markdown thô; không có nút này khi dòng đang stream). Con trỏ đang stream là khối mờ.
- Dòng của người là bong bóng căn phải; khi tin mang ảnh (`images`, số ảnh, chỉ có khi lớn hơn 0) có dòng mờ cùng kiểu với icon `image` và `1 image` hay `N images`. Tin gửi lúc developer làm (`told`) có nhãn dưới nó do `steerNote` của `steer.ts` (thuần, test `tests/web_steer.test.ts`) quyết, không tin `told` một mình: `steered into the running turn` chỉ sau tin `delivered` của đúng `client` đó; `waiting for the developer` chỉ cho tin mà chính trang này đã gửi và còn thẻ steer chờ nó (prop `waiting` của `Log` = id các thẻ steer của chat); `taken back before the developer read it` cho tin đã về ô soạn (Alt+Up, Esc: `told` của log không đúng với nó); `sent while the developer worked` cho mọi dòng còn lại, tức khi trang không có tín hiệu (sau khi tải lại `marks` và thẻ đều trống, dù lượt còn chạy; dòng của chat app hay `/steer`).
- Ghi chú là dòng mờ có icon; ghi chú lỗi (chữ khớp error, failed, ...) màu `--danger` kèm `triangle-alert`.
- Hết lượt (`result`) là dòng meta `$0.042 · 31s`; lượt lỗi hiện chữ lỗi màu `--danger`.
- `GateRecord` là biên nhận mờ của cổng đã hỏi (tiêu đề, nội dung cắt khoảng 8 dòng với nút `Show all`/`Show less`, ảnh chụp), có `data-row`. Xem giới hạn bên dưới.
- **Thanh dẫn tin** (`Rail.tsx`): vạch 6px bên phải khung (`.log-wrap` > `.rail`), mỗi tin của người là một vạch bấm nhảy tới; chỉ hiện khi có từ 3 tin của người trở lên và transcript dài hơn khung.

## Dock: hàng đợi, tiến độ, bảng job, dòng trạng thái

(2026-11-23; phần thuần ở `dock.ts` và `jobrows.ts`, test `tests/web_dock.test.ts` và `tests/web_jobs.test.ts`; `Queue.tsx`, `TodoPanel.tsx`, `Jobs.tsx`, `Agents.tsx`, `StatusLine.tsx`, `Shortcuts.tsx`, `dock.css`.)

**Queue và steering.** Hàng đợi của mỗi chat (`useQueues` trong `Queue.tsx`, thuần ở `dock.ts`, `Queue = {follow, steer, paused}`) có hai loại thẻ trên composer:

- Thẻ **steer** (viền đứt) đã gửi lên server rồi; nó hiện `waiting for the developer` tới khi tin `delivered` tới (`useFeed` giữ `marks`, `useQueues` bỏ thẻ đã đọc), rồi mất. Nút `Take back` (như Alt+Up). Không lưu: transcript đã có dòng của nó. Server từ chối thì thẻ mất và chữ về ô soạn; lượt kết thúc `stopped` hay `failed` thì mọi thẻ steer mất (không ai đọc nữa), lượt `done` thì giữ (server chạy nó thành lượt kế và báo `delivered`).
- Thẻ **follow-up** (`after this turn`) giữ ở web: `Steer now` (đổi thành steer, gửi ngay, nay cả khi có ảnh), `Edit` (về composer, kèm ảnh) và `Delete`.
- Mỗi lần một lượt của chat kết thúc `done` thì gửi đúng một follow-up (`kind: "follow_up"`, `id` của thẻ; chat nào cũng vậy, đang mở hay không); mỗi lần kết thúc xử lý một lần.
- Hàng đợi **dừng** khi lượt kết thúc `stopped` hay `failed`, khi server từ chối một thẻ (`refused`: thẻ về đầu hàng, chat nghe lỗi), và khi hàng đợi nạp từ bộ nhớ (`reload`: trang không thấy lượt trước kết thúc ra sao). Dòng báo "Queue paused: the turn stopped." (hay `failed`, `refused`, "the page was reloaded") kèm nút `Send next`; khi lượt của chat vẫn đang chạy nút đó thành `Resume` và chỉ cho hàng đợi chạy lại (thẻ chờ lượt xong, không bao giờ bị lái vào lượt). Một dòng không phải `/` gửi lúc rảnh cũng cho hàng đợi chạy lại.
- Chỉ follow-up được lưu, ở `localStorage["queue:<chat>"]`, nạp cho mọi chat lúc bắt đầu; kho đầy hay không ghi được thì hàng đợi ở RAM. Hàng đợi lưu từ trước khi có steering là cùng một danh sách thẻ chờ lượt, nên nạp thẳng thành follow-up (không đổi khoá hay định dạng; test `test_a_queue_stored_before_steering_loads_as_follow_ups`).
- `claim()` (khoá ngắn `queue-sent:<id>`, quá một phút thì quét) ngăn tab thứ hai của cùng server gửi trùng một thẻ.
- `deliver` đánh dấu chat đang chạy trước khi POST, nên Enter ngay sau một lần gửi xếp hàng chứ không gửi đôi; server từ chối thì gỡ dấu.

**Stop.** Nút tròn hay Esc (khi không có menu nào mở, và không có lệnh tool đang chờ: Esc khi đó từ chối lệnh) gọi `POST /api/lobby/stop {chat}`, rồi đưa follow-up và steer của `back` về ô soạn, kèm ảnh; xem "Composer" và "Lái khi đang làm" trong [agents.md](agents.md).

**Bảng job** (`Jobs.tsx`, hàng thuần ở `jobrows.ts`): trên composer, đầu `Jobs`, tóm tắt `2 running - 1 done` và nút `Agents`; không có hàng nào thì ẩn. Một hàng đang chạy đọc `[~] [agent] review: Review the export - 14 tools    0:41` (dấu trạng thái, loại, tên và nhãn, số tool với agent và flow, `glance` của check; thời gian `m:ss` tính từ lúc bắt đầu), dưới nó `'- Tool: target`; một check đang chạy hiện thêm `JobView` (thước đo). Hàng đã xong đọc `[+] review done    1m26s` (hay `failed`, `stopped`). Nguồn (`jobRows`): `agent` là mỗi lệnh `Agent` của chat; `bash` là shell chạy nền, tức một dòng `task` mà dòng `task_started` của nó nói `task_type` là `local_bash` (log cũ không có `task_type` thì đoán: không `Agent` nào sở hữu dòng đó); `flow` là agent của feature mà chat sở hữu; `check` là các tin `job` của chat hay feature của nó; `lead` là developer của chat (chỉ bảng Agents dùng). Panel hiện job đang chạy và job vừa xong trong 60 s (`SHOW_DONE`), job xong mà không ai thấy lúc nó xong thì không hiện; xếp đang chạy trước, cũ nhất ở trên, rồi job xong, mới nhất ở trên; tối đa 8 hàng rồi `… N more`. Quy tắc cắt ngang: subagent hay shell thuộc lượt của chat (bắt đầu sau dòng không-lái cuối của người); lượt đã hết hay đã bị Stop mà nó không có dòng kết thúc thì là `stopped`, không còn "đang chạy" (không bóng ma sau Stop hay khởi động lại; một dev server sống lâu hơn lượt rời bảng cho tới khi có thông báo kết thúc). Bấm một hàng thì `jump` tới `data-row` của khối nó. Tin `job` là tin live (không ghi log), `applyJob` giữ tin mới nhất của mỗi `<feature>/<job>`; lúc tải trang `GET /api/jobs` trả `{jobs}` gồm job đang chạy và job vừa xong trong 60 s.

**Bảng Agents** (`Agents.tsx`): nút `Agents` của bảng job, hay nút `AG N` ở dòng trạng thái (ẩn khi N = 0), mở một tấm phủ lên sân khấu (chat bên phải vẫn dùng được; ở view Chat tấm phủ lên panel chat) có bảng: trạng thái, agent, loại, đang làm gì, tools, req, tok, ctx, thời gian; một hàng cho developer của chat, mỗi subagent và mỗi agent của feature của nó, kể cả đã xong. Bấm một hàng thì đóng tấm và `jump` tới khối. Đóng bằng nút Close hay Esc; focus về nút đã mở nó, hoặc về ô nhập nếu nút đã mất. Dưới 640px bảng cuộn ngang và bỏ cột req, ctx.

**Bảng tiến độ** (`TodoPanel`): checklist `TodoWrite` cấp cao mới nhất của chat, `Progress 2/4`, mặc định đóng. Hiện khi lượt đang chạy hoặc còn mục chưa xong (`showProgress`), không hiện khi mọi mục xong và lượt đã hết; theo đúng đặc tả, checklist còn mục mở vẫn hiện sau một lần Stop hay lượt bị bỏ.

**Dòng trạng thái** (`StatusLine`, dưới composer, chữ 11px mờ): tên repo, vòng ngữ cảnh và `38%` (tooltip `84k of 200k tokens`; không có cửa sổ thì chỉ `84k`; cửa sổ lấy từ `context_window` của `result`), chi phí chat, `quota 42%` (đỏ `status-quota rejected` khi bị chặn; tooltip nói loại quota và giờ reset), và nút `?`. Đây là nơi thanh quota của đầu panel đã chuyển tới.

**Bảng phím tắt** (`Shortcuts`): nút `?` hay phím `?` ngoài ô nhập mở một popover liệt kê mọi phím của chat (`KEYS` trong `compose.ts`, mỗi dòng có một hay nhiều phím thay nhau xếp dọc): Enter, Shift+Enter, Ctrl+Enter / Ctrl+Q, Alt+Up / Shift+Up, Up/Down, Esc, ba phím khi lệnh tool đang chờ (duyệt, từ chối, "deny it and send the message"), `/`, `@`, dán ảnh, rồi phím của trang (Ctrl+O mở hay gập mọi khối, Ctrl+\\ đổi view Chat và Office); Esc (`useDismiss`) đóng và focus về nút. Test kiểm `KEYS` có đủ các phím.

## Delta song song

UI gộp delta theo (feature, role), tìm ngược dòng live gần nhất.

## Lịch sử

Mọi message UI (trừ `delta`, `state`, `decision`, `turn`) ghi bảng `log` trong `events.db` kèm `id`; `GET /api/log?channel=<chat hoặc fid>`. Mọi `trace` mang `at` (giây unix).
UI nạp một lần/kênh, dedupe theo `id` với SSE; lịch sử đứng trước tin live. Nạp lỗi (server khởi động lại, không phải 200, thân không phải JSON) thì gỡ dấu "đã nạp" của kênh, lần chọn kế tiếp hỏi lại. SSE, lịch sử và `refresh` nằm trong hook `useFeed()` (`useFeed.ts`), nạp luôn lịch sử của mọi kênh trong `FEEDS` lúc bắt đầu và trả `notes` (các dòng có `at` của chúng, cũ trước) cho chuông; phần thuần (`merge`, `withHistory`, `loadHistory` đi qua `call`, `subagents`, `subagentDone`, `subagentState`, `chatView`, `bellRows`, `isNote`, quy tắc "subagent đã xong hay hỏng" dùng chung cho khối Task, `Dag`, `director.ts`) nằm ở `feed.ts`, không React, kiểm bằng node (`tests/web_feed.test.ts`, `tests/web_feed.clean.test.ts`).
Restart server không mất transcript.
`useFeed` còn giữ trạng thái lượt (`turns` = `{running, known, ended}`, kiểu ở `dock.ts`): tin `turn` không vào `msgs` (không phải dòng của transcript) nhưng vẫn tới người nghe của `subscribe`: văn phòng cần biết lượt đã kết thúc vì một lượt bị Stop không gửi `tool_result`, còn vùng `role=status` của `Log` không đọc gì cho nó (`spoken()` trả `undefined`); `GET /api/chats` chỉ gieo `running` cho chat mà stream chưa nói tới (nên một lần poll muộn không đè được stream); sau khi SSE nối lại, danh sách chat là nguồn đúng, và chat từng chạy mà nay không chạy bị coi là kết thúc `failed` (hàng đợi của nó dừng). `startTurn(chat)` đánh dấu chạy ngay (đúng khi chưa chạy), `abortTurn(chat)` gỡ.

## Phiếu (slip)

(2026-11-23; `web/src/asks.ts` thuần, `AskCard.tsx`, `GateRecord.tsx`, `useFeed.ts`, `App.tsx`; test `tests/web_asks.test.ts`.) Phiếu là thứ chờ con người: gate của feature, thay đổi mà developer của chat để lại (`change`), hay một lệnh tool chờ chạy (`tool`); wire và phễu trả lời ở [lobby-and-gates.md](lobby-and-gates.md).

- **Nguồn**: `useFeed` giữ `asks`, danh sách của `GET /api/asks`; không còn ghép `features.waiting` với tin `ask` trong log. Hỏi lại lúc tải trang, khi đổi chat, khi luồng SSE nối lại, và khi một batch có tin `ask`, `decision`, `reset` hay `state` (`touchesAsks`: một feature dừng mất cổng mà không có `decision`). Giữa hai lần hỏi, `applyAsks` giữ danh sách theo `slipId` = `<kênh>|<key>`: `ask` đặt phiếu (cùng `slipId` thì thay tại chỗ), `decision` gỡ đúng phiếu có key đó, `reset` gỡ mọi phiếu của kênh. Danh sách của server là sự thật: câu trả lời cũ không ghi đè câu mới (`asking`, số thứ tự lần hỏi).
- **Hiện ở đâu**: `shown(asks, chat)` cho `gate-dock` của chat đang mở: lệnh tool của chat, rồi thay đổi của chat, rồi mọi gate của feature (dù đang mở chat nào, như trước); phiếu change và tool của chat khác chờ ở đó và chuông liệt kê. `frontOf` chọn phiếu phía trước: cái chuông vừa mở (`front` = `slipId`), không thì cái đầu. Thứ tự này là thứ tự `/approve` trả lời.
- **`AskCard` theo kind** (một giấy vàng, cùng họ, cùng quy tắc chữ đậm: chỉ tiêu đề và lựa chọn như phiếu gate):
  - gate: như trước (chi tiết, sửa spec/plan, câu hỏi của spec, ảnh chụp, Approve/Reject kèm lý do bắt buộc);
  - change: danh sách file `+thêm −bớt`, dòng checks của vòng cuối (`checksNote`: `No checks ran on it.` chỉ khi chưa có vòng nào, `rounds` = 0; có vòng mà không check nào được khai thì `Checks, round n: none declared.`; không thì `Checks, round n:` rồi mỗi check là một chip chữ `tests: passed`, `lint: failed`, `build: not run`, không chỉ màu), điều bị giữ (`Held for you:`), `details` mở nguyên văn phiếu (có cả ghi chú "check chạy trước lần ghi cuối" mà `ChangeData` không mang); Approve, Reject với lý do bắt buộc;
  - tool: tên tool và dòng đầu của chi tiết (`oneLine`; `details` chỉ hiện khi chi tiết dài hơn một dòng); Approve, "Approve <tool> for this chat" (gửi `scope: "chat"`), Deny với lời nhắn tuỳ chọn (Enter gửi cả khi để trống).
  - lựa chọn và ô lý do là `choices`, `reasonRequired`, `reasonHint` (thuần); phím trên phiếu: ↑↓ + Enter như cũ, Esc ra khỏi ô lý do. Phím ở ô soạn (Ctrl+Enter duyệt, Esc từ chối, Enter có chữ = "Deny and send message") có ở mục "Composer"; chúng chỉ trả lời phiếu tool đứng đầu, không phải phiếu change hay gate.
  - đầu phiếu gate ghi `<feature> · <gate>` chỉ khi gate thuộc feature của chat khác (`headFeature`, thuần): gate của feature thuộc chat đang mở chỉ ghi tên gate.
- **Trả lời**: mọi phiếu qua `POST /api/asks/answer` (`answerBody(ask, answer)` = `{channel: feature_id, key, approved, reason?, output?, scope?}`); `POST /api/features/:id/decide` không còn được web gọi. Một câu trả lời bị từ chối (409 khi không còn chờ) hiện trên phiếu như mục "Câu trả lời bị từ chối".
- **Transcript**: `GateRecord` biên nhận cũng theo `kind` (`slipTitle`). Phiếu tool không bao giờ thành dòng (`applyBatch` bỏ: nó chỉ sống lúc lệnh chờ, log không có); phiếu change đưa lên lại y nguyên (hết một lượt) không thành dòng thứ hai, như log chỉ giữ một bản.
- **Chuông và office**: xem "Chuông"; `director.ts` giữ `open` theo `slipId`, phiếu change và tool đi tới bàn của `software-engineer` (developer), gate theo `GATE_ROLE`; xem [office.md](office.md).

## Chuông: hộp "cần anh"

(2026-11-15, ba tab từ 2026-11-16; `web/src/Bell.tsx`, `App.tsx`; chuông nhận `notes` của `useFeed`, không tự tải lịch sử). Mỗi tab liệt kê gì là hàm thuần `bellRows({features, asks, notes, conns, seen, acked})` trong `feed.ts` (test `tests/web_asks.test.ts`, `tests/web_feed.clean.test.ts`): nó trả các dòng với `open` là dữ liệu (`ask`, `chat` kèm `ack`, hoặc `connections`); `Bell` giữ state (`seen`, `acked`, tab, mở/đóng) và vẽ.

Một chỗ cho mọi thứ đang muốn con người, dù đang mở chat nào. Chỉ nằm trong trang web, không có thông báo ở mức hệ điều hành.

- **Needs you**: mỗi phiếu đang chờ một dòng (`bellRows` nhận `asks`, danh sách của `GET /api/asks`, không còn đọc `Feature.waiting`): gate "Waiting for you: the <gate> gate" (tên feature, id, task), change "Waiting for you: changes to keep" (dòng đầu của phiếu), tool "Waiting for you: allow <tool>?" (chi tiết một dòng); khoá dòng là `slipId`. Được đếm cho tới khi phiếu được trả lời;
  và feature tự dừng (`state: halted`, lý do ở `Feature.halted`), được đếm cho tới khi được mở một lần (`localStorage["bell-ack"]`: chỉ nhận mảng chuỗi, giá trị hỏng hay không đọc được thì coi như rỗng, giữ 100 id mới nhất; `readAcked`, `ack` trong `feed.ts`).
- **For your info**: ghi chú có `at` của các chat trong `FEEDS` (`web:inbox`, `web:routines`; `notes` của `useFeed`).
  Chưa đọc cho tới khi tab này đã được nhìn rồi đóng danh sách, hoặc chat đó đang ở trên màn hình.
- **Done**: ghi chú đã đọc, feature dừng đã mở, và feature đã `deployed`.
- Mỗi yêu cầu của người lạ (từ `Connections`) là một dòng trong Needs you: "<name> wants to chat on <App>" kèm câu đầu; bấm thì mở tab Connections của Settings. Hết khi yêu cầu được Allow hoặc Ignore.
- Số trên chuông = Needs you + For your info. Số trên tiêu đề tab trình duyệt là số phiếu đang chờ (`asks.length`, mọi chat).
- Bấm một dòng phiếu: `App.openAsk(id, chat)` đặt `front` = `slipId` của phiếu (phiếu ở `gate-dock` ưu tiên `front`) và mở chat chứa nó (`BellOpen` `{kind: "ask", id, chat}`: gate mở chat của feature, change và tool mở chat là kênh của phiếu).
  Bấm ghi chú hoặc feature: mở chat của nó.
- `GET /api/features` có thêm `title` (tiêu đề spec, chưa có thì đầu request) và `halted`.
- Đã thử trên trình duyệt (2026-11-16): 2 cổng spec + 1 feature dừng + 1 báo cáo routine → số 4;
  mở feature dừng thì còn 3 và nó sang Done; nhìn tab For your info rồi đóng thì báo cáo sang Done.

## API phía server cho chat

(2026-11-23; `src/ui/routes/chat.ts`, kiểu ở `src/wire.ts`; test `tests/chat_ui.server.test.ts`.)

- `POST /api/lobby/stop {chat}` → `{stopped, back}` (`StopBody` của `wire.ts`): `Lobby.stop(chat)`; chat lạ rơi về `""` như `POST /api/lobby`. `back: {id, text}[]` là các tin steer chưa được báo là đã đọc, trả lại cho ô soạn thay vì mất; chúng không chạy thành lượt mới. Hai giới hạn cho web, web đã xử lý: `back` **không mang ảnh** (web chụp hàng đợi lúc bấm Esc và lấy ảnh của thẻ steer theo `id`), và dòng `human` của tin được trả về đã vào log với `told: true` nên web đánh dấu `back` cho `id` đó (`markBack`) và nhãn của nó là `taken back before the developer read it`, không phải `steered`.
- `GET /api/chats`: mỗi dòng có thêm `running` (một lượt của chat chạy hay đang xếp hàng; route điền từ `Lobby.running`).
- `POST /api/lobby` nhận thêm `images: [{media_type, data, name}]`: tối đa 4 ảnh, mỗi ảnh tối đa 5 MB sau khi giải base64, png, jpeg, gif hay webp; sai thì 400, quá 5 MB thì 413; kèm lệnh `/` thì 400 ("a command takes no image"). Tin có ảnh được lái như tin chữ (`kind: "steer"`).
- `POST /api/lobby` nhận thêm `kind: "steer" | "follow_up"` (mặc định `steer`, giá trị khác thì 400) và `id: string` do client đặt (rỗng thì server tự đặt). `steer`: vào lượt đang chạy (có ảnh), chat không có lượt chạy thì thành lượt mới; `follow_up` luôn là lượt mới chạy sau lượt hiện tại, không đụng tới tool call đang chờ. Lệnh `/` (kể cả `/steer <text>`) bỏ qua `kind` và `id`. Chi tiết và tín hiệu `delivered` ở "Lái khi đang làm" trong [agents.md](agents.md).
- `POST /api/lobby/withdraw {chat, id}` → `{removed}` (`WithdrawBody` của `wire.ts`): rút tin steer mà luồng của developer chưa lấy; `false` khi nó đã lấy hay không có tin đó (thẻ vẫn chờ `delivered`).
- `GET /api/files?q=` → tối đa 30 đường dẫn file của repo (`searchFiles` trong `repo.ts`): các chữ của `q` theo thứ tự, không phân biệt hoa thường; tên file chứa `q` đứng trước, rồi theo thứ tự đường dẫn; `[]` khi repo không phải git.
- Tin kênh `turn` `{type: "turn", feature_id, running, ended?}` (live, không ghi log, `Lines` bỏ qua); tin `human` mang thêm `images?: number` (số ảnh đi kèm, chỉ khi lớn hơn 0; `POST /api/lobby` truyền `images.length`) và `client?: string` (`id` mà web đặt cho tin); tin `delivered` `{type: "delivered", feature_id: chat, client}` (live, không ghi log, `Lines` bỏ qua) báo developer đã đọc tin steer mang `client` đó; mọi `trace` có `at`; `result` có `context_window` (chỉ Claude).

## CSS

(2026-11-23.) Chia theo vùng, mỗi file một việc: `app.css` (token, theme tối và sáng, nút, popover, đầu panel, phiếu cổng, ô nhập, mọi thứ các view dùng chung; `main.tsx` import), `composer.css` (composer, pill model, danh sách `@`, thumbnail ảnh, hộp lệnh; `Composer.tsx` import), `dock.css` (hàng đợi, tiến độ, bảng job, bảng Agents, dòng trạng thái, bảng phím tắt; `App.tsx` import), `transcript.css` (dòng chat, markdown `.md`, biên nhận cổng, thanh dẫn tin; `Log.tsx` import), `blocks.css` (khung ASCII, khối tool, suy nghĩ gập, `JobView`; `Frame.tsx` và `JobView.tsx` import).

## Giới hạn đã biết

- Tin chỉ có ảnh (không chữ) không gửi được: Send cần chữ.
- File không phải ảnh dán hay thả vào composer bị bỏ qua, không báo gì.
- `GateRecord` không cho thấy quyết định đã chọn: tin `decision` không nằm trong các dòng của chat (`applyBatch` bỏ chúng), nên biên nhận chỉ là cái đã hỏi.
- Hai tab của cùng server ghi chung `localStorage["queue:<chat>"]` và không đọc thay đổi của nhau: lần ghi cuối thắng (chỉ việc gửi một thẻ được bảo vệ, bằng `claim`).
- Sau khi SSE nối lại mà mất một tin kết thúc, hàng đợi dừng như `failed` dù lượt thật đã `done`.
- Một hàng đợi nạp từ bộ nhớ chờ `Send next`, không tự chạy tiếp.
- Thời gian đang chạy của khối, bảng job và hàng Agents tính từ `at` của server; đồng hồ trình duyệt lệch thì giờ lệch (không âm: cắt ở 0).
