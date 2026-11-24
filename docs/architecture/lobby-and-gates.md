# Lobby và cổng duyệt

Flow có cổng từ chat, hộp chọn cổng, sự kiện có cấu trúc, lệnh vòng đời.
Quay lại [core.md](core.md).

## Flow có cổng từ chat

(2026-11-11, `lobby._say/decide`, `orchestrator.waitingGates`, `Orchestrator.decide`):
router đặt `flow`.

> Flow tắt (`/settings flows off`, mặc định): `classify` nhận thêm `flows`; tắt thì `start` và `decide` đều về developer, và router không được đưa danh sách feature (`waiting`/`open` rỗng), nhưng vẫn chọn model, effort và phòng ban. `/flow` và `/delete` trả lời rằng flow đang tắt và cách bật; `/approve`, `/reject`, `/retro`, `/stats` không bị ẩn: `/approve` và `/reject` trả lời phiếu `tool` và `change` của chat qua phễu chung (không cần flow), `/approve` trơn khi chat không có phiếu nào thì in cách dùng, và `/approve <fid>` hay `/reject <fid> …` cho một cổng nhận ghi chú flow tắt. Mọi đường trả lời phiếu (lobby, lệnh, nút chat app, hộp chọn VS Code, `POST /api/asks/answer`) đều qua phễu `answer` của `ui/asks.ts`; riêng cổng đi tiếp vào `Orchestrator.decide` (và `POST /api/features/<id>/decide` → 409), chốt duy nhất của cổng.

- `start` = việc IT lớn cần spec + plan (tính năng mới, nhiều thành phần/file, API hay màn hình mới) → `orch.start_feature` với model/effort của lượt, chat nhận `feature <fid> started: …`.
- `decide` = tin trả lời một cổng: router thấy danh sách `fid (gate <g>[ (task t)]: <request>)` của chat và chỉ **đề xuất** (`feature_id`, `approved`, `reason`).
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
- VS Code Agent mode: khi Copilot mời tool `vscode_askQuestions`, phiếu cổng được gửi ra như một lời gọi tool đó (`gateQuestion` của `ui/editor_gates.ts`: các câu hỏi mở của spec nếu có, đọc qua `SpecData` của `wire.ts`, rồi Approve/Reject với `allowFreeformInput: false`)
  và VS Code hiện hộp chọn của chính nó; kết quả quay về theo `tool_call_id` (`EditorTurn.gates` → `gateAnswer`, đọc bằng `asPicked`/`answered` cũng của `editor_gates.ts`: câu trả lời hỏng hay thiếu `selected`/`freeText` thì phiếu còn chờ).
- Approve duyệt ngay.
- Reject gửi thêm một hộp chỉ có ô nhập "cần sửa gì" (`ask["rejecting"]`, giống web): có chữ thì reject kèm lý do đó, bỏ qua thì quay lại Approve/Reject như Esc trên web.
- Chỉ một lựa chọn được bấm mới duyệt; bỏ qua (hoặc auto-reply/Autopilot, chỉ trả free text) thì cổng vẫn chờ và chat nhắc lệnh.
- Không có tool đó (Ask mode, phiên bản khác) thì phiếu kết bằng gợi ý `/approve <fid>` · `/reject <fid> …`.
- Phiếu `change` và `tool` của chat cũng ra hộp chọn (lựa chọn theo `kind`, trả lời theo `key` qua phễu): xem "Phiếu trong hộp chọn của VS Code" trong [vscode.md](vscode.md) và "Phiếu theo `kind`" trong [chat-apps.md](chat-apps.md).

## Gate popup

Phiếu đang chờ (cổng của feature, kể cả cổng change, và `change` hay `tool` của chat) ghim ở đầu pane Chat, bất kể chat đang mở (App lấy danh sách từ `GET /api/asks`, rồi theo tin `ask` và `decision` của luồng SSE; không còn tải log của từng feature).

- `.gate-dock`: 1 dòng id·gate·tên, danh sách Approve / Reject chọn bằng chuột hoặc ↑↓ + Enter; Reject hỏi cần sửa gì; "details" mở text và Edit.
- Trong transcript, phiếu chỉ là lịch sử (không nút).
- Reject ở cổng 5 (`done_review`) -> `HALTED` "deploy declined".
- Cổng done và cổng bugs có ảnh QA chụp trên app đang chạy (`data.shots`, 2026-11-16): một dải ảnh thu nhỏ dưới text, bấm mở ảnh đầy đủ;
  ảnh là chứng của tiêu chí nào thì ghi tiêu chí đó bên dưới. Xem "QA thử trên app đang chạy" trong [harness-loop.md](harness-loop.md).
- Nút Edit chỉ có ở cổng spec và plan.

## Sửa spec/plan tại cổng

`AskHuman.data` mang object; card có nút `edit` (JSON).
Approve gửi `output` → `onSpecApproved`/`onPlanApproved` thay bản của agent (plan được validate ở server, 400 nếu sai). `gate` thiếu hoặc không phải tên cổng trong body của `POST /api/features/<id>/decide` cũng là 400 (`invalid gate: …`), không còn 500.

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
- Văn phòng 3D đóng cổng theo `decision`, đóng hết theo `state=halted`/`reset`.

## Tin gõ từ chat web: gửi, follow-up, Stop

(2026-11-24; `src/ui/routes/chat.ts`, `src/queue.ts`, `wire.ts` `QueueView`/`QueuedMsg`/`StopBody`; test `tests/chat_ui.server.test.ts`, `tests/queue.test.ts`.)

| Route | Làm gì |
|---|---|
| `POST /api/lobby` | một tin gõ: lệnh `/` đi tới harness, còn lại tới lobby. Cần chữ hoặc ảnh (cả hai rỗng thì 400 `a message needs text or an image`); lệnh `/` kèm ảnh thì 400. `kind: "steer"` (mặc định) vào lượt đang chạy hay thành lượt mới và cho hàng đợi của chat chạy lại; `kind: "follow_up"` vào hàng đợi của server (trả `{ok: true}`: chạy ngay khi chat rảnh) |
| `POST /api/lobby/stop {chat}` | dừng chat, trả `{stopped, back, follow}`: `back` là steer chưa được đọc, `follow` là cả hàng đợi follow-up (rút trước, để tin `stopped` thấy hàng đợi trống); cả hai kèm ảnh (`{id, text, images}`) |
| `GET /api/queues` | `Record<chat, QueueView>`: hàng đợi của mọi chat có thẻ (`follow`: id, chữ, số ảnh; `paused`: `stopped` · `failed` · `restart` · null) |
| `POST /api/queue/next {chat}` | Send next: hàng đợi chạy lại; chat rảnh thì thẻ đầu đi ngay, không thì sau lượt đang chạy |
| `POST /api/queue/take {chat, id}` | lấy nguyên một thẻ ra khỏi hàng đợi (Edit, Delete, Alt+Up, Steer now): `{item}` hoặc `{item: null}` khi thẻ đã được gửi hay lấy rồi |

- Hàng đợi là của server, một phần của project (`<project>/queue.json`, lưu sau mỗi thay đổi), nên mọi tab thấy cùng thẻ (tin SSE `queue`, live, không ghi log; `GET /api/queues` lúc tải).
- Mỗi lượt của chat kết thúc `done` thì gửi đúng một thẻ, kể cả khi không có tab nào mở. Dòng `human` của thẻ ghi lúc server gửi nó, không lúc xếp hàng.
- Lượt kết thúc `stopped` hay `failed` thì hàng đợi dừng; sau khi khởi động lại server thẻ còn trong `queue.json` chờ Send next (`restart`: lượt đang chạy trước đó không còn).
- Tin chỉ có ảnh không qua router (xem "Router" trong [agents.md](agents.md)); tiêu đề chat là dòng đầu có chữ, không có thì `N image(s)`.

## Phiếu chung (ask)

(2026-11-23; `wire.ts` `AskKind`, `HumanChannel.slip/settle`, `ui/asks.ts`, `ui/routes/asks.ts`, `Lobby.asks/kindOf/asking/answerSlip`, `ui/commands/features.ts`; test `tests/asks.test.ts`.)

Một phiếu là `(kênh, key)`: kênh là feature id hoặc chat id (như quy ước `feature_id` của tin), `key` là thứ câu trả lời nhắm tới, duy nhất trong kênh. Phiếu không còn gắn với feature.

| `kind` | Ai tạo | `key` | Ai trả lời | Log |
|---|---|---|---|---|
| `gate` | máy trạng thái (`ask_human` → `HumanChannel.ask`) | `<gate>:<task_id hoặc rỗng>` (`flow.gateKey`) | `Orchestrator.decide`, chỉ khi quy trình bật | có |
| `change` | lượt developer để lại thay đổi chưa duyệt (`Changes`, xem [harness-loop.md](harness-loop.md)) | `change:<id>` | `Changes.answer` qua `Lobby.answerSlip` | có |
| `tool` | `canUseTool` của developer, qua `Approvals` (xem "Duyệt tool trước khi chạy" trong [agents.md](agents.md)) | `tool:<id>` | `Approvals.answer` qua `Lobby.answerSlip` | không: sống trong RAM tới khi trả lời, Stop hay khởi động lại |

- **Wire:** tin `ask` có `kind`, `key`; tin `decision` có `key` (và `withdrawn: true` khi phiếu biến mất mà không ai trả lời, `approved` là false). Log cũ thiếu `kind` đọc là `gate`, thiếu `key` dựng từ `gate` và `task_id` (`UiLog.row`). Gate `change` của feature (`change:<task>`) và phiếu change của chat (`change:<id>`) trùng dạng nhưng khác kênh.
- **`HumanChannel`:** `ask` giữ cho cổng; thêm `slip(chat, kind, key, text, data)` và `settle(chat, key, approved | null)`, mặc định không làm gì. `ProjectHumanChannel` đẩy `ask` (phiếu `tool` là tin sống, không ghi log) và `decision`.
- **Phễu trả lời duy nhất:** `answer(project, kênh, key, {approved, reason?, output?, scope?, chat?, kit?})` ở `ui/asks.ts`. Phiếu mà lobby đang giữ (`Lobby.kindOf`) đi vào `Lobby.answerSlip`; còn lại đọc `key` là `<gate>:<task>` và đi vào `orch.decide` (ngoài ra `output` của spec/plan được kiểm như route `decide`, 400 nếu sai). Trả `{note}` hoặc `{error, status}`: 409 khi không còn chờ hay quy trình tắt, 400 khi câu trả lời sai. Hai nơi trả lời cùng phiếu: người đầu thắng, người sau nhận "nothing waits".
- **Route:** `GET /api/asks` → `{asks: AskMsg[]}`: phiếu của lobby, và các cổng của feature đang chờ khi quy trình bật (đọc lại phiếu gần nhất từ log: `UiLog.lastAsk`). `POST /api/asks/answer` `{channel, key, approved, reason?, output?, scope?}` → `{note}` hoặc 409/400. `POST /api/features/<id>/decide` giữ nguyên cho cổng.
- **`/approve [<id>]` và `/reject [<id>] <lý do>`** qua phễu. Không kèm id: phiếu tool của chat, rồi phiếu change của chat, rồi cổng duy nhất đang chờ của feature thuộc chat. Chỉ `/reject` đọc từ đầu tiên không phải id feature hay key của phiếu trong chat là lý do, khi chat có thứ để trả lời (`/reject làm nhỏ hơn`). `/approve <từ>` luôn đọc từ là id: gõ nhầm id nhận "not waiting at a gate" (không duyệt nhầm cổng duy nhất); khi chat đang có phiếu thì nhận "nothing named <từ>; `/approve` alone answers change:N", dù công tắc quy trình đang bật hay tắt. Id feature vẫn như cũ.
- Phiếu change bị rút (`settle(null)`) khi lượt mới của chat bắt đầu và dựng lại khi lượt đó kết thúc; một câu trả lời đến giữa chừng nhận "không còn chờ". `ProjectHumanChannel.slip` luôn đẩy cho các nơi đang nghe (chúng thay phiếu theo `key`) nhưng chỉ ghi log khi chữ hoặc `data` khác ask gần nhất cùng `key`: log không giữ nhiều bản của một phiếu.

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

Server đẩy `{"type":"reset","feature_id"}` để UI bỏ transcript cache.
`/reset <role>` và chat-với-role đã bỏ.

### Lệnh theo mảng

`Commands` (`ui/commands/index.ts`) được dựng một lần cho mỗi project (`buildProject` → `p.commands`), từ các mảng `Part`, mỗi mảng chỉ nhận đúng cộng tác viên của nó:

| Mảng | Lệnh | Nhận |
|---|---|---|
| `authCommands` | `/login` `/code` `/status` `/logout` | `auth` |
| `setupCommands` | `/settings` `/agents` | `settings`, `roster`, `flowsOn` |
| `contextCommands` | `/clear` `/new` `/compact` `/steer` | `context`, `reset`, `steer` (kiểu `Steer` của `ui/commands/session.ts`; `commandsOf` của `ui/project.ts` dựng nó từ `steer()`) |
| `featureCommands` | `/approve` `/reject` `/flow` `/delete` | `orch`, `lobby` (phễu của phiếu), `context`, `reset` |
| `inboxCommands` | `/inbox` | `inbox` (null: server công ty), tên các app |
| `routineCommands` | `/routine` | `routines` (null: server công ty) |
| `retroCommands` | `/retro` `/stats` `/learn` | `orch`, `retro`, `changes`, `memory`, `develop` |
| `memoryCommands` | `/search` `/memory` | `log`, `memory`, `repo` (null: server công ty), tên các app |
| `appCommands` | `/<tên app>` | map `apps` |

- Mảng nhận null thì mọi lệnh của nó trả `unavailable(lệnh)` ("… is not available on a company server yet").
- Mỗi lần gọi mang `Call = { chat, kit, admin, via, say?, signal? }`: `via` là `"web"`, `"editor"` hay `"app"` (nơi gõ lệnh); `say` trả lời ở nơi khác chat (các tab Settings thu câu trả lời); `signal` làm lệnh nhờ developer một lượt (`/learn`, `/retro apply`, và `/steer` khi không có lượt nào nhận tin) đợi lượt đó và dừng nó khi bị huỷ (`develop(chat, text, kit, signal?)` và `steering(…)` của `buildProject`, cùng dùng `watch`). `steer()` của `ui/project.ts` trả handle của lượt nó mở (null: tin đã vào lượt đang chạy). Chat app không qua `Commands` cho `/steer <text>`: `ChatBridge.slash` gửi nó như tin gõ thường (`speak`), nên `out.turn` được đặt và Stop thấy lượt đó.
- `Commands.run` giữ chính sách chung ở một chỗ: `/logout` và lệnh của app bị từ chối khi `via` là `"app"` và tin gõ trong chat của một app (`appBarred(lệnh, tên các app)` của `ui/commands/table.ts`; bí mật là luật khác, `secretRefusal(tin, via)`, mỗi đường vào hỏi lấy), `ADMIN` cho admin, lệnh lạ in `HELP`, và khối bắt lỗi ("`<lệnh> failed: …`"). Một lệnh chỉ có trong một mảng (trùng thì `Commands` ném lỗi lúc dựng).
- `ui/commands/table.ts` vẫn là bảng duy nhất sau `/help` và palette: `COMMANDS`, `HELP`, `APP_ARGS`, `appRows`, `ADMIN`, `secretRefusal`, `appBarred`. Test `tests/commands.clean.test.ts` giữ hai chiều: hợp khoá của mọi mảng phủ đủ mọi tên của `COMMANDS` và không có tên nào ngoài bảng; nó cũng kiểm câu trả lời của `/settings` (vai lạ, effort sai, codex chỉ đọc), `/new`, `/compact`, `/delete`, `/agents copy` và `/memory` theo việc có đồ thị và repo hay không.
