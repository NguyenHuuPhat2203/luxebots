# Settings: lệnh trong chat cũng có giao diện

Ngày: 2026-11-22. Trạng thái: **đã code xong, đã kiểm từng tab trên trình duyệt với một home tạm (không gọi mạng).** Khác spec, sau review:
- danh sách model là id đầy đủ (`claude-opus-5-5`…), đúng thứ `/settings` lưu;
- mọi chặn bí mật ở đường VS Code nói thêm: tin đầu của một chat có thể đã tới GitHub (Copilot đặt tên chat), hãy thay bí mật đó.

Mô tả đúng với code: `docs/architecture/web-ui.md`, `auth-and-settings.md`, `inbox.md`, `harness-loop.md`, `vscode.md`.

## Vì sao, theo ai

- **Claude Code:** `/config`, `/model`, `/mcp`, `/permissions`, `/plugin` gõ trơn thì mở giao diện, kèm đối số thì làm luôn; `/status` mở Settings ở tab Status; `/usage` và `/context` vẽ số liệu.
- **ChatGPT:** trang Scheduled cho lịch chạy (lần chạy tới, Pause, Resume, sửa, xoá); Settings chia tab (Account, Connectors, Memory).
- **Orca:** Connectors gom cả Google; bảng Home có danh sách automation với Pause/Resume.
- **Slack:** menu Shortcuts bên cạnh lệnh `/`.
- **Cursor:** cho thấy context đã đầy tới đâu và tự rút gọn hội thoại.

Người dùng chọn làm: nguyên tắc "lệnh trơn mở giao diện"; Settings với các tab Account, Models, Connections (thêm Outlook inbox), Routines, Scorecard; menu ⋯ của chat; Pause/Resume cho routine; VS Code từ chối URL webhook Slack, ở luxebots và hrstcrew.

Không làm lần này: tab Agents; nút Restart trên thẻ feature; hộp chọn flow; Apply/Export trong bảng Memory.

## Nguyên tắc

- Ở web UI, gõ hoặc chọn từ palette một lệnh **trơn** có giao diện thì mở giao diện đó thay vì gửi lệnh:

  | Lệnh trơn | Mở |
  |---|---|
  | `/status`, `/login` | Settings › Account |
  | `/settings` | Settings › Models |
  | `/telegram`, `/discord`, `/inbox` | Settings › Connections |
  | `/routine` | Settings › Routines |
  | `/stats`, `/steer` | Settings › Scorecard |
  | `/search` | ô tìm |
  | `/memory` | bảng Memory |

- `/lệnh đối số` vẫn gửi và chạy như bây giờ. VS Code vẫn trả chữ như cũ.
- Mọi lệnh khác giữ nguyên:
  - `/logout`, `/clear`, `/new`, `/compact`, `/learn`, `/flow` gõ trơn vẫn chạy;
  - `/approve`, `/reject`, `/delete`, `/agents` vẫn mở hộp chọn (CommandBox).
- `/login` và `/settings` rời CommandBox: tab Account và tab Models thay chỗ đó.
- Giao diện chỉ gửi đúng dòng lệnh, qua API riêng của từng mục. Không ghi vào chat, không ghi log; hai đường dùng chung code của lệnh.

## Settings

- Nút bánh răng trên đầu panel mở **Settings**: một tấm che lên phần văn phòng; khung chat bên phải vẫn dùng được. Đóng bằng nút hoặc Escape.
- Có năm tab: Account, Models, Connections, Routines, Scorecard. Nút phích cắm (Connections) giữ nguyên số đếm và mở Settings ở tab Connections; popover Connections cũ bỏ.
- Tab nào server không cho thì ẩn:
  - Account và Models trả 403 với người không phải admin trên company server;
  - Connections và Routines trả 404 trên company server.
- Mỗi tab tải dữ liệu khi được mở và sau mỗi thao tác. Connections giữ nhịp tải lại 2 giây như hiện nay.

### Account

- Hiện: đang đăng nhập hay không; bằng gì (subscription hay API key); email; quota (loại, mức dùng, lúc reset).
- **Use subscription:** gửi `/login subscription`.
  - Đã đăng nhập thì hiện câu trả lời.
  - Chưa thì hiện link đăng nhập và một ô nhập code; gửi code bằng `/code <code>`.
- **Use API key:** ô kiểu password; gửi `/login api <key>`; ô được xoá ngay sau khi gửi.
- **Sign out:** hỏi lại cho chắc, rồi gửi `/logout`.
- Không bao giờ trả về hay hiện key.

### Models

- Bảng gồm mọi vai trò và subagent (review, test). Mỗi dòng có:
  - ô chọn model: mặc định (model chọn ở composer), sonnet, opus, haiku, và `codex` chỉ cho vai trò chỉ đọc. Một model đang lưu mà không có trong danh sách thì vẫn hiện;
  - ô chọn effort: mặc định, low, medium, high.
- Đổi một ô thì gửi `/settings <role> <model> [effort]`, hoặc `/settings <role> default` khi về mặc định.
- Ô chọn cache: mặc định, 5m, 1h; gửi `/settings cache …`.

### Connections

- Thẻ Telegram và Discord như đã làm.
- Thêm thẻ **Outlook inbox**:
  - hiện nguồn (Microsoft, mock hay chưa cài), hộp thư, bật/tắt, giờ digest, số ngày giữ thư, danh sách người gửi bị bỏ qua, Slack có hay không (không bao giờ hiện URL), chi phí model;
  - thao tác:

    | Nút | Gửi |
    |---|---|
    | Setup (ô client id, tenant id) | `/inbox setup <c> <t>` |
    | Use mock | `/inbox mock` |
    | Sign in | `/inbox login` (mở trình duyệt trên máy chạy server) |
    | On/Off | `/inbox on`, `/inbox off` |
    | Thêm người gửi bị bỏ qua | `/inbox skip <x>` |
    | Bỏ một người khỏi danh sách đó | `/inbox unskip <x>` |
    | Đổi số ngày giữ | `/inbox keep <n>` |
    | Slack (ô kiểu password) | `/inbox slack <url>`; Off gửi `/inbox slack off` |
    | Fetch now | `/inbox` gửi vào chat Inbox như gõ ở đó, rồi chuyển sang chat Inbox |

### Routines

- Danh sách các routine. Mỗi dòng: loại (custom, cleanup, report, news, memory), lịch, model, nội dung (prompt, chủ đề hay cách viết), Slack có hay không, lần chạy trước, lần chạy tới, tổng chi phí, và đang dừng hay không.
- Thao tác:

  | Nút | Gửi |
  |---|---|
  | Run now | `/routine run <id>`; nút hiện "đang chạy" tới khi xong |
  | Pause, Resume | `/routine pause <id>`, `/routine resume <id>` |
  | Delete (hỏi lại cho chắc) | `/routine rm <id>` |
  | Slack (ô kiểu password) | `/routine slack <id> <url>`; Off gửi `/routine slack <id> off` |

- **Add** là một form: loại, lịch (daily HH:MM, weekly thứ HH:MM, every N phút hoặc giờ), model, nội dung. Form ghép thành đúng dòng `/routine …` có sẵn.
- **Pause, Resume** (mới, cả ở lệnh):
  - routine đang dừng thì không chạy theo lịch; `/routine run <id>` vẫn chạy nó;
  - trạng thái dừng được lưu trong `routines.json` (`paused`);
  - `/routine` trơn ở VS Code ghi thêm "paused" trên dòng của routine đó;
  - câu trả lời:
    - "routine <id> paused: it runs only with /routine run until /routine resume <id>"
    - "routine <id> resumed"
- **Lần chạy tới:** slot đầu tiên sau lần chạy trước theo lịch. Đã quá giờ thì hiện "due". Đang dừng thì không có.

### Scorecard

- **Số liệu `/stats`**, có cấu trúc:
  - tổng: feature, đã deploy, dừng, đang mở, chi phí;
  - bảng theo tuần: bắt đầu, deploy, tỉ lệ ký lần đầu, chi phí trung bình;
  - tỉ lệ ký lần đầu theo cổng và người;
  - cổng qua không cần người;
  - chi phí cho mỗi thay đổi được duyệt;
  - trung bình của feature đã deploy;
  - check hỏng theo tên;
  - số liệu cache, hiện thành bảng tên–giá trị.
- **Đề xuất của `/steer`** (lần báo cáo gần nhất): số, loại (rule hay check), vấn đề, số lần gặp, đề xuất.
  - **Refresh** gửi `/steer`: một lần gọi model nhỏ, có chi phí.
  - **Apply n** gửi `/steer apply <n>` vào chat đang mở, như gõ ở đó, để developer của chat làm.

## Menu ⋯ của chat

Cạnh nút New chat có nút ⋯ cho chat đang mở. Mỗi mục gửi vào chat đó như gõ ở đó:

| Mục | Gửi |
|---|---|
| New session | `/new` |
| Compact | `/compact` |
| Clear history (hỏi lại cho chắc) | `/clear` |
| Save as skill | `/learn` |

## VS Code: URL webhook Slack

- Đường VS Code (`/v1/chat/completions`) từ chối mọi lời người dùng có `hooks.slack.com/` với 400: "luxebots: Slack webhook URLs go in the web UI (Settings), not the editor". Không chạy gì.
- hrstcrew cũng vậy, câu báo bắt đầu bằng "hrstcrew:".

## API

Mỗi mục có GET trả trạng thái có cấu trúc, và POST `{command}` chạy đúng một dòng lệnh rồi trả `{reply, status}`:
- `command` là cả dòng lệnh, có dấu `/`;
- từ đầu của nó phải thuộc mục đó, không thì 400;
- câu trả lời lấy từ đúng code của lệnh, không ghi vào chat.

| Route | GET trả | POST nhận lệnh |
|---|---|---|
| `/api/account` (admin) | `{logged_in, method: "subscription"\|"api key"\|"none", email, rate_limit}` | `/login`, `/code`, `/logout` |
| `/api/settings` (admin) | `{roles: [{name, subagent, codex, model, effort}], models, efforts, cache}` | `/settings` |
| `/api/inbox` (cá nhân) | `{source, owner, on, digest_at, interval_s, keep_days, skip, slack: bool, cost_usd}` | `/inbox` có đối số |
| `/api/routines` (cá nhân) | `[{id, kind, when, model, prompt, slack: bool, paused, last_run, next_run, cost_usd}]` | `/routine` |
| `/api/scorecard` | `{stats: Scorecard \| null, steer: [{n, kind, problem, seen, proposal}]}` | chỉ `/steer` trơn |

- Admin-only route mà người dùng không phải admin thì 403. Mục không có trên company server thì 404.
- Không trạng thái nào chứa API key, token, URL webhook hay header MCP.

## Kiểm

- **Test:**
  - routine Pause/Resume: tick bỏ qua routine đang dừng, `run` vẫn chạy, trạng thái được lưu, dòng liệt kê ghi "paused";
  - lần chạy tới cho từng kiểu lịch;
  - stats có cấu trúc, và câu chữ `/stats` y như cũ;
  - steer trả đề xuất sau một lần báo cáo (FakeBrain);
  - trạng thái inbox, settings, account không có bí mật;
  - mỗi route: hình dữ liệu trả về, danh sách lệnh được phép, 403, 404;
  - VS Code từ chối URL Slack.
- **Web:** `npm run build`, `director.check`, rồi kiểm từng tab và menu ⋯ trên trình duyệt với một home tạm, không gọi mạng.
- **hrstcrew:** pytest file test liên quan.
