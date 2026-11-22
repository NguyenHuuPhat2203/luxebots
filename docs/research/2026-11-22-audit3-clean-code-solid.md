# Audit lần 3 luxebots: đo lại sau đợt dọn thứ hai

Ngày: 2026-11-22. Commit: `c0d6d0f`, sau 13 task của `docs/plans/2026-11-22-luxebots-clean2-plan.md`. Phạm vi: `src/` (84 file), `web/src/`, `tests/` (563 test, tất cả qua). Báo cáo không sửa mã.

## Trạng thái

Đợt dọn thứ ba đã xong, theo `docs/plans/2026-11-22-luxebots-clean3-plan.md` (10 task). Các commit sau `7f5bebd` (plan): `a44bf0b` (infra), `34b8cf8` (chat), `5b00f9b` (auth), `a2bfcf4` và `bf4b6e8` (web), `4db85cc` và `5ce29e7` (domain), `7d6dfc1` (memory), `68a4998` và `87487b4` (agents, orchestrator), `a2b749f` (inbox, Slack), `c6aae9c` (server), rồi commit của task 10 (docs và rà cuối). Kết quả của audit mới (8 reviewer mới) sẽ ghi vào đây, hoặc vào một file tiếp theo nếu dài.

## Cách làm

- Như audit lần 2 (`docs/research/2026-11-22-audit2-clean-code-solid.md`, mục "Cách làm"): cùng 8 phần, cùng bốn tiêu chí, cùng mốc điểm, cùng lập trường YAGNI.
- 8 reviewer mới, không ai viết mã này.
- Bản đầy đủ từng phần nằm ở `.superpowers/sdd/2026-11-22-luxebots-clean2-plan/audit3-<phần>.md`.

## Kết quả

| Phần | CC | CA | OOP | SOLID |
|---|---|---|---|---|
| Core, brain | 4 | 5 | 5 | 5 |
| Memory | 4 | 5 | 4,5 | 4,5 |
| Agents, orchestrator | 3 | 5 | 5 | 5 |
| Lobby, inbox, routines | 3 | 5 | 5 | 4 |
| Server, lệnh | 3 | 4,5 | 5 | 5 |
| Chat app, auth | 3 | 4,5 | 5 | 5 |
| Hạ tầng repo | 4,5 | 5 | 5 | 5 |
| Web | 4 | 4 | 5 | 4,5 |
| **Trung bình** | **3,56** | **4,75** | **4,94** | **4,75** |
| Lần 2 (`848668f`) | 3,7 | 4,1 | 4,6 | 4,0 |

- CA, OOP và SOLID lên rõ.
- CC tụt vì có 4 lỗi H mới. Theo mốc điểm, mỗi lỗi H kéo CC của phần đó xuống 3. Cả bốn đều có từ trước đợt dọn: từ bản port, hoặc từ hrstcrew.

## Bốn lỗi H

1. **`/agents copy router` không có tác dụng** (`roster.ts`, `lobby.ts`). Router được dựng mà không đọc persona trong roster, nên bản chép báo "live" nhưng không bao giờ được dùng. hrstcrew cùng lỗi.
2. **Đổi hộp thư trong lúc đang fetch thì trộn hai hộp** (`inbox.ts`). `use()` chạy ngoài khoá `busy`. Một lần fetch đang chạy ghi thư và delta link của hộp cũ vào hộp mới. Reviewer đã tái hiện; hrstcrew cùng lỗi.
3. **Project mặc định có thể bị dựng hai lần** (`ui/projects.ts`). Khoá của project mặc định dùng đường dẫn `cwd` thô, trong khi mọi lối khác dùng đường dẫn thật (`resolveReal`). Trên Windows, khác hoa thường là thành hai project trên cùng `events.db` và `routines.json`. Reviewer đã tái hiện.
4. **Đổi token Discord thì báo cáo không gửi được nữa** (`ui/discord_chat.ts`). Bộ nhớ kênh DM không được xoá khi đổi token hay ngắt kết nối, nên digest và báo cáo routine vẫn gửi vào kênh của bot cũ.

## Các M

- **Core:**
  - `planFromDict` chỉ kiểm khoá có mặt mà không kiểm kiểu giá trị. Plan do người sửa tay với `files: "a.ts"` thành danh sách từng ký tự.
  - Ba bản chép tay của "đọc file JSON", trong khi đã có `readJson`.
- **Memory:**
  - `context()` parse lại chữ `lint()` in ra, nên task và chủ đề chứa `|` bị mất. Reviewer đã tái hiện.
  - Hai hàm `pyInt` cho kết quả khác nhau.
  - Ô `retiring` được ghi ở 3 file.
- **Orchestrator:** chính hai `pyInt` ở trên.
- **Lobby:** `Inbox` phục vụ ba nhóm gọi; phần desk nên tách thành `Desk`.
- **Server:**
  - Nhiều câu trả lời lệnh không có test: `/settings`, `/new`, `/compact`, `/delete`, `/agents copy`.
  - Hai lớp chặn đường dẫn không có test: route ảnh chụp và `/assets`.
- **Chat app:** `slack.post` và `checkKey` gọi `fetch` toàn cục; `post` không có test.
- **Hạ tầng:** trên POSIX, `proc.stop` không bao giờ gửi SIGKILL, nên timeout của một check không chặn được tiến trình bỏ qua SIGTERM.
- **Web:**
  - "Subagent thất bại" có ba định nghĩa.
  - Sáu chỗ gọi `fetch` riêng ngoài `call()`.
  - Màu vàng của phía người bị dùng lại cho vai trò agent: `ai-engineer`, link, `colorFor`.
  - Phần tính các dòng của chuông nằm trong component, không có test.

## Các L

Mỗi phần có thêm vài L: bản chép nhỏ, kiểu còn rộng, tham số boolean, test thiếu nhánh. Danh sách đầy đủ ở các file `audit3-<phần>.md`.

## Đường tới 5

- Sửa 4 H và mọi M: mọi tiêu chí của mọi phần lên 5, vì L không giữ điểm.
- Sửa thêm các L rẻ và có chi phí thấy được (bản chép, kiểu, test).
- Kế hoạch: `docs/plans/2026-11-22-luxebots-clean3-plan.md`.
