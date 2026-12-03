# Lobby và cổng duyệt

Flow có cổng từ chat, hộp chọn cổng, sự kiện có cấu trúc, lệnh vòng đời.
Quay lại [core.md](core.md).
Sơ đồ: [chat-turn](../diagrams/chat-turn.html), [slips](../diagrams/slips.html), [channels](../diagrams/channels.html).

## Flow có cổng từ chat

(2026-11-11, `lobby._say/decide`, `orchestrator.waitingGates`, `Orchestrator.decide`):
router đặt `flow`.

> Flow tắt (`/settings flows off`, mặc định): `classify` nhận thêm `flows`; tắt thì `start` và `decide` đều về developer, và router không được đưa danh sách feature (`waiting`/`open` rỗng), nhưng vẫn chọn model, effort và phòng ban. `/flow` và `/delete` trả lời rằng flow đang tắt và cách bật; `/approve`, `/reject`, `/retro`, `/stats` không bị ẩn: `/approve` và `/reject` trả lời phiếu `tool` và `change` của chat qua phễu chung (không cần flow), `/approve` trơn khi chat không có phiếu nào thì in cách dùng, và `/approve <fid>` hay `/reject <fid> …` cho một cổng nhận câu `FLOWS_OFF` ("the feature flow is off: turn it on with /settings flows on"). Mọi đường trả lời phiếu (lobby, lệnh, nút chat app, hộp chọn VS Code, `POST /api/slips/answer`) đều qua phễu `answer` của `ui/slips.ts`; riêng cổng đi tiếp vào `Orchestrator.decide`, chốt duy nhất của cổng: khi flow tắt nó ném `FLOWS_OFF` (không còn trả câu đó như một ghi chú), phễu đổi thành 409.

- `start` = việc IT lớn cần spec + plan (tính năng mới, nhiều thành phần/file, API hay màn hình mới) → `orch.startFeature` với model/effort của lượt, chat nhận `feature <fid> started: …`.
- `decide` = tin trả lời một cổng: router thấy danh sách `fid (gate <g>[ (task t)]: <request>)` của chat và chỉ **đề xuất** (`feature_id` của feature đó, `approved`, `reason`).
- Lobby chỉ thực thi khi chat có **đúng một** cổng đang chờ, hoặc tin nêu rõ id feature; còn lại hỏi "Which gate?" kèm danh sách, không bao giờ duyệt theo đoán.
- Lệnh rõ ràng luôn chạy: `/approve [<id>]` (bỏ id = phiếu tool của chat, rồi phiếu change, rồi cổng duy nhất của chat) và `/reject [<id>] <cần sửa gì>` (`featureCommands` trong `ui/commands/features.ts`, không qua router; xem "Phiếu chung (ask)").

`Lobby.turn` chọn nhánh bằng `switch` trên `Destination` có nhánh `default` kiểu `never`: thêm một đích mới mà quên `case` thì lỗi lúc biên dịch, tin không bị bỏ rơi. `classify` là hàm thuần, chung kiểu cho "desk" (nó chỉ chuyển nó đi), nên test không cần hộp thư. Lượt của developer tách `remembering` (công cụ và đoạn nhắc từ memory) và `gate` (checks của repo thành `before_stop`) khỏi `developerTurn`.

Mọi cách duyệt (web card, lời, lệnh, hộp chọn VS Code) đi qua `Orchestrator.decide`:

- kiểm tra cổng còn chờ (web card nhận 409 nếu không),
- ghi chat + nơi gửi vào `Links`,
- trả câu "spec approved"/"plan rejected: …".

Trong chat VS Code mỗi agent của feature chỉ còn `` `[/] role fid` `` và `` `[+] role fid - N tools - $ - thời gian` `` (`[-]` khi lỗi; `Lines.featureAgent`), rồi phiếu cổng.

## Hộp chọn cổng

(2026-11-11):

- web: phiếu ở đầu pane Chat là danh sách 2 mục Approve / Reject (chuột, hoặc ↑↓ + Enter; Reject mở ô "cần sửa gì", Esc lùi), giữ details và sửa spec/plan; palette có `/approve`, `/reject` mở danh sách feature đang chờ.
- VS Code Agent mode: khi Copilot mời tool `vscode_askQuestions`, phiếu cổng được gửi ra như một lời gọi tool đó (`slipQuestion` của `ui/editor/picker.ts`: các câu hỏi mở của spec nếu có, đọc qua `SpecData` của `core/wire.ts`, rồi Approve/Reject với `allowFreeformInput: false`)
  và VS Code hiện hộp chọn của chính nó; kết quả quay về theo `tool_call_id` (`EditorTurn.slips` → `answerSlips`/`answerSlip`, đọc bằng `asPicked`/`answered` cũng của `ui/editor/picker.ts`: câu trả lời hỏng hay thiếu `selected`/`freeText` thì phiếu còn chờ). Tiêu đề ô "cần sửa gì" của một cổng là `<feature> · <gate>[:<task>] · what to change`.
- Approve duyệt ngay.
- Reject gửi thêm một hộp chỉ có ô nhập "cần sửa gì" (`ask["rejecting"]`, giống web): có chữ thì reject kèm lý do đó, bỏ qua thì quay lại Approve/Reject như Esc trên web.
- Chỉ một lựa chọn được bấm mới duyệt; bỏ qua (hoặc auto-reply/Autopilot, chỉ trả free text) thì cổng vẫn chờ và chat nhắc lệnh.
- Không có tool đó (Ask mode, phiên bản khác) thì phiếu kết bằng gợi ý `/approve <fid>` · `/reject <fid> …`.
- Phiếu `change` và `tool` của chat cũng ra hộp chọn (lựa chọn theo `kind`, trả lời theo `key` qua phễu): xem "Phiếu trong hộp chọn của VS Code" trong [vscode.md](vscode.md) và "Phiếu theo `kind`" trong [chat-apps.md](chat-apps.md).

## Gate popup

Phiếu đang chờ (cổng của feature, kể cả cổng change, và `change` hay `tool` của chat) ghim ở đầu pane Chat, bất kể chat đang mở (App lấy danh sách từ `GET /api/slips`, rồi theo tin `ask` và `decision` của luồng SSE; không còn tải log của từng feature).

- `.gate-dock`: 1 dòng id·gate·tên, danh sách Approve / Reject chọn bằng chuột hoặc ↑↓ + Enter; Reject hỏi cần sửa gì; "details" mở text và Edit.
- Trong transcript, phiếu chỉ là lịch sử (không nút).
- Reject ở cổng 5 (`done_gate`) -> feature kết thúc `declined` (không phải `halted`; `halted` chỉ là có gì đó hỏng), ghi chú `DECLINED at the done gate: <lý do>`. Approve thì ghi chú nói feature xong và việc deploy là của người (harness không deploy gì).
- Cổng done và cổng bugs có ảnh QA chụp trên app đang chạy (`data.shots`, 2026-11-16): một dải ảnh thu nhỏ dưới text, bấm mở ảnh đầy đủ;
  ảnh là chứng của tiêu chí nào thì ghi tiêu chí đó bên dưới. Xem "QA thử trên app đang chạy" trong [harness-loop.md](harness-loop.md).
- Nút Edit chỉ có ở cổng spec và plan.

## Sửa spec/plan tại cổng

`AskHuman.data` mang object; card có nút `edit` (JSON).
Approve gửi `output` → `onSpecApproved`/`onPlanApproved` thay bản của agent (plan được validate ở server, 400 nếu sai). Không còn route `POST /api/features/<id>/decide`: cổng được trả lời qua `POST /api/slips/answer`, và key có tên cổng sai thì nhận 409 `nothing waits at <key> …`.

## Sự kiện có cấu trúc, không đọc chữ

(2026-11-11):
không lớp nào suy trạng thái từ câu chữ.

- `OrchestratorOptions.onState` (`buildProject` truyền lúc dựng; gọi sau mỗi event) đẩy `{type:"state", state, cost_usd, chat}` và, khi người trả lời cổng, `{type:"decision", key, gate, task_id, approved}` (không lưu log).
- `GET /api/features` có `waiting {gate, task_id}` và `chat`.
- Chat VS Code theo feature qua `state.chat` (thay regex `feature <fid>` trên note), lượt kết thúc khi không còn agent nào của feature đang chạy (`Orchestrator.running`, đếm job) thay vì đoán "HALTED"/"deployed" trong text.
- Từ CLI:
  - Agent chạy nền nhận biết bằng `tool_use_result.isAsync` → `tool_result.input = {async: true}` (thay "Async agent launched…");
  - tool lỗi (`ToolResultBlock.is_error`) → `tool_result.input.is_error`;
  - kết quả `StructuredOutput` ẩn theo id call (thay "Structured output provided");
  - mảnh JSON tham số tool gắn `input = {json: true}` (thay cờ đoán ranh giới khối).
- Nguồn chat (`web`/`vscode`) lấy từ `chatSource()` một chỗ.
- Một endpoint log cho mọi kênh: `GET /api/log?channel=`.
- Văn phòng 3D đóng cổng theo `decision`, đóng hết theo `state=halted`/`declined`/`reset`.

## Tin gõ từ chat web: gửi, follow-up, Stop

(2026-11-24; `src/ui/routes/chat.ts`, `src/chat/queue.ts`, `core/wire.ts` `QueueView`/`QueuedMsg`/`StopBody`; test `tests/chat_ui.test.ts`, `tests/queue.test.ts`.)

| Route | Làm gì |
|---|---|
| `POST /api/lobby` | một tin gõ: lệnh `/` đi tới harness, còn lại tới lobby. Cần chữ hoặc ảnh (cả hai rỗng thì 400 `a message needs text or an image`); lệnh `/` kèm ảnh thì 400. `kind: "steer"` (mặc định) vào lượt đang chạy hay thành lượt mới và cho hàng đợi của chat chạy lại; `kind: "follow_up"` vào hàng đợi của server (trả `{ok: true}`: chạy ngay khi chat rảnh) |
| `POST /api/lobby/stop {chat}` | dừng chat, trả `{stopped, back, follow_ups}`: `back` là steer chưa được đọc, `follow_ups` là cả hàng đợi follow-up (rút trước, để tin `stopped` thấy hàng đợi trống); cả hai kèm ảnh (`{id, text, images}`) |
| `GET /api/queues` | `Record<chat, QueueView>`: hàng đợi của mọi chat có thẻ (`cards`: id, chữ, số ảnh; `paused`: `stopped` · `failed` · `restart` · null) |
| `POST /api/queue/next {chat}` | Send next: hàng đợi chạy lại; chat rảnh thì thẻ đầu đi ngay, không thì sau lượt đang chạy |
| `POST /api/queue/take {chat, id}` | lấy nguyên một thẻ ra khỏi hàng đợi (Edit, Delete, Alt+Up, Steer now): `{item}` hoặc `{item: null}` khi thẻ đã được gửi hay lấy rồi |

- Hàng đợi là của server, một phần của project (`<project>/queue.json`, lưu sau mỗi thay đổi), nên mọi tab thấy cùng thẻ (tin SSE `queue`, live, không ghi log; `GET /api/queues` lúc tải).
- Mỗi lượt của chat kết thúc `done` thì gửi đúng một thẻ, kể cả khi không có tab nào mở. Dòng `human` của thẻ ghi lúc server gửi nó, không lúc xếp hàng.
- Lượt kết thúc `stopped` hay `failed` thì hàng đợi dừng; sau khi khởi động lại server thẻ còn trong `queue.json` chờ Send next (`restart`: lượt đang chạy trước đó không còn).
- Tin chỉ có ảnh không qua router (xem "Router" trong [agents.md](agents.md)); tiêu đề chat là dòng đầu có chữ, không có thì `N image(s)`.

## Phiếu chung (ask)

(2026-11-23; `core/wire.ts` `SlipKind`/`SlipMsg`, `Humans.slip/settle`, `ui/slips.ts`, `ui/routes/slips.ts`, `Lobby.slips/kindOf/asking/answerSlip`, `ui/commands/features.ts`; test `tests/slips.test.ts`.)

Một phiếu là `(kênh, key)`: kênh (`channel`) là feature id hoặc chat id, `key` là thứ câu trả lời nhắm tới, duy nhất trong kênh và luôn mở đầu bằng kind của nó. Phiếu không còn gắn với feature (`feature_id` chỉ còn chỉ một feature thật).

| `kind` | Ai tạo | `key` | Ai trả lời | Log |
|---|---|---|---|---|
| `gate` | máy trạng thái (`ask_human` → `Humans.ask`) | `gate:<gate>:<task_id hoặc rỗng>` (`flow.gateKey`, đọc lại bằng `gateOfKey`) | `Orchestrator.decide`, chỉ khi quy trình bật | có |
| `change` | lượt developer để lại thay đổi chưa duyệt (`Changes`, xem [harness-loop.md](harness-loop.md)) | `change:<id>` | `Changes.answer` qua `Lobby.answerSlip` | có |
| `tool` | `canUseTool` của developer, qua `Approvals` (xem "Duyệt tool trước khi chạy" trong [agents.md](agents.md)); từ 2026-12-03 cũng là lệnh kiểm cuối lượt (tên `checks`), `WebFetch` tới địa chỉ chưa ai đưa, và `remember`/`forget`/`save_skill` của chat đã đọc web | `tool:<id>` | `Approvals.answer` qua `Lobby.answerSlip` | không: sống trong RAM tới khi trả lời, Stop hay khởi động lại |

- **Wire:** tin `ask` (`SlipMsg`) có `kind`, `key`; phiếu của chat có `gate: null` và `task_id: null`; tin `decision` có `key` và `kind` (và `withdrawn: true` khi phiếu biến mất mà không ai trả lời, `approved` là false). Log cũ vẫn đọc được: dòng có `feature_id` đọc là `channel`, thiếu `kind` đọc là `gate`, key kiểu cũ `<gate>:<task>` được dựng lại thành `gate:<gate>:<task>` (`UiLog.row`). Vì key mở đầu bằng kind, `change:<id>` của chat không thể bị nhầm với cổng change của feature (`gate:change:<task>`).
- **`Humans`:** `ask` giữ cho cổng; thêm `slip(chat, kind, key, text, data)` và `settle(chat, key, approved | null)`, mặc định không làm gì. `Channels` đẩy `ask` (phiếu `tool` là tin sống, không ghi log) và `decision`.
- **Phễu trả lời duy nhất:** `answer(project, kênh, key, {approved, reason?, output?, scope?, chat?, kit?})` ở `ui/slips.ts`. Phiếu mà lobby đang giữ (`Lobby.kindOf`) đi vào `Lobby.answerSlip`; còn lại đọc `key` là `gate:<gate>:<task>` và đi vào `orch.decide` (ngoài ra `output` của spec/plan được kiểm, 400 nếu sai). Trả `{note}` hoặc `{error, status}` (`AnswerResult`): 409 khi không còn chờ hay quy trình tắt (`FLOWS_OFF`), 400 khi câu trả lời sai. Hai nơi trả lời cùng phiếu: người đầu thắng, người sau nhận "nothing waits". `chatOf(p, kênh)` và `chatSlips(p, chat)` cùng file nói phiếu thuộc chat nào (một chỗ cho mọi nơi nghe); `outcomeText` là câu chat nhận về câu trả lời của mình.
- **Route:** `GET /api/slips` → `{slips: SlipMsg[]}`: phiếu của lobby, và các cổng của feature đang chờ khi quy trình bật (đọc lại phiếu gần nhất từ log: `UiLog.lastSlip`). `POST /api/slips/answer` `{channel, key, approved, reason?, output?, scope?}` → `{note}` hoặc 409/400. Không còn route `decide` riêng cho cổng.
- **`/approve [<id>]` và `/reject [<id>] <lý do>`** qua phễu. Không kèm id: phiếu tool của chat, rồi phiếu change của chat, rồi cổng duy nhất đang chờ của feature thuộc chat. Chỉ `/reject` đọc từ đầu tiên không phải id feature hay key của phiếu trong chat là lý do, khi chat có thứ để trả lời (`/reject làm nhỏ hơn`). `/approve <từ>` luôn đọc từ là id: gõ nhầm id nhận "not waiting at a gate" (không duyệt nhầm cổng duy nhất); khi chat đang có phiếu thì nhận "nothing named <từ>; `/approve` alone answers change:N", dù công tắc quy trình đang bật hay tắt. Id feature vẫn như cũ.
- Phiếu change bị rút (`settle(null)`) khi lượt mới của chat bắt đầu và dựng lại khi lượt đó kết thúc; một câu trả lời đến giữa chừng nhận "không còn chờ". `Channels.slip` luôn đẩy cho các nơi đang nghe (chúng thay phiếu theo `key`) nhưng chỉ ghi log khi chữ hoặc `data` khác ask gần nhất cùng `key`: log không giữ nhiều bản của một phiếu.

## Ai gõ: chủ, member, guest

(2026-12-03; `SayOptions.seat` của `chat/lobby.ts`, `Lobby.modeOf`, `AgentOptions.seat`; test `tests/lobby_seats.test.ts`.)

Tin gõ ở web UI, chat terminal và VS Code là của chủ (`seat` không có). App chat đặt `seat` cho người không phải chủ: `member` (người được Allow) và `guest` (người lạ trong kênh hỗ trợ của server Discord); xem [chat-apps.md](chat-apps.md). Lobby chỉ tin `seat`, không đọc tên người trong chữ.

| | chủ | member | guest |
|---|---|---|---|
| chế độ duyệt | `/settings approval` (ít nhất `exec` khi repo chưa được tin) | ít nhất `exec`: lệnh, subagent và lệnh kiểm chờ chủ | chỉ đọc (kit `GUEST`), không có gì để duyệt |
| đọc file | cả máy trừ home của luxebots | trong repo | trong repo, trừ file bí mật và `.git/` |
| `CLAUDE.md`, `.claude/`, skill của repo | có, khi repo được tin | như chủ | không (`trusted: false`) |
| ghi chú auto memory | đọc và ghi (không ghi sau khi chat đọc web) | không | không |
| `remember`, `forget`, `save_skill` | có | không (chỉ `recall`) | không |
| web | `WebSearch`, `WebFetch` | như chủ, `WebFetch` hỏi chủ từ trang đầu | `WebSearch` |
| model, ngân sách | theo `/settings` | theo `/settings` | haiku, effort `low`, 20 lượt gọi, $0,50 |
| thay đổi để lại | tự qua nếu repo cho (`selfPass`) | luôn thành phiếu cho chủ | không ghi được |

- Mỗi ghế có hội thoại riêng trong cùng một chat: khoá session là `<session>.<seat>` (`developer.member`, `developer.guest`). Lượt của chủ không bao giờ resume hội thoại do người khác viết, nên chữ một guest để lại không được đọc lại với quyền của chủ.
- Lời của member và guest được ghi log kèm `seat` (`ChannelMsg` `human`), và `UiLog.said` bỏ qua chúng: một fact `said` chỉ trích được lời chủ, và địa chỉ một người khác gõ không mở được `WebFetch` không hỏi.
- Phiếu của lượt member (lệnh, lệnh kiểm, thay đổi) hiện ở chat đó trong web UI, nơi chỉ chủ trả lời; trong app chat nút của phiếu chỉ nhận chủ.

## Memory trên phiếu cổng

Agent trong flow ghi fact và xin thôi đúng fact cũ, nhưng mọi thứ đó chờ cổng của task (xem [agents.md](agents.md)). Khi hỏi người, `execute` nối vào text của phiếu mục `Memory (kept if you approve):` (`HarnessMemory.pendingText`): dòng `+ #41 project: <text> (about <names>; <source>)` cho mỗi fact chờ, dòng `- #18 "<text>": <why>` cho mỗi lời xin thôi (`why` đã chứa `replaced by #n`). Fact và lời xin không thuộc task nào đi theo cổng kế tiếp của feature, loại nào cũng được.

Khi cổng được trả lời, `Orchestrator.remember` gọi `HarnessMemory.settle` cho từng quyết định mới (theo feature và task của cổng):

- **Approve của người:** fact chờ thành `kept` và `confirmed`; lời xin thôi được thực hiện (fact cũ `retired`, fact thay thế `confirmed`).
- **Reject:** fact chờ bị xoá (cả `about` và chỉ mục tìm); lời xin thôi bị huỷ.
- **Cổng tự qua** (checks xanh, hoặc cổng mà flow không giữ cho người, `by = flow`; tức `by` khác `human`): fact chờ thành `kept` nhưng chưa `confirmed`; lời xin thôi không được thực hiện mà chuyển thành chờ người (`feature = ""`), vì không ai đã đọc nó.
- **Lời xin chờ người:** hiện ở `/memory` (dòng `waiting:`). `/memory forget <id>` thực hiện, `/memory keep <id>` huỷ (fact vẫn sống).

## Vòng đời

(`ui/commands/`):

- `/clear` (lobby: xoá lịch sử + session lead, cost không có),
- `/new` (session lead mới, giữ lịch sử),
- `/compact` (gửi `/compact` vào session lead — Claude Code nén context, id giữ),
- `/delete <fid>` (xoá events + log + session của feature, chạy lại tại chỗ từ request gốc, cost từ 0),
- `/flow [<tên> <yêu cầu>]` (liệt kê flow của repo, hoặc mở feature theo một flow; xem [harness-loop.md](harness-loop.md)),
- `/stats` (bảng điểm của project).

Server đẩy `{"type":"reset","channel"}` để UI bỏ transcript cache.
`/reset <role>` và chat-với-role đã bỏ.

### Lệnh theo mảng

`Commands` (`ui/commands/index.ts`) được dựng một lần cho mỗi project (`buildProject` → `p.commands`), từ các mảng `Part`, mỗi mảng chỉ nhận đúng cộng tác viên của nó:

| Mảng | Lệnh | Nhận |
|---|---|---|
| `authCommands` | `/login` `/code` `/status` `/logout` | `auth` |
| `setupCommands` | `/settings` `/agents` `/trust` | `settings`, `roster`, `flowsOn`, `trust` (xem "Tin repo" trong [harness-loop.md](harness-loop.md)) |
| `contextCommands` | `/clear` `/new` `/compact` `/steer` | `context`, `reset`, `steer` (kiểu `SteerFn` của `ui/commands/session.ts`; `commandsOf` của `ui/project.ts` dựng nó từ `steer()`); `/new`, `/clear`, `/compact` cũng chạm session của phòng ban custom và của bàn thư (inbox) dùng trong chat đó (giữ là `department:<tên>` trong chat, không còn kênh riêng dưới role tech-lead) |
| `featureCommands` | `/approve` `/reject` `/flow` `/delete` | `orch`, `lobby` (phễu của phiếu), `context`, `reset` |
| `inboxCommands` | `/inbox` | `inbox` (null: app không có phần này), tên các app |
| `gitCommands` | `/git` | `git` (`GitConfig`; null: app không có phần này, tức server công ty và app nhẹ của chat terminal), `orch` (`features`, `pollPRs`, `retryShip`), `repo` (null: server công ty; để đọc remote và `[git] remote` của repo) |
| `routineCommands` | `/routine` | `routines` (null: app không có phần này) |
| `retroCommands` | `/retro` `/stats` `/learn` | `orch`, `retro`, `changes`, `memory`, `develop` |
| `memoryCommands` | `/search` `/memory` | `log`, `memory`, `repo` (null: server công ty), tên các app |
| `appCommands` | `/<tên app>` | map `apps` |

- Mảng nhận null thì mọi lệnh của nó trả `unavailable(lệnh)` ("… is not available in this app": app dựng không có phần đó, kể cả app riêng của chat terminal).
- Mỗi lần gọi mang `Call = { chat, kit, admin, via, say?, signal? }`: `via` là `"web"`, `"editor"` hay `"app"` (nơi gõ lệnh); `say` trả lời ở nơi khác chat (các tab Settings thu câu trả lời); `signal` làm lệnh nhờ developer một lượt (`/learn`, `/retro apply`, và `/steer` khi không có lượt nào nhận tin) đợi lượt đó và dừng nó khi bị huỷ (`develop(chat, text, kit, signal?)` và `steering(…)` của `buildProject`, cùng dùng `watch`). `steer(p, chat, text)` của `ui/project.ts` trả `{told: true}` (tin đã vào lượt đang chạy) hoặc `{told: false, turn}` (handle của lượt nó mở), và khi mở lượt thì chạy lại hàng đợi follow-up đang dừng, nên `/steer` làm đúng như tin gõ ở web. Chat app không qua `Commands` cho `/steer <text>` và cho tin thường: `ChatBridge.slash`/`speak` gọi `steer()` (tin có ảnh cũng vào lượt đang chạy như chữ), nên `out.turn` được đặt và Stop thấy lượt đó.
- `Commands.run` giữ chính sách chung ở một chỗ: `/logout` và lệnh của app bị từ chối khi `via` là `"app"` và tin gõ trong chat của một app (`appBarred(lệnh, tên các app)` của `ui/commands/table.ts`; bí mật là luật khác, `secretRefusal(tin, via)`, mỗi đường vào hỏi lấy), `ADMIN` cho admin, lệnh lạ in `HELP`, và khối bắt lỗi ("`<lệnh> failed: …`"). Một lệnh chỉ có trong một mảng (trùng thì `Commands` ném lỗi lúc dựng).
- **`/git` gõ ở đâu** (2026-12-03): chỉ ở bản cá nhân; `commandsOf` đưa `null` cho `git` và `repo` khi project là của server công ty, nên `/git` ở đó và ở app nhẹ trả `/git is not available in this app` (và `GET`/`POST /api/git` trả 404). Token là bí mật không đi qua chat app hay VS Code: `secretRefusal(tin, via)` từ chối mọi tin có `via` khác `"web"` khi tin chứa tiền tố token của GitLab hay GitHub (`glpat-`, `gldt-`, `glrt-`, `gloas-`, `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`) hoặc là `/git gitlab …` hay `/git github …`, với câu `git tokens go in the web UI (Settings › Connections)`. Các nhánh con còn lại (`/git`, `on`, `off`, `interval`, `poll`, `retry`, `disconnect`) không mang bí mật nên gõ ở đâu cũng được. Web UI và chat terminal (cùng đi qua `POST /api/lobby`) là `via: "web"`; thẻ Git Hosting đi qua `POST /api/git`, cũng `via: "web"`. `/git retry` và `/git poll` làm việc với feature nên chỉ có tác dụng khi quy trình feature bật (`FLOWS_OFF` nếu tắt; `/git poll` im lặng báo `git poll: 0 update(s)`).
- `ui/commands/table.ts` vẫn là bảng duy nhất sau `/help` và palette: `COMMANDS`, `HELP`, `APP_ARGS`, `appRows`, `ADMIN`, `secretRefusal`, `appBarred`. Test `tests/commands.test.ts` giữ hai chiều: hợp khoá của mọi mảng phủ đủ mọi tên của `COMMANDS` và không có tên nào ngoài bảng; nó cũng kiểm câu trả lời của `/settings` (vai lạ, effort sai, codex chỉ đọc), `/new`, `/compact`, `/delete`, `/agents copy` và `/memory` theo việc có đồ thị và repo hay không.
