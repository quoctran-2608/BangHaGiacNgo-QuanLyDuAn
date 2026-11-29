# PHẦN J: HỆ THỐNG MÀU SẮC, QUY CHUẨN PHỐI MÀU & CẨM NANG TÁI PHỐI MÀU HÀI HÒA

> Thuộc bộ hồ sơ chuyển giao kỹ thuật tại `docs/handoff/`.  
> Nguồn chân lý mã nguồn: `src/styles/tokens.ts`, `src/index.css`, `src/utils/taskHelpers.ts` (dòng 18–164), `src/components/StatusBadge.tsx`, `src/components/ReviewBadge.tsx`, `src/components/CategoryChip.tsx`, `src/App.tsx`, `src/components/OverviewView.tsx`, `src/components/TasksView.tsx`, `src/components/MyTasksView.tsx`, `src/components/DocumentsView.tsx`, `src/components/CategoriesView.tsx`, `src/components/AuthGate.tsx`.
>
> **Mục tiêu kép của tài liệu này**:
> 1. **Tái dựng chính xác 1:1**: Một AI khác chỉ cần đọc tệp này là dựng lại được đúng từng sắc độ, độ tương phản, gradient, viền và bóng đổ như ứng dụng hiện tại.
> 2. **Tái phối màu hài hòa có kiểm soát**: Khi AI cần đổi bảng màu theo nhận diện thương hiệu mới (ví dụ: `ketoandieutam.vn`), tệp này cung cấp **kiến trúc 4 tầng màu + công thức sinh token** để phối màu mới mà vẫn giữ nguyên cảm giác sang trọng, trong trẻo và cân bằng.

---

## J.1. Triết lý thẩm mỹ & Ngân sách màu sắc (Vì sao giao diện này đẹp?) `[Quyết định thiết kế]`

Giao diện hiện tại mang phong cách **Modern Zen × Premium Editorial × Elegant Productivity**. Vẻ sang trọng, nhẹ mắt và có chiều sâu không đến từ màu sặc sỡ hay hiệu ứng cầu kỳ, mà đến từ **5 nguyên tắc nền tảng**:

1. **Nền giấy ấm thay vì xám lạnh công nghiệp**: Toàn trang dùng nền Ngà Thiền (`#FAF8F3`), còn thẻ nội dung dùng trắng tinh (`#FFFFFF`) đặt nổi lên trên bằng viền đá ấm (`#E6E2D8` / `#E5DFD2`) và bóng đổ rất mảnh. Sự chênh sáng nhẹ giữa `#FAF8F3` và `#FFFFFF` tạo chiều sâu tự nhiên mà không cần đổ bóng nặng.
2. **Đổ bóng pha ánh mực thương hiệu, không dùng đen đục**: Mọi `box-shadow` đều dùng nền tối thương hiệu `rgba(20, 36, 63, ...)` (`0.03` cho card, `0.22` cho popover/hover, `0.42` cho hero tối) thay vì `rgba(0, 0, 0, ...)`, giúp bóng đổ luôn sạch và cùng nhiệt độ màu với chữ/sidebar.
3. **Phân bổ ngân sách màu theo tỷ lệ Editorial (~72% / 18% / 7% / 3%)**:
   - **~72% Bề mặt sáng & Trung tính ấm**: `#FAF8F3`, `#FFFFFF`, `#FFFDFC`, `#F3EFE6`, `#E6E2D8`.
   - **~18% Trụ mực thương hiệu (Huyền Lam)**: `#14243F` và `#274467` (Sidebar, Topbar, Hero tối, Tiêu đề, Nút hành động chính).
   - **~7% Màu ngữ nghĩa chức năng**: 5 trạng thái pastel dịu, 2 nhóm tài liệu (Lam Sáng / Thanh Ngọc), và chip Hạng mục.
   - **~3–5% Màu nhấn tiết chế (Minh Kim & Chu Sa)**: Vàng Minh Kim (`#C9A14B` / `#F1D58B`) chỉ xuất hiện ở điểm đánh dấu active, nút CTA trên nền tối, đường seal; đỏ đất Chu Sa (`#913F3D`) chỉ giữ ở mức 5–8% tối đa cho quá hạn và dấu nhấn tinh tế — **không bao giờ dùng đỏ neon `#FF0000`**.
4. **Hòa âm 3 trục màu độc lập (V2.3)**: Màu **Trạng thái**, màu **Hạng mục**, và màu **Cảnh báo chất lượng dữ liệu** không bao giờ lấn sang nhau. Thẻ công việc luôn giữ nền trắng `#FFFFFF`, chỉ dùng thanh mảnh (hairline `2.5px`) hoặc chip cục bộ để báo hiệu.
5. **Tách rõ sắc độ cùng một màu trên nền tối vs nền sáng**: Ví dụ sắc vàng trên nền tối Huyền Lam dùng **Kim Quang `#F1D58B`** (sáng, nổi bật), nhưng trên nền sáng trắng/ngà dùng **Minh Kim Ink `#78530E`** (đậm, đạt tương phản WCAG AA > 6:1).

---

## J.2. Bảng Master Token 100% chính xác từ mã nguồn `[Hiện trạng mã nguồn]`

### 1. Bộ CSS Variables & Tailwind v4 `@theme` (`src/index.css` & `src/styles/tokens.ts`)

| Nhóm | Token TS (`TBHGN_COLORS`) | Tailwind `@theme` / Class | Mã Hex chính xác | Vai trò sử dụng thực tế |
| :--- | :--- | :--- | :---: | :--- |
| **Thương hiệu chính (Navy)** | `huyenLam` | `--color-huyen-lam` (`bg-huyen-lam`, `text-huyen-lam`) | `#14243F` | Màu trụ cột: chữ tiêu đề & thân chính, nền Sidebar desktop, nền Topbar 52px, nút Primary, đầu gradient Hero tối. |
| | `huyenLamDeep` | `--color-huyen-lam-deep` (`bg-huyen-lam-deep`) | `#0D192E` | Sắc trầm nhất: viền phải Sidebar, nền thẻ hồ sơ user cuối Sidebar. |
| | `huyenLamLogoBg` | *(TS token)* | `#233957` | Nền biểu trưng/logo trên bề mặt tối. |
| | `lamTriTue` | `--color-lam-tri-tue` (`bg-lam-tri-tue`, `text-lam-tri-tue`) | `#274467` | Navy trung gian: trạng thái `:hover` của nút Primary và Sidebar item, cuối gradient Hero tối, `:focus-visible` outline (`2px solid`), nút text-link phụ. |
| | `headerInkMuted` | *(arbitrary `[#E6EAF2]`)* | `#E6EAF2` | Chữ sáng dịu trên Topbar/Sidebar tối (dịu hơn `#FFFFFF` thuần). |
| **Vàng Ánh Kim (Gold)** | `minhKim` | `--color-minh-kim` (`bg-minh-kim`, `border-minh-kim`) | `#C9A14B` | Vàng trung tính sang trọng: thanh chỉ báo active trên Mobile Bottom Nav, nút CTA chính trên Hero tối, viền sáng dịu (`border-minh-kim/35`), đốm sáng nền Hero (`bg-minh-kim/12`). |
| | `kimQuang` | `--color-kim-quang` (`text-kim-quang`, `hover:bg-kim-quang`) | `#F1D58B` | Vàng sáng rực **chỉ dùng trên nền tối Huyền Lam**: chữ/icon mục đang chọn trên Sidebar, nút "Xuất CSV" trên Topbar, số tổng tài liệu trên Hero, hover nút Minh Kim. |
| | `minhKimInk` | `--color-minh-kim-ink` (`text-minh-kim-ink`) | `#78530E` | Chữ vàng đậm **dùng trên nền sáng** (đạt chuẩn WCAG AA > 6:1): chữ trong banner cảnh báo nhẹ, icon active menu Thêm di động, icon KPI Chờ duyệt. |
| | `minhKimSoft` | `--color-minh-kim-soft` (`bg-minh-kim-soft`) | `#FBF6E8` | Nền vàng ngà rất nhạt cho banner thông báo quan trọng (như cảnh báo mở Open Login, cảnh báo danh bạ chưa đồng bộ). |
| | `minhKimBorder` | `--color-minh-kim-border` (`border-minh-kim-border`) | `#DFC787` | Viền đi cặp với `minhKimSoft`. |
| **Chu Sa tiết chế (Vermilion)** | `chuSa` | `--color-chu-sa` (`text-chu-sa`, `bg-chu-sa`) | `#913F3D` | Đỏ đất cổ điển tiết chế: nhãn & icon **Quá hạn**, hover nút Đăng xuất trên Sidebar, dấu nhấn trên đường seal 3 sắc thái. |
| | `chuSaSoft` | `--color-chu-sa-soft` (`bg-chu-sa-soft`) | `#F8EFEF` | Nền dịu cho chip Quá hạn và nút chỉ số Quá hạn khi > 0 (hover `#F3E2E1`). |
| | `chuSaBorder` | `--color-chu-sa-border` (`border-chu-sa-border`) | `#D9B6B5` | Viền đi cặp với `chuSaSoft`. |
| **Hỗ trợ 1: Lam Sáng (Ref Docs)** | `lamSang` | `--color-lam-sang` (`bg-lam-sang`, `border-lam-sang`) | `#477FAE` | Xanh lam thanh thoát: biểu trưng cố định cho nhóm **Tài liệu tham khảo (Đầu vào)**, ring focus ô tìm kiếm (`ring-lam-sang/30`), Hạng mục 1. |
| | `lamSangSoft` | `--color-lam-sang-soft` (`bg-lam-sang-soft`) | `#EFF6FB` | Nền nhạt của chip/khối Tài liệu tham khảo. |
| | `lamSangInk` | `--color-lam-sang-ink` (`text-lam-sang-ink`) | `#285780` | Chữ đậm dễ đọc của nhóm Tài liệu tham khảo. |
| **Hỗ trợ 2: Thanh Ngọc (Results)** | `thanhNgoc` | `--color-thanh-ngoc` (`bg-thanh-ngoc`, `border-thanh-ngoc`) | `#328578` | Xanh ngọc điềm tĩnh: biểu trưng cố định cho nhóm **Tài liệu kết quả (Đầu ra)**, thanh tiến độ hoàn thành (`Overall Progress` & `Parent Progress`), Hạng mục 2. |
| | `thanhNgocSoft` | `--color-thanh-ngoc-soft` (`bg-thanh-ngoc-soft`) | `#EEF7F5` | Nền nhạt của chip/khối Tài liệu kết quả và phản hồi lưu thành công tại chỗ. |
| | `thanhNgocInk` | `--color-thanh-ngoc-ink` (`text-thanh-ngoc-ink`) | `#1F5E54` | Chữ đậm dễ đọc của nhóm Tài liệu kết quả. |
| **Bề mặt & Trung tính ấm** | `ngaThien` | `--color-nga-thien` (`bg-nga-thien`) | `#FAF8F3` | Nền trang gốc (`html`, `body`, vùng main viewport) và chữ sáng ấm trên Sidebar tối. |
| | `surface` | `bg-white` | `#FFFFFF` | Nền mặc định của **mọi thẻ công việc**, card nội dung, modal, drawer, dropdown. |
| | `trangNga` | `--color-trang-nga` (`bg-trang-nga`, `text-trang-nga`) | `#FFFDFC` | Trắng ngà ấm: nền thanh toolbar lọc `TasksView`, nền menu "Thêm" di động, màu pha `color-mix` cho badge mềm. |
| | `surfaceMuted` | `--color-surface-muted` (`bg-surface-muted`) | `#F3EFE6` | Nền nhấn nhẹ trung tính: chip mã công việc (`displayCode`), nền hover nút phụ, khối thông báo giới hạn quyền. |
| | `nenSang` | `--color-nen-sang` (`bg-nen-sang`) | `#F6F8FA` | Nền xám lam rất sáng dùng bổ trợ cục bộ. |
| | `ngaXam` | `--color-nga-xam` (`border-nga-xam`) | `#E6E2D8` | Viền chuẩn toàn hệ thống (card: `#E5DFD2`, hover card: `#CFC6B4`, vạch chia hàng nội bộ: `#EFEAE0`, rãnh thanh tiến độ: `#ECE7DA`). |
| | `inkBody` | *(TS token)* | `#1E293B` | Chữ thân bài đọc dài (ghi chú, mô tả). |
| | `inkMuted` | `--color-ink-muted` (`text-ink-muted`) | `#5A6270` | Chữ phụ, metadata, nhãn biểu mẫu (nhạt hơn nữa cho placeholder/icon phụ: `#8A94A3` / `#606B7D`). |

---

## J.3. Hệ màu Ngữ nghĩa cố định (Status, Review, Category, Documents) `[Hiện trạng mã nguồn]`

### 1. Năm Trạng thái chuẩn + Thiếu trạng thái (`STATUS_META` & `UNSET_STATUS_META` trong `src/utils/taskHelpers.ts`)

Các mã màu nền trạng thái kế thừa trực tiếp từ quy ước trực quan đã quen thuộc, được cặp đôi với **màu chữ đậm tương phản cao** và **màu viền sắc hơn một bậc** để dùng đồng thời cho `StatusBadge` lẫn **thanh hairline trên cùng** của thẻ:

| Trạng thái | Badge Nền (`bg`) | Badge Chữ (`text`) | Badge Viền & Top Hairline (`border`) | Kiểu viền | Overview KPI Card (`bg` / `border` / `subText` / `icon`) |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`Đang làm`** | `#BDD7EE` | `#103A5C` | `#9CC2E5` | Nét liền | Nền `#EEF5FC` · Viền `#C6DEF3` · Phụ `#355D80` · Icon `#285780` |
| **`Chờ duyệt`** | `#FFE699` | `#5C4300` | `#E8C868` | Nét liền | Nền `#FDF7E3` · Viền `#EBD594` · Phụ `#7A5D1E` · Icon `#78530E` |
| **`Tạm dừng`** | `#FFC7CE` | `#6B111C` | `#F0A4AE` | Nét liền | Nền `#FCEFF1` · Viền `#F0C5CB` · Phụ `#843841` · Icon `#913F3D` |
| **`Hoàn thành`** | `#A9D08E` | `#1E4612` | `#8BBC6B` | Nét liền | Nền `#EFF7E9` · Viền `#C2DFAD` · Phụ `#37612A` · Icon `#2D6A23` |
| **`Chưa bắt đầu`** | `#EDEDED` | `#404040` | `#D4D4D4` | Nét liền | Nền `#F5F5F4` · Viền `#DCDCD8` · Phụ `#626770` · Icon `#5A6270` |
| **`Thiếu trạng thái` (`null`)** | `#FFF8E7` | `#7C4D00` | `#D9A84E` | **Nét đứt (`border-dashed`)** | *(Hiển thị ở dải chỉ số vận hành phụ: nền `#FFF8E7`, viền `#E6C982`, chữ `#7C4D00`, icon `#B7791F`, hover `#FCEFC9`)* |

- **Biến thể `StatusBadge` mềm (`soft={true}` trong `StatusBadge.tsx`)**: Dùng ở danh sách mật độ cao để giảm chói mắt mà vẫn giữ nguyên nhận diện màu:
  ```css
  background-color: color-mix(in srgb, var(--status-bg) 78%, #FFFDFC);
  border-color: color-mix(in srgb, var(--status-border) 65%, transparent);
  /* Riêng status === null giữ nguyên #FFF8E7 / #D9A84E và border-dashed */
  ```

### 2. Cảnh báo Chất lượng Dữ liệu & Trạng thái Phản hồi

| Thành phần | Nền (`bg`) | Viền (`border`) | Chữ (`text`) | Ghi chú ngữ nghĩa |
| :--- | :---: | :---: | :---: | :--- |
| **`ReviewBadge`** (`Cần rà soát dữ liệu`) | `#FAF0EE` | `#DEB2AE` | `#8B322F` | Đỏ đất dịu, phân biệt rõ với `Thiếu trạng thái` (vàng hổ phách nét đứt) và `Quá hạn` (`chuSa`). |
| **Quá hạn (`Overdue`)** | `#F8EFEF` (`chuSaSoft`) | `#D9B6B5` (`chuSaBorder`) | `#913F3D` (`chuSa`) | Hover `#F3E2E1`. Chỉ kích hoạt khi thực sự quá hạn. |
| **Thiếu Bước tiếp theo (cục bộ ở `MyTasksView`)** | `#FFF8E7` | `#EBD29B` | `#7C4D00` | Icon `#B7791F`. **Chỉ** đặt trên chip cục bộ ở hàng Bước tiếp theo, tuyệt đối không tô nền cả thẻ. |
| **Phản hồi Lưu thành công inline** | `#EEF7F5` | `#BEE0D8` | `#1D5950` | Tông Thanh Ngọc dịu. |
| **Phản hồi Lỗi inline** | `#FAF0EE` | `#DEB2AE` | `#8B322F` | Khớp tông `ReviewBadge`. |
| **Toast Thành công (`App.tsx`)** | `#14243F` (`huyenLam`) | `#274467` (`lamTriTue`) | `#FAF8F3` (`ngaThien`) | Nổi bật, sang trọng, không dùng xanh lá chói. |
| **Toast Lỗi / Tài khoản bị khóa** | `#FEF2F2` (`red-50`) | `#FECACA` (`red-200`) | `#7F1D1D` (`red-900`) | Dành riêng cho lỗi hệ thống/xác thực nghiêm trọng. |

### 3. Bảng màu Hạng mục (`CategoryChip` & `CategoriesView`)

- **3 bộ chủ đề Hạng mục tinh chỉnh sẵn (`getCategoryVisualTheme`)** + fallback:
  - **Nhóm 1 (Tông Lam Sáng)**: Accent `#477FAE` · Text `#23527A` · SoftBg `#EFF6FB` · SoftBorder `#C7DDF0`
  - **Nhóm 2 (Tông Thanh Ngọc)**: Accent `#328578` · Text `#1D5950` · SoftBg `#ECF6F3` · SoftBorder `#BEE0D8`
  - **Nhóm 3 (Tông Minh Kim)**: Accent `#C9A14B` · Text `#7A5410` · SoftBg `#FCF7EA` · SoftBorder `#E5D1A0`
  - **Chưa phân hạng mục**: Accent `#8D95A3` · Text `#586272` · SoftBg `#F4F1EA` · SoftBorder `#DFD8CA`
  - **Hạng mục tùy chỉnh khác**: Accent = `category.color` (mặc định `#477FAE`) · Text `#14243F` · SoftBg `#F5F2EA` · SoftBorder `#DFD8C8`
- **6 mẫu màu chọn nhanh (`COLOR_SWATCHES` trong `CategoriesView.tsx`)**:
  `#14243F` (Huyền Lam), `#274467` (Lam Trí Tuệ), `#C9A14B` (Minh Kim), `#913F3D` (Chu Sa), `#1E5631` (Lục Trầm), `#5A6270` (Xám Đá).

---

## J.4. Bản đồ Phối màu chi tiết theo từng Thành phần UI `[Hiện trạng mã nguồn]`

Một AI có thể bám đúng bảng này để tái dựng **chính xác từng điểm màu** của mọi màn hình:

| Thành phần UI | Nền (Background) | Viền (Border / Ring) | Chữ & Biểu tượng (Ink / Icon) | Trạng thái Hover / Active / Focus |
| :--- | :--- | :--- | :--- | :--- |
| **Nền toàn trang (`html`/`body`)** | `#FAF8F3` (`ngaThien`) | — | `#14243F` (`huyenLam`) | `focus-visible`: `outline: 2px solid #274467; outline-offset: 2px` |
| **Desktop Sidebar (240px)** | `#14243F` (`huyenLam`) | Phải: `#0D192E`; Vạch chia: `white/10` | Mục thường: text `slate-200/90`, icon `slate-300` | Hover: `bg-[#274467]/75 text-white`; Active: `bg-white/12 text-[#F1D58B] ring-1 ring-[#C9A14B]/35` |
| **Thẻ hồ sơ User cuối Sidebar** | `#0D192E` (`huyenLamDeep`) | `#274467/60` | Tên: `#FAF8F3`; Email: `slate-300`; Vai trò: `#F1D58B` | Nút CSV/JSON: `bg-white/10 hover:bg-[#274467]`; Nút Đăng xuất: `bg-white/10 hover:bg-[#913F3D]` |
| **Topbar cố định (52px)** | `#14243F` (`huyenLam`) | Dưới: `#C9A14B/35` | Brand: `#F1D58B`; Dấu `/`: `#C9A14B/70`; Route & Tên: `#E6EAF2` | Nút Xuất CSV: `text-[#F1D58B] bg-white/[0.04] border-[#C9A14B]/45 hover:bg-[#274467] hover:border-[#F1D58B]/70` |
| **Mobile Bottom Nav (5 khe)** | `bg-white/95 backdrop-blur-sm` | Trên: `#E6E2D8` (`ngaXam`) | Idle: `#5A6270`; Active: `#14243F` + thanh đỉnh `h-0.5 bg-[#C9A14B]` | Menu "Thêm" nổi: `bg-[#FFFDFC] border-[#DFD8CA] shadow-[0_14px_34px_-10px_rgba(20,36,63,0.22)]`; Active item: `bg-[#F5EFE0] icon-[#78530E]` |
| **Hero Banner tối (`MyTasksView`, `DocumentsView`)** | `linear-gradient(to bottom right, #14243F, #1C3357, #274467)` + quầng mờ `bg-[#C9A14B]/12 blur-2xl` | `#2C4B73` + shadow `0 14px 30px -14px rgba(20,36,63,0.42)` | Hộp icon: `bg-[#C9A14B]/15 border-[#C9A14B]/35 text-[#F1D58B]`; H1: `#FFFFFF`; Mô tả: `#CBD6E6`; Số nổi bật: `#F1D58B` | Nút CTA chính trên Hero: `bg-[#C9A14B] hover:bg-[#F1D58B] text-[#14243F]`; Nút phụ: `bg-white/10 hover:bg-white/18 border-white/20 text-white` |
| **Thẻ KPI "Tổng công việc" (`OverviewView`)** | `#FFFFFF` | `#DFD8CA` + hairline trên `2.5px` màu `#14243F` | Tiêu đề/Số/Icon: `#14243F`; Phụ: `#5A6270` | Hover: `-translate-y-[1px] shadow-[0_10px_22px_-14px_rgba(20,36,63,0.22)]` |
| **5 Thẻ KPI Trạng thái (`OverviewView`)** | Tint mềm riêng theo bảng mục J.3.1 (`#EEF5FC`, `#FDF7E3`, `#FCEFF1`, `#EFF7E9`, `#F5F5F4`) | Viền tương ứng + hairline trên `2.5px` bằng `STATUS_META.border` | Chữ đậm theo `STATUS_META.text` | Hover nâng nhẹ `1px` + bóng lam dịu |
| **Thanh tiến độ (`OverviewView` & `TasksView`)** | Rãnh nền `#ECE7DA` / `#EAE5D9` | — | Phần đã đạt: `#328578` (`thanhNgoc`) | Chuyển mượt `transition-all` |
| **Thanh Toolbar tìm kiếm & lọc (`TasksView`)** | `#FFFDFC` (`trangNga`) | `#E5DFD2` + shadow `0 1px 3px rgba(20,36,63,0.03)` | Input nền `#FAF8F3`, viền `#E2DCD0`, chữ `#14243F`, placeholder `#8E96A3`, icon `#8A94A3` | Input focus: `bg-white border-[#477FAE] ring-2 ring-[#477FAE]/30` |
| **Tiêu đề cột bảng Desktop (`TasksView`)** | `#F4F0E6/85` (sticky: `#F6F2E9/85`) | `#E5DFD2` | `#5B6678` (`font-semibold`) | — |
| **Thẻ Việc cha (`TasksView`)** | Thu gọn: `#FFFFFF` (hover `#FCFBF8`); Đang mở rộng con: `#FAF9F6` (hover `#F6F4EE`) | `#E5DFD2` (hover `#CFC6B4`); khi focus từ Overview: ring `#C9A14B` `2.2s` | Hairline trên cùng `2px` gradient ngang theo màu Hạng mục: `linear-gradient(90deg, accent 0%, accent4D 42%, transparent 88%)` | Nút `Chi tiết`: nền `#FFFFFF`, viền `#DCD4C4`, chữ `#14243F` → hover đảo màu sang `bg-[#14243F] text-[#FFFDFC] border-[#14243F]` |
| **Thẻ Việc trong `MyTasksView`** | **Luôn `#FFFFFF`** (kể cả khi cần chú ý!) | `#E5DFD2` (hover `#CFC6B4`) + hairline trên cùng `2.5px` = **`statusMeta.border`** | Mã: `bg-[#F3EFE6] text-[#14243F]`; Tag cha: `bg-[#EEF3F8] text-[#274467] border-[#CFDCEB]`; Khung sửa trạng thái mở rộng: `bg-[#FAF8F3] border-[#DFD8C8]` | Khóa trạng thái `'Hoàn thành'` với non-approver: `bg-[#F3EFE6]/60 text-[#8A94A3] cursor-not-allowed` |
| **2 Thẻ Showcase Tài liệu (`DocumentsView`)** | **Tham khảo**: `#ECF4FB` (active `#DCEBFB`); **Kết quả**: `#E7F5F1` (active `#D5EFE7`) | **Tham khảo**: `#C8DDF1` (active `#477FAE`); **Kết quả**: `#C1E2D9` (active `#328578`) | Hộp icon trắng `#FFFFFF` có bóng màu nhẹ; Số đếm: `#285780` / `#1F5E54`; Badge "Đang lọc": `bg-[#477FAE]` / `bg-[#328578]` chữ trắng | Hover nâng `1px`, đậm nền thêm ~4% |
| **Nút hành động (Buttons)** | **Primary**: `#14243F`; **Secondary**: `#FFFFFF` / `#FAF8F3`; **Danger/Archive**: `#F8EFEF` | Primary: `#14243F`; Secondary: `#DDD6C7` / `#E6E2D8`; Danger: `#D9B6B5` | Primary: `#FFFFFF` / `#FAF8F3`; Secondary: `#14243F`; Danger: `#913F3D` | Primary hover: `#274467`; Secondary hover: `#F4F0E6` + `#CCC3B0`; Danger hover: `#F3E2E1` |
| **`AuthGate` Seal Line (trên đỉnh thẻ login)** | 3 đoạn liên tiếp `h-1`: `flex-1` `#14243F` · `w-16` `#C9A14B` · `w-8` `#913F3D` | Thẻ login: `#FFFFFF`, viền `#E6E2D8` | Tiêu đề `#14243F`, phụ `#5A6270` | Tạo dấu ấn biên tập sang trọng ngay màn đầu tiên |

---

## J.5. Bảy Luật Bất Biến Chống Phá Vỡ Thẩm Mỹ (Anti-Slop Color Rules) `[Quyết định thiết kế]`

Bất kỳ AI nào dựng lại hoặc phối màu mới đều phải giữ **7 nguyên tắc khóa chặt** đã được kiểm chứng qua các vòng V2.0 → V2.3:

1. **KHÔNG tô nền màu cảnh báo lên toàn bộ thẻ công việc**: Thẻ công việc mặc định phải là trắng `#FFFFFF`. Không bao giờ đổi nền thẻ sang vàng/đỏ chỉ vì thiếu `Bước tiếp theo` hay đang `Chờ duyệt` (lỗi đã phải sửa dứt điểm ở V2.3).
2. **KHÔNG để màu Trạng thái, màu Hạng mục và màu Cảnh báo dữ liệu xung đột**:
   - Trạng thái = 5 sắc pastel chuẩn + `Thiếu trạng thái` viền nét đứt.
   - Hạng mục = chip nhẹ có icon thư mục (`CategoryChip`).
   - Rà soát dữ liệu = `ReviewBadge` riêng, không lặp lại `Thiếu trạng thái`.
3. **KHÔNG đặt màu sáng (như vàng Kim Quang `#F1D58B`) lên nền trắng/ngà**: Mọi chữ trên nền sáng phải đạt độ tương phản tối thiểu **WCAG AA ≥ 4.5:1** (vì vậy mới tách đôi `kimQuang #F1D58B` cho nền tối và `minhKimInk #78530E` cho nền sáng).
4. **KHÔNG dùng đỏ tươi neon (`#EF4444` / `#FF0000`) cho nhãn nghiệp vụ hàng ngày**: Dùng tông Chu Sa dịu (`#913F3D` trên `#F8EFEF`) cho quá hạn/nhắc nhở để bảng điều khiển giữ sự bình tĩnh, chỉ dùng hệ `red-50/200/900` cho lỗi hệ thống hoặc khóa tài khoản.
5. **KHÔNG dùng nền xám lạnh (`#F1F5F9` / `#E2E8F0`) trộn lẫn với nền ngà ấm (`#FAF8F3`)**: Chọn một nhiệt độ trung tính thống nhất (ấm hoặc trung tính sạch) cho cả nền trang, viền card, vạch chia dòng và rãnh tiến độ.
6. **KHÔNG dùng quá 2 màu nhấn cạnh tranh trong cùng một khối**: Nếu Hero tối đã có nền Brand + điểm nhấn Gold, thì không thêm màu thứ 3 sặc sỡ.
7. **Luôn giữ cặp màu Tài liệu tách biệt rõ ràng (Đầu vào ≠ Đầu ra)**: Ví dụ Lam Sáng (Đầu vào) vs Thanh Ngọc (Đầu ra) xuyên suốt từ `DocumentsView`, `TasksView` popover, `MyTasksView` cho đến `TaskDetailDrawer`.

---

## J.6. Cẩm nang Tái phối màu Hài hòa (Harmonious Re-theming Playbook) `[Đề xuất tái triển khai]`

Khi AI khác cần **đổi màu giao diện theo thương hiệu mới** (ví dụ: áp sang màu nhận diện của `ketoandieutam.vn`), không được chọn màu cảm tính từng nút rời rạc. Hãy thao tác theo **Kiến trúc 4 Tầng màu** dưới đây:

### 1. Phân loại 4 Tầng màu: Tầng nào ĐƯỢC đổi, Tầng nào NÊN giữ?

| Tầng | Gồm những token nào? | Có nên đổi khi re-theme? | Quy tắc khi đổi |
| :--- | :--- | :---: | :--- |
| **Tầng 1: Thương hiệu lõi (Brand Core)** | `primary` (`huyenLam`), `primaryDeep`, `primaryHover` (`lamTriTue`), `accent` (`minhKim`), `accentOnDark` (`kimQuang`), `accentInk` (`minhKimInk`), `accentSoft`, `accentBorder` | **CÓ — Đổi tự do theo brand mới** | Chỉ cần chọn **1 màu chủ đạo tối** (Lightness HSL `14%–22%`) và **1 màu điểm nhấn ấm/sáng** (Saturation vừa `45%–62%`). Toàn bộ 8 token sinh tự động theo công thức mục 2. |
| **Tầng 2: Nền & Trung tính (Canvas & Neutrals)** | `canvas` (`ngaThien`), `surface` (`#FFFFFF`), `surfaceElevated` (`trangNga`), `surfaceMuted`, `border` (`ngaXam`), `inkMuted` | **GIỮ NGUYÊN hoặc chỉ xoay nhẹ Hue** | Giữ nguyên bộ Ngà Thiền ấm (`#FAF8F3` / `#E6E2D8`) sẽ hợp với 90% bảng màu tối trầm (Navy, Rừng Xanh, Nâu Cà Phê, Chàm Tím). Nếu brand mới thiên lạnh hoàn toàn (như Tech Blue/Slate), chỉ dịch nhẹ nền sang trắng mát `#F7F9FB` và viền `#DFE5EC`. |
| **Tầng 3: Cặp màu chức năng hỗ trợ** | `docRef` (`lamSang`), `docResult` (`thanhNgoc`), `alertMuted` (`chuSa`) | **GIỮ NGUYÊN** *(trừ khi trùng màu Brand)* | Nếu Brand mới là Xanh Ngọc/Lục Bảo (trùng `thanhNgoc`), đổi `docResult` sang Xanh Lam Đậm hoặc Tím Chàm dịu để 2 nhóm tài liệu vẫn tách bạch với màu thương hiệu. |
| **Tầng 4: 5 Trạng thái nghiệp vụ** | `STATUS_META` (`#BDD7EE`, `#FFE699`, `#FFC7CE`, `#A9D08E`, `#EDEDED`) + `UNSET_STATUS_META` (`#FFF8E7` nét đứt) | **NÊN GIỮ CỐ ĐỊNH 100%** | Đây là ngôn ngữ màu đã tối ưu độ nhận diện tức thì (Xanh dương = Đang làm, Vàng = Chờ duyệt, Hồng = Tạm dừng, Xanh lá = Hoàn thành, Xám = Chưa bắt đầu). Nhờ độ bão hòa pastel vừa phải, 5 màu này hài hòa trên hầu hết mọi nền sáng. |

### 2. Công thức sinh trọn bộ Token hài hòa từ 2 màu gốc (`P` = Primary Dark, `A` = Accent)

Khi AI được cấp 2 màu gốc của thương hiệu đích — gọi là **`P`** (màu đậm chủ đạo, độ sáng HSL `L ≈ 15–22%`) và **`A`** (màu nhấn, `L ≈ 48–58%`) — hãy sinh toàn bộ bộ biến CSS bằng công thức chuẩn:

```css
/* Đầu vào: chỉ cần thay 2 màu gốc --brand-primary và --brand-accent */
:root {
  --brand-primary: #14243f;  /* Thay bằng màu chủ đạo tối của brand mới */
  --brand-accent:  #c9a14b;  /* Thay bằng màu điểm nhấn của brand mới */

  /* 1. Dẫn xuất từ Primary (dùng color-mix chuẩn CSS hiện đại) */
  --color-brand-deep:   color-mix(in srgb, var(--brand-primary) 72%, #000000);
  --color-brand-mid:    color-mix(in srgb, var(--brand-primary) 86%, #ffffff); /* giữa gradient Hero */
  --color-brand-hover:  color-mix(in srgb, var(--brand-primary) 76%, #ffffff); /* nút hover & cuối Hero */
  --color-brand-border: color-mix(in srgb, var(--brand-primary) 68%, #ffffff); /* viền Hero tối */
  --color-header-ink:   color-mix(in srgb, var(--brand-primary) 12%, #ffffff); /* chữ sáng trên nền tối */

  /* 2. Dẫn xuất từ Accent (tự tách sáng cho nền tối vs đậm cho nền sáng) */
  --color-accent-on-dark: color-mix(in srgb, var(--brand-accent) 62%, #ffffff); /* tương đương Kim Quang */
  --color-accent-ink:     color-mix(in srgb, var(--brand-accent) 55%, #000000); /* WCAG AA trên nền trắng */
  --color-accent-soft:    color-mix(in srgb, var(--brand-accent) 12%, #ffffff); /* nền banner dịu */
  --color-accent-border:  color-mix(in srgb, var(--brand-accent) 48%, #ffffff); /* viền banner dịu */

  /* 3. Bóng đổ luôn pha màu Primary (tuyệt đối không dùng đen thuần) */
  --shadow-card: 0 1px 3px color-mix(in srgb, var(--brand-primary) 4%, transparent);
  --shadow-hero: 0 14px 30px -14px color-mix(in srgb, var(--brand-primary) 42%, transparent);
}
```

### 3. Checklist kiểm định hài hòa trước khi chốt bảng màu mới
1. **Tương phản chữ trên nền sáng**: `brand-primary` trên `#FFFFFF` và `#FAF8F3` phải đạt **≥ 10:1**; `accent-ink` trên `#FFFFFF` và `accent-soft` phải đạt **≥ 4.5:1** (khuyến nghị `≥ 6:1`).
2. **Tương phản chữ trên nền tối**: `header-ink` và `accent-on-dark` trên `brand-primary` phải đạt **≥ 7:1**; nút CTA `brand-primary` đặt trên nền `brand-accent` phải đạt **≥ 4.5:1**.
3. **Độ chênh nền Canvas vs Card**: `canvas` tối hơn `#FFFFFF` đúng **2–3% độ sáng** (`L ≈ 96.5%–97.5%`) để card trắng tự tách khối mà không tạo cảm giác tối u ám.
4. **Thử nghiệm với 5 Badge trạng thái**: Đặt thử cả 5 `StatusBadge` trên thẻ trắng `#FFFFFF` nằm trên nền `canvas` mới và cạnh Sidebar `brand-primary` — đảm bảo không có trạng thái nào bị chìm màu hoặc chọi gắt.

### 4. Ba Bộ Palette mẫu hài hòa sẵn dùng (Gợi ý cho hệ thống Kế toán / Cộng tác viên)

Mọi bộ dưới đây đều giữ nguyên **Tầng 2 (Ngà Thiền `#FAF8F3` / `#FFFFFF` / `#E6E2D8`)** và **Tầng 4 (5 Trạng thái chuẩn)**, chỉ thay Tầng 1 để đổi hoàn toàn khí chất thương hiệu mà vẫn sang trọng ngang bản gốc:

| Bộ Palette mẫu | Cảm xúc thương hiệu | `Primary` / `Deep` / `Hover` | `Accent` / `OnDark` / `Ink` / `Soft` | Ghi chú điều chỉnh Tầng 3 |
| :--- | :--- | :--- | :--- | :--- |
| **Mẫu A — Bản gốc (Huyền Lam × Minh Kim)** | Trí tuệ, điềm đạm, biên tập cao cấp | `#14243F` · `#0D192E` · `#274467` | `#C9A14B` · `#F1D58B` · `#78530E` · `#FBF6E8` | Giữ nguyên `Lam Sáng #477FAE` & `Thanh Ngọc #328578`. |
| **Mẫu B — Ngọc Lục Bảo × Vàng Đồng** *(Rất hợp tài chính / kế toán)* | Minh bạch, tin cậy, tài chính bền vững | `#12352B` · `#0A221B` · `#1F4F41` | `#C89B46` · `#F0D28A` · `#76520D` · `#FBF6E7` | Giữ `Lam Sáng #477FAE` (Tham khảo); đổi Kết quả sang **Lam Chàm `#3A5A8C`** để không trùng xanh lục của Sidebar. |
| **Mẫu C — Chàm Than × Hổ Phách Ấm** | Hiện đại, sắc nét, chuẩn mực tư vấn | `#1E2433` · `#131722` · `#313B52` | `#D08B3E` · `#F4C98C` · `#824B0E` · `#FCF5EA` | Giữ nguyên `Lam Sáng #477FAE` & `Thanh Ngọc #328578`. |
| **Mẫu D — Xanh Lam Doanh Nghiệp × Ngọc Lam** | Sáng sủa, công nghệ, năng động | `#16324F` · `#0D2036` · `#244D75` | `#2E9385` · `#8CE0D3` · `#195C53` · `#EDF8F6` | Đổi `canvas` sang trắng mát `#F7F9FB`, viền `#E1E7EE`; giữ 5 trạng thái nguyên bản. |
