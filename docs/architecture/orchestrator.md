# Orchestrator

Quyết định đã chốt (2026-11-05): cổng người qua **Slack**; Plan do **LLM lập, harness validate DAG**; state lưu **SQLite event log**; git hosting và MCP tools **để trống**.

## Vòng đời một feature

```mermaid
stateDiagram-v2
    [*] --> SPEC_DRAFTING: REQUESTED
    SPEC_DRAFTING --> SPEC_REVIEW: BA xong (gated)
    SPEC_DRAFTING --> PLANNING: BA xong (bypass)
    SPEC_REVIEW --> PLANNING: APPROVED spec
    SPEC_REVIEW --> SPEC_DRAFTING: REJECTED
    PLANNING --> PLAN_REVIEW: Plan xong (gated)
    PLANNING --> EXECUTING: Plan xong (bypass)
    PLAN_REVIEW --> EXECUTING: APPROVED plan
    PLAN_REVIEW --> PLANNING: REJECTED
    EXECUTING --> EXECUTING: Changeset xong → AskHuman(change) / APPROVED → dispatch task kế
    EXECUTING --> STAGING: mọi task approved
    STAGING --> QA: STAGING_READY
    QA --> SECURITY: không có finding chặn, hoặc vòng sửa không tiến triển / hết vòng
    QA --> BUG_REVIEW: có finding chặn (P0–P1, confidence ≥ 0.8)
    SECURITY --> DONE_REVIEW: không có finding chặn, hoặc không tiến triển / hết vòng
    SECURITY --> BUG_REVIEW: có finding chặn
    BUG_REVIEW --> EXECUTING: APPROVED, chỉ service finding → plan sửa theo owner
    BUG_REVIEW --> PLANNING: APPROVED, có integration finding → tech-lead lập plan sửa
    BUG_REVIEW --> QA: REJECTED → reviewer đã báo xem lại với lý do (hoặc SECURITY)
    DONE_REVIEW --> DEPLOYING: APPROVED done
    DEPLOYING --> DEPLOYED: DEPLOYED
```

Mọi state: `AGENT_FAILED` → `HALTED`; tổng `cost_usd` vượt `Limits.max_cost_usd` → `HALTED` (`cost 99.00 USD over limit 10.00`: hai số cùng hai chữ số thập phân). Event không khớp bảng → `Notify("ignored …")`, không crash.

Sơ đồ trên là flow có sẵn. Repo có thể bỏ bước (spec, qa, security) và bỏ cổng (trừ done): xem "Flow do repo khai báo" trong [harness-loop.md](harness-loop.md).

## Thành phần

| Module | Pattern | Vai trò |
| --- | --- | --- |
| `orchestrator/state.ts` | State (bảng `(State, EventKind) → handler`), Command (`Action`) | `step(feature, event) -> [Action]` thuần. `Feature.replay(events)` dựng lại state. `Feature` mang kiểu của domain (`Spec`, `Change`, `Review`, `Finding`, `Decision`, `Run`). `Event.payload` lưu là `Json`, nhưng `Payloads` khai payload của từng loại event (một khoá mỗi `EventKind`): `newEvent(fid, kind, payload)` kiểm payload lúc dựng, `payloadOf(e, kind)` đọc lại (chỗ ép kiểu duy nhất của log), nên đổi tên một khoá là lỗi biên dịch ở cả bên ghi lẫn bên đọc; định dạng lưu không đổi. Output của một event `AGENT_FINISHED` do một hàm `outputOf<T>` đọc, mọi handler dùng chung. `Action` là union có trường `kind` (`run_agent`, `ask_human`, `staging`, `deploy`, `notify`): service rẽ nhánh bằng `switch (a.kind)`. `isOpen(f)` = chưa deploy, chưa halt; `planOf(f)`, `taskOf(f, id)`, `taskIdOf(p)` và việc tra `changes` ở `changeApproved` ném lỗi có tên feature và task khi thiếu (replay một event approve cho task chưa có change không còn đẩy `undefined` vào `shipped`). `taskFiles(f, id, files)` = file của một task qua mọi lượt chạy (file đã ghi trước đó cộng `files`), vì việc làm lại chỉ ghi một phần của change. `REVIEW_STATE` đổi role reviewer thành state của nó. |
| `orchestrator/slips.ts` | — | Chữ thuần dựng từ state: phiếu cổng spec, change, bugs, done (`specText`, `changeText`, `findingsText`, `doneText`, `leftOpen`: trả `{parts, open}`, `open` là các finding còn mở), prompt của review (`reviewText`), `seenRunning`, `criterionLine`. Spec dạng cũ (criterion là chuỗi trơn, thiếu `questions`) được chuẩn hoá một lần ở `state.ts` khi spec vào feature (`onSpecDone`/`onSpecApproved`, kể cả khi replay), bằng `cleanSpec`: không bao giờ ném, nên log đã lưu không làm hỏng replay. Chuỗi trơn bị bỏ, trường thiếu thành rỗng, mục sai dạng (criterion không có `text` và `verify` hợp lệ, story không phải chuỗi, câu hỏi có options không phải chuỗi hay `recommended` ngoài options) bị bỏ. Ở biên (route `decide` của web) `specFromDict` dùng cùng luật nhưng từ chối thay vì bỏ: `ValueError("invalid spec: …")` → 400; route cũng từ chối `output` không phải object. Nên slips và record đọc thẳng kiểu `Spec`. Không đổi gì trong feature. |
| `orchestrator/store.ts` | Event sourcing | `EventStore` SQLite append-only; state = fold(events); `Links` (feature → chat). Log UI (`UiLog`) không ở đây: xem `src/uilog.ts`. |
| `orchestrator/ports.ts` | Port/Adapter | `HumanChannel` (Slack) + fake. `ask` chỉ cho cổng của feature: tin `ask` của nó mang `kind: "gate"` và `key = <gate>:<task>`, tin `decision` mang cùng `key`. Phiếu không phải cổng (`change`, `tool`) đi qua `slip` và `settle` (mặc định không làm gì), xem [lobby-and-gates.md](lobby-and-gates.md) "Phiếu chung". Luật tự qua của cổng change (`onChangeDone`) là `flow.selfPass`, dùng chung với thay đổi của chat ([harness-loop.md](harness-loop.md)). Không có cổng cho staging hay deploy: xem "Staging và deploy". |
| `orchestrator/runner.ts` | — | `AgentRunner`: một job agent. `run(fid, action, signal)` dựng đề bài (`brief(fid, action)`: undo của change bị reject, bản đồ repo, memory), chạy agent (QA chạy trong app của repo với trình duyệt, `inApp`, khoá `staging`), thử lại khi provider lỗi (5, 20, 60 giây; ghi chú `retry n/3`), chờ quota, chạy check của repo (khoá `checking`) rồi trả **event** `AGENT_FINISHED`/`AGENT_FAILED`; không tự ghi gì vào log. Output của agent giữ kiểu của nó (`FlowOutput`: spec, change, review hoặc plan) cho tới lúc thành event. `checks.toml` của repo đọc một lần cho mỗi job change (`declaredIn`: check và `[change_gate]` dùng chung một lần đọc). Đọc feature qua hàm `feature(fid)`, báo người qua `notify(fid, text)`. `sleep` của back-off là tham số dựng (test truyền bản không chờ). Test chạy nó với một `Feature` dựng tay, không replay cả flow. |
| `orchestrator/service.ts` | — | `Orchestrator.handle(event)`: lock per feature → step trên bản sao → append → thực thi Action. Event mà state machine từ chối (`step` ném, ví dụ plan sai dạng: `invalid plan`) không được ghi vào log: nếu ghi, mọi lần replay feature đó sẽ ném và feature không cứu được; lỗi đi lên cho nơi gọi (route `decide` kiểm plan và spec trước và trả 400). Spec thì `step` không bao giờ ném (`cleanSpec`, xem dòng `slips.ts`). Job agent giao cho `AgentRunner`, event nó trả về quay lại `handle`. Giữ đọc state (`feature`, `features`, trả `Readonly<Feature>`), memory feed (`remember`), file trong repo (`dropUndo`, `writeRecord`). `running(fid)` = feature còn job trong `jobs`. `settings` và `roster` bắt buộc trong options (không mặc định về `home()`); `memory`, `links` là private; `pinned` chỉ đọc; settings, roster, memory, links do `Project` (`ui/project.ts`) giữ và đưa cho `Lobby`, `Routines`, `Commands`, server. |

Luồng một event:

```mermaid
sequenceDiagram
    participant X as Slack / agent
    participant O as Orchestrator.handle
    participant S as EventStore
    participant M as step()
    X->>O: Event
    O->>S: load(feature) → replay
    O->>M: step(feature, event)
    O->>S: append(event)
    M-->>O: [RunAgent | AskHuman | BringUpStaging | Deploy | Notify]
    O->>X: RunAgent → agent chạy nền → AGENT_FINISHED/FAILED
    O->>X: AskHuman → Slack message → APPROVED/REJECTED
    O->>O: BringUpStaging/Deploy → job nền → STAGING_READY/DEPLOYED
```

## Plan và DAG

`TechLeadAgent.run` (role `tech-lead`, session riêng `(fid, tech-lead)`) trả `{"tasks": [{id, role, instruction, depends_on, files}]}`. `Plan.__post_init__` từ chối: id trùng, role ngoài `{ai-engineer, software-engineer, ui-engineer}`, dependency lạ, chu trình. Plan lỗi → `AgentError("invalid plan")` → `AGENT_FAILED` → `HALTED`, người xem log và yêu cầu lại.

`planFromDict` kiểm kiểu từng giá trị (plan do người sửa tay ở cổng plan không được tin): `tasks` phải là list, mỗi task là object, `id`/`instruction` là chuỗi, `depends_on`/`files` là list chuỗi; sai thì `ValueError` (`tasks must be a list`, `each task must be an object`, `id must be a string`, `files must be a list of strings`...), route `decide` trả 400 `invalid plan: …`.

Spec cần nhiều role coder → tech-lead hỏi consultant của các role đó trước khi chia task (Agent tool; `Roster.team()` = `TEAM` + consultant custom, chỉ đọc), tất cả trong một câu trả lời nên chạy song song, mỗi role một câu hỏi về file, contract, rủi ro; việc nhỏ của một role thì không hỏi (`personas/tech-lead/BEHAVIOR.md`, mô tả subagent "Use proactively …"). Chạy thật 2026-11-11 (haiku, spec trang đăng xuất): hỏi software-engineer 6,2–13,7 s và ui-engineer 7,1–15,2 s cùng lúc, $0.006.

`EXECUTING` dispatch task có dependency đã approved (`Plan.ready(done)`), **một task một lúc**; hai task chỉ chạy cùng lúc khi khác role, cả hai khai `files` và không trùng file nào (`PlanTask.disjoint`: cùng đường dẫn, một cái nằm trong cái kia, hoặc cùng file viết tương đối/tuyệt đối; không khai `files` = chạy một mình). Lý do: nhiều người cùng viết đưa ra quyết định ngầm mâu thuẫn (Cognition, Anthropic, superpowers); và mỗi role chỉ có một session Claude trong feature (`(fid, role)`), hai task cùng role chạy song song sẽ cùng resume nó (2026-11-11). Cổng 3 = Lead approve từng `Changeset` (thay cho merge PR vì chưa có git). `Changeset = {status: changed|no_change, summary, branch, files}`: `no_change` là kết quả hợp lệ; `files` do harness lấy từ các lần gọi tool ghi file thành công (`CoderAgent.run`), không phải danh sách agent tự khai.

Vòng sửa lỗi dùng lại cơ chế này: service finding → `Plan` gồm một task `fix{n}-{owner}` cho mỗi owner; integration finding → quay về `PLANNING` với danh sách finding, plan sửa đi qua cổng 2 (hoặc bypass) như plan thường.

## Review: finding chặn, vòng sửa, cổng done

QA và security (`ReviewAgent`, rubric review của Codex) trả `{findings: [{title, body, priority 0–3, confidence 0–1, location, kind, owner}], unverified: [...], summary}`. Harness quyết định cái nào chặn, không phải reviewer: `priority ≤ Limits.block_priority` (1) **và** `confidence ≥ Limits.block_confidence` (0.8). Finding dưới ngưỡng thành ghi chú ở cổng done; `unverified` (thứ đọc code không kết luận được) cùng các tiêu chí `verify: run|human` của spec thành danh sách "anh tự kiểm" ở cổng done.

- Có finding chặn → cổng bugs (`f.findings`, `f.findings_by` = reviewer báo). Approve = vòng sửa; Reject + lý do = chính reviewer đó xem lại với lý do.
- Sau vòng sửa, reviewer đã báo chỉ **re-review các finding cũ + diff của bản sửa** (`f.changes` của vòng sửa). QA sau vòng sửa của security chỉ kiểm bản sửa không phá tiêu chí. Reviewer lần đầu gặp feature (security sau khi QA qua) xem mọi change đã duyệt (`f.shipped`).
- **Không tiến triển** (danh sách finding chặn trùng vòng trước, so theo tiêu đề) hoặc **hết `max_fix_rounds`** → không mở vòng mới, không `HALTED`: báo một dòng, đi tiếp (QA → security → cổng done), cổng done liệt kê finding còn mở để người quyết deploy hay dừng.
- Mọi report lưu trong `f.reports` (reviewer, report) để cổng done gom ghi chú và mục cần tự kiểm qua các vòng.

## Chạy tiếp sau restart

(2026-11-17, `state.inFlight`, `Orchestrator.resume`, `server.lifespan`)

Server dừng giữa lúc agent đang chạy thì event `AGENT_FINISHED` không bao giờ tới. Trước đây feature đứng yên tới khi `/delete` chạy lại từ đầu.

Flow tắt (`/settings flows off`): `resume()` không làm gì, và `execute()` không khởi động gì (không agent, staging, deploy, cũng không phiếu cổng; chỉ `notify` đi tiếp), nên feature đang chạy lúc tắt dừng ở event vừa ghi, không tới cổng kế. Việc bị bỏ lại được giữ trong `held` (feature → danh sách action); khi bật lại, `resume()` chạy `held` trước, kể cả khi feature vẫn còn một job đang chạy (log không nói được việc đó: job đang chạy vẫn tính task là đã giao), nên việc làm lại, task kế và các phiếu cổng bị bỏ đều được gửi lại; feature có `held` thì không qua `inFlight` lần nữa (tránh chạy đôi). `held` nằm trong bộ nhớ: sau restart, `inFlight` lo phần việc (phiếu của cổng đang chờ thì không được gửi lại; trả lời bằng `/approve`, web card hoặc `POST /api/features/<id>/decide`). `/settings flows on` gọi `Projects.resumeAll()` cho mọi project đã mở ngay lúc bật (không cần restart; lúc khởi động là `openKnown`). `rememberAll()` chỉ chạy một lần mỗi orchestrator, nên bật lại flow không dựng lại bộ nhớ từ log (fact người đã xoá không quay lại). `startFeature` bị từ chối và `decide()` chỉ trả ghi chú `FLOWS_OFF`; `Orchestrator.flowsOn` cho nơi ngoài (lệnh, route, routine) hỏi trạng thái.

- `inFlight(feature_id, events)` (thuần): replay log, ghi lại mỗi việc được giao (`RunAgent` theo `(role, task_id)`, `BringUpStaging`, `Deploy`) và gạch đi khi event trả lời nó tới. Phần còn lại là việc bị cắt. Feature đang chờ cổng, `HALTED` hoặc `DEPLOYED` thì không có gì.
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

`SlackChannel(HumanChannel)` dùng `fetch` của Node, không thêm SDK. Endpoint nhận interaction: `node:http`, quyết khi code.

## Staging và deploy

- Không còn `Infra`/`FakeInfra` (cổng chỉ có một adapter, lại là fake). `execute` tự phát `STAGING_READY` / `DEPLOYED` trong một job nền của feature (feature vẫn tính là đang bận tới lúc event được xử lý), đúng thứ tự như trước: staging ngay sau cổng change, deploy ngay sau cổng done.
- App thật của repo (staging cho QA) do `AgentRunner.inApp` bật bằng `checks.serve`; deploy thật là việc của người.
- Chưa làm: bật staging bằng `docker compose` và ghi `ReleaseSet` vào payload `STAGING_READY`, deploy đúng `ReleaseSet` đã pass. Khi cần thì thêm lúc đó, đúng chỗ `execute`, không thêm cổng trước.

## Giới hạn hiện tại

- State của feature giữ trong RAM giữa các event (`Orchestrator.features`, khoá theo số event và id event cuối của nó trong log): chỉ replay lại khi log đổi ngoài tiến trình này. Feature trả về từ `feature()` là dùng chung, chỉ đọc; `handle` bước trên một bản sao.
- Log không replay được (một event do bản cũ ghi mà `step` giờ từ chối, ví dụ plan sửa tay sai kiểu) thì `Feature.replay` halt đúng feature đó (`halted`: `its event log cannot be replayed: …`, giữ phần đã replay được), không làm hỏng danh sách feature, stats hay routine của cả project; `resume` bỏ qua feature đã halt và không gửi thông báo (trạng thái HALTED cùng lý do hiện trong danh sách).
- Chưa có git: `Changeset` chỉ là mô tả; mở PR/merge là việc của adapter sau.
- Lỗi tạm thời của agent được thử lại (5, 20, 60 giây), hết quota thì chờ tới giờ reset, lượt treo bị dừng sau 20 phút im lặng hoặc 3 giờ: xem "Retry và giới hạn thời gian" trong [agents.md](agents.md).
