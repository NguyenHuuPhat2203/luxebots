# Khung chat kiểu omp + Orca, văn phòng trên sân thượng: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Khung chat của web có tính năng như TUI của omp và đồ hoạ như chat của Orca Bot. Văn phòng 3D đứng trên sân thượng giữa thành phố.

**Architecture:**

- **Server** thêm bốn thứ:
  - sự kiện "lượt của chat" (`turn`) và lệnh Stop của web;
  - ảnh trong tin;
  - danh sách file cho @;
  - thời điểm `at` trên trace và cửa sổ context trên `result`.
- **Web** đổi bộ token, theme tối mặc định, chữ Inter, và tách CSS theo vùng:
  - `app.css`: nền, bố cục, đầu panel, popover, Settings, phiếu cổng;
  - `composer.css`, `dock.css`, `transcript.css`: mỗi vùng một file.
- **Phần tính thuần** nằm trong `.ts` có test node:
  - `markdown.ts`: đọc markdown;
  - `dock.ts`: hàng chờ, lịch sử, tiến độ, dải đang chạy, context;
  - `feed.ts`: các nhóm hoạt động.
- **Cảnh ngoài nhà** của văn phòng tách sang `office/city.ts`.

**Tech Stack:** TypeScript 7 trên Node 24, `node:test`, React + Vite, three.js. Không thêm gói nào.

**Spec:** `docs/plans/2026-11-23-luxebots-chat-ui-design.md` (đọc trước, các con số và token ở đó).

**Repo:** `D:/Side_Projects/luxebots` (nhánh `main`, chỉ commit local). hrstcrew không đổi.

## Thứ tự

| Đợt | Task |
|---|---|
| 1 | 1 server, 2 nền web (token, theme, CSS, icon, Avatar, Markdown), 3 văn phòng thành phố |
| 2 | 4 composer, 5 dock và nối App, 6 transcript |
| 3 | 7 docs và rà cuối |

## Quyết định đã chốt

- Cảnh `city`. Theme tối mặc định. Đủ 5 nhóm tính năng. Làm luôn, không chờ duyệt (chủ repo chọn qua form, 2026-11-23).
- **Enter khi agent đang làm:** xếp hàng (như Orca), không lái nữa. Ctrl/Cmd+Enter lái ngay. Lệnh `/` vẫn gửi ngay. Đây là hành vi đổi, ghi vào `core.md`.
- **Stop của web:** `POST /api/lobby/stop`, huỷ mọi lượt đang chạy và đang xếp của chat (`Lobby.stop`). Chat app và VS Code giữ cách Stop của chúng.
- **Ảnh:** tin có ảnh lúc agent đang làm thành lượt kế (`say`), không lái (`tell` chỉ nhận chữ).
- **Vàng:** chỉ cho phía người. "Đang chạy" (`.dot`, `.chip.running`, nút chạy của DAG) đổi sang màu trung tính.
- **Chữ:** Inter + JetBrains Mono. Không tô màu cú pháp (cần thêm gói).
- **Icon:** file SVG Lucide (ISC) tải bằng `curl` từ `https://unpkg.com/lucide-static/icons/<tên>.svg` vào `web/public/assets/icons/`, không cài gói.
- **CSS:** mỗi vùng một file, component chính của vùng import nó (`composer.css` ở `Composer.tsx`, `dock.css` ở `App.tsx`, `transcript.css` ở `Log.tsx`). `app.css` giữ phần chung.

## Global Constraints

- **Hành vi:**
  - mọi hành vi giữ nguyên, trừ những gì spec và mục "Quyết định đã chốt" nói đổi;
  - mọi test hiện có phải xanh;
  - chỉ đổi một assert khi task đổi đúng hành vi đó, và ghi vào báo cáo.
- **Sửa file:**
  - chỉ bằng edit tool (hoặc write cho file mới);
  - không `sed -i`, không script Python/Node sửa file, không heredoc ghi đè file có sẵn;
  - không đổi trạng thái git (không add, commit, stash, reset, checkout, restore).
- **File:** chỉ sửa các file task được giao ("Sở hữu"). Cần đổi file của task khác thì dừng và ghi vào báo cáo (`NEEDS_CONTEXT` nếu bị chặn). Mọi file LF.
- **Gói:** không thêm gói npm. Icon tải như mục "Quyết định đã chốt".
- **Chữ:** chữ trên giao diện bằng tiếng Anh. Comment và docstring bằng tiếng Anh. `docs/` bằng tiếng Việt có dấu, nhưng chỉ Task 7 sửa `docs/architecture/` và `CLAUDE.md`. Task khác ghi "Docs notes" trong báo cáo: dòng nào của doc nào phải đổi, và vì sao.
- **Luật web** (`CLAUDE.md`):
  - không tím;
  - vàng chỉ cho phía người;
  - phiếu cổng là thứ duy nhất nổi bật;
  - không ký tự làm icon (dùng `Icon`);
  - không `·` nối meta trong chữ giao diện, trừ dòng trạng thái và dải đang chạy mà spec ghi rõ;
  - không uppercase, không emoji.
- **Trợ năng:**
  - nút bấm được bằng bàn phím, có `aria-label` khi chỉ có icon;
  - popover và danh sách theo mẫu sẵn có (`useDismiss`, `role=listbox`, `aria-activedescendant`);
  - tôn trọng `prefers-reduced-motion`.
- **Kiểm tra trước khi báo cáo:**
  - `npm run check`;
  - `npx --no-install biome check <các file đã sửa>`;
  - `node --test --import ./tests/setup.ts tests/<file>.test.ts` cho mọi file test liên quan;
  - task có sửa `web/`: `npm run build` trong `web/`.
  - `npm test` đầy đủ là việc của controller.
- **Server tạm** (nếu cần xem tận mắt):
  - chỉ với `LUXEBOTS_HOME=D:/tmp/<tên>` trên một cổng trống, không phải 8765, 8766 hay 8793;
  - dừng nó khi xong, xoá thư mục tạm, và `rmdir workspaces` nếu server tạo nó trong repo.
- **Không động tới:** server đang chạy của người dùng, `.luxebots/`, hrstcrew.
- **Báo cáo:** `W/task-<N>-report.md` (W là thư mục SDD của plan). Ghi:
  - file đã đổi;
  - lệnh kiểm tra và kết quả;
  - bằng chứng ĐỎ cho mỗi lỗi sửa;
  - Docs notes;
  - mối lo.

## Hợp đồng giữa các task

**C1, wire và API (Task 1 làm; Task 5 và 6 đọc).** Trong `src/wire.ts`:

```ts
// ChannelMsg: a new member, live (never logged, like `state`)
| { type: "turn"; feature_id: string; running: boolean; ended?: "done" | "stopped" | "failed"; id?: number }
// both `trace` members of ChannelMsg gain:
at?: number; // unix s when the channel pushed it
// Chat (a row of GET /api/chats) gains:
running: boolean; // a turn of this chat runs or waits in line
// TraceInput gains:
context_window?: number; // on a `result`: the context window of the model the run used (Claude only)
```

Route:

- `POST /api/lobby` `{text, chat, model, effort, images?}`. `images` là mảng `{media_type, data}`, `data` là base64 không có tiền tố `data:`:
  - nhiều hơn 4 ảnh, sai loại, hoặc `data` không phải chuỗi: 400;
  - một ảnh lớn hơn 5 MB sau giải mã: 413;
  - lệnh `/` kèm ảnh: 400;
  - tin có ảnh không bao giờ được `tell` (lái), mà thành lượt kế.
- `POST /api/lobby/stop` `{chat}` → `{stopped: boolean}`. Chat sai thì như `POST /api/lobby` xử lý chat sai (về chat mặc định).
- `GET /api/files?q=<chữ>` → `string[]`, tối đa 30 đường dẫn tương đối dùng `/`; repo không phải git thì `[]`.

**C2, nền web (Task 2 làm; Task 4, 5, 6 dùng, không sửa các file của Task 2 trừ chỗ ghi rõ).**

- **Token:** tên và giá trị như bảng trong spec, thêm `--prose`, `--raised`, `--chip-bg`, `--code-bg`, `--t-meta`, `--r-xs`. Tên cũ còn nguyên.
- **Theme:**
  - `:root` là theme tối, `[data-theme=light]` là theme sáng;
  - `initialTheme()` mặc định `"dark"`;
  - `<html data-theme>` luôn là `dark` hoặc `light`.
- **CSS:**
  - `web/src/app.css`: chung;
  - `web/src/composer.css`: quy tắc cũ của `.composer`, `.palette`, `.cmdbox`, `.picks`, `.role-pick`, `.req`, dời sang và đổi kiểu theo token mới; `Composer.tsx` import nó;
  - `web/src/transcript.css`: quy tắc cũ của `.log`, `.line`, `.prose`, `.human`, `.tool`, `.result`, `.diff`, `.agent*`, `.dot`, `.avatar`, `.cursor`, `.dim`, `.flash`, dời sang và đổi kiểu; `Log.tsx` import nó;
  - wave 2 không ai sửa `app.css`.
- **Icon:** `IconName` có thêm `arrow-up`, `square`, `plus`, `image`, `copy`, `chevron-down`, `list-checks`, `list-tree`, `at-sign`, `keyboard`, `pencil`, `trash-2`, `terminal`, `file-pen`, `file-search`, `globe`, `bot`, `circle`, `circle-check`, `circle-x`, `circle-dot`, `loader-circle`, `clock`, `triangle-alert`, `git-branch`, `eye`. Wave 2 không sửa `Icon.tsx`.
- **`web/src/Avatar.tsx`:** `export default function Avatar(p: { name: string; size?: number })`. `name` là role hoặc tên agent custom, `size` mặc định 20. Vẽ SVG, `aria-hidden`.
- **`web/src/markdown.ts`:** `export function parse(md: string): Block[]`, và export các kiểu `Block`, `Inline`. Thuần.
- **`web/src/Markdown.tsx`:** `export default function Markdown(p: { text: string })`. Khối code có nút `Copy`. Link `target="_blank" rel="noreferrer"`.
- **`web/src/office/colors.ts`:** export `type Look`, `LOOK`, `lookFor(name)`, dời từ `chibi.ts`.

**C3, Composer (Task 4 làm; Task 5 dùng đúng như vầy).** Trong `web/src/Composer.tsx`:

```ts
export type Shot = { media_type: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string; name: string }; // data: base64, no `data:` prefix
export type Draft = { text: string; images: Shot[] };
export default function Composer(p: {
  features: string[];
  waiting: Waiting[];
  pick: ModelPick;
  onPick: (pick: ModelPick) => void;
  busy: boolean; // the open chat's turn runs: Stop shows, Enter queues (App decides)
  history: readonly string[]; // this chat's sent lines, oldest first (Up/Down in an empty input)
  refill: { text: string; n: number } | null; // App puts a queued card's text back (Edit); a new `n` each time
  onSend: (d: Draft) => void; // Enter (Ctrl/Cmd+Enter when not busy); `/` lines too, always with images []
  onSteer: (d: Draft) => void; // Ctrl/Cmd+Enter while busy: into the running turn now
  onStop: () => void; // Esc (nothing open) or the Stop button, while busy
  onOpen: (ui: Opens, text: string) => void;
  onTyping: (typing: boolean) => void; // there is text in the input (was onBusy)
})
```

**C4, Log và card (Task 6 làm; Task 5 dùng).**

- Gốc của `AgentCard` mang `data-row` bằng `id` dòng `tool_use` của lời gọi Agent. Gốc của `FeatureRun` mang `data-row={run.at}`.
- Props của `Log` giữ như cũ: Task 6 không thêm prop bắt buộc.
- `jump` của `Log` cuộn tới mọi phần tử con trực tiếp có `data-row`.
- Các export đang có của `feed.ts` giữ chữ ký; Task 6 chỉ thêm export mới, và trường mới của `ChatView` thì là tuỳ chọn.

**Chủ sở hữu file trong đợt 2:**

- Task 4: `Composer.tsx`, `CommandBox.tsx`, `composer.css`, file mới của composer.
- Task 5: `App.tsx`, `useFeed.ts`, `types.ts`, `api.ts`, `shared.tsx`, `Sidebar.tsx`, `ChatList.tsx`, `dock.ts`, `dock.css`, component mới của dock.
- Task 6: `Transcript.tsx`, `Log.tsx`, `AgentCard.tsx`, `FeatureRun.tsx`, `GateRecord.tsx`, `feed.ts`, `transcript.css`, file mới của transcript.

## Review Focus

1. **Lượt của chat:**
   - `turn` chỉ phát khi đổi trạng thái, và `ended` đúng với cách lượt kết thúc;
   - Stop huỷ cả lượt đang xếp;
   - `running` của `GET /api/chats` khớp với sự kiện;
   - không tin `turn` nào vào log.
2. **Hàng chờ:**
   - Enter lúc đang làm xếp hàng, Ctrl+Enter lái, lệnh `/` gửi ngay;
   - lượt xong thì gửi đúng một thẻ;
   - `stopped` hoặc `failed` thì dừng hàng chờ;
   - không gửi đôi khi đổi chat hay khi SSE nối lại.
3. **Ảnh:** giới hạn được kiểm ở server (trust boundary), không chỉ ở trình duyệt. Tin có ảnh không bị lái.
4. **Markdown:** không `innerHTML`; link chỉ http, https, mailto; khối code giữ nguyên chữ.
5. **Màu:** vàng chỉ phía người; không tím; phiếu cổng là thứ nổi duy nhất; theme sáng vẫn đọc được.
6. **Office:**
   - API `World` không đổi;
   - không thêm ánh sáng đổ bóng;
   - khung hình vẫn mượt;
   - reduced motion vẫn đứng yên.

## Task 1: server: lượt của chat, Stop, ảnh, file, `at`, cửa sổ context

**Sở hữu:**

- `src/lobby.ts`, `src/wire.ts`, `src/ui/project.ts`, `src/ui/lines.ts`, `src/ui/routes/chat.ts`;
- `src/repo.ts`, `src/claude.ts`, `src/brain.ts`, `src/domain.ts` (chỉ `RunCost`);
- consumer của `ChannelMsg` mà kiểu mới làm vỡ;
- test của các file trên: thêm, hoặc test mới `tests/chat_ui.server.test.ts`.

- [ ] **Lobby:**
  - giữ handle của mọi lượt theo chat (`say`, `develop`);
  - thêm `stop(chat): boolean` (huỷ hết; false khi không có gì) và `running(chat): boolean`;
  - thêm option `onTurn?: (chat: string, running: boolean, ended?: "done" | "stopped" | "failed") => void`, chỉ gọi khi đổi trạng thái: handle đầu tiên bắt đầu thì `true`; handle cuối cùng xong thì `false` kèm cách nó xong;
  - lượt bị abort là `stopped`, ném lỗi khác là `failed`.
- [ ] **Kênh:**
  - `WebHumanChannel.turn(chat, running, ended?)` đẩy tin `turn` theo C1;
  - `"turn"` vào `LIVE` (`lines.ts`), nên không ghi log;
  - `buildProject` nối `onTurn` của lobby vào đó;
  - `Lines` và các consumer khác bỏ qua tin `turn`.
- [ ] **`at`:** `WebHumanChannel.trace` đặt `at: unixNow()` cho mọi trace. Kiểu theo C1.
- [ ] **Route:**
  - `POST /api/lobby/stop`;
  - `running` cho mỗi dòng của `GET /api/chats`;
  - `images` của `POST /api/lobby` theo C1: kiểm ở server, tin có ảnh không `tell`, gửi tới `lobby.say(..., {images})`;
  - `GET /api/files?q=` dựa trên hàm mới `files(repo)` của `repo.ts` (`git ls-files -co --exclude-standard`, lọc và xếp như spec, tối đa 30).
- [ ] **Cửa sổ context:**
  - `claude.ts` đọc `modelUsage[*].contextWindow` của result SDK (số lớn nhất) vào `RunCost.context_window` (tuỳ chọn), nên `result` mang nó trong `input`;
  - `TraceInput` có trường đó;
  - Codex và FakeBrain không đặt.
- [ ] **Test** (FakeBrain, không mạng):
  - `onTurn` bắt đầu và xong; hai lượt xếp nhau chỉ phát một cặp;
  - Stop lúc đang chạy và lúc đang xếp ra `stopped`; lỗi ra `failed`;
  - `turn` không vào log;
  - `running` ở `GET /api/chats`;
  - `POST /api/lobby/stop`;
  - ảnh: đúng; quá 4; sai loại; quá 5 MB là 413; lệnh kèm ảnh; đang làm mà có ảnh thì không `tell`;
  - `GET /api/files` lọc, xếp, giới hạn, ngoài git là `[]`;
  - `context_window` đọc từ một result SDK giả;
  - `at` có trên trace.
- [ ] **Docs notes** cho Task 7: `agents.md` ("Lái khi đang làm", Stop của web), `core.md` (hành vi đổi), `web-ui.md` (API).

**Acceptance:** mọi mục trên có test xanh; `npm run check` sạch; Biome sạch trên các file đã sửa; các test hiện có của lobby, ui, editor và chat app vẫn xanh.

## Task 2: nền web: token, theme tối, chữ, CSS, đầu panel, icon, Avatar, Markdown

**Sở hữu:**

- `web/index.html`, `web/src/app.css`, `web/src/main.tsx`, `web/src/shared.tsx` (chỉ `initialTheme`), `web/src/ThemeToggle.tsx`;
- `web/src/Sidebar.tsx`, `web/src/ChatList.tsx` (chỉ markup và kiểu);
- `web/src/Icon.tsx`, `web/public/assets/icons/*`;
- `web/src/office/colors.ts`, `web/src/office/chibi.ts` (chỉ dời `LOOK`, và đổi `FONT` sang Inter);
- file mới: `web/src/composer.css`, `web/src/transcript.css`, `web/src/Avatar.tsx`, `web/src/markdown.ts`, `web/src/Markdown.tsx`, `tests/web_markdown.test.ts`;
- import CSS trong `Composer.tsx` và `Log.tsx` (một dòng mỗi file).

- [ ] **Font:** Inter (400, 500, 600) và JetBrains Mono (400, 500) trong `index.html`, bỏ Instrument Sans và Azeret Mono.
- [ ] **Token** theo spec:
  - `:root` tối, `[data-theme=light]` sáng;
  - `initialTheme()` mặc định `"dark"`;
  - `main.tsx` và `ThemeToggle` luôn đặt `data-theme`;
  - nút, ô nhập, popover, Settings, HUD, phiếu cổng đổi theo token mới (phiếu cổng vẫn là giấy vàng);
  - panel `minmax(400px, 30vw)`, khoảng cách 10px.
- [ ] **Tách CSS** theo C2: dời và đổi kiểu, không xoá quy tắc nào component còn dùng.
- [ ] **Đầu panel và hàng chat** theo spec (nút icon ghost 28px; ô chọn chat trông như nút "tiêu đề ⌄"). Thanh quota tạm để nguyên: Task 5 dời nó.
- [ ] **"Đang chạy" trung tính:** `.dot`, `.chip.running`, `.dag .node.running` không dùng vàng.
- [ ] **Icon:** tải các icon của C2 vào `web/public/assets/icons/`, thêm vào `IconName`.
- [ ] **Avatar:** dời `LOOK`/`lookFor` sang `colors.ts` (`chibi.ts` import lại); `Avatar.tsx` vẽ mặt (da, tóc theo kiểu, kính, tai nghe, mũ bảo hộ, robot) và cổ áo màu `colorFor`.
- [ ] **Markdown:**
  - `markdown.ts` (`parse`) đọc: tiêu đề, đoạn, đậm, nghiêng, gạch, code inline (không đọc nhấn mạnh bên trong), link (http, https, mailto; còn lại là chữ), URL trơn, danh sách lồng (`-`, `*`, `1.`), ô `[ ]`/`[x]`, trích dẫn, code rào (nhãn ngôn ngữ; nội dung nguyên văn), bảng GFM có canh lề, đường kẻ, CRLF;
  - `Markdown.tsx` vẽ ra phần tử React (dùng `linkify` của `shared.tsx` cho URL trơn nếu hợp);
  - `tests/web_markdown.test.ts` phủ từng mục.
- [ ] **Docs notes** cho Task 7 (`web-ui.md`: Design, Bố cục, Icon; `office.md`: `LOOK` dời).

**Acceptance:** `npm run build` trong `web/` qua; test markdown xanh; `tests/web_*.test.ts` và `tests/layers.test.ts` xanh; Biome sạch; giao diện mở được ở cả hai theme với Settings, chuông và phiếu cổng còn dùng được.

## Task 3: văn phòng trên sân thượng thành phố

**Sở hữu:** `web/src/office/world.ts`, file mới `web/src/office/city.ts`, `web/src/office/stage.ts` (chỉ khi chỗ subagent hiện ra cần đổi). Không sửa `colors.ts` và `chibi.ts` (của Task 2).

- [ ] Dời trời, nền và vườn ra `city.ts`: `buildCity(scene, kit, owned)` trả `{ dusk(on), drift(t, still) }` hoặc tương đương; `world.ts` gọi nó. API `World` không đổi.
- [ ] Sân thượng, đồ trên mái, chòi thang máy ở cuối lối gỗ (subagent hiện ra đó), thành phố, cầu treo, mặt nước, trời ngày và đêm, sao, trăng, theo spec.
- [ ] Cửa sổ:
  - texture canvas dùng chung (một ảnh cho mỗi kiểu, `repeat` theo kích cỡ nhà);
  - `emissiveMap` chỉ sáng khi `dusk(true)`;
  - không tím.
- [ ] `drift`: mây, xe trên cầu, đèn ăng-ten nhấp nháy; `still` thì đứng yên.
- [ ] Ánh sáng: giữ một `DirectionalLight` đổ bóng; nhà xa không đổ bóng; geometry dùng chung.
- [ ] Xem tận mắt cả ngày lẫn đêm (server tạm theo Global Constraints, `data-theme` đổi bằng nút theme). Ghi số tam giác mỗi khung (`renderer.info`) trước và sau vào báo cáo.
- [ ] **Docs notes** cho Task 7 (`office.md`: phần "Ngoài nhà", lối của subagent).

**Acceptance:**

- `npm run build` qua; `tests/web_director.test.ts` xanh;
- cảnh không còn cỏ, cây, hoa của vườn;
- subagent đi ra từ chòi thang máy;
- theme tối có cửa sổ sáng, sao, đèn cầu;
- số tam giác mỗi khung không quá 1,5 lần trước.

## Task 4: composer

**Sở hữu:** `web/src/Composer.tsx`, `web/src/CommandBox.tsx`, `web/src/composer.css`, file mới của composer (ví dụ `ModelPill.tsx`, `FilePicker.tsx`, `composer.ts` thuần), `tests/web_composer.test.ts`.

- [ ] Composer theo C3 và spec:
  - `textarea` tự cao;
  - bảng phím;
  - ↑/↓ lịch sử;
  - Esc;
  - `refill`.
- [ ] Ảnh:
  - dán, kéo thả, nút `+`;
  - thumbnail có ×;
  - giới hạn 4 ảnh, 5 MB, loại png/jpeg/gif/webp, báo lỗi dưới composer;
  - đọc base64 bằng `FileReader`.
- [ ] @ file:
  - `GET /api/files?q=` qua `call` của `api.ts`, chờ khoảng 120 ms;
  - danh sách kiểu palette, phím như palette;
  - chèn `đường/dẫn `.
- [ ] Pill model và effort thay hai ô chọn: popover, phím, `aria`.
- [ ] Nút tròn gửi hoặc Stop như spec.
- [ ] Palette `/` và `CommandBox` giữ hành vi, đổi kiểu.
- [ ] Phần thuần là các hàm trong `composer.ts`, có test:
  - lịch sử lên xuống;
  - đọc `@chữ` quanh con trỏ và thay nó;
  - kiểm ảnh.
- [ ] **Docs notes** cho Task 7 (`web-ui.md`: Composer).

**Acceptance:**

- `npm run build` qua; `tests/web_composer.test.ts` và các `tests/web_*.test.ts` xanh; Biome sạch;
- Composer đúng C3 từng prop;
- Esc trong composer không bao giờ đóng Settings.

## Task 5: dock và nối App: hàng chờ, Stop, tiến độ, dải đang chạy, dòng trạng thái, phím tắt

**Sở hữu:**

- `web/src/App.tsx`, `web/src/useFeed.ts`, `web/src/types.ts`, `web/src/api.ts`, `web/src/shared.tsx`, `web/src/Sidebar.tsx`, `web/src/ChatList.tsx`;
- file mới: `web/src/dock.ts`, `web/src/dock.css`, `Queue.tsx`, `TodoPanel.tsx`, `RunningStrip.tsx`, `StatusLine.tsx`, `Shortcuts.tsx`, `tests/web_dock.test.ts`.

- [ ] **`useFeed`:**
  - giữ tập chat đang chạy: tin `turn` của SSE, và `running` của `GET /api/chats` khi tải;
  - trả kèm `ended` mới nhất của mỗi chat.
- [ ] **App nối Composer theo C3:**
  - `busy` = chat đang mở có trong tập đang chạy;
  - `history` lấy từ tin `human` của chat;
  - `onSend`: lệnh `/` hoặc lúc rảnh thì gửi ngay (`POST /api/lobby` kèm `images`); đang làm thì xếp hàng;
  - `onSteer` gửi ngay;
  - `onStop` gọi `POST /api/lobby/stop`;
  - `onTyping` thay `onBusy`.
- [ ] **Hàng chờ:**
  - thẻ: `Steer now` (khoá khi có ảnh), `Edit` (qua `refill`), `Delete`;
  - lượt xong thì gửi thẻ đầu;
  - `stopped` hoặc `failed` thì tạm dừng, có `Send next`;
  - lưu `localStorage["queue:<chat>"]` (lỗi quota thì chỉ giữ trong RAM);
  - đúng cho mọi chat có hàng chờ, không chỉ chat đang mở;
  - không gửi đôi.
- [ ] **Bảng tiến độ:** từ `TodoWrite` cấp trên mới nhất của chat, ẩn hiện như spec.
- [ ] **Dải đang chạy:**
  - subagent đang chạy (từ `chatView`), và feature của chat đang có agent chạy;
  - thời gian từ `at`;
  - bấm thì `jump` tới `data-row` (C4).
- [ ] **Dòng trạng thái:** repo, vòng context (từ `result` mới nhất của developer), chi phí chat, quota, nút `?`. Thanh quota rời đầu panel.
- [ ] **Bảng phím tắt:** phím `?` ngoài ô nhập, hoặc nút `?`; Esc đóng; focus quay lại nút.
- [ ] **Phần thuần** trong `dock.ts`, có test:
  - các phép trên hàng chờ (thêm, sửa, xoá, lấy thẻ đầu, tạm dừng theo `ended`);
  - lịch sử tin;
  - checklist mới nhất;
  - danh sách đang chạy;
  - số context và phần trăm.
- [ ] **Docs notes** cho Task 7 (`web-ui.md`: hàng chờ, Stop, dòng trạng thái, dải, tiến độ, phím tắt; `agents.md`: Enter xếp hàng).

**Acceptance:** `npm run build` qua; `tests/web_dock.test.ts` và các `tests/web_*.test.ts` xanh; Biome sạch. Trong trình duyệt (server tạm), những thứ sau dùng được:

- Stop;
- xếp hàng rồi tự gửi;
- lái ngay;
- dòng trạng thái;
- bảng phím tắt.

## Task 6: transcript: markdown, nhóm hoạt động, card, copy, rail

**Sở hữu:** `web/src/Transcript.tsx`, `web/src/Log.tsx`, `web/src/AgentCard.tsx`, `web/src/FeatureRun.tsx`, `web/src/GateRecord.tsx`, `web/src/feed.ts`, `web/src/transcript.css`, file mới của transcript (ví dụ `Activity.tsx`, `Rail.tsx`), test mới `tests/web_groups.test.ts`.

- [ ] Hàm thuần mới trong `feed.ts`:
  - chia các dòng cấp trên của chat thành nhóm hoạt động theo spec;
  - thời gian của nhóm từ `at`, không có thì số bước;
  - chip tóm tắt;
  - lượt còn chạy hay đã xong (không có `result` cấp trên sau tin `human` cuối).
  Có test.
- [ ] **Lời agent:**
  - `Markdown`, đầu khối có `Avatar` và tên role;
  - nút copy khi rê chuột;
  - con trỏ stream màu mờ, không vàng.
- [ ] **Tin của người:** bong bóng canh phải; nhãn `told` như spec.
- [ ] **Nhóm hoạt động:**
  - lượt đã xong thì gập (`Worked for 48s ›` và chip);
  - lượt đang chạy thì có spinner, bước hiện tại và thời gian chạy (đếm mỗi giây);
  - mở ra là các bước gọn: icon theo loại tool, `tool_result` dài và diff bấm để mở, diff ghi `file +N −M`.
- [ ] **AgentCard, FeatureRun, GateRecord** theo spec, và `data-row` theo C4.
- [ ] **Dòng kết lượt** `$0.042 · 31s`; ghi chú có icon; lỗi màu `--danger`.
- [ ] **Rail tin nhắn** trong `Log`, theo spec.
- [ ] `jump` của tìm kiếm và dải đang chạy vẫn tới đúng dòng (dòng nằm trong nhóm gập thì mở nhóm đó ra, hoặc nhảy tới đầu nhóm).
- [ ] **Docs notes** cho Task 7 (`web-ui.md`: Streaming & subagent UI, markdown, rail).

**Acceptance:**

- `npm run build` qua; `tests/web_groups.test.ts`, `tests/web_feed*.test.ts` và các `tests/web_*.test.ts` xanh; Biome sạch;
- vùng `role=status` của `Log` vẫn đọc đúng những tin như trước.

## Task 7: docs và rà cuối

**Sở hữu:** `docs/architecture/web-ui.md`, `office.md`, `agents.md`, `core.md`, `vscode.md` (nếu cần), `CLAUDE.md`, và các file mà các mục rà dưới đây chỉ ra.

- [ ] Cập nhật docs theo Docs notes của Task 1 đến 6 (gom trong `W/task-7-notes.md`).
- [ ] `core.md`, mục "Quyết định cố ý đổi hành vi so với hrstcrew":
  - Enter xếp hàng, Ctrl+Enter lái;
  - Stop của web;
  - ảnh trong web;
  - @ file;
  - sự kiện `turn`;
  - `at` trên trace;
  - `context_window`;
  - theme tối mặc định;
  - cảnh thành phố.
- [ ] `CLAUDE.md`: các dòng map đổi theo mã (`repo.ts`, `lobby.ts`, `wire.ts`, `web/`).
- [ ] Rà:
  - không còn quy tắc CSS chết;
  - không còn import thừa;
  - không còn chữ "garden" trong mã và docs của office (trừ lịch sử);
  - không còn `Instrument Sans` hay `Azeret Mono`.
- [ ] Docs tiếng Việt có dấu, trừ `CLAUDE.md` (tiếng Anh).

**Acceptance:** `npm run check` sạch; Biome sạch trên toàn repo; `npm test` xanh; `npm run build` qua; docs khớp với mã.
