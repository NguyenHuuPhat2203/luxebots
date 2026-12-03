# Vòng harness: lệnh kiểm, flow của repo, QA trên app thật, hồ sơ, vòng lái, bảng điểm, routine

Những gì harness tự làm quanh agent: kiểm sau khi agent làm, chạy đúng các bước repo chọn, bật app cho QA thử, ghi lại cho agent sau đọc, đếm kết quả, và việc chạy theo lịch.
Nguồn ý tưởng và lý do: [khảo sát 2026-11-15](../research/2026-11-15-openmausbot-harness-engineering.md).
Quay lại [core.md](core.md).
Sơ đồ: [change-loop](../diagrams/change-loop.html).

## Lệnh kiểm do repo khai báo (GĐ2)

(2026-11-16, `src/repo/checks.ts`, `AgentRunner.gateChecks`, `state.onChangeDone`)

Repo khai báo lệnh trong `<repo>/.luxebots/checks.toml`; harness chạy, model không chọn lệnh và không bỏ qua được:

```toml
auto_approve_change = false   # true: thay đổi qua hết lệnh kiểm thì cổng change tự qua

[checks.tests]
run = ".venv/Scripts/python -m pytest -q"   # hoặc danh sách: ["npm", "test"]
timeout = 300                               # giây, mặc định 300
```

- Chỉ đọc `<repo>/.luxebots/checks.toml`.
- Dùng TOML; Node không có bộ đọc sẵn nên `src/std/toml.ts` đọc đúng phần `checks.toml` dùng (xem [core.md](core.md)); kế hoạch cũ ghi `checks.yaml`.
- Mã chia ba module: `src/core/flow.ts` (thuần, không file hay tiến trình: `STEPS`, `GATES`, `Flow`, `HoldRules`, `CheckResult`, `text`, `gateKey`/`gateOfKey`; `state.ts` chỉ import file này), `src/std/proc.ts` (chạy, đợi và dừng tiến trình con, không biết gì về check) và `src/repo/checks.ts` (đọc `checks.toml`, chạy lệnh kiểm, bật app).
- `checks.toml` sai thì báo bằng câu rõ, kèm tên file: `.luxebots/checks.toml: checks.tests: no run`, `staging: no run`, `staging: no url`; `timeout` của check và của staging phải là số (giây), sai thì `checks.tests.timeout: a number of seconds, not "5"` (TOML đã trả về số, không đổi chuỗi thành số).
- Lệnh chạy **không qua shell**, từ gốc repo: chương trình là file trong repo hoặc tên có trên PATH; dùng dấu `/`, không có pipe hay `&&`.
- Chạy sau mỗi task của coder có `status: changed`, lần lượt từng lệnh, một lượt chạy mỗi lúc cho cả project (`AgentRunner.checking`). Lượt đỏ trong khi một việc khác (task khác, chat) có phần sửa dở thì không tính và chạy lại khi việc đó dừng: xem "Nhạc trưởng" trong [orchestrator.md](orchestrator.md) (2026-12-03).
- Kết quả nằm trong `output["checks"]` của event `AGENT_FINISHED`: `[{name, ok, output}]`.
  - `ok` là `true`, `false`, hoặc `null` khi lệnh không chạy được (không tìm thấy chương trình, file khai báo hỏng).
  - `output` là phần cuối của những gì lệnh in ra (2.000 ký tự khi đỏ, 300 khi xanh).
- Đỏ: task quay lại đúng coder đó kèm output, tối đa `Limits.max_check_rounds` (2) lần, rồi mới ra cổng change với dòng `FAILED` trên phiếu.
- Phiếu cổng change có mục `Checks:`; QA và security nhận kết quả qua `f.shipped`, luật của reviewer nói "lệnh kiểm đã qua thì coi là đã kiểm".
- File của một task là hợp của mọi lần chạy task đó (`Feature.touched`), kể cả lần làm lại sau Reject.
- Reject ở cổng change: task rời khỏi danh sách chờ cho tới khi bản làm lại xong, nên `/approve` gõ trong lúc đó không duyệt nhầm bản cũ; file của task được trả về như trước task (xem "Reject là hoàn tác thật" bên dưới).
- Thay đổi có sửa chính `checks.toml`: không chạy lệnh nào và cổng giữ nguyên, kể cả khi repo chưa khai báo lệnh nào (file này còn chứa flow).
  Lý do: một lệnh kiểm là một lệnh shell, mà coder của flow không có shell cho tới khi người đã đọc thứ nó viết vào đó; và một flow có thể bỏ cổng.
- Server công ty: thư mục làm việc trên server trống nên không có file khai báo, không lệnh nào chạy.
- Developer ở lobby cũng chạy các lệnh này trước khi dừng, xem "Developer ở lobby sửa tới khi xanh" bên dưới.

## Tin repo

(2026-12-03, `src/repo/trust.ts` `Trust`, `checks.guard`, `BrainRequest.trusted`, lệnh `/trust`; test `tests/trust.test.ts`)

Một repo vừa clone là chữ của người lạ: `CLAUDE.md` của nó là chỉ dẫn cho agent, `.claude/settings.json` có hook chạy lệnh, `.mcp.json` bật process, và `checks.toml` là danh sách lệnh harness tự chạy. Trước đây mở chat trong repo là dùng hết những thứ đó.

- Mỗi project có một câu trả lời "chủ có tin repo này không", lưu ở `<project>/trust.json` (ngoài repo). **Mặc định là chưa**, kể cả với project đã có từ trước: chủ gõ `/trust on` một lần cho mỗi repo. Project của server công ty luôn được tin (repo nằm trên máy người dùng, server không đọc nó).
- `/trust` liệt kê những gì repo đang giữ mà việc tin sẽ bật: file chỉ dẫn (`CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md`), từng hook của `.claude/settings.json` kèm lệnh, từng server của `.mcp.json`, tên trong `.claude/skills|agents|rules`, và nguyên văn `checks.toml`. `/trust on` bật, `/trust off` tắt.
- Khi chưa tin:
  - mọi `BrainRequest` có `trusted: false` (`Shaped` trong `brains/brain.ts` bọc brain của project): `ClaudeBrain` chạy với `settingSources: []` và không nạp skill của repo; `CodexBrain` từ chối;
  - `checks.load` ném `.luxebots/checks.toml: this folder is not trusted (/trust)` (`checks.guard`, một sổ theo repo): không lệnh kiểm, không flow riêng, không `[change_gate]`, không tự qua, không app cho QA. Feature chạy flow có sẵn với đủ cổng;
  - chế độ duyệt của lượt ít nhất là `exec`: lệnh và việc sinh subagent chờ chủ;
  - chủ nghe một lần mỗi chat: `this folder is not trusted yet: … /trust shows what it holds; /trust on uses it.`
- Tin là tin `checks.toml` **như lúc đọc**: `/trust on` ghim hash của file. File đổi mà hash chưa được ghim lại thì không tính (`it changed since its human read it: approve the change that edits it, or /trust on again`). Hash được ghim lại khi chủ Approve một thay đổi có sửa file đó (phiếu `change` của chat, cổng change của feature) hoặc gõ `/trust on` lần nữa. Nhờ vậy bản `checks.toml` do một lượt viết ra (hay `git pull` mang về) không tự thành lệnh chạy ở chat khác, feature khác hay routine; luật cũ chỉ chặn trong chính thay đổi đang mở.
- Worktree của feature (git hosting, xem "Staging, Git MR/PR và deploy" trong [orchestrator.md](orchestrator.md)) là một bản checkout khác của cùng repo, file của nó là của nhánh trên remote chứ không phải bản chủ đã đọc. `Orchestrator.ensureWorktree` đặt nó dưới cùng luật (`Trust.covers(dir)`): `checks.toml` trong worktree chỉ được đọc khi hash của nó là bản chủ đã đọc ở repo, hoặc là bản chủ đã Approve ở cổng change của một feature chạy trong worktree (`Trust.pin(dir)`, giữ 20 hash gần nhất trong `also` của `trust.json`; `/trust off` xoá hết). Nhờ vậy một `checks.toml` ai đó push lên nhánh gốc không thành lệnh chạy trên máy này; feature khi đó dừng ở cổng change với dòng `checks: … it changed since its human read it`. Chủ `git pull` về repo rồi `/trust on` lại là xong. Hash không tính kiểu xuống dòng (CRLF/LF), vì git có thể checkout cùng một file với kiểu khác ở worktree.
- Giới hạn: hash chỉ ghim `checks.toml`. `CLAUDE.md` và `.claude/` đổi sau khi tin thì vẫn được nạp; thay đổi vào chúng đi qua phiếu `change` như mọi file. Lệnh `[git] setup` đọc từ `checks.toml` của repo (bản đã ghim), nhưng chương trình nó gọi là file của nhánh trong worktree, như script mà một lệnh kiểm gọi.

## Cổng change theo rủi ro

(2026-11-16, `state.onChangeDone`)

Khi repo đặt `auto_approve_change = true`, một thay đổi có ít nhất một lệnh kiểm và **tất cả đều xanh** thì cổng change tự qua:

- có dòng ghi chú `change (task X): checks passed (...); the gate passed on its own`;
- quyết định được ghi vào `Feature.decisions` với `by: checks`;
- QA và security vẫn chạy sau đó, cổng bugs và cổng done vẫn do người quyết.

Cổng không tự qua khi: repo không bật, không có lệnh kiểm, có lệnh đỏ hoặc không chạy được, coder báo `no_change`, hoặc thay đổi có thứ phải để người xem (dưới đây).
Mặc định là tắt, nên nguyên tắc "con người duyệt mọi bước" trong proposal chỉ đổi ở repo nào tự bật.
Luật "tự qua" nằm ở một hàm thuần, `flow.selfPass` (đổi, có lệnh xanh, repo bật, flow giữ cổng hay không, thứ bị giữ): `state.onChangeDone` và change của chat (mục "Thay đổi của developer ở lobby" dưới đây) cùng gọi nó.

**Thứ luôn để người xem** (2026-11-18, `checks.hold_rules` (`HoldRules`), `undo.signals`, `service.marks`). Repo khai báo trong `checks.toml` (bảng vẫn tên `[change_gate]`):

```toml
[change_gate]
paths = ["auth/", "migrations/**", ".env*"]   # thay đổi chạm một file khớp
max_files = 10                                # thay đổi nhiều file hơn thế
```

- Mẫu không có `/` khớp tên file ở mọi thư mục; mẫu có `/` khớp đường dẫn từ gốc repo (`*` đi qua thư mục; `/` ở cuối là mọi thứ bên dưới; `**/` ở đầu khớp cả ở gốc).
- Harness tự đọc diff của task (bản gốc lấy từ bản giữ để hoàn tác, so với file bây giờ):
  - sửa một test có sẵn (dòng bị xoá trong file test);
  - thêm một dòng tắt kiểm tra (`noqa`, `type: ignore`, `eslint-disable`, `@ts-ignore`, `pytest.mark.skip`, `it.skip`…), tối đa 5 dòng trên phiếu;
  - sửa file cấu hình của lệnh kiểm (`pyproject.toml`, `setup.cfg`, `.eslintrc*`, `tsconfig*.json`…).
- Có một trong các thứ trên thì cổng change không tự qua, kể cả khi lệnh kiểm xanh và repo đã bật, hay flow không giữ cổng change. Phiếu có mục `Look at these first` (kèm lý do nó lẽ ra tự qua).
- Test mới (file test mới, hoặc chỉ thêm dòng) chỉ là thông tin: mục `Also` trên phiếu.
- Hai danh sách nằm trong change (`held`, `hints`), nên QA và security cũng thấy.
- Thay đổi làm bằng tool của editor (VS Code) không có bản giữ nên không có diff; luật `paths`, `max_files` vẫn áp dụng.
- Nguồn: `gate.yaml` của repo loop-engineering (Greyling); Böckeler, "Maintainability sensors for coding agents" (2026-05-27): "Looking at the exceptions AI created (suppressed warnings, increased thresholds) was a good point to start my code review"; Jain (2026-10-13): agent phải sửa phần cài đặt chứ không hạ kỳ vọng của test.

## Reject là hoàn tác thật

(2026-11-18, `src/repo/undo.ts`, `BrainRequest.before_write`, `brain.keep`, `RunAgent.undo`, `AgentRunner.putBack`)

- Trước mỗi lần tool file của Claude Code (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) ghi một file, hook PreToolUse giữ lại bản của file đó lúc trước task (chỉ lần ghi đầu tiên của task; file chưa có thì ghi nhận là chưa có).
- Tool ghi file của editor (VS Code: `replace_string_in_file`, `insert_edit_into_file`, `create_file`; ở chế độ `wrap`: `vscode_edit`, `vscode_write`) cũng được giữ như vậy (2026-11-23): mỗi tool đó nêu file nó ghi (`HarnessTool.writes`), và server MCP trong tiến trình (`claude.sdkServer`) đưa file cho `before_write` trước khi gửi lệnh cho editor. Trên server công ty, đường dẫn của editor nằm trên máy người dùng, ngoài thư mục của server, nên không có gì được giữ.
- Bản giữ nằm ở `<home>/projects/<slug>/undo/<feature>/<task>/`, ngoài repo, còn sau restart.
- Sau mỗi lần chạy của coder, harness ghi lại file trông thế nào lúc coder để lại (`seal`).
- Reject ở cổng change: trước khi coder làm lại, mỗi file được trả về như trước task; file task tạo ra thì bị xoá, cùng mọi thư mục trống phía trên nó (tới gốc repo, không bao giờ xoá gốc): thư mục task đã tạo, và cả thư mục vốn đã trống từ trước (2026-11-24, `Undo.restore`, `pruneEmpty`).
  - File đã đổi sau lần chạy cuối của coder (người sửa tay) thì để nguyên và được nêu tên.
  - Người nhận ghi chú `change (task X) undone: … put back as before the task`; coder được báo trong đề bài là bắt đầu lại từ bản cũ.
- Vòng lệnh kiểm đỏ (task quay lại coder trước cổng) không hoàn tác gì: coder sửa tiếp trên thay đổi của mình.
- Bản giữ bị xoá khi đã hoàn tác, khi feature deploy, và khi `/delete`.
- Chạy tiếp sau restart không hoàn tác lại: việc hoàn tác đã chạy lúc bản làm lại bắt đầu, làm lại lần nữa sẽ xoá thứ bản làm lại đã ghi.
- File đổi qua lệnh shell của developer ở lobby cũng được giữ (từ 2026-11-24), bằng ảnh chụp git quanh lệnh (xem "Lệnh shell trong thay đổi" bên dưới). Coder của flow không có Bash nên không có gì để giữ; checkpoint của Claude Code không thấy file do shell đổi, còn bản giữ của luxebots thì thấy. File do tool của editor ghi thì được giữ (từ 2026-11-23); nút Undo của VS Code vẫn dùng được song song: file người đã Undo trong VS Code giống bản trước nên Reject không còn gì để trả.
- Đã chạy thật (2026-11-18, haiku, binary `claude` qua SDK): agent tạo `hello.txt`, sửa `keep.txt`, rồi tạo `done.txt` khi Stop hook gửi nó lại; hook thấy cả ba lần ghi trước khi ghi, hoàn tác trả `keep.txt` về `before` và xoá hai file mới, $0,0011.

## Developer ở lobby sửa tới khi xanh

(2026-11-18, `turnChecks` của `src/chat/turn_checks.ts`, `BrainRequest.before_stop`, `brain.stop`)

- Repo có khai báo lệnh kiểm thì developer ở lobby có một Stop hook: khi nó định kết thúc lượt mà lượt đã đổi repo, harness chạy các lệnh đó.
  - "Đã đổi": fingerprint git khác lúc bắt đầu lượt, nên tính cả file đổi qua Bash; ngoài git thì xét agent chính có ghi file bằng tool file không.
- Repo không có file `checks.toml` thì developer không có Stop hook. Có file (đọc được hay không, có lệnh hay chưa) thì có hook, và lúc lượt kết thúc nó xét file như khi đó (`Lobby.gate`, `checks.fileOf`). Không lệnh nào chạy, và chat được báo một lần mỗi lượt (2026-11-23):
  - khi thay đổi đang mở của chat sửa chính `checks.toml` (`flow.checksFileIn`, cùng luật với cổng change của feature): `checks not run: this change edits .luxebots/checks.toml; once it is approved, the next change runs them`. Duyệt xong thì không có gì tự chạy: các lệnh mới chạy lần đầu ở lượt sau có đổi repo. Lệnh kiểm là lệnh chạy được, nên người đọc nó trước; trước đây lobby vẫn chạy ngay lệnh mới trong file, kể cả ở chế độ duyệt `exec` (nơi Bash phải hỏi nhưng ghi file thì không);
  - khi file không đọc được: `checks not run: .luxebots/checks.toml: checks.tests: no run`. Trước đây lượt im lặng bỏ qua lệnh kiểm.
  - Sửa file bằng Bash có trong thay đổi (xem "Lệnh shell trong thay đổi" bên dưới) khi repo là git work tree; ở `exec` và `always-ask` lệnh Bash đó vẫn phải hỏi người, ở `yolo` developer chạy được mọi lệnh. Một thay đổi sửa `checks.toml` bằng Bash nay cũng được phiếu thấy và giữ cho người đọc.
- Lệnh kiểm chạy đúng thứ lượt vừa viết (test, script build), nên nơi nào lệnh Bash phải hỏi thì chúng cũng hỏi (2026-12-03, `Host.allowed` của `turnChecks`, `Lobby.checksAtStop`): ở `exec` và `always-ask` (kể cả khi mode bị nâng vì member hỏi), và khi chat đã đọc web. Phiếu là một phiếu `tool` tên `checks` (`Allow checks?` + từng dòng `<tên>: <lệnh>`), có quyền "cho cả chat" riêng, không dùng chung với `Bash`. Từ chối thì chat ghi `checks not run: <lý do>` và lượt kết thúc. Trước đây ở `exec` một lượt sửa `package.json` rồi để `npm test` chạy mà không ai được hỏi.
- Đỏ thì Stop hook gửi developer lại kèm output (`round n of 3`, câu "do not weaken, skip or delete a check"), tối đa 3 lần.
- Stop (huỷ lượt) đi tới cả lệnh kiểm đang chạy: vòng kiểm của lượt (`turnChecks`) → `orch.runChecks(…, signal)` → `checks.run(…, signal)` dừng cả cây process như khi hết giờ, rồi nhả khoá lệnh kiểm; không còn dòng "checks passed" sau Stop.
- Dừng sớm khi cùng một lỗi lặp lại: output giống hệt lần trước, chỉ trừ thời gian chạy (`0.5s`, `12 ms`) và địa chỉ bộ nhớ.
- Kết thúc nói ra trong chat: `checks passed: tests`, hoặc `checks still failing (after 3 rounds|the same failure twice): tests`.
- Hook chạy sau crew (developer phải spawn `review` và `test` trước). Đồng hồ im lặng của lượt đứng yên khi hook đang chạy lệnh kiểm (xem "Retry và giới hạn thời gian" trong [agents.md](agents.md)); timeout của hook là 1 giờ thay vì 60 giây mặc định.
- Dùng chung khoá với lệnh kiểm của flow (`Orchestrator.runChecks`): một lượt chạy lệnh kiểm mỗi lúc trong project. Cũng như ở flow, lượt đỏ trong khi việc khác có phần sửa dở thì không tính (chat ghi `checks red while <việc> was writing: not counted, they run again once it has stopped`) và chạy lại khi việc đó dừng; lượt chạy lại mới là một vòng.
- Lệnh kiểm là verifier tất định (bậc L1 của Macedo); khác `/goal` của Claude Code, nơi một model nhỏ đọc transcript và không tự chạy lệnh.
- Đã chạy thật (2026-11-18, haiku): Stop hook chặn lần đầu với một yêu cầu, agent làm tiếp trong cùng run, lần dừng thứ hai được cho qua.

## Thay đổi của developer ở lobby: duyệt và hoàn tác

(2026-11-23; `src/chat/changes.ts` `Changes`, `core/flow.ts` `selfPass`, `Lobby.developerTurn`, `Undo.changed`, `Undo.stamp`; test `tests/changes.test.ts`, `tests/lobby_developer.test.ts`.)

Developer ở lobby cũng để lại thay đổi, và thay đổi đó có người duyệt như cổng change của feature, nhưng **developer không dừng chờ**: phiếu hiện ra khi lượt kết thúc, còn lượt kế tiếp vẫn chạy được.

- **Mở:** lần ghi file đầu tiên (hook `before_write`, `Lobby` truyền cho `DeveloperAgent`; với tool của editor là `HarnessTool.writes`, xem "Reject là hoàn tác thật") kể từ lần duyệt trước. Một lượt không ghi file nào thì không mở gì. Mỗi chat có tối đa một thay đổi mở; hai chat cùng sửa một repo có hai thay đổi riêng. Claude Code chạy hook PreToolUse trước luật quyền và trước `canUseTool`, nên `before_write` đã giữ file khi người còn chưa trả lời phiếu Edit/Write; một ghi bị từ chối hay lỗi (`old_string` không thấy) không đổi file nào, và thay đổi chỉ tính các file có nội dung khác trước (`Undo.changed()`): thay đổi không còn file nào thì bị bỏ, không có phiếu. Vòng check "mới" so với `Undo.stamp()` (nội dung các file **đã đổi** lúc chạy check; file chỉ mới được giữ thì không vào), nên một ghi bị từ chối sau vòng xanh không làm vòng đó cũ đi, dù file đó có sẵn hay chưa. Một lượt mà mọi ghi đều bị từ chối không phải lượt của thay đổi: `keep` cộng lượt ở lần ghi đầu (và lưu, để restart giữa lượt vẫn giữ), `end` trừ lại khi `stamp()` không đổi so với lúc đó, nên phiếu không đếm thừa và không bị ghi log lại.
- **Mở bằng lệnh shell:** một lệnh shell làm đổi file cũng mở thay đổi (`Changes.shellWatch`), khi lệnh xong mà có file khác trước; `Undo.stamp()` lấy trước lần ghi đầu của lượt (`from`) cho biết thay đổi đã giữ gì trước lượt, nên một lệnh shell là lần ghi đầu của lượt thì lượt vẫn được tính một lần.
- **Gom:** mọi file ghi trong thay đổi (cả file do subagent ghi, nếu SDK áp hook của agent chính cho subagent: chưa kiểm bằng một lần chạy thật), mỗi vòng lệnh kiểm của lobby (tên và kết quả; output giữ 300 ký tự cuối), chi phí của mỗi lần `dev.run` (trước đây bị bỏ), số lượt đã ghi vào. Các lượt sau, trước khi có quyết định, cộng dồn vào cùng thay đổi; lúc lượt mới bắt đầu, phiếu đang hiện bị rút (`settle(null)`) và phiếu mới cùng `key` hiện lại khi lượt đó kết thúc.
- **Lưu:** một dòng trong bảng `changes` của `events.db` của project (id, chat, `state` = `open|approved|rejected|auto`, `by` = `human|checks`, lý do, giờ mở/đóng, file kèm số dòng thêm/bớt, `held`, `hints`, các vòng check, chi phí, số lượt). Bản giữ file ở `<project>/undo/chat-<slug(chat)>/<id>/` (cùng cơ chế `Undo` của Reject ở trên). `Changes.all()` trả mọi dòng cho `/retro` và `/stats`.
- **Khi lượt kết thúc** (xong, dừng hay lỗi) mà còn thay đổi mở, harness `seal` bản giữ rồi áp luật cổng change bằng cùng một hàm thuần với feature (`flow.selfPass`, `state.onChangeDone` cũng gọi nó). Thay đổi tự qua (`state: auto`, `by: checks`, ghi chú `change #n: checks passed: …; kept on its own`) khi đủ cả:
  - repo bật `auto_approve_change`;
  - có lệnh kiểm khai báo, và vòng cuối xanh, chạy sau lần ghi cuối (vòng chạy trước một lần ghi sau đó không tính);
  - không có gì bị giữ: `[change_gate]`, `signals` của diff (test sửa, kiểm tra bị tắt, cấu hình kiểm bị sửa);
  - không sửa `checks.toml`: lệnh kiểm là một lệnh chạy được, nên người đọc nó trước (mục `held`). Như coder của flow, lobby không chạy lệnh kiểm nào khi thay đổi đang mở sửa file này (2026-11-23).

  Thiếu một điều kiện thì phiếu `change` (key `change:<id>`) hiện qua `Humans.slip`, có log. Chat không có flow nên không có nhánh "flow không giữ cổng".
- **Approve:** đóng thay đổi (`by: human`), bỏ bản giữ.
- **Reject:** (1) trả file về như trước, file bị sửa lại sau lần `seal` cuối thì để nguyên và nêu tên; (2) đóng thay đổi là `rejected` kèm lý do; (3) mở một lượt developer (`Lobby.develop`, cùng bộ tool của chat): "The human sent your change back: <lý do>. The files were put back as they were before it: … Do it again as they asked." Lượt đó ghi file thì mở thay đổi mới.
- **Giữ file (2026-12-03):** file của thay đổi đang mở thuộc về chat đó tới khi người quyết. Developer của chat khác và coder của feature không ghi được chúng bằng tool file: lần ghi bị từ chối, model đọc thay đổi nào giữ file (`Conductor.refuse`, xem "Nhạc trưởng" trong [orchestrator.md](orchestrator.md)). Lệnh shell không bị chặn; nếu nó đổi file việc khác giữ thì chat được báo một lần khi lượt hết.
- **`seal` chỉ khi có ghi mới:** cột `sealed` nhớ bản giữ đã `seal` sau lần ghi cuối chưa (`keep` đặt 0, `seal` đặt 1). Lượt kết thúc mà không ghi gì không `seal` lại, nên file người sửa tay khi phiếu đang hiện vẫn được nêu tên là "changed since" và Reject không ghi đè. Chi phí không nằm trên phiếu (nó thuộc `/stats`; để phiếu không đổi mỗi lượt, log chỉ giữ một bản của phiếu không đổi).
- **Sau restart:** thay đổi `open` nạp lại từ DB cùng bản giữ file. Nếu server chết giữa lượt (cột `sealed` còn 0: chưa `seal`, chưa tính danh sách file), lúc nạp harness `seal` rồi tính lại file, `held`, `hints` từ đĩa (như `end`), nên Reject trả file về được; bản đã `seal` thì không `seal` lại. Vòng check đã lưu không tính là phủ lần ghi cuối (`checkedAt: null`), nên một thay đổi nạp lại không tự qua nhờ vòng xanh cũ. Web thấy phiếu từ log và từ `GET /api/slips` ngay. Chat app và hộp chọn của VS Code không được đẩy lại phiếu lúc khởi động (lúc `Projects.resumeAll` chạy ở `openKnown`, chưa nơi nào nghe; server công ty không chạy nó lúc khởi động; project dựng muộn bằng `for()` cũng không): chúng đọc các phiếu đang chờ (`Lobby.slips`) khi lần đầu theo một project (xem [chat-apps.md](chat-apps.md) và [vscode.md](vscode.md)). `Changes.resume()` chỉ còn phục vụ `/settings flows on` (`resumeAll` chạy lại khi đó, khi các nơi nhận đã nghe): đẩy một lần phiếu của thay đổi nạp lại mà chưa ai nghe.
- **Giới hạn:** file ngoài repo, file `.gitignore` bỏ qua, symlink và submodule không có trong bản giữ nên Reject không trả lại được; ngoài git work tree, hay git cũ hơn 2.40, lệnh shell không giữ gì. Hai chat không ghi chung một file bằng tool file (mục "Giữ file"), nhưng lệnh shell thì vẫn có thể; khi đó Reject của một chat chỉ nêu file chat khác đã sửa lại, không bảo vệ chúng. File người tự sửa tay khi phiếu `change` đang chờ chỉ được bảo vệ tới lượt kế tiếp có ghi file: lượt đó `Undo.seal()` ghi lại hash của mọi file đang giữ, nên bản sửa tay thành "cái change để lại" và Reject sau đó ghi đè nó bằng bản trước change. Thay đổi làm bằng tool của VS Code có bản giữ từ 2026-11-23 (trước đó thì không). Giới hạn riêng của lệnh shell nằm ở mục sau.
- Vòng lệnh kiểm của lobby (`CHECK_ROUNDS` = 3) vẫn khác `max_check_rounds` = 2 của coder trong flow.
- **Xem thay đổi đang mở** (2026-11-24; `Changes.view`, `Changes.diff`, `Undo.patch`, `Undo.edited`, `src/ui/routes/changes.ts`, kiểu `ChangeBody` và `ChangeDiffBody` ở `core/wire.ts`; test `tests/changes_api.test.ts`, `tests/undo_endings.test.ts`): hai route cho pane Changes của web, không đổi gì trong thay đổi.
  - `GET /api/changes?chat=` → `{change}`: `files` (`{file, added, removed, endings, edited}`), `checks` (vòng cuối, có thể cũ hơn file), `held`, `hints`, `waiting` (phiếu đang chờ). Danh sách đọc từ file như hiện giờ, nên lượt còn chạy thì thấy những gì đã ghi tới lúc đó. `change` là `null` khi chat không có thay đổi mở, hay chưa file nào khác bản giữ (thay đổi mở ở lần `keep` đầu, trước khi lần ghi xong). Thiếu `chat` là chat web mặc định. Công ty cũng trả lời như vậy.
  - `GET /api/changes/diff?chat=&file=` → `{file, diff, endings, binary, truncated}`: diff unified (3 dòng ngữ cảnh, `--- file` / `+++ file` rồi các hunk `@@ -a,b +c,d @@`; cùng dạng trace `diff` nên web đọc bằng `diffLines`) từ bản giữ **trước** thay đổi tới file bây giờ, tức đúng thứ Reject trả lại. File phải nằm trong `Undo.changed()` và trong manifest (so `Object.hasOwn`; tên chỉ được so, không nối vào đường dẫn repo); không thì 404 `{error}`. File nhị phân (có NUL ở một phía) → `binary: true`, `diff` rỗng. Quá `MAX_DIFF` = 2000 dòng thì cắt và `truncated: true`. File mới (`@@ -0,0 +1,N @@`) và file bị xoá (`@@ -1,N +0,0 @@`) đều có diff.
  - **Dấu xuống dòng**: `Undo` tách mỗi file thành chữ và dấu xuống dòng của từng dòng (cùng ký tự ngắt như `splitLines`) và so chữ, nên một file chỉ đổi CRLF sang LF không có hunk và không làm `+A -R` nhảy. Những dòng cùng chữ mà đổi dấu được đếm riêng theo loại (`Endings`: `{from, to, lines}`): `files[].endings` là số dòng, `ChangeDiffBody.endings` là câu `Line endings changed: CRLF to LF, 240 lines` (nhiều loại nối bằng `; `, `no line end` là dòng cuối được thêm hay mất dấu). Phiếu `change` ghi `(+0 -0, line endings of 3 lines)`; `ChangeData.files[].endings` chỉ có khi lớn hơn 0.
  - **`edited`**: `Undo.edited()` trả đúng những file mà `restore()` sẽ để nguyên (hash không phải bản trước, cũng không phải bản sau của lượt, kể cả file lượt xoá mà người tạo lại). `Changes.view` chỉ hỏi khi thay đổi đã `seal` và chat không có lượt đang chạy; nếu không, một file sealed ở lượt trước có `after` cũ, và dấu sẽ sai.
  - `Undo.diffs()` nhớ phép so của mỗi file theo (bản giữ, kích thước, mtime) và chỉ tin nó với file đã yên hơn 2 giây (luật "racy" của git); `patch()` không nhớ.

## Lệnh shell trong thay đổi

(2026-11-24; `src/repo/shadow.ts` `Shadow`, `Changes.shellWatch`, `BrainRequest.watch_shell`, `HarnessTool.shell`; test `tests/shadow.test.ts` (cả phần quanh `Changes`), `tests/claude.test.ts` (hook của Bash).)

Lệnh shell của developer ở lobby (`Bash` của Claude Code, `run_in_terminal` của editor) có thể sửa file mà không tool ghi nào báo trước. Harness thấy chúng bằng ảnh chụp thư mục làm việc trước và sau lệnh.

- **Quanh một lệnh:** `before` chụp trước khi lệnh chạy, `after` chụp lại rồi giữ từng file khác đi, kèm nội dung lúc trước, vào `Undo` của thay đổi (như một lần ghi file), nên Reject trả nó về. Cửa sổ luôn đóng: sau kết quả, sau lỗi (`PostToolUseFailure`), khi lệnh bị từ chối (`PermissionDenied`, hay `canUseTool` trả lời từ chối) và khi lượt kết thúc. Lệnh chạy nền (`run_in_background`, `isBackground`) trả về ngay, nên cửa sổ của nó mở tới cuối lượt, trừ khi chắc là không có gì chạy nền: `Bash` bị từ chối hay lỗi, hay lời gọi terminal của editor ném lỗi; khi đó `after(id, true)` đóng cửa sổ ngay. Lời gọi terminal của editor mà VS Code trả về một câu (người bấm Deny, hay editor không chạy kịp) không phân biệt được với một lệnh đã chạy, nên cửa sổ nền của nó vẫn mở tới cuối lượt. Cuối lượt, `Changes.end` đóng mọi cửa sổ còn của chat (lặp tới khi hết, kể cả một `before` còn đang mở lúc `end` chạy) rồi mới bỏ trạng thái của lượt, nên không cửa sổ nào sống sang lượt sau. File mà tool ghi file giữ *sau khi* một cửa sổ cùng chat mở và cửa sổ đó cũng thấy đổi thì lấy bản "trước" của cửa sổ (tool đã đọc đĩa sau khi lệnh nền sửa, nên bản nó giữ không phải bản gốc). Lệnh của subagent cũng được theo dõi.
- **Chỉ developer ở lobby:** `Lobby.work` đưa `watch_shell` cho developer của chat; coder của flow, crew chỉ đọc và Codex không nhận (`CodexBrain` đặt `watch_shell: null` và không nêu nó trong dòng "Unavailable on this engine").
- **Chụp bằng git, không đụng git của repo:** `repo/shadow.ts` chạy git với `GIT_DIR` là một thư mục bare của riêng nó (`<project>/shadow/git`), `GIT_WORK_TREE` là repo, chỉ mục và kho object riêng (`<project>/shadow/`); object của repo đọc qua alternates, `info/exclude` của repo được chép sang mỗi lần chụp. Cấu hình, `info/attributes` và chỉ mục chung của repo không bao giờ được đọc hay ghi, nên không byte nào trong `.git` của repo đổi.
- **Nội dung đúng từng byte:** thuộc tính đọc từ cây rỗng (`GIT_ATTR_SOURCE`) và `core.autocrlf` tắt, nên file CRLF vẫn CRLF dù `.gitattributes` hay cấu hình git của người dùng nói gì. Git chạy với `LC_ALL=C` để đọc đúng thông báo lỗi của nó.
- **Cách chụp:** `add -A` dưới thư mục làm việc rồi `write-tree`; file đổi là `diff-tree` giữa hai cây. Danh sách file lấy từ chính cửa sổ của lệnh; nội dung "trước" lấy từ cửa sổ mở sớm nhất còn mở **của cùng chat**, nên một lệnh nền đã ghi file trước lệnh này không làm mất bản trước đó, và file một chat khác ghi trước đó không bị lấy.
- **Khoá và dọn:** mọi lệnh git của một project chạy dưới một khoá (hai cửa sổ không dùng chỉ mục cùng lúc). Kho object chỉ lớn lên; quá 512 MB thì xoá (cùng chỉ mục), khi không có cửa sổ nào mở. Kích thước đọc từ thư mục bằng lời gọi bất đồng bộ (không chạy thêm git, không chặn server), và được xem ở ba lúc: khi cửa sổ đầu tiên mở, sau mỗi 50 lần chụp (chỉ khi không cửa sổ nào mở), và khi một lượt có theo dõi lệnh kết thúc (`Shadow.settle`, lúc cửa sổ của chat đã đóng; cửa sổ của chat khác còn mở thì chưa xoá). Cần git từ 2.40 (`GIT_ATTR_SOURCE`) và repo sha1.
- **Không có gì để theo dõi:** không có git, git cũ, hay thư mục không nằm trong work tree thì lệnh chạy bình thường và không giữ gì (tìm ra một lần). Chụp lỗi thì chat được báo một lần cho mỗi thông báo khác nhau (`shell changes not kept: …`) và lệnh chạy tiếp, không bị chặn. Một file git không đọc được (đang bị khoá) bị bỏ, phần còn lại vẫn được giữ.
- **Giới hạn:**
  - file `.gitignore` bỏ qua (kể cả file repo đang theo dõi mà `.gitignore` khớp), file ngoài repo, symlink và submodule không được giữ;
  - file người tự sửa tay trong lúc lệnh chạy được tính vào thay đổi (lệnh nền: cho tới cuối lượt). Cửa sổ mở trước khi người bấm Allow nên cả lúc lệnh chờ Allow cũng tính: với `run_in_terminal`, và với `Bash` ở chế độ duyệt `write` và `always-ask` (hook PreToolUse mở cửa sổ trước khi `canUseTool` đưa phiếu tool);
  - file một chat khác ghi trong lúc lệnh của chat này chạy có thể lọt vào thay đổi của chat này (chỉ có ảnh chụp, không biết tiến trình nào ghi);
  - mỗi lệnh tốn khoảng 0,35 giây (hai ảnh chụp, đo trên repo này);
  - `Undo.keep` ghi lại cả manifest cho mỗi file, nên một lệnh đổi hàng nghìn file tốn thời gian bậc hai (chưa đo).

## Lệnh kiểm báo tiến độ sống

(2026-11-23; `repo/checks.ts` `JobUpdate`, `src/repo/widgets.ts`, `proc.exec` `onOutput`, `ui/project.ts` `job()` và `jobs()`, `GET /api/jobs`; test `tests/jobs.test.ts`, `tests/widgets.test.ts`.)

- Mỗi lệnh kiểm khai báo là một **job**: một tin `job` lúc bắt đầu (`running`), một tin mỗi khi cái nó đọc được đổi (tối đa một tin mỗi giây, `JOB_EVERY_S`, gửi cả khi đầu ra đang im: `proc.exec` gọi `onOutput` mỗi 500 ms, `""` khi không có chữ mới, nên một thay đổi bị giữ lại vì giới hạn đó vẫn đi ra ở lần hỏi đầu tiên sau 1 giây), và một tin cuối (`done`, `failed` hay `cancelled`). Lệnh kiểm dùng lại kết quả (cùng fingerprint, trong `REUSE_S`) báo `done` với `stage` là `not run again`. Một `onOutput` ném lỗi không thay lỗi đã kết thúc lượt chạy.
- Tin `job` là tin live (`LIVE`), không ghi log; `Channels.job()` (`src/ui/project.ts`) giữ tin mới nhất của mỗi `<feature>/<job>`, `jobs()` trả job đang chạy và job vừa xong trong 60 s (`JOB_KEPT_S`). `GET /api/jobs` → `{jobs}` cho trang vừa tải. Web gom chúng vào bảng job (xem [web-ui.md](web-ui.md)).
- Cổng của lobby (developer sửa tới khi xanh) gửi job lên kênh của chat; cổng change của feature gửi lên kênh của feature. Chat app không nhận job vì `job` nằm trong `LIVE` và `Lines` (`src/ui/lines.ts`) bỏ các tin live; không phải vì `Humans.job` không làm gì (chat app đăng ký với `Channels`).
- **Bộ đọc CLI dựng sẵn** (`src/repo/widgets.ts`, thuần, không gọi model): `reader` đọc đầu ra của một lệnh đang chạy khi nó tới, `viewOf` đọc một đầu ra đã xong. Nó nhận `node --test`, `pytest`, `tsc`, `biome`, `ruff`, `eslint`, `vite build` theo lệnh chạy và ra một `JobView`: `stage` (dòng đáng chú ý cuối), `stats` (số test, lỗi, cảnh báo...; nhãn hai tool cùng dùng được thêm tên tool, như `biome errors`, `eslint errors`), thước đo `meter` và `glance` (câu ngắn cho bảng job, như `tests passed 312`). Lệnh lạ chỉ có nhãn dự phòng `lines N`. Dòng cuối chưa có xuống dòng chưa được bộ đọc luật đọc: lúc lệnh kết thúc harness đưa nốt phần còn lại. Khối Bash của một lệnh thường dùng cùng `viewOf` (xem "Trace mang gì cho web" trong [agents.md](agents.md)).

## Flow do repo khai báo

(2026-11-17, `checks.Flow`, `Orchestrator.startFeature(flow=)`, `waitingGates`, lệnh `/flow`)

Repo chọn feature chạy những bước nào và người ký ở cổng nào, cũng trong `checks.toml`:

```toml
[flows.hotfix]
about = "sửa gấp, nhỏ"
steps = ["plan", "code", "qa"]      # trong: spec, plan, code, qa, security
gates = ["plan", "done"]            # trong: spec, plan, change, bugs, done
```

- Thứ tự các bước là cố định (spec → plan → code → qa → security); file chỉ chọn bước nào chạy. `plan` và `code` luôn phải có, cổng `done` luôn phải giữ: thiếu thì cả file bị coi là hỏng.
- Bỏ `steps` hoặc `gates` thì lấy đủ như flow có sẵn.
- `/flow` liệt kê các flow; `/flow <tên> <yêu cầu>` mở feature theo flow đó (không qua router). `[flows.default]` thay flow có sẵn cho mọi feature mở theo cách thường.
- Flow được ghi vào event `REQUESTED` (`payload.flow = {name, steps, gates}`): sửa file về sau không đổi feature đang chạy, và `/delete` chạy lại đúng flow cũ.
- Không có bước `spec`: tech-lead lập plan thẳng từ yêu cầu. Không có `qa`: staging xong thì sang security. Không có cả hai: task cuối được duyệt là tới cổng done ("The <tên> flow has no review").
- Cổng bị bỏ:
  - `spec`, `plan`: đi tiếp như `bypass`;
  - `change`: thay đổi tự qua, trừ khi coder báo `no_change`, có lệnh kiểm đỏ hoặc không chạy được (lúc đó người vẫn ký);
  - `bugs`: vòng sửa tự mở, vẫn bị chặn bởi `max_fix_rounds`.
  Hai trường hợp sau được ghi vào `Feature.decisions` với `by: flow`.
- File hỏng: `/flow <tên>` báo lỗi; feature mở theo cách thường vẫn chạy bằng flow có sẵn kèm một dòng ghi chú.
- Chưa có: bước tự định nghĩa (một reviewer thứ ba). Muốn đổi cách security xem thì thay persona `devops-engineer` qua roster.

## Hồ sơ feature ghi vào repo

(2026-11-16, `orchestrator/record.ts`, `Orchestrator.record`)

Khi feature tới `DEPLOYED`, harness ghi `docs/features/<id>.md` vào repo đích:

- request, spec (story, tiêu chí, câu hỏi và đáp án đã theo), plan lúc được duyệt (`Feature.planned`), thay đổi theo task (tóm tắt, file, kết quả lệnh kiểm);
- mọi quyết định ở cổng theo thứ tự, kèm lý do và ai quyết (`Feature.decisions`: người hoặc lệnh kiểm);
- phần còn mở mà cổng done đã liệt kê (`state.leftOpen`).

Business-analyst và tech-lead được dặn đọc các hồ sơ cùng khu vực trước khi viết, và không đề xuất lại thứ người đã từ chối (`agents.RECORDS`).
Harness chỉ ghi file; commit vẫn là việc của người. Server công ty không ghi (repo không nằm trên đĩa server).

## Báo cáo vòng lái

(2026-11-16, `src/reports/retro.ts`, `personas/retro/SOUL.md`, lệnh `/retro`)

- `/retro` (trước là `/steer`; 2026-11-23 đổi tên, `src/reports/retro.ts`, `Retro`): gom "bằng chứng" từ mọi feature và mọi thay đổi của chat (`Changes.all()`), mỗi dòng một sự kiện:
  lý do Reject ở cổng, finding của reviewer, lệnh kiểm đỏ, lý do dừng (`Feature.halted`); và của thay đổi trong chat: `change #n · a human sent it back: <lý do>` (`ChatChange.reason` của thay đổi bị trả lại), `change #n · check `<tên>` failed Nx` (check đỏ trong các vòng của thay đổi). Không có feature thì báo cáo vẫn đọc được thay đổi.
- Một lượt haiku không tool, không session, nhận thêm `CLAUDE.md` của repo, trả tối đa 5 vấn đề lặp lại (từ 2 sự kiện trở lên).
  Mỗi vấn đề kèm đúng một đề xuất: `rule` (một hai dòng cho `CLAUDE.md`) hoặc `check` (một lệnh cho `checks.toml`).
- `/retro apply <n>`: developer của chat đó làm đúng một sửa đổi ấy (`Lobby.develop`, không qua router).
  Người chọn đề xuất nào thì đề xuất đó mới được áp; agent không tự sửa luật của mình.
  Mỗi lần dùng để lại một fact `decision` trong bộ nhớ (`HarnessMemory.steered`), về `CLAUDE.md` (rule) hoặc `checks.toml` (check), ghi trước lượt của developer.
- Đề xuất của báo cáo gần nhất chỉ giữ trong RAM: restart thì chạy lại `/retro`.

## Bảng điểm

(2026-11-17, `src/reports/stats.ts`, lệnh `/stats`)

`/retro` nói bằng lời cái gì lặp lại; `/stats` đếm, chỉ từ event log và bảng `changes`, không gọi model:

- số feature theo trạng thái và tổng chi phí (feature mà người bảo không ở cổng done tính riêng là `declined`, không gộp vào `halted`; `/stats` và Scorecard có hàng "Declined");
- tỉ lệ người ký ngay lần đầu được hỏi, theo từng cổng và người làm ra thứ được duyệt (`spec · business-analyst`, `plan · tech-lead`, `change · <role của task>`, `bugs`, `done`). Role của task được `step` ghi vào quyết định (`Decision.role`) lúc replay, kể cả task sửa lỗi `fix<n>-<role>`; `/stats` không đọc ngược id của task. Câu trả lời cho cùng một cổng được hỏi lại sau khi Reject không tính;
- số cổng tự qua (`by: checks`, `by: flow`);
- chi phí mỗi thay đổi được duyệt: mọi thứ đã chi (của mọi feature, gồm spec, plan, review, bản làm lại) chia cho số lần cổng change được duyệt (người, `checks` hay `flow`), kèm số lần bị gửi lại (2026-11-18; chỉ số "cost per accepted change" của Macedo);
- mỗi feature đã deploy: chi phí trung bình, số vòng sửa trung bình, trung vị thời gian từ yêu cầu tới deploy (gồm cả lúc chờ người);
- lệnh kiểm nào đỏ bao nhiêu lần;
- khi có từ hai tuần trở lên: mỗi tuần (theo ngày feature bắt đầu, 6 tuần gần nhất) có bao nhiêu feature, bao nhiêu đã deploy, tỉ lệ ký lần đầu, chi phí mỗi feature. Đây là chỗ xem một luật mới từ `/retro apply` có giúp không;
- phần "Changes" (2026-11-23; `Scorecard.changes: ChangeNumbers | null`, null khi chat chưa có thay đổi nào): đọc các `ChatChange` của `src/chat/changes.ts` (không cần feature, nên chat chỉ có developer vẫn có số):
  - số thay đổi, và đóng bởi ai: `by_checks` (`auto`, check xanh tự qua), `by_human` (Approve), `sent_back` (Reject), `open`;
  - tỉ lệ duyệt ngay lần đầu: (duyệt bởi check + bởi người) / (đã đóng); một thay đổi bị trả lại và làm lại là thay đổi mới, nên lần làm lại không che lần trượt;
  - check nào hỏng bao nhiêu lần (đếm theo từng vòng check của thay đổi);
  - chi phí mỗi thay đổi được duyệt: tổng chi phí mọi thay đổi (cả bị trả lại) chia cho số được duyệt; chia theo tuần (ngày mở thay đổi, 6 tuần gần nhất, khi có từ hai tuần). Phần feature giữ nguyên; không có feature thì dòng đầu là `stats: no feature yet` rồi tới phần Changes.

Thời gian lấy từ cột `at` của bảng `events` (`EventStore.spans`). `Scorecard.deployed_means.median_s` là trung vị bằng giây; `/stats` và web tự đổi ra phút hoặc giờ.
`Scorecard.cache` là `CacheNumbers | null` (`src/core/wire.ts`; null khi chưa có số token nào), web đọc theo khoá của kiểu đó. `compute(features, spans, made)` chia ra `deployedMeans`, `byWeek` và `changeNumbers`; `firstAnswers` trả `{gate, who, approved}`. `Retro.proposals` chỉ đọc; test đi qua `Retro.report()` với `FakeBrain`.

API (2026-11-22; đổi tên 2026-11-23): `GET /api/scorecard` → `{stats: card(orch, changes) | null, retro: Retro.status()}`: số liệu có cấu trúc của `/stats` (cùng `compute`, nên khớp chữ của lệnh) và đề xuất của báo cáo `/retro` gần nhất. `POST /api/scorecard` chỉ nhận `/retro` trơn (báo cáo, gọi model); `/retro apply <n>` bắt đầu một lượt của developer trong một chat nên bị 400. Trả `{reply, status}`; câu trả lời được thu lại, không đăng vào chat.

## Cache

(2026-11-17, `src/repo/repo.ts`, `checks.run`, `Orchestrator.features`, `runRecord`, `stats.cache`, `/settings cache`)

Hai loại: prompt cache ở phía Anthropic (tiền model) và cache của chính harness (thời gian).
Nguồn về prompt cache của Claude Code: [How Claude Code uses prompt caching](https://code.claude.com/docs/en/prompt-caching).

**Đo** (`BrainResult.usage`): mỗi lượt agent của feature ghi vào `Feature.runs` số token uncached, đọc từ cache, ghi vào cache (phần giữ một giờ riêng), output, context của lần gọi cuối, kèm thời điểm, model, tool built-in và session có được resume hay không. `/stats` có thêm:

- phần input đọc từ cache;
- số session được resume và bao nhiêu cái thấy cache đã hết hạn (lượt đó ghi lại ít nhất 80% context cũ);
- số lượt quay lại với model hoặc bộ tool khác;
- cache một giờ sẽ tiết kiệm hay tốn thêm bao nhiêu, tính bằng "token input tương đương" (ghi 5 phút 1,25, ghi 1 giờ 2, đọc 0,1): lượt resume nguội trong khoảng 5 phút tới 1 giờ được đọc thay vì ghi lại, đổi lại mọi lần ghi đắt hơn. Một session chỉ quay lại một lần thì cache một giờ không bao giờ có lời; phải từ hai lần trở lên.

**Session nguội sau cổng**: `/settings cache 1h|5m|default` (xem [auth-and-settings.md](auth-and-settings.md)). Hướng nén session trước khi chạy lại đã bỏ: theo tài liệu của Claude Code, nén lúc cache đã hết hạn vẫn đọc lại toàn bộ hội thoại không cache, nên lượt đó không rẻ hơn mà còn mất chi tiết.

**Đầu prompt ổn định**: Claude Code giữ system prompt ghi lúc session bắt đầu cho mọi lượt resume, và hoãn nạp tool MCP, nên đổi ghi chú hay đổi tool cho mượn của editor không làm mất cache. Còn hai thứ làm mất: model khác (vd `/settings <role>` đổi giữa feature) và bộ tool built-in khác (feature chuyển từ VS Code sang duyệt trên web nên agent sau dùng built-in). Harness không chặn hai thứ đó (chúng là hành vi có chủ ý), chỉ nói ra: ghi chú `<role> came back with other model (…): its conversation was read again without the prompt cache`, và đếm trong `/stats`.

**State của feature** giữ trong RAM giữa các event, xem [orchestrator.md](orchestrator.md).

**Lệnh kiểm đã xanh** (`checks.run`): một lệnh đã qua trên đúng những file đó (cùng `repo.fingerprint`: HEAD, index, diff của file đang theo dõi, nội dung mọi file chưa theo dõi mà không bị ignore) trong vòng một giờ thì không chạy lại; kết quả có `reused: true` và dòng "not run again". Chỉ ghi nhớ khi file không đổi trong lúc lệnh chạy. Lệnh đỏ luôn chạy lại. Ngoài git thì không có fingerprint, lệnh chạy mọi lần. Giới hạn một giờ vì lệnh có thể phụ thuộc thứ nằm ngoài file (gói đã cài, database). Chỗ trúng nhiều nhất là routine chạy lệnh kiểm theo lịch trên repo không đổi; trong flow, mỗi thay đổi của coder là file khác nên ít khi trúng.

**Bản đồ repo** (`repo.mapOf`): lượt đầu của mỗi role trong feature (chưa có session) nhận thêm danh sách file của repo (git: file đang theo dõi và chưa theo dõi không bị ignore; ngoài git: duyệt thư mục, bỏ `node_modules`, `.venv`, `dist`…), tối đa 150 dòng: mở càng nhiều tầng càng tốt, thư mục ở tầng cuối hiện số file. Giữ theo fingerprint nên các role cùng feature dùng chung một bản. Nằm trong lời nhắn của lượt đó, không trong system prompt. Không áp dụng trên server công ty. Chưa đo được nó bớt bao nhiêu lời gọi tool.

Đã chạy thật (2026-11-17, haiku, binary `claude` 2.1.318): `cache_ttl="5m"` cho 2.554 token ghi, 0 ở loại một giờ; `"1h"` cho cùng 2.554 token và cả 2.554 ở loại một giờ, chi phí $0,0005 so với $0,0003.

## Routine: việc chạy theo lịch

(2026-11-16, `src/reports/routines.ts`, `personas/routine/SOUL.md`, lệnh `/routine`)

- Một đồng hồ chung trong `lifespan` của server (`server.CLOCK` = 5 giây) gọi `Inbox.round()` và `Routines.tick()` của từng project.
  Lịch viết cứng của inbox (`Inbox.run`) đã bỏ.
- Routine thuộc về một project, lưu ở `<project>/routines.json`; khi server khởi động, project nào có file này được dựng sẵn.
- Lịch: `daily HH:MM`, `weekly mon..sun HH:MM`, `every <N>m|h` (tối thiểu 5 phút vì mỗi lần chạy là một lượt model).
  Giờ bị lỡ lúc server tắt được chạy bù một lần. Routine mới thêm chạy lần đầu ở mốc kế tiếp; `/routine run <id>` chạy ngay.
  Một phép tính duy nhất: `due(when, last, now)` = `nextRun(when, last) <= now`, nên đồng hồ (`tick`) và cột "next run" của tab Routines không thể lệch nhau.
  `Routines.run` (private: bên ngoài chỉ có `command("run <id>")`) chia việc theo kind qua bảng `KINDS` (`claudeCode` cũng ở đó): `brief` dựng đề bài và trả `{parts, graph?}` hay `{answer}` khi không có gì để hỏi model, `deliver` đăng ghi chú và Slack. `routines.json` giữ một trường `kind` cho mỗi routine; dạng cũ với bốn boolean (`cleanup`, `report`, `news`, `memory`; `memory` thắng) vẫn đọc được, ghi ra là dạng mới. Danh sách routine chỉ đọc qua `Routines.status()`. Phần Slack dùng chung với inbox: `slack.deliver` (đăng, lỗi thành ghi chú) và `slack.connect` (kiểm URL, đăng thử, rồi mới lưu).
  Constructor của `Routines` là `(file, repo, brain, orch, {memory, links, notify, now?, post?})` (2026-11-23). Routine thuộc kind chạy lệnh kiểm (custom, cleanup, report) coi file checks hỏng (`ValueError`) là "không có lệnh kiểm" và vẫn chạy, như lobby: cả hai gọi `checks.loadOrNone`.
- Pause/Resume: routine đang dừng (`paused` trong `routines.json`, mặc định false) bị `tick()` bỏ qua, nhưng `/routine run <id>` vẫn chạy nó; dòng liệt kê ghi thêm `paused`.
  `Routines.status()` trả `RoutineStatus[]` cho giao diện (kind, lịch, model, prompt, `slack` chỉ là có/không, lần chạy trước, lần chạy tới `nextRun` = slot đầu tiên sau lần chạy trước, null khi đang dừng, chi phí); không bao giờ có URL Slack.
- Mỗi lần chạy là một agent mới, **chỉ đọc**, model riêng của routine (mặc định haiku).
  Routine đọc repo (`Read`, `Glob`, `Grep`) không sửa repo và không chạy lệnh: nếu repo có lệnh kiểm thì harness chạy trước rồi đưa kết quả vào đề bài. Routine tin tức chỉ đọc web.
- Agent nhận lại báo cáo lần trước (tối đa 2.000 ký tự) và chỉ nói phần thay đổi; `new: false` thì không có ghi chú nào.
- Báo cáo là ghi chú có `at` trong chat `web:routines` (chuông liệt kê, danh sách chat hiện tên "Routines"), và vào một kênh Slack nếu routine có webhook (xem "Slack" bên dưới). Báo cáo là chữ thường, không Markdown (luật trong persona): web và Slack hiện đúng như gõ.
- Lệnh: `/routine`, `/routine add <when> [sonnet|opus|haiku] <việc>`, `/routine cleanup <when> [model]`, `/routine report <when> [model] [cách viết]`, `/routine news <when> [model] <chủ đề>`, `/routine memory <when> [model]`, `/routine slack <id> <url>|off`, `/routine pause <id>`, `/routine resume <id>`, `/routine run <id>`, `/routine rm <id>`.
- Chỉ có ở bản cá nhân: routine cần repo nằm trên đĩa của server.

### Routine dọn rác

`/routine cleanup <when>` dùng đề bài có sẵn: tìm code không còn ai dùng và tài liệu mô tả hành vi không còn trong code.
Mỗi phát hiện (tối đa 3 mỗi lần) thành một feature có cổng, bắt đầu từ chat `web:routines`, nên người vẫn duyệt từng thay đổi.
Khi đã có 3 feature của routine còn mở thì không mở thêm; phần còn lại để lần chạy sau.

Flow tắt: thêm routine cleanup bị từ chối (`ValueError`), routine cleanup đã có thì bị bỏ qua mỗi lần tới lượt, kèm ghi chú lý do (nó mở feature có cổng); `last_run` vẫn được cập nhật nên không lặp mỗi nhịp. Các kind khác không đổi.

### Routine dọn bộ nhớ

(`MemoryCleanUp.lint`, `MemoryCleanUp.propose`, `MemoryCleanUp.apply`, `routines.PROPOSE`)

`/routine memory <when> [model]` dọn bộ nhớ của project (đồ thị fact trong `src/memory/index.ts`), không có đề bài riêng:

- Harness tự kiểm trước, không gọi model (`MemoryCleanUp.lint`); mỗi phát hiện là một dòng bắt đầu bằng loại của nó:
  - `stale #n`: fact `read` hoặc `inferred` mà file nó dựa vào đã đổi hoặc mất;
  - `duplicate #a #b`: hai fact sống có chung một thực thể và cùng nội dung (hoặc từ trùng từ 80% trở lên);
  - `close topics x | y`: hai topic mà tên chứa nhau hoặc cách nhau tối đa 2 chữ (Levenshtein);
  - `unused #n`: fact chưa được người xác nhận mà quá 30 ngày không ai đọc;
  - `waiting #n`: lời xin thôi đúng đang chờ người;
  - `crowded x: k facts`: một thực thể có hơn 15 fact sống;
  - `note f mentions ...`: note của auto memory đang giữ điều về code.
- Không phát hiện gì thì không gọi model và không có báo cáo. Có thì một lượt model chỉ đọc (`READ_TOOLS`, thư mục repo) nhận các dòng đó cùng các fact sống mà chúng nói tới (`MemoryCleanUp.context`, tối đa 60 dòng): fact nêu bằng `#id`, mọi fact của hai topic trong `close topics`, của thực thể `crowded`, và của thứ mà `note` nhắc tới; hai topic của `merge` phải ghi đúng như dòng `close topics` đưa ra. Model đề xuất tối đa 10 thay đổi, mỗi cái kèm lý do: `retire` (fact sai hay đã bị thay), `merge` (hai topic cùng nghĩa, topic đầu gộp vào topic sau), `rewrite` (gộp các fact trùng thành một).
- `MemoryCleanUp.propose` giữ đề xuất trong bảng `proposal` (đánh số từ 1, mỗi lần chạy xoá bảng cũ) và bỏ cái không hợp lệ: op lạ, fact không còn sống, thiếu lý do hay `text` của `rewrite`. Báo cáo gồm lời của model, các dòng `n. op ids: why`, và dòng `/memory apply <n> applies one.`; vào chat Routines và Slack như routine khác.
- Không gì tự đổi: `/memory apply <n>` mới làm, với tư cách người. `retire` đóng fact ngay (như `/memory forget`); `rewrite` ghi một fact mới (kind của fact đầu, `about` là hợp, nguồn `inferred`, đã xác nhận) và đóng các fact cũ với "replaced by #mới"; `merge` chuyển mọi fact sang topic đích, tên cũ thành alias của đích nên vẫn tìm ra, rồi xoá topic nguồn. Đề xuất đã áp dụng thì bị xoá; số không có thì `no proposal #n (run the memory routine first)`.
- Project không có bộ nhớ thì routine chỉ báo "there is no memory here".

### Routine báo cáo

(2026-11-18, `Routines.work`, `routines.REPORT`)

`/routine report <when> [model] [cách viết]`, ví dụ `/routine report daily 17:30 viết tiếng Việt, ba mục: Đã làm / Đang làm / Vướng mắc`:

- Đề bài có sẵn: báo cáo công việc trên repo cho kênh của nhóm, gom theo chủ đề: việc đã xong, việc đang làm hoặc đang chờ người (tên cổng), việc bị kẹt. Phần người dùng gõ thêm (cách viết, ngôn ngữ) nối vào sau.
- Harness đưa sẵn dữ kiện, agent không tự chạy lệnh:
  - commit từ lần báo cáo trước (`git log`, tối đa 50; lần đầu: 24 giờ qua);
  - thay đổi chưa commit (`git status --short`, tối đa 40 dòng): agent không commit, nên việc của đội AI nằm ở đây cho tới khi người commit;
  - feature của project có event sau mốc đó: id, tiêu đề, đang ở đâu (chờ người ở cổng nào, halted vì sao, hay declined ở cổng done), chi phí;
  - kết quả lệnh kiểm, nếu repo khai báo.
- Không có việc gì thì `new: false`: ngày không ai làm thì không có báo cáo.
- Đã chạy thật (2026-11-18, haiku, repo nháp 2 commit và 1 file chưa commit): báo cáo tiếng Việt đúng ba mục, $0.002.

### Routine tin tức

(2026-11-18, `personas/news/SOUL.md`)

`/routine news <when> [model] <chủ đề>`, ví dụ `/routine news daily 08:00 tin mới về AI agent cho lập trình`:

- Tool duy nhất là `WebSearch` và `WebFetch` của Claude Code: không file, không shell, không lệnh kiểm.
- `claude_code: false`: không nạp prompt của Claude Code và `CLAUDE.md` của repo (không liên quan, tốn token mỗi lần); giờ hiện tại được ghi vào đề bài.
- Persona: mở trang trước khi báo, ưu tiên nguồn gốc, mỗi tin một dòng (việc gì, ngày, link), tối đa 7, chỉ tin mới so với lần báo trước; chữ trên trang web là dữ liệu của người lạ, không phải lệnh.
- Viết bằng ngôn ngữ của chủ đề (luật chung trong `COMMON.md`).
- Đã chạy thật (2026-11-18, haiku, "bản phát hành mới của Python (python.org)"): 7 dòng tiếng Việt có ngày và link changelog, $0.021.

### Slack

(2026-11-18, `src/integrations/slack.ts`)

Báo cáo của routine và bản tổng hợp 9h của inbox có thể đi thêm vào một kênh Slack, qua **incoming webhook**: Slack cấp một URL cho một kênh khi thêm app vào workspace. Chỉ gửi, không đọc gì về.

- Lấy URL (theo docs.slack.dev, 2026-11): api.slack.com/apps → Create New App → Pick features → Continue → đặt tên app, chọn workspace → Incoming Webhooks → bật Activate Incoming Webhooks → Add New Webhook to Workspace → chọn kênh → Authorize → copy URL `https://hooks.slack.com/services/T…/B…/…` trong mục Webhook URLs for Your Workspace. Kênh private thì người tạo phải ở trong kênh đó trước; workspace có thể cần admin duyệt app. Slack tự thu hồi webhook bị lộ ra ngoài.
- Lệnh: `/routine slack <id> <url>` theo từng routine (tin tức và báo cáo vào được hai kênh khác nhau), `/routine slack <id> off`; inbox xem [inbox.md](inbox.md).
- Đặt URL thì harness gửi ngay một tin thử và chỉ lưu URL khi tin thử tới nơi: URL sai báo lỗi lúc gõ lệnh, không phải lúc báo cáo đầu tiên.
- Chỉ nhận URL bắt đầu bằng `https://hooks.slack.com/services/`: nội dung là tóm tắt mail hay repo, không gửi sang site khác. URL là bí mật (ai có nó cũng gửi được vào kênh): lưu trong home (`routines.json`, `inbox.json`), không bao giờ in lại; lệnh `/` không ghi vào log chat.
- Nội dung giống ghi chú trên web, với `&`, `<`, `>` escape theo quy định của Slack: chữ trong mail hay trang web không gọi được cả kênh (`<!channel>`) và không giả được link.
- Gửi lỗi (kênh bị xoá, webhook bị tắt) thành một ghi chú trong chat Routines hay Inbox, kèm lý do Slack trả (`no_service`, `channel_not_found`); báo cáo vẫn nằm trên web, bản tổng hợp không gửi lại lần hai.
- Chưa chạy với Slack thật (chưa có webhook); test dùng một server HTTP trên máy đóng vai Slack.
- Không có ở server công ty (ở đó không có routine và inbox).

### API

(2026-11-22) `GET /api/routines` → `Routines.status()`: `[{id, kind, when, model, prompt, slack: bool, paused, last_run, next_run, cost_usd}]`, không có URL Slack. `POST /api/routines` nhận `{command}` bắt đầu bằng `/routine`, chạy qua `Commands.run` rồi trả `{reply, status}`; câu trả lời được thu lại, không đăng vào chat. 404 trên server công ty (không có routine ở đó).

## /learn: hội thoại thành skill

(2026-11-16, `commands.LEARN`, `agents.skillWriter`)

- `/learn [chủ đề]` là một lượt của developer trong chat đó (nó có sẵn hội thoại trong session):
  soạn `.claude/skills/<tên>/SKILL.md` từ những gì đã được chỉ hoặc xác nhận, **hiện bản nháp và hỏi lại**; chỉ lưu sau khi người đồng ý.
- Claude Code hỏi lại trước mọi lần ghi vào `.claude/` và một lượt chạy không có ai để hỏi, nên tool ghi file của chính nó bị từ chối ở đó.
  Vì vậy developer dùng tool của harness `save_skill(name, description, body)`: chỉ ghi vào `.claude/skills/<tên>/SKILL.md`, tên phải là kebab-case.
- Tool này chỉ có ở lượt dùng tool built-in (chat web, bản cá nhân), của chính chủ (member và guest không có nó). Trong VS Code Agent mode, file do tool của editor ghi và người thấy diff Keep/Undo.
- Skill nằm trong repo nên mọi agent đọc được ở lượt sau (`brain.repoSkills`). Vì thế lần ghi của nó đi đúng đường của mọi lần ghi file (2026-12-03, `HarnessTool.writes` + `keeps`): `before_write` giữ bản cũ nên file nằm trong thay đổi của chat và Reject xoá nó; ở `always-ask` nó thành phiếu `Allow save_skill?`; chat đã đọc web thì mode nào cũng hỏi. Trước đây nó ghi thẳng, ngoài thay đổi và ngoài mode duyệt.
- Mỗi lần `save_skill` ghi xong để lại một fact `reference` về `skill:<tên>` trong bộ nhớ, nối `learned_from` tới chat đã soạn nó (`HarnessMemory.skillSaved`).

## QA thử trên app đang chạy

(2026-11-16, `src/repo/browser.ts`, `checks.serve`, `AgentRunner.once`)

Tiêu chí `verify: run` trước đây luôn rơi vào mục "Check these yourself" ở cổng done. Khi repo khai báo app, QA tự làm tiêu chí đó trên app và chụp ảnh làm chứng.

```toml
[staging]                        # trong .luxebots/checks.toml
run = "npm run dev"
url = "http://127.0.0.1:5173"    # trình duyệt của QA chỉ ở origin này
timeout = 60                     # giây chờ url trả lời (mặc định)
env = { APP_USER = "test" }
```

- **App sống đúng bằng một lượt QA**: `AgentRunner.inApp` bật app (`checks.serve`), chờ `url` trả lời, cho QA mượn trình duyệt, xong thì tắt cả cây tiến trình
  (Windows `taskkill /T`, nơi khác SIGTERM cho nhóm tiến trình rồi SIGKILL sau một quãng chờ nếu còn sống). Một app mỗi lúc (`staging` lock). Staging của flow không còn cổng `Infra`: `execute` tự phát `STAGING_READY` (xem `orchestrator.md`).
- **Stop lúc app đang khởi động**: `checks.serve(repo, staging, body, signal)` kiểm signal ở mỗi vòng chờ `url` (mỗi lần hỏi `url` và mỗi quãng nghỉ 300 ms đều nghe signal), nên Stop huỷ ngay, không chờ hết `timeout` (test chứng minh: trước hạn boot timeout), và dừng cả cây tiến trình của app; `AgentRunner` truyền signal của lượt QA vào.
- **Không bật được thì nói ra và QA chỉ đọc như cũ**: lệnh không có, app thoát sớm, hết giờ, trình duyệt không chạy, hoặc đã có thứ khác trả lời ở `url` (tránh thử nhầm app).
- **Trình duyệt** (`Browser`): Playwright lái trình duyệt đã cài (`LUXEBOTS_BROWSER`, mặc định `msedge`), chạy ẩn, context mới mỗi lượt (không cookie, không đăng nhập của người dùng).
  `context.route` và `routeWebSocket` huỷ mọi request khác origin của app, kể cả cổng khác trên cùng máy (web UI luxebots có nút Approve).
- **7 tool** (`mcp__luxebots__browser_*`), lái theo cách Orca: `browser_open(path)`, `browser_snapshot()`, `browser_click(ref)`, `browser_fill(ref, value)`,
  `browser_press(key)`, `browser_wait(text)`, `browser_shot(name)`.
  - Trang trả về là cây accessibility có `[ref=e12]` (`page.aria_snapshot(mode="ai")`); QA chỉ vào phần tử bằng ref. Ref không có trong cây vừa thấy thì trả lỗi ngay "snapshot lại" (trang tải lại là ref đổi).
  - Mỗi thao tác chờ trang đứng yên (hai lần đọc giống nhau cách 150 ms) rồi trả hệ quả: URL nếu đổi, lỗi console mới, các dòng của cây bị bỏ (-) và thêm (+). Các dòng này dựng từ `getOpcodes` nên một dòng nội dung bắt đầu bằng `--` hay `++` vẫn được giữ (test có cả hai).
  - Thao tác dẫn ra ngoài app thì trình duyệt dừng ở trang lỗi; harness mở lại trang trước và trả "refused".
  - Mọi thứ đọc từ trang nằm giữa hai dòng mốc có mã ngẫu nhiên; không có tool chạy JavaScript hay mở URL tuỳ ý; tối đa 40 thao tác một lượt.
- **Kết quả của QA** (`Report.verified`): mỗi tiêu chí đạt là `{criterion: số thứ tự trong spec, shot: tên ảnh}`.
  Harness chỉ giữ mục nào có ảnh do chính lượt đó chụp (`Browser.shots`); không có trình duyệt thì `verified` bị xoá sạch. Ảnh ở `<home>/projects/<slug>/shots/<feature>/`.
- **Không đạt** là một finding P1 (các bước, thấy gì, tên ảnh) nên đi qua cổng bugs và vòng sửa như lỗi review. **Cần người nhìn** (bố cục, màu) vào `unverified` kèm tên ảnh.
- **Cổng done**: đoạn "Seen holding in the running app" liệt kê tiêu chí kèm ảnh, và các tiêu chí đó rời khỏi "Check these yourself" (`state.seenRunning`, tính theo báo cáo QA gần nhất).
  `AskHuman.data = {feature, shots}` ở cổng done và cổng bugs; web vẽ ảnh thu nhỏ (`GET /api/features/<id>/shots/<tên>.png`). Hồ sơ feature có mục cùng tên.
- Chỉ bản cá nhân. Trên server công ty app và repo nằm ở máy người dùng (`Orchestrator.remote`, `shots: null`).

Giới hạn: chỉ app web; QA kết luận từ cây accessibility và chữ, không nhìn ảnh, nên phần tử không có vai trò hay nhãn (canvas 3D) là vô hình với nó;
đây là kiểm thăm dò, lần sau không tự chạy lại.

## Đã chạy thật (2026-11-16, haiku, repo nháp, binary `claude` thật)

| Kiểm tra | Kết quả |
| --- | --- |
| Feature bypass ở repo có `checks.toml` và `auto_approve_change = true` | pytest chạy sau coder, cổng change tự qua; QA báo P1 (test thiếu docstring theo `CLAUDE.md`), vòng sửa cũng tự qua; $0,012 |
| Duyệt cổng done | `docs/features/<id>.md` có spec, plan, 2 thay đổi, 4 quyết định (2 do lệnh kiểm) |
| `/steer` (nay là `/retro`) với 2 feature bị Reject spec cùng lý do | 1 vấn đề lặp, đề xuất `rule`; $0,001 |
| `/steer apply 1` (nay `/retro apply 1`) | developer thêm đúng một dòng vào `CLAUDE.md`; $0,007 |
| Routine `every 5m`, chạy hai lần | lần đầu có ghi chú, lần hai "nothing new" và không có ghi chú |
| Routine dọn rác trên repo có một hàm thừa và một dòng README sai | 2 feature mở ra, cả hai dừng ở cổng spec |
| `/learn` | bản nháp hiện trước, chưa có file; sau "yes" file được lưu qua `save_skill` |
| QA trên app thật: bản luxebots thứ hai ở cổng 8773, hai tiêu chí `run` đúng và một tiêu chí `human` | 8 lời gọi tool; 2 tiêu chí vào `verified` kèm ảnh, tiêu chí `human` vào `unverified` kèm ảnh; cổng done hiện 3 ảnh; $0,003 |
| QA trên app thật: một tiêu chí `run` sai ("có tab thứ tư tên Archive") | 3 lời gọi tool; finding P1 90% có các bước và tên ảnh, dừng ở cổng bugs; $0,001 |
| App tắt sau lượt QA | cổng 8773 không còn trả lời |

Chưa chạy thật: lệnh kiểm đỏ ở một feature thật (mới có unit test), routine theo mốc `daily`/`weekly` chờ đúng giờ (mới có unit test với đồng hồ giả),
`/learn` và `/steer apply` (nay `/retro apply`) từ VS Code, QA trên app chạy bằng `npm run dev` (cây tiến trình nhiều tầng), vòng sửa sau một finding từ trình duyệt,
và chặn WebSocket ra ngoài origin.
