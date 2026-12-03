# Kế hoạch triển khai Git Hosting & Merge Request / Pull Request

> **Dành cho agent thực thi:** BẮT BUỘC dùng sub-skill: superpowers:subagent-driven-development (khuyến nghị) hoặc superpowers:executing-plans để triển khai kế hoạch này theo từng task. Các bước dùng cú pháp checkbox (`- [ ]`) để theo dõi.

**Mục tiêu:** Cô lập mỗi lượt chạy Feature Flow trong một git worktree riêng của feature, tự động commit/push và mở GitLab MR (ưu tiên) hoặc GitHub PR sau `DONE_GATE`, rồi polling định kỳ trên server cục bộ cho tới khi Owner merge (`PR_MERGED` → `DEPLOYING`, sẵn sàng cho Plan 2: Auto Deploy & Monitor).

**Kiến trúc:** Thêm integration `GitHost` theo Strategy (`GitLabHost`, `GitHubHost`, `FakeGitHost`) ở Layer 1; một helper thuần cho git worktree + push an toàn token (`repo/worktree.ts`) và bộ đọc mục `[git]` của checks.toml (`repo/checks.ts`) ở Layer 2; kho credential `<home>/git.json` (`core/git_config.ts`) ở Layer 2; sau đó mở rộng `Orchestrator` (Layer 7) với các state `SHIPPING` / `SHIP_FAILED` / `WAITING_MERGE`, chạy cô lập trong worktree (bỏ qua `editorKit` với feature dùng git), ship PR idempotent có retry backoff, và polling theo đồng hồ của server, nối với `/git`, `/api/git` và Web UI.

**Công nghệ:** TypeScript trên Node.js ≥ 24 (không bước build server, `fetch` có sẵn, `node:test`), React 19 + Vite (Web UI), `git` CLI cục bộ (`gitRun` / `std/proc`), SQLite (`EventStore`). Không thêm thư viện bên thứ ba nào.

**Spec:** `docs/superpowers/specs/2026-12-03-git-hosting-pr-design.md`

---

## Ràng buộc toàn cục

- **Runtime:** Node.js ≥ 24; mã TypeScript trong `src/` chạy trực tiếp, không có bước build.
- **Không thêm dependency:** Không cài thêm gói bên thứ ba nào ngoài những gì đã có trong `package.json` và `web/package.json`.
- **Quy tắc import 10 tầng (`tests/layers.test.ts`):** Mọi file mới trong `src/` phải được khai báo trong `LAYERS` và chỉ import từ các tầng bên trong hơn hẳn (không cùng tầng, không tầng ngoài; file trong package `orchestrator` hoặc `ui` được import lẫn nhau).
- **Chỉ test offline:** Mọi test trong `npm test` chạy không cần mạng, dùng `FakeBrain`, `FakeGitHost`, `fetch` giả và repo git bare cục bộ tạm (`git init --bare`).
- **Agent không bao giờ commit:** Theo `CLAUDE.md`, agent triển khai không chạy `git commit`; kiểm từng task bằng `npm run check`, `npm run lint` và `npm test` (thêm `cd web && npm run build` khi sửa UI), việc commit để người làm.
- **Quy tắc đặt tên & UI:** Không đặt `"Claude"` vào tên sản phẩm/tính năng/nhánh (`luxebots/<fid>-<run4>`); Web UI giữ nền tối mặc định, không dùng màu tím, vàng là màu nhấn duy nhất; mọi file dùng LF; mã/comment bằng tiếng Anh, `docs/` bằng tiếng Việt.
- **Bí mật của token:** Không bao giờ để lộ token git trong `GET /api/git`, `.git/config`, argv của tiến trình, log trace/UI hay chuỗi lỗi; chặn `/git gitlab|github` và `glpat-`/`ghp_`/`github_pat_` ngoài `"web"` qua `secretRefusal`.
- **Tương thích ngược:** Project không dùng git, server công ty (`luxebots serve`) và app nhẹ của terminal (`light = true`) phải chạy như cũ.

---

## Trọng tâm review

1. **GitLab subgroup lồng nhau & URL self-hosted có cổng/hostname không chuẩn:** `parseRemote` phải khớp hostname self-hosted đã cấu hình dù domain không có `"gitlab"`, và `GitLabHost` phải URL-encode toàn bộ đường dẫn `group/subgroup/repo` (`team%2Fsub%2Frepo`) trong URL API v4. *(Ghim ở Task 2.)*
2. **Xoá token khỏi lỗi của git CLI & HTTP:** stderr của `git push` lỗi hoặc body lỗi HTTP có chứa token phải được lọc để không chuỗi token nào xuất hiện trong `GitHostError`, `WorktreeError`, thông báo chat hay `GET /api/git`. *(Ghim ở Task 2, 4, 5.)*
3. **Idempotent khi crash / restart trong `SHIPPING`:** Nếu server dừng sau `git commit`/`git push` hoặc sau `createPR` mà trước khi ghi `PR_OPENED`, `inFlight()` chạy lại `ShipPR`; `commitAndPush` phải thành công khi nhánh đã có commit vượt base và worktree sạch, và `findOpenPR(branch, base)` phải nhận lại MR/PR đã có thay vì tạo bản trùng. *(Ghim ở Task 4, 7.)*
4. **Đường dẫn worktree so với `projectDir` của repo chính & việc bỏ qua `editorKit` của VS Code:** Với `f.git !== null`, `AgentRunner` phải ép `kit = null` (bỏ qua `editorKit` của VS Code), chạy agent/lệnh kiểm/staging/record trong `worktreePath`, trong khi lưu snapshot `Undo` dưới `projectDir(mainRepo)` để `rehold()` và `dropUndo()` vẫn khớp với thư mục của project. *(Ghim ở Task 7.)*
5. **Changeset rỗng / thiếu remote / `/delete` khi MR đang mở:** Ship một feature không có khác biệt ròng so với base phải chuyển gọn sang `SHIP_FAILED` kèm thông báo rõ; `/delete <fid>` phải từ chối feature ở `SHIPPING` hoặc `WAITING_MERGE`, và sinh hậu tố nhánh `<run4>` mới khi khởi động lại từ các state khác. *(Ghim ở Task 4, 6, 7.)*

---

## Bản đồ file

- **Tạo mới:**
  - `src/integrations/git_host.ts` (Layer 1) — giao diện `GitHost`, `parseRemote`, `GitLabHost`, `GitHubHost`, `FakeGitHost`, `GitHostError`, `scrubToken`
  - `src/repo/worktree.ts` (Layer 2) — helper tạo/setup/commit/push an toàn token/xoá git worktree theo từng feature
  - `src/core/git_config.ts` (Layer 2) — lưu `<home>/git.json`, lưu token (`0o600`), dựng status
  - `src/ui/commands/git.ts` (Layer 9) — handler của lệnh `/git`
  - `tests/git_host.test.ts` — unit test cho `parseRemote`, `GitLabHost`, `GitHubHost`, việc xoá token
  - `tests/worktree.test.ts` — test tích hợp với repo bare cục bộ cho vòng đời worktree & push
  - `tests/git_config.test.ts` — unit test cho việc lưu file `GitConfig` & status đã xoá token
  - `tests/orchestrator_git.test.ts` — test máy trạng thái thuần + `Orchestrator` đầy đủ + `FakeGitHost` + repo bare cục bộ
  - `tests/git_commands.test.ts` — lệnh `/git`, `secretRefusal`, `/api/git`, test 404/không khả dụng trên server công ty
- **Sửa:**
  - `src/core/wire.ts` (Layer 0) — thêm `GitProvider`, `PRState`, `FeaturePR`, `GitHostStatus`, `GitStatus`; mở rộng `FeatureSummary`
  - `src/repo/checks.ts` (Layer 2) — đọc mục `[git]` tuỳ chọn trong `.luxebots/checks.toml`
  - `src/orchestrator/state.ts` (Layer 7) — thêm `SHIPPING`, `SHIP_FAILED`, `WAITING_MERGE`, các event `PR_*`, action `ShipPR`, `Feature.git`, `Feature.pr`
  - `src/orchestrator/slips.ts` (Layer 7) — thêm `prBody(f, limits)`
  - `src/orchestrator/runner.ts` (Layer 7) — xác định `cwd` là worktree, bỏ qua `editorKit` khi `f.git !== null`, dùng `projectDir(mainRepo)` cho `Undo`
  - `src/orchestrator/service.ts` (Layer 7) — snapshot `git` trong `REQUESTED`, khởi tạo worktree lazily, `ShipPR` có backoff và idempotent, `retryShip`, `pollPRs`, dọn dẹp, chặn `/delete`
  - `src/ui/commands/table.ts`, `index.ts`, `features.ts` (Layer 9) — đăng ký `/git`, mở rộng `secretRefusal`
  - `src/ui/routes/settings.ts`, `features.ts`, `project.ts`, `projects.ts`, `server.ts`, `src/cli.ts` (Layer 9) — nối `GitConfig`, `GET/POST /api/git`, `FeatureSummary.pr`/`branch`, polling PR theo `clock`
  - `web/src/components/Connections.tsx`, `web/src/components/Work.tsx`, `web/src/App.tsx` — thẻ kết nối Git Hosting + liên kết MR/PR & nút Retry
  - `tests/layers.test.ts` — đăng ký `integrations/git_host`, `repo/worktree`, `core/git_config`
  - `CLAUDE.md`, `docs/architecture/core.md`, `docs/architecture/orchestrator.md` — ghi tài liệu các module & state mới

---

### Task 1: Kiểu wire cho Git Hosting & PR của feature

**File:**
- Sửa: `src/core/wire.ts:23-43` và thêm các kiểu git status ở cuối file (trước `REPO_HEADER`)
- Test: `tests/git_host.test.ts` (kiểm kiểu qua `npm run check`)

**Giao diện:**
- Dùng: không có (Layer 0, chỉ có kiểu)
- Tạo ra:
  - `export type GitProvider = "gitlab" | "github";`
  - `export type PRState = "open" | "merged" | "closed";`
  - `export interface FeaturePR { provider: GitProvider; number: number; url: string; state: PRState; branch: string; base: string; merged_by: string | null; merged_at: string | null; merge_commit: string | null; }`
  - `export interface GitRemoteView { provider: GitProvider; base_url: string; project_path: string; }`
  - `export interface GitHostStatus { provider: GitProvider; url: string; connected: boolean; user: string; error: string; }`
  - `export interface GitStatus { on: boolean; poll_interval_s: number; remote: GitRemoteView | null; hosts: GitHostStatus[]; }`
  - `FeatureSummary` thêm các trường tuỳ chọn/có thể null: `branch: string | null; pr: FeaturePR | null;`

- [ ] **Bước 1: Thêm các kiểu vào `src/core/wire.ts`**

Thêm `GitProvider`, `PRState`, `FeaturePR`, `GitRemoteView`, `GitHostStatus` và `GitStatus` vào `src/core/wire.ts`, đồng thời thêm `branch: string | null;` và `pr: FeaturePR | null;` vào `FeatureSummary`.

- [ ] **Bước 2: Tạm cập nhật `summary()` trong `src/ui/routes/features.ts:35-51` để `tsc` vẫn xanh**

Trả `branch: null, pr: null` trong `summary()` (Task 8 sẽ nối `f.git?.branch ?? null` và `f.pr` khi `Feature` đã có các trường đó).

- [ ] **Bước 3: Kiểm tra typecheck và các test hiện có vẫn qua**

Chạy: `npm run check && npm run lint`
Kỳ vọng: 0 lỗi.

---

### Task 2: Adapter `GitHost` (`GitLabHost`, `GitHubHost`, `FakeGitHost`, `parseRemote`)

**File:**
- Tạo mới: `src/integrations/git_host.ts`
- Sửa: `tests/layers.test.ts:11-24` (thêm `"integrations/git_host"` vào Layer 1)
- Test: `tests/git_host.test.ts`

**Giao diện:**
- Dùng: `GitProvider`, `PRState`, `FeaturePR` từ `../core/wire.ts`; `errorText` từ `../std/compat.ts`
- Tạo ra:
  - `export interface RemoteRef { readonly provider: GitProvider; readonly baseUrl: string; readonly projectPath: string; }`
  - `export interface CreatePRInput { readonly branch: string; readonly base: string; readonly title: string; readonly body: string; readonly draft?: boolean; readonly labels?: readonly string[]; }`
  - `export type PR = FeaturePR;`
  - `export class GitHostError extends Error { readonly status: number | null; readonly transient: boolean; }`
  - `export interface GitHost { readonly provider: GitProvider; verify(): Promise<{ user: string }>; findOpenPR(branch: string, base: string): Promise<PR | null>; createPR(input: CreatePRInput): Promise<PR>; getPR(number: number): Promise<PR>; }`
  - `export function scrubToken(text: string, token: string): string`
  - `export function parseRemote(remoteUrl: string, configured?: Partial<Record<GitProvider, string>>): RemoteRef | null`
  - `export class GitLabHost implements GitHost` (hàm khởi tạo `(baseUrl: string, projectPath: string, token: string, fetchFn?: typeof fetch)`)
  - `export class GitHubHost implements GitHost` (hàm khởi tạo `(baseUrl: string, projectPath: string, token: string, fetchFn?: typeof fetch)`)
  - `export class FakeGitHost implements GitHost` (bản giả trong bộ nhớ, có các helper `markMerged(num, by, sha)`, `markClosed(num)`, `failNext(err)` cho test)

- [ ] **Bước 1: Viết test thất bại trong `tests/git_host.test.ts`**

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FakeGitHost,
  GitHostError,
  GitHubHost,
  GitLabHost,
  parseRemote,
  scrubToken,
} from "../src/integrations/git_host.ts";

test("test_parseRemote_handles_gitlab_subgroups_github_and_self_hosted_urls", () => {
  assert.deepEqual(parseRemote("git@gitlab.com:team/sub/api.git"), {
    provider: "gitlab",
    baseUrl: "https://gitlab.com",
    projectPath: "team/sub/api",
  });
  assert.deepEqual(parseRemote("https://github.com/acme/web.git"), {
    provider: "github",
    baseUrl: "https://github.com",
    projectPath: "acme/web",
  });
  // Self-hosted GitLab whose domain does not contain "gitlab", with custom port
  assert.deepEqual(
    parseRemote("ssh://git@code.corp.local:2222/platform/core/svc.git", {
      gitlab: "https://code.corp.local",
    }),
    {
      provider: "gitlab",
      baseUrl: "https://code.corp.local",
      projectPath: "platform/core/svc",
    },
  );
  assert.deepEqual(
    parseRemote("https://code.corp.local:8443/platform/core/svc.git", {
      gitlab: "https://code.corp.local:8443",
    }),
    {
      provider: "gitlab",
      baseUrl: "https://code.corp.local:8443",
      projectPath: "platform/core/svc",
    },
  );
  assert.equal(parseRemote("https://unknown.example/foo/bar.git"), null);
});

test("test_gitlab_host_encodes_subgroup_path_creates_and_polls_mr_without_leaking_token", async () => {
  const token = "glpat-super-secret-12345";
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url, method, headers, body: init?.body ? String(init.body) : undefined });
    if (url.endsWith("/api/v4/user")) {
      return new Response(JSON.stringify({ username: "alice" }), { status: 200 });
    }
    if (url.includes("/merge_requests?state=opened")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (method === "POST" && url.endsWith("/merge_requests")) {
      return new Response(
        JSON.stringify({
          iid: 17,
          web_url: "https://code.corp.local/team/sub/api/-/merge_requests/17",
          state: "opened",
          source_branch: "luxebots/abcd1234-a1b2",
          target_branch: "main",
        }),
        { status: 201 },
      );
    }
    if (url.endsWith("/merge_requests/17")) {
      return new Response(
        JSON.stringify({
          iid: 17,
          web_url: "https://code.corp.local/team/sub/api/-/merge_requests/17",
          state: "merged",
          source_branch: "luxebots/abcd1234-a1b2",
          target_branch: "main",
          merged_by: { username: "owner" },
          merged_at: "2026-12-03T11:00:00Z",
          merge_commit_sha: "deadbeef1234",
        }),
        { status: 200 },
      );
    }
    return new Response(`bad token ${token}`, { status: 401 });
  };

  const host = new GitLabHost("https://code.corp.local", "team/sub/api", token, fakeFetch);
  assert.deepEqual(await host.verify(), { user: "alice" });
  assert.equal(await host.findOpenPR("luxebots/abcd1234-a1b2", "main"), null);
  const pr = await host.createPR({
    branch: "luxebots/abcd1234-a1b2",
    base: "main",
    title: "Add 2FA",
    body: "Spec summary",
    draft: true,
    labels: ["luxebots", "feature"],
  });
  assert.equal(pr.number, 17);
  assert.equal(pr.state, "open");
  assert.ok(calls[2].url.includes("/projects/team%2Fsub%2Fapi/merge_requests"));
  assert.equal(calls[2].headers["private-token"], token);
  const posted = JSON.parse(calls[2].body!);
  assert.equal(posted.title, "Draft: Add 2FA");
  assert.equal(posted.labels, "luxebots,feature");
  assert.equal(posted.remove_source_branch, true);

  const merged = await host.getPR(17);
  assert.equal(merged.state, "merged");
  assert.equal(merged.merged_by, "owner");
  assert.equal(merged.merge_commit, "deadbeef1234");

  // Token redaction on error
  await assert.rejects(
    () => host.getPR(999),
    (e: unknown) => {
      assert.ok(e instanceof GitHostError);
      assert.equal(e.status, 401);
      assert.equal(e.transient, false);
      assert.ok(!e.message.includes(token));
      return true;
    },
  );
  assert.ok(!scrubToken(`err ${token} ok`, token).includes(token));
});

test("test_github_host_creates_labels_and_detects_merged_vs_closed_and_5xx_transient", async () => {
  const token = "ghp_secret999";
  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.endsWith("/user")) return new Response(JSON.stringify({ login: "bob" }), { status: 200 });
    if (method === "POST" && url.endsWith("/pulls")) {
      return new Response(
        JSON.stringify({
          number: 42,
          html_url: "https://github.com/acme/web/pull/42",
          state: "open",
          merged: false,
          head: { ref: "luxebots/f1-aaaa" },
          base: { ref: "main" },
        }),
        { status: 201 },
      );
    }
    if (method === "POST" && url.endsWith("/issues/42/labels")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.endsWith("/pulls/42")) {
      return new Response(
        JSON.stringify({
          number: 42,
          html_url: "https://github.com/acme/web/pull/42",
          state: "closed",
          merged: false,
          merged_at: null,
          head: { ref: "luxebots/f1-aaaa" },
          base: { ref: "main" },
        }),
        { status: 200 },
      );
    }
    return new Response("upstream timeout", { status: 502 });
  };
  const host = new GitHubHost("https://github.com", "acme/web", token, fakeFetch);
  assert.deepEqual(await host.verify(), { user: "bob" });
  const pr = await host.createPR({
    branch: "luxebots/f1-aaaa",
    base: "main",
    title: "Fix bug",
    body: "Details",
    labels: ["luxebots"],
  });
  assert.equal(pr.number, 42);
  assert.ok(calls.some((c) => c.startsWith("POST https://api.github.com/repos/acme/web/issues/42/labels")));
  const closed = await host.getPR(42);
  assert.equal(closed.state, "closed");

  await assert.rejects(
    () => host.getPR(500),
    (e: unknown) => e instanceof GitHostError && e.status === 502 && e.transient === true,
  );
});

test("test_fake_git_host_tracks_open_merged_closed_and_findOpenPR", async () => {
  const fake = new FakeGitHost("gitlab");
  const pr = await fake.createPR({ branch: "b1", base: "main", title: "T", body: "B" });
  assert.equal((await fake.findOpenPR("b1", "main"))?.number, pr.number);
  fake.markMerged(pr.number, "owner", "abc123");
  assert.equal((await fake.getPR(pr.number)).state, "merged");
  assert.equal(await fake.findOpenPR("b1", "main"), null);
});
```

- [ ] **Bước 2: Chạy test để xác nhận nó thất bại**

Chạy: `node --test --import ./tests/support/setup.ts tests/git_host.test.ts`
Kỳ vọng: FAIL do không tìm thấy module `../src/integrations/git_host.ts`.

- [ ] **Bước 3: Đăng ký `"integrations/git_host"` trong `tests/layers.test.ts` (Layer 1) và cài `src/integrations/git_host.ts`**

Cài `scrubToken`, `parseRemote`, `GitHostError` (`transient = status === null || status === 429 || status >= 500`), `GitLabHost` (API v4, `PRIVATE-TOKEN`, `encodeURIComponent(projectPath)`), `GitHubHost` (`https://api.github.com` cho `github.com`, ngược lại `${baseUrl}/api/v3`, `Authorization: Bearer`) và `FakeGitHost`. Đặt timeout 20s cho mỗi request HTTP bằng `AbortSignal.timeout(20_000)`. Luôn chạy `scrubToken` trên mọi body/thông báo lỗi trước khi dựng `GitHostError`.

- [ ] **Bước 4: Chạy test & kiểm tra**

Chạy: `node --test --import ./tests/support/setup.ts tests/git_host.test.ts tests/layers.test.ts && npm run check && npm run lint`
Kỳ vọng: PASS.

---

### Task 3: Khai báo `[git]` tuỳ chọn trong `.luxebots/checks.toml`

**File:**
- Sửa: `src/repo/checks.ts:55-82,204-248`
- Test: `tests/checks.test.ts` (thêm test cho `[git]`)

**Giao diện:**
- Dùng: các hàm có sẵn `parseToml`, `argvOf`, `seconds`, `dict`, `list` trong `src/repo/checks.ts`
- Tạo ra:
  - `export interface GitDecl { readonly base: string | null; readonly remote: string; readonly draft: boolean; readonly labels: readonly string[]; readonly setup: readonly string[] | null; readonly setup_timeout: number; }`
  - `Checks.git: GitDecl | null` (mặc định là `null` trong `newChecks()`)

- [ ] **Bước 1: Thêm test thất bại vào `tests/checks.test.ts`**

Thêm các test khẳng định:
1. `[git]` hợp lệ với `base = "develop"`, `remote = "upstream"`, `draft = true`, `labels = ["luxebots"]`, `setup = ["npm", "ci"]`, `setup_timeout = 120` được đọc thành `Checks.git`.
2. `[git]` thiếu trường (ví dụ chỉ có `base = "main"`) lấy mặc định `remote: "origin"`, `draft: false`, `labels: []`, `setup: null`, `setup_timeout: 300`.
3. Giá trị không hợp lệ (`draft = "yes"`, `labels = [1]`, `setup_timeout = 0`, `base = ""`, `remote = ""`) ném `ValueError` nêu tên `.luxebots/checks.toml: git.<field>`.
4. Repo không có `[git]` thì `git: null`.

- [ ] **Bước 2: Chạy test để xác nhận nó thất bại**

Chạy: `node --test --import ./tests/support/setup.ts tests/checks.test.ts`
Kỳ vọng: FAIL (thiếu thuộc tính `git` trên `Checks`).

- [ ] **Bước 3: Cài `gitDecl(d: Json): GitDecl` và nối vào `load()` & `newChecks()` trong `src/repo/checks.ts`**

Kiểm từng trường, báo `ValueError` rõ ràng theo quy ước sẵn có của `checks.ts` (`git.base: a non-empty string`, `git.remote: a non-empty string`, `git.draft: true or false`, `git.labels: a list of strings`, `git.setup_timeout: a positive number of seconds`).

- [ ] **Bước 4: Chạy test & kiểm tra**

Chạy: `node --test --import ./tests/support/setup.ts tests/checks.test.ts && npm run check && npm run lint`
Kỳ vọng: PASS.

---

### Task 4: Vòng đời `Worktree` theo từng feature, commit & push an toàn token

**File:**
- Tạo mới: `src/repo/worktree.ts`
- Sửa: `tests/layers.test.ts:25-34` (thêm `"repo/worktree"` vào Layer 2)
- Test: `tests/worktree.test.ts`

**Giao diện:**
- Dùng: `git`, `gitRun` từ `./repo.ts`; `exec` từ `../std/proc.ts`; `scrubToken` từ `../integrations/git_host.ts`; `GitProvider` từ `../core/wire.ts`; `errorText`, `isDir`, `ValueError` từ `../std/compat.ts`
- Tạo ra:
  - `export class WorktreeError extends Error { readonly transient: boolean; }`
  - `export interface PushAuth { readonly provider: GitProvider; readonly baseUrl: string; readonly token: string; }`
  - `export function makeBranchName(featureId: string, runTag: string, title?: string): string` — trả về `luxebots/<fid>-<run4>` (hoặc `luxebots/<fid>-<run4>-<slug>` cắt ở 48 ký tự, chỉ gồm `[a-z0-9-]`)
  - `export async function remoteUrl(repo: string, remote = "origin"): Promise<string | null>`
  - `export async function defaultBase(repo: string, remote = "origin"): Promise<string>` — kiểm `git symbolic-ref refs/remotes/<remote>/HEAD`, nếu không có thì lấy nhánh hiện tại `git rev-parse --abbrev-ref HEAD`, cuối cùng là `"main"`
  - `export async function createWorktree(opts: { repo: string; dir: string; branch: string; base: string; remote: string; auth?: PushAuth | null; setup?: readonly string[] | null; setupTimeoutS?: number; signal?: AbortSignal }): Promise<{ fetched: boolean; note: string | null }>`
  - `export async function commitAndPush(opts: { dir: string; branch: string; base: string; remote: string; message: string; auth?: PushAuth | null; signal?: AbortSignal }): Promise<{ commit: string; committed: boolean }>`
  - `export async function removeWorktree(repo: string, dir: string, branch?: string | null): Promise<void>`

- [ ] **Bước 1: Viết test thất bại trong `tests/worktree.test.ts`**

Tạo một helper khởi tạo remote bare cục bộ thật (`git init --bare`) và một repo làm việc đã clone trong `mkdtempSync(path.join(tmpdir(), "luxebots-wt-"))`, có commit đầu tiên trên `main`. Viết các test:
1. `test_makeBranchName_sanitizes_and_limits_length`: kiểm định dạng `luxebots/<fid>-<run4>`, bỏ ký tự không an toàn/dấu chấm, tôn trọng giới hạn 48 ký tự.
2. `test_createWorktree_isolates_main_repo_and_runs_setup`: sửa một file untracked trong repo chính, tạo worktree trên `luxebots/f1-a1b2`, kiểm file đang sửa dở của repo chính KHÔNG có trong worktree và lệnh setup đã chạy bên trong worktree.
3. `test_commitAndPush_commits_and_pushes_to_bare_remote_and_is_idempotent_on_retry`: sửa file trong worktree, gọi `commitAndPush` → kiểm commit có trên remote bare `refs/heads/luxebots/f1-a1b2` và `committed === true`; gọi `commitAndPush` lần hai không có sửa đổi mới (mô phỏng restart sau khi push) → thành công với `committed === false` và cùng SHA commit!
4. `test_commitAndPush_fails_cleanly_when_branch_has_no_changes_vs_base`: tạo worktree không có thay đổi nào, gọi `commitAndPush` → bị từ chối với `WorktreeError` (`transient === false`, thông báo `"no changes to ship in a merge/pull request"`).
5. `test_push_auth_uses_env_extraheader_and_scrubs_token_from_errors`: kiểm `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_0`/`GIT_CONFIG_VALUE_0` (GitLab `oauth2:<token>`, GitHub `x-access-token:<token>`) được truyền mà không sửa `.git/config`, và một lần push lỗi có token trong stderr thì token bị lọc khỏi `WorktreeError.message`.
6. `test_removeWorktree_removes_dir_prunes_and_deletes_local_branch_idempotently`: xoá worktree & nhánh, kiểm thư mục và nhánh đã mất, và gọi `removeWorktree` hai lần không ném lỗi.

- [ ] **Bước 2: Chạy test để xác nhận nó thất bại**

Chạy: `node --test --import ./tests/support/setup.ts tests/worktree.test.ts`
Kỳ vọng: FAIL do không tìm thấy module `../src/repo/worktree.ts`.

- [ ] **Bước 3: Đăng ký `"repo/worktree"` trong `tests/layers.test.ts` (Layer 2) và cài `src/repo/worktree.ts`**

Các chi tiết cài đặt chính:
- Dựng env xác thực qua helper `gitAuthEnv(remoteUrl, auth)`: chỉ chèn `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=http.${baseUrl}.extraHeader`, `GIT_CONFIG_VALUE_0=Authorization: Basic ${Buffer.from(`${user}:${token}`).toString("base64")}` (với `user = provider === "gitlab" ? "oauth2" : "x-access-token"`) khi `remoteUrl` bắt đầu bằng `http://` hoặc `https://`; luôn đặt `GIT_TERMINAL_PROMPT: "0"`.
- Chạy các lệnh git ghi (`fetch`, `worktree add`, `add`, `commit`, `push`, `worktree remove`, `worktree prune`, `branch -D`) qua `std/proc.ts` `exec` (để `AbortSignal` và `env` tuỳ chỉnh hoạt động gọn) và luôn lọc `auth?.token` khỏi stderr trước khi ném `WorktreeError`.
- Đặt `WorktreeError.transient = true` khi stderr khớp mẫu mạng/timeout/5xx (`Could not resolve host`, `Connection timed out`, `Connection refused`, `Failed to connect`, `The requested URL returned error: 5`, `RPC failed`, `timed out`), còn lại là `false`.
- Trong `commitAndPush`: nếu `git status --porcelain` không rỗng, chạy `git commit` (chỉ truyền `-c user.name=luxebots -c user.email=luxebots@local` khi `git config user.name` / `user.email` chưa được đặt). Nếu working tree sạch, kiểm `git rev-list --count <baseRef>..HEAD`: nếu bằng `0`, ném `new WorktreeError("no changes to ship in a merge/pull request", false)`. Sau đó chạy `git push -u <remote> HEAD:refs/heads/<branch>`.

- [ ] **Bước 4: Chạy test & kiểm tra**

Chạy: `node --test --import ./tests/support/setup.ts tests/worktree.test.ts tests/layers.test.ts && npm run check && npm run lint`
Kỳ vọng: PASS.

---

### Task 5: Kho `GitConfig` lưu bền (`<home>/git.json`)

**File:**
- Tạo mới: `src/core/git_config.ts`
- Sửa: `tests/layers.test.ts:25-34` (thêm `"core/git_config"` vào Layer 2)
- Test: `tests/git_config.test.ts`

**Giao diện:**
- Dùng: `GitHostStatus`, `GitProvider`, `GitRemoteView`, `GitStatus` từ `./wire.ts`; `GitHost`, `GitHubHost`, `GitLabHost`, `parseRemote`, `RemoteRef` từ `../integrations/git_host.ts`; `readJson`, `ValueError` từ `../std/compat.ts`
- Tạo ra:
  - `export interface SavedHost { readonly url: string; readonly token: string; readonly user: string; readonly error: string; }`
  - `export class GitConfig`
    - hàm khởi tạo `(file: string, opts?: { fetchFn?: typeof fetch; hostFactory?: (ref: RemoteRef, token: string) => GitHost })`
    - `on(): boolean`, `setOn(on: boolean): void`
    - `pollIntervalS(): number`, `setPollIntervalS(s: number): void` (kiểm số nguyên trong khoảng 10–3600)
    - `configuredUrls(): Partial<Record<GitProvider, string>>`
    - `get(provider: GitProvider): SavedHost | null`
    - `connect(provider: GitProvider, token: string, url?: string): Promise<{ user: string; url: string }>` (gọi `host.verify()` trước khi lưu; ghi file với mode `0o600`)
    - `disconnect(provider: GitProvider): boolean`
    - `setError(provider: GitProvider, error: string): void`
    - `resolve(remoteUrl: string): { ref: RemoteRef; host: GitHost; token: string } | null`
    - `status(remoteUrl?: string | null): GitStatus` (trả các host theo thứ tự `["gitlab", "github"]`, **không bao giờ chứa token**)

- [ ] **Bước 1: Viết test thất bại trong `tests/git_config.test.ts`**

Kiểm thử:
1. Trạng thái mặc định khi thiếu file: `on === true`, `poll_interval_s === 30`, cả `gitlab` lẫn `github` đều `connected: false` trong `status()`.
2. `connect("gitlab", "glpat-abc", "https://git.corp.local/")` cắt dấu gạch chéo cuối, xác thực qua `hostFactory`/`fetchFn` được tiêm vào, ghi xuống đĩa với `0o600`, nạp lại gọn trong một instance `GitConfig(file)` mới, và `JSON.stringify(cfg.status())` KHÔNG BAO GIỜ chứa `"glpat-abc"`.
3. `resolve("git@git.corp.local:org/sub/repo.git")` trả về `GitLabHost` + `RemoteRef` khớp.
4. `setPollIntervalS(5)` và `setPollIntervalS(9999)` ném `ValueError`; `disconnect("gitlab")` chỉ xoá mục GitLab.
5. File JSON hỏng ném `ValueError` nêu tên file (qua `readJson`).

- [ ] **Bước 2: Chạy test để xác nhận nó thất bại**

Chạy: `node --test --import ./tests/support/setup.ts tests/git_config.test.ts`
Kỳ vọng: FAIL do không tìm thấy module `../src/core/git_config.ts`.

- [ ] **Bước 3: Đăng ký `"core/git_config"` trong `tests/layers.test.ts` (Layer 2) và cài `src/core/git_config.ts`**

Ghi `<home>/git.json` nguyên tử (`writeFileSync` với `{ mode: 0o600 }` + `chmodSync(file, 0o600)` trên POSIX). URL mặc định: `"https://gitlab.com"` cho GitLab, `"https://github.com"` cho GitHub. Kiểm URL bắt đầu bằng `http://` hoặc `https://` và cắt dấu `/` cuối.

- [ ] **Bước 4: Chạy test & kiểm tra**

Chạy: `node --test --import ./tests/support/setup.ts tests/git_config.test.ts tests/layers.test.ts && npm run check && npm run lint`
Kỳ vọng: PASS.

---

### Task 6: Máy trạng thái thuần của Orchestrator & bộ dựng mô tả PR

**File:**
- Sửa: `src/orchestrator/state.ts:45-190,460-585,980-1017`
- Sửa: `src/orchestrator/slips.ts` (thêm `prBody`)
- Test: `tests/orchestrator_git.test.ts` (unit test máy trạng thái trước)

**Giao diện:**
- Dùng: `FeaturePR`, `GitProvider` từ `../core/wire.ts`; các hàm có sẵn `Feature`, `step`, `inFlight`, `isOpen`
- Tạo ra trong `src/orchestrator/state.ts`:
  - `State.SHIPPING = "shipping"`, `State.SHIP_FAILED = "ship_failed"`, `State.WAITING_MERGE = "waiting_merge"`
  - `EventKind.PR_OPENED = "pr_opened"`, `EventKind.PR_MERGED = "pr_merged"`, `EventKind.PR_CLOSED = "pr_closed"`, `EventKind.PR_FAILED = "pr_failed"`, `EventKind.PR_RETRY = "pr_retry"`
  - `export interface FeatureGit { readonly branch: string; readonly base: string; readonly remote: string; }`
  - `Requested.git?: FeatureGit`
  - Các mục của `Payloads`:
    - `pr_opened: { provider: GitProvider; number: number; url: string; branch: string; base: string }`
    - `pr_merged: { merged_by: string | null; merged_at: string | null; merge_commit: string | null }`
    - `pr_closed: { reason?: string }`
    - `pr_failed: { reason: string }`
    - `pr_retry: Record<string, never>`
  - `export class ShipPR { readonly kind = "ship_pr"; }` được thêm vào union `Action`
  - `Feature.git: FeatureGit | null = null`, `Feature.pr: FeaturePR | null = null`
  - `isOpen(f)` trả `true` cho `SHIPPING`, `SHIP_FAILED`, `WAITING_MERGE`
  - `inFlight()` theo dõi `case "ship_pr": open.set(EventKind.PR_OPENED, a)` và xoá `EventKind.PR_OPENED` khi gặp cả `PR_OPENED` lẫn `PR_FAILED`
- Tạo ra trong `src/orchestrator/slips.ts`:
  - `export function prBody(f: Feature, limits: Limits): string` — bản tóm tắt Markdown gồm Request, Spec (story & tiêu chí), Changes theo task (tóm tắt, file, lệnh kiểm) và ghi chú QA/Security còn mở (`leftOpen`).

- [ ] **Bước 1: Viết test thất bại cho máy trạng thái & `prBody` trong `tests/orchestrator_git.test.ts`**

Kiểm thử:
1. `test_state_done_approved_without_git_keeps_backward_compatible_deploy_path`: `REQUESTED` không có `git` → ở `DONE_GATE`, `APPROVED` chuyển thẳng sang `DEPLOYING` + `[Deploy]`.
2. `test_state_done_approved_with_git_ships_waits_and_merges_into_deploying`: `REQUESTED` có `git: { branch, base, remote }` → `DONE_GATE` + `APPROVED` → `SHIPPING` + `[ShipPR]` → `PR_OPENED` → `WAITING_MERGE` + `f.pr` đã điền → `PR_MERGED` → `DEPLOYING` + `[Notify, Deploy]` với `f.pr.state === "merged"`, `merge_commit` đã lưu.
3. `test_state_ship_failed_is_recoverable_via_pr_retry`: `SHIPPING` + `PR_FAILED` → `SHIP_FAILED` (`isOpen(f) === true`, `f.halted === reason`) → `PR_RETRY` → `SHIPPING` (`f.halted === ""`, `[ShipPR]`).
4. `test_state_pr_closed_transitions_waiting_merge_to_declined`: `WAITING_MERGE` + `PR_CLOSED` → `DECLINED` (`isOpen(f) === false`, `f.pr.state === "closed"`).
5. `test_inFlight_resumes_ship_pr_but_not_ship_failed_or_waiting_merge`: kiểm `inFlight()` trả `[ShipPR]` khi log kết thúc ở `DONE_GATE` `APPROVED` (có `git`), và trả `[]` sau `PR_FAILED` hoặc `PR_OPENED`.
6. `test_prBody_includes_spec_changes_checks_and_left_open`: khẳng định các mục markdown do `prBody` sinh ra.

- [ ] **Bước 2: Chạy test để xác nhận nó thất bại**

Chạy: `node --test --import ./tests/support/setup.ts tests/orchestrator_git.test.ts`
Kỳ vọng: FAIL (`State.SHIPPING` / `EventKind.PR_OPENED` chưa được định nghĩa).

- [ ] **Bước 3: Cập nhật `src/orchestrator/state.ts` và `src/orchestrator/slips.ts`**

Thêm các state, event, `Payloads` mới, action `ShipPR`, các handler (`onDoneApproved` kiểm `f.git !== null`, `onPrOpened`, `onPrFailed`, `onPrRetry`, `onPrMerged`, `onPrClosed`), cập nhật `inFlight()` và `isOpen()`, và cài `prBody()` trong `src/orchestrator/slips.ts`. Cập nhật `actionName` trong `src/orchestrator/service.ts` nếu câu lệnh switch vét cạn đòi `"ship_pr"`.

- [ ] **Bước 4: Chạy test & kiểm tra**

Chạy: `node --test --import ./tests/support/setup.ts tests/orchestrator_git.test.ts tests/orchestrator.test.ts && npm run check && npm run lint`
Kỳ vọng: PASS.

---

### Task 7: Tích hợp Runner & Service của Orchestrator (worktree, bỏ qua `editorKit`, `ShipPR`, `retryShip`, `pollPRs`, dọn dẹp & chặn `/delete`)

**File:**
- Sửa: `src/orchestrator/runner.ts:156-235,272-310,450-530`
- Sửa: `src/orchestrator/service.ts:60-295,301-345,405-610`
- Test: `tests/orchestrator_git.test.ts` (thêm test tích hợp)

**Giao diện:**
- Dùng: `GitConfig` (`src/core/git_config.ts`), `createWorktree`, `commitAndPush`, `removeWorktree`, `makeBranchName`, `remoteUrl`, `defaultBase`, `WorktreeError` (`src/repo/worktree.ts`), `GitHostError` (`src/integrations/git_host.ts`), `prBody` (`src/orchestrator/slips.ts`)
- Tạo ra:
  - `OrchestratorOptions.git?: GitConfig | null`
  - `RunnerDeps.cwdOf?: (feature_id: string, role: Role) => Promise<string>` và `RunnerDeps.undoRootOf?: (feature_id: string, role: Role) => string`
  - `Orchestrator.retryShip(feature_id: string): Promise<string>` — kiểm `f.state === State.SHIP_FAILED`, phát `EventKind.PR_RETRY`, trả chuỗi xác nhận (hoặc ném `ValueError` khi không ở `SHIP_FAILED`)
  - `Orchestrator.pollPRs(force?: boolean): Promise<number>` — kiểm mọi feature ở `State.WAITING_MERGE` (theo `pollIntervalS` trừ khi `force === true`), phát `PR_MERGED` hoặc `PR_CLOSED`, chỉ thông báo một lần cho mỗi lỗi khác nhau của từng feature và không làm dừng feature, trả số lần chuyển state đã phát
  - `Orchestrator.restart(feature_id: string)` — ném `ValueError` nếu feature ở `State.SHIPPING` hoặc `State.WAITING_MERGE`; ngược lại dọn worktree & nhánh local, snapshot lại `git.branch` mới với hậu tố `<run4>` mới, rồi khởi động lại

- [ ] **Bước 1: Thêm test tích hợp thất bại vào `tests/orchestrator_git.test.ts`**

Dùng remote git bare cục bộ + repo đã clone + `FakeBrain` + `FakeGitHost` + `GitConfig` + `sleep` không chờ:
1. `test_orchestrator_runs_feature_in_worktree_ignores_editorKit_ships_pr_and_polls_merge`:
   - Cấu hình `GitConfig` với `FakeGitHost` (GitLab), đặt một file đang sửa dở trong repo chính, truyền `editorKit` kiểu ném lỗi/spy để xác nhận nó **không bao giờ được dùng** khi `f.git !== null`.
   - Khởi động feature với `flow` `["plan", "code"]` và `gates: ["done"]`, coder giả sửa `app.txt` trong `task.cwd`.
   - Khẳng định repo chính KHÔNG bị sửa `app.txt`, worktree CÓ, và `Undo` nằm dưới `projectDir(mainRepo)`.
   - Approve `DONE_GATE` → chờ rảnh → khẳng định state là `WAITING_MERGE`, `f.pr.number === 1`, `docs/features/<fid>.md` đã được commit trên nhánh `f.git.branch` của remote bare, và `f.pr.url` đã có giá trị.
   - Gọi `pollPRs(true)` khi MR còn mở → vẫn `WAITING_MERGE`.
   - Gọi `fakeHost.markMerged(1, "owner", "cafe1234")` rồi `pollPRs(true)` → chờ rảnh → khẳng định state là `DEPLOYED`, `f.pr.state === "merged"`, `f.pr.merge_commit === "cafe1234"`, và thư mục worktree đã bị xoá!
2. `test_orchestrator_shipping_retries_transient_5xx_then_recovers_from_ship_failed_via_retryShip`:
   - Cho `FakeGitHost` lỗi 4 lần với 502 (tạm thời) → hết 3 lần retry backoff → feature vào `SHIP_FAILED` và worktree vẫn còn nguyên trên đĩa.
   - Sửa host rồi gọi `orch.retryShip(fid)` → chờ rảnh → feature tới `WAITING_MERGE`, không có commit trùng và MR hợp lệ!
3. `test_orchestrator_ship_pr_after_restart_adopts_existing_open_pr`:
   - Tạo sẵn một MR đang mở trên `FakeGitHost` cho `(f.git.branch, f.git.base)` và mô phỏng crash trong `SHIPPING` → `orch.resume()` nhận lại MR có sẵn qua `findOpenPR` thay vì gọi `createPR` lần thứ hai.
4. `test_orchestrator_pollPRs_handles_transient_api_error_once_and_recovers`:
   - `failNext(502)` hai lần với cùng một lý do → chỉ thông báo một lần, feature vẫn ở `WAITING_MERGE`; lần poll kế tiếp thành công khi MR đã merge.
5. `test_orchestrator_restart_refuses_waiting_merge_and_uses_new_branch_after_halt`:
   - Gọi `restart(fid)` khi đang `WAITING_MERGE` bị từ chối với `ValueError` nhắc tới MR/PR đang mở.
   - Gọi `restart(fid)` từ `SHIP_FAILED` xoá worktree cũ và tạo `git.branch` mới với hậu tố `<run4>` khác.

- [ ] **Bước 2: Chạy test để xác nhận nó thất bại**

Chạy: `node --test --import ./tests/support/setup.ts tests/orchestrator_git.test.ts`
Kỳ vọng: FAIL (`retryShip` / `pollPRs` / chạy trong worktree chưa được cài).

- [ ] **Bước 3: Cài tích hợp worktree & ship git trong `src/orchestrator/runner.ts` và `src/orchestrator/service.ts`**

Chi tiết chính:
- Trong `Orchestrator.startFeature`: khi `!this._remote && this.git?.on()`, đọc `checks.loadOrNone(mainRepo)?.git`, lấy `remoteUrl(mainRepo, remote)`, giải qua `this.git.resolve(url)`: nếu giải được, tính `base = gitDecl?.base ?? await defaultBase(mainRepo, remote)`, `branch = makeBranchName(fid, randomBytes(2).toString("hex"), request)`, và đặt `payload.git = { branch, base, remote }`.
- Helper thư mục worktree: `worktreePath(fid) = path.join(projectDir(mainRepo), "worktrees", fid)`.
- Tạo worktree lazily (`ensureWorktree(f)`): có khoá riêng cho từng feature để các agent song song không bao giờ tranh nhau `git worktree add`; bỏ qua nếu `isDir(dir)` đã tồn tại; truyền `setup` & `setup_timeout` từ `checks.toml` `[git]` (nếu đọc được).
- Trong `AgentRunner`: xác định `cwd` qua `await this.cwdOf(feature_id, role)` (trả `worktreePath` khi `f.git !== null`, ngược lại `this.repos[role] ?? process.cwd()`); giữ gốc của `Undo` ở `path.join(projectDir(mainRepo), "undo", feature_id, task_id)` (qua `undoRootOf`); trong `build()`, khi `f.git !== null`, ép `kit = null` (KHÔNG gọi `this.editorKit`).
- Trong `Orchestrator.execute` cho `case "ship_pr"`:
  1. Ghi `docs/features/<fid>.md` vào trong `worktreePath` (và trong `handle()`, bỏ qua `writeRecord` ở `DEPLOYED` khi `feature.git !== null`, vì hồ sơ đã được commit vào MR rồi!).
  2. Lấy `GitHost` + `PushAuth` từ `this.git.resolve(url)` (nếu đã ngắt kết nối hoặc thiếu → phát `PR_FAILED` ngay, không retry).
  3. Chạy `commitAndPush` rồi `findOpenPR ?? createPR` trong một vòng retry dùng `this.limits.retry_backoff_s` (`[5, 20, 60]`) + `this.sleep` CHỈ khi lỗi bắt được là `(WorktreeError || GitHostError)` có `transient === true`. Lỗi không tạm thời phát `PR_FAILED` ngay.
  4. Thành công → phát `PR_OPENED`.
- Dọn worktree (`cleanupWorktree(f)`): chạy ở `PR_MERGED`, `PR_CLOSED`, `DECLINED` (khi `f.git !== null`), và bên trong `restart()`.
- Trong `Orchestrator.pollPRs(force = false)`: bỏ qua nếu `this._remote || !this.git || !this.git.on() || !this.settings.flowsOn()`; áp `pollIntervalS()` trừ khi `force`; tuần tự hoá qua một `Lock`; theo dõi `pollErrors = new Map<string, string>()` để chỉ thông báo tối đa một lần cho mỗi lý do lỗi khác nhau của từng feature, và xoá khi thành công.

- [ ] **Bước 4: Chạy test & kiểm tra**

Chạy: `node --test --import ./tests/support/setup.ts tests/orchestrator_git.test.ts tests/orchestrator.test.ts && npm run check && npm run lint`
Kỳ vọng: PASS.

---

### Task 8: Lệnh `/git`, `secretRefusal`, route HTTP, đồng hồ server & nối CLI

**File:**
- Tạo mới: `src/ui/commands/git.ts`
- Sửa: `src/ui/commands/table.ts:27-146` (thêm dòng `/git` vào `COMMANDS`, mở rộng `secretRefusal`)
- Sửa: `src/ui/commands/index.ts`, `src/ui/commands/features.ts`
- Sửa: `src/ui/routes/settings.ts`, `src/ui/routes/features.ts`
- Sửa: `src/ui/project.ts`, `src/ui/projects.ts`, `src/ui/server.ts`, `src/cli.ts`
- Test: `tests/git_commands.test.ts` (đồng thời kiểm `tests/commands.test.ts` và `tests/layers.test.ts`)

**Giao diện:**
- Dùng: `GitConfig` (`src/core/git_config.ts`), `remoteUrl` (`src/repo/worktree.ts`), `Orchestrator.pollPRs` & `retryShip`
- Tạo ra:
  - `export function gitCommands(git: GitConfig | null, orch: Orchestrator, repo: string | null): Part`
    - `/git` — tóm tắt trạng thái (host, remote phát hiện được, feature đang chờ merge hoặc ship_failed)
    - `/git gitlab <token> [url]` — `connect("gitlab", token, url)`
    - `/git github <token> [url]` — `connect("github", token, url)`
    - `/git disconnect <gitlab|github>`
    - `/git on | off`
    - `/git interval <seconds>`
    - `/git poll` — gọi `orch.pollPRs(true)`
    - `/git retry <fid>` — gọi `orch.retryShip(fid)`
  - `Shared.git: GitConfig | null` và `Server.git: GitConfig | null` (`null` trên server công ty & app nhẹ của terminal)
  - Route `GET /api/git`, `POST /api/git` qua `area("git", ...)` trong `src/ui/routes/settings.ts` (trả 404 khi `git === null`)
  - `GET /api/features` trả `branch: f.git?.branch ?? null` và `pr: f.pr`
  - `server.ts` `clock` gọi `p.orch.pollPRs()` cho mọi project đang mở, cùng với `inbox.round()` và `r.tick()`

- [ ] **Bước 1: Viết test thất bại trong `tests/git_commands.test.ts`**

Kiểm thử:
1. `test_secretRefusal_blocks_git_tokens_and_connect_commands_outside_web`:
   - `secretRefusal("/git gitlab glpat-123", "editor")` !== null; `secretRefusal("/git github ghp_abc", "app")` !== null; `secretRefusal("here is glpat-xyz", "editor")` !== null; `secretRefusal("token github_pat_123", "app")` !== null.
   - `secretRefusal("/git gitlab glpat-123", "web")` === null; `secretRefusal("/git", "editor")` === null; `secretRefusal("/git poll", "app")` === null; `secretRefusal("/git retry abcd", "app")` === null.
2. `test_git_commands_connect_status_interval_poll_retry_and_disconnect`:
   - Chạy lần lượt `/git gitlab <token> https://git.corp.local`, `/git`, `/git interval 45`, `/git off`, `/git on`, `/git poll`, `/git retry <fid>`, `/git disconnect gitlab`.
   - Khẳng định không câu trả lời nào lặp lại token.
3. `test_git_api_routes_work_on_personal_and_return_404_on_company_server`:
   - `GET /api/git` trả `GitStatus` không có token; `POST /api/git` chạy `/git ...`; trên server công ty (`git: null`), `GET /api/git` trả 404 và `/git` trả thông báo không khả dụng.
4. `test_features_api_includes_branch_and_pr`:
   - `GET /api/features` có các trường `branch` và `pr` khớp với `FeatureSummary`.

- [ ] **Bước 2: Chạy test để xác nhận nó thất bại**

Chạy: `node --test --import ./tests/support/setup.ts tests/git_commands.test.ts tests/commands.test.ts`
Kỳ vọng: FAIL (thiếu `git.ts`, `/git` chưa có trong `COMMANDS`).

- [ ] **Bước 3: Cài `/git`, luật bảo mật, route, hook `clock` và nối CLI**

- Tạo `src/ui/commands/git.ts` theo phong cách của `inbox.ts`.
- Cập nhật `src/ui/commands/table.ts`: thêm `["/git", "[gitlab|github <token> [url] | disconnect <provider> | on | off | interval <seconds> | poll | retry <fid>]", "GitLab/GitHub MR/PR shipping and merge polling"]`, và thêm kiểm tra `secretRefusal` cho `glpat-`, `ghp_`, `github_pat_` và `/git gitlab|github` (để `/git`, `/git poll` và `/git retry <fid>` dùng được từ VS Code và các app chat, giống `/inbox`).
- Nối `git: GitConfig | null` qua `cli.ts` (`compose` & `realParts`: `new GitConfig(path.join(root, "git.json"))` trên server cá nhân đầy đủ, `null` ở `serve` và `light`/`chatRepo`), `projects.ts`, `project.ts` (vào `Orchestrator` và `Commands`), `routes/settings.ts` (`area("git", ...)`), `routes/features.ts` (`branch`, `pr`), và `server.ts` (`clock` đẩy `() => p.orch.pollPRs()`).
- Trong `src/ui/commands/features.ts`, cho `/delete <fid>` bắt `ValueError` gọn gàng (nó vốn đã đi qua xử lý lỗi của `Commands.run`, hãy kiểm thông báo cho gọn).

- [ ] **Bước 4: Chạy test & kiểm tra**

Chạy: `node --test --import ./tests/support/setup.ts tests/git_commands.test.ts tests/commands.test.ts tests/layers.test.ts && npm run check && npm run lint`
Kỳ vọng: PASS.

---

### Task 9: Web UI (thẻ Git Hosting trong Connections & trạng thái PR trong Work) + tài liệu

**File:**
- Sửa: `web/src/components/Connections.tsx` (thêm `<GitCard />` bên dưới `<InboxCard />`)
- Sửa: `web/src/components/Work.tsx` và `web/src/App.tsx` (hiện liên kết MR/PR đang có, nhãn state, và nút **Retry PR** cho feature `ship_failed`)
- Sửa: `CLAUDE.md`, `docs/architecture/core.md`, `docs/architecture/orchestrator.md` (tài liệu tiếng Việt cho state, module mới và `/git`)

**Giao diện:**
- Dùng: `GitStatus`, `GitHostStatus`, `FeatureSummary`, `FeaturePR` từ `../../../src/core/wire.ts`; `useResource`, `useRun`, `TabStatus` từ `../shared.tsx`; `FieldForm` từ `./FieldForm.tsx`
- Tạo ra:
  - `<GitCard />` trong `web/src/components/Connections.tsx`: tải `GET /api/git`, hiện thẻ GitLab trước (có trường URL self-hosted tuỳ chọn, mặc định `https://gitlab.com`) rồi thẻ GitHub (URL Enterprise tuỳ chọn, mặc định `https://github.com`), công tắc On/Off, hiển thị chu kỳ polling, dòng remote của repo phát hiện được, nút **Check now** (`/git poll`), Connect/Disconnect qua `POST /api/git`.
  - Phần trạng thái PR trong `web/src/components/Work.tsx` (khi có feature nào `pr !== null` hoặc `state === "ship_failed"` hoặc `state === "shipping"`): hiện tiêu đề feature, liên kết ngoài bấm được (`!N` cho GitLab, `#N` cho GitHub) mở trong tab mới (`rel="noreferrer"`), nhãn state (`Shipping`, `Waiting for merge`, `Merged`, `Closed`, `Ship failed`), và nút **Retry PR** gọi `onRetryPR(fid)` (`POST /api/git` với `/git retry <fid>`) khi `state === "ship_failed"`.

- [ ] **Bước 1: Thêm `<GitCard />` vào `web/src/components/Connections.tsx`**

Theo mẫu của `<InboxCard />`, dùng `useResource<GitStatus>("/api/git")` và `useRun("/api/git")`. Giữ nền tối, chỉ một màu nhấn vàng, không dùng màu tím.

- [ ] **Bước 2: Thêm phần MR/PR vào `web/src/components/Work.tsx` và nối `features` + `onRetryPR` trong `web/src/App.tsx`**

Truyền `features` (lọc những feature có `pr !== null || state === "shipping" || state === "ship_failed"`) và callback `onRetryPR` vào `<Work />`.

- [ ] **Bước 3: Cập nhật tài liệu kiến trúc**

Cập nhật `CLAUDE.md` (bản đồ module & danh sách tầng), `docs/architecture/core.md` (bỏ Git hosting khỏi mục "Chưa làm", ghi các module & tầng mới), và `docs/architecture/orchestrator.md` (thêm các dòng `SHIPPING`, `SHIP_FAILED`, `WAITING_MERGE` vào bảng chuyển state và ghi chú điểm giao `PR_MERGED → DEPLOYING` cho Plan 2).

- [ ] **Bước 4: Chạy toàn bộ bộ kiểm tra**

Chạy:
```sh
npm run check
npm run lint
npm test
cd web && npm run build
```
Kỳ vọng: Typecheck, lint Biome, toàn bộ bộ test `node --test` (gồm `tests/layers.test.ts` và `tests/diagrams.test.ts`) và build production của Vite đều qua với 0 lỗi.
