# Quy ước chuyển hrstcrew (Python) sang luxebots (TypeScript)

Đọc hết trước khi chuyển một module. Spec: [2026-11-22-luxebots-port.md](2026-11-22-luxebots-port.md). Nguồn Python (chỉ đọc, đóng băng): `D:/Work/hrst-ai-multi-agent-coding`.

Nguyên tắc: **chuyển sát, không thiết kế lại.** Cùng hàm, cùng nhánh, cùng thông báo lỗi, cùng giá trị. Thấy lỗi trong bản Python thì chuyển y nguyên và ghi `Python-bug: <file:line> <mô tả>` vào báo cáo; không tự sửa.

## R1. File

| Python | TypeScript |
| --- | --- |
| `hrstcrew/x.py` | `src/x.ts` |
| `hrstcrew/orchestrator/state.py` | `src/orchestrator/state.ts` |
| `hrstcrew/orchestrator/__init__.py` | `src/orchestrator/index.ts` |
| `hrstcrew/ui/server.py` | `src/ui/server.ts` |
| `hrstcrew/ui/__main__.py` | `src/cli.ts` |
| `hrstcrew/__init__.py` | `src/index.ts` |
| `hrstcrew/personas/**` | `src/personas/**` (chép nguyên) |
| `tests/test_x.py` | `tests/x.test.ts`, hoặc tên file ghi trong danh sách đối chiếu test |

## R2. Import

- Đường dẫn tương đối có đuôi `.ts`: `import { Role } from "./domain.ts"`.
- Kiểu thì `import type { Task } from "./domain.ts"` (bật `verbatimModuleSyntax`).
- Module có sẵn của Node có tiền tố `node:`: `node:fs`, `node:path`, `node:sqlite`.
- Chỉ import tầng trong hơn (bảng tầng trong spec).

## R3. Tên

- **Giữ tên Python:** class, kiểu, hằng của module (`MAX_TEXT`, `BRIEF_HEAD`).
- **camelCase:** hàm, method, biến, tham số. Ví dụ `start_feature` thành `startFeature`, `wait_idle` thành `waitIdle`.
- **Riêng tư:** hàm `_x` của module thì không export và bỏ gạch dưới (`_resolve` thành `resolve`). Thành viên `_x` của class dùng từ khoá `private`, cũng bỏ gạch dưới. Trùng tên thì giữ gạch dưới.
- **Tên khó đổi nghĩa** (`id`, `type`, `from`): giữ nguyên nếu là key dữ liệu; là biến thì đặt tên khác.

## R4. Dữ liệu giữ tên Python

Trường của dataclass, key JSON, cột SQL, payload event, body HTTP, message SSE là **format**: giữ nguyên snake_case. Ví dụ `feature.cost_usd`, `task.feature_id`, `msg.feature_id`. Ghi JSON thì `JSON.stringify` thẳng đối tượng, không đổi tên key.

## R5. Enum

`StrEnum` thành hằng `as const` cùng tên thành viên, cộng kiểu union cùng tên:

```ts
export const Role = { BUSINESS_ANALYST: "business-analyst", TECH_LEAD: "tech-lead" } as const;
export type Role = (typeof Role)[keyof typeof Role];
```

`Role.TECH_LEAD` dùng như Python, giá trị là chuỗi. `Role(x)` của Python (đổi chuỗi lạ thì ném `ValueError`) thành hàm `asRole(x)`, ném đúng thông báo đó. Không dùng `enum` hay `namespace` của TS: `erasableSyntaxOnly` cấm.

## R6. Dataclass

- `@dataclass` thành `interface` (trường theo R4); tạo bằng object literal.
- `frozen=True`: trường `readonly`.
- Có giá trị mặc định dùng ở nhiều chỗ: thêm hàm `newX(init)` điền mặc định; nếu không thì viết đủ trường.
- `replace(x, **kw)` thành `{ ...x, ...kw }`.
- `asdict(x)` thành chính `x`. Chỗ Python đổi kiểu khi `asdict` (Path thành str…) thì đổi tay.
- Dataclass có method: viết `class` có cùng các trường đó (theo R4), hoặc hàm rời nhận đối tượng; chọn cách gọn hơn cho module.
- Không dùng tham số kiểu thuộc tính của constructor (`constructor(private x)`): `erasableSyntaxOnly` cấm.

## R7. None và chân trị

- `None` là dữ liệu (trường, JSON, giá trị trả về đem so với None) thì thành `null`. Tham số tuỳ chọn thì `?:` (undefined).
- `if x:` của Python coi `""`, `0`, `[]`, `{}`, `None` là sai; JS coi `[]` và `{}` là đúng. Viết rõ: `x.length > 0`, `Object.keys(x).length > 0`, `x != null`.

## R8. Lỗi

- Exception riêng thành `class XError extends Error`, đặt `name = "XError"`.
- `ValueError`, `KeyError` mà code bắt theo kiểu: dùng `ValueError`, `KeyError` trong `src/compat.ts`.
- `OSError` của Python (gồm `URLError`, `TimeoutError`, `ConnectionError`, lỗi file): ném `OSError` của `src/compat.ts`; bắt bằng `isOSError(e)`, hàm này nhận cả `OSError` đó lẫn lỗi hệ thống của Node (có `code` dạng chuỗi như `ENOENT`, `ECONNREFUSED`). `fetch` hỏng vì mạng (ném `TypeError`) thì đổi thành `OSError` ngay chỗ gọi, như `URLError` của Python. Không module nào tự định nghĩa lớp `OSError` riêng.
- Thông báo lỗi giữ nguyên từng chữ: test, UI và agent đọc chúng.

## R9. Bất đồng bộ

| Python | TypeScript |
| --- | --- |
| `async def` | `async function` |
| `await asyncio.gather(*a)` | `await Promise.all(a)` |
| `gather(..., return_exceptions=True)` | `await Promise.allSettled(a)` |
| `asyncio.sleep(s)` | `await sleep(ms, signal)` (`aio`) |
| `asyncio.Lock`, `Queue`, `Event` | `Lock`, `Queue`, `Event` (`aio`) |
| `asyncio.wait_for(x, t)` | `await timeout(x, ms)` (`aio`, ném `TimeoutError`) |
| `asyncio.to_thread(f)` | `f` thành hàm `async` dùng API bất đồng bộ của Node (`fetch`, `fs/promises`, `spawn`); chỗ gọi `await` nó |
| hàm chặn gọi thẳng, không qua `to_thread` (`subprocess.run`, `sqlite3`, đọc file) | giữ đồng bộ: `execFileSync`, `DatabaseSync`, `fs.readFileSync`. Python cũng chặn ở đó; giữ chữ ký đồng bộ để code gọi khỏi đổi |
| `asyncio.create_subprocess_exec` | `spawn` bất đồng bộ |
| `sqlite3` | `node:sqlite` `DatabaseSync`, đồng bộ như Python |

Luật "SQLite gắn với thread" của Python không còn: một thread.

## R10. Huỷ

Thay `task.cancel()` và `CancelledError` (chi tiết ở mục "Huỷ một lượt chạy" của spec):
- Hàm huỷ được nhận `signal?: AbortSignal` và truyền tiếp xuống mọi chỗ chờ: `sleep`, `fetch`, `spawn`, SDK.
- Chờ một Promise không tự nghe signal được thì bọc `abortable(p, signal)` (`aio`).
- `except asyncio.CancelledError:` thành `catch (e) { if (isAbort(e)) { …; throw e } … }`.
- `Background.spawn(fn)` trả `{ promise, abort() }`. Chỗ Python giữ `asyncio.Task` thì giữ handle này.
- Huỷ thì gọi `abort()` không đối số, cả với `AbortController` lẫn `Handle`. `isAbort(e)` chỉ nhận ra lỗi huỷ mặc định; huỷ kèm lý do (`abort("vì…")`) làm `fetch` ném đúng chuỗi lý do đó và `isAbort` trả false.

## R11. Thời gian

- `time.time()` thành `Date.now() / 1000` (giây, số thực).
- `time.monotonic()` thành `performance.now() / 1000`.
- `datetime.now().isoformat(timespec="seconds")` thành `isoSeconds()` (`compat`): giờ máy, `YYYY-MM-DDTHH:MM:SS`, không múi giờ.
- Định dạng thời gian ghi xuống đĩa giữ đúng như Python.

## R12. Chuỗi và regex

- `\w`, `\d`, `\b` của Python hiểu Unicode; của JS chỉ hiểu ASCII. Dùng cờ `u` với `[\p{L}\p{N}_]`, `\p{N}`, và lookaround `(?<![\p{L}\p{N}_])` cho `\b`.
- `(?P<n>…)` thành `(?<n>…)`. `re.S` thành cờ `s`, `re.M` thành `m`, `re.I` thành `i`. `\Z` thành `$` (không cờ `m`), `\A` thành `^`.
- `re.sub` thay mọi chỗ: regex có cờ `g`. `re.match` neo ở đầu chuỗi: thêm `^` hoặc kiểm `index === 0`. `re.fullmatch`: neo cả hai đầu.
- `s.split()` không đối số thành `s.split(/\s+/).filter(Boolean)`. `s.strip()` thành `s.trim()`.
- `s[:n]` thành `s.slice(0, n)` (đơn vị UTF-16). Chỉ đếm code point (`[...s]`) ở chỗ test ghim con số.
- `f"{x:.3f}"` thành `x.toFixed(3)`. `round(x)` của Python làm tròn kiểu ngân hàng: dùng `pyRound` (`compat`) ở chỗ con số được hiện hay ghi lại.

## R13. Tập hợp và số

- `dict` có key có thể trông như số nguyên: dùng `Map`, vì object JS xếp key số lên đầu. Key luôn là chữ: object thường được.
- `sorted(xs, key=f)` thành `[...xs].sort(cmp)` với hàm so sánh rõ ràng (sort của JS ổn định). So sánh tuple: viết từng phần.
- `sorted()` trên đối tượng `Path` (kết quả `glob`, `iterdir`, danh sách đường dẫn): trên Windows Python so sánh không phân biệt hoa thường. Dùng `comparePaths` (`compat`). `sorted()` trên chuỗi thường (tên trong `os.walk`, key) vẫn so theo code point.
- `Path.resolve()` trên Windows trả đúng cách viết hoa thường trên đĩa và đi theo link: dùng `path.resolve` rồi `fs.realpathSync.native` (đường dẫn chưa có thì giữ bản `path.resolve`).
- `//` thành `Math.floor(a / b)`. `%` khi toán hạng có thể âm: `((a % b) + b) % b`.
- `set` thành `Set`. `collections.Counter` thành `Map<string, number>`.

## R14. File và đường dẫn

- Đường dẫn là chuỗi, ghép bằng `node:path` (Windows). `Path.resolve()` thành `path.resolve()`; theo symlink (`realpath`) chỉ khi Python dựa vào việc đó.
- Đọc và ghi UTF-8. Ghi chuỗi đúng như nó có (Node không đổi `\n`); đọc thì chấp nhận cả `\r\n` (file do Python ghi trên Windows có CRLF).
- `shutil.rmtree(p, ignore_errors=True)` thành `fs.rmSync(p, { recursive: true, force: true })`.
- `Path.glob`, `rglob`, `os.walk`: `fs.readdirSync` có `withFileTypes`, sắp xếp như Python.

## R15. Process con

- `subprocess.run([...])` thành `execFileSync`, cùng tham số, `cwd`, `timeout`, `windowsHide: true`. Process Python chạy bất đồng bộ (`create_subprocess_exec`) thì thành `spawn`, nhận `signal` nếu huỷ được.
- `shutil.which(x)` thành `which(x)` (`compat`: duyệt PATH với PATHEXT).
- Giết cả cây process trên Windows: `taskkill /PID <pid> /T /F`, như bản Python.

## R16. Môi trường

- `os.environ` thành `process.env`.
- Test cô lập home: `tests/helpers.ts` đặt `LUXEBOTS_HOME` vào thư mục tạm cho mỗi test, thay fixture `_isolated_home` trong `conftest.py`.

## R17. Đổi tên hrstcrew thành luxebots

| hrstcrew | luxebots |
| --- | --- |
| tên sản phẩm trong chữ hiện cho người, persona, tài liệu | luxebots |
| CLI `hrstcrew`, `python -m hrstcrew.ui` | `luxebots`, `node src/cli.ts` |
| home `<install>/.hrstcrew` | `<install>/.luxebots` |
| `HRSTCREW_HOME`, `HRSTCREW_EDITOR_TOOLS` | `LUXEBOTS_HOME`, `LUXEBOTS_EDITOR_TOOLS` |
| MCP server `hrstcrew` (`mcp__hrstcrew__…`) | `luxebots` (`mcp__luxebots__…`) |
| cookie `hrstcrew_key` | `luxebots_key` |
| model id `hrstcrew` ở `/v1/chat/completions` | `luxebots` |
| file repo tự khai `<repo>/.hrstcrew/checks.toml` | `<repo>/.luxebots/checks.toml`; chưa có thì đọc file cũ (chỉ đọc) |
| thư mục bỏ qua khi duyệt repo: `.hrstcrew` | cả `.luxebots` và `.hrstcrew` |

Không đổi: tên bảng, cột, key JSON, kiểu event (là format). Tên sản phẩm và tính năng không bao giờ chứa "Claude".

## R18. Chú thích

- Docstring thành JSDoc `/** … */`, cùng nội dung tiếng Anh, đổi tên theo R3.
- Giữ các chú thích `ponytail:`.
- Bỏ `# fmt: skip`, `# noqa`; chỉ thêm `biome-ignore` khi biome báo, kèm lý do.

## R19. Test

- Dùng `import { test } from "node:test"` và `import assert from "node:assert/strict"`.
- **Tên test là đúng tên hàm Python**, ví dụ `test("test_undo_puts_back_what_the_task_wrote_and_leaves_what_changed_after_it", …)`. Danh sách đối chiếu dựa vào đó.
- Mỗi `assert` của Python có một assert TS cùng giá trị.
- Fake (`FakeBrain`, `FakeHumanChannel`, `FakeInfra`…) nằm cùng module như bản Python.
- Fixture của pytest:
  - `tmp_path` thành `tmpDir()`;
  - `monkeypatch.setenv` thành `withEnv()`;
  - `TestClient` của Starlette thành server thật ở cổng 0 rồi gọi bằng `fetch` (helper làm ở task UI).
- Test có `parametrize`: một vòng lặp tạo mỗi trường hợp một `test()`, tên `ten_ham[truong_hop]`.
- Test không đụng mạng: SDK, Telegram, Slack, Microsoft đều có bản giả.

## R20. Kiểm kiểu và định dạng

- `tsconfig` bật `strict`.
- `any` chỉ ở chỗ giáp ranh (message của SDK, `JSON.parse`), kèm chú thích. Không `@ts-ignore`; cần thì `@ts-expect-error` kèm lý do.
- `biome format` và `biome check` sạch trên file mình viết.

## R21. Không được làm

- Cài gói mới, `npm install`, `npx` (trừ các script của project trong `package.json`), `-g`, `npm link`.
- Lệnh git làm đổi trạng thái: `add`, `commit`, `stash`, `reset`, `checkout`, `restore`. Controller commit theo giai đoạn.
- Sửa file của task khác. Thiếu thứ gì từ task khác thì báo, không tự viết thay.
- Chạm vào `D:/Work/hrst-ai-multi-agent-coding` (chỉ đọc) và `.hrstcrew` của người dùng.

## R22. Quy trình một task

1. Đọc: brief của task; file Python của task; các test Python có Owner là task này trong [danh sách đối chiếu](2026-11-22-luxebots-test-parity.md); mục của module trong `port-inventory.md` (workspace của plan); với `brain`, `codex`, `auth` đọc thêm `sdk-map.md`; quy ước này.
2. Chuyển test trước, vào đúng file test brief ghi. Chạy `node --test --import ./tests/setup.ts tests/<file>.test.ts`: phải đỏ vì module chưa có. Ghi lại lệnh và đoạn lỗi.
3. Chuyển module.
4. Chạy lại test của task cho tới khi xanh. Rồi `npm run check` (tsc của cả project; chỉ xét lỗi trong file của mình, file của task khác có thể đang dở) và `npm run lint -- <file của mình>` cho sạch.
5. Không commit. Viết báo cáo vào file report brief ghi: đã chuyển gì, test nào (tên), bằng chứng đỏ rồi xanh, các `Python-bug:`, chỗ buộc phải khác Python và lý do, thứ cần từ task khác.
