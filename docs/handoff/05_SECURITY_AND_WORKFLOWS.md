# PHẦN F & G: BẢO MẬT, PHÂN QUYỀN VÀ LUỒNG TRẠNG THÁI

> Thuộc bộ hồ sơ chuyển giao kỹ thuật tại `docs/handoff/`.  
> Nguồn chân lý bảo mật hiện tại: `firestore.rules` (634 dòng), `server.ts`, `server/mcp/auth.ts`, `server/mcp/identityLink.ts`.

---

## PHẦN F — BẢO MẬT & MA TRẬN PHÂN QUYỀN (SECURITY & PERMISSION MATRIX)

### F.1. Đối chiếu sai khác giữa tài liệu cũ (`security_spec.md`) và thực thi thực tế (`firestore.rules`) `[Hiện trạng mã nguồn]`

Trong quá trình phát triển hệ thống nguồn, vai trò **`moderator`** đã được bổ sung sau giai đoạn B1 nên `security_spec.md` cũ không còn cập nhật đầy đủ bằng `firestore.rules`:

| Quyền | Trong `security_spec.md` (cũ) | Trong `firestore.rules` + UI thực tế (chuẩn hiện hành) |
| :--- | :--- | :--- |
| Tạo/sửa/xóa `/categories` | Chỉ `admin` | **`admin` và `moderator`** (`isTaskManager()`) |
| Tạo việc cha / sửa mọi task / lưu trữ / duyệt mọi task | Chỉ `admin` | **`admin` và `moderator`** (`isTaskManager()`) |
| Quản lý `/users`, `/invites`, `/settings/auth`, đồng bộ bulk `/memberDirectory`, xuất JSON | Chỉ `admin` | **Giữ nguyên chỉ `admin`** (`isAdmin()`) |
| Đọc `/users` (chứa email) | Chỉ self + Admin | Self + **`admin` và `moderator`** (phục vụ điều phối giao việc); `member` & `viewer` chỉ đọc `/memberDirectory` không chứa PII |

> **Chuẩn cần kế thừa**: Luôn lấy **trạng thái hiện hành trong `firestore.rules`** (4 vai trò đầy đủ) làm chuẩn thiết kế cho hệ thống đích.

---

### F.2. Ma trận phân quyền 4 vai trò chi tiết theo thực thể và thao tác `[Hiện trạng mã nguồn]`

Ký hiệu: **✅ Cho phép** | **🟡 Có điều kiện** | **❌ Cấm tuyệt đối (từ chối ở tầng DB/Server)**

| Thực thể / Thao tác | `admin` | `moderator` | `member` | `viewer` | Tài khoản khóa (`isActive=false`) / Chưa đăng nhập |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Đọc `/users/{self}`** | ✅ | ✅ | ✅ | ✅ | 🟡 Đọc hồ sơ của chính mình để UI biết bị khóa |
| **Đọc `/users/{other}` (có Email/PII)** | ✅ | ✅ | ❌ | ❌ | ❌ |
| **Tạo/Sửa vai trò, khóa `/users/{other}`** | ✅ | ❌ | ❌ | ❌ | ❌ |
| **Tự tạo `/users/{self}` khi đăng nhập lần đầu** | 🟡 Bootstrap / Invite | 🟡 Theo Invite | 🟡 Theo Invite | 🟡 Theo Invite hoặc Open Login (khóa cứng `viewer`, `canApprove=false`) | ❌ |
| **Đọc `/memberDirectory` (0 PII)** | ✅ | ✅ | ✅ | ✅ | ❌ |
| **Ghi `/memberDirectory/{other}` (Bulk sync)** | ✅ | ❌ | ❌ | ❌ | ❌ |
| **Đọc/Ghi `/invites`** | ✅ | ❌ | 🟡 Chỉ đọc invite của đúng email mình | 🟡 Chỉ đọc invite của đúng email mình | ❌ |
| **Đọc `/settings/auth`** | ✅ | ✅ | ✅ | ✅ | 🟡 Chỉ khi đã xác thực email Google để kiểm tra Open Login |
| **Ghi `/settings/auth` (bật/tắt Open Login)** | ✅ | ❌ | ❌ | ❌ | ❌ |
| **Đọc `/categories`** | ✅ | ✅ | ✅ | ✅ | ❌ |
| **Tạo / Sửa / Đổi thứ tự / Xóa `/categories`** | ✅ | ✅ | ❌ | ❌ | ❌ |
| **Đọc `/tasks`, `/comments`, `/activityLogs`** | ✅ | ✅ | ✅ | ✅ | ❌ |
| **Tạo Việc cha (`parentId = null`)** | ✅ *(UI ẩn `Hoàn thành`; Rules không cấm)* | ✅ *(UI ẩn `Hoàn thành`; Rules không cấm)* | ❌ | ❌ | ❌ |
| **Tạo Việc con (`parentId != null`)** | ✅ *(UI ẩn `Hoàn thành`; Rules không cấm)* | ✅ *(UI ẩn `Hoàn thành`; Rules không cấm)* | 🟡 Cha hợp lệ & `uid ∈ parent.assigneeUids` & chỉ gán `[self]` & `status != 'Hoàn thành'` *(cấm cứng ở cả UI và Rules)* | ❌ | ❌ |
| **Sửa trường quản trị Task (`title`, `dueDate`, `assigneeUids`, `approverUids`, `categoryId`, `displayCode`, `sortOrder`, `parentId`, `reviewFlags`)** | ✅ | ✅ | ❌ *(Member **không** được sửa `dueDate` hay trường quản trị)* | ❌ | ❌ |
| **Sửa trường tác nghiệp Task (`status`, `nextStep`, `notes`, `referenceLinks`, `resultLinks`)** | ✅ | ✅ | 🟡 `uid ∈ task.assigneeUids` và chưa lưu trữ *(nếu chỉ thuộc `approverUids` với `canApprove=true` thì chỉ sửa được `status` và `nextStep`)* | ❌ | ❌ |
| **Phê duyệt chuyển `status -> 'Hoàn thành'` (hoặc mở lại từ `'Hoàn thành'`)** | ✅ | ✅ | 🟡 `canApprove === true` VÀ (`uid ∈ task.assigneeUids` **HOẶC** `uid ∈ task.approverUids`) *(hiện trạng mã nguồn)* | ❌ | ❌ |
| **Lưu trữ mềm / Khôi phục Task (`archivedAt`)** | ✅ | ✅ | ❌ | ❌ | ❌ |
| **Xóa cứng Task / Comment / ActivityLog** | ❌ | ❌ | ❌ | ❌ | ❌ |
| **Thêm góp ý (`/comments`)** | ✅ | ✅ | ✅ *(Service Layer ghi kèm `activityLogs` trong `writeBatch`; Rules không ép chiều comment → log)* | ❌ | ❌ |
| **Ghi `/activityLogs` độc lập (mồ côi)** | ❌ | ❌ | ❌ | ❌ | ❌ |

---

### F.3. Các bất biến bảo mật lõi đã được kiểm chứng `[Hiện trạng mã nguồn]`

1. **Cách ly PII tuyệt đối**:
   - Email cá nhân không bao giờ xuất hiện trong `memberDirectory`, không xuất hiện trong payload trả về của MCP Server, không xuất hiện trong log lỗi (`handleFirestoreError` lọc các khóa khớp regex `token|secret|password|email|authorization|cookie|key`).
2. **Chống tự nâng quyền (Privilege Escalation Prevention)**:
   - Khi `allowOpenGoogleLogin = true`, quy tắc máy chủ cưỡng chế tài khoản mới tạo phải có `role == 'viewer'`, `canApprove == false`, `isActive == true`, đồng thời **chặn người đã có invite bị khóa (`invites/{email}.isActive == false`) hoặc hồ sơ bị khóa (`users/{uid}.isActive == false`)** lợi dụng Open Login để quay lại hệ thống.
3. **Chống ghi log mồ côi & giả mạo tác nhân — Phân biệt mức cưỡng chế Rules vs Service Layer**:
   - **Cưỡng chế ở `firestore.rules` (một chiều)**: Không thể ghi trực tiếp một bản ghi vào `activityLogs` nếu cùng transaction/batch không thực sự tạo/sửa `tasks/{taskId}` (`updatedAt == request.time && updatedByUid == request.auth.uid`) hoặc tạo `comments/{cmtId}` cùng ID (`authorUid == request.auth.uid && createdAt == request.time`).
   - **Thực thi ở Service Layer (`firestoreService.ts`)**: Mọi hàm ghi của ứng dụng đều chủ động gói thao tác task/comment cùng `activityLogs` trong 1 `writeBatch`/`runTransaction`. Tuy nhiên, `firestore.rules` ở chiều ngược lại (`canCreateTask`, `canUpdateTask`, `comments.create`) **không** cưỡng chế bắt buộc phải có `activityLogs` đi kèm nếu client bỏ qua Service Layer gọi thẳng SDK.
   - `updatedByUid`, `authorUid`, `actorUid` bắt buộc khớp tuyệt đối `auth.uid`.
4. **Quyền hạn chỉ dựa trên định danh UID, không bao giờ dựa trên chuỗi tên**:
   - Dù chuỗi `assignees` có chứa tên người dùng hay nhãn `'Nhóm'`, máy chủ **từ chối** nếu `uid` không nằm trong `assigneeUids`.
5. **Tầng AI chỉ đọc (MCP Server V1.1 — tham chiếu nếu hệ thống đích có tích hợp AI)**:
   - Xác thực OAuth 2.1 chuẩn RFC 9728 (`iss`, `aud`, `exp`, JWKS chữ ký RS256, `scope = mcp:read`).
   - Fail-closed Identity Linking (`issuer + sub -> firebaseUid` đã được Admin xác minh, chặn tuyệt đối giả mạo claim `email`/`firebase_uid` từ IdP ngoài).
   - Chống DNS Rebinding (kiểm tra `Host` & `Origin` whitelist), stateless HTTP (chặn `GET`/`DELETE` trả `405`), Read Bridge chỉ gửi `GET` qua Service Account tối thiểu quyền (`roles/datastore.viewer`).

---

### F.4. Thiết kế lại bảo mật cho Supabase PostgreSQL + Cloudflare Pages Functions + R2 `[Đề xuất tái triển khai]`

> Lưu ý: Kiểm tra cơ chế Auth & RLS hiện tại của `ketoandieutam.vn` trước khi áp dụng `[Chưa kiểm chứng]`.

1. **Nguyên tắc Phòng thủ 2 lớp (Defense-in-Depth) & Nâng cấp cưỡng chế kiểm toán 2 chiều**:
   - **Lớp 1 — Cloudflare Pages Functions (`/functions/api/*`)**: Xác thực Supabase JWT từ cookie/Bearer, kiểm tra hồ sơ `user_profiles.is_active = true`, validate input bằng Zod, và gọi Postgres RPC thực thi nguyên tử (Task + ActivityLog + Version check).
   - **Lớp 2 — Supabase Row Level Security (RLS) + Triggers trên PostgreSQL**: Bật `ENABLE ROW LEVEL SECURITY` trên **mọi bảng**; khóa quyền ghi trực tiếp hoặc dùng **PostgreSQL RPC / `AFTER` Trigger** để cưỡng chế **hai chiều** (không thể ghi task/comment mà thiếu `task_activity_logs` và không thể ghi log mồ côi). Đồng thời cân nhắc tách bạch quyền phê duyệt của `member` chỉ dựa trên `approver_uids` (không tự duyệt qua `assignee_uids`) để đảm bảo Segregation of Duties cho CTV.
2. **Tránh vòng lặp đệ quy RLS (RLS Recursion Pitfall)**:
   - Tạo hàm helper `SECURITY DEFINER` (kèm `SET search_path = public`) như `auth_user_role()`, `auth_is_active()`, `auth_is_task_manager()` đọc từ `user_profiles WHERE id = auth.uid()` để các chính sách RLS trên `user_profiles`, `tasks`, `categories` chạy nhanh và không bị đệ quy vô hạn.
3. **Cách ly PII bằng SQL View / Quyền cột**:
   - Trên `user_profiles`: `SELECT` chỉ mở cho `id = auth.uid() OR auth_is_task_manager()`.
   - Tạo bảng hoặc View `public_member_directory` chỉ gồm `(id, display_name, is_active, updated_at)` cho mọi user có `auth_is_active() = true`.
4. **Bảo mật tải lên / tải xuống tệp trên Cloudflare R2**:
   - Không mở public bucket R2 cho tài liệu nội bộ CTV.
   - Luồng tải lên (`POST /api/documents/upload-url`): CF Function kiểm tra `canUserEditTask(actor, task)`, kiểm tra MIME type & giới hạn dung lượng (VD: ≤ 25MB), sinh key không đoán được (`tasks/{taskId}/{docGroup}/{uuid}-{safeName}`), trả Presigned PUT URL ngắn hạn (5 phút).
   - Luồng tải xuống (`GET /api/documents/{docId}/download-url`): CF Function kiểm tra `auth_is_active()` (và phạm vi dự án nếu CTV bị cô lập theo dự án `[Chưa kiểm chứng]`), trả Presigned GET URL ngắn hạn (1–5 phút) kèm header `Content-Disposition: attachment` cho các định dạng dễ chứa script (HTML/SVG).
5. **Chống lộ khóa dịch vụ**:
   - `SUPABASE_SERVICE_ROLE_KEY` và `R2_SECRET_ACCESS_KEY` **CHỈ** tồn tại trong Cloudflare Pages Secrets (server-side), tuyệt đối không bao giờ prefix bằng `PUBLIC_` hay đưa vào bundle client.

---

## PHẦN G — LUỒNG NGHIỆP VỤ & MÁY TRẠNG THÁI (WORKFLOWS & STATE MACHINES)

### G.1. Máy trạng thái Công việc (Task Lifecycle State Machine) `[Hiện trạng mã nguồn]`

```text
                    [Tạo mới: Admin/Mod/Member*]
               (UI ẩn 'Hoàn thành' cho mọi vai trò;
                Rules cấm cứng 'Hoàn thành' chỉ với Member)
                                |
      +-------------------------+-------------------------+
      v                         v                         v
+--------------+         +-------------+           +------------+
| Chưa bắt đầu | <-----> |  Đang làm   | <-------> |  Tạm dừng  |
+--------------+         +------+------+           +------------+
      ^                         |  ^                      ^
      |                         |  | (Trả về sửa)         |
      | (Bất kỳ trạng thái      v  |                      |
      |  nào, hoặc null)  +-------------+                 |
      +-----------------> |  Chờ duyệt  | ----------------+
                          +------+------+
                                 |
                    [PHÊ DUYỆT — Admin / Mod /
                     Member(canApprove=true &
                       (uid in assigneeUids OR uid in approverUids))]
                                 v
                          +-------------+
                          | Hoàn thành  |
                          +------+------+
                                 |
                   (Mở lại nếu cần chỉnh sửa:
                    Admin / Mod / Member có quyền duyệt như trên;
                    Member không có quyền duyệt BỊ CHẶN mở lại!)
                                 v
                          [Đang làm / ...]

  --- Trục độc lập 1: Thiếu trạng thái (status = null) ---
      Chỉ tồn tại từ dữ liệu di trú/cũ hoặc khi Admin chủ động xóa trạng thái;
      cần chuyển sang 1 trong 5 trạng thái chuẩn (ưu tiên không tạo mới với null).

  --- Trục độc lập 2: Lưu trữ mềm (archivedAt: null <-> timestamp) ---
      Chỉ Admin/Moderator được phép Lưu trữ / Khôi phục.
      Khi archivedAt != null -> đóng băng chỉnh sửa (chỉ còn thao tác Khôi phục).
```

---

### G.2. Máy trạng thái Tài khoản & Cổng truy cập (User Access Lifecycle) `[Hiện trạng mã nguồn]`

```text
[Chưa đăng nhập]
       |
       | (Google OAuth / Auth Provider)
       v
[Đã xác thực danh tính]
       |
       +--> Đã có /users/{uid} & isActive=true   ---> [ACTIVE: admin|moderator|member|viewer]
       |                                                 |  ^
       |                                     (Admin khóa)|  |(Admin mở khóa)
       |                                                 v  |
       +--> Đã có /users/{uid} & isActive=false  ---> [LOCKED] (Cắt realtime ngay lập tức)
       |
       +--> Có /invites/{email} & isActive=true  ---> Tự tạo /users/{uid} theo role invite -> [ACTIVE]
       |
       +--> Có /invites/{email} & isActive=false ---> [LOCKED] (Chặn tuyệt đối kể cả khi Open Login BẬT)
       |
       +--> allowOpenGoogleLogin === true        ---> Tự tạo /users/{uid} khóa cứng role='viewer' -> [ACTIVE (Viewer)]
       |
       +--> Không thỏa điều kiện nào             ---> [UNAUTHORIZED] (Chờ Admin mời + nút "Kiểm tra lại quyền")
```

---

### G.3. Bảng chuyển trạng thái & Tác động kiểm toán (Transition Table) `[Hiện trạng mã nguồn]`

| Mã luồng | Hành động | Tác nhân được phép | Điều kiện tiên quyết (Preconditions) | Trường thay đổi | Trạng thái đích | Nhật ký kiểm toán (`activityLogs`) | Tình huống từ chối / Lỗi / Xung đột |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **W1** | Tạo Việc chính | Admin, Moderator | `parentId = null`, `title` không rỗng *(UI ẩn `'Hoàn thành'`; Rules không cấm Admin/Mod tạo `'Hoàn thành'`)* | Tạo `tasks/{id}` (`version=1`, `archivedAt=null`) | `Chưa bắt đầu` / `Đang làm` / `Chờ duyệt` / `Tạm dừng` *(hoặc `'Hoàn thành'` qua Rules/import)* | `action: 'create'` *(Service Layer ghi kèm trong `writeBatch`)* | Member/Viewer → `403`. UI không hiển thị lựa chọn `'Hoàn thành'`. |
| **W2** | Tạo Việc con | Admin, Mod, hoặc Member được gán ở Việc cha | Cha tồn tại, `parent.parentId == null`, `parent.archivedAt == null`. Nếu là Member: `uid ∈ parent.assigneeUids`, `assigneeUids == [uid]`, `status != 'Hoàn thành'` | Tạo `tasks/{id}` (`version=1`), kế thừa `categoryId` từ cha | `Chưa bắt đầu` / `Đang làm` / `Chờ duyệt` / `Tạm dừng` | `action: 'create'` *(Service Layer ghi kèm trong `writeBatch`)* | Tạo dưới việc con (cấp 3) → `400/403`. Member gán cho người khác, tạo `'Hoàn thành'` hoặc tạo dưới cha chưa được gán → `403`. |
| **W3** | Cập nhật tiến độ / Bước tiếp theo / Tài liệu | Admin, Mod, hoặc Member có `uid ∈ assigneeUids` | `task.archivedAt == null`, `expectedVersion === db.version`. Với Member không có `canApprove`: `prev.status != 'Hoàn thành'` và `next.status != 'Hoàn thành'` | Member chỉ sửa `status`, `nextStep`, `notes`, `referenceLinks`, `resultLinks` (**KHÔNG sửa `dueDate`**); Admin/Mod sửa toàn bộ; `version + 1` | Giữ nguyên hoặc đổi sang trạng thái không phải `Hoàn thành` | `action: 'update'` hoặc `'status_change'` *(Service Layer ghi trong `runTransaction`)* | `expectedVersion !== db.version` → trả `CONFLICT` (`409`), **bảo toàn 100% draft UI**. Member sửa `dueDate` hoặc trường quản trị (`assigneeUids`, `categoryId`...) → `403`. |
| **W4** | Gửi duyệt (Handoff) | Admin, Mod, hoặc Member được gán | `task.archivedAt == null`, `expectedVersion === db.version` | `status = 'Chờ duyệt'`, `version + 1` (+ tùy chọn `resultLinks`, `nextStep`) | `Chờ duyệt` | `action: 'status_change'` *(Service Layer ghi trong `runTransaction`)* | Xung đột version → `CONFLICT`, giữ draft. Task lập tức xuất hiện trong Watchlist Tổng quan (gắn `Cần bạn duyệt` cho người có quyền duyệt). |
| **W5** | Phê duyệt Hoàn thành (hoặc mở lại từ Hoàn thành) | Admin, Mod, hoặc Member có `canApprove=true` VÀ (`uid ∈ assigneeUids` **HOẶC** `uid ∈ approverUids`) *(hiện trạng)* | `task.archivedAt == null`, `expectedVersion === db.version` | `status = 'Hoàn thành'` (hoặc trạng thái mở lại), `version + 1` *(Member chỉ nằm trong `approverUids` chỉ sửa được `status` & `nextStep`)* | `Hoàn thành` (hoặc trạng thái mở lại) | `action: 'approve'` *(Service Layer ghi trong `runTransaction`)* | Member không thỏa điều kiện duyệt → UI khóa nút + DB/Server từ chối `403`. Tiến độ việc cha tăng tự động, nhưng việc cha không tự đóng. `[Đề xuất tái triển khai]`: bỏ nhánh tự duyệt theo `assignee_uids` cho CTV. |
| **W6** | Yêu cầu sửa lại (Return) | Admin, Mod, hoặc người được duyệt/gán *(nếu task đang `'Hoàn thành'` thì chỉ người có quyền duyệt mới được mở lại)* | `task.archivedAt == null`, `expectedVersion === db.version` | `status = 'Đang làm'` (hoặc `'Tạm dừng'`), `version + 1` + khuyến nghị kèm `comment` lý do | `Đang làm` / `Tạm dừng` | `action: 'status_change'` (+ `'comment'` nếu có góp ý) | Xung đột version → `CONFLICT`, giữ draft. |
| **W7** | Thêm Góp ý | Admin, Mod, Member đang hoạt động | `task` tồn tại, `trim(content)` từ 1..2000 ký tự | Tạo `comments/{cmtId}` + `activityLogs/{cmtId}` (chung ID ở Service Layer) | Không đổi trạng thái task | `action: 'comment'` *(Service Layer ghi trong `writeBatch`; Rules chặn log mồ côi nhưng không ép ngược comment → log)* | Viewer hoặc tài khoản khóa → `403`. Lỗi mạng → **giữ nguyên nội dung bình luận đang gõ**. |
| **W8** | Lưu trữ mềm / Khôi phục | Admin, Moderator | Task tồn tại *(Service Layer đọc `version` hiện tại trong `runTransaction` và tăng `version + 1`)* | `archivedAt = now/null`, `archivedBy = displayName/null`, `version + 1` | Đóng băng (`archived`) hoặc Hoạt động lại | `action: 'archive'` hoặc `'restore'` *(Service Layer ghi trong `runTransaction`)* | Member/Viewer → `403`. Khi đã lưu trữ: biến mất khỏi KPI Tổng quan, Việc của tôi, Trung tâm Tài liệu và tiến độ việc cha; vẫn xem được qua bộ lọc "Đã lưu trữ". |
| **W9** | Đổi tên chính thức / Khóa thành viên | Admin | Không cho Admin tự khóa chính mình | Cập nhật `/users/{uid}` + đồng bộ `/memberDirectory/{uid}` | Tên mới cập nhật toàn hệ thống; nếu `isActive=false` → ngắt truy cập tức thì | *(Có thể thêm `admin_audit_logs` ở hệ thống đích `[Đề xuất tái triển khai]`)* | Moderator/Member/Viewer → `403`. |
