# Clean-up lần 3 (đích 5): plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sửa 4 lỗi H, mọi M và các L rẻ của audit lần 3, để ở lần đo tiếp theo mọi tiêu chí của mọi phần đạt 5, hoặc ít nhất 4,5.

**Architecture:** Không có tái cấu trúc lớn: sửa lỗi kèm test đỏ, gom bản chép về `compat.ts`, tách `Desk` khỏi `Inbox`, đưa phần tính của web vào `feed.ts`, thêm test cho các đường chưa phủ.

**Tech Stack:** TypeScript 7 trên Node 24, `node:test`, React + Vite. Không thêm gói nào.

**Spec:** `docs/research/2026-11-22-audit3-clean-code-solid.md`. Phát hiện được gọi theo phần và số, ví dụ "Lobby #1". Bản đầy đủ (file:dòng, cách sửa) ở `.superpowers/sdd/2026-11-22-luxebots-clean2-plan/audit3-<phần>.md`, với `<phần>` là `core`, `memory`, `orchestrator`, `lobby`, `server`, `chatapps`, `infra`, `web`.

**Repo:** `D:/Side_Projects/luxebots` (nhánh `main`, chỉ commit local); riêng Task 4 làm ở `D:/Work/hrst-ai-multi-agent-coding`.

## Thứ tự

| Đợt | Task |
|---|---|
| 1 | 1 hạ tầng và compat, 2 chat app, 3 web, 4 hrstcrew |
| 2 | 5 core, 6 memory |
| 3 | 7 orchestrator |
| 4 | 8 lobby, inbox, routines |
| 5 | 9 server và lệnh |
| 6 | 10 docs và rà cuối |

## Quyết định đã chốt

- **Router:** đọc persona của nó từ roster, nên `/agents copy router` có tác dụng như docs đã viết. Áp dụng cho cả luxebots lẫn hrstcrew.
- **Đổi hộp thư:** chạy dưới khoá `busy`, cùng khoá với lượt fetch.
- **Project mặc định:** khoá bằng đường dẫn thật (`resolveReal`), như mọi lối vào khác.
- **Discord:** đổi token hay ngắt kết nối thì xoá bộ nhớ kênh DM (`dms`) và tin đang viết (`lives`).
- **Màu web:**
  - `ai-engineer` (CSS và office) đổi sang một màu không vàng, không tím;
  - `colorFor` bỏ qua dải vàng;
  - link dùng `--fg` kèm gạch chân;
  - vàng của tech-lead vẫn chờ chủ repo quyết.
- **Bỏ qua có lý do:**
  - Orchestrator #10: `Readonly` sâu cho `Feature`, công M, chưa có ai sửa cache;
  - Web #9: tách `buildWorld`, vì là dữ liệu khai báo;
  - Web #14: trường của `Chibi`, là bộ điều khiển của stage;
  - Memory #11: `HumanMemory` nhỏ, reviewer nói chưa đáng tách.
- Mọi quyết định của plan lần 2 vẫn giữ.

## Global Constraints

- Như plan lần 2 (`docs/plans/2026-11-22-luxebots-clean2-plan.md`, "Global Constraints"), giữ nguyên từng dòng.
- **Bổ sung:**
  - Mỗi lỗi H và mỗi lỗi được tái hiện có một test đỏ trên mã cũ.
  - Test chạy đúng cách `npm test` chạy: `node --test --import ./tests/setup.ts`.
  - Biome định dạng cả `src`, `tests` và `web/src`.

## Review Focus

1. **Router:** persona trong roster thay prompt của router, nhưng schema và luật định tuyến không đổi; router mặc định chạy y như cũ.
2. **Hộp thư:** đổi hộp thư trong lúc một lượt fetch đang chạy thì chờ lượt đó xong; không lượt nào ghi vào hộp mới bằng dữ liệu hộp cũ.
3. **Project mặc định:**
   - mọi cách gõ cùng một thư mục ra cùng một project;
   - `known()` không liệt kê trùng;
   - đồng hồ routines không chạy một routine hai lần.
4. **`proc.stop`:** tiến trình bỏ qua SIGTERM vẫn bị dừng trong một hạn có tên; Windows giữ cách hiện nay.
5. **Web:**
   - trạng thái subagent hiển thị giống nhau ở card, DAG và office;
   - mọi lời gọi server đi qua `call()` và hiện lý do lỗi của server.

---

### Task 1: hạ tầng và compat

**Nguồn:** Infra #1–#9; Memory #2 và Orchestrator #2 (`pyInt`, `argStr`); Orchestrator #17 (bộ so sánh theo code point ×4, đọc file bỏ CR ×2, cast thừa).

**Sở hữu:**
- `src/proc.ts`, `src/flow.ts`, `src/checks.ts`, `src/undo.ts`, `src/difflib.ts`, `src/compat.ts`, và test của chúng.

**Được sửa ở chỗ gọi:**
- `src/memory_tools.ts` (import `pyInt`);
- `src/agents.ts` (`pyInt`, `argStr`, bộ so sánh, đọc file);
- `src/roster.ts`, `src/home.ts`, `src/stats.ts` (bộ so sánh);
- `src/ui/routes/memory.ts` (đọc file);
- `src/orchestrator/runner.ts` (kiểu trả về của `restore`/`signals`).

Việc:
- [ ] Infra #1: `stop` chờ một hạn có tên rồi gửi SIGKILL cho cả nhóm tiến trình trên POSIX. Test với một tiến trình con bỏ qua SIGTERM, bỏ qua trên win32.
- [ ] Infra #2: `changeGate()` biên dịch từng pattern; pattern hỏng thì báo `ValueError("change_gate.paths: bad pattern …")`. Test với `[z-a].py`.
- [ ] Infra #3: một `fnmatch(name, pattern, ignoreCase)` trong `flow.ts`, dùng ở `undo.ts`, mỗi chỗ giữ đúng quy tắc hoa thường của nó.
- [ ] Infra #4–#8, theo `audit3-infra.md`:
  - `Undo.load` dùng `readJson`;
  - `errorText`/`splitLines` trong `checks.ts`;
  - `type FileDiff` và kết quả có tên `{ put, left }`, `{ held, hints }`;
  - sắp lại `compat.ts` theo đúng 4 nhóm của đầu file, dùng chung `two`;
  - private các thành viên không ai ngoài file dùng.
- [ ] Infra #9: dời `signals` sang cạnh các pattern của `flow.ts`, hoặc ghi rõ lý do giữ.
- [ ] `pyInt` và `pyType`: một bản trong `compat.ts`, lấy bản của `memory_tools.ts`.
  - `agents.ts` bỏ bản của nó.
  - `argStr = (a, k) => a[k] === undefined ? "" : pyStr(a[k])`.
  - Test cho `"1.5"`, `""` và `null`.
- [ ] Một `byCodePoint` trong `compat.ts` thay 4 bản so sánh.
- [ ] Một hàm đọc file văn bản bỏ CR thay 2 bản.

### Task 2: chat app

**Nguồn:** ChatApps #1–#7.

**Sở hữu:**
- `src/ui/chat_bridge.ts`, `src/ui/telegram_chat.ts`, `src/ui/discord_chat.ts`;
- `src/telegram.ts`, `src/discord.ts`, `src/slack.ts`, `src/auth.ts`, `src/users.ts`;
- test của chúng; `tests/helpers.ts` (`NullBridge`); `tests/probes.ts`.

Việc:
- [ ] #1 (H): `connect` và `drop` xoá `dms` và `lives`. Test: sau khi đổi token, một báo cáo mở một DM mới.
- [ ] #2:
  - `post(..., fetchFn = fetch)` và `checkKey` nhận `fetchFn`, truyền qua option của `ClaudeAuth`;
  - test ba ca của `post`: chữ được escape, lỗi mạng không chứa URL, trả lời không 2xx mang chữ của Slack;
  - các test auth bỏ việc thay `globalThis.fetch`.
- [ ] #3: dùng `AskMsg` của `wire.ts`, bỏ cast `ask as Ask`.
- [ ] #4:
  - một hằng `RESTART` ở lớp cha;
  - `this.prefix` thay cho `PREFIX`;
  - `chatOf(id, topic)` cho Telegram.
- [ ] #5: `Gateway.session` tách `frame(...)`.
- [ ] #6: `Gateway.error` private sau getter; thêm `readonly` cho các trường không đổi.
- [ ] #7:
  - một `NullBridge` trong `tests/helpers.ts` và một probe chung;
  - `flush`/`follow` thành protected.

### Task 3: web

**Nguồn:** Web #1–#8, #10–#13.

**Sở hữu:** `web/src/**`, `tests/web_*.test.ts`, `src/wire.ts` (chỉ `SpecData` và `DeltaInput` nếu cần), docs `web-ui.md`, `office.md`.

Việc:
- [ ] #1: `subagentState(task, result): "running" | "done" | "failed"` trong `feed.ts`, có test, dùng ở AgentCard, LeadDag và director.
- [ ] #2:
  - `Called` mang `status` khi thất bại;
  - 6 chỗ gọi `fetch` riêng đi qua `call()`;
  - sửa docstring cho đúng.
- [ ] #3: màu theo quyết định ở trên.
- [ ] #4: `bellRows({ features, notes, conns, seen, acked })` trong `feed.ts`, có test dạng bảng; Bell giữ state và markup.
- [ ] #5: một test so mỗi hằng chép từ server với giá trị thật của server.
- [ ] #6: `FieldForm`; chỉ xoá ô khi lệnh thành công; AppCard dùng `TabStatus`.
- [ ] #7: dùng `AskMsg`, `DeltaInput`, `SpecData` (khai trong `wire.ts`); `JSON.parse` của SSE đi qua một hàm có kiểu.
- [ ] #8: xoá mã chết và các export chỉ dùng trong file.
- [ ] #10: đọc `bell-ack` có bảo vệ và giới hạn độ dài.
- [ ] #11: một hook tablist dùng chung cho Bell và Settings, có Home và End.
- [ ] #12: `pick` dời lên App; `composerBusy` truyền xuống, không tìm theo class CSS.
- [ ] #13: Settings không chuyền prop chỉ để chuyền tiếp.

**Kiểm:** `npm run build`, `tests/web_*.test.ts`, Biome; controller kiểm trên trình duyệt.

### Task 4: hrstcrew: các lỗi cùng loại

**Nguồn:** Orchestrator #1, Lobby #1, Server #1 (phía hrstcrew).

**Repo:** `D:/Work/hrst-ai-multi-agent-coding`. Luật như các lần trước:
- giữ CRLF ở file nào đang là CRLF;
- không đụng `tests/test_workspace_count.py` và `.hrstcrew/`;
- test dùng `FakeBrain`.

Việc:
- [ ] Router đọc persona của nó từ roster (`hrstcrew/lobby.py` nơi dựng `RouterAgent`). Test: một bản `router` trong roster thay prompt.
- [ ] `Inbox._use` chạy dưới `self._busy` khi được gọi từ lệnh. Test: đổi hộp thư trong lúc một lượt fetch đang chạy thì không trộn hai hộp.
- [ ] Kiểm xem project mặc định có bị dựng hai lần khi cùng thư mục được gõ khác hoa thường không (`hrstcrew/ui/server.py`). Nếu có thì sửa và kèm test; nếu không thì ghi lý do vào báo cáo.

**Kiểm:** ruff format/check trên file đã sửa; `pytest -q tests -p no:cacheprovider`.

### Task 5: core

**Nguồn:** Core #1–#11.

**Sở hữu:**
- `src/domain.ts`, `src/brain.ts`, `src/claude.ts`, `src/codex.ts`, `src/sessions.ts`, `src/settings.ts`, `src/home.ts`, và test của chúng.

**Được sửa ở chỗ gọi:** `src/agents.ts`, `src/routines.ts`, `src/ui/routes/features.ts` (chỗ dùng `ALIASES` và catch `TypeError`).

Việc:
- [ ] #1: `planFromDict` kiểm kiểu từng giá trị và ném `ValueError`. Route bỏ catch `TypeError`. Test với `files: "a.ts"`, `id: 1`, `tasks: null`.
- [ ] #2: `sessions`, `settings` và `Ledger` dùng `readJson`. Test: file hỏng thì lỗi nêu tên file.
- [ ] #3–#11, theo `audit3-core.md`:
  - bỏ cast ở `user()`;
  - sửa chú thích "omp";
  - `ALIASES` có kiểu, cộng một `modelOf(alias)`, dời cạnh `DEFAULT_MODEL`;
  - `type Ttl` và `asTtl`;
  - dọn ba chỗ thừa ở codex;
  - sửa chú thích Python ở `home.ts`;
  - test cho hook `keep` và `stop`;
  - `unavailable()` dùng một bảng `satisfies Record<keyof BrainRequest, …>`.

### Task 6: memory

**Nguồn:** Memory #1, #3–#10.

**Sở hữu:**
- `src/memory/*.ts`, `src/memory.ts`, `src/memory_tools.ts`, `src/memory_export.ts`, `tests/memory*`;
- `src/orchestrator/state.ts`, chỉ `title()` (#7).

Việc:
- [ ] #1:
  - `lint()` giữ, cho mỗi dòng, các entity id mà dòng đó nói tới; `context()` đọc id, không parse chữ;
  - chữ đưa cho model không đổi;
  - test với một task có 16 fact và một chủ đề chứa `|`, đỏ trên mã cũ.
- [ ] #3: thêm các method của `Facts` (`keepPending`, `dropPending`, `releaseAsk`, `clearAsks`, `keep`); `harness` và `human` không ghi bảng `fact` trực tiếp nữa. Schema không đổi.
- [ ] #4–#10, theo `audit3-memory.md`:
  - tham số object cho `remember`;
  - bỏ tham số boolean;
  - gom các câu SQL lặp;
  - tên feature lưu nguyên `title(f)`, và `title()` cũng gộp `spec.title` thành một dòng;
  - kiểu `Kind`/`Source` có type guard;
  - một `argError`;
  - đổi tên `ledger`/`facts()`.

### Task 7: orchestrator

**Nguồn:** Orchestrator #1, #3–#9, #11–#16.

**Sở hữu:**
- `src/agents.ts`, `src/roster.ts`, `src/orchestrator/*.ts`, và test của chúng;
- `src/lobby.ts`, chỉ chỗ dựng `RouterAgent`.

Việc:
- [ ] #1 (H):
  - `RouterAgent` nhận một `prompt` tuỳ chọn; lobby truyền `roster.persona(Role.ROUTER)`;
  - test: sửa `SOUL.md` của bản chép thì prompt của router đổi;
  - router mặc định không đổi.
- [ ] #3: test cho `onBugsRejected`, cho QA chạy lại sau một vòng sửa security, và cho `heard`.
- [ ] #4: interface nhỏ cho đầu ra của mỗi schema, cast một lần trong `parse`; bỏ `type Out = any`.
- [ ] #5–#9, #11–#16, theo `audit3-orchestrator.md`:
  - truyền `RunAgent` và `Brief` thay danh sách tham số dài;
  - một `taskFiles`;
  - `checks.load` một lần mỗi job;
  - private các trường không ai đọc;
  - nhãn role đúng cho desk và department, cùng một lớp cha cho các agent trả chữ;
  - bỏ `_running`;
  - đổi tên method `record`;
  - `leftOpen` trả về cả các finding còn mở;
  - kiểu role cho `findings_by`/`reports`;
  - bỏ default ẩn;
  - bớt chuyển tiếp ở `Orchestrator` nơi người gọi giữ được thứ nó cần.

### Task 8: lobby, inbox, routines

**Nguồn:** Lobby #1–#13.

**Sở hữu:**
- `src/lobby.ts`, `src/inbox.ts`, `src/mailbox.ts`, `src/graph.ts`, `src/routines.ts`, `src/steer.ts`, `src/stats.ts`, `src/context.ts`, `src/slack.ts` (helper chung #5), và test của chúng.

Việc:
- [ ] #1 (H): `use` chạy dưới `busy` ở các lệnh `mock`/`setup`. Test đỏ trên mã cũ, với một nguồn chậm và một lệnh `setup` gửi giữa chừng.
- [ ] #2: lớp `Desk` (desk, ba tool, persona, MCP) trong cùng file, do `Inbox` dựng; `classify` test được không cần SQLite.
- [ ] #3–#13, theo `audit3-lobby.md`:
  - đăng ký hàng đợi nghe trong `try`;
  - bỏ 8 cast;
  - một helper Slack trong `slack.ts`;
  - một `personaPrompt(name)`;
  - test đi qua `command`, `run` thành private;
  - kết quả có tên cho `brief`;
  - `GraphSource` chỉ nhận `get`;
  - option object cho constructor;
  - một `GraphAuth` giữ lại;
  - sửa kiểu và tên;
  - test cho các nhánh chưa phủ.

### Task 9: server và lệnh

**Nguồn:** Server #1–#14.

**Sở hữu:**
- `src/ui/**` trừ chat bridge;
- `src/cli.ts`, `src/importer.ts`, `src/uilog.ts`, `src/wire.ts` (kiểu), và test của chúng.

Việc:
- [ ] #1 (H): `Projects` khoá project mặc định bằng `resolveReal`. Test với đường dẫn khác hoa thường: `known("")` không trùng, `all()` chỉ có một project.
- [ ] #2: test dạng bảng cho mỗi mảng lệnh qua `p.commands.run`, và hai test route cho lớp chặn đường dẫn của ảnh chụp và `/assets`.
- [ ] #3: `secretRefusal(said, via)` và `appBarred(cmd, apps)` thay cho một hàm có hai bộ luật.
- [ ] #4–#14, theo `audit3-server.md`:
  - bỏ `effortPick`;
  - `PickerAnswers` và `asPicked`;
  - `SpecData` (dùng bản trong `wire.ts`);
  - chế độ công cụ của editor là union, sai thì báo `UsageError`;
  - `uilog` trả `ChannelMsg[]` qua một hàm có kiểu;
  - `WebHumanChannel.human(...)` thay 3 bản lặp;
  - `memory()` trả về sớm rồi dùng `switch`;
  - `auto()` kiểm kiểu;
  - private các trường đang bị ghi từ ngoài;
  - `editor_gates.ts`;
  - `WebHumanChannel.state(f, e)` và `trace` không cast.

### Task 10: docs và rà cuối

- [ ] `CLAUDE.md`, `core.md` và các docs chủ đề khớp với mã: `Desk`, `editor_gates.ts`, helper Slack, `byCodePoint`, `pyInt` trong compat, các thay đổi hành vi mới.
- [ ] Rà:
  - không còn bản chép của hàm trong `compat.ts`;
  - không còn `as unknown as` vào phần private;
  - không còn export không ai dùng;
  - `any` chỉ ở biên.
- [ ] Báo cáo audit lần 3: thêm dòng trạng thái.

## Vòng 4 (sau audit lần 4)

Audit lần 4 (`docs/research/2026-11-22-audit4-clean-code-solid.md`, commit `addb840`) cho CC 4,69, còn CA, OOP và SOLID đều 5. Hai phát hiện giữ điểm dưới 5. Bản đầy đủ ở `.superpowers/sdd/2026-11-22-luxebots-clean3-plan/audit4-<phần>.md`. Task 11 và 12 chạy song song, trên các file rời nhau.

### Task 11: lobby: token của hộp thư cũ

**Nguồn:** Lobby #1–#6 trong `audit4-lobby.md`.

**Sở hữu:** `src/inbox.ts`, `src/graph.ts`, `src/mailbox.ts`, `src/routines.ts`, và test của chúng. Được sửa ở chỗ gọi: chỗ dựng `Routines` trong `src/ui/project.ts`.

Việc:
- [ ] #1 (H): `use()` xoá cache token (`inbox.token`) dưới khoá, trước khi dựng `GraphAuth` mới. Test đỏ trên mã cũ: một cache còn hạn, rồi `setup b c`, thì `token()` phải báo chưa đăng nhập.
- [ ] #2: `/inbox login` không ghi đè hộp thư đã đổi trong lúc chờ đăng nhập. Sau `await`, nếu `auth` không còn là cái đã đăng nhập thì không ghi `owner` hay token. Có test.
- [ ] #3: routine có `runsChecks` coi file checks hỏng (`ValueError`) là "không có check", như lobby. Dùng chung một chỗ, nếu cả hai cùng cần.
- [ ] #4: `Routines` nhận các cộng tác viên ở cuối qua option object.
- [ ] #5 và #6: chú thích "the one cast" cho đúng; bỏ giá trị gác `"this account"`.

### Task 12: orchestrator: test idle và các L rẻ

**Nguồn:** Orchestrator #1–#4, #6 và #7 trong `audit4-orchestrator.md`.

**Sở hữu:** `src/agents.ts`, `src/orchestrator/*.ts`, và test của chúng.

Việc:
- [ ] #1 (M): test idle của `Agent.watched` (`tests/orchestrator.test.ts`) có biên an toàn: ngưỡng idle đủ xa nhịp làm việc để máy bận không làm hỏng, mà ca treo và ca tổng thời gian vẫn kiểm đúng điều chúng kiểm.
- [ ] #2: `finished` và `onlySeen` trả về đúng kiểu đầu ra (`Change`, `Review`, `Spec` hay `Json`), không phải `object`.
- [ ] #3: chuẩn hoá spec dạng cũ (tiêu chí là chuỗi, thiếu `questions`) một lần, chỗ spec vào feature; bỏ các chỗ gác ở sau.
- [ ] #4: `Orchestrator.remember` nhận option object thay hai boolean theo vị trí.
- [ ] #6: `Agent.functions` thành private; test kiểm qua request.
- [ ] #7: ghi một dòng lý do vì sao agent của desk và department giữ khoá session `tech-lead`, hoặc đổi sang khoá theo tên mà không làm mất session đang có.
