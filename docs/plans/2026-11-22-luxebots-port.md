# luxebots: hrstcrew chuyển sang TypeScript

Ngày: 2026-11-22. Trạng thái: **đã code xong.** 22 task của plan, mỗi task có review riêng, rồi một lần review toàn nhánh và một đợt sửa. 188/188 test của hrstcrew có bản TS cùng tên; chạy thật với haiku (import bản sao dữ liệu thật, một lượt lobby, một feature qua các cổng, một request kiểu VS Code). Những chỗ cố ý khác hrstcrew: mục "Bản port từ hrstcrew" trong `docs/architecture/core.md`.

## Mục tiêu

luxebots là hrstcrew (`D:/Work/hrst-ai-multi-agent-coding`, Python 3.12) viết lại bằng TypeScript trên Node 24, đủ mọi phần và cùng hành vi:
- lõi: flow có cổng, lobby, router, developer, web UI, văn phòng 3D;
- endpoint cho VS Code Copilot Chat, tool chạy trong editor;
- memory graph;
- lệnh kiểm, flow của repo, cổng change, hoàn tác khi Reject, `/steer`, `/stats`;
- routine, Slack, Telegram;
- inbox Outlook;
- Codex cho role chỉ đọc, QA dùng trình duyệt;
- server công ty (`serve`, key riêng từng người).

Trong lúc chuyển, hrstcrew Python đóng băng: chỉ sửa lỗi. Tính năng mới (Discord…) chỉ làm trong luxebots, sau khi chuyển xong.

## Không làm

- Thiết kế lại, thêm tính năng, "tiện thể sửa". Lỗi của bản Python được chuyển y nguyên và ghi lại (`Python-bug:` trong báo cáo), sửa sau khi chuyển xong.
- Discord: sau khi Telegram được xác nhận xong.
- Chạy luxebots và hrstcrew cùng lúc trên cùng dữ liệu (xem Nhập dữ liệu).

## Quyết định (người dùng duyệt 2026-11-22)

- **Runtime:** Node 24 (`D:\Apps\Node24`, 24.16). Node chạy thẳng file `.ts` (bỏ phần kiểu), không có bước build cho server. `tsc --noEmit` chỉ để kiểm kiểu.
- **Gói ngoài, chỉ những gói này**, cài cục bộ trong `luxebots/node_modules` (và `web/node_modules`), `--ignore-scripts`, ghim phiên bản; không `npm install -g`, không `npm link`, không `npx` gói lạ. Gói khác: hỏi người dùng trước, không được phép thì phần đó đóng băng.
  - chạy: `@anthropic-ai/claude-agent-sdk@0.3.330`, `zod@4.6.7`, `@anthropic-ai/sdk@1.12.0`, `@modelcontextprotocol/sdk@1.32.2`, `playwright-core@1.65.1`;
  - dev: `typescript@7.0.2`, `@types/node@24`, `@biomejs/biome@2.6.8`;
  - web: đúng các gói và phiên bản trong `hrstcrew/ui/web/package-lock.json` (`npm ci`).
- **Phần còn lại dùng thứ có sẵn:** `node:http` (server, SSE), `node:sqlite` (có FTS5, đã thử `unicode61 remove_diacritics 2`), `node:test`, `fetch`, `WebSocket`, `child_process`; đăng nhập Microsoft (authorization code với PKCE qua trình duyệt, như `msal`) bằng `node:http` và `fetch` thay `msal`; DPAPI qua PowerShell thay `pywin32`.
- **Chuyển sát bản gốc:** cùng module, cùng tầng, cùng tên khái niệm; quy ước chi tiết ở [2026-11-22-luxebots-porting-rules.md](2026-11-22-luxebots-porting-rules.md).
- **Giữ nguyên tuyệt đối:** schema SQLite, key JSON trên đĩa, payload event, route và body HTTP, message SSE. Web UI không phải sửa logic; dữ liệu của hrstcrew đọc được.
- **Đổi tên:** sản phẩm, CLI, home, biến môi trường, MCP server, cookie, model id trong VS Code: `hrstcrew` thành `luxebots` (bảng ở quy ước chuyển). File repo tự khai (`<repo>/.hrstcrew/checks.toml`) thành `<repo>/.luxebots/checks.toml`; repo chưa có file mới thì đọc file cũ, để repo đang dùng hrstcrew khỏi phải sửa.
- **Dữ liệu:** home riêng `<install>/.luxebots` (đổi bằng `LUXEBOTS_HOME`), lệnh `luxebots import` chép từ `.hrstcrew`.

## Cấu trúc

```
luxebots/
  src/                 = hrstcrew/ (cùng tên file: domain.ts, brain.ts, orchestrator/state.ts, ui/server.ts…)
    aio.ts, compat.ts  mới: thay asyncio (Lock, Queue, Event, sleep, timeout, huỷ) và vài hàm chung (giờ, hash, which…)
    toml.ts            mới: đọc TOML (Python có tomllib, Node không có), đủ cho checks.toml
    personas/          = hrstcrew/personas (file markdown, chép nguyên)
    index.ts           = hrstcrew/__init__.py
    cli.ts             = hrstcrew/ui/__main__.py, thêm lệnh `import`
  web/                 = hrstcrew/ui/web (React, văn phòng 3D); build ra web/dist
  tests/               *.test.ts (node:test), helpers.ts
  docs/architecture/   = docs/architecture của hrstcrew, đường dẫn đổi theo file .ts
  docs/plans/          spec, plan, quy ước chuyển, danh sách test đối chiếu
  CLAUDE.md, package.json, tsconfig.json, biome.json
```

Chạy: `node src/cli.ts [--port 8765]`, `node src/cli.ts serve`, `node src/cli.ts user add <name> [--admin]`, `node src/cli.ts import [<hrstcrew home>]`; `npm run` có tên ngắn cho từng lệnh.

Kiểm: `npm run check` (`tsc --noEmit`), `npm run lint` (`biome check`), `npm test` (`node --test`), trong `web/`: `npm run build`, `node src/office/director.check.ts`.

## Tầng

Như hrstcrew, cộng `aio`, `compat`, `difflib` (tầng 0) và `toml` (tầng 1, vì nó dùng `ValueError` của `compat`). Tầng trong không bao giờ import tầng ngoài; `tests/layers.test.ts` giữ luật này.

```
0: aio, compat, difflib
1: repo, undo, slack, telegram, toml
2: domain, home, settings, users, background, checks, auth
3: brain, sessions, browser, memory
4: codex
5: agents
6: roster, inbox
7: orchestrator
8: lobby, context, routines, steer, stats
9: ui (server, commands, editor_tools, telegram_chat), cli, index
```

## Huỷ một lượt chạy

`asyncio` huỷ được một task; Promise thì không. Thay bằng `AbortSignal`, một quy ước cho mọi module:
- Hàm nào huỷ được thì nhận `signal?: AbortSignal`.
- `Background.spawn(fn)` đưa `fn` một signal và trả `{ promise, abort() }`.
- Huỷ làm code đang chờ ném `AbortError`. Chỗ Python bắt `CancelledError` thì bắt lỗi có `isAbort(e)`, làm việc của nó, rồi ném tiếp.
- `brain` nối signal vào `abortController` của SDK; process con nhận `signal` qua option của `spawn`.

Stop của VS Code, `/stop` và nút Stop của Telegram, giới hạn 20 phút không làm gì và 3 giờ tổng, xoá feature đang chạy: tất cả đi qua đường này.

## SDK agent

Bản TS khác bản Python ở những chỗ đã đối chiếu (bản đối chiếu nằm trong workspace của plan):
- Tool trong process: `tool()` của TS đòi schema Zod, hrstcrew mô tả tool bằng JSON Schema. Dựng MCP server bằng `@modelcontextprotocol/sdk` để đưa thẳng JSON Schema; chạy thật với haiku để kiểm.
- `env` của TS thay hẳn môi trường của process con: tự gộp `process.env`, giữ các biến trống cố ý của `auth`, bỏ `CLAUDECODE`.
- Rate limit và task message có tên trường camelCase: chuyển về đúng tên trường hrstcrew đang ghi.
- Claude Code chạy từ file chạy sẵn đi kèm SDK (`@anthropic-ai/claude-agent-sdk-win32-x64`, CLI 2.1.330), không cần `claude` cài ngoài. `auth` gọi `claude auth …` bằng chính file này.

## Nhập dữ liệu

`luxebots import [<home của hrstcrew>]`, mặc định `D:/Work/hrst-ai-multi-agent-coding/.hrstcrew`. Chỉ đọc bên nguồn.
- Chép: `settings.json`, `agents/`, `users.json`, `anthropic_api_key`, `session_costs.json`, `inbox.json`, `inbox.db` (kho mail của inbox, chụp như `events.db`) và `inbox-mock/` (hộp mail giả), mỗi project dưới `projects/` và `users/<tên>/projects/` của server công ty (`events.db`, `memory.db` chụp bằng `VACUUM INTO` trên kết nối chỉ đọc để vẫn đúng khi hrstcrew đang chạy; `sessions.json`, `links.json`, `routines.json`, `repo.txt`, `memory/`, `undo/`, `shots/`), và `claude/` trừ file credential (transcript để agent nối tiếp cuộc nói chuyện; đăng nhập bằng subscription thì `/login` lại).
- Chép nhưng tắt: `telegram.json` với `on: false` (Telegram chỉ cho một nơi poll một bot).
- Không chép: token Microsoft (`inbox.token`): `/inbox login` lại.
- Đã có `.luxebots` thì từ chối, trừ khi có `--force`.
- In ra những gì đã chép, những gì bỏ, và lời nhắc: chạy cả hai bản cùng lúc thì routine và digest báo hai lần.
- Quay lui: hrstcrew còn nguyên; xoá `.luxebots` rồi import lại.

## Kiểm

- **Đối chiếu test:** 188 hàm test của hrstcrew (trừ `test_workspace_count.py`, không thuộc hrstcrew) đều có bản TS cùng tên trong [2026-11-22-luxebots-test-parity.md](2026-11-22-luxebots-test-parity.md). Test bỏ được chỉ khi điều nó kiểm không còn tồn tại trong TS (ví dụ luật SQLite gắn thread), có ghi lý do.
- **Kiểm chéo dữ liệu:** dùng hrstcrew Python sinh một home mẫu (feature qua các cổng, memory có fact), đặt trong `tests/fixtures`; luxebots import rồi đọc ra đúng trạng thái.
- **Chạy thật với haiku:**
  - GĐ2: `brain` một lượt có tool, hook, MCP;
  - GĐ5: server đầy đủ, một lượt lobby, một feature qua cổng, một request kiểu VS Code;
  - GĐ6: import bản sao dữ liệu thật vào home tạm, mở web UI thấy lịch sử.
- Không đụng server hrstcrew của người dùng; server thử chạy cổng khác với home tạm.

## Rủi ro

- `brain.ts`: hình dạng message và hook của SDK TS khác bản Python. Chạy thật sớm, ở GĐ2.
- Huỷ bằng `AbortSignal`: khác `asyncio`. Test Stop và giới hạn thời gian phải chuyển kỹ.
- Regex: `\w`, `\b` của Python hiểu Unicode, của JS thì không. Tiếng Việt trong memory, router, tìm kiếm.
- TypeScript 7 mới ra. Lỗi thì quay về 5.9: cần người dùng cho phép.
- Khối lượng: khoảng 11.200 dòng code và 5.400 dòng test.
