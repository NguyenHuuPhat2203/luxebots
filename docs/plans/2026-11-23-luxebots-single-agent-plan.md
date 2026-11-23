# Một agent làm trung tâm: thiết kế và plan

Ngày: 2026-11-23. Repo: luxebots (`D:/Side_Projects/luxebots`), gốc `dd85c0e` (công tắc quy trình feature). hrstcrew đang đóng băng, không đụng tới.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

## Ý định của chủ repo

1. **Quy trình feature** (spec, plan, code, QA/review, người ký ở cổng) là một quy chuẩn kiểu SDLC, bật tắt được bằng `/settings flows on|off`, mặc định tắt. Đã làm ở Task 1.
2. **Approve, reject, steer, stats không được gắn vào feature.** Chúng là công cụ chung cho mọi việc agent làm, kể cả khi chỉ có một developer. Gắn chúng vào feature là sai từ gốc.
3. **Approve/Reject có cả hai nghĩa:**
   - **duyệt thay đổi:** người giữ hoặc trả lại những gì developer đã sửa từ lần duyệt trước;
   - **duyệt tool trước khi chạy:** như approval mode của omp.
4. **Phiếu duyệt thay đổi** hiện theo luật cổng change của repo, giống quy trình SDLC. Developer không phải dừng chờ phiếu.
5. **Steer** là hàng tin người dùng gửi vào lượt đang chạy, giống steering của omp. Báo cáo `/steer` hiện tại đổi tên.
6. **`/stats`** đếm mọi việc, không chỉ feature.

## Thiết kế

### 1. Phiếu chung (ask)

Một phiếu là `(kênh, key)`. Kênh là feature id hoặc chat id, như quy ước `feature_id` hiện có. Key là thứ câu trả lời nhắm tới, duy nhất trong kênh.

| kind | Ai tạo | Key | Ai trả lời | Ghi log |
|---|---|---|---|---|
| `gate` | máy trạng thái của feature (`ask_human`) | `<gate>:<task_id hoặc rỗng>` | `Orchestrator.decide` (chỉ khi quy trình bật) | có, như hiện nay |
| `change` | lượt developer để lại thay đổi chưa duyệt | `change:<id>` | `Changes` (mục 2) | có |
| `tool` | `canUseTool` của Claude khi chế độ duyệt hỏi | `tool:<call id>` | `Approvals` (mục 3) | không: chỉ sống trong một lượt, khởi động lại là mất |

- **Wire:**
  - tin `ask` thêm `kind` và `key`;
  - tin `decision` thêm `key` để mọi kênh gỡ đúng phiếu;
  - log cũ thiếu `kind` thì đọc là `gate`, thiếu `key` thì dựng từ `gate` và `task_id`.
- **`HumanChannel`** thêm hai hàm mặc định không làm gì, cho phiếu không phải cổng:
  - `slip(chat, kind, key, text, data)`;
  - `settle(chat, key, approved | null)`.
- **Phễu trả lời duy nhất** `src/ui/asks.ts`: `answer(project, kênh, key, {approved, reason?, output?, scope?})`. `gate` đi vào `orch.decide`, `change` và `tool` đi vào lobby. Mọi lối trả lời đều qua phễu này: route web, `/approve` `/reject`, nút trong chat app, picker của VS Code.
- **Route:**
  - `GET /api/asks`: mọi phiếu đang sống trong project (change và tool của lobby; gate của feature khi quy trình bật);
  - `POST /api/asks/answer` với `{channel, key, approved, reason?, output?, scope?}`, trả `{note}` hoặc 409 khi không còn chờ.
  - `POST /api/features/<id>/decide` giữ nguyên cho gate.
- **`/approve [<id>]`, `/reject [<id>] <lý do>` không kèm id:** ưu tiên phiếu tool của chat, rồi phiếu change của chat, rồi cổng duy nhất đang chờ của feature thuộc chat.
- **Hai kênh cùng trả lời một phiếu:** câu trả lời đầu thắng; câu sau nhận "không còn chờ".

### 2. Duyệt thay đổi của developer

- **Record `ChatChange`:** một hàng trong bảng `changes` của project, đặt trong `events.db` hoặc một file cạnh nó. Hàng gồm:
  - id, chat, trạng thái (`open`, `approved`, `rejected`, `auto`), ai duyệt (`human`, `checks`), lý do;
  - giờ mở và giờ đóng;
  - file (thêm/bớt dòng), `held`, `hints`;
  - các vòng check (tên và kết quả), số vòng, chi phí, số lượt.
- **Mở:** ở lần ghi file đầu tiên kể từ lần duyệt trước. `DeveloperAgent` nhận `beforeWrite`, ghi vào một `Undo` riêng của thay đổi đó, đặt ở `projectDir/undo/chat-<slug(chat)>/<id>/`. Lượt không ghi gì thì không mở. Các lượt sau, trước khi có quyết định, cộng dồn vào cùng thay đổi.
- **Gom:** mọi lần `keep` (cả subagent ghi), mỗi vòng check của lobby, chi phí của mỗi `dev.run` (hiện đang bị bỏ), lượt bắt đầu và kết thúc.
- **Khi lượt kết thúc** (xong, dừng hay lỗi) mà còn thay đổi mở, áp luật cổng change của feature bằng chung một hàm thuần, tách ra từ `onChangeDone` (`state.ts`). Tự duyệt (`by: checks`) khi đủ cả các điều kiện:
  - repo bật `auto_approve_change`;
  - check có khai báo và vòng cuối xanh, chạy sau lần ghi cuối;
  - không có gì bị giữ (`[change_gate]` và `signals`);
  - không sửa `checks.toml`.

  Thiếu một điều kiện thì phiếu `change` hiện ra. Developer không dừng.
- **Approve:** đóng thay đổi (`by: human`), bỏ snapshot.
- **Reject kèm lý do:**
  1. Trả file về như trước (`Undo.restore`). File bị sửa lại sau lần seal cuối thì nêu tên, không ghi đè.
  2. Đóng thay đổi là `rejected`.
  3. Mở một lượt developer: "Người đã trả lại thay đổi: <lý do>. File đã được trả về: <file>. Làm lại theo ý đó."
- **Khởi động lại:** thay đổi `open` nạp lại từ DB, phiếu của nó hiện lại.
- **Giới hạn ghi rõ trong docs:**
  - file do Bash sửa và file ngoài repo không nằm trong snapshot, nên Reject không trả lại được;
  - hai chat cùng sửa một repo có thay đổi riêng, và Reject chỉ nêu file đã bị sửa lại.

### 3. Duyệt tool trước khi chạy

- **Cài đặt:** `/settings approval yolo|write|always-ask`, lưu trong settings, có ô chọn trong tab Models.

  | Chế độ | Tự cho chạy | Hỏi người |
  |---|---|---|
  | `yolo` (mặc định, như omp) | mọi tool | không hỏi |
  | `write` | đọc, ghi | `exec` |
  | `always-ask` | đọc | ghi, `exec` |

- **Bậc của tool:**
  - `exec`: Bash, KillShell (tên cũ KillBash), Agent/Task (sinh subagent);
  - ghi: Edit, Write, MultiEdit, NotebookEdit;
  - còn lại là đọc;
  - tool của harness (`mcp__luxebots__*`) không bị hỏi.
- **SDK:**
  - `BrainRequest` thêm `can_use_tool` (một hàm, như `before_write`, để giữ đúng tầng) và `approval`;
  - `claude.ts` bỏ các bậc phải hỏi ra khỏi `allowedTools`; `permissionMode` là `default` khi `always-ask` (để Edit cũng phải hỏi), `acceptEdits` khi `write`;
  - `canUseTool` gọi hàm của lobby;
  - lệnh có `agentID` (do subagent gọi) được cho chạy, như omp: việc sinh subagent đã được hỏi.
- **Chỉ áp cho developer của chat.** Agent của feature có cổng riêng.
- **Codex:** không hỗ trợ, nên ghi vào dòng "Unavailable on this engine" như các tùy chọn khác.
- **`Approvals`** (lobby):
  - mỗi chat có các lệnh đang chờ, mỗi lệnh là một phiếu `tool:<id>`;
  - lựa chọn "Approve <tool> cho chat này" được nhớ trong RAM tới `/new`, `/clear` hay khi khởi động lại;
  - Stop từ chối mọi lệnh đang chờ;
  - người gửi một tin vào chat khi còn lệnh chờ thì các lệnh đó bị từ chối với lời nhắn "người gửi tin thay vào đó: <tin>", rồi tin ấy steer lượt đang chạy (như "Deny and send message" của omp);
  - không có hạn giờ chờ.

### 4. Steering như omp

- **Server:**
  - `POST /api/lobby` thêm `kind: "steer" | "follow_up"` (mặc định `steer`) và `id` do client đặt. `steer` đưa vào lượt đang chạy (`tell`, có ảnh); không có lượt chạy thì thành lượt mới. `follow_up` luôn là lượt mới, chạy sau lượt hiện tại nhờ khoá của chat.
  - **Tín hiệu đã tới agent:** `claude.ts` đặt `uuid` cho mỗi tin steer. Tin assistant có `user_message_uuids` thì báo `on_delivered(id)`, kênh phát tin live `delivered {feature_id: chat, id}`.
  - `POST /api/lobby/withdraw {chat, id}` rút một tin steer chưa tới agent, trả `{removed}`.
  - `POST /api/lobby/stop` trả thêm `back: {id, text}[]`, là các tin steer chưa tới agent.
- **`/steer <text>`:** steer lượt đang chạy; không có lượt chạy thì mở lượt mới.
- **Web:**

  | Phím | Khi nào | Tác dụng |
  |---|---|---|
  | Enter | agent đang làm | đưa tin vào hàng steering; thẻ "đang chờ agent" mất khi có `delivered` |
  | Ctrl+Enter, Ctrl+Q | agent đang làm | xếp follow-up, mỗi lần lượt xong gửi một tin |
  | Alt+Up, Shift+Up | có tin đang chờ | đưa tin chờ cuối về ô soạn (tin steer thì rút khỏi server trước) |
  | Esc | agent đang làm | dừng lượt, trả mọi tin chưa tới (steer và follow-up) về ô soạn |

- **Chat app:** giữ như cũ, vì tin gửi lúc lượt đang chạy vốn đã steer.
- **VS Code:** giữ như cũ.

### 5. `/retro` và `/stats`

- **`/retro`:**
  - báo cáo `/steer` cũ đổi tên thành `/retro`, áp đề xuất bằng `/retro apply <n>`; module `src/retro.ts`, class `Retro`;
  - đọc cả thay đổi của chat (lý do bị trả lại, check hỏng) lẫn feature.
- **`/stats`** thêm phần "Thay đổi":
  - số thay đổi, duyệt bởi check hay bởi người, bị trả lại;
  - tỉ lệ duyệt ngay lần đầu, check hay hỏng;
  - chi phí mỗi thay đổi được duyệt, theo tuần.

  Phần feature giữ nguyên khi có feature.

### Mặc định tôi chọn (anh đổi được)

- **Chế độ approval** mặc định `yolo`, như omp. Muốn bị hỏi thì đặt `/settings approval write`.
- **Tự duyệt thay đổi** cần `auto_approve_change = true` trong `.luxebots/checks.toml`, như cổng change của feature. Thiếu thì mọi thay đổi có phiếu; developer vẫn chạy tiếp.
- **Phiếu tool** không ghi log và mất khi khởi động lại.
- **Follow-up** gửi từng tin một. Steer gửi ngay, không có chế độ gom.

## Thứ tự

| Đợt | Task | Chạy song song |
|---|---|---|
| 0 | 1: công tắc quy trình (xong: `dd85c0e`, đang sửa theo review) | |
| 1 | 2: phiếu chung và duyệt thay đổi (server) | |
| 2 | 3: duyệt tool (server), 5: `/retro` và `/stats` | có |
| 3 | 4: steering (server) | |
| 4 | 6: web, 7: chat app và VS Code | có |
| 5 | 8: docs và rà cuối | |

## File thuộc task nào

| Task | Sở hữu |
|---|---|
| 2 | `src/wire.ts` (ask, decision, phiếu), `src/orchestrator/ports.ts`, `src/orchestrator/state.ts` (tách luật), `src/flow.ts`, `src/changes.ts` (mới), `src/lobby.ts`, `src/ui/project.ts`, `src/ui/asks.ts` (mới), route mới cho asks, `src/ui/commands/features.ts`, `src/home.ts` nếu cần, `tests/layers.test.ts` |
| 3 | `src/settings.ts`, `src/ui/commands/setup.ts`, `src/domain.ts` (`BrainRequest`), `src/claude.ts`, `src/codex.ts`, `src/agents.ts`, `src/approvals.ts` (mới), `src/lobby.ts`, `src/ui/routes/chat.ts`, `src/wire.ts` (`SettingsStatus`) |
| 4 | `src/domain.ts`, `src/claude.ts`, `src/lobby.ts`, `src/ui/routes/chat.ts`, `src/ui/project.ts`, `src/wire.ts` (`delivered`), lệnh `/steer <text>` |
| 5 | `src/steer.ts` → `src/retro.ts`, `src/stats.ts`, `src/ui/commands/steer.ts` → `retro.ts`, `src/ui/commands/table.ts`, `src/ui/commands/index.ts`, `src/ui/routes/settings.ts`, `web/src/Scorecard.tsx`, một dòng trong `web/src/App.tsx`, `src/wire.ts` (`Scorecard`) |
| 6 | `web/src/**` |
| 7 | `src/ui/chat_bridge.ts`, `src/ui/{telegram,discord,slack}_chat.ts`, `src/ui/editor_gates.ts`, `src/ui/editor_chat.ts`, `src/ui/lines.ts` |
| 8 | `CLAUDE.md`, `docs/architecture/*.md` (rà chéo) |

Mỗi task sửa doc của phần hành vi nó đổi (`docs/architecture/`, tiếng Việt có dấu). Task 8 chỉ rà chéo.

## Global constraints

- **Ràng buộc chung:**
  - Hành vi giữ nguyên, trừ thứ task hoặc mục "Mặc định tôi chọn" nói là đổi.
  - Quy trình feature bật thì mọi thứ của feature chạy như trước `dd85c0e`.
  - Test cũ phải xanh. Chỉ đổi assert khi task đổi hành vi hoặc đổi API nội bộ mà test gọi; không nới assert cho dễ qua.
- **Test mới:**
  - kiểm hành vi, đỏ trên code cũ; báo cáo ghi bằng chứng RED;
  - dùng `FakeBrain` hay seam `QueryFn` của `claude.ts`, không mạng;
  - tên theo kiểu `test_<câu mô tả>`.
- **Code:**
  - TypeScript 7 chạy thẳng trên Node 24: không parameter property, không enum;
  - mọi file LF;
  - không thêm thư viện;
  - tầng theo `tests/layers.test.ts`: module mới phải vào `LAYERS`.
- **Web:** không tím; vàng chỉ cho phía người; phiếu cổng là thứ in đậm duy nhất.
- **Quy tắc làm việc:**
  - Chỉ sửa file bằng edit tool, file mới bằng write tool; không sed, không heredoc.
  - Không đổi trạng thái git.
  - Không đụng `.luxebots/`, server cổng 8765/8766, hay hrstcrew.
  - File tạm chỉ ở `D:/tmp/<tên task>/`, xoá trước khi trả lời.
- **Trước khi báo cáo:**
  - `npm run check`, Biome trên file đã sửa, và test của file đã đụng đều sạch;
  - sửa web thì chạy thêm `npm run build` trong `web/` và `tests/web_*.test.ts`;
  - `npm test` toàn bộ là việc của controller.
- **Báo cáo** ở `.superpowers/sdd/2026-11-23-luxebots-single-agent-plan/task-N-report.md`, gồm file đã đổi, bằng chứng RED, quyết định, mối lo, và "Docs đã sửa".

### Task 2: phiếu chung và duyệt thay đổi của developer (server)

**Nguồn:** thiết kế mục 1 và 2. Bản đồ: `.superpowers/sdd/2026-11-23-luxebots-single-agent-plan/research/slips.md`, `.../research/changes.md`.

- [ ] **Wire và cổng:**
  - `ask` và `decision` có `kind` và `key`, đọc được log cũ;
  - `HumanChannel.slip/settle`, và `WebHumanChannel` cài hai hàm này (phiếu `tool` không ghi log).
- [ ] Tách luật tự duyệt của cổng change thành một hàm thuần dùng chung cho feature và chat; `state.ts` gọi hàm đó, hành vi feature không đổi.
- [ ] **`src/changes.ts`:**
  - `Changes` mỗi project: record trong DB, `Undo` mỗi thay đổi;
  - mở, gom, đánh giá khi lượt kết thúc, approve, reject (trả file và mở lượt làm lại);
  - nạp lại khi khởi động;
  - danh sách record cho Task 5.
- [ ] **Lobby:**
  - `beforeWrite` cho developer; giữ chi phí của mỗi `dev.run`;
  - mỗi vòng check báo cho `Changes`; lượt kết thúc thì đánh giá;
  - luật "sửa `checks.toml` thì không tự duyệt".
- [ ] **Phễu `src/ui/asks.ts`:**
  - `GET /api/asks`, `POST /api/asks/answer`;
  - `/approve` `/reject` không id theo thứ tự ưu tiên;
  - phiếu `tool` để chỗ cho Task 3 qua chung một kiểu: phễu chỉ gọi hàm của lobby, không có nhánh giả.
- [ ] **Test**, mỗi cái đỏ trên code cũ:
  - mở và cộng dồn;
  - tự duyệt khi đủ điều kiện, phiếu khi thiếu;
  - approve;
  - reject trả file và mở lượt làm lại;
  - nạp lại sau khởi động;
  - phễu với gate (quy trình bật) và change;
  - thứ tự ưu tiên của `/approve`;
  - log cũ thiếu `kind`.
- [ ] **Docs:** `lobby-and-gates.md`, `harness-loop.md`, `orchestrator.md` (kind của phiếu).

### Task 3: duyệt tool trước khi chạy (server)

**Nguồn:** thiết kế mục 3; `omp://approval-mode.md` cho cách omp làm.

- [ ] **Cài đặt:**
  - `Settings.approval()`, `setApproval()`, mặc định `yolo`;
  - `/settings approval <mode>`, `describe()` và `settingsStatus` có chế độ.
- [ ] **Brain:**
  - `BrainRequest.can_use_tool` và `approval`;
  - `claude.ts` thu hẹp `allowedTools` theo chế độ, chọn `permissionMode`, nối `canUseTool`, cho qua lệnh có `agentID`;
  - `codex.ts` nêu "Unavailable on this engine".
- [ ] **`src/approvals.ts` và lobby:**
  - lệnh chờ là phiếu `tool:<id>` qua `HumanChannel.slip`;
  - trả lời qua phễu của Task 2: Approve, Approve <tool> cho chat này, Deny kèm lời nhắn;
  - Stop từ chối lệnh chờ; `/new` và `/clear` quên quyền đã cho;
  - tin của người lúc có lệnh chờ thì từ chối các lệnh đó, rồi steer bằng tin ấy (route `POST /api/lobby`; chat app làm ở Task 7).
- [ ] **Test**, mỗi cái đỏ trên code cũ:
  - mỗi chế độ hỏi đúng bậc;
  - `yolo` không đổi gì;
  - subagent được cho qua;
  - quyền "cho chat này";
  - từ chối có lời nhắn;
  - tin của người khi có lệnh chờ;
  - Stop;
  - option dựng cho SDK qua seam `QueryFn`.
- [ ] **Docs:** `agents.md` (chế độ approval), `auth-and-settings.md` (`/settings approval`).

### Task 4: steering như omp (server)

**Nguồn:** thiết kế mục 4. Bản đồ: `.../research/queue.md`.

- [ ] `POST /api/lobby` có `kind` và `id`; `follow_up` luôn là lượt mới; `steer` có ảnh.
- [ ] **Tín hiệu tới agent:**
  - `follow_ups` mang `id` (và ảnh);
  - `claude.ts` đặt `uuid` và đọc `user_message_uuids`, gọi `on_delivered`;
  - kênh phát `delivered`.

  Trước khi dựa vào field nào, kiểm tra nó có trong `sdk.d.ts` của bản đang cài.
- [ ] `POST /api/lobby/withdraw`, `POST /api/lobby/stop` trả `back`; tin steer chưa tới agent không bị mất khi lượt bị dừng.
- [ ] `/steer <text>`: dòng trong bảng lệnh do task này thêm, sau khi Task 5 đã đổi tên báo cáo.
- [ ] **Test**, mỗi cái đỏ trên code cũ:
  - follow-up thành lượt mới;
  - steer vào lượt đang chạy;
  - `delivered` khi assistant báo uuid (qua `QueryFn` giả);
  - withdraw;
  - stop trả `back`;
  - `/steer <text>`.
- [ ] **Docs:** `agents.md` mục "Lái khi đang làm", `web-ui.md` phần API.

### Task 5: `/retro` và `/stats` đếm mọi việc

**Nguồn:** thiết kế mục 5; record `ChatChange` của Task 2.

- [ ] **Đổi tên:**
  - `steer.ts` → `retro.ts` (`Retro`);
  - lệnh `/retro`, `/retro apply <n>`;
  - tab Scorecard gửi `/retro`;
  - route settings và bảng lệnh;
  - sửa `CLAUDE.md`, `tests/layers.test.ts`.
- [ ] **Báo cáo đọc thêm thay đổi của chat:** lý do bị trả lại, tên check hỏng.
- [ ] **`/stats`:** phần "Thay đổi" (`compute`, `render`, kiểu `Scorecard` trên wire); phần feature giữ nguyên.
- [ ] **Test**, mỗi cái đỏ trên code cũ:
  - `/retro` có bằng chứng từ chat;
  - `/stats` đếm thay đổi đã duyệt, bị trả lại, chi phí;
  - không có feature thì vẫn có số.
- [ ] **Docs:** `harness-loop.md` (báo cáo, scorecard), `web-ui.md` (Scorecard).

### Task 6: web

**Nguồn:** thiết kế mục 1, 3, 4; code server của Task 2-5.

- [ ] **Phiếu:**
  - phiếu của chat lấy từ `GET /api/asks` (gate, change, tool) thay cho việc ghép `features.waiting`;
  - `AskCard` theo kind:
    - change: danh sách file +/-, điều bị giữ, trạng thái check, Approve, Reject kèm lý do;
    - tool: tên tool và chi tiết một dòng, Approve, Approve <tool> cho chat này, Deny;
  - trả lời qua `POST /api/asks/answer`;
  - chuông có một hàng cho mỗi phiếu;
  - office theo `key`.
- [ ] **Phím khi có lệnh chờ duyệt** (như omp): ô soạn trống thì Ctrl+Enter duyệt, Esc từ chối; Enter có chữ là "Deny and send message".
- [ ] **Ô soạn và hàng chờ:**
  - Enter là steer (thẻ chờ tới khi có `delivered`);
  - Ctrl+Enter, Ctrl+Q là follow-up;
  - Alt+Up, Shift+Up đưa tin về ô soạn (steer thì `withdraw` trước);
  - Esc dừng và trả tin;
  - ảnh steer được;
  - bảng phím tắt.
- [ ] Tab Models có ô chọn chế độ approval (gửi `/settings approval <mode>`).
- [ ] **Test thuần** cho phần logic (feed, dock, compose); thử trên trình duyệt với server tạm, cả hai theme.
- [ ] **Docs:** `web-ui.md`, `office.md` nếu đổi.

### Task 7: chat app và VS Code

**Nguồn:** thiết kế mục 1, 3; phễu của Task 2, `Approvals` của Task 3.

- [ ] **Phiếu theo `key` và `kind`:**
  - phiếu tool có nút Approve, Approve <tool> cho chat này, Deny;
  - phiếu change có Approve, Reject (lý do qua reply hoặc modal như cổng);
  - trả lời qua phễu.
- [ ] Tin của người lúc có lệnh chờ: từ chối các lệnh đó, rồi steer.
- [ ] **VS Code:** picker đọc câu trả lời theo `key`, có lựa chọn cho tool và change; tin gõ lúc có lệnh chờ thì làm như trên.
- [ ] **Test** cho mỗi app và editor, đỏ trên code cũ.
- [ ] **Docs:** `chat-apps.md`, `vscode.md`.

### Task 8: docs và rà cuối

- [ ] `CLAUDE.md`: dòng cho `changes.ts`, `approvals.ts`, `retro.ts`, `ui/asks.ts`.
- [ ] `core.md` mục "Quyết định cố ý đổi hành vi so với hrstcrew": phiếu chung, duyệt thay đổi của chat, chế độ approval, steering như omp, `/retro`, `/stats` đếm thay đổi.
- [ ] Rà chéo các doc với code; rà code chết (hàm, kiểu, class CSS) mà plan để lại.
- [ ] `npm run check`, Biome toàn repo, `npm run build`, test web đều sạch.
