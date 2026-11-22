# Connections: Telegram và Discord trên web UI

Ngày: 2026-11-22. Trạng thái: **đã code xong; đã kiểm bảng trên trình duyệt với bot tắt, chưa chạy với bot thật.** Thêm sau review cuối: `disconnect` xoá luôn các yêu cầu đang chờ; câu chữ cài đặt chỉ tới bảng Connections (VS Code từ chối token). Mô tả đúng với code: `docs/architecture/chat-apps.md`, `web-ui.md`, `vscode.md`.

## Vì sao

Tham khảo Orca (orca.dev, Bots → Connectors, Security):
- Kết nối nằm trên UI: mỗi dịch vụ một thẻ, có nút Turn on và dòng "How to ask".
- Token dán vào ô trên UI, không bao giờ gõ thành chữ chat; trong chat thì bot hiện một Connect card.
- "Who can ask" là danh sách trên UI. Người ngoài danh sách nhắn tới thì bot bảo họ hỏi chủ bot, và chủ quyết trong app.

luxebots trước đây chỉ có lệnh `/telegram`, `/discord`:
- token đi như chữ chat. Ở VS Code, Copilot gửi tin cho model của GitHub để đặt tên chat; đường VS Code chặn `/login`, `/code`, `sk-ant-` nhưng không chặn `/telegram token`, `/discord token`;
- người lạ phải chép id của mình gửi cho chủ, chủ gõ `allow <id>`;
- trạng thái chỉ thấy khi gõ lệnh.

Người dùng chọn: **có cả hai đường**. Bảng Connections trên web UI, và vẫn giữ đủ lệnh; hai đường gọi cùng một code. Người lạ thành **yêu cầu** chờ chủ bấm Allow hoặc Ignore. Chặn luôn lỗ rò token ở đường VS Code, cả trong hrstcrew (sửa lỗi, được phép dù repo đóng băng).

## Không làm

- Kho khoá của hệ điều hành (Orca dùng): cần gói native. Token vẫn ở `<home>/<app>.json`.
- Connect card trong chat (bot tự mở form): bảng Connections đủ.
- Danh sách người bị Ignore lưu lâu dài: Ignore chỉ bỏ yêu cầu; người đó nhắn lại sau khi server khởi động lại thì thành yêu cầu mới.

## Người lạ thành yêu cầu

- Người chưa được phép nhắn bot lần đầu: bot lưu một yêu cầu `{id, name, text, at, chat}` vào `<home>/<app>.json`:
  - `name` là tên hiện của họ trên app: Telegram `first_name last_name` hoặc `@username`; Discord `global_name` hoặc `username`;
  - `text` là 200 ký tự đầu của tin, hoặc `(a photo)`;
  - giữ tối đa 20 yêu cầu, bỏ cái cũ nhất.
- Bot trả một lần: "luxebots: I asked the owner of this bot to let you in. You will get a message here when they do."
- Họ nhắn thêm khi yêu cầu còn chờ, hoặc sau khi bị Ignore trong cùng lần chạy server: bot im lặng, không thêm yêu cầu.
- **Allow** (nút, hoặc `/<app> allow <id>`):
  - id vào `allow`, tên giữ trong `names`, yêu cầu biến mất;
  - bot nhắn họ ở chat của yêu cầu: "luxebots: you're in. Write what you need; a feature's gates come here with Approve / Reject."
  - Allow một id không có yêu cầu (gõ tay) vẫn chạy như trước, không nhắn ai.
- **Ignore** (nút, hoặc `/<app> ignore <id>`): yêu cầu biến mất, không nhắn gì.
- **Remove** (nút, hoặc `/<app> deny <id>`): bỏ khỏi `allow` và `names`.
- Người được phép nhắn mà chưa có tên trong `names` thì tên được ghi lại, để bảng hiện tên thay vì chỉ id.

## Lệnh (giữ, thêm hai lệnh con)

`/<app>` (chỉ ở web UI hoặc VS Code; Telegram và Discord vẫn từ chối):
- không đối số: trạng thái như cũ, thêm `; waiting: <name> (<id>), …: /<app> allow <id> or ignore <id>` khi có yêu cầu;
- `token <token>`, `allow <id>`, `deny <id>`, `on`, `off`, `reports on|off`: như cũ;
- `ignore <id>`: bỏ yêu cầu;
- `disconnect`: quên token và client, tắt bot; giữ `allow` và `names` cho token sau. Trả "<App> disconnected; its users stay for the next token".
- usage liệt kê đủ.

Đường VS Code (`/v1/chat/completions`) từ chối `/telegram token …` và `/discord token …` như `/login`, với 400: "luxebots: bot tokens go in the web UI (Connections), not the editor". Không chạy lệnh, không ghi log.

## API cho web UI

Chỉ bản cá nhân. Trên company server cả hai trả 404.
- `GET /api/connections` → `{ telegram: Status, discord: Status }`.
- `POST /api/connections/<app>` với body `{ command: "<lệnh con>" }` → `{ reply, status }`. Lệnh con là phần sau `/<app> `, chạy đúng code của lệnh, không ghi log. `<app>` khác `telegram|discord` thì 404.
- `Status` không bao giờ chứa token:
  ```
  { app, connected, name, link, on, reports, error,
    allow: [{ id, name }], requests: [{ id, name, text, at }] }
  ```
  - id là chuỗi;
  - `link` là cách tới bot: Telegram `https://t.me/<name>`; Discord là link mời (`client_id` của application); `""` khi chưa biết.
- Khi yêu cầu hoặc danh sách người dùng đổi, server đẩy `{type: "connections"}` lên stream của project đang hiện. Tin này không lưu vào log, không hiện trong transcript nào.

## Bảng Connections (web UI)

- Nút **Connections** trên header, cạnh Memory, mở một popover như Memory, có hai thẻ: Telegram và Discord. Ẩn khi `GET /api/connections` trả 404.
- **Thẻ chưa nối:**
  - các bước cài, kèm link:
    - Telegram: mở @BotFather, `/newbot`, chép token;
    - Discord: Developer Portal → New Application → Bot → Reset Token, chép token; không cần privileged intent hay Interactions Endpoint URL;
  - ô token kiểu password và nút Connect. Token chỉ đi qua `POST /api/connections/<app>`; sau đó ô được xoá;
  - câu trả lời (vd. token bị từ chối) hiện dưới ô.
- **Thẻ đã nối:**
  - `@name` và trạng thái: on, off, hoặc lỗi cuối;
  - dòng "How to reach":
    - Telegram: link `t.me`;
    - Discord: link mời và các bước "mời bot vào một server anh đang ở, mở profile của nó ở đó, nhắn cho nó";
  - công tắc Bot on/off và Reports on/off;
  - "Waiting for you": từng yêu cầu (tên, câu đầu, lúc nào) với nút Allow và Ignore;
  - "Can talk": từng người (tên, id) với nút Remove;
  - nút Disconnect, có confirm.
- Panel tải lại `GET /api/connections` mỗi 2 giây khi đang mở, và khi nhận tin `connections`.
- **Chuông:** "Needs you" có thêm một dòng cho mỗi yêu cầu: "<name> wants to chat on <App>" kèm câu đầu. Bấm vào thì mở bảng Connections.
- Theo luật UI: không màu tím, một màu nhấn (vàng); phiếu cổng vẫn là thứ in đậm duy nhất.
- Palette lệnh vẫn có `/telegram`, `/discord`, gợi ý thêm "or Connections in the header".

## hrstcrew

Đường VS Code của hrstcrew (`hrstcrew/ui/server.py`) từ chối `/telegram token …` như `/login`, có test hồi quy. Không đụng gì khác.

## Kiểm

- **Test bridge:**
  - người lạ thành yêu cầu, có tên, câu đầu, và một lần trả lời;
  - tin thứ hai không thêm yêu cầu;
  - Allow giữ tên, xoá yêu cầu, nhắn chào;
  - Ignore xoá yêu cầu, không tạo lại trong cùng lần chạy;
  - `disconnect`;
  - `status()` không có token;
  - trạng thái lệnh liệt kê yêu cầu.
- **Test server:**
  - GET và POST, kể cả 404 trên company server;
  - tin `connections` được đẩy và không lưu;
  - VS Code từ chối `token`.
- **Kiểm web:** `npm run build`, `director.check`, rồi mở bảng thật trong trình duyệt trên một home tạm và chụp ảnh.
- **hrstcrew:** pytest của file test liên quan.
