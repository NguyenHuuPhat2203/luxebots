# Clean-up theo audit: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sửa hết những gì báo cáo audit nêu: 8 lỗi thật, các lỗi nhỏ, và các phát hiện thiết kế 5.1–5.12. Mọi hành vi giữ nguyên, trừ chỗ task ghi rõ là đổi.

Trạng thái: **đã xong** (2026-11-22). 18 task, mỗi task có review riêng; review toàn nhánh "With fixes", một đợt sửa (`2b13ef9`, `447aa62`), re-review "Ready". 448/448 test. Việc để lại và lý do: dòng "Trạng thái" của báo cáo audit.

**Spec:** `docs/research/2026-11-22-audit-clean-code-solid.md`. Không làm những gì ghi ở mục 7 của báo cáo.

**Repo:** `D:/Side_Projects/luxebots` (nhánh `main`, chỉ commit local), riêng Task 2 làm ở `D:/Work/hrst-ai-multi-agent-coding`.

## Thứ tự

Các task cùng một đợt chạy song song; mỗi task giữ những file riêng của nó. Đợt sau chỉ bắt đầu khi đợt trước đã review xong.

| Đợt | Task |
|---|---|
| 1 | 1 compat, 2 hrstcrew, 3 web đợt 1 |
| 2 | 4 tiến trình và cấu hình repo, 5 transport và users |
| 3 | 6 hạ tầng repo, 7 brain, 8 memory, 9 inbox, 10 chat bridge |
| 4 | 11 tách server |
| 5 | 12 kiểu cho orchestrator |
| 6 | 13 service và đóng gói |
| 7 | 14 lobby và routines, 15 lệnh và chính sách bí mật |
| 8 | 16 chat app thành một map |
| 9 | 17 kiểu dùng chung với web |
| 10 | 18 dọn cuối và docs |

Module mới đã có sẵn trong `LAYERS` của `tests/layers.test.ts`, do controller thêm trước đợt 1:

| Tầng | Module mới |
|---|---|
| 0 | `wire` |
| 1 | `proc`, `flow` |
| 2 | `uilog` |
| 3 | `graph` |
| 4 | `claude`, `memory_tools`, `memory_export` |

## Global Constraints

- **Hành vi.** Mọi hành vi giữ nguyên, trừ chỗ task ghi rõ là đổi. Mọi test hiện có phải xanh. Chỉ đổi assert khi task đổi hành vi hoặc đổi một API nội bộ mà test gọi; không bao giờ nới lỏng assert chỉ để test qua.
- **Tên test.**
  - Test hiện có giữ nguyên tên (đó là tên test của hrstcrew).
  - Test mới đặt tên `test_<hành_vi>` (snake_case, tiếng Anh) và nằm trong file `tests/<module>.clean.test.ts`.
  - Mỗi lỗi được sửa có ít nhất một test; test đó phải đỏ trên mã cũ.
- **Gói.** Không cài gói mới nào (npm hay thứ khác). Không `npx` thứ gì chưa có sẵn; `npx --no-install biome` thì được.
- **Không để lại lối cũ.** Không re-export, không alias, không wrapper "giữ cho tương thích". Đổi tên hay dời chỗ thì sửa luôn mọi nơi gọi, trong cùng task.
- **Hàm nhỏ chỉ có một bản.** Từ Task 1, `src/compat.ts` là nhà của `isFile`, `isDir`, `resolveReal`, `pyRepr`, `splitLines`, `errorText`, các hàm định dạng ngày và kiểu `Json`. Task chạm tới file nào thì xoá bản chép tại chỗ trong file đó và dùng bản của `compat.ts`.
- **Kiểu.**
  - `Json` là `Record<string, unknown>` của `compat.ts`.
  - Không thêm `any` hay `Record<string, any>` mới.
  - Dữ liệu từ bên ngoài (API Telegram/Discord/Graph/MCP, JSONL của codex, tin của SDK) được khai interface nhỏ cho đúng những trường được đọc, và chỉ cast một lần ở biên.
  - Còn sót `biome-ignore` thì phải ghi lý do.
- **Tầng.** `tests/layers.test.ts` phải qua. Module mới đã có tầng trong `LAYERS` (bảng ở trên). Nếu module của mình cần ở tầng khác, ghi vào báo cáo; không tự sửa `LAYERS`.
- **Định dạng đã lưu không đổi:** log sự kiện (`pyDumps`), schema `memory.db`, `inbox.db`, `routines.json`, `telegram.json`, `discord.json`, `settings.json`, file người dùng. Importer và hrstcrew vẫn phải đọc được chúng.
- **Chữ và docs.**
  - Mọi file là LF.
  - Mã, chú thích và docstring bằng tiếng Anh; `docs/` bằng tiếng Việt.
  - Đổi hành vi thì sửa đúng file `docs/architecture/*.md` mô tả nó.
  - Tên sản phẩm không chứa "Claude".
  - Web: không màu tím, chỉ một màu nhấn vàng.
- **Không đụng trạng thái git.** Không `add`, `commit`, `stash`, `reset`, `checkout`, `restore`; controller commit.
- **Server và dữ liệu thật.**
  - Không chạy server, trừ khi dùng `LUXEBOTS_HOME` tạm dưới `D:/tmp/<tên>/` trên một cổng trống, và phải tắt nó trước khi báo cáo.
  - Không đụng `.luxebots/`, `D:/Work/hrst-ai-multi-agent-coding/.hrstcrew/`, hay server đang chạy của người dùng (cổng 8765/8766).
  - File tạm chỉ nằm dưới `D:/tmp/<tên>/`, và phải xoá trước khi báo cáo.
- **File của task khác.** Chỉ sửa file mình sở hữu, cộng các chỗ gọi mà brief cho phép. Nếu một test của task khác hỏng vì thay đổi của mình, chỉ sửa đúng các assert đó và ghi vào báo cáo.
- **Kiểm trước khi báo cáo.**
  - `npm run check`.
  - `npx --no-install biome check <các file đã sửa>`.
  - `node --test --import ./tests/setup.ts tests/<file>.test.ts` cho mọi file test chạm tới module của mình.
  - Nếu sửa web: `npm run build` và `node src/office/director.check.ts` trong `web/`.
  - `npm test` toàn bộ là việc của controller.

---

### Task 1: compat làm nhà chung cho các hàm nhỏ, `isOSError` cho đúng (lỗi 4)

**Nguồn:** báo cáo mục 4, lỗi 4; mục 5.4.

**Sở hữu:** `src/compat.ts`, các test của compat (file hiện có và `tests/compat.clean.test.ts`). Không sửa file nào khác: các nơi gọi sẽ chuyển sang trong task của chủ file đó.

- [ ] `isOSError(e)` chỉ đúng với `OSError` và lỗi hệ thống của Node, tức lỗi có `errno` là số. Nó không còn đúng với `ABORT_ERR`, `ERR_INVALID_URL` hay mọi `ERR_*` khác.
  - Đọc cả 16 nơi gọi `isOSError` (`grep -rn "isOSError(" src`) và ghi vào báo cáo: lỗi nào thực sự tới mỗi nơi.
  - Nơi nào đang dựa vào việc khớp `code` kiểu chuỗi (ví dụ lỗi `node:sqlite`) thì ghi rõ. Chủ file đó sẽ bắt lỗi ấy một cách tường minh; Task 1 không sửa file của người khác.
- [ ] Export, mỗi hàm một bản. Lấy bản đầy đủ nhất trong các bản chép hiện có và giữ nguyên hành vi:
  - `isFile(p)` và `isDir(p)`;
  - `resolveReal(p)`, như `Path.resolve()`: đi theo symlink, phần chưa tồn tại giữ nguyên như viết;
  - `pyRepr(s)`: `repr` của Python cho một chuỗi;
  - `splitLines(text)`: các ranh giới dòng của `str.splitlines()` trong Python. So các bản ở `undo.ts`, `browser.ts`, `memory.ts`, `state.ts`, `service.ts`; nếu chúng khác nhau thì giữ bản đúng với Python và ghi vào báo cáo;
  - `errorText(e)`: `e instanceof Error ? e.message : String(e)`;
  - các hàm định dạng ngày đang bị chép (`p2`/`two`, `local`/`dayTime`, `ymd`/`hm` ở `inbox.ts`, `routines.ts`, `stats.ts`). Đặt tên theo thứ chúng trả về, và kết quả phải giống từng ký tự với các bản cũ;
  - `export type Json = Record<string, unknown>`.
- [ ] Test trong `tests/compat.clean.test.ts`:
  - `isOSError` sai với lỗi huỷ của `timers/promises` và với lỗi của `new URL("x")`, đúng với lỗi ENOENT thật và với `new OSError("x")`;
  - `splitLines` với `\r\n`, `\r`, `\u2028` và dòng trống cuối;
  - `pyRepr` với chuỗi chứa `'`, `"` và `\n`;
  - `resolveReal` với phần đuôi chưa tồn tại;
  - `isFile`/`isDir` trên một file và một thư mục tạm;
  - các hàm ngày cho đúng một mốc cố định.

**Xong khi:** các test mới đỏ trên mã cũ (riêng `isOSError`) và xanh trên mã mới; `npm run check` sạch.

### Task 2: hrstcrew: vá lỗi 1, 2, 6, 7 và 8

**Nguồn:** báo cáo mục 4 (cột hrstcrew "có"). hrstcrew đã đóng băng nhưng vẫn được vá lỗi.

**Repo:** `D:/Work/hrst-ai-multi-agent-coding` (Python 3.12, web ở `hrstcrew/ui/web`). Luật riêng của repo này:
- `CLAUDE.md` của repo.
- Giữ CRLF ở file nào đang là CRLF (kiểm bằng `file`).
- `tests/` dùng `FakeBrain` và không gọi mạng.
- Không đụng `tests/test_workspace_count.py` và `.hrstcrew/`.
- Docs `docs/architecture/` bằng tiếng Việt.

Việc:
- [ ] **Lỗi 1:** `hrstcrew/brain.py`. Khi Claude Code chết giữa lượt, mọi lỗi của SDK (trừ huỷ) được ném lại thành `BrainError` (`raise BrainError(...) from e`), để `service._run_agent` thử lại (`service.py:570`). Test: một `query` giả ném `ProcessError` thì nhận `BrainError`.
- [ ] **Lỗi 2:** một chính sách chặn bí mật dùng chung cho mọi đường vào. Hiện có hai danh sách khác nhau: `hrstcrew/ui/telegram_chat.py` (`REFUSED`) và guard của editor trong `hrstcrew/ui/server.py` (khoảng 1040-1054).
  - Viết một hàm chung cho biết lý do chặn. Nó chặn: key `sk-ant-` ở bất cứ đâu, `/login`, `/code`, `/telegram token`, `hooks.slack.com/`.
  - Telegram chặn tất cả những thứ đó và vẫn giữ danh sách chặn riêng của nó (`/logout`, `/telegram`).
  - Test: dán URL Slack trong Telegram bị chặn; đường editor không đổi.
- [ ] **Lỗi 6:** `hrstcrew/auth.py`.
  - `_run` giết tiến trình con khi hết thời gian và trả về mã thoát.
  - `set_api_key` ném lỗi khi `auth logout` thất bại, và khi đó không ghi key.
  - Có test cho cả hai.
- [ ] **Lỗi 7:** `hrstcrew/roster.py`.
  - Một `agent.json` hỏng (JSON sai hoặc role lạ) thì bỏ qua thư mục đó, và lý do hiện trong phần liệt kê; không bao giờ ném lỗi cho lượt agent.
  - Test.
- [ ] **Lỗi 8:** `hrstcrew/ui/web/src/App.tsx`. Hàm `load` kiểm `r.ok`, bắt lỗi, và gỡ dấu "đã tải" khi thất bại.
- [ ] Sửa các docs `docs/architecture/` mô tả những chỗ này.

**Kiểm:**
- `.venv/Scripts/python.exe -m ruff format` và `.venv/Scripts/python.exe -m ruff check` trên các file đã sửa.
- `.venv/Scripts/python.exe -m pytest -q tests -p no:cacheprovider`.
- Trong `hrstcrew/ui/web`: `npm run build` và `node src/office/director.check.ts`.

### Task 3: web đợt 1

**Nguồn:** mục 4, lỗi 8; mục 5.4 (`TERMINAL`); mục 5.10 (`openConns`/`onConns`, chú thích eslint); mục 5.11.

**Sở hữu:**
- `web/src/**`, trừ phần median của `Scorecard.tsx`, việc của Task 12.
- `biome.json`.
- `tests/web_*.test.ts`, và file mới `tests/web_feed.test.ts`.

Việc:
- [ ] **Lỗi 8:** `App.tsx`, hàm `load`. Kiểm `r.ok`, bắt lỗi, và gỡ dấu "đã tải" khi thất bại.
- [ ] Tạo `web/src/feed.ts`, thuần, không React. Nhận `merge`, phần suy ra subagent, một `TERMINAL` và một `subagentDone(task?, result?)`. Các bản chép ở `App.tsx`, `AgentCard.tsx` và `Dag.tsx` dùng bản này.
  - SSE, lịch sử và refresh vào một hook `useFeed()` trong file riêng.
  - `App.tsx` nhỏ lại tương ứng.
  - `tests/web_feed.test.ts` kiểm `merge` (khử trùng theo id, lịch sử đứng trước tin live) và `subagentDone`, theo cách `tests/web_lines.test.ts` đang import `web/src`.
- [ ] `Sidebar`: bỏ các prop chỉ để chuyền tiếp khi bỏ được.
  - Xoá `openConns`/`onConns`; mở tab Connections bằng `setSheet`.
  - `memo(Bell)` vẫn phải có tác dụng (callback ổn định).
- [ ] `Connections.tsx`: mỗi thẻ app dùng `useRun(\`/api/connections/${app}\`, reload)`, để có khoá nút và hiện lý do lỗi của server.
- [ ] Gom helper dùng chung về `shared.tsx`:
  - `useDismiss` (từ `Bell.tsx`), `ago` (từ `ChatList.tsx`), `initialTheme` (từ `Sidebar.tsx`);
  - một helper `post(url, body)` thay cho đoạn POST+JSON lặp ở các file và cho `post` riêng của `App`.
- [ ] Escape đóng thứ ở trong cùng trước: popover trước, Settings sau. Phím gõ trong composer không bao giờ đóng Settings.
  - Không dựa vào tên class CSS (`.composer`, `.bell-pop`).
  - Cách gợi ý: listener của `useDismiss` đặt trên `document` ở pha capture và gọi `preventDefault()` khi nó đóng; composer gọi `preventDefault()` cho Escape mà nó xử lý; Settings nghe trên `window` ở pha bubble và bỏ qua `defaultPrevented`.
- [ ] Bàn phím:
  - `FeatureRun.tsx:49`, `AgentCard.tsx:24`, `Transcript.tsx:34,42` thành `<button>` (hoặc có role, `tabIndex` và phím);
  - hai ô chọn model và effort của composer có `aria-label`.
- [ ] Một danh sách model cho cả web: `types.ts` và `Routines.tsx:6` dùng chung.
- [ ] Xoá chú thích `eslint-disable-line` trong `Bell.tsx`.
- [ ] Biome lint `web/src` (`*.ts`, `*.tsx`), không định dạng lại web.
  - Dùng `linter.includes`/`formatter.includes` của Biome 2 nếu bản đã cài có; nếu không có thì ghi vào báo cáo.
  - Sửa mọi lỗi lint mà không đổi hành vi. Riêng `useExhaustiveDependencies`: chỉ thêm dep khi effect chạy lại vẫn đúng; ngược lại thì `biome-ignore` kèm lý do.

**Xong khi:** `npm run lint` (giờ phủ cả web) sạch; `npm run build` và `director.check` qua; `tests/web_*.test.ts` qua.

### Task 4: tiến trình và cấu hình repo (lỗi 5, lỗi 6)

**Nguồn:** mục 4, lỗi 5 và lỗi 6; mục 5.8 (tách `checks.ts`; `codex.ts` import tiến trình); mục 5.10 (`toFloat`, lỗi `'run'`, `pyRepr` trong checks); mục 5.12 (cache `loggedIn`).

**Sở hữu:** `src/checks.ts`, `src/flow.ts` (mới, tầng 1), `src/proc.ts` (mới, tầng 1), `src/auth.ts`, và test của các file này (`tests/checks*.test.ts`, `tests/auth*.test.ts`, `tests/checks.clean.test.ts`, `tests/auth.clean.test.ts`).

**Được sửa ở chỗ gọi (chỉ import và tên):**
- `src/orchestrator/state.ts`, `src/stats.ts`, `src/codex.ts`, `src/lobby.ts`, `src/routines.ts`, `src/ui/commands.ts`;
- `src/orchestrator/service.ts`: thêm việc truyền signal vào `serve`;
- các test đang dùng tên bị dời (`browser_qa*.test.ts`, `orchestrator.t16.test.ts`, `routines.test.ts`, `undo.t14.test.ts`).

Việc:
- [ ] Tách `checks.ts` thành ba module:

  | Module | Gồm | Ràng buộc |
  |---|---|---|
  | `flow.ts` | `STEPS`, `GATES`, `Flow`, `ChangeGate` (cùng `fnmatch` của nó), `CheckResult` và hàm dựng chữ cho kết quả check (`text`) | Thuần: không `fs`, `child_process`, `fetch` |
  | `proc.ts` | `launch`, `stop`, và phần đợi tiến trình thoát / gom output (giữ cách xử lý `.cmd` trên Windows và việc giết cả cây tiến trình) | Không biết gì về check |
  | `checks.ts` | `FILE`, `REUSE_S`, `Staging`, `Checks`, `newChecks`, `StagingError`, `load`, `run`, `answers`, `serve` | |

  `state.ts` không còn kéo theo `child_process`.
- [ ] **Lỗi 5:** `serve(repo, s, body, signal)`.
  - Vòng chờ app khởi động gọi `throwIfAborted()` và `sleep(300, signal)`; bị huỷ thì dừng tiến trình.
  - `service.ts` truyền signal của nó vào.
  - Test: huỷ trong lúc app đang khởi động thì reject trong dưới 1 s và tiến trình con bị dừng.
- [ ] **Lỗi 6:** `auth.ts`.
  - `run()` chạy qua `proc.launch`/`stop`: hết 30 s thì dừng tiến trình con, và trả về cả mã thoát lẫn output.
  - `setApiKey` ném lỗi khi `auth logout` thoát khác 0, và khi đó không ghi key.
  - Test cho cả hai, theo cách các test auth hiện có giả lập CLI.
- [ ] `ClaudeAuth.loggedIn()` nhớ câu trả lời trong 30 s (hằng có tên). `setApiKey`, `dropApiKey`, `submitCode`, `logout` xoá phần nhớ.
  - Test: hai lần gọi liền nhau chỉ chạy CLI một lần; sau `logout` thì hỏi lại.
- [ ] Bỏ phần chép Python trong `checks.ts`:
  - lỗi `ValueError("'run'")` thành thông điệp rõ, ví dụ `checks.tests: no run`;
  - `timeout` và các số khác phải là number thật (TOML đã trả về số), sai thì báo rõ;
  - xoá `toFloat` và `pyRepr` trong file;
  - `isFile` lấy từ `compat`;
  - sửa assert trong `checks.t5.test.ts` cho khớp chữ mới.
- [ ] Docs: `harness-loop.md` (thông điệp lỗi của `checks.toml`, Stop lúc app đang khởi động), `auth-and-settings.md` (phần nhớ `loggedIn`).

### Task 5: transport và users (lỗi 3)

**Nguồn:** mục 4, lỗi 3; mục 5.4 (`reason` ×3); lỗi nhỏ ở `users.ts`.

**Sở hữu:**
- `src/telegram.ts`, `src/discord.ts`, `src/slack.ts`, `src/users.ts`;
- `src/compat.ts`, chỉ để thêm hai hàm dưới đây;
- test của các file này, và `tests/telegram.clean.test.ts`, `tests/users.clean.test.ts`.

Việc:
- [ ] **Lỗi 3:** một hàm `pieces(text, limit)` duy nhất, có dòng chặn cắt giữa cặp surrogate.
  - Đặt trong `compat.ts`: hai module transport ở cùng tầng nên không import lẫn nhau được.
  - Telegram và Discord dùng chung hàm này, mỗi bên truyền giới hạn của mình.
  - Test: một emoji nằm đúng ngay chỗ cắt của Telegram thì không bị chia đôi.
- [ ] Một hàm `reason(e)` duy nhất, bỏ URL chứa token khỏi lỗi fetch, cũng đặt trong `compat.ts`. Thay cho các bản ở `telegram.ts:12`, `discord.ts:17` và bản viết thẳng ở `slack.ts:41`.
- [ ] `users.ts`: ghi file người dùng một cách nguyên tử (ghi `.tmp` rồi `renameSync`).
  - Test: sau khi lưu không còn file `.tmp`, nội dung nguyên vẹn, và đọc lại được.

### Task 6: hạ tầng repo

**Nguồn:** mục 5.4 (bản chép trong undo/browser); mục 5.10 (các hàm difflib); lỗi nhỏ ở `browser.ts`; mục 5.12 (hàm `git`).

**Sở hữu:** `src/undo.ts`, `src/repo.ts`, `src/browser.ts`, `src/difflib.ts`, và test của chúng (`undo*`, `repo*`, `browser.test.ts`, `difflib*`, cùng các file `*.clean.test.ts` mới). Riêng `browser_qa*.test.ts` chỉ sửa assert nào hỏng.

Việc:
- [ ] `undo.ts`:
  - `isFile`, `resolveReal`, `splitLines` lấy từ `compat`;
  - đổi tên `fnmatch` riêng của file thành `globName`;
  - `folder` và `cwd` thành `readonly`.
- [ ] `repo.ts`:
  - export một hàm `git(args, cwd)`; `which("git")` chỉ tìm một lần rồi nhớ;
  - `fingerprint` chạy các lệnh đọc độc lập bằng `Promise.all`;
  - `routines.ts` chuyển sang hàm này ở Task 14.
- [ ] `browser.ts`:
  - lỗi sau `chromium.launch` thì đóng trình duyệt rồi ném `BrowserError`, có test;
  - các dòng thêm/bớt dựng thẳng từ `SequenceMatcher.getOpcodes()`, như `undo.ts` đang làm;
  - `splitLines` lấy từ `compat`.
- [ ] `difflib.ts`: xoá `getGroupedOpcodes`, `formatRange`, `unifiedDiff` cùng test của chúng, nếu grep không còn ai dùng.

### Task 7: brain (lỗi 1)

**Nguồn:** mục 4, lỗi 1; mục 5.2 (`Usage`, `RunCost`); mục 5.5; mục 5.10 (các export không ai dùng); mục 5.8 (đầu file `domain.ts`).

**Sở hữu:** `src/brain.ts`, `src/claude.ts` (mới, tầng 4), `src/codex.ts`, `src/domain.ts`, và test của chúng (`trace*`, `brain*`, `codex*`, `domain*`, cùng các file `*.clean.test.ts` mới).

**Được sửa ở chỗ gọi:**
- `src/ui/server.ts` và `src/cli.ts`: import `ClaudeBrain`, và chỗ đọc chi phí.
- `src/orchestrator/store.ts`: chỗ đọc chi phí.
- `src/stats.ts`: chỉ chỗ đọc `usage`.
- Các test đang import `ClaudeBrain`/`traceMessage`.

Việc:
- [ ] Dời `ClaudeBrain` và mọi thứ dính tới SDK sang `claude.ts`:
  - các hook (`Budget`, `Crew`, `keep`, `stop`), `traceMessage`, `sdkServer`, phần dựng options, phần stream prompt;
  - sổ chi phí thành một lớp `Ledger` nhỏ (`get`/`set`), chỉ đọc file một lần.

  `brain.ts` giữ `Brain`, `BrainError`, `BrainRequest`/`BrainResult`, `FakeBrain`, `costLine`, và những gì codex cần; nó không còn import SDK, MCP SDK hay ajv.
- [ ] **Lỗi 1:** trong `catch` của `ClaudeBrain.run`, sau bước kiểm abort, bọc mọi lỗi không phải `BrainError`: `throw new BrainError(errorText(e), { cause: e })`.
  - Test: một `query` giả ném `Error("Claude Code process exited with code 1")` thì nhận `BrainError`.
- [ ] `FakeBrain.run` gọi `signal?.throwIfAborted()` trước tiên.
- [ ] `traceMessage`: mỗi loại tin một hàm, đặt sau một `switch` ngắn.
- [ ] Khai `interface Usage` (6 khoá `input`, `cache_read`, `cache_write`, `cache_write_1h`, `output`, `context`) và `interface RunCost` trong `domain.ts`.
  - Một hàm dựng event kết quả đặt cạnh `costLine`, dùng chung cho Claude và Codex.
  - Nơi đọc (`store.ts`, `server.ts`, `stats.ts`) đọc trường có kiểu.
- [ ] `effort` có kiểu `(typeof EFFORTS)[number]` ngay từ chỗ parse; bỏ các cast `as EffortLevel`.
- [ ] `CodexBrain.run` không lặng lẽ bỏ qua trường nào của request.
  - Mỗi trường được đặt mà Codex không làm được (`subagents`, `max_turns`, `max_budget_usd`, `before_stop`…) phải hiện trong ghi chú "unavailable" mà nó đã viết cho `functions`.
  - Test.
- [ ] Dọn dẹp:
  - các trường của `Budget`/`Crew` thành private hoặc readonly;
  - xoá các export không ai import (`HookData`, `HookOut`, `ClaudeBrainOptions`), trừ khi `claude.ts` cần;
  - `Json` cục bộ (`codex.ts` dùng `any`, `brain.ts`) đổi sang `compat.Json`, và khai interface cho các event JSONL;
  - các bản chép `pyRepr`/`pyStr`/`splitlines`/`truthy` lấy từ `compat`, hoặc đổi tên nếu hành vi khác;
  - `pyRound` thay bằng `toFixed`/`Math.round` sao cho chữ in ra giống từng ký tự.
- [ ] `domain.ts`: sửa đầu file cho đúng sự thật (`fenced` dùng `node:crypto`; `ASK_ONLY` là chữ chung của lobby và lệnh). `pyRepr` lấy từ `compat`.

### Task 8: memory

**Nguồn:** mục 5.9 (memory); mục 5.7 (kết quả có cấu trúc, `eid`/`FactState`, `lookup`); mục 5.4 (`retire` ×4, `markUsed`); mục 5.2 (`Row`); lỗi nhỏ ở `dropFeature`; mục 5.10 (export không ai dùng).

**Sở hữu:** `src/memory.ts`, `src/memory_tools.ts` (mới, tầng 4), `src/memory_export.ts` (mới, tầng 4), và `tests/memory*.test.ts`.

**Được sửa ở chỗ gọi:**
- `src/orchestrator/service.ts`: lời gọi `functions`, và cast `as Graph` thành guard.
- `src/lobby.ts`: lời gọi `functions`.
- `src/ui/commands.ts`: lời gọi `export`.
- `src/routines.ts`: cast thành guard, và lời gọi `lint`/`propose` nếu dời chỗ.
- Các test gọi những API đó.

Việc:
- [ ] `memoryTools(g, who, write)` sang `memory_tools.ts`, chỉ dùng API public của `Graph`.
- [ ] `export` sang `memory_export.ts`, dùng một API đọc nhỏ.
- [ ] Phần toán của lint (Jaccard, `norm`, `distance`) thành hàm thuần, có test trực tiếp.
- [ ] `_remember`, `close`, `_humanForget` trả `{ id, done, text }`. Tin nhắn chỉ được dựng ở rìa (tool, `apply`), và không còn chỗ nào parse lại chuỗi kết quả của chính mình.
- [ ] Hai hàm private `retire(fact, why, replacedBy)` (xác nhận luôn fact thay thế) và `markUsed(ids)` thay cho SQL bị chép.
- [ ] `dropFeature` gọi `erase(fact)`.
  - Test: một yêu cầu retire có `replaced_by` trỏ vào một fact pending đã bị xoá thì không còn treo.
- [ ] Bỏ `Row = any[]`.
  - Dòng của các truy vấn chính (`fact`, `about`, `entity`) có interface riêng, đọc theo tên cột.
  - Không còn `setReturnArrays` ở những truy vấn đó.
- [ ] Cặp hàm `eid(kind, rest)`/`parts(eid)` thay cho `slice(5|6|8)`; thêm `type FactState = "kept" | "pending" | "retired"`.
- [ ] `lookup(name): Found | null` thay cho các khối `try … catch (ValueError) continue`.
- [ ] Bỏ `export` ở các hằng không ai ngoài file dùng.
- [ ] Các bản chép (`pyRepr`, `isFile`, `resolveReal`, `splitLines`) lấy từ `compat`.
- [ ] Schema `memory.db` không đổi.

### Task 9: inbox

**Nguồn:** mục 5.9 (inbox); mục 5.2 (`MailRow`); các mục L của inbox (`round()` dùng đồng hồ tiêm vào, `spent()`, `config`/`ready()`).

**Sở hữu:** `src/inbox.ts`, `src/graph.ts` (mới, tầng 3), `tests/inbox*.test.ts`.

Việc:
- [ ] `graph.ts` nhận phần đăng nhập Microsoft và client HTTP của Graph:
  - DPAPI `seal`/`unseal`, `openBrowser`;
  - `GraphAuth` với PKCE, server loopback và cache token;
  - `idClaims`;
  - phần gọi Graph.

  `graph.ts` không import `inbox.ts`; không có vòng import.
- [ ] `Store` có các truy vấn đặt tên (ví dụ `pending()`, `byIds()`, `seenSince()`, `receivedSince()`, `byNumber()`, `all()`). Không còn đoạn SQL nào nằm ngoài `Store`.
- [ ] Khai `interface MailRow`, cast một lần bên trong `Store`.
- [ ] `round()` dùng `this.now()` thay cho `performance.now()`. Có test cho ngưỡng thời gian, và cho việc một lần thất bại chỉ được báo một lần.
- [ ] Thêm `private spent()`.
- [ ] `config` thành private.
- [ ] Thêm `ready()`, cho Lobby biết inbox đã chọn nguồn chưa (Lobby chuyển sang dùng nó ở Task 14).
- [ ] `Json` (`any`) đổi sang `compat.Json`, khai interface cho payload Graph/MCP được đọc.
- [ ] `pyRound`, `p2`, `local`, `errorText` lấy từ `compat` hoặc `toFixed`, sao cho chữ in ra không đổi.
- [ ] Giữ nguyên câu chữ trả lời; Task 15 đổi phần chỉ dẫn UI.

### Task 10: bên trong chat bridge

**Nguồn:** mục 5.7 (hook `reach`); mục 5.9 (`receive`, `interaction`); mục 5.6 (client private); lỗi nhỏ ở `telegram_chat.ts`; mục 5.2 (`Json` của bridge).

**Sở hữu:** `src/ui/chat_bridge.ts`, `src/ui/telegram_chat.ts`, `src/ui/discord_chat.ts`; test `telegram.t20.test.ts`, `discord_chat.test.ts`, `connections.test.ts`, và các file `*.clean.test.ts` mới.

Việc:
- [ ] Thêm `protected readonly reach = ""` vào lớp cha. Lớp cha nối nó vào câu "connected as" và vào dòng trạng thái khi chưa ai được phép.
  - Discord đặt link mời và các bước ở đây.
  - Xoá bản override `command` của Discord, bản đang parse chữ của lớp cha.
  - Test: đổi câu của lớp cha (bằng một lớp con giả trong test) thì link mời vẫn xuất hiện.
- [ ] Tách `receive` thành `admit(m)` (người lạ, lưu, tên) và phần xử lý lệnh `/`.
- [ ] `DiscordChat.interaction`:
  - một hàm `stale(d, key, ackType)` thay cho ba chỗ kiểm "phiếu đã mất";
  - tách xử lý nút và xử lý modal.
- [ ] `bot`, `rest`, `clock` thành private; test truyền qua factory của constructor.
- [ ] Lỗi xử lý tin của Telegram ghi vào `this.error`, như Discord. Có test.
- [ ] `Json` của bridge (`any`) đổi sang `compat.Json`, khai interface nhỏ cho payload Telegram/Discord được đọc.
- [ ] `errorText` lấy từ `compat`.
- [ ] Không đụng `Hub.lines` (Task 11) và `REFUSED` (Task 15).

### Task 11: tách `ui/server.ts` và gom việc dựng đối tượng về `cli.ts`

**Nguồn:** mục 5.1; lỗi nhỏ `Req.json` và `catch` câm; mục 5.4 (`LIVE`); mục 5.8 (vòng import, `Hub.lines`).

**Sở hữu:**
- `src/ui/server.ts`, và các file mới `src/ui/project.ts`, `src/ui/lines.ts`, `src/ui/http.ts`, `src/ui/editor_chat.ts`;
- `src/cli.ts`, `src/index.ts`;
- `src/ui/chat_bridge.ts`, chỉ phần `Hub.lines` và import;
- các test gọi `createApp` hoặc dựng Hub (`settings_api`, `connections_api`, `ui*`, `vscode*`, `connections.test.ts`, `telegram.t20.test.ts`, `discord_chat.test.ts`…).

Việc:
- [ ] Chỉ di chuyển mã, không thêm abstraction:

  | File mới | Nhận |
  |---|---|
  | `project.ts` | `WebHumanChannel`, `Project`, `buildProject` |
  | `lines.ts` | `Lines` |
  | `http.ts` | `Req`, `sendJson`, `sse`, `sendFile`, `SameOrigin` |
  | `editor_chat.ts` | parse tin Copilot, chọn cổng, workspace của editor, `EditorChat`, `EditorTurn`, endpoint `/v1/chat/completions`; nhận vào một record phụ thuộc nhỏ |

  `createApp` chỉ còn registry project, auth, route và vòng đời; nhắm khoảng 600 dòng.
- [ ] Tách `chatCompletions` thành `resumeTurn`, `settleStalled`, `newTurn`. `EditorTurn` giữ call id của nó, nên các vòng `waiting.delete` thành một method.
- [ ] `cli.ts` dựng `Inbox`, `TelegramChat`, `DiscordChat` rồi truyền vào `createApp`. Test truyền bot giả hoặc `null` thay vì vá `globalThis.fetch`.
- [ ] `Req.json()`: JSON hỏng hoặc không phải object thì trả 400. Thêm một helper đọc trường chuỗi. Có test.
- [ ] Vòng chạy bot báo lỗi ra log (`console.error`) thay vì `catch(() => {})`.
- [ ] Danh sách tin không ghi log (`state`, `decision`, `reset`, `connections`) chỉ còn một hằng.
- [ ] Bỏ `Hub.lines`: bridge tự dựng `Lines` (import từ `lines.ts`). Không còn vòng import nào trong `src/ui`.
- [ ] `Json` của các module ui là `compat.Json`; body request được thu hẹp kiểu.
- [ ] `isFile`/`isDir`/`resolveReal`/`errorText` lấy từ `compat`.

### Task 12: kiểu cho orchestrator

**Nguồn:** mục 5.2 (`Feature` có kiểu); mục 5.7 (id việc sửa, `By`, `Action` có `kind`); mục 5.9 (chữ trong `state.ts` dời sang `slips.ts`); mục 5.10 (`AssertionError`/`StopIteration`, `truthy`/`pyFloat`, casefold, `Gate` suy từ `GATES`, `criterionLine`); `median_s`; `isOpen`.

**Sở hữu:**
- `src/orchestrator/state.ts`, `src/orchestrator/slips.ts` (mới), `src/orchestrator/record.ts`;
- `src/orchestrator/ports.ts` và `src/orchestrator/store.ts`, chỉ phần kiểu;
- `src/stats.ts`, `src/steer.ts`;
- `src/orchestrator/service.ts`, chỉ các phần: chỗ trải kết quả vào `Json`, `execute`/`inFlight`, và chữ dùng `constructor.name`;
- `web/src/Scorecard.tsx` và `web/src/types.ts`, chỉ phần median;
- test orchestrator, stats, steer, record.

**Được sửa ở chỗ gọi:** những nơi đọc trường của `Feature` mà kiểu mới làm hỏng (`lobby.ts`, `routines.ts`, `ui/*.ts`); chỉ sửa kiểu, ít nhất có thể.

Việc:
- [ ] Các trường của `Feature` mang kiểu domain:
  - `spec`: `Spec | null`;
  - các thay đổi: `Changeset` cộng `checks?`, `held?`, `hints?`;
  - `reports: Report[]`, `findings: Finding[]`, `decisions: Decision[]`, `runs: Run[]`.

  `Json` chỉ còn ở `Event.payload`, và mỗi handler cast nó một lần.
- [ ] Khai `interface Decision` và `interface Run`; `By` là một const union.
  - Role được lưu vào quyết định lúc replay, nên `stats.ts` không còn parse `fix<round>-<role>`.
  - Log cũ vẫn replay được.
- [ ] `Scorecard.deployed_means.median_s` (giây) thay cho `median_hours`.
  - `render` và web tự chia.
  - Chữ của `/stats` giữ nguyên từng ký tự với các mốc 990, 3690, 3750, 3930 s (đã có test).
- [ ] Thêm `isOpen(f)` trong `state.ts`; `stats.ts` dùng nó.
- [ ] `Action` là union có trường `kind`. `execute`/`inFlight` dùng `switch`; chữ cho người dùng không còn lấy `constructor.name`.
- [ ] Dời sang `slips.ts`, thuần: `specText`, `findingsText`, `leftOpen`, `doneText`, `changeText`, prompt của review, `seenRunning`. `record.ts` import từ đó.
- [ ] Thêm `planOf(f)` và `taskOf(f, id)`, ném lỗi có thông điệp thật. Chúng thay cho `new Error("AssertionError")`, `new Error("StopIteration")` và 5 chỗ kiểm `f.plan === null`.
- [ ] Bỏ `truthy`, `pyFloat` và casefold `"ß"`.
  - `type Gate` suy từ `GATES`.
  - Thêm một `criterionLine` dùng chung cho `state.ts`, `record.ts`, `service.ts`.
- [ ] `pyRound` trong các file trên thay bằng `toFixed`/`Math.round`, sao cho chữ in ra không đổi.

### Task 13: service và đóng gói (lỗi 7)

**Nguồn:** mục 5.6 (`Orchestrator`, `Agent`); mục 5.9 (`runAgent`); mục 5.10 (`Infra`); mục 5.8 (`UiLog` ra khỏi orchestrator); mục 4, lỗi 7; `TEAM`/`KIND`, `roleList`.

**Sở hữu:**
- `src/orchestrator/service.ts`, `ports.ts`, `index.ts`, `store.ts`;
- `src/uilog.ts` (mới, tầng 2);
- `src/agents.ts`, `src/roster.ts`;
- `src/compat.ts`, chỉ để nhận `pyDumps` nếu `uilog.ts` cần nó;
- test của các file này.

**Được sửa ở chỗ gọi:**
- `src/ui/project.ts`, `src/ui/server.ts`, `src/ui/editor_chat.ts`;
- `src/lobby.ts`, `src/ui/commands.ts`, `src/routines.ts`, `src/context.ts`, `src/ui/chat_bridge.ts`, `src/importer.ts`.

Việc:
- [ ] `runAgent` tách thành `brief(task)` (dựng những gì agent được nghe) và `finished(out)` (xử lý đầu ra); vòng lặp chỉ còn lo việc thử lại. Giảm độ lồng của `run()`.
- [ ] Xoá `Infra`/`FakeInfra`.
  - `execute()` tự phát `STAGING_READY`/`DEPLOYED`, giữ đúng thứ tự sự kiện như hiện nay.
  - Constructor của `Orchestrator` bỏ tham số `infra`; sửa mọi chỗ tạo.
- [ ] `Orchestrator` không còn trường public ghi được:
  - `store` và `sessions` thành private; thêm method cho đúng những gì bên ngoài cần (ví dụ `featureIds()`);
  - phần nối dây biết lúc dựng đi qua options của constructor;
  - trạng thái đổi lúc chạy đi qua method có tên.
- [ ] `Agent`: cấu hình nối dây (`subagents`, `cacheTtl`…) đi qua `AgentOptions` lúc dựng. Không còn bên ngoài nào ghi vào trường cấu hình; `lend()` không thể làm mất bộ công cụ nữa.
- [ ] `TEAM` dựng từ một danh sách vai trò tư vấn ghi tường minh; `TechLeadAgent` nằm thẳng trong literal `KIND`.
- [ ] `roleList` đưa tên vai trò bình thường vào prompt lập plan, không còn repr enum của Python.
- [ ] **Lỗi 7:** `roster.ts`. Một `agent.json` hỏng (JSON sai hoặc role lạ) thì bỏ qua thư mục đó, lý do hiện trong `describe()`, và không ném lỗi cho ai. Có test.
- [ ] Dời `UiLog`, `chatSource`, `SEARCH` sang `src/uilog.ts`.
  - `store.ts` giữ `EventStore` và `Links`.
  - Nếu `UiLog` cần `pyDumps` thì dời `pyDumps` về `compat.ts`, nơi của các hàm thay Python.

### Task 14: lobby, routines, context

**Nguồn:** mục 5.9 (`Lobby.turn`, `answer()`, bảng loại routine); mục 5.6 (Lobby nhận inbox và `said` lúc dựng, `Inbox.ready()`); mục 5.4; mục 5.12 (`git` của routines); lỗi nhỏ về thứ tự kiểm loại routine.

**Sở hữu:** `src/lobby.ts`, `src/routines.ts`, `src/context.ts`, và test `lobby*`, `routines*`, `context*`.

**Được sửa ở chỗ gọi:** `src/ui/project.ts`, nơi dựng Lobby.

Việc:
- [ ] `classify(...)` là hàm thuần cho câu "tin này đi đâu": hỏi-chỉ-đọc, quyết định, desk, department, bắt đầu feature, hay developer. Có test không cần brain.
- [ ] `turn` nhận một options object thay cho 8 tham số theo vị trí.
- [ ] `answer(agent, name, task, signal)` thay cho hai thân giống nhau của `department()` và `mail()`; `Task` của desk chỉ dựng một lần.
- [ ] Lobby nhận `inbox` và `said` qua constructor; dùng `inbox.ready()` thay vì `inbox.config.source`.
- [ ] Routines tính một `kind` duy nhất lúc nạp; các boolean trên đĩa giữ nguyên.
  - Một bảng 5 dòng `{ persona, tools, schema, runsChecks, title }` phục vụ `status`, `run`, `title` và `add`.
  - Test: một `routines.json` có cả `news` lẫn `memory` cho ra cùng một loại ở `status()` và `run()`.
- [ ] `routines.ts` dùng `git` của `repo.ts`.
- [ ] Các hàm ngày, `pyRound`, `errorText` lấy từ `compat` hoặc `toFixed`; `isOpen` lấy từ `state.ts`.
- [ ] `context.ts`: `errorText` lấy từ `compat`.

### Task 15: lệnh và chính sách bí mật (lỗi 2)

**Nguồn:** mục 4, lỗi 2; mục 5.3 (bảng lệnh, quyền admin khai một lần); mục 5.6 (`unavailable`); mục 5.8 (chỉ dẫn UI của inbox); gộp `/steer`.

**Sở hữu:**
- `src/ui/commands.ts`;
- `src/ui/chat_bridge.ts`, chỉ phần `REFUSED`;
- `src/ui/editor_chat.ts`, chỉ guard;
- bảng route trong `src/ui/server.ts`, để thêm `GET /api/commands`;
- `src/inbox.ts`, chỉ câu trả lời;
- `web/src/Composer.tsx`;
- test `commands*`, `ui*`, `vscode*`, `inbox*` (chỉ phần câu trả lời), và các file `*.clean.test.ts` mới.

Việc:
- [ ] **Lỗi 2:** một `refusal(text)` trong `commands.ts` chứa chính sách bí mật cho mọi đường vào: `sk-ant-` ở bất cứ đâu, `/login`, `/code`, `/<app> token`, `hooks.slack.com/`.
  - Bridge dùng hàm này và giữ danh sách chặn riêng của nó (`/logout`, `/telegram`, `/discord`).
  - Editor dùng hàm này, kèm câu `LEAKED`.
  - Test: dán URL Slack và key trong Telegram hay Discord bị chặn; editor vẫn chặn như cũ.
  - Docs: `chat-apps.md`, `vscode.md`.
- [ ] `HELP` thành một bảng `[tên, đối số, mô tả]`; chữ trợ giúp được dựng từ bảng đó.
  - `GET /api/commands` (cần đăng nhập) trả về bảng.
  - Palette của `Composer.tsx` đọc từ route đó; xoá danh sách `COMMANDS` trong `Composer.tsx`.
  - `OPENS`/`BOXES` vẫn ở web.
- [ ] Quyền admin của từng khu suy ra từ `ADMIN`; xoá cờ `admin` của `area`.
- [ ] Một `unavailable(cmd)` thay cho các thông điệp riêng cho từng trường hợp `null`.
- [ ] `/steer apply` dời vào case `/steer`.
- [ ] Câu trả lời của `inbox.ts` chỉ nêu sự việc. `commands.ts` thêm chỉ dẫn UI tuỳ nơi gõ: web thì "Fetch now" ở Settings › Connections; VS Code thì `/inbox`.
- [ ] `pyRepr`/`isFile` lấy từ `compat`.

### Task 16: chat app thành một map (OCP)

**Nguồn:** mục 5.3 (map `chats`); mục 5.6 (bớt cộng tác viên của `Commands`); lỗi nhãn trong `Bell.tsx`.

**Sở hữu:**
- `src/ui/commands.ts`, `src/ui/server.ts`, `src/ui/editor_chat.ts`, `src/ui/project.ts`;
- `src/cli.ts`, `src/uilog.ts`;
- `src/ui/chat_bridge.ts`, chỉ `Status`;
- `web/src/Connections.tsx`, `Bell.tsx`, `Sidebar.tsx`, `types.ts`, `Composer.tsx`;
- test.

Việc:
- [ ] `cli.ts` dựng `chats: Map<string, ChatBridge>` và truyền vào `createApp` và `Commands`.
- [ ] Một interface `ChatCommand` thay cho `TelegramCommand` và `DiscordCommand`. Lệnh `/<tên>` được xử lý chung cho mọi tên có trong map.
- [ ] `/api/connections/:app`, `connections()`, việc chặn `/<tên> token` và `chatSource` đều theo map (cùng `web` và `vscode`).
- [ ] `Status` có thêm `label`. `Bell` dùng `label`; `Connections` và `Sidebar` lặp qua map.
- [ ] Test: một app thứ ba giả lập (lớp con nhỏ trong test) xuất hiện ở `/api/connections` và trong lệnh mà không phải sửa `server.ts` hay `commands.ts`.
- [ ] Docs: `chat-apps.md` (thêm app mới thì cần sửa những gì).

### Task 17: kiểu dùng chung với web, một lần hỏi trạng thái mỗi lần tải trang

**Nguồn:** mục 5.2 (`wire.ts`); mục 5.11 (`claude auth status` chạy 3 lần).

**Sở hữu:**
- `src/wire.ts` (mới, tầng 0, chỉ chứa kiểu, không import gì);
- các kiểu trả về của handler trong `src/ui/*.ts`, và các `status()` trong `src` mà route trả ra;
- `web/src/types.ts`, `web/src/main.tsx`, `web/src/App.tsx`;
- test.

Việc:
- [ ] Các dạng dữ liệu của API khai trong `wire.ts`:
  - trạng thái Telegram/Discord;
  - account, settings, routines, scorecard, inbox;
  - tóm tắt feature, rate limit, các dòng chat.

  Server dùng chúng làm kiểu trả về.
- [ ] `web/src/types.ts` `import type` từ `../../src/wire` thay cho bản chép tay; chỉ giữ những kiểu riêng của web.
- [ ] Mỗi lần tải trang chỉ gọi `/api/status` một lần. `main.tsx` chuyển kết quả cho `App`; các tab bị ẩn suy ra từ `admin`; probe chỉ còn cho `/api/routines`.

### Task 18: dọn cuối và docs

**Nguồn:** phần còn lại của báo cáo; giữ đúng mục 7.

**Sở hữu:** mọi file còn sót, cùng `CLAUDE.md`, `docs/architecture/*.md` và báo cáo audit.

Việc:
- [ ] Xoá `pyRound` khỏi `compat.ts` và test của nó, khi không còn ai gọi.
- [ ] Không còn bản chép nào của các hàm trong `compat.ts`.
- [ ] Không còn `Record<string, any>` nào. `any` chỉ còn ở biên, kèm lý do.
- [ ] Không còn export nào không ai dùng.
- [ ] `CLAUDE.md`: bản đồ module (`flow`, `proc`, `claude`, `graph`, `memory_tools`, `memory_export`, `uilog`, `wire`, `ui/project`, `ui/lines`, `ui/http`, `ui/editor_chat`, `orchestrator/slips`) và dòng Layers.
- [ ] `docs/architecture/core.md`: tầng, mục lục, phần "khác hrstcrew".
- [ ] Các docs chủ đề mô tả mã đã dời.
- [ ] Báo cáo audit: thêm dòng trạng thái đã sửa, và những gì cố ý để lại.
