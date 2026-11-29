# PHẦN E: ĐẶC TẢ GIAO DIỆN & TRẢI NGHIỆM NGƯỜI DÙNG (UI/UX SPECIFICATION)

> Thuộc bộ hồ sơ chuyển giao kỹ thuật tại `docs/handoff/`.  
> **Ghi chú minh bạch về ảnh chụp màn hình `[Chưa kiểm chứng]`**: Môi trường chạy không có trình duyệt headless (`chromium` / `google-chrome` / `playwright` đều không được cài đặt), nên tài liệu này không đính kèm ảnh PNG chụp trực tiếp mà cung cấp **Design Tokens chính xác tuyệt đối**, **ASCII wireframe theo từng breakpoint**, và **đặc tả tương tác/trạng thái từng màn hình** trích xuất trực tiếp từ mã nguồn.

---

## E.1. Triết lý thẩm mỹ & Hệ thống Design Tokens `[Hiện trạng mã nguồn]`

> **Xem đầy đủ bản đồ phối màu theo từng thành phần & Cẩm nang tái phối màu hài hòa tại [`07_COLOR_SYSTEM_AND_RETHEMING.md`](./07_COLOR_SYSTEM_AND_RETHEMING.md).**

Phong cách thiết kế xuyên suốt là **Modern Zen × Premium Editorial × Elegant Productivity**: nền sáng ấm nhẹ (giấy ngà thanh lịch), tương phản chữ sắc nét, không lạm dụng đổ bóng nặng, hạn chế tối đa cảm giác "báo động liên tục" bằng cách phân tách rõ màu trạng thái, màu hạng mục và màu cảnh báo.

### 1. Bảng màu thương hiệu & Bề mặt (`src/styles/tokens.ts` & `src/index.css`)

| Token | Mã Hex chính xác | Vai trò sử dụng |
| :--- | :---: | :--- |
| `huyenLam` (`--color-huyen-lam`) | `#14243F` | Màu chủ đạo (Primary Ink, Sidebar tối, Topbar 52px, Nút hành động chính, Tiêu đề cấp 1). |
| `huyenLamDeep` (`--color-huyen-lam-deep`) | `#0D192E` | Sắc trầm nhất (Viền Sidebar, nền thẻ hồ sơ user cuối Sidebar). |
| `lamTriTue` (`--color-lam-tri-tue`) | `#274467` | Trạng thái hover của nút chính, focus ring, cuối gradient Hero tối, điểm nhấn phụ. |
| `minhKim` (`--color-minh-kim`) | `#C9A14B` | Điểm nhấn tinh tế (Active nav accent, CTA trên Hero tối, seal hairline, nút chuyển công tắc). |
| `kimQuang` (`--color-kim-quang`) | `#F1D58B` | Vàng sáng rực **chỉ dùng trên nền tối Huyền Lam** (active sidebar, nút Topbar, số nổi bật Hero). |
| `minhKimInk` (`--color-minh-kim-ink`) | `#78530E` | Chữ vàng đậm trên nền sáng (đạt chuẩn tương phản WCAG AA > 6:1). |
| `minhKimSoft` (`--color-minh-kim-soft`) | `#FBF6E8` | Nền nhấn nhẹ cho banner thông tin/cảnh báo nhẹ. |
| `minhKimBorder` (`--color-minh-kim-border`) | `#DFC787` | Viền đi kèm `minhKimSoft`. |
| `chuSa` (`--color-chu-sa`) | `#913F3D` | Đỏ đất Chu Sa dịu tiết chế (5–8% ngân sách thị giác): quá hạn, dấu nhấn, hover đăng xuất — không dùng đỏ neon. |
| `chuSaSoft` / `chuSaBorder` | `#F8EFEF` / `#D9B6B5` | Nền và viền dịu đi kèm `chuSa`. |
| `lamSang` / `Soft` / `Ink` | `#477FAE` / `#EFF6FB` / `#285780` | Cặp màu cố định cho **Tài liệu tham khảo (Đầu vào)** và focus ring ô tìm kiếm. |
| `thanhNgoc` / `Soft` / `Ink` | `#328578` / `#EEF7F5` / `#1F5E54` | Cặp màu cố định cho **Tài liệu kết quả (Đầu ra)** và thanh tiến độ hoàn thành. |
| `ngaThien` (`--color-nga-thien`) | `#FAF8F3` | Nền trang tổng thể (Canvas background — Ngà Thiền ấm mắt). |
| `trangNga` (`--color-trang-nga`) | `#FFFDFC` | Trắng ngà ấm (Toolbar `TasksView`, menu nổi di động, pha `color-mix`). |
| `surface` | `#FFFFFF` | Nền mặc định của **MỌI thẻ công việc** và card nội dung. |
| `surfaceMuted` (`--color-surface-muted`) | `#F3EFE6` | Nền hover nhẹ, chip mã công việc, thẻ phụ. |
| `ngaXam` (`--color-nga-xam`) | `#E6E2D8` | Viền mảnh mặc định giữa các khối/card/bảng (card border `#E5DFD2`, hover `#CFC6B4`). |
| `inkBody` / `inkMuted` | `#1E293B` / `#5A6270` | Chữ thân bài đọc dài và chữ phụ/metadata. |

> `[Đề xuất tái triển khai]`: Khi áp dụng cho `ketoandieutam.vn`, giữ nguyên cấu trúc 4 tầng màu và công thức tái phối màu tại [`07_COLOR_SYSTEM_AND_RETHEMING.md`](./07_COLOR_SYSTEM_AND_RETHEMING.md) nếu cần đổi sang màu nhận diện riêng của website kế toán `[Chưa kiểm chứng]`.

### 2. Bảng màu 5 Trạng thái chuẩn + Thiếu trạng thái (`STATUS_META` & `UNSET_STATUS_META`)

| Trạng thái | Nền (`bg`) | Chữ (`text`) | Viền / Top Hairline (`border`) | Biểu tượng (`lucide-react`) |
| :--- | :---: | :---: | :---: | :--- |
| **`Đang làm`** | `#BDD7EE` | `#103A5C` | `#9CC2E5` | `PlayCircle` |
| **`Chờ duyệt`** | `#FFE699` | `#5C4300` | `#E8C868` | `Clock3` |
| **`Tạm dừng`** | `#FFC7CE` | `#6B111C` | `#F0A4AE` | `PauseCircle` |
| **`Hoàn thành`** | `#A9D08E` | `#1E4612` | `#8BBC6B` | `CheckCircle2` |
| **`Chưa bắt đầu`** | `#EDEDED` | `#404040` | `#D4D4D4` | `CircleDashed` |
| **`Thiếu trạng thái` (`null`)** | `#FFF8E7` | `#7C4D00` | `#D9A84E` *(viền nét đứt `border-dashed`)* | `AlertTriangle` |

### 3. Quy tắc hòa âm màu ngữ nghĩa V2.3 `[Quyết định thiết kế]`
1. **Không nhuộm nền vàng cả thẻ công việc**: Mọi thẻ công việc trong `MyTasksView` và `TasksView` mặc định dùng nền trắng `#FFFFFF`, viền mảnh trung tính `#E5DFD2` (hover `#CFC6B4`).
2. **Hairline trên cùng phản ánh đúng Trạng thái**: Trên thẻ `MyTasksView`, dải hairline `2.5px` trên cùng lấy trực tiếp từ `statusMeta.border` (`STATUS_META` / `UNSET_STATUS_META`), không ghi đè thành màu cảnh báo.
3. **Cảnh báo khu trú đúng chỗ**: Thiếu `Bước tiếp theo` trên việc Đang làm chỉ hiện chip nhỏ cục bộ (`bg-[#FFF8E7] border-[#EBD29B] text-[#7C4D00]`) ở hàng Bước tiếp theo — không đổi màu toàn bộ thẻ; quá hạn hiển thị qua badge `chuSa` (`#913F3D` trên `#F8EFEF`).
4. **Phân nhóm màu Tài liệu cố định toàn ứng dụng**:
   - **Tài liệu tham khảo (Reference / Đầu vào)**: tông **Lam Sáng** (`#477FAE` / `#EFF6FB` / `#285780`).
   - **Tài liệu kết quả (Result / Đầu ra)**: tông **Thanh Ngọc** (`#328578` / `#EEF7F5` / `#1F5E54`).
5. **Typography & Iconography**:
   - Font chữ chính: `'Plus Jakarta Sans'`, fallback `-apple-system, BlinkMacSystemFont, sans-serif`.
   - Font số/mã công việc/tỷ lệ: `'JetBrains Mono'` kèm `font-variant-numeric: tabular-nums` (class `.font-mono-tabular`) để số liệu thẳng hàng tuyệt đối.
   - Icon thống nhất `strokeWidth: 1.75` (`TBHGN_ICON`).
   - Vùng chạm tối thiểu trên thiết bị cảm ứng: **`min-h-[40px]` – `44px`** cho mọi nút tương tác chính.
   - Hỗ trợ `prefers-reduced-motion: reduce` (tắt animation chuyển động khi người dùng bật cài đặt hệ điều hành).

---

## E.2. Khung ứng dụng (Application Shell & Navigation) `[Hiện trạng mã nguồn]`

```text
DESKTOP (>= 1024px)                               MOBILE (< 1024px)
+--------------+-------------------------------+  +-------------------------------+
| SIDEBAR 240px| TOPBAR 52px (breadcrumb + cta)|  | HEADER 52px (Logo + +Thêm)    |
| (Huyen Lam)  +-------------------------------+  +-------------------------------+
|              |                               |  | [Banner lỗi danh bạ nếu có]   |
| - Tổng quan  |   MAIN CONTENT                |  |                               |
| - Việc tôi   |   (max-w-7xl, bg-nga-thien)   |  |   MAIN CONTENT                |
| - Công việc  |                               |  |   (padding-bottom cho nav)    |
| - Tài liệu   |                               |  |                               |
| ------------ |                               |  +-------------------------------+
| (Quản trị)   |                               |  | BOTTOM NAV (5 khe cố định):   |
| - Hạng mục*  |   [Slide-over Drawer 560px]   |  | [Tổng][Tôi][Việc][TL][Thêm...] |
| - Thành viên*|                               |  |  ^ Menu "Thêm" xổ Hạng mục /  |
| - Cài đặt**  |                               |  |    Thành viên / Cài đặt /     |
| ------------ |                               |  |    Đăng xuất                  |
| [Hồ sơ user] |                               |  +-------------------------------+
+--------------+-------------------------------+
* Hạng mục: Admin + Moderator | ** Thành viên & Cài đặt: chỉ Admin (Member xem bản giới hạn Thành viên nếu vào)
```

- **Thanh cảnh báo không im lặng**: Nếu đọc danh bạ công khai (`memberDirectory`) thất bại, shell hiển thị ngay thanh banner vàng/đỏ có nút **"Thử tải lại"** — không bao giờ âm thầm che lỗi thành danh sách trống.
- **Toast thông báo**: Góc dưới phải trên desktop, phía trên bottom nav trên mobile, tự đóng sau vài giây, phân màu thành công / cảnh báo / lỗi.

---

## E.3. Đặc tả chi tiết 10 Màn hình, Ngăn kéo và Hộp thoại

### Màn hình 1: `AuthGate` (Cổng đăng nhập & Kiểm tra quyền)
- **Bố cục**: Căn giữa toàn màn hình (`min-h-screen bg-nga-thien`), thẻ trắng `max-w-md` với đường viền 3 sắc thái trên đỉnh (Huyền Lam + Minh Kim + Chu Sa).
- **5 trạng thái hiển thị rõ ràng**:
  1. `loading`: Đang kiểm tra phiên và quyền truy cập.
  2. Chưa đăng nhập: Nút chính `"Đăng nhập bằng Google"` (Popup) + nút phụ `"Trình duyệt di động chặn popup? Thử chuyển hướng Google"` (Redirect fallback).
  3. `bootstrap_eligible`: Biểu mẫu xác minh Quản trị viên đầu tiên (gọi server xác thực ID Token).
  4. `locked`: Thẻ đỏ dịu thông báo tài khoản bị khóa + nút Đăng xuất.
  5. `unauthorized`: Thẻ trung tính thông báo tài khoản chưa được cấp quyền + nút `"Kiểm tra lại quyền"` + nút `"Đăng xuất"`.
- **Trạng thái lỗi**: Banner đỏ hiển thị thông báo lỗi sạch (không lộ stack trace / token).

---

### Màn hình 2: `OverviewView` (Tổng quan dự án — Smart Dashboard V2.0)

```text
+-----------------------------------------------------------------------------+
| TỔNG QUAN DỰ ÁN                                       [+ Tạo công việc*]    |
+-----------------------------------------------------------------------------+
| [Tổng: 20] [Đang làm: 7] [Chờ duyệt: 2] [Tạm dừng: 10] [Hoàn thành: 0] [Chưa BĐ: 0] |
+-----------------------------------------------------------------------------+
| Quá hạn: 1  |  Thiếu trạng thái: 1  |  Tiến độ chung: [===       ] 15%      |
+-----------------------------------------------------------------------------+
| CẦN CHÚ Ý (Watchlist — chống đếm trùng, mỗi việc hiện ĐÚNG 1 LẦN)           |
|  * [1.1] Rà soát mẫu A     [Quá hạn] [Cần bạn duyệt*]   Hạn 01/06  [Chi tiết]
|  * [3.2] Đối chiếu mục B             [Cần bạn duyệt*]   Hạn 20/06  [Chi tiết]
|  [Xem thêm (hiện 3 trên mobile / 6 trên desktop)]                           |
+-----------------------------------------------------------------------------+
| [v] CẦN RÀ SOÁT DỮ LIỆU (2) — Dải toàn chiều rộng (thu gọn/mở rộng)         |
|   +---------------------------------+ +---------------------------------+   |
|   | [4.4] Thiếu người thực hiện     | | [4.5] Thiếu trạng thái          |   |
|   +---------------------------------+ +---------------------------------+   |
+-----------------------------------------------------------------------------+
| NHÓM CÔNG VIỆC CHÍNH (Danh sách động từ việc cha đang hoạt động)            |
|  [1] Nhóm A | Hạng mục | [====---] 2/4 | [Xem việc con ->] [Chi tiết]       |
+-----------------------------------------------------------------------------+
```

- **Quyết định thiết kế V2.0**:
  - **Không dùng bố cục 2 cột 50/50 lệch chiều cao** giữa Chờ duyệt và Cần rà soát như bản V1 cũ; chuyển cả Watchlist và dải Cần rà soát sang **toàn chiều rộng (full-width)**, bên trong Cần rà soát chia lưới 2 cột trên desktop.
  - Dải Cần rà soát **tự động mở sẵn** cho Admin/Moderator trên desktop, thu gọn mặc định trên mobile để giảm cuộn dài.
  - **Tương tác bấm KPI**: Bấm bất kỳ thẻ KPI nào (VD: `Chờ duyệt`, `Quá hạn`, `Thiếu trạng thái`, `Cần rà soát`) sẽ điều hướng sang `TasksView` với đúng bộ lọc tương ứng.
  - **Nút `Xem việc con`**: Nhảy sang `TasksView`, tự động mở rộng việc cha tương ứng (`focusParentId`), cuộn mượt đến đúng thẻ cha và nhấp nháy vòng viền Minh Kim `2.2 giây`.
- **Responsive**: Dải 6 KPI xếp 2 cột trên mobile, 3 cột trên tablet, 6 cột trên desktop; Watchlist hiện mặc định 3 dòng trên mobile và 6 dòng trên desktop + nút mở rộng.

---

### Màn hình 3: `MyTasksView` (Việc của tôi — V2.0 + Semantic Color Harmony V2.3)

```text
+-----------------------------------------------------------------------------+
| HERO (Gradient Huyền Lam nhẹ): Xin chào, Nguyễn Minh Anh  [Member]          |
| [Đang làm: 3]   [Chờ duyệt: 1]   [Tạm dừng: 0]   [Cần chú ý: 2]             |
+-----------------------------------------------------------------------------+
| [Tìm kiếm việc của tôi...]  [Lọc trạng thái v]  [Sắp xếp: Ưu tiên v]        |
+-----------------------------------------------------------------------------+
| VIỆC ĐƯỢC GIAO TRỰC TIẾP (4)                                                |
| +-------------------------------------------------------------------------+ |
| |============ (Hairline 2.5px theo statusMeta.border) ============| |
| | [1.2] Tên công việc (nền TRẮNG #FFFFFF)          [Chi tiết] [Status v]  | |
| | Thuộc cha: [1] Nhóm A · Hạng mục · Đồng thực hiện: +1 người             | |
| | Bước tiếp theo: [Chưa có bước tiếp theo (chip vàng cục bộ)] [Cập nhật]  | |
| | Hạn: 20/07/2026  |  Trạng thái đã lưu vs đang chọn -> [Lưu] [Hủy]       | |
| +-------------------------------------------------------------------------+ |
|                                                                             |
| [>] VIỆC CHUNG CỦA NHÓM (2) — Khối thu gọn riêng, KHÔNG cộng vào KPI trên   |
+-----------------------------------------------------------------------------+
```

- **Quy tắc tương tác quan trọng**:
  - **Đổi trạng thái tại chỗ**: Chọn trạng thái mới trên thẻ hiện rõ `Đã lưu` vs `Đang chọn` và nút `Lưu` (hoặc lưu trực tiếp có spinner); mục `'Hoàn thành'` bị khóa (`disabled`) kèm chú thích rõ nếu `canUserApproveTask === false`.
  - **Sửa Bước tiếp theo tại chỗ**: Cho phép gõ và lưu ngay không cần mở drawer; **nếu lưu lỗi / xung đột version → giữ nguyên nội dung đang gõ**, không xóa trắng ô nhập.
  - **Trạng thái trống (Empty state)**: Nếu user không có việc trực tiếp nào (VD: Viewer mới đăng nhập), hiển thị thẻ trống thân thiện kèm nút xem toàn bộ Danh sách công việc.

---

### Màn hình 4: `TasksView` (Danh sách công việc — V2.0, V2.1, V2.2, V2.3)

```text
DESKTOP (>= 640px) — Lưới 5 cột cố định (DESKTOP_GRID_COLS):
+-----------------------------------------------------------------------------+
| STICKY TOOLBAR: [Tìm kiếm...] [Lọc nâng cao (n)] [Xổ/Thu tất cả] [+ Tạo*]   |
+-----------------------------------------------------------------------------+
| [v] [3] Tiêu đề việc cha                     [Chi tiết]   | Hạng mục | NV | Status | TL |
|         [2 việc con] [0/2] [1 chờ duyệt]                  |          |    |        |    |
|  |                                                                          |
|  +-- [3.1] Tiêu đề việc con 1                             | (kế thừa)| NV | Status | TL |
|  +-- [3.2] Tiêu đề việc con 2 [Quá hạn]                   | (kế thừa)| NV | Status | TL |
+-----------------------------------------------------------------------------+

MOBILE (< 640px, tối ưu 375px–430px — V2.1 & V2.2):
+---------------------------------------+
| [v] [3]              [Chi tiết][Đ.làm]|  <-- Hàng đầu cố định: trái [chevron+mã],
| Tiêu đề việc cha đủ rộng không bị ép  |      phải [Chi tiết + StatusBadge]
| [Hạng mục] [2 việc con · 0/2]         |
| [!] 1 chờ duyệt                       |  <-- Tối đa 2 tín hiệu cảnh báo con
+---------------------------------------+
 | (rail mảnh left-[14px], indent 12px)
 | +-----------------------------------+
 +-| [3.1] Tiêu đề việc con  [Chờ duyệt]|
   | Hạn 01/06 · Minh Anh · [2 TL]     |
   +-----------------------------------+
```

- **4 Bài học UX thực chiến đã được chứng minh và khóa chặt (V2.0 → V2.2)**:
  1. **Tương tác tự nhiên trên việc cha có việc con**: Bấm vào **thân thẻ cha** hoặc chip **`N việc con`** → **xổ/thu gọn danh sách việc con** (không tự ý bật Drawer làm gián đoạn khám phá). Với việc cha **không có việc con**, bấm vào thẻ mở thẳng Drawer chi tiết.
  2. **Vị trí nút `Chi tiết` cố định (V2.2)**: Không đặt `Chi tiết` trôi nổi theo độ dài metadata. Trên mobile `<640px`, đặt cố định ở góc phải hàng đầu cạnh `StatusBadge` (luôn hiển thị, không cần hover); trên desktop `sm+`, đặt cố định cạnh phần tiêu đề.
  3. **Tiết kiệm chiều ngang trên mobile (V2.1)**: Không dành cột riêng quá rộng cho nút chevron; gộp `chevron + displayCode` sát nhau với vùng chạm `40–44px`; việc con chỉ thụt lề mảnh (`pl-[26px]` với thanh dọc `left-[14px]` trên mobile vs `left-[38px]` trên `sm+`) để tiêu đề việc con không bị gãy dòng quá mức trên màn hình `375px`.
  4. **Popover tài liệu nhanh**: Bấm nút tài liệu trên dòng mở popover tách rõ 2 tab/nhóm **Tham khảo (Lam Sáng)** và **Kết quả (Thanh Ngọc)** để mở link chỉ với 1 chạm mà không cần vào Drawer.
- **Lọc & Tìm kiếm**: Trên mobile dùng Bottom/Slide-over Filter Drawer; trên desktop dùng Popover bộ lọc + dải chip bộ lọc đang bật kèm nút `"Xóa lọc"`.

---

### Màn hình 5: `TaskDetailDrawer` (Ngăn kéo chi tiết công việc — 560px)

```text
+--------------------------------------------------+
| [<- Việc cha: [3] Nhóm A]            [v4]  [ X ] |  <-- Breadcrumb nếu là việc con
| [3.1] Tiêu đề công việc                          |
| [StatusBadge] [CategoryChip] [ReviewBadge?]      |
| [Sửa*]  [Đặt Chờ duyệt*]  [Lưu trữ*]             |  <-- Nút ngữ cảnh theo RBAC
+--------------------------------------------------+
|  [ Chi tiết ]   [ Góp ý (3) ]   [ Lịch sử (7) ]  |  <-- 3 Tab cố định
+--------------------------------------------------+
| (Nếu xung đột version -> Banner cam:             |
|  "Bản ghi vừa được cập nhật lên v5 bởi ..."      |
|  [Tải bản mới nhất (v5)] — KHÔNG mất bản nháp!)  |
|                                                  |
| 1. TỔNG QUAN (Người thực hiện, Người duyệt, Hạn, |
|    Bước tiếp theo, Hạng mục)                     |
| 2. VIỆC CON (NẾU LÀ VIỆC CHA — ĐẶT NGAY TẠI ĐÂY!)|  <-- Ưu tiên vị trí V2.0
|    Tiến độ 1/3 · [+ Thêm việc con*]              |
|    - [3.1] Việc con 1  [Đang làm]  -> bấm mở     |
| 3. TÀI LIỆU THAM KHẢO (Lam Sáng) [+ Thêm*]       |
|    (Sửa tên / Chuyển sang Kết quả / Xóa / Mở)    |
| 4. TÀI LIỆU KẾT QUẢ (Thanh Ngọc) [+ Thêm*]       |
| 5. GHI CHÚ                                       |
+--------------------------------------------------+
```

- **Quy tắc tương tác & An toàn dữ liệu**:
  - **Vị trí khối Việc con (V2.0)**: Bắt buộc đặt ngay dưới phần Tổng quan (trên Tài liệu và Ghi chú) để người dùng mở việc cha thấy ngay toàn bộ việc con và chuyển qua lại cha ↔ con mượt mà.
  - **Cơ chế `isDirty` guard**: Khi đang ở chế độ Chỉnh sửa và có thay đổi chưa lưu, bấm đóng Drawer (`X`), bấm backdrop, nhấn `Esc`, hoặc bấm chuyển sang việc con/việc cha khác → hiện thanh xác nhận nội tuyến (`Tiếp tục sửa` / `Bỏ thay đổi`) trước khi rời đi.
  - **Phím tắt `Escape` theo tầng**: Đóng form con/popover trước → hiện cảnh báo `isDirty` nếu đang sửa → đóng Drawer nếu sạch.
  - **Nút hành động nhanh theo ngữ cảnh (Edit mode)**: Hiện gợi ý chuyển nhanh `Đặt Chờ duyệt`, `Tiếp tục làm`, hoặc `Chọn Hoàn thành` (chỉ bật khi `canUserApproveTask === true`).

---

### Màn hình 6: `NewTaskModal` (Hộp thoại tạo công việc mới)
- **Cấu trúc 3 phần rõ ràng**:
  1. **Công việc**: Chuyển đổi `Việc chính` / `Việc con` (với `member`, khóa cứng ở `Việc con`), bộ chọn việc cha có ô tìm kiếm (chỉ hiện các việc cha hợp lệ theo RBAC), mã hiển thị tự gợi ý (`displayCode`), tiêu đề, hạng mục (tự khóa/kế thừa nếu là việc con).
  2. **Phân công**: Với Admin/Mod: chọn nhiều `assigneeUids` + tùy chọn `approverUids` từ danh sách thành viên hoạt động; với `member`: tự động gán duy nhất chính mình.
  3. **Theo dõi**: Trạng thái ban đầu (**UI ẩn `'Hoàn thành'` cho mọi vai trò**; phía `firestore.rules` cấm cứng `status != 'Hoàn thành'` cho `member`, còn Admin/Moderator được phép ở tầng Rules cho nhu cầu import/quản trị), Hạn hoàn thành (`YYYY-MM-DD`), Bước tiếp theo, Ghi chú.
- **Bảo vệ đóng nhầm**: Nếu người dùng đã gõ tiêu đề/nội dung rồi bấm Hủy hoặc backdrop → hỏi xác nhận bỏ bản nháp.

---

### Màn hình 7: `DocumentsView` (Trung tâm Tài liệu)
- **Bố cục**:
  - Hero tổng hợp số lượng tài liệu + nút `+ Thêm tài liệu` (cho người có quyền sửa ít nhất 1 task).
  - **2 thẻ Showcase song song**: **Tài liệu tham khảo** (Lam Sáng — đếm số lượng) và **Tài liệu kết quả** (Thanh Ngọc — đếm số lượng); bấm vào từng thẻ lọc nhanh theo nhóm đó.
  - **Thanh lọc hợp nhất**: Ô tìm kiếm (tên tài liệu, URL, mã/tên công việc, tên người), lọc Hạng mục, chip `Cần rà soát` (thiếu URL hoặc tên chung chung), chip `URL trùng lặp`, và nút chuyển chế độ hiển thị **`Danh sách`** / **`Thẻ`**.
  - **Hành động trên mỗi tài liệu**: Mở liên kết ngoài (new tab `rel="noopener noreferrer"`), nhảy mở `TaskDetailDrawer` của công việc chứa tài liệu đó, Sửa (đổi tên, đổi URL, đổi nhóm Tham khảo ↔ Kết quả), Xóa (có kiểm tra `version` của task đích và cảnh báo trùng URL).
- **Mở rộng đề xuất cho Cloudflare R2 `[Đề xuất tái triển khai]`**: Trong modal Thêm tài liệu, cho phép chuyển đổi giữa 2 tab **`Tải tệp lên (R2)`** và **`Gắn liên kết ngoài (URL)`**, hiển thị kích thước tệp, loại tệp (PDF/XLSX/DOCX/Ảnh) và nút tải xuống qua presigned URL.

---

### Màn hình 8: `CategoriesView` (Quản lý Hạng mục)
- **Phạm vi truy cập**: Admin & Moderator (Member/Viewer thấy thông báo giới hạn quyền).
- **Tính năng**:
  - Tạo/sửa hạng mục với 6 màu gợi ý sẵn (palette editorial) + bộ chọn màu tùy chỉnh.
  - Nút mũi tên Lên/Xuống hoán đổi `sortOrder` giữa 2 hạng mục liền kề.
  - Công tắc `Ngừng dùng` / `Kích hoạt` (`isActive`) thay vì xóa cứng.
  - Nút `Xóa` **chỉ bật khi có đúng `0` công việc đang tham chiếu** (kể cả đã lưu trữ); nếu > 0 thì hiển thị lý do khóa xóa.
  - Mỗi dòng hạng mục có thể mở rộng xem nhanh danh sách công việc thuộc hạng mục đó và nút nhảy sang `TasksView` đã lọc sẵn.

---

### Màn hình 9: `MembersView` (Quản lý Thành viên)
- **Phạm vi truy cập**: Chỉ Admin quản trị; tài khoản không phải Admin nhận thẻ thông báo giới hạn quyền.
- **Tính năng cần kế thừa**:
  - Nút `Đồng bộ danh bạ` (sync lại danh bạ công khai nếu phát hiện lệch).
  - Biểu mẫu **Mời thành viên mới**: Email, Tên hiển thị chính thức, Vai trò (`admin`/`moderator`/`member`/`viewer`), cờ `Quyền duyệt (canApprove)`.
  - Bảng **Thành viên hiện tại**: Sửa tên hiển thị chính thức tại chỗ (tự đồng bộ danh bạ công khai), đổi vai trò, bật/tắt `canApprove`, khóa/mở khóa (`isActive`, chống tự khóa chính mình).
  - Bảng **Lời mời đang chờ**: Sửa quyền hoặc thu hồi/khóa lời mời trước khi người được mời đăng nhập.
- **Phần cần LOẠI BỎ khi tái triển khai**: Bước 2 (`Ánh xạ tài khoản Sheet cũ / đổi UID tài khoản tạm`) là công cụ di trú một lần của dự án nguồn — không mang sang `ketoandieutam.vn`.

---

### Màn hình 10: `AdminSettingsView` (Cài đặt Quản trị)
- **Phạm vi truy cập**: Chỉ Admin.
- **Tính năng cần kế thừa**:
  1. Công tắc `role="switch"` bật/tắt **Cho phép người mới đăng nhập tự do (ở quyền Viewer)** kèm hộp cảnh báo bảo mật rõ ràng khi BẬT.
  2. Khối **Sao lưu & Xuất dữ liệu**: Nút xuất bảng tính CSV và nút sao lưu JSON đầy đủ (chỉ Admin).
  3. Khối **Tóm tắt 4 vai trò phân quyền** kèm bộ đếm số lượng tài khoản hoạt động / Moderator.
- **Phần cần LOẠI BỎ**: Khối `Nhập dữ liệu 20 công việc dự án sách & Đối chiếu Firestore`.
