# luxebots: plan chuyển hrstcrew sang TypeScript

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** luxebots = hrstcrew chạy trên Node 24 bằng TypeScript, đủ mọi phần, cùng hành vi, đọc được dữ liệu của hrstcrew.

**Architecture:** Chuyển sát từng module Python thành một file TS cùng tên, theo tầng từ trong ra ngoài; test pytest chuyển sang `node:test` cùng tên. `asyncio` thay bằng `src/aio.ts` (khoá, hàng đợi, huỷ bằng `AbortSignal`); format trên đĩa và trên dây giữ nguyên.

**Tech Stack:** Node 24.16 (chạy `.ts` trực tiếp, `node:sqlite`, `node:test`, `node:http`, `fetch`), `@anthropic-ai/claude-agent-sdk` 0.3.330, `@modelcontextprotocol/sdk` 1.32.2, `playwright-core` 1.65.1, TypeScript 7.0.2 (`tsc --noEmit`), Biome 2.6.8; web: React 19, three, Vite 6.

**Spec:** [2026-11-22-luxebots-port.md](2026-11-22-luxebots-port.md). Quy ước chuyển (mọi task đều theo): [2026-11-22-luxebots-porting-rules.md](2026-11-22-luxebots-porting-rules.md). Danh sách đối chiếu test: [2026-11-22-luxebots-test-parity.md](2026-11-22-luxebots-test-parity.md).

## Global Constraints

- Node 24 chạy thẳng file `.ts`; không có bước build cho server. `tsc --noEmit` chỉ để kiểm kiểu, với `strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`.
- Chỉ các gói đã duyệt, cài cục bộ: `@anthropic-ai/claude-agent-sdk@0.3.330`, `zod@4.6.7`, `@anthropic-ai/sdk@1.12.0`, `@modelcontextprotocol/sdk@1.32.2`, `playwright-core@1.65.1`; dev `typescript@7.0.2`, `@types/node@24`, `@biomejs/biome@2.6.8`; web theo `package-lock.json` của hrstcrew. Không cài gì thêm, không `-g`, không `npm link`, không `npx` gói lạ.
- Giữ nguyên tuyệt đối: schema SQLite, key JSON trên đĩa, payload event, route và body HTTP, message SSE.
- Đổi tên `hrstcrew` thành `luxebots` theo bảng R17; `<repo>/.luxebots/checks.toml`, chưa có thì đọc `<repo>/.hrstcrew/checks.toml`.
- Chuyển sát: cùng nhánh, cùng thông báo lỗi, cùng giá trị. Lỗi của bản Python chuyển y nguyên, ghi `Python-bug:` trong báo cáo.
- Tên test là đúng tên hàm Python. File test TS của `tests/test_X.py`: `tests/X.test.ts` cho task sở hữu sớm nhất của file đó, `tests/X.t<N>.test.ts` cho task N đến sau.
- Implementer không chạy lệnh git đổi trạng thái, không commit, không sửa file của task khác, không chạm `D:/Work/hrst-ai-multi-agent-coding` và `.hrstcrew`.
- Code, chú thích tiếng Anh; `docs/` tiếng Việt; mọi file LF.
- Test không đụng mạng; agent trong test là `FakeBrain`.

## Review Focus

- **Huỷ giữa chừng:** Stop, `/stop`, giới hạn thời gian. Người dùng chờ agent dừng hẳn, khoá của chat được nhả, không còn process con. Test ở Task 1 (huỷ trong `aio`) và Task 16 (lượt bị huỷ báo `stopped` và nhả khoá của chat).
- **Dữ liệu hrstcrew thật:** event log có mọi loại event, JSON do Python ghi trên Windows (CRLF), file tuỳ chọn không có. Người dùng chờ import đọc đủ, không ngã. Test ở Task 21 với home mẫu do chính hrstcrew sinh.
- **Tiếng Việt:** tìm "phi" ra fact "Phí làm tròn…", regex với chữ có dấu. Test ở Task 8.
- **Đường dẫn Windows:** slug project phải trùng với hrstcrew để import tìm đúng thư mục: `slug("D:\\Work\\hrst-ai-multi-agent-coding\\workspaces") === "D-Work-hrst-ai-multi-agent-coding-workspaces"`. Test ở Task 4.
- **Vòng nền chết lặng:** một job ném lỗi (inbox, routine, Telegram) không được dừng đồng hồ của server. Test ở Task 19.

## Thứ tự và song song

Task cùng đợt làm song song (file không chồng nhau); đợt sau chờ đợt trước xong review.

| Đợt | Task |
| --- | --- |
| 1 | 1 |
| 2 | 2, 3 |
| 3 | 4, 5 |
| 4 | 6, 8, 9 |
| 5 | 7 |
| 6 | 10 |
| 7 | 11, 12 |
| 8 | 13 |
| 9 | 14 |
| 10 | 15, 16, 17 |
| 11 | 18 |
| 12 | 19 |
| 13 | 20, 21 |
| 14 | 22 |

Tài liệu nghiên cứu cho implementer nằm trong workspace của plan (`.superpowers/sdd/2026-11-22-luxebots-port-plan/`): `port-inventory.md` (từng module: tên public, chỗ đặc thù Python, schema SQLite nguyên văn, test), `sdk-map.md` (SDK Python và TS).

---

### Task 0 (controller): khung

Không phải task cho implementer; controller làm và commit `chore: scaffold luxebots`.
- `package.json` (`"type": "module"`, `engines.node >=24`), scripts: `start` = `node src/cli.ts`, `serve` = `node src/cli.ts serve`, `test` = `node --test --import ./tests/setup.ts "tests/**/*.test.ts"`, `check` = `tsc --noEmit -p .`, `lint` = `biome check`, `fmt` = `biome format --write`.
- `tsconfig.json` (target/module `esnext`/`nodenext`, `strict`, `noEmit`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `skipLibCheck`, `types: ["node"]`, include `src`, `tests`), `biome.json` (2 dấu cách, dòng 100).
- Cài gói cục bộ (`--ignore-scripts --save-exact`); kiểm `npm ls -g --depth=0` không đổi.
- Chép `hrstcrew/ui/web` (trừ `node_modules`) vào `web/`, build ra `web/dist`, đổi chữ `hrstcrew` trong UI; `npm ci --ignore-scripts`; `npm run build` và `node src/office/director.check.ts` xanh.
- Chép `hrstcrew/personas` vào `src/personas` (đổi chữ `hrstcrew`), `docs/architecture`, `docs/vscode.chatLanguageModels.json` (model `luxebots`).
- `CLAUDE.md` của luxebots.

### Task 1: aio, compat, helper test, luật tầng

**Files:** Create `src/aio.ts`, `src/compat.ts`, `tests/helpers.ts`, `tests/setup.ts`. Test `tests/aio.test.ts`, `tests/compat.test.ts`, `tests/layers.test.ts`.

**Tests:** Owner = T1 (`test_an_inner_layer_never_imports_an_outer_one`), cộng test mới cho `aio` và `compat`.

**Interfaces — Produces:**
```ts
// src/aio.ts
export function isAbort(e: unknown): boolean;                 // AbortError, kể cả signal.reason mặc định của Node
export function sleep(ms: number, signal?: AbortSignal): Promise<void>;
export function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T>;
export function timeout<T>(p: Promise<T>, ms: number): Promise<T>;   // quá hạn: Error name "TimeoutError"
export class Lock { run<T>(fn: () => Promise<T>): Promise<T>; get locked(): boolean }
export class Queue<T> { put(x: T): void; get(signal?: AbortSignal): Promise<T>; get size(): number; empty(): boolean }
export class Event { set(): void; clear(): void; isSet(): boolean; wait(signal?: AbortSignal): Promise<void> }
export interface Handle<T> { readonly promise: Promise<T>; readonly signal: AbortSignal; readonly done: boolean; abort(): void }
export function spawn<T>(fn: (signal: AbortSignal) => Promise<T>): Handle<T>;
// src/compat.ts
export class ValueError extends Error {}  export class KeyError extends Error {}
export function isoSeconds(d?: Date): string;                 // "2026-11-20T11:55:47", giờ máy
export function sha256Hex(data: string | Uint8Array): string;
export function which(cmd: string): string | null;            // PATH × PATHEXT trên Windows
export function pyRound(x: number, ndigits?: number): number; // làm tròn kiểu ngân hàng như round() của Python
// tests/helpers.ts
export function tmpDir(): string;                             // thư mục tạm mới, xoá khi process thoát
export function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T>;
```
`tests/setup.ts` (nạp bằng `--import`): trước mỗi test, `LUXEBOTS_HOME` trỏ tới một thư mục tạm mới (thay `_isolated_home` của `conftest.py`). Nếu `node:test` không cho hook gốc từ file nạp trước thì làm cho mỗi process và ghi rõ trong báo cáo.

`tests/layers.test.ts`: `LAYERS` như bảng tầng trong spec. Lấy import bằng regex (`import … from`, `import type`, `export … from`, `import("…")`), tên module là đoạn đầu dưới `src/` bỏ `.ts`; `src/index.ts` và `src/cli.ts` thuộc tầng `ui`. Thông báo lỗi như bản Python (`… is in no layer: add it to LAYERS`).

- [ ] Viết test `aio` (khoá chỉ cho một người, hàng đợi chờ rồi nhận, `get` bị huỷ ném lỗi `isAbort`, `sleep` bị huỷ ném lỗi `isAbort`, `timeout` ném `TimeoutError`, `spawn(...).abort()` làm `promise` ném lỗi `isAbort`), test `compat` (`isoSeconds(new Date(2026, 10, 20, 11, 55, 47)) === "2026-11-20T11:55:47"`, `pyRound(2.5) === 2`, `pyRound(3.5) === 4`, `which("node")` khác null), và test tầng. Chạy: đỏ.
- [ ] Viết `aio.ts`, `compat.ts`, `helpers.ts`, `setup.ts`.
- [ ] Chạy ba file test: xanh; `npm run check`, `npm run lint` sạch trên file của task.
- [ ] Báo cáo.

### Task 2: repo, undo, slack, telegram (tầng 1)

**Python:** `hrstcrew/repo.py`, `undo.py`, `slack.py`, `telegram.py`.
**Files:** Create `src/repo.ts`, `src/undo.ts`, `src/slack.ts`, `src/telegram.ts`. Test `tests/checks.test.ts`, `tests/undo.test.ts`, `tests/telegram.test.ts` (chỉ test Owner = T2).

**Interfaces — Produces:** tên public của bốn module theo R3. `slack.post` và `telegram.Bot.call`/`download` thành `async` (Python gọi chúng qua `to_thread`); `Bot.call(method, wait = 30, params)` nhận tham số Telegram trong một object (`timeout` của `getUpdates` nằm trong object đó, không đụng thời gian chờ HTTP). `repo.fingerprint`, `repo.mapOf` cũng thành `async` vì mọi chỗ gọi trong Python đi qua `to_thread` (sửa ở đợt sửa cuối, R-15); `Undo.*` giữ đồng bộ.

**Ghi chú:** `undo.diffs()` dùng `difflib.SequenceMatcher(None, a, b, False).get_opcodes()`: viết lại thuật toán đó (không junk) trong `undo.ts`, cùng kết quả. Regex `_TESTS`, `_SILENCED` theo R12. `repo.py` bỏ qua cả `.luxebots` và `.hrstcrew`.

- [ ] Chuyển test Owner = T2: đỏ. - [ ] Chuyển bốn module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 3: domain

**Python:** `hrstcrew/domain.py`. **Files:** `src/domain.ts`. Test `tests/core.test.ts`, `tests/describe.test.ts` (Owner = T3).

**Interfaces — Produces:** mọi enum (R5), dataclass (R6), `Plan.from_dict`/`to_dict` thành `planFromDict`/`planToDict`, `describe`, `Toolkit`, `Function` (`schema` là JSON Schema, giữ nguyên), `ASK_ONLY`, `CODER_ROLES`, `DEFAULT_MODEL`, `DEFAULT_EFFORT`, `Image`, `TraceEvent`, `BrainRequest`, `BrainResult`. Các task sau dùng đúng các tên này.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 4: home, settings, users, background, auth

**Python:** `home.py`, `settings.py`, `users.py`, `background.py`, `auth.py`. **Files:** `src/` cùng tên. Test `tests/auth.test.ts` (Owner = T4) và test mới `tests/home.test.ts`.

**Interfaces — Produces:**
- `home()`: `LUXEBOTS_HOME`, hoặc `.luxebots` cạnh `src/` (thư mục gốc của luxebots).
- `projectDir(repo)`, `slug(path)` cho kết quả trùng hrstcrew, `memoryDir(repo)`, `memoryFile`, `memoryFiles`.
- `Settings`, `ALIASES`, `EFFORTS`, `TTLS`; `Users`, `LOCAL`.
- `Background { spawn<T>(fn: (signal: AbortSignal) => Promise<T>): Handle<T>; waitIdle(): Promise<void> }` (cùng các method Python có, theo R3).
- `ClaudeAuth`: `env` là object `ClaudeBrain` giữ tham chiếu; `loggedIn()`, `status()`, `setApiKey()`, `dropApiKey()`, `startLogin()`, `submitCode()`, `logout()`.

**Ghi chú:**
- `auth` gọi Claude Code bằng file chạy đi kèm SDK (`@anthropic-ai/claude-agent-sdk-win32-x64`, cách SDK tìm nó: `sdk-map.md` mục 9), không dùng `claude` trên PATH.
- Kiểm API key bằng `fetch` `GET https://api.anthropic.com/v1/models`; test thay `fetch` bằng bản giả.
- `users` so khoá bằng `crypto.timingSafeEqual`.
- Test mới `tests/home.test.ts`: `slug("D:\\Work\\hrst-ai-multi-agent-coding\\workspaces") === "D-Work-hrst-ai-multi-agent-coding-workspaces"` và `slug("D:\\tmp\\memlive\\repo") === "D-tmp-memlive-repo"`.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 5: checks, toml

**Python:** `checks.py`. **Files:** `src/checks.ts`, `src/toml.ts` (tầng 0). Test `tests/checks.t5.test.ts`, `tests/browser_qa.test.ts` (Owner = T5), test mới `tests/toml.test.ts`.

**Interfaces — Produces:** tên public của `checks` theo R3 (`FILE = ".luxebots/checks.toml"`, `Flow`, đọc file, chạy lệnh kiểm, app cho QA, `[change_gate]`); `parseToml(text: string): Record<string, unknown>` ném `ValueError` có số dòng khi sai cú pháp.

**Ghi chú:**
- `parseToml` đủ cho mọi thứ checks.toml dùng trong code, test và `docs/` của hrstcrew: bảng, mảng bảng, chuỗi thường và literal, chuỗi nhiều dòng, số, bool, mảng, bảng inline, chú thích.
- Đọc `<repo>/.luxebots/checks.toml`, chưa có thì `<repo>/.hrstcrew/checks.toml`.
- Giết cả cây process (`taskkill /T /F`), giới hạn thời gian bằng `timeout` của `aio`, cache `_passed` của module.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 6: brain

**Python:** `brain.py`. **Files:** `src/brain.ts`. Test `tests/trace.test.ts` (Owner = T6).

**Interfaces — Produces:** `Brain` (abstract, `run(request, trace?, signal?)`), `ClaudeBrain`, `FakeBrain`, `BrainError`, các hằng và hàm public theo R3. `FakeBrain` giữ đúng hành vi Python (kết quả theo thứ tự, ghi lại mọi request, hết kết quả thì ném `BrainError("FakeBrain: no scripted result left")`).

**Ghi chú:**
- Đọc `sdk-map.md` (mọi khác biệt G1–G8 và mục 9).
- Tool trong process đi qua MCP server dựng bằng `@modelcontextprotocol/sdk` nhận thẳng JSON Schema (`createSdkMcpServer` của TS đòi Zod). Tên server `luxebots`.
- `env` gộp `process.env` rồi đè `auth.env` (giữ biến trống), bỏ `CLAUDECODE`.
- Signal nối vào `abortController` của `query`.
- Rate limit và task message đổi về tên trường hrstcrew đang ghi.
- Sổ chi phí `session_costs.json` như Python.
- Controller chạy thật với haiku sau khi task xong, trước review; implementer không cần mạng.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 7: sessions, codex

**Python:** `sessions.py`, `codex.py`. **Files:** `src/sessions.ts`, `src/codex.ts`. Test `tests/codex.test.ts`, `tests/core.t7.test.ts` (Owner = T7).

**Interfaces — Produces:** `SessionStore`, `InMemorySessionStore`, `JsonSessionStore`; `CodexBrain`, `WithCodex`, `isCodex`, tên public khác theo R3.

**Ghi chú:** `codex exec --json` chạy bằng `spawn`, prompt qua stdin, đọc JSONL theo dòng, huỷ bằng signal (giết cả cây process).

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 8: memory

**Python:** `memory.py` (1573 dòng). **Files:** `src/memory.ts`. Test `tests/memory.test.ts` (Owner = T8, 52 test), cộng một test mới.

**Interfaces — Produces:** `Graph` với mọi method Python theo R3 (`feature`, `planned`, `changed`, `decided`, `dropFeature`, `recall`, `remember`, `forget`, `functions`, `brief`, `overview`, `show`, `humanForget`, `rm`, `facts`, `export`, `pendingText`, `settle`, `keep`, `waiting`, `steered`, `skillSaved`, `lint`, `context`, `propose`, `apply`, `fresh`), `Who`, các hằng (`BRIEF_HEAD`, `PENDING_HEAD`, `NOTHING`, `MAX_TEXT`, `MAX_ABOUT`, `MAX_PATH`, `RECALL_LINES`, `BRIEF_LINES`, `CONTEXT_LINES`).

**Ghi chú:**
- Schema chép nguyên văn từ `port-inventory.md`, cả FTS5 `unicode61 remove_diacritics 2`, bm25, JSON1.
- Đồng bộ file note theo `mtime`; export ra vault Obsidian.
- Test mới (Review Focus): fact "Phí làm tròn lên tới nghìn đồng" tìm được bằng `recall` với "phi lam tron".

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 9: browser

**Python:** `browser.py`. **Files:** `src/browser.ts`, `src/difflib.ts` (tầng 0), sửa `src/undo.ts`. Test `tests/browser_qa.t9.test.ts` (Owner = T9), test mới `tests/difflib.test.ts`.

**Interfaces — Produces:** tên public của `browser` theo R3 (tool cho QA, một origin). `difflib.ts`: `class SequenceMatcher { constructor(a: string[], b: string[], autojunk = true); getOpcodes(): [tag, i1, i2, j1, j2][]; getGroupedOpcodes(n = 3) }`, `unifiedDiff(a, b, fromfile = "", tofile = "", n = 3): string[]`, cùng kết quả với `difflib` của Python (kể cả luật autojunk khi `b` có từ 200 dòng).

**Ghi chú:**
- `playwright-core` 1.65 (cùng phiên bản với Playwright Python đang dùng), `chromium.launch({ channel })` trên trình duyệt đã cài, chặn origin khác bằng `page.route` và `page.routeWebSocket`, snapshot ARIA kiểu `"ai"` như Python.
- `browser.py` dùng `difflib.unified_diff(..., n=0)`, `undo.py` dùng `SequenceMatcher(None, a, b, False).get_opcodes()`. Hai chỗ dùng chung `src/difflib.ts`: bỏ bản `opcodes` riêng trong `undo.ts` (Task 2 đã xong, task này nhận sửa file đó), test của undo vẫn xanh.
- Test `difflib` so với kết quả của Python trên vài cặp danh sách (dòng lặp, chèn, xoá, một cặp từ 200 dòng có dòng xuất hiện dày để bật autojunk), giá trị mong đợi lấy bằng Python ghi thẳng vào test.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 10: agents

**Python:** `agents.py` (724 dòng). **Files:** `src/agents.ts`. Test `tests/orchestrator.test.ts`, `tests/core.t10.test.ts`, `tests/memory.t10.test.ts` (Owner = T10).

**Interfaces — Produces:** `PERSONAS`, `TEAM`, `CREW`, `Agent`, `AgentError`, `BusinessAnalystAgent`, `CoderAgent`, `ReviewAgent`, `TechLeadAgent`, `DeveloperAgent`, `DeskAgent`, `RouterAgent`, `Route`, `agent(...)`, tên khác theo R3. Persona đọc từ `src/personas`.

**Ghi chú:** giới hạn 20 phút không có dấu hiệu làm việc và 3 giờ tổng (`_watched`) thành huỷ bằng signal; thông báo lỗi giữ nguyên.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 11: roster

**Python:** `roster.py`. **Files:** `src/roster.ts`. Test `tests/roster.test.ts` (Owner = T11).

**Interfaces — Produces:** `Roster`, `IT`, tên khác theo R3; thư mục `<home>/agents/<name>/`.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 12: inbox

**Python:** `inbox.py` (905 dòng), `tests/mailbox_server.py`. **Files:** `src/inbox.ts`, `tests/mailbox_server.ts`. Test `tests/inbox.test.ts` (Owner = T12).

**Interfaces — Produces:** `Inbox`, `INBOX_CHAT`, `DESK`, `DESK_FOR`, tên khác theo R3; `Inbox.command(arg): Promise<string>`, `round()`.

**Ghi chú:**
- Đăng nhập Microsoft như `acquire_token_interactive` của `msal` mà `inbox.py` dùng: luồng authorization code với PKCE, mở trình duyệt hệ thống, redirect về `http://localhost:<cổng>` do một server `node:http` tạm nghe; đổi code lấy token và làm mới token bằng `fetch` (`/oauth2/v2.0/authorize`, `/oauth2/v2.0/token`), thay `msal`. Không dùng device code: app Azure của người dùng chỉ khai redirect `http://localhost`. Token lưu `<home>/inbox.token` dạng JSON của luxebots, khoá bằng DPAPI qua PowerShell (`[Security.Cryptography.ProtectedData]`, phạm vi CurrentUser, dữ liệu đi qua stdin) trên Windows; nơi khác dùng quyền file `0600`.
- Microsoft Graph bằng `fetch`. MCP server đọc mail qua `Client` của `@modelcontextprotocol/sdk` (stdio hoặc streamable HTTP).
- Nguồn `mock` như Python.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 13: orchestrator: state, store, ports, record

**Python:** `orchestrator/state.py`, `store.py`, `ports.py`, `record.py`, `__init__.py`. **Files:** `src/orchestrator/state.ts`, `store.ts`, `ports.ts`, `record.ts`, `index.ts` (xuất mọi tên của `orchestrator/__init__.py` trừ `Orchestrator`; Task 14 thêm dòng đó). Test theo Owner = T13: `tests/memory_search.test.ts`, `tests/checks.t13.test.ts`, `tests/browser_qa.t13.test.ts`, `tests/memory.t13.test.ts`, `tests/orchestrator.t13.test.ts`.

**Interfaces — Produces:** `State`, `Gate`, `EventKind`, `Event`, `Feature`, `waitingGate`, `waitingGates`, máy trạng thái thuần; `EventStore`, `UiLog`, `Links`, `chatSource`, `SEARCH`; `HumanChannel`, `Infra`, `FakeHumanChannel`, `FakeInfra`; record của feature.

**Ghi chú:** schema của `events.db` (bảng event và bảng log) chép nguyên văn; `chatSource` nhận `web`, `vscode`, `telegram`.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 14: orchestrator: service

**Python:** `orchestrator/service.py`. **Files:** `src/orchestrator/service.ts`, thêm `Orchestrator` vào `src/orchestrator/index.ts`. Test Owner = T14: `tests/undo.t14.test.ts`, `tests/checks.t14.test.ts`, `tests/browser_qa.t14.test.ts`, `tests/memory.t14.test.ts`, `tests/orchestrator.t14.test.ts`, `tests/roster.t14.test.ts`.

**Interfaces — Produces:** `Orchestrator` với mọi method Python theo R3 (`startFeature`, `decide`, `delete`, `resume`, `rememberAll`, `waitIdle`, `feature`, `chatFeatures`, `running`, `flows`, `onState`, `editorKit`, `pinned`, `links`, `memory`, `settings`, `roster`, `background`, `rateLimit`…).

**Ghi chú:** `deepcopy` thành `structuredClone`; task của feature giữ `Handle` để huỷ khi xoá feature; vòng thử lại và ngủ chờ rate limit nhận signal.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 15: context, stats, steer

**Python:** `context.py`, `stats.py`, `steer.py`. **Files:** `src/` cùng tên. Test `tests/orchestrator.t15.test.ts` (Owner = T15).

**Interfaces — Produces:** `Context`, `stats.report`, `Steer` (`report`, `proposal`, `request`), `USAGE`, tên khác theo R3.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 16: lobby

**Python:** `lobby.py`. **Files:** `src/lobby.ts`. Test Owner = T16: `tests/inbox.t16.test.ts`, `tests/memory.t16.test.ts`, `tests/orchestrator.t16.test.ts`, `tests/roster.t16.test.ts`, cộng một test mới trong `tests/lobby.test.ts`.

**Interfaces — Produces:** `Lobby` với `say(text, opts): Handle<void>`, `develop(text, opts): Handle<void>`, `tell(chat, text): boolean`, các thuộc tính `inbox`, `said`.

**Ghi chú:** mỗi chat một `Lock` (lượt sau chờ); `CancelledError` trong `_alone` thành bắt lỗi huỷ, báo `stopped` rồi ném tiếp. Test mới (Review Focus): huỷ một lượt đang chạy thì chat nhận `stopped` và lượt kế tiếp của cùng chat chạy được.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 17: routines

**Python:** `routines.py`. **Files:** `src/routines.ts`. Test `tests/routines.test.ts` (Owner = T17).

**Interfaces — Produces:** `Routines` (`command`, `tick`, `run`, `items`), `ROUTINES_CHAT`, tên khác theo R3.

**Ghi chú:** lịch `daily HH:MM`, `weekly mon..sun HH:MM`, `every <N>m|h` theo giờ máy; `last_run` ghi bằng `isoSeconds`.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 18: ui: commands, editor_tools

**Python:** `ui/commands.py`, `ui/editor_tools.py`. **Files:** `src/ui/commands.ts`, `src/ui/editor_tools.ts`. Test Owner = T18: `tests/ui.test.ts`, `tests/auth.t18.test.ts`, `tests/checks.t18.test.ts`, `tests/memory.t18.test.ts`, `tests/orchestrator.t18.test.ts`, `tests/routines.t18.test.ts`.

**Interfaces — Produces:** `Commands` (`run(text, chat, kit, admin)`), `HELP`, `LEARN`, `ADMIN`; `Bridge`, `toolkit`, `ASK`, `NO_TOOLS`, `WAIT`, `NOT_RUN`, `remoteNote`, tên khác theo R3. `HELP` đổi chữ theo R17. Kiểu `TelegramChat` chỉ `import type` (Task 20 viết nó).

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 19: ui: server, cli, index

**Python:** `ui/server.py` (1172 dòng), `ui/__main__.py`, `hrstcrew/__init__.py`. **Files:** `src/ui/server.ts`, `src/cli.ts`, `src/index.ts`; helper `startServer()` trong `tests/helpers.ts` (thêm vào cuối file). Test Owner = T19: `tests/lines.test.ts`, `tests/ui.t19.test.ts`, `tests/memory_search.t19.test.ts`, `tests/browser_qa.t19.test.ts`, `tests/memory.t19.test.ts`, cộng một test mới.

**Interfaces — Produces:**
- `createApp(defaultProject, auth, brain, root, users?)` trả `{ handler, start(), stop() }`: `start()` chạy việc của lifespan (tiếp tục việc dở, đồng hồ, Telegram), `stop()` dừng chúng.
- `buildProject`, `Project`, `WebHumanChannel`, `_Lines` (export với tên `Lines`), `ASK_TOOL`, `DIST` = `web/dist`.
- Route giữ nguyên từng cái.
- `cli.ts`: `--port`, `serve`, `user add <name> [--admin]` như `__main__.py`.
- `startServer(app)` mở ở cổng 0, trả `{ url, close() }`.

**Ghi chú:**
- `node:http` với bảng route nhỏ; SSE viết tay (`text/event-stream`).
- `SameOrigin`, khoá cá nhân (header `Authorization` hoặc cookie `luxebots_key`), endpoint `/v1/chat/completions` stream từng chữ.
- Telegram dựng như Python (`TelegramChat` của Task 20, nạp lúc chạy). Task 20 chưa có thì để `tg = null` sau một dòng `// Task 20`, Task 20 thay.
- Test mới (Review Focus): một job của đồng hồ ném lỗi, lần đếm sau vẫn chạy.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 20: ui: telegram_chat

**Python:** `ui/telegram_chat.py`. **Files:** `src/ui/telegram_chat.ts`; nối vào `src/ui/server.ts` (chỗ `// Task 20`). Test `tests/telegram.t20.test.ts` (Owner = T20).

**Interfaces — Produces:** `TelegramChat`, `Hub`, `Config`, `PREFIX`, `REFUSED`, `UPDATES`. `Bot` của Task 2 là async.

- [ ] Chuyển test: đỏ. - [ ] Chuyển module. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 21: import

**Files:** `src/importer.ts` (tầng `ui`), lệnh `import` trong `src/cli.ts`, `tests/fixtures/make_hrstcrew_home.py`, `tests/fixtures/hrstcrew-home/` (do script sinh), test `tests/importer.test.ts`.

**Interfaces — Produces:** `importHome(source: string, target: string, opts: { force?: boolean }): ImportReport` với `ImportReport = { copied: string[]; skipped: string[]; notes: string[] }`; `node src/cli.ts import [<source>] [--force]` in report.

**Ghi chú:**
- Danh sách chép, chép nhưng tắt, không chép: mục "Nhập dữ liệu" của spec. SQLite chép bằng `backup()` của `node:sqlite`.
- Script sinh home mẫu chạy bằng Python của hrstcrew (`D:/Work/hrst-ai-multi-agent-coding/.venv/Scripts/python.exe`) với `HRSTCREW_HOME` là thư mục tạm, không đụng `.hrstcrew` thật.
- Home mẫu gồm một feature qua cổng spec và plan, một fact trong memory, một `settings.json` CRLF, một `telegram.json` đang bật, một file credential giả trong `claude/`.

**Tests (mới):**
- chép đủ và `buildProject` trên home đích đọc ra đúng trạng thái feature và fact;
- `telegram.json` đích có `on: false`;
- file credential không có ở đích;
- nguồn không đổi một byte (băm trước và sau);
- đích đã có thì từ chối, `force` thì chép.

- [ ] Viết test: đỏ. - [ ] Viết module và script, sinh home mẫu. - [ ] Xanh, check, lint. - [ ] Báo cáo.

### Task 22: tài liệu

**Files:** `docs/architecture/*.md`, `CLAUDE.md`.

- [ ] `docs/architecture`: đường dẫn `.py` thành `.ts`, tên theo R3 và R17, chỗ nói `asyncio` thành `AbortSignal`/`aio`, thêm mục cho `aio`, `compat`, `toml`, `importer`. Tiếng Việt.
- [ ] `CLAUDE.md`: bản đồ module `.ts`, tầng, lệnh kiểm và chạy, luật (như hrstcrew, cộng: chỉ gói đã duyệt, hỏi trước khi cài).
- [ ] Báo cáo.

Sau Task 22, controller: chạy thật với haiku (server cổng khác, home tạm; một lượt lobby, một feature qua cổng, một request kiểu VS Code; import bản sao dữ liệu thật vào home tạm và mở web UI), đếm đối chiếu test, review toàn bộ, ghi chú đóng băng vào `CLAUDE.md` của hrstcrew.
