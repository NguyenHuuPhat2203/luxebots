# Gmail bên cạnh Outlook: thiết kế và plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Ngày: 2026-11-24. Repo: luxebots (`D:/Side_Projects/luxebots`), gốc là commit của plan này (cùng hợp đồng C1 và bảng tầng).

**Goal:** Inbox đọc cùng lúc hộp Outlook và hộp Gmail của chủ (hoặc hộp giả): một kho thư chung, chung số `#n`, một bản tổng hợp ghi rõ thư từ hộp nào, lịch hôm nay gộp cả hai.

**Lựa chọn của chủ repo (form 2026-11-24):**
- đọc hai hộp cùng lúc;
- Gmail qua Gmail API và đăng nhập Google, với client riêng ở Google Cloud, chế độ Personal;
- đọc cả lịch Google;
- làm luôn, không duyệt plan.

**Tech:** TypeScript 7 trên Node 24, chỉ dùng `fetch` và thư viện chuẩn của Node; không thêm gói nào. Nguồn tra cứu Google: báo cáo của scout ở `.superpowers/sdd/2026-11-24-luxebots-gmail-plan/research/google.md`.

## Thiết kế

### Đăng nhập Google (`src/oauth.ts`, `src/google.ts`)

- **Phần chung** của đăng nhập trong trình duyệt tách khỏi `graph.ts` thành `src/oauth.ts` (tầng 1): lớp trừu tượng `OAuth`.
  - Lớp này giữ: PKCE S256 và `state`; server `node:http` tạm trên `127.0.0.1`, cổng trống; mở trình duyệt hệ thống; chờ 5 phút (`waitMs`), `signal` huỷ được; file token niêm DPAPI (Windows) hoặc quyền 0600; `token()` tự refresh khi còn dưới 60 s; `retire()`.
  - Lớp con nêu: tên nhà cung cấp; endpoint authorize và token; redirect; tham số authorize; tham số đi kèm mọi lời gọi /token; ai đăng nhập (claim); loại lỗi; hook `accept(reply)` để từ chối một đăng nhập không dùng được.
  - `dpapi`, `seal`, `unseal`, `openBrowser`, `idClaims` chuyển sang `oauth.ts`.
- **`GraphAuth`** (trong `graph.ts`) là lớp con, hành vi giữ nguyên: cùng URL, cùng scope, `http://localhost:<cổng>`, constructor `(file, clientId, tenantId, http?, open?, waitMs?)`.
- **`GoogleAuth`** (trong `src/google.ts`, tầng 3), constructor `(file, clientId, clientSecret, http?, open?, waitMs?)`:
  - authorize `https://accounts.google.com/o/oauth2/v2/auth` với `client_id`, `response_type=code`, `redirect_uri=http://127.0.0.1:<cổng>`, `scope=openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly`, `state`, `code_challenge`, `code_challenge_method=S256`, `access_type=offline`, `prompt=consent`;
  - token `https://oauth2.googleapis.com/token`: đổi code với `grant_type=authorization_code`, `client_id`, `client_secret`, `code`, `code_verifier`, `redirect_uri`; refresh với `grant_type=refresh_token`, `client_id`, `client_secret`, `refresh_token`;
  - ai đăng nhập: claim `email` của `id_token`;
  - Google cho người dùng bỏ tick từng quyền. `scope` của trả lời không có `gmail.readonly` thì đăng nhập thất bại với lý do `Google did not let luxebots read Gmail: sign in again and tick it`, và không ghi file token. Thiếu `calendar.readonly` thì vẫn đăng nhập; lúc đọc, lịch Google báo "not available".
- **`googleGet(url, token)`**: GET có `Authorization: Bearer <token>`, hết giờ sau 30 s.
  - Lỗi mạng là `OSError`, như `graphGet`.
  - 401 là `GoogleError("Google no longer accepts the sign-in: /inbox login gmail", 401)`.
  - Mã khác 2xx là `GoogleError("Google answered HTTP <mã>: <error.message của thân JSON>", <mã>)`; thân không phải JSON thì chỉ nêu mã. Nhờ vậy thông báo "Gmail API has not been used in project … Enable it by visiting …" tới nguyên tay chủ.
- **Câu báo** nêu đúng lệnh:
  - `not signed in to Microsoft: sign in with /inbox login outlook`;
  - `not signed in to Google: sign in with /inbox login gmail`;
  - `graphGet` gặp 401: `Microsoft no longer accepts the sign-in: /inbox login outlook`.
  - Lý do lấy `error_description`, không có thì lấy `error`. Áp dụng cho redirect lỗi (Google chỉ gửi `error=access_denied`) và cho trả lời lỗi của /token.

### Nguồn Gmail (`GmailSource` trong `src/mailbox.ts`, chữ MIME trong `src/mime.ts`)

- `GmailSource(get, now?)` như `GraphSource`: chỉ nhận hàm `get(url)`. Nguồn thật truyền `googleGet` với token của `GoogleAuth`. URL dựng trên `GMAIL` và `CALENDAR` của `google.ts`.
- **`changes(cursor)`**:
  - Lần đầu, hoặc khi cursor quá cũ (`history` trả 404, tức `GoogleError.status === 404`):
    - đọc `GMAIL/profile` lấy `historyId` **trước**;
    - rồi `GMAIL/messages?labelIds=INBOX&q=after:<giây epoch của now − 3 ngày>&maxResults=100`, qua mọi `pageToken`;
    - rồi từng thư `GMAIL/messages/<id>?format=full`;
    - cursor mới = `historyId` của profile. Thư tới giữa chừng sẽ có ở lần sau; kho giữ bản đầu nên lặp lại không sao.
  - Có cursor:
    - `GMAIL/history?startHistoryId=<cursor>&historyTypes=messageAdded&labelId=INBOX&maxResults=100` qua mọi trang;
    - lấy id thư trong `messagesAdded`, bỏ trùng, rồi đọc từng thư;
    - thư đã xoá (404) bỏ qua; thư không còn nhãn `INBOX` bỏ qua;
    - cursor mới = `historyId` của trang cuối.
- **`thread(id)`**: `GMAIL/threads/<id>?format=full`, mọi thư của chuỗi trừ thư nháp (nhãn `DRAFT`); thư chủ đã gửi được giữ.
- **`events(start, end)`**: `CALENDAR/calendars/primary/events?timeMin=<ISO UTC>&timeMax=<ISO UTC>&singleEvents=true&orderBy=startTime&maxResults=50`.
  - Bỏ sự kiện `status: "cancelled"`.
  - `start.dateTime`, `end.dateTime` (có offset) đổi ra UTC dạng `…Z`.
  - Sự kiện cả ngày (`start.date`, `end.date`): nửa đêm giờ máy đổi ra UTC, `all_day: true`.
  - `summary` trống thì "(no subject)"; `location` thành `where`.
- **Thư thành `Mail`**:
  - `id`; `thread` = `threadId`;
  - `subject` = header Subject đã giải mã RFC 2047, trống thì "(no subject)";
  - `sender` = header From đã giải mã;
  - `received` = `internalDate` (ms) đổi ra UTC ISO;
  - `to` = "to: a@x, b@x; cc: c@x", chỉ địa chỉ, lấy từ header To và Cc;
  - `body` = phần `text/plain` đầu tiên (đi sâu trước, bỏ phần có `filename`); không có thì phần `text/html` đã bỏ thẻ. `body.data` là base64url, giải mã theo `charset` trong Content-Type của chính phần đó (mặc định utf-8; charset lạ thì utf-8).
  - Header tìm không phân biệt hoa thường.
- **`src/mime.ts`** (tầng 1, thuần, không I/O):
  - `decodeWords(header)`: RFC 2047, kiểu B và Q; các từ mã hoá liền nhau nối lại không có khoảng trắng; chữ thường để nguyên.
  - `bytesText(bytes, charset)`.
  - `htmlText(html)`: bỏ `head`, `style`, `script` và chú thích; `br` và cuối `p`, `div`, `tr`, `li`, `h1`-`h6` thành xuống dòng; bỏ mọi thẻ; giải mã thực thể tên `amp lt gt quot apos nbsp` và thực thể số `&#NN;`, `&#xHH;`; gộp khoảng trắng và dòng trống.
  - `addresses(header)`: mọi địa chỉ `x@y` trong một header.
- ponytail: đọc từng thư một, tuần tự; hộp đầy thì lần fetch đầu chậm (100 thư cỡ 20 s). Cho chạy song song vài lời gọi nếu cần.

### Nhiều hộp thư trong một `Inbox` (`src/inbox.ts`)

- **Loại hộp**: `MailboxKind = "outlook" | "gmail" | "mock"`, khai báo trong `src/wire.ts`.
  - Hộp giả đứng một mình: chọn mock thì bỏ Outlook và Gmail; thêm Outlook hay Gmail thì bỏ mock.
  - Outlook và Gmail ở cùng nhau được, mỗi loại tối đa một hộp.
  - Thứ tự ở mọi nơi (fetch, status, lịch): outlook, gmail, mock.
- **`inbox.json`**: `mailboxes: { outlook?, gmail?, mock? }`, mỗi hộp là `Mailbox = { client_id, tenant_id, client_secret, owner }`.
  - Outlook dùng `client_id` + `tenant_id`; Gmail dùng `client_id` + `client_secret`; mock chỉ có `owner`.
  - Các khoá khác giữ nguyên: `on`, `interval_s`, `digest_at`, `skip`, `keep_days`, `mcp`, `slack`.
  - `client_secret` không bao giờ hiện ở status, như URL Slack.
  - `Inbox` sửa `config.mailboxes` tại chỗ, không thay cả object `config`, vì `Desk` giữ cùng object đó.
- **Đọc file cũ**: `inbox.json` dạng cũ có `source`, `client_id`, `tenant_id`, `owner` ở gốc. Đây cũng là dạng `luxebots import` chép từ hrstcrew.
  - Dạng cũ được đọc thành `mailboxes` (`graph` → `outlook`, `mock` → `mock`, trống → không có hộp) rồi ghi lại theo dạng mới.
  - Nếu dạng cũ có `source: "graph"`, file `inbox.token` đổi tên thành `outlook.token`.
- **Token**: `outlook.token` và `gmail.token` trong `<home>`; mỗi hộp thật có một `OAuth`.
- **`inbox.db`**:
  - Bảng `mail` có thêm cột `box`. DB cũ chưa có thì thêm bằng `ALTER TABLE mail ADD COLUMN box TEXT NOT NULL DEFAULT ''`.
  - Hàng có `box = ''` (từ DB cũ) thuộc về hộp duy nhất của cấu hình nếu có đúng một hộp; không thì xoá các hàng đó. Khoá trạng thái `cursor` cũ thành `cursor:<loại>`.
  - Khoá chính vẫn là `id`: id của Graph và của Gmail khác dạng, không trùng nhau.
  - `threads` và `earlier` lọc theo `box`.
- **Sync** chạy dưới khoá `busy`:
  - từng hộp theo thứ tự: `changes(cursor:<loại>)`, lưu thư mới kèm `box`, tra lịch sử của chuỗi mới (tối đa 20 chuỗi mỗi hộp);
  - rồi tóm tắt mọi thư đang chờ (15 thư mỗi lần gọi model, như cũ) và đăng một ghi chú;
  - chưa có hộp nào: `InboxError("no mailbox yet. <USAGE>")`, như cũ.
- **Một hộp lỗi không chặn hộp kia**:
  - Lỗi của một hộp (mạng, chưa đăng nhập, Google hay Microsoft từ chối, trả lời sai dạng) được nhớ theo hộp.
  - Mỗi lý do mới được báo một lần, bằng ghi chú `inbox: could not fetch <Outlook|Gmail|mock>: <lý do>`. Hộp chạy lại được thì quên lỗi.
  - `sync` không ném lỗi vì một hộp; lỗi khác (như tóm tắt của model) vẫn ném như cũ.
  - `inbox_list`, `/inbox` trơn và bản tổng hợp hằng ngày thêm dòng `(could not fetch <hộp>: <lý do>)` khi hộp đó đang lỗi. Bản tổng hợp vẫn ra đúng giờ.
- **Ghi rõ hộp**. Khi đọc hơn một hộp:
  - mỗi dòng danh sách thêm ` · Outlook` hoặc ` · Gmail` sau giờ;
  - mỗi `<mail>` gửi cho model có thêm dòng `Mailbox: Gmail`;
  - dòng `Mailbox owner:` (của model tóm tắt và của persona agent inbox) liệt kê `a@corp (Outlook), b@gmail.com (Gmail)`.
  - Chỉ một hộp thì chữ giữ như cũ.
- **Lịch hôm nay**:
  - Gộp sự kiện của mọi hộp, xếp theo giờ bắt đầu. Nhiều hộp thì mỗi cuộc họp thêm ` · Outlook` hoặc ` · Gmail`.
  - Lịch một hộp lỗi: các hộp kia vẫn liệt kê, kèm dòng `<Hộp> calendar: not available (<lý do>)`.
  - Chỉ có một hộp mà lỗi: `today's calendar: not available (<lý do>)`, như cũ.
- **Agent inbox (`Desk`)**:
  - MCP server (`mcp`, kiểu Work IQ của Microsoft) chỉ dùng cho thư và lịch của hộp Outlook.
  - `inbox_read` với thư Gmail đọc từ `inbox.db`, không gọi server.
  - `inbox_calendar` lấy lịch Outlook qua server (server lỗi thì như cũ) và lịch Gmail qua `GmailSource`.
  - `ready()` = có ít nhất một hộp.
- **Lệnh `/inbox …`**: lệnh đổi hộp chạy trong khoá `busy`.
  - `mock`: hộp giả, bỏ mọi hộp khác; như cũ.
  - `outlook <client-id> <tenant-id>`: thêm hoặc thay hộp Outlook. Trả lời `inbox: Microsoft app saved. Now /inbox login outlook (opens your browser).`
  - `gmail <client-id> <client-secret>`: thêm hoặc thay hộp Gmail. Trả lời `inbox: Google client saved. Now /inbox login gmail (opens your browser).`
  - `login [outlook|gmail]`: bỏ trống được khi chỉ có một hộp thật. Trả lời `inbox: signed in to Microsoft as …` hoặc `inbox: signed in to Google as …`. Hộp đổi trong lúc đăng nhập thì trả `inbox: the mailbox changed during the sign-in; not saved.`, như cũ.
  - `remove <outlook|gmail|mock>`: bỏ một hộp. Trả lời `inbox: Gmail removed; its mail and sign-in are forgotten.`; hộp không có thì `inbox: no Gmail mailbox`.
  - `setup …` bị bỏ, thay bằng `outlook …` (gõ `setup` thì nhận USAGE).
  - `on`, `off`, `skip`, `unskip`, `keep`, `slack` không đổi.
  - Thay hay bỏ một hộp:
    - huỷ đăng nhập của nó (`retire`: xoá file token, từ đó không ghi nữa);
    - xoá thư và cursor của nó;
    - chi phí và mốc bản tổng hợp của inbox giữ nguyên.
- **Status** (`GET /api/inbox`): `{mailboxes: [{kind, owner, error}], on, digest_at, interval_s, keep_days, skip, slack, cost_usd}`.
  - `owner` = "" khi chưa đăng nhập; `error` = lý do fetch đang lỗi, hoặc "".
  - Không có client id, secret, URL Slack hay MCP.
- **Từ chối bí mật ngoài web** (`secretRefusal`): `/inbox gmail …`, và mọi tin chứa `GOCSPX-` (tiền tố secret của Google), gõ trong VS Code hay một app chat thì bị từ chối với câu `Google client secrets go in the web UI (Settings › Connections)`.
- **Gợi ý "Fetch now"** (`commands/inbox.ts`): thêm sau `/inbox mock`, và sau một `/inbox login …` đã đăng nhập (câu trả lời bắt đầu bằng `inbox: signed in`).

### Web (`web/src/Connections.tsx`)

Thẻ **Inbox** thay thẻ "Outlook inbox":
- Tiêu đề nêu các hộp (`Outlook, Gmail`, `mock`, `not set up`), thêm `, off` khi tắt lịch.
- Facts (Digest, Keeps mail, Slack, Cost) như cũ.
- Danh sách **Mailboxes**, mỗi hộp một dòng:
  - tên; địa chỉ, hoặc `not signed in`; lỗi nếu có;
  - nút **Sign in** (chỉ hộp thật) và **Remove** (hỏi xác nhận).
- Hàng nút Use mock, Turn on/off, Fetch now như cũ.
- Form **Add Outlook** (Microsoft client id, tenant id) và form **Add Gmail**.
  - Form Gmail có các bước lấy client, ô Google client id, và ô client secret kiểu mật khẩu.
  - Hộp cùng loại đã có thì nút ghi **Replace**.
- Skipped senders, Keep, Slack như cũ.

Các bước Gmail ghi trên thẻ:
1. Mở trang thiết lập cá nhân của Google Cloud (`https://console.cloud.google.com/auth/overview/personal`), chọn Desktop app, chép Client ID và Client secret (secret chỉ hiện một lần).
2. Bật Gmail API (`https://console.cloud.google.com/apis/library/gmail.googleapis.com`) và Google Calendar API (`https://console.cloud.google.com/apis/library/calendar-json.googleapis.com`) cho project đó.
3. Dán cả hai bên dưới rồi bấm Sign in. Trình duyệt mở trên máy chạy server; tick cả hai quyền.

### Ngoài phạm vi

- Gửi, xoá hay đánh dấu thư.
- IMAP.
- MCP server cho Gmail.
- Nhiều hộp cùng loại.
- hrstcrew (đóng băng, chỉ có Outlook).

## Hợp đồng giữa các task

| Mã | Ở đâu, ai viết | Nội dung |
|---|---|---|
| C1 | `src/google.ts`, controller commit trước | `GMAIL` = `https://gmail.googleapis.com/gmail/v1/users/me`, `CALENDAR` = `https://www.googleapis.com/calendar/v3`, `class GoogleError(message, status = 0)` với `readonly status: number` |
| C2 | `src/oauth.ts`, `src/graph.ts`, `src/google.ts`; Task 1 | `abstract class OAuth` với `login(signal?): Promise<string>`, `token(): Promise<string>`, `retire(): void`; `GraphAuth extends OAuth`; `GoogleAuth extends OAuth`; `googleGet(url, token)` |
| C3 | `src/mailbox.ts`; Task 2 | `new GmailSource(get, now?)` với `changes`, `thread`, `events` |
| C4 | `src/wire.ts`; Task 3 | `MailboxKind`, `InboxMailbox {kind, owner, error}`, `InboxStatus {mailboxes, on, digest_at, interval_s, keep_days, skip, slack, cost_usd}` |
| C5 | `src/inbox.ts` (Task 3), web gửi đúng các dòng này (Task 4) | các lệnh `/inbox` như mục Lệnh ở trên |

## Thứ tự

| Đợt | Task |
|---|---|
| 1 | Task 1 (đăng nhập chung và Google) song song Task 2 (nguồn Gmail và MIME) |
| 2 | Task 3 (một Inbox nhiều hộp, lệnh, status, từ chối bí mật) |
| 3 | Task 4 (thẻ Inbox trên web) |
| 4 | Task 5 (docs, hướng dẫn, rà cuối) |

Mỗi task: viết test trước, chạy thấy đỏ trên code cũ (hoặc nêu vì sao không đỏ được), rồi viết code; báo cáo ở `W/task-<n>-report.md` có mục "Docs notes" cho Task 5.

### Task 1: đăng nhập chung và đăng nhập Google

**Sở hữu:**
- `src/oauth.ts` (mới), `src/graph.ts`, `src/google.ts` (thêm vào C1);
- `tests/graph.clean.test.ts`, `tests/google.test.ts` (mới);
- các test `graph_auth_*` trong `tests/inbox.test.ts`, chỉ khi chữ của chúng phải đổi.

- [ ] Tách `OAuth` sang `oauth.ts` như thiết kế. `GraphAuth` dựng trên nó, hành vi giữ nguyên; test cũ chỉ đổi chữ gợi ý lệnh (`/inbox login outlook`).
- [ ] `GoogleAuth` và `googleGet` trong `google.ts`.
- [ ] Test mới:
  - **Đăng nhập Google**: URL authorize (host, path, mọi tham số ở trên); `redirect_uri` có dạng `http://127.0.0.1:<cổng>`; challenge khớp verifier; thân /token có `client_secret`, `code_verifier`, `redirect_uri`, `grant_type`; trả về `email`; file token được niêm (trên Windows, file không chứa refresh token ở dạng chữ).
  - **Refresh** gửi `client_secret` và `refresh_token`.
  - **Thiếu quyền Gmail**: `scope` của trả lời không có `gmail.readonly` thì bị từ chối kèm lý do, và không có file token.
  - **Redirect lỗi**: `error=access_denied` thì báo `not signed in to Google: access_denied`.
  - **`retire`**: sau đó `token()` báo chưa đăng nhập.
  - **`googleGet`**: gửi token và đọc JSON; 401; 403 thì `error.message` đi nguyên; 404 thì `status` là 404; lỗi mạng là `OSError`.
- [ ] `tests/layers.test.ts` đã có `oauth` (tầng 1) và `google` (tầng 3).

**Xong khi:**
- `npm run check` sạch; Biome sạch trên các file đã đổi;
- các test này qua: `tests/graph.clean.test.ts`, `tests/google.test.ts`, `tests/inbox.test.ts`, `tests/inbox.clean.test.ts`, `tests/layers.test.ts`.

### Task 2: nguồn Gmail và chữ MIME

**Sở hữu:** `src/mime.ts` (mới), `src/mailbox.ts` (thêm `GmailSource` và dạng thư của Gmail), `tests/mime.test.ts` (mới), `tests/gmail.test.ts` (mới).

- [ ] `mime.ts` như thiết kế.
- [ ] `GmailSource` như thiết kế, chỉ đọc qua `get(url)`. Lỗi 404 của `history` nhận ra bằng `GoogleError.status` (C1). Doc đầu `mailbox.ts` nêu thêm nguồn Gmail.
- [ ] Test `mime`:
  - `decodeWords`: B, Q, hai từ liền nhau, chữ thường để nguyên;
  - `htmlText`: thẻ, thực thể, `br`/`p`, bỏ `style`/`script`;
  - `addresses`: tên có ngoặc kép, nhiều địa chỉ;
  - `bytesText`: `windows-1252` hay `iso-8859-1` ra chữ có dấu; charset lạ thì đọc như utf-8.
- [ ] Test `GmailSource`, với `get` giả trả JSON theo URL:
  - **Lần đầu**: gọi profile trước list; list có `labelIds=INBOX` và `q=after:<giây>` đúng 3 ngày; đi qua `pageToken`; mỗi thư `format=full`; mọi trường của `Mail` đúng (subject đã giải mã, to/cc chỉ địa chỉ, `received` UTC, body ưu tiên `text/plain`).
  - **Thân thư**: thư chỉ có HTML ra chữ; `multipart/mixed` có tệp đính kèm thì tệp bị bỏ; charset của phần được dùng.
  - **Có cursor**: `history` có `startHistoryId`, `historyTypes=messageAdded`, `labelId=INBOX`, qua nhiều trang; id trùng chỉ đọc một lần; thư 404 bị bỏ; thư mất nhãn INBOX bị bỏ; cursor mới là `historyId` của trang cuối.
  - **Cursor quá cũ** (404): đọc lại như lần đầu.
  - **`thread`**: `format=full`, bỏ thư nháp.
  - **`events`**: `timeMin`/`timeMax` trong URL; giờ có offset ra UTC `…Z`; sự kiện cả ngày; sự kiện đã huỷ bị bỏ; `summary` trống.

**Xong khi:** `npm run check` sạch; Biome sạch trên các file đã đổi; các test này qua: `tests/mime.test.ts`, `tests/gmail.test.ts`, `tests/mailbox.clean.test.ts`, `tests/inbox.test.ts`, `tests/layers.test.ts`.

### Task 3: một Inbox, nhiều hộp thư

**Sở hữu:**
- `src/inbox.ts`; `src/wire.ts` (C4);
- `src/ui/commands/inbox.ts`; `src/ui/commands/table.ts` (dòng `/inbox` của `COMMANDS`, và `secretRefusal`);
- `src/importer.ts` (câu `inbox.token not copied` thành `run /inbox login outlook again`);
- `src/personas/inbox/SOUL.md`, `src/personas/inbox-desk/SOUL.md` (chủ có thể có hai địa chỉ; danh sách ghi rõ hộp);
- tests: `tests/inbox.test.ts`, `tests/inbox.clean.test.ts`, `tests/inbox.t16.test.ts`, `tests/status.t2.test.ts`, `tests/commands.clean.test.ts`, `tests/helpers.ts`, và mới `tests/inbox.mailboxes.test.ts`.

**Việc:**
- [ ] Cấu hình, đọc file cũ, token, `inbox.db` (cột `box`, hàng cũ, cursor theo hộp), sync theo hộp, lỗi theo hộp, ghi rõ hộp, lịch gộp, `Desk` và MCP, lệnh, status, như thiết kế.
- [ ] `USAGE` và dòng `/inbox` của `COMMANDS` theo lệnh mới. Mô tả: `Outlook and Gmail inbox, summed up, a digest at 09:00 (in Slack too); ask the rest in the Inbox chat`.
- [ ] Chỗ để test thay nguồn: `InboxOptions.sources?: Partial<Record<MailboxKind, MailSource>>` thay `source`. `signIn?: (kind: "outlook" | "gmail", file: string, box: Mailbox) => OAuth` thay chữ ký cũ. Các test cũ dùng chỗ mới.
- [ ] Doc đầu `inbox.ts` nói Outlook và Gmail, và các file trong `<home>`.
- [ ] `secretRefusal` và gợi ý "Fetch now" như thiết kế.

**Test (đỏ trên code cũ):**
- `inbox.json` dạng cũ (`source: "graph"` và `source: "mock"`) đọc thành `mailboxes` và được ghi lại; `inbox.token` đổi tên thành `outlook.token`.
- DB cũ (bảng không có `box`, có một hàng và khoá `cursor`): hàng thuộc về hộp của cấu hình, và cursor được dùng lại cho hộp đó.
- Hai hộp (`sources` giả cho outlook và gmail) trong một lần sync:
  - thư của cả hai được lưu với `box` của nó;
  - danh sách và ghi chú có ` · Outlook` / ` · Gmail`;
  - model nhận dòng `Mailbox:`, và `Mailbox owner:` có hai địa chỉ;
  - `#n` dùng chung.
- Một hộp lỗi:
  - thư của hộp kia vẫn được lưu và tóm tắt;
  - ghi chú `inbox: could not fetch Gmail: …` chỉ một lần cho cùng lý do;
  - `inbox_list` và `/inbox` có dòng `(could not fetch Gmail: …)`;
  - bản tổng hợp vẫn ra đúng giờ, có dòng đó.
- Lệnh:
  - `outlook`, `gmail` thêm hộp; thay một hộp chỉ xoá thư của hộp đó; `mock` bỏ mọi hộp khác; thêm hộp thật thì bỏ mock;
  - `login gmail`; `login` trơn khi có một hộp thật, và khi có hai hộp;
  - `remove`; `setup …` nhận USAGE;
  - hộp đổi trong lúc đăng nhập Google thì không ghi gì.
- `Desk`:
  - có `mcp`, `inbox_read` một thư Gmail không gọi server (server giả ở `tests/mailbox_server.ts` không nhận lời gọi nào);
  - lịch gộp và xếp theo giờ, có tên hộp; một lịch lỗi thì có dòng `<Hộp> calendar: not available`.
- Status: có `mailboxes`, không có `client_secret`.
- `secretRefusal`: `/inbox gmail a b` và `GOCSPX-` qua `editor` và `app` bị từ chối; qua `web` thì không.
- Gợi ý "Fetch now" có sau `/inbox login gmail` đã đăng nhập, và không có sau USAGE.

**Xong khi:**
- `npm run check` sạch;
- Biome sạch trên các file đã đổi;
- mọi `tests/*.test.ts` có nhắc tới `inbox`, `mailbox`, `Inbox`, `secretRefusal` hay `layers` đều qua.

`npm run build` trong `web/` được phép hỏng ở `Connections.tsx` cho tới Task 4.

### Task 4: thẻ Inbox trên web

**Sở hữu:** `web/src/Connections.tsx`, `web/src/app.css` (chỉ khi cần), ảnh ở `W/refs/task-4-*.png`.

- [ ] Thẻ Inbox như thiết kế, dùng `InboxStatus` (C4) và gửi đúng lệnh C5 qua `POST /api/inbox`.
- [ ] Giữ quy tắc web: không tím; vàng chỉ cho phía người; phiếu cổng là thứ duy nhất in đậm. Các nút `primary` theo đúng cách thẻ đang dùng.
- [ ] Xem trên trình duyệt, cả theme tối và sáng, với một server tạm có `LUXEBOTS_HOME=D:/tmp/<tên>` trên một cổng trống: thẻ khi chưa có hộp, với mock, với Outlook và Gmail đã thêm (chưa đăng nhập), xác nhận Remove. Dừng server và xoá thư mục khi xong.

**Xong khi:** `npm run build` trong `web/` qua; `tests/web_*.test.ts` qua; Biome sạch trên các file đã đổi.

### Task 5: docs, hướng dẫn, rà cuối

**Sở hữu:**
- `docs/architecture/inbox.md`, `core.md`, `web-ui.md`, `vscode.md`, `chat-apps.md` (nếu có nhắc tới việc từ chối bí mật);
- `docs/guide.html`;
- `CLAUDE.md`.

- [ ] `inbox.md`:
  - tên và đoạn mở đầu nói Outlook và Gmail;
  - các mục Sync, Nguồn (`GmailSource`, `GoogleAuth`, `oauth.ts`, `mime.ts`), `inbox.json` mới và cách đọc file cũ, lỗi theo hộp, lịch gộp, MCP chỉ cho Outlook, Lệnh, API;
  - mục "Phụ thuộc và kiểm chứng": Gmail và Google thật chưa chạy thử.
- [ ] `core.md`:
  - dòng `mailbox.ts` và các module mới;
  - importer (`outlook.token`; dạng `inbox.json` cũ được đọc);
  - danh sách "Quyết định cố ý đổi hành vi so với hrstcrew": Gmail, `/inbox outlook` thay `setup`, lỗi theo hộp, bản tổng hợp vẫn ra khi một hộp lỗi;
  - dòng chỉ mục `inbox.md`.
- [ ] `web-ui.md` (thẻ Inbox) và `vscode.md` (từ chối Google client secret).
- [ ] `guide.html`:
  - mục hộp thư: Outlook và Gmail, các bước lấy client Gmail, lệnh;
  - dòng `/inbox` trong bảng lệnh;
  - dòng Connections;
  - giới hạn: Gmail và Outlook thật chưa chạy thử.
- [ ] `CLAUDE.md` (tiếng Anh): dòng `graph.ts`, `mailbox.ts`, `inbox.ts`, các dòng mới `oauth.ts`, `google.ts`, `mime.ts`, dòng thứ tự tầng.
- [ ] Rà: grep `setup <client-id>`, `/inbox setup`, `Outlook inbox`, `inbox.token`, `source: "graph"`, `.source ===` trong `src`, `web/src`, `tests`, `docs`; mọi câu còn lại đều đúng với code.

**Xong khi:** `npm run check` sạch; Biome sạch trên toàn repo; `npm run build` trong `web/` qua; `tests/layers.test.ts` qua; docs khớp với code.

## Global constraints

- **Hành vi** giữ nguyên, trừ những gì plan này nói là đổi. Mọi test hiện có phải xanh. Chỉ đổi assert khi task đổi hành vi hoặc đổi một API nội bộ mà test gọi; không bao giờ nới lỏng assert chỉ để test qua.
- **Tên test** viết `test_<câu>` bằng tiếng Anh, có dấu gạch dưới, như các test hiện có.
- **Không thêm gói** npm, không `npm install`, không `npx` gói lạ (`npx --no-install biome` thì được).
- **Sửa file** chỉ bằng tool edit/write. Không đổi trạng thái git (không add, commit, stash, reset, checkout, restore).
- **Server của chủ** (cổng 8765/8766), `.luxebots/` của chủ, `.hrstcrew/` của hrstcrew: không đụng. Không restart server nào của chủ.
- **Server tạm**: chỉ với `LUXEBOTS_HOME=D:/tmp/<tên>` trên cổng trống; dừng nó và xoá thư mục khi xong. Thư mục `workspaces/` rỗng mà server tạo trong repo thì `rmdir`.
- **File tạm** chỉ để dưới `D:/tmp/<tên>/`, và xoá trước khi báo cáo.
- **Không chạy** `pkill` hay `kill` theo mẫu: chúng giết test của các agent khác.
- **File của task khác**: chỉ sửa file mình sở hữu, cộng các chỗ gọi tới API mình đổi. Nếu test của task khác hỏng vì thay đổi của mình, chỉ sửa đúng các assert đó và ghi vào báo cáo.
- **Ngôn ngữ**: code, comment và chữ trong UI viết tiếng Anh; `docs/` viết tiếng Việt có dấu, trừ `CLAUDE.md` (tiếng Anh). Tên sản phẩm không bao giờ có chữ "Claude".
- **Web**: không màu tím; vàng chỉ cho phía người; phiếu cổng là thứ duy nhất in đậm.
- **Kiểm trước khi báo cáo**:
  - `npm run check`;
  - `npx --no-install biome check <các file đã sửa>`;
  - `node --test --import ./tests/setup.ts tests/<file>.test.ts` cho mỗi file test có import module mình đổi;
  - nếu sửa web: `npm run build` trong `web/`, và `tests/web_*.test.ts`.
  - `npm test` toàn bộ là việc của controller.
