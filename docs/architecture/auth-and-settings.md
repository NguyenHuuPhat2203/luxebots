# Auth, settings, project

Identity và login, `/settings`, quota, model/effort, chi phí theo lượt, CLI + home, project theo workspace.
Quay lại [core.md](core.md).

## CLI + home

(2026-11-06, `src/home.ts`):

- Package đổi tên `harness` → `luxebots`; bản TypeScript chạy thẳng bằng Node 24, không có bước build cho server.
- `luxebots [--port]` = `node src/cli.ts [--port]` (`npm start`); `node src/cli.ts serve`, `user`, `import` xem [core.md](core.md).
- Không có cờ `--repo` (bỏ 2026-11-16): chat từ VS Code dùng workspace đang mở; còn lại (chat gõ trong web UI) dùng project mặc định `workspaces/` dưới thư mục khởi động (tự tạo nếu chưa có).
- State tự chứa **cạnh chỗ cài**: `<checkout>/.luxebots/` (thư mục chứa `src/`; đổi bằng `LUXEBOTS_HOME`):
  - `claude/` identity (login 1 lần), `settings.json`, `agents/` dùng chung mọi repo;
  - `projects/<slug-của-repo>/events.db + sessions.json` theo từng repo.
- Không ghi gì vào repo.
- MCP server in-process tên `luxebots` (`mcp__luxebots__start_feature`).

## Identity riêng

(`src/auth.ts`):

- `CLAUDE_CONFIG_DIR=~/.luxebots/claude` cho mọi process `claude` (qua `options.env` của SDK, do `ClaudeBrain` dựng trong `src/claude.ts`) — session/settings/credential của harness tách khỏi `~/.claude` của host.
- Lệnh `/` trong ô chat (cùng `POST /api/lobby`) không tới agent: `/login` (hiện link OAuth), `/code <mã>`, `/status`, `/logout`, `/settings`, `/clear`, `/new`, `/compact`, `/delete <fid>`.
- Nói với lead khi chưa login → 409.

## Login: subscription hoặc Anthropic API key, chỉ một

(2026-11-10, `auth.ts`, `ui/commands.ts`, `web/src/CommandBox.tsx`):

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

(`src/settings.ts`, `.luxebots/settings.json`):

- `/settings <role> <model|sonnet|opus|haiku> [low|medium|high]`, `/settings <role> default`.
- `/settings <role> codex` hoặc `codex:<model>`: role chỉ đọc (business-analyst, tech-lead, quality-assurance, devops-engineer, router) chạy trên Codex CLI, dùng login Codex của người dùng ở `~/.codex`; coder và crew bị từ chối. Xem "Codex" trong [agents.md](agents.md).
- Ưu tiên khi spawn: override của role > model chọn ở composer > model của feature; áp cho role trong flow và subagent của lead (`Subagent.model/effort` → `AgentDefinition`).
- `/settings cache 1h|5m|default`: prompt cache của hội thoại agent (feature và developer ở lobby) sống bao lâu, qua biến `CLAUDE_CODE_PROMPT_CACHE_TTL` của Claude Code. `default` để Claude Code tự chọn: một giờ khi dùng subscription trong hạn mức, năm phút với API key. Cache một giờ ghi đắt hơn (2× giá input so với 1,25×); `/stats` tính giùm có đáng không. Xem "Cache" trong [harness-loop.md](harness-loop.md).

### API của hai mục Account và Models

(2026-11-22, `server.ts` `area`, `commands.settingsStatus`; chỉ admin, người khác nhận 403)

- `GET /api/account` → `{logged_in, method: "subscription"|"api key"|"none", email, rate_limit}`: `method` từ `ClaudeAuth.usingApiKey()` và `logged_in`, `email` từ `auth.status()` khi đã đăng nhập. Không bao giờ có key.
- `GET /api/settings` → `{roles: [{name, subagent, codex, model, effort}], models, efforts, cache}`; `codex` = role này được dùng Codex (role chỉ đọc, không phải coder hay subagent: cùng luật `/settings` áp), không phải "đang chạy trên Codex".
- `POST` của mỗi route nhận `{command}` là cả dòng lệnh có `/` và trả `{reply, status}`: `/api/account` nhận `/login`, `/code`, `/logout`; `/api/settings` nhận `/settings`. Từ đầu khác thì 400. Lệnh chạy qua đúng `Commands.run` như ô chat; khác ở chỗ câu trả lời được thu lại (tham số `say` của `commands()`) thay vì đăng vào chat, nên không vào log.

## Quota

`RateLimitEvent` của SDK → `TraceEvent(kind=rate_limit)`.
Orchestrator giữ `rate_limit` cuối, `waitRateLimit` ngủ tới `resets_at` khi `rejected` thay vì đốt retry.
`GET /api/status`; sidebar hiện thanh quota.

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

- Mỗi repo = 1 `Project` (orchestrator, lobby, context, events.db, sessions.json riêng trong `~/.luxebots/projects/<slug>/`).
- CLI build 1 cho project mặc định `workspaces/`; `/v1/chat/completions` đọc workspace VS Code gửi:
  - Ask: `Current working directory` trong `<environment_context>` ở system prompt;
  - Agent: `the following folders:\n- <path>` trong `<workspace_info>` ở user message đầu;
  - -> build/cache Project cho workspace đó -> agent chạy đúng project người dùng đang mở.
- Web UI có **picker repo** ở đầu panel (`GET /api/status` → `repo`, `repos` từ `projects/*/repo.txt`; `POST /api/project {repo}`), và **tự nhảy sang workspace của lượt editor gần nhất** (server đẩy `{type:"project"}` lên channel cũ → browser reload).
- Tất cả `/api/*` + SSE trỏ vào project đang active của người gọi (`cur(request)`, `active[user]`; bản cá nhân chỉ có một người).
