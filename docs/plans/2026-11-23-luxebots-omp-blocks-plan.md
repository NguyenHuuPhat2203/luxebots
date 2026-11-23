# Khối tool kiểu TUI của omp: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- Web chat của luxebots hiện mỗi lời gọi tool thành một khối kiểu TUI omp (khung ASCII, viền theo trạng thái, thân bị cắt, Ctrl+O mở hết).
- Lời gọi Agent thành khối Task có một hàng cho mỗi subagent.
- Dải "N running" thành bảng job có widget đọc từ CLI; thêm bảng Agents.
- Thinking hiện nghiêng rồi gập lại.

**Spec:** `docs/plans/2026-11-23-luxebots-omp-blocks-design.md`. Đọc trước khi làm.

**Architecture:**
- **Server:**
  - thêm dữ liệu vào trace: các trường của hợp đồng C1, cắt `tool_result` theo dòng, thinking, số liệu subagent;
  - module thuần `src/widgets.ts` đọc output của CLI quen thành `JobView` (C3);
  - check của harness phát tin `job` sống (C2).
- **Web:**
  - module thuần `web/src/blocks.ts` biến các dòng của chat thành khối (`Block`, `ReadGroup`, `TaskGroup`, `Thought`);
  - mỗi tool một renderer trong `web/src/blocks/`, chung một bộ khung `Frame`;
  - bảng job và bảng Agents thay `RunningStrip`.

**Tech Stack:** TypeScript 7 trên Node 24, `node:test`, React 19 + Vite. Không thêm gói nào.

**Repo:** `D:/Side_Projects/luxebots` (nhánh `main`, chỉ commit local), gốc `06d63a6`.

## Thứ tự

| Đợt | Task | Ghi chú |
|---|---|---|
| 0 | controller | commit spec + plan; viết kiểu C1/C2 vào `src/wire.ts` (commit hợp đồng) |
| 1 | 1 server trace, 2 widgets, 3 nền khối web | file rời nhau |
| 2 | 4 khối web còn lại, 5 check sống + job, 6 bảng job + Agents | file rời nhau; 5 sửa `claude.ts` sau 1 |
| 3 | 7 docs + rà | sau mọi task |

Sau đó controller dựng demo, kiểm trên trình duyệt cả hai theme, chạy đủ kiểm tra và review toàn nhánh.

## Quyết định đã chốt

- **Lựa chọn của chủ repo (form 2026-11-23):**
  - bố cục omp, bỏ "Worked for";
  - khung TUI, ký hiệu ASCII;
  - khối Task + bảng job + bảng Agents;
  - widget dựng sẵn, không model;
  - thinking gập lại;
  - làm luôn, không chờ duyệt.
- **Không chép mã omp.** Chỉ làm lại theo spec này. Nếu một đoạn được phỏng theo mã omp, ghi đầu file `Adapted from oh-my-pi <path> at 31ffee5 (MIT)`.
- **Màu:**
  - đang chạy dùng màu trung tính `--muted`, không dùng vàng; vàng chỉ cho phía người;
  - không có tím;
  - tên tool trong khối không in đậm (phiếu cổng vẫn là thứ duy nhất in đậm).
- **Phân cách trong khối là ` - `** (preset ascii), không phải `·`.
- **Chat app** (Telegram, Discord) vẫn thấy kết quả tool cắt ở 400 ký tự, như trước.
- **Bash.** Claude Code không truyền output trong lúc lệnh chạy, nên Bash của agent không có tiến độ sống. Chỉ check của harness có.

## Hợp đồng

### C1: trường mới của `TraceInput` (`src/wire.ts`, controller viết sẵn ở đợt 0)

```ts
export interface TraceInput {
  start?: boolean;
  json?: boolean;
  cost_usd?: number;
  tokens?: number;
  /** result: the run; tool_result/diff: the call, from its tool_use (server clock); task: the subagent's own */
  duration_ms?: number;
  context_tokens?: number;
  output_tokens?: number;
  context_window?: number;
  is_error?: boolean;
  /** a `text` (kept) or `delta` (live) that is the model's thinking; `redacted`: the provider hid it */
  thinking?: boolean;
  redacted?: boolean;
  /** a tool_result or diff the log keeps only part of: how many lines the whole had, which end is kept */
  total_lines?: number;
  clip?: "head" | "tail";
  /** Bash: stopped before its end; timed out after N ms; started in the background (its task id); Claude's word on its exit */
  interrupted?: boolean;
  timed_out_ms?: number;
  background_id?: string;
  exit_note?: string;
  /** Codex: the command's exit code */
  exit_code?: number;
  /** what a known CLI's output says (src/widgets.ts) */
  view?: JobView;
  /** Read: the first line shown, how many lines, of how many; an image was read */
  from_line?: number;
  lines?: number;
  total?: number;
  image?: boolean;
  /** Read, Grep, Glob, WebFetch: the tool cut its own answer */
  truncated?: boolean;
  /** Grep, Glob */
  files?: number;
  matches?: number;
  /** WebFetch */
  http_status?: number;
  bytes?: number;
  url?: string;
  /** WebSearch: the sources it found, at most 8 */
  sources?: { title: string; url: string }[];
  /** diff: its file, lines added and removed, a file the call created */
  file?: string;
  add?: number;
  del?: number;
  create?: boolean;
  /** task lines and the Agent call's tool_result: the subagent's progress */
  status?: string;
  last_tool?: string;
  tool_uses?: number;
  total_tokens?: number;
  requests?: number;
  model?: string;
  task_type?: string;
  backgrounded?: boolean;
  [other: string]: unknown;
}
```

**Server phát gì (Task 1):**
1. **Mọi `tool_result` và `diff`:** có `call` (diff trước đây không có) và `duration_ms` (từ lúc server thấy `tool_use` của call đó). `tool_use_result` của SDK chỉ đọc ở server; không gửi nguyên khối nào xuống web.
2. **Cắt `tool_result.text`:** 40 dòng hoặc 8 KB, cái nào nhỏ hơn. Bash, BashOutput, TaskOutput giữ đuôi (`clip: "tail"`); tool khác giữ đầu (`clip: "head"`). Có `total_lines` và `clip` chỉ khi đã cắt.
3. **Read:** `text` là nội dung file từ `tool_use_result.file.content` (không số dòng, cắt đầu như mục 2), kèm `from_line`, `lines`, `total` và `truncated` (khi `truncatedByTokenCap`). Ảnh: `text` rỗng, `image: true`.
4. **Grep:** `files`, `matches` (`numMatches ?? numLines ?? numFiles`), `truncated` (khi có `appliedLimit`). **Glob:** `files`, `truncated`.
5. **WebFetch:** `http_status`, `bytes`, `url`. **WebSearch:** `sources` (tối đa 8, lấy `title`/`url` của các hit), và `text` cắt như mục 2.
6. **Bash:** `interrupted` (khi true), `timed_out_ms`, `background_id` (từ `backgroundTaskId`), `exit_note` (từ `returnCodeInterpretation`). Codex `command_execution` có `exit_code`.
7. **Agent tool_result:** `tool_uses`, `total_tokens`, `duration_ms`, `model` (`resolvedModel`), `requests`, `context_tokens`. `async: true` giữ như cũ. `text` là lời cuối của subagent, cắt đầu như mục 2.
8. **`diff`:**
   - `text` là unified diff, cắt 200 dòng hoặc 16 KB (giữ đầu, có `total_lines`);
   - `input` chỉ là `{file, add, del, create?, total_lines?, clip?, duration_ms}`; bỏ `originalFile`, `content`, `gitDiff`, `structuredPatch`;
   - NotebookEdit thành `diff` từ `old_source`/`new_source`.
9. **`tool_use.input`:** mỗi giá trị chuỗi tối đa 8 KB; chuỗi bị cắt kết thúc bằng `…`.
10. **Thinking:**
    - `thinking_delta` thành `delta` sống với `input: {thinking: true}`;
    - khối `thinking` của message thành `text` lưu, cắt 8 KB, `input: {thinking: true, duration_ms}`; thời gian đo từ `content_block_start` của khối đó, null khi không thấy luồng;
    - khối `redacted_thinking` thành `text` rỗng, `input: {thinking: true, redacted: true}`;
    - Codex `reasoning` thành `text` với `input: {thinking: true}`.
11. **`task`:**
    - text là `task_progress.summary ?? description`;
    - `task_started` thêm `task_type` và `backgrounded`;
    - `task_updated` có `patch.status` thì thành `task` với `status` đó; `call` lấy từ map `task_id → tool_use_id` dựng lúc `task_started`;
    - mọi dòng `task` của một subagent thêm `requests` (số message assistant khác nhau có `parent_tool_use_id` là call đó) và `context_tokens` (usage của message assistant cuối: input + cache read + cache creation).
12. **`summarize`** (text của `tool_use`):
    - Grep/Glob lấy `pattern` trước `path`;
    - WebFetch lấy `url`;
    - TodoWrite là `N todos`;
    - Agent giữ `type: description`.
13. **Codex `mcp_tool_call`:** có `tool_result` khi xong.

### C2: job sống (`src/wire.ts`, controller viết sẵn)

```ts
/** What a known CLI's output says (src/widgets.ts): `meter` = done of total (null: not said yet), `stats` = labelled
 *  values, `stage` = the latest line worth showing, `glance` = the one figure a row shows on its right. */
export interface JobView {
  title?: string;
  glance?: string;
  meter?: { label: string; done: number; total: number | null };
  stats?: { label: string; value: string }[];
  stage?: string;
}
// ChannelMsg gains:
/** a job the harness runs itself (a declared check): one message per change, at most one a second; live, never logged */
| {
    type: "job";
    feature_id: string;
    job: string;
    kind: "check";
    label: string;
    status: "running" | "done" | "failed" | "cancelled";
    started: number; // unix s
    ended?: number; // unix s
    view?: JobView | null;
    id?: number;
  }
export type JobMsg = Extract<ChannelMsg, { type: "job" }>;
/** GET /api/jobs: every job running, and those that ended in the last 60 s. */
export interface JobsBody { jobs: JobMsg[] }
```

### C3: bộ đọc output (`src/widgets.ts`, Task 2 làm; Task 5 dùng)

```ts
/** One command's output, fed as it comes; `view()` at any time. */
export interface OutputReader {
  feed(text: string): void;
  view(): JobView | null;
}
/** A reader for `command`: the known CLIs it recognises plus the fallback (`lines N`, last line). */
export function reader(command: string): OutputReader;
/** What a finished output says, or null when no known CLI is in it (no fallback for a finished one). */
export function viewOf(command: string, output: string): JobView | null;
```

## Khung (cho mọi khối)

- **Chữ:**
  - mono 12.5px/1.45 (`var(--mono)`);
  - tên tool và tiêu đề `--fg`, mô tả `--muted`, meta `--dim`;
  - thân `--muted`, code của Read `--fg` với cột số dòng `--dim`;
  - diff: dòng thêm `--success`, dòng bớt `--danger`, ngữ cảnh `--muted`, `@@` `--dim`.
- **Thanh:**
  - thanh trên: `+--- ` + nhãn + ` ` + gạch `-` tới cuối + `+`;
  - thanh mục: `+--- Output ---…---+`;
  - thanh dưới mang meta ở chân, hoặc chỉ là gạch nối khi không có meta.
  Thanh vẽ bằng chữ, gạch nối tràn và bị cắt ẩn. Hai cạnh là đường 1px cùng màu, đặt thẳng dưới tâm dấu `+`. Nội dung cách cạnh 1 ô chữ. Dòng dài thì xuống dòng trong khung.
- **Màu viền theo trạng thái:**
  - pending (tham số đang tới) và running: `--muted`;
  - done: `--border2`;
  - failed: `--danger`;
  - warning: `--warning`;
  - cancelled (lượt bị dừng, call chưa xong): `--dim`.
  Nền: failed pha 6% `--danger`, running pha 3% `--fg`, còn lại không nền.
- **Ký hiệu (preset ascii):**
  - trạng thái: done `[+]` (`--success`), failed `[-]` (`--danger`), warning `[!]` (`--warning`), info `[i]` (`--muted`), pending `[ ]` (`--dim`), cancelled `[#]` (`--dim`);
  - running là spinner `[|] [/] [-] [\]`, mỗi khung 100 ms, chạy chung một đồng hồ; khi `prefers-reduced-motion` thì đứng yên `[~]`;
  - cây: `|- `, `'- `, `|  `; phân cách ` - `; ngoặc dòng tổng `[` `]`;
  - ký hiệu tool (thay `[+]` khi xong): Bash `$` (trên dòng lệnh), Edit `~`, Write `+f`, Grep/Glob `[/]`, Todo `[x]`, Web Search `web`, Task `>>>` (khi chạy), bộ nhớ `mem`;
  - mỗi ký hiệu có `aria-label` bằng chữ (`done`, `failed`, `running`…).
- **Dấu cắt:**
  - giữ đầu: `… N more lines [Ctrl+O: Expand]`;
  - giữ đuôi: `… (N earlier lines, showing M of T) [Ctrl+O: Expand]`.
  Dấu cắt là nút `--dim`: bấm thì mở riêng khối đó. Ctrl+O (chặn mặc định của trình duyệt) mở hoặc gập mọi khối; ô soạn tin không nuốt phím này. Khi đã mở, phần server không giữ hiện `… N more lines not kept`.
- **Hiệu năng:**
  - component khối dùng `memo`;
  - một đồng hồ chung cho spinner và thời gian chạy, chỉ chạy khi có khối đang chạy;
  - không có timer cho từng khối.

### Ngưỡng

| Chỗ | Gập | Mở |
|---|---|---|
| Bash: dòng lệnh | 6 dòng đầu | hết |
| Bash: Output (đuôi) | 10 | mọi dòng giữ được |
| Read một file | 12 | hết |
| Read nhóm | chỉ hàng | mỗi file 12 dòng |
| Edit diff | 40 dòng, tối đa 8 hunk | hết |
| Write (file mới) | 6 | hết |
| Grep | 6 hàng | 24 |
| Glob | 8 hàng | hết |
| Todo | 8 hàng | hết |
| Web Search nguồn | 8 | 8 |
| WebFetch | 12 | hết |
| Task | 4 hàng subagent, 3 dòng kết quả mỗi hàng | hết hàng, 12 dòng |
| proc (BashOutput…) | 3 | 12 |
| Tool lạ, MCP | 1 dòng tham số + 4 dòng kết quả | tham số đủ + hết |
| Bảng job | 8 hàng | — |

## Khối từng tool

| Tool | Khung | Thanh trên | Thân | Thanh dưới |
|---|---|---|---|---|
| **Bash** | có | trạng thái + `description` (`--muted`); không có thì `Bash` | `$ lệnh` (dòng sau thụt 2); thanh mục `Output`; đuôi output; dòng widget (`input.view`: meter, stats, stage) | `t: 1.2s/2m0s - [+]` (thời gian / timeout của tham số), `[-]` khi `is_error` kèm `exit_note` hoặc `exit_code`; `interrupted`; `timed out`; `[bg] <background_id>` |
| **Read** (một) | có | `[+] Read <thư mục mờ>/<tên>:<from>-<to>` | code với cột số dòng (từ `from_line`) | `[truncated]` khi có |
| **Read** (≥2 liền nhau, cùng agent, không gì xen giữa) | không | `* Read (N)` | cây `|- path:from-to`; ký hiệu chỉ khi pending/failed | — |
| **Edit, MultiEdit, NotebookEdit** | có | `~ Edit: <path> [+A/-R]` (`+A` xanh, `-R` đỏ) | diff | — |
| **Write** | có | tạo mới: `+f Write: <path> - N lines`; sửa: như Edit với tên Write | tạo mới: 6 dòng đầu của `input.content` có số dòng; sửa: diff | — |
| **Grep** | không | `[/] Grep: <pattern> in <path> - N matches - M files`; 0 khớp: `[!]` + `0 matches` | cây: file (`|- path`), dòng khớp (`|  12: code`) đọc từ text `path:line:text`; chế độ files: chỉ file | — |
| **Glob** | không | `[/] Glob: <pattern> - N files - in <path>`; 0: `[!]` | cây đường dẫn | — |
| **TodoWrite** | có | `[x] Todo N tasks - d/n done` | `|- [x] việc` (xong: gạch ngang mờ), `|- [~] việc` (đang làm, `--fg`), `|- [ ] việc`; gập: việc xong gần nhất, việc đang làm, việc chờ | — |
| **WebSearch** | có | `web Web Search: <query> - N sources` | thanh mục `Sources`, `|- tiêu đề (domain)`; không có nguồn: 3 dòng text | — |
| **WebFetch** | có | `[+] Fetch <url>` | 12 dòng đầu của text (`--muted`) | `200 - 12.3 KB - 0.8s` |
| **Agent** | có | xem Task 4 | xem Task 4 | xem Task 4 |
| **BashOutput, TaskOutput** | không | `[i] Proc <id>` | đuôi output, mỗi dòng có rail `| ` | — |
| **KillShell, TaskStop** | không | `[#] Proc kill <id>` | — | — |
| **recall, remember, forget** (harness) | không | `mem Recall: <query> - N found` / `mem Remember: <tên>` / `mem Forget <id>` | 8 hàng / 3 dòng | — |
| **FileChange** (Codex) | có | `~ Files: N changed` | cây đường dẫn | — |
| **tool khác, MCP** | không | trạng thái + `<tên>` | `'- key=value key=value` (một dòng, `--dim`), rồi 4 dòng kết quả | — |

Khi lỗi, mọi khối dùng `[-]` thay ký hiệu tool, viền `--danger`, rồi in các dòng lỗi của text (`--danger`, 8 dòng).

## Global Constraints

- **Hành vi:** giữ nguyên mọi hành vi trừ những gì plan này đổi. Mọi test hiện có phải xanh. Chỉ đổi assert khi task đổi hành vi hoặc đổi API nội bộ mà test gọi. Không bao giờ nới lỏng assert chỉ để test qua. Test của lối "Worked for" và AgentCard bị xoá cùng mã của chúng; viết test mới cho hành vi mới.
- **Tên test:** `test_<hành vi>` bằng tiếng Anh, như các file hiện có.
- **Ngôn ngữ:**
  - mã, comment, docstring: tiếng Anh;
  - `docs/`: tiếng Việt có dấu;
  - `CLAUDE.md`: tiếng Anh.
  Chuỗi trên giao diện là tiếng Anh ngắn, rõ, như phần còn lại của web.
- **Không thêm gói** npm nào. Icon mới (nếu cần) là file SVG Lucide (ISC), chép vào `web/public/assets/icons/`.
- **Dòng LF** cho mọi file (`.gitattributes`). Sửa bằng công cụ edit, không dùng sed hay python. Không chạy lệnh git đổi trạng thái (không add, commit, stash, reset, checkout, restore): controller commit.
- **Web:**
  - không màu tím;
  - vàng (`--accent`, `--accent-ink`) chỉ cho phía người;
  - phiếu cổng là thứ in đậm duy nhất;
  - chữ của khối dùng `var(--mono)`;
  - CSS theo token của `app.css` (`--fg`, `--muted`, `--dim`, `--border`, `--border2`, `--success`, `--danger`, `--warning`, `--code-bg`, `--s-*`, `--t-*`);
  - cả hai theme (tối mặc định, sáng) phải đọc được.
- **Không chép mã omp;** làm theo spec này.
- **Kiến trúc:**
  - logic thuần nằm trong module thuần (`web/src/blocks.ts`, `web/src/dock.ts`, `src/widgets.ts`), có test `node:test`; component React chỉ vẽ;
  - không thêm tầng mới; module server mới vào `LAYERS` của `tests/layers.test.ts`.
- **Hợp đồng C1, C2, C3 là cố định.** Task nào cần đổi thì dừng và báo, không tự đổi.
- **File riêng của task:** chỉ sửa file trong danh sách của mình. Nếu một test của task khác hỏng vì thay đổi của mình, chỉ sửa đúng các assert đó và ghi vào báo cáo.
- **Server tạm** (nếu cần nhìn): `LUXEBOTS_HOME=D:/tmp/<tên>` và một cổng trống. Không đụng server của người dùng (cổng 8765, 8766), `.luxebots/` hay `.hrstcrew/`. Tắt server và xoá thư mục tạm trước khi báo cáo. Server có thể tạo thư mục rỗng `workspaces/` trong repo: `rmdir` nó.
- **Kiểm trước khi báo cáo:**
  - `npm run check`;
  - `npx --no-install biome check <các file đã sửa>`;
  - `node --test --import ./tests/setup.ts tests/<file>.test.ts` cho mọi test import module mình đổi;
  - nếu sửa web: `npm run build` trong `web/` và `tests/web_*.test.ts`.
  `npm test` toàn bộ là việc của controller.
- **Báo cáo** ở `W/task-N-report.md`:
  - file đã đổi;
  - bằng chứng RED (test mới hỏng trên mã cũ) cho mỗi lỗi hoặc hành vi mới có logic;
  - kết quả kiểm;
  - các dòng docs Task 7 cần đổi (mục "Docs notes");
  - mối lo.

## Review Focus

- **Hợp đồng:** khớp đúng C1/C2/C3 từng tên trường; dữ liệu đúng đầu (head/tail) và đúng nơi phát.
- **Khung:** đúng ký hiệu ascii, đúng màu theo trạng thái, không vàng ở phía agent, không in đậm tên tool.
- **Ngưỡng:** đúng bảng; dấu cắt đúng chữ; Ctrl+O mở và gập hết; bấm dấu cắt mở riêng khối.
- **Dọn sạch:** không còn mã chết của "Worked for", AgentCard, RunningStrip.
- **Test:** khẳng định hành vi người dùng thấy, không phải dây nối.

### Task 1: dữ liệu trace cho khối (server)

**Sở hữu:** `src/claude.ts`, `src/codex.ts`, `src/brain.ts`, `src/ui/lines.ts` (chỉ phần cắt text của tool cho chat app), `tests/trace.test.ts`, `tests/codex.test.ts`, `tests/claude.clean.test.ts`, `tests/chat_ui.server.test.ts`, `tests/lines.test.ts`, test mới `tests/trace_blocks.test.ts`.

**Nguồn:** hợp đồng C1 (mục 1 đến 13). Bản đồ dữ liệu và kiểu của SDK nằm ở `W/refs/research/luxebots-gap.md` (§1, §3, §8) và `node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts`, `sdk.d.ts`.

**Việc:**
- [ ] **Map sống trong một run** (cạnh `hidden`, `claude.ts` ~275), truyền vào `traceMessage` như `hidden`:
  - `call → {tool, t0, command?}` để biết tool, thời gian và lệnh của một `tool_result`;
  - `task_id → call`;
  - `call → {requests: Set<message id>, context_tokens}` cho subagent;
  - giờ bắt đầu của khối thinking đang mở.
  `traceMessage` vẫn là một hàm thuần nhận các map này; test gọi được bằng map rỗng.
- [ ] **`traceUser`:**
  - cắt text theo C1.2;
  - các trường C1.3 đến C1.8 từ `tool_use_result`;
  - `duration_ms` cho mọi `tool_result` và `diff`;
  - `diff` có `call`; `input` của diff theo C1.8;
  - NotebookEdit thành diff.
- [ ] **`traceAssistant`:**
  - cắt chuỗi của `tool_use.input` (C1.9);
  - khối `thinking` và `redacted_thinking` (C1.10);
  - đếm request và context cho subagent (C1.11).
- [ ] **`traceStream`:** `thinking_delta` (C1.10). `content_block_start` của khối thinking không còn phát `delta` rỗng không có cờ: nó phát `delta` với `input: {start: true, thinking: true}`.
- [ ] **`traceTask`:** C1.11 (`summary`, `task_type`, `backgrounded`, `task_updated`, `requests`, `context_tokens`).
- [ ] **`summarize`:** C1.12.
- [ ] **`codex.ts`:** `exit_code`; cắt đuôi; `mcp_tool_call` có kết quả; `reasoning` thành thinking (C1.6, C1.10, C1.13).
- [ ] **`src/ui/lines.ts`:** dòng `tool_result` gửi chat app vẫn cắt 400 ký tự (`SNIPPET`). Thêm test khẳng định chat app không nhận text dài.
- [ ] **Test** với message SDK dựng tay. Mỗi mục C1 có ít nhất một test, gồm:
  - Bash giữ đuôi;
  - Read giữ đầu và không số dòng;
  - diff có `call` và `input` gọn;
  - thinking sống và thinking lưu;
  - `task_updated` killed;
  - `requests` đếm message khác nhau.
  Cập nhật các test cũ ghim `input: {is_error: true}` đúng nguyên dạng.

**Acceptance:**
- Mỗi mục C1 có test, và test đó hỏng trên mã cũ.
- `tests/trace*.test.ts`, `codex`, `chat_ui.server`, `lines` xanh; `npm run check` sạch.
- Một Edit trên file 20 KB không còn lưu bản file gốc vào log.

### Task 2: bộ đọc CLI dựng sẵn (`src/widgets.ts`)

**Sở hữu:** `src/widgets.ts` (mới), `tests/widgets.test.ts` (mới), `tests/fixtures/widgets/*` (mới, output thật hoặc giống thật), `tests/layers.test.ts` (thêm `widgets` vào tầng 0 hoặc tầng của nó: module chỉ import `wire.ts` và `compat.ts`).

**Nguồn:** hợp đồng C3, kiểu `JobView` của C2; `W/refs/research/omp-agents-jobs.md` §4 (khối meter/stat/stage, glance, fallback).

**Việc:**
- [ ] **`reader(command)`:** nhận text từng đoạn, ghép dòng (giữ dòng dở), bỏ mã ANSI và `\r`.
  - Mỗi bộ đọc CLI nhận ra công cụ theo lệnh hoặc theo dấu hiệu trong output. Lệnh ghép (`a && b && c`) có thể bật nhiều bộ.
  - `view()` gộp kết quả:
    - meter của bộ test;
    - stats nối nhau, tối đa 6 mục;
    - stage là dòng mới nhất mà một bộ đánh dấu, không có thì dòng cuối;
    - glance của meter (`tests passed 724/725`), hoặc stat đầu tiên.
  - **Fallback** khi không bộ nào nhận ra: `stats: [{label: "lines", value: N}]` và stage là dòng cuối.
- [ ] **Bộ đọc:**
  - **node --test, npm test (spec reporter):**
    - dòng `✔ tên (12ms)` là pass, `✖ tên` là fail, `﹣ tên # SKIP` là skip;
    - tổng kết `ℹ tests N`, `ℹ pass N`, `ℹ fail N`, `ℹ skipped N`;
    - meter `tests passed` = pass trên total (null cho tới khi có `ℹ tests`);
    - stats `fail N`, `skipped N`; stage là dòng test cuối.
  - **pytest:**
    - `PASSED`/`FAILED` (`-v`), phần trăm `[ 45%]`;
    - tổng kết `== 3 failed, 120 passed, 2 skipped in 4.20s ==`;
    - meter khi có tổng; stats `failed N`, `skipped N`.
  - **tsc** (`tsc`, `npm run check`, hoặc output có `error TS`): stat `TS errors N`. `Found N errors` ghi đè số đếm. Lệnh tsc mà không có lỗi nào thì cho 0.
  - **biome:** `Checked N files` thành stat `files N`; `Found N errors.` thành `errors N`; `Found N warnings.` thành `warnings N`.
  - **ruff:** `All checks passed!` thành `ruff errors 0`; `Found N errors.` thành `ruff errors N`.
  - **eslint:** `✖ N problems (E errors, W warnings)` thành `errors E`, `warnings W`.
  - **vite build:** `✓ N modules transformed.` thành stat `modules N`; `✓ built in 3.41s` thành glance `built in 3.41s`.
- [ ] **`viewOf(command, output)`:** đọc một lần; trả null khi không bộ nào nhận ra (không dùng fallback).
- [ ] **Test:** fixture thật hoặc giống thật cho mỗi CLI, gồm output đang chạy dở (meter chưa có total) và output xong, cùng một lệnh ghép `npm run check && npx biome check && npm test`. Mỗi bộ có test hỏng khi regex của nó sai.

**Acceptance:**
- `node --test --import ./tests/setup.ts tests/widgets.test.ts` xanh.
- Module thuần: không I/O, không Date. `tests/layers.test.ts` xanh.

### Task 3: nền khối web + Bash, Read, Edit, Write, Grep, Glob, tool lạ, thinking

**Sở hữu:**
- mới: `web/src/blocks.ts`, `web/src/blocks/Frame.tsx`, `web/src/blocks/BlockView.tsx`, `web/src/blocks/bash.tsx`, `web/src/blocks/read.tsx`, `web/src/blocks/edit.tsx`, `web/src/blocks/search.tsx`, `web/src/blocks/generic.tsx`, `web/src/blocks/Thought.tsx`, `web/src/JobView.tsx`, `web/src/blocks.css`, `tests/web_blocks.test.ts`;
- sửa: `web/src/Log.tsx`, `web/src/Transcript.tsx`, `web/src/feed.ts`;
- xoá: `web/src/Activity.tsx`, phần "Worked for" của `tests/web_groups.test.ts` (xoá file nếu không còn test nào).

**Nguồn:** mục "Khung", "Ngưỡng", "Khối từng tool" của plan; hợp đồng C1; ảnh `W/refs/gallery-*.webp` và `W/refs/research/omp-tool-blocks.md`.

**Việc:**
- [ ] **`blocks.ts` (thuần):**
  - `entries(items, live)` biến `Item[]` của `chatView` thành `Entry[]`. Các loại:
    - `Block` = `{type: "block", key, call, tool, use?, result?, stream?, task?, row?, at?, parent: null, state}`;
    - `ReadGroup`;
    - `TaskGroup` (các lời gọi Agent liền nhau, Task 4 vẽ);
    - `Thought`;
    - các `Item` khác giữ nguyên.
  - **Gộp theo `call`:** `tool_use` + `tool_result` hoặc `diff` + `task` (shell nền) + `delta` tham số đang tới.
  - **`state`:**
    - `is_error` → `failed`;
    - có kết quả → `done`, trừ warning (Grep/Glob 0 khớp, `truncated`, `timed_out_ms`) → `warning`, và `interrupted` → `cancelled`;
    - không kết quả: `delta` đang tới → `pending`; lượt còn chạy (`live`) → `running`; không thì `cancelled`.
  - Chỉ dòng cấp cao (`parent` null) thành khối ở đây. Dòng của subagent để Task 4 lồng vào.
  - **Read** ≥2 liền nhau (cùng role, không gì xen) thành `ReadGroup`.
  - **Agent** liền nhau thành `TaskGroup`.
  - **Thinking** (`text`/`delta` có `input.thinking`) thành `Thought {text, live, ms, redacted}`.
  - **Hàm phụ:**
    - `clip(lines, max, edge)` → `{shown, hidden}`;
    - `fmtDur(ms)` (`184ms`, `1.2s`, `1m28s`);
    - `fmtTok(n)` (`32.1K`);
    - `grepTree(text)` (nhóm `path:line:text` theo file);
    - `pathParts(path)` (thư mục, tên);
    - `target(tool, input)` (đích ở thanh trên: path, pattern, url…).
- [ ] **`Frame.tsx`:**
  - `Frame` (thanh trên, mục, thanh dưới, màu theo `state`);
  - `Glyph` (ký hiệu và spinner theo một đồng hồ chung);
  - `Tree` (hàng `|-` `'-`);
  - `More` (dấu cắt, nút);
  - `ExpandProvider` + `useExpand()`: mở tất cả (Ctrl+O) và mở riêng từng khối;
  - hook bắt Ctrl+O ở cấp trang (preventDefault). Gắn vào `Log` để chỉ có khi transcript hiện.
- [ ] **`BlockView.tsx`:** bảng `tool → renderer`; tool lạ rơi về `generic`. Task 4 thêm renderer vào bảng này.
- [ ] **Renderer:**
  - `bash.tsx` (dòng widget vẽ bằng `JobView.tsx`);
  - `read.tsx` (một file và nhóm);
  - `edit.tsx` (Edit, MultiEdit, NotebookEdit, Write);
  - `search.tsx` (Grep, Glob);
  - `generic.tsx`;
  - `Thought.tsx` (nghiêng xám khi sống; `Thought for Ns ›` gập khi xong; bấm để mở).
  Đúng bảng "Khối từng tool" và "Ngưỡng".
- [ ] **`JobView.tsx`:**
  - meter: `nhãn ████░░░░ done/total` (12 ô, `█` tô `--muted`, `░` `--dim`; total null thì `done/?`);
  - stats: `nhãn giá trị` nối ` - `;
  - stage: một dòng, cắt bằng ellipsis.
  Task 6 dùng lại.
- [ ] **`Log.tsx`:**
  - dùng `entries`; khối vẽ bằng `BlockView`, thinking bằng `Thought`;
  - Agent vẫn vẽ bằng `AgentCard` cho tới Task 4: `TaskGroup` tạm vẽ mỗi call bằng `AgentCard` cũ, Task 4 thay;
  - bỏ `Activity` và `groupEntries`;
  - nhảy tới hàng (`jump`): hàng nằm trong khối thì cuộn tới khối, mở khối đó và nháy.
- [ ] **`Transcript.tsx`:** bỏ các nhánh `tool_use`, `tool_result`, `diff`, `task` (khối thay); giữ `Prose`, dòng `result` cuối lượt, `rate_limit`.
- [ ] **`feed.ts`:**
  - xoá `groupEntries`, `Group`, `isGroup`, `groupSummary`, `Chip`, `workedLabel` và những gì chỉ chúng dùng;
  - `turnRunning` giữ nếu `Log` còn cần;
  - `stepLabel` và `diffStat` giữ nếu dock hoặc director còn dùng. Kiểm bằng `lsp` references.
- [ ] **`blocks.css`:** khung, thanh, ký hiệu, màu trạng thái, dấu cắt, diff, cây, thinking.
- [ ] **Test `tests/web_blocks.test.ts`:**
  - `entries`: gộp call; state đủ 6 loại; nhóm Read; nhóm Agent; Thought; không gộp qua prose;
  - `clip` hai đầu;
  - `grepTree`;
  - `fmtDur`, `fmtTok`.

**Acceptance:**
- `npm run build` trong `web/` qua; `tests/web_*.test.ts` xanh.
- Trên một server tạm có trace mẫu, các khối Bash, Read (một và nhóm), Edit, Write, Grep, Glob và tool lạ hiện đúng bảng ở cả hai theme, kể cả Ctrl+O và dấu cắt.
- Chụp ảnh lưu ở `W/refs/task-3-*.png`.

### Task 4: khối Task (subagent), Todo, Web, proc, bộ nhớ, Codex, lượt feature

**Sở hữu:**
- mới: `web/src/blocks/task.tsx`, `web/src/blocks/todo.tsx`, `web/src/blocks/web.tsx`, `web/src/blocks/proc.tsx`, `web/src/blocks/memory.tsx`, `web/src/blocks/files.tsx`;
- sửa: `web/src/blocks/BlockView.tsx` (thêm renderer vào bảng), `web/src/Log.tsx` (vẽ `TaskGroup`), `web/src/FeatureRun.tsx`, `web/src/feed.ts` (phần subagent), `web/src/types.ts` (kiểu input của trace), `web/src/blocks.css` (thêm), `tests/web_feed.test.ts`, test mới `tests/web_task_block.test.ts`;
- xoá: `web/src/AgentCard.tsx`.

**Việc:**
- [ ] **Khối Task** (`TaskGroup`, một hoặc nhiều lời gọi Agent):
  - **Thanh trên:**
    - `>>> Task N agents` khi còn subagent chạy;
    - `[+] Task N agents` khi xong hết;
    - `[-]` khi có subagent lỗi;
    - `[#]` khi lượt bị dừng.
  - **Hàng:** `<ký hiệu> <tên>: <description> [<state>] - N tools - N req - 32.1K tok - 41.9s`.
    - Tên dùng màu role `r-<tên>` như hiện nay; agent tự tạo lấy màu băm, không vàng, không tím.
    - `[done]`, `[failed]`, `[stopped]`; đang chạy thì không nhãn.
    - Tools lấy từ `tool_uses` (task hoặc kết quả), req từ `requests`, tok từ `total_tokens`.
    - Thời gian: đang chạy thì đếm từ `at` của call; xong thì `duration_ms`.
  - **Dưới hàng đang chạy:** `    '- <Tool>: <đích>` lấy từ khối cuối chưa xong của subagent; thêm ` - 7.2s` khi quá 5 s. Dùng `target()` của Task 3.
  - **Dưới hàng xong:** 3 dòng đầu của text kết quả (12 khi mở), rồi `… +N more lines`. Lỗi: dòng lỗi đầu (`--danger`).
  - **Bấm tên hàng:** mở hoặc gập các khối của subagent đó, lồng trong khung, vẽ bằng `BlockView` (thụt một mức).
  - **Gập:** tối đa 4 hàng; hàng lỗi giữ chỗ trước, hàng đang chạy ở dưới cùng; thêm `… N more agents (x done - y running) [Ctrl+O: Expand]`.
  - **Thanh dưới:** `[1 succeeded - 1 failed - 1 stopped - 12 req - 1m02s]`, chỉ phần khác 0. Thời gian từ `at` của call đầu tới lúc xong cuối (đang chạy thì đếm).
- [ ] **`feed.ts`:**
  - `subagents()` không đếm `delta` vào số bước;
  - thêm `latestTool(steps)` (khối cuối chưa xong);
  - test.
- [ ] **Renderer** Todo, WebSearch, WebFetch, BashOutput/TaskOutput, KillShell/TaskStop, `recall`/`remember`/`forget` (tên tool đã bỏ tiền tố MCP, `src/memory_tools.ts`), FileChange: đúng bảng "Khối từng tool".
- [ ] **`FeatureRun.tsx`** vẽ trong khung như một hàng subagent:
  - thanh trên `>>> <role> <fid>` khi chạy, `[+]`/`[-]` khi xong;
  - meta `N tools - $0.12 - 1m04s`;
  - dòng tool đang chạy;
  - bấm để mở các khối của lượt đó (vẽ bằng `BlockView`, gộp như `entries` với `parent` null của lượt).
- [ ] Xoá `AgentCard.tsx` và mọi chỗ dùng; cập nhật các test của nó thành test cho khối Task.
- [ ] **Test `tests/web_task_block.test.ts`** (thuần, các hàm chọn hàng và tính dòng tổng nằm trong `blocks.ts` hoặc `task.tsx` tách phần thuần): thứ tự hàng khi gập, dòng tổng, `latestTool`.

**Acceptance:**
- `npm run build` qua; `tests/web_*.test.ts` xanh.
- Trên server tạm:
  - một lượt có hai subagent song song hiện một khối Task hai hàng (một đang chạy có dòng tool, một xong có 3 dòng kết quả);
  - Todo, Web Search, Fetch, proc và bộ nhớ hiện đúng bảng;
  - lượt feature hiện trong khung.
- Ảnh ở `W/refs/task-4-*.png`.

### Task 5: check của harness chạy sống, tin `job`, Bash có widget (server)

**Sở hữu:** `src/proc.ts`, `src/checks.ts`, `src/orchestrator/runner.ts`, `src/orchestrator/ports.ts`, `src/lobby.ts` (chỉ chỗ gọi `runChecks`), `src/orchestrator/service.ts` (chỉ nếu chỗ gọi check của cổng change nằm ở đó), `src/ui/project.ts`, `src/ui/routes/chat.ts`, `src/ui/lines.ts` (`LIVE` thêm `"job"`), `src/claude.ts` và `src/codex.ts` (chỉ dòng gọi `viewOf`), tests liên quan (`tests/checks*.test.ts`, `tests/proc*.test.ts`, `tests/runner*.test.ts`, `tests/chat_ui.server.test.ts`, test mới `tests/jobs.server.test.ts`).

**Việc:**
- [ ] **`proc.exec`:**
  - thêm tuỳ chọn `onOutput?: (text: string) => void`: đọc phần mới của file sink mỗi 500 ms và một lần cuối, chỉ phần chưa đọc;
  - không đổi kết quả trả về;
  - test với một lệnh in từng dòng chậm.
- [ ] **`checks.run`:**
  - thêm `report?: (job: Omit<JobMsg, "type" | "feature_id" | "id">) => void`;
  - mỗi check là một job: `job` = id duy nhất, `kind: "check"`, `label` = tên check, `started`/`ended` unix s;
  - mỗi job có `reader(argv.join(" "))` của `widgets.ts`;
  - báo lúc bắt đầu (`running`), mỗi lần view đổi (tối đa một lần mỗi giây), và lúc xong (`done`/`failed`; bị abort thì `cancelled`; `could not run` thì `failed` với stage là lý do);
  - check dùng lại kết quả cũ (`reused`) báo `done` ngay với stage `not run again`.
- [ ] **`AgentRunner.runChecks`** nhận và chuyển `report`.
  - Lobby (cổng của developer) báo lên kênh chat: `this.human.job(chat, …)`.
  - Cổng change của feature báo lên kênh feature.
- [ ] **`HumanChannel`:** thêm phương thức thường `job(feature_id, job)` mặc định không làm gì (các kênh chat app và fake giữ nguyên).
  - `WebHumanChannel.job` đẩy `{type: "job", feature_id, ...job}` (LIVE, không vào log).
  - Nó giữ map job hiện tại: đang chạy, hoặc xong trong 60 s; bỏ job cũ khi đọc.
- [ ] **`GET /api/jobs`** (`routes/chat.ts`) trả `JobsBody` của project hiện tại.
- [ ] **`src/ui/lines.ts`:** thêm `"job"` vào `LIVE`. Cửa sổ chat app không nhận tin job (kiểm `Lines` bỏ qua nó).
- [ ] **Bash có widget:**
  - trong `claude.ts` `traceUser`, với `tool_result` của Bash, `input.view = viewOf(command, toàn bộ output trước khi cắt)` khi khác null;
  - `codex.ts` `command_execution` làm tương tự.
- [ ] **Test:**
  - `exec` gọi `onOutput` theo thứ tự, không lặp;
  - `checks.run` báo running, cập nhật, done/failed/cancelled;
  - `/api/jobs` trả job đang chạy và bỏ job quá 60 s;
  - tin `job` không vào log;
  - Bash `npm test` có `view` với meter.

**Acceptance:**
- Các test trên hỏng trên mã cũ.
- Trên server tạm, một check chậm (lệnh in dòng mỗi 200 ms) phát tin `job` sống mà web Task 6 vẽ được.
- `npm run check` sạch; test liên quan xanh.

### Task 6: bảng job (thay RunningStrip) và bảng Agents

**Sở hữu:** `web/src/Jobs.tsx` (mới), `web/src/Agents.tsx` (mới), `web/src/dock.ts`, `web/src/dock.css`, `web/src/App.tsx`, `web/src/useFeed.ts`, `web/src/api.ts` (nếu cần), `tests/web_dock.test.ts`, test mới `tests/web_jobs.test.ts`; xoá `web/src/RunningStrip.tsx`.

**Việc:**
- [ ] **`dock.ts` (thuần):** thay `working()` bằng `jobs(view, features, checkJobs, now)` trả hàng:
  - **Kiểu hàng:** `{key, kind: "agent" | "bash" | "flow" | "check", name, label, status: running | done | failed | cancelled, started, ended?, view?, tool?, stats?, row?}`.
  - **Nguồn:**
    - subagent của chat (mọi lời gọi Agent của các lượt);
    - shell nền (dòng `task` có `task_type` `local_bash`, hoặc `background_id`);
    - lượt feature đang làm (như `working()` cũ);
    - tin `job` của chat và của các feature mà chat sở hữu.
  - **Ẩn** hàng xong quá 60 s. **Thứ tự:** đang chạy trước (cũ trước), rồi xong (mới trước).
- [ ] **`Jobs.tsx`** phía trên ô soạn tin, chỗ của `RunningStrip`:
  - **Dòng đầu:** `Jobs  2 running - 1 done` và nút `Agents`.
  - **Hàng:**
    - `<ký hiệu> [<kind>] <tên>: <label> - <stats> - <glance> <thời gian>`;
    - dưới hàng agent đang chạy: `'- Tool: đích`;
    - dưới hàng check: `JobView` (Task 3).
  - Hàng xong: `[+] <tên> done - 1m26s` (`[-] … failed`, `[#] … stopped`).
  - **Ẩn khi không có hàng.** Tối đa 8 hàng, rồi `… N more`.
  - **Bấm hàng:** nhảy tới khối (`row`), như dải cũ.
  - Một đồng hồ chung.
- [ ] **`useFeed.ts`:**
  - nhận tin `job`, giữ theo `job` id;
  - nạp `GET /api/jobs` lúc đầu và sau khi luồng nối lại;
  - đưa ra `checkJobs`.
- [ ] **`Agents.tsx`:** sheet mở từ nút `Agents`; đóng bằng Esc và nút đóng; trả focus về nút.
  - **Bảng:**
    - cột: trạng thái, agent, loại (`lead`/`agent`/`flow`), việc đang làm, tools, req, tok, ctx, thời gian;
    - hàng: lead của chat (`software-engineer`, tools và thời gian của lượt cuối), mọi subagent của chat, agent của các feature thuộc chat;
    - đang chạy lên trước, rồi gần nhất;
    - bấm hàng thì nhảy tới khối và đóng sheet.
  - **Mobile:** bảng cuộn ngang, cột thứ yếu (req, ctx) ẩn dưới 640px.
- [ ] Xoá `RunningStrip.tsx`, `working()` và kiểu `Working` nếu không còn ai dùng; cập nhật `tests/web_dock.test.ts`.
- [ ] **Test `tests/web_jobs.test.ts`:**
  - `jobs()` gộp đủ bốn nguồn;
  - ẩn sau 60 s;
  - thứ tự;
  - shell nền;
  - check của feature thuộc chat.

**Acceptance:**
- `npm run build` qua; `tests/web_*.test.ts` xanh.
- Trên server tạm (dùng tin `job` của Task 5 nếu đã có; không thì dựng tin giả trong test thuần):
  - bảng job hiện subagent đang chạy với dòng tool, check có thanh meter, hàng xong biến mất sau 60 s;
  - bảng Agents mở và đóng được bằng bàn phím.
- Ảnh ở `W/refs/task-6-*.png`.

### Task 7: docs và rà cuối

**Sở hữu:** `docs/architecture/web-ui.md`, `docs/architecture/agents.md`, `docs/architecture/harness-loop.md`, `docs/architecture/core.md`, `docs/architecture/office.md` (nếu đổi), `CLAUDE.md`; dọn mã chết trong `web/src/` và `src/` (chỉ mã mà plan này làm thừa).

**Việc:**
- [ ] **`web-ui.md`:**
  - thay phần Transcript "Worked for" bằng khối kiểu TUI omp (khung, ký hiệu ascii, ngưỡng, Ctrl+O, từng tool);
  - khối Task;
  - thinking gập;
  - bảng job và bảng Agents (thay "running strip").
- [ ] **`agents.md`:** trace mang gì (C1): kết quả 40 dòng/8 KB, Read, diff gọn, thinking, số liệu subagent.
- [ ] **`harness-loop.md`:** check báo tiến độ sống (tin `job`, `GET /api/jobs`); bộ đọc CLI dựng sẵn (`src/widgets.ts`).
- [ ] **`core.md`:** mục "Quyết định có ý đổi hành vi so với hrstcrew" thêm:
  - web hiện khối thay "Worked for";
  - kết quả tool lưu dài hơn, nhưng chat app vẫn 400;
  - check sống.
- [ ] **`CLAUDE.md`:** bản đồ thêm `src/widgets.ts`, `web/src/blocks/`, `Jobs`, `Agents`; dòng `wire.ts` nhắc `JobView`/`job`.
- [ ] **Rà:**
  - không còn chỗ nào nhắc "Worked for", `AgentCard`, `RunningStrip`, `Activity` trong mã và docs hiện hành;
  - không còn export không ai dùng do plan này để lại;
  - không còn `·` trong khối;
  - CSS chết của các component đã xoá bị xoá.

**Acceptance:**
- Docs khớp mã.
- `npm run check`, biome toàn repo, `npm run build` trong `web/` sạch.
- `tests/web_*.test.ts` và `tests/layers.test.ts` xanh.
