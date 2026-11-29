# PHẦN A & B: ĐẶC TẢ SẢN PHẨM VÀ KIẾN TRÚC HỆ THỐNG

> Thuộc bộ hồ sơ chuyển giao kỹ thuật tại `docs/handoff/`.  
> Đọc sau [`README.md`](./README.md), trước [`02_DATA_MODEL.md`](./02_DATA_MODEL.md).

---

## PHẦN A — ĐẶC TẢ SẢN PHẨM (PRODUCT SPECIFICATION)

### A.1. Bài toán sản phẩm & Giá trị cốt lõi `[Hiện trạng mã nguồn]`

Hệ thống nguồn được xây dựng để thay thế việc theo dõi tiến độ dự án bằng bảng tính rời rạc (Google Sheets) vốn gặp 5 điểm nghẽn lớn:
1. Khó theo dõi cấu trúc **công việc cha – con** và tiến độ tổng hợp của từng nhóm đầu việc.
2. Trùng lặp/mơ hồ định danh người thực hiện (gõ tên tự do bằng chữ thay vì gắn với tài khoản thực).
3. Thiếu luồng **bàn giao – chờ duyệt – phê duyệt hoàn thành** minh bạch và có lịch sử kiểm toán.
4. Liên kết tài liệu đầu vào (tham khảo) và tài liệu đầu ra (kết quả) bị trộn lẫn, khó rà soát đường dẫn lỗi hoặc trùng lặp.
5. Không có góc nhìn cá nhân tập trung (**Việc của tôi**) và bảng điều hành tổng quan không đếm trùng (**Tổng quan**).

**Mục tiêu khi tái triển khai sang hệ thống Quản lý Cộng tác viên (`ketoandieutam.vn`)** `[Đề xuất tái triển khai]`:
- Kế thừa nguyên vẹn tư duy điều hành công việc 2 tầng, cơ chế phân quyền gắn định danh chặt, bảng điều hành cá nhân/tổng quan, trung tâm tài liệu tách đầu vào/đầu ra, và cơ chế bảo toàn bản nháp/kiểm soát xung đột.
- Mở rộng tự nhiên sang ngữ cảnh cộng tác viên (CTV): quản lý đầu việc giao cho CTV, nộp sản phẩm/tệp đính kèm (Cloudflare R2 + liên kết ngoài), duyệt nghiệm thu, và phân tách rõ quyền nội bộ (Admin/Điều phối) với CTV (Member) và khách/kiểm toán viên (Viewer).

---

### A.2. Nhóm người dùng & Vai trò (Personas / Roles) `[Hiện trạng mã nguồn]`

Hệ thống vận hành theo đúng **4 vai trò chính thức** kèm cờ phê duyệt có phạm vi (`canApprove`):

| Vai trò | Định nghĩa trong mã nguồn | Đối tượng tương ứng khi chuyển sang hệ thống CTV `[Đề xuất tái triển khai]` | Tóm tắt phạm vi quyền |
| :--- | :--- | :--- | :--- |
| **`admin`** | Quản trị viên cao nhất | Chủ hệ thống / Quản trị vận hành | Toàn quyền tài khoản thành viên, lời mời, cài đặt hệ thống (mở/đóng đăng nhập tự do), sao lưu JSON, quản lý hạng mục và toàn bộ công việc, mặc định có quyền duyệt. |
| **`moderator`** | Điều phối viên (`isTaskManager`) | Trưởng nhóm / Điều phối CTV | Quản lý toàn bộ **Hạng mục** và toàn bộ **Công việc** (tạo việc cha/con, gán người, lưu trữ, phê duyệt `Hoàn thành`). **Không** được sửa vai trò/khóa tài khoản, gửi lời mời hay sửa cài đặt Admin. |
| **`member`** | Thành viên thực thi | Cộng tác viên (CTV) chính thức | Xem toàn bộ dự án (hoặc theo phạm vi dự án ở hệ thống đích `[Chưa kiểm chứng]`), cập nhật các trường tác nghiệp (`status`, `nextStep`, `notes`, liên kết — **không gồm `dueDate`**) trên công việc được gán `UID`, tạo việc con trong việc cha được gán `UID`, bình luận. `[Hiện trạng mã nguồn]`: Nếu có `canApprove = true` và nằm trong `assigneeUids` **HOẶC** `approverUids` của công việc thì được phê duyệt/mở lại `Hoàn thành` (nếu chỉ nằm trong `approverUids` thì chỉ sửa được `status` và `nextStep`). `[Đề xuất tái triển khai]`: Cân nhắc bỏ nhánh tự duyệt theo `assignee_uids` để đảm bảo phân tách nhiệm vụ (Segregation of Duties) cho CTV. |
| **`viewer`** | Người xem chỉ đọc | CTV mới chưa nâng quyền / Khách hàng / Kiểm tra viên | Chỉ đọc dữ liệu công việc, tài liệu và góp ý. Tuyệt đối không tạo/sửa/xóa/bình luận. |

---

### A.3. Danh mục tính năng đầy đủ `[Hiện trạng mã nguồn]`

1. **Xác thực & Cổng truy cập (`AuthGate`)**:
   - Đăng nhập Google (Popup + fallback Redirect cho trình duyệt di động).
   - Cơ chế 4 bước xét quyền: Hồ sơ tồn tại → Lời mời theo email → Khởi tạo Admin đầu tiên qua xác minh server → Chế độ mở đăng nhập tự do (chỉ tạo quyền `viewer` mặc định).
   - Xử lý tài khoản bị khóa (`isActive = false`) ngay lập tức (realtime kick-out).
2. **Tổng quan dự án (`OverviewView` — V2.0)**:
   - Dải 6 KPI chuẩn (Tổng + đầy đủ 5 trạng thái), dải chỉ số vận hành phụ (Quá hạn, Thiếu trạng thái, Tiến độ chung).
   - Khối **Cần chú ý (Watchlist)** chống đếm trùng (việc vừa quá hạn vừa Chờ duyệt chỉ hiện 1 lần), phân tách nhãn `Cần bạn duyệt` theo đúng RBAC.
   - Dải **Cần rà soát dữ liệu** toàn chiều rộng có thể đóng/mở.
   - Bảng **Nhóm công việc chính** kèm thanh tiến độ và nút nhảy thẳng đến việc cha (`Xem việc con`) hoặc mở drawer (`Chi tiết`).
3. **Việc của tôi (`MyTasksView` — V2.0 & V2.3)**:
   - Tách riêng **Việc được giao trực tiếp** (gán UID) với **Việc chung của nhóm** (không cộng dồn sai vào KPI cá nhân).
   - Sắp xếp tất định theo ưu tiên (Quá hạn → Chờ duyệt → Đang làm thiếu bước tiếp theo → Đang làm → Tạm dừng → Chưa bắt đầu → Hoàn thành).
   - Chỉnh sửa nhanh tại chỗ (inline): đổi trạng thái (tôn trọng khóa `Hoàn thành` nếu không có quyền duyệt) và cập nhật `Bước tiếp theo`, có bảo toàn bản nháp nếu lưu lỗi.
4. **Danh sách công việc (`TasksView` — V2.0, V2.1, V2.2, V2.3)**:
   - Hiển thị cây cha–con 2 tầng, thanh công cụ dính (sticky toolbar), tìm kiếm tức thì, bộ lọc đa chiều (Trạng thái, Hạng mục, Người thực hiện, Quá hạn, Chờ duyệt, Cần rà soát, Đã lưu trữ).
   - Tương tác cha–con thông minh: bấm vào thẻ cha có con hoặc chip `N việc con` để xổ/thu gọn; nút `Chi tiết` cố định ở phần đầu thẻ.
   - Popover mở nhanh tài liệu Tham khảo vs Kết quả ngay trên dòng.
   - Hỗ trợ lưu trữ mềm (`archivedAt`) và khôi phục (cho Admin/Moderator).
5. **Chi tiết công việc dạng Ngăn kéo (`TaskDetailDrawer` — 560px)**:
   - 3 tab: **Chi tiết**, **Góp ý**, **Lịch sử**.
   - 2 chế độ **Xem (View)** và **Chỉnh sửa (Edit)** có cảnh báo rời trang khi có thay đổi chưa lưu (`isDirty`).
   - Khối **Việc con** nằm ngay dưới Tổng quan để điều hướng nhanh cha ↔ con.
   - Quản lý liên kết tách biệt **Tài liệu tham khảo** vs **Tài liệu kết quả** (thêm/sửa tên/đổi nhóm/xóa/kiểm tra URL/cảnh báo trùng).
   - Kiểm soát xung đột phiên bản (`version`) theo thời gian thực kèm nút tải bản mới nhất mà không làm mất dữ liệu đang nhập.
6. **Tạo công việc mới (`NewTaskModal`)**:
   - Admin/Moderator chọn tạo `Việc chính` hoặc `Việc con`; Member tự động khóa ở chế độ `Việc con` và chỉ chọn được các việc cha mà mình đang nằm trong `assigneeUids`.
   - Tự động gợi ý `displayCode` (VD: `4.6`), tự động kế thừa `categoryId` từ việc cha; tầng **UI** ẩn trạng thái `Hoàn thành` khi khởi tạo cho mọi vai trò (lưu ý: ở tầng `firestore.rules`, lệnh cấm `status != 'Hoàn thành'` khi tạo mới chỉ áp dụng cứng cho `member`, còn `admin`/`moderator` vẫn được phép về mặt Rules để phục vụ import/quản trị).
7. **Trung tâm Tài liệu (`DocumentsView`)**:
   - Tổng hợp toàn bộ liên kết từ các công việc đang hoạt động (tự động ẩn liên kết của công việc đã lưu trữ hoặc bản ghi test).
   - Chia rõ 2 nhóm Tham khảo vs Kết quả, bộ lọc rà soát (thiếu URL, tên chung chung, URL trùng giữa các công việc), chế độ xem Danh sách/Thẻ, và modal thêm/sửa/xóa tài liệu trực tiếp vào công việc đích kèm kiểm soát `version`.
8. **Quản lý Hạng mục (`CategoriesView`)**:
   - Dành cho Admin và Moderator: tạo/sửa tên/chọn màu, đổi thứ tự (`sortOrder`), bật/tắt hoạt động (`isActive`), và chỉ cho phép xóa khi không có công việc nào đang tham chiếu.
9. **Quản lý Thành viên (`MembersView`)**:
   - Chỉ Admin thao tác: mời thành viên qua email, đổi tên hiển thị chính thức (single source of truth), đổi vai trò 4 cấp, bật/tắt quyền duyệt `canApprove`, khóa/mở khóa tài khoản, và đồng bộ danh bạ công khai (`memberDirectory`).
10. **Cài đặt Quản trị (`AdminSettingsView`)**:
    - Chỉ Admin: công tắc mở/tắt đăng nhập Google tự do (chế độ Viewer), xuất CSV/JSON sao lưu, tóm tắt ma trận 4 vai trò.
11. **Giao diện AI chỉ đọc MCP Server V1.1 (`server/mcp/*`)**:
    - Tầng đọc-chỉ (6 công cụ MCP) chuẩn OAuth 2.1 + RFC 9728 Protected Resource Metadata để AI Agent (như ChatGPT) truy vấn dữ liệu dự án an toàn, không lộ PII và tuyệt đối không ghi dữ liệu. *(Tùy chọn có kế thừa sang hệ thống đích hay không `[Chưa kiểm chứng]`.)*

---

### A.4. Luồng giá trị chính (Core User Journeys) `[Hiện trạng mã nguồn]`

1. **Luồng Giao việc & Khởi tạo**: Admin/Moderator tạo Hạng mục → tạo Việc chính (hoặc phân rã Việc con) → gán `assigneeUids` + `approverUids` + `dueDate` + `referenceLinks` → Service Layer ghi nguyên tử cả task và log `create` trong cùng `writeBatch`.
2. **Luồng Thực thi cá nhân**: Member mở `Việc của tôi` → xem nhóm ưu tiên (Quá hạn / Cần chú ý) → cập nhật `Bước tiếp theo` hoặc mở `TaskDetailDrawer` gắn `resultLinks` → đổi trạng thái sang `Đang làm` rồi `Chờ duyệt`.
3. **Luồng Phê duyệt & Đóng việc**: Admin/Moderator (hoặc Member có `canApprove = true` nằm trong `assigneeUids` hoặc `approverUids` theo hiện trạng mã nguồn) mở `Tổng quan` → thấy mục `Cần bạn duyệt` trong Watchlist → bấm mở chi tiết, kiểm tra `resultLinks` và góp ý → chuyển trạng thái sang `Hoàn thành` (hoặc chuyển lại `Đang làm` kèm góp ý yêu cầu chỉnh sửa).
4. **Luồng Rà soát chất lượng dữ liệu**: Điều phối mở `Tổng quan` (dải Cần rà soát) hoặc `Trung tâm Tài liệu` (bộ lọc Cần rà soát) → phát hiện việc thiếu trạng thái (`status = null`), thiếu người thực hiện, liên kết thiếu URL hoặc URL trùng → nhảy trực tiếp vào task để hoàn thiện.

---

## PHẦN B — KIẾN TRÚC HỆ THỐNG (SYSTEM ARCHITECTURE)

### B.1. Kiến trúc tổng thể hiện tại `[Hiện trạng mã nguồn]`

Hệ thống nguồn theo kiến trúc **Thin Server + Thick Client SPA** kết nối trực tiếp Firestore qua SDK client, được bảo vệ bởi lớp kiểm soát truy cập khai báo trong `firestore.rules`, kèm Express server phục vụ bản build SPA, API xác minh phiên bootstrap, và cổng MCP V1.1 đọc-chỉ.

```text
+------------------------------------------------------------------------------+
|                            TRÌNH DUYỆT (React 19 SPA)                        |
|                                                                              |
|  [AuthGate] ---> [App.tsx (Shell + Global State + Realtime Subscriptions)]   |
|                        |                                                     |
|      +-----------------+-------------------+------------------+              |
|      v                 v                   v                  v              |
|  OverviewView     TasksView          MyTasksView        DocumentsView        |
|  CategoriesView   MembersView        AdminSettingsView  TaskDetailDrawer     |
|                                                         NewTaskModal         |
|                        |                                                     |
|         [src/utils/taskHelpers.ts]  (Pure Domain Logic - 100% framework-free)|
|                        |                                                     |
|         [src/services/firestoreService.ts]  (Batch / Transaction / Mappers)  |
+------------------------+---------------------------+-------------------------+
                         |                           |
       Firebase Auth + Firestore SDK          HTTPS /api/auth/verify-session
       (Realtime onSnapshot + Tx)                    |
                         v                           v
+-----------------------------------+   +--------------------------------------+
|   FIREBASE PLATFORM               |   |   EXPRESS SERVER (server.ts)         |
|   - Google Auth (ID Token)        |   |   - Static SPA (dist/) / Vite Dev    |
|   - Firestore Named Database      |   |   - POST /api/auth/verify-session    |
|     * /users/{uid} (PII locked)   |   |   - GET  /api/health                 |
|     * /memberDirectory/{uid}      |   |   - MCP Server V1.1 (Read-Only):     |
|     * /invites/{email}            |   |     * /.well-known/oauth-protected.. |
|     * /settings/auth              |   |     * /api/mcp/health                |
|     * /categories/{id}            |   |     * POST /mcp (OAuth 2.1 + JWKS)   |
|     * /tasks/{id}                 |   |       -> Identity Linker (sub->uid)  |
|       - /comments/{id}            |   |       -> Firestore Read Bridge (GET) |
|       - /activityLogs/{id}        |   |          (RS256 SA Token Exchange)   |
|   - Enforced by firestore.rules   |   +--------------------------------------+
+-----------------------------------+
```

### B.2. Luồng xác thực, phiên làm việc và đồng bộ realtime `[Hiện trạng mã nguồn]`

```text
[1] onAuthStateChanged(firebaseUser)
     |
     +-- null --> Hiển thị AuthGate (Nút Đăng nhập Google Popup / Redirect)
     |
     +-- có user --> Gọi resolveUserMembership(user):
           (a) Đọc /users/{uid}:
               - Nếu tồn tại & isActive=false  --> Trạng thái 'locked' (khóa màn hình)
               - Nếu tồn tại & isActive=true   --> Trạng thái 'member' -> Vào ứng dụng
           (b) Nếu chưa có /users/{uid}, đọc /invites/{email.toLowerCase()}:
               - Nếu tồn tại & isActive=true   --> Tự tạo /users/{uid} theo đúng role của invite -> Vào ứng dụng
               - Nếu tồn tại & isActive=false  --> Trạng thái 'locked' (chống vượt khóa bằng open-login)
           (c) Nếu không có invite, gọi POST /api/auth/verify-session với ID Token:
               - Nếu server xác nhận là tài khoản chủ bootstrap --> Trạng thái 'bootstrap_eligible'
           (d) Đọc /settings/auth:
               - Nếu allowOpenGoogleLogin === true --> Tự tạo /users/{uid} với role='viewer', canApprove=false -> Vào ứng dụng
               - Ngược lại --> Trạng thái 'unauthorized'

[2] Khi đã vào ứng dụng (active currentUser):
     - Lắng nghe realtime /users/{currentUser.uid}:
       * Nếu Admin đổi role / canApprove / displayName -> cập nhật tức thì state UI.
       * Nếu Admin set isActive=false -> cắt toàn bộ subscription dữ liệu và đẩy ra AuthGate ('locked').
     - Đồng bộ best-effort bản ghi /memberDirectory/{currentUser.uid}.
     - Mở các luồng onSnapshot song song:
       * /categories (orderBy sortOrder)
       * /tasks (orderBy sortOrder)
       * /memberDirectory (cho MỌI vai trò để phân giải tên chính thức, KHÔNG ẩn lỗi nếu đọc thất bại)
       * /users (CHỈ mở cho Admin và Moderator — Member/Viewer không bao giờ query /users)
       * /invites & /settings/auth (CHỈ mở cho Admin)
     - Khi mở TaskDetailDrawer cho taskId:
       * Mở 2 luồng onSnapshot theo ngữ cảnh: /tasks/{taskId}/comments và /tasks/{taskId}/activityLogs.
```

### B.3. Sơ đồ trách nhiệm theo tệp & module `[Hiện trạng mã nguồn]`

| Nhóm | Đường dẫn nguồn | Trách nhiệm chính | Mức độ phụ thuộc Firebase/React |
| :--- | :--- | :--- | :--- |
| **Kiểu dữ liệu** | `src/types/project.ts` | Định nghĩa toàn bộ interface miền (`TaskItem`, `CategoryItem`, `ProjectMember`, `MemberDirectoryEntry`, `DocumentLink`, `TaskComment`, `ActivityLog`, `AuthSettings`, `TaskStatus`, `ReviewFlag`, `UserRole`). | **0% phụ thuộc** (Pure TS) |
| **Logic nghiệp vụ thuần** | `src/utils/taskHelpers.ts` | Toàn bộ hàm tính toán, lọc, sắp xếp, phân quyền phía client, kiểm tra URL, gộp tài liệu, chống trùng Watchlist, tính tiến độ, xuất CSV. | **0% phụ thuộc** (Pure TS, chỉ import `types/project.ts`) |
| **Tầng truy cập dữ liệu** | `src/services/firestoreService.ts` | Ánh xạ Timestamp ↔ ISO string, CRUD nguyên tử bằng `writeBatch` / `runTransaction`, kiểm tra `version` lạc quan, lọc trường theo vai trò, đồng bộ `memberDirectory`. | **100% Firebase SDK** (Cần viết lại cho Supabase/CF Functions) |
| **Khởi tạo & Sanitizing** | `src/firebase.ts` | Khởi tạo Firebase Auth (`browserLocalPersistence`) + Firestore Named DB; `handleFirestoreError` lọc key nhạy cảm (`token`, `secret`, `password`, `email`...). | **100% Firebase SDK** (Giữ ý tưởng sanitize lỗi) |
| **Hệ thống thiết kế** | `src/styles/tokens.ts`, `src/index.css` | Bảng màu Modern Zen × Premium Editorial, quy ước icon (`strokeWidth: 1.75`), typography (`Plus Jakarta Sans`, `JetBrains Mono`), `prefers-reduced-motion`. | **CSS/Tailwind thuần** (Tái sử dụng trực tiếp trong Astro + Tailwind) |
| **Shell & Định tuyến** | `src/App.tsx`, `src/components/AuthGate.tsx`, `src/components/ErrorBoundary.tsx` | Quản lý phiên, điều hướng desktop sidebar (240px) + mobile bottom nav (5 khe + menu Thêm), toast, xử lý lỗi không im lặng, điều phối bộ lọc nhảy màn hình (`Overview -> TasksView`). | **React SPA** (Tái dựng theo kiến trúc Astro + islands) |
| **Màn hình nghiệp vụ** | `OverviewView.tsx`, `TasksView.tsx`, `MyTasksView.tsx`, `TaskDetailDrawer.tsx`, `NewTaskModal.tsx`, `DocumentsView.tsx`, `CategoriesView.tsx`, `MembersView.tsx`, `AdminSettingsView.tsx` | Toàn bộ trải nghiệm người dùng đã tinh chỉnh đến V2.3. | **React UI** (Tái dựng native theo stack UI của repo đích) |
| **Component nguyên tử** | `StatusBadge.tsx`, `ReviewBadge.tsx`, `CategoryChip.tsx` | Chuẩn hóa hiển thị 3 trục trực quan (Trạng thái, Rà soát dữ liệu, Hạng mục). | **React + Tailwind** |
| **Quy tắc bảo mật** | `firestore.rules` | Nguồn chân lý bảo mật phía máy chủ (634 dòng) kiểm soát đọc/ghi, phạm vi trường, phiên bản, ràng buộc 2 tầng và ghi log nguyên tử. | **Firestore Rules** (Chuyển thành PostgreSQL RLS + CF Functions) |
| **Server & MCP V1.1** | `server.ts`, `server/mcp/*` | Express host, xác minh phiên, và MCP Server chỉ đọc 6 công cụ chuẩn OAuth 2.1 + JWKS + Identity Linker + Read Bridge. | **Node/Express** (Tùy chọn chuyển sang CF Pages Functions / Workers nếu cần) |
| **Mã đặc thù dự án cũ** | `src/utils/memberMapping.ts`, `src/utils/officialImport.ts`, `src/data/seedTasks.ts`, `src/components/ImportPreviewView.tsx`, `src/components/TbhgnLogo.tsx` | Di trú dữ liệu 20 đầu việc sách cũ, bảng ánh xạ tài khoản cố định, logo cũ. | **LOẠI BỎ HOÀN TOÀN** khi tái triển khai |

### B.4. Khung kiến trúc khái niệm cho hệ thống đích `[Đề xuất tái triển khai]`

```text
+------------------------------------------------------------------------------+
|             CLOUDFLARE PAGES (Astro SSR/Hybrid + TypeScript Islands)         |
|  - Trang vỏ (Layout, Sidebar, Mobile Nav) render bằng Astro                  |
|  - Các màn hình tương tác nặng (TasksView, MyTasksView, Drawer, Overview)    |
|    dùng Island framework sẵn có của repo đích [Chưa kiểm chứng]              |
|  - Chia sẻ trực tiếp gói Pure Domain Logic (kế thừa từ taskHelpers.ts)       |
+------------------------------------+-----------------------------------------+
                                     |
                   HTTPS API (Cookie/Bearer Session)
                                     v
+------------------------------------------------------------------------------+
|              CLOUDFLARE PAGES FUNCTIONS (/functions/api/*)                   |
|  - Xác thực JWT Supabase Auth + đối chiếu hồ sơ active trên PostgreSQL       |
|  - Thực thi mutation nhạy cảm (tạo/cập nhật task + log, duyệt, gán việc,     |
|    quản lý thành viên, mời CTV) qua RPC/Transaction nguyên tử                |
|  - Sinh Presigned URL upload/download tệp đính kèm với Cloudflare R2         |
+-----------------------+--------------------------------+---------------------+
                        |                                |
                        v                                v
+------------------------------------+   +-------------------------------------+
|     SUPABASE POSTGRESQL + AUTH     |   |          CLOUDFLARE R2              |
|  - Auth (Google OAuth / Email...)  |   |  - Lưu tệp đính kèm thực tế         |
|  - Bảng quan hệ chuẩn hóa + FK     |   |    (tham khảo / sản phẩm nộp CTV)   |
|  - Row Level Security (RLS)        |   |  - Metadata & phân loại nhóm lưu    |
|  - SQL Views công khai (0 PII)     |   |    trong bảng task_documents trên PG|
|  - Postgres Functions (Atomic Tx)  |   +-------------------------------------+
+------------------------------------+
```

> **Lưu ý cho Codex `[Chưa kiểm chứng]`**: Không mặc định framework UI của island (React, Preact, Solid, Vue hay Astro thuần + HTMX/Alpine) cũng như cơ chế phiên Supabase (`@supabase/ssr` cookie hay Bearer header) trước khi kiểm tra `package.json`, `astro.config.*` và `functions/` trong repository `ketoandieutam.vn`.
