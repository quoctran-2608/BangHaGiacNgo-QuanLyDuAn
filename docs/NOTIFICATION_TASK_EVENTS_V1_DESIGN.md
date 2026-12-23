# TBHGN — Notification & Task Events V1.0 Architecture & Event Outbox Design

- **Trạng thái tài liệu**: Phase 3A — Architecture Design & Lunar Status UI (Chờ Chủ dự án phê duyệt trước khi triển khai Phase 3B)
- **Baseline nghiệm thu**: Commit `27d231a86aad2f5db3b09e457da668cb4d861d7c`
- **Repository**: `quoctran-2608/BangHaGiacNgo-QuanLyDuAn`
- **Production URL**: `https://duan.banghadengiacngo.io.vn`
- **Lunar Worker URL (Phase 2 Live)**: `https://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev`
- **Cloud Firestore**: Project `gen-lang-client-0491463422`, Named Database `ai-studio-tbhgnqunldnsch-a72a3d00-34e2-44ed-b19a-4166785fc8ab`

---

## 1. Executive Summary

Tài liệu này thiết kế kiến trúc **Task Notification & Event Outbox V1.0** cho dự án **TBHGN ("Từ Băng Hà Đến Giác Ngộ")**, nhằm gửi thông báo Telegram tin cậy khi có sự kiện nghiệp vụ quan trọng trên công việc (tạo mới, đổi trạng thái, hoàn thành/mở lại, phân công, đổi hạn, bình luận, lưu trữ/khôi phục), đồng thời mở rộng sạch sẽ cho các giai đoạn sau (Poll, Zoom) mà **không xâm phạm** các thành phần đã nghiệm thu (Auth V2.1, RBAC, Firestore Rules hiện tại, MCP V1.1, Auto-Deploy V2.1, Phase 1 Lunar Calendar, Phase 2 `tbhgn-notifier-worker` và Worker `zoom-su-phu-giang`).

Các quyết định kiến trúc cốt lõi:

1. **Transactional Outbox với Deterministic Event ID** tại `/notificationOutbox/{eventId}` (ví dụ `evt_task_{taskId}_v{version}` và `evt_comment_{taskId}_{commentId}`), ghi nguyên tử trong cùng `writeBatch` / `runTransaction` với mutation của `/tasks/{taskId}` hoặc `/tasks/{taskId}/comments/{commentId}`.
2. **Bảo vệ hai chiều trong Firestore Rules** (Phase 3B): ID xác định cho phép kiểm tra đồng thời `existsAfter` / `getAfter` giữa task/comment và outbox, chặn cả hai nguy cơ: (a) client tự tạo sự kiện giả không gắn với mutation thực, và (b) client bỏ qua việc ghi sự kiện.
3. **Tách biệt Dispatcher khỏi Browser & khỏi Express Web Server** (Đề xuất **Phương án B**): một tiến trình nền độc lập `tbhgn-notification-dispatcher.service` (systemd trên VPS hiện có), đọc Named Firestore bằng Service Account riêng tối thiểu quyền (không dùng quyền MCP read-only, không dùng Owner/Editor), tổng hợp/chống spam/giải mã tên hiển thị tin cậy từ server, rồi gửi yêu cầu ký HMAC (`NOTIFICATION_INGEST_SECRET` tách biệt hoàn toàn với `ADMIN_HMAC_SECRET`) tới `tbhgn-notifier-worker` (`POST /internal/events/ingest`).
4. **Giữ toàn bộ Telegram Bot Token & Chat ID trên Cloudflare Worker**: VPS/App/Browser không bao giờ giữ Telegram credentials. SQLite Durable Object trên Worker đảm bảo atomic claim và chống gửi trùng ở tầng vận chuyển.
5. **Mặc định TẮT (`TASK_NOTIFICATION_ENABLED=false`) + mốc kích hoạt (`activatedAt` cutoff)**: đảm bảo bật tính năng không tạo bão thông báo ngược cho dữ liệu cũ hay dữ liệu nhập/sandbox.
6. **Triển khai thực tế trong Phase 3A**: chỉ bao gồm tài liệu kiến trúc này và **Lunar Reminder Status UI** (thay dòng hardcode `"Lịch nhắc tự động chưa được kích hoạt."` bằng trạng thái live qua proxy cùng nguồn có xác thực `GET /api/lunar-reminder/status`). Chưa ghi Firestore, chưa sửa `firestore.rules`, chưa tạo Dispatcher, chưa gửi tin nhắn Telegram công việc.

---

## 2. Baseline & Non-Regression Constraints

### 2.1 Baseline đã nghiệm thu (Commit `27d231a86aad2f5db3b09e457da668cb4d861d7c`)

- **Frontend / Backend**: React 19, Vite 8, TypeScript, Tailwind CSS v4, Express (`server.ts` -> `dist-server/server.js`), Firebase Authentication, Named Cloud Firestore.
- **Auth V2.1 & RBAC**: 4 vai trò toàn cục `admin`, `moderator`, `member`, `viewer` với cờ `isActive` và `canApprove`. Hỗ trợ invite allowlist, bootstrap owner và cấu hình `/settings/auth.allowOpenGoogleLogin`.
- **MCP V1.1**: Read-only MCP Server mount tại `/mcp`, `/.well-known/oauth-*`, `/api/mcp/health`, sử dụng `server/mcp/firestoreBridge.ts` (Firestore REST API v1 + Service Account JWT RS256).
- **Auto-Deploy V2.1**: Kiểm tra `/api/health` trên Express (`172.17.0.1:3917` sau Caddy trên VPS).
- **Phase 1 — Lunar Calendar**: `shared/lunarCalendar.ts` (0 dependency), `src/components/LunarCalendarView.tsx`, deep link `/?view=calendar`, mặc định `07:00 Asia/Ho_Chi_Minh`.
- **Phase 2 — Lunar Reminder Worker**:
  - Cloudflare Worker `tbhgn-notifier-worker` đang chạy production (Active Version ID `51c73414-ddf3-4520-9f8b-f486eacc1bcc`).
  - Cron `0 0-5 * * *` (07:00 VN gửi chính; 08:00–12:00 VN dự phòng).
  - SQLite Durable Object v1 (`LunarReminderCoordinator`).
  - Live production: `LUNAR_REMINDER_ENABLED=true`, `ADMIN_TEST_SEND_ENABLED=false` (trong Git mặc định cả hai là `false`).
  - Bot Telegram `@Thong_Bao_Su_Phu_Giang_Bot`, nhóm chính thức **BĂNG HÀ đến GIÁC NGỘ**.

### 2.2 Ràng buộc không hồi quy bắt buộc

- Không thay đổi logic Auth V2.1 (`src/components/AuthGate.tsx`, `/api/auth/*`, `/settings/auth`).
- Không thay đổi `/api/health` (Auto-Deploy V2.1).
- Không thay đổi MCP V1.1 (`/mcp`, `server/mcp/*`, `.env.example` MCP defaults).
- Không chạm vào Cloudflare Worker `zoom-su-phu-giang`.
- Không thay đổi lịch Cron `0 0-5 * * *`, SQLite DO schema v1 hay logic nhắc lịch âm 14 & 28 của Phase 2.
- Trong Phase 3A: **không** sửa `firestore.rules`, **không** tạo collection Firestore mới, **không** triển khai Dispatcher, **không** gửi Telegram công việc.

---

## 3. Audit Hiện Trạng CRUD, Firestore Collections, Rules & Activity Logs

Khảo sát trực tiếp từ `firestore.rules`, `firebase-blueprint.json`, `src/services/firestoreService.ts`, `src/types/project.ts`, `src/App.tsx`, `server.ts`, `server/mcp/firestoreBridge.ts`, và `workers/tbhgn-notifier/src/index.ts`.

### 3.1 Toàn bộ Firestore Collections hiện tại

| Collection / Path | Mục đích | Quyền Read (`firestore.rules`) | Quyền Write (`firestore.rules`) | Ghi chú quan trọng |
| --- | --- | --- | --- | --- |
| `/users/{uid}` | Hồ sơ người dùng, `role`, `isActive`, `canApprove`, `email`, `displayName` | `get`: self hoặc `isTaskManager()`; `list`: `isTaskManager()` | `create`: self qua invite/bootstrap/open-login; `update`: `isAdmin()`; `delete`: `false` | Chứa PII (`email`). |
| `/memberDirectory/{uid}` | Danh bạ không PII (`uid`, `displayName`, `isActive`, `updatedAt`) | `get`, `list`: `isActiveMember()` | `create`/`update`: self (đồng bộ cùng `/users/{uid}`) hoặc `isAdmin()` | Nguồn tin cậy để resolve tên hiển thị không PII. |
| `/invites/{emailId}` | Danh sách mời email | `get`: self email hoặc `isAdmin()`; `list`: `isAdmin()` | `create`/`update`/`delete`: `isAdmin()` | Quản trị lời mời. |
| `/settings/{docId}` | Hiện chỉ cho phép `docId == 'auth'` (`allowOpenGoogleLogin`) | `get`: `isVerifiedUser()`; `list`: `false` | `create`/`update`: `isAdmin()`; `delete`: `false` | Phase 3B sẽ mở rộng thêm `docId == 'notifications'`. |
| `/categories/{categoryId}` | Danh mục công việc | `get`, `list`: `isActiveMember()` | `create`/`update`: `isTaskManager()`; `delete`: `false` | Soft-disable qua `isActive`. |
| `/tasks/{taskId}` | Công việc cha & việc con (`parentId: null \| taskId`) | `get`, `list`: `isActiveMember()` | `create`: `isTaskManager()` hoặc member gán cho chính mình; `update`: manager hoặc assignee (chỉ sửa trường được phép); `delete`: `false` | `version` nguyên tăng đơn điệu (`>= 1`), `updatedAt == request.time`, `updatedByUid == request.auth.uid`, `isTestRecord: bool`. **Lưu ý**: mọi `isActiveMember()` (kể cả `viewer` qua Open Google Login) đều đọc được toàn bộ `/tasks`. |
| `/tasks/{taskId}/comments/{commentId}` | Bình luận công việc (`content <= 2000`) | `get`, `list`: `isActiveMember()` | `create`: `isActiveNonViewer()` (`authorUid == request.auth.uid`); `update`/`delete`: `false` | Bất biến (append-only). |
| `/tasks/{taskId}/activityLogs/{logId}` | Nhật ký thao tác (`action`, `summary <= 500`, `actorUid`, `actorName`) | `get`, `list`: `isActiveMember()` | `create`: `isActiveNonViewer()` + kiểm tra `existsAfter`/`getAfter` của task hoặc comment; `update`/`delete`: `false` | **Không lưu mảng `changes` có cấu trúc** (chỉ lưu `summary` text tự do). |

### 3.2 Toàn bộ luồng ghi nghiệp vụ trong `src/services/firestoreService.ts`

1. **`createTaskInFirestore`** (`writeBatch`): tạo `/tasks/{taskId}` (`version: 1`, `isTestRecord: false`) + `/tasks/{taskId}/activityLogs/{logId}` (`action: 'create'`).
2. **`updateTaskInFirestore`** (`runTransaction`): đọc task hiện tại, kiểm tra `existing.version === expectedVersion`, tăng `version = existing.version + 1`, cập nhật `/tasks/{taskId}` + tạo `/tasks/{taskId}/activityLogs/{logId}`.
3. **`archiveOrRestoreTaskInFirestore`** (`runTransaction`): bật/tắt `archivedAt`/`archivedBy`, tăng `version`, tạo `activityLog` (`action: 'archive' | 'restore'`). Lưu ý: chưa nhận `expectedVersion`.
4. **`addCommentInFirestore`** (`writeBatch`): tạo `/tasks/{taskId}/comments/{commentId}` + `/tasks/{taskId}/activityLogs/{commentId}` (dùng chung `commentId`, `action: 'comment'`).
5. **`assignMemberToTasksInFirestore`** (Admin gán UID hàng loạt — `runTransaction`): thêm `member.uid` vào `assigneeUids`, gỡ cờ `missing_assignee`, tăng `version`, ghi `activityLog` (`action: 'update'`). **Phát hiện PII**: `summary` đang ghi `(${member.email})`!
6. **`transferTaskUidInFirestore`** (Admin chuyển đổi tài khoản/bảo trì — `runTransaction`): thay `oldMember.uid` bằng `newMember.uid` trong `assigneeUids`/`approverUids`, tăng `version`, ghi `activityLog` (`action: 'update'`). **Phát hiện PII**: `summary` đang ghi cả `oldMember.email` và `newMember.email`!
7. **`seedB1SandboxTasks`** (`writeBatch`): tạo 3 task sandbox (`b1_test_parent`, `b1_test_child_1`, `b1_test_unassigned`) với `isTestRecord: true` + `activityLogs`.
8. **`importOfficialTasksToFirestore`** (`writeBatch`): nhập hàng loạt 20 công việc chính thức (`isTestRecord: false`, `version: 1`) + `activityLogs`.

### 3.3 Các lỗ hổng và giới hạn phát hiện được (Tại sao `activityLogs` KHÔNG ĐỦ làm Outbox)

1. **Bất đối xứng trong `firestore.rules` (Bypass Gap)**: `canCreateActivityLog` kiểm tra `existsAfter(tPath)` (tức là không tạo log mồ côi), nhưng `canCreateTask` và `canUpdateTask` **không hề yêu cầu** tạo `activityLog` vì `logId` sinh ngẫu nhiên phía client (`log_${Date.now()}`). Một client cũ hoặc client gọi trực tiếp Firestore API có thể sửa `/tasks/{taskId}` mà không tạo `activityLog`.
2. **Không có diff có cấu trúc & bị mất sự kiện**:
   - `isValidActivityLog` chỉ cho phép `summary` (chuỗi văn bản tự do) và không lưu `changedFields`, `oldValues`, `newValues` hay `entityVersion`.
   - `updateTaskInFirestore` hiện **không tính diff cho `dueDate`** trong `changes[]` (chỉ kiểm tra `title`, `category`, `status`, `assignees`, `nextStep`).
   - `updateTaskInFirestore` hiện gán `action = 'approve'` bất cứ khi nào `patch.status === 'Hoàn thành'` kể cả khi `existing.status` vốn đã là `'Hoàn thành'` (no-op), và không phân biệt `TASK_REOPENED` (từ `'Hoàn thành'` quay lại trạng thái khác) với `TASK_STATUS_CHANGED`.
   - `updateTaskInFirestore` chưa chặn triệt để no-op save ở tầng service nếu caller gửi patch trùng giá trị cũ.
3. **Rò rỉ PII email trong `activityLogs.summary`**: `assignMemberToTasksInFirestore` và `transferTaskUidInFirestore` ghi trực tiếp địa chỉ email vào `summary`. Nếu dùng `activityLogs.summary` gửi ra nhóm Telegram sẽ làm lộ PII.
4. **Tên tác nhân (`actorName`) không được Rules xác thực**: `isValidActivityLog` chỉ kiểm tra `actorUid == request.auth.uid` và `actorName is string`, không so khớp với `/users/{uid}.displayName`. Client độc hại có thể giả mạo `actorName` hiển thị.
5. **Subcollection phân mảnh, thiếu trạng thái delivery**: `activityLogs` nằm rải rác trong `/tasks/{taskId}/activityLogs/{logId}`, bất biến (`update: false`), không thể đánh dấu `claimed`/`sent`/`retryCount`, không có cờ `isTestRecord` hay nguồn nghiệp vụ, và yêu cầu Collection Group index cho mọi truy vấn quét toàn cục.

---

## 4. Notification Event Taxonomy (Task Events V1 + Future Extension)

### 4.1 Sự kiện V1 được hỗ trợ (10 loại sự kiện cốt lõi)

| `eventType` | Điều kiện phát sinh thực tế (Server-verified diff / mutation) | Mặc định bật khi V1 active? | Mức ưu tiên / Coalesce |
| --- | --- | --- | --- |
| `TASK_CREATED` | Tạo mới `/tasks/{taskId}` (`version == 1`, `isTestRecord == false`, không thuộc import/seed) | Có | Gửi ngay (hoặc gom theo batch nếu bulk) |
| `TASK_STATUS_CHANGED` | `before.status !== after.status` (không thuộc `COMPLETED` hoặc `REOPENED`) | Có | Coalesce 20s cùng task |
| `TASK_COMPLETED` | `before.status !== 'Hoàn thành' && after.status === 'Hoàn thành'` | Có | Ưu tiên cao, gửi ngay |
| `TASK_REOPENED` | `before.status === 'Hoàn thành' && after.status !== 'Hoàn thành'` | Có | Ưu tiên cao, gửi ngay |
| `TASK_ASSIGNED` | Tập `after.assigneeUids` có thêm UID mới so với `before.assigneeUids` | Có | Coalesce 20s cùng task |
| `TASK_UNASSIGNED` | Tập `before.assigneeUids` bị gỡ UID so với `after.assigneeUids` | Tùy chọn (mặc định **tắt** hoặc gộp vào `TASK_ASSIGNED` khi đổi người) | Coalesce 20s |
| `TASK_DUE_DATE_CHANGED` | `before.dueDate !== after.dueDate` | Có | Coalesce 20s cùng task |
| `TASK_COMMENT_ADDED` | Tạo mới `/tasks/{taskId}/comments/{commentId}` trên task không phải `isTestRecord` và chưa lưu trữ | Có | Coalesce 15s (nếu cùng 1 người nhắn nhiều lần) |
| `TASK_ARCHIVED` | `before.archivedAt == null && after.archivedAt != null` | Tùy chọn (mặc định **bật** với mức thông tin gọn) | Gửi gọn |
| `TASK_RESTORED` | `before.archivedAt != null && after.archivedAt == null` | Tùy chọn (mặc định **tắt** mặc định, admin bật được) | Gửi gọn |

> **Ghi chú khi một lần lưu thay đổi nhiều trường** (ví dụ vừa đổi `status`, vừa đổi `dueDate`, vừa gán thêm người):
> - Outbox ghi **1 document duy nhất** cho `(taskId, version)` với `primaryEventType` theo độ ưu tiên (`TASK_COMPLETED` > `TASK_REOPENED` > `TASK_STATUS_CHANGED` > `TASK_ASSIGNED` > `TASK_DUE_DATE_CHANGED` > `TASK_UPDATED`) và mảng `eventSignals: string[]` liệt kê đầy đủ các thay đổi (ví dụ `['TASK_STATUS_CHANGED', 'TASK_DUE_DATE_CHANGED']`).
> - Nhờ vậy 1 lần bấm "Lưu" chỉ tạo tối đa **1 tin nhắn Telegram tổng hợp gọn**, không bắn 3 tin nhắn rời rạc.

### 4.2 Các thao tác BỊ LOẠI TRỪ (Không gửi Telegram)

- **No-op save**: lưu nhưng không có trường nghiệp vụ nào thay đổi.
- **Chỉ đổi thứ tự hiển thị (`sortOrder`) / danh mục nội bộ / `notes` / `referenceLinks` / `resultLinks` / `nextStep` thuần túy**: mặc định **suppressed** ở V1 để tránh nhiễu nhóm Telegram (trừ khi admin bật cờ tùy chọn `notifyOnDetailEdits` về sau).
- **Bản ghi kiểm thử**: mọi task có `isTestRecord === true` (bao gồm `seedB1SandboxTasks`).
- **Tác vụ bảo trì tài khoản**: `transferTaskUidInFirestore` (di chuyển UID giữa hai tài khoản Google của cùng thành viên).
- **Nhập dữ liệu khởi tạo hàng loạt**: `importOfficialTasksToFirestore` (bị chặn bởi `activatedAt` cutoff và cờ bulk-import xác thực admin).
- **Dữ liệu trước mốc kích hoạt (`occurredAt < settings.notifications.activatedAt`)**.

### 4.3 Khả năng mở rộng tương lai (Chưa triển khai ở Phase 3)

Schema Outbox hỗ trợ trường `domain: 'task' | 'poll' | 'zoom'` để các giai đoạn sau dùng chung hạ tầng Dispatcher -> Worker mà không phá vỡ V1:
- **Phase 4 (Poll)**: `domain: 'poll'` với `POLL_CREATED`, `POLL_CLOSED`, `POLL_RESULT_PUBLISHED`.
- **Phase 5 (Zoom)**: `domain: 'zoom'` với `ZOOM_SESSION_SCHEDULED`, `ZOOM_SESSION_REMINDER` (vẫn tách biệt với Worker `zoom-su-phu-giang` hiện tại trừ khi Chủ dự án quyết định hợp nhất ở Phase 5).

---

## 5. Event Producer Architecture & Transactional Outbox Design

### 5.1 Tại sao KHÔNG gọi Telegram / Worker trực tiếp từ Browser?

1. **Bảo mật**: Trình duyệt không thể giữ Telegram Bot Token hay HMAC secret.
2. **Độ tin cậy**: Nếu tab trình duyệt đóng, mạng rớt hoặc Telegram/Worker chậm ngay sau khi Firestore commit thành công, thông báo sẽ bị mất vĩnh viễn (dual-write problem).
3. **Tính toàn vẹn**: Client có thể gửi payload giả mạo không khớp dữ liệu thực trong Firestore.

### 5.2 Mô hình Transactional Outbox với Deterministic Event ID

Mỗi thao tác ghi công việc hoặc bình luận trên Firestore sẽ ghi đồng thời **1 tài liệu Outbox** trong collection top-level `/notificationOutbox/{eventId}` trong **cùng một `writeBatch` hoặc `runTransaction`**:

- **Với thao tác tạo/cập nhật/lưu trữ/khôi phục task**:
  - `eventId = "evt_task_" + taskId + "_v" + String(newVersion)`
  - Ví dụ: `evt_task_task_17340001_v3`
  - Vì `version` của mỗi task là số nguyên dương tăng nghiêm ngặt (`v1`, `v2`, `v3`, ...) và `firestore.rules` bắt buộc `newVersion == existing.version + 1` khi update và `version == 1` khi create, nên `(taskId, version)` là **khóa duy nhất toàn cục và không bao giờ tái sử dụng**.
- **Với thao tác thêm bình luận**:
  - `eventId = "evt_comment_" + taskId + "_" + commentId`
  - Gắn 1–1 với `/tasks/{taskId}/comments/{commentId}` trong cùng `writeBatch`.

### 5.3 Lợi ích kỹ thuật của Deterministic Event ID

1. **Idempotency bẩm sinh**: Không thể tạo hai sự kiện cho cùng một phiên bản task hoặc cùng một bình luận (`create` document trùng ID bị Firestore từ chối).
2. **Kiểm tra nguyên tử HAI CHIỀU trong Firestore Rules**:
   - Outbox Rule xác minh task/comment đích thực sự được ghi ở đúng `request.time` với đúng `version` và `updatedByUid == request.auth.uid`.
   - Task/Comment Rule có thể dùng `existsAfter(/databases/$(database)/documents/notificationOutbox/$('evt_task_' + taskId + '_v' + string(request.resource.data.version)))` để **ép buộc** mọi mutation hợp lệ phải kèm bản ghi Outbox tương ứng (giải quyết triệt để lỗ hổng bỏ qua của `activityLogs`!).
3. **Xác minh chéo bởi Dispatcher (Zero-Trust đối với client payload)**:
   - Client chỉ được phép ghi một tập trường tối thiểu, đã bị giới hạn chặt trong Outbox (`entityId`, `entityVersion`, `actorUid`, `occurredAt`, `changedFields`, `summarySnapshot` không chứa PII).
   - **Dispatcher luôn đọc lại trạng thái thực tế của `/tasks/{taskId}` và `/memberDirectory/{uid}` (hoặc `/users/{uid}`)** từ Firestore bằng Service Account trước khi dựng nội dung Telegram. Do đó ngay cả khi client cố tình điền sai `actorName` hay `title` giả, Dispatcher luôn dùng dữ liệu nguồn thật từ Firestore (hoặc kiểm đối chiếu `task.version >= outbox.entityVersion` và dùng tên thành viên từ server).

### 5.4 Chiến lược chuyển tiếp (Rollout không gây gãy Client cũ)

Nếu bật ép buộc `existsAfter(outbox)` trong `canUpdateTask` ngay lập tức trong khi trình duyệt người dùng còn cache bundle JS cũ (chưa ghi Outbox), lệnh lưu của bundle cũ sẽ bị từ chối với `permission-denied`.
**Lộ trình triển khai an toàn 2 bước trong Phase 3B**:
- **Bước 3B.1 (Soft-Enforce)**: Deploy Firestore Rules cho phép tạo `/notificationOutbox/{eventId}` (xác thực chặt chẽ chiều `Outbox -> Task/Comment`) -> Deploy Web App mới ghi Outbox nguyên tử -> Xác nhận 100% client đang dùng bundle mới (qua phiên bản build / cửa sổ 24–48h).
- **Bước 3B.2 (Strict-Enforce)**: Bật điều kiện `existsAfter(outbox)` trong `canCreateTask` / `canUpdateTask` / `canCreateComment` để khóa hoàn toàn đường vòng (bypass).

---

## 6. Outbox Document Schema & State Machine

### 6.1 Collection Path

`/notificationOutbox/{eventId}` (Top-level collection trong Named Firestore Database `ai-studio-tbhgnqunldnsch-a72a3d00-34e2-44ed-b19a-4166785fc8ab`).

### 6.2 Schema tài liệu (`schemaVersion: 1`)

```ts
export type OutboxDeliveryStatus =
  | 'pending'
  | 'claimed'
  | 'sent'
  | 'suppressed'
  | 'failed_retryable'
  | 'dead_letter'
  | 'delivery_unknown';

export interface NotificationOutboxDoc {
  // === Phần bất biến do Producer (Transaction/Batch) ghi lúc create ===
  schemaVersion: 1;
  eventId: string;                  // Khớp docId: evt_task_{taskId}_v{version} | evt_comment_{taskId}_{commentId}
  domain: 'task';                   // Tương lai: 'poll' | 'zoom'
  entityType: 'task' | 'comment';
  taskId: string;
  commentId: string | null;         // Chỉ có khi entityType === 'comment'
  entityVersion: number;            // Khớp task.version (với comment: 0)
  primaryEventType:
    | 'TASK_CREATED'
    | 'TASK_STATUS_CHANGED'
    | 'TASK_COMPLETED'
    | 'TASK_REOPENED'
    | 'TASK_ASSIGNED'
    | 'TASK_UNASSIGNED'
    | 'TASK_DUE_DATE_CHANGED'
    | 'TASK_COMMENT_ADDED'
    | 'TASK_ARCHIVED'
    | 'TASK_RESTORED'
    | 'TASK_UPDATED_MINOR';
  eventSignals: string[];           // Danh sách tín hiệu thay đổi (tối đa 10 phần tử)
  actorUid: string;                 // Bắt buộc == request.auth.uid
  occurredAt: Timestamp;            // Bắt buộc == request.time (server timestamp)
  isTestRecord: boolean;            // Khớp task.isTestRecord (Rules xác minh trực tiếp)
  operationClass: 'normal' | 'admin_bulk' | 'admin_maintenance';
  // Snapshot delta gọn, KHÔNG PII (không email, không notes, không links, không full comment)
  delta: {
    statusFrom: string | null;
    statusTo: string | null;
    dueDateFrom: string | null;
    dueDateTo: string | null;
    addedAssigneeUids: string[];    // Tối đa 20 UID
    removedAssigneeUids: string[];  // Tối đa 20 UID
  };

  // === Phần điều phối — CHỈ Service Account Dispatcher cập nhật (Client bị chặn update/delete) ===
  deliveryStatus: OutboxDeliveryStatus; // Lúc create BẮT BUỘC == 'pending'
  attemptCount: number;                 // Lúc create BẮT BUỘC == 0
  nextAttemptAt: Timestamp;             // Lúc create BẮT BUỘC == request.time
  claimedBy: string | null;             // Lúc create BẮT BUỘC == null
  claimExpiresAt: Timestamp | null;     // Lúc create BẮT BUỘC == null
  dispatchedAt: Timestamp | null;       // Lúc create BẮT BUỘC == null
  workerMessageId: string | null;       // Telegram message_id nếu đã xác nhận gửi
  suppressionReason: string | null;     // vd: 'DISABLED', 'BEFORE_CUTOFF', 'TEST_RECORD', 'MAINTENANCE', 'COALESCED', 'EVENT_TYPE_OFF', 'MINOR_EDIT'
  lastErrorCode: string | null;         // Mã lỗi an toàn, không stack trace, không secret
  coalescedIntoEventId: string | null;  // Nếu được gộp vào 1 sự kiện tổng hợp
  updatedAt: Timestamp;                 // Lúc create BẮT BUỘC == request.time
}
```

### 6.3 State Machine (Vòng đời sự kiện)

```text
  [Client Tx Commit]
          │
          ▼
      (pending) ──────────────────────────► (suppressed)
          │   (disabled / cutoff / test /      [Terminal]
          │    maintenance / minor / policy)
          │
          │ [Dispatcher atomic claim + lease 60s]
          ▼
      (claimed)
       ├── HTTP 200 sent ─────────────────► (sent)            [Terminal]
       ├── HTTP 200 duplicate_already_sent► (sent)            [Terminal]
       ├── HTTP 429 / 5xx / connect fail ─► (failed_retryable)
       │                                         │
       │         attemptCount < MAX_ATTEMPTS ────┘ (backoff -> re-claim)
       │         attemptCount >= MAX_ATTEMPTS ──► (dead_letter)   [Terminal*]
       └── HTTP timeout / response lost ──► (delivery_unknown) [Terminal* - KHÔNG auto-retry mù]
```

`*` `dead_letter` và `delivery_unknown` không tự động retry vô hạn để tránh spam trùng lặp; chỉ Admin có thể xem và xử lý thủ công (hoặc kiểm tra lại idempotency key trên Worker trước khi retry).

### 6.4 Composite Indexes & Retention Policy

- **Composite Index cần tạo ở Phase 3B**:
  1. `notificationOutbox`: `(deliveryStatus ASC, nextAttemptAt ASC)` — dùng cho Dispatcher poll các sự kiện `pending` và `failed_retryable` đến hạn.
  2. `notificationOutbox`: `(deliveryStatus ASC, claimExpiresAt ASC)` — dùng để thu hồi lease hết hạn (`claimed` quá 60s do Dispatcher crash).
  3. `notificationOutbox`: `(occurredAt DESC)` — dùng cho Admin UI xem lịch sử gần nhất.
  4. `notificationOutbox`: `(taskId ASC, deliveryStatus ASC, occurredAt ASC)` — dùng cho coalescing trong cửa sổ 15–20s.
- **Retention / TTL**:
  - Bật Firestore TTL Policy trên trường `expiresAt` (Phase 3B bổ sung `expiresAt = occurredAt + 30 ngày` cho `sent`/`suppressed`, và `90 ngày` cho `dead_letter`/`delivery_unknown`), hoặc dọn định kỳ bởi Dispatcher để giới hạn dung lượng lưu trữ.

---

## 7. Firestore Rules Analysis & Client Forgery / Bypass Mitigation

> **Nhắc lại phạm vi Phase 3A**: Không chỉnh sửa `firestore.rules` trong Phase 3A. Đoạn Rules dưới đây là **bản thiết kế để Chủ dự án duyệt trước Phase 3B**.

### 7.1 Bản phác thảo Firestore Rules cho Phase 3B

```javascript
// 1. Mở rộng /settings/{docId} cho phép docId == 'notifications' (chỉ Admin ghi, chỉ Admin đọc hoặc member đọc trạng thái bật/tắt nếu cần)
match /settings/{docId} {
  allow get: if (docId == 'auth' && isVerifiedUser())
             || (docId == 'notifications' && isAdmin());
  allow list: if false;
  allow create, update: if isAdmin() && (
    (docId == 'auth' && isValidAuthSettings(request.resource.data)) ||
    (docId == 'notifications' && isValidNotificationSettings(request.resource.data))
  );
  allow delete: if false;
}

// 2. Collection /notificationOutbox/{eventId}
// Client CHỈ được create khi đi kèm mutation thật trên task/comment; TUYỆT ĐỐI KHÔNG update/delete.
// Chỉ Admin được đọc để xem nhật ký gửi trong Admin UI; Dispatcher dùng Service Account (bypass client rules).
match /notificationOutbox/{eventId} {
  allow get, list: if isAdmin();
  allow create: if canCreateNotificationOutbox(eventId);
  allow update, delete: if false;
}

function canCreateNotificationOutbox(eventId) {
  let d = request.resource.data;
  return isActiveNonViewer()
    && d.schemaVersion == 1
    && d.eventId == eventId
    && d.domain == 'task'
    && d.actorUid == request.auth.uid
    && d.occurredAt == request.time
    && d.updatedAt == request.time
    && d.deliveryStatus == 'pending'
    && d.attemptCount == 0
    && d.nextAttemptAt == request.time
    && d.claimedBy == null
    && d.claimExpiresAt == null
    && d.dispatchedAt == null
    && d.workerMessageId == null
    && d.suppressionReason == null
    && d.lastErrorCode == null
    && d.coalescedIntoEventId == null
    // Chỉ admin thực sự mới được gắn operationClass khác 'normal'
    && (
      d.operationClass == 'normal'
      || (isAdmin() && d.operationClass in ['admin_bulk', 'admin_maintenance'])
    )
    // Xác minh 1-1 với mutation task hoặc comment trong CÙNG batch/transaction
    && (
      (
        d.entityType == 'task'
        && d.commentId == null
        && d.entityVersion is int && d.entityVersion >= 1
        && eventId == ('evt_task_' + d.taskId + '_v' + string(d.entityVersion))
        && existsAfter(/databases/$(database)/documents/tasks/$(d.taskId))
        && getAfter(/databases/$(database)/documents/tasks/$(d.taskId)).data.version == d.entityVersion
        && getAfter(/databases/$(database)/documents/tasks/$(d.taskId)).data.updatedAt == request.time
        && getAfter(/databases/$(database)/documents/tasks/$(d.taskId)).data.updatedByUid == request.auth.uid
        && getAfter(/databases/$(database)/documents/tasks/$(d.taskId)).data.isTestRecord == d.isTestRecord
      )
      ||
      (
        d.entityType == 'comment'
        && d.commentId is string && d.commentId.size() > 0
        && d.entityVersion == 0
        && eventId == ('evt_comment_' + d.taskId + '_' + d.commentId)
        && existsAfter(/databases/$(database)/documents/tasks/$(d.taskId)/comments/$(d.commentId))
        && getAfter(/databases/$(database)/documents/tasks/$(d.taskId)/comments/$(d.commentId)).data.authorUid == request.auth.uid
        && getAfter(/databases/$(database)/documents/tasks/$(d.taskId)/comments/$(d.commentId)).data.createdAt == request.time
        && exists(/databases/$(database)/documents/tasks/$(d.taskId))
        && get(/databases/$(database)/documents/tasks/$(d.taskId)).data.isTestRecord == d.isTestRecord
      )
    );
}
```

### 7.2 Phân tích ngân sách Document Access Calls trong Firestore Rules (Cực kỳ quan trọng!)

Firestore giới hạn tối đa **10** lời gọi `exists/get/existsAfter/getAfter` cho mỗi đánh giá single-document và **20** lời gọi cho toàn bộ một `writeBatch` / `runTransaction` (các lần truy cập cùng 1 path được Firestore cache trong 1 transaction/batch).

Kiểm toán thực tế với mã nguồn hiện tại (`firestore.rules`):
- `myUserDoc()` dùng `exists(uPath)` + `get(uPath)` = **1 đường dẫn duy nhất `/users/{uid}`** (cache lại cho mọi rule trong cùng batch!).
- `updateTaskInFirestore` (1 task + 1 activityLog + 1 outbox):
  - Paths truy cập: `/users/{uid}`, `/tasks/{taskId}` (before + after), tùy chọn `/tasks/{parentId}`, và (khi Strict-Enforce) `/notificationOutbox/{eventId}` -> tổng cộng **3 đến 4 paths duy nhất**, hoàn toàn nằm sâu trong ngưỡng 20 calls!
- **Cảnh báo với thao tác Bulk Admin** (`assignMemberToTasksInFirestore`, `transferTaskUidInFirestore`, `importOfficialTasksToFirestore`):
  - Hiện tại `assignMemberToTasksInFirestore` và `transferTaskUidInFirestore` cập nhật tất cả `taskIds` trong **1 `runTransaction` duy nhất**, và `importOfficialTasksToFirestore` tạo 20 task + 20 log trong **1 `writeBatch` duy nhất**.
  - Nếu 1 transaction xử lý 15–20 task và mỗi task lại phát sinh thêm `existsAfter(outbox)` + `getAfter(task)`, tổng số document lookups trong 1 batch/transaction có thể **vượt ngưỡng 20 calls** của Firestore Rules!
  - **Giải pháp bắt buộc ở Phase 3B**:
    - Chia chunk cho các thao tác bulk admin (`BULK_CHUNK_SIZE = 5` task mỗi batch/transaction), hoặc với `importOfficialTasksToFirestore` (chỉ chạy 1 lần lúc khởi tạo khi `isAdmin()`), chia thành batch tối đa 5 task/lần để luôn an toàn tuyệt đối dưới giới hạn 20 lookups của Firestore Rules!

### 7.3 Ma trận chống giả mạo & chống bỏ qua (Anti-Forgery & Anti-Bypass)

| Nguy cơ | Cách chặn trong thiết kế |
| --- | --- |
| Viewer hoặc tài khoản đã khóa cố tạo Outbox | `isActiveNonViewer()` chặn hoàn toàn (`role in ['admin', 'moderator', 'member'] && isActive == true`). |
| Member tạo sự kiện giả không có thay đổi task | `existsAfter` + `getAfter` xác minh `updatedAt == request.time`, `updatedByUid == request.auth.uid`, `version == entityVersion`. |
| Member giả mạo `actorUid` của người khác | Rules bắt buộc `d.actorUid == request.auth.uid`. |
| Member giả mạo `actorName` hiển thị | Outbox **không tin `actorName` từ client**; Dispatcher tự đọc `displayName` từ `/memberDirectory/{actorUid}` (fallback `/users/{actorUid}`). |
| Member gắn giả `operationClass = 'admin_maintenance'` để trốn thông báo | Rules bắt buộc `operationClass != 'normal'` chỉ cho phép khi `isAdmin()`. |
| Member chỉnh sửa/xóa Outbox sau khi tạo | `allow update, delete: if false;` (chỉ Service Account Dispatcher được quyền cập nhật trạng thái xử lý). |
| Member tạo task sandbox để spam Telegram | Rules bắt buộc `d.isTestRecord == getAfter(task).data.isTestRecord` và Dispatcher bỏ qua mọi sự kiện có `isTestRecord == true`. |
| Client giả mạo `delta.statusTo` khác sự thật | Dispatcher đọc lại `/tasks/{taskId}` từ Firestore; đối chiếu `task.status`, `task.dueDate`, `task.assigneeUids`, `task.archivedAt` trước khi dựng tin nhắn (nếu sai lệch không giải thích được bởi version mới hơn, ghi log cảnh báo & dùng dữ liệu thật). |
| Client cũ bỏ qua việc ghi Outbox | Lộ trình 2 bước (3B.1 Soft-Enforce -> 3B.2 Strict-Enforce `existsAfter(outbox)` trong `canCreateTask` / `canUpdateTask`). |

---

## 8. Dispatcher Architecture Comparison (Options A, B, C, D) & Recommendation

### 8.1 So sánh 4 phương án triển khai Dispatcher

| Tiêu chí | Phương án A: Nhúng trong Express `server.ts` | **Phương án B (ĐỀ XUẤT): Dedicated systemd service `tbhgn-notification-dispatcher.service` trên VPS** | Phương án C: Firebase Cloud Functions v2 / Eventarc | Phương án D: Cloudflare Worker poll trực tiếp Firestore |
| --- | --- | --- | --- | --- |
| **Chạy khi không có trình duyệt mở** | Có | **Có** | Có | Có |
| **Hỗ trợ Named Firestore DB** | Có (REST v1 như MCP) | **Có (tái sử dụng pattern REST v1 + `jose` của `server/mcp/firestoreBridge.ts`)** | Có (cần cấu hình `database` trên trigger v2) | Khó hơn (JWT RS256 + hạn chế CPU/subrequest Cron) |
| **Cô lập sự cố (Blast Radius)** | Kém: lỗi Dispatcher có thể làm treo/crash Web App + MCP + Auto-Deploy | **Tốt nhất**: tiến trình riêng, crash không ảnh hưởng Web App/MCP/Lunar Cron | Tốt | Trung bình: lỗi có thể ảnh hưởng chung Worker Phase 2 |
| **Độc lập với Auto-Deploy V2.1** | Kém: mỗi lần reload Web App có thể cắt ngang lượt gửi đang chạy | **Tốt**: tách service, restart graceful độc lập hoặc giữ nguyên trạng thái lease | Tốt | Tốt |
| **Chi phí hạ tầng phát sinh** | $0 | **$0** (chạy trên VPS AMD EPYC hiện có) | Cần Blaze billing + Artifact Registry + Cloud Run | $0 (nhưng giới hạn subrequest/CPU của free plan) |
| **Mức độ phức tạp vận hành & Secret** | Trung bình | **Thấp**: Service Account JSON riêng đặt tại `/etc/tbhgn/notification-dispatcher-sa.json` (`chmod 600`), tách hẳn khỏi MCP SA và webroot | Cao hơn (thêm Firebase Functions deploy pipeline, IAM Eventarc) | Cao hơn (phải nạp GCP Service Account private key lên Cloudflare Secrets) |
| **Độ trễ thông báo** | 5–15 giây (poll) | **5–15 giây** (poll thích ứng / backoff khi rảnh) | 1–5 giây (event-driven) | 60 giây – 5 phút (phụ thuộc Cron) |
| **Khả năng dừng khẩn cấp (Kill Switch)** | Phải chỉnh env + restart cả Web App | **`systemctl stop tbhgn-notification-dispatcher` tức thì, không gián đoạn Web App** | Tắt function hoặc đổi env | Đổi secret/env trên Cloudflare |

### 8.2 Kiến trúc đề xuất: Phương án B (Dedicated VPS Dispatcher + Cloudflare Transport Worker)

```text
[Browser / React SPA]
   │  writeBatch / runTransaction (atomic)
   ▼
[Named Cloud Firestore]
   ├── /tasks/{taskId} (+ /comments/{commentId})
   ├── /tasks/{taskId}/activityLogs/{logId}
   └── /notificationOutbox/{eventId}  (Deterministic ID, pending)
          ▲
          │  Firestore REST API v1 (Separate least-privilege SA)
          │  Adaptive polling (10s khi có việc, 30s khi rảnh)
          ▼
[VPS: tbhgn-notification-dispatcher.service]  <-- Độc lập với tbhgn.service (Express) & MCP
   │  1. Kiểm tra kill-switch (env + /settings/notifications + activatedAt cutoff)
   │  2. Claim nguyên tử (lease 60s) bằng Firestore precondition / updateTime
   │  3. Đọc /tasks/{taskId} + /memberDirectory/{uid} (zero-trust, không lấy PII)
   │  4. Coalesce 15-20s + anti-spam rate cap + render payload an toàn
   │  5. Ký HMAC-SHA256 bằng NOTIFICATION_INGEST_SECRET (tách riêng ADMIN_HMAC_SECRET)
   ▼
[Cloudflare: tbhgn-notifier-worker]
   ├── Cron 0 0-5 * * *  --> Lunar Reminder Phase 2 (KHÔNG ĐỔI)
   └── POST /internal/events/ingest (MỚI ở Phase 3B, mặc định TASK_NOTIFICATION_ENABLED=false)
          │  1. Verify HMAC + timestamp (+/- 300s) + nonce replay check
          │  2. SQLite Durable Object atomic claim theo eventId (tách biệt namespace với evt_lunar_*)
          │  3. Gửi Telegram Bot API bằng TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID sẵn có
          ▼
[Telegram Group: BĂNG HÀ đến GIÁC NGỘ]
```

**Nguyên tắc tách biệt tài khoản dịch vụ (Least-Privilege IAM)**:
- **MCP V1.1** tiếp tục dùng Service Account read-only (`roles/datastore.viewer`).
- **Notification Dispatcher** dùng **1 Service Account hoàn toàn riêng** (`/etc/tbhgn/notification-dispatcher-sa.json`, quyền đọc `/tasks`, `/memberDirectory`, `/users` (chỉ đọc `displayName`), `/settings/notifications`, và đọc/ghi **chỉ** `/notificationOutbox` — sử dụng IAM Condition theo resource/collection nếu áp dụng hoặc custom role tối thiểu trên Firestore; **tuyệt đối không cấp `roles/owner` hay `roles/editor`**).

---

## 9. Dispatcher-to-Worker Contract (`tbhgn-notifier-worker`)

### 9.1 Endpoint mới ở Phase 3B (Tách biệt khỏi Phase 2)

- **Route**: `POST /internal/events/ingest` trên `tbhgn-notifier-worker`.
- **Giữ nguyên 100% không đổi**:
  - `GET /health` (Phase 2 — có thể bổ sung trường tùy chọn không phá vỡ hợp đồng sau khi duyệt, nhưng tuyệt đối giữ nguyên mọi trường hiện tại để Lunar Status UI hoạt động ổn định).
  - `POST /internal/test-send` (dùng `ADMIN_HMAC_SECRET`, mặc định `ADMIN_TEST_SEND_ENABLED=false`).
  - `scheduled()` handler & Cron `0 0-5 * * *` (Lunar Reminder Phase 2).
- **Kill-switch độc lập trên Worker**:
  - Biến môi trường mới `TASK_NOTIFICATION_ENABLED` (mặc định `"false"` trong `wrangler.toml`).
  - Nếu `TASK_NOTIFICATION_ENABLED !== "true"`, endpoint `/internal/events/ingest` trả `HTTP 503 { ok: false, status: "disabled", retryable: false }`, **không gọi Telegram**.

### 9.2 Xác thực & chống phát lại (HMAC + Replay Protection)

- Secret riêng: **`NOTIFICATION_INGEST_SECRET`** (tách biệt hoàn toàn với `ADMIN_HMAC_SECRET`).
- Headers bắt buộc:
  - `X-TBHGN-Timestamp`: Unix timestamp (giây), cửa sổ chấp nhận `±300s`.
  - `X-TBHGN-Nonce`: UUID v4 ngẫu nhiên cho mỗi request.
  - `X-TBHGN-Signature`: `hex(HMAC-SHA256(NOTIFICATION_INGEST_SECRET, "${timestamp}.${nonce}.${rawBody}"))` so sánh constant-time.
- Replay store trong Durable Object từ chối mọi `nonce` đã dùng trong cửa sổ 10 phút.

### 9.3 Request / Response Schema

**Request JSON**:
```json
{
  "schemaVersion": 1,
  "eventKey": "evt_task_task_001_v4",
  "domain": "task",
  "eventType": "TASK_COMPLETED",
  "occurredAt": "2026-04-12T03:15:00.000Z",
  "parseMode": "HTML",
  "text": "<b>[TBHGN] Hoàn thành công việc</b>\n...",
  "disableWebPagePreview": true
}
```
- Worker áp dụng giới hạn an toàn: `eventKey` bắt buộc khớp `/^evt_(task|comment|batch)_[a-zA-Z0-9_-]{3,120}$/` (không bao giờ đụng namespace `evt_lunar_*` của Phase 2!), `text.length <= 2000`, `parseMode === 'HTML'`.

**Response JSON**:
- `200 OK` `{ "ok": true, "status": "sent", "eventKey": "...", "telegramMessageId": "12345" }`
- `200 OK` `{ "ok": true, "status": "already_sent", "eventKey": "..." }` (Idempotent replay — Dispatcher đánh dấu `sent`, không retry)
- `202 / 502` `{ "ok": false, "status": "delivery_unknown", "eventKey": "...", "retryable": false }` (Timeout sau khi request tới Telegram đã rời đi -> Dispatcher đánh dấu `delivery_unknown`, không tự động gửi lại mù!)
- `429 / 503` `{ "ok": false, "status": "retryable_error", "retryAfterSec": 30, "retryable": true }` (Telegram rate limit hoặc lỗi mạng trước khi gửi -> Dispatcher chuyển `failed_retryable`)
- `401 / 403` (Lỗi chữ ký / nonce trùng / timestamp lệch)

### 9.4 Bảo toàn SQLite Durable Object Migration

- Không xóa hoặc đổi tên migration `v1` (`LunarReminderCoordinator`).
- Bảng lưu trạng thái sự kiện task trong SQLite DO có thể thêm qua `CREATE TABLE IF NOT EXISTS task_event_deliveries (...)` ngay trong `LunarReminderCoordinator` (cùng class DO đã đăng ký v1, **không cần đổi class/migration phá vỡ dữ liệu Phase 2**), tách khóa theo bảng riêng hoàn toàn với bảng `lunar_reminders`.

---

## 10. Privacy, Data Minimization & Telegram Message Templates

### 10.1 Đánh giá quyền riêng tư dựa trên hiện trạng RBAC

- **Thực tế hiện tại đã kiểm toán trong `firestore.rules`**: mọi thành viên `isActiveMember()` (bao gồm `admin`, `moderator`, `member`, và `viewer` kể cả đăng nhập qua Open Google Login) đều có quyền đọc toàn bộ `/tasks/{taskId}` và `/tasks/{taskId}/comments/{commentId}`.
- **Tuy nhiên nhóm Telegram là kênh bán công khai nội bộ nhóm** (có thể có thành viên chưa vào app hoặc tin nhắn bị forward/chụp màn hình), nên **bắt buộc áp dụng nguyên tắc tối thiểu hóa dữ liệu (Data Minimization)**:

### 10.2 Bảng phân loại trường dữ liệu gửi ra Telegram

| Cho phép hiển thị trên Telegram | TUYỆT ĐỐI KHÔNG đưa lên Telegram |
| --- | --- |
| Mã hiển thị `displayCode` (vd: `CV-01`, `CV-01.2`) | Địa chỉ `email` của bất kỳ thành viên nào |
| Tiêu đề `title` (cắt gọn tối đa 120 ký tự, escape HTML) | Firebase `uid`, token, session, ID nội bộ nhạy cảm |
| Tên hiển thị `displayName` giải mã từ `/memberDirectory/{uid}` (không dùng raw string từ client) | Toàn văn `notes`, `nextStep` dài, nội dung tài liệu |
| Trạng thái cũ -> mới (`Đang làm -> Chờ duyệt`) | Toàn văn `referenceLinks` / `resultLinks` (chỉ có thể nói "có cập nhật tài liệu" nếu sau này bật) |
| Ngày hạn `dueDate` định dạng Việt Nam (`dd/mm/yyyy`) | Toàn văn nội dung bình luận dài (mặc định V1 **chỉ thông báo có bình luận mới + tên người bình luận + link**, hoặc preview ngắn <= 80 ký tự nếu Chủ dự án cho phép; mặc định khuyến nghị **KHÔNG** kèm nội dung bình luận) |
| Liên kết sâu an toàn về ứng dụng: `https://duan.banghadengiacngo.io.vn/?task={taskId}` (chỉ gắn khi `taskId` khớp `/^[a-zA-Z0-9_-]+$/`) | Mọi trường `reviewFlags`, stack trace, mã lỗi nội bộ, dữ liệu `isTestRecord: true` |

### 10.3 Mẫu tin nhắn Telegram V1 (HTML Escaped, gọn rõ, không rác)

**1. Tạo công việc mới (`TASK_CREATED`)**:
```html
<b>[TBHGN] Công việc mới</b>
• <b>CV-12</b> — Biên tập chương 3: Thời kỳ Băng Hà
• Phụ trách: Minh Tâm
• Hạn: 25/04/2026
• Người tạo: Quốc Trần
🔗 <a href="https://duan.banghadengiacngo.io.vn/?task=task_12">Mở công việc</a>
```

**2. Thay đổi trạng thái / Hoàn thành / Mở lại (`TASK_STATUS_CHANGED`, `TASK_COMPLETED`, `TASK_REOPENED`)**:
```html
<b>[TBHGN] Hoàn thành công việc</b>
• <b>CV-12</b> — Biên tập chương 3: Thời kỳ Băng Hà
• Trạng thái: Chờ duyệt → <b>Hoàn thành</b>
• Thực hiện: Quốc Trần
🔗 <a href="https://duan.banghadengiacngo.io.vn/?task=task_12">Mở công việc</a>
```

**3. Cập nhật gộp nhiều thay đổi trong cửa sổ Coalesce (20 giây)**:
```html
<b>[TBHGN] Cập nhật công việc</b>
• <b>CV-12</b> — Biên tập chương 3: Thời kỳ Băng Hà
• Trạng thái: Đang làm → Chờ duyệt
• Phụ trách mới: Lan Anh
• Hạn: 25/04/2026 → 30/04/2026
• Người cập nhật: Quốc Trần
🔗 <a href="https://duan.banghadengiacngo.io.vn/?task=task_12">Mở công việc</a>
```

**4. Bình luận mới (`TASK_COMMENT_ADDED`)** *(mặc định an toàn không lộ nội dung bình luận)*:
```html
<b>[TBHGN] Bình luận mới</b>
• <b>CV-12</b> — Biên tập chương 3: Thời kỳ Băng Hà
• Người bình luận: Minh Tâm
🔗 <a href="https://duan.banghadengiacngo.io.vn/?task=task_12">Xem bình luận trên ứng dụng</a>
```

> **Bảo vệ HTML Injection**: Mọi chuỗi động (`displayCode`, `title`, `displayName`, `status`) phải qua hàm `escapeTelegramHtml()` (`&`, `<`, `>`, `"`) trước khi ghép template.

---

## 11. Notification Policy & Activation Strategy

### 11.1 Tài liệu cấu hình `/settings/notifications` (Phase 3B)

```ts
export interface NotificationPolicyDoc {
  schemaVersion: 1;
  enabled: boolean;               // Mặc định: false
  activatedAt: Timestamp | null;  // Mốc cutoff: chỉ xử lý sự kiện occurredAt >= activatedAt
  coalesceWindowSec: number;      // Mặc định: 20 (giới hạn 0..120)
  maxMessagesPerMinute: number;   // Mặc định: 10 (Telegram group limit ~20/phút)
  quietHoursVN: {
    enabled: boolean;             // Mặc định: true
    startHour: number;            // Mặc định: 22 (22:00 VN)
    endHour: number;              // Mặc định: 6  (06:00 VN)
    behavior: 'defer' | 'suppress'; // Mặc định: 'defer' (gom gửi lúc 06:05 VN)
  };
  includeCommentSnippet: boolean; // Mặc định: false (bảo mật tối đa)
  enabledEvents: {
    TASK_CREATED: boolean;           // true
    TASK_STATUS_CHANGED: boolean;    // true
    TASK_COMPLETED: boolean;         // true
    TASK_REOPENED: boolean;          // true
    TASK_ASSIGNED: boolean;          // true
    TASK_UNASSIGNED: boolean;        // false
    TASK_DUE_DATE_CHANGED: boolean;  // true
    TASK_COMMENT_ADDED: boolean;     // true
    TASK_ARCHIVED: boolean;          // true
    TASK_RESTORED: boolean;          // false
  };
  updatedAt: Timestamp;
  updatedBy: string;              // Admin UID
}
```

### 11.2 Nguyên tắc 3 lớp khóa an toàn (Triple-Gate Activation)

Thông báo công việc chỉ thực sự được gửi đi khi **CẢ BA** điều kiện cùng bằng `true`:
1. Worker env: `TASK_NOTIFICATION_ENABLED === "true"` (mặc định `false`).
2. Dispatcher env: `DISPATCHER_ENABLED === "true"` (mặc định `false`).
3. Firestore `/settings/notifications`: `enabled === true` VÀ `activatedAt != null` VÀ `event.occurredAt >= activatedAt`.

Bất kỳ 1 trong 3 điều kiện nào tắt -> **không gửi Telegram**. Điều này loại bỏ hoàn toàn rủi ro bật nhầm hoặc bão thông báo dữ liệu cũ.

---

## 12. Anti-Spam, Coalescing, Maintenance & Bulk-Action Handling

1. **Coalescing Window (20 giây mặc định)**:
   - Khi Dispatcher thấy một sự kiện `pending` thuộc `taskId = X` có `age < coalesceWindowSec` (và không phải `TASK_COMPLETED` / `TASK_REOPENED` khẩn cấp), Dispatcher giữ ngắn đến khi hết cửa sổ 20s rồi gom tất cả các sự kiện `pending` cùng `taskId = X` của cùng tác nhân thành **1 tin nhắn Telegram duy nhất**, đánh dấu các sự kiện phụ là `suppressed` (`suppressionReason: 'COALESCED'`, `coalescedIntoEventId: mainEventId`).
2. **No-op Guard tại tầng Service**:
   - Trong Phase 3B, `updateTaskInFirestore` phải so sánh sâu tất cả trường nghiệp vụ trước khi tạo transaction; nếu không có bất kỳ thay đổi thực sự nào -> return sớm không tăng `version`, không tạo `activityLog`, không tạo `notificationOutbox`.
3. **Sửa thiếu sót diff của `updateTaskInFirestore`**:
   - Bổ sung theo dõi diff `dueDate`, phân biệt rõ `TASK_COMPLETED` (chỉ khi `existing.status !== 'Hoàn thành' && nextStatus === 'Hoàn thành'`), `TASK_REOPENED` (`existing.status === 'Hoàn thành' && nextStatus !== 'Hoàn thành'`), và `TASK_ASSIGNED`/`TASK_UNASSIGNED` dựa trên tập `assigneeUids`.
4. **Giới hạn tần suất (Rate Caps)**:
   - Tối đa 10 tin nhắn/phút toàn cục từ Dispatcher (chừa khoảng an toàn rộng dưới ngưỡng 20 tin/phút/nhóm của Telegram và không ảnh hưởng tin nhắn nhắc lịch âm 07:00).
   - Nếu vượt ngưỡng, sự kiện ở lại trạng thái `pending` với `nextAttemptAt` lùi 10–30 giây (không mất tin).
5. **Xác thực thao tác Bảo trì & Bulk (Chống lạm dụng `source=maintenance`)**:
   - Không bao giờ tin cờ `source=maintenance` do người dùng thường gửi lên.
   - `firestore.rules` chỉ cho phép `operationClass in ['admin_bulk', 'admin_maintenance']` khi `isAdmin() === true`.
   - **`transferTaskUidInFirestore`** (Admin chuyển UID): ghi `operationClass = 'admin_maintenance'` -> Dispatcher tự động `suppressed` (`suppressionReason: 'MAINTENANCE'`).
   - **`importOfficialTasksToFirestore`** (Admin nhập 20 việc): ghi `operationClass = 'admin_bulk'` -> Dispatcher mặc định `suppressed` (`suppressionReason: 'ADMIN_BULK_IMPORT'`) để không bắn 20 tin liên tiếp.
   - **`assignMemberToTasksInFirestore`** (Admin gán hàng loạt): ghi `operationClass = 'admin_bulk'` -> có thể chọn `suppress` hoặc gửi 1 tin tóm tắt `"Quản trị viên đã cập nhật phân công hàng loạt (N công việc)"` theo cấu hình Chủ dự án phê duyệt.
   - **`seedB1SandboxTasks`**: `isTestRecord === true` -> Rules xác minh trùng khớp với task, Dispatcher luôn `suppressed` (`suppressionReason: 'TEST_RECORD'`).

---

## 13. Idempotency, Retry, Backoff, Dead-Letter & `delivery_unknown` Semantics

### 13.1 Cơ chế Idempotency 3 lớp

1. **Lớp 1 — Outbox Producer**: Document ID xác định (`evt_task_{taskId}_v{version}`, `evt_comment_{taskId}_{commentId}`) ngăn tạo trùng sự kiện trong Firestore.
2. **Lớp 2 — Dispatcher Atomic Claim**: Trước khi gửi, Dispatcher ghi `deliveryStatus: 'claimed'`, `claimedBy: instanceId`, `claimExpiresAt: now + 60s` bằng điều kiện `currentDocument.updateTime` (optimistic concurrency của Firestore REST API v1). Nếu 2 tiến trình cùng thấy sự kiện, chỉ 1 tiến trình claim thành công.
3. **Lớp 3 — Cloudflare Worker SQLite DO**: Worker thực hiện atomic claim theo `eventKey` trong SQLite trước khi gọi Telegram Bot API. Nếu Dispatcher gửi lại cùng `eventKey` sau khi đã gửi thành công, Worker trả `already_sent` mà **không gọi lại Telegram**.

### 13.2 Chính sách Retry & Backoff

- `MAX_ATTEMPTS = 5`.
- Lịch backoff (kèm ±20% jitter):
  - Lần 1 thất bại -> chờ `30s`
  - Lần 2 -> `2m`
  - Lần 3 -> `10m`
  - Lần 4 -> `30m`
  - Lần 5 -> chuyển `dead_letter`.
- **Phân biệt lỗi retryable vs non-retryable**:
  - **Retryable**: lỗi mạng kết nối trước khi request tới Telegram, HTTP `429` (tuân thủ `Retry-After`), HTTP `500/502/503/504` trước khi Telegram nhận.
  - **Non-retryable (`dead_letter`)**: payload không hợp lệ (HTTP `400`), cấu hình sai (`401/403`), quá `MAX_ATTEMPTS`.
  - **`delivery_unknown`**: timeout hoặc đứt kết nối trong lúc Worker đang chờ phản hồi từ Telegram Bot API (không biết Telegram đã đăng tin lên nhóm hay chưa). Cả Worker DO và Outbox đánh dấu `delivery_unknown` và **dừng tự động gửi lại** để tuyệt đối không gây lặp tin trên nhóm chính thức.

---

## 14. Observability, Audit Trail & Failure Recovery

- **Structured JSON Logs trên VPS (`journalctl -u tbhgn-notification-dispatcher`)**:
  - Ghi các trường an toàn: `timestamp`, `level`, `eventId`, `eventType`, `taskId`, `deliveryStatus`, `attemptCount`, `latencyMs`, `reasonCode`.
  - Tuyệt đối không log `NOTIFICATION_INGEST_SECRET`, Service Account private key, ID token, email người dùng, hay nội dung bình luận.
- **Healthcheck cục bộ của Dispatcher**:
  - Tùy chọn lắng nghe duy nhất `127.0.0.1:3919/health` (không expose ra Internet / Caddy) báo `lastPollAt`, `queueLagSec`, `consecutiveErrors`, `dispatcherEnabled`.
- **Phục hồi Lease bị treo**:
  - Mỗi chu kỳ 60 giây, Dispatcher quét `deliveryStatus == 'claimed' && claimExpiresAt < now`.
  - Nếu sự kiện bị crash trước khi nhận phản hồi từ Worker -> gửi lại cùng `eventKey`; Worker DO sẽ kiểm tra trạng thái thật (`already_sent` / `delivery_unknown` / chưa gửi) để xử lý chính xác mà không gửi trùng.

---

## 15. RBAC & Security Threat Model

| ID | Mối đe dọa | Mức độ | Biện pháp kiểm soát |
| --- | --- | --- | --- |
| T1 | Giả mạo sự kiện Telegram từ trình duyệt | Cao | Browser không có Telegram token hay HMAC secret; chỉ ghi Outbox qua Firestore Rules xác thực chéo với mutation thật. |
| T2 | Giả mạo danh tính người cập nhật (`actorName` / `actorUid`) | Cao | Rules khóa `actorUid == request.auth.uid`; Dispatcher tự đọc `displayName` từ `/memberDirectory/{uid}`. |
| T3 | Lộ PII (email, notes, comment nhạy cảm) ra nhóm Telegram | Cao | Outbox không lưu email/notes/comment; Dispatcher chỉ render danh sách trường whitelist; HTML escape bắt buộc. |
| T4 | Phát lại request (Replay Attack) tới Worker `/internal/events/ingest` | Cao | HMAC-SHA256 riêng (`NOTIFICATION_INGEST_SECRET`) + timestamp `±300s` + Nonce store trong Durable Object. |
| T5 | Lạm dụng `operationClass=admin_maintenance` để né thông báo | Trung bình | Rules giới hạn chỉ `isAdmin()` mới được gán `admin_maintenance` / `admin_bulk`. |
| T6 | Bão spam Telegram do sửa liên tục hoặc bình luận dồn dập | Trung bình | Coalesce 20s + rate cap 10 msg/phút + quiet hours + no-op guard. |
| T7 | Bùng nổ thông báo ngược cho dữ liệu cũ khi bật tính năng | Cao | Triple-gate + `activatedAt` cutoff bắt buộc. |
| T8 | Lộ thông tin cấu hình hoặc SSRF trên Lunar Status Proxy (Phase 3A) | Cao | Xác thực Firebase ID Token + fixed allowlisted HTTPS URL + `redirect: 'error'` + zero header forwarding + strict response field whitelist + rate limit UID/IP. |
| T9 | Sự cố Dispatcher kéo sập Web App / MCP / Lunar Reminder | Cao | Tách systemd service riêng trên VPS và tách endpoint/bảng/secret riêng trên Cloudflare Worker. |

---

## 16. Lunar Reminder Status UI Architecture (Triển khai trong Phase 3A)

### 16.1 Tại sao phải dùng Express Same-Origin Proxy?

Kiểm toán `workers/tbhgn-notifier/src/index.ts` xác nhận `GET /health` trả JSON với `Cache-Control: no-store` và `X-Content-Type-Options: nosniff`, **không có header `Access-Control-Allow-Origin`**. Vì vậy trình duyệt tại `https://duan.banghadengiacngo.io.vn` gọi trực tiếp `workers.dev/health` sẽ bị chặn bởi CORS (và theo nguyên tắc Phase 3A không chỉnh sửa live Cloudflare Worker).

### 16.2 Thiết kế Backend Proxy (`server/lunarStatusProxy.ts`, mount tại `server.ts`)

- **Endpoint**: `GET /api/lunar-reminder/status` (giữ nguyên 100% `/api/health`, `/api/auth/*`, `/api/admin/*`, `/mcp`).
- **Xác thực**: Bắt buộc header `Authorization: Bearer <Firebase ID Token>`, xác minh bằng `verifyFirebaseIdToken` hiện có (`server/mcp/auth.ts`). Trả HTTP `401` nếu thiếu hoặc token không hợp lệ.
- **Chống SSRF**: Upstream URL cố định là `https://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/health` (hàm `validateUpstreamHealthUrl` chỉ chấp nhận `https:`, không có userinfo, path `/health`, host allowlisted `.workers.dev`; **không bao giờ đọc URL từ query/body/header client**), `redirect: 'error'`.
- **Không chuyển tiếp secret/header client**: Outbound `fetch` chỉ gửi `Accept: application/json`, không bao giờ forward `Authorization`, `Cookie` hay header của người dùng.
- **Timeout & Validation**: Timeout `5000ms` (`AbortController`), giới hạn kích thước body `16KB`, kiểm tra chặt kiểu và giá trị từng trường (`ok === true`, `service === 'tbhgn-notifier-worker'`, `timezone === 'Asia/Ho_Chi_Minh'`, `scheduleWindowVN` regex `HH:MM-HH:MM`, `reminderDays` mảng số nguyên `1..30`, `schedulerConfigured`/`enabled`/`includeLeapMonths` kiểu `boolean`) và **chỉ trả các trường whitelist** (mọi trường lạ bị loại bỏ hoàn toàn).
- **Cache, Single-Flight & Stale Fallback**:
  - Cache tươi (`fresh`): `60s`.
  - Coalesce đồng thời (`inFlight`): nhiều người mở trang Lịch cùng lúc chỉ tạo 1 request tới Worker.
  - Cache lưu tạm (`stale`): tối đa `30 phút`. Nếu upstream lỗi khi đã có dữ liệu xác minh gần đây, proxy trả `freshness: 'stale'` kèm `verifiedAt` để UI hiển thị minh bạch dấu lưu tạm; quá 30 phút hoặc chưa từng xác minh -> trả `freshness: 'unknown'`.
  - Cooldown thất bại ngắn `5s` tránh đánh sập upstream khi sự cố.
- **Rate Limiting**: Giới hạn sliding window theo IP (`60 req/phút`) và theo UID (`30 req/phút`), trả HTTP `429` + `Retry-After`.

### 16.3 Thiết kế Client Resolver & UI (`src/utils/lunarReminderStatus.ts`, `src/components/LunarCalendarView.tsx`)

- Gọi `GET /api/lunar-reminder/status` **1 lần duy nhất** khi mount (có nút bấm làm mới thủ công, **không polling 1 giây/lần**), có `AbortController` dọn dẹp khi unmount, an toàn tuyệt đối với SSR (không chạy fetch, không khởi tạo Firebase trên Node).
- Hiển thị trung thực **6 trạng thái**:
  1. `LOADING`: `"Đang kiểm tra trạng thái lịch nhắc..."` (không chặn hiển thị lưới lịch âm–dương và hạn công việc).
  2. `ACTIVE` (`ok=true`, `schedulerConfigured=true`, `enabled=true`): `"Lịch nhắc Telegram đã được bật."` + `"Giờ gửi dự kiến: 07:00 vào ngày 14 và 28 âm lịch."` + ghi chú lượt dự phòng `08:00–12:00` + ghi chú trung thực `"Tích hợp Zoom chưa triển khai."`. **Tuyệt đối không dùng cụm từ `"Telegram đã kết nối thành công"`**.
  3. `DISABLED` (`ok=true`, `schedulerConfigured=true`, `enabled=false`): `"Lịch nhắc tự động đang tắt."`.
  4. `NOT_CONFIGURED` (`ok=true`, `schedulerConfigured=false`): `"Dịch vụ nhắc lịch chưa được cấu hình đầy đủ."`.
  5. `UNKNOWN` (timeout, lỗi mạng, HTTP lỗi, JSON/schema lỗi, sai `service`): `"Chưa xác minh được trạng thái lịch nhắc."` (không bao giờ đánh đồng với `DISABLED`).
  6. `STALE`: Khi `freshness === 'stale'`, hiển thị rõ nhãn `"Dữ liệu lưu tạm — xác minh lần cuối lúc ... (hiện chưa kết nối lại được dịch vụ)."` theo giờ `Asia/Ho_Chi_Minh`.
- **Phát hiện lệch giờ cấu hình (`scheduleMismatchNotice`)**: So sánh giờ bắt đầu trong `scheduleWindowVN` thực tế của Worker (ví dụ `08:00`) với giờ xem trước trên Calendar UI (`07:00` từ `DEFAULT_REMINDER_HOUR_VN`). Nếu lệch, hiển thị cảnh báo rõ ràng yêu cầu đồng bộ cấu hình, không khẳng định đồng thời hai mốc giờ mâu thuẫn.

---

## 17. Notification Admin UI Plan (Phạm vi Phase 3C — Chưa triển khai ở 3A)

- Đặt trong một mục riêng tại `AdminSettingsView.tsx` (hoặc tab con trong Cài đặt quản trị), **chỉ hiển thị và chỉ thao tác được với `role === 'admin'`**.
- Các thành phần dự kiến ở Phase 3C:
  1. **Tổng quan trạng thái hệ thống** (Read-only): trạng thái Lunar Reminder Worker (`ACTIVE/DISABLED/UNKNOWN`) + trạng thái Task Notification Policy (`enabled`, `activatedAt`).
  2. **Bảng cấu hình chính sách** (ghi vào `/settings/notifications`):
     - Công tắc tổng `enabled` (khi bật lần đầu tự động đề xuất đặt `activatedAt = serverTimestamp()` để chống gửi ngược).
     - Công tắc từng loại sự kiện V1.
     - Cấu hình khung giờ yên tĩnh (`22:00–06:00 VN`), cửa sổ coalesce (`20s`), giới hạn tin/phút (`10`), và tùy chọn ẩn/hiện trích đoạn bình luận (mặc định ẩn).
  3. **Nhật ký sự kiện gần nhất** (đọc từ `/notificationOutbox` giới hạn 50 bản ghi mới nhất): lọc theo `sent`, `suppressed`, `failed_retryable`, `dead_letter`, `delivery_unknown` — **không hiển thị PII**.
  4. **Nút kiểm tra an toàn**: Chỉ gọi sau khi xác nhận, có rate-limit chặt, ghi dấu audit.

---

## 18. Phase 3B Implementation Blueprint (File-by-File Plan)

> Chỉ thực hiện sau khi Chủ dự án duyệt tài liệu này.

| File | Thao tác | Nội dung thay đổi |
| --- | --- | --- |
| `shared/notificationEvents.ts` | Tạo mới | Định nghĩa type, deterministic ID builders (`buildTaskOutboxEventId`, `buildCommentOutboxEventId`), diff classifier (`classifyTaskMutation`), HTML escaper & template renderer không PII. |
| `src/services/firestoreService.ts` | Sửa | Bổ sung no-op guard, diff `dueDate`/`TASK_REOPENED`/`TASK_COMPLETED`, ghi `/notificationOutbox/{eventId}` nguyên tử trong `createTaskInFirestore`, `updateTaskInFirestore`, `archiveOrRestoreTaskInFirestore`, `addCommentInFirestore`, chia chunk `<= 5` cho bulk admin (`assignMemberToTasksInFirestore`, `transferTaskUidInFirestore`, `importOfficialTasksToFirestore`) và gán `operationClass` chuẩn. |
| `firestore.rules` | Sửa (2 bước) | Bước 3B.1: thêm rule `/notificationOutbox/{eventId}` và `/settings/notifications`. Bước 3B.2 (sau khi ổn định client): bật strict `existsAfter(outbox)` trên `tasks`/`comments`. |
| `firestore.indexes.json` | Tạo/Sửa | Khai báo 4 composite indexes cho `notificationOutbox`. |
| `server/notifications/dispatcher.ts` | Tạo mới | Core Dispatcher Service: poll adaptive, atomic claim/lease, đọc lại task & memberDirectory (zero-trust), coalesce 20s, policy & quiet hours, rate cap, ký HMAC gửi tới Worker. |
| `server/notifications/firestoreClient.ts` | Tạo mới | Firestore REST API v1 client cho Dispatcher (tái sử dụng kỹ thuật JWT RS256 của `server/mcp/firestoreBridge.ts` với Service Account riêng). |
| `server/notifications/runDispatcher.ts` | Tạo mới | Entrypoint chạy cho systemd (`tbhgn-notification-dispatcher.service`) + graceful shutdown `SIGTERM`/`SIGINT` + loopback healthcheck. |
| `deploy/systemd/tbhgn-notification-dispatcher.service` | Tạo mới | Mẫu unit systemd bảo mật (`User=tbhgn`, `ProtectSystem=strict`, `NoNewPrivileges=true`, đọc env riêng ngoài webroot). |
| `workers/tbhgn-notifier/src/index.ts` & DO | Sửa (cô lập) | Thêm `POST /internal/events/ingest`, verify `NOTIFICATION_INGEST_SECRET` + replay nonce, bảng SQLite `task_event_deliveries`, mặc định `TASK_NOTIFICATION_ENABLED="false"`. Giữ nguyên 100% Lunar Cron & `/health`. |
| `tests/` (unit + rules + Miniflare) | Tạo mới | Bộ test đầy đủ cho classifier, outbox ID, rules anti-forgery, Dispatcher coalesce/retry/delivery_unknown, và Worker ingest HMAC/idempotency. |

**Thứ tự triển khai production đề xuất cho Phase 3B**:
1. Deploy Firestore composite indexes + Rules bước 3B.1 (Soft-Enforce).
2. Deploy cập nhật Worker (`TASK_NOTIFICATION_ENABLED=false`) + cấu hình secret `NOTIFICATION_INGEST_SECRET` trên Cloudflare. Xác minh lại Lunar `/health` vẫn `ACTIVE` và không ảnh hưởng Cron.
3. Deploy Web App (bắt đầu ghi Outbox `pending`, chưa gửi gì ra Telegram).
4. Cài đặt & khởi động `tbhgn-notification-dispatcher.service` ở chế độ `DISPATCHER_ENABLED=false` (dry-run kiểm tra đọc Firestore).
5. Tạo `/settings/notifications` với `enabled=false`, sau đó đặt `activatedAt = now()`, bật lần lượt 3 khóa khi Chủ dự án sẵn sàng kiểm thử thực tế.
6. Sau 24–48 giờ ổn định -> deploy Rules bước 3B.2 (Strict-Enforce).

---

## 19. Phase 3C Implementation Blueprint (Admin UI & Polish)

- Tạo `src/components/NotificationSettingsPanel.tsx` và tích hợp vào `src/components/AdminSettingsView.tsx` (chỉ hiển thị cho `admin`).
- Bổ sung dịch vụ đọc/ghi `/settings/notifications` và đọc 50 bản ghi `/notificationOutbox` mới nhất trong `src/services/firestoreService.ts`.
- Bổ sung bộ test UI cho quyền `admin` vs `moderator/member/viewer` (đảm bảo non-admin không thấy hoặc bị chặn đọc/ghi).

---

## 20. Testing & Verification Strategy

1. **Unit Tests (Node `tsx --test`)**:
   - Classifier sự kiện (tạo, đổi trạng thái, hoàn thành, mở lại, no-op, đổi `dueDate`, gán/gỡ nhiều người, bình luận, archive/restore, `isTestRecord`).
   - Template Telegram & HTML escaping (kiểm thử không chứa email/UID/notes/script tags).
   - Coalescing, quiet hours VN, rate cap, retry backoff, lease expiry, `delivery_unknown`.
   - Lunar Status Proxy & UI (đã triển khai đầy đủ 12 kịch bản ngay trong Phase 3A).
2. **Firestore Rules Tests**:
   - Kiểm thử các ca cho phép & từ chối trên `/notificationOutbox/{eventId}` (viewer bị chặn, fake `actorUid` bị chặn, non-admin gán `admin_maintenance` bị chặn, mồ côi không có task mutation bị chặn, update/delete từ client bị chặn, batch bulk chunk <= 5 nằm dưới ngưỡng 20 lookups).
3. **Cloudflare Worker Native Runtime Tests (Miniflare v5 trên VPS AMD EPYC)**:
   - Kiểm thử `POST /internal/events/ingest`: thiếu chữ ký (`401`), sai chữ ký (`401`), replay nonce (`401`), `TASK_NOTIFICATION_ENABLED=false` (`503`), gửi thành công (`200 sent`), gửi trùng `eventKey` (`200 already_sent`), Telegram timeout (`delivery_unknown`), và kiểm thử hồi quy 12/12 ca Lunar Cron Phase 2 không suy giảm.
4. **Staging / Dry-Run trên VPS**:
   - Chạy thử vào nhóm/chat test (hoặc dry-run log) trước khi bật trên nhóm chính thức **BĂNG HÀ đến GIÁC NGỘ**.

---

## 21. Cost, Quota & Load Estimation (Kịch bản giả định minh bạch)

> **Lưu ý trung thực**: Tại thời điểm Phase 3A chưa có telemetry lưu lượng production thực tế. Toàn bộ số liệu dưới đây là **ước tính theo kịch bản giả định minh bạch** để Chủ dự án đối chiếu với hạn mức miễn phí của Firebase Firestore (50.000 reads / 20.000 writes / 20.000 deletes mỗi ngày) và Cloudflare Workers (100.000 requests/ngày).

### Giả định mô hình

- **Dispatcher Adaptive Polling**:
  - Khi không có sự kiện: poll 1 query rỗng mỗi **30 giây** (`2.880` query/ngày; trên Firestore 1 query trả 0 kết quả tính **1 document read tối thiểu** -> ~`2.880 reads/ngày`).
  - Quét stale lease mỗi **120 giây** (`720 reads/ngày`).
  - Đọc `/settings/notifications` cache 60 giây (`1.440 reads/ngày`, hoặc chỉ đọc lại khi có sự kiện pending -> giảm còn ~`50 reads/ngày`).
  - **Tổng chi phí nền cố định (Idle overhead)**: ~**`3.650 reads/ngày`** (~7,3% hạn mức miễn phí 50k reads/ngày).
- **Chi phí mỗi sự kiện công việc được xử lý**:
  - Client ghi Outbox: `+1 write`.
  - Dispatcher đọc Outbox + đọc `/tasks/{taskId}` + đọc `/memberDirectory/{uid}` (cache 5 phút) + cập nhật `claimed` + cập nhật `sent`: ~`3 reads + 2 writes`.
  - Worker ingest: `1 Worker request + 1 DO request`.

### Bảng ước tính theo 3 kịch bản

| Kịch bản (Giả định) | Số sự kiện/ngày | Firestore Reads/ngày (gồm nền) | Firestore Writes/ngày | Cloudflare Requests/ngày | Đánh giá so với Free Tier |
| --- | --- | --- | --- | --- | --- |
| **1. Ngày ít việc** (nhóm nhỏ rà soát) | 15 sự kiện | ~3.700 reads (7,4%) | ~45 writes (0,2%) | ~21 req (6 Lunar Cron + 15 task) | Rất nhẹ, dư >92% hạn mức |
| **2. Ngày làm việc tích cực** (biên tập đều) | 150 sự kiện (sau coalesce ~90 tin) | ~4.100 reads (8,2%) | ~450 writes (2,3%) | ~96 req | Rất nhẹ, dư >90% hạn mức |
| **3. Ngày cao điểm / đột biến** (nhiều bình luận & cập nhật) | 600 sự kiện (sau coalesce ~250 tin) | ~5.450 reads (10,9%) | ~1.800 writes (9,0%) | ~256 req | An toàn tuyệt đối, không chạm giới hạn |

*Khuyến nghị tối ưu thêm (tùy chọn)*: Trong khung giờ yên tĩnh `22:00–06:00 VN` khi `quietHours.behavior == 'defer'`, Dispatcher có thể giảm tần suất poll rỗng xuống 120 giây, hạ chi phí nền xuống còn dưới `2.900 reads/ngày`.

---

## 22. Rollback, Emergency Kill-Switch & Operational Runbook

### 22.1 Các công tắc dừng khẩn cấp độc lập (Thời gian tác dụng < 5 giây)

1. **Dừng trên VPS (nhanh nhất, không đụng Web App / Cloudflare)**:
   - `sudo systemctl stop tbhgn-notification-dispatcher`
   - Web App, Firestore, Auth, MCP, và Lunar Reminder Phase 2 tiếp tục hoạt động 100% bình thường.
2. **Dừng từ Admin UI / Firestore**:
   - Đổi `/settings/notifications.enabled = false`.
3. **Dừng trên Cloudflare Worker**:
   - Đổi `TASK_NOTIFICATION_ENABLED="false"` trên `tbhgn-notifier-worker`. Lunar Reminder (`LUNAR_REMINDER_ENABLED="true"`) vẫn chạy bình thường.

### 22.2 Quy trình Rollback sạch nếu phát sinh lỗi ở Phase 3B

- Bước 1: Dừng `tbhgn-notification-dispatcher.service` và đặt `TASK_NOTIFICATION_ENABLED=false`.
- Bước 2: Nếu cần rollback Web App, quay lại commit baseline qua Auto-Deploy V2.1 (nếu đã lên Rules Bước 3B.2 Strict-Enforce thì phải hạ Rules về Bước 3B.1 trước khi rollback Web App để tránh bundle cũ bị `permission-denied`!).
- Bước 3: Toàn bộ dữ liệu `/tasks`, `/comments`, `/activityLogs` không bị ảnh hưởng; các bản ghi `/notificationOutbox` chưa gửi sẽ tự hết hạn hoặc bị bỏ qua nhờ cập nhật lại `activatedAt` khi kích hoạt lại.

---

## 23. Owner Review Checklist & Các Quyết Định Cần Chủ Dự Án Phê Duyệt Trước Phase 3B

Trước khi bắt đầu viết mã Phase 3B, kính đề nghị Chủ dự án xác nhận **7 điểm quyết định** sau:

1. **Kiến trúc Dispatcher**: Đồng ý chọn **Phương án B** (systemd service riêng `tbhgn-notification-dispatcher.service` trên VPS hiện có + Service Account riêng tối thiểu quyền + đẩy qua Cloudflare Worker `POST /internal/events/ingest`)?
2. **Nội dung bình luận trên Telegram (`TASK_COMMENT_ADDED`)**:
   - **Đề xuất mặc định (An toàn cao)**: Chỉ báo tên công việc + tên người bình luận + link mở ứng dụng (KHÔNG đưa nội dung bình luận ra Telegram).
   - Hay Chủ dự án muốn kèm trích đoạn ngắn (tối đa 80 ký tự)?
3. **Khung giờ yên tĩnh (Quiet Hours)**:
   - **Đề xuất mặc định**: Bật `22:00 – 06:00 Asia/Ho_Chi_Minh`, hoãn các sự kiện phát sinh ban đêm để gửi gom lúc `06:05` sáng hôm sau.
   - Hay gửi ngay 24/7?
4. **Cửa sổ gộp tin (Coalescing Window)**:
   - **Đề xuất mặc định**: `20 giây` cho cập nhật liên tiếp cùng một công việc; riêng `TASK_COMPLETED` và `TASK_REOPENED` gửi ngay không trì hoãn.
5. **Danh sách sự kiện mặc định bật ở V1**:
   - Bật mặc định: `TASK_CREATED`, `TASK_STATUS_CHANGED`, `TASK_COMPLETED`, `TASK_REOPENED`, `TASK_ASSIGNED`, `TASK_DUE_DATE_CHANGED`, `TASK_COMMENT_ADDED`, `TASK_ARCHIVED`.
   - Tắt mặc định: `TASK_UNASSIGNED` (trừ khi đổi người sẽ thể hiện trong `TASK_ASSIGNED`), `TASK_RESTORED`, sửa nhỏ (`notes`, `links`, `sortOrder`).
   - Chủ dự án có muốn điều chỉnh sự kiện nào không?
6. **Xử lý thao tác Admin gán hàng loạt (`assignMemberToTasksInFirestore`)**:
   - **Đề xuất mặc định**: Bỏ qua thông báo chi tiết từng việc (`suppressed` với lý do `ADMIN_BULK`) hoặc gửi 1 tin tóm tắt duy nhất; `transferTaskUidInFirestore` và `importOfficialTasksToFirestore` luôn bỏ qua.
7. **Kênh Telegram kiểm thử (Dry-Run / Staging) trước khi bật trên nhóm chính thức**:
   - Chủ dự án có muốn cung cấp một `CHAT_ID` thử nghiệm riêng trong bước nghiệm thu Phase 3B trước khi chuyển sang nhóm chính thức **BĂNG HÀ đến GIÁC NGỘ** hay chỉ kiểm thử trên Miniflare/mock rồi bật thẳng kèm `activatedAt` cutoff?
