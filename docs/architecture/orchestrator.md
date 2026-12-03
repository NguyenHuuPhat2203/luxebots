# Orchestrator

Quyết định đã chốt (2026-11-05): cổng người qua **Slack**; Plan do **LLM lập, harness validate DAG**; state lưu **SQLite event log**; git hosting và MCP tools **để trống**.

## Vòng đời một feature

Sơ đồ: [feature-flow](../diagrams/feature-flow.html) vẽ đủ 18 state. Bảng dưới là mọi chuyển mà `HANDLERS` của `orchestrator/state.ts` cho phép, kèm điều kiện mà nhãn trên sơ đồ không chở hết.

| State, event | Điều kiện | State kế |
| --- | --- | --- |
| `NEW`, `REQUESTED` | flow có bước spec | `SPEC_DRAFTING` |
| `NEW`, `REQUESTED` | flow bỏ bước spec | `PLANNING` |
| `SPEC_DRAFTING`, `AGENT_FINISHED` | cổng spec có người ký | `SPEC_GATE` |
| `SPEC_DRAFTING`, `AGENT_FINISHED` | `bypass`, hoặc flow bỏ cổng spec | `PLANNING` |
| `SPEC_GATE`, `APPROVED` | | `PLANNING` |
| `SPEC_GATE`, `REJECTED` | | `SPEC_DRAFTING` |
| `PLANNING`, `AGENT_FINISHED` | cổng plan có người ký | `PLAN_GATE` |
| `PLANNING`, `AGENT_FINISHED` | `bypass`, hoặc flow bỏ cổng plan | `EXECUTING` |
| `PLAN_GATE`, `APPROVED` | | `EXECUTING` |
| `PLAN_GATE`, `REJECTED` | | `PLANNING` |
| `EXECUTING`, `AGENT_FINISHED` | check đỏ: coder làm lại (tối đa `max_check_rounds`); không thì phiếu change cho người, hoặc cổng tự qua (`selfPass`) và giao task kế | `EXECUTING` |
| `EXECUTING`, `APPROVED` | còn task | `EXECUTING` |
| `EXECUTING`, `REJECTED` | coder làm lại task đó | `EXECUTING` |
| `EXECUTING`, `APPROVED` hoặc cổng tự qua | mọi task đã qua, flow có qa hoặc security | `STAGING` |
| `EXECUTING`, `APPROVED` hoặc cổng tự qua | mọi task đã qua, flow không có cả hai | `DONE_GATE` |
| `STAGING`, `STAGING_READY` | flow có qa | `QA` |
| `STAGING`, `STAGING_READY` | flow không có qa | `SECURITY` |
| `QA` hoặc `SECURITY`, `AGENT_FINISHED` | có finding chặn (P0–P1, confidence ≥ 0.8), cổng bugs có người ký | `BUGS_GATE` |
| `QA` hoặc `SECURITY`, `AGENT_FINISHED` | có finding chặn, flow bỏ cổng bugs: vào vòng sửa luôn | `EXECUTING` hoặc `PLANNING` |
| `QA`, `AGENT_FINISHED` | không có finding chặn, hoặc vòng sửa không tiến triển, hoặc hết `max_fix_rounds`; flow có security | `SECURITY` |
| `QA`, `AGENT_FINISHED` | như trên, flow không có security | `DONE_GATE` |
| `SECURITY`, `AGENT_FINISHED` | không có finding chặn, hoặc không tiến triển, hoặc hết vòng | `DONE_GATE` |
| `BUGS_GATE`, `APPROVED` | chỉ service finding: plan sửa theo owner | `EXECUTING` |
| `BUGS_GATE`, `APPROVED` | có integration finding: tech-lead lập plan sửa | `PLANNING` |
| `BUGS_GATE`, `REJECTED` | reviewer đã báo xem lại với lý do | `QA` hoặc `SECURITY` |
| `DONE_GATE`, `APPROVED` | không bật git hosting (`f.git === null`) | `DEPLOYING` |
| `DONE_GATE`, `APPROVED` | feature chạy trong git worktree (`f.git !== null`) | `SHIPPING` |
| `DONE_GATE`, `REJECTED` | | `DECLINED` |
| `SHIPPING`, `PR_OPENED` | đã push và mở (hoặc nhận lại) MR/PR | `WAITING_MERGE` |
| `SHIPPING`, `PR_FAILED` | lỗi push/API không thử lại được hoặc hết 3 lần retry | `SHIP_FAILED` |
| `SHIP_FAILED`, `PR_RETRY` | người chạy `/git retry <fid>` (hoặc nút Retry PR) | `SHIPPING` |
| `WAITING_MERGE`, `PR_MERGED` | server poll thấy Owner đã merge trên GitLab/GitHub (điểm nối Plan 2) | `DEPLOYING` |
| `WAITING_MERGE`, `PR_CLOSED` | MR/PR bị đóng trên remote mà không merge | `DECLINED` |
| `DEPLOYING`, `DEPLOYED` | | `DEPLOYED` |

Mọi state: `AGENT_FAILED` → `HALTED`; tổng `cost_usd` vượt `Limits.max_cost_usd` → `HALTED` (`cost 99.00 USD over limit 10.00`: hai số cùng hai chữ số thập phân). `HALTED` chỉ có nghĩa là có gì đó hỏng (agent lỗi, vượt giới hạn chi phí, log không replay được). Người bảo không ở cổng done thì feature kết thúc `DECLINED` (không phải lỗi; ghi chú `DECLINED at the done gate: <lý do>`, lý do để ở `Feature.halted`); `/stats` đếm riêng, chuông không liệt kê nó như feature dừng. Approve ở cổng done thì ghi chú nói feature xong và việc deploy là của người: `DEPLOYING`/`DEPLOYED` là chỗ giữ chỗ, harness không deploy gì. Event không khớp bảng → `Notify("ignored …")`, không crash.

Sơ đồ và bảng trên là flow có sẵn cùng các lối tắt của nó. Repo có thể bỏ bước (spec, qa, security) và bỏ cổng (trừ done): xem "Flow do repo khai báo" trong [harness-loop.md](harness-loop.md).

## Thành phần

| Module | Pattern | Vai trò |
| --- | --- | --- |
| `orchestrator/state.ts` | State (bảng `(State, EventKind) → handler`), Command (`Action`) | `step(feature, event) -> [Action]` thuần. `Feature.replay(events)` dựng lại state. `Feature` mang kiểu của domain (`Spec`, `TaskChange`, `Review`, `Finding`, `Decision`, `Run`). `Event.payload` lưu là `Json`, nhưng `Payloads` khai payload của từng loại event (một khoá mỗi `EventKind`): `newEvent(fid, kind, payload)` kiểm payload lúc dựng, `payloadOf(e, kind)` đọc lại (chỗ ép kiểu duy nhất của log), nên đổi tên một khoá là lỗi biên dịch ở cả bên ghi lẫn bên đọc; định dạng lưu không đổi. Output của một event `AGENT_FINISHED` do một hàm `outputOf<T>` đọc, mọi handler dùng chung. `Action` là union có trường `kind` (`run_agent`, `ask_human`, `staging`, `deploy`, `notify`): service rẽ nhánh bằng `switch (a.kind)`. `isOpen(f)` = chưa deploy, chưa halt, chưa decline; `planOf(f)`, `taskOf(f, id)`, `taskIdOf(p)` và việc tra `changes` ở `changeApproved` ném lỗi có tên feature và task khi thiếu (replay một event approve cho task chưa có change không còn đẩy `undefined` vào `shipped`). `taskFiles(f, id, files)` = file của một task qua mọi lượt chạy (file đã ghi trước đó cộng `files`), vì việc làm lại chỉ ghi một phần của change. `REVIEW_STATE` đổi role reviewer thành state của nó. |
| `orchestrator/slips.ts` | — | Chữ thuần dựng từ state: phiếu cổng spec, change, bugs, done (`specText`, `changeText`, `findingsText`, `doneText`, `leftOpen`: trả `{parts, open}`, `open` là các finding còn mở), prompt của review (`reviewText`), `seenRunning`, `criterionLine`. Spec dạng cũ (criterion là chuỗi trơn, thiếu `questions`) được chuẩn hoá một lần ở `state.ts` khi spec vào feature (`onSpecDone`/`onSpecApproved`, kể cả khi replay), bằng `cleanSpec`: không bao giờ ném, nên log đã lưu không làm hỏng replay. Chuỗi trơn bị bỏ, trường thiếu thành rỗng, mục sai dạng (criterion không có `text` và `verify` hợp lệ, story không phải chuỗi, câu hỏi có options không phải chuỗi hay `recommended` ngoài options) bị bỏ. Ở biên (đường trả lời phiếu `ui/slips.ts` của web) `specFromDict` dùng cùng luật nhưng từ chối thay vì bỏ: `ValueError("invalid spec: …")` → 400; đường đó cũng từ chối `output` không phải object. Nên slips và record đọc thẳng kiểu `Spec`. Không đổi gì trong feature. |
| `orchestrator/store.ts` | Event sourcing | `EventStore` SQLite append-only; state = fold(events); `Links` (feature → chat). Log UI (`UiLog`) không ở đây: xem `src/core/uilog.ts`. |
| `orchestrator/ports.ts` | Port/Adapter | `Humans` (Slack) + fake. `ask` chỉ cho cổng của feature: tin `ask` (`SlipMsg`) của nó mang `kind: "gate"` và `key = gate:<gate>:<task>` (`flow.gateKey`), tin `decision` mang cùng `key` và `kind`. Phiếu không phải cổng (`change`, `tool`) đi qua `slip` và `settle` (mặc định không làm gì), xem [lobby-and-gates.md](lobby-and-gates.md) "Phiếu chung". Luật tự qua của cổng change (`onChangeDone`) là `flow.selfPass`, dùng chung với thay đổi của chat ([harness-loop.md](harness-loop.md)). Không có cổng cho staging hay deploy: xem "Staging và deploy". |
| `orchestrator/runner.ts` | — | `AgentRunner`: một job agent. `run(fid, action, signal)` dựng đề bài (`brief(fid, action)`: undo của change bị reject, bản đồ repo, memory), chạy agent (QA chạy trong app của repo với trình duyệt, `inApp`, khoá `staging`), thử lại khi provider lỗi (5, 20, 60 giây; ghi chú `retry n/3`), chờ quota, chạy check của repo (khoá `checking`) rồi trả **event** `AGENT_FINISHED`/`AGENT_FAILED`; không tự ghi gì vào log. Output của agent giữ kiểu của nó (`FlowOutput`: spec, change, review hoặc plan) cho tới lúc thành event. `checks.toml` của repo đọc một lần cho mỗi job change (`declaredIn`: check và `[change_gate]` dùng chung một lần đọc). Đọc feature qua hàm `feature(fid)`, báo người qua `notify(fid, text)`. `sleep` của back-off là tham số dựng (test truyền bản không chờ). Test chạy nó với một `Feature` dựng tay, không replay cả flow. |
| `orchestrator/service.ts` | — | `Orchestrator.handle(event)`: lock per feature → step trên bản sao → append → thực thi Action. Event mà state machine từ chối (`step` ném, ví dụ plan sai dạng: `invalid plan`) không được ghi vào log: nếu ghi, mọi lần replay feature đó sẽ ném và feature không cứu được; lỗi đi lên cho nơi gọi (đường trả lời phiếu `ui/slips.ts` kiểm plan và spec trước và trả 400). Spec thì `step` không bao giờ ném (`cleanSpec`, xem dòng `slips.ts`). Job agent giao cho `AgentRunner`, event nó trả về quay lại `handle`. Giữ đọc state (`feature`, `features`, trả `Readonly<Feature>`), memory feed (`remember`), file trong repo (`dropUndo`, `writeRecord`). `running(fid)` = feature còn job trong `jobs`. `settings` và `roster` bắt buộc trong options (không mặc định về `home()`); `memory`, `links` là private; `remote` chỉ đọc; settings, roster, memory, links do `Project` (`ui/project.ts`) giữ và đưa cho `Lobby`, `Routines`, `Commands`, server. |
| `orchestrator/conductor.ts` | — | `Conductor`, nhạc trưởng của project: việc nào giữ file nào, task nào chờ tới lượt, lần ghi nào bị từ chối, và ai đang sửa dở khi lệnh kiểm đỏ. Xem "Nhạc trưởng" dưới đây. |
| `orchestrator/ship.ts` | — | `Shipping`, phần git của feature (2026-12-04, tách khỏi `Orchestrator` như `AgentRunner` và `Conductor` trước đó): worktree của feature (`worktree`, `drop`), snapshot nhánh lúc bắt đầu (`snapshot`), commit + push + mở MR/PR có thử lại (`ship`, trả event `PR_OPENED` hoặc `PR_FAILED`), và hỏi host xem đã merge chưa (`poll`, đưa `PR_MERGED`/`PR_CLOSED` cho `emit`). Như `AgentRunner`, nó trả event chứ không tự ghi log; `Orchestrator` giữ `handle`. `Orchestrator.shipping` là public như `conductor`. Đồng hồ của vòng poll là tham số (`now`). |

Luồng một event: sơ đồ [event-loop](../diagrams/event-loop.html) (khoá theo feature, `step` trên bản sao, ghi log, rồi mới thực thi action).

Repo chưa được tin (2026-12-03, xem "Tin repo" trong [harness-loop.md](harness-loop.md)): `checks.toml` không được đọc, nên feature chạy flow có sẵn với đủ cổng, không lệnh kiểm và không tự qua. `Orchestrator.decide` ghim lại hash của `checks.toml` (`Trust.pin`) khi người Approve cổng change của một task có sửa file đó: từ đó bản mới mới là bản được đọc. Cổng tự qua không ghim gì. Feature chạy trong git worktree: `checks.toml` của worktree theo cùng luật (`Trust.covers`), và Approve ở cổng change ghim hash của bản trong worktree. Agent của feature đó có `read_root` là worktree, nên cũng không đọc không ghi ghi chú auto memory (như mọi lượt bị giữ trong một thư mục).

## Plan và DAG

`TechLeadAgent.run` (role `tech-lead`, session riêng `(fid, tech-lead)`) trả `{"tasks": [{id, role, instruction, depends_on, files}]}`. `Plan.__post_init__` từ chối: id trùng, role ngoài `{ai-engineer, software-engineer, ui-engineer}`, dependency lạ, chu trình. Plan lỗi → `AgentError("invalid plan")` → `AGENT_FAILED` → `HALTED`, người xem log và yêu cầu lại.

`planFromDict` kiểm kiểu từng giá trị (plan do người sửa tay ở cổng plan không được tin): `tasks` phải là list, mỗi task là object, `id`/`instruction` là chuỗi, `depends_on`/`files` là list chuỗi; sai thì `ValueError` (`tasks must be a list`, `each task must be an object`, `id must be a string`, `files must be a list of strings`...), đường trả lời phiếu (`POST /api/slips/answer`) trả 400 `invalid plan: …`.

Spec cần nhiều role coder → tech-lead hỏi consultant của các role đó trước khi chia task (Agent tool; `Roster.consultants()` = `CONSULTANTS` + consultant custom, chỉ đọc), tất cả trong một câu trả lời nên chạy song song, mỗi role một câu hỏi về file, contract, rủi ro; việc nhỏ của một role thì không hỏi (`personas/tech-lead/BEHAVIOR.md`, mô tả subagent "Use proactively …"). Chạy thật 2026-11-11 (haiku, spec trang đăng xuất): hỏi software-engineer 6,2–13,7 s và ui-engineer 7,1–15,2 s cùng lúc, $0.006.

`EXECUTING` dispatch task có dependency đã approved (`Plan.ready(done)`), **một task một lúc**; hai task chỉ chạy cùng lúc khi khác role, cả hai khai `files` và không trùng file nào (`PlanTask.disjoint`: cùng đường dẫn, một cái nằm trong cái kia, hoặc cùng file viết tương đối/tuyệt đối; không khai `files` = chạy một mình). Lý do: nhiều người cùng viết đưa ra quyết định ngầm mâu thuẫn (Cognition, Anthropic, superpowers); và mỗi role chỉ có một session Claude trong feature (`(fid, role)`), hai task cùng role chạy song song sẽ cùng resume nó (2026-11-11). Cổng 3 = Lead approve từng `Changeset` (thay cho merge PR vì chưa có git). `Changeset = {status: changed|no_change, summary, branch, files}`: `no_change` là kết quả hợp lệ; `files` do harness lấy từ các lần gọi tool ghi file thành công (`CoderAgent.run`), không phải danh sách agent tự khai.

Vòng sửa lỗi dùng lại cơ chế này: service finding → `Plan` gồm một task `fix{n}-{owner}` cho mỗi owner; integration finding → quay về `PLANNING` với danh sách finding, plan sửa đi qua cổng 2 (hoặc bypass) như plan thường.

Luật dispatch này chỉ giữ các task **trong một feature** khỏi nhau; giữa các feature và các chat của project là việc của nhạc trưởng (mục sau).

## Nhạc trưởng: việc nào giữ file nào

Từ 2026-12-03 (`orchestrator/conductor.ts`, `repo/cochange.ts`). Sơ đồ: [conductor](../diagrams/conductor.html). Đề xuất và các phương án đã cân nhắc: `docs/research/2026-12-03-orchestra/`.

Mọi việc ghi file của một project dùng chung một cây làm việc: task coder của các feature, developer của từng chat (web, VS Code, terminal, thread Discord). Trước đây không gì giữ chúng khỏi nhau: hai thay đổi chưa duyệt cùng sửa một file thì Reject của một cái trả file về và xoá luôn phần của cái kia; lệnh kiểm chạy trên cả repo thì đỏ vì chỗ sửa dở của việc khác. Mỗi project có một `Conductor` (`Orchestrator.conductor`), lobby dùng chung cái đó.

- **Việc** (`Holder`): task của plan (`taskHolder`, nhãn `task <id> of feature <fid>`) hay chat (`chatHolder`, nhãn `chat <id>`; thay đổi của nó là `change #<n> of chat <id>`).
- **Giữ file tới khi người quyết.** Task giữ các `files` nó khai từ lúc bắt đầu, cộng mỗi file nó ghi, tới khi change của nó được duyệt (Approve hay tự qua), hay feature dừng, bị `/delete` hoặc rời `EXECUTING` (`state.holding`: task đã giao mà chưa xong; `Conductor.settle` sau mỗi event). Change bị Reject thì task vẫn giữ: lần làm lại vẫn là việc đó. Chat giữ các file của thay đổi đang mở (`Changes.held`: các file `Undo` của nó đang giữ) tới khi Approve, Reject hay tự qua. Thư mục khai trong plan giữ mọi thứ bên trong. So theo đường dẫn thật, không phân biệt hoa thường; file ngoài repo không ai giữ.
- **Từ chối lần ghi.** `before_write` trả `string | null`: trước khi giữ bản cũ của file (`Undo.keep`, `Changes.keep`), lobby và `AgentRunner` hỏi `Conductor.refuse`. File việc khác giữ thì lần ghi bị từ chối và không xảy ra: với Claude Code, hook `PreToolUse` trả `permissionDecision: "deny"` kèm lý do; với tool ghi file trong process (của editor), tool trả lỗi mà không chạy. Model đọc `<file> is held by <việc> until that change is approved or rejected: leave it as it is. Do what you can without it, and say what waits on it.` Chat của chính chủ bot cũng bị từ chối như vậy: muốn sửa file đó thì người duyệt thay đổi đang giữ nó trước.
- **Lệnh shell** không bị chặn: file nó đổi chỉ thấy được sau khi nó chạy (`repo/shadow.ts`). Cuối lượt, file của thay đổi mà một việc khác cũng giữ được báo một lần trong chat: `a shell command changed files another job holds: <file> (<việc>); a Reject of either change puts them back`.
- **Task chờ tới lượt** (`Conductor.admit`, ở đầu `AgentRunner.run`, trước brief). Task chờ khi một file nó khai đang bị việc khác giữ, hoặc khi một file nó khai **gắn chặt** với file của một việc **đang chạy lượt** (lúc việc đó chạy lệnh kiểm thì không tính). Feature ghi nó chờ gì, ví dụ `task t2 of feature F1 waits: src/a.ts is held by change #1 of chat web:1 until that change is approved or rejected` (nói lại khi lý do đổi), rồi `task t2 of feature F1 starts`. Việc chờ được xét lại mỗi khi có gì động: file được nhả, một lượt hết, người trả lời phiếu. Gắn chặt chỉ bắt chờ tới khi việc kia hết lượt, không tới khi nó được duyệt. Task không khai `files` không chờ. Việc đang chờ chưa giữ gì, nên không có hai việc chờ nhau thành vòng.
- **Gắn chặt** (`repo/cochange.ts`): hai file hay đổi cùng nhau trong lịch sử git. Đọc `git log --no-merges -M --name-status`, 2.000 commit gần nhất; bỏ commit chạm hơn 30 file (đổi tên hàng loạt, format lại); file đổi tên mang lịch sử sang tên mới. Hai file gắn chặt khi cùng đổi trong ít nhất 3 commit và trong ít nhất một nửa số commit đổi một trong hai (Jaccard ≥ 0,5). Đọc lại khi HEAD đổi. Ngoài git thì không có gắn chặt; luật giữ file vẫn chạy.
- **Lệnh kiểm** (`AgentRunner.runChecks`, chung cho flow và chat). Lúc chạy lệnh kiểm, việc đó không tính là đang ghi. Lượt xanh được nhận ngay. Lượt đỏ trong khi một việc khác có phần sửa dở (đang chạy lượt và đã ghi file trong lượt đó, kể cả qua lệnh shell của chat), hay đã ghi file trong lúc lệnh kiểm chạy, thì **không tính**: ghi `checks red while <việc> was writing: not counted, they run again once it has stopped`, chờ tới khi không còn việc nào khác sửa dở (tối đa 10 phút), rồi chạy lại một lần; lần đó là lần tính.
- **Sau restart** không có gì lưu riêng: `Orchestrator.resume` dựng lại phần giữ của mọi task chưa duyệt từ file nó khai, bản giữ (`undo/<fid>/<task>`) và `touched`; phần giữ của chat là thay đổi đang mở, nạp lại cùng `Changes`.
- **Server công ty** (`remote`): nhạc trưởng tắt, vì repo nằm ở máy người dùng.
- **Không làm**: bản sao riêng (worktree) cho mỗi việc; người chọn dừng ở một cây chung.

## Review: finding chặn, vòng sửa, cổng done

QA và security (`ReviewAgent`, rubric review của Codex) trả `{findings: [{title, body, priority 0–3, confidence 0–1, location, kind, owner}], unverified: [...], summary}`. Harness quyết định cái nào chặn, không phải reviewer: `priority ≤ Limits.block_priority` (1) **và** `confidence ≥ Limits.block_confidence` (0.8). Finding dưới ngưỡng thành ghi chú ở cổng done; `unverified` (thứ đọc code không kết luận được) cùng các tiêu chí `verify: run|human` của spec thành danh sách "anh tự kiểm" ở cổng done.

- Có finding chặn → cổng bugs (`f.findings`, `f.findings_by` = reviewer báo). Approve = vòng sửa; Reject + lý do = chính reviewer đó xem lại với lý do.
- Sau vòng sửa, reviewer đã báo chỉ **re-review các finding cũ + diff của bản sửa** (`f.changes` của vòng sửa). QA sau vòng sửa của security chỉ kiểm bản sửa không phá tiêu chí. Reviewer lần đầu gặp feature (security sau khi QA qua) xem mọi change đã duyệt (`f.shipped`).
- **Không tiến triển** (danh sách finding chặn trùng vòng trước, so theo tiêu đề) hoặc **hết `max_fix_rounds`** → không mở vòng mới, không `HALTED`: báo một dòng, đi tiếp (QA → security → cổng done), cổng done liệt kê finding còn mở để người quyết deploy hay dừng.
- Mọi report lưu trong `f.reports` (reviewer, report) để cổng done gom ghi chú và mục cần tự kiểm qua các vòng.

## Chạy tiếp sau restart

(2026-11-17, `state.inFlight`, `Orchestrator.resume`, `server.lifespan`)

Server dừng giữa lúc agent đang chạy thì event `AGENT_FINISHED` không bao giờ tới. Trước đây feature đứng yên tới khi `/delete` chạy lại từ đầu.

Flow tắt (`/settings flows off`): `resume()` không làm gì, và `execute()` không khởi động gì (không agent, staging, deploy, cũng không phiếu cổng; chỉ `notify` đi tiếp), nên feature đang chạy lúc tắt dừng ở event vừa ghi, không tới cổng kế. Việc bị bỏ lại được giữ trong `frozen` (feature → danh sách action); khi bật lại, `resume()` chạy `frozen` trước, kể cả khi feature vẫn còn một job đang chạy (log không nói được việc đó: job đang chạy vẫn tính task là đã giao), nên việc làm lại, task kế và các phiếu cổng bị bỏ đều được gửi lại; feature có `frozen` thì không qua `inFlight` lần nữa (tránh chạy đôi). `frozen` nằm trong bộ nhớ: sau restart, `inFlight` lo phần việc (phiếu của cổng đang chờ thì không được gửi lại; trả lời bằng `/approve`, web card hoặc `POST /api/slips/answer`). `/settings flows on` gọi `Projects.resumeAll()` cho mọi project đã mở ngay lúc bật (không cần restart; lúc khởi động là `openKnown`). `rememberAll()` chỉ chạy một lần mỗi orchestrator, nên bật lại flow không dựng lại bộ nhớ từ log (fact người đã xoá không quay lại). `startFeature` và `decide()` bị từ chối: cả hai ném `ValueError` với `FLOWS_OFF` (`decide` không còn trả câu đó như một ghi chú); `Orchestrator.flowsOn` cho nơi ngoài (lệnh, route, routine) hỏi trạng thái.

- `inFlight(feature_id, events)` (thuần): replay log, ghi lại mỗi việc được giao (`RunAgent` theo `(role, task_id)`, `BringUpStaging`, `Deploy`) và gạch đi khi event trả lời nó tới. Phần còn lại là việc bị cắt. Feature đang chờ cổng, `HALTED`, `DECLINED` hoặc `DEPLOYED` thì không có gì.
- `Orchestrator.resume()` giao lại đúng các việc đó, kèm ghi chú `picking up after a restart: <role>` (việc dựng staging hoặc deploy thì ghi `staging`, `deploy`). Hai coder đang chạy song song mà một người đã xong thì chỉ người bị cắt chạy lại.
- Agent được báo trong đề bài là nó bị cắt giữa chừng: session của nó dừng ở lượt hoàn tất gần nhất, còn file nó đã viết vẫn nằm trên đĩa, nên phải đọc lại trước khi làm.
- Feature đang có việc chạy trong tiến trình này thì bỏ qua, nên gọi lại không chạy trùng.
- Khi server bật (`lifespan`), mọi project đã biết (thư mục còn tồn tại) được dựng và `resume`. Lỗi của một project chỉ thành ghi chú, không chặn server.
- Không áp dụng trên server công ty: agent ở đó làm bằng tool của editor, mất theo kết nối.
- Lượt chat ở lobby bị cắt thì không chạy lại; người gõ lại.

## Hợp đồng Slack (adapter làm sau khi có token)

| Hướng | Cơ chế | Payload |
| --- | --- | --- |
| Harness → người | `chat.postMessage` vào channel của feature (`#feat-123`), Block Kit với 2 button `Approve` / `Reject` | `value = "{feature_id}|{gate}|{task_id}"` |
| Người → harness | Slack Interactivity POST `/slack/interactions` (verify signing secret) | → `Event(feature_id, APPROVED/REJECTED, {gate, task_id, reason})` |
| Reject lý do | Modal 1 ô text mở từ button Reject | `reason` |
| Ai được bấm | Map `gate → Slack user group`: spec/plan/bugs/done = quản lý chung; change = lead của `role` trong task | từ chối người ngoài nhóm |
| Thông báo | `Notify` → `chat.postMessage` text | — |

Idempotency: Slack retry cùng `trigger_id` → bỏ qua nếu `(feature, gate, task_id)` đã có APPROVED/REJECTED sau lần hỏi gần nhất.

`SlackChannel(Humans)` dùng `fetch` của Node, không thêm SDK. Endpoint nhận interaction: `node:http`, quyết khi code.

## Staging, Git MR/PR và deploy

- **Cô lập bằng git worktree & tự động mở MR/PR (2026-12-03):** Khi bản cá nhân cấu hình host GitLab/GitHub qua `/git` (`<home>/git.json`) và bật git hosting, `startFeature` snapshot `{ branch, base, remote }` vào event `REQUESTED` (nhánh `luxebots/<fid>-<run4>[-<slug>]`; `Shipping.snapshot`). Worktree riêng nằm tại `<projectDir>/worktrees/<fid>` (kèm chạy `[git] setup` trong `.luxebots/checks.toml` nếu khai báo); mọi role và check chạy trong worktree (bỏ qua `editorKit` để không sửa nhầm repo chính của VS Code), còn `Undo` vẫn dưới `<projectDir>/undo/<fid>`. Nơi một agent làm việc được quyết một lần: `Orchestrator.where` trả `Place` (`cwd`, `state` = thư mục giữ undo, `own` = có worktree riêng), `AgentRunner` nhận nó qua dep `place` và `rehold` dùng cùng hàm.
- **`setup` dở dang chạy lại (2026-12-04):** `createWorktree` ghi file dấu `<projectDir>/worktrees/<fid>.ready` chỉ khi worktree đã có và `setup` kết thúc với mã 0 (hoặc không khai `setup`). Worktree chưa có dấu (server dừng giữa `npm ci`, Stop, hay worktree của bản trước) thì chạy lại `setup` tại chỗ, không xoá thư mục (có thể đang giữ phần agent viết dở); thư mục không có `.git` thì xoá và tạo lại. Trước đó mọi thư mục có `.git` được coi là sẵn sàng, nên agent chạy trên môi trường cài dở.
- **Shell của agent trong worktree (2026-12-04):** các lệnh cấm thêm `git worktree|branch|remote|config|tag|add|rm|mv|cherry-pick|am`, `rm -*r*`, `rm -*f*`, `rmdir` (`WORKTREE_DENIED` của `repo/worktree.ts`) chỉ áp cho agent của feature chạy trong worktree (`AgentOptions.denied`). PR đầu đặt chúng vào `newSandboxPolicy` mặc định, nên developer của mọi chat cũng mất `git add`, `git branch`, `rm -f`; mặc định đã trở về như trước.
- Sau khi duyệt `DONE_GATE`, action `ShipPR` chạy `Shipping.ship`: ghi `docs/features/<fid>.md` vào worktree, commit (`commitText`: dòng đầu `feat(<fid>): <tên>`, thân là một dòng cho mỗi task) và push an toàn bằng biến môi trường `GIT_CONFIG_*` (không chạm `.git/config`, không lộ token), gọi `findOpenPR` trước `createPR` để idempotent khi restart, và retry với back-off 5/20/60s cho lỗi tạm thời. Vòng lặp `clock` của server gọi `p.orch.pollPRs()` định kỳ (mặc định 30s, hoặc ép bằng `/git poll`); khi phát hiện Owner đã merge, phát `PR_MERGED` kèm `merge_commit` → `DEPLOYING` (điểm nối sẵn cho Plan 2: Auto Deploy & Monitor) và dọn worktree + nhánh local. Lần poll lỗi được báo trong feature một lần cho mỗi lý do khác nhau, tới khi một lần poll chạy được. `/delete <fid>` từ chối feature đang ở `SHIPPING` hoặc `WAITING_MERGE`.
- Không còn `Infra`/`FakeInfra` (cổng chỉ có một adapter, lại là fake). `execute` tự phát `STAGING_READY` / `DEPLOYED` trong một job nền của feature (feature vẫn tính là đang bận tới lúc event được xử lý), đúng thứ tự như trước: staging ngay sau cổng change, deploy sau cổng done (hoặc sau `PR_MERGED`).
- App thật của repo (staging cho QA) do `AgentRunner.inApp` bật bằng `checks.serve`; deploy thật là việc của người (Plan 2 sẽ thay thân action `Deploy` ngay sau `PR_MERGED`).

## Giới hạn hiện tại

- State của feature giữ trong RAM giữa các event (`Orchestrator.features`, khoá theo số event và id event cuối của nó trong log): chỉ replay lại khi log đổi ngoài tiến trình này. Feature trả về từ `feature()` là dùng chung, chỉ đọc; `handle` bước trên một bản sao.
- Log không replay được (một event do bản cũ ghi mà `step` giờ từ chối, ví dụ plan sửa tay sai kiểu) thì `Feature.replay` halt đúng feature đó (`halted`: `its event log cannot be replayed: …`, giữ phần đã replay được), không làm hỏng danh sách feature, stats hay routine của cả project; `resume` bỏ qua feature đã halt và không gửi thông báo (trạng thái HALTED cùng lý do hiện trong danh sách).
- Lỗi tạm thời của agent được thử lại (5, 20, 60 giây), hết quota thì chờ tới giờ reset, lượt treo bị dừng sau 20 phút im lặng hoặc 3 giờ: xem "Retry và giới hạn thời gian" trong [agents.md](agents.md).
