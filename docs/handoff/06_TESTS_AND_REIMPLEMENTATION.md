# PHẦN H & I: TIÊU CHÍ KIỂM THỬ VÀ HƯỚNG DẪN TÁI TRIỂN KHAI

> Thuộc bộ hồ sơ chuyển giao kỹ thuật tại `docs/handoff/`.  
> Phần H trích xuất toàn bộ tri thức kiểm thử từ **35 test case tự động** (`22` trong `firestore.rules.test.ts` + `13` trong `server/mcp/mcp.test.ts`) thành bộ tiêu chí kiểm thử **độc lập công nghệ** cho hệ thống đích.  
> Phần I phân loại rõ 6 mức độ tái sử dụng/loại bỏ và cung cấp hướng dẫn chuyển đổi khái niệm sang **Astro + TypeScript + Supabase PostgreSQL + Cloudflare Pages Functions + Cloudflare R2**.

---

## PHẦN H — TIÊU CHÍ KIỂM THỬ & CHẤP NHẬN (TEST & ACCEPTANCE CRITERIA)

### H.1. Ma trận kiểm thử độc lập công nghệ (Technology-Agnostic Test Matrix)

Các tiêu chí dưới đây là **Điều kiện chấp nhận (Acceptance Criteria)** bắt buộc vượt qua khi tái triển khai trên `ketoandieutam.vn`:

| Nhóm | ID | Kịch bản kiểm thử & Bất biến bắt buộc | Tầng kiểm thử đích đề xuất |
| :--- | :---: | :--- | :--- |
| **Auth & Truy cập** | **T-01** | Người dùng chưa đăng nhập bị từ chối mọi thao tác đọc/ghi công việc, danh mục, cài đặt, danh bạ (`401/403`). | Supabase RLS + CF Functions API |
| | **T-02** | Tài khoản bị khóa (`is_active = false`) lập tức bị chặn đọc/ghi ở DB/API và bị đẩy về màn hình khóa. | RLS + API + Playwright E2E |
| | **T-03** | Khi `allow_open_login = false`: người mới chưa có lời mời bị chặn hoàn toàn. Khi bật `true`: người mới chỉ được tạo hồ sơ khóa cứng ở `role = 'viewer'`, `can_approve = false` — mọi nỗ lực tự nâng quyền lên `member`/`admin` đều thất bại. | RLS + API |
| | **T-04** | Người có hồ sơ bị khóa hoặc lời mời bị khóa (`is_active = false`) **không thể vượt khóa** ngay cả khi `allow_open_login = true`. | RLS + API |
| | **T-05** | Khi Admin tắt `allow_open_login`: người mới bị chặn, nhưng các tài khoản `viewer` đã vào trước đó vẫn giữ nguyên quyền xem hiện có. | RLS + API |
| **RBAC 4 Vai trò** | **T-06** | `moderator` quản lý được Hạng mục (tạo/sửa/đổi thứ tự/ẩn/xóa chưa dùng), tạo Việc cha/con, sửa mọi task, phê duyệt `Hoàn thành`; nhưng bị chặn tuyệt đối khi chạm vào quản lý thành viên (`/users`), lời mời (`/invites`), cài đặt hệ thống (`/settings/auth`). | RLS + API |
| | **T-07** | `member` được tạo Việc con dưới việc cha mà mình có trong `assignee_uids`, với điều kiện chỉ gán `[self]` và trạng thái khởi tạo khác `'Hoàn thành'`. Bị chặn khi tạo Việc cha, gán hộ UID người khác, hoặc tạo dưới việc cha không được gán. | Unit TS + RLS + API |
| | **T-08** | `member` chỉ sửa được đúng tập trường tác nghiệp (`status`, `next_step`, `notes`, liên kết) trên task có `uid ∈ assignee_uids`; bị chặn khi sửa `due_date`, trường quản trị, hoặc khi task chỉ chứa tên chữ/nhãn `'Nhóm'` mà không có UID. | Unit TS + RLS + API |
| | **T-09** | `member` không thể chuyển vào hoặc mở lại trạng thái `'Hoàn thành'` nếu không thỏa điều kiện duyệt: `[Hiện trạng mã nguồn]` = `can_approve = true` VÀ (`uid ∈ assignee_uids` HOẶC `uid ∈ approver_uids`); nếu chỉ thuộc `approver_uids` thì chỉ được sửa `status` và `next_step`. `[Đề xuất tái triển khai]`: nếu áp dụng phân tách nhiệm vụ cho CTV thì kiểm thử khóa cứng chỉ theo `approver_uids`. | Unit TS + RLS + API + E2E |
| | **T-10** | `viewer` không thể tạo, sửa, lưu trữ công việc hay gửi góp ý ở mọi tầng (UI lẫn API/DB). | RLS + API + E2E |
| **PII & Danh bạ** | **T-11** | `member` và `viewer` đọc được tên hiển thị chính thức của mọi thành viên qua danh bạ công khai (`public_member_directory`) nhưng **không bao giờ đọc được email/PII** từ bảng hồ sơ người dùng khác. | RLS + API |
| | **T-12** | Khi Admin đổi `display_name` của một thành viên → toàn bộ màn hình (Tổng quan, Danh sách, Việc của tôi, Drawer, Tài liệu, CSV) hiển thị tên mới nhất thống nhất. Khi lỗi đọc danh bạ xảy ra → UI hiện banner báo lỗi có nút thử lại, không im lặng che lỗi. | Unit TS + E2E |
| **Cấu trúc 2 tầng & Kế thừa** | **T-13** | Ngăn chặn tuyệt đối việc tạo cấp 3 (cháu), tạo việc con dưới cha đã lưu trữ, hoặc chuyển việc cha đang có con thành việc con. | Unit TS + PostgreSQL Trigger |
| | **T-14** | Việc con không gắn `category_id` riêng tự động kế thừa Hạng mục (tên & màu sống) từ việc cha; đổi tên Hạng mục cập nhật tức thì mà không làm hỏng dữ liệu cũ. | Unit TS + API |
| | **T-15** | Tiến độ việc cha chỉ tính trên việc con đang hoạt động (loại bỏ việc con đã lưu trữ); đạt `100%` không tự động đóng trạng thái việc cha. | Unit TS |
| **Trạng thái & Cảnh báo** | **T-16** | `status = null` luôn giữ độc lập (`Thiếu trạng thái`), không bị ép về `'Chưa bắt đầu'`. Tổng `5 trạng thái + missing_status === total_active_tasks`. | Unit TS |
| | **T-17** | `ReviewBadge` loại trừ `'missing_status'` để không bao giờ hiển thị trùng lặp với `StatusBadge` `"Thiếu trạng thái"`. | Unit TS + E2E |
| | **T-18** | Công việc có `due_date < today` và chưa `Hoàn thành`/chưa lưu trữ được đánh dấu quá hạn; `due_date === today` chưa quá hạn. *(Lưu ý: `[Hiện trạng mã nguồn]` dùng ngày UTC `toISOString().slice(0, 10)`; `[Đề xuất tái triển khai]` chuyển sang ngày theo múi giờ `Asia/Ho_Chi_Minh` và kiểm thử thêm biên `00:00–06:59` GMT+7.)* | Unit TS |
| **Tổng quan & Việc của tôi** | **T-19** | Watchlist Tổng quan **chống đếm trùng**: công việc vừa quá hạn vừa `'Chờ duyệt'` chỉ xuất hiện **đúng 1 lần** với cả 2 lý do và xếp ưu tiên cao nhất; hiển thị `'Cần bạn duyệt'` chỉ khi `canUserApproveTask === true`, ngược lại hiển thị `'Đang chờ duyệt'`. | Unit TS + E2E |
| | **T-20** | Việc của tôi tách rạch ròi `directTasks` (gán UID) và `groupTasks` (việc chung); 4 KPI cá nhân không bao giờ cộng gộp `groupTasks`. Thẻ mặc định nền trắng `#FFFFFF`, hairline theo màu trạng thái, không tô vàng cả thẻ khi thiếu `nextStep`. | Unit TS + E2E |
| **Tài liệu Tham khảo/Kết quả** | **T-21** | Tách biệt tuyệt đối `reference` vs `result`, chặn URL không phải `http(s)` (chặn `javascript:`), cảnh báo mềm khi trùng URL cùng nhóm hoặc giữa các task, hỗ trợ chuyển tài liệu qua lại giữa 2 nhóm mà giữ nguyên ID, ẩn tài liệu của task đã lưu trữ. | Unit TS + API + E2E |
| | **T-22** | *(Mở rộng R2 hệ thống đích)* Upload tệp lên Cloudflare R2 kiểm tra quyền sửa task + MIME/kích thước trước khi cấp presigned PUT; download kiểm tra phiên hoạt động trước khi cấp presigned GET; xóa tài liệu xử lý dọn metadata/object an toàn. | CF Functions + R2 Integration Test |
| **Nguyên tử & Xung đột** | **T-23** | Tạo task, cập nhật task, lưu trữ/khôi phục và thêm góp ý luôn ghi `activity_logs` nguyên tử trong cùng transaction; ghi log mồ côi bị từ chối. `[Đề xuất tái triển khai]`: kiểm thử thêm cưỡng chế **hai chiều** ở PostgreSQL RPC/Trigger (không thể ghi task/comment mà thiếu `activity_logs`, khắc phục giới hạn cưỡng chế một chiều của `firestore.rules` nguồn). | PostgreSQL RPC / RLS / Trigger |
| | **T-24** | Ghi đồng thời sai `expected_version` trả về `409 Conflict` kèm `current_version`; giao diện giữ nguyên 100% bản nháp đang gõ ở Drawer, Inline Edit Việc của tôi, Modal Tài liệu và ô Góp ý, đồng thời cung cấp nút tải bản mới nhất. | API + Playwright E2E |
| **UX Cha–Con & Xuất dữ liệu** | **T-25** | Trong Danh sách: bấm thẻ cha có con → xổ/thu gọn; bấm nút `Chi tiết` cố định → mở Drawer; khối `Việc con` xuất hiện ngay sau Tổng quan trong Drawer việc cha; bộ lọc tự xổ cha khớp nhưng vẫn cho phép người dùng bấm thu gọn thủ công. | Unit TS + Playwright E2E (Desktop 1280px & Mobile 375px) |
| | **T-26** | Xuất CSV chứa UTF-8 BOM, chỉ xuất task đang hoạt động, phân giải đúng tên chính thức theo UID, giữ nguyên `Thiếu trạng thái`, và an toàn chống CSV Formula Injection. | Unit TS |

---

### H.2. Danh mục lỗi lịch sử & Bài học chống hồi quy (Historical Bug & Regression Catalog) `[Hiện trạng mã nguồn]`

Đây là những lỗi thực tế đã từng xảy ra và được khóa bằng test hồi quy trong hệ thống nguồn — **hệ thống đích tuyệt đối không được mắc lại**:

1. **Lỗi đọc `/users` thất bại ở tài khoản `member`/`viewer`** → khiến cột Người thực hiện rơi về tên chữ cũ hoặc trống.  
   *Khắc phục*: Tách `memberDirectory` không PII cho mọi vai trò + hiển thị banner lỗi có nút thử lại thay vì nuốt lỗi im lặng.
2. **Lỗi vượt khóa tài khoản bằng Open Google Login** → người bị khóa hoặc có invite bị khóa đăng nhập lại khi Open Login bật.  
   *Khắc phục*: Kiểm tra đồng thời không tồn tại `/users/{uid}` VÀ không tồn tại `/invites/{email}` (dù active hay inactive) trước khi cho phép luồng Open Login tạo tài khoản `viewer`.
3. **Lỗi đếm trùng công việc trên Tổng quan** → 1 việc vừa quá hạn vừa Chờ duyệt bị tính 2 lần trong danh sách cần chú ý, đồng thời nhãn `"Cần bạn duyệt"` hiện sai cho `member`/`viewer` không có quyền duyệt.  
   *Khắc phục*: Hàm `buildOverviewWatchlist` hợp nhất theo `task.id` kèm `reasons[]` và kiểm tra `canUserApproveTask`.
4. **Lỗi hiển thị lặp `"Thiếu trạng thái"`** → xuất hiện ở cả `StatusBadge` lẫn `ReviewBadge`.  
   *Khắc phục*: `getTaskDataReviewSummary` lọc `'missing_status'` khỏi `dataFlags`.
5. **Lỗi phủ nền vàng quá mức trên `MyTasksView`** → mọi việc Đang làm thiếu `nextStep` bị đổi nền `#FFFCF5` + viền vàng, khiến giao diện rối và lấn át màu trạng thái.  
   *Khắc phục*: V2.3 Semantic Color Harmony — nền thẻ trắng `#FFFFFF`, hairline trên cùng theo `statusMeta.border`, cảnh báo thiếu `nextStep` khu trú tại đúng hàng Bước tiếp theo.
6. **Lỗi mất bản nháp khi xung đột phiên bản hoặc rớt mạng** → đóng/reset state ngay khi bấm Lưu.  
   *Khắc phục*: Chỉ reset state khi mutation thành công; khi gặp `CONFLICT` giữ nguyên draft và hiện banner tải lại bản mới nhất.
7. **Lỗi trải nghiệm cha–con trên Desktop & Mobile** → bấm thẻ cha mở nhầm Drawer, danh sách việc con nằm tít cuối Drawer, mobile thụt lề quá sâu và nút `Chi tiết` nhảy vị trí theo độ dài metadata.  
   *Khắc phục*: Bộ nâng cấp V2.0–V2.2 (tap cha = toggle con, nút `Chi tiết` cố định ở header, việc con lên đầu Drawer, thụt lề mảnh 12px trên mobile).
8. **Lỗi lọc khóa cứng trạng thái thu gọn** → khi đang search/filter, người dùng không thể tự bấm thu gọn một việc cha.  
   *Khắc phục*: `resolveParentExpandedState` với tập `filterCollapsedOverrides`.
9. **Lỗi lộ PII hoặc dữ liệu test/lưu trữ qua kênh tổng hợp / API** → tài liệu hoặc công việc đã lưu trữ lọt vào Tổng quan, Trung tâm Tài liệu, CSV hoặc MCP.  
   *Khắc phục*: Bộ lọc chung loại `archivedAt !== null` ở mọi tầng tổng hợp + chỉ trả trường whitelist (không trả `email`).

---

## PHẦN I — HƯỚNG DẪN TÁI TRIỂN KHAI (REIMPLEMENTATION GUIDE FOR CODEX)

### I.1. Bảng phân loại 6 nhóm tài sản chuyển giao

| Phân loại | Thành phần trong hệ thống nguồn | Hành động cụ thể cho Codex khi dựng trên `ketoandieutam.vn` |
| :--- | :--- | :--- |
| **1. Tái sử dụng trực tiếp (Pure TS — 95%+ giữ nguyên)** | `src/types/project.ts` (bỏ `sheetAlias`, `isTestRecord`), phần lớn `src/utils/taskHelpers.ts` (`STATUS_META`, `UNSET_STATUS_META`, `getTaskDataReviewSummary`, `computeParentProgress`, `canBeParent`, `getEffectiveCategory`, `canUserEditTask`, `canUserCreateSubtaskInParent`, `validateHttpUrl`, `normalizeLinkUrlForComparison`, `hasDuplicateUrlInGroup`, `isGenericDocumentLabel`, `getDocumentSourceLabel`, `evaluateMyWorkAttention`, `compareTasksForMyWork`, `partitionMyWorkTasks`, `summarizeChildAttention`, `resolveParentExpandedState`, `computeOverviewStats`, `buildOverviewWatchlist`, `exportTasksToCSV`). | Chuyển sang thư mục domain logic dùng chung (VD: `src/domain/tasks/*`) để **cả Astro/Client Islands và Cloudflare Pages Functions** cùng dùng chung 1 nguồn chân lý logic. |
| **2. Điều chỉnh nhẹ logic (Adapt)** | `isTaskOverdue` (chuyển từ ngày UTC `toISOString().slice(0, 10)` sang múi giờ nghiệp vụ `Asia/Ho_Chi_Minh`), `canUserApproveTask` (cân nhắc bỏ nhánh tự duyệt qua `assignee_uids` nếu áp dụng phân tách nhiệm vụ cho CTV), `getCategoryVisualTheme` (bỏ map cứng 3 ID danh mục sách cũ, chỉ sinh theme theo `category.color`), `resolveTaskAssignees` (bỏ nhãn `'Nhóm'` dạng text nếu hệ thống CTV dùng bảng nhóm/team chuẩn), `buildProjectDocumentEntries` (mở rộng thêm `storageKind: 'r2_object' \| 'external_url'`), `exportTasksToCSV` (thêm chống CSV Injection). | Tham số hóa nhãn/thuật ngữ sang ngữ cảnh **Cộng tác viên**, chuẩn hóa múi giờ VN, chính sách duyệt và hỗ trợ song song liên kết ngoài + tệp R2. |
| **3. Tái dựng giao diện bản địa (Rebuild UI Native)** | `OverviewView`, `TasksView`, `MyTasksView`, `TaskDetailDrawer`, `NewTaskModal`, `DocumentsView`, `CategoriesView`, `MembersView` (chỉ Bước 1), `AdminSettingsView` (chỉ cài đặt + export + RBAC), `StatusBadge`, `ReviewBadge`, `CategoryChip`, `tokens.ts`, `index.css`. | Dựng lại theo kiến trúc **Astro + Islands** sẵn có của `ketoandieutam.vn`, giữ nguyên các quy tắc UX V2.0–V2.3, bố cục responsive, bảng màu ngữ nghĩa và cơ chế bảo toàn draft. |
| **4. Viết lại hoàn toàn cho nền tảng đích (Rewrite for Astro + Supabase + CF + R2)** | `src/firebase.ts`, `src/services/firestoreService.ts`, `firestore.rules`, `server.ts`, `src/components/AuthGate.tsx`, realtime `onSnapshot`. | Thay bằng: Supabase Auth (SSR cookie/session), PostgreSQL schema + Triggers + RLS + Postgres RPC functions (atomic task + activityLog + `version` check), Cloudflare Pages Functions (`/functions/api/*`), Cloudflare R2 presigned upload/download. |
| **5. Loại bỏ hoàn toàn (TBHGN-Specific — KHÔNG mang sang)** | `src/data/seedTasks.ts`, `src/utils/officialImport.ts`, `src/utils/memberMapping.ts`, `src/components/ImportPreviewView.tsx`, `src/components/TbhgnLogo.tsx`, `BOOTSTRAP_ADMIN_EMAIL` cứng, `isB1TestTask` / `isTestRecord`, `sheetAlias`, danh mục sách mặc định, cấu hình Nginx/VPS cũ (`deploy/nginx-tbhgn.conf`, `DEPLOY_VPS.md`). | **Tuyệt đối không sao chép** sang repository đích. |
| **6. Tùy chọn / Cần xác nhận với chủ dự án** | `server/mcp/*` (MCP Server V1.1 đọc-chỉ cho ChatGPT/AI Agent). | Chỉ tái triển khai (dạng Cloudflare Worker / Pages Function kết nối Supabase Read-Only) nếu chủ dự án xác nhận `ketoandieutam.vn` cần kết nối AI Agent qua MCP `[Chưa kiểm chứng]`. |

---

### I.2. Bảng ánh xạ khái niệm Firestore → Supabase PostgreSQL + Cloudflare `[Đề xuất tái triển khai]`

| Khái niệm ở hệ thống nguồn | Khái niệm tương đương bản địa ở hệ thống đích |
| :--- | :--- |
| Firestore `onSnapshot` realtime | Tải SSR ban đầu qua Astro + cập nhật lạc quan / revalidate (hoặc chỉ bật Supabase Realtime trên bảng `tasks` nếu cần cộng tác tức thời nhiều người cùng lúc `[Chưa kiểm chứng]`). |
| `writeBatch` / `runTransaction` (Task + ActivityLog) | **PostgreSQL Stored Function (RPC)** chạy trong 1 SQL Transaction duy nhất (`BEGIN ... UPDATE tasks WHERE version = p_expected_version ... INSERT INTO task_activity_logs ... COMMIT`). |
| `firestore.rules` (634 dòng) | **PostgreSQL Row Level Security (RLS)** + **Triggers** (ràng buộc 2 tầng & ngăn sửa trường cấm của Member) + lớp kiểm tra tại **Cloudflare Pages Functions**. |
| Collection `/memberDirectory/{uid}` | **SQL View / Bảng `public_member_directory`** chỉ lộ `(id, display_name, is_active, updated_at)` cho user đang hoạt động; bảng `user_profiles` khóa PII bằng RLS. |
| Mảng `assigneeUids[]` & `approverUids[]` | Bảng nối chuẩn hóa `task_members(task_id, user_id, relation_type)` (hoặc giữ cột `uuid[]` kèm GIN index nếu ưu tiên truy vấn đơn giản — cân nhắc theo cấu trúc sẵn có của repo đích). |
| Mảng `referenceLinks[]` & `resultLinks[]` | Bảng `task_documents` có cột `doc_group IN ('reference', 'result')` và `storage_kind IN ('external_url', 'r2_object')` liên kết **Cloudflare R2**. |
| `POST /api/auth/verify-session` (Bootstrap Admin) | Migration seed Admin đầu tiên qua Supabase SQL / Cloudflare Environment Variable, hoặc endpoint xác minh 1 lần trong CF Pages Functions. |

---

### I.3. Checklist những điểm Codex BẮT BUỘC kiểm tra tại `ketoandieutam.vn` trước khi viết mã `[Chưa kiểm chứng]`

Bộ hồ sơ này mô tả **hệ thống nguồn** và chưa đọc trực tiếp mã nguồn của repository đích `https://github.com/quoctran-2608/ketoandieutam.vn`. Trước khi thiết kế migration hoặc tạo trang mới, Codex cần kiểm tra các điểm sau trong repository đích:

1. **Kiến trúc Astro & UI Framework**:
   - Kiểm tra `package.json` và `astro.config.*`: repo đang dùng chế độ `output: 'server'` hay `'hybrid'`? Đã cài integration nào cho interactive islands (`@astrojs/react`, `@astrojs/preact`, `@astrojs/svelte`, `@astrojs/vue`, hay Tailwind CSS v3/v4)?
   - Kiểm tra bố cục sẵn có (`src/layouts/*`, `src/styles/*`) và hệ màu/font thương hiệu của `ketoandieutam.vn` để quyết định hòa nhập màu thương hiệu mà vẫn giữ nguyên hệ màu trạng thái ngữ nghĩa V2.3.
2. **Cấu trúc Supabase Auth & Schema hiện có**:
   - Kiểm tra các bảng người dùng / cộng tác viên / khách hàng / hợp đồng đã tồn tại trong Supabase migrations (tránh tạo trùng bảng `profiles` / `users` hoặc xung đột RLS).
   - Kiểm tra phương thức đăng nhập của `ketoandieutam.vn` (Google OAuth, Email/Password, hay Magic Link) và cách đồng bộ session giữa Astro SSR và Cloudflare Pages Functions.
3. **Phạm vi dữ liệu của Cộng tác viên (Tenant / Visibility Scope)**:
   - Ở hệ thống nguồn (1 nhóm biên soạn sách nội bộ), `member` và `viewer` được xem **toàn bộ công việc** của dự án (chỉ giới hạn quyền sửa).
   - **Cần xác nhận cho hệ thống CTV**: CTV (`member`) có được xem công việc của CTV khác không, hay **chỉ được xem các công việc/khách hàng được gán cho mình**? Nếu cần cô lập theo CTV/khách hàng, phải siết lại chính sách `SELECT` RLS trên `tasks`, `task_documents`, `task_comments`, `task_activity_logs` và điều chỉnh màn `OverviewView` / `TasksView` / `DocumentsView` tương ứng.
4. **Cấu hình Cloudflare Pages Functions & R2 Binding**:
   - Kiểm tra `wrangler.toml` / `wrangler.jsonc` và thư mục `functions/` hoặc `src/pages/api/*` (Astro Cloudflare adapter) để biết quy ước đặt API routes và tên biến R2 binding (`env.R2_BUCKET` hay S3-compatible presigned URL credentials).
5. **Quy ước kiểm thử & CI của repository đích**:
   - Kiểm tra test runner đang dùng (`vitest`, `node:test`, `playwright`), linter (`eslint`, `biome`) và lệnh build/deploy để tích hợp bộ test mục **H.1** theo đúng chuẩn repository đích.

---

### I.4. Lộ trình tái triển khai khuyến nghị theo từng pha `[Đề xuất tái triển khai]`

1. **Pha 1 — Nền tảng dữ liệu & Bảo mật (PostgreSQL + RLS + RPC)**:
   - Tạo schema + trigger 2 tầng + RLS 4 vai trò + view danh bạ 0 PII + RPC cập nhật nguyên tử có `version` check.
   - Viết ngay bộ kiểm thử **T-01 → T-15, T-23, T-24**.
2. **Pha 2 — Gói Logic miền thuần (Pure TypeScript Domain Package)**:
   - Chuyển đổi và tinh gọn `taskHelpers.ts` (bỏ phần đặc thù TBHGN), viết unit test bao phủ **T-16 → T-21, T-26**.
3. **Pha 3 — API & Lưu trữ tệp (Cloudflare Pages Functions + R2)**:
   - Xây dựng các endpoint CRUD công việc, bình luận, hạng mục, thành viên, lời mời, cài đặt, và presigned upload/download R2 (**T-22**).
4. **Pha 4 — Khung ứng dụng & 4 màn hình lõi (Core Operations)**:
   - Shell điều hướng + `AuthGate` + `TasksView` (V2.0–V2.3) + `TaskDetailDrawer` + `NewTaskModal` + `MyTasksView` (V2.3).
5. **Pha 5 — Điều hành, Tài liệu & Quản trị**:
   - `OverviewView` (Smart Dashboard V2.0) + `DocumentsView` (URL + R2) + `CategoriesView` + `MembersView` + `AdminSettingsView`.
6. **Pha 6 — Kiểm thử E2E Responsive (Desktop 1280px & Mobile 375px)**:
   - Chạy bộ chấp nhận **T-25** xác nhận trải nghiệm cha–con, nút `Chi tiết` cố định, bảo toàn bản nháp khi xung đột, và hòa âm màu ngữ nghĩa trước khi bàn giao vận hành.
