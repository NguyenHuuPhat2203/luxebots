# Chuẩn của project

(2026-12-04. Viết lại từ `CLAUDE.md`, cấu hình công cụ, các test canh luật, lịch sử 324 commit trên `origin/main`, bốn PR đầu, và bản review PR #4.)

Đây là danh sách một thay đổi được soi theo khi review. Mỗi luật có nguồn:

- **[máy]**: công cụ hoặc test chặn, sai là đỏ.
- **[luật]**: ghi trong `CLAUDE.md`.
- **[quen]**: không ghi ở đâu, nhưng cả mã nguồn làm vậy. Lệch là tạo ra quy ước thứ hai.

Luật ở đây mâu thuẫn với `CLAUDE.md` thì `CLAUDE.md` đúng, và file này phải sửa.

## 1. Công cụ và lệnh kiểm

| Việc | Lệnh | Luật |
| --- | --- | --- |
| Kiểu | `npm run check` (`tsc --noEmit`) | [máy] `strict`; `erasableSyntaxOnly` nên không `enum`, không `namespace`, không parameter property; `verbatimModuleSyntax` nên kiểu phải `import type`; import ghi đủ đuôi `.ts` |
| Định dạng và lint | `npm run lint` (Biome) | [máy] thụt 2 dấu cách, dòng 100 cột, bộ luật `recommended`; sửa bằng `npx biome check --write <file>` |
| Test | `npm test`, một file: `node --test --import ./tests/support/setup.ts tests/<file>.test.ts` | [máy] |
| Web UI | `cd web && npm run build` | [máy] `tsc --noEmit && vite build` ra `web/dist` |
| Xuống dòng | `.gitattributes` | [máy] mọi file LF |

- [luật] Node 24, chạy thẳng TypeScript, server không có bước build.
- [luật] Không thêm package ngoài `package.json` và `web/package.json`. Cần thì hỏi chủ repo trước.
- [luật] Không khởi động lại server luxebots đang chạy khi chưa hỏi; không đụng `.luxebots/claude`, `~/.claude`.

## 2. Kiến trúc

- [máy] **Tầng.** `src/` chia thư mục theo khu vực, tầng chạy xuyên qua các thư mục. Một module chỉ import module ở tầng trước nó; không import tầng ngoài, không import module cùng tầng dù cùng thư mục. Riêng `memory`, `orchestrator`, `ui` là package, file bên trong import nhau được. `tests/layers.test.ts` (`LAYERS`) canh luật này.
- [luật] **Module mới** phải vào `LAYERS`, vào danh sách tầng và bản đồ của `CLAUDE.md`, và vào `docs/architecture/core.md` (dòng "Phụ thuộc").
- [luật] **Đặt chỗ:** đụng `events` hay state thì ở Orchestrator; session id ở Context; prompt tự do ở Lobby; đăng nhập ở Auth; chuỗi lệnh ở `ui/commands`.
- [quen] **Module thuần giữ thuần.** `orchestrator/state.ts` là máy trạng thái thuần: không I/O, không đồng hồ, không số ngẫu nhiên (thứ ngẫu nhiên sinh ở service rồi ghi vào event để replay tất định). `core/flow.ts` và `orchestrator/slips.ts` thuần. `core/wire.ts` chỉ có kiểu. `core/domain.ts` chỉ có dữ liệu, không import SDK.
- [quen] **State machine thêm theo bảng.** State và event mới đi qua bảng `HANDLERS`, payload khai trong `Payloads`, action là dữ liệu thuần do `service.ts` thực thi. Log cũ phải replay được: trường mới là tuỳ chọn và có nhánh cho log chưa có nó.
- [quen] **Cộng tác viên trả event.** Việc dài của flow nằm trong một lớp riêng trả về event, `Orchestrator` chỉ `handle`: `AgentRunner` (một job agent), `Conductor` (ai giữ file nào), `Shipping` (phần git). Việc mới cùng cỡ thì thêm cộng tác viên, không thêm method vào `Orchestrator`.
- [quen] **Pattern đã dùng**, dùng lại trước khi nghĩ cái mới: Strategy (`Brain`, `GitHost`), Template Method (`Agent`), State + Command (`state.ts`), event sourcing (`EventStore`), Port/Adapter (`Humans`).
- [quen] **Một chỗ cho một luật.** Hai module cần cùng một luật kiểm (tên ref git, id feature) thì luật nằm ở module tầng trong và cả hai import nó. Chép regex sang file thứ hai là lỗi: bản chép sẽ lệch.

## 3. OOP và SOLID, như project này áp dụng

- **S.** Một lớp một lý do để đổi. Dấu hiệu phải tách: lớp nhận thêm trường và khoá riêng cho một việc mới, hay header của file không còn tả đúng nó.
- **O.** Khác biệt giữa các biến thể nằm trong một bảng `Record<Kiểu, …>`, không rải `x === "a" ? … : …` ra nhiều file. Ví dụ: `PROVIDERS` trong `integrations/git_host.ts`. Thêm biến thể là thêm một mục, thiếu thì lỗi biên dịch.
- **L.** Bản giả hiện thực đúng interface của bản thật và nằm cạnh nó trong mã chính: `FakeBrain`, `FakeHumans`, `FakeGitHost`.
- **I.** Interface hẹp theo người dùng nó. Phải dựng đối số giả để gọi một method (project `"_/_"` để hỏi tài khoản) nghĩa là method đó nằm sai interface.
- **D.** Thứ chạm ra ngoài được đưa vào: `fetchFn`, `sleep`, `now`, `hosts`, `query`. Không gọi thẳng `Date.now()` hay `fetch` ở nơi test cần điều khiển.
- **Đóng gói bí mật.** Không có hàm đọc token. Bí mật chỉ rời module dưới dạng thứ việc đó cần (`resolve()` trả `auth` và `scrub`), `status()` không bao giờ trả nó, và chữ lỗi được xoá token ngay tại nơi sinh ra.
- **Lỗi bằng lớp, không bằng cờ.** Mỗi loại lỗi một lớp (`BrainError` và `Unsupported`, `WorktreeError` và `Unreachable`, `GitHostError` và `HostDown`). Không truyền `true/false` vào constructor để nói lỗi có đáng thử lại không.
- **Giá trị bất biến.** Kiểu dữ liệu dùng `readonly`; trạng thái đổi được nằm trong lớp giữ nó, không lộ ra ngoài.

## 4. Clean code

- Hàm làm một việc. Hàm quá một màn hình với nhiều lối thoát giống nhau thì tách (ví dụ đã tách: `ship` và `push`).
- Không trùng lặp: cùng một dạng logic ở hai nơi thì rút ra một hàm.
- Không thêm quy ước thứ hai. Đã có `repo.gitRun` cho truy vấn git thì dùng nó; cần runner khác thì ghi rõ vì sao trong JSDoc.
- Không viết sẵn cho nhu cầu chưa có: không tham số tuỳ chọn mà mọi nơi gọi đều truyền, không trường vừa `?` vừa `| null`.
- Tham số boolean đứng trần ở nơi gọi (`poll(true)`) thay bằng object (`poll({ force: true })`).
- Không code chết, không `catch {}` nuốt lỗi mà không ghi vì sao bỏ qua.
- Lớp nghiệp vụ không chứa câu chữ của UI: orchestrator ném lỗi hoặc trả dữ liệu, câu trả lời do `ui/commands` viết.
- Chỗ cố ý làm đơn giản và có trần thì ghi `// ponytail: <trần>, <khi nào nâng>`.
- Sửa lỗi ở gốc, tại hàm mọi nơi gọi đi qua, không vá từng nơi gọi.

## 5. Đặt tên

| Thứ | Quy ước | Ví dụ |
| --- | --- | --- |
| File server | `snake_case.ts`, tên là thứ nó chứa | `git_config.ts`, `turn_checks.ts` |
| File web | component `PascalCase.tsx`, module thuần `lowercase.ts` | `ChatsPane.tsx`, `chats.ts` |
| Lớp, kiểu | `PascalCase`, danh từ; không `Manager`, `Helper`, `Util` | `Shipping`, `Conductor`, `Place` |
| Hàm, biến | `camelCase`, ngắn, nói nó là gì hay làm gì | `fence`, `sealed`, `hostingOn()` |
| Hằng | `UPPER_SNAKE` | `WORKTREE_DENIED`, `FEATURE_ID` |
| Trường lưu xuống đĩa hay gửi qua dây | `snake_case` | `read_root`, `poll_interval_s`, `merged_by` |
| State, event | hằng `UPPER_SNAKE`, giá trị `snake_case` | `WAITING_MERGE: "waiting_merge"` |
| Test | `test_` + một câu nói một hành vi | `test_a_Lock_is_released_when_its_function_throws` |
| File test | `<thứ được test>.test.ts` | `worktree.test.ts` |

- [quen] Một khái niệm một tên. Không alias (`type PR = FeaturePR`), không gọi cùng một thứ bằng ba từ.
- [quen] Không viết tắt mà mã nguồn chưa dùng (`wtLocks`). Tên boolean nói cái gì đang bật (`flowsOn()`, `hostingOn()`), không phải `on()`.
- [luật] Tên sản phẩm và tính năng không chứa "Claude".
- [quen] Câu trả lời của lệnh và câu báo lỗi: tiếng Anh, chữ thường, không chấm cuối, nói thẳng điều xảy ra và việc cần làm (`usage: /git retry <feature id>`, `checks not run: <lý do>`).

## 6. Comment và JSDoc

- [luật] Mã, comment, docstring bằng tiếng Anh.
- [luật] Mỗi module mở đầu bằng một JSDoc nói module **là gì**, một hai câu thường. Dòng của nó trong bản đồ `CLAUDE.md` lấy từ đúng câu đó. Không viết header thành danh sách tính năng.
- [quen] Comment nói **vì sao**, không kể lại code, không kể lịch sử thay đổi.
- [quen] JSDoc của field và tham số ngắn, viết thường, nói giá trị đặc biệt nghĩa là gì (`null: nothing here to trust`).

## 7. Test

- [luật] `node:test`, dùng `FakeBrain`, không bao giờ gọi mạng. Repo git tạm và remote bare trên đĩa thì được.
- [máy] `tests/support/setup.ts` cô lập `LUXEBOTS_HOME`; test không được ghi vào home thật.
- [luật] Tên file theo thứ được test; test của server ở gốc `tests/`, của module thuần web ở `tests/web/`, đồ dùng chung ở `tests/support/`.
- [quen] Mỗi test một hành vi mà người dùng module thấy được. Không test dây nối, chữ trong mã nguồn, giá trị mặc định tình cờ, hay "không ném lỗi".
- [quen] Hành vi mà spec của tính năng nêu thì có test ở đúng tầng đó; đường lỗi và đường khởi động lại cũng tính.
- [quen] Đổi thứ một hàm trả về thì chạy test của các nơi gọi nó.

## 8. Tài liệu

- [luật] `docs/` viết tiếng Việt, kể cả spec và plan.
- [luật] Đổi hành vi thì sửa file tương ứng trong `docs/architecture/`; người dùng thấy được thì sửa cả `docs/guide.html`.
- [quen] Mục trong docs kiến trúc mở bằng ngày và ký hiệu trong ngoặc, ví dụ "(2026-12-03, `src/repo/trust.ts` `Trust`)", rồi nói hành vi và lý do.
- [máy] Sơ đồ ở `docs/diagrams/`: mỗi file một sơ đồ, một câu hỏi, SVG vẽ tay, tự chứa. `tests/diagrams.test.ts` kiểm luật file và kiểm mọi file nguồn sơ đồ nêu tên có tồn tại.
- [luật] Đổi mã làm một sơ đồ sai thì vẽ lại sơ đồ đó; sơ đồ mới vào chỉ mục ở `core.md`, mục "Sơ đồ".

## 9. Web UI

- [luật] Không màu tím. Một màu nhấn là vàng, phía con người. Phiếu cổng là phần tử đậm duy nhất.
- [quen] Kiểu của dữ liệu từ server lấy bằng `import type` từ `src/core/wire.ts`, không chép tay.
- [quen] Logic nằm trong module thuần có test ở `tests/web/`; component chỉ vẽ.
- [máy] Server phục vụ `web/dist`, nên đổi `web/src` thì build lại.

## 10. Bảo mật

- Token, khoá, URL webhook chỉ nhập ở web UI; `secretRefusal` (`ui/commands/table.ts`) chặn chúng ở editor và app chat.
- File chứa bí mật ghi với mode `0600`; không in bí mật ra log, lỗi, event hay câu trả lời.
- Hook canh gác hỏng thì từ chối lần gọi, không cho qua.
- Chữ của người lạ (trang web, repo chưa `/trust`, người không phải chủ) không tự làm thứ gì chạy hay được lưu lại. Chi tiết ở `docs/architecture/core.md`, mục "Rà bảo mật và injection".

## 11. Git và host (GitHub)

Host: `github.com/NguyenHuuPhat2203/luxebots`, nhánh mặc định `main`, chưa bật bảo vệ nhánh.

### Commit

- [luật] Một dòng: `type(scope): message`. Không có thân. Cả 319 commit không phải merge trên `main` đều đúng dạng này.
- **`type`** (số lần đã dùng): `fix` 128, `feat` 70, `refactor` 53, `docs` 47, `test` 16, `chore` 4, `style` 1. Không dùng loại khác.
- **`scope`**: một từ chữ thường, là khu vực hay module bị đổi: `web`, `chat`, `orchestrator`, `inbox`, `ui`, `discord`, `checks`, `git`, `security`…
- **`message`**: tiếng Anh, chữ thường, không chấm cuối. Nói hành vi sau thay đổi, không nói cách làm. Dài bao nhiêu cũng được nếu cần cho đủ nghĩa: trung bình trong lịch sử là 115 ký tự, không có giới hạn 72.
- Một commit một thay đổi trọn nghĩa, đã qua `check`, `lint` và test.
- [luật] Agent không tự commit; chỉ commit khi chủ repo bảo.
- Không commit `.luxebots/`, `web/dist/`, `workspaces/`, hay bí mật (đã có trong `.gitignore`).

Ví dụ trong lịch sử:

```
fix(brains): agents never get the login's claude.ai connectors, so a chat app's guest cannot reach the owner's meetings, docs or store
refactor(ui): rename WebHumanChannel to ProjectChannel, the one channel of a project that every surface subscribes to
docs(readme): add the README and the MIT license
```

### Nhánh

- Tách từ `origin/main`, tên `feat/<chủ-đề>` hoặc `fix/<chủ-đề>` (đã dùng: `feat/conductor`, `feat/chat-web`, `fix/claudeai-connectors-off`, `feat/git-hosting-pr`).
- Trước khi mở PR: lấy `origin/main` mới về và merge vào nhánh, xử lý conflict bằng cách giữ ý của cả hai bên, rồi chạy lại đủ bốn lệnh kiểm.

### Pull request

- Tiêu đề là dòng commit chính, cùng dạng `type(scope): message`.
- Thân có ba phần: **Why** (vấn đề, kèm cái đã quan sát được), **What** (thay đổi, theo hành vi), **Verification** (từng lệnh đã chạy với con số, và những gì **chưa** kiểm).
- PR đổi hành vi phải kèm docs kiến trúc, `guide.html` và sơ đồ liên quan trong chính PR đó, không để sau.
- Gộp bằng **merge commit** (`Merge pull request #N from <owner>/<nhánh>`), như cả bốn PR đã gộp. Không squash: lịch sử giữ từng commit.
- Không force-push lên `main`. Đẩy thẳng lên `main` chỉ khi chủ repo quyết, và phải là fast-forward.

### Commit do luxebots tạo trong repo của người dùng

Khác với commit của chính project này. Khi một feature được ship, luxebots commit trên nhánh `luxebots/<fid>-<4 hex>[-<slug>]` với dòng đầu `feat(<fid>): <tên feature>` và thân là một dòng cho mỗi task (`commitText` trong `src/orchestrator/ship.ts`).

## 12. Danh sách trước khi mở PR

1. `npm run check`, `npm run lint`, `npm test`, `cd web && npm run build` đều xanh.
2. Module mới đã vào `LAYERS`, `CLAUDE.md`, `core.md`.
3. Không còn nhánh rẽ theo biến thể ngoài bảng của nó; không regex hay luật bị chép hai nơi.
4. Tên: một khái niệm một tên, không viết tắt mới, test là câu một hành vi.
5. Header JSDoc của file mới nói nó là gì; comment nói vì sao.
6. Hành vi trong spec đều có test, kể cả đường lỗi và khởi động lại.
7. Docs kiến trúc, `guide.html`, sơ đồ đã cập nhật; docs bằng tiếng Việt.
8. Không bí mật trong diff, log hay câu trả lời.
9. Commit và tiêu đề PR đúng `type(scope): message`; thân PR có Why, What, Verification.
