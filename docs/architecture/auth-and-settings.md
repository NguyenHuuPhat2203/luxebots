# Auth, settings, project

Identity và login, `/settings`, quota, model/effort, chi phí theo lượt, CLI + home, project theo workspace.
Quay lại [core.md](core.md).
Sơ đồ: [state-on-disk](../diagrams/state-on-disk.html).

## CLI + home

(2026-11-06, `src/core/home.ts`):

- Package đổi tên `harness` → `luxebots`; bản TypeScript chạy thẳng bằng Node 24, không có bước build cho server.
- `luxebots [--port]` = `node src/cli.ts [--port]` (`npm start`); `node src/cli.ts serve`, `user` xem [core.md](core.md).
- `main(argv)` của `cli.ts` trả mã thoát và test được: tham số sai (lệnh con lạ, cổng không phải số nguyên, `user add` thiếu tên, `serve` chưa có user) ném `UsageError`, `main` in cách dùng cùng lý do và trả 2. `runUser`, `compose`, `listen` là các bước của nó (`compose` dựng mọi thứ dùng chung cả process rồi nối lại: `Projects`, inbox, bot, endpoint của editor).
- `luxebots chat` (2026-11-24) là lệnh con thứ ba, xem [tui.md](tui.md).
- Không có cờ `--repo` (bỏ 2026-11-16): chat từ VS Code dùng workspace đang mở; còn lại (chat gõ trong web UI) dùng project mặc định `workspaces/` dưới thư mục khởi động (tự tạo nếu chưa có). `Projects` khoá project mặc định bằng đường dẫn thật (`resolveReal`), như mọi lối vào khác (`switchProject`, `editorCwd`, `repo.txt`): cùng một thư mục gõ khác hoa/thường (Windows) ra cùng một project, `known()` không liệt kê hai lần và không dựng hai `Orchestrator`/`Routines` trên cùng một `events.db`/`routines.json`.
- State tự chứa **cạnh chỗ cài**: `<checkout>/.luxebots/` (thư mục chứa `src/`; đổi bằng `LUXEBOTS_HOME`):
  - `claude/` identity (login 1 lần), `settings.json`, `agents/` dùng chung mọi repo;
  - `projects/<slug-của-repo>/events.db + sessions.json` theo từng repo, cùng `trust.json` (chủ đã `/trust on` repo đó chưa, và hash `checks.toml` đã đọc) và `web.json` (chat nào đã đọc web); hai repo ra cùng một tên thư mục (`a_b`, `a-b`) không dùng chung: `repo.txt` trong thư mục ghi repo nào là chủ, repo thứ hai nhận tên cộng một hash ngắn;
  - `projects/<slug-của-repo>/worktrees/<fid>/` (2026-12-03): git worktree của một feature khi bật Git hosting (`Orchestrator.worktreePath`; `<fid>` chỉ gồm chữ, số, `_`, `-`). Mọi agent và check của feature chạy ở đó; dọn khi feature được merge, MR/PR bị đóng, cổng done bị từ chối hay `/delete` (`cleanupWorktree`); xem "Staging, Git MR/PR và deploy" trong [orchestrator.md](orchestrator.md);
  - `git.json` (2026-12-03, `core/git_config.ts`, `GitConfig`): mỗi host GitLab/GitHub đã nối có `url`, `token`, `user` và `error` cuối; thêm `on` (mặc định bật) và `poll_interval_s` (10 đến 3600, mặc định 30). Ghi qua file tạm rồi đổi tên, mode `0600`. `connect(provider, token, url?)` kiểm token bằng một lời gọi tới host (`GitHost.verify`) trước khi ghi: token sai thì ném lỗi và không ghi gì. `status()` là bản che cho `GET /api/git` (host, người dùng, lỗi, remote; **không bao giờ có token**); token chỉ ra khỏi `GitConfig` qua `resolve(url remote)`, và chỉ khi URL khớp đúng origin của host đã nối. Chỉ có ở bản cá nhân (server công ty và app nhẹ của chat terminal dựng `git: null`);
  - `server.json`: process đang chạy app trên home này (`{pid, port, kind}`), xem [tui.md](tui.md); lệnh mặc định và `serve` không chạy được cạnh một bản ghi còn sống.
- Không ghi gì vào cây làm việc của repo. Ngoại lệ (2026-12-03): khi Git hosting dựng worktree, `.git` của repo có thêm nhánh `luxebots/<fid>-…` và thư mục `worktrees/`, và `git fetch` của nhánh đích cập nhật ref của remote.
- Home chỉ chủ của nó mở được (2026-12-03, `sealHome` của `core/home.ts`): `cli.ts` gọi nó trước khi dựng app (lệnh mặc định, `serve`, chat tự dựng app). POSIX: `chmod 0700`. Windows: `icacls <home> /inheritance:r /grant:r` cho user hiện tại, SYSTEM và Administrators (kế thừa xuống mọi file bên trong), vì thư mục cài thường nằm ở chỗ mọi tài khoản trên máy đọc được. Không làm được thì in `luxebots: the home <dir> stays readable by other accounts on this machine: <lý do>` ra stderr và vẫn chạy. File khoá API, kho token thư, `inbox.json` và file của bot còn được ghi với mode `0600`.
- Không agent nào mở được home bằng tool file (xem "Bất biến" trong [core.md](core.md)); developer của chủ vẫn có shell, nên rào này chắn tool đọc và các lượt không có shell (guest, role chỉ đọc), không chắn một lệnh `cat` mà chủ đã cho chạy.
- MCP server in-process tên `luxebots` (`mcp__luxebots__start_feature`).

## Identity riêng

(`src/brains/auth.ts`):

- `CLAUDE_CONFIG_DIR=~/.luxebots/claude` cho mọi process `claude` (qua `options.env` của SDK, do `ClaudeBrain` dựng trong `src/brains/claude.ts`) — session/settings/credential của harness tách khỏi `~/.claude` của host.
- Lệnh `/` trong ô chat (cùng `POST /api/lobby`) không tới agent: `/login` (hiện link OAuth), `/code <mã>`, `/status`, `/logout`, `/settings`, `/clear`, `/new`, `/compact`, `/delete <fid>`.
- Nói với lead khi chưa login → 409.

## Login: subscription hoặc Anthropic API key, chỉ một

(2026-11-10, `brains/auth.ts`, `ui/commands/auth.ts`, `web/src/components/CommandBox.tsx`):

- `/login subscription` → xoá key, nếu chưa đăng nhập thì OAuth (`/code`).
- `/login api <key>` → kiểm tra bằng 1 call `GET /v1/models` (401 → từ chối, giữ nguyên subscription) → `claude auth logout` trên `.luxebots/claude` → lưu `.luxebots/anthropic_api_key` → `ANTHROPIC_API_KEY` trong `ClaudeAuth.env` (dict `ClaudeBrain` giữ tham chiếu: lượt sau dùng luôn).
- Không bao giờ có 2 credential cùng lúc; `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` của host bị để rỗng cho process `claude` (rỗng = không đặt).
- Login Claude Code của host (`~/.claude`) không bị đọc hay sửa: mọi lệnh `claude` chạy với `CLAUDE_CONFIG_DIR` riêng.
- `/logout` đăng xuất cách đang dùng.
- Mỗi lệnh `claude` một lần (`auth status`, `auth logout`) chạy qua `proc.exec`: hết 30 giây thì dừng cả cây tiến trình và báo `TimeoutError`; kết quả có cả mã thoát lẫn output. `auth logout` thoát khác 0 thì `setApiKey` ném lỗi (`claude auth logout exited with code N: …`) và không ghi key, để không có hai credential cùng lúc.
- `ClaudeAuth.loggedIn()` nhớ câu trả lời 30 giây (mỗi tin chat đều hỏi, mỗi lần hỏi chạy một process `claude`). `setApiKey`, `dropApiKey`, `submitCode` và `logout` xoá phần nhớ và tăng một bộ đếm thế hệ: một lần hỏi bắt đầu trước khi credential đổi vẫn trả câu trả lời của nó nhưng không lưu, nên câu trả lời cũ không sống thêm 30 giây; `status()` luôn hỏi lại.
- `ClaudeAuth(configDir, {cliTimeoutMs?, bin?})`: `bin` là hàm tìm file chạy `claude` (mặc định bản đi kèm SDK; là hàm để thiếu gói chỉ lỗi khi dùng), `run` và `startLogin` đều gọi `this.bin()`. Test đưa một `claude` giả qua đây, không còn đụng thành viên private.
- Lệnh `/` không vào log, không echo key.
- `/v1/chat/completions` từ chối tin bắt đầu bằng `/login`, `/code` hoặc chứa `sk-ant-` (400), và cho biết Copilot có thể đã gửi tin đầu lên GitHub để đặt tiêu đề (xem [vscode.md](vscode.md)); Agent mode bọc tin trong `<userRequest>`, server chỉ lấy phần đó.

## /settings

(`src/core/settings.ts`, `.luxebots/settings.json`):

- `/settings <role> <model|sonnet|opus|haiku> [low|medium|high]`, `/settings <role> default`.
- `/settings <role> codex` hoặc `codex:<model>`: role chỉ đọc (business-analyst, tech-lead, quality-assurance, devops-engineer, router) chạy trên Codex CLI, dùng login Codex của người dùng ở `~/.codex`; coder và crew bị từ chối. Xem "Codex" trong [agents.md](agents.md).
- Ưu tiên khi spawn: override của role > model chọn ở composer > model của feature; áp cho role trong flow và subagent của lead (`Subagent.model/effort` → `AgentDefinition`).
- `/settings cache 1h|5m|default`: prompt cache của hội thoại agent (feature và developer ở lobby) sống bao lâu, qua biến `CLAUDE_CODE_PROMPT_CACHE_TTL` của Claude Code. `default` để Claude Code tự chọn: một giờ khi dùng subscription trong hạn mức, năm phút với API key. Cache một giờ ghi đắt hơn (2× giá input so với 1,25×); `/stats` tính giùm có đáng không. Xem "Cache" trong [harness-loop.md](harness-loop.md).
- `/settings flows on|off`: bật/tắt flow có cổng (spec → plan → code → QA/review → người ký ở các cổng). Lưu ở khoá `flows` của `settings.json` (`{"on": true}`; dạng cũ `"true"` vẫn đọc); file không nói gì thì **tắt**. `Settings.flowsOn()` / `setFlows(on)`; `describe()` luôn có dòng `flows: feature flow on|off`, kể cả khi không có override nào. `GET /api/settings` trả thêm `flows: boolean`. Đọc trực tiếp mỗi lần dùng, nên đổi khi server chạy là có hiệu lực ngay. Tắt thì: `Orchestrator.startFeature` ném `ValueError` (câu chữ nói cách bật), `resume()` không chạy lại gì, `decide()` ném `FLOWS_OFF` ("the feature flow is off: turn it on with /settings flows on"; đường trả lời phiếu trả 409 cùng câu đó), `GET /api/features` trả `[]`.
- `/settings approval yolo|exec|always-ask` (2026-11-23): tool nào của developer ở lobby phải chờ người duyệt trước khi chạy, như approval mode của omp. `yolo` (mặc định) không hỏi gì; `exec` hỏi lệnh chạy (Bash, sinh subagent); `always-ask` hỏi cả ghi file (Edit, Write, và tool sửa file mà editor cho mượn). Terminal của editor thì harness không bao giờ hỏi: VS Code tự hỏi theo luật của nó. Lưu ở khoá `approval` của `settings.json` (`{"mode": "exec"}`; `write`, tên cũ của `exec`, vẫn đọc); file không nói gì thì `yolo`. `Settings.approval()` / `setApproval(mode)`; `describe()` có dòng `approval: <chế độ>: <ý nghĩa>` khi chế độ khác `yolo`, `/settings approval <chế độ>` trả đúng dòng đó, và `GET /api/settings` trả thêm `approval`. Đọc mỗi lượt developer bắt đầu, nên đổi có hiệu lực từ lượt kế (lượt đang chạy giữ chế độ nó bắt đầu). Chế độ lạ hoặc thiếu thì lệnh in cách dùng và không đổi gì. Phiếu `tool:<id>`, quyền "cho chat này" và tin của người lúc có lệnh chờ: xem "Duyệt tool trước khi chạy (approval)" trong [agents.md](agents.md).
- Dạng `settings.json`: `{roles: {<tên>: {model, effort}}, cache?, flows?: {on}, approval?}`. Dạng cũ (role nằm cạnh các khoá `cache`/`flows`/`approval`) vẫn đọc được; ghi ra luôn là dạng mới.
- Bảng alias model (`ALIASES`, `modelOf(alias)`) và các TTL hợp lệ (`TTLS`, `asTtl`) nằm ở `core/domain.ts`, cạnh `DEFAULT_MODEL`; `core/settings.ts` chỉ giữ file override. `settings.json` sửa tay mà có TTL lạ (vd. `"2h"`) thì `cacheTtl()` coi như `default` (như effort lạ), không đưa thẳng vào env của `claude`. File hỏng (`settings.json`, file session, ledger chi phí) báo lỗi có tên file.

### API của hai mục Account và Models

(2026-11-22, `server.ts` `area`, `commands.settingsStatus`; chỉ admin, người khác nhận 403)

- `GET /api/account` → `{logged_in, method: "subscription"|"api key"|"none", email, rate_limit}`: `method` từ `ClaudeAuth.usingApiKey()` và `logged_in`, `email` từ `auth.status()` khi đã đăng nhập. Không bao giờ có key.
- `GET /api/settings` → `{roles: [{name, subagent, codex, model, effort}], models, efforts, cache, flows, approval}`; `codex` = role này được dùng Codex (role chỉ đọc, không phải coder hay subagent: cùng luật `/settings` áp), không phải "đang chạy trên Codex".
- `POST` của mỗi route nhận `{command}` là cả dòng lệnh có `/` và trả `{reply, status}`: `/api/account` nhận `/login`, `/code`, `/logout`; `/api/settings` nhận `/settings`. Từ đầu khác thì 400. Lệnh chạy qua đúng `Commands.run` như ô chat; khác ở chỗ câu trả lời được thu lại (`Call.say`) thay vì đăng vào chat, nên không vào log.

## Quota

`RateLimitEvent` của SDK → `TraceEvent(kind=rate_limit)`.
Orchestrator giữ `rate_limit` cuối, `waitRateLimit` ngủ tới `resets_at` khi `rejected` thay vì đốt retry.
`GET /api/status`; dòng trạng thái của web hiện quota.

## Model/effort per feature

Composer chọn (mặc định `claude-sonnet-5-5`/`medium`, nhớ `localStorage`), lưu trong event REQUESTED → `Feature.model/effort` → `Task` → `BrainRequest` → `Options` của SDK (`model`, `effort`, do `ClaudeBrain` dựng).
Chat và lobby dùng cùng lựa chọn.

## Chi phí theo lượt

(2026-11-15, `ClaudeBrain`, `<home>/session_costs.json`):

- Claude Code tính chi phí của một session từ lúc nó bắt đầu: khi resume, `total_cost_usd` và cả `max_budget_usd` gồm mọi lượt trước (đo với CLI 2.1.322: ba lượt resume báo $0.000045, $0.000093, $0.000144; lượt resume với budget $0.0001 dừng `error_max_budget_usd`).
- Trước đây mỗi lượt bị tính lại cả quá khứ (cột chi phí danh sách chat, `Feature.cost_usd`, dòng `$` trong VS Code) và một chat dài sẽ chết khi tổng vượt budget.
- `ClaudeBrain` giữ tổng của từng session (`Ledger`, ghi ra `session_costs.json`): `BrainResult.cost_usd` và dòng `result` chỉ còn phần lượt này thêm vào (`since`), budget truyền cho CLI = tổng cũ + budget của lượt. Chỉ lỗi từ luồng của SDK mới thành `BrainError` (thử lại được); ghi sổ hay callback trace hỏng sau khi có kết quả thì lỗi đi nguyên, để một lượt đã xong và đã trả tiền không bị chạy lại.
- Session có trước sổ này: lượt đầu sau khi nâng cấp vẫn bị tính cả quá khứ một lần.

## Project theo workspace

(2026-11-06, `ui/project.ts` `Project`/`buildProject`):

- Mỗi repo = 1 `Project` (orchestrator, lobby, context, events.db, sessions.json riêng trong `<home>/projects/<slug>/`). `Projects` (`ui/projects.ts`) giữ các project đã dựng và project đang xem của từng người; `Projects.for(user, workspace)` là chỗ duy nhất gọi `buildProject(repo, brain, owner, shared)` (`owner: UserWorkspace | null`, null trên bản cá nhân), với `shared = { auth, inbox, apps, editorKit, nothing }` do `compose` dựng một lần (inbox vào option của `Lobby`, `editorKit` vào option của `Orchestrator`, không còn setter).
- Home chỉ có một nguồn là `home()` (`LUXEBOTS_HOME`): `createApp`, `buildProject` và `Projects` không nhận `root`; `projectsOf(user)` và `userProjectDir(user, workspace)` của `core/home.ts` nằm cạnh `projectDir`. Lúc khởi động `Projects.openKnown()` dựng mọi project đã biết còn trên đĩa rồi chạy tiếp việc bị cắt ngang.
- CLI dựng project mặc định `workspaces/` ngay từ đầu; `/v1/chat/completions` đọc workspace VS Code gửi:
  - Ask: `Current working directory` trong `<environment_context>` ở system prompt;
  - Agent: `the following folders:\n- <path>` trong `<workspace_info>` ở user message đầu;
  - -> build/cache Project cho workspace đó -> agent chạy đúng project người dùng đang mở.
- Web UI có **ô chọn workspace** ở thanh trên cùng (`GET /api/status` → `repo`, `repos` từ `projects/*/repo.txt`; `POST /api/project {repo}`), và **tự nhảy sang workspace của lượt editor gần nhất** (server đẩy `{type:"project"}` lên channel cũ → browser reload).
  - Bản cá nhân: `POST /api/project` nhận mọi thư mục, gõ bằng đường dẫn đầy đủ qua mục "Open a folder…" của picker (2026-11-23; bỏ khoảng trắng và dấu ngoặc kép bao quanh; đường dẫn tương đối → 400 `not a full path: …`, thư mục không có → 400 `not a directory: …`). Trước đó picker chỉ có các repo đã có project, nên một repo mới phải qua VS Code trước. Project dựng ra ghi `repo.txt`, nên repo ở lại trong `repos`.
  - Server công ty: chỉ các workspace của chính người đó (`unknown workspace: …` cho cái khác); không gõ đường dẫn, vì thư mục của người dùng không nằm trên máy server.
- Tất cả `/api/*` + SSE trỏ vào project đang active của người gọi (`Projects.current(user)`; bản cá nhân chỉ có một người).
- **Project theo header** (2026-11-24; `Projects.of(req)`, `REPO_HEADER` ở `core/wire.ts`): ở bản cá nhân, một request có thể nêu thư mục của nó bằng header `x-luxebots-repo` (đường dẫn đầy đủ, mã hoá `%` vì header chỉ chứa Latin-1; server giải mã, nếu không phải mã `%` hợp lệ thì dùng nguyên văn). Chat terminal gửi nó trên mọi lời gọi. Server dùng project của thư mục đó (dựng lần đầu), còn project mà web đang xem **không đổi**. Thư mục không phải đường dẫn đầy đủ hay không có thì 400 với cùng lý do như `POST /api/project` (`folderRefusal`). Server công ty bỏ qua header. Mọi route của `routes/*.ts` lấy project qua `projects.of(req)`.
