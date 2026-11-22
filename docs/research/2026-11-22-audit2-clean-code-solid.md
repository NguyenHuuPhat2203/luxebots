# Audit lần 2 luxebots: clean code, clean architecture, OOP và SOLID

Ngày: 2026-11-22. Commit: `848668f`, sau kế hoạch dọn lần 1. Phạm vi: `src/` (19.178 dòng, 57 file), `web/src/` (4.128 dòng), `tests/` (448 test, tất cả qua). Báo cáo không sửa mã.

Trạng thái: đã làm theo plan `docs/plans/2026-11-22-luxebots-clean2-plan.md` (13 task) và vòng sửa cuối; chờ đo lại. Để lại có chủ ý (cùng danh sách với `core.md`, mục "Quyết định cố ý đổi hành vi"): tên file test chưa đổi theo chủ đề (`*.t<N>.test.ts`); màu vàng của `.r-tech-lead` giữ tới khi chủ repo quyết luật màu; `toFixed` của web (chỉ để hiển thị, web không import được `compat.ts`). `as unknown as` còn lại trong `tests/` chỉ để dựng `fetch` giả, tin SDK và stub kiểu, không với vào phần private.

Mục tiêu chủ repo đặt ra: mỗi tiêu chí từ 4,5 trở lên, được thì 5. Báo cáo này là điểm đo đầu; cùng cách đo sẽ chạy lại ở cuối.

## Cách làm

- Như lần 1 (`docs/research/2026-11-22-audit-clean-code-solid.md`, mục "Cách làm"): 8 reviewer đọc theo phần, cùng bốn tiêu chí (CC, CA, OOP, SOLID), cùng lập trường YAGNI, cùng mức H/M/L.
- Khác lần 1: thang điểm có mốc ghi rõ, dùng cho cả lần đo này và lần đo cuối. Mỗi tiêu chí của mỗi phần, bước 0,5:
  - **5:** không có phát hiện nào trên mức L;
  - **4,5:** không có H, nhiều nhất một M và M đó nhỏ (công S);
  - **4:** không có H, vài M;
  - **3:** một H, hoặc nhiều M;
  - **2:** nhiều H.
- Một H là xuống 3, nên điểm này khắt khe hơn lần chấm toàn nhánh trước (3,5 / 4 / 4 / 3,5).
- Chủ repo bỏ một dòng của mục 7 lần 1: `Graph` trong `memory.ts` sẽ được tách. Các dòng khác của mục 7 giữ nguyên: không interface chỉ có một cài đặt, không hệ plugin hay DI container, giữ `toml.ts`, `difflib.ts`, `aio.ts`.
- Mỗi phát hiện chỉ ra một cái giá thấy được trong repo này; kích thước một mình không phải phát hiện.

## Kết quả

| Phần | File chính | CC | CA | OOP | SOLID |
|---|---|---|---|---|---|
| Core, brain | domain, brain, claude, codex, sessions, settings, home | 4 | 4,5 | 5 | 4,5 |
| Memory | memory, memory_tools, memory_export | 4 | 4 | 4 | 3,5 |
| Agents, orchestrator | agents, roster, orchestrator/* | 3 | 4 | 4,5 | 4 |
| Lobby, inbox, routines | lobby, context, routines, steer, stats, inbox, graph | 3,5 | 4 | 4,5 | 4 |
| Server, lệnh | ui/server, ui/commands, ui/project, ui/editor_chat, cli, importer, uilog, wire | 3 | 3 | 4 | 3 |
| Chat app, auth | ui/chat_bridge, ui/telegram_chat, ui/discord_chat, telegram, discord, auth, users | 4,5 | 4 | 4,5 | 4 |
| Hạ tầng repo | checks, flow, proc, browser, undo, repo, aio, compat, difflib, toml | 4,5 | 5 | 5 | 5 |
| Web | web/src | 3 | 4 | 5 | 4 |
| **Trung bình** | | **3,7** | **4,1** | **4,6** | **4,0** |

- **3 H:**
  - `createApp` 690 dòng ôm 7 việc (server);
  - `/agents copy` không tên hay với tên không phải role làm hỏng roster (orchestrator);
  - một quyết định bị server từ chối khoá luôn phiếu cổng trên web (web).
- **Đúng và đã vững:** tầng không bị vi phạm; `state.ts`, `flow.ts`, `slips.ts`, `feed.ts`, `director.ts` thuần; `Brain`, `MailSource`, `HumanChannel`, transport chat là seam thật; độ phủ 95,48% dòng, 88,40% nhánh.

## Phát hiện

Ký hiệu: `[mức] [tiêu chí] file:dòng`: vấn đề. **Sửa:** cách sửa.

### Core, brain

1. [M] [CC, CA] `claude.ts`: tự khai lại kiểu tin của SDK (`StreamBody`, `Block`, `ResultBody`, `TaskBody`, `Hunk`, `Hook`) và với tới qua `as unknown as`. Thử bằng tsc: 29 trong 33 cast bỏ được. Cast che một chỗ lệch thật (`task_notification` không có `description`). `Image.media_type` là chuỗi tuỳ ý, trong khi API chỉ nhận jpeg, png, gif, webp. **Sửa:** thu hẹp union của SDK; hook là `HookCallback`; `usage(NonNullableUsage)`; `diff` đọc `FileEditOutput | FileWriteOutput`; `ImageType` 4 giá trị và `asImageType` ở 3 lối vào ảnh.
2. [M] [CC, CA] effort là `string` ở `Task`, `BrainRequest`, `Subagent`, `RoleModel`; được kiểm 4 lần; `EFFORTS` nằm ở `settings.ts` nên `brain.ts` import settings. **Sửa:** `EFFORTS`, `type Effort`, `asEffort` trong `domain.ts`; parse một lần ở rìa (lệnh, editor, router, `Settings.role`); xoá `effortOf`.
3. [M] [SOLID-LSP] `codex.ts:83-87, 369`: ba lỗi không tự hết (không có CLI codex, vai trò cần quyền ghi, `WithCodex(main, null)` trên company server) bị ném thành `BrainError`, nên bị thử lại 3 lần, mất 85 s. **Sửa:** ném lỗi thường để feature dừng ngay.
4. [L] [CC] `claude.ts:347`: `abortError` chép từ `aio.ts`; ba cách từ chối khi bị huỷ. **Sửa:** export từ `aio`, dùng chung.
5. [L] [CC] `domain.ts:222`: interface `Function` che kiểu toàn cục; nơi import đặt 4 tên alias khác nhau. **Sửa:** `HarnessTool` và `newHarnessTool`, bỏ alias.
6. [L] [CC] `src/index.ts`: barrel không ai import. **Sửa:** xoá.
7. [L] [CC] `domain.ts:540-555`: `planFromDict` ném `KeyError`, còn `TechLeadAgent.parse` chỉ bắt `ValueError`. **Sửa:** `ValueError`.
8. [L] [CC] `RunCost` dựng ở `claude.ts` và `codex.ts` với hai công thức token. **Sửa:** `runCost(...)` trong `brain.ts`.
9. [L] [CC] chú thích mô tả mã Python (`Enum(x)`, `Plan.from_dict`…); `home.memoryFiles` sort 12 dòng chép từ khoá tuple. **Sửa:** viết theo hành vi; sort một dòng.
10. [L] [CA] `domain.ts:248`: chữ UI `ASK_ONLY` nằm ở domain. **Sửa:** dời sang `lobby.ts`.

### Memory

1. [M] [OOP, SOLID, CA] `memory.ts:358`: `Graph` 1.665 dòng, 76 method, 12 việc, cho 6 nhóm gọi cần phần rời nhau; test với vào private (`db`, `line`, `resolve`, `tx`, monkeypatch `_humanForget`, ghi vào `fresh`). **Sửa:** tách thành `src/memory/{model,store,entities,notes,facts,harness,agent,human,cleanup}.ts`. `memory.ts` là điểm vào: `Graph` chỉ nối các phần (`harness`, `agents`, `human`, `cleanup`, `fresh`), không có method chuyển tiếp. Test dựng phần lõi trực tiếp, không cast.
2. [M] [CC, SOLID] `memory.ts:934`: `brief` 119 dòng là hai hàm dính nhau (theo file, theo yêu cầu). **Sửa:** `briefFiles`, `briefRequest`, một `handed()` chung.
3. [M] [CC] `memory.ts:684`: `_remember` 86 dòng; một fact được INSERT theo 4 cách; quy tắc `STALE` viết 2 cách. **Sửa:** `Facts.add(rec, about)` và `checked(...)`.
4. [M] [CC] 34 cast: 9 `get<T>() as T` cho dòng bắt buộc có, 4 `JSON.parse(aliases)`, 11 do `ids` của proposal. **Sửa:** `Store.one<T>`, `aliasesOf`, `type Proposal` với `proposalOf`, `isKind`/`isSource`.
5. [M] [CC, CA] `memory_tools.ts`: 53% nhánh; các câu lỗi agent đọc không có test. **Sửa:** test dạng bảng cho mọi handler với đối số sai và cho các nhánh chưa chạy; làm trước khi tách.
6. [L] [CC] `relativeTo` chép ở `memory.ts`, `agents.ts` (`rel`), `undo.ts`. **Sửa:** dời vào `compat.ts`.
7. [L] [CC] `decided` nhận 8 tham số theo vị trí, `settle` nhận hai boolean. **Sửa:** tham số object.
8. [L] [SOLID-ISP, CA] `Who.told` là callback của chat mà `Graph` không đọc. **Sửa:** tham số của `memoryTools`.
9. [L] [CC] `lint`: bảy kiểm trong 69 dòng. **Sửa:** mỗi kiểm một method private, giữ thứ tự.

### Agents, orchestrator

1. [H] [CC] `roster.ts:165-176`: `copyTemplate` nhận mọi thư mục dưới `personas/`, kể cả `""`. `/agents copy` không tên chép cả `personas/` (đội tech-lead thành 22 người, 6 tên trùng); `/agents copy developer` báo "live" nhưng không bao giờ nạp. **Sửa:** kiểm tên với danh sách role. hrstcrew cùng lỗi (`roster.py:116-125`).
2. [M] [CA, SOLID-SRP] `service.ts:178-999`: `Orchestrator` 822 dòng, 39 method, 21 trường, 5 việc; phần chạy agent khoảng 410 dòng. **Sửa:** `orchestrator/runner.ts`, lớp `AgentRunner` (thử lại, chờ quota, brief, staging, checks, bản ghi lượt chạy, xử lý đầu ra); `Orchestrator` còn khoảng 400 dòng.
3. [M] [CA, SOLID-ISP] `Orchestrator` bị dùng như service locator: 24 trong 56 chỗ gọi từ ngoài là để lấy `memory`, `settings`, `roster`, `links`. **Sửa:** chúng là trường của `Project`; `Lobby` và `Routines` nhận qua constructor; `Orchestrator` giữ private.
4. [M] [CC] `state.ts:107-126`: payload của event chỉ có kiểu ở chỗ đọc; chỗ dựng là `Json`. **Sửa:** bảng `Payloads`, `newEvent<K>`, `payloadOf<K>`.
5. [M] [OOP, SOLID-SRP] `agents.ts:657-686`: `TechLeadAgent` có thêm mode `chat` chỉ cho department của lobby. **Sửa:** `DepartmentAgent`, xoá `chat`.
6. [L] [CC] 4 cast trong `state.ts` che giả định (`f.changes.get(task_id) as Change`). **Sửa:** `taskIdOf`, tra cứu có ném lỗi.
7. [L] [CC] `Report.verified` là `Record<string, unknown>[]`. **Sửa:** `interface Verified`.
8. [L] [CC] định dạng `:g` của Python viết 2 lần. **Sửa:** `pyG` trong `compat.ts`.
9. [L] [CC] `orchestrator/index.ts`: barrel dùng nửa vời. **Sửa:** xoá, import thẳng.
10. [L] [OOP] `Agent` có 22 trường public; `usage` là trạng thái của lượt chạy cuối. **Sửa:** private các trường chỉ chuyển tiếp; `run` trả `usage`.
11. [L] [OOP] `feature()` trả `Feature` dùng chung, sửa được; `task()` public. **Sửa:** `Readonly<Feature>`; `task()` private.
12. [L] [SOLID-OCP] phép đổi vai trò review sang trạng thái viết 2 lần. **Sửa:** `REVIEW_STATE`.
13. [L] [CC] `store.ts`: `mark()` đọc cột theo vị trí; `Links` parse không kiểu. **Sửa:** đặt tên cột; khai kiểu cho file.

### Lobby, inbox, routines

1. [M] [CC] `routines.ts:202-214`: `due()` là bản thứ hai của `nextRun()` (chạy 1,6 triệu trường hợp, luôn khớp). **Sửa:** `due` gọi `nextRun`.
2. [M] [CC, OOP, SOLID-OCP] `routines.ts:376-464`: `Routines.run` 89 dòng, rẽ nhánh theo loại 5 lần dù đã có `KINDS`; loại ↔ boolean viết ở 2 nơi. **Sửa:** `claudeCode` trong `KINDS`, `brief()`, `deliver()`, `flags(kind)`; `run` còn khoảng 40 dòng.
3. [M] [CC, SOLID-SRP] `inbox.ts:1042-1126`: `Inbox.desk` 85 dòng; `inbox_list` chép `digest()`; JSON null thành chữ `"None"`. **Sửa:** `sinceDigest()`, handler thành method private, null thành `""`.
4. [M] [CA, SOLID-SRP] `inbox.ts:92-410, 655-721`: các adapter hộp thư (`MailSource`, `MockSource`, `GraphSource`, `toMail`, MCP) vẫn ở `inbox.ts`; kiểu thư Graph lại ở `graph.ts`. **Sửa:** dời nguyên sang `src/mailbox.ts`.
5. [M] [CC] `stats.ts`, `wire.ts`, `web/src/Scorecard.tsx`: `Scorecard.cache` là `Record<string, number>`; 10 tên khoá chỉ có trong chú thích. **Sửa:** `interface CacheNumbers` trong `wire.ts`.
6. [M] [CC] `inbox.ts:762`, `routines.ts:331`: `inbox.json` hay `routines.json` hỏng thì lỗi không nói file nào, và server không khởi động. **Sửa:** `readJson(file, fallback)` trong `compat.ts`.
7. [M] [CA] `graph.ts`: 58% nhánh; lỗi mạng, 401, "not signed in" không có test. **Sửa:** test, không thêm seam.
8. [M] [CC, SOLID-SRP] `lobby.ts:292-362`: `_develop` 71 dòng, 5 việc. **Sửa:** `remembering()`, `gate()`.
9. [L] [CC] 11 cast không làm gì. **Sửa:** xoá.
10. [L] [CC] `lobby.ts:263-289`: `switch` trên `Destination` không kiểm đủ nhánh. **Sửa:** nhánh `default` kiểu `never`.
11. [L] [CC] `inbox.ts:1194-1275`: `Inbox.command` 82 dòng, chuỗi `if`; `commands.ts` quyết gợi ý UI theo tiền tố `"inbox:"`. **Sửa:** `switch (head)`; gợi ý theo lệnh con.
12. [L] [CC] `Config.source: string` phải cast. **Sửa:** union.
13. [L] [CC] `graph.ts`: `keep()` kiêm luôn việc ném lỗi; `let arrived!`. **Sửa:** `signedOut(): never`, `Promise.withResolvers()`.
14. [L] [CC] `stats.ts:37-48`: `firstAnswers` mã hoá `"gate · who"` rồi parse ngược. **Sửa:** trả object.
15. [L] [CC] `stats.ts:163-253`: `compute` 91 dòng; `spans.get(...) as [number, number]`. **Sửa:** `deployedMeans`, `byWeek`.
16. [L] [OOP] `Steer.proposals`, `Routines.items` public cho test. **Sửa:** private, getter chỉ đọc.
17. [L] [CC] tiêu đề feature tính 4 cách (`routines`, `record`, `server`, `service`). **Sửa:** một `title(f, limit)` trong `state.ts`.
18. [L] fake `Box` của test chép ở 3 file. **Sửa:** `tests/helpers.ts`.
19. [L] [OOP] `useInbox` gán sau khi dựng. **Sửa:** inbox vào options của `Lobby` lúc dựng.

### Server, lệnh

1. [H] [CC, CA, SOLID] `server.ts:98-787`: `createApp` 690 dòng, 7 việc; handler đọc khoảng 17 biến dùng chung. **Sửa:** `ui/projects.ts` (`Projects`); `http.ts` thêm `Route`, `router`, `authed`; handler sang `ui/routes/{session,features,chat,memory,settings,static}.ts`, mỗi file nhận đúng phần nó cần; `createApp` còn khoảng 80 dòng.
2. [M] [SOLID, OOP, CA] `commands.ts:178-588`: `Commands` có 14 cộng tác viên (6 có thể null) cho 9 mảng, bị dựng lại mỗi lần gọi; 6 file test cast null cho thứ không dùng. **Sửa:** thư mục `ui/commands/` (bảng lệnh, chính sách chung, mỗi mảng một hàm nhận đúng cộng tác viên của nó), dựng một lần mỗi project.
3. [M] [CC, SOLID] nơi gõ lệnh rải ở cờ `editor`, tham số `admin`, `fromApp` và phép đoán từ chat id. **Sửa:** `Call.via: "web" | "editor" | "app"`; `refusal(text, via)`.
4. [M] [CA, OOP] đối tượng dựng ở 3 nơi; project được vá sau khi dựng (`useEditor`, `useInbox`). **Sửa:** `compose()` trong `cli.ts`; `Projects.for` là nơi duy nhất gọi `buildProject`.
5. [M] [CA] home có hai nguồn (`root` và `home()`); lối resume lúc khởi động không có test. **Sửa:** một nguồn, trong `home.ts`.
6. [M] [CC, CA] `cli.ts:44-152`: `main` 104 dòng, gọi `process.exit`, phủ 38%; nguồn import mặc định là thư mục của tác giả. **Sửa:** `main(argv): Promise<number>`, `UsageError`, các bước tách hàm; nguồn import bắt buộc.
7. [M] [CC] `editor_chat.ts:655-746`: `newTurn` 91 dòng trên JSON không kiểu (27 `Json`). **Sửa:** `EditorMessage`, `ToolDef[]`; tách 5 bước.
8. [M] [CC] `server.ts:430`: `gate` sai trong body cho ra 500. **Sửa:** 400.
9. [L] [CC] `mailNote` và `routineNote` cùng dựng một loại tin. **Sửa:** `WebHumanChannel.note()`.
10. [L] [CC] xoá file memory viết 2 lần. **Sửa:** `removeMemoryFile` trong `home.ts`.
11. [L] [CA] `LUXEBOTS_EDITOR_TOOLS` đọc mỗi request; chế độ `wrap`/`native` không có test. **Sửa:** đọc một lần; test.
12. [L] [CC] `importHome` gồm 6 closure. **Sửa:** lớp `Copy`.
13. [L] [OOP] `Lines.asks` và `fids` bị sửa từ ngoài. **Sửa:** `takeAsks`, `requeue`, `follow`.
14. [L] [CC] `Msg` của server có index signature; web giữ union riêng, thiếu tin `connections`. **Sửa:** union `ChannelMsg` trong `wire.ts`.

### Chat app, auth

1. [M] [CC, OOP] `chat_bridge.ts:94-96`: `config` để ai cũng sửa được; `error` public ghi được; lỗi của ai được đoán theo tiền tố chữ. **Sửa:** `config` protected; lỗi private có `kind`; `fail`/`clear`.
2. [M] [SOLID-SRP, CA] `ChatBridge` gộp file cấu hình bot và danh sách người với định tuyến và outbox; test cần một transport giả 11 hook, có 2 bản. **Sửa:** `BotFile<Id>`.
3. [M] [CA, CC] `telegram.ts`: `Bot` gọi `fetch` toàn cục; phủ 63%; `Promise<any>`. **Sửa:** `fetchFn`, `Promise<unknown>`, test.
4. [M] [CA] `auth.ts`: test thay `run` và `bin` private qua cast. **Sửa:** option `{ cliTimeoutMs, bin }`; test `startLogin`.
5. [L] [OOP, ISP] `split` giống nhau ở hai transport; `writing` nhận cả `Out`; kiểm `allow` lặp. **Sửa:** `limit` trừu tượng với một `split` chung; `slipNext: boolean`; `allowed(id)`.
6. [L] [CC] khối "ghi lỗi, báo failed" lặp ở hai transport. **Sửa:** `failed(e, tell)` ở lớp cha.
7. [L] [CC] `discord.ts`: 4 `any`; `Rest.call` trả `undefined` khi nhận 204 mà khai là `Json`. **Sửa:** `Json | undefined`.
8. [L] [CC] `discord.ts:163-252`: `Gateway.session` 90 dòng; `sleep` riêng. **Sửa:** `hello`, `dispatch`; `aio.sleep`.
9. [L] test `auth.clean.test.ts:80` lúc chạy có coverage báo ENOENT ở file pid (thấy khi đo phần orchestrator). **Sửa:** test tất định.

### Hạ tầng repo

1. [M] [CC, SRP] cùng một số tiền in theo hai cách làm tròn: `pyRound` (hoà thì về số chẵn) và `toFixed` ở routines, nên `$0,0625` thành `$0,062` hoặc `$0,063`. **Sửa:** `fixed(x, n)` trong `compat.ts`, một quy tắc cho mọi số người dùng thấy.
2. [L] [CC] `flow.ts:29-55`: `fnmatch` biến tập bắt đầu bằng `]` thành lớp rỗng, nên một `change_gate.paths` như vậy không bao giờ giữ thay đổi lại. **Sửa:** escape; test.
3. [L] [CC] `flow.ts:110`: tách dòng theo regex riêng. **Sửa:** `splitLines`.
4. [L] [CC] `aio.ts`: `Lock.locked`, `Event.clear`, `Event.isSet` chỉ test dùng. **Sửa:** xoá.
5. [L] [CA] `checks.ts`: `answers` export mà không ai import; `steer` và `commands` import cả `checks.ts` chỉ để lấy `FILE`. **Sửa:** bỏ export; `FILE` và `OLD_FILE` sang `flow.ts`.
6. [L] [OOP] `browser.ts`: dựng hai bước (`browser!`, `page!`); `shots` public. **Sửa:** `static open()`, constructor private.
7. [L] [CC] `difflib.ts`: `tag` của opcode là `string`. **Sửa:** union.
8. [L] [SRP, CA] đầu file `compat.ts` nói sai về những gì file chứa. **Sửa:** viết lại theo 4 nhóm.

Về các hàm thay Python (trả lời của reviewer phần này):
- Chỉ `JSON.parse` đọc lại bytes của `pyDumps`. Đổi dấu phân cách thì không vỡ gì, nhưng `Map` cần cách ghi riêng (`links.json`, prompt review).
- `pyRound` chỉ đổi chữ hiển thị.
- `isoSeconds`, `comparePaths`, `ValueError`/`KeyError`/`OSError` là thứ cần thật, giữ lại.

### Web

1. [H] [CC] `AskCard.tsx:54-60`, `App.tsx:113-116`: `go` gọi `setDone` trước `onDecide`. Một plan sửa tay mà sai sẽ nhận 400, nhưng phiếu vẫn đóng dấu "Approved" và mất nút, trong khi feature còn chờ ở cổng. **Sửa:** `onDecide` trả `Promise<boolean>`; chỉ `setDone` khi thành công.
2. [M] [CC, CA, SOLID-SRP] `App.tsx`: 171 dòng, 6 việc; logic xếp transcript không có test. **Sửa:** `chatView()` trong `feed.ts` có test; `Log.tsx`.
3. [M] [CC] `Trace.input` là `unknown`, nên có 14 cast cho khoảng 6 hình dạng; `TERMINAL` chép trong director. **Sửa:** `TaskInput`, `ResultInput`, `agentName`/`taskInput`/`resultInput` trong `feed.ts`.
4. [M] [CC] ngoài `useRun` có 3 cách xử lý lỗi, hoặc không xử lý: Memory mất chữ đang sửa khi lưu lỗi, `switchRepo` bỏ qua 400. **Sửa:** `call()` trong `shared.tsx`; `useRun` dựng trên nó.
5. [M] [CC] mỗi tab Settings tự dựng markup lỗi, đang tải, trả lời; các bản đã lệch nhau. **Sửa:** `TabStatus`.
6. [M] [CA, SOLID-SRP] `Bell.tsx:43-54`: Bell tự tải `/api/log` và chép `withHistory`. **Sửa:** `useFeed` nạp các feed, trả `notes`.
7. [M] [SOLID-ISP] `Sidebar.tsx`: 13 prop, 8 chỉ để chuyền tiếp. **Sửa:** `Sidebar({ me, rate, children })`, `ThemeToggle.tsx`.
8. [M] [CA] `office/director.check.ts` nằm ngoài `npm test` và ngoài tsconfig. **Sửa:** `tests/web_director.test.ts`.
9. [L] [CA] mỗi lần tải trang có một probe `/api/routines`. **Sửa:** `routines: boolean` trong `StatusBody`.
10. [L] [CC] kiểu chép từ server (`File`, `Fact`, `Waiting`, `KINDS`). **Sửa:** `FactRow`, `MemoryBody` trong `wire.ts`; `satisfies`.
11. [L] [CC] bản chép nhỏ (chữ quota, hai hàm định dạng thời lượng lệch nhau, `Subscribe`, `Me`); formatter tắt cho web. **Sửa:** dời vào `shared.tsx`/`types.ts`; bật formatter.
12. [L] [SOLID-ISP] transcript gắn phiếu sống với `onDecide={() => {}}`. **Sửa:** `GateRecord`.
13. [L] [OOP] office: trường public của `Stage`, `onArrive` không dùng, `still`/`seated` gán sau khi dựng. **Sửa:** private, `deskBusy`, theme qua `setDusk`, tham số constructor.
14. [L] [CC] tên class CSS (`.bell*`, `.conn*` dùng chung nhiều nơi), `.ask-err` mã màu cứng. **Sửa:** đổi tên; `var(--danger)`. Màu vàng của tech-lead giữ nguyên: `web-ui.md` xếp "lead" vào phía vàng.
15. [L] [CC] truy cập: tablist của Bell, listbox thiếu `aria-activedescendant`, không có live region, select chỉ có `title`, focus không trở về nút bánh răng. **Sửa:** bổ sung.

## Đường tới 4,5 và 5

- Để mọi phần đạt 4,5: bỏ hết H, và mỗi tiêu chí còn nhiều nhất một M nhỏ.
- Để đạt 5: sửa hết, kể cả L.
- Chủ repo chọn sửa hết: kế hoạch ở `docs/plans/2026-11-22-luxebots-clean2-plan.md`.
