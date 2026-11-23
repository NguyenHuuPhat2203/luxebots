# Sửa nốt các giới hạn: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Ngày: 2026-11-24. Repo: luxebots (`D:/Side_Projects/luxebots`), gốc `a78c64f`.

**Goal:** chủ repo yêu cầu "sửa hết luôn mấy cái còn lại": bốn giới hạn còn ghi trong mục "Lưu ý và giới hạn" của `docs/guide.html`.

1. Tin chỉ có ảnh không gửi được.
2. Reject không trả lại file do lệnh shell sửa.
3. Hàng chờ follow-up nằm trong trình duyệt; mở hai tab cùng một chat thì tab ghi sau thắng.
4. Chuông chỉ báo trong trang, không có thông báo của hệ điều hành.

Không nằm trong plan: mục "Chưa chạy thử thật" (bot thật, Outlook thật, VS Code thật) cần token và tài khoản của chủ repo.

**Tech stack:** TypeScript 7 trên Node 24 (chạy thẳng `.ts`), `node:test`, React + Vite ở `web/`. Không thêm package nào.

## Quyết định đã chốt

1. **Lệnh shell.** Trước và sau mỗi lệnh shell của developer ở lobby (Bash của Claude Code, `run_in_terminal` của editor), harness chụp những gì repo chứa bằng git:
   - Index và thư mục object là của luxebots, nằm trong `<home>/projects/<slug>/shadow/`. Git dir của repo chỉ được đọc; object repo đã có thì dùng qua alternates, không chép lại.
   - Không filter: `GIT_ATTR_SOURCE` là cây rỗng, `core.autocrlf=false`, `core.attributesFile` là một file rỗng. Nhờ vậy nội dung giữ đúng từng byte, file CRLF vẫn CRLF (đã thử: `* text=auto` cộng `autocrlf=true` vẫn ra `a\r\nb\r\n`).
   - File khác nhau giữa hai lần chụp vào Undo kèm nội dung trước lệnh, nên Reject trả lại như với file ghi bằng tool.
   - Phạm vi:
     - chỉ trong repo git; file bị `.gitignore` bỏ qua thì không tính; ngoài git vẫn như cũ;
     - lệnh chạy nền được theo dõi tới hết lượt;
     - file người sửa tay trong lúc một lệnh shell của developer đang chạy thì tính vào thay đổi (ghi vào giới hạn);
     - file ngoài repo vẫn không giữ.
   - Giá: hai lần chụp mỗi lệnh. Đo trên repo này: khoảng 0,2 s một lần khi đã ấm, 0,56 s lần đầu.
2. **Hàng chờ follow-up lên server.** `src/queue.ts`, `FollowUpQueue`, mỗi project một cái, lưu ở `<project>/queue.json`.
   - Khi lượt của chat kết thúc:
     - `done`: server tự gửi thẻ đầu, không cần tab nào mở;
     - `stopped` hoặc `failed`: hàng chờ dừng;
     - sau khi server khởi động lại, hàng chờ còn thẻ thì dừng với lý do `restart`.
   - Web chỉ hiện (tin SSE `queue`, `GET /api/queues`) và gọi route, nên mọi tab và mọi máy thấy cùng một hàng chờ.
   - Thẻ steer vẫn ở tab đã gửi. Chúng đã ở trên server và chỉ sống tới khi developer đọc.
3. **Tin chỉ có ảnh.**
   - Route nhận tin có ảnh mà không có chữ. Tin không chữ cũng không ảnh thì trả 400.
   - Lobby không gọi router cho tin không chữ: tin đi thẳng tới developer (IT, model và effort mặc định, trừ khi người dùng đã chọn).
   - Khối text rỗng không được gửi cho model.
4. **Thông báo của hệ điều hành.**
   - Dùng Notification API của trình duyệt. Người dùng bật trong popover chuông; quyền được xin khi bấm.
   - Chỉ báo khi trang không được nhìn (bị ẩn hoặc không có focus). Báo hai loại: dòng "Needs you" mới, và lượt của developer xong (`done`) hoặc hỏng (`failed`).
   - Cần https hoặc localhost. Server công ty chạy http qua LAN thì nút bị tắt, kèm lý do.

## Contract

**C1: theo dõi một lệnh shell** (`src/domain.ts`).

```ts
/** Called around a shell command of the developer (Claude Code's Bash, an editor's terminal): `before` when it is about
 *  to run, `after` once it ran or will not run. A command run in the background is watched until the turn ends. */
export interface ShellWatch {
  before(id: string, background: boolean): Promise<void>;
  after(id: string): Promise<void>;
}
// BrainRequest.watch_shell: ShellWatch | null (null by default)
// HarnessTool.shell: ((input: Record<string, unknown>) => boolean) | null: a call runs a shell command; true: in the background
```

**C2: hàng chờ follow-up** (`src/wire.ts`; ảnh trên dây là `{ media_type: string; data: string }`, như `images` của `POST /api/lobby`).

```ts
export type QueuePause = "stopped" | "failed" | "restart";
/** A card of a chat's follow-up queue, as the web shows it: its images only counted. */
export interface QueueCard { id: string; text: string; images: number }
/** A chat's follow-up queue as the web shows it (`GET /api/queues` holds one per chat). */
export interface QueueView { follow: QueueCard[]; paused: QueuePause | null }
/** A follow-up taken out of the queue, whole, for the composer. */
export interface QueuedMsg { id: string; text: string; images: { media_type: string; data: string }[] }
// ChannelMsg gets { type: "queue"; feature_id: <chat>; follow: QueueCard[]; paused: QueuePause | null }: live, never logged
// StopBody gets follow: QueuedMsg[] (the queue, drained by Stop)
```

Routes:

| Route | Body | Answer |
|---|---|---|
| `POST /api/lobby` `kind: "follow_up"` | như hôm nay | `{ok: true}`: vào hàng chờ khi chat đang chạy, nếu không thì chạy ngay |
| `POST /api/lobby/stop` | `{chat}` | `{stopped, back, follow}` |
| `GET /api/queues` | | `Record<chat, QueueView>` |
| `POST /api/queue/next` | `{chat}` | `{ok: true}` (Send next) |
| `POST /api/queue/take` | `{chat, id}` | `{item: QueuedMsg \| null}` (Edit, Delete, Alt+Up, Steer now) |

## Global constraints

- **Hành vi.** Mọi hành vi giữ nguyên, trừ phần plan này đổi. Mọi test hiện có phải xanh. Một assert chỉ được đổi khi task đổi đúng hành vi đó; không bao giờ nới assert để test qua.
- **Test.**
  - Đặt tên `test_<câu tiếng Anh>`.
  - Test mới phải đỏ trên code cũ; ghi bằng chứng RED vào báo cáo, hoặc nói vì sao không thể.
  - Test chỉ kiểm hành vi, không kiểm dây nối.
  - `FakeBrain`, không mạng.
  - Test cần git thì tạo repo tạm dưới `tmpDir()`.
- **Sửa file.** Chỉ dùng edit tool, không heredoc, không `sed -i`, không script ghi đè. Mọi file là LF. Code, comment và docstring bằng tiếng Anh. Không icon.
- **Git.** Không đụng git state: không `add`, `commit`, `stash`, `reset`, `checkout`, `restore`. Controller commit.
- **File của người khác.** Chỉ sửa file mình sở hữu, cộng các test gọi đúng API mình đổi.
- **Docs.** `docs/` do Task 5 sửa. Implementer ghi "Docs notes" trong báo cáo: dòng nào của doc nào phải đổi.
- **Server.** Không đụng server của người dùng (cổng 8765/8766), `.luxebots/` của họ, hay `~/.claude`. Server tạm thì chạy với `LUXEBOTS_HOME=D:/tmp/<tên>` trên cổng rảnh, tắt và xoá thư mục khi xong; nếu server tạo `workspaces/` rỗng trong repo thì `rmdir` nó.
- **Kiểm trước khi báo cáo.**
  - `npm run check`.
  - `npx --no-install biome check <file đã sửa>`.
  - `node --test --import ./tests/setup.ts tests/<file>.test.ts` cho mọi test import module đã đổi.
  - Sửa web thì chạy thêm `npm run build` trong `web/`.
- **Phân chia.** `npm test` toàn bộ là việc của controller. Hai task cùng wave chạy song song trên file rời nhau; file của task kia đang sửa dở thì đợi rồi chạy lại.
- **Web.** Không màu tím. Vàng chỉ dành cho phía con người. Phiếu là thứ duy nhất in đậm.

## Thứ tự

| Wave | Task | Ghi chú |
|---|---|---|
| 1 | Task 1 (shell, server) ∥ Task 2 (hàng chờ, server + web) | file rời nhau |
| 2 | Task 3 (tin chỉ có ảnh) ∥ Task 4 (thông báo) | Task 3 không đụng `App.tsx`; Task 4 không đụng `Composer.tsx` |
| 3 | Task 5 (docs, hướng dẫn, rà cuối) | |

Controller đã thêm sẵn hai module mới vào `LAYERS` của `tests/layers.test.ts`: `shadow` ở lớp 2, `queue` ở lớp 3.

### Task 1: Lệnh shell của developer cũng vào thay đổi

**Nguồn:** quyết định 1, contract C1.

**Sở hữu:**
- source: `src/shadow.ts` (mới), `src/undo.ts`, `src/changes.ts`, `src/domain.ts`, `src/claude.ts`, `src/codex.ts`, `src/agents.ts`, `src/lobby.ts`, `src/ui/editor_tools.ts`;
- test: `tests/shadow.test.ts` (mới) và các test của những module trên.

**Việc:**
- [ ] `Shadow` (`src/shadow.ts`, lớp 2): `new Shadow(folder, cwd)`; `open(): Promise<ShadowWindow | null>`; `ShadowWindow.close(): Promise<{ file: string; before: Buffer | null }[]>`.
  - `file` là đường dẫn posix tương đối với `cwd`; `before` là nội dung lúc `open`, null khi file chưa có.
  - Cách làm:
    - toplevel và git dir của repo lấy một lần;
    - index của mình (`GIT_INDEX_FILE`) và object của mình (`GIT_OBJECT_DIRECTORY`), alternates trỏ vào object của repo;
    - `GIT_ATTR_SOURCE` là cây rỗng, `-c core.autocrlf=false -c core.attributesFile=<file rỗng của mình>`;
    - `add -A` giới hạn trong `cwd`, rồi `write-tree`; khi đóng: `diff-tree -r -z --no-renames`, rồi đọc blob cũ (`cat-file`).
    - Đường dẫn đưa cho git qua env phải là đường dẫn Windows tuyệt đối. Đường dẫn MSYS như `/d/...` khiến git báo "not a git repository".
  - Mọi việc git chạy dưới một `Lock`: hai cửa sổ không bao giờ cùng đụng index.
  - Bỏ qua gitlink (160000) và symlink (120000).
  - Không có git, hoặc `cwd` không nằm trong work tree git: `open()` trả null (quyết một lần cho mỗi `Shadow`).
  - Thư mục object chỉ lớn lên: xoá nó (và index) khi quá một ngưỡng, lúc không còn cửa sổ nào mở. Ghi chú `ponytail:` nêu ngưỡng.
  - Đo `open` + `close` khi đã ấm trên repo này, ghi số vào báo cáo.
- [ ] `Undo.keep(file, before?: Buffer | null)`: có `before` thì dùng nó làm nội dung trước, không đọc đĩa. `restore()` tạo thư mục cha trước khi ghi một file trở lại (lệnh shell có thể đã xoá cả thư mục).
- [ ] `Changes.shellWatch(chat): ShellWatch`:
  - `before` mở một cửa sổ cho id đó;
  - `after` đóng cửa sổ (trừ lệnh chạy nền) và giữ từng file đã đổi với nội dung trước của nó;
  - stamp `from` của lượt lấy *trước* khi giữ file, vì file của lệnh shell đã đổi rồi;
  - `end(chat, …)` đóng trước mọi cửa sổ còn mở của chat (lệnh chạy nền, hoặc lời gọi không bao giờ tới `after`), rồi mới seal.
- [ ] Domain: `ShellWatch`, `BrainRequest.watch_shell` (mặc định null), `HarnessTool.shell` (mặc định null). Bảng `NOTES` của `codex.ts` ghi trường mới (Codex chỉ đọc).
- [ ] `claude.ts`:
  - PreToolUse matcher `Bash` gọi `before(tool_use_id, run_in_background === true)`;
  - PostToolUse, PostToolUseFailure và PermissionDenied của `Bash` gọi `after(id)`;
  - `canUseTool` từ chối một lệnh `Bash` thì cũng gọi `after(id)`;
  - `sdkServer` bọc một harness tool có `shell` bằng `before`/`after` (id là một uuid mới).
- [ ] Nối dây: `agents.ts` truyền `watchShell` vào request; `lobby.ts` cho developer của chat (chỉ developer: không cho phòng ban, desk hay agent của feature): `changes ? changes.shellWatch(chat) : undefined`; `editor_tools.ts` cho `run_in_terminal` `shell: (args) => args.isBackground === true`.

**Acceptance:**
- Test đỏ trên code cũ cho các trường hợp sau.
  - Một lệnh Bash sửa một file tracked (CRLF), tạo một file và xoá một file trong một thư mục con. Reject trả cả ba về đúng từng byte, kể cả thư mục bị xoá.
  - Lệnh chạy nền sửa file trước khi lượt kết thúc: thay đổi được giữ.
  - Lệnh Bash bị từ chối không giữ gì.
  - Thư mục không phải git: không giữ gì, không lỗi.
  - Lệnh qua terminal của editor (`sdkServer`) được giữ như Bash.
  - Index, HEAD và `git status` của repo không đổi sau khi chụp.
- File đã giữ nhờ tool ghi file không bị lệnh shell ghi đè phần "trước".

### Task 2: Hàng chờ follow-up trên server

**Nguồn:** quyết định 2, contract C2.

**Sở hữu:**
- server: `src/queue.ts` (mới), `src/wire.ts`, `src/ui/lines.ts`, `src/ui/project.ts`, `src/ui/routes/chat.ts`;
- web: `web/src/dock.ts`, `web/src/Queue.tsx`, `web/src/App.tsx`, `web/src/useFeed.ts`, `web/src/api.ts`, `web/src/types.ts`;
- test: `tests/queue.test.ts` (mới), `tests/web_dock.test.ts`, và các test của những module trên.

**Việc (server):**
- [ ] `FollowUpQueue` (`src/queue.ts`, lớp 3): `new FollowUpQueue(file, { busy, send, changed })`.
  - Hàm:
    - `add(chat, item)`: vào cuối hàng khi chat đang chạy; nếu không thì chạy lại hàng chờ đang dừng và gửi `item` ngay;
    - `take(chat, id)`;
    - `next(chat)`: chạy lại hàng chờ, và khi chat rảnh thì gửi thẻ đầu ngay;
    - `drain(chat)`: trả hết thẻ và bỏ trạng thái dừng;
    - `ended(chat, how)`: `done` gửi thẻ đầu (một thẻ mỗi lần), trừ khi đang dừng; `stopped`/`failed` làm hàng chờ dừng;
    - `resume(chat)`, `view(chat)`, `all()`.
  - Một item giữ `{ id, text, images, model, effort }`.
  - Hàng chờ rỗng thì không dừng.
  - Lưu sau mỗi thay đổi; khi nạp, hàng chờ còn thẻ thì dừng với lý do `restart`.
- [ ] `project.ts`:
  - `Project.queue`;
  - `send` ghi dòng `human` (id của client) rồi gọi `lobby.say(text, { chat, model, effort, images, follow: true })` như nhánh follow-up của route hôm nay;
  - `changed` đẩy tin `queue`;
  - `onTurn` báo `queue.ended` *sau* tin `turn`.
- [ ] `routes/chat.ts`:
  - nhánh follow-up gọi `queue.add`;
  - một dòng của chính người dùng mà bắt đầu một lượt (không phải lệnh, không phải steer được nói vào lượt đang chạy) thì chạy lại hàng chờ đang dừng;
  - stop trả thêm `follow`;
  - thêm `GET /api/queues`, `POST /api/queue/next`, `POST /api/queue/take`.
- [ ] `lines.ts`: `LIVE` có thêm `queue` (chat app và VS Code bỏ qua nó).

**Việc (web):**
- [ ] Phần follow-up của hàng chờ lấy từ server: tin `queue` qua SSE và `GET /api/queues` lúc tải hay nối lại.
  - Bỏ khỏi `dock.ts` những gì server làm thay: lưu `localStorage`, `claim`, `afterEnd`, `restore`, `sendNext`, lý do dừng `reload` và `refused`.
  - Phần steer giữ nguyên.
- [ ] Thao tác:
  - thêm: `POST /api/lobby` `follow_up`;
  - Send next: `/api/queue/next`;
  - Edit, Delete, Alt+Up: `/api/queue/take`; Edit và Alt+Up đưa item về ô soạn;
  - Steer now: take rồi gửi như steer;
  - Esc/Stop: steer trong `back` (ảnh lấy từ thẻ của tab) cộng với `follow` của câu trả lời.
- [ ] Thẻ chỉ có ảnh ghi số ảnh (như "(images only)" hôm nay). Chữ của lý do dừng có thêm `restart`.

**Acceptance:**
- Test đỏ trên code cũ cho các trường hợp sau.
  - Hai client SSE thấy cùng một hàng chờ.
  - Server gửi đúng một thẻ mỗi lần `done` mà không cần tab nào.
  - `stopped` làm hàng chờ dừng; Send next chạy lại.
  - Stop trả thẻ kèm ảnh.
  - Sau restart, hàng chờ dừng với `restart`.
  - Take trả item nguyên vẹn.
- Test web thuần cho phần ghép server với steer.
- `npm run build` qua.

### Task 3: Tin chỉ có ảnh

**Nguồn:** quyết định 3.

**Sở hữu:**
- server: `src/ui/routes/chat.ts`, `src/lobby.ts`, `src/claude.ts`, `src/uilog.ts`;
- web: `web/src/Composer.tsx`, `web/src/compose.ts`, `web/src/dock.ts`;
- test của những module trên.

**Việc:**
- [ ] Route: tin không chữ không ảnh trả 400 `a message needs text or an image`; tin chỉ có ảnh đi tiếp như mọi tin.
- [ ] Lobby:
  - `route()` thấy chữ rỗng thì trả `newRoute({ department: IT, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT })`, không gọi router;
  - lý do từ chối một tool đang chờ khi tin không có chữ là `the human sent an image instead`;
  - task của desk mang `images` theo.
- [ ] `claude.ts` `blocks`: không thêm khối text rỗng.
- [ ] `uilog.ts` `chats()`: tiêu đề là dòng chữ đầu tiên của người dùng; một chat chỉ toàn ảnh thì có tiêu đề `1 image` hoặc `N images`.
- [ ] Web:
  - Send bật khi chỉ có ảnh;
  - nút tròn chỉ thành Stop khi không có chữ *và* không có ảnh;
  - Enter khi một tool đang chờ mà chỉ có ảnh thì là "Deny and send message" (`deniesOnSend` biết có ảnh);
  - `sentLines` bỏ qua dòng chỉ có ảnh.

**Acceptance:**
- Test đỏ trên code cũ cho các trường hợp sau.
  - Lobby chạy developer mà không có request nào của router, và tin user đầu tiên chỉ có khối ảnh.
  - Route trả 400 cho tin rỗng và nhận tin chỉ có ảnh.
  - Một ảnh Telegram không chú thích tới được developer.
  - Tiêu đề của chat chỉ toàn ảnh.
  - Phím và nút của ô soạn (hàm thuần).

### Task 4: Thông báo của hệ điều hành

**Nguồn:** quyết định 4.

**Sở hữu:** `web/src/alerts.ts` (mới, thuần), `web/src/Bell.tsx`, `web/src/App.tsx` (chỉ props của `Bell`), `web/src/app.css`, `tests/web_alerts.test.ts` (mới).

**Việc:**
- [ ] `alerts.ts` (thuần): từ những dòng "Needs you" và `Turns.ended` của mỗi chat, tính ra cái *mới* cần báo.
  - Lần tính đầu chỉ ghi nhớ, không báo.
  - Một dòng báo một lần.
  - Một lượt xong báo một lần, và chỉ `done` hoặc `failed`.
- [ ] `Bell.tsx`: nút trong popover "Desktop alerts" bật hoặc tắt.
  - Bấm bật thì xin quyền.
  - Nút tắt kèm lý do khi: trình duyệt không có Notification, trang không phải secure context, hoặc quyền bị chặn.
  - Lựa chọn lưu ở `localStorage["alerts"]`.
- [ ] Chỉ báo khi `document.visibilityState !== "visible" || !document.hasFocus()`.
  - `tag` là khoá của dòng (hoặc chat), nên lần báo sau thay lần trước.
  - Bấm vào thông báo: `window.focus()` rồi mở đúng thứ mà bấm dòng chuông mở; một lượt xong thì mở chat của nó.
- [ ] `App.tsx` truyền vào `Bell` `turns.ended` và tên các chat.

**Acceptance:**
- Test thuần đỏ trên code cũ (module chưa có) cho phần tính cái mới.
- Xem trên trình duyệt bằng server tạm: bật, ẩn tab, có phiếu: một thông báo; chuông vẫn như cũ. Nếu trình duyệt headless không hiện thông báo thì ghi rõ giới hạn đó.

### Task 5: Docs, hướng dẫn và rà cuối

**Nguồn:** "Docs notes" của Task 1 đến Task 4.

**Sở hữu:** `docs/guide.html`, `docs/architecture/*.md`, `CLAUDE.md`, và code chết các task để lại.

**Việc:**
- [ ] `docs/guide.html`:
  - mục "Lưu ý và giới hạn" chỉ còn những gì còn đúng, cộng các giới hạn mới của quyết định 1 đến 4;
  - các mục cách dùng (ảnh, duyệt, hàng chờ, chuông) theo hành vi mới;
  - ngày ở footer.
- [ ] `docs/architecture`:
  - `harness-loop.md` (shell trong thay đổi);
  - `agents.md` (watch_shell);
  - `vscode.md` (terminal của editor);
  - `web-ui.md` (hàng chờ trên server, ô soạn với ảnh, thông báo);
  - `chat-apps.md` (ảnh không chú thích);
  - `core.md` (danh sách hành vi đổi so với hrstcrew).
- [ ] `CLAUDE.md`: map có `shadow.ts`, `queue.ts`, `alerts.ts`.
- [ ] Rà: grep những tên đã bỏ (`claim`, `loadQueues`, `saveQueue`, `reload`, `refused`, `queue-sent:`), export không ai dùng, comment cũ.

**Acceptance:** docs khớp mã; `npm run check`, Biome, `npm run build` trong `web/`, `tests/web_*.test.ts` và `tests/layers.test.ts` xanh.

## Review focus

- Shell: index và object của repo không bao giờ bị ghi; nội dung đúng từng byte; lock; cửa sổ luôn đóng (Post, failure, denied, cuối lượt); stamp `from`.
- Hàng chờ: mỗi lần `done` gửi đúng một thẻ; thứ tự tin `turn` rồi `queue`; không còn cách nào để hai tab gửi trùng; ảnh không đi qua SSE.
- Tin chỉ có ảnh: không gọi router; không gửi khối text rỗng; tiêu đề.
- Thông báo: không báo lại thứ đã có lúc tải; không báo khi trang đang được nhìn; nút tắt có lý do.
