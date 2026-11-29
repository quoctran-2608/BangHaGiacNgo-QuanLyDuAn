# HỒ SƠ CHUYỂN GIAO KỸ THUẬT TOÀN DIỆN

> **Hệ thống nguồn**: Hệ thống Quản lý Dự án (React + Vite + Firebase Auth/Firestore + Express + MCP Read-Only V1.1)  
> **Hệ thống đích dự kiến**: Hệ thống Quản lý Cộng tác viên trên nền tảng **Astro + TypeScript + Supabase PostgreSQL + Cloudflare Pages Functions + Cloudflare R2** (`ketoandieutam.vn`)  
> **Mục đích**: Chuyển giao đầy đủ tri thức thiết kế sản phẩm, giao diện/trải nghiệm người dùng (UI/UX), logic nghiệp vụ, mô hình dữ liệu, phân quyền bảo mật, luồng trạng thái và bộ tiêu chí kiểm thử để AI coding agent (Codex) tái triển khai bản địa (native) trên kiến trúc đích, **không sao chép máy móc mã nguồn Firebase/React**.

---

## 1. Thông tin cơ sở (Baseline Metadata)

| Hạng mục | Giá trị |
| :--- | :--- |
| **Ngày chốt tài liệu** | `2026-11-28` |
| **Commit Hash nguồn** | `c0f55494c883ff9df5dcbed151cbaeef3eeefada` *(baseline mã nguồn đã được chốt; lưu ý môi trường container thực thi không chứa thư mục `.git` nên giá trị này được ghi nhận theo bản phát hành đối chiếu).* |
| **Phạm vi mã nguồn đã phân tích** | 100% tệp mã nguồn hoạt động: `firestore.rules`, `firebase-blueprint.json`, `security_spec.md`, `server.ts`, `server/mcp/*` (9 tệp), `src/**/*` (27 tệp), `firestore.rules.test.ts` (22 nhóm kiểm thử), `server/mcp/mcp.test.ts` (13 nhóm kiểm thử), `package.json`, `src/index.css`, `src/styles/tokens.ts`. |
| **Trạng thái kiểm thử tham chiếu** | Bộ quy tắc bảo mật và nghiệp vụ có 22 test case trong `firestore.rules.test.ts` và 13 test case trong `server/mcp/mcp.test.ts` (tổng 35 test case tự động). |
| **Ảnh chụp màn hình trực tiếp (UI Screenshots)** | `[Chưa kiểm chứng]` — Môi trường thực thi không cài sẵn trình duyệt headless (`chromium` / `google-chrome` / `playwright` đều không tồn tại). Tài liệu bù đắp bằng **ASCII wireframe chuẩn theo breakpoint**, bảng **Design Token chính xác đến mã hex/px**, và mô tả chi tiết hành vi tương tác từng màn hình tại `04_UI_UX_SPECIFICATION.md`. |
| **Chính sách bảo mật tài liệu** | **0 PII, 0 bí mật, 0 dữ liệu thật**: Toàn bộ ví dụ JSON, I/O, tên người dùng, email, liên kết, mã dự án và ID cơ sở dữ liệu trong thư mục `docs/handoff/` đều là dữ liệu giả lập (synthetic mock data). Không chỉnh sửa bất kỳ mã nguồn runtime nào trong quá trình lập hồ sơ. |

---

## 2. Quy ước gắn nhãn trong toàn bộ bộ hồ sơ

Để tránh nhầm lẫn giữa những gì đã chạy thật ở hệ thống nguồn và những gợi ý cho hệ thống đích, mọi mục quan trọng đều tuân theo 4 nhãn rõ ràng:

1. **`[Hiện trạng mã nguồn]`**: Mô tả chính xác những gì đang được triển khai và kiểm chứng trong mã nguồn hiện tại của hệ thống nguồn.
2. **`[Quyết định thiết kế]`**: Lý do nghiệp vụ/UX đằng sau một cơ chế (đặc biệt các vòng tinh chỉnh V2.0 → V2.3 đã xử lý dứt điểm lỗi thực tế).
3. **`[Đề xuất tái triển khai]`**: Phương án chuyển đổi khái niệm sang Astro + TypeScript + Supabase PostgreSQL + Cloudflare Pages Functions + Cloudflare R2. Đây là gợi ý tham khảo, **không áp đặt schema cuối cùng** của hệ thống đích.
4. **`[Chưa kiểm chứng]`**: Những nội dung phụ thuộc vào cấu trúc sẵn có của repository đích (`ketoandieutam.vn`), môi trường triển khai, hoặc dữ liệu chưa truy cập được — Codex **bắt buộc** kiểm tra trong repository đích trước khi viết mã.

---

## 3. Cấu trúc bộ hồ sơ & Thứ tự đọc khuyến nghị cho Codex

Bộ tài liệu được chia thành 7 tệp chuyên đề gọn, có mục lục và tham chiếu chéo:

| Thứ tự | Tệp tài liệu | Nội dung chính | Phần tương ứng |
| :---: | :--- | :--- | :--- |
| **0** | `README.md` *(tệp này)* | Bối cảnh, baseline, quy ước nhãn, bản đồ đọc hồ sơ. | Tổng quan |
| **1** | [`01_PRODUCT_AND_ARCHITECTURE.md`](./01_PRODUCT_AND_ARCHITECTURE.md) | Bài toán sản phẩm, nhóm người dùng, luồng giá trị chính, danh mục tính năng, kiến trúc tổng thể, sơ đồ luồng dữ liệu, ánh xạ module/file và ranh giới tầng đọc-chỉ MCP V1.1. | **A. Product Spec** & **B. System Architecture** |
| **2** | [`02_DATA_MODEL.md`](./02_DATA_MODEL.md) | Chi tiết 8 collection/subcollection nguồn, ví dụ JSON giả lập, Mô hình Dữ liệu Logic (ERD độc lập Firebase), và gợi ý thiết kế khái niệm cho PostgreSQL + R2. | **C. Data Model** |
| **3** | [`03_BUSINESS_LOGIC.md`](./03_BUSINESS_LOGIC.md) | 12 miền logic nghiệp vụ cốt lõi: phân cấp 2 tầng, tiến độ, 5 trạng thái + `null`, chống trùng `reviewFlags`, quá hạn, ưu tiên Việc của tôi, Watchlist Tổng quan, quản lý liên kết tham khảo/kết quả, xử lý xung đột phiên bản và bảo toàn bản nháp. | **D. Business Logic** |
| **4** | [`04_UI_UX_SPECIFICATION.md`](./04_UI_UX_SPECIFICATION.md) | Hệ thống Design Token, quy tắc màu ngữ nghĩa V2.3, đặc tả 10 màn hình/drawer/modal kèm ASCII wireframe, responsive Desktop/Tablet/Mobile, trạng thái loading/empty/error/RBAC, và bài học UX V2.0–V2.3. | **E. UI/UX Specification** |
| **5** | [`05_SECURITY_AND_WORKFLOWS.md`](./05_SECURITY_AND_WORKFLOWS.md) | Ma trận phân quyền 4 vai trò chi tiết theo thực thể và thao tác, cách ly PII bằng danh bạ công khai, đối chiếu sai khác `security_spec.md` vs `firestore.rules`, thiết kế lại bảo mật trên Supabase RLS + CF Functions, và máy trạng thái đầy đủ. | **F. Security & RBAC** & **G. Workflows & State Machines** |
| **6** | [`06_TESTS_AND_REIMPLEMENTATION.md`](./06_TESTS_AND_REIMPLEMENTATION.md) | Ma trận kiểm thử độc lập công nghệ trích xuất từ 35 test case nguồn, danh mục lỗi lịch sử đã khắc phục, bảng phân loại 6 mức độ tái sử dụng/loại bỏ, hướng dẫn chuyển đổi Firestore → PostgreSQL và checklist những điểm Codex phải kiểm tra tại `ketoandieutam.vn`. | **H. Test & Acceptance** & **I. Reimplementation Guide** |
| **7** | [`07_COLOR_SYSTEM_AND_RETHEMING.md`](./07_COLOR_SYSTEM_AND_RETHEMING.md) | Đặc tả toàn diện hệ màu hiện tại (tất cả token hex chính xác, ngân sách màu, bản đồ phối màu chi tiết từng thành phần UI, 7 luật chống phá vỡ thẩm mỹ) và cẩm nang tái phối màu hài hòa theo 4 tầng kèm công thức `color-mix` & 3 bộ palette mẫu. | **J. Color System & Re-theming Playbook** |

---

## 4. Tóm tắt nhanh các tài sản cốt lõi cần bảo toàn khi tái triển khai

Nếu Codex cần nắm bức tranh trong 60 giây trước khi đọc sâu từng chương:

1. **Phân cấp công việc tối đa 2 cấp (`Parent -> Child`)**: Không bao giờ cho phép cháu (cấp 3). Việc con kế thừa Hạng mục (`categoryId`) từ việc cha.
2. **Tách bạch tuyệt đối 3 trục trực quan**:
   - **Hạng mục (Category)** dùng chip riêng theo bảng màu ổn định theo ID.
   - **5 Trạng thái chính thức** (`Chưa bắt đầu`, `Đang làm`, `Chờ duyệt`, `Tạm dừng`, `Hoàn thành`) tách biệt hoàn toàn với **Thiếu trạng thái (`status = null`)**.
   - **Cảnh báo chất lượng dữ liệu (`reviewFlags`)** gom vào badge riêng, tuyệt đối không hiển thị lặp `"Thiếu trạng thái"`.
3. **Phân quyền gắn chặt định danh hệ thống (UID / User UUID), không bao giờ dựa vào tên hiển thị (display name)**:
   - Mọi quyền sửa việc, tạo việc con, phê duyệt đều đối chiếu mảng `assigneeUids` / `approverUids` (hoặc bảng quan hệ N-N trong SQL). Lưu ý `[Hiện trạng mã nguồn]`: `member` có `canApprove = true` được duyệt khi `uid ∈ assigneeUids` **HOẶC** `uid ∈ approverUids`; `[Đề xuất tái triển khai]` có thể tách bạch chỉ dùng `approver_uids` nếu hệ thống CTV cấm tự duyệt.
   - Danh bạ hiển thị công khai (`memberDirectory` / SQL view công khai) tách biệt hoàn toàn khỏi bảng tài khoản chứa email/PII (`users`).
4. **Tính nguyên tử (Atomicity) + Chống ghi đè lạc quan (Optimistic Concurrency)**:
   - `[Hiện trạng mã nguồn]`: Tầng Service (`firestoreService.ts`) luôn ghi `activityLogs` nguyên tử trong cùng `writeBatch`/`runTransaction` với thao tác task/comment, trong khi `firestore.rules` cưỡng chế **một chiều** (chặn tuyệt đối log mồ côi, nhưng chưa chặn client bỏ qua service để ghi task/comment không kèm log). `[Đề xuất tái triển khai]`: Nâng lên cưỡng chế **hai chiều** ở tầng DB bằng PostgreSQL RPC/Trigger.
   - Mọi thao tác cập nhật kiểm tra `version` (nếu lệch → báo xung đột `CONFLICT`, cho phép tải bản mới nhất mà **không làm mất bản nháp đang gõ**).
5. **Tách riêng 2 nhóm tài liệu**: `referenceLinks` (Tài liệu tham khảo / đầu vào) và `resultLinks` (Tài liệu kết quả / đầu ra), có kiểm tra URL `http(s)` và cảnh báo trùng lặp URL nhưng không chặn lưu cứng.
6. **Các quyết định UX đã được thực chiến chứng minh (V2.0–V2.3)**:
   - Trong Danh sách công việc: bấm vào thẻ cha có việc con → **xổ/thu gọn việc con**; nút **Chi tiết** cố định riêng ở phần đầu thẻ (không nhảy theo độ dài metadata).
   - Trong Drawer chi tiết việc cha: khối **Việc con** đặt ngay dưới phần Tổng quan, trước Tài liệu và Ghi chú.
   - Trong Việc của tôi: nền thẻ **trắng tinh `#FFFFFF`**, thanh hairline trên cùng phản ánh đúng **trạng thái công việc**, không phủ nền vàng toàn bộ thẻ chỉ vì thiếu "Bước tiếp theo".
   - Trong Tổng quan: 6 KPI (Tổng + đủ 5 trạng thái), Watchlist chống đếm trùng (việc vừa quá hạn vừa Chờ duyệt chỉ xuất hiện 1 lần), và dải "Cần rà soát" mở toàn chiều rộng để tránh lệch cột trên Desktop.
