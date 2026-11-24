# Bố cục ô kéo thả và TUI: thiết kế và plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Ngày: 2026-11-24. Repo: luxebots (`D:/Side_Projects/luxebots`), gốc là commit của plan này.

**Goal:**
- Web: thay khung chat một cột bằng các ô (pane) kéo thả được như Claude Code desktop: Chats, Chat, Work, Changes, Office, Preview. Màn rộng không còn hai khoảng trống hai bên.
- Terminal: `luxebots chat`, một TUI như Claude Code hay Codex, nói chuyện với cùng developer agent, cùng phiếu duyệt, cùng lệnh `/`.

**Lựa chọn của chủ repo (form 2026-11-24):**
- phương án C (các ô kéo thả), tự viết, không thêm gói;
- "terminal" là TUI chạy trong terminal thật, không phải ô terminal trong web;
- các ô: Chats, Chat, Work, Changes, Office, Preview (không có ô Files, không có ô Terminal trong web);
- làm luôn, không qua vòng duyệt plan.

## Thiết kế

### Vì sao TUI không là lớp con của `HumanChannel`

- `WebHumanChannel` (`src/ui/project.ts`) là hub duy nhất của một project: ghi log và phát tin cho mọi nơi đang nghe. `Orchestrator`, `Lobby`, `Context` mỗi cái nhận đúng một `HumanChannel`.
- Web (SSE), VS Code và các app chat đều `subscribe()` vào hub; không cái nào kế thừa `HumanChannel`. Thêm lớp con thứ hai thì orchestrator phải nói với hai channel và log bị ghi hai lần.
- TUI là một **client của HTTP API** mà web đang dùng (`POST /api/lobby`, `GET /api/stream`, `POST /api/asks/answer`, `POST /api/lobby/stop`...). Nó ở cùng tầng với web UI về giao thức (`src/wire.ts`), và dùng chung `Lines` (`src/ui/lines.ts`) với VS Code và các app chat để biến tin của kênh thành chữ.
- Một process giữ dữ liệu: TUI không tự mở `events.db`. Không có server thì nó dựng app trong chính process của nó rồi vẫn nói qua HTTP.

### Bố cục ô (`web/src/panes.ts`, `web/src/Panes.tsx`, `web/src/panes.css`)

Tên file là `panes`, vì `dock.ts` đã là hàng chờ của ô soạn tin.

- **Cây bố cục** (thuần, có test): một nút là nhóm tab (`ids`, `active`) hoặc một vách chia (`dir` ngang/dọc, `kids`, `sizes` cộng lại bằng 1).
- **Bất biến:** mỗi ô có nhiều nhất một lần; ô `chat` luôn có và không đóng được; không có nhóm rỗng; không có vách chia một con; `sizes` luôn được chuẩn hoá.
- **Thao tác:** `move(ô, lên nhóm chứa ô kia, vùng)` với vùng là giữa (gộp tab), trái, phải, trên, dưới (chia đôi); `close`; `open` (về chỗ mặc định của ô); `resize`; `parse(đã lưu)`.
- **Lưu:** `localStorage["panes"]` giữ cây và danh sách ô đã đóng. Ô mà bản lưu chưa biết (thêm ở bản sau) và người dùng chưa đóng thì hiện ở chỗ mặc định. Bản lưu hỏng thì dùng mặc định.
- **Mặc định** (màn rộng): hàng ngang `Chats | Chat | cột phải`; cột phải là `Work` ở trên, nhóm tab các ô còn lại ở dưới. Chat chiếm phần lớn; cột đọc của transcript rộng tối đa khoảng 760 px, ô soạn tin thẳng hàng với nó.
- **Kéo thả:** kéo tab (HTML5 drag and drop) lên một nhóm; vùng thả sáng lên theo vị trí con trỏ (mép 25% thì chia, giữa thì gộp tab).
- **Bàn phím:** mỗi tab có menu với "Move left / right / up / down" (ghim vào mép đó của cả cửa sổ) và "Close"; vách chia là `role="separator"`, mũi tên đổi cỡ, nhấp đúp chia đều. Dải tab dùng `useTablist` sẵn có.
- **Màn hẹp** (dưới khoảng 900 px): không chia; một nhóm tab chứa mọi ô đang mở, `chat` đang chọn. Cây đã lưu giữ nguyên để dùng lại khi rộng.
- Tab không được chọn thì không mount (Office tự giải phóng cảnh 3D khi unmount, như bây giờ).

### Thanh trên và các ô (Task 1)

- **Thanh trên** (cả chiều ngang, thay `Sidebar`): wordmark, ô chọn workspace, tìm kiếm, bộ nhớ, Connections, Settings, chuông, đổi theme, menu **Panes** (bật tắt từng ô, "Reset layout"). Nút `Chat | Office` bỏ.
- **Sheet** (Settings) phủ lên vùng các ô, canh giữa, rộng tối đa khoảng 720 px.
- **Chats:** nút New chat; các nhóm "Needs you" (chat có phiếu đang chờ), "Running", "Today", "Yesterday", "Earlier"; mỗi dòng có tiêu đề, nguồn khi không phải web (VS Code, Telegram, Discord, Slack, Terminal), chấm vàng khi chờ người, dấu đang chạy, thời gian. Inbox và Routines ghim ở cuối. Nhóm là hàm thuần có test.
- **Chat:** tiêu đề chat, New chat, menu lệnh, phiếu ghim, transcript, hàng chờ, ô soạn tin, dòng trạng thái. Ô `<select>` chọn chat chỉ hiện khi ô Chats không có trên màn hình.
- **Work:** "Needs you" (mọi phiếu đang chờ của project, bấm thì mở chat và phiếu đó), tiến độ (`TodoPanel`), job đang chạy (`Jobs`), bảng agent (bảng của sheet Agents, nay nằm trong ô). Khi ô Work có trên màn hình, phần trên ô soạn tin không vẽ lại `Jobs` và `TodoPanel`. Nút `AG N` ở dòng trạng thái mở ô Work.
- **Office:** cảnh 3D và HUD như view Office cũ.
- **Phím:** `Ctrl+\` bật tắt ô Office (trước là đổi view); `Ctrl+B` bật tắt ô Chats. Bảng phím tắt ghi cả hai.
- Chat từ TUI có nguồn `tui`; web gọi nó là "Terminal".

### Ô Changes và ô Preview (Task 3)

- `GET /api/changes?chat=<chat>` trả thay đổi đang mở của chat, kể cả khi lượt còn chạy: `{change: null}` hoặc `{change: {id, waiting, files: [{file, added, removed}], checks, held, hints}}`. `waiting`: phiếu của nó đang chờ người.
- `GET /api/changes/diff?chat=<chat>&file=<đường dẫn tương đối>` trả `{file, diff, binary, truncated}`. `diff` là chữ unified diff cùng dạng với kết quả `diff` của khối Edit, để web đọc bằng `diffLines` sẵn có. File không thuộc thay đổi thì 404. Diff dài bị cắt và `truncated` nói vậy.
- **Ô Changes:** danh sách file với `+A -R`, kết quả check, lý do giữ lại cho người; bấm file thì diff hiện bên dưới. Phiếu đang chờ thì có dòng dẫn tới phiếu; ô này không có nút Approve hay Reject (phiếu vẫn là nơi duy nhất trả lời). Tự nạp lại khi lượt của chat đổi trạng thái, khi có phiếu hay quyết định loại `change`, và sau mỗi kết quả tool ghi file (gom 500 ms).
- **Ô Preview:** ô nhập địa chỉ, `iframe`, nút Reload, liên kết mở tab mới. Chỉ nhận địa chỉ loopback (`localhost`, `127.0.0.1`, `[::1]`); địa chỉ khác bị từ chối kèm lý do. Mặc định lấy `[staging].url` của `checks.toml` qua `StatusBody.preview`; nhớ địa chỉ theo repo trong `localStorage`.

### TUI (Task 2, `src/ui/tui/`)

- **Lệnh:** `luxebots chat [--port N] [--continue] [--model M] [--effort E] [-p "câu"]`, script `npm run chat`.
- **Server:** nối tới `http://127.0.0.1:<port>` (mặc định 8765). Không có gì trả lời thì dựng app cá nhân trong process trên cổng đó và dừng nó khi thoát. Server công ty (trả 401) thì báo chưa hỗ trợ và thoát mã 1.
- **Project:** mọi request mang header `x-luxebots-repo: <thư mục hiện tại>`. `Projects.of(req)` trả project của thư mục đó trên bản cá nhân (không đổi project mà web đang xem); không có header thì như `current(user)`. Năm chỗ `cur(req)` trong `src/ui/routes/` dùng nó. Thư mục không tồn tại thì 400. Server công ty bỏ qua header.
- **Chat:** id `tui:<8 hex>`, `chatSource` nhận `tui`. `--continue` mở chat `tui:` mới nhất của repo và in lại vài dòng cuối.
- **Màn hình:** chữ đã xong đi vào scrollback của terminal; phía dưới là vùng sống gồm một dòng trạng thái (agent đang làm gì, thời gian, cách dừng) và ô nhập. Chữ của model in theo từng dòng trọn. Ô nhập dùng `node:readline` (sửa dòng, lịch sử, chữ rộng); in lên trên ô nhập không được làm hỏng chữ đang gõ, kể cả khi dòng gõ dài hơn một hàng.
- **Vẽ:** `Lines` biến tin thành chữ; `style.ts` (thuần) đổi markdown nhẹ sang ANSI. Vàng chỉ cho phía người (dấu nhắc, khung phiếu); `[+]` xanh, `[-]` đỏ. Tôn trọng `NO_COLOR`; không phải TTY thì chữ trơn.
- **Phím:**

| Phím | Việc |
|---|---|
| Enter | rảnh: lượt mới; đang chạy: lái vào lượt đang chạy |
| Alt+Enter | xếp follow-up cho sau lượt này |
| `\` cuối dòng rồi Enter | xuống dòng trong cùng một tin |
| Esc | có phiếu tool: từ chối; không thì dừng lượt, tin chưa đọc quay lại ô nhập |
| Ctrl+C | xoá dòng đang gõ; dòng trống thì bấm lần hai trong 2 giây để thoát |
| Ctrl+D | thoát khi dòng trống |
| Tab | hoàn thành lệnh `/` và đường dẫn sau `@` (`GET /api/files`) |
| Lên, Xuống | lịch sử các tin đã gửi của chat |

- **Dán nhiều dòng** (bracketed paste) là một tin, không phải mỗi dòng một tin.
- **Phiếu:** in thành khung với các lựa chọn đánh số lấy từ `verbs`/`labelOf` của `lines.ts`; khi ô nhập trống thì phím số (và `y`/`n`) trả lời; Reject hỏi lý do ở dấu nhắc riêng; gõ chữ rồi Enter khi phiếu tool đang chờ là "từ chối và gửi tin", như web. Trả lời qua `POST /api/asks/answer`.
- **Lệnh riêng của TUI:** `/quit`, `/chats` (liệt kê, `/chats <n>` mở), `/model <tên> [effort]`, `/keys`. Mọi lệnh `/` khác gửi lên server như web.
- **In một lần** (`-p`, hoặc stdin không phải TTY): gửi một tin, in các dòng tới khi lượt xong, thoát mã 0 (xong) hay 1 (lỗi, bị dừng, có phiếu chờ mà không ai trả lời được).
- **Lớp:** `Client` (HTTP và SSE, có nối lại), `Screen` (terminal: scrollback, vùng sống, phím; nhận stream vào ra để test), `TuiChat` (một phiên chat: trạng thái, phím thành việc, tin thành chữ), `style.ts`.
- Không gửi ảnh từ TUI ở bản này.

### Ngoài phạm vi

- Ô terminal và ô xem file trong web; trình soạn file.
- TUI tới server công ty; ảnh trong TUI.
- Kéo một ô ra cửa sổ riêng.

## Hợp đồng giữa các task

- **C1 (Task 2):** header `x-luxebots-repo` và `Projects.of(req)`; nguồn chat `tui`.
- **C2 (Task 1, Task 3 dùng):** `PaneId` và bảng ô của `App.tsx`. Task 3 thêm hai id `changes` và `preview`, tiêu đề, chỗ mặc định của chúng (nhóm tab dưới ô Work), và nội dung trong bảng ô. Task 1 không để ô giả.
- **C3 (Task 3, cả server và web):** `StatusBody.preview: string | null`, `ChangeBody`, `ChangeDiffBody` trong `src/wire.ts`.

## Thứ tự

- Đợt 1 song song: Task 1 (chỉ `web/src/**` và `tests/web_*`), Task 2 (`src/**`, `package.json`, `tests/tui*`, test của `cli` và `projects`).
- Đợt 2: Task 3.
- Đợt 3: Task 4.

### Task 1: bố cục ô, thanh trên, các ô Chats, Chat, Work, Office

**Files:** `web/src/panes.ts`, `web/src/Panes.tsx`, `web/src/panes.css`, `web/src/TopBar.tsx` (thay `Sidebar.tsx`), `web/src/Chats.tsx`, `web/src/chats.ts`, `web/src/Work.tsx`, `web/src/App.tsx`, CSS liên quan, `web/src/compose.ts` (bảng phím), `tests/web_panes.test.ts`, `tests/web_chats.test.ts`.

- [ ] `panes.ts`: cây, bất biến, `move`/`close`/`open`/`resize`/`parse`, ô đang trên màn hình; test từng thao tác và từng bất biến, kể cả bản lưu hỏng và ô mới chưa có trong bản lưu.
- [ ] `Panes.tsx`: vẽ cây, dải tab, kéo thả với vùng thả, vách chia kéo và bàn phím, menu của tab, chế độ màn hẹp, lưu vào `localStorage`.
- [ ] Thanh trên với menu Panes; sheet phủ lên vùng các ô.
- [ ] Ô Chats (`chats.ts` thuần có test), ô Chat, ô Work, ô Office; các luật "chỉ hiện khi ô kia không có trên màn hình".
- [ ] `Ctrl+\` và `Ctrl+B`; bảng phím tắt.
- [ ] Nguồn `tui` hiện là "Terminal".
- [ ] Xoá code chết: nút view, `Sidebar.tsx`, sheet Agents nếu không còn ai dùng, CSS của chúng.
- [ ] Xem trên trình duyệt (server tạm): hai theme, màn 1920, 1365, 900 và 390 px; kéo một tab sang từng vùng; kéo vách; đóng rồi mở lại ô; reload giữ bố cục. Ảnh chụp để ở `refs/task-1-*.png` của thư mục SDD.

**Acceptance:** màn 1920 px không còn khoảng trống hai bên ở bố cục mặc định; mọi việc làm được bằng chuột cũng làm được bằng bàn phím; không có ô giả; `tests/web_*.test.ts`, `npm run check`, Biome, `npm run build` sạch.

### Task 2: TUI `luxebots chat`

**Files:** `src/ui/tui/client.ts`, `src/ui/tui/screen.ts`, `src/ui/tui/chat.ts`, `src/ui/tui/style.ts`, `src/cli.ts`, `src/ui/projects.ts`, năm file `src/ui/routes/*.ts` (chỉ dòng `cur`), `src/uilog.ts`, `package.json` (script `chat`), `tests/tui.test.ts`, `tests/tui_style.test.ts`, test của `cli` và của routes cho header.

- [ ] C1: `Projects.of(req)`, header, `tui` trong `chatSource`; test: hai request với hai thư mục dùng hai project, project web đang xem không đổi, thư mục không có thì 400, server công ty bỏ qua header.
- [ ] `Client`, `Screen`, `TuiChat`, `style.ts` như thiết kế.
- [ ] Lệnh `chat` trong `cli.ts` với các cờ; tự dựng app khi cổng trống; `USAGE` và test usage.
- [ ] Test chạy TUI với stream giả (`PassThrough`) trên server test thật (`personalApp`, `startServer`, `FakeBrain`): lượt mới, lái khi đang chạy, follow-up, Esc dừng và tin quay lại, phiếu tool duyệt và từ chối bằng phím, Reject có lý do, dán nhiều dòng là một tin, `-p` với mã thoát, `--continue`, mất kết nối SSE rồi nối lại, `NO_COLOR`.
- [ ] Chạy thật một lần trong terminal trên server tạm; ghi vào báo cáo cái đã thấy.

**Acceptance:** mọi mục của phần "TUI" có test hoặc được giải thích trong báo cáo; không thêm gói; `tests/layers.test.ts` xanh; `npm run check` và Biome sạch.

### Task 3: ô Changes và ô Preview

**Files:** `src/changes.ts`, `src/undo.ts` (đọc nội dung trước), `src/ui/routes/changes.ts` (mới) và chỗ đăng ký route, `src/ui/routes/chat.ts` (`preview` của status), `src/wire.ts`, `web/src/Changes.tsx`, `web/src/Preview.tsx`, `web/src/preview.ts` (luật địa chỉ, thuần), `web/src/panes.ts` và `web/src/App.tsx` (hai ô mới), test server và test web.

- [ ] C3 trong `wire.ts`; hai route; test: thay đổi giữa lượt, sau lượt (`waiting`), không có thay đổi, file ngoài thay đổi 404, file nhị phân, diff bị cắt, file mới và file bị xoá.
- [ ] Ô Changes và ô Preview như thiết kế; `preview.ts` có test cho địa chỉ được nhận và bị từ chối.
- [ ] Hai id mới vào `PaneId`, mặc định, menu Panes; bản lưu cũ (chưa có hai ô này) vẫn hiện chúng.
- [ ] Xem trên trình duyệt với một thay đổi thật (server tạm, não giả lập ghi file): danh sách file, diff, dòng dẫn tới phiếu, Preview tới một trang localhost. Ảnh ở `refs/task-3-*.png`.

**Acceptance:** RED cho mỗi hành vi mới; các kiểm tra của Global constraints sạch.

### Task 4: docs, hướng dẫn, rà cuối

- [ ] `docs/architecture/web-ui.md` (bố cục, các ô, phím), `core.md` (module mới, quyết định thiết kế), `harness-loop.md` (hai API changes), `auth-and-settings.md` (header project), tài liệu mới `docs/architecture/tui.md` và dòng chỉ mục, `docs/guide.html` (mục Màn hình vẽ lại, mục Terminal mới, bảng phím), `CLAUDE.md` (map, Run).
- [ ] Rà: CSS và export chết sau khi bỏ view và `Sidebar`; comment còn nói "view Chat/Office".
- [ ] `npm run check`, Biome toàn repo, `npm run build`, `tests/layers.test.ts`, `tests/web_*.test.ts`.

## Global constraints

- **Hành vi** giữ nguyên, trừ những gì plan này nói là đổi. Mọi test hiện có phải xanh. Chỉ đổi assert khi task đổi hành vi hoặc đổi một API nội bộ mà test gọi; không bao giờ nới lỏng assert chỉ để test qua.
- **Tên test** viết `test_<câu>` bằng tiếng Anh, có dấu gạch dưới, như các test hiện có.
- **Không thêm gói** npm, không `npm install`, không `npx` gói lạ (`npx --no-install biome` thì được).
- **Sửa file** chỉ bằng tool edit/write. Không đổi trạng thái git (không add, commit, stash, reset, checkout, restore).
- **Server của chủ** (cổng 8765/8766) và `.luxebots/` của chủ: không đụng. Không restart server nào của chủ. Test không bao giờ chạy thiếu `--import ./tests/setup.ts` (thiếu nó là ghi vào `.luxebots/` thật).
- **Server tạm**: chỉ với `LUXEBOTS_HOME=D:/tmp/<tên>` trên cổng trống; dừng nó và xoá thư mục khi xong. Thư mục `workspaces/` rỗng mà server tạo trong repo thì `rmdir`.
- **File tạm** chỉ để dưới `D:/tmp/<tên>/`, và xoá trước khi báo cáo.
- **Không chạy** `pkill` hay `kill` theo mẫu: chúng giết test của các agent khác.
- **File của task khác**: chỉ sửa file mình sở hữu, cộng các chỗ gọi tới API mình đổi. Nếu test của task khác hỏng vì thay đổi của mình, chỉ sửa đúng các assert đó và ghi vào báo cáo.
- **Ngôn ngữ**: code, comment và chữ trong UI viết tiếng Anh; `docs/` viết tiếng Việt có dấu, trừ `CLAUDE.md` (tiếng Anh). Tên sản phẩm không bao giờ có chữ "Claude".
- **Web**: không màu tím; vàng chỉ cho phía người; phiếu cổng là thứ duy nhất in đậm; không nhãn viết hoa toàn bộ; dùng token của `app.css`.
- **Kiểm trước khi báo cáo**:
  - `npm run check`;
  - `npx --no-install biome check <các file đã sửa>`;
  - `node --test --import ./tests/setup.ts tests/<file>.test.ts` cho mỗi file test có import module mình đổi;
  - nếu sửa web: `npm run build` trong `web/`, và `tests/web_*.test.ts`;
  - `npm test` toàn bộ là việc của controller.
