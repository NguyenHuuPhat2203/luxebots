# Audit luxebots: clean code, clean architecture, OOP và SOLID

Ngày: 2026-11-22. Commit: `121bc17`. Phạm vi: `src/` (17.776 dòng, 44 file), `web/src/` (4.044 dòng), `tests/` (11.387 dòng, 346 test). Báo cáo không sửa mã.

**Trạng thái (2026-11-22, sau kế hoạch dọn `docs/plans/2026-11-22-luxebots-clean-plan.md`, 18 task, một lần review toàn nhánh và một đợt sửa):** đã sửa các lỗi thật của mục 4 và các phát hiện thiết kế của mục 5; hành vi đổi cố ý ghi ở `docs/architecture/core.md`, mục "Quyết định cố ý đổi hành vi so với hrstcrew". Review cuối chấm lại: clean code 3,5, clean architecture 4, OOP 4, SOLID 3,5 (trước là 3,0 / 3,0 / 3,4 / 2,9). Cố ý để lại: `pyRound` trong `compat.ts` (dòng chi phí, dòng chi phí của inbox và `/stats` pin cách làm tròn hoà của Python, `toFixed` làm đổi số in ra); `Msg` (union sự kiện SSE) vẫn là kiểu của web vì server không có một nơi sinh có kiểu; `createApp` còn khoảng 690 dòng (plan nhắm khoảng 600), `Commands` vẫn dựng lại mỗi lần gọi, `Sidebar` còn 13 prop, `ASK_ONLY` vẫn ở `domain.ts`: phần sửa mà mục 5.1, 5.6, 5.8, 5.11 nêu đã làm, phần còn lại chỉ là kích thước, và mục 7 nói không tách chỉ vì kích thước; mọi mục của mục 7 (không nên làm) giữ nguyên. Còn lại `any` chỉ ở rìa dữ liệu ngoài (Telegram, Discord, Graph, MCP, JSON của CLI), kèm lý do.

## Cách làm

- 8 reviewer đọc mã theo phần: core và brain; memory; agents và orchestrator; lobby, inbox và routines; server và lệnh; chat app và auth; hạ tầng repo; web. Cả 8 dùng chung một bộ tiêu chí:
  - clean code (CC): tên, độ dài hàm, mã lặp, xử lý lỗi, kiểu;
  - clean architecture (CA): hướng phụ thuộc, port/adapter, logic thuần, giữ framework ở rìa, khả năng test, nơi dựng đối tượng;
  - OOP: đóng gói, trừu tượng, kế thừa, đa hình;
  - SOLID.
- Số đo tự động:
  - ast-grep: độ dài hàm và lớp;
  - đồ thị import;
  - đếm `any`, `Json` và cast;
  - mã lặp (cửa sổ 6 dòng);
  - độ phủ test (`node --test --experimental-test-coverage`);
  - các file mà ba feature sau bản port (Discord, Connections, Settings) đã phải sửa.
- Lập trường YAGNI:
  - một adapter là seam giả định, hai adapter mới là seam thật;
  - không đề xuất interface chỉ có một cài đặt, factory chỉ có một sản phẩm, hay pattern cho có;
  - mỗi phát hiện phải chỉ ra một cái giá thấy được trong chính repo này.
- Mức độ:
  - **H**: gây lỗi, hoặc làm một thay đổi sắp tới tốn kém ngay bây giờ;
  - **M**: gây cản trở, có bằng chứng;
  - **L**: chỉ là đánh bóng.
- Giới hạn:
  - reviewer đọc mã và phần lớn không chạy test; chỗ nào là suy luận thì ghi [suy luận];
  - 8 lỗi ở mục 4 đã được đọc lại tận dòng.
- Cột "hrstcrew" cho biết hrstcrew có cùng vấn đề không. hrstcrew đã đóng băng: chỉ vá lỗi ở đó; phần thiết kế chỉ sửa ở luxebots.

## 1. Kết luận

Điểm chung khoảng **3/5**. Khung kiến trúc tốt và có test giữ. Điểm yếu dồn vào vài file lớn ở rìa và vào dữ liệu không có kiểu ở lõi.

- **Cái khung đúng:**
  - Tầng được test giữ, không có vi phạm.
  - Máy trạng thái của gated flow là hàm thuần.
  - Các seam thật đều có hai adapter trở lên.
  - SDK và các thư viện nặng chỉ nằm ở rìa.
  - Vai trò agent là dữ liệu.
  - Độ phủ test 94% số dòng.
- **Ba vấn đề lớn:**
  1. **File ôm nhiều việc.** `createApp` (`ui/server.ts`) là một closure dài 1029 dòng, và cả ba feature sau bản port đều phải sửa nó. `Graph` (`memory.ts`) có 1735 dòng và 71 method. `inbox.ts` chứa trọn một OAuth client.
  2. **Dữ liệu lõi không có kiểu.** Agent trả về `Spec`, `Report`, `Changeset` có kiểu, nhưng `Feature` lại lưu chúng dưới dạng `Json` (`Record<string, any>`). Vì thế `stats`, `steer` và `record` đọc theo tên khoá mà trình biên dịch không kiểm được.
  3. **Thêm một chat app hay một lệnh phải sửa nhiều nơi.** Tên Telegram và Discord được viết cứng ở khoảng 12 file; danh sách lệnh `/` có ở 7 nơi.
- **Mã chép tay đã bắt đầu lệch nhau.** Bản `pieces` của Telegram thiếu đoạn chặn cắt đôi emoji mà bản của Discord đã có. Hai danh sách chặn bí mật không giống nhau.
- **Còn dấu vết của bản port Python, nay không cần nữa:** `ValueError` dùng để điều khiển luồng, `pyRepr` có 6 bản, lỗi đặt tên `"AssertionError"`.

| Phần | File chính | CC | CA | OOP | SOLID |
|---|---|---|---|---|---|
| Core, brain | domain, brain, codex, sessions, settings, home | 3 | 3 | 4 | 3 |
| Memory | memory | 3 | 3 | 3 | 3 |
| Agents, orchestrator | agents, roster, orchestrator/* | 3 | 3 | 3 | 3 |
| Lobby, inbox, routines | lobby, context, routines, steer, stats, inbox | 3 | 3 | 3 | 3 |
| Server, lệnh | ui/server, ui/commands, editor_tools, cli, importer | 3 | 2 | 3 | 2 |
| Chat app, auth | chat_bridge, telegram*, discord*, slack, auth, users | 3 | 4 | 3 | 3 |
| Hạ tầng repo | checks, browser, undo, repo, aio, compat, difflib, toml | 3 | 3 | 4 | 3 |
| Web | web/src | 3 | 3 | 4 | 3 |
| **Trung bình** | | **3,0** | **3,0** | **3,4** | **2,9** |

## 2. Điểm mạnh nên giữ

- **Tầng có test giữ.** `tests/layers.test.ts` bắt mọi import ngược tầng; hiện không có vi phạm nào.
- **Máy trạng thái thuần.**
  - `orchestrator/state.ts` không có I/O, không đồng hồ, không số ngẫu nhiên.
  - `step(f, e, limits)` phân nhánh bằng bảng `HANDLERS` (`state.ts:908-927`).
  - `tests/orchestrator.t13.test.ts` gọi `step(` 44 lần mà không cần fake.
  - `Feature.replay` dựng lại việc đang chạy chỉ từ log.
- **Seam thật đều có từ hai adapter trở lên:**
  - `Brain`: `ClaudeBrain`, `FakeBrain`, `CodexBrain`, `WithCodex`.
  - `SessionStore`: `InMemory`, `Json`.
  - `HumanChannel`: `WebHumanChannel`, `FakeHumanChannel` (20 file test dùng).
  - `MailSource`: `MockSource`, `GraphSource`. Đường MCP dùng lại `GraphSource`, không có parser thứ hai.
  - Transport Telegram/Discord: `BotApi`, `RestApi`, `GatewayApi`, socket và fetch đều tiêm vào được.
- **Thư viện nặng ở rìa:**
  - SDK Claude chỉ có trong `brain.ts` và `auth.ts`, và hàm `query` của SDK tiêm được (`brain.ts:162-166`). `BrainRequest`/`BrainResult` không chứa kiểu nào của SDK.
  - `playwright-core` chỉ có trong `browser.ts`.
  - SQLite của memory đi qua một seam riêng `st`/`all`/`get`/`run`/`tx` (`memory.ts:321-360`).
- **Vai trò là dữ liệu.**
  - Thêm persona chỉ cần thêm một thư mục (`roster.ts:69-90`).
  - Vai trò được nối với loại agent bằng một bảng duy nhất, `KIND` (`agents.ts:589-596`).
  - Agent parse đầu ra thành kiểu domain ngay ở rìa (`agents.ts:412, 525, 571`).
- **Logic thuần test được không cần I/O:**
  - `stats.compute()` trả `Scorecard` có kiểu, và `render()` dựng chữ chỉ từ đó.
  - `routines.due()` và `nextRun()` nhận `now` từ ngoài.
  - `ChangeGate.held`, `undo.signals`, `repo.tree`.
- **Ghi và huỷ đúng:**
  - `remember` của memory chạy trong một transaction: lời gọi sai không để lại gì.
  - `checks.run` dừng cả cây tiến trình khi bị huỷ, và chỉ cache kết quả qua khi fingerprint không đổi.
- **Bí mật được giữ:**
  - Không `status()` nào chứa token hay URL webhook.
  - Lỗi của bot bỏ URL chứa token.
  - `users.ts` lưu key ở dạng băm và so sánh bằng `timingSafeEqual`.
  - `auth.ts` không ghi vào `process.env`.
- **Kiểu và lint sạch:**
  - Không `@ts-ignore`, không `!` non-null.
  - Biome `recommended` không còn cảnh báo nào.
  - Chỗ nào dùng `any` đều có `biome-ignore` ghi lý do.
- **Web:**
  - `useResource`, `useRun` và `useLock` (`shared.tsx`) giữ các tab Settings ở mức 60–110 dòng.
  - `lines.ts` là hàm thuần và có test.
  - Thư mục `office/` tách sạch; three.js được tải lười.
  - Tin SSE được gom thành một lần cập nhật mỗi khung hình.
  - Tablist của Settings dùng được bằng bàn phím.

## 3. Số đo

| Chỉ số | Giá trị |
|---|---|
| Hàm và method | 1.479. Dài hơn 60 dòng: 30; hơn 100: 8; hơn 200: 3 |
| Hàm dài nhất | `createApp` 1029 (`ui/server.ts:848`, chứa `chatCompletions` 275), `parseToml` 273, `traceMessage` 152, `memory.functions` 117, `runAgent` 114, `memory.brief` 113, `importHome` 101 |
| Lớp | 81. Lớn nhất: `Graph` 1735 dòng / 76 thành viên, `Orchestrator` 757 / 55, `Inbox` 557 / 34, `ChatBridge` 474 / 41 (21 protected), `Lobby` 438, `Commands` 376 |
| Kế thừa | `Brain` 4 lớp con, `Agent` 7, `ChatBridge` 2, `MailSource` 2, `SessionStore` 2, `HumanChannel` 2, `Infra` 1 (chỉ `FakeInfra`), cộng 8 lớp lỗi kiểu Python |
| Chỗ thoát khỏi kiểu | `any` 24 chỗ; `Json` dùng 217 lần, định nghĩa 5 lần; cast `as` 445 (memory 75, inbox 63, brain 47); `!` 0; `@ts-ignore` 0 |
| Lỗi kiểu Python | `new ValueError` 62, `instanceof ValueError` 25, `isOSError(` 16 |
| `catch` rỗng | 14 (`server.ts` 3, `chat_bridge.ts` 2, `brain.ts` 2, …) |
| I/O đồng bộ | 247 lời gọi `*Sync` (server 27, importer 27, inbox 21) |
| Đồ thị import | 0 vi phạm tầng. 1 vòng (chỉ có import kiểu): `server.ts` → `telegram_chat`/`discord_chat` → `chat_bridge.ts:22` → `server.ts`. Import ra ngoài nhiều nhất: `server.ts` 25, `service.ts` 19 |
| Mã lặp | Lặp nguyên văn thấp (8 cửa sổ 6 dòng), nhưng nhiều hàm nhỏ bị chép: `isFile` ×6, `pyRepr` ×6, `resolveReal` ×4, `splitlines` ×3, `pieces` ×2, biểu thức lấy chữ của lỗi ×12 |
| Độ phủ test | 94,33% dòng, 86,38% nhánh, 93,07% hàm. Thấp nhất: `cli.ts` 38,7%, `auth.ts` 59,7%, `editor_tools.ts` 77,8%, `telegram.ts` 79,3%; nhánh của `commands.ts` 74,6% |
| Lint | Biome `recommended` trên `src` và `tests`: 0 cảnh báo. `web/src` không có linter nào, chỉ có `tsc` |
| Điểm nóng thay đổi | Ba feature sau bản port sửa lần lượt 19, 23 và 40 file. Cả ba đều sửa `ui/server.ts`, `ui/commands.ts`, `web/src/types.ts` và `web/src/Composer.tsx` |

## 4. Lỗi thật tìm thấy trong lúc audit (sửa trước)

| # | Ở đâu | Lỗi | Hậu quả | Sửa | hrstcrew |
|---|---|---|---|---|---|
| 1 | `brain.ts:344-346`, `orchestrator/service.ts:790` | `ClaudeBrain.run` ném lại nguyên lỗi của SDK khi Claude Code thoát giữa chừng; `runAgent` chỉ thử lại `AgentError`/`BrainError` | Một lần Claude Code crash là feature dừng hẳn, trong khi Codex gặp cùng lỗi thì được thử lại. Điều này trái với chú thích của `BrainError` ("crash, auth, no CLI") | Trong `catch`, sau bước kiểm abort: `throw new BrainError(e.message, { cause: e })` | có (`service.py:570`) |
| 2 | `ui/chat_bridge.ts:28` và `ui/server.ts:1646-1654` | Hai danh sách chặn bí mật khác nhau. VS Code chặn key `sk-ant-` ở bất cứ đâu và chặn `hooks.slack.com/`; Telegram/Discord chỉ chặn 5 lệnh | `/inbox slack <url>` hay `/routine slack <id> <url>` gõ trong Telegram vẫn chạy và được lưu, nên URL webhook nằm trên máy chủ Telegram. Đó đúng là điều danh sách kia sinh ra để tránh | Một hàm `refusal(text)` dùng chung cho mọi đường vào | có |
| 3 | `telegram.ts:102-113` | `pieces` của Telegram thiếu dòng chặn cắt giữa một cặp surrogate, dòng mà bản chép ở `discord.ts:263-275` đã có | Câu trả lời dài có thể bị cắt giữa một emoji, mẩu tin mang nửa ký tự. Telegram từ chối hoặc hiện ký tự hỏng [suy luận] | Giữ một bản `pieces(text, limit)` có dòng chặn; Discord import bản đó | không |
| 4 | `compat.ts:20-22` | `isOSError` nhận mọi `Error` có `code` là chuỗi, nên nhận cả `ABORT_ERR` và `ERR_INVALID_URL` (reviewer đã thử trên Node 24.16) | 16 nơi gọi hàm này coi một lần huỷ hay một lỗi lập trình là lỗi I/O rồi nuốt mất. Ví dụ: `service.ts:379` báo "record not written" | Kiểm `typeof e.errno === "number"` | không |
| 5 | `checks.ts:539-566` | `serve()` không nhận `signal`; vòng chờ app khởi động dùng `sleep(300)` | Bấm Stop lúc app đang khởi động thì không có gì xảy ra trong tối đa `timeout` (mặc định 60 s); sau đó QA vẫn chạy trên một signal đã huỷ. Bản Python huỷ được ngay | `serve(repo, s, body, signal)` và `sleep(300, signal)`; truyền signal ở `service.ts:671` | không (lỗi mới sinh ra khi port) |
| 6 | `auth.ts:178-195` | `run()` không giết tiến trình `claude auth …` khi hết 30 s, và bỏ qua mã thoát | Tiến trình treo bị bỏ lại. `setApiKey` vẫn ghi key dù `auth logout` thất bại, phá luật "mỗi lúc chỉ một cách đăng nhập" | Chạy qua `launch`/`stop` của `checks.ts`, trả mã thoát, và cho `setApiKey` ném lỗi khi logout thất bại | có (đã biết, chép nguyên từ Python) |
| 7 | `roster.ts:76` | `JSON.parse` của `agent.json` không được bọc, trong khi `load()` chạy ở mỗi lượt agent và mỗi lần lobby định tuyến | Một dấu phẩy sai trong một `agent.json` làm mọi feature dừng ở lượt agent kế tiếp (lỗi bị xếp loại "không thử lại được") và làm hỏng việc định tuyến | Bắt lỗi theo từng thư mục: bỏ qua thư mục đó và hiện lý do trong `describe()` | có (`roster.py:54`) |
| 8 | `web/src/App.tsx:183-192` | `load` đánh dấu kênh là đã tải trước khi fetch thành công, và không kiểm `r.ok` | Nếu server khởi động lại đúng lúc đổi chat, lịch sử của chat đó trống cho tới khi tải lại trang | Kiểm `r.ok`, bắt lỗi, và gỡ dấu "đã tải" khi thất bại | có (web chép từ hrstcrew) |

Lỗi nhỏ (L):
- **`ui/server.ts:744-748`:** `Req.json()` không kiểm. JSON hỏng nhận 500 thay vì 400, và `say` biến `{}` thành chữ "undefined" gửi vào lobby. **Sửa:** `Req.json()` trả 400 khi JSON hỏng.
- **`users.ts:37`:** file người dùng bị ghi đè không nguyên tử, trong khi server đọc lại file ở mỗi request và `luxebots user add` chạy ở một tiến trình khác. **Hậu quả:** request rơi đúng lúc đang ghi sẽ lỗi cho mọi người dùng. **Sửa:** ghi ra `.tmp` rồi `renameSync`.
- **`memory.ts:528-548`:** `dropFeature` chép 3 trong 4 bước của `erase`; thiếu bước dọn các yêu cầu retire có `replaced_by` trỏ vào fact vừa xoá. **Hậu quả:** có thể còn tham chiếu treo [suy luận]. **Sửa:** gọi `this.erase(fact)`.
- **`browser.ts:102-127`:** lỗi xảy ra sau `chromium.launch` để lại tiến trình trình duyệt, và lỗi đó không phải `BrowserError`. **Hậu quả:** việc của QA hỏng thay vì lùi về chế độ chỉ đọc.
- **`ui/server.ts:1111`:** vòng chạy bot dùng `t.catch(() => {})`. **Hậu quả:** bot Telegram/Discord chết vì một lỗi lạ mà không để lại dòng log nào. **Sửa:** `.catch(console.error)`.
- **`telegram_chat.ts:136-148`:** lỗi khi xử lý tin không được ghi vào `this.error` (Discord thì có ghi). **Hậu quả:** thẻ Connections không hiện lỗi của Telegram.
- **`routines.ts:110-122`:** loại routine là 4 biến boolean, và thứ tự kiểm ở `status()` khác ở `run()`. **Hậu quả:** một `routines.json` sửa tay thành news+memory sẽ chạy lẫn cả hai loại.

## 5. Phát hiện thiết kế (theo chủ đề, xếp theo lợi ích)

### 5.1 [H] `ui/server.ts`: một closure 1029 dòng (SRP, nơi dựng đối tượng)

- **Hiện trạng:** `createApp` (`server.ts:848-1874`) chứa khoảng 50 hàm lồng nhau, dùng chung 12 biến bắt từ ngoài (`projects`, `active`, `editors`, `waiting`, `inbox`, `tg`, `dc`…). File làm 9 việc:
  - helper fs;
  - hub SSE (`WebHumanChannel`);
  - `Lines`;
  - `Project` và `buildProject`;
  - workspace của editor;
  - endpoint VS Code, khoảng 490 dòng; riêng `chatCompletions` 275 dòng, lồng tới 5 mức;
  - phần ống nước HTTP;
  - auth;
  - bảng route.
- **Cái giá:**
  - Ba feature sau bản port đã thêm vào đây lần lượt 28, 37 và 133 dòng.
  - `chat_bridge.ts:22` phải import kiểu từ file này; đây là vòng import duy nhất của repo.
  - Muốn hiểu một handler phải nhớ cả 12 biến dùng chung.
- **Việc dựng đối tượng bị chia ra 3 nơi:**
  - `cli.ts:102-120` dựng auth, brain, users.
  - `buildProject` dựng khoảng 14 đối tượng cho mỗi workspace.
  - `createApp` tự dựng `Inbox`, `TelegramChat`, `DiscordChat`. Vì thế test phải thay `globalThis.fetch` để bot không gọi ra mạng (commit `78e0c38`).
- **Sửa** (chỉ di chuyển mã, không thêm abstraction):

  | File mới | Lấy từ `server.ts` |
  |---|---|
  | `ui/project.ts` | 110-168, 369-480 |
  | `ui/lines.ts` | 278-367 |
  | `ui/http.ts` | 650-818 |
  | `ui/editor_chat.ts` | 170-275, 482-648, 1479-1805; nhận vào một record phụ thuộc nhỏ |

  - Tách `chatCompletions` thành `resumeTurn`, `settleStalled` và `newTurn`.
  - `cli.ts` dựng `inbox` và các bot rồi truyền vào `createApp`.
  - Sau đó `createApp` còn khoảng 550 dòng: registry và route. Công sức M.

### 5.2 [H] Dữ liệu lõi không có kiểu

- **Hiện trạng:** agent trả về `Spec`, `Report`, `Changeset` có kiểu (`agents.ts:412, 525, 571`), nhưng `service.ts:814` trải chúng vào `Json`.
  - Các trường `spec`, `changes`, `shipped`, `reports`, `findings`, `decisions`, `runs` của `Feature` đều là `Json`; riêng `state.ts` có 41 chỗ dùng `Json`.
  - `record.ts`, `stats.ts` và `steer.ts` đọc `x.priority`, `d.by`, `r.usage.cache_write`, `change.files` mà không có gì kiểm.
- **Cùng một vấn đề còn ở:**
  - `type Json` định nghĩa 5 lần: `brain.ts` dùng `unknown`, 4 nơi còn lại dùng `any`.
  - `memory.ts` có `Row = any[]` và đọc theo vị trí cột qua 108 câu SQL; riêng `line()` gỡ 12 cột theo vị trí.
  - `inbox.ts` có 26 cast `as string`.
  - `BrainResult.usage` là `Record<string, number>` dù chỉ có 6 khoá cố định.
  - Bản ghi chi phí của một lượt chạy được dựng ở 2 nơi (`brain.ts:748-764`, `codex.ts:267-281`) và đọc theo khoá ở 3 nơi.
- **Cái giá:** đổi tên một trường trong `domain.Finding` vẫn biên dịch được, nhưng âm thầm làm hỏng phiếu cổng, bản ghi feature và scorecard. Đã từng xảy ra:
  - commit `e6a078c` phải sửa một phút bị lệch trong `/stats`;
  - `web/src/types.ts:120` vẫn khai `median_hours: number | null` sau khi phía server đã đổi kiểu.
- **Sửa:**
  - Thêm interface `Decision`, `Run`, `Usage`, `RunCost` (trong `domain.ts` hoặc `state.ts`).
  - Cho các trường của `Feature` mang kiểu domain.
  - Chỉ để `Json` ở `Event.payload` và cast một lần trong mỗi handler; dùng chung một `Json = Record<string, unknown>`.
  - Sau đó thêm một file chỉ chứa kiểu, không import gì (ví dụ `src/wire.ts`), mô tả các dạng dữ liệu của API. `web/src/types.ts` `import type` từ file này thay vì chép tay. Vite bỏ import kiểu khi build, nên server vẫn không cần bước build.
  - Công sức M.

### 5.3 [M] Thêm chat app hay lệnh phải sửa nhiều nơi (OCP)

- **Tên app viết cứng ngoài hai lớp con:**
  - `server.ts`: 5 chỗ.
  - `commands.ts`: `TelegramCommand` và `DiscordCommand` giống hệt nhau, đi kèm 2 trường, 2 option và 2 `case` có cùng thân.
  - `orchestrator/store.ts:19` (`chatSource`) và `chat_bridge.ts:28`.
  - `web/src/types.ts`, `Composer.tsx`, `Connections.tsx`, `Sidebar.tsx`.
  - `Bell.tsx:114` viết `s.app === "telegram" ? "Telegram" : "Discord"`: app thứ ba sẽ bị gọi là "Discord".
- **Cái giá với app:** Discord sửa 19 file (kể cả docs và test); một app thứ ba sẽ cần khoảng 12 chỗ.
- **Danh sách lệnh `/` có ở 7 nơi:** `HELP` (`commands.ts:15-48`), `area.commands` (`server.ts:1286-1316`), `COMMANDS` (`Composer.tsx`, đã thiếu `/code`), `OPENS`, `BOXES`, `MENU` và test.
- **Quyền admin cũng được khai báo hai lần:** `ADMIN` và `area({ admin: true })`.
- **Sửa:** Telegram và Discord là hai adapter, nên đây là seam thật và đáng có một danh sách.
  - Server giữ `chats: Map<string, ChatBridge>`.
  - `/<app>`, `/api/connections/:app`, lời từ chối của editor và `connections()` đều đi theo map đó.
  - `Status` có thêm `label`; web lặp qua `Object.values(conns)`.
  - `HELP` thành một bảng `[tên, đối số, mô tả]`: dựng ra chuỗi trợ giúp và cũng gửi cho palette.
  - `OPENS` và `BOXES` ở lại web vì chỉ phục vụ UI.
  - Công sức S–M.

### 5.4 [M] Mã chép tay và chính sách chép tay (CC-DUP)

- **Hai chỗ đã lệch nhau:** lỗi 2 và lỗi 3 ở mục 4.
- **Các bản chép khác:**
  - `isFile` ×6; `pyRepr` ×6, kèm hai hàm `pyStr` trùng tên mà làm khác nhau.
  - `resolveReal` ×4; `splitlines` ×3.
  - `errorText` ×2, cộng 12 chỗ viết thẳng biểu thức đó.
  - Định dạng ngày (`p2`, `local`, `dayTime`) ×3.
  - Danh sách tin không ghi log `["state","decision","reset","connections"]` ×2 ngay trong `server.ts`; commit `3339e9e` đã phải sửa cả hai.
  - Câu `UPDATE … 'retired'` ×4 trong `memory.ts`.
  - Quy tắc "subagent đã xong" ×3 ở web.
- **`fnmatch` là hai hàm khác nhau nhưng cùng tên:** bản ở `checks.ts:85` không phân biệt hoa thường trên Windows, bản ở `undo.ts:202` thì có.
- **Sửa:**
  - Mỗi hàm chỉ giữ một bản, export từ `compat.ts` (tầng trong cùng, vốn là nơi để các hàm thay Python); xoá các bản chép.
  - Đổi tên `fnmatch` của `undo.ts` thành `globName`.
  - Công sức S.

### 5.5 [M] Hợp đồng của `Brain` không được giữ đều (LSP)

- **Lỗi crash:** xem lỗi 1 ở mục 4.
- **`FakeBrain.run` (`brain.ts:852`) bỏ qua `signal`.**
  - Hợp đồng `Brain.run` nói lượt chạy bị huỷ thì phải reject.
  - Vì vậy test phải tự viết lại cảnh "treo tới khi bị huỷ" (`lobby.test.ts:28-45`, `orchestrator.t14.test.ts:253`); test định nghĩa tới 11 lớp con của `FakeBrain`.
  - **Sửa:** `signal?.throwIfAborted()`.
- **`CodexBrain.run` (`codex.ts:59-71`) lặng lẽ bỏ qua 10 trên 20 trường của `BrainRequest`** (`subagents`, `max_turns`, `max_budget_usd`, `before_stop`…); nó chỉ báo việc thiếu `functions`.
  - Hệ quả: tech lead chạy trên Codex lập plan mà không có đội tư vấn và không có giới hạn chi tiêu, và không ai được báo.
  - **Sửa:** báo ra hoặc từ chối các trường không hỗ trợ.
- **`brain.ts` (873 dòng) gộp quá nhiều thứ:** hợp đồng `Brain`, `FakeBrain`, adapter SDK, MCP server, các hook, và `traceMessage` (152 dòng, if/else 7 nhánh theo `message.type`).
  - 30 file test import `FakeBrain` nên đều phải nạp SDK, MCP SDK và ajv: import mất 651 ms, so với 214 ms của `domain.ts`.
  - **Sửa:** chuyển `ClaudeBrain` và phần dính tới SDK sang `src/claude.ts`; tách `traceMessage` thành mỗi loại tin một hàm.
- **Công sức:** S cho phần LSP, M cho việc tách file.

### 5.6 [M] Đóng gói và ghép theo thời gian (OOP, ISP)

- **`Orchestrator` (`service.ts:138-167`) phơi ra 7 cộng tác viên và 4 trường public ghi được.**
  - Có 35 chỗ từ ngoài với vào (`server.ts` 16, `lobby.ts` 9, `commands.ts` 6…).
  - `server.ts` gán `editorKit`, `pinned`, `onState` sau khi tạo; trong khoảng giữa, `editorKit` là null.
  - Muốn test `Lobby` phải dựng nguyên một `Orchestrator`.
- **`Agent` (`agents.ts:150-186`) có 17 trường cấu hình public ghi được, và 8 chỗ bên ngoài ghi vào.**
  - `lend()` ghi đè `tools`, `functions`, `subagents`, nên gán `subagents` sau `lend` sẽ làm mất bộ công cụ của editor.
- **Các trường public khác:**
  - `Lobby.inbox`, `Lobby.said`, `Inbox.config` là public và được gán sau khi tạo.
  - `Feature` có 27 trường public.
  - Client của bot (`bot`, `rest`, `clock`) để public chỉ vì test cần gán.
- **`Commands` nhận 14 cộng tác viên, 8 trong số đó có thể null.**
  - `null` mang nghĩa "company server" theo 5 cách, với 5 thông điệp khác nhau.
  - Nó được dựng lại ở mỗi lần gọi bằng một factory 37 dòng.
- **Sửa:**
  - Truyền qua tham số khởi tạo thay cho gán sau.
  - Cho `store` và `sessions` thành private, thêm `featureIds()`.
  - Cho client của bot thành private; factory trong constructor đã đủ cho test.
  - Map `chats` ở 5.3 bớt cho `Commands` 2 cộng tác viên; một hàm `unavailable(cmd)` thay cho 5 thông điệp.
  - Công sức S–M.

### 5.7 [M] Giao thức bằng chuỗi

- **`DiscordChat.command` (`discord_chat.ts:398-409`) đọc câu trả lời tiếng Anh của lớp cha** (`startsWith("connected as @")`).
  - Đổi câu chữ ở `chat_bridge.ts:483/497` là Discord mất link mời, mà trình biên dịch không báo: một lớp cha dễ vỡ.
  - **Sửa:** thêm hook `protected readonly reach = ""`.
- **`memory.ts:870, 890, 1484` parse lại chính chuỗi kết quả của mình** (`/^remembered #(\d+)/`, `startsWith("forgot")`) để quyết định tin gửi vào chat.
  - **Sửa:** trả về `{id, done, text}`.
- **Id việc sửa `fix<round>-<role>`** được dựng ở `state.ts:873` rồi parse ngược ở `stats.ts:44-49`. Trường `by` của một quyết định là chuỗi trần (`"human"`, `"checks"`, `"flow"`) rải ở 4 file.
  - **Sửa:** lưu `role` vào chính quyết định; khai `By` là một const union.
- **Id thực thể dạng `feature:`/`file:`/`task:`** được gỡ bằng 19 lần `slice(5|6|8)`. Trạng thái fact `kept`/`pending`/`retired` là 40 chuỗi rời.
  - **Sửa:** cặp hàm `eid(kind, rest)` / `parts(eid)` và `type FactState`.
- **`ValueError` dùng để điều khiển luồng:** `try { resolve } catch (e) { if (e instanceof ValueError) continue; throw e }` lặp 5 lần trong `memory.ts`.
  - **Sửa:** `lookup(name): Found | null`.
- **Action của orchestrator là lớp không có hành vi**, phân nhánh bằng chuỗi `instanceof` (3 chỗ), và `a.constructor.name` bị in ra cho người dùng (`service.ts:258`).
  - **Sửa:** đổi thành union có trường `kind`.
- **Công sức:** S cho từng mục.

### 5.8 [M] Rò rỉ tầng mà test tầng không thấy

- **`orchestrator/state.ts` (thuần) import `checks.ts` chỉ để lấy `STEPS`/`text`**, nên kéo theo cả `child_process`, `fs` và `fetch`. **`codex.ts` import `launch`/`stop` từ `checks.ts`**, vốn là module đọc cấu hình repo.
  - **Sửa:** tách `checks.ts` (5 việc trong 576 dòng) làm ba:
    - `flow.ts`, thuần, khoảng 110 dòng: `STEPS`, `GATES`, `Flow`, `ChangeGate`;
    - `proc.ts`, khoảng 70 dòng: `launch`, `stop`;
    - `checks.ts` giữ `load`, `run`, `serve`.
- **`orchestrator/store.ts` biết tên chat app (`chatSource`)** và chứa `UiLog` (chat, tìm kiếm), trong khi người dùng `UiLog` là `context`, `commands` và `server`.
  - Hậu quả: thêm Discord đã phải sửa gói gated flow.
  - **Sửa:** chuyển `UiLog` ra tầng lobby/context.
- **`inbox.ts:1363, 1373` nhắc tên chỗ trên web UI** ("Settings › Connections").
  - Hậu quả: commit `ba90559` sửa inbox chỉ vì web đổi.
  - **Sửa:** inbox chỉ nói sự việc; `ui/commands.ts` thêm chỉ dẫn UI.
- **`domain.ts` (vốn là "pure data") import `node:crypto`** và chứa chuỗi UI `ASK_ONLY`.
- **`chat_bridge.ts:22` import `Lines`, `Project` từ `server.ts`** (5.1 giải quyết). `Hub.lines` tồn tại chỉ để server dựng `Lines`.
- **Công sức:** S–M.

### 5.9 [M] Module lớn: tách khi chạm tới (SRP)

- **`memory.ts`:** `Graph` gánh khoảng 12 việc:
  - schema; ghi từ harness; recall; remember/forget; định nghĩa tool; brief;
  - xem và sửa cho người; cổng pending; dọn dẹp (lint/propose/apply); export Obsidian;
  - phân giải thực thể, FTS, băm để biết fact đã cũ, đồng bộ notes.
  
  File chỉ có 1 commit từ khi port và chưa feature nào chạm tới, nên tách lúc này lợi ít. Khi chạm tới:
  - chuyển `memoryTools(g, who, write)` sang `memory_tools.ts` (chỉ dùng API public);
  - đưa phần toán của lint thành hàm thuần;
  - chuyển `export` sang `memory_export.ts`.

  Không thêm interface cho `Graph`: chỉ có một cài đặt, và SQLite `:memory:` đã đóng vai fake.
- **`inbox.ts`:**
  - Phần đăng nhập Microsoft (DPAPI, PKCE, server loopback, cache token; khoảng 230 dòng ở 407-634) không dùng gì của `Inbox`. Chuyển dòng 291-634 sang `src/graph.ts`.
  - SQL lọt ra ngoài `Store` qua `rows(where: string)` ở 7 chỗ; thay bằng các truy vấn có tên.
- **`service.runAgent` (119 dòng)** gom đủ thứ: undo, bản đồ repo, brief từ memory, chờ rate limit, thử lại, lọc ảnh, checks. Tách ra `brief(task)` và `finished(out)`, để vòng lặp chỉ còn lo việc thử lại.
- **`state.ts`:** khoảng 300 trên 927 dòng là dựng chữ (phiếu cổng, prompt review). Chuyển sang `orchestrator/slips.ts`.
- **`Lobby.turn`** dài 65 dòng, nhận 8 tham số theo vị trí, và có chuỗi if 6 nhánh phụ thuộc thứ tự.
  - Tách thành hàm thuần `classify(...)`, test được mà không cần brain.
  - `department()` và `mail()` là 20 dòng giống nhau: gộp thành `answer(...)`.
- **`routines.ts`:** loại routine là 4 boolean, được kiểm ở 28 dòng trên 13 chỗ. Tính một `kind` lúc nạp và dùng một bảng 5 dòng `{persona, tools, schema, runsChecks, title}`; không cần mỗi loại một lớp.
- **`ChatBridge.receive`** dài 78 dòng: tách `admit(m)` và `slash(...)`.
- **`DiscordChat.interaction`** dài 74 dòng và chép 3 lần đoạn kiểm "phiếu đã mất": gom vào một helper `stale(...)`.

### 5.10 [L] Port đã xong: bỏ những gì chỉ để giống Python (YAGNI)

Xoá được:
- **`Infra`/`FakeInfra` (`ports.ts:22-28`):**
  - Port này chỉ có một adapter, lại là fake, mà vẫn được nối vào production (`server.ts:424`).
  - "Deploy" chỉ thêm một phần tử vào mảng `calls[]`, mảng này lớn mãi.
  - Staging thật (`checks.serve`, `Browser`) đi vòng qua nó.
  - Chú thích "real adapters plug in here" là sai.
- **Đồ chỉ để giống Python:**
  - `pyRound`: 13 chỗ, đều để hiển thị; `toFixed` chỉ khác ở các số chia đôi đúng, như 0,125.
  - `toFloat`, và lỗi `'run'` kiểu `KeyError` trong `checks.ts`: người dùng thấy `.luxebots/checks.toml: 'run'`.
  - `roleList` đưa repr của enum Python vào prompt lập plan.
  - `truthy`/`pyFloat` và casefold `"ß"`.
  - `new Error("AssertionError")`/`("StopIteration")` ở 7 chỗ trong `state.ts`: thay bằng thông báo thật.
- **`getGroupedOpcodes`, `formatRange`, `unifiedDiff`** (`difflib.ts:107-168`, khoảng 60 dòng cộng test) chỉ phục vụ `browser.ts`, mà ở đó lại lọc bỏ header và phần ngữ cảnh. Dựng trực tiếp từ `getOpcodes()` như `undo.ts` đã làm.
- **Export và mã không ai dùng:**
  - 17 trên 21 hằng export của `memory.ts` không được dùng ở ngoài.
  - `HookData`, `HookOut`, `ClaudeBrainOptions` được export nhưng không ai import.
  - `Hub.lines`.
  - `openConns`/`onConns` ở web.
  - Chú thích `eslint-disable-line` trong `Bell.tsx`: web không có eslint.

Giữ lại (Node không có sẵn):
- `toml.ts` và `SequenceMatcher`.
- `aio.ts` (`Lock`, `Queue`, `Event`, `timeout`).
- `which` và `isoSeconds`.
- `pyDumps`: đây là định dạng log mà importer cần.

### 5.11 [M] Web

- **`App` (`App.tsx:61-343`)** dài 283 dòng, có 12 `useState` và 10 effect. Nó lo:
  - hub SSE và tải lịch sử;
  - chọn cổng, suy ra subagent, đặt feature run;
  - cuộn, nhảy tới kết quả tìm, gửi tin, điều hướng sang Settings.

  Connections và Settings mỗi feature đều phải sửa `App` hai lần. `merge` (24-59), đoạn logic khó nhất của web, chưa có test.
  - **Sửa:** chuyển `merge` và phần suy ra subagent sang `feed.ts` thuần (kiểm bằng node như `director.check.ts`); đưa SSE và lịch sử vào một hook `useFeed()`.
- **Các điểm nhỏ hơn:**
  - `Sidebar` nhận 14 prop, 11 cái chỉ để chuyền tiếp.
  - `Connections.tsx:36-46` viết lại `useRun` mà không khoá nút, và bỏ qua `body.error`.
  - Mỗi lần tải trang chạy `claude auth status` 3 lần (`main.tsx:14`, `App.tsx:97, 122`) [suy luận: mỗi lần một tiến trình].
  - Helper dùng chung lại nằm trong file tính năng: `useDismiss` trong `Bell.tsx`, `ago` trong `ChatList.tsx`.
  - `Settings.tsx:26` dựa vào tên class CSS `.composer, .bell-pop` để quyết định xử lý Escape.
- **Không có linter:** thêm `web/src/**/*.{ts,tsx}` vào `biome.json`. Biome lint được TSX nên không cần gói mới.
- **Truy cập bằng bàn phím:**
  - `FeatureRun.tsx:49`, `AgentCard.tsx:24`, `Transcript.tsx:34,42` là `<div>` bấm được nhưng không dùng được bằng bàn phím.
  - Hai ô chọn model và effort của composer không có nhãn.

### 5.12 [L] Hiệu năng ở rìa (ngoài phạm vi chính, ghi lại để biết)

- **`auth.loggedIn()` cho mỗi tin nhắn:** `chat_bridge.ts:278` và `server.ts:1655` gọi nó, mỗi lần sinh một tiến trình con; nếu treo thì chờ tới 30 s. **Sửa:** cache trong `ClaudeAuth`, xoá cache khi đăng nhập hoặc đăng xuất.
- **247 lời gọi fs đồng bộ** trong tiến trình server. Các file đều nhỏ nên hiện chấp nhận được.
- **Hai hàm `git()` ở `repo.ts` và `routines.ts`:** mỗi lần gọi đều chạy `which("git")`, và `fingerprint` chạy 4 lệnh git nối tiếp nhau.

## 6. Kế hoạch đề xuất

| Đợt | Việc | Công sức | Lợi ích |
|---|---|---|---|
| 1 | Sửa 8 lỗi ở mục 4, mỗi lỗi kèm một test | S × 8 | Hết các lỗi đã biết. Lỗi 1, 2, 6, 7 và 8 nên vá cả ở hrstcrew (vá lỗi vẫn được phép ở đó) |
| 2 | Gộp helper vào `compat.ts`, một `refusal()`, một `pieces`; bỏ phần chỉ để giống Python và `Infra` (5.4, 5.10); thêm Biome cho `web/src` | S | Hết các bản chép có thể lệch nhau |
| 3 | Map `chats` và bảng lệnh dùng chung (5.3); tách `server.ts` và dời việc dựng đối tượng về `cli.ts` (5.1) | M | File bị sửa nhiều nhất nhỏ lại; thêm app thứ ba chỉ còn khoảng 3 chỗ thay vì 12 |
| 4 | Gán kiểu cho dữ liệu lõi và `wire.ts` dùng chung với web (5.2); hợp đồng `Brain` (5.5); đóng gói (5.6); giao thức chuỗi (5.7) | M | Đổi tên một trường thì trình biên dịch bắt được |
| 5 | Khi chạm tới mới làm: tách `checks.ts`, `brain.ts`, `inbox.ts`, `memory.ts`, `runAgent`, `Lobby.turn`, `App.tsx` (5.8, 5.9, 5.11) | M | Tuỳ lúc |

## 7. Không nên làm (YAGNI)

- Không thêm interface cho `Graph`, `Inbox`, `Orchestrator`: mỗi cái chỉ có một cài đặt; SQLite `:memory:` và các fake hiện có đã đủ cho test.
- Không làm mỗi loại routine hay mỗi reviewer một lớp: một bảng dữ liệu là đủ. Bảng `REVIEWERS` chỉ làm khi thật sự có reviewer thứ ba.
- Không làm hệ plugin hay DI container cho chat app: một map hai phần tử là đủ.
- Không tách `memory.ts` chỉ để file nhỏ lại: nó ổn định (1 commit từ khi port).
- Không thay `toml.ts`, lõi `difflib`, `aio.ts`: Node 24 không có sẵn những thứ này, còn thêm gói ngoài thì phải xin duyệt và không đáng.
- Không đổi định dạng log (`pyDumps`) hay schema của `memory.db`: importer và hrstcrew vẫn đọc chúng.
