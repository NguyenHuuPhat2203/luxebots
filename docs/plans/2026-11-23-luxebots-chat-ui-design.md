# Thiết kế: khung chat kiểu omp + Orca, văn phòng trên sân thượng thành phố

Ngày: 2026-11-23. Repo: luxebots (`D:/Side_Projects/luxebots`), commit gốc `7bbde74`.

## Ý định

Chủ repo muốn ba thứ:

1. **Tính năng** của khung chat lấy theo TUI của oh-my-pi (omp). Danh sách tính năng đã đọc từ docs `omp://`.
2. **Đồ hoạ** của khung chat lấy theo chat của Orca Bot (`orca.dev/bots`, docs "Chat UI (native chat)" của Orca):
   - nền xám đen trung tính, chữ Inter;
   - tin của agent không đóng khung;
   - mỗi chuỗi tool call gộp thành một dòng "Worked for 48s ›" có chip;
   - composer bo 14px có thanh dưới (nút +, pill model, nút gửi tròn);
   - dòng meta nhỏ dưới composer.
3. Cảnh **ngoài văn phòng 3D** không còn là khu vườn. Chủ repo đã chọn: **văn phòng trên sân thượng giữa thành phố**, theme tối thì cửa sổ các toà nhà sáng đèn.

Các lựa chọn đã chốt qua form (2026-11-23):

- cảnh `city`;
- theme mặc định tối như Orca, vẫn có nút đổi sang sáng;
- lấy đủ 5 nhóm tính năng:
  - composer;
  - hàng chờ và lái;
  - transcript;
  - dòng trạng thái kèm dải đang chạy và rail;
  - @ file, phím tắt, avatar chibi;
- viết xong thiết kế thì làm luôn, không chờ duyệt.

## Mục tiêu

- Chat đọc dễ khi agent làm dài. Lời của agent là markdown. Tool call gộp lại, thấy được lượt đang chạy làm gì và bao lâu. Lượt xong thì gập lại, chỉ còn câu trả lời.
- Điều khiển như omp:
  - gõ nhiều dòng;
  - gọi lại tin cũ;
  - dừng lượt đang chạy (Esc hoặc nút Stop);
  - xếp hàng tin gõ lúc agent đang làm, hoặc lái ngay vào lượt đó;
  - dán ảnh;
  - gõ @ để chèn đường dẫn file.
- Thấy được trạng thái mà không phải đọc transcript: model và effort, phần context đã dùng, chi phí của chat, quota, subagent nào đang chạy, checklist tiến độ của agent.
- Văn phòng 3D mới đẹp cả ngày lẫn đêm, không nặng hơn rõ rệt.

## Không làm (non-goals)

- Rewind, fork, cây phiên: phải đổi cách lưu phiên Claude.
- Chế độ vim, giọng nói, `/btw`, plan mode.
- Tô màu cú pháp trong khối code: cần thêm package. Khối code chỉ có font mono, nền riêng và nút Copy.
- Tìm trong chat (Ctrl+F): đã có Search của cả project.
- Đổi bố cục lớn: sân khấu 3D vẫn bên trái, chat vẫn là panel bên phải.

## Ràng buộc

- Luật của repo (`CLAUDE.md`):
  - không tím;
  - một màu nhấn: vàng, chỉ cho phía người (tin của người, nút gửi, viền focus, dấu "cần anh");
  - phiếu cổng (gate slip) vẫn là thứ duy nhất nổi bật;
  - không thêm package npm;
  - tên sản phẩm không chứa "Claude".
- Chữ trên giao diện bằng tiếng Anh (như hiện tại). Docs bằng tiếng Việt.
- Font tải từ Google Fonts như trước (Inter, JetBrains Mono). Icon là file SVG Lucide (ISC) trong `web/public/assets/icons/`, tải từng file từ `https://unpkg.com/lucide-static/icons/<tên>.svg`, không cài package.
- Trạng thái "đang chạy" dùng màu trung tính (spinner màu chữ). Vàng không còn chỉ "đang chạy": `.dot` và `.chip.running` hiện vàng, nay đổi.
- Hành vi đổi so với hrstcrew phải ghi vào `docs/architecture/core.md`.

## Đồ hoạ

### Token (theme tối là mặc định)

`:root` là theme tối, `[data-theme=light]` là theme sáng. `initialTheme()` mặc định `dark`. `main.tsx` luôn đặt `data-theme` là `dark` hoặc `light` trên `<html>` trước khi vẽ, vì `Office.tsx` đọc nó để bật cảnh đêm.

| Token | Tối (mặc định) | Sáng |
|---|---|---|
| `--bg` (nền sau hai khối) | `#0b0c0d` | `#ebebea` |
| `--surface` (panel) | `#151515` | `#ffffff` |
| `--surface-2` (card, ô nhập) | `#1c1c1c` | `#f6f6f5` |
| `--raised` (bong bóng, popover) | `#242424` | `#efefee` |
| `--border` / `--border2` | `rgba(240,240,240,.08)` / `.14` | `rgba(23,23,23,.08)` / `.15` |
| `--fg` | `#f0f0f0` | `#171717` |
| `--prose` (lời agent) | `#c9c9c9` | `#353535` |
| `--muted` / `--dim` | `#949494` / `#6e6e6e` | `#6b6b6b` / `#8c8c8c` |
| `--accent` / `--accent-fg` / `--accent-ink` | `#ffcb47` / `#241800` / `#ffcb47` | `#ffc531` / `#2b1d00` / `#8a5a00` |
| `--pill-bg`, `--chip-bg`, `--code-bg` | `rgba(240,240,240,.06)`, `rgba(192,192,192,.08)`, `rgba(240,240,240,.06)` | `rgba(23,23,23,.05)` cả ba |
| `--sky` (nền sân khấu khi three chưa tải) | `#0e1726` | `#9ad8ff` |

- Các token còn lại giữ tên và vai trò:
  - `--success`, `--warning`, `--danger`, `--danger-ink`;
  - màu role `--blue`, `--lime`, `--green`, `--pink`, `--cyan`, `--orange`;
  - diff `--add-*`, `--del-*`, `--hunk-*`;
  - giấy của phiếu cổng `--paper*`.
- Giá trị theme tối của màu role lấy từ bộ dusk hiện tại.
- Chữ:
  - `--sans`: `"Inter", system-ui, …`;
  - `--mono`: `"JetBrains Mono", ui-monospace, "Cascadia Code", Consolas, monospace`;
  - cỡ chữ: `--t-prose` 14px (dòng 1.65), `--t-ui` 13px, `--t-label` 12px, `--t-meta` 11px, `--t-mono` 12.5px.
- Bo góc theo cấp:
  - `--r-xs` 5px: code inline;
  - `--r-sm` 8px: chip, nút, ô nhập;
  - `--r-md` 12px: card, popover;
  - `--r-lg` 14px: composer, phiếu cổng, bong bóng;
  - `--r-xl` 18px: hai khối lớn.
- Nút cao 32px (`--btn-h`). Nút icon 28px, kiểu ghost (không viền, hover nền `--pill-bg`).
- Hai khối:
  - panel chat rộng `minmax(400px, 30vw)`;
  - khoảng cách và lề 10px;
  - panel chỉ có viền mảnh, gần như không bóng.

### Khung chat

- **Đầu panel**:
  - một hàng: wordmark `luxebots` (Inter 600 15px), rồi các nút icon ghost (tìm, bộ nhớ, kết nối, Settings, chuông, theme);
  - hàng dưới: chọn workspace;
  - hàng chat: chọn chat (một ô chọn trông như nút "tiêu đề ⌄"), New chat, ⋯;
  - thanh quota chuyển xuống dòng trạng thái.
- **Tin của người**:
  - bong bóng canh phải, rộng tối đa 85%;
  - nền vàng pha `--raised` khoảng 14%, viền vàng khoảng 24%;
  - góc `14px 14px 4px 14px`, chữ `--fg` 14px, giữ xuống dòng;
  - nhãn `while it works` thành chữ nhỏ mờ dưới bong bóng: "steered into the running turn".
- **Lời agent**:
  - không khung, markdown, màu `--prose`;
  - đầu mỗi khối liền nhau của cùng một role có avatar chibi 20px và tên role (màu role, 12px).
- **Hoạt động**: các bước tool liền nhau của một lượt là một **nhóm** (chi tiết ở phần Transcript).
- **Code inline**: mono 12.5px, nền `--code-bg`, viền `--border`, bo 5px, đệm `1px 4px`.
- **Chip**: nền `--chip-bg`, bo 8px, chữ 12px, có icon.
- **Phiếu cổng**: vẫn là tờ giấy vàng. Chỉ đổi font và kích cỡ theo token mới. Bản ghi cổng trong transcript là "biên lai" mờ, ghi lựa chọn đã quyết.

### Avatar chibi

`Avatar.tsx` vẽ đầu chibi của role bằng SVG nhỏ (20–24px):

- bộ mặt lấy từ bảng `LOOK` của `office/chibi.ts`: da, tóc, kiểu tóc, kính, tai nghe, mũ bảo hộ, robot;
- bảng này dời sang `office/colors.ts` (thuần, không three), để trang chính không kéo three vào bundle;
- cổ áo màu role (`colorFor`);
- agent custom lấy mặt theo hash tên, như trong văn phòng.

## Tính năng

### Composer

- Ô nhập là `textarea` tự cao từ 1 dòng tới khoảng 40% panel. Placeholder: `Ask the team, @ for files, / for commands`.
- Phím:

| Phím | Khi rảnh | Khi agent của chat đang làm |
|---|---|---|
| Enter | gửi | xếp vào hàng chờ (tin thường); lệnh `/` vẫn gửi ngay |
| Shift+Enter | xuống dòng | xuống dòng |
| Ctrl/Cmd+Enter | gửi | lái ngay: tin vào lượt đang chạy |
| ↑ / ↓ trong ô trống | gọi lại tin đã gửi của chat này (cũ dần, mới dần) | như vậy |
| Esc | đóng palette, picker hay popover nếu đang mở | như vậy, không có gì mở thì dừng lượt |

- Esc luôn `preventDefault`, nên không bao giờ đóng tấm Settings (giữ luật cũ).
- **Ảnh**:
  - đưa ảnh vào bằng dán (Ctrl+V), kéo thả vào composer, hoặc nút `+` (mở chọn file);
  - ảnh nằm thành thumbnail 48px trong khung composer, mỗi cái có nút ×;
  - tối đa 4 ảnh, mỗi ảnh tối đa 5 MB, loại png/jpeg/gif/webp; quá giới hạn thì báo dưới composer;
  - ảnh đi kèm tin (`images`); lệnh `/` không nhận ảnh.
- **@ file**:
  - gõ `@` rồi vài chữ mở danh sách file của workspace (`GET /api/files?q=`, chờ khoảng 120 ms sau phím cuối);
  - Enter hoặc Tab thay `@chữ` bằng `đường/dẫn ` (có khoảng trắng sau).
- **Pill model**:
  - thay hai ô chọn bằng một nút `sonnet 5.5 · high ⌄`, hoặc `auto` khi cả hai là auto;
  - bấm mở popover hai phần Model và Effort, dùng được bằng phím.
  - `App` vẫn giữ `pick` và lưu `localStorage["model"]`, `["effort"]`.
- **Nút tròn** cuối thanh dưới:
  - gửi: tròn vàng, mũi tên lên;
  - khi agent đang làm và ô trống: Stop (tròn trung tính, ô vuông);
  - đang làm mà ô có chữ: vẫn là gửi, tức là xếp hàng.
- Palette `/` và các menu từng bước (`CommandBox`) giữ cách dùng, chỉ đổi kiểu.

### Hàng chờ và lái

- Tin xếp hàng thành thẻ phía trên composer:
  - chữ cắt 2 dòng, số ảnh;
  - nút `Steer now` (vào lượt đang chạy), `Edit` (đưa chữ về composer, bỏ thẻ), `Delete`.
- Lượt của chat xong (sự kiện `turn` với `running: false`) thì gửi thẻ đầu tiên như một tin thường. Thẻ sau chờ lượt kế xong.
- Lượt kết thúc `stopped` hoặc `failed` thì hàng chờ **tạm dừng**:
  - một dòng "Queue paused: the turn stopped." kèm nút `Send next`;
  - gửi tin mới hoặc bấm một thẻ thì hàng chờ chạy lại.
- Hàng chờ là của từng chat và lưu `localStorage["queue:<chat>"]`. Đầy bộ nhớ thì chỉ giữ trong RAM, không báo lỗi.
- Server không đổi cách lái: `POST /api/lobby` lúc developer đang làm thì vào lượt đó (`tell`).
  - Riêng tin có ảnh: không lái được (`tell` chỉ nhận chữ), nên server cho nó thành lượt kế (`say`, xếp sau lượt đang chạy). `Steer now` của thẻ có ảnh bị khoá, có chú thích.

### Transcript

- **Markdown**: tiêu đề, đoạn, đậm, nghiêng, gạch, code inline, link (chỉ http, https, mailto; mở tab mới), URL trơn tự thành link, danh sách lồng nhau, ô checklist, trích dẫn, khối code có nhãn ngôn ngữ và nút Copy, bảng GFM có canh lề, đường kẻ.
  - Vẽ ra phần tử React, không `innerHTML`.
  - Bộ đọc là hàm thuần `parse` trong `web/src/markdown.ts`, có test node.
- **Nhóm hoạt động**: các dòng `tool_use`, `tool_result`, `diff` và `task` cấp trên (không `parent`) liền nhau, từ hết đoạn văn này tới đoạn văn sau, là một nhóm.
  - Lượt **đã xong**: nhóm gập thành một dòng `Worked for 48s ›`. Thời gian là `at` dòng cuối trừ `at` dòng đầu; log cũ không có `at` thì ghi `7 steps ›`. Sau đó tối đa 3 chip tóm tắt (file đã sửa, lệnh đã chạy), rồi `+N`.
  - Mở ra: mỗi bước một dòng gọn (icon theo loại tool, tên tool, tóm tắt). `tool_result` dài và diff vẫn bấm để mở như bây giờ. Diff ghi `file +N −M`.
  - Lượt **đang chạy**: nhóm cuối hiện spinner, bước đang làm và thời gian chạy (`Running npm test · 12s`), bấm để mở.
- **AgentCard** (subagent) và **FeatureRun**:
  - một hàng gọn: avatar, tên, chấm trạng thái (spinner trung tính khi chạy, xanh khi xong, đỏ khi hỏng), thời gian, bước đang làm;
  - bấm để mở các bước;
  - gốc của mỗi card mang `data-row` bằng id dòng của lời gọi Agent, hay dòng đầu của run, để dải đang chạy nhảy tới được.
- **Kết lượt**: dòng meta 11px mờ dưới câu trả lời, `$0.042 · 31s`.
- **Copy**: rê chuột vào một đoạn lời agent thì có nút copy góc trên phải (chép markdown gốc). Khối code có nút `Copy` riêng.
- **Rail tin nhắn**: cột 6px ở mép phải transcript, mỗi tin của người một vạch, vị trí theo chỗ của tin trong transcript. Rê chuột hay focus thì hiện câu đầu (`title`), bấm thì cuộn tới. Chỉ hiện khi có ít nhất 3 tin của người và transcript dài hơn khung.
- Ghi chú (`notify`) là dòng mờ có icon. Lỗi màu `--danger`.

### Dòng trạng thái, dải đang chạy, tiến độ

Từ trên xuống ở cuối panel: dải đang chạy, bảng tiến độ, thẻ hàng chờ, composer, dòng trạng thái.

- **Dải đang chạy** (ẩn khi không có gì chạy):
  - một dòng `2 running · review 0:42 · test 0:10 ⌄`;
  - mở ra là các hàng: avatar, tên, bước đang làm, thời gian chạy;
  - bấm một hàng thì cuộn transcript tới card của nó (cơ chế `jump` có sẵn của `Log`);
  - nguồn: subagent đang chạy của chat và feature của chat đang có agent chạy.
- **Bảng tiến độ**:
  - checklist của lời gọi `TodoWrite` cấp trên mới nhất trong chat;
  - dòng đầu `Progress 2/4 ⌄`, mở ra là từng mục: ○ chờ, ◐ đang làm (chữ `activeForm`), ✓ xong (gạch, mờ);
  - hiện khi lượt đang chạy, hoặc còn mục chưa xong; ẩn khi mọi mục đã xong và lượt đã hết.
- **Dòng trạng thái** (11px mờ):
  - tên repo;
  - vòng context: `context_tokens / context_window` của `result` mới nhất của developer trong chat, kèm `38%`; tooltip `84k of 200k tokens`; không có `context_window` thì chỉ ghi `84k`;
  - chi phí của chat (`cost_usd` của dòng chat trong `GET /api/chats`);
  - quota (`utilization` của rate limit; đỏ khi `rejected`);
  - nút `?` mở bảng phím tắt.
- **Bảng phím tắt**: phím `?` khi focus không ở ô nhập, hoặc nút `?`, mở một tấm liệt kê mọi phím ở trên; Esc đóng.

## Server

- **Lượt của chat**:
  - `Lobby` giữ handle của mọi lượt theo chat (`say` và `develop`);
  - `stop(chat): boolean` huỷ hết (đang chạy và đang xếp);
  - `running(chat): boolean`;
  - option `onTurn(chat, running, ended?)` chỉ gọi khi đổi trạng thái: lượt đầu bắt đầu thì `true`; lượt cuối xong thì `false` kèm `ended` là `done`, `stopped` hay `failed`;
  - `buildProject` nối nó vào kênh: tin `{type: "turn", feature_id: chat, running, ended?}`, sống (không ghi log, như `state`).
- **Route**:
  - `POST /api/lobby/stop` `{chat}` → `{stopped}`;
  - `GET /api/chats` thêm `running` cho mỗi dòng;
  - `POST /api/lobby` nhận `images` (≤ 4, mỗi ảnh ≤ 5 MB sau giải base64, loại theo `asImageType`); sai thì 400, quá cỡ thì 413; lệnh `/` kèm ảnh thì 400;
  - `GET /api/files?q=` → tối đa 30 đường dẫn tương đối (`/`) của repo project:
    - nguồn: `git ls-files -co --exclude-standard`;
    - lọc: chữ của `q` theo thứ tự, không phân biệt hoa thường;
    - xếp: tên file chứa `q` đứng trước;
    - không phải repo git thì trả `[]`.
- **Thời điểm**: mọi tin `trace` mang `at` (unix giây) lúc kênh đẩy nó.
- **Cửa sổ context**: `result` của Claude mang `context_window`, số lớn nhất trong `modelUsage[*].contextWindow` của SDK. Codex không có.

## Văn phòng trên sân thượng thành phố

- Văn phòng nằm trên mái một toà nhà cao. Sàn mái màu bê tông sáng thay bãi cỏ.
- Đồ trên mái:
  - lan can kính và gờ thấp quanh mép mái;
  - lối gỗ từ cửa văn phòng tới chòi thang máy, có cửa và biển sáng; subagent đi ra từ đây, `world.door` vẫn là chỗ vào;
  - cục điều hoà, tháp nước có chân, cột ăng-ten có đèn đỏ nhấp nháy, hàng pin mặt trời, ghế dài;
  - dây đèn trên cột: sáng khi chạng vạng;
  - vài bồn cây, ít thôi, để không thành vườn.
- Bên dưới và xa dần là thành phố:
  - khoảng 120 toà nhà hộp, màu pastel (kem, đào, cát, bạc hà, xanh trời, xám xanh, đất nung; không tím), cao thấp khác nhau, có toà xa cao hơn mái của mình;
  - mặt tiền có lưới cửa sổ (texture canvas): ban ngày kính xanh nhạt, chạng vạng một phần cửa sổ sáng vàng (`emissiveMap`);
  - nền đất tối rất xa bên dưới, sương mù hoà vào chân trời.
- Xa phía sau: một cây cầu treo qua mặt nước (hai tháp, cáp, mặt cầu, đèn khi tối), xe nhỏ chạy trên cầu.
- Trời:
  - ban ngày xanh, mây trôi;
  - chạng vạng (theme tối, mặc định) xanh đêm sâu, chân trời ánh đèn thành phố, có sao và trăng; không tím.
- Chuyển động trong `drift(t)`: mây, xe trên cầu, đèn ăng-ten nhấp nháy. Reduced motion (`still`) thì đứng yên.
- Code:
  - cảnh ngoài nhà tách khỏi `world.ts` sang `web/src/office/city.ts`;
  - API `World` không đổi;
  - nhà xa không đổ bóng;
  - geometry dùng chung, vật liệu theo màu và texture.

## Phần để người làm tự quyết

- Kích thước, khoảng cách, số lượng cụ thể của cảnh thành phố, miễn đúng tinh thần trên và giữ khung hình mượt.
- Bộ icon cụ thể cho từng loại tool.
- Câu chữ tiếng Anh nhỏ trên giao diện, miễn ngắn và rõ.
- Cách chia component, miễn theo hợp đồng giữa các task trong plan.
