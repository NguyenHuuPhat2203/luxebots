# Audit lần 4 luxebots: đo lại sau đợt dọn thứ ba

Ngày: 2026-11-23. Commit: `addb840`, sau 10 task của `docs/plans/2026-11-22-luxebots-clean3-plan.md`. Phạm vi: `src/`, `web/src/`, `tests/` (648 test: 647 qua, 1 bỏ qua trên Windows). Báo cáo không sửa mã.

## Cách làm

- Như các lần trước: cùng 8 phần, cùng bốn tiêu chí, cùng mốc điểm, cùng lập trường YAGNI (`docs/research/2026-11-22-audit2-clean-code-solid.md`, mục "Cách làm").
- 8 reviewer mới, không ai viết mã này.
- Bản đầy đủ từng phần ở `.superpowers/sdd/2026-11-22-luxebots-clean3-plan/audit4-<phần>.md`.

## Kết quả

| Phần | CC | CA | OOP | SOLID |
|---|---|---|---|---|
| Core, brain | 5 | 5 | 5 | 5 |
| Memory | 5 | 5 | 5 | 5 |
| Agents, orchestrator | 4,5 | 5 | 5 | 5 |
| Lobby, inbox, routines | 3 | 5 | 5 | 5 |
| Server, lệnh | 5 | 5 | 5 | 5 |
| Chat app, auth | 5 | 5 | 5 | 5 |
| Hạ tầng repo | 5 | 5 | 5 | 5 |
| Web | 5 | 5 | 5 | 5 |
| **Trung bình** | **4,69** | **5** | **5** | **5** |

Các lần đo trước:

| Lần | Commit | CC | CA | OOP | SOLID |
|---|---|---|---|---|---|
| 1 | (bản port) | 3,0 | 3,0 | 3,4 | 2,9 |
| 2 | `848668f` | 3,7 | 4,1 | 4,6 | 4,0 |
| 3 | `c0d6d0f` | 3,56 | 4,75 | 4,94 | 4,75 |
| 4 | `addb840` | 4,69 | 5 | 5 | 5 |

## Hai phát hiện còn giữ điểm dưới 5

1. **[H] Lobby: đổi app Microsoft vẫn dùng token của tài khoản cũ.**
   - **Ở đâu:** `inbox.ts` `use()` cùng `graph.ts`.
   - **Chuyện gì xảy ra:** `use()` dựng `GraphAuth` mới và xoá thư cùng cursor, nhưng giữ file `inbox.token`. Cache token không ghi client, tenant hay tài khoản. Trong lúc chờ đăng nhập, hoặc khi token cũ còn hạn, một lượt fetch đọc thư của tài khoản cũ vào hộp mới.
   - **Nguồn gốc:** lỗi do bản port. Bản Python dùng msal, cache của nó gắn theo client và authority.
   - **Lỗi L cùng chỗ:** `/inbox login` chạy ngoài khoá, nên một `setup` gõ trong lúc chờ đăng nhập bị ghi đè.
2. **[M] Orchestrator: test idle của `Agent.watched` phụ thuộc đồng hồ thật.**
   - Ngưỡng 100 ms với nhịp 20 ms.
   - Test hỏng một lần trong 5 lần chạy khi máy bận.

## Các L

Mỗi phần còn vài L: bản chép nhỏ, kiểu còn rộng, hàm dài vì là dữ liệu khai báo. Ví dụ: `writeJson` chép 5 nơi, `escapeHtml` chép 2 nơi, `truthy` chép 2 nơi. Danh sách đầy đủ ở các file `audit4-<phần>.md`. Theo mốc điểm, L không giữ điểm.

## Đường tới 5

- Sửa lỗi H của lobby, kèm lỗi L cùng chỗ.
- Sửa test idle của orchestrator.
- Đo lại hai phần đó với reviewer mới.

## Trạng thái

- Vòng sửa thứ 4 (Task 11 và 12 trong plan lần 3) đã sửa hai phát hiện trên, commit `29e535c` đến `103d71e`:
  - Lobby: `use()` gọi `GraphAuth.retire()` dưới khoá; `retire()` xoá `inbox.token`, chặn mọi lần ghi muộn, và `token()` của auth đã nghỉ không trả token nữa. `/inbox login` chỉ lưu khi hộp thư chưa đổi. `checks.loadOrNone` dùng chung cho lobby và routines.
  - Orchestrator: test idle có biên an toàn 25 lần.
  - Orchestrator, phát hiện thêm khi review:
    - `handle` chạy `step` trên bản sao trước khi ghi event, nên log chỉ giữ event mà máy trạng thái nhận;
    - spec sửa tay được kiểm chặt ở route (400 `invalid spec: …`), còn khi `step` đọc thì đọc dễ dãi (`cleanSpec`, không bao giờ ném);
    - một log không còn replay được chỉ làm dừng (`HALTED`) feature của nó, không kéo cả project;
    - test hạn mức (`orchestrator.t14`) không còn phụ thuộc thời gian.
- Đo lại hai phần với reviewer mới:

  | Phần | Commit | CC | CA | OOP | SOLID |
  |---|---|---|---|---|---|
  | Lobby, inbox, routines | `73e0697` | 5 | 5 | 5 | 5 |
  | Agents, orchestrator | `538e2e5` | 5 | 5 | 5 | 5 |

  - Lần đo đầu ở `73e0697` cho orchestrator CC 4,5: spec đọc chặt cả khi replay, nên một log cũ có spec sửa hỏng làm hỏng cả project. Lỗi này đã sửa ở `db90783` và `538e2e5`, rồi đo lại.
  - Bản đầy đủ: `audit5-lobby.md`, `audit5-orchestrator.md`, `audit6-orchestrator.md`.
- **Kết quả cuối:** cả 8 phần đều 5 ở cả bốn tiêu chí. Mỗi phần chỉ còn L, liệt kê trong các file audit.
