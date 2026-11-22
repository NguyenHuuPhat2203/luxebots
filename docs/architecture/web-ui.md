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
- Vàng hướng dương (`--accent`) chỉ cho phía con người (lead, Send, cursor, bong bóng tin của người); chỗ vàng là chữ hoặc viền focus thì dùng `--accent-ink` cho đủ tương phản. Không tím. Màu vai trò của agent không dùng vàng đó: ai-engineer là xanh chanh (`--lime`, `#84cc16` trong office), agent custom bỏ dải hue vàng và tím (`colorFor`); riêng tech-lead còn vàng, chờ chủ repo quyết. Link trong Settings dùng `--fg` kèm gạch chân, không phải `--accent-ink`.
- Không `·` nối meta, không uppercase, không emoji.
- Fonts từ Google Fonts, fallback system.

## Bố cục

(2026-11-06, bo khối 2026-11-16):

- Hai khối bo tròn trên nền, cách nhau 12px: văn phòng 3D là sân khấu chính (3/4, `.stage`, xem [office.md](office.md)), chat là panel phải (`minmax(380px, 25vw)`): đầu panel = wordmark + tìm + bộ nhớ + kết nối + Settings + chuông + picker repo + quota; giữa = transcript + gate slip; cuối = composer.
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

**Settings** (2026-11-22, `Settings.tsx`, `App.tsx`): nút bánh răng (và nút phích cắm, mở thẳng tab Connections) mở một tấm che lên sân khấu (`.settings`, `inset` 12px, trên office và HUD); khung chat bên phải vẫn dùng được. Đóng bằng nút Close hoặc Escape; Escape đóng thứ ở trong cùng trước: popover (`useDismiss` nghe ở `document`, pha capture, và gọi `preventDefault()` khi đóng), ô composer và hộp lệnh (cũng `preventDefault()`: Escape gõ trong composer chỉ đóng palette, không bao giờ đóng Settings), rồi mới tới Settings, nghe ở `window`, pha bubble, và bỏ qua phím đã `defaultPrevented`. Không dựa vào tên class CSS. Năm tab, mỗi tab tải khi được mở và sau mỗi thao tác:

| Tab | GET | Gửi (`POST {command}` → `{reply, status}`) |
|---|---|---|
| Account (`Account.tsx`) | `/api/account` | `/login subscription`, `/code <code>`, `/login api <key>`, `/logout` (hỏi `confirm`) |
| Models (`Models.tsx`) | `/api/settings` | `/settings <role> <model> [effort]`, `/settings <role> default`, `/settings cache <default\|5m\|1h>` |
| Connections (`Connections.tsx`) | `/api/connections`, `/api/inbox` | `/telegram`, `/discord` qua `POST /api/connections/<app>`; `/inbox …` qua `POST /api/inbox` |
| Routines (`Routines.tsx`) | `/api/routines` | `/routine run\|pause\|resume\|rm\|slack <id> …`, và form Add |
| Scorecard (`Scorecard.tsx`) | `/api/scorecard` | `/steer` (Refresh) |

- Tab ẩn nếu server không cho: trang chỉ hỏi `/api/status` một lần mỗi lần tải (`main.tsx`; 401 → `Login`) và chuyển body xuống `App`. Account và Models là tab của admin nên ẩn khi `admin` là false (`hiddenTabs` trong `types.ts`, không probe nữa); chỉ Routines còn probe `/api/routines` một lần, 403 hoặc 404 (company server) thì bỏ tab; Connections ẩn khi `GET /api/connections` là 404. Lệnh trơn mà tab của nó bị ẩn thì không mở gì mà gửi dòng trơn qua chat như trước (vd. `/status` của người không phải admin).
- Tab chỉ gửi đúng dòng lệnh người ta gõ tay, không ghi vào chat, không ghi log. Dòng ghép từ form nằm ở `lines.ts` (`settingsLine`, `routineLine`; test `tests/web_lines.test.ts`).
- Ô bí mật (API key, URL Slack): `type=password`, `autocomplete=off`, chỉ nằm trong state của ô và xoá khi server đã trả lời (còn nguyên chỉ khi request hỏng: không có trả lời, hoặc 4xx/5xx như 403, 404), không vào `localStorage`. Lỗi mạng hay lỗi của server thành dòng trả lời của tab (`useRun` dựng trên `call` của `api.ts`), không ném lên console. Mỗi thẻ Telegram/Discord cũng chạy qua `useRun`: nút khoá tới khi có câu trả lời, lỗi của server (`error`) hiện dưới thẻ. Nút đang chạy bị khoá và hiện `working…` tới khi có trả lời. Mỗi tab dưới đây kết thúc bằng một `TabStatus` (`shared.tsx`): lỗi tải, dòng `Loading…` khi chưa có dữ liệu, và câu trả lời của lệnh vừa chạy; đều là vùng `role=status` hoặc `alert`.
- Account: đang đăng nhập hay không, bằng gì, email, quota. Chưa đăng nhập thì sau Use subscription hiện link đăng nhập (từ câu trả lời) và ô code. Không bao giờ hiện key.
- Models: bảng mọi vai trò và subagent, ô model (mặc định, các model server cho, `codex` chỉ cho vai trò server báo `codex: true` = vai trò này được dùng Codex; model đang lưu mà không có trong danh sách vẫn hiện), ô effort (khoá khi model là mặc định, vì lệnh cần model), ô cache.
- Connections: thẻ Telegram, Discord (như dưới đây) và thẻ **Outlook inbox**: nguồn (Microsoft, mock, chưa cài), hộp thư, giờ digest, số ngày giữ, Slack có hay không (không bao giờ URL), chi phí; nút Setup (client id, tenant id), Use mock, Sign in (mở trình duyệt trên máy chạy server), Turn on/off, Skip và Remove người gửi, Keep n ngày, Slack (password) và Off, **Fetch now** gửi `/inbox` vào chat `web:inbox` như gõ ở đó rồi chuyển sang chat đó (nút khoá vài giây sau mỗi lần bấm, tránh gửi đôi).
- Routines: mỗi routine có loại, lịch, model, nội dung, Slack, lần chạy trước, lần chạy tới (`due` khi đã quá giờ, `none` khi đang dừng), chi phí; Run now, Pause/Resume, Delete (`confirm`), Slack; nội dung chỉ hiện với custom, report, news (cleanup và memory dùng prompt nội bộ của agent). Form Add ghép `/routine add|cleanup|report|news|memory <when> [model] [what]`.
- Scorecard: số liệu `/stats` có cấu trúc (tổng, theo tuần, tỉ lệ ký lần đầu, cổng qua không cần người, chi phí mỗi thay đổi, trung bình feature đã deploy, check hỏng, cache) và đề xuất của `/steer`: Refresh gửi `/steer` (một lần gọi model, có chi phí), Apply n gửi `/steer apply n` vào chat đang mở như gõ ở đó (nút khoá vài giây sau mỗi lần bấm).

**Kết nối** (`Connections.tsx`, nay là một tab của Settings): một thẻ cho mỗi app trong `GET /api/connections` (hiện là Telegram và Discord), cùng chạy lệnh `/telegram` và `/discord` qua `POST /api/connections/<app>` `{command}` → `{reply, status}`. App giữ `GET /api/connections` (`{<tên app>: Status}`, `Status.label` là tên hiển thị, id là chuỗi, không có token), tải lại khi mở trang, mỗi 2 giây khi tab mở, và khi stream đẩy `{type: "connections"}`; tin này App bắt ngay ở `onmessage`, không vào `msgs`, transcript hay office. 404 (company server) thì ẩn nút phích cắm và tab.
- Thẻ chưa nối: các bước cài kèm link (@BotFather; Developer Portal), ô token `type=password` `autocomplete=off`, nút Connect (hiện `working…` khi đang chạy). Token chỉ nằm trong state của ô, xoá khi server đã trả lời (còn nguyên chỉ khi request hỏng), không vào `localStorage`; câu trả lời (vd. token bị từ chối, vẫn HTTP 200) hiện dưới ô bằng `TabStatus`.
- Thẻ đã nối: `@name` và on/off hoặc lỗi cuối; "How to reach" (link `t.me`, hoặc link mời Discord kèm cách nhắn bot); hộp Bot và Reports (`on|off`, `reports on|off`); "Waiting for you" với Ignore và Allow (`ignore|allow <id>`); "Can talk" với Remove (`deny <id>`); Disconnect có `confirm`.
- Số trên nút phích cắm = số yêu cầu đang chờ; bấm nút (hay một dòng của chuông) mở Settings ở tab Connections. Không còn popover Connections. Palette lệnh vẫn có `/telegram` và `/discord`, gợi ý thêm "or Connections in the header".

**Menu ⋯ của chat** (`ChatList.tsx`): cạnh nút New chat, một popover cho chat đang mở; mỗi mục gửi qua chat như gõ ở đó: New session (`/new`), Compact (`/compact`), Clear history (`/clear`, hỏi `confirm`), Save as skill (`/learn`).

Các popover (tìm, bộ nhớ, ⋯, chuông, và nút phích cắm, bánh răng) dùng chung class `.pop` (nút + vùng chứa), `.pop-panel` (tấm bên dưới), `.pop-list` (danh sách); khối của tab Settings là `.card`, dòng chữ mờ của nó là `.note`, danh sách trong khối là `.card-list` (chữ trong chat vẫn là `.line.note`). Các popover đóng cùng một cách: bấm ra ngoài hoặc Esc (`useDismiss` trong `shared.tsx`, cùng chỗ với `ago`, `initialTheme`, `quotaText`, `useTablist`, `useRun`, `useResource`, kiểu `Subscribe`; `jsonInit`, `call` và `post` ở `api.ts`).

## Lỗi, cổng bị từ chối, trợ năng

(2026-11-22)

- **`call(url, init?)`** (`api.ts`, thuần, không React; `feed.ts` dùng được) là cách trang nói với server: không bao giờ ném, trả `{ok: true, body}` hoặc `{ok: false, error, status}` (`error` của server; `error <status>` khi thân không phải JSON, như 500 dạng chữ; hay "The server did not answer." với `status` 0). `status` cho chỗ cần 401, 403, 404. Mọi lời gọi của trang đi qua nó: `useRun`, `useResource` (403/404 thành "This server does not offer this.", lỗi khác hiện lý do của server), `loadConns` (404 → không có nút kết nối), `loadHistory`, danh sách lệnh của Composer, `Login` (401 → "This server does not know that key.", lỗi khác hiện lý do của server), `main.tsx` (401 → `Login`), `send`, `decide`, Memory, Search, đổi repo (hiện lỗi dưới ô chọn, vd. "unknown workspace"), `refresh` và `refreshChats`. Ngoại lệ: luồng SSE (`EventSource`) và icon SVG (`badge.ts`).
- **Quyết định bị từ chối**: `onDecide` của `AskCard` trả `Promise<string | null>` (`null` khi server nhận, không thì lý do bị từ chối). Phiếu chỉ đóng dấu Approved/Rejected khi server nhận; khi server từ chối (vd. `400 invalid plan: …` cho kế hoạch sửa tay) lý do hiện ngay trên phiếu (dòng `.ask-err`, `role=alert`, xoá ở lần thử kế tiếp) và thành một dòng trong chat đang mở; phiếu và ô sửa giữ nguyên để sửa rồi gửi lại. Trong lúc chờ, bấm lần hai bị bỏ qua.
- **Phiếu sống và bản ghi**: `AskCard` chỉ là phiếu sống (ở `gate-dock`); gate trong transcript là `GateRecord` (tiêu đề, nội dung, ảnh chụp), cùng dùng `GateHead` và `GateShots`. Câu hỏi của spec đọc từ `SpecData` (`wire.ts`).
- **Memory**: lỗi của server hiện trong popover (`.pop-note`, `role=alert`); sửa file lỗi thì ô sửa và chữ đang gõ còn nguyên, chỉ đóng khi server nhận. Mọi form một-hai ô của Settings (`FieldForm.tsx`: Account, thẻ Telegram/Discord, Outlook inbox, Slack của routine) cắt khoảng trắng, không gửi khi ô trống, và xoá ô khi server đã trả lời; chữ gõ chỉ còn nguyên khi request hỏng (không có trả lời, hoặc 4xx/5xx như 403, 404). Lệnh mà server từ chối bằng chữ trong câu trả lời (vd. "not an Anthropic API key") vẫn trả HTTP 200 nên ô vẫn xoá; lý do hiện dưới form. Form Add của Routines thì chỉ xoá ô "what" khi `run` báo ok, cùng quy tắc.
- **`App` / `Log`**: `App` giữ điều hướng (chat đang mở, cổng ở phía trước, Settings), hành động (`send`, `decide`) và bố cục; phần thuần của transcript là `chatView(msgs, features, selected)` trong `feed.ts` (`asks`, `items` với các lượt chạy của feature xen theo `id` dòng, `slips`, `steps`/`results`/`tasks`/`activity`, `turnCalls`, `turnResult`, `leadBusy`; test `tests/web_feed.test.ts`). `Log.tsx` giữ cuộn: dính đáy khi có dòng mới trừ khi người dùng cuộn lên, dính lại khi dòng cuối là của người, và nhảy tới dòng của kết quả tìm rồi nháy.
- **`Sidebar({me, rate, children})`** chỉ dựng đầu panel; `App` đưa vào Search, Memory, nút phích cắm, nút bánh răng và chuông làm children. `ThemeToggle.tsx` tự giữ theme. `Settings` chỉ giữ khung (các tab, Close, Escape) và để `App` vẽ tab đang mở (`children(tab)`), nên không chuyền prop chỉ để chuyền tiếp.
- **Dạng của `input` một trace** (`TaskInput`, `ResultInput`, `AgentInput` trong `types.ts`) được đọc ở một chỗ: `agentName`, `agentInput`, `taskInput`, `resultInput` trong `feed.ts`; `subagentDone`, `subagentState` và `fmtSecs` (một cách ghi thời lượng, làm tròn giây trước: `12s`, `59s`, `1m00s`, `1m15s`, `2m05s`) cũng ở đó, và office (`director.ts`) dùng lại chúng. `subagentState(task, result)` là `running`, `done` hay `failed`, một cách đọc cho card, DAG và office: `failed` khi dòng `task` kết thúc bằng bất cứ gì khác `completed` (failed, killed, stopped); agent chạy nền mà dòng `task` cuối là `running` rồi `tool_result` về bình thường là `done`.
- **Trợ năng**: tablist của chuông và của Settings dùng chung hook `useTablist` (`shared.tsx`): mũi tên trái phải, Home, End, đi vòng, tab chọn nhận focus; chuông còn có tabpanel; palette lệnh là combobox (`aria-controls`, `aria-activedescendant`); danh sách quyết định của phiếu và hộp lệnh có `aria-activedescendant`; ô chọn chat và ô chọn workspace có `aria-label`; vùng `role=status` của `Log` đọc tin của chat đang mở mà `subscribe` của `useFeed` đưa tới (câu của developer, kết quả, ghi chú; luồng SSE và các dòng riêng của trang như lỗi 409, do `notify` báo cho cùng người nghe), còn lịch sử nạp bằng `load` không đi qua đó nên không bao giờ bị đọc lên; vùng khác đọc cổng vừa tới; đóng Settings thì focus về nút bánh răng.

## Icon = asset

(2026-11-10):

- Không dùng ký tự (☀ ✓ ⚙ …) làm icon.
- SVG Lucide (ISC, `LICENSE` kèm theo) lưu trong repo ở `web/public/assets/icons/`, Vite chép vào `dist/assets/icons/`, server serve qua mount `/assets`.
- `Icon.tsx` vẽ bằng CSS `mask` + `background: currentColor` nên icon ăn theo màu chữ và theme.
- Thêm icon: tải file SVG vào thư mục đó, thêm tên vào `IconName`.

## Composer

Model sonnet/opus/haiku + effort.
Gõ `/` mở bảng lệnh (Composer lấy bảng `[tên, đối số, mô tả]` từ `GET /api/commands`, cần đăng nhập; đó là `COMMANDS` của `ui/commands/table.ts`, chính bảng dựng ra chữ `HELP`; mỗi dòng hiện tên, đối số và mô tả): ↑↓ chọn, Tab/Enter điền, Enter lần nữa gửi. Nếu `GET /api/commands` lỗi thì palette trống cho tới lần gõ `/` kế tiếp (gõ lại thì hỏi lại, không có vòng lặp thử lại). Chữ `/help` cũng dựng từng dòng từ bảng này (`tên đối số (mô tả)`). Với lệnh trơn có giao diện (bên dưới), Tab chỉ điền `/lệnh ` để gõ đối số; Enter hay bấm mới mở giao diện. Hai ô chọn model và effort (`pick`) do `App` giữ (và lưu `localStorage["model"]`, `["effort"]`), vì mọi dòng `App` gửi đều mang chúng (chat, Fetch now, `/steer apply`); Composer chỉ hiện và đổi chúng, và báo `App` khi ô nhập có chữ (`composerBusy`, để phiếu cổng mới mở không giành focus).
**Lệnh trơn mở giao diện** (2026-11-22): bảng `OPENS` trong `types.ts`, Enter và palette cùng đọc: gõ hoặc chọn `/status`, `/login` → Settings › Account; `/settings` → Models; `/telegram`, `/discord`, `/inbox` → Connections; `/routine` → Routines; `/stats`, `/steer` → Scorecard; `/search` → ô tìm; `/memory` → bảng Memory. `/lệnh đối số` vẫn gửi và chạy như cũ; `/logout`, `/clear`, `/new`, `/compact`, `/learn`, `/flow` trơn vẫn chạy.
Composer không khoá khi agent đang làm: tin gửi lúc đó (chat web, hoặc chat VS Code đang mở trên web) đi thẳng vào lượt của developer và hiện nhãn `while it works` (xem "Lái khi đang làm" trong [agents.md](agents.md)).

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
- UI:
  - `AgentCard` (avatar, mô tả, dot nhấp nháy + bước đang làm, 2 bước gần nhất, kết quả),
  - `TeamStrip` ở lobby (lead + team, sáng khi đang chạy, ✓ khi xong),
  - dòng mới trượt vào (`rise`), card đang chạy "thở" (`breathe`); tắt khi `prefers-reduced-motion`.
  - dòng bấm được để mở (đầu card `AgentCard` và `FeatureRun`, dòng `tool_use` và `tool_result` dài của `Transcript`) là `<button>` có `aria-expanded`, dùng được bằng bàn phím; hai ô chọn model và effort của composer có `aria-label`.

## Delta song song

UI gộp delta theo (feature, role), tìm ngược dòng live gần nhất.

## Lịch sử

Mọi message UI (trừ `delta`, `state`, `decision`) ghi bảng `log` trong `events.db` kèm `id`; `GET /api/log?channel=<chat hoặc fid>`.
UI nạp một lần/kênh, dedupe theo `id` với SSE; lịch sử đứng trước tin live. Nạp lỗi (server khởi động lại, không phải 200, thân không phải JSON) thì gỡ dấu "đã nạp" của kênh, lần chọn kế tiếp hỏi lại. SSE, lịch sử và `refresh` nằm trong hook `useFeed()` (`useFeed.ts`), nạp luôn lịch sử của mọi kênh trong `FEEDS` lúc bắt đầu và trả `notes` (các dòng có `at` của chúng, cũ trước) cho chuông; phần thuần (`merge`, `withHistory`, `loadHistory` đi qua `call`, `subagents`, `subagentDone`, `subagentState`, `chatView`, `bellRows`, `isNote`, `fmtSecs`, quy tắc "subagent đã xong hay hỏng" dùng chung cho `AgentCard`, `Dag`, `director.ts`) nằm ở `feed.ts`, không React, kiểm bằng node (`tests/web_feed.test.ts`, `tests/web_feed.clean.test.ts`).
Restart server không mất transcript.

## Chuông: hộp "cần anh"

(2026-11-15, ba tab từ 2026-11-16; `web/src/Bell.tsx`, `App.tsx`; chuông nhận `notes` của `useFeed`, không tự tải lịch sử). Mỗi tab liệt kê gì là hàm thuần `bellRows({features, notes, conns, seen, acked})` trong `feed.ts` (test `tests/web_feed.clean.test.ts`): nó trả các dòng với `open` là dữ liệu (`gate`, `chat` kèm `ack`, hoặc `connections`); `Bell` giữ state (`seen`, `acked`, tab, mở/đóng) và vẽ.

Một chỗ cho mọi thứ đang muốn con người, dù đang mở chat nào. Chỉ nằm trong trang web, không có thông báo ở mức hệ điều hành.

- **Needs you**: feature đang chờ ở cổng (`Feature.waiting` từ `GET /api/features`), được đếm cho tới khi cổng được trả lời;
  và feature tự dừng (`state: halted`, lý do ở `Feature.halted`), được đếm cho tới khi được mở một lần (`localStorage["bell-ack"]`: chỉ nhận mảng chuỗi, giá trị hỏng hay không đọc được thì coi như rỗng, giữ 100 id mới nhất; `readAcked`, `ack` trong `feed.ts`).
- **For your info**: ghi chú có `at` của các chat trong `FEEDS` (`web:inbox`, `web:routines`; `notes` của `useFeed`).
  Chưa đọc cho tới khi tab này đã được nhìn rồi đóng danh sách, hoặc chat đó đang ở trên màn hình.
- **Done**: ghi chú đã đọc, feature dừng đã mở, và feature đã `deployed`.
- Mỗi yêu cầu của người lạ (từ `Connections`) là một dòng trong Needs you: "<name> wants to chat on <App>" kèm câu đầu; bấm thì mở tab Connections của Settings. Hết khi yêu cầu được Allow hoặc Ignore.
- Số trên chuông = Needs you + For your info. Số trên tiêu đề tab trình duyệt vẫn là số cổng đang chờ.
- Bấm một cổng: `App.openGate` đặt `front` = feature đó (phiếu ở `gate-dock` ưu tiên `front`) và mở chat sở hữu nó.
  Bấm ghi chú hoặc feature: mở chat của nó.
- `GET /api/features` có thêm `title` (tiêu đề spec, chưa có thì đầu request) và `halted`.
- Đã thử trên trình duyệt (2026-11-16): 2 cổng spec + 1 feature dừng + 1 báo cáo routine → số 4;
  mở feature dừng thì còn 3 và nó sang Done; nhìn tab For your info rồi đóng thì báo cáo sang Done.
