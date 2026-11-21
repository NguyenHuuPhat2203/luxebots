# Harness core

Phạm vi: lớp lõi để một agent có vai trò chạy được trên não AI qua subscription. Chưa có orchestrator, webhook, repo/PR, staging, deploy — làm ở system design.

## Lớp

```mermaid
classDiagram
    direction LR
    class Brain { <<abstract>> +run(BrainRequest) BrainResult }
    Brain <|-- ClaudeBrain
    Brain <|-- FakeBrain
    Brain <|-- CodexBrain
    Brain <|-- WithCodex : by model

    class SessionStore { <<abstract>> +get/set/clear(channel, role) +roles(channel) +clear_all(channel) }
    SessionStore <|-- InMemorySessionStore
    SessionStore <|-- JsonSessionStore

    class Agent~T~ { <<abstract>> role tools rules output_schema +run(Task) (T, cost) #parse(BrainResult) T }
    Agent <|-- BusinessAnalystAgent : Spec
    Agent <|-- CoderAgent : Changeset (ai-engineer, software-engineer, ui-engineer)
    Agent <|-- ReviewAgent : Report (quality-assurance, devops-engineer)
    Agent <|-- TechLeadAgent : Plan (run) / text (chat)
    Agent <|-- DeveloperAgent : text
    Agent <|-- ConversationalistAgent : Route
    Agent o-- Brain
    Agent o-- SessionStore

    class Orchestrator { +handle(Event) +start_feature() +delete(fid) }
    class Lobby { +say(text) }
    class Context { +new/clear/compact(channel) }
    Lobby --> DeveloperAgent : every message
```

- `hrstcrew/domain.py`: Value objects: `Role` (7: lead, ba, ai, se, ui, qa, devops), `Task`, `BrainRequest/Result`, `Spec`, `Plan/PlanTask`, `Changeset`, `Bug`, `Report`.
  - Phụ thuộc: không.
- `hrstcrew/brain.py`: `Brain` + `ClaudeBrain` (adapter `claude-agent-sdk`) + `FakeBrain`.
  - Phụ thuộc: domain, home, SDK.
- `hrstcrew/codex.py`: `CodexBrain` (CLI `codex exec --json`, chỉ role đọc) + `WithCodex` (gửi mỗi lượt sang hãng mà model của nó chỉ), xem "Codex" trong [agents.md](agents.md).
  - Phụ thuộc: brain, checks, domain.
- `hrstcrew/sessions.py`: `SessionStore` + JSON / in-memory; key `(channel, role)`, channel = feature id hoặc `""` (lobby).
  - Phụ thuộc: domain.
- `hrstcrew/memory.py`: `Graph` = bộ nhớ của project dưới dạng đồ thị có kiểu trong SQLite (`<project>/memory.db`): fact về feature, file và chủ đề, cùng các tool `recall`, `remember`, `forget` cho agent; orchestrator và lobby nối vào, xem "Bộ nhớ của agent" trong [agents.md](agents.md).
  - Phụ thuộc: domain.
- `hrstcrew/agents.py`: Persona từ file; kind: `BusinessAnalystAgent`, `CoderAgent`, `ReviewAgent`, `TechLeadAgent`, `DeveloperAgent`, `ConversationalistAgent`.
  - `agent(role, …)` factory.
  - `TEAM` (consultant của tech-lead), `CREW` (review/test của developer).
  - Phụ thuộc: brain, sessions, domain.
- `hrstcrew/roster.py`: Agent custom từ file.
  - `.hrstcrew/agents/<name>/*.md` (sorted, nối lại = system prompt, không cắt gọt) + `agent.json` (`{"role": "software-engineer"}` → thay persona role built-in; không `role` → consultant cho tech-lead, `description`/`tools` tuỳ chọn).
  - `Agent.name` = tên folder hoặc role.
  - `/agents` liệt kê.
  - Phụ thuộc: agents.
- `hrstcrew/background.py`: `Background.spawn/wait_idle` — task nền dùng chung.
  - Phụ thuộc: không.
- `hrstcrew/orchestrator/`: **Chỉ flow**: state machine, `EventStore` (events) + `UiLog` (log UI), ports, `Orchestrator.handle/start_feature/delete` — xem `orchestrator.md`.
  - Phụ thuộc: agents.
- `hrstcrew/lobby.py`: `Lobby.say`: cửa duy nhất con người gõ.
  - Mỗi tin qua router (im lặng) → phòng ban: IT → `DeveloperAgent` (writer duy nhất, crew `review`/`test` là subagent), phòng ban custom → session riêng.
  - Mỗi chat một lượt một lúc (`_turns`: lượt sau chờ vì dùng chung session của chat; chat khác chạy song song); tin gõ lúc developer của chat đang làm đi vào lượt đó (`Lobby.tell`, từ web hoặc "Steer with message" của VS Code, xem "Lái khi đang làm" trong [agents.md](agents.md)).
  - Phụ thuộc: orchestrator, agents.
- `hrstcrew/context.py`: `Context.new/clear/compact(channel)`: thao tác lên context window (session Claude), không chạm state/cost.
  - Phụ thuộc: sessions, brain.
- `hrstcrew/ui/commands.py`: Lệnh `/…` → đúng 1 đối tượng: auth / settings / context / orchestrator.delete / log (`/search`) / thư mục bộ nhớ (`/memory`).
  - Phụ thuộc: trên.
- `hrstcrew/ui/server.py`: Routes + SSE hub; `POST /api/lobby` là input duy nhất (`/` → commands, còn lại → lobby).
  - Phụ thuộc: trên.

Quy tắc đặt chỗ: đụng `events`/state → Orchestrator · session id → Context · prompt tự do → Lobby · auth → Auth · chuỗi lệnh → commands.

**Tech-lead = planner.** `TechLeadAgent` chỉ còn chạy trong feature: session `(fid, tech-lead)` (`run`, output `Plan`, có thể hỏi team qua subagent); phòng ban custom dùng `TechLeadAgent.chat` với persona riêng. Model plan: `/settings tech-lead` > model của feature.

**Tên role viết đầy đủ** (2026-11-10):

- `business-analyst`, `ai-engineer`, `software-engineer`, `ui-engineer`, `quality-assurance`, `devops-engineer`, `tech-lead`, `conversationalist`;
- phòng ban mặc định `it-department`;
- session phòng ban custom `department:<name>`.

Đây là định danh thật (enum `Role`, thư mục `personas/`, khoá session/settings, schema plan, web UI).
State cũ dùng tên ngắn không đọc được: xoá `events.db` + `sessions.json` trong `.hrstcrew/projects/*`.

**Một cửa (UI).** Chỉ gõ ở lobby.
Lobby có nhiều **chat** (2026-11-11): mỗi chat là một kênh log + session riêng (`Task.feature_id` = id chat):

- `""` (web mặc định), `web:<hex>`, `vscode:<hex>` (một chat mỗi cuộc hội thoại Copilot).
- Id chat luôn là `""` hoặc có `:`, feature id là 8 hex trần, `UiLog.chats()` dựa vào đó.
- `/clear`, `/new`, `/compact` tác động lên chat đang chọn.
- Feature không còn màn xem riêng; feature nào đang chờ ở cổng vẫn hiện phiếu Approve/Reject (sửa được spec/plan) ở đầu panel.
- Không chat trực tiếp với role.

## Pattern và lý do

| Pattern | Ở đâu | Lý do tồn tại |
| --- | --- | --- |
| Strategy | `Brain` | Research chốt 3 provider khả dĩ (Claude, Codex, Copilot). Đổi provider = thêm 1 class, agents không đổi. |
| Adapter | `ClaudeBrain` | Cô lập `ClaudeAgentOptions`/`ResultMessage` khỏi domain; binary `claude` giữ OAuth, harness không chạm token. |
| Template Method | `Agent.run` | Thuật toán cố định: resume session → hỏi brain → lưu session → parse. Role chỉ khai báo prompt/tool/schema/`parse`. |
| Repository | `SessionStore` | Mỗi `(FEAT-ID, role)` giữ một hội thoại qua nhiều webhook; cần sống qua restart host. |
| Simple factory | `agent(role, …)` | Orchestrator map `Role → Agent` không cần `if/elif`; role là data (`PROMPTS`), kind là class. |

OOP: đóng gói (`Agent` giấu brain/session/budget sau `_`), trừu tượng (`Brain`, `SessionStore`, `Agent`), kế thừa (role agents), đa hình (`Brain.run`, `Agent.parse`).

## Bất biến

- `BrainRequest.tools` vừa **giới hạn** vừa **tự duyệt** tool (`tools=` + `allowed_tools=` trong SDK). Agent đọc-only không bao giờ có `Edit/Write/Bash`.
- Mọi agent có `max_turns` và `max_budget_usd`.
  - `max_turns` là ngân sách mềm theo kiểu omp (2026-11-11, `brain._Budget`): agent chính gọi model đủ số lần đó thì kết quả tool kế tiếp kèm lời nhắc gói lại, một lần (PostToolUse hook; bỏ qua tool của subagent và `StructuredOutput`), và SDK dừng hẳn ở 1,5×.
  - Subagent không spawn subagent (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1`; mặc định Claude Code cho lồng 3 tầng).
  - Chạy thật với haiku: ngân sách 3, yêu cầu đọc 5 file → dừng sau 3 file, báo còn `d.txt`, `e.txt`, không lỗi; với depth 1, subagent còn `Read` nhưng mất `Agent`.
- `session_id` luôn được lưu kể cả khi lỗi, để lần sau tiếp tục thay vì làm lại từ đầu.
- Output của role đi qua `output_schema` (structured output của SDK) → `parse` không regex text.
- `setting_sources=["project"]` cho agent làm việc trên repo (đọc `CLAUDE.md`, `.claude/` của repo), `[]` cho router; không bao giờ nạp settings user của máy host (`CLAUDE_CONFIG_DIR` riêng của hrstcrew).

## Chạy

```bash
.venv/Scripts/python.exe -m pytest -q tests -p no:cacheprovider   # FakeBrain + FakeHumanChannel + FakeInfra
.venv/Scripts/python.exe -m ruff check hrstcrew tests
```

Smoke thật (tốn quota subscription, ~$0.01): `ClaudeBrain().run(BrainRequest(..., output_schema=...))` trả `structured={'passed': True, 'bugs': []}` — đã chạy 2026-11-05 với Claude Code 2.1.318.

## Trace và UI

`Brain.run(request, trace)` phát `TraceEvent(kind=delta|text|tool_use|tool_result|diff|result)` cho từng bước.
`Agent.run(task, trace)` chuyển tiếp; `Orchestrator(on_trace=...)` nhận `(feature_id, role, event)`.
Chỉ để người xem, không dùng cho logic.
`delta` = từng mẩu text khi model đang gõ (`include_partial_messages`), UI gộp vào một dòng live rồi `text` thay thế.
Agent có `output_schema` mặc định không viết text (tool → JSON), nên `agents._NARRATE` bắt mọi role nói 1–2 câu trước mỗi bước — không có nó thì không có gì để stream.

UI chat (`hrstcrew/ui/`): React + TS (Vite) trong `hrstcrew/ui/web/`, build ra `static/dist`, Starlette serve + SSE (`WebHumanChannel` thay Slack; không WebSocket — chỉ cần một chiều server→browser, trả lời là POST).

- `make install` → `make dev` (một terminal: Python :8765 + Vite :5173 hot reload, Ctrl+C tắt cả hai) hoặc `make run` (build + serve :8765); `make test`.
- Biến: `PORT`, `REPO` (mặc định `sessions_dev_test`).
- Dark/light: nút ☀/☾ ở sidebar, nhớ qua `localStorage`, mặc định theo OS.
- Hiệu năng: SSE gom theo `requestAnimationFrame` (một render/frame dù hàng trăm delta), dòng transcript `memo`.
- Transcript: text, `⚙ tool`, `↳ result`, diff màu (từ `structuredPatch` của Edit/Write), `✔ result`, card cổng Approve/Reject.
- Đã chạy thật 2026-11-05 end-to-end, $0.26–0.48/feature.

## Chưa làm

- Adapter Slack (`SlackChannel`) và endpoint nhận interaction — hợp đồng trong `orchestrator.md`.
- Adapter Infra: staging compose, deploy script, `ReleaseSet`.
- Git hosting: clone repo nhóm vào `repos[role]`, mở PR từ `Changeset`.
- MCP tools ngoài: chưa cần; `BrainRequest.functions` (in-process) có sẵn khi cần.
- `CodexBrain`, `CopilotBrain`.

## Chỉ mục chủ đề

Các bullet cũ của mục "Đã có (2026-11-06)" đã tách theo chủ đề, mỗi bullet nằm ở đúng một file.

| File | Nội dung |
| --- | --- |
| [agents.md](agents.md) | Bash, retry và giới hạn thời gian, developer và crew, COMMON.md, router, persona = file, quy tắc chất lượng GĐ1 |
| [harness-loop.md](harness-loop.md) | Lệnh kiểm và flow do repo khai báo, cổng change theo rủi ro và thứ luôn để người xem, Reject là hoàn tác thật, developer ở lobby sửa tới khi xanh, QA thử trên app đang chạy, hồ sơ feature, vòng lái, bảng điểm, routine, `/learn` |
| [lobby-and-gates.md](lobby-and-gates.md) | Flow có cổng từ chat, hộp chọn cổng, gate popup, sửa spec/plan, sự kiện có cấu trúc, vòng đời |
| [vscode.md](vscode.md) | Copilot Chat làm ô chat, Agent mode, tool theo nơi gửi request, ngữ cảnh/ảnh/Stop, lệnh `/` |
| [chat-apps.md](chat-apps.md) | Telegram làm ô chat: cài bot, long polling, draft đang viết, phiếu cổng có nút, digest và báo cáo; Discord làm sau |
| [web-ui.md](web-ui.md) | Design, bố cục, đầu panel, icon, composer, menu lệnh, stream và subagent, lịch sử, chuông |
| [office.md](office.md) | Văn phòng 3D: cảnh và ngoại cảnh, director, trạng thái từng role, khách và cổng |
| [auth-and-settings.md](auth-and-settings.md) | CLI + home, identity, login, `/settings`, quota, model/effort, chi phí theo lượt, project theo workspace |
| [company-server.md](company-server.md) | Chế độ server công ty: khoá cá nhân, project theo (người, workspace), web UI theo người dùng |
| [inbox.md](inbox.md) | Inbox Outlook: sync, tóm tắt, agent inbox và ba tool đọc mail (qua MCP server hoặc đường Graph), thông báo |
| [orchestrator.md](orchestrator.md) | State machine, cổng, review, plan và DAG, chạy tiếp sau restart (tài liệu riêng) |
