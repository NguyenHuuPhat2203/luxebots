# Harness core

Bản TypeScript (Node 24) của hrstcrew, giữ nguyên thiết kế; mục [Bản port](#bản-port-từ-hrstcrew) ghi chỗ khác.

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

    class SessionStore { <<abstract>> +get/set/clear(channel, role) +roles(channel) +clearAll(channel) }
    SessionStore <|-- InMemorySessionStore
    SessionStore <|-- JsonSessionStore

    class Agent~T~ { <<abstract>> role tools rules output_schema +run(Task) Done~T~ #parse(BrainResult) T }
    Agent <|-- BusinessAnalystAgent : Spec
    Agent <|-- CoderAgent : Changeset (ai-engineer, software-engineer, ui-engineer)
    Agent <|-- ReviewAgent : Report (quality-assurance, devops-engineer)
    Agent <|-- TechLeadAgent : Plan
    Agent <|-- DepartmentAgent : text (phòng ban custom)
    Agent <|-- DeveloperAgent : text
    Agent <|-- RouterAgent : Route
    Agent o-- Brain
    Agent o-- SessionStore

    class Orchestrator { +handle(Event) +startFeature() +delete(fid) }
    class Lobby { +say(text) +stop(chat) +running(chat) }
    class Context { +new/clear/compact(channel) }
    Lobby --> DeveloperAgent : every message
```

- `src/domain.ts`: Value objects: `Role` (7: lead, ba, ai, se, ui, qa, devops), `Task`, `BrainRequest/Result`, `Spec`, `Plan/PlanTask`, `Changeset`, `BugKind`, `Report`.
  - Phụ thuộc: không.
- `src/brain.ts`: hợp đồng `Brain`, `BrainError` (lỗi thử lại được), `Unsupported` (engine không phục vụ được request: không bao giờ thử lại), `FakeBrain`, `costLine`, `runCost` (một `RunCost` từ usage, dùng chung cho Claude và Codex) và `resultEvent` (dòng `result` chung). Không nạp SDK nào: test chỉ cần `FakeBrain` thì không phải nạp SDK, MCP SDK và ajv.
  - Phụ thuộc: domain.
- `src/claude.ts`: `ClaudeBrain` (adapter `@anthropic-ai/claude-agent-sdk`), `Ledger` (chi phí từng session), các hook (`Budget`, `Crew`, `keep`, `stop`), MCP server trong process (`sdkServer`) và `traceMessage` (mỗi loại tin của SDK một hàm). Lỗi của SDK (Claude Code thoát giữa chừng) được bọc thành `BrainError` để `runAgent` thử lại như với Codex.
  - Phụ thuộc: brain, domain, home, SDK.
- `src/codex.ts`: `CodexBrain` (CLI `codex exec --json`, chỉ role đọc) + `WithCodex` (gửi mỗi lượt sang hãng mà model của nó chỉ), xem "Codex" trong [agents.md](agents.md).
  - Phụ thuộc: brain, proc, domain.
- `src/sessions.ts`: `SessionStore` + JSON / in-memory; key `(channel, role)`, channel = feature id hoặc `""` (lobby).
  - Phụ thuộc: domain.
- `src/memory.ts`: điểm vào của `src/memory/`: `Graph` nối các phần trên một file SQLite (`<project>/memory.db`), mỗi nơi gọi lấy đúng phần mình cần (không có method chuyển tiếp): `harness` (`HarnessMemory`: cái các cổng ghi), `agents` (`AgentMemory`: recall, remember, forget, brief), `human` (`HumanMemory`: cái người thấy và đổi), `cleanup` (`MemoryCleanUp`: lint, propose, apply). Dưới chúng: `model` (kiểu và hằng), `store` (SQL), `entities`, `notes`, `facts` (nơi duy nhất `INSERT INTO fact`). Fact về feature, file và chủ đề; xem "Bộ nhớ của agent" trong [agents.md](agents.md).
  - Phụ thuộc: compat, wire.
- `src/memory_tools.ts`: các tool `recall`, `remember`, `forget` của agent (`memoryTools(agents, who, write, told)`), chỉ dùng `AgentMemory`. `src/memory_export.ts`: `exportVault`, ghi graph thành vault Obsidian từ `HumanMemory.vault()`.
  - Phụ thuộc: memory, domain.
- `src/agents.ts`: Persona từ file; kind: `BusinessAnalystAgent`, `CoderAgent`, `ReviewAgent`, `TechLeadAgent` (chỉ lập plan), `DeveloperAgent`, `DepartmentAgent` (phòng ban custom: tool đọc, 40 lượt, $2, không subagent), `RouterAgent`.
  - `agent(role, …)` factory.
  - `TEAM` (consultant của tech-lead: sáu role flow, ghi tường minh trong `CONSULTANTS`), `CREW` (review/test của developer).
  - Cấu hình nối dây của agent (`subagents`, `functions`, `kit` editor cho mượn, `cacheTtl`, `followUps`, `beforeWrite`, `beforeStop`, `idleS`, `runS`) đi qua `AgentOptions` lúc dựng; trường của `Agent` là private. `run` trả `Done<T>` = `{output, cost, usage}`: usage của lượt không nằm lại trên agent. Tool editor cho mượn được áp ngay trong constructor, trước `functions`, nên không còn `lend()` ghi đè lên bộ công cụ.
  - Phụ thuộc: brain, sessions, domain.
- `src/roster.ts`: Agent custom từ file.
  - `.luxebots/agents/<name>/*.md` (sắp bằng `comparePaths`, nối lại = system prompt, không cắt gọt) + `agent.json` (`{"role": "software-engineer"}` → thay persona role built-in; không `role` → consultant cho tech-lead, `description`/`tools` tuỳ chọn). Một `agent.json` hỏng (JSON sai, role lạ, sai kiểu) chỉ làm bỏ thư mục đó; lý do hiện trong `/agents` (`Roster.describe`), không ném lỗi.
  - `Agent.name` = tên folder hoặc role.
  - `/agents` liệt kê.
  - Phụ thuộc: agents.
- `src/background.ts`: `Background.spawn/waitIdle` — task nền dùng chung.
  - Phụ thuộc: không.
- `src/orchestrator/`: **Chỉ flow**: state machine, `EventStore` (events) + `Links`, port `HumanChannel`, `Orchestrator.handle/start_feature/delete` — xem `orchestrator.md`. `Orchestrator` không phơi trường ghi được: `store`/`sessions` private (`featureIds()`, `session()`), cái biết lúc dựng (`pinned`, `onState`, `editorKit`, `sleep`) qua options, còn `settings` và `roster` là option bắt buộc; `rateLimit()` và `runChecks()` chuyển cho `AgentRunner`. `runner.ts`: `AgentRunner.run(fid, RunAgent, signal)` chạy một việc của agent (thử lại, chờ quota, brief, checks, QA trên app đang chạy) và trả sự kiện cho `Orchestrator.handle`; output của agent giữ kiểu `FlowOutput` cho tới lúc thành event, và `checks.toml` đọc một lần cho mỗi job change. Payload của sự kiện có kiểu (`Payloads`, `newEvent`, `payloadOf(e, kind)` ném khi đọc sai loại). `slips.ts` giữ chữ của phiếu cổng và prompt review (`specText`, `criterionLines` bỏ tiêu chí chuỗi của log cũ, `leftOpen`); `record.ts` là hồ sơ feature.
  - Phụ thuộc: agents.
- `src/uilog.ts` (tầng 3): `UiLog` (log của những gì con người đã thấy theo kênh: chat, tìm kiếm; `load` trả `ChannelMsg[]`), `chatSource`, `SEARCH`. Không thuộc flow nên nằm ngoài `orchestrator/`. Tính tổng chi phí chat từ dòng `result` bằng kiểu `RunCost` của domain, không giữ bản chép kiểu.
  - Phụ thuộc: compat, domain, wire. Dưới tầng 3 không ai import nó.
- `src/shadow.ts` (tầng 2): ảnh chụp git của thư mục làm việc quanh một lệnh shell (`Shadow.open/close`), trong git dir riêng, không đụng git của repo; `Changes.shellWatch` dùng nó. Xem "Lệnh shell trong thay đổi" trong [harness-loop.md](harness-loop.md).
  - Phụ thuộc: aio, compat.
- `src/queue.ts` (tầng 3): `FollowUpQueue`, các follow-up người xếp hàng theo chat khi developer đang làm; mỗi lượt kết thúc `done` thì gửi đúng một thẻ, lưu ở `<project>/queue.json`. Xem "Tin gõ từ chat web" trong [lobby-and-gates.md](lobby-and-gates.md).
  - Phụ thuộc: compat, domain, wire.
- `src/lobby.ts`: `Lobby.say`: cửa duy nhất con người gõ.
  - Mỗi tin qua router (im lặng) → phòng ban: IT → `DeveloperAgent` (writer duy nhất, crew `review`/`test` là subagent), phòng ban custom → session riêng.
  - Mỗi chat một lượt một lúc (`turns`: lượt sau chờ vì dùng chung session của chat; chat khác chạy song song); tin gõ lúc developer của chat đang làm đi vào lượt đó (`Lobby.tell`, từ web hoặc "Steer with message" của VS Code, xem "Lái khi đang làm" trong [agents.md](agents.md)). Hàng đợi lái, tin chưa đọc và tin mang sang lượt sau nằm trong `Steering` (`src/steering.ts`, cùng tầng với `changes` và `approvals`); `Lobby` giữ một cái và chỉ gọi nó.
  - Mỗi lượt có một handle theo chat (`handles`): `stop(chat)` hủy hết lượt đang chạy và đang chờ, `running(chat)` cho biết chat còn lượt không, option `onTurn(chat, running, ended?)` báo lúc lượt đầu bắt đầu và lượt cuối xong (`ended` = `done`, `stopped` hoặc `failed`, cái tệ nhất thắng); `WebHumanChannel.turn` đẩy nó ra SSE thành tin `turn`.
  - Phụ thuộc: orchestrator, agents.
- `src/context.ts`: `Context.new/clear/compact(channel)`: thao tác lên context window (session Claude), không chạm state/cost.
  - Phụ thuộc: sessions, brain.
- `src/ui/commands/`: Lệnh `/…` → đúng 1 đối tượng: auth / settings / context / orchestrator.delete / log (`/search`) / thư mục bộ nhớ (`/memory`). `table.ts` là bảng `COMMANDS` duy nhất và luật "gõ ở đâu" (`secretRefusal`, `appBarred`), `part.ts` kiểu `Part`/`Call`, `index.ts` `Commands`, mỗi mảng một file (`auth`, `setup`, `session`, `features`, `inbox`, `retro`, `memory`, `apps`); xem "Lệnh theo mảng" trong [lobby-and-gates.md](lobby-and-gates.md).
  - Phụ thuộc: trên.
- `src/ui/server.ts`: `createApp(s, editor, users)` chỉ ghép route (`http.ts`: `router`, `authed`) và vòng đời; `POST /api/lobby` là input duy nhất (`/` → commands, còn lại → lobby). Body request không phải object JSON → 400; `gate` sai hay thiếu → 400 `invalid gate: …`. Handler theo mảng ở `routes/` (`session`, `features`, `chat`, `asks`, `memory`, `settings`, `static`). `cli.ts` `compose` dựng mọi thứ cả process dùng chung (Inbox, map `apps` các bridge chat, hub, endpoint editor, `Projects`; xem [chat-apps.md](chat-apps.md)); bản cá nhân không có inbox hay bot thì chạy không có chúng.
  - Phụ thuộc: trên. Tách ra `http.ts` (Req, sendJson, sse, `router`, `authed`), `projects.ts` (`Projects`: `for`, `current`, `use`, `openKnown`), `project.ts` (Project, buildProject, `WebHumanChannel` với `human`, `state`, `trace`, `turn`, `job`, `slip`, `settle`, `delivered`), `lines.ts` (Lines), `editor_chat.ts` (endpoint VS Code: `resumeTurn`, `settleStalled`, `newTurn`), `editor_messages.ts` (đọc tin của request editor), `editor_gates.ts` (mọi loại phiếu, cổng, `change` và tool, thành bộ chọn câu hỏi của VS Code và đọc câu trả lời về; câu trả lời hỏng hay không phải chuỗi thì coi như phiếu vẫn đang chờ, không ném lỗi). Tin của kênh SSE là `ChannelMsg` trong `wire.ts`.

Thứ tự tầng (trong `tests/layers.test.ts`, `LAYERS`; tầng trong không import tầng ngoài): `aio/compat/difflib/wire → repo/undo/slack/telegram/discord/slack_bot/toml/proc/flow/widgets/oauth/mime → domain/home/users/background/checks/auth/shadow → brain/sessions/settings/browser/memory/graph/google/uilog/changes/approvals/steering/queue → codex/claude/memory_tools/memory_export/mailbox → agents/mailboxes → roster/inbox → orchestrator → lobby/context/routines/retro/stats → importer → ui (cùng cli)`. Module mới phải vào `LAYERS`.

Quy tắc đặt chỗ: đụng `events`/state → Orchestrator · session id → Context · prompt tự do → Lobby · auth → Auth · chuỗi lệnh → commands.

**Tech-lead = planner.** `TechLeadAgent` chỉ chạy trong feature: session `(fid, tech-lead)` (`run`, output `Plan`, có thể hỏi team qua subagent); phòng ban custom dùng `DepartmentAgent` với persona riêng. Model plan: `/settings tech-lead` > model của feature.

**Tên role viết đầy đủ** (2026-11-10):

- `business-analyst`, `ai-engineer`, `software-engineer`, `ui-engineer`, `quality-assurance`, `devops-engineer`, `tech-lead`, `conversationalist`;
- phòng ban mặc định `it-department`;
- session phòng ban custom `department:<name>`.

Đây là định danh thật (enum `Role`, thư mục `personas/`, khoá session/settings, schema plan, web UI).
State cũ dùng tên ngắn không đọc được: xoá `events.db` + `sessions.json` trong `.luxebots/projects/*`.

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
| Adapter | `ClaudeBrain` | Cô lập `Options`/`SDKMessage` của SDK khỏi domain; binary `claude` giữ OAuth, harness không chạm token. |
| Template Method | `Agent.run` | Thuật toán cố định: resume session → hỏi brain → lưu session → parse. Role chỉ khai báo prompt/tool/schema/`parse`. |
| Repository | `SessionStore` | Mỗi `(FEAT-ID, role)` giữ một hội thoại qua nhiều webhook; cần sống qua restart host. |
| Simple factory | `agent(role, …)` | Orchestrator map `Role → Agent` không cần `if/elif`; role là data (persona file trong `src/personas/`), kind là class. |

OOP: đóng gói (`Agent` giấu brain/session/budget sau `_`), trừu tượng (`Brain`, `SessionStore`, `Agent`), kế thừa (role agents), đa hình (`Brain.run`, `Agent.parse`).

## Bất biến

- `BrainRequest.tools` vừa **giới hạn** vừa **tự duyệt** tool (`tools` + `allowedTools` trong SDK). Agent đọc-only không bao giờ có `Edit/Write/Bash`.
- Mọi agent có `max_turns` và `max_budget_usd`.
  - `max_turns` là ngân sách mềm theo kiểu omp (2026-11-11, `Budget` trong `claude.ts`): agent chính gọi model đủ số lần đó thì kết quả tool kế tiếp kèm lời nhắc gói lại, một lần (PostToolUse hook; bỏ qua tool của subagent và `StructuredOutput`), và SDK dừng hẳn ở 1,5×.
  - Subagent không spawn subagent (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1`; mặc định Claude Code cho lồng 3 tầng).
  - Chạy thật với haiku: ngân sách 3, yêu cầu đọc 5 file → dừng sau 3 file, báo còn `d.txt`, `e.txt`, không lỗi; với depth 1, subagent còn `Read` nhưng mất `Agent`.
- `session_id` luôn được lưu kể cả khi lỗi, để lần sau tiếp tục thay vì làm lại từ đầu.
- Output của role đi qua `output_schema` (structured output của SDK) → `parse` không regex text.
- `settingSources: ["project"]` cho agent làm việc trên repo (đọc `CLAUDE.md`, `.claude/` của repo), `[]` cho router; không bao giờ nạp settings user của máy host (`CLAUDE_CONFIG_DIR` riêng của luxebots).

## Chạy

```bash
npm run check   # tsc --noEmit
npm run lint    # Biome
npm test        # node --test; FakeBrain + FakeHumanChannel, không mạng
```

Smoke thật (tốn quota subscription, ~$0.01; đã chạy với bản Python): `new ClaudeBrain().run(newBrainRequest({ ..., output_schema }))` trả ``structured = { passed: true, bugs: [] }`` — đã chạy 2026-11-05 với Claude Code 2.1.318.

## Trace và UI

`Brain.run(request, trace)` phát `TraceEvent(kind=delta|text|tool_use|tool_result|diff|result)` cho từng bước.
`Agent.run(task, trace)` chuyển tiếp; `Orchestrator(onTrace=...)` nhận `(feature_id, role, event)`.
Chỉ để người xem, không dùng cho logic.
`delta` = từng mẩu text khi model đang gõ (`includePartialMessages`), UI gộp vào một dòng live rồi `text` thay thế.
Agent có `output_schema` mặc định không viết text (tool → JSON), nên `NARRATE` (trong `agents.ts`) bắt mọi role nói 1–2 câu trước mỗi bước — không có nó thì không có gì để stream.

UI chat (`src/ui/`): React + TS (Vite) trong `web/`, build ra `web/dist`, `node:http` serve + SSE (`WebHumanChannel` thay Slack; không WebSocket — chỉ cần một chiều server→browser, trả lời là POST).

- `npm start` trong `web/` = Vite :5173 hot reload (dev); `npm run build` trong `web/` ra `web/dist`, server `node src/cli.ts --port 8765` phục vụ thư mục đó. Biến môi trường `PORT`/`REPO` của Makefile cũ không còn: cổng là `--port`, project theo workspace (xem [auth-and-settings.md](auth-and-settings.md)).
- Dark/light: nút ☀/☾ ở sidebar, nhớ qua `localStorage`, mặc định theo OS.
- Hiệu năng: SSE gom theo `requestAnimationFrame` (một render/frame dù hàng trăm delta); tab bị ẩn thì gom bằng timer, vì trình duyệt dừng frame ở tab ẩn mà phiếu mới vẫn phải tới chuông (2026-11-24). Dòng transcript `memo`.
- Transcript: text, `⚙ tool`, `↳ result`, diff màu (từ `structuredPatch` của Edit/Write), `✔ result`, card cổng Approve/Reject.
- Đã chạy thật 2026-11-05 end-to-end, $0.26–0.48/feature.

## Chưa làm

- Adapter Slack (`SlackChannel`) và endpoint nhận interaction — hợp đồng trong `orchestrator.md` (chỉ có `slack.ts`, gửi một chiều).
- Staging bằng compose, deploy script, `ReleaseSet` (xem "Staging và deploy" trong `orchestrator.md`).
- Git hosting: clone repo nhóm vào `repos[role]`, mở PR từ `Changeset`.
- MCP tools ngoài: chưa cần; `BrainRequest.functions` (in-process) có sẵn khi cần.
- `CopilotBrain`.

## Bản port từ hrstcrew

luxebots là bản TypeScript của hrstcrew (Python, đã đóng băng, chỉ sửa lỗi). Luật port ở `docs/plans/2026-11-22-luxebots-porting-rules.md`, spec ở `docs/plans/2026-11-22-luxebots-port.md`. `src/x.ts` ứng với `hrstcrew/x.py`; dữ liệu trên đĩa (events.db, memory.db, JSON, thư mục project) giữ nguyên định dạng để hai bên đọc chung.

| Python | TypeScript |
| --- | --- |
| `python -m hrstcrew.ui`, `hrstcrew` | `node src/cli.ts`, `npm start` |
| Starlette + uvicorn | `node:http` |
| `sqlite3` | `node:sqlite` |
| `pytest` | `node:test` (`tests/*.test.ts`, tên test giữ tên hàm Python) |
| `asyncio` (huỷ task) | `AbortSignal` + `aio.ts` |
| `HRSTCREW_*`, `.hrstcrew/` | `LUXEBOTS_*`, `.luxebots/` |
| `snake_case` hàm, method | `camelCase`; class, hằng, key dữ liệu giữ tên Python |

Module mới so với hrstcrew:

- `src/aio.ts` (tầng 0): phần asyncio mà Promise không có: `Lock`, `Queue`, `Event`, `sleep`, `timeout`, `abortable`, `spawn` (trả `Handle` có `signal`), `isAbort`. Huỷ = một `AbortSignal` đi xuống mọi chỗ chờ; `isAbort` phân biệt nó với lỗi thật.
- `src/compat.ts` (tầng 0): nhà duy nhất của các hàm nhỏ: `ValueError`, `KeyError`, `OSError` + `isOSError`, `Json`, `errorText`, ngày giờ (`isoSeconds`, `isoDate`, `hourMinute`, `dayMonthTime`), `splitLines`, `pyRepr` (repr của một chuỗi), `pyReprJson` (repr của giá trị JSON: `None`, `True`, list, dict), `pyStr` (str của giá trị JSON: chuỗi giữ nguyên, còn lại là repr), `pyDumps`, `fixed(x, n)` (f-string `.nf` của Python: làm tròn hoà về chẵn; bên trong là `pyRound`, không export), `pyG` (`%g`), `relativeTo`, `readJson` (JSON hỏng thì lỗi nêu tên file), `isFile`/`isDir`/`resolveReal`, `which`, `sha256Hex`, `comparePaths`, `pieces` (cắt tin dài, không cắt giữa cặp surrogate), `reason`. Không file nào giữ bản chép riêng; `domain.ts` chỉ còn một hàm riêng `scalarStr` cho số vô hướng của `describe`.
- `src/difflib.ts` (tầng 0): `SequenceMatcher` (có autojunk), đúng phần `difflib` mà `undo.ts` và `browser.ts` dùng.
- `src/wire.ts` (tầng 0): chỉ kiểu, không import gì: dạng JSON mà server trả cho web UI (`StatusBody`, `FeatureSummary`, `Chat`, `BotStatus`, `AccountStatus`, `SettingsStatus`, `InboxStatus`, `RoutineStatus`, `Scorecard`, `ProposalRow`, `RateLimit`, `CommandRow`, `JobView`, `JobMsg`, `JobsBody`). Handler và `status()` của server trả đúng các kiểu này; `web/src` `import type` từ đây, không giữ bản chép tay. Chỉ kiểu, nên body không đổi một byte.
- `src/toml.ts` (tầng 1): bộ đọc TOML nhỏ (`parseToml`) cho `checks.toml`: bảng, mảng bảng, khoá chấm, chuỗi, số, bool, mảng, bảng inline; không đọc ngày giờ.
- `src/proc.ts` (tầng 1): tiến trình con: `launch` (cả `.cmd` trên Windows), `exec` chờ có hạn giờ và gom output (`onOutput` nhận chữ mới mỗi 500 ms), `stop` dừng cả cây con. Không biết gì về checks.
- `src/flow.ts` (tầng 1): phần thuần của `checks.toml`: `Flow`, `ChangeGate`, `CheckResult` và chữ của nó; không file, không tiến trình, để state machine import được.
- `src/widgets.ts` (tầng 1): những gì đầu ra của một CLI quen nói (số test, lỗi kiểu, thời gian build), đọc không cần model: `reader` cho lệnh đang chạy, `viewOf` cho đầu ra đã xong; thuần. Xem [harness-loop.md](harness-loop.md).
- `src/oauth.ts` (tầng 1): đăng nhập của chủ hộp thư vào một nhà cung cấp thư, phần giống nhau của mọi nhà: auth code + PKCE trong trình duyệt hệ thống, token niêm bằng DPAPI, làm mới khi sắp hết hạn, `retire`; lớp `OAuth`.
- `src/graph.ts` (tầng 3): Microsoft Graph không kèm mail: `GraphAuth` (con của `OAuth`) và `graphGet`; module này không import mail.
- `src/google.ts` (tầng 3): Google không kèm mail: `GoogleAuth` (con của `OAuth`) và `googleGet`, `GoogleError`; module này không import mail.
- `src/mime.ts` (tầng 1, thuần): chữ MIME của thư Gmail: `decodeWords`, `bytesText`, `htmlText`, `addresses`.
- `src/mailbox.ts` (tầng 4): các nguồn thư: `MailSource`, `MockSource`, `GraphSource` (dựng trên `graph.ts`), `GmailSource` (dựng trên `google.ts` và `mime.ts`), `via` (MCP), `Mail`, `Meeting`, `InboxError`; không có dịch vụ. `inbox.ts` là dịch vụ trên nó và không import ngược.
- `src/mailboxes.ts` (tầng 5, cạnh `agents`): `Mailboxes`, sổ các hộp thư của inbox: loại nào có, đăng nhập và nguồn của từng hộp, chủ hộp, thêm, thay, xoá. `inbox.ts` giữ lịch, kho thư, ghi chú và lệnh.
- `src/importer.ts` (tầng ngay trong `ui`): `importHome(source, target, { force })`.
- `src/cli.ts`: điểm vào (`luxebots`, `serve`, `user`, `import`): `main(argv)` trả mã thoát, `UsageError` in cách dùng rồi thoát 2; `compose(parts)` dựng mọi thứ cả process dùng chung.

**Lệnh `import`**: `node src/cli.ts import <hrstcrew home> [--force]` chép state của hrstcrew sang home của luxebots; nguồn chỉ được đọc. Nguồn bắt buộc: đường dẫn trên dòng lệnh, hoặc `HRSTCREW_HOME` nếu không gõ; không có cả hai thì in cách dùng và thoát 2 (không còn thư mục mặc định). Từ chối nếu đích đã có (trừ `--force`) hoặc nguồn trùng đích.

- Chép: `settings.json`, `agents/`, `users.json`, `anthropic_api_key`, `session_costs.json`, `inbox.json` (dạng một hộp của hrstcrew, `source`/`client_id`/`tenant_id`/`owner` ở gốc, được inbox đọc thành `mailboxes` và ghi lại), `inbox-mock/` (hộp thư giả), `inbox.db` (kho thư của inbox, bản chụp `VACUUM INTO` như `events.db`: không có nó vòng đầu tóm tắt lại cả hộp thư và digest 09:00 có thể gửi hai lần; kho cũ chưa có cột `box` được inbox nâng lên khi mở); mỗi project, cả dưới `projects/` lẫn `users/<tên>/projects/<slug>/` của server công ty: `events.db` và `memory.db` (bản chụp bằng `VACUUM INTO` trên kết nối chỉ đọc, chờ khoá tối đa 5 giây, nên an toàn khi hrstcrew đang ghi), `sessions.json`, `links.json`, `routines.json`, `repo.txt`, `memory/`, `undo/`, `shots/`, `cwd/`; `claude/` trừ file có `credential` hoặc `token` trong tên.
- Chép nhưng tắt: `telegram.json` (`on=false`; một bot chỉ poll từ một nơi).
- Không chép: `inbox.token` (token Microsoft của hrstcrew; ghi chú `inbox.token not copied: run /inbox login outlook again.`; luxebots giữ token ở `outlook.token`), `claude/.credentials.json` (đăng nhập Claude: `/login` lại trên web UI; báo thành một ghi chú) và mọi thứ khác (liệt kê ở `skipped`, kể cả file lạ trong thư mục project, dạng `projects/<p>/<tên>`).
- Đừng chạy luxebots và hrstcrew cùng lúc trên một dữ liệu: routine và digest sẽ đăng hai lần.

**Quyết định cố ý đổi hành vi so với hrstcrew:**

- Đăng nhập Microsoft của inbox chạy trong trình duyệt hệ thống: auth code + PKCE về `http://localhost:<cổng>` do server `node:http` tạm nhận, như `msal.acquire_token_interactive` của hrstcrew (không dùng device code, để hợp app registration có redirect `http://localhost`). Chi tiết ở [inbox.md](inbox.md).
- Inbox đọc cả Gmail (2026-11-24), hrstcrew chỉ có Outlook: nhiều hộp trong một inbox (`outlook`, `gmail`, `mock`; `inbox.json` có `mailboxes`), đăng nhập Google cùng khung `OAuth` (redirect `http://127.0.0.1:<cổng>`, cần client secret), token `outlook.token` và `gmail.token`. `/inbox outlook <client-id> <tenant-id>` thay `/inbox setup`; thêm `/inbox gmail`, `/inbox login [outlook|gmail]`, `/inbox remove`; `GET /api/inbox` trả `mailboxes` thay `source` và `owner`.
- Một hộp thư lỗi không dừng hộp kia: ghi chú `inbox: could not fetch <Nhãn>: <lý do>` một lần mỗi lý do, và dòng lỗi trong danh sách, `/inbox` và bản tổng hợp, mà bản tổng hợp vẫn ra đúng giờ.
- Client secret của Google chỉ vào qua web (Settings › Connections): `secretRefusal` từ chối `/inbox gmail …` và `GOCSPX-` ở VS Code, Telegram, Discord và Slack.
- `Orchestrator.delete()` dừng (abort và chờ) các agent của feature đang chạy rồi mới xoá; hrstcrew để chúng chạy tiếp (lỗi của bản Python).
- `Orchestrator.handle` chạy `step` trên bản sao trước rồi mới ghi event vào log; hrstcrew ghi trước. Event mà `step` từ chối (ví dụ plan sai dạng) không vào log, nên feature không bị kẹt không replay được.
- `Feature.replay` bắt lỗi của `step`: log không replay được halt đúng feature đó (`its event log cannot be replayed: …`); hrstcrew để lỗi ném ra, làm hỏng `features()` của cả project.
- Flow có cổng tắt/bật được bằng `/settings flows on|off` (lưu trong `settings.json`, đọc trực tiếp, không cần restart) và **mặc định tắt** (tạm thời, để tập trung vào developer agent ở lobby). Code và test của flow vẫn nguyên; khi tắt, mọi lối vào đóng lại và feature cũ bị đóng băng, ẩn đi (log vẫn còn, bật lại thì chạy tiếp). hrstcrew luôn bật. Chi tiết ở [auth-and-settings.md](auth-and-settings.md), [lobby-and-gates.md](lobby-and-gates.md), [orchestrator.md](orchestrator.md).
- Một loại phiếu, một đường trả lời (2026-11-23): gate của feature, `change` của developer ở chat và `tool` chờ duyệt đều là `ask` có `kind` và `key`; web, `/approve`, `/reject`, nút của app chat và hộp chọn của VS Code đều đi qua một phễu (`ui/asks.ts`: `GET /api/asks`, `POST /api/asks/answer`), ai trả lời trước thì thắng. hrstcrew chỉ có phiếu gate. Chi tiết ở [lobby-and-gates.md](lobby-and-gates.md).
- Developer ở chat có duyệt thay đổi (`changes.ts`): file nó ghi gom thành một change, chạy lệnh kiểm của repo, đủ điều kiện (`flow.selfPass`, cùng luật với cổng change của feature) thì tự qua, không thì thành phiếu `change` để người duyệt; Reject trả file lại và mở lượt làm lại. Developer không bao giờ chờ phiếu này. hrstcrew không duyệt gì ở chat. Chi tiết ở [harness-loop.md](harness-loop.md).
- Chế độ approval như omp (`/settings approval yolo|write|always-ask`, mặc định `yolo`): tool của developer chờ người duyệt trước khi chạy (phiếu `tool`, duyệt một lần, duyệt cả chat hoặc từ chối kèm lời cho model). Chi tiết ở [agents.md](agents.md) và [auth-and-settings.md](auth-and-settings.md).
- Lái như omp: tin người gõ khi developer đang làm là `steer` (đi vào lượt đang chạy) hoặc `follow_up` (lượt kế tiếp); tin `delivered` báo agent đã đọc, lấy từ `user_message_uuids` của SDK, nếu frame không có danh sách thì dự phòng bằng frame `assistant` kế tiếp của agent chính. Tin chưa tới agent rút lại được, và Stop trả chúng về ô soạn. hrstcrew chỉ có steer không báo nhận. Chi tiết ở [agents.md](agents.md).
- `/retro` thay báo cáo lái cũ: gom cái hay sai lặp lại qua mọi change của developer và mọi feature, mỗi chỗ một luật hay một check đề xuất; `/retro apply <n>` cho developer đưa đề xuất vào file. Chi tiết ở [harness-loop.md](harness-loop.md).
- `/stats` đếm cả change của developer ở chat cạnh các feature: số change, đã duyệt, tự qua, bị trả lại, check đỏ nhiều nhất, tiền mỗi change qua được, theo tuần. Chi tiết ở [harness-loop.md](harness-loop.md).
- Bốn thay đổi cố ý so với hrstcrew (2026-11-24); hrstcrew đã đóng băng và không có cái nào:
  - lệnh shell của developer ở chat được giữ trong change (`shadow.ts`, `BrainRequest.watch_shell`, `HarnessTool.shell`), nên Reject trả cả file mà `Bash` hay terminal của editor đổi; hrstcrew không thấy file do shell đổi. Xem [harness-loop.md](harness-loop.md) và [agents.md](agents.md);
  - hàng đợi follow-up là của server (`queue.ts`): một thẻ cho mỗi lượt kết thúc `done`, mọi tab thấy cùng hàng đợi, dừng khi lượt `stopped`/`failed` và sau khi khởi động lại; hrstcrew giữ hàng đợi trong trình duyệt. Xem [lobby-and-gates.md](lobby-and-gates.md) và [web-ui.md](web-ui.md);
  - tin chỉ có ảnh gửi được: route nhận khi có chữ hoặc ảnh, lobby bỏ qua router, model không nhận khối text rỗng, tiêu đề chat là `N image(s)` (cả app chat, xem [chat-apps.md](chat-apps.md));
  - thông báo của hệ điều hành: chuông có nút "Desktop alerts" (mặc định tắt) báo phiếu mới và lượt xong hay lỗi khi trang không được nhìn (`web/src/alerts.ts`). Xem [web-ui.md](web-ui.md).
- `checks.toml` của repo đọc ở `<repo>/.luxebots/checks.toml`; repo chỉ có `<repo>/.hrstcrew/checks.toml` thì đọc file đó (và cổng change coi cả hai file là file cấu hình của lệnh kiểm). Chi tiết ở [harness-loop.md](harness-loop.md).
- `repo.fingerprint` và `repo.mapOf` là async (`execFile` và `fs/promises`, như `asyncio.to_thread` của hrstcrew): git chạy lâu không chặn event loop.
- Ctrl+C / SIGTERM: đóng server và mọi kết nối, chờ `app.stop()` tối đa 5 giây rồi `process.exit(0)`, để SDK kill các process `claude` con.
- Mọi chỗ Python `sorted(Path…)` dùng `comparePaths` (không phân biệt hoa thường trên win32, như Windows), để thứ tự danh sách và prompt không lệch so với hrstcrew.
- Từ chối bí mật: hai luật trong `ui/commands/table.ts`, cả hai do `Commands.run` hỏi (hrstcrew mỗi đường một danh sách). `secretRefusal(said, via)` dùng cho mọi đường vào (VS Code, Telegram, Discord): chặn `sk-ant-`, `hooks.slack.com/`, `GOCSPX-` và `/inbox gmail` (client secret Google), `/login`, `/code` và `/<app> token`; lệnh có thật không phải app chat (`/search token`, `/learn token`) vẫn chạy, `/<từ lạ> token` vẫn bị chặn. `appBarred(cmd, apps)` chỉ cho chat của Telegram và Discord: `/logout` và `/<app>` (lệnh riêng của các app) bị từ chối ở đó, không phải khi gõ ở web hay VS Code. Web UI không qua `secretRefusal`: bí mật vào harness bằng web là chủ ý (nơi gõ `/login api`, token bot, URL Slack, client secret Google). Xem [chat-apps.md](chat-apps.md), [vscode.md](vscode.md).
- Câu trả lời dài của Telegram cắt qua `pieces` chung với Discord: không bao giờ cắt giữa một cặp surrogate (emoji), lỗi của `telegram.py`.
- Diff trang của QA trong browser giữ các dòng nội dung bắt đầu bằng `--` hay `++` (bản đầu lọc mất chúng; luxebots dựng dòng từ `getOpcodes`).
- `checks.toml` thiếu trường thì báo bằng lời, nêu tên trường và file, thay vì `'run'` của KeyError.
- `effort` từ body web được chuẩn hoá ngay ở rìa (`/api/lobby`, endpoint editor): giá trị không có thật thành `null` (router quyết), như "auto".
- Dòng chặn chi phí ghi `limit 10.00` (hrstcrew: `10.0`).
- Routine một loại duy nhất theo thứ tự `memory > cleanup > report > news` ở mọi chỗ (lobby, `routines.ts`, `/routine`); hrstcrew suy loại ở nhiều nơi theo thứ tự khác nhau.
- Dòng tool của VS Code và app chat in khi tool xong, dạng đầu khối của web (`[+] Read a.ts - 58 lines - 0.4s`); hrstcrew in `⌁ Read <tóm tắt>` lúc tool bắt đầu và không bao giờ in kết quả; agent của feature in `[/] role fid` và `[+] role fid - …` thay `▸`/`✓`.
- Prompt của tech-lead nêu role coder bằng tên thường (`ai-engineer, software-engineer, ui-engineer`), không phải repr của list enum như bản Python.
- Trạng thái Discord ghi "To reach it: Add the bot …" kèm link mời.
- `ClaudeBrain`: chỉ lỗi của luồng SDK mới thành `BrainError` (thử lại được); lỗi ghi `Ledger` hay lỗi callback trace sau khi lượt chạy đã xong không bị bọc, nên lượt đã trả tiền không bị chạy lại.
- `ClaudeAuth.loggedIn()` nhớ câu trả lời 30 giây, và một lần hỏi bắt đầu trước khi đổi credential không được lưu câu trả lời cũ (bộ đếm thế hệ).
- Tiêu chí dạng chuỗi trong log cũ bị bỏ qua ở phiếu spec và hồ sơ feature (hrstcrew in `[undefined] undefined`).
- `tools` của request editor không phải mảng thì coi như không có tool, không ném lỗi.
- `/help` và bảng lệnh của web (`GET /api/commands`) cùng dựng từ một bảng `COMMANDS` trong `ui/commands/table.ts`: mỗi dòng `/lệnh <đối số> (mô tả)`, một app chat mới tự có một dòng `chat from <nhãn>`. Chữ và thứ tự khác `HELP` viết tay của bản đầu.
- Lệnh không có trên server công ty trả một câu chung `<lệnh> is not available on a company server yet` (bản đầu: "the inbox is…", "routines are…", "Telegram is…").
- Câu "Fetch now" sau `/inbox mock` và sau một `/inbox login …` đã đăng nhập phụ thuộc nơi gõ: web có nút nên chỉ "Fetch now in Settings › Connections.", VS Code và các app chat chỉ có lệnh nên "Fetch now with /inbox."; cách dùng và lỗi không có câu ấy.
- Codex: tham số mà engine không có (tool, subagent, `after_edits`, `max_turns`, ngân sách, sandbox, `cache_ttl`, `follow_ups`, hook) được nêu cuối prompt bằng "(Unavailable on this engine: …)" (bản đầu chỉ nêu tool); effort không hợp lệ thì bỏ cờ `model_reasoning_effort` (bản đầu luôn truyền cờ đó).
- Ghi chú chạy tiếp sau restart (`picking up after a restart: …`) gọi việc là `staging` hoặc `deploy` thay vì tên class.
- Body request của web không phải JSON hợp lệ hoặc không phải object thì trả 400 kèm lý do ("the body is not valid JSON", "the body must be a JSON object"); `/api/lobby` không có `text` kiểu chuỗi cũng 400.
- Update Telegram hỏng đặt `event: <lý do>` vào `error` trong trạng thái của bot (bản đầu không ghi lại) và bot vẫn chạy tiếp.
- Routine báo cáo giữ lý do khi git không cho kết quả: `(git is not installed)`, `(git: fatal: not a git repository…)`, `(git did not run: …)`; một bộ chạy git duy nhất (`repo.gitRun`), `repo.git` chỉ trả `Buffer | null`.
- Một quy tắc làm tròn trong `src/`: mọi số tiền và số hiển thị qua `fixed` (hoà về chẵn, như f-string của Python), kể cả `cost_usd` của inbox lưu bằng `fixed(total, 4)`. Chi phí trong danh sách routine trước đây dùng `toFixed` (hoà lên, `$0.063`); nay `$0.062`. Ngoại lệ: web vẫn định dạng bằng `toFixed` của JS (chỉ để hiển thị; web không import được `compat.ts`, và chi phí tính từ giá token hầu như không rơi đúng vào hoà nhị phân ở 3 chữ số).
- Một giá trị không phải thành viên của enum (`Gate`, `Role`, `EventKind`, `Verify`, `BugKind`) được nêu như Python: `'x' is not a valid Gate`, giá trị thiếu hay `null` là `None` (một hàm `member` ở `domain.ts`; trước đây hai hàm, và `gate` thiếu hiện `undefined`).
- Tên feature qua một hàm `title(f)` (`orchestrator/state.ts`): tiêu đề của spec (cũng gộp trên một dòng và cắt ở 80 ký tự, 79 cộng `…`, cùng luật với yêu cầu), không có thì yêu cầu gộp trên một dòng (quá 80 ký tự thì cắt còn 79 và `…`), yêu cầu rỗng thì id của feature. Dùng ở sidebar, báo cáo routine, tên feature trong bộ nhớ (nguyên văn `title(f)`) và hồ sơ feature; hrstcrew (và bản trước) hiện dòng đầu cắt 80 ký tự, hoặc rỗng.
- `Unsupported` (Codex không có CLI, request cần tool ghi, `WithCodex` không có Codex) là một lớp lỗi riêng, không phải `BrainError`: `runAgent` dừng ngay, không thử lại (trước đây coi như lỗi thử lại được).
- `gate` sai hay thiếu ở body quyết định trả 400 `invalid gate: …` (trước đây 500).
- Một plan do người sửa thiếu khoá thì lỗi là `invalid plan: missing <khoá>` (trước đây `invalid plan: 'role'`).
- `inbox.json` hay `routines.json` hỏng (JSON sai) thì lỗi nêu tên file (`<file>: <lý do>`) qua `readJson`.
- `inbox_read` với số thư là JSON `null` trả `error: no mail #: the numbers are in the /inbox list` (trước đây `#None`).
- `/api/scorecard`: `cache` là `null` khi chưa có số (trước đây `{}`).
- Ảnh trong request editor hay tin Discord có loại khác `jpeg/png/gif/webp` bị bỏ qua (trước đây cứ gửi đi).
- `Roster.copyTemplate` chỉ nhận tên có thật trong `Role`: tên rỗng, `developer` hay thư mục lạ bị từ chối với danh sách template (hrstcrew sửa cùng lỗi).
- Chờ giữa các lần thử lại và chờ quota (`sleep`) là option của `Orchestrator`/`AgentRunner`; chỉ test truyền, chạy thật dùng `sleep` thật, chữ và độ trễ không đổi.
- `proc.stop` trên POSIX gửi SIGTERM cho cả nhóm tiến trình rồi SIGKILL sau một quãng chờ (`STOP_GRACE_MS`), để một check bỏ qua SIGTERM không giữ `stop` mãi; hrstcrew gửi SIGTERM cho nhóm rồi `proc.kill()` ngay, chỉ trúng tiến trình đầu.
- Một mẫu `change_gate.paths` sai bị từ chối ngay lúc đọc `checks.toml` (nêu mẫu và file); hrstcrew dùng `fnmatch`, nhận mọi mẫu.
- Lỗi của agent (`AgentError`) mang tên chính agent đó: `developer:`, `<tên phòng ban>:`, `inbox:` (hrstcrew gắn role của agent).
- Một TTL cache do người sửa tay trong file settings mà không phải `5m` hay `1h` thì coi như chưa đặt (mặc định); hrstcrew trả nguyên chuỗi.
- Hết giờ chờ đăng nhập báo `not signed in to Microsoft: no answer from the browser in time` (Google: `not signed in to Google: …`; hrstcrew: `… sign in with /inbox login`); redirect có state mà không có code và không có mô tả lỗi vẫn giữ câu cũ. Lý do một lần đăng nhập bị từ chối là `error_description`, không có thì `error` (Google chỉ gửi `error=access_denied`).
- `LUXEBOTS_EDITOR_TOOLS` mang giá trị không phải `mcp`, `wrap`, `native` thì dừng lúc khởi động với lỗi cách dùng (hrstcrew coi mọi từ lạ là `wrap`); giá trị rỗng coi như chưa đặt (mặc định `mcp`). Dòng `repo …` lúc khởi động in đường dẫn thật, cái khoá project được lưu theo.
- Slack hai chiều (2026-11-23): hrstcrew chỉ đăng một chiều vào Slack bằng webhook (`slack.py`); luxebots thêm một bot Slack nhắn riêng (DM) như Telegram và Discord, dựng trên `ChatBridge`: `src/slack_bot.ts` (Web API, Socket Mode) và `src/ui/slack_chat.ts`. Khác hai app kia: hai token (`xapp-` cho Socket Mode, `xoxb-` cho bot, cùng nằm trong trường `token` của `slack.json`), lệnh `/` đi qua lệnh Slack `/lux` (Slack giữ tin bắt đầu bằng `/`), cài từ `docs/slack-app-manifest.json`; `secretRefusal` chặn thêm chữ có `xoxb-`, `xoxp-`, `xapp-` ở mọi đường vào trừ web. Webhook một chiều (`/inbox slack`, `slack` của routine) giữ nguyên. Chi tiết ở [chat-apps.md](chat-apps.md).
- Giao diện web (2026-11-23), các chỗ luxebots đi xa hrstcrew: chi tiết ở [web-ui.md](web-ui.md), [agents.md](agents.md) và [office.md](office.md).
  - Khi agent đang làm, Enter lái tin vào lượt đang chạy (như omp), còn Ctrl/Cmd+Enter hay Ctrl+Q xếp follow-up cho sau lượt.
  - Stop của web: `POST /api/lobby/stop` gọi `Lobby.stop(chat)`; Esc trong composer hoặc nút tròn dừng lượt.
  - Ảnh trong web: `POST /api/lobby` nhận `images` (tối đa 4, mỗi ảnh tối đa 5 MB, png, jpeg, gif, webp; 400 và 413 khi sai; không kèm lệnh `/`; không bao giờ được lái).
  - `@` file: `GET /api/files?q=` (`searchFiles` trong `repo.ts`, tối đa 30 đường dẫn) cho ô nhập của composer.
  - Tin kênh `turn` (`{type: "turn", feature_id, running, ended?}`): sống, `Lines` bỏ qua nên không vào log; `GET /api/chats` có thêm `running` cho mỗi chat. Tin `delivered`, tin `decision` và `ask` của một lệnh gọi tool cũng sống, không vào log.
  - Mọi `trace` mang `at` (giây unix lúc kênh đẩy tin), để transcript tính thời gian của một khối tool; `result` có thêm `context_window` (chỉ Claude) cho vòng ngữ cảnh ở dòng trạng thái.
  - Theme tối là mặc định (theme sáng chỉ khi người dùng đã chọn `light`).
  - Cảnh thành phố trên sân thượng thay cho khu vườn của văn phòng 3D.
  - Web vẽ khối kiểu TUI của omp (khung ASCII, mỗi lệnh gọi tool một khối, khối Task cho subagent, suy nghĩ gập) thay cho một dòng gập các bước của lượt; chi tiết ở [web-ui.md](web-ui.md).
  - Kết quả tool lưu dài hơn (40 dòng hay 8 KB, kèm `total_lines`, `clip`, số liệu của Read, Grep, web, subagent, diff gọn, suy nghĩ) để khối vẽ đủ; chat app vẫn 400 ký tự và không thấy suy nghĩ ([agents.md](agents.md)).
  - Lệnh kiểm báo tiến độ sống: tin `job` và `GET /api/jobs`, bộ đọc CLI dựng sẵn `src/widgets.ts` ([harness-loop.md](harness-loop.md)); web có bảng job trên composer và bảng Agents.
  - Web mở vào view Chat: chỉ có chat, một khối ở giữa rộng tối đa 960px; văn phòng 3D chuyển sang view Office (công tắc `Chat | Office` ở đầu panel), bố cục cũ của hrstcrew: office bên trái, chat bên phải ([web-ui.md](web-ui.md)).
  - Picker repo của bản cá nhân có mục "Open a folder…" để gõ đường dẫn đầy đủ của một thư mục bất kỳ; hrstcrew chỉ cho chọn các repo đã có project ([auth-and-settings.md](auth-and-settings.md)).
- Thay đổi của developer (2026-11-23), các chỗ luxebots đi xa hrstcrew ([harness-loop.md](harness-loop.md), [vscode.md](vscode.md)):
  - File do tool của VS Code ghi cũng được giữ cho Reject (`HarnessTool.writes`), cả cho coder của feature; hrstcrew để chúng cho Undo của editor.
  - Lệnh kiểm của lobby không chạy khi thay đổi đang mở của chat sửa `checks.toml`, như cổng change của feature; hrstcrew vẫn chạy chúng.
  - `checks.toml` không đọc được thì chat được báo `checks not run: <lỗi>`; hrstcrew lặng lẽ bỏ qua lệnh kiểm.

Đã để lại có chủ ý (cùng danh sách với dòng "Trạng thái" của audit `docs/research/2026-11-22-audit2-clean-code-solid.md`): tên file test chưa đổi theo chủ đề (`*.t<N>.test.ts`); màu vàng của `.r-tech-lead` giữ tới khi chủ repo quyết luật màu (`ai-engineer` đã rời dải vàng sang xanh chanh, link dùng màu chữ, và `colorFor` bỏ dải vàng nên không agent nào khác mặc vàng); `toFixed` của web.

## Chỉ mục chủ đề

Các bullet cũ của mục "Đã có (2026-11-06)" đã tách theo chủ đề, mỗi bullet nằm ở đúng một file.

| File | Nội dung |
| --- | --- |
| [agents.md](agents.md) | Bash, retry và giới hạn thời gian, developer và crew, COMMON.md, router, persona = file, quy tắc chất lượng GĐ1 |
| [harness-loop.md](harness-loop.md) | Lệnh kiểm và flow do repo khai báo, cổng change theo rủi ro và thứ luôn để người xem, Reject là hoàn tác thật, developer ở lobby sửa tới khi xanh, QA thử trên app đang chạy, hồ sơ feature, vòng lái, bảng điểm, routine, `/learn` |
| [lobby-and-gates.md](lobby-and-gates.md) | Flow có cổng từ chat, hộp chọn cổng, gate popup, sửa spec/plan, sự kiện có cấu trúc, vòng đời |
| [vscode.md](vscode.md) | Copilot Chat làm ô chat, Agent mode, tool theo nơi gửi request, ngữ cảnh/ảnh/Stop, lệnh `/` |
| [chat-apps.md](chat-apps.md) | Telegram, Discord và Slack làm ô chat: cài bot, nhận tin (long polling, Gateway, Socket Mode), tin đang viết, phiếu cổng có nút, digest và báo cáo |
| [web-ui.md](web-ui.md) | Design (tối mặc định), bố cục, đầu panel, tấm Settings (Account, Models, Connections, Routines, Scorecard), menu ⋯ của chat, icon, composer, menu lệnh, stream và subagent, khối tool kiểu omp, transcript, dock (hàng đợi, tiến độ, bảng job, bảng Agents, dòng trạng thái), API của chat, CSS, lịch sử, chuông |
| [office.md](office.md) | Văn phòng 3D: cảnh và thành phố ngoài sân thượng, director, trạng thái từng role, khách và cổng |
| [auth-and-settings.md](auth-and-settings.md) | CLI + home, identity, login, `/settings`, quota, model/effort, chi phí theo lượt, project theo workspace |
| [company-server.md](company-server.md) | Chế độ server công ty: khoá cá nhân, project theo (người, workspace), web UI theo người dùng |
| [inbox.md](inbox.md) | Inbox Outlook và Gmail: các hộp thư, sync, tóm tắt, agent inbox và ba tool đọc mail (qua MCP server cho Outlook, hoặc đường fetch), thông báo, lệnh |
| [orchestrator.md](orchestrator.md) | State machine, cổng, review, plan và DAG, chạy tiếp sau restart (tài liệu riêng) |
