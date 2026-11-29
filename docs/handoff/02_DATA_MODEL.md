# PHẦN C: MÔ HÌNH DỮ LIỆU (DATA MODEL)

> Thuộc bộ hồ sơ chuyển giao kỹ thuật tại `docs/handoff/`.  
> Tất cả dữ liệu ví dụ trong tệp này là **dữ liệu giả lập 100% (synthetic mock data)** — không chứa bất kỳ email, tên thật, ID cơ sở dữ liệu hay liên kết dự án thực tế nào.

---

## C.1. Toàn bộ 8 Collection / Subcollection hiện có `[Hiện trạng mã nguồn]`

Dữ liệu hiện hành nằm trong Firestore với 6 collection cấp gốc và 2 subcollection dưới `tasks/{taskId}` (đối chiếu 1-1 với `firebase-blueprint.json`, `src/types/project.ts`, `src/services/firestoreService.ts` và `firestore.rules`).

### 1. `/users/{uid}` (`UserProfile` / `ProjectMember`)
*Lưu hồ sơ tài khoản, vai trò, quyền phê duyệt và thông tin cá nhân (PII — bị giới hạn quyền đọc nghiêm ngặt).*

| Trường | Kiểu | Bắt buộc | Mặc định / Ràng buộc | Ghi chú nghiệp vụ |
| :--- | :--- | :---: | :--- | :--- |
| `uid` | `string` | Có | Bằng `documentId` | Khóa chính liên kết với Auth UID. |
| `email` | `string` | Có | Chuẩn hóa lowercase, khớp token | **PII**: Không bao giờ lộ cho `member`/`viewer` khác hoặc API bên ngoài. |
| `displayName` | `string` | Có | Chuỗi 1..120 ký tự | **Nguồn tên hiển thị chính thức duy nhất** trong toàn bộ dự án. |
| `sheetAlias` | `string` | Có | `""` (0..120 ký tự) | *[Đặc thù di trú cũ — có thể bỏ ở hệ thống đích]* |
| `role` | `enum` | Có | `'admin' \| 'moderator' \| 'member' \| 'viewer'` | Xem chi tiết ma trận RBAC ở `05_SECURITY_AND_WORKFLOWS.md`. |
| `canApprove` | `boolean` | Có | `true` cho Admin/Mod; mặc định `false` cho Member; luôn `false` cho Viewer | Cho phép phê duyệt/mở lại `Hoàn thành` (với Member: cần thêm `uid ∈ assigneeUids` hoặc `uid ∈ approverUids` theo hiện trạng mã nguồn). |
| `isActive` | `boolean` | Có | `true` | `false` = tài khoản bị khóa, mất quyền đọc/ghi ngay lập tức. |
| `createdAt` | `timestamp` | Có | Server timestamp | Thời điểm tạo hồ sơ. |
| `updatedAt` | `timestamp` | Có | Server timestamp | Thời điểm cập nhật hồ sơ gần nhất. |

### 2. `/memberDirectory/{uid}` (`MemberDirectoryEntry`)
*Danh bạ hiển thị công khai không chứa PII để mọi thành viên đang hoạt động (kể cả `member` và `viewer`) đều phân giải được tên người thực hiện theo `UID`.*

| Trường | Kiểu | Bắt buộc | Mặc định / Ràng buộc | Ghi chú nghiệp vụ |
| :--- | :--- | :---: | :--- | :--- |
| `uid` | `string` | Có | Bằng `documentId` | Khớp `/users/{uid}`. |
| `displayName` | `string` | Có | 1..120 ký tự | Đồng bộ tự động mỗi khi Admin đổi tên hoặc user tự đồng bộ lúc đăng nhập. |
| `isActive` | `boolean` | Có | Khớp `/users/{uid}.isActive` | Dùng để phân biệt thành viên đang hoạt động vs đã khóa. |
| `updatedAt` | `timestamp` | Có | Server timestamp | Thời điểm đồng bộ gần nhất. |

> **Chú ý bảo mật `[Quyết định thiết kế]`**: Tuyệt đối chỉ cho phép đúng 4 trường trên trong `firestore.rules` (`keys().hasOnly(['uid', 'displayName', 'isActive', 'updatedAt'])`). Không lưu `email`, `role` hay `sheetAlias` vào bảng/view công khai này.

### 3. `/invites/{emailLower}` (`MemberInvite`)
*Danh sách lời mời trước theo email đã chuẩn hóa chữ thường.*

| Trường | Kiểu | Bắt buộc | Mặc định / Ràng buộc | Ghi chú nghiệp vụ |
| :--- | :--- | :---: | :--- | :--- |
| `email` | `string` | Có | Khớp `documentId`, lowercase | Email được mời. |
| `displayName` | `string` | Có | 1..120 ký tự | Tên dự kiến khi người dùng đăng nhập lần đầu. |
| `sheetAlias` | `string` | Có | `""` | *[Đặc thù di trú cũ — nên loại bỏ]* |
| `role` | `enum` | Có | `'admin' \| 'moderator' \| 'member' \| 'viewer'` | Vai trò sẽ được gán tự động khi nhận lời mời. |
| `canApprove` | `boolean` | Có | `false` (trừ khi Admin bật) | Quyền duyệt gán kèm lời mời. |
| `isActive` | `boolean` | Có | `true` | Nếu `false`: khóa lời mời, đồng thời chặn vượt khóa qua Open Login. |
| `createdBy` | `string` | Có | UID của Admin mời | Dấu vết người tạo lời mời. |
| `createdAt` | `timestamp` | Có | Server timestamp | Thời điểm gửi lời mời. |
| `updatedAt` | `timestamp` | Có | Server timestamp | Thời điểm sửa lời mời. |

### 4. `/settings/auth` (`AuthSettings`)
*Cấu hình singleton kiểm soát chế độ đăng nhập mở.*

| Trường | Kiểu | Bắt buộc | Mặc định / Ràng buộc | Ghi chú nghiệp vụ |
| :--- | :--- | :---: | :--- | :--- |
| `allowOpenGoogleLogin` | `boolean` | Có | `false` (an toàn mặc định) | Khi `true`, người mới chưa có invite được tự tạo tài khoản nhưng **bắt buộc khóa cứng ở `role = 'viewer'`, `canApprove = false`**. |
| `updatedAt` | `timestamp` | Tùy chọn | Server timestamp | Thời điểm Admin bật/tắt. |
| `updatedBy` | `string` | Tùy chọn | UID Admin | Người thay đổi cấu hình. |

### 5. `/categories/{categoryId}` (`CategoryItem`)
*Danh mục/Hạng mục công việc có ID ổn định để đổi tên không làm gãy dữ liệu cũ.*

| Trường | Kiểu | Bắt buộc | Mặc định / Ràng buộc | Ghi chú nghiệp vụ |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `string` | Có | Document ID ổn định (VD: `cat_audit`) | Không đổi khi sửa `name`. |
| `name` | `string` | Có | 1..100 ký tự | Tên hiển thị của hạng mục. |
| `color` | `string` | Có | Hex `#RRGGBB` (7 ký tự) | Màu chủ đạo cho chip hạng mục. |
| `sortOrder` | `number` | Có | Số nguyên ≥ 0 | Thứ tự hiển thị; đổi thứ tự bằng thao tác hoán đổi 2 bản ghi (`swap`). |
| `isActive` | `boolean` | Có | `true` | `false` = ngừng dùng (ẩn khỏi dropdown tạo mới nhưng vẫn hiển thị lịch sử cho task cũ). |
| `createdAt` / `updatedAt` | `timestamp` | Có | Server timestamp | Dấu vết thời gian. |
| `createdBy` / `updatedBy` | `string` | Có | UID Admin/Moderator | Dấu vết người quản trị hạng mục. |

### 6. `/tasks/{taskId}` (`TaskItem`)
*Thực thể lõi trung tâm quản lý công việc 2 tầng.*

| Trường | Kiểu | Bắt buộc | Mặc định / Ràng buộc | Ghi chú nghiệp vụ |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `string` | Có | Bằng `documentId` | Khóa chính công việc. |
| `displayCode` | `string` | Có | 1..30 ký tự (VD: `"1"`, `"1.1"`) | Mã hiển thị ngắn; **không** dùng làm khóa ngoại (vì có thể trùng mã trong thực tế). |
| `parentId` | `string \| null` | Có | `null` (việc cha) hoặc ID việc cha | **Bất biến 2 tầng**: Nếu `parentId != null`, bản ghi cha phải tồn tại, có `parentId == null`, và `archivedAt == null`. |
| `sortOrder` | `number` | Có | Số nguyên ≥ 0 | Thứ tự sắp xếp mặc định trong cây công việc. |
| `title` | `string` | Có | 1..300 ký tự | Tiêu đề công việc. |
| `categoryId` | `string \| null` | Có | `null` hoặc ID từ `/categories` | Với việc con, UI/helper tự kế thừa từ việc cha nếu `categoryId == null`. |
| `category` | `string \| null` | Có | Snapshot tên hạng mục | Trường phi chuẩn hóa dự phòng; UI luôn ưu tiên tra theo `categoryId` từ danh mục sống. |
| `assignees` | `string[]` | Có | `[]` (tối đa 20 phần tử) | Tên hiển thị dự phòng hoặc nhãn tập thể (VD: `'Nhóm'`). **Không dùng để cấp quyền**. |
| `assigneeUids` | `string[]` | Có | `[]` (tối đa 20 UID) | **Nguồn phân quyền thực thi duy nhất**. Member chỉ sửa được task khi `uid in assigneeUids`. |
| `approverUids` | `string[]` | Tùy chọn | `[]` (tối đa 20 UID) | Danh sách UID được ủy quyền duyệt cho riêng task này (dành cho Member có `canApprove = true`; lưu ý hiện trạng mã nguồn cũng cho phép Member có `canApprove = true` duyệt nếu `uid ∈ assigneeUids`). Admin/Mod luôn có quyền duyệt mọi task. |
| `status` | `TaskStatus \| null` | Có | `'Chưa bắt đầu' \| 'Đang làm' \| 'Chờ duyệt' \| 'Tạm dừng' \| 'Hoàn thành' \| null` | `null` biểu thị **Thiếu trạng thái** — tách biệt hoàn toàn với 5 trạng thái chính thức. |
| `nextStep` | `string \| null` | Có | `null` hoặc 0..500 ký tự | Bước tiếp theo rõ ràng để thúc đẩy hành động. |
| `dueDate` | `string \| null` | Có | `null` hoặc `YYYY-MM-DD` (regex `^\d{4}-\d{2}-\d{2}$`) | Hạn hoàn thành theo ngày lịch (không kèm giờ). Khi cập nhật task đã tồn tại, chỉ `admin`/`moderator` được sửa `dueDate` (`member` bị chặn ở cả `firestore.rules` và `firestoreService.ts`). |
| `notes` | `string \| null` | Có | `null` hoặc 0..4000 ký tự | Ghi chú nội bộ/ngữ cảnh công việc. |
| `referenceLinks` | `DocumentLink[]` | Có | `[]` (tối đa 20 liên kết) | Nhóm **Tài liệu tham khảo / đầu vào**. |
| `resultLinks` | `DocumentLink[]` | Có | `[]` (tối đa 20 liên kết) | Nhóm **Tài liệu kết quả / đầu ra**. |
| `reviewFlags` | `ReviewFlag[]` | Có | `[]` (`missing_assignee`, `missing_status`, `missing_hyperlink_url`, `ambiguous_assignee`, `status_normalized`) | Cờ rà soát chất lượng dữ liệu. |
| `version` | `number` | Có | Khởi tạo = `1`, mỗi lần cập nhật **phải tăng đúng `+1`** | Khóa chống ghi đè lạc quan (Optimistic Concurrency Control) được thực thi cả ở service lẫn `firestore.rules`. |
| `updatedAt` | `timestamp` | Có | Server timestamp | Thời điểm chỉnh sửa gần nhất. |
| `updatedBy` | `string \| null` | Có | Tên hiển thị người cập nhật | Phục vụ hiển thị lịch sử nhanh. |
| `updatedByUid` | `string` | Có | Bằng `request.auth.uid` | Bắt buộc khớp người thực hiện thao tác. |
| `archivedAt` | `timestamp \| null` | Có | `null` | `!= null` nghĩa là công việc đã lưu trữ mềm (soft-delete). |
| `archivedBy` | `string \| null` | Có | `null` hoặc UID người lưu trữ | Chỉ Admin/Moderator được phép đổi trạng thái lưu trữ. |
| `isTestRecord` | `boolean` | Tùy chọn | `false` | *[Đặc thù sandbox cũ — không nên tạo cờ trộn dữ liệu test trong production ở hệ thống đích]* |

**Cấu trúc đối tượng con `DocumentLink`**:
```ts
interface DocumentLink {
  id: string;                       // Định danh duy nhất trong nhóm liên kết
  label: string;                    // Tên hiển thị tài liệu
  url: string | null;               // URL http(s) hợp lệ hoặc null nếu cần bổ sung
  type: 'reference' | 'result' | 'google_drive_link' | 'external_link';
  needsUrlExtraction?: boolean;     // Cờ đánh dấu thiếu URL thực tế
  addedBy?: string;                 // Tên người thêm
  addedByUid?: string;              // UID người thêm
  addedAt?: string;                 // ISO timestamp
}
```

### 7. `/tasks/{taskId}/comments/{commentId}` (`TaskComment`)
*Góp ý/trao đổi gắn theo công việc (chỉ tạo mới, bất biến — không cho sửa/xóa).*

| Trường | Kiểu | Bắt buộc | Ràng buộc |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Có | Bằng `commentId`; Service Layer dùng chung ID này cho bản ghi `activityLogs` tạo kèm trong `writeBatch` để khớp điều kiện `existsAfter(cPath)` của Rules. |
| `taskId` | `string` | Có | Khớp `{taskId}` của cha. |
| `authorUid` | `string` | Có | Khớp `request.auth.uid`. |
| `authorName` | `string` | Có | Tên chính thức lúc bình luận. |
| `content` | `string` | Có | 1..2000 ký tự (sau trim không được rỗng). |
| `createdAt` | `timestamp` | Có | Server timestamp. |

### 8. `/tasks/{taskId}/activityLogs/{logId}` (`ActivityLog`)
*Nhật ký kiểm toán bất biến (append-only). `[Hiện trạng mã nguồn]`: `firestore.rules` chỉ cho phép tạo `activityLogs` khi cùng batch/transaction có ghi task hoặc comment tương ứng (chặn log mồ côi), trong khi tầng Service Layer chịu trách nhiệm luôn ghi kèm `activityLogs` cho mọi thao tác; Rules ở chiều ngược lại không ép buộc task/comment bắt buộc phải kèm log (xem chi tiết tại `03_BUSINESS_LOGIC.md` mục D.11 và `05_SECURITY_AND_WORKFLOWS.md` mục F.3).*

| Trường | Kiểu | Bắt buộc | Ràng buộc |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Có | Bằng `logId`. |
| `taskId` | `string` | Có | Khớp `{taskId}` của cha. |
| `actorUid` | `string` | Có | Khớp `request.auth.uid`. |
| `actorName` | `string` | Có | Tên chính thức của tác nhân. |
| `action` | `enum` | Có | `'create' \| 'update' \| 'status_change' \| 'approve' \| 'comment' \| 'archive' \| 'restore'` |
| `summary` | `string` | Có | 1..500 ký tự mô tả dễ đọc các trường đã thay đổi. |
| `createdAt` | `timestamp` | Có | Server timestamp. |

---

## C.2. Ví dụ JSON giả lập chuẩn hóa (Synthetic Mock Data — 0% dữ liệu thật)

### Ví dụ 1: `TaskItem` (Việc con có đủ liên kết tham khảo & kết quả)
```json
{
  "id": "task_demo_01_02",
  "displayCode": "1.2",
  "parentId": "task_demo_01",
  "sortOrder": 12,
  "title": "Đối chiếu chứng từ chi phí quý 1 cho nhóm CTV khu vực A",
  "categoryId": "cat_accounting_review",
  "category": "Rà soát chứng từ",
  "assignees": ["Nguyễn Minh Anh"],
  "assigneeUids": ["uid_ctv_001"],
  "approverUids": ["uid_lead_002"],
  "status": "Chờ duyệt",
  "nextStep": "Chờ trưởng nhóm đối chiếu bảng tổng hợp và ký duyệt",
  "dueDate": "2026-07-20",
  "notes": "Đã bổ sung bảng kê hóa đơn điện tử đợt 2.",
  "referenceLinks": [
    {
      "id": "lnk_ref_001",
      "label": "Quy trình kiểm tra chứng từ mẫu v2",
      "url": "https://docs.example.com/sop-chung-tu-v2",
      "type": "reference",
      "addedBy": "Trần Điều Phối",
      "addedByUid": "uid_mod_001",
      "addedAt": "2026-07-01T08:00:00.000Z"
    }
  ],
  "resultLinks": [
    {
      "id": "lnk_res_001",
      "label": "Bảng đối chiếu chi phí Q1 - Nhóm A (bản nộp)",
      "url": "https://files.example.com/submissions/q1-nhom-a.xlsx",
      "type": "result",
      "addedBy": "Nguyễn Minh Anh",
      "addedByUid": "uid_ctv_001",
      "addedAt": "2026-07-15T14:30:00.000Z"
    }
  ],
  "reviewFlags": [],
  "version": 4,
  "updatedAt": "2026-07-15T14:35:00.000Z",
  "updatedBy": "Nguyễn Minh Anh",
  "updatedByUid": "uid_ctv_001",
  "archivedAt": null,
  "archivedBy": null
}
```

### Ví dụ 2: `ActivityLog` & `TaskComment` tạo đồng thời (chung ID)
```json
{
  "comment": {
    "id": "cmt_demo_901",
    "taskId": "task_demo_01_02",
    "authorUid": "uid_lead_002",
    "authorName": "Lê Trưởng Nhóm",
    "content": "Đã kiểm tra mục 3 và mục 4, số liệu khớp bảng kê. Chuẩn bị duyệt hoàn thành.",
    "createdAt": "2026-07-16T09:10:00.000Z"
  },
  "activityLog": {
    "id": "cmt_demo_901",
    "taskId": "task_demo_01_02",
    "actorUid": "uid_lead_002",
    "actorName": "Lê Trưởng Nhóm",
    "action": "comment",
    "summary": "Thêm góp ý: Đã kiểm tra mục 3 và mục 4, số liệu khớp bảng kê...",
    "createdAt": "2026-07-16T09:10:00.000Z"
  }
}
```

---

## C.3. Mô hình Dữ liệu Logic độc lập Firebase (Logical ERD) `[Đề xuất tái triển khai]`

Khi chuyển sang cơ sở dữ liệu quan hệ (Supabase PostgreSQL) kết hợp lưu trữ tệp (Cloudflare R2), cần chuẩn hóa các mảng `assigneeUids`, `approverUids`, `referenceLinks`/`resultLinks` và thay thế collection `memberDirectory` bằng View/Bảng tách quyền sạch hơn:

```text
+--------------------+         +-------------------------+
|    auth_settings   |         |       invitations       |
|--------------------|         |-------------------------|
| id (singleton=1)   |         | id (PK)                 |
| allow_open_login   |         | email (UNIQUE, lower)   |
| updated_at         |         | display_name            |
| updated_by (FK)    |         | role / can_approve      |
+--------------------+         | is_active               |
                               | invited_by (FK -> users)|
                               +-------------------------+

+--------------------+         +-------------------------+
|     user_profiles  |1      N |       categories        |
|--------------------|-------->|-------------------------|
| id (PK, Auth UUID) |         | id (PK)                 |
| email (PII, UNIQUE)|         | name                    |
| display_name       |         | color_hex               |
| role               |         | sort_order              |
| can_approve        |         | is_active               |
| is_active          |         | created_by / updated_by |
+---------+----------+         +------------+------------+
          |                                 |
          | (SQL View: public_member_dir    | 1
          |  chỉ lộ id, display_name,       |
          |  is_active — 0 PII)             v N
          |                    +-------------------------+
          |                    |          tasks          |<---+
          |                    |-------------------------|    | (self-FK,
          |                    | id (PK)                 |    |  tối đa 2 cấp:
          |                    | parent_id (FK, NULLable)|----+  trigger/check)
          |                    | display_code            |
          |                    | sort_order              |
          |                    | title                   |
          |                    | category_id (FK)        |
          |                    | status (ENUM, NULLable) |
          |                    | next_step               |
          |                    | due_date (DATE)         |
          |                    | notes                   |
          |                    | review_flags (TEXT[])   |
          |                    | version (INT >= 1)      |
          |                    | updated_at / updated_by |
          |                    | archived_at / archived_by
          |                    +--+---------+---------+--+
          |                       |         |         |
          |         +-------------+         |         +------------------+
          |         v N                     v N                          v N
          |  +-----------------+   +-------------------+   +---------------------------+
          +->| task_members    |   |  task_documents   |   | task_comments &           |
             | (N-N Join)      |   |-------------------|   | task_activity_logs        |
             |-----------------|   | id (PK)           |   |---------------------------|
             | task_id (FK)    |   | task_id (FK)      |   | id (PK)                   |
             | user_id (FK)    |   | doc_group         |   | task_id (FK)              |
             | relation_type   |   |  ('reference'|    |   | actor_id (FK)             |
             |  ('assignee' |  |   |   'result')       |   | action / content / summary|
             |   'approver')   |   | storage_kind      |   | created_at                |
             | (PK: composite) |   |  ('external_url' |    | (append-only, immutable)  |
             +-----------------+   |   'r2_object')    |   +---------------------------+
                                   | label             |
                                   | external_url      |
                                   | r2_object_key ----+--> [Cloudflare R2 Bucket]
                                   | mime_type / bytes |
                                   | needs_url_extract |
                                   | added_by / added_at
                                   +-------------------+
```

---

## C.4. Ghi chú thiết kế khái niệm cho Supabase PostgreSQL + Cloudflare R2 `[Đề xuất tái triển khai]`

> Lưu ý: Đây là các phương án thiết kế tham khảo; Codex cần kiểm tra schema hiện hữu trong `ketoandieutam.vn` trước khi chốt migration `[Chưa kiểm chứng]`.

1. **Ràng buộc 2 tầng trong PostgreSQL**:
   - Thêm `BEFORE INSERT OR UPDATE` trigger trên bảng `tasks`: nếu `NEW.parent_id IS NOT NULL`, kiểm tra `SELECT parent_id, archived_at FROM tasks WHERE id = NEW.parent_id`. Từ chối nếu cha không tồn tại, `parent.parent_id IS NOT NULL` (ngăn cấp 3), hoặc `parent.archived_at IS NOT NULL`.
   - Đồng thời ngăn chuyển một việc cha đã có việc con thành việc con của việc khác (`EXISTS (SELECT 1 FROM tasks WHERE parent_id = NEW.id)`).
2. **Kiểm soát xung đột phiên bản (`version`) nguyên tử**:
   - Mọi mutation cập nhật task chạy trong một `SECURITY INVOKER` hoặc RPC function: `UPDATE tasks SET ..., version = version + 1 WHERE id = p_task_id AND version = p_expected_version RETURNING *`. Nếu số dòng ảnh hưởng = 0 → trả HTTP `409 Conflict` kèm `current_version` và bản ghi mới nhất để UI giữ bản nháp và hiển thị banner tải lại.
3. **Thay thế `memberDirectory` bằng View/Bảng tách PII**:
   - Cách gọn nhất trên PostgreSQL là giữ bảng `user_profiles` có RLS chặt (chỉ self + admin/moderator đọc `email`), và cấp quyền `SELECT` trên bảng/view `member_directory (id, display_name, is_active, updated_at)` cho mọi user đang hoạt động — hoặc dùng `SECURITY DEFINER` view/RPC chỉ trả 4 cột không PII.
4. **Kết hợp liên kết ngoài & Tệp tải lên trên Cloudflare R2**:
   - Hệ thống nguồn chỉ lưu URL ngoài (`referenceLinks`, `resultLinks`). Khi lên hệ thống đích có **Cloudflare R2**, bảng `task_documents` nên hỗ trợ đồng thời cả hai loại:
     - `storage_kind = 'external_url'`: lưu `external_url` (Google Drive, Docs, link web).
     - `storage_kind = 'r2_object'`: lưu `r2_object_key`, `original_filename`, `mime_type`, `file_size_bytes`; tạo presigned PUT/GET URL qua Cloudflare Pages Functions sau khi kiểm tra quyền đọc/sửa task.
   - Giữ nguyên phân nhóm nhị phân **`doc_group IN ('reference', 'result')`** và giới hạn hợp lý (VD: 20 mục/nhóm/task hoặc cấu hình theo nhu cầu CTV).
5. **Chỉ mục (Indexes) khuyến nghị trên PostgreSQL**:
   - `tasks(archived_at, sort_order)` — truy vấn danh sách đang hoạt động nhanh.
   - `tasks(parent_id) WHERE parent_id IS NOT NULL` — tổng hợp tiến độ & đếm việc con.
   - `task_members(user_id, relation_type)` — truy vấn tức thì màn hình **Việc của tôi** và **Cần bạn duyệt**.
   - `task_documents(task_id, doc_group)` và `task_documents(lower(external_url))` — phục vụ Trung tâm Tài liệu và phát hiện trùng URL.
   - `task_activity_logs(task_id, created_at DESC)` và `task_comments(task_id, created_at ASC)`.
6. **Mở rộng ngữ cảnh Cộng tác viên `[Chưa kiểm chứng]`**:
   - Nếu `ketoandieutam.vn` quản lý nhiều khách hàng/hợp đồng hoặc kỳ nghiệm thu/thù lao CTV, có thể mở rộng thêm thực thể `projects` / `clients` hoặc trường `billing_period` / `payout_status` mà không làm phá vỡ mô hình lõi `tasks (2-level) + task_members + task_documents + task_activity_logs`.
