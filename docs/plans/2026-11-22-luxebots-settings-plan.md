# Settings: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Các lệnh có trạng thái để xem và chỉnh (tài khoản, model, kết nối, routine, scorecard) có giao diện trong Settings của web UI, lệnh vẫn giữ. Lệnh trơn mở giao diện. Chat có menu ⋯. Routine có Pause/Resume. VS Code từ chối URL webhook Slack.

**Architecture:** Mỗi module trả trạng thái có cấu trúc: `Routines.status()`, `stats.card()`, `Steer.status()`, `Inbox.status()`, `ClaudeAuth.usingApiKey()`; trạng thái settings do `commands.ts` dựng. Server mở GET và POST `{command}` cho từng mục. POST chạy đúng dòng lệnh qua `Commands`, với `say` thu câu trả lời lại thay vì đăng vào chat. Web UI có tấm Settings với các tab dùng các route đó.

**Tech Stack:** Node 24, `node:test`, React + Vite (web). hrstcrew: Python 3.12, pytest. Không gói mới.

**Spec:** [2026-11-22-luxebots-settings.md](2026-11-22-luxebots-settings.md). Quy ước: [2026-11-22-luxebots-porting-rules.md](2026-11-22-luxebots-porting-rules.md), `CLAUDE.md`.

## Global Constraints

- Không gói ngoài, không `npx` gói chưa cài, không lệnh git đổi trạng thái, không commit (controller commit).
- Không mạng trong test (FakeBrain, fetch giả); không chạm `.hrstcrew`, `.luxebots` thật; không bật hay khởi động lại server trên cổng 8765/8766.
- Không trạng thái, câu trả lời hay log nào chứa API key, token, URL webhook hay header MCP.
- Câu chữ của lệnh hiện có không đổi, trừ chỗ spec nói (dòng `/routine` có "paused", hai câu trả lời pause/resume, phần HELP và usage của `/routine`).
- Code tiếng Anh; `docs/` tiếng Việt; luxebots LF; hrstcrew giữ kiểu xuống dòng của từng file nó sửa.
- Web UI theo luật: không màu tím, một màu nhấn vàng (`--accent`, `--accent-ink`), phiếu cổng là thứ in đậm duy nhất, không `·` nối meta, không viết hoa toàn bộ, không emoji.

## Review Focus

- **Bí mật lộ qua trạng thái hay câu trả lời** (API key, token bot, URL Slack, header MCP inbox) ở bất kỳ route, tab hay log nào. Test ở Task 2 (trạng thái), Task 3 (route), Task 4 (ô nhập xoá ngay, không `localStorage`).
- **Hai đường lệch nhau:** tab gửi một dòng khác với dòng gõ tay, hoặc route chạy được lệnh ngoài mục của nó. Test ở Task 3 (danh sách lệnh được phép) và Task 4 (dòng ghép từ form Add routine và từ bảng Models).
- **Routine đang dừng vẫn chạy theo lịch,** hoặc trạng thái dừng mất sau khi khởi động lại. Test ở Task 1.
- **Lệnh trơn mở nhầm giao diện,** hoặc nuốt mất lệnh có đối số. Test ở Task 4 (kiểm trên trình duyệt của controller).
- **Hành vi cũ đổi:** câu `/stats` khác đi, hay lệnh chạy khác khi đi qua route. Test ở Task 2 (văn bản `/stats` y như cũ) và Task 3.

---

### Task 1: routine Pause/Resume, lần chạy tới, trạng thái

**Files:** Modify `src/routines.ts`, `src/ui/commands.ts` (chỉ phần HELP của `/routine`), `docs/architecture/harness-loop.md` (mục routines); tests ở file test routines hiện có, thêm file mới nếu cần.

**Interfaces — Produces:**
```ts
export interface RoutineStatus {
  id: string; kind: "custom" | "cleanup" | "report" | "news" | "memory"; when: string; model: string;
  prompt: string; slack: boolean; paused: boolean; last_run: string; next_run: string | null; cost_usd: number;
}
// Routine thêm paused: boolean (newRoutine mặc định false; file cũ không có trường này thì false)
export function nextRun(when: string, last: Date): Date; // slot đầu tiên sau `last`
class Routines { status(): RoutineStatus[] } // next_run: null khi đang dừng; cùng định dạng giờ local với last_run
```
- `/routine pause <id>` và `/routine resume <id>` với câu trả lời của spec; id lạ thì trả như các lệnh con khác.
- `tick()` bỏ qua routine đang dừng; `/routine run <id>` vẫn chạy nó.
- Dòng liệt kê thêm `paused` cho routine đang dừng; usage và HELP liệt kê `pause <id>`, `resume <id>`.
- [ ] Test đỏ: tick bỏ qua routine dừng; run vẫn chạy; lưu rồi đọc lại; câu trả lời và dòng liệt kê; `nextRun` cho daily, weekly, every; `status()` không có URL Slack.
- [ ] Viết. - [ ] Xanh, `npm run check`, lint/fmt file của mình. - [ ] Báo cáo.

### Task 2: trạng thái có cấu trúc của stats, steer, inbox, auth

**Files:** Modify `src/stats.ts`, `src/steer.ts`, `src/inbox.ts`, `src/auth.ts`; tests ở file test hiện có của từng module (thêm file mới nếu cần).

**Interfaces — Produces:**
```ts
// stats.ts — report(orch) và scorecard(...) trả đúng chuỗi như cũ, giờ dựng từ compute
export interface Scorecard {
  features: number; deployed: number; halted: number; open: number; cost_usd: number;
  first_answers: { who: string; gate: string; signed: number; asked: number }[];
  without_human: { by: string; count: number }[];
  cost_per_change: number | null;
  deployed_means: { cost_usd: number; fix_rounds: number; median_hours: number | null } | null;
  failed_checks: { name: string; count: number }[];
  weeks: { week: string; started: number; deployed: number; signed_first_pct: number | null; avg_cost_usd: number | null }[];
  cache: Record<string, number>; // tên do task đặt, liệt kê trong báo cáo; web hiện thành bảng tên–giá trị
}
export function card(orch: Orchestrator): Scorecard | null; // null khi chưa có feature
// steer.ts
class Steer { status(): { n: number; kind: "rule" | "check"; problem: string; seen: number; proposal: string }[] } // lần báo cáo gần nhất, n như /steer apply
// inbox.ts
class Inbox { status(): { source: "graph" | "mock" | ""; owner: string; on: boolean; digest_at: string; interval_s: number;
  keep_days: number; skip: string[]; slack: boolean; cost_usd: number } }
// auth.ts
class ClaudeAuth { usingApiKey(): boolean }
```
- [ ] Test đỏ:
  - `compute`/`card` khớp số với `/stats` trên cùng dữ liệu;
  - văn bản `/stats` y như cũ (các test hiện có giữ nguyên);
  - `Steer.status()` sau một `report()` với FakeBrain;
  - `Inbox.status()` không có URL Slack hay header MCP;
  - `usingApiKey()` đúng sau `setApiKey`/`dropApiKey`.
- [ ] Viết. - [ ] Xanh, `npm run check`, lint/fmt file của mình. - [ ] Báo cáo (tên các khoá `cache` ở đầu báo cáo).

### Task 3: route của từng mục, câu trả lời thu lại, VS Code từ chối URL Slack

**Files:** Modify `src/ui/server.ts`, `src/ui/commands.ts` (thêm `settingsStatus`), `docs/architecture/vscode.md`, `docs/architecture/auth-and-settings.md`, `docs/architecture/inbox.md`, `docs/architecture/harness-loop.md` (đoạn API cho routines và scorecard); create `tests/settings_api.test.ts`.

**Interfaces — Consumes:** Task 1 (`Routines.status`) và Task 2 (`card`, `Steer.status`, `Inbox.status`, `usingApiKey`). **Produces:** các route của bảng API trong spec, và:
```ts
export function settingsStatus(s: Settings): { roles: { name: string; subagent: boolean; codex: boolean; model: string | null; effort: string | null }[];
  models: string[]; efforts: string[]; cache: string | null }
// server.ts: commands(p, wait, signal, say?) — say thay cho p.channel.notify khi có
```
- POST `{command}`:
  - lệnh có từ đầu ngoài danh sách của mục thì 400;
  - `/api/inbox` không nhận `/inbox` trơn;
  - `/api/scorecard` chỉ nhận `/steer` trơn;
  - chạy `commands(p, false, undefined, thu).run(command, "", nothing, req.user.admin)` rồi trả `{reply, status}`.
- `/api/account`, `/api/settings`: 403 khi không phải admin. `/api/inbox`, `/api/routines`: 404 khi `inbox` hoặc `routines` null.
- `email` của account lấy từ `auth.status()` khi đã đăng nhập; `method` từ `usingApiKey()` và `logged_in`.
- VS Code từ chối `hooks.slack.com/` như spec, đặt cạnh các chặn hiện có.
- [ ] Test đỏ:
  - hình dữ liệu GET của mỗi route;
  - POST hợp lệ trả `reply` và `status` mới;
  - 400 với lệnh ngoài mục, `/inbox` trơn, `/steer apply 1`;
  - 403 và 404;
  - không bí mật trong body nào (key, URL Slack);
  - VS Code từ chối URL Slack mà không chạy gì;
  - lệnh gõ trong chat vẫn đăng câu trả lời vào chat như cũ.
- [ ] Viết. - [ ] Xanh, `npm run check`, lint/fmt file của mình. - [ ] Báo cáo.

### Task 4: tấm Settings, lệnh trơn mở giao diện, menu ⋯ của chat

**Files:** Create `web/src/Settings.tsx` và component cho từng tab (`Account.tsx`, `Models.tsx`, `Routines.tsx`, `Scorecard.tsx`, thẻ inbox trong `Connections.tsx`); modify `web/src/App.tsx`, `web/src/Sidebar.tsx`, `web/src/Composer.tsx`, `web/src/CommandBox.tsx` (bỏ `/login`, `/settings`), `web/src/ChatList.tsx`, `web/src/Connections.tsx`, `web/src/types.ts`, `web/src/Icon.tsx` và icon mới nếu cần, `web/src/app.css`, `docs/architecture/web-ui.md`, `docs/architecture/chat-apps.md` (Connections giờ là một tab).

**Interfaces — Consumes:** API của spec, đúng hình và tên trường; có thể code trước khi server xong.
- Hành vi như spec mục Nguyên tắc, Settings, Menu ⋯.
- Bảng "lệnh trơn → giao diện" nằm ở một chỗ, Composer dùng nó cho cả Enter và palette.
- Ô bí mật (API key, URL Slack): `type="password"`, `autocomplete="off"`, xoá trước khi gửi; không gì vào `localStorage`.
- Lỗi mạng không ném lên console như vấn đề Task 3 của Connections từng có: bắt và hiện trong dòng trả lời của tab.
- Nút đang chạy (Run now, Refresh, Sign in) bị khoá và hiện "working…" tới khi có trả lời.
- [ ] Viết. - [ ] `npm run build` và `node src/office/director.check.ts` trong `web/` xanh. - [ ] Báo cáo (controller kiểm trên trình duyệt).

### Task 5: hrstcrew từ chối URL Slack ở VS Code

**Files (repo `D:/Work/hrst-ai-multi-agent-coding`):** Modify `hrstcrew/ui/server.py` (cạnh chặn token), test ở `tests/test_ui.py`, một dòng `docs/architecture/vscode.md`.
- Lời người dùng có `hooks.slack.com/` thì 400 "hrstcrew: Slack webhook URLs go in the web UI, not the editor" (giữ dưới 100 cột như ruff đòi), không chạy gì.
- [ ] Test đỏ. - [ ] Sửa. - [ ] pytest `tests/test_ui.py`, `ruff format`/`ruff check` file đã sửa. - [ ] Báo cáo.
