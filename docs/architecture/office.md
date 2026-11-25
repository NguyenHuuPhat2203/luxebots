# Văn phòng 3D

Cảnh văn phòng 3D, director (SSE → cue), trạng thái từng role, cách dựng hình.
Quay lại [core.md](core.md).

## Văn phòng 3D

(`web/src/office/`, pane Office: một tab của nhóm cột phải, hay nơi người dùng kéo nó tới (xem "Bố cục" trong [web-ui.md](web-ui.md)). `three` lazy-load thành chunk riêng ~150 KB gzip khi tab Office được chọn lần đầu; pane không hiện thì không được dựng: chuyển tab đi thì `Stage.dispose()` giải phóng cảnh, về lại thì dựng lại, các figure ngồi vào bàn như lúc tải trang. Phím `Ctrl+\` mở hay đóng pane.)

Lịch sử: 3D với GLB Kenney (2026-11-10) → 2D canvas (2026-11-16) → 3D dựng thủ tục (2026-11-17). Bản này không có file asset nào: mọi thứ ghép từ hình khối bo tròn trong code.

- `colors.ts`: ai mặc màu nào, thuần (không three, nên node kiểm được): `ROLE_COLOR`, `colorFor` (agent custom), `hash`, và `Look`, `LOOK`, `lookFor` (gương mặt của từng role: da, tóc, kính, tai nghe, mũ, robot) mà `chibi.ts` vẽ 3D và `Avatar.tsx` vẽ SVG của web. Nhãn của chibi dùng Inter.
- `world.ts`: sơ đồ sàn (dữ liệu) + dựng cảnh.
  - `Kit`: bộ hình khối dùng chung (hộp bo cạnh `RoundedBoxGeometry`, cầu, chỏm cầu, trụ, viên nang, vòng), màu phẳng `MeshLambertMaterial`; geometry và material cache theo khoá, giải phóng một lần. Hình nhỏ dùng ít mặt hơn.
  - Ngoài nhà = thành phố nhìn từ sân thượng, dựng trong `city.ts` (`buildCity(scene, kit, owned, doorZ)` trả `{ dusk(on), drift(t) }`; `world.ts` chỉ gọi nó). Không còn bãi cỏ, cây, vườn:
    - sân thượng: sàn bê tông có khe, tường thấp có lan can kính, lối ván gỗ từ cửa nhà tới **chòi thang máy** (có cửa và bảng đèn; subagent bước ra từ cửa này, `world.door`, x=14), 3 máy lạnh, tháp nước, cột ăng-ten, 4 tấm pin mặt trời, ghế dài, 3 chậu cây, đèn dây trên 3 cột (dọc mép trái và mép sau, sau tường văn phòng nên không che bàn);
    - quanh sân thượng: khoảng 125 nhà hộp màu pastel, hai kiểu cửa sổ, texture canvas dùng chung; vòng nhà gần nhất thấp hơn sân thượng của ta (đỉnh dưới -12) để camera mặc định nhìn qua mái; tháp cao chỉ đứng hai bên, thành đường chân trời khi xoay camera; nhà phía sau bị hạ để không che tầm nhìn tới cầu;
    - mặt đất cách rất xa bên dưới (`GROUND` = -120): lưới phố 24 đơn vị, hàng nghìn đèn đường lúc chạng vạng, xe chạy trên phố;
    - vịnh (1400 × 300) có **cầu treo** ở z=-250 (tháp, cáp, thanh treo, đèn dọc mặt cầu, xe) và bờ xa với dải nhà ở hai hàng; sương mù (150 đến 560) pha màu vào chân trời;
    - vòm trời vẽ sau mọi thứ (`depthWrite: false`, `renderOrder = -1`), nên nhà quá bán kính vòm vẫn không bị cắt;
    - chạng vạng (`dusk(true)`, theme tối): cửa sổ phát sáng (ấm và lạnh, khoảng một phần năm tầng sáng hẳn), đèn phố, đèn cầu, đèn dây, sao và trăng, vệt phản chiếu mềm trên mặt nước dưới đèn cầu và bờ xa; mây ẩn đi. Ban ngày: bầu trời xanh, mây trắng, nhà pastel, cửa sổ không sáng;
    - camera mặc định nhìn xuống khoảng 35 độ, mép trên khung cao nhất chỉ tới 20 độ dưới đường chân trời, nên trời, sao, trăng và đường chân trời chỉ thấy khi xoay camera; trong khung mặc định thấy mái nhà gần, cầu ở xa và bờ xa;
    - `drift(t)`: mây trôi, xe chạy (phố và cầu), đèn báo nhấp nháy (cột ăng-ten, tháp nước, 6 nhà cao nhất, tháp cầu); không cấp phát mới mỗi khung. `Stage` không gọi `drift` khi `still` (reduced motion) nên cả ba đứng yên;
    - không nhà nào đổ hay nhận bóng; ánh sáng vẫn một `DirectionalLight` đổ bóng.
  - Nhà: bệ + sàn ván (một texture vẽ bằng canvas), tường kem có chân tường xanh bạc hà, tường sau có 3 cửa sổ, bảng việc, đồng hồ, kệ sách; tường phải có cửa mở; góc nghỉ có sofa bên trái; thảm + bàn họp tròn + 3 ghế; chậu cây, đèn cây, thùng rác.
  - Bàn mỗi role: mặt bàn trắng, sọc màu role, laptop (nắp sáng xanh khi gõ), sách, cốc, ghế màu role.
  - Ánh sáng: `HemisphereLight` + một `DirectionalLight` đổ bóng mềm; theme tối là buổi tối (trời xanh đậm, đèn trong phòng `glow` bật).
- `chibi.ts`: figure 3D ghép từ `Kit` (đầu tròn to, thân viên nang màu role, tay chân viên nang, mắt chớp, má hồng), mỗi role một gương mặt (tech-lead đeo kính, ai-engineer là robot, devops đội mũ bảo hộ, software-engineer đeo tai nghe…; agent custom lấy từ hash tên). Pose idle/walk/sit/read/write/type/hold/pick/nod/shrug là một dãy số góc khớp (`aim`), khớp trượt dần về đó; `overlay` vẽ thẻ tên, dòng việc, ô ký hiệu, bong bóng thoại.
- `director.ts` thuần: SSE message → cue:
  - Read/Glob/Grep → `fetch` ra kệ lấy sách về đọc;
  - Edit/Write/diff → `write`;
  - Bash/Agent/mcp → `type` laptop sáng;
  - Agent → subagent bước ra từ cửa chòi thang máy ở cuối lối ván (`world.door`), đứng trước bàn của role nó, `task` terminal → đi ra;
  - `ask` → cầm giấy ra bàn họp;
  - `state` sau review → `release` nod/shrug về bàn.
  - suy nghĩ đã lưu (`text` có `input.thinking`) không bao giờ thành lời nói của figure.
- `stage.ts`: `WebGLRenderer` + `OrbitControls` (xoay, zoom), và một canvas 2D phủ lên trên cho nhãn (chữ nét, không qua texture). Hàng đợi hành vi per figure (gộp cùng loại, tối đa 6); đường đi theo lối trống gần hơn trong hai lối (`AISLE` phía trước, `BACK` dọc tường sau) và cột trống bên phải mỗi bàn. `resize` lùi camera cho vừa phòng, giữ nguyên góc nhìn. `world` và `figures` là private: ngoài `Stage` chỉ có `dispatch`, `resize`, `setQuotaHit`, `setDusk(on)` và `dispose`. Nắp laptop sáng và cuốn sách trên bàn do `world.deskBusy(role, {laptop, book})` đổi, không phải `Stage` sờ vào vật liệu. Theme tối đi vào bằng `setDusk`: `Office.tsx` đọc `data-theme` của trang lúc mở và mỗi khi nó đổi (`MutationObserver`), không có vòng hỏi mỗi khung hình. `Chibi` nhận `still` (reduced motion) và `seated` làm tham số constructor; `walk(path)` không có callback.

Office nhận **SSE thô** (`App.subscribe`), không phải transcript đã merge (tool_use thay dòng live tại chỗ nên không xuất hiện qua `msgs`).

Check: `tests/web_director.test.ts` (`node:test`, chạy trong `npm test`; `director.ts` dùng `TERMINAL`, `subagentDone`, `agentName`, `web/src/feed.ts` và `fmtDur` của `web/src/blocks.ts`, nên quy tắc "subagent đã xong" và cách ghi thời lượng chỉ có một bản). `npm run build` trong `web/` kiểm kiểu phần còn lại.

Đã chạy thật 2026-11-17 (trình duyệt, cue giả lập qua `Director`): lead ra kệ lấy sách → về đọc; SE/QA gõ laptop sáng; subagent vào cửa, xếp hàng trước bàn, `+N` khi quá 4; BA và tech-lead cầm giấy ra bàn họp mỗi người một chỗ; theme tối; quota đỏ; reduced motion nhảy thẳng tới chỗ. Cảnh thành phố (2026-11-23) xem bằng trình duyệt qua một trang chỉ dựng `Stage`, ban ngày và chạng vạng, góc mặc định và góc xoay rộng; khoảng 338 nghìn tam giác mỗi khung (cả lượt đổ bóng; bản vườn cũ khoảng 390 nghìn).

## Ai làm / ai chờ tôi / cái gì kẹt / tốn bao nhiêu

(2026-11-11, tham khảo `docs/research/2026-11-11-office-references.md`):
`Director` (vẫn thuần, thời gian chỉ vào qua `now`) phát thêm cue `status`, `label`, `idle`, chỉ khi đổi.

**Ô ký hiệu** cạnh đầu (`badge.ts`, icon Lucide `hand`/`x`/`ellipsis`/`check` vẽ lên canvas, màu đọc từ CSS var lúc đặt), ưu tiên:

1. chờ người (`--accent-ink`, figure cầm giấy cổng, tới `decision`/`halted`/`declined`/`reset`)
2. lỗi (`--danger`: `tool_result.input.is_error` tới `tool_use`/`diff` kế, `result.input.is_error` tới trace kế, subagent `task` failed/killed)
3. đang nghĩ (`--muted`: có `delta`, không tool nào đang chạy)
4. xong (`--success`, `result` top-level không lỗi, mờ sau 4 s).

Đang làm thì không có ký hiệu (dáng người đã nói).

**Nhãn** (thẻ tên, dòng việc, bong bóng) vẽ trên canvas 2D phủ ngoài: `Stage.drawLabels` chiếu đỉnh đầu mỗi figure ra màn hình. Nhãn không đè nhau: nhãn nào chạm nhãn đã đặt thì bị đẩy lên trên (role có bàn đặt trước nên nhãn của họ đứng yên).

**Dòng việc** trên thẻ tên:

- tool đang chạy `Edit app.ts · 12s` (basename/lệnh cắt ngắn, đếm từ `tool_use` tới `tool_result`),
- xong lượt `$0.04 · 31s` (`cost_usd`, `duration_ms`) rồi mờ;
- subagent hiện text `task`;
- khi lượt của một chat kết thúc (tin `turn` `running: false`: xong, bị Stop hay lỗi) thì tool đang bay, đồng hồ của nhãn và trạng thái "đang nghĩ" của mọi role có trace trong chat đó được kết thúc như một `result` sẽ làm (lượt bị huỷ không gửi `tool_result`), và subagent của chat đó đi ra. Tool và nghĩ của chat khác giữ nguyên. `useFeed` chuyển tin `turn` tới `subscribe`, `Office` đưa nó vào `Director`.

**Rảnh = đứng**:

- `Director.tick` mỗi giây (từ `Office.tsx`), role không trace 20 s (`IDLE_MS`), không tool đang bay (vd chờ Keep/Undo), không ở cổng → đứng cạnh bàn;
- trace mới → ngồi lại trước cue việc;
- `seat()` tính mọi role có bàn từ lúc mở trang nên văn phòng yên thì cả đội đứng (ngồi luôn nghĩa là bận hoặc chờ).
- Delta không phát cue (chỉ khi đổi trạng thái).

**Subagent** cùng role xếp hàng ngang trước bàn role đó, quay mặt ra phòng (4 chỗ, quá thì huy hiệu `+N`; chỗ trống không dồn lên, ponytail); cả hàng chung một thẻ tên; tối đa 3 bong bóng thoại, bóng mới đẩy bóng cũ nhất. Subagent lớn dần lên ở cửa chòi thang máy khi tới và nhỏ dần khi đi. Subagent rời đi với dấu lỗi (và người gọi nó cũng có dấu lỗi) khi `subagentState` của nó là `failed`: dòng `task` kết thúc bằng `failed`, `killed` hay `stopped`, cùng một cách đọc với card và DAG ở web (`feed.ts`).

**Reduced motion**: vẫn một vòng render, cờ `still` ở `Stage`/`Chibi`:

- đi bộ thành nhảy tới chỗ, mây, xe và đèn báo đứng yên (không gọi `drift`), camera không trượt quán tính,
- pose là khung tĩnh, không chớp mắt,
- ký hiệu biến mất thay vì mờ,
- quota hết: đèn đỏ sáng đứng (bình thường thì nhấp nháy).

**Tab** `(N) luxebots` khi N feature có `waiting` (`App.tsx`).

## Khách và cổng

Agent custom nhận bàn khách (`GUEST_AT`, 4 chỗ, cấp theo thứ tự xuất hiện), màu hash từ tên (`colorFor` trong `colors.ts`, bỏ dải vàng, hue 35 đến 55, là màu phía con người, dải tím, dải đỏ và dải xanh lá để tên không giống dấu trạng thái). Màu role (`ROLE_COLOR`, cùng hue với các `.r-*` của `app.css`): ai-engineer là xanh chanh `#84cc16`, không phải vàng; tech-lead còn vàng, chờ chủ repo quyết.
Router không có figure.

Tool của VS Code cũng có cue (2026-11-11, `director.ts`):

- `read_file`, `grep_search`, `file_search`… → đi lấy sách;
- `replace_string_in_file`, `create_file`, `apply_patch`, `vscode_edit`… → viết.

Cổng (2026-11-11):

- `ask` → figure cầm giấy ra bàn họp, mỗi người một chỗ (`world.meeting`, không đứng chồng nhau). Phiếu gate đi tới bàn của role theo `GATE_ROLE`; phiếu `change` và `tool` của một chat (2026-11-23) đi tới bàn `software-engineer`, vì đó là developer của chat (`kind` quyết định, không phải `gate`);
- phiếu được quyết (`decision` khớp `slipId` = kênh + `key`, từ bất kỳ đâu; một `decision` cho phiếu không mở thì không đóng gì) thì về bàn, `approved` chọn gật hay nhún vai. Một phiếu đưa lên lại cùng `key` (thay đổi của chat sau một lượt) vẫn là một tờ giấy;
- `state=halted`, `declined` hoặc `reset` đóng mọi phiếu của kênh đó.
- Role còn phiếu khác đang chờ (2 feature, 2 task change, 2 lệnh tool) thì ở lại bàn tới phiếu cuối; giữ quá 10 phút thì tự về bàn.
- Sau khi tải lại trang `open` rỗng: director chỉ nghe tin live, nên phiếu đang chờ lúc đó không có người cầm giấy (như cổng trước đây); phiếu thật vẫn ở `gate-dock` và chuông, lấy từ `GET /api/slips`.
