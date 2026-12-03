# Thiết kế: Git Hosting & Merge Request / Pull Request (Plan 1)

**Ngày:** 2026-12-03
**Trạng thái:** Sẵn sàng duyệt (đã qua builder-check)
**Ngữ cảnh:** Plan 1 trong chuỗi tự động hóa SDLC 5 bước (`spec → plan → code → qa → security → done → MR/PR → Owner merge → Auto Deploy & Monitor`). Tài liệu này chỉ thiết kế phần **Git Hosting & MR/PR** và chốt điểm nối `PR_MERGED` cho Plan 2 (Auto Deploy, Monitor & Report).

---

## 1. Mục đích & Lý do

Hiện tại `luxebots` đã có đầy đủ quy trình Feature Flow 5 bước có cổng duyệt trong `src/orchestrator/`, nhưng sau khi người dùng bấm Approve ở cổng `done` (`DONE_GATE`), trạng thái nhảy thẳng sang `DEPLOYED` và mọi thao tác tạo nhánh, commit, push, mở Merge Request / Pull Request và theo dõi lúc Owner merge đều phải làm tay. Ngoài ra, toàn bộ các agent của feature đang chạy trực tiếp trên thư mục repo chính, nên dễ đụng độ với code người dùng đang sửa tay hoặc các phiên chat Developer ở Lobby.

Thiết kế này giải quyết 3 vấn đề:
1. **Cô lập công việc của mỗi feature** bằng một git worktree riêng, không làm bẩn working tree chính của người dùng và cho phép chạy nhiều feature song song an toàn.
2. **Tự động đóng gói & mở MR/PR** sau khi feature đã vượt qua đủ 5 bước SDLC và được duyệt ở `DONE_GATE` — ưu tiên **GitLab** (bao gồm self-hosted) và hỗ trợ sẵn **GitHub** qua cùng một giao diện adapter.
3. **Phát hiện Owner đã merge trên server cục bộ (`127.0.0.1`)** bằng cơ chế **polling API định kỳ** (không cần public URL hay tunnel), từ đó phát sự kiện `PR_MERGED` làm điểm kích hoạt chuẩn cho Plan 2 (Auto Deploy & Monitor).

---

## 2. Phạm vi

### Goals (Mục tiêu)
- Mỗi feature chạy trong một git worktree riêng ở `.luxebots/projects/<slug>/worktrees/<fid>` trên nhánh `luxebots/<fid>-<slug>`.
- Hỗ trợ cấu hình repo tuỳ chọn trong `.luxebots/checks.toml` (mục `[git]`: `base`, `remote`, `draft`, `labels`, `setup`).
- Giao diện `GitHost` theo Strategy pattern: triển khai đầy đủ **`GitLabHost`** (ưu tiên, hỗ trợ `gitlab.com` và self-hosted) và **`GitHubHost`** (cùng hợp đồng), kèm **`FakeGitHost`** cho test offline.
- Lưu token xác thực an toàn trong `<home>/git.json`, chỉ cho phép nhập qua Web UI (`Settings › Connections` hoặc `/git` trên web), chặn rò rỉ token ở VS Code, Telegram, Discord và Slack qua `secretRefusal`.
- Mở rộng `Orchestrator` state machine thêm pha `SHIPPING` → `WAITING_MERGE` (và trạng thái có thể phục hồi `SHIP_FAILED` với `/git retry <fid>`), đồng hồ `clock` của server polling trạng thái MR/PR định kỳ, phát `PR_MERGED` → chuyển `DEPLOYING` (hoặc `PR_CLOSED` → `DECLINED`).
- Ghi hồ sơ `docs/features/<fid>.md` vào chính nhánh feature trước khi commit để MR/PR mang theo đầy đủ tài liệu quyết định.
- Tương thích ngược hoàn toàn: chế độ git/worktree được snapshot ngay trong event `REQUESTED` (giống `flow`); repo chưa bật/chưa cấu hình git hosting giữ nguyên hành vi cũ (không mở MR/PR, không vỡ bất kỳ test hay project hiện có nào).
- Thống nhất mọi gateway: khi feature chạy ở chế độ worktree/PR, kể cả khi mở hoặc duyệt từ VS Code Agent mode, harness **bỏ qua `editorKit`** và luôn dùng built-in tools chạy trong worktree (đảm bảo không bao giờ sửa nhầm repo chính).
- Dọn worktree an toàn khi feature kết thúc (`PR_MERGED`, `PR_CLOSED`, `DECLINED`) hoặc khi `/delete <fid>` (từ chối `/delete` khi MR/PR đang mở ở `SHIPPING`/`WAITING_MERGE`).

### Non-goals (Ngoài phạm vi Plan 1)
- **Auto Deploy, Monitor tài nguyên và Report sau deploy** — thuộc Plan 2 (sẽ cắm vào action `Deploy` ngay sau event `PR_MERGED`).
- **Nhận Webhook từ GitLab/GitHub** — đã chọn polling cho server cục bộ.
- **Mở PR cho lượt chat Developer ở Lobby** — Plan 1 chỉ áp dụng cho Feature Flow (`Orchestrator`).
- **Tự động merge MR/PR hay resolve merge conflict bằng AI** — Owner luôn là người bấm Merge trên GitLab/GitHub; nếu push/tạo MR gặp lỗi thì báo rõ cho người xử lý.
- **Chế độ Company Server (`luxebots serve`) và Terminal light app (`light = true`)** — giống `Inbox` và `Routines`, không chạy git hosting/polling trên server công ty (vì server không giữ repo trên đĩa) hay trong app nhẹ của TUI.

### Anti-goals (Những điều tuyệt đối tránh)
- **Không bao giờ để LLM tự chạy `git commit`/`git push`/`git checkout`** — `SandboxPolicy` tiếp tục chặn các lệnh ghi git; chỉ mã harness thực hiện sau khi người duyệt `DONE_GATE`.
- **Không bao giờ làm lộ token** trong URL remote của `.git/config`, trong dòng log/trace, trong thông báo lỗi, trong `GET /api/git` hay trong tham số tiến trình dễ bị đọc lại.
- **Không bao giờ gộp uncommitted changes trên repo chính của người dùng** vào MR của feature.
- **Không phá vỡ tính idempotent khi server restart giữa chừng** — nếu crash sau khi đã mở MR hoặc sau khi push, khởi động lại không được tạo MR thứ hai trùng lặp.

---

## 3. Ràng buộc toàn cục (Global Constraints)

- **Runtime:** Node.js ≥ 24, chạy trực tiếp file TypeScript trong `src/` (không bước build server).
- **Không thêm thư viện ngoài:** Chỉ dùng Node built-in (`fetch`, `node:child_process`, `node:fs`, `node:crypto`, `node:path`) và các gói đã có trong `package.json` / `web/package.json`.
- **Quy tắc 10 tầng (`tests/layers.test.ts`):** Mọi module mới phải khai báo đúng vị trí trong `LAYERS` và chỉ import từ các tầng bên trong hơn.
- **Kiểm thử offline:** Mọi test trong `npm test` chạy với `FakeBrain` và `FakeGitHost` / `fetch` giả + repo git tạm cục bộ (`git init --bare` làm remote giả), tuyệt đối không gọi mạng.
- **Tên sản phẩm:** Không chứa từ "Claude" trong tên tính năng/UI/nhánh (`luxebots/<fid>-<slug>`).
- **Web UI:** Theme tối mặc định, không dùng màu tím, màu nhấn duy nhất là vàng (gold).
- **Tài liệu:** Mã nguồn & comment bằng tiếng Anh; tài liệu trong `docs/` bằng tiếng Việt; cập nhật `CLAUDE.md` và `docs/architecture/` khi cài đặt.
- **Định dạng file:** LF (`.gitattributes`), kiểm tra bằng `npm run check`, `npm run lint`, `npm test`, và `cd web && npm run build`.

---

## 4. Các hướng đã cân nhắc (Approaches)

| Hướng | Mô tả | Đánh đổi | Quyết định |
| --- | --- | --- | --- |
| **Cách 1: 1 Feature = 1 Worktree + 1 Branch + 1 MR/PR** | Tạo git worktree riêng trong `.luxebots/projects/<slug>/worktrees/<fid>` cho từng feature; chạy trọn 5 bước SDLC trong đó; qua `DONE_GATE` thì commit, push, mở 1 MR/PR và poll cho tới khi Owner merge. | Tốn thêm dung lượng checkout worktree và cần bước `setup` tuỳ chọn cho thư mục ignored (`node_modules`); đổi lại cô lập tuyệt đối, không đụng repo chính, chạy nhiều feature song song an toàn. | **Đã chọn** |
| **Cách 2: Chạy trên repo chính, tạo branch lúc `DONE_GATE`** | Giữ 5 bước trên repo chính; duyệt xong mới `checkout -b`, commit, push, mở MR/PR rồi chuyển về branch cũ. | Ít code nhất nhưng xung đột ngay nếu người dùng đang sửa code tay hoặc chạy Lobby/2 feature cùng lúc; rủi ro gom nhầm code chưa commit. | Loại |
| **Cách 3: 1 Task = 1 Branch + 1 PR nhỏ theo role** | Mỗi task coder tạo 1 PR riêng, cổng `change` là merge PR nhỏ. | Sinh nhiều PR lắt nhắt trong cùng 1 repo trước khi QA/Security chạy; lệch luồng SDLC 5 bước → 1 MR/PR → Owner merge → deploy. | Loại |

---

## 5. Thiết kế chi tiết

### 5.1. Kiến trúc module & vị trí tầng (`tests/layers.test.ts`)

| Module mới / sửa | Tầng | Trách nhiệm |
| --- | --- | --- |
| `src/core/wire.ts` *(sửa)* | 0 | Thêm kiểu `FeaturePR`, `GitHostStatus`, `GitStatus`; mở rộng `FeatureSummary` thêm `branch: string \| null`, `pr: FeaturePR \| null`. |
| `src/integrations/git_host.ts` *(mới)* | 1 | Giao diện `GitHost`, kiểu `PR`, `PRState`, `CreatePRInput`, `GitHostError`, `parseRemote(url)`, triển khai `GitLabHost`, `GitHubHost`, `FakeGitHost` (chỉ dùng `fetch`, không phụ thuộc tầng ngoài). |
| `src/repo/worktree.ts` *(mới)* | 2 | Quản lý vòng đời git worktree của feature: `branchName`, `worktreeDir`, `create`, `commitAndPush`, `remove`, `exists`; chạy `git` với xác thực qua `http.extraHeader` (hoặc `GIT_ASKPASS` tạm không lộ token). |
| `src/repo/checks.ts` *(sửa)* | 2 | Đọc thêm bảng `[git]` tuỳ chọn trong `.luxebots/checks.toml` (`GitDecl`: `base`, `remote`, `draft`, `labels`, `setup`, `setup_timeout`). |
| `src/core/git_config.ts` *(mới)* | 3 | Đọc/ghi `<home>/git.json` (token, base URL, user, `on`, `poll_interval_s`), mã hoá/bảo vệ quyền file `0600` (DPAPI trên Windows nếu cần, giống `mail/oauth.ts` hoặc file quyền riêng tư như `telegram.json`), không bao giờ trả token ra `status()`. |
| `src/orchestrator/state.ts` *(sửa)* | 7 | Thêm `State.SHIPPING`, `State.SHIP_FAILED`, `State.WAITING_MERGE`; `EventKind.PR_OPENED`, `PR_MERGED`, `PR_CLOSED`, `PR_FAILED`, `PR_RETRY`; action `ShipPR`; trường `Feature.git`, `Feature.pr`. |
| `src/orchestrator/slips.ts` *(sửa)* | 7 | Hàm dựng nội dung mô tả MR/PR (`prBody(f, limits)`) từ spec, plan, danh sách thay đổi, kết quả checks & QA. |
| `src/orchestrator/runner.ts` *(sửa)* | 7 | Khi `f.git !== null`: chạy agent, checks, Undo và Staging trong `worktreeDir` của feature và **bỏ qua `editorKit`** (luôn dùng built-in tools trong worktree). |
| `src/orchestrator/service.ts` *(sửa)* | 7 | Snapshot `git` vào `REQUESTED`, khởi tạo/tái sử dụng worktree, thực thi `ShipPR` (ghi record → commit → push → tìm/mở MR/PR idempotent, kèm retry/backoff 5s/20s/60s cho lỗi mạng/5xx), hàm `retryShip(fid)`, hàm `pollPRs()`, dọn worktree khi xong, chặn `/delete` khi đang `SHIPPING`/`WAITING_MERGE`. |
| `src/ui/commands/git.ts` *(mới)* & `table.ts` *(sửa)* | 9 | Lệnh `/git` + cập nhật `secretRefusal` chặn thêm `glpat-`, `ghp_`, `github_pat_` và `/git gitlab\|github` ở ngoài web UI. |
| `src/ui/routes/git.ts` *(mới)* & `server.ts`, `features.ts`, `project.ts` *(sửa)* | 9 | API `GET /api/git`, `POST /api/git`; nối `p.orch.pollPRs()` vào vòng lặp `clock` của `server.ts`; trả `branch`/`pr` trong `GET /api/features`. |
| `web/src/components/Connections.tsx` & `Work.tsx` *(sửa)* | Web | Thẻ **Git Hosting** trong Settings › Connections (GitLab + GitHub) và liên kết + trạng thái MR/PR trên thẻ feature. |

*(Lưu ý quy tắc tầng: `repo/worktree.ts` nằm ở tầng 2 nên chỉ import từ tầng 0–1 như `std/compat`, `std/proc`, `repo/repo`; nó nhận đường dẫn `worktreePath` từ caller ở tầng 7 thay vì import `core/home` ở tầng 2. Tương tự, `core/git_config.ts` ở tầng 3 import `core/home`? Không — vì cùng tầng 3 không được import nhau! Do đó `core/git_config.ts` nhận đường dẫn file `file: string` qua constructor giống `Settings` / `BotFile`, để ở tầng 3 hoặc tầng 4 và không vi phạm `tests/layers.test.ts`!)*

---

### 5.2. Khai báo `[git]` trong `.luxebots/checks.toml`

Repo không bắt buộc có mục `[git]`. Khi có:

```toml
[git]
base = "main"              # nhánh đích của MR/PR (mặc định: nhánh mặc định của remote, fallback nhánh hiện tại của repo)
remote = "origin"          # tên git remote (mặc định: "origin")
draft = false              # mở MR/PR ở chế độ Draft / WIP (mặc định: false)
labels = ["luxebots"]      # nhãn gắn vào MR/PR (mặc định: [])
setup = ["npm", "ci"]      # lệnh tuỳ chọn chạy 1 lần sau khi tạo worktree (không qua shell, giống checks)
setup_timeout = 300        # giây, mặc định 300
```

- Validate chặt giống phần còn lại của `checks.ts`: `base`/`remote` là chuỗi không rỗng, `draft` là boolean, `labels` là mảng chuỗi, `setup` là chuỗi lệnh hoặc mảng chuỗi, `setup_timeout` là số dương.
- Quy tắc bảo vệ `checks.toml` hiện tại giữ nguyên: bất kỳ thay đổi nào sửa `.luxebots/checks.toml` luôn bị giữ lại cho con người duyệt (không tự chạy `setup` hay `checks` mới chưa được duyệt).

---

### 5.3. Giao diện `GitHost` (`src/integrations/git_host.ts`)

```ts
export type GitProvider = "gitlab" | "github";
export type PRState = "open" | "merged" | "closed";

export interface RemoteRef {
  readonly provider: GitProvider;
  readonly baseUrl: string;      // vd: "https://gitlab.com" hoặc "https://git.company.internal"
  readonly projectPath: string;  // vd: "group/subgroup/repo" hoặc "owner/repo"
}

export interface CreatePRInput {
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly draft?: boolean;
  readonly labels?: readonly string[];
}

export interface PR {
  readonly provider: GitProvider;
  readonly number: number;       // GitLab: iid, GitHub: number
  readonly url: string;          // web_url / html_url
  readonly state: PRState;
  readonly branch: string;
  readonly base: string;
  readonly merged_by: string | null;
  readonly merged_at: string | null;
  readonly merge_commit: string | null;
}

export interface GitHost {
  readonly provider: GitProvider;
  verify(): Promise<{ user: string }>;
  findOpenPR(branch: string, base: string): Promise<PR | null>;
  createPR(input: CreatePRInput): Promise<PR>;
  getPR(number: number): Promise<PR>;
}
```

#### Hỗ trợ `parseRemote(remoteUrl, configuredHosts)`
- Nhận cả SSH (`git@gitlab.com:org/sub/app.git`, `ssh://git@git.corp:2222/org/app.git`) và HTTPS (`https://gitlab.com/org/sub/app.git`, `https://github.com/org/app`).
- Xác định provider theo thứ tự:
  1. Khớp hostname với URL đã cấu hình trong `git.json` (quan trọng cho **GitLab self-hosted** có domain nội bộ không chứa chữ `"gitlab"`).
  2. Khớp mặc định `github.com` → `"github"`, hoặc hostname chứa `gitlab` → `"gitlab"`.
  3. Không khớp được → trả `null` (không tự đoán bừa).

#### Triển khai `GitLabHost` (ưu tiên số 1)
- API v4: `${baseUrl}/api/v4`, header `PRIVATE-TOKEN: <token>`.
- Project path mã hoá `encodeURIComponent(projectPath)` (hỗ trợ cả subgroup nhiều cấp như `team/backend/api`).
- `verify()` → `GET /user` → trả `{ user: username }`.
- `findOpenPR(branch, base)` → `GET /projects/:id/merge_requests?state=opened&source_branch=...&target_branch=...` (dùng để chống tạo trùng MR sau restart/retry).
- `createPR(input)` → `POST /projects/:id/merge_requests` với `{ source_branch, target_branch, title: draft ? "Draft: " + title : title, description: body, labels: labels.join(","), remove_source_branch: true }`.
- `getPR(iid)` → `GET /projects/:id/merge_requests/:iid`:
  - `state === "merged"` → `PRState = "merged"`, `merged_by = merged_by?.username ?? merge_user?.username ?? null`, `merged_at`, `merge_commit = merge_commit_sha ?? null`.
  - `state === "closed"` → `PRState = "closed"`.
  - `state === "opened"` (hoặc `"locked"`) → `PRState = "open"`.
- Mọi lỗi HTTP hoặc mạng ném `GitHostError(status, message)` đã lọc sạch token.

#### Triển khai `GitHubHost` (cùng giao diện)
- API v3: mặc định `https://api.github.com` (hoặc `${baseUrl}/api/v3` cho GitHub Enterprise), header `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`.
- `verify()` → `GET /user` → `{ user: login }`.
- `findOpenPR(branch, base)` → `GET /repos/:owner/:repo/pulls?state=open&head=:owner::branch&base=:base`.
- `createPR(input)` → `POST /repos/:owner/:repo/pulls` (`{ title, head: branch, base, body, draft }`) + nếu có `labels`, gọi `POST /repos/:owner/:repo/issues/:number/labels`.
- `getPR(number)` → `GET /repos/:owner/:repo/pulls/:number`:
  - `merged === true` (hoặc `merged_at !== null`) → `"merged"`, `merged_by = merged_by?.login ?? null`, `merge_commit = merge_commit_sha ?? null`.
  - `state === "closed"` và chưa merge → `"closed"`.
  - Ngược lại → `"open"`.

---

### 5.4. Vòng đời Worktree, Commit & Push (`src/repo/worktree.ts`)

1. **Snapshot chế độ Git & tên nhánh ngay lúc `REQUESTED` *(quyết định thiết kế)*:**
   - Khi `startFeature` (hoặc `restart`) tạo event `REQUESTED`, harness kiểm tra một lần: project không phải `remote` (company server), `gitConfig.on === true`, repo là git work tree có remote khớp host đã cấu hình.
   - Nếu đủ điều kiện, payload `REQUESTED` ghi cố định: `git: { branch, base, remote }`. Nhờ vậy:
     - `Feature.replay()` hoàn toàn tất định.
     - Feature bắt đầu trong worktree **luôn** đi vào pha `SHIPPING` khi qua `DONE_GATE` (kể cả khi người dùng tắt `/git off` giữa chừng — tránh bỏ rơi code đã duyệt trong worktree). Nếu host bị ngắt kết nối trước `SHIPPING`, pha `SHIPPING` chuyển sạch sang `SHIP_FAILED` để người dùng nối lại rồi `/git retry <fid>`.
     - Feature bắt đầu khi git tắt **không** tạo worktree và đi thẳng `DONE_GATE → DEPLOYING` (tương thích ngược 100%).
   - **Tên nhánh:** `luxebots/<fid>-<run4>` (thêm 4 ký tự hex ngẫu nhiên sinh mỗi lần `REQUESTED`, kèm slug rút gọn từ request nếu cần, chỉ `[a-z0-9-]`, tối đa 48 ký tự). Nhờ hậu tố `<run4>`, nếu một feature bị `/delete` (khi chưa mở MR) rồi khởi chạy lại cùng `fid`, nhánh mới không bao giờ đụng nhánh cũ trên remote.
   - **Thư mục worktree:** `<home>/projects/<projectSlug>/worktrees/<fid>`.
2. **Thời điểm tạo worktree:**
   - Tạo lazily khi `Orchestrator` chuẩn bị chạy lượt agent đầu tiên của feature có `f.git !== null` (nếu `worktreePath` chưa tồn tại).
   - Trước khi tạo: thử `git fetch <remote> <base>` (timeout 30s; nếu offline hoặc lỗi mạng nhẹ thì fallback về `<remote>/<base>` hoặc nhánh cục bộ `<base>` kèm note).
   - Tạo worktree: `git worktree add -B <branch> <worktreePath> <startPoint>`.
   - Nếu `checks.toml` khai báo `[git] setup`, chạy lệnh `setup` trong `worktreePath` (không qua shell, qua `std/proc.ts` `exec` với `setup_timeout`). Nếu `setup` fail → báo lỗi rõ và không chạy coder trên môi trường hỏng.
3. **Trong suốt 5 bước SDLC (và quy tắc với VS Code):**
   - `AgentRunner` dùng `worktreePath` làm `cwd` cho mọi role của feature đó (BA, Tech Lead, Coder, QA, Security), đồng thời `checks.run`, `Staging`, `Undo` và `writeRecord` đều chạy trên `worktreePath`.
   - **Bỏ qua `editorKit` cho feature có worktree *(đã chốt 1A)*:** Khi `f.git !== null`, `AgentRunner.build()` luôn truyền `kit = null` (dùng built-in tools chạy thẳng trong `worktreePath`), bất kể feature được mở hay duyệt từ VS Code Agent mode, để tuyệt đối không sửa nhầm repo chính mà VS Code đang mở.
   - Khi bị Reject ở cổng `change`: `Undo.restore` hoàn tác file trong chính `worktreePath`.
   - Khi bị Restart giữa chừng: `worktreePath` vẫn còn nguyên trên đĩa, `inFlight()` tiếp tục chạy đúng trên `worktreePath` đó.
4. **Đóng gói, Commit & Push tại pha `SHIPPING`:**
   - Ghi `docs/features/<fid>.md` vào `worktreePath` (nếu chưa có).
   - Chạy `git add -A` trong `worktreePath`.
   - Kiểm tra `git status --porcelain` và `git rev-list --count <baseRef>..HEAD`:
     - Nếu có thay đổi chưa commit → `git commit -m "feat(<fid>): <title>"` (kèm body tóm tắt ngắn gọn). Nếu repo chưa có `user.name`/`user.email`, truyền `-c user.name=luxebots -c user.email=luxebots@local` chỉ cho lệnh commit đó (không sửa git config của user).
     - Nếu cả nhánh không có thay đổi nào so với base → phát `PR_FAILED` với lý do `"no changes to ship in a merge/pull request"`.
   - **Push an toàn không lộ token:**
     - Nếu remote là HTTPS và có token trong `git.json`: truyền xác thực qua biến môi trường `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=http.<baseUrl>.extraHeader`, `GIT_CONFIG_VALUE_0=Authorization: Basic <base64>` (GitLab hỗ trợ `oauth2:<token>`, GitHub hỗ trợ `x-access-token:<token>`) + `GIT_TERMINAL_PROMPT=0`. Cách này không ghi token vào `.git/config`, không đặt token vào dòng lệnh `argv` (ẩn khỏi `ps`), và không bị treo hỏi mật khẩu.
     - Nếu remote là SSH (`git@...`): chạy `git push -u <remote> <branch>` dùng SSH key của máy host (`GIT_TERMINAL_PROMPT=0`).
   - **Retry & phục hồi lỗi *(đã chốt 2A)*:** Lỗi tạm thời (mạng/timeout/HTTP 5xx/429) khi `push`, `findOpenPR` hoặc `createPR` được tự retry với backoff `5s, 20s, 60s` (tiêm `sleep` cho test). Lỗi cấu hình/xác thực (401/403/404, host bị disconnect, không có thay đổi) dừng ngay không retry. Nếu vẫn thất bại → phát `PR_FAILED` chuyển sang `SHIP_FAILED` (giữ nguyên worktree và commit) để người dùng sửa token/VPN rồi chạy `/git retry <fid>`.
   - Sau khi push thành công: gọi `host.findOpenPR(branch, base)` trước; nếu chưa có thì gọi `host.createPR(...)`. Phát `PR_OPENED`.
5. **Dọn dẹp worktree & quy tắc `/delete <fid>` *(quyết định thiết kế)*:**
   - Khi feature nhận `PR_MERGED`, `PR_CLOSED`, hoặc `DECLINED`: chạy `git worktree remove --force <worktreePath>` + `git worktree prune`, và xoá nhánh local `git branch -D <branch>` (bỏ qua nếu đã xoá).
   - **`/delete <fid>` khi MR/PR đang mở:** Từ chối chạy `/delete` nếu feature đang ở `State.SHIPPING` hoặc `State.WAITING_MERGE` (trả lỗi rõ ràng: *"close the open MR/PR on remote first, or wait for it to merge"*). Ở mọi trạng thái khác (bao gồm `HALTED` và `SHIP_FAILED`), `/delete` dọn worktree + nhánh local rồi khởi động lại với hậu tố nhánh `<run4>` mới.
   - Khi feature ở `HALTED` hoặc `SHIP_FAILED`: **giữ nguyên worktree** để người dùng kiểm tra hoặc chạy `/git retry <fid>`.

---

### 5.5. Mở rộng State Machine & Poller (`src/orchestrator/`)

#### Chuyển trạng thái mới trong `src/orchestrator/state.ts`

```text
DONE_GATE ──(APPROVED, f.git === null)──► DEPLOYING ──(DEPLOYED)──► DEPLOYED   [hành vi cũ]
DONE_GATE ──(APPROVED, f.git !== null)──► SHIPPING ◄──(PR_RETRY: /git retry)──┐
                                             │                                │
                        ┌───(PR_FAILED)──────┴──────(PR_OPENED)───┐           │
                        ▼                                         ▼           │
                   SHIP_FAILED ───────────────────────────────────┘           │
                   (giữ worktree;                                 │           │
                    có thể retry)                           WAITING_MERGE
                                                                  │
                                         ┌───(PR_CLOSED)──────────┴──────(PR_MERGED)───┐
                                         ▼                                             ▼
                                     DECLINED                                      DEPLOYING
                                                                                       │
                                                                                (DEPLOYED / Plan 2)
                                                                                       ▼
                                                                                   DEPLOYED
```

- `isOpen(f)` trả `true` cho `SHIPPING`, `SHIP_FAILED`, và `WAITING_MERGE` (feature chưa kết thúc).
- `inFlight()` bổ sung `case "ship_pr": open.set(EventKind.PR_OPENED, a)` (cũng xoá khỏi `open` khi nhận `PR_FAILED`) — nếu server sập giữa lúc đang commit/push/tạo MR, lúc khởi động lại `resume()` sẽ chạy lại `ShipPR` (an toàn nhờ `findOpenPR` + kiểm tra commit sẵn có).
- `SHIP_FAILED` và `WAITING_MERGE` không nằm trong `inFlight()`: `WAITING_MERGE` được `pollPRs()` tiếp nhận sau restart, còn `SHIP_FAILED` chờ người dùng gọi `/git retry <fid>`.

#### Cơ chế Polling trong `src/ui/server.ts`
- Trong vòng lặp `clock` sẵn có (đang chạy mỗi 5s để gọi `inbox.round()` và `r.tick()`):
  - Duyệt mọi project trong `s.projects.all()`, gọi `p.orch.pollPRs()` (nếu không phải `remote`/company server và `git.on === true`).
  - `pollPRs()` tự kiểm tra bộ đếm thời gian riêng theo `poll_interval_s` (mặc định **30 giây**, cấu hình được từ 10s–3600s) và khóa chống chạy chồng (`polling` lock).
  - Với mỗi feature đang ở `State.WAITING_MERGE` có `f.pr`:
    - Gọi `host.getPR(f.pr.number)`.
    - Nếu `state === "merged"` → phát `EventKind.PR_MERGED` với `{ merged_by, merged_at, merge_commit }`.
    - Nếu `state === "closed"` → phát `EventKind.PR_CLOSED` với `{ reason: "closed on remote" }`.
    - Nếu lỗi mạng/401/5xx → ghi nhớ lỗi gần nhất theo feature và chỉ `notify` **1 lần** cho mỗi lý do khác nhau (giống cơ chế báo lỗi của `Inbox`), không làm `HALTED` feature và không chặn các feature khác.
- Có lệnh `/git poll` để người dùng ép kiểm tra ngay lập tức mà không cần đợi 30s.

#### Điểm nối cho Plan 2 (Auto Deploy, Monitor & Report)
- Khi `WAITING_MERGE` nhận `PR_MERGED`, state machine lưu đầy đủ thông tin merge (`f.pr.merged_by`, `f.pr.merged_at`, `f.pr.merge_commit`, `f.pr.url`, `f.pr.branch`, `f.pr.base`) vào `Feature` và trả về action `new Deploy()`.
- Trong Plan 1, `execute` của `Deploy` vẫn giữ hành vi hiện tại (phát `DEPLOYED` và thông báo feature đã hoàn tất sau khi Owner merge), đồng thời đã mang sẵn `merge_commit` & `base` trên `Feature` để Plan 2 thay phần thân của `Deploy` bằng Auto Deploy + Resource Monitor + Report mà không phải sửa lại state machine của Git/PR.

---

### 5.6. Cấu hình, Lệnh `/git`, API & Web UI

#### Lưu trữ `<home>/git.json` (`src/core/git_config.ts`)
```json
{
  "on": true,
  "poll_interval_s": 30,
  "hosts": {
    "gitlab": { "url": "https://gitlab.com", "token": "...", "user": "alice" },
    "github": { "url": "https://github.com", "token": "...", "user": "alice" }
  }
}
```
- File được ghi với quyền `0o600` (chỉ chủ máy đọc được), không bao giờ nằm trong repo.
- Hỗ trợ thay đổi URL cho GitLab self-hosted (vd: `https://gitlab.company.local`).

#### Lệnh `/git` (`src/ui/commands/git.ts`)
- `/git` — xem trạng thái các host đã nối, remote phát hiện của repo hiện tại, các MR/PR đang chờ merge.
- `/git gitlab <token> [url]` — xác thực qua `verify()`, lưu cấu hình GitLab (mặc định `https://gitlab.com`). **Chỉ chạy trên Web UI.**
- `/git github <token> [url]` — xác thực qua `verify()`, lưu cấu hình GitHub (mặc định `https://github.com`). **Chỉ chạy trên Web UI.**
- `/git disconnect <gitlab|github>` — xóa cấu hình host.
- `/git on | off` — bật/tắt tính năng git hosting & polling.
- `/git interval <seconds>` — đổi chu kỳ polling (10–3600s).
- `/git poll` — kiểm tra trạng thái các MR/PR đang chờ ngay lập tức.
- `/git retry <fid>` — thử đẩy lại nhánh & mở MR/PR cho feature đang ở trạng thái `ship_failed` (không phải chạy lại 5 bước SDLC).

#### Chính sách bảo mật `secretRefusal` (`src/ui/commands/table.ts`)
- Bổ sung vào `secretRefusal(said, via)` cho mọi đường vào ngoài `"web"` (VS Code, Telegram, Discord, Slack):
  - Chặn các lệnh `/git gitlab ...`, `/git github ...`.
  - Chặn mọi chuỗi chứa prefix token phổ biến: `glpat-`, `ghp_`, `github_pat_`.
- Các lệnh không mang bí mật (`/git`, `/git poll`, `/git retry <fid>`) vẫn dùng được từ mọi gateway (Web, VS Code, Telegram, Discord, Slack), giống mẫu của `/inbox`.

#### HTTP API & Web UI
- `GET /api/git` → `GitStatus` (`{ on, poll_interval_s, remote: { provider, baseUrl, projectPath } | null, hosts: [{ provider, url, connected, user, error }] }` — **không bao giờ chứa token**).
- `POST /api/git` → nhận `{ command }` bắt đầu bằng `/git`, chạy qua `Commands.run` với `via: "web"` và thu câu trả lời (giống pattern của `/api/inbox` và `/api/settings`).
- **Settings › Connections (`web/src/components/Connections.tsx`):** thêm thẻ **Git Hosting** cho GitLab (đặt đầu tiên) và GitHub — nhập URL (tuỳ chọn cho self-hosted) + Token, nút Connect / Disconnect, bật/tắt On/Off, nút Check now (`/git poll`), hiển thị remote tự nhận diện của repo hiện tại.
- **Pane Work / Feature card:** khi feature có `pr`, hiển thị nút/link tới MR/PR (`!42` cho GitLab, `#42` cho GitHub) kèm nhãn trạng thái (`Waiting for merge`, `Merged`, `Closed`); khi ở `ship_failed`, hiển thị lý do lỗi và nút **Retry PR** gọi `/git retry <fid>`.

---

## 6. Chiến lược kiểm thử (100% Offline)

1. **`tests/git_host.test.ts`:**
   - Test `parseRemote` cho đủ dạng SSH/HTTPS của `gitlab.com`, GitLab self-hosted có subgroup, `github.com`, URL có port, URL không hợp lệ.
   - Test `GitLabHost` và `GitHubHost` với `fetch` giả: `verify`, `findOpenPR`, `createPR` (cả draft + labels), `getPR` (`open` / `merged` / `closed`), xử lý HTTP 401/404/500 mà không lộ token.
2. **`tests/worktree.test.ts`:**
   - Tạo repo git thật + bare remote cục bộ trong `/tmp` (không mạng): test `create`, `setup` command, `commitAndPush` (có thay đổi, không có thay đổi, push lên bare remote thật), `remove`, và tính idempotent sau restart.
3. **`tests/orchestrator_git.test.ts`:**
   - Test state machine thuần (`SHIPPING`, `WAITING_MERGE`, `PR_OPENED`, `PR_MERGED`, `PR_CLOSED`, `PR_FAILED`, `inFlight` restart recovery, tương thích ngược khi `ship_pr = false`).
   - Test tích hợp `Orchestrator` + `FakeBrain` + `FakeGitHost` + bare remote cục bộ: chạy trọn flow → `DONE_GATE` approved → commit & push vào worktree → mở MR → `pollPRs()` phát hiện merged → dọn worktree → `DEPLOYED`.
   - Test `pollPRs()` khi API lỗi tạm thời (báo lỗi 1 lần, không halt, lần sau hết lỗi vẫn merge bình thường) và khi MR bị close không merge (`DECLINED`).
4. **`tests/git_commands.test.ts`:**
   - Test `/git` commands, `GET/POST /api/git` không lộ token, `secretRefusal` chặn `glpat-`/`ghp_`/`github_pat_`/`/git gitlab` ở editor & chat apps, chế độ company server trả 404/unavailable.
5. **Kiểm tra toàn hệ thống:**
   - `tests/layers.test.ts` đảm bảo mọi module mới đúng tầng.
   - `npm run check`, `npm run lint`, `npm test`, `cd web && npm run build`.

---

## 7. Phần để ngỏ cho người cài đặt (Left to the Builder)

- Cách đặt bố cục chi tiết (CSS class, spacing) của thẻ **Git Hosting** trong `Connections.tsx` miễn tuân theo design system hiện tại (dark theme mặc định, không dùng tím, màu nhấn vàng).
- Thứ tự và format chi tiết các mục Markdown bên trong `prBody(f, limits)` (miễn có đủ Spec summary, danh sách thay đổi theo task, kết quả checks và ghi chú QA/Security).
- Cách gom nhóm helper nội bộ trong `src/integrations/git_host.ts` (1 file hay tách helper nội bộ, miễn không vi phạm quy tắc tầng).
