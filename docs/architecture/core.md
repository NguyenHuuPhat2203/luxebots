# Harness core

Harness nhiều agent có người duyệt từng cổng, viết bằng TypeScript (Node 24); mục [Module nền và quyết định thiết kế cố ý](#module-nền-và-quyết-định-thiết-kế-cố-ý) ghi các module nền và những chỗ cố ý chọn.

Phạm vi: lớp lõi để một agent có vai trò chạy được trên não AI qua subscription. Chưa có orchestrator, webhook, repo/PR, staging, deploy — làm ở system design.

## Lớp

Sơ đồ: [system-overview](../diagrams/system-overview.html) (các phần và ai nói với ai), [layers](../diagrams/layers.html) (ai được import ai), [agents](../diagrams/agents.html) (các loại agent), [brains](../diagrams/brains.html) (nhà cung cấp và session). Cả bộ và quy ước vẽ: mục [Sơ đồ](#sơ-đồ).

- `src/core/domain.ts`: Value objects: `Role` (7: lead, ba, ai, se, ui, qa, devops), `AgentTask`, `BrainRequest/Result`, `Spec`, `Plan/PlanTask`, `Changeset`, `BugKind`, `Report`.
  - Phụ thuộc: không.
- `src/brains/brain.ts`: hợp đồng `Brain`, `BrainError` (lỗi thử lại được), `Unsupported` (engine không phục vụ được request: không bao giờ thử lại), `FakeBrain`, `costLine`, `runCost` (một `RunCost` từ usage, dùng chung cho Claude và Codex) và `resultEvent` (dòng `result` chung). Không nạp SDK nào: test chỉ cần `FakeBrain` thì không phải nạp SDK, MCP SDK và ajv.
  - Phụ thuộc: domain.
- `src/brains/claude.ts`: `ClaudeBrain` (adapter `@anthropic-ai/claude-agent-sdk`), `Ledger` (chi phí từng session), các hook (`Budget`, `Crew`, `keep`, `stop`), MCP server trong process (`sdkServer`) và `traceMessage` (mỗi loại tin của SDK một hàm). Lỗi của SDK (Claude Code thoát giữa chừng) được bọc thành `BrainError` để `runAgent` thử lại như với Codex.
  - Phụ thuộc: brain, domain, home, SDK.
- `src/brains/codex.ts`: `CodexBrain` (CLI `codex exec --json`, chỉ role đọc) + `WithCodex` (gửi mỗi lượt sang hãng mà model của nó chỉ), xem "Codex" trong [agents.md](agents.md).
  - Phụ thuộc: brain, proc, domain.
- `src/brains/sessions.ts`: `SessionStore` + JSON / in-memory; key `(channel, who)`, channel = feature id hoặc id chat (`""` = lobby mặc định), who = role, hoặc `department:<tên>` cho phòng ban custom và bàn thư của inbox dùng trong chat đó.
  - Phụ thuộc: domain.
- `src/memory/index.ts`: điểm vào của `src/memory/`: `Memory` nối các phần trên một file SQLite (`<project>/memory.db`), mỗi nơi gọi lấy đúng phần mình cần (không có method chuyển tiếp): `harness` (`HarnessMemory`: cái các cổng ghi), `agents` (`AgentMemory`: recall, remember, forget, brief), `human` (`HumanMemory`: cái người thấy và đổi), `cleanup` (`MemoryCleanUp`: lint, propose, apply). Dưới chúng: `model` (kiểu và hằng), `store` (SQL), `entities`, `notes`, `facts` (nơi duy nhất `INSERT INTO fact`). Fact về feature, file và chủ đề; xem "Bộ nhớ của agent" trong [agents.md](agents.md).
  - Phụ thuộc: compat, wire.
- `src/memory/tools.ts`: các tool `recall`, `remember`, `forget` của agent (`memoryTools(agents, who, write, told)`), chỉ dùng `AgentMemory`. `src/memory/export.ts`: `exportVault`, ghi graph thành vault Obsidian từ `HumanMemory.vault()`.
  - Phụ thuộc: memory, domain.
- `src/agents/agents.ts`: Persona từ file; kind: `BusinessAnalystAgent`, `CoderAgent`, `ReviewAgent`, `TechLeadAgent` (chỉ lập plan), `DeveloperAgent`, `DepartmentAgent` (phòng ban custom: tool đọc, 40 lượt, $2, không subagent), `RouterAgent`.
  - `agent(role, …)` factory.
  - `CONSULTANTS` (consultant của tech-lead: sáu role flow; `Roster.consultants()` thêm consultant custom), `CREW` (subagent review/test của developer).
  - Cấu hình nối dây của agent (`subagents`, `functions`, `kit` editor cho mượn, `cacheTtl`, `steers`, `beforeWrite`, `beforeStop`, `idleS`, `runS`) đi qua `AgentOptions` lúc dựng; trường của `Agent` là private. `run` trả `Done<T>` = `{output, cost, usage}`: usage của lượt không nằm lại trên agent. Tool editor cho mượn được áp ngay trong constructor, trước `functions`, nên không còn `lend()` ghi đè lên bộ công cụ.
  - Phụ thuộc: brain, sessions, domain.
- `src/agents/roster.ts`: Agent custom từ file.
  - `.luxebots/agents/<name>/*.md` (sắp bằng `comparePaths`, nối lại = system prompt, không cắt gọt) + `agent.json` (`{"role": "software-engineer"}` → thay persona role built-in; không `role` → consultant cho tech-lead, `description`/`tools` tuỳ chọn). Một `agent.json` hỏng (JSON sai, role lạ, sai kiểu) chỉ làm bỏ thư mục đó; lý do hiện trong `/agents` (`Roster.describe`), không ném lỗi.
  - `Agent.name` = tên folder hoặc role.
  - `/agents` liệt kê.
  - Phụ thuộc: agents.
- `src/std/background.ts`: `Background.spawn/waitIdle/stop` — task nền dùng chung; `stop` huỷ hết và chờ tới khi không còn task.
  - Phụ thuộc: không.
- `src/orchestrator/`: **Chỉ flow**: state machine, `EventStore` (events) + `Links`, port `Humans`, `Orchestrator.handle/startFeature/restart` — xem `orchestrator.md`. `Orchestrator` không phơi trường ghi được: `store`/`sessions` private (`featureIds()`, `session()`), cái biết lúc dựng (`remote`, `onState`, `editorKit`, `sleep`) qua options, còn `settings` và `roster` là option bắt buộc; `rateLimit()` và `runChecks()` chuyển cho `AgentRunner`. `runner.ts`: `AgentRunner.run(fid, RunAgent, signal)` chạy một việc của agent (thử lại, chờ quota, brief, checks, QA trên app đang chạy) và trả sự kiện cho `Orchestrator.handle`; output của agent giữ kiểu `FlowOutput` cho tới lúc thành event, và `checks.toml` đọc một lần cho mỗi job change. Payload của sự kiện có kiểu (`Payloads`, `newEvent`, `payloadOf(e, kind)` ném khi đọc sai loại). `slips.ts` giữ chữ của phiếu cổng và prompt review (`specText`, `criterionLines` bỏ tiêu chí chuỗi của log cũ, `leftOpen`); `record.ts` là hồ sơ feature. `conductor.ts`: `Conductor` (`Orchestrator.conductor`, lobby dùng chung), nhạc trưởng của cả project: việc nào giữ file nào, task nào chờ, lần ghi nào bị từ chối; xem "Nhạc trưởng" trong [orchestrator.md](orchestrator.md).
  - Phụ thuộc: agents.
- `src/core/uilog.ts` (tầng 3): `UiLog` (log của những gì con người đã thấy theo kênh: chat, tìm kiếm; `load` trả `ChannelMsg[]`), `chatSource`, `SEARCH`. Không thuộc flow nên nằm ngoài `orchestrator/`. Tính tổng chi phí chat từ dòng `result` bằng kiểu `RunCost` của domain, không giữ bản chép kiểu.
  - Phụ thuộc: compat, domain, wire. Dưới tầng 3 không ai import nó.
- `src/repo/shadow.ts` (tầng 2): ảnh chụp git của thư mục làm việc quanh một lệnh shell (`Shadow.open/close`), trong git dir riêng, không đụng git của repo; `Changes.shellWatch` dùng nó. Xem "Lệnh shell trong thay đổi" trong [harness-loop.md](harness-loop.md).
  - Phụ thuộc: aio, compat.
- `src/repo/cochange.ts` (tầng 2): file nào hay đổi cùng nhau, đọc từ `git log` (`cochange(cwd)` trả `Graph`, `coupled(pair)`), đọc lại khi HEAD đổi; nhạc trưởng dùng nó để bắt task chờ.
  - Phụ thuộc: repo.
- `src/repo/trust.ts` (tầng 3): `Trust`, câu trả lời "chủ có tin repo này không", lưu ở `<project>/trust.json` (không bao giờ trong repo: file của repo không tự nói thay mình được). Chưa tin thì file của repo không quyết gì; tin là tin `checks.toml` đúng như lúc đọc (hash của nó được ghim). Xem "Tin repo" trong [harness-loop.md](harness-loop.md).
  - Phụ thuộc: flow, checks, compat.
- `src/integrations/git_host.ts` (tầng 1): GitLab và GitHub như nơi một nhánh thành MR/PR. Mọi khác biệt giữa hai host nằm trong một bảng `PROVIDERS` (địa chỉ công khai, user khi push, tên gọi và ký hiệu của request, hàm dựng adapter, hàm hỏi tài khoản của token): thêm host thứ ba là thêm một mục, và `Record<GitProvider, …>` bắt lỗi biên dịch nếu thiếu. `GitHost` (Strategy: `GitLabHost`, `GitHubHost`, `FakeGitHost`) chỉ còn việc của một project; việc "token này của ai" tách ra `Hosts.account` (trước đó `verify()` nằm trên `GitHost` nên phải dựng project giả `_/_`). Cùng `parseRemote`, `prRef`/`prLabel` (`!12`, `MR !12`), `GitHostError` (tạm thời theo mã HTTP) và `HostDown` (không có câu trả lời), `scrubToken`.
  - Phụ thuộc: compat, wire.
- `src/repo/worktree.ts` (tầng 2): worktree git của một feature, từ lúc tạo trong thư mục sandbox (`makeBranchName`, `createWorktree` kèm `[git] setup` và file dấu `.ready`) tới commit và push (`commitAndPush` idempotent, token chỉ đi trong `GIT_CONFIG_*`), rồi `removeWorktree`. Lỗi là `WorktreeError`, hoặc `Unreachable` khi remote không trả lời (đáng thử lại); luật tên ref và remote dùng chung với `checks.ts` qua `safeRef`/`safeRemote` của `repo/repo.ts`. `runGit` ở đây dựng trên `std/proc` vì phải dừng cả cây process của git khi hết giờ hay Stop; truy vấn chỉ đọc vẫn đi qua `repo.gitRun`.
  - Phụ thuộc: aio, compat, proc, repo, git_host.
- `src/core/git_config.ts` (tầng 2): các host git chủ đã nối, ở `<home>/git.json` (quyền `0o600`): token được hỏi host trước khi lưu, `status()` không bao giờ lộ token, và token chỉ rời module dưới dạng thứ một lần push cần (`resolve` trả `auth` cùng `scrub`, không có hàm đọc token).
  - Phụ thuộc: compat, wire, git_host.
- `src/chat/queue.ts` (tầng 3): `FollowUpQueue`, các follow-up (thẻ xếp hàng, gửi sau lượt) người xếp hàng theo chat khi developer đang làm; mỗi lượt kết thúc `done` thì gửi đúng một thẻ, lưu ở `<project>/queue.json`. Xem "Tin gõ từ chat web" trong [lobby-and-gates.md](lobby-and-gates.md).
  - Phụ thuộc: compat, domain, wire.
- `src/chat/lobby.ts`: `Lobby.say`: cửa duy nhất con người gõ.
  - Mỗi tin qua router (im lặng) → phòng ban: IT → `DeveloperAgent` (writer duy nhất, crew `review`/`test` là subagent), phòng ban custom → session riêng.
  - Mỗi chat một lượt một lúc (`locks`: lượt sau chờ vì dùng chung session của chat; chat khác chạy song song); tin gõ lúc developer của chat đang làm đi vào lượt đó (`Lobby.tell`, từ web hoặc "Steer with message" của VS Code, xem "Lái khi đang làm" trong [agents.md](agents.md)). Hàng đợi lái, tin chưa đọc và tin mang sang lượt sau nằm trong `Steering` (`src/chat/steering.ts`, cùng tầng với `changes` và `approvals`); `Lobby` giữ một cái và chỉ gọi nó. Vòng lệnh kiểm của lượt developer (Stop hook) là một module riêng `src/chat/turn_checks.ts` (`turnChecks`, tầng 3).
  - Mỗi lượt có một handle theo chat (`handles`): `stop(chat)` hủy hết lượt đang chạy và đang chờ, `running(chat)` cho biết chat còn lượt không, option `onTurn(chat, running, ended?)` báo lúc lượt đầu bắt đầu và lượt cuối xong (`ended` = `done`, `stopped` hoặc `failed`, cái tệ nhất thắng); `Channels.turn` đẩy nó ra SSE thành tin `turn`.
  - Phụ thuộc: orchestrator, agents.
- `src/chat/context.ts`: `Context.new/clear/compact(channel)`: thao tác lên context window (session Claude), không chạm state/cost.
  - Phụ thuộc: sessions, brain.
- `src/ui/commands/`: Lệnh `/…` → đúng 1 đối tượng: auth / settings / context / orchestrator.restart (`/delete`) / git hosting (`/git`) / log (`/search`) / thư mục bộ nhớ (`/memory`). `table.ts` là bảng `COMMANDS` duy nhất và luật "gõ ở đâu" (`secretRefusal`, `appBarred`), `part.ts` kiểu `Part`/`Call`, `index.ts` `Commands`, mỗi mảng một file (`auth`, `setup`, `session`, `features`, `inbox`, `git`, `retro`, `memory`, `apps`); xem "Lệnh theo mảng" trong [lobby-and-gates.md](lobby-and-gates.md).
  - Phụ thuộc: trên.
- `src/ui/server.ts`: `createApp(s, editor, users, period, light)` chỉ ghép route (`http.ts`: `router`, `authed`) và vòng đời; `light` = không có gì chạy khi không ai gọi (app của chat terminal, xem [tui.md](tui.md)). `POST /api/lobby` là input duy nhất (`/` → commands, còn lại → lobby). Body request không phải object JSON → 400; trả lời phiếu cổng có tên cổng sai trong key → 409. Handler theo mảng ở `routes/` (`session`, `features`, `chat`, `slips`, `changes`, `memory`, `settings`, `static`). `cli.ts` `compose` dựng mọi thứ cả process dùng chung (Inbox, map `apps` các bridge chat, hub, endpoint editor, `Projects`; xem [chat-apps.md](chat-apps.md)); bản cá nhân không có inbox hay bot thì chạy không có chúng.
  - Phụ thuộc: trên. Tách ra `http.ts` (Req, sendJson, sse, `router`, `authed`), `projects.ts` (`Projects`: `for`, `current`, `use`, `openKnown`), `project.ts` (Project, buildProject, `Channels` với `human`, `state`, `trace`, `turn`, `job`, `slip`, `settle`, `delivered`), `lines.ts` (Lines), `ui/editor/chat.ts` (endpoint VS Code: `resumeTurn`, `settleStalled`, `newTurn`), `ui/editor/messages.ts` (đọc tin của request editor), `ui/editor/picker.ts` (mọi loại phiếu, cổng, `change` và tool, thành bộ chọn câu hỏi của VS Code và đọc câu trả lời về: `slipQuestion`, `answerSlips`; câu trả lời hỏng hay không phải chuỗi thì coi như phiếu vẫn đang chờ, không ném lỗi). Tin của kênh SSE là `ChannelMsg` trong `core/wire.ts`.

Thư mục trong `src/` chia theo khu vực (`std`, `core`, `repo`, `brains`, `agents`, `memory`, `mail`, `integrations`, `orchestrator`, `chat`, `reports`, `ui`), không theo tầng: tầng chạy xuyên qua các thư mục. Thứ tự tầng (trong `tests/layers.test.ts`, `LAYERS`; một module chỉ import module ở tầng trước nó, cùng tầng hay cùng thư mục cũng không được; riêng `memory`, `orchestrator`, `ui` là package, file bên trong import nhau tự do): `std/{aio,compat,difflib}`, `core/wire` → `repo/{repo,undo,widgets}`, `std/{toml,proc}`, `core/flow`, `mail/{oauth,mime}`, `integrations/*` → `core/{domain,home,users,git_config}`, `std/background`, `repo/{checks,shadow,cochange,worktree}`, `brains/auth` → `brains/{brain,sessions}`, `core/{settings,uilog}`, `repo/{browser,trust}`, `memory`, `mail/{graph,google}`, `chat/{changes,approvals,steering,queue,turn_checks}` → `brains/{codex,claude}`, `mail/source` → `agents/agents`, `mail/mailboxes` → `agents/roster`, `mail/inbox` → `orchestrator` → `chat/{lobby,context}`, `reports/*` → `ui` (cùng `cli.ts`). Module mới phải vào `LAYERS`.

Quy tắc đặt chỗ: đụng `events`/state → Orchestrator · session id → Context · prompt tự do → Lobby · auth → Auth · chuỗi lệnh → commands.

**Tech-lead = planner.** `TechLeadAgent` chỉ chạy trong feature: session `(fid, tech-lead)` (`run`, output `Plan`, có thể hỏi consultant qua subagent); phòng ban custom dùng `DepartmentAgent` với persona riêng, session `department:<tên>` trong chat (không phải role tech-lead). Model plan: `/settings tech-lead` > model của feature.

**Tên role viết đầy đủ** (2026-11-10):

- `business-analyst`, `ai-engineer`, `software-engineer`, `ui-engineer`, `quality-assurance`, `devops-engineer`, `tech-lead`, `conversationalist`;
- phòng ban mặc định `it-department`;
- session phòng ban custom `department:<name>`.

Đây là định danh thật (enum `Role`, thư mục `personas/`, khoá session/settings, schema plan, web UI).
State cũ dùng tên ngắn không đọc được: xoá `events.db` + `sessions.json` trong `.luxebots/projects/*`.

**Một cửa (UI).** Chỉ gõ ở lobby.
Lobby có nhiều **chat** (2026-11-11): mỗi chat là một kênh log + session riêng (`AgentTask.channel` = id chat):

- `""` (web mặc định), `web:<hex>`, `vscode:<hex>` (một chat mỗi cuộc hội thoại Copilot).
- Id chat luôn là `""` hoặc có `:`, feature id là 8 hex trần, `UiLog.chats()` dựa vào đó.
- `/clear`, `/new`, `/compact` tác động lên chat đang chọn.
- Feature không còn màn xem riêng; feature nào đang chờ ở cổng vẫn hiện phiếu Approve/Reject (sửa được spec/plan) ở đầu pane Chat.
- Không chat trực tiếp với role.

## Pattern và lý do

| Pattern | Ở đâu | Lý do tồn tại |
| --- | --- | --- |
| Strategy | `Brain` | Research chốt 3 provider khả dĩ (Claude, Codex, Copilot). Đổi provider = thêm 1 class, agents không đổi. |
| Adapter | `ClaudeBrain` | Cô lập `Options`/`SDKMessage` của SDK khỏi domain; binary `claude` giữ OAuth, harness không chạm token. |
| Template Method | `Agent.run` | Thuật toán cố định: resume session → hỏi brain → lưu session → parse. Role chỉ khai báo prompt/tool/schema/`parse`. |
| Repository | `SessionStore` | Mỗi `(FEAT-ID, role)` giữ một hội thoại qua nhiều webhook; cần sống qua restart host. |
| Simple factory | `agent(role, …)` | Orchestrator map `Role → Agent` không cần `if/elif`; role là data (persona file trong `src/agents/personas/`), kind là class. |

OOP: đóng gói (`Agent` giấu brain/session/budget sau `_`), trừu tượng (`Brain`, `SessionStore`, `Agent`), kế thừa (role agents), đa hình (`Brain.run`, `Agent.parse`).

## Bất biến

- `BrainRequest.tools` vừa **giới hạn** vừa **tự duyệt** tool (`tools` + `allowedTools` trong SDK). Agent đọc-only không bao giờ có `Edit/Write/Bash`.
- Mọi agent có `max_calls` (số lần gọi model) và `max_budget_usd`.
  - `max_calls` là ngân sách mềm theo kiểu omp (2026-11-11, `Budget` trong `brains/claude.ts`): agent chính gọi model đủ số lần đó thì kết quả tool kế tiếp kèm lời nhắc gói lại, một lần (PostToolUse hook; bỏ qua tool của subagent và `StructuredOutput`), và SDK dừng hẳn ở 1,5×.
  - Subagent không spawn subagent (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1`; mặc định Claude Code cho lồng 3 tầng).
  - Chạy thật với haiku: ngân sách 3, yêu cầu đọc 5 file → dừng sau 3 file, báo còn `d.txt`, `e.txt`, không lỗi; với depth 1, subagent còn `Read` nhưng mất `Agent`.
- `session_id` luôn được lưu kể cả khi lỗi, để lần sau tiếp tục thay vì làm lại từ đầu.
- Output của role đi qua `output_schema` (structured output của SDK) → `parse` không regex text.
- `settingSources: ["project"]` cho agent làm việc trên repo (đọc `CLAUDE.md`, `.claude/` của repo) chỉ khi chủ đã tin repo đó (`BrainRequest.trusted`, `/trust`) và lượt không phải của người lạ; còn lại là `[]` (router, repo chưa tin, guest). Không bao giờ nạp settings user của máy host (`CLAUDE_CONFIG_DIR` riêng của luxebots).
- Connector claude.ai của tài khoản đăng nhập (Meetings, Docs, Shopify, …) luôn tắt với mọi agent (`settings.disableClaudeAiConnectors`, 2026-12-03): agent chỉ có tool luxebots giao. Trước đó session của một guest Discord nhận 52 tool của các connector này giữa lượt chạy.
- Tool file của mọi agent bị rào bằng một hook PreToolUse (`fence` trong `brains/claude.ts`, 2026-12-03), cả của subagent:
  - thư mục riêng của luxebots (`home()`: token, đăng nhập, mọi chat) đóng với Read, Grep, Glob, Edit, Write; chỉ mở thư mục ghi chú (auto memory) của chính lượt đó;
  - Edit, Write, MultiEdit, NotebookEdit chỉ ghi trong repo (và thư mục ghi chú): thứ thay đổi của lượt không giữ thì không ai xem được;
  - lượt của người không phải chủ (`read_root`) chỉ đọc trong repo.
- Hook canh gác không bao giờ để một lần gọi lọt khi chính nó hỏng: hook ném lỗi thì lần gọi bị từ chối (`strict`), vì mặc định SDK cho đi tiếp. Hook có thể phải chờ người thì đặt hạn 24 giờ (dài hơn mọi lượt chạy) và tự từ chối trước hạn một phút.
- Bản cá nhân chỉ trả lời request gửi tới chính máy này: `Host` phải là `127.0.0.1`, `localhost` hay `[::1]` (`OwnHostOnly` trong `ui/http.ts`), kể cả GET; còn lại 403 `{"error":"this server answers only its own address"}`. Server công ty được gọi bằng tên riêng và route nào cũng cần khoá nên không áp.
- Thư mục home chỉ chủ của nó mở được: `sealHome()` chạy một lần khi process dựng app (POSIX `0700`; Windows một lệnh `icacls` bỏ kế thừa, chỉ để lại user hiện tại, SYSTEM và Administrators). Không niêm được thì in một câu cảnh báo ra stderr và vẫn chạy.

## Chạy

```bash
npm run check   # tsc --noEmit
npm run lint    # Biome
npm test        # node --test; FakeBrain + FakeHumans, không mạng
```

Smoke thật (tốn quota subscription, ~$0.01): `new ClaudeBrain().run(newBrainRequest({ ..., output_schema }))` trả ``structured = { passed: true, bugs: [] }``.

## Trace và UI

`Brain.run(request, trace)` phát `TraceEvent(kind=delta|text|tool_use|tool_result|diff|result)` cho từng bước.
`Agent.run(task, trace)` chuyển tiếp; `Orchestrator(onTrace=...)` nhận `(feature_id, role, event)`.
Chỉ để người xem, không dùng cho logic.
`delta` = từng mẩu text khi model đang gõ (`includePartialMessages`), UI gộp vào một dòng live rồi `text` thay thế.
Agent có `output_schema` mặc định không viết text (tool → JSON), nên `NARRATE` (trong `agents/agents.ts`) bắt mọi role nói 1–2 câu trước mỗi bước — không có nó thì không có gì để stream.

UI chat (`src/ui/`): React + TS (Vite) trong `web/`, build ra `web/dist`, `node:http` serve + SSE (`Channels` thay Slack; không WebSocket — chỉ cần một chiều server→browser, trả lời là POST).

- `npm start` trong `web/` = Vite :5173 hot reload (dev); `npm run build` trong `web/` ra `web/dist`, server `node src/cli.ts --port 8765` phục vụ thư mục đó. Biến môi trường `PORT`/`REPO` của Makefile cũ không còn: cổng là `--port`, project theo workspace (xem [auth-and-settings.md](auth-and-settings.md)).
- Dark/light: nút theme ở thanh trên cùng, nhớ qua `localStorage`, mặc định tối.
- Hiệu năng: SSE gom theo `requestAnimationFrame` (một render/frame dù hàng trăm delta); tab bị ẩn thì gom bằng timer, vì trình duyệt dừng frame ở tab ẩn mà phiếu mới vẫn phải tới chuông (2026-11-24). Dòng transcript `memo`.
- Transcript: text, `⚙ tool`, `↳ result`, diff màu (từ `structuredPatch` của Edit/Write), `✔ result`, card cổng Approve/Reject.
- Đã chạy thật 2026-11-05 end-to-end, $0.26–0.48/feature.

## Chưa làm

- Adapter Slack (`SlackChannel`) và endpoint nhận interaction — hợp đồng trong `orchestrator.md` (chỉ có `integrations/slack.ts`, gửi một chiều).
- Staging bằng compose, deploy script, `ReleaseSet` (Plan 2: Auto Deploy & Monitor sau `PR_MERGED`, xem "Staging và deploy" trong `orchestrator.md`).
- MCP tools ngoài: chưa cần; `BrainRequest.functions` (in-process) có sẵn khi cần.
- `CopilotBrain`.

## Module nền và quyết định thiết kế cố ý

Module nền và dịch vụ chung của `src/`:

- `src/std/aio.ts` (tầng 0): phần asyncio mà Promise không có: `Lock`, `Queue`, `Event`, `sleep`, `timeout`, `abortable`, `spawn` (trả `Handle` có `signal`), `isAbort`. Huỷ = một `AbortSignal` đi xuống mọi chỗ chờ; `isAbort` phân biệt nó với lỗi thật.
- `src/std/compat.ts` (tầng 0): nhà duy nhất của các hàm nhỏ: `ValueError`, `KeyError`, `OSError` + `isOSError`, `Json`, `errorText`, ngày giờ (`isoSeconds`, `isoDate`, `hourMinute`, `dayMonthTime`), `splitLines`, `pyRepr` (repr của một chuỗi), `pyReprJson` (repr của giá trị JSON: `None`, `True`, list, dict), `pyStr` (str của giá trị JSON: chuỗi giữ nguyên, còn lại là repr), `pyDumps`, `fixed(x, n)` (f-string `.nf` của Python: làm tròn hoà về chẵn; bên trong là `pyRound`, không export), `pyG` (`%g`), `relativeTo`, `readJson` (JSON hỏng thì lỗi nêu tên file), `isFile`/`isDir`/`resolveReal`, `which`, `sha256Hex`, `comparePaths`, `pieces` (cắt tin dài, không cắt giữa cặp surrogate), `reason`. Không file nào giữ bản chép riêng; `core/domain.ts` chỉ còn một hàm riêng `scalarStr` cho số vô hướng của `describe`.
- `src/std/difflib.ts` (tầng 0): `SequenceMatcher` (có autojunk), đúng phần `difflib` mà `repo/undo.ts` và `repo/browser.ts` dùng.
- `src/core/wire.ts` (tầng 0): chỉ kiểu, không import gì: dạng JSON mà server trả cho web UI (`StatusBody`, `FeatureSummary`, `Chat`, `BotStatus`, `AccountStatus`, `SettingsStatus`, `InboxStatus`, `RoutineStatus`, `Scorecard`, `ProposalRow`, `RateLimit`, `CommandRow`, `JobView`, `JobMsg`, `JobsBody`). Handler và `status()` của server trả đúng các kiểu này; `web/src` `import type` từ đây, không giữ bản chép tay. Chỉ kiểu, nên body không đổi một byte.
- `src/std/toml.ts` (tầng 1): bộ đọc TOML nhỏ (`parseToml`) cho `checks.toml`: bảng, mảng bảng, khoá chấm, chuỗi, số, bool, mảng, bảng inline; không đọc ngày giờ.
- `src/std/proc.ts` (tầng 1): tiến trình con: `launch` (cả `.cmd` trên Windows), `exec` chờ có hạn giờ và gom output (`onOutput` nhận chữ mới mỗi 500 ms), `stop` dừng cả cây con. Không biết gì về checks.
- `src/core/flow.ts` (tầng 1): phần thuần của `checks.toml`: `Flow`, `HoldRules` (bảng `[change_gate]`), `CheckResult` và chữ của nó; cùng `gateKey`/`gateOfKey` (khoá phiếu); không file, không tiến trình, để state machine import được.
- `src/repo/widgets.ts` (tầng 1): những gì đầu ra của một CLI quen nói (số test, lỗi kiểu, thời gian build), đọc không cần model: `reader` cho lệnh đang chạy, `viewOf` cho đầu ra đã xong; thuần. Xem [harness-loop.md](harness-loop.md).
- `src/mail/oauth.ts` (tầng 1): đăng nhập của chủ hộp thư vào một nhà cung cấp thư, phần giống nhau của mọi nhà: auth code + PKCE trong trình duyệt hệ thống, token niêm bằng DPAPI, làm mới khi sắp hết hạn, `retire`; lớp `OAuth`.
- `src/mail/graph.ts` (tầng 3): Microsoft Graph không kèm mail: `GraphAuth` (con của `OAuth`) và `graphGet`; module này không import mail.
- `src/mail/google.ts` (tầng 3): Google không kèm mail: `GoogleAuth` (con của `OAuth`) và `googleGet`, `GoogleError`; module này không import mail.
- `src/mail/mime.ts` (tầng 1, thuần): chữ MIME của thư Gmail: `decodeWords`, `bytesText`, `htmlText`, `addresses`.
- `src/mail/source.ts` (tầng 4): các nguồn thư: `MailSource`, `MockSource`, `OutlookSource` (dựng trên `mail/graph.ts`), `GmailSource` (dựng trên `mail/google.ts` và `mail/mime.ts`), `graphThroughMcp` (MCP), `Mail`, `Meeting`, `InboxError`; không có dịch vụ. `mail/inbox.ts` là dịch vụ trên nó và không import ngược.
- `src/mail/mailboxes.ts` (tầng 5, cạnh `agents`): `Mailboxes`, sổ các hộp thư của inbox: loại nào có, đăng nhập và nguồn của từng hộp, chủ hộp, thêm, thay, xoá. `mail/inbox.ts` giữ lịch, kho thư, ghi chú và lệnh.
- `src/cli.ts`: điểm vào (`luxebots`, `serve`, `user`, `chat`): `main(argv)` trả mã thoát, `UsageError` in cách dùng rồi thoát 2; `compose(parts)` dựng mọi thứ cả process dùng chung; `chat(args, deps)` là chat terminal (xem [tui.md](tui.md)). `src/ui/server_record.ts` giữ bản ghi `<home>/server.json`: process nào đang chạy app trên home này; `src/ui/tui/` là client terminal (`Client`, `Screen`, `TuiChat`, `style.ts`) và thuộc tầng `ui`, nên dòng thứ tự tầng không đổi.

**Quyết định thiết kế cố ý:**

- Đăng nhập Microsoft của inbox chạy trong trình duyệt hệ thống: auth code + PKCE về `http://localhost:<cổng>` do server `node:http` tạm nhận (không dùng device code, để hợp app registration có redirect `http://localhost`). Chi tiết ở [inbox.md](inbox.md).
- Inbox đọc cả Outlook và Gmail (2026-11-24): nhiều hộp trong một inbox (`outlook`, `gmail`, `mock`; `inbox.json` có `mailboxes`), đăng nhập Google cùng khung `OAuth` (redirect `http://127.0.0.1:<cổng>`, cần client secret), token `outlook.token` và `gmail.token`. `/inbox outlook <client-id> <tenant-id>` thay `/inbox setup`; thêm `/inbox gmail`, `/inbox login [outlook|gmail]`, `/inbox remove`; `GET /api/inbox` trả `mailboxes` thay `source` và `owner`.
- Một hộp thư lỗi không dừng hộp kia: ghi chú `inbox: could not fetch <Nhãn>: <lý do>` một lần mỗi lý do, và dòng lỗi trong danh sách, `/inbox` và bản tổng hợp, mà bản tổng hợp vẫn ra đúng giờ.
- Client secret của Google chỉ vào qua web (Settings › Connections): `secretRefusal` từ chối `/inbox gmail …` và `GOCSPX-` ở VS Code, Telegram, Discord và Slack.
- `Orchestrator.restart()` dừng (abort và chờ) các agent của feature đang chạy rồi mới xoá (lệnh `/delete` giữ tên).
- `Orchestrator.handle` chạy `step` trên bản sao trước rồi mới ghi event vào log. Event mà `step` từ chối (ví dụ plan sai dạng) không vào log, nên feature không bị kẹt không replay được.
- `Feature.replay` bắt lỗi của `step`: log không replay được halt đúng feature đó (`its event log cannot be replayed: …`), không làm hỏng `features()` của cả project.
- Flow có cổng tắt/bật được bằng `/settings flows on|off` (lưu trong `settings.json`, đọc trực tiếp, không cần restart) và **mặc định tắt** (tạm thời, để tập trung vào developer agent ở lobby). Code và test của flow vẫn nguyên; khi tắt, mọi lối vào đóng lại và feature cũ bị đóng băng, ẩn đi (log vẫn còn, bật lại thì chạy tiếp). Chi tiết ở [auth-and-settings.md](auth-and-settings.md), [lobby-and-gates.md](lobby-and-gates.md), [orchestrator.md](orchestrator.md).
- Một loại phiếu, một đường trả lời (2026-11-23): gate của feature, `change` của developer ở chat và `tool` chờ duyệt đều là phiếu (`slip`; trên dây là tin `ask`, kiểu `SlipMsg`) có `kind` (`gate`/`change`/`tool`) và `key` luôn mở đầu bằng kind; web, `/approve`, `/reject`, nút của app chat và hộp chọn của VS Code đều đi qua một phễu (`ui/slips.ts`: `GET /api/slips`, `POST /api/slips/answer`), ai trả lời trước thì thắng. Chi tiết ở [lobby-and-gates.md](lobby-and-gates.md).
- Developer ở chat có duyệt thay đổi (`changes.ts`): file nó ghi gom thành một change, chạy lệnh kiểm của repo, đủ điều kiện (`flow.selfPass`, cùng luật với cổng change của feature) thì tự qua, không thì thành phiếu `change` để người duyệt; Reject trả file lại và mở lượt làm lại. Developer không bao giờ chờ phiếu này. Chi tiết ở [harness-loop.md](harness-loop.md).
- Chế độ approval như omp (`/settings approval yolo|exec|always-ask`, mặc định `yolo`; `exec` là tên mới của `write`, `settings.json` cũ vẫn đọc được): tool của developer chờ người duyệt trước khi chạy (phiếu `tool`, duyệt một lần, duyệt cả chat hoặc từ chối kèm lời cho model). Chi tiết ở [agents.md](agents.md) và [auth-and-settings.md](auth-and-settings.md).
- Lái như omp: tin người gõ khi developer đang làm là `steer` (đi vào lượt đang chạy) hoặc `follow_up` (lượt kế tiếp); tin `delivered` báo agent đã đọc, lấy từ `user_message_uuids` của SDK, nếu frame không có danh sách thì dự phòng bằng frame `assistant` kế tiếp của agent chính. Tin chưa tới agent rút lại được, và Stop trả chúng về ô soạn. Chi tiết ở [agents.md](agents.md).
- `/retro` thay báo cáo lái cũ: gom cái hay sai lặp lại qua mọi change của developer và mọi feature, mỗi chỗ một luật hay một check đề xuất; `/retro apply <n>` cho developer đưa đề xuất vào file. Chi tiết ở [harness-loop.md](harness-loop.md).
- `/stats` đếm cả change của developer ở chat cạnh các feature: số change, đã duyệt, tự qua, bị trả lại, check đỏ nhiều nhất, tiền mỗi change qua được, theo tuần. Chi tiết ở [harness-loop.md](harness-loop.md).
- Bốn thay đổi cố ý (2026-11-24):
  - lệnh shell của developer ở chat được giữ trong change (`repo/shadow.ts`, `BrainRequest.watch_shell`, `HarnessTool.shell`), nên Reject trả cả file mà `Bash` hay terminal của editor đổi. Xem [harness-loop.md](harness-loop.md) và [agents.md](agents.md);
  - hàng đợi follow-up là của server (`chat/queue.ts`): một thẻ cho mỗi lượt kết thúc `done`, mọi tab thấy cùng hàng đợi, dừng khi lượt `stopped`/`failed` và sau khi khởi động lại. Xem [lobby-and-gates.md](lobby-and-gates.md) và [web-ui.md](web-ui.md);
  - tin chỉ có ảnh gửi được: route nhận khi có chữ hoặc ảnh, lobby bỏ qua router, model không nhận khối text rỗng, tiêu đề chat là `N image(s)` (cả app chat, xem [chat-apps.md](chat-apps.md));
  - thông báo của hệ điều hành: chuông có nút "Desktop alerts" (mặc định tắt) báo phiếu mới và lượt xong hay lỗi khi trang không được nhìn (`web/src/alerts.ts`). Xem [web-ui.md](web-ui.md).
- `repo.fingerprint` và `repo.mapOf` là async (`execFile` và `fs/promises`): git chạy lâu không chặn event loop.
- Ctrl+C / SIGTERM: đóng server và mọi kết nối, chờ `app.stop()` tối đa 5 giây rồi `process.exit(0)`, để SDK kill các process `claude` con.
- Mọi chỗ sắp xếp đường dẫn dùng `comparePaths` (không phân biệt hoa thường trên win32, như Windows), để thứ tự danh sách và prompt không lệch giữa các máy.
- Từ chối bí mật: hai luật trong `ui/commands/table.ts`, cả hai do `Commands.run` hỏi. `secretRefusal(said, via)` dùng cho mọi đường vào (VS Code, Telegram, Discord): chặn `sk-ant-`, `hooks.slack.com/`, `GOCSPX-` và `/inbox gmail` (client secret Google), `/login`, `/code` và `/<app> token`; lệnh có thật không phải app chat (`/search token`, `/learn token`) vẫn chạy, `/<từ lạ> token` vẫn bị chặn. `appBarred(cmd, apps)` chỉ cho chat của Telegram và Discord: `/logout` và `/<app>` (lệnh riêng của các app) bị từ chối ở đó, không phải khi gõ ở web hay VS Code. Web UI không qua `secretRefusal`: bí mật vào harness bằng web là chủ ý (nơi gõ `/login api`, token bot, URL Slack, client secret Google). Xem [chat-apps.md](chat-apps.md), [vscode.md](vscode.md).
- Câu trả lời dài của Telegram cắt qua `pieces` chung với Discord: không bao giờ cắt giữa một cặp surrogate (emoji).
- Diff trang của QA trong browser giữ các dòng nội dung bắt đầu bằng `--` hay `++` (bản đầu lọc mất chúng; luxebots dựng dòng từ `getOpcodes`).
- `checks.toml` thiếu trường thì báo bằng lời, nêu tên trường và file, thay vì `'run'` của KeyError.
- `effort` từ body web được chuẩn hoá ngay ở rìa (`/api/lobby`, endpoint editor): giá trị không có thật thành `null` (router quyết), như "auto".
- Dòng chặn chi phí ghi `limit 10.00`.
- Routine một loại duy nhất theo thứ tự `memory > cleanup > report > news` ở mọi chỗ (lobby, `reports/routines.ts`, `/routine`).
- Dòng tool của VS Code và app chat in khi tool xong, dạng đầu khối của web (`[+] Read a.ts - 58 lines - 0.4s`); agent của feature in `[/] role fid` và `[+] role fid - …`.
- Prompt của tech-lead nêu role coder bằng tên thường (`ai-engineer, software-engineer, ui-engineer`).
- Trạng thái Discord ghi "To reach it: Add the bot …" kèm link mời.
- `ClaudeBrain`: chỉ lỗi của luồng SDK mới thành `BrainError` (thử lại được); lỗi ghi `Ledger` hay lỗi callback trace sau khi lượt chạy đã xong không bị bọc, nên lượt đã trả tiền không bị chạy lại.
- `ClaudeAuth.loggedIn()` nhớ câu trả lời 30 giây, và một lần hỏi bắt đầu trước khi đổi credential không được lưu câu trả lời cũ (bộ đếm thế hệ).
- Tiêu chí dạng chuỗi trong log cũ bị bỏ qua ở phiếu spec và hồ sơ feature.
- `tools` của request editor không phải mảng thì coi như không có tool, không ném lỗi.
- `/help` và bảng lệnh của web (`GET /api/commands`) cùng dựng từ một bảng `COMMANDS` trong `ui/commands/table.ts`: mỗi dòng `/lệnh <đối số> (mô tả)`, một app chat mới tự có một dòng `chat from <nhãn>`. Chữ và thứ tự khác `HELP` viết tay của bản đầu.
- Lệnh không có trong app (build không có phần đó: `/inbox`, `/routine`) trả một câu chung `<lệnh> is not available in this app` (bản đầu: "the inbox is…", rồi "… on a company server yet", cả ở app của chat terminal).
- Câu "Fetch now" sau `/inbox mock` và sau một `/inbox login …` đã đăng nhập phụ thuộc nơi gõ: web có nút nên chỉ "Fetch now in Settings › Connections.", VS Code và các app chat chỉ có lệnh nên "Fetch now with /inbox."; cách dùng và lỗi không có câu ấy.
- Codex: tham số mà engine không có (tool, subagent, `after_edits`, `max_calls`, ngân sách, sandbox, `cache_ttl`, `steers`, hook) được nêu cuối prompt bằng "(Unavailable on this engine: …)" (bản đầu chỉ nêu tool); effort không hợp lệ thì bỏ cờ `model_reasoning_effort` (bản đầu luôn truyền cờ đó).
- Ghi chú chạy tiếp sau restart (`picking up after a restart: …`) gọi việc là `staging` hoặc `deploy` thay vì tên class.
- Body request của web không phải JSON hợp lệ hoặc không phải object thì trả 400 kèm lý do ("the body is not valid JSON", "the body must be a JSON object"); `/api/lobby` không có `text` kiểu chuỗi cũng 400.
- Update Telegram hỏng đặt `event: <lý do>` vào `error` trong trạng thái của bot (bản đầu không ghi lại) và bot vẫn chạy tiếp.
- Routine báo cáo giữ lý do khi git không cho kết quả: `(git is not installed)`, `(git: fatal: not a git repository…)`, `(git did not run: …)`; một bộ chạy git duy nhất (`repo.gitRun`), `repo.git` chỉ trả `Buffer | null`.
- Một quy tắc làm tròn trong `src/`: mọi số tiền và số hiển thị qua `fixed` (hoà về chẵn, như f-string của Python), kể cả `cost_usd` của inbox lưu bằng `fixed(total, 4)`. Chi phí trong danh sách routine trước đây dùng `toFixed` (hoà lên, `$0.063`); nay `$0.062`. Ngoại lệ: web vẫn định dạng bằng `toFixed` của JS (chỉ để hiển thị; web không import được `std/compat.ts`, và chi phí tính từ giá token hầu như không rơi đúng vào hoà nhị phân ở 3 chữ số).
- Một giá trị không phải thành viên của enum (`Gate`, `Role`, `EventKind`, `Verify`, `BugKind`) được nêu như Python: `'x' is not a valid Gate`, giá trị thiếu hay `null` là `None` (một hàm `member` ở `core/domain.ts`; trước đây hai hàm, và `gate` thiếu hiện `undefined`).
- Tên feature qua một hàm `title(f)` (`orchestrator/state.ts`): tiêu đề của spec (cũng gộp trên một dòng và cắt ở 80 ký tự, 79 cộng `…`, cùng luật với yêu cầu), không có thì yêu cầu gộp trên một dòng (quá 80 ký tự thì cắt còn 79 và `…`), yêu cầu rỗng thì id của feature. Dùng ở pane Work (Waiting for you), báo cáo routine, tên feature trong bộ nhớ (nguyên văn `title(f)`) và hồ sơ feature.
- `Unsupported` (Codex không có CLI, request cần tool ghi, `WithCodex` không có Codex) là một lớp lỗi riêng, không phải `BrainError`: `runAgent` dừng ngay, không thử lại (trước đây coi như lỗi thử lại được).
- Trả lời phiếu cổng có `gate` sai trong key thì trả 409 `nothing waits at <key> in <kênh>` (không còn route `decide` với body `gate`; trước đây 500).
- Một plan do người sửa thiếu khoá thì lỗi là `invalid plan: missing <khoá>` (trước đây `invalid plan: 'role'`).
- `inbox.json` hay `routines.json` hỏng (JSON sai) thì lỗi nêu tên file (`<file>: <lý do>`) qua `readJson`.
- `inbox_read` với số thư là JSON `null` trả `error: no mail #: the numbers are in the /inbox list` (trước đây `#None`).
- `/api/scorecard`: `cache` là `null` khi chưa có số (trước đây `{}`).
- Ảnh trong request editor hay tin Discord có loại khác `jpeg/png/gif/webp` bị bỏ qua (trước đây cứ gửi đi).
- `Roster.copyTemplate` chỉ nhận tên có thật trong `Role`: tên rỗng, `developer` hay thư mục lạ bị từ chối với danh sách template.
- Chờ giữa các lần thử lại và chờ quota (`sleep`) là option của `Orchestrator`/`AgentRunner`; chỉ test truyền, chạy thật dùng `sleep` thật, chữ và độ trễ không đổi.
- `proc.stop` trên POSIX gửi SIGTERM cho cả nhóm tiến trình rồi SIGKILL sau một quãng chờ (`STOP_GRACE_MS`), để một check bỏ qua SIGTERM không giữ `stop` mãi.
- Một mẫu `change_gate.paths` sai bị từ chối ngay lúc đọc `checks.toml` (nêu mẫu và file).
- Lỗi của agent (`AgentError`) mang tên chính agent đó: `developer:`, `<tên phòng ban>:`, `inbox:`.
- Một TTL cache do người sửa tay trong file settings mà không phải `5m` hay `1h` thì coi như chưa đặt (mặc định).
- Hết giờ chờ đăng nhập báo `not signed in to Microsoft: no answer from the browser in time` (Google: `not signed in to Google: …`); redirect có state mà không có code và không có mô tả lỗi vẫn giữ câu cũ. Lý do một lần đăng nhập bị từ chối là `error_description`, không có thì `error` (Google chỉ gửi `error=access_denied`).
- `LUXEBOTS_EDITOR_TOOLS` mang giá trị không phải `mcp`, `wrap`, `native` thì dừng lúc khởi động với lỗi cách dùng; giá trị rỗng coi như chưa đặt (mặc định `mcp`). Dòng `repo …` lúc khởi động in đường dẫn thật, cái khoá project được lưu theo.
- Slack hai chiều (2026-11-23): ngoài webhook một chiều (`integrations/slack.ts`), luxebots có một bot Slack nhắn riêng (DM) như Telegram và Discord, dựng trên `ChatBridge`: `src/integrations/slack_bot.ts` (Web API, Socket Mode) và `src/ui/chat_apps/slack_chat.ts`. Khác hai app kia: hai token (`xapp-` cho Socket Mode, `xoxb-` cho bot, cùng nằm trong trường `token` của `slack.json`), lệnh `/` đi qua lệnh Slack `/lux` (Slack giữ tin bắt đầu bằng `/`), cài từ `docs/slack-app-manifest.json`; `secretRefusal` chặn thêm chữ có `xoxb-`, `xoxp-`, `xapp-` ở mọi đường vào trừ web. Webhook một chiều (`/inbox slack`, `slack` của routine) giữ nguyên. Chi tiết ở [chat-apps.md](chat-apps.md).
- Giao diện web (2026-11-23): chi tiết ở [web-ui.md](web-ui.md), [agents.md](agents.md) và [office.md](office.md).
  - Khi agent đang làm, Enter lái tin vào lượt đang chạy (như omp), còn Ctrl/Cmd+Enter hay Ctrl+Q xếp follow-up cho sau lượt.
  - Stop của web: `POST /api/lobby/stop` gọi `Lobby.stop(chat)`; Esc trong composer hoặc nút tròn dừng lượt.
  - Ảnh trong web: `POST /api/lobby` nhận `images` (tối đa 4, mỗi ảnh tối đa 5 MB, png, jpeg, gif, webp; 400 và 413 khi sai; không kèm lệnh `/`; không bao giờ được lái).
  - `@` file: `GET /api/files?q=` (`searchFiles` trong `repo/repo.ts`, tối đa 30 đường dẫn) cho ô nhập của composer.
  - Tin kênh `turn` (`{type: "turn", channel, running, ended?}`): sống, `Lines` bỏ qua nên không vào log; `GET /api/chats` có thêm `running` cho mỗi chat. Tin `delivered`, tin `decision` và `ask` của một lệnh gọi tool cũng sống, không vào log.
  - Mọi `trace` mang `at` (giây unix lúc kênh đẩy tin), để transcript tính thời gian của một khối tool; `result` có thêm `context_window` (chỉ Claude) cho vòng ngữ cảnh ở dòng trạng thái.
  - Theme tối là mặc định (theme sáng chỉ khi người dùng đã chọn `light`).
  - Cảnh thành phố trên sân thượng thay cho khu vườn của văn phòng 3D.
  - Web vẽ khối kiểu TUI của omp (khung ASCII, mỗi lệnh gọi tool một khối, khối Task cho subagent, suy nghĩ gập) thay cho một dòng gập các bước của lượt; chi tiết ở [web-ui.md](web-ui.md).
  - Kết quả tool lưu dài hơn (40 dòng hay 8 KB, kèm `total_lines`, `clip`, số liệu của Read, Grep, web, subagent, diff gọn, suy nghĩ) để khối vẽ đủ; chat app vẫn 400 ký tự và không thấy suy nghĩ ([agents.md](agents.md)).
  - Lệnh kiểm báo tiến độ sống: tin `job` và `GET /api/jobs`, bộ đọc CLI dựng sẵn `src/repo/widgets.ts` ([harness-loop.md](harness-loop.md)); web có bảng job và bảng Agents trong pane Work.
  - Web là các pane người dùng tự xếp (Chats, Chat, Work, Changes, Preview, Office), kéo thả được, lưu trong `localStorage["panes"]`; mặc định Chats | Chat | cột phải (Work, và dưới nó Changes, Preview, Office thành tab) ([web-ui.md](web-ui.md)).
  - Picker repo của bản cá nhân có mục "Open a folder…" để gõ đường dẫn đầy đủ của một thư mục bất kỳ ([auth-and-settings.md](auth-and-settings.md)).
  - Chat terminal (`luxebots chat`) là client của HTTP API, không là `Humans` ([tui.md](tui.md)); nó chọn project bằng header `x-luxebots-repo` ([auth-and-settings.md](auth-and-settings.md)).
  - **Một app cho mỗi home** (2026-11-24): process đang chạy app ghi `<home>/server.json`; lệnh mặc định `luxebots` và `luxebots serve` **từ chối khởi động** cạnh một bản ghi còn sống và nói ai giữ (server hay chat terminal, pid, cổng). Đây là thay đổi hành vi so với trước, khi hai server trên một home chạy được và routine, digest gửi hai lần. Process nghe, ghi bản ghi rồi mới `app.start()`; `App.stop()` huỷ và chờ các lượt chat và lượt chạy feature mà request đã khởi (`Background.stop`), nên chat tự dựng app không để lại gì chạy khi thoát. Chi tiết ở [tui.md](tui.md).
  - Hai route cho pane Changes: `GET /api/changes` và `GET /api/changes/diff` ([harness-loop.md](harness-loop.md)).
- Thay đổi của developer (2026-11-23) ([harness-loop.md](harness-loop.md), [vscode.md](vscode.md)):
  - File do tool của VS Code ghi cũng được giữ cho Reject (`HarnessTool.writes`), cả cho coder của feature.
  - Lệnh kiểm của lobby không chạy khi thay đổi đang mở của chat sửa `checks.toml`, như cổng change của feature.
  - `checks.toml` không đọc được thì chat được báo `checks not run: <lỗi>`.
- Nhạc trưởng (2026-12-03, [orchestrator.md](orchestrator.md) "Nhạc trưởng"): mọi việc ghi file của một project (task coder của feature, developer của mọi chat) dùng chung một cây và thôi giẫm lên nhau. Hành vi mới:
  - lần ghi bằng tool file vào file mà thay đổi chưa duyệt của việc khác đang giữ bị từ chối, kể cả ở chat của chủ; `before_write` trả lý do (`string | null`);
  - task của plan chờ khi file nó khai đang bị giữ, hay gắn chặt (co-change trong git) với file của một việc đang chạy lượt;
  - lệnh kiểm đỏ trong lúc việc khác có phần sửa dở thì không tính và chạy lại khi việc đó dừng (tối đa 10 phút).
- Web và guest (2026-12-03, [agents.md](agents.md) "Web", [chat-apps.md](chat-apps.md) "Kênh của server"):
  - developer của chat có `WebSearch` và `WebFetch` (trước đó chỉ routine news có web); server công ty chặn `WebFetch`, vì trang được tải từ server;
  - guest của server Discord chỉ có `WebSearch`, và chỉ đọc trong repo (`BrainRequest.read_root`, hook PreToolUse; trước đó lượt guest đọc được mọi file trên máy, kể cả `.luxebots/`);
  - app chat (Telegram, Discord, Slack) không còn làm mất chữ model viết trong lúc một tin trọn đang được gửi (`ChatBridge.flush`).
- Rà bảo mật và injection (2026-12-03): mười sáu lỗ được vá cùng lúc, theo một nguyên tắc: chữ của người lạ (một trang web, một repo chưa đọc, một người không phải chủ) không tự làm cho thứ gì chạy hay được giữ lại.
  - **Ai ngồi ghế nào** ([chat-apps.md](chat-apps.md) "Chủ bot và thành viên"): mỗi app chat có một tài khoản là của chủ (`/<app> owner <id>`); người được Allow khác là member ở cả DM lẫn kênh làm việc. Member: lệnh chạy và lệnh kiểm chờ chủ (mode ít nhất `exec`), chỉ đọc trong repo, không ghi memory hay ghi chú, không gõ lệnh `/`, không bấm phiếu. Guest: thêm model rẻ nhất, 20 lượt gọi và $0,50 mỗi lượt, giới hạn số câu, không nạp gì của repo. Mỗi ghế có session riêng trong một chat (`AgentOptions.seat`).
  - **Tin repo** ([harness-loop.md](harness-loop.md) "Tin repo"): repo chưa `/trust on` thì không nạp `CLAUDE.md`, `.claude/`, skill; `checks.toml` không khai gì (không lệnh kiểm, không flow riêng, không tự qua); lệnh chạy chờ chủ; Codex từ chối chạy. `checks.toml` được ghim theo hash: bản bị sửa mà chưa ai duyệt thì không tính.
  - **Chat đã đọc web** ([agents.md](agents.md) "Web"): từ lần gọi `WebSearch` hay `WebFetch` đầu tiên, lệnh chạy, `remember`, `forget`, `save_skill` của chat đó chờ người dù mode là `yolo`; ghi chú auto memory bị từ chối; `WebFetch` chỉ tự mở địa chỉ chủ đã gõ hoặc một lần tìm đã trả về. Địa chỉ của chính máy này hay mạng nội bộ thì không bao giờ mở.
  - **Lệnh kiểm** ([harness-loop.md](harness-loop.md)): khi lệnh chạy phải hỏi thì lệnh kiểm cuối lượt cũng hỏi (phiếu `Allow checks?`), vì chúng chạy đúng thứ lượt vừa viết.
  - **`save_skill`** đi qua thay đổi của chat như mọi lần ghi file (Reject thì lấy lại) và qua mode duyệt.
  - **Memory:** mỗi dòng brief và mỗi fact nằm trên một dòng (`oneLine`), nên một fact không mở được đoạn văn mới trông như chỉ dẫn; lời của member và guest không được tính là lời chủ khi một fact trích `said`.
  - **Hiển thị:** chat terminal bỏ ký tự điều khiển của mọi chữ từ server; chữ của model không giả được dòng tool (`[+]` đầu dòng thành `(+)`); link ở web UI hiện host thật, link ở app chat thành `chữ (địa chỉ)`.
  - **Máy:** bản cá nhân chỉ nhận `Host` là chính máy này (chặn DNS rebinding); thư mục home chỉ chủ mở được.
  - Lỗ tìm thêm trong lúc sửa: tool file từng ghi được ra ngoài repo mà không vào thay đổi nào (ví dụ thư mục Startup); nay bị rào (xem "Bất biến").
  - Sau khi gộp git hosting (worktree theo feature, cùng ngày): worktree nằm trong home (`<project>/worktrees/<fid>`), rào tool file mở đúng thư mục đó cho agent của feature (cwd nằm trong home thì chỉ cwd được mở); `checks.toml` của worktree là của nhánh remote nên phải trùng bản chủ đã đọc hoặc đã Approve mới được chạy (`Trust.covers`); `<home>/git.json` (token GitLab/GitHub) nằm sau cùng các rào của home.

Đã để lại có chủ ý: màu vàng của `.r-tech-lead` giữ tới khi chủ repo quyết luật màu (`ai-engineer` đã rời dải vàng sang xanh chanh, link dùng màu chữ, và `colorFor` bỏ dải vàng nên không agent nào khác mặc vàng); `toFixed` của web.

## Sơ đồ

Bộ sơ đồ nằm ở `docs/diagrams/`. Mỗi sơ đồ là một file HTML tự đủ (SVG vẽ tay, skin mặc định của skill diagram-design) và trả lời đúng một câu hỏi; mở bằng trình duyệt. `docs/architecture/` không giữ sơ đồ nào khác: bảng và chữ ở đây nói thêm điều sơ đồ không chở được.

| Sơ đồ | Câu hỏi nó trả lời | Loại |
| --- | --- | --- |
| [system-overview](../diagrams/system-overview.html) | Hệ thống gồm những phần nào, ai nói với ai | Architecture |
| [layers](../diagrams/layers.html) | Ai được import ai (10 hạng của `tests/layers.test.ts`) | Layer stack |
| [runtime](../diagrams/runtime.html) | Process nào chạy ở đâu; bản cài cá nhân và server công ty khác nhau gì | Deployment |
| [state-on-disk](../diagrams/state-on-disk.html) | Tệp nào giữ trạng thái nào, ai ghi | Tree |
| [channels](../diagrams/channels.html) | Hệ thống nói với người thế nào, ai nghe | Architecture |
| [slips](../diagrams/slips.html) | Một quyết định chờ người ra sao, câu trả lời quay về đường nào | Data flow |
| [chat-turn](../diagrams/chat-turn.html) | Từ lúc người gõ tới lúc lượt chat kết thúc | Sequence |
| [change-loop](../diagrams/change-loop.html) | File developer sửa đi đâu, từ lúc ghi tới Approve hay Reject | Flowchart |
| [conductor](../diagrams/conductor.html) | Một việc được ghi file khi nào: chờ, bị từ chối hay ghi và giữ | Flowchart |
| [feature-flow](../diagrams/feature-flow.html) | Feature đi qua những state nào, cái gì đẩy nó đi | State machine |
| [event-loop](../diagrams/event-loop.html) | Orchestrator xử lý một event thế nào | Sequence |
| [agents](../diagrams/agents.html) | Có những loại agent nào, mỗi loại ra gì, vai nào chạy loại nào | UML class |
| [brains](../diagrams/brains.html) | Đằng sau agent: nhà cung cấp nào chạy nó, hội thoại nằm đâu | UML class |
| [memory](../diagrams/memory.html) | Memory gồm những phần nào, ai dùng phần nào | Architecture |
| [inbox](../diagrams/inbox.html) | Mail đi từ nhà cung cấp tới bàn thư và vào chat thế nào | Architecture |
| [web-ui](../diagrams/web-ui.html) | Web UI biến tin của server thành màn hình thế nào | Architecture |
| [editor-tools](../diagrams/editor-tools.html) | Tool chạy trong VS Code thế nào khi mô hình nghĩ ở luxebots | Sequence |

### Quy ước của sơ đồ

`tests/diagrams.test.ts` kiểm các dòng có đánh dấu (test); phần còn lại là việc của người vẽ.

- **File** (test): `docs/diagrams/<slug>.html`, một sơ đồ một file, có tên trong bảng trên. CSS nằm trong file, SVG inline, không script, chỉ nạp font từ Google Fonts. LF, `lang="vi"`. `viewBox` rộng 960 hoặc 1280; `min-width` của SVG bằng bề rộng đó và `max-width` của khung không hẹp hơn. `<svg role="img">` có `<title id="<slug>-title">` rồi `<desc id="<slug>-desc">`.
- **Chữ:** lời văn (tiêu đề, `<desc>`, chú giải, nhãn vùng, câu ghi chú) là tiếng Việt. Mọi thứ gọi tên mã (lớp, hàm, trường, file, route, state, event) giữ nguyên như trong mã. Thẻ loại ở góc hộp và nhãn mũi tên là chữ ASCII in hoa, không quá 14 ký tự. Comment trong file là tiếng Anh. Tiêu đề và câu ghi chú dùng Noto Serif (Instrument Serif của skill không có tiếng Việt), tên dùng Geist, chi tiết kỹ thuật dùng Geist Mono.
- **Đúng với mã:** mọi tên, quan hệ và con số đúng với mã hiện tại. Hộp là một module thì ghi file của nó, tính từ `src/`, từ gốc repo hoặc từ `web/src/`, và file đó phải có thật (test). Không ghi số dòng. Đổi mã làm một sơ đồ sai thì vẽ lại sơ đồ đó.
- **Nghĩa của hộp**, như nhau ở mọi sơ đồ:

  | Kiểu | Nghĩa | Chú giải |
  | --- | --- | --- |
  | nền cam nhạt, viền cam | một hoặc hai thứ sơ đồ này nói về | nói rõ nó là gì |
  | nền trắng, viền đậm | mã chạy trong process server | `Chạy trong server` |
  | nền xám xanh | nơi người đọc và gõ (trình duyệt, terminal, VS Code, app chat) | `Cửa sổ của người` |
  | nền xám, đáy hai vạch | trạng thái trên đĩa (file, SQLite) | `Trạng thái trên đĩa` |
  | nền rất nhạt, viền mờ | process khác hoặc dịch vụ bên thứ ba | `Bên ngoài server` |
  | viền đứt | chỉ có khi được bật hay cấu hình | `Chỉ có khi bật` |
  | vùng bo góc, nền gần trong | một ranh giới thật (process, tầng, pha), không dùng để xếp cho đẹp | không có |

  Đáy hai vạch là thêm của bộ này: trong skin mặc định hộp "trạng thái" và hộp "cửa sổ" gần như cùng màu. `feature-flow` dùng kiểu "cửa sổ" cho state chờ người ký; `web-ui` dùng nó cho mã chạy trong trình duyệt.
- **Nghĩa của mũi tên:** xám liền là lời gọi hay tin trong process; cam là đường chính của sơ đồ; xanh là đi qua ranh giới process (HTTP, SSE, CLI, API bên ngoài); nét đứt là không đồng bộ, trả về, hoặc đường chỉ có lúc nào đó. UML class, sequence và state machine thêm ký hiệu riêng của loại (tam giác rỗng, lifeline, chấm bắt đầu).
- **Chú giải** là một dải ở đáy tên `CHÚ GIẢI` (test), liệt kê đúng những kiểu hộp và mũi tên sơ đồ có dùng, không hơn.
- **Ngân sách:** không quá 9 hộp, 12 mũi tên, 2 phần tử màu cam, 2 câu ghi chú. Vượt thì gộp những thứ luôn đi cùng vào một hộp (nhiều tên trong một hộp), hoặc tách sơ đồ. Ba sơ đồ vượt có chủ ý vì vẽ đủ theo mã, chia theo vùng: `feature-flow` (18 state), `layers` (10 hạng trong 5 tầng), `state-on-disk` (16 hộp tệp).
- **Hình học:** lưới 4px; mũi tên vẽ trước hộp; sáu luật đường nối của skill giữ nguyên (chỉ rẽ vuông góc bo r=8, nhãn cách nét 6 đến 10px trên nền che, không chồng nét, mỗi mũi tên một điểm bám, không chui sau hộp không phải đầu mút, nền che nhãn không bị hộp vẽ sau cắt). Toạ độ tuyệt đối: không `transform`, không `<tspan>`.

## Chỉ mục chủ đề

Các bullet cũ của mục "Đã có (2026-11-06)" đã tách theo chủ đề, mỗi bullet nằm ở đúng một file.

| File | Nội dung |
| --- | --- |
| [agents.md](agents.md) | Bash, retry và giới hạn thời gian, developer và crew, COMMON.md, router, persona = file, quy tắc chất lượng GĐ1 |
| [harness-loop.md](harness-loop.md) | Lệnh kiểm và flow do repo khai báo, cổng change theo rủi ro và thứ luôn để người xem, Reject là hoàn tác thật, developer ở lobby sửa tới khi xanh, QA thử trên app đang chạy, hồ sơ feature, vòng lái, bảng điểm, routine, `/learn` |
| [lobby-and-gates.md](lobby-and-gates.md) | Flow có cổng từ chat, hộp chọn cổng, gate popup, sửa spec/plan, sự kiện có cấu trúc, vòng đời |
| [vscode.md](vscode.md) | Copilot Chat làm ô chat, Agent mode, tool theo nơi gửi request, ngữ cảnh/ảnh/Stop, lệnh `/` |
| [chat-apps.md](chat-apps.md) | Telegram, Discord và Slack làm ô chat: cài bot, nhận tin (long polling, Gateway, Socket Mode), tin đang viết, phiếu cổng có nút, digest và báo cáo |
| [web-ui.md](web-ui.md) | Design (tối mặc định), bố cục theo pane (cây, kéo thả, phím, lưu, màn hẹp, pane Chat được giữ), thanh trên cùng, pane Chats, Work, Office, Changes, Preview, tấm Settings (Account, Models, Connections, Routines, Scorecard), menu ⋯ của chat, icon, composer, menu lệnh, stream và subagent, khối tool kiểu omp, transcript, dock (hàng đợi, tiến độ, bảng job, bảng Agents, dòng trạng thái), API của chat, CSS, lịch sử, chuông |
| [tui.md](tui.md) | Chat trong terminal (`luxebots chat`): client của HTTP API, màn hình, phím, phiếu, chế độ in `-p`, một app cho mỗi home (`server.json`), giới hạn |
| [office.md](office.md) | Văn phòng 3D: cảnh và thành phố ngoài sân thượng, director, trạng thái từng role, khách và cổng |
| [auth-and-settings.md](auth-and-settings.md) | CLI + home, identity, login, `/settings`, quota, model/effort, chi phí theo lượt, project theo workspace |
| [company-server.md](company-server.md) | Chế độ server công ty: khoá cá nhân, project theo (người, workspace), web UI theo người dùng |
| [inbox.md](inbox.md) | Inbox Outlook và Gmail: các hộp thư, sync, tóm tắt, agent inbox và ba tool đọc mail (qua MCP server cho Outlook, hoặc đường fetch), thông báo, lệnh |
| [orchestrator.md](orchestrator.md) | State machine, cổng, review, plan và DAG, chạy tiếp sau restart (tài liệu riêng) |
| [../standards.md](../standards.md) | Chuẩn của project: công cụ, tầng, OOP và SOLID như ở đây áp dụng, clean code, đặt tên, test, tài liệu, và quy ước commit, nhánh, pull request trên host |
