# Việc còn lại sau đợt dọn tên và logic (nhóm A–D)

Ngày: 2026-11-24. Nhánh `main`, chưa commit. Sau đợt dọn: `npm run check` và `npm run lint` sạch, `npm test` 1328 qua / 0 hỏng / 1 bỏ qua, `web` build được.
Bảng đổi tên của đợt dọn nằm trong các file `docs/architecture/`. File này chỉ ghi phần **chưa làm**, hoặc mới sửa tên và doc mà logic còn nguyên.

## 1. Mới sửa tên hoặc doc, logic giữ nguyên

| Việc | Ở đâu | Đã làm | Còn lại |
|---|---|---|---|
| Hỏi duyệt cho tool của editor | `src/brains/claude.ts` (`lentWriters`, `permit`), `needsApproval` trong `src/core/domain.ts` | Đã bịt: ở `always-ask`, tool cho mượn có ghi file (`HarnessTool.writes`) thành phiếu `tool` trước khi ghi. Có test ở mức `ClaudeBrain.options` và `Approvals` | Chưa chạy trong VS Code thật: cần thử một lần sửa file ở `always-ask` (phiếu hiện trong hộp chọn, Approve thì file được ghi). Terminal của editor vẫn để VS Code hỏi |
| Một file `events.db` cho ba store | `src/ui/project.ts` (`STATE_DB`): `UiLog`, `EventStore`, `Changes` | Thêm hằng và chú thích | Tách file cần migration; bản cũ và `Projects.current` đọc file này |
| Memory của company server nằm ngoài thư mục user | header `src/core/home.ts` | Ghi rõ layout | Chưa dời thư mục |
| Bước staging và deploy không làm gì | `BringUpStaging`, `Deploy` trong `src/orchestrator/` | Sửa lời (không còn "deployed to prod"), ghi là chỗ chờ | State và action còn đó để event log cũ replay được |
| Role `devops-engineer` thật ra là security reviewer | `src/core/domain.ts` (`Role`) | Sửa doc | Tên role giữ nguyên (nằm trong `settings.json`, persona, event log) |
| Developer của chat chạy dưới `Role.SOFTWARE_ENGINEER` | `src/agents/agents.ts` (`DeveloperAgent`) | Ghi là chủ ý | Nhãn trace, `/settings` và session vẫn dùng chung với coder của flow |
| `classify`: doc và chiều của cờ không khớp | `src/chat/lobby.ts:115` | Đổi tên tham số thành `remote` | Chưa soát lại doc với logic |

## 2. Chưa động tới

**Server**
- Chọn provider rải ở ba chỗ: `PREFIX` và `isCodex` trong `src/brains/codex.ts`, `ALIASES` trong `src/core/domain.ts`.
- Chữ "sandbox" dùng nhiều nghĩa (`src/agents/agents.ts`, `src/brains/claude.ts`, `src/brains/codex.ts`, `src/core/domain.ts`).
- Steer được mang sang lượt sau và thẻ follow-up trong queue chạy với `kit` khác nhau.
- `src/core/domain.ts` vẫn chứa `planFromDict`, `describe`, `Toolkit` (không phải dữ liệu thuần của domain).
- Memory vẫn in chữ "waiting …" cho fact đang chờ cổng.

**Mail**
- Cột `seen` của bảng `mail` (`src/mail/inbox.ts`): tên không nói là "lúc đồng bộ".
- Cách đếm của `sync()` và `tick()`, và xử lý lỗi trong `Desk`.

**Chat app và editor**
- Vòng đời Reject khác nhau ở từng app; tên `live`/`draft`.
- Phần gateway trùng nhau giữa Discord và Slack.
- `src/ui/editor/chat.ts:304` gọi `lobby.tell` trực tiếp, không qua `steer()`, vì luồng của nó khác.

**Web**
- Discriminator của `Run`; tên `feed`/`useFeed`; các động từ của pane.
- `Queue.follow` trong `web/src/dock.ts` và `Queue.tsx`; các class CSS `.ask-*`.

## 3. Tên giữ lại có chủ ý

- Chuỗi wire `type: "ask"`: chỉ type, route và tên file thành "slip".
- Lệnh `/delete` và bảng TOML `[change_gate]`: người dùng đã quen.
- Nhóm "Needs you" ở danh sách chat và ở chuông (pane Work đổi thành "Waiting for you").
- Cột SQLite `feature_id` của UI log: khi đọc ra là `channel`.

## 4. Docs chưa kiểm chứng

- `agents.md`: câu "Stop từ VS Code, Telegram, Discord, Slack gọi `Lobby.stop` không có `unread`" chưa đối chiếu với mã.
- `core.md`, `agents.md`: giới hạn "40 lượt" của `DepartmentAgent` chưa đối chiếu với `max_calls`.
- `web-ui.md` (dòng 139, 202): nhắc `Lobby.tell`, chưa đối chiếu.
- `orchestrator.md`: bản phác adapter Slack `{feature_id}|{gate}|{task_id}` giữ nguyên (ở đó `feature_id` đúng là một feature).
- Phần docs do sub-agent sửa chưa được đọc lại từng dòng.

## 5. Chưa thử

- Dữ liệu `.luxebots/` thật: mỗi dạng cũ (UI log, `sessions.json`, `settings.json`, `routines.json`) có một test đọc, nhưng chưa chạy trên dữ liệu thật.
- Chiều ngược: bản mã cũ không đọc được file do bản mới ghi.
