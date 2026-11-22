# Clean-up lần 2 (đích 4,5 trở lên): plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sửa hết 96 phát hiện của audit lần 2, để ở lần đo lại cuối mỗi tiêu chí (CC, CA, OOP, SOLID) đạt từ 4,5 trở lên, đích là 5.

**Architecture:**
- `Graph` thành điểm nối các phần nhỏ trong `src/memory/`.
- Phần chạy một agent của `Orchestrator` sang `orchestrator/runner.ts`.
- Server tách thành `Projects`, các module route và các mảng lệnh, dựng một lần trong `cli.ts`.
- Web: phần tính toán dời vào `feed.ts` thuần, có test; component chỉ hiển thị.

**Tech Stack:** TypeScript 7 trên Node 24, `node:test`, `node:sqlite`, React + Vite. Không thêm gói nào.

**Spec:** `docs/research/2026-11-22-audit2-clean-code-solid.md`. Phát hiện được gọi theo phần và số, ví dụ "Server #1". Bản đầy đủ của từng phần (file:dòng, cách sửa, tên, API đề xuất) ở `.superpowers/sdd/2026-11-22-luxebots-clean2-plan/audit-<phần>.md`, với `<phần>` là `core`, `memory`, `orchestrator`, `lobby`, `server`, `chatapps`, `infra`, `web`. Implementer đọc file của phần mình trước khi làm.

**Repo:** `D:/Side_Projects/luxebots` (nhánh `main`, chỉ commit local); riêng Task 5 làm ở `D:/Work/hrst-ai-multi-agent-coding`.

## Thứ tự

Task trong một đợt chạy song song, mỗi task giữ file của riêng nó. Đợt sau chỉ bắt đầu khi đợt trước đã review xong.

| Đợt | Task |
|---|---|
| 1 | 1 hạ tầng và helper chung, 2 chat app và auth, 3 core, 4 web đợt 1, 5 hrstcrew |
| 2 | 6 chuyển dùng chung |
| 3 | 7 tách memory |
| 4 | 8 orchestrator |
| 5 | 9 lobby, inbox, routines |
| 6 | 10 server: projects, route, nơi dựng đối tượng |
| 7 | 11 lệnh theo mảng, editor |
| 8 | 12 web đợt 2 |
| 9 | 13 dọn cuối và docs |

Module mới và tầng:
- `mailbox` ở tầng 4 (cùng `codex`, `claude`). Controller thêm vào `LAYERS` trước đợt 1.
- `src/memory/*`, `src/orchestrator/runner.ts`, `src/ui/**` thuộc module theo đoạn đầu của đường dẫn (`memory`, `orchestrator`, `ui`), nên không cần dòng mới.

## Quyết định đã chốt

- **Điểm:** mốc điểm của audit lần 2 dùng cho cả lần đo cuối, không đổi.
- **Làm tròn:** một quy tắc cho mọi con số người dùng thấy: `fixed(x, n)`, hoà thì về số chẵn, như dòng chi phí hiện nay. Routines đổi theo: `$0.0625` in là `$0.062`.
- **Import:** `luxebots import <hrstcrew home>` bắt buộc có đường dẫn, trừ khi có biến `HRSTCREW_HOME`. Không còn mặc định trỏ vào thư mục của tác giả.
- **Department:** `DepartmentAgent` giữ đúng giới hạn hiện nay: công cụ đọc cùng `Agent`, 40 lượt, $2.
- **Tiêu đề feature:** một hàm `title(f, limit = 80)`, theo cách `record.ts` đang làm: gộp khoảng trắng, cắt ở `limit` kèm `…`, rỗng thì dùng id.
- **Tin của kênh:** một union `ChannelMsg` trong `wire.ts`, dùng cho cả server lẫn web. Quyết định này thay Ruling 23 của plan trước.
- **Director:** phần kiểm director thành `tests/web_director.test.ts`, chạy trong `npm test`.
- **Formatter web:** Biome định dạng cả `web/src`. Lần định dạng lại nằm trong một commit riêng, chỉ có khoảng trắng.
- **Màu:** vàng của tech-lead giữ nguyên, vì `web-ui.md` xếp "lead" vào phía vàng.
- **Các hàm thay Python giữ lại:** `pyDumps`, `isoSeconds`, `comparePaths`, `ValueError`/`KeyError`/`OSError`; họ `pyRepr` chỉ để dựng chữ.
- **Lỗi Codex không tự hết:** ném `Unsupported extends Error` (export từ `brain.ts`), không phải `BrainError`, nên không bị thử lại.
- **Công cụ của editor:** giữ cả hai chế độ `wrap` và `native`, có test cho từng chế độ.

## Global Constraints

- **Hành vi.** Mọi hành vi giữ nguyên, trừ chỗ task ghi rõ là đổi. Mọi test hiện có phải xanh. Chỉ đổi assert khi task đổi hành vi hoặc đổi một API nội bộ mà test gọi; không bao giờ nới lỏng assert chỉ để test qua.
- **Tên test.**
  - Test hiện có giữ nguyên tên.
  - Test mới đặt tên `test_<hành_vi>` (snake_case, tiếng Anh) trong `tests/<module>.clean.test.ts`.
  - Mỗi lỗi được sửa có ít nhất một test, và test đó phải đỏ trên mã cũ.
- **Gói.** Không cài gói mới nào. `npx --no-install biome` thì được.
- **Không để lại lối cũ.** Không re-export, không alias, không wrapper "giữ cho tương thích". Đổi tên hay dời chỗ thì sửa luôn mọi nơi gọi, trong cùng task.
- **Hàm nhỏ chỉ có một bản,** và bản đó nằm ở `src/compat.ts`.
- **Kiểu.**
  - `Json` là `Record<string, unknown>` của `compat.ts`.
  - Không thêm `any`.
  - Dữ liệu từ bên ngoài được khai interface nhỏ cho đúng những trường được đọc, và chỉ cast một lần ở biên.
  - Test không với vào phần private bằng `as unknown as`; dùng tham số constructor hay một seam thật.
  - Còn sót `biome-ignore` thì phải ghi lý do.
- **Tầng.** `tests/layers.test.ts` phải qua. Nếu module của mình cần ở tầng khác, ghi vào báo cáo; không tự sửa `LAYERS`.
- **Định dạng đã lưu không đổi:** `events.db` (payload ghi bằng `pyDumps`), schema `memory.db` và `inbox.db`, `routines.json`, `telegram.json`, `discord.json`, `settings.json`, `links.json`, file người dùng.
- **Chữ agent và người đọc** giữ nguyên từng ký tự, trừ chỗ task ghi rõ. Mọi chữ đổi phải ghi vào báo cáo.
- **Văn bản và docs.**
  - Mọi file là LF.
  - Mã và chú thích bằng tiếng Anh; `docs/` bằng tiếng Việt.
  - Tên sản phẩm không chứa "Claude".
  - Web: không màu tím, chỉ một màu nhấn vàng.
  - Task nào đổi hành vi thì sửa docs chủ đề của nó (`docs/architecture/<chủ đề>.md`).
  - Chỉ Task 13 sửa `CLAUDE.md` và `docs/architecture/core.md`; các task khác ghi những dòng cần đổi vào báo cáo.
- **Không đụng trạng thái git.** Không `add`, `commit`, `stash`, `reset`, `checkout`, `restore`; controller commit.
- **Server và dữ liệu thật.**
  - Không chạy server, trừ khi dùng `LUXEBOTS_HOME` tạm dưới `D:/tmp/<tên>/` trên một cổng trống, và phải tắt nó trước khi báo cáo.
  - Không đụng `.luxebots/`, `.hrstcrew/` của hrstcrew, hay server đang chạy của người dùng (cổng 8765/8766).
  - File tạm chỉ nằm dưới `D:/tmp/<tên>/`, và phải xoá trước khi báo cáo.
- **File của task khác.** Chỉ sửa file mình sở hữu, cộng các chỗ gọi mà task cho phép. Nếu một test của task khác hỏng vì thay đổi của mình, chỉ sửa đúng các assert đó và ghi vào báo cáo.
- **Kiểm trước khi báo cáo.**
  - `npm run check`.
  - `npx --no-install biome check <các file đã sửa>`.
  - `node --test --import ./tests/setup.ts tests/<file>.test.ts` cho mọi file test import một module mà mình đổi hợp đồng.
  - Nếu sửa web: `npm run build` trong `web/`; trước khi Task 4 xong thì chạy thêm `node src/office/director.check.ts`.
  - `npm test` toàn bộ là việc của controller.

## Review Focus

1. **Tách memory:** một câu công cụ agent đọc, một lần ghi fact hay một dòng proposal bị đổi. Bước đầu của Task 7 ghim chúng bằng test trên mã cũ.
2. **Tách lệnh:** một mảng mất kiểm admin, mất chặn bí mật hay mất câu "not available"; `/help` và palette khác với những gì thật sự chạy. Task 11 có test chống lệch.
3. **Nơi dựng đối tượng:**
   - company server lại có bot hay inbox;
   - một route mất `authed`;
   - việc bị cắt ngang không được chạy tiếp lúc khởi động.

   Task 10 thêm test cho lối khởi động.
4. **`AgentRunner`:** phải giữ nguyên lần thử lại, back-off, chờ quota, hai khoá staging và checks, thứ tự sự kiện (`STAGING_READY` trước `DEPLOYED`), và Stop vẫn huỷ được agent đang chạy. Task 8 giữ các test hiện có và thêm test cho runner.
5. **Web:**
   - một quyết định bị từ chối phải để phiếu mở, còn nguyên chỗ sửa;
   - Escape và bàn phím vẫn chạy sau khi `Sidebar` nhận children.

   Task 4 thêm test thuần; controller kiểm trên trình duyệt.

---

### Task 1: hạ tầng repo và helper dùng chung

**Nguồn:** Infra #1 (phần `compat`), #2–#8; Orchestrator #8; Memory #6; Lobby #6.

**Sở hữu:** `src/compat.ts`, `src/flow.ts`, `src/aio.ts`, `src/checks.ts`, `src/browser.ts`, `src/difflib.ts`, `src/undo.ts`, cùng test của chúng (`compat*`, `flow*`, `aio*`, `checks*`, `browser*`, `difflib*`, `undo*`).

**Được sửa ở chỗ gọi:**
- `src/orchestrator/service.ts`: lời gọi `Browser.open`, và câu thử lại dùng `pyG`;
- `src/agents.ts`: `g()` thành `pyG`, `rel` thành `relativeTo`;
- `src/memory.ts`, `src/memory_export.ts`: `relativeTo`;
- `src/steer.ts`, `src/ui/commands.ts`: import `FILE` từ `flow`;
- `src/inbox.ts`, `src/routines.ts`: hai chỗ đọc file cấu hình dùng `readJson`.

Việc:
- [ ] `compat.ts`: `export function fixed(x: number, n: number): string`, như `f"{x:.{n}f}"` của Python: số hoà đúng nhị phân thì làm tròn về chẵn, giống `pyRound` hiện nay.
  - `pyRound` vẫn export tới Task 6; Task 6 thay mọi chỗ gọi rồi bỏ export.
  - Test: `fixed(0.0625, 3) === "0.062"`, `fixed(0.125, 2) === "0.12"`, `fixed(2.5, 0) === "2"`, `fixed(-0.0625, 3) === "-0.062"`, `fixed(1.5, 0) === "2"`.
- [ ] `compat.ts`: `relativeTo` dời từ `memory.ts:308`, giữ nguyên hành vi. `agents.ts` (`rel`), `undo.ts` (vẫn giữ phép kiểm `"."` của nó) và `memory_export.ts` dùng hàm này.
- [ ] `compat.ts`: `readJson<T>(file: string, fallback: T): T`.
  - File không có thì trả `fallback`.
  - File hỏng thì ném `ValueError(\`${file}: ${e.message}\`)`.
  - Dùng ở `inbox.ts` (đọc `inbox.json`) và `routines.ts` (đọc `routines.json`).
  - Test: một `inbox.json` có dấu phẩy thừa thì lỗi nêu đúng đường dẫn file.
- [ ] `compat.ts`: `pyG(x: number): string`, đủ như `:g` của Python, kể cả số mũ; lấy bản của `agents.ts`. `agents.ts` và câu thử lại ở `service.ts` dùng hàm này.
- [ ] Infra #2: trong `fnmatch` của `flow.ts`, escape `]` đứng đầu tập. Test với `[ab].py`, `[!a].py`, `[]].py`.
- [ ] Infra #3: `flow.text` dùng `splitLines`.
- [ ] Infra #4: xoá `Lock.locked`, `Event.clear`, `Event.isSet` và assert của chúng.
- [ ] Infra #5:
  - bỏ export của `answers`;
  - doc của `newChecks` mô tả hành vi, không nhắc Python;
  - `FILE` và `OLD_FILE` dời sang `flow.ts`.
- [ ] Infra #6: `static async open(url, shots, limit?)`, constructor private, getter `shots` chỉ đọc. Nơi gọi duy nhất ở `service.ts` chuyển sang `await Browser.open(...)`.
- [ ] Infra #7: `tag` có kiểu `"replace" | "delete" | "insert" | "equal"`.
- [ ] Infra #8: viết lại đầu file `compat.ts` theo 4 nhóm thật có trong file.

### Task 2: chat app và auth

**Nguồn:** ChatApps #1–#9 (`audit-chatapps.md`; #9 là test chập chờn ghi ở cuối phần Orchestrator).

**Sở hữu:**
- `src/ui/chat_bridge.ts`, `src/ui/telegram_chat.ts`, `src/ui/discord_chat.ts`;
- `src/telegram.ts`, `src/discord.ts`, `src/slack.ts`, `src/auth.ts`, `src/users.ts`;
- test `chat_bridge*`, `chat_apps*`, `telegram*`, `discord*`, `connections*`, `auth*`, `users*`, `slack*`;
- `tests/helpers.ts`, chỉ phần `FakeAuth` và `chatsFor`;
- docs `chat-apps.md`, và phần auth của `auth-and-settings.md`.

Việc:
- [ ] #1:
  - `config` thành `protected`.
  - `error` thành `private failure: { kind: "poll" | "gateway" | "event" | "send" | "follow"; text: string } | null`, cộng `get error(): string` trả đúng chữ như hiện nay (`${kind}: ${text}`).
  - Thêm `protected fail(kind, text)` và `protected clear(kind)`; `clear` chỉ xoá lỗi đúng loại đó.
  - Vòng theo dõi Gateway của Discord dùng `fail`/`clear`, nên lỗi `send:` không còn bị `gateway:` ghi đè.
  - Constructor của `TelegramChat` không đổi `config.link` mà không lưu.
  - Test: một lỗi gửi xảy ra trong lúc Gateway đang nối lại thì vẫn hiện.
- [ ] #2: `class BotFile<Id>` trong `chat_bridge.ts`, với API theo `audit-chatapps.md` #2.
  - `ChatBridge` dùng nó.
  - `<name>.json` giữ nguyên khoá và cách ghi.
  - Test cho allow, deny, ignore và token dựng thẳng `BotFile`; hai transport giả trong test được rút gọn.
- [ ] #3:
  - `Bot(token, fetchFn: typeof fetch = fetch)`;
  - `call(...)` trả `Promise<unknown>`;
  - `download` cast một lần.
  - Test: không nối được thì nhận `OSError` không chứa token; 401 thì hiện mô tả của Telegram; gọi được thì trả `result`; `download` chạy.
- [ ] #4:
  - `ClaudeAuth(configDir, opts: { cliTimeoutMs?: number; bin?: () => string } = {})`; `run` và `startLogin` gọi `this.bin()`.
  - Test bỏ hết cast vào `run`/`bin`.
  - Thêm test `startLogin` rồi `submitCode` với một CLI giả in ra URL.
- [ ] #5:
  - `protected abstract readonly limit` cộng một `split` chung ở lớp cha;
  - `writing` nhận `slipNext: boolean` thay cho cả `Out`;
  - `protected allowed(id)`.
- [ ] #6: `protected async failed(e, tell)` ở lớp cha, thay hai khối giống nhau.
- [ ] #7:
  - `Rest.call` và `RestApi` trả `Promise<Json | undefined>`;
  - `data` của `onEvent` và `d` của frame là `Json`;
  - `discord.ts` không còn `any`.
- [ ] #8:
  - `Gateway.session` tách `hello(send)` và `dispatch(t, d)`;
  - dời `period` lên cùng các trường khác;
  - `interval`, `backoff`, `invalidMs` thành tham số constructor;
  - `sleep` riêng thay bằng `aio.sleep(...).catch(() => {})`.
- [ ] #9: `test_run_stops_a_cli_that_outlives_its_time_limit` thành tất định: chờ file pid xuất hiện, có hạn chót, thay vì đọc ngay. Chạy 5 lần liền, cộng một lần trong lúc có coverage.

### Task 3: core

**Nguồn:** Core #1 (trừ phần ảnh), #3, #6, #7, #8, #9.

**Sở hữu:**
- `src/claude.ts`, `src/codex.ts`, `src/brain.ts`;
- `src/domain.ts`, chỉ `planFromDict` và các chú thích;
- `src/home.ts`, chỉ `memoryFiles`;
- `src/index.ts`, để xoá;
- `tests/layers.test.ts`, chỉ các ca `index`;
- test `brain*`, `claude*`, `trace*`, `codex*`, `core*`, `home*`, `describe*`.

Việc:
- [ ] #1: đọc tin của SDK bằng kiểu SDK export, theo `audit-core.md` #1.
  - Xoá `StreamBody`, `Block`, `ResultBody`, `TaskBody`, `Hunk`, `asHook`, `num`.
  - Hook có kiểu `HookCallback`.
  - `usage(u: NonNullableUsage, context): Usage`; `traceResult` cộng các trường của `usage()`.
  - `diff` đọc `FileEditOutput | FileWriteOutput`.
  - `truthy` chỉ còn ở dữ liệu JSON thô.
  - Chỉ giữ 4 cast ở biên (`tool_input`, `tool_use_result`, `structuredPatch`, `inputSchema`). Cast khi dựng ảnh ở lượt người dùng giữ lại tới Task 6.
  - Chữ trace và chi phí không đổi.
- [ ] #8: `runCost(usage, cost_usd, duration_ms, is_error): RunCost` trong `brain.ts`, dùng cho cả Claude lẫn Codex. Thứ tự khoá trong event giữ nguyên.
- [ ] #3:
  - `export class Unsupported extends Error` trong `brain.ts`.
  - Codex ném nó khi: không có CLI, vai trò cần quyền ghi, và `WithCodex(main, null)`.
  - Sửa `codex.test.ts:213,239`.
  - Test: lỗi đó không phải `BrainError`.
- [ ] #6: xoá `src/index.ts`, và các ca `index` trong `tests/layers.test.ts` (giữ ca `cli`).
- [ ] #7: `planFromDict` ném `ValueError("missing <khoá>")`. Test: thiếu khoá thì `TechLeadAgent.parse` trả về `AgentError("invalid plan: …")`.
- [ ] #9:
  - chú thích nói hành vi, không nói mã Python;
  - `home.memoryFiles` sort bằng một biểu thức, giữ đúng thứ tự (có test).

### Task 4: web đợt 1

**Nguồn:** Web #1–#8, #11–#15.

**Sở hữu:**
- `web/src/**`, trừ những phần Task 12 làm: `routines` trong `StatusBody`, `FactRow`/`MemoryBody`, `Msg`;
- `web/tsconfig.json`, `biome.json`;
- `tests/web_*.test.ts`;
- docs `web-ui.md`, `office.md`.

Việc:
- [ ] #1 (H):
  - `onDecide` trả `Promise<boolean>`, đúng khi `r.ok`;
  - `AskCard.go` chờ kết quả; chỉ `setDone` khi đúng; khi sai thì để editor mở và hiện lỗi của server;
  - `decide` đọc lỗi qua `call()` (việc #4).
- [ ] #2:
  - `chatView(msgs, features, selected)` trong `feed.ts`, trả `{ asks, items, slips, steps, results, tasks, activity, turnCalls, turnResult, leadBusy }`, có test trong `tests/web_feed.test.ts`;
  - `Log.tsx` giữ các ref, hai effect cuộn và switch theo item;
  - `App` giữ điều hướng, hành động và bố cục.
- [ ] #3:
  - `TaskInput` và `ResultInput` trong `types.ts`;
  - `feed.ts` export `agentName`, `taskInput`, `resultInput`, `TERMINAL`;
  - `AgentCard`, `Dag`, `FeatureRun`, director và `useFeed` gọi các hàm này thay cho cast;
  - director lấy `TERMINAL` và quy tắc "xong" của `subagentDone` từ `feed.ts`.
- [ ] #4:
  - `call(url, init?) → Promise<{ ok: true; body } | { ok: false; error: string }>` trong `shared.tsx`, đọc lỗi như `useRun` đang làm; `useRun` dựng trên nó;
  - dùng ở `send`, `decide`, Memory, `switchRepo`;
  - Memory giữ chữ đang sửa khi lỗi và hiện lỗi;
  - `Routines.add` chỉ xoá ô khi lệnh thành công.
- [ ] #5: `TabStatus({ error, loading, reply })` trong `shared.tsx`, dùng ở 5 tab.
- [ ] #6:
  - `useFeed` nạp mỗi feed trong `FEEDS` lúc bắt đầu và trả `notes`;
  - `isNote` dời vào `feed.ts`;
  - `Bell` nhận `notes`, bỏ `subscribe`.
- [ ] #7:
  - `Sidebar({ me, rate, children })`;
  - `App` dựng Search, Memory, nút plug, nút bánh răng và Bell làm children;
  - `ThemeToggle.tsx` tự giữ state của nó.
- [ ] #8: chuyển `office/director.check.ts` thành `tests/web_director.test.ts` (`node:test`), rồi xoá file `.check.ts`. Ghi vào báo cáo dòng của `CLAUDE.md` cần đổi.
- [ ] #11:
  - `quotaText(rl)`, một hàm định dạng thời lượng duy nhất (không còn in "1m60s") và `Subscribe` dời vào `shared.tsx`;
  - `Me` dời vào `types.ts`.
  - Bước cuối: bật formatter của Biome cho `web/src` trong `biome.json` rồi chạy `npx --no-install biome format --write web/src`. Báo riêng cho controller những file chỉ đổi khoảng trắng.
- [ ] #12: `GateRecord` cho bản ghi trong transcript; `AskCard` chỉ còn là phiếu sống.
- [ ] #13:
  - `Stage.world`/`figures` thành private;
  - thêm `world.deskBusy(role, { laptop, book })`;
  - theme vào qua `setDusk`;
  - xoá `onArrive`;
  - `still` và `seated` thành tham số constructor.
- [ ] #14: đổi tên class `.bell*`/`.conn*` dùng chung thành `.pop`, `.pop-panel`, `.pop-list`, `.card`, `.note`; `.ask-err` dùng `var(--danger)`.
- [ ] #15:
  - tablist của Bell có tabpanel và phím mũi tên;
  - các listbox có `aria-activedescendant`/`aria-controls`;
  - một live region báo dòng mới và cổng mới;
  - hai ô select có `aria-label`;
  - focus trở về nút bánh răng khi đóng Settings.

**Kiểm:** `npm run build` và `tests/web_*.test.ts`; `npx --no-install biome check web/src`; `npx tsc --noEmit -p web`. Controller kiểm trên trình duyệt sau review.

### Task 5: hrstcrew: `copy_template`

**Nguồn:** Orchestrator #1, phần hrstcrew (`hrstcrew/roster.py:116-125`).

**Repo:** `D:/Work/hrst-ai-multi-agent-coding`. Luật như plan trước:
- giữ CRLF ở file nào đang là CRLF;
- không đụng `tests/test_workspace_count.py` và `.hrstcrew/`;
- test dùng `FakeBrain`.

Việc:
- [ ] `copy_template(role)` chỉ nhận tên có trong danh sách role. Tên khác hoặc rỗng thì ném lỗi, kèm danh sách template.
- [ ] Test cho `""` và `"developer"`.
- [ ] Sửa docs nếu docs có mô tả.

**Kiểm:**
- `.venv/Scripts/python.exe -m ruff format` và `.venv/Scripts/python.exe -m ruff check` trên các file đã sửa;
- `.venv/Scripts/python.exe -m pytest -q tests -p no:cacheprovider`.

### Task 6: chuyển dùng chung

**Nguồn:** Infra #1 (các chỗ gọi); Core #1 (phần ảnh), #2, #4, #5, #10; Orchestrator #7, #9; Lobby #17.

**Sở hữu:** mọi chỗ gọi mà các mục dưới đây cần. Task này chỉ đổi tên, dời và đặt kiểu; không tái cấu trúc. Chạy một mình trong đợt.

Việc:
- [ ] Mọi `pyRound` và hai bản `fixed` cục bộ (`state.ts`, `stats.ts`) thành `compat.fixed`.
  - `routines.ts` bỏ `toFixed(3)`/`toFixed(2)` và dùng `fixed`. Đây là chỗ cố ý đổi: hoà thì làm tròn về chẵn.
  - `inbox.ts:881 toFixed(4)` giữ nguyên, vì đó là giá trị lưu vào DB.
  - `pyRound` thành private trong `compat.ts`.
  - Test: dòng routine và dòng chi phí in cùng một chữ cho `0.0625`.
- [ ] Core #2:
  - `EFFORTS`, `type Effort`, `asEffort` trong `domain.ts`;
  - `Task.effort` và `BrainRequest.effort` có kiểu `Effort`; `Subagent.effort` và `RoleModel.effort` là `Effort | null`;
  - parse một lần ở rìa: `/settings`, editor, `parse` của router, `Settings.role` (giá trị lạ thì bỏ);
  - xoá `effortOf`; `brain.ts` không còn import `settings.ts`;
  - effort lạ từ web vẫn thành `null`, để router quyết.
- [ ] Core #4: `aio.ts` export `abortError`. `claude.ts` bỏ bản chép; `brain.ts` và `codex.ts` cũng dùng hàm này. `isAbort` vẫn nhận ra mọi lỗi huỷ.
- [ ] Core #5: dùng `lsp` rename để đổi `Function` thành `HarnessTool` và `newFunction` thành `newHarnessTool`, rồi bỏ các alias `Fn`, `DomainFunction`, `Tool`, `ToolFunction`.
- [ ] Core #10: `ASK_ONLY` dời sang `lobby.ts`.
- [ ] Core #1, phần ảnh:
  - `type ImageType = "image/jpeg" | "image/png" | "image/gif" | "image/webp"` và `asImageType(s): ImageType | null` trong `domain.ts`;
  - `editor_chat.ts` và `discord_chat.ts` bỏ qua ảnh có kiểu khác;
  - `claude.ts` bỏ cast ảnh.
  - Test: một ảnh `image/bmp` từ editor không đi vào request.
- [ ] Orchestrator #7: `interface Verified { criterion: number; shot: string }`, rồi bỏ hai cast.
- [ ] Orchestrator #9: xoá `orchestrator/index.ts`, import thẳng từng module.
- [ ] Lobby #17: `title(f, limit = 80)` trong `state.ts`, theo quyết định ở trên.
  - Dùng ở `routines.ts`, `record.ts`, `server.ts` (tóm tắt), `service.ts`.
  - Chữ của `record.ts` giữ nguyên; ghi vào báo cáo những chỗ khác đổi chữ.

### Task 7: tách memory

**Nguồn:** Memory #1–#5, #7–#9 (`audit-memory.md` có bảng method, người gọi và cách tách).

**Sở hữu:**
- `src/memory.ts` và các file mới `src/memory/*.ts`;
- `src/memory_tools.ts`, `src/memory_export.ts`;
- `tests/memory*.test.ts`;
- chỗ gọi memory trong `orchestrator/service.ts`, `lobby.ts`, `routines.ts`, `ui/commands.ts`, `ui/server.ts`;
- phần memory trong `docs/architecture/agents.md`.

Việc:
- [ ] Bước đầu, trước khi tách (#5): viết một test dạng bảng trong `tests/memory.clean.test.ts`.
  - Mỗi handler công cụ nhận đối số sai, và test kiểm đúng chữ lỗi.
  - Thêm một ca cho mỗi nhánh chưa chạy mà audit liệt kê.
  - Test phải xanh trên mã cũ.
- [ ] #1: tách theo `audit-memory.md` #1.
  - Module: `memory/model.ts`, `store.ts`, `entities.ts`, `notes.ts`, `facts.ts`, `harness.ts` (`HarnessMemory`), `agent.ts` (`AgentMemory`), `human.ts` (`HumanMemory`), `cleanup.ts` (`MemoryCleanUp`).
  - `memory.ts` là điểm vào: `class Graph { readonly fresh; readonly harness; readonly agents; readonly human; readonly cleanup }`, nối các phần, không có method chuyển tiếp, và re-export những tên audit liệt kê.
  - Đây là điểm vào của module chứ không phải lối cũ, nên không vi phạm luật "không re-export".
  - Nơi gọi chuyển sang `g.harness.*`, `g.agents.*`, `g.human.*`, `g.cleanup.*`.
  - `memoryTools` nhận `AgentMemory`; `exportVault` nhận `HumanMemory`.
- [ ] #2:
  - `briefFiles(who, files)` và `briefRequest(who, text)`, chung một `handed()` private;
  - chữ ra không đổi;
  - có test cho phần cắt "…N more".
- [ ] #3:
  - `Facts.add(rec, about)` là nơi duy nhất INSERT fact;
  - `checked(...)` private trong `AgentMemory`;
  - `decisionFact` truy vấn skill fact cũ trước khi `add`, rồi mới retire.
- [ ] #4: `Store.one<T>` (ném lỗi khi không có dòng), `aliasesOf`, `type Proposal` với `proposalOf`, `isKind`/`isSource`. Sau đó chỉ còn các cast ở biên.
- [ ] #7: `decided(fid, n, d: { gate, task, approved, by, reason }, files)`, `settle(fid, task, { approved, human })`.
- [ ] #8: `Who.told` thành tham số `memoryTools(agents, who, write, told)`. Lobby truyền vào; service truyền `null`.
- [ ] #9: mỗi kiểm của `lint` thành một method private, giữ đúng thứ tự.
- [ ] Test:
  - không còn `as unknown as` vào memory;
  - kiểm SQL thô thì mở một `DatabaseSync` thứ hai;
  - phần lõi dựng `Store`, `Entities`, `Facts` trực tiếp.
- [ ] Bất biến:
  - `memory.db` (SCHEMA dời nguyên văn), chữ công cụ, chữ cho người và JSON của proposal giữ nguyên từng byte;
  - các test hiện có chỉ đổi đường gọi, không đổi assert.

### Task 8: orchestrator

**Nguồn:** Orchestrator #1–#6, #10–#13.

**Sở hữu:**
- `src/orchestrator/{service,state,slips,record,store,ports}.ts` và file mới `src/orchestrator/runner.ts`;
- `src/agents.ts`, `src/roster.ts`;
- chỗ gọi của #3: `ui/project.ts`, `lobby.ts`, `routines.ts`, `ui/commands.ts`, `ui/server.ts`, `ui/chat_bridge.ts`, `ui/editor_chat.ts`, `steer.ts`, `stats.ts`;
- test liên quan;
- docs `orchestrator.md`, `agents.md`.

Việc:
- [ ] #1 (H): `copyTemplate` chỉ nhận tên trong danh sách role, và báo lỗi kèm danh sách template. Thêm `""` và `"developer"` vào vòng `bad` của `tests/roster.test.ts`.
- [ ] #2: `AgentRunner` trong `runner.ts`, theo `audit-orchestrator.md` #2.
  - API: `run(fid, a, signal): Promise<Event>`, `runChecks`, `rateLimit()`, `useEditor()`.
  - Dời sang: `marks`, `onlySeen`, `Brief`, `Ran`, `CUT_OFF`, `RETRY`, `MAP`.
  - `Orchestrator.execute` gọi `this.runner.run`.
  - Test runner với một `Feature` dựng tay, không chạy lại cả flow.
- [ ] #3:
  - `Project` có các trường `memory`, `settings`, `roster`, `links`;
  - `Lobby` và `Routines` nhận `settings`, `roster`, `memory` qua constructor;
  - `Commands` và server đọc chúng từ `Project`;
  - `Orchestrator` giữ chúng private; `pinned` chỉ còn là getter.
- [ ] #4:
  - `export type Payloads` (một khoá cho mỗi `EventKind`);
  - `newEvent<K>(fid, kind: K, payload: Payloads[K])`, `payloadOf<K>`;
  - `Failed.role` có kiểu `Role`;
  - `Event.payload` vẫn là `Json`, nên định dạng lưu không đổi.
- [ ] #5:
  - `DepartmentAgent extends Agent<string>`, giữ giới hạn như quyết định ở trên;
  - lobby dùng nó;
  - xoá `TechLeadAgent.chat`, và tham số `role` của nó nếu không còn ai dùng.
- [ ] #6: `taskIdOf(p)` ném lỗi như `taskOf`; `changeApproved` tra cứu tường minh, có ném lỗi.
- [ ] #10:
  - các trường của `Agent` chỉ dùng để chuyển tiếp thành private;
  - `run` trả `Promise<Done<T>>`, với `Done<T> = { output: T; usage: Partial<Usage> }`; mọi nơi gọi chuyển theo.
- [ ] #11: `feature`, `features`, `chatFeatures` trả `Readonly<Feature>`; `task()` thành private.
- [ ] #12: `REVIEW_STATE`, dùng ở cả hai chỗ.
- [ ] #13:
  - `mark()` đọc `COUNT(*) AS n, COALESCE(MAX(id),0) AS last`;
  - khai kiểu `{ order: string[]; of: Record<string, Link> }` cho `links.json`.

### Task 9: lobby, inbox, routines

**Nguồn:** Lobby #1–#5, #7–#16, #18.

**Sở hữu:**
- `src/lobby.ts`, `src/routines.ts`, `src/inbox.ts`, `src/graph.ts`, `src/stats.ts`, `src/steer.ts`, `src/context.ts`, và file mới `src/mailbox.ts`;
- `src/wire.ts`, chỉ `CacheNumbers`;
- `web/src/Scorecard.tsx`, chỉ `KEYS`;
- `src/ui/commands.ts`, chỉ dòng gợi ý inbox;
- test `lobby*`, `routines*`, `inbox*`, `stats*`, `status*`, `graph*`;
- `tests/helpers.ts`, chỉ `Box`;
- docs `inbox.md`, `harness-loop.md` (routines), `lobby-and-gates.md`.

Việc (cách sửa chi tiết ở `audit-lobby.md`):
- [ ] #1: `due(w, l, now)` gọi `nextRun(w, l) <= now`.
- [ ] #2:
  - `claudeCode` trong `KINDS`;
  - `brief()` và `deliver()` private; `flags(kind)` đặt cạnh `kindOf`, và `add` dùng nó;
  - `run` còn khoảng 40 dòng;
  - `routines.json` không đổi.
- [ ] #3: `sinceDigest()`; ba handler thành method private; JSON null thành `""`.
- [ ] #4:
  - dời nguyên sang `src/mailbox.ts`: `Mail`, `Meeting`, `MailSource`, `MockSource`, `GraphSource`, `toMail`, phần MCP; `GraphMessage` và `GraphEvent` dời từ `graph.ts` sang;
  - test import từ `mailbox.ts`;
  - API của `Inbox` không đổi.
- [ ] #5: `CacheNumbers` trong `wire.ts`; `cacheNumbers` trả `CacheNumbers | null`; web dùng `KEYS: Record<keyof CacheNumbers, string>`.
- [ ] #7: test cho `graphGet` (lỗi mạng, 401, 500), `token()` khi cache rỗng, `login` nhận về lỗi mà không có mã, và một GET không có `state`.
- [ ] #8: `remembering()` và `gate()` private; `_develop` còn khoảng 35 dòng.
- [ ] #9: xoá 11 cast không làm gì.
- [ ] #10: nhánh `default` kiểu `never` trong `switch` của `turn`.
- [ ] #11: `Inbox.command` dùng `switch (head)`. `commands.ts` quyết gợi ý theo lệnh con, không theo tiền tố chữ.
- [ ] #12: `Config.source` có kiểu `"graph" | "mock" | ""`.
- [ ] #13: `signedOut(why?): never`; `Promise.withResolvers()`.
- [ ] #14: `firstAnswers` trả `{ gate, who, approved }`.
- [ ] #15: `compute` tách `deployedMeans` và `byWeek`; không còn `as [number, number]`.
- [ ] #16: `Steer.proposals` và `Routines.items` thành private, mỗi cái có getter chỉ đọc. Test đi qua `FakeBrain`.
- [ ] #18: dời fake `Box` vào `tests/helpers.ts`.

### Task 10: server: projects, route và nơi dựng đối tượng

**Nguồn:** Server #1, #4, #5, #6, #8, #9, #10, #12; Lobby #19 (`audit-server.md` có bảng module route và thứ tự làm).

**Sở hữu:**
- `src/ui/server.ts`, `src/ui/http.ts`, `src/ui/project.ts`;
- file mới `src/ui/projects.ts` và `src/ui/routes/*.ts`;
- `src/cli.ts`, `src/home.ts`, `src/importer.ts`;
- `src/lobby.ts`, chỉ option inbox trong constructor;
- `src/orchestrator/service.ts`, chỉ option `editorKit` và việc xoá `useEditor`;
- mọi test dựng app (`tests/helpers.ts`: `personalApp`);
- docs `company-server.md`, phần CLI của `auth-and-settings.md`.

Việc:
- [ ] #1:
  - `Projects` trong `ui/projects.ts`: `for(user, ws)`, `known(user)`, `current(user)`, `use(p)`, `label(p)`, `all()`, `openKnown()`;
  - `http.ts` thêm `Route`, `router(routes)`, `authed(users, handler)`;
  - handler dời sang `ui/routes/session.ts`, `features.ts`, `chat.ts`, `memory.ts`, `settings.ts`, `static.ts`; mỗi file export `xRoutes(s: Pick<Server, …>)`, với `Server = { projects, auth, inbox, apps, nothing }` là một record dữ liệu dựng một lần;
  - `createApp` còn khoảng 80 dòng;
  - cách dựng `Commands` mỗi lần gọi dời vào `Projects` tới Task 11; Task 11 xoá chỗ này.
- [ ] #4:
  - `compose(cmd, root)` trong `cli.ts` dựng mọi thứ dùng chung cho cả process;
  - `Projects.for` là nơi duy nhất gọi `buildProject(repo, brain, state, shared)`, với `shared = { auth, inbox, apps, editorKit, nothing }`;
  - `editorKit` vào options của Orchestrator; `inbox` vào options của Lobby (Lobby #19);
  - xoá `useEditor`, `useInbox`, `MakeChats`, `Chats`, `newProject`;
  - test dùng `personalApp(dir, brain)`.
- [ ] #5:
  - một nguồn cho home: bỏ `root` khỏi `createApp`, `buildProject` và `Projects`;
  - thêm `userProjectDir(user, ws)` và `projectsOf(user)` vào `home.ts`;
  - test: việc bị cắt ngang được chạy tiếp lúc khởi động.
- [ ] #6:
  - `export async function main(argv): Promise<number>`; `UsageError` cho ra chữ hướng dẫn và mã 2;
  - tách `runImport`, `runUser`, `compose`, `listen`;
  - dòng vào: `if (import.meta.main) process.exitCode = await main(process.argv.slice(2))`;
  - nguồn import theo quyết định ở trên;
  - test cho `user add`/`remove`/`list`, cổng sai, lệnh con lạ, import không có nguồn.
- [ ] #8: `gate` sai trong body thì trả 400, có test.
- [ ] #9: `WebHumanChannel.note(chat, text)` thay cho `mailNote` và `routineNote`.
- [ ] #10: `removeMemoryFile(repo, name): "bad" | "missing" | "deleted"` trong `home.ts`, dùng ở cả lệnh lẫn route.
- [ ] #12: lớp `Copy` (`file`, `tree`, `snapshot`, `project`); `importHome` chỉ giữ phần kiểm và các bước.

### Task 11: lệnh theo mảng và editor

**Nguồn:** Server #2, #3, #7, #11, #13, #14.

**Sở hữu:**
- `src/ui/commands.ts`, chuyển thành thư mục `src/ui/commands/`;
- `src/ui/project.ts` (`p.commands`), `src/ui/projects.ts`, `src/ui/routes/*.ts` (chỗ gọi);
- `src/ui/chat_bridge.ts`, chỉ chỗ gọi `refusal`;
- `src/ui/editor_chat.ts`, `src/ui/editor_tools.ts`, `src/ui/lines.ts`;
- `src/wire.ts` (`ChannelMsg`), `src/cli.ts` (chế độ công cụ của editor);
- test `commands*`, `ui*`, `vscode*`, `chat_apps*`, `settings_api*`, `connections_api*`, `lines*`;
- docs `vscode.md`, `chat-apps.md`, `lobby-and-gates.md`.

Việc:
- [ ] #2, theo `audit-server.md` #2:
  - `ui/commands/table.ts`: `COMMANDS`, `HELP`, `APP_ARGS`, `appRows`, `ADMIN`, `refusal`;
  - `type Call = { chat; kit; admin; via: "web" | "editor" | "app"; say?; signal? }`;
  - `type Part = Readonly<Record<string, (arg, call: Call) => Promise<void>>>`;
  - mỗi mảng một hàm nhận đúng cộng tác viên của nó: `authCommands`, `setupCommands`, `contextCommands`, `featureCommands`, `inboxCommands`, `routineCommands`, `steerCommands`, `memoryCommands`, `appCommands`;
  - một mảng nhận `null` thì trả lời bằng `unavailable(cmd)`;
  - `ui/commands/index.ts`: `class Commands { constructor(parts); run(text, call) }`, giữ chính sách chung ở một chỗ: chặn theo nơi gõ, `ADMIN`, lệnh lạ thì in `HELP`, và khối bắt lỗi "failed";
  - dựng một lần trong `buildProject`, thành `p.commands`; xoá cách dựng mỗi lần gọi của Task 10;
  - test chống lệch: hợp các khoá của mọi mảng phủ đủ mọi tên trong `COMMANDS` (trừ các dòng app);
  - test dựng từng mảng với đúng cộng tác viên của nó, không còn cast null.
- [ ] #3: `refusal(text, via)` gom mọi quy tắc "không gõ ở đường này"; bridge gọi với `"app"`. Hành vi giữ như `2b13ef9`: web và VS Code chạy, Telegram/Discord bị chặn.
- [ ] #7:
  - `EditorMessage`, `ChatBody.messages?: EditorMessage[]`, `tools?: ToolDef[]`;
  - `newTurn` tách `admit`, `chatOf`, `startJobs`, `follow`, `reply`;
  - `EditorHost` còn `{ projects, loggedIn, nothing }`.
- [ ] #11: chế độ `LUXEBOTS_EDITOR_TOOLS` đọc một lần ở CLI và truyền vào làm option của `EditorEndpoint`. Có test cho `wrap` và `native`.
- [ ] #13: `Lines.takeAsks()`, `requeue(ask)`, `follow(fid)`; bên ngoài không sửa `asks`/`fids` nữa.
- [ ] #14:
  - union `ChannelMsg` trong `wire.ts` cho 13 chỗ gửi;
  - `WebHumanChannel.push(msg: ChannelMsg)`;
  - `Lines` không còn cast.

### Task 12: web đợt 2

**Nguồn:** Web #9, #10, và phía web của Server #14.

**Sở hữu:**
- `web/src/**`;
- `src/wire.ts` (`StatusBody.routines`, `FactRow`, `MemoryBody`);
- `src/ui/routes/chat.ts` (status) và `src/ui/routes/memory.ts` (kiểu trả về);
- export kiểu `FactRow` từ memory;
- `tests/web_*`.

Việc:
- [ ] #9:
  - thêm `routines: boolean` vào `StatusBody`, server điền vào;
  - bỏ `ROUTINES_PROBE`, `noRoutines` và effect của chúng;
  - `hiddenTabs(admin, routines)`.
- [ ] #10:
  - `FactRow` và `MemoryBody` trong `wire.ts`, Memory dùng chúng;
  - `Waiting = { id: string } & NonNullable<FeatureSummary["waiting"]>`;
  - `KINDS … satisfies readonly RoutineKind[]`.
- [ ] `Msg` của web lấy từ `ChannelMsg` (Task 11); chỉ giữ những kiểu riêng của web.

### Task 13: dọn cuối và docs

**Sở hữu:** `CLAUDE.md`, `docs/architecture/*.md`, báo cáo audit lần 2, và mọi file còn sót.

Việc:
- [ ] `CLAUDE.md`:
  - bản đồ module: `memory/*`, `mailbox`, `orchestrator/runner`, `ui/projects`, `ui/routes/*`, `ui/commands/*`; bỏ `index.ts`;
  - dòng Layers (thêm `mailbox`);
  - Checks: kiểm director đã vào `npm test`;
  - Run: import bắt buộc có đường dẫn.
- [ ] `core.md`:
  - tầng, mục lục;
  - thêm vào phần "khác hrstcrew": quy tắc làm tròn, quy tắc tiêu đề, Codex `Unsupported` không thử lại, `gate` sai trả 400, nguồn import, lỗi `readJson` nêu tên file.
- [ ] Gom các dòng docs mà báo cáo của Task 1–12 nêu.
- [ ] Rà lần cuối:
  - không còn `as unknown as` vào phần private trong `tests/`;
  - không còn export nào không ai dùng;
  - `any` chỉ còn ở biên, kèm lý do;
  - không còn bản chép nào của hàm trong `compat.ts`.
- [ ] Báo cáo audit lần 2: thêm dòng trạng thái.
