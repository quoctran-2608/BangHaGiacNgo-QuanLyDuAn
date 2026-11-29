# PHẦN D: LOGIC NGHIỆP VỤ CHI TIẾT (BUSINESS LOGIC)

> Thuộc bộ hồ sơ chuyển giao kỹ thuật tại `docs/handoff/`.  
> Nguồn chân lý: `src/utils/taskHelpers.ts` (1.560 dòng), `src/services/firestoreService.ts` (1.914 dòng) và `firestore.rules` (634 dòng).  
> Toàn bộ logic dưới đây là `[Hiện trạng mã nguồn]` kèm `[Quyết định thiết kế]`; các ví dụ đầu vào/đầu ra đều sử dụng **dữ liệu giả lập**.

---

## D.1. Mô hình trạng thái chuẩn & Chống trùng cảnh báo dữ liệu

### 1. Năm trạng thái chính thức vs `null` (Thiếu trạng thái)
Hệ thống định nghĩa đúng **5 trạng thái chính thức** theo thứ tự quy chuẩn:
1. `'Chưa bắt đầu'` (`notStarted`)
2. `'Đang làm'` (`inProgress`)
3. `'Chờ duyệt'` (`pendingApproval`)
4. `'Tạm dừng'` (`paused`)
5. `'Hoàn thành'` (`completed`)

Trường hợp `task.status === null`:
- **KHÔNG BAO GIỜ** tự động ép về `'Chưa bắt đầu'` hay `'Đang làm'`.
- Hiển thị bằng badge riêng **`Thiếu trạng thái`** (nền `#FFF8E7`, viền nét đứt `#D9A84E`, chữ `#8A5A00`) và đếm vào bộ đếm độc lập `missingStatusCount`.
- Bất biến tổng số lượng:
  ```text
  inProgress + pendingApproval + paused + completed + notStarted + missingStatus === totalActiveTasks
  ```

### 2. Chống trùng lặp cảnh báo `reviewFlags` (`getTaskDataReviewSummary`)
`[Quyết định thiết kế]`: Trước đây một việc có `status === null` vừa hiện badge `"Thiếu trạng thái"` ở cột Trạng thái vừa hiện `"Thiếu trạng thái"` trong `ReviewBadge`, gây lặp khó chịu. Quy tắc chuẩn đã được khóa chặt:

```ts
// Pseudocode từ getTaskDataReviewSummary(task)
const hasMissingStatus = task.status === null;
const rawFlags = unique(task.reviewFlags ?? []);
// Loại bỏ 'missing_status' khỏi nhóm cờ chất lượng dữ liệu hiển thị ở ReviewBadge
const dataFlags = rawFlags.filter((f) => f !== 'missing_status');
const hasAnyReviewIssue = hasMissingStatus || dataFlags.length > 0;
```

**Danh mục `ReviewFlag` và nhãn hiển thị**:
- `missing_assignee` → `"Thiếu người thực hiện"`
- `missing_status` → *(chỉ dùng để đánh dấu nội bộ/lọc; hiển thị duy nhất qua StatusBadge `Thiếu trạng thái`)*
- `missing_hyperlink_url` → `"Liên kết chưa có URL"`
- `ambiguous_assignee` → `"Người thực hiện cần đối chiếu"`
- `status_normalized` → `"Trạng thái đã chuẩn hóa"`

---

## D.2. Phân cấp công việc 2 tầng & Kế thừa Hạng mục

### 1. Quy tắc cấu trúc 2 tầng (`canBeParent`)
- Công việc là **Việc cha (Parent)** khi và chỉ khi `task.parentId === null`.
- Công việc là **Việc con (Child)** khi và chỉ khi `task.parentId !== null`.
- Một công việc `T` được phép làm cha của việc con mới khi và chỉ khi:
  ```text
  T.parentId === null  AND  T.archivedAt === null
  ```
- **Cấm tuyệt đối cấp 3 (cháu)**: Không thể tạo việc con cho một việc đã có `parentId !== null`.
- **Cấm đổi việc cha đang có con thành việc con**: Khi sửa `parentId` của một task từ `null` sang `P`, phải kiểm tra task đó chưa có việc con nào.

### 2. Tự động gợi ý `displayCode` khi tạo việc mới
- Tạo **Việc cha**: tìm mã số nguyên lớn nhất trong các việc cha hiện có → gợi ý `maxInt + 1`.
- Tạo **Việc con** dưới cha `P` (có `P.displayCode = "4"`): đếm số việc con hiện có dưới `P` (hoặc lấy phần hậu tố số lớn nhất `4.k`) → gợi ý `"4." + (maxSuffix + 1)`.
- Người dùng vẫn có thể sửa `displayCode` tự do (1..30 ký tự); hệ thống chấp nhận trùng `displayCode` về mặt kỹ thuật vì khóa ngoại dùng `id` chứ không dùng `displayCode`.

### 3. Kế thừa Hạng mục (`getEffectiveCategory`)
```ts
function getEffectiveCategory(task, allTasks, categories): { id: string | null; name: string | null; color?: string } {
  const categoryById = mapById(categories);
  // 1. Nếu task có categoryId khớp bảng categories -> dùng tên & màu mới nhất từ bảng categories
  if (task.categoryId && categoryById.has(task.categoryId)) return categoryById.get(task.categoryId);
  // 2. Nếu là việc con và chưa có categoryId -> kế thừa từ việc cha
  if (task.parentId) {
    const parent = findById(allTasks, task.parentId);
    if (parent) {
      if (parent.categoryId && categoryById.has(parent.categoryId)) return categoryById.get(parent.categoryId);
      if (parent.category) return { id: parent.categoryId, name: parent.category };
    }
  }
  // 3. Dự phòng theo chuỗi category cũ nếu có
  return { id: task.categoryId ?? null, name: task.category ?? null };
}
```
> `[Quyết định thiết kế]`: Việc đổi tên một Hạng mục trong `CategoriesView` tự động phản ánh tức thì trên toàn bộ việc cha và việc con vì UI tra cứu qua `categoryId` ổn định thay vì chuỗi `category` tĩnh.

---

## D.3. Tính toán Tiến độ Việc cha (`computeParentProgress`)

- Chỉ tính các **việc con đang hoạt động** (`child.parentId === parentId && child.archivedAt === null && !isTestRecord`).
- **Công thức**:
  ```text
  total = activeChildren.length
  completed = activeChildren.filter(c => c.status === 'Hoàn thành').length
  percent = total === 0 ? 0 : Math.round((completed / total) * 100)
  ```
- **Quy ước quan trọng**:
  - Việc cha **KHÔNG tự động** đổi trạng thái sang `'Hoàn thành'` khi `completed === total`. Người quản lý/phê duyệt phải chủ động xác nhận hoàn thành việc cha.
  - Nếu việc cha có `total === 0` (việc độc lập không có việc con), không hiển thị chip `"0 việc con"` hay thanh tiến độ con.

---

## D.4. Quy tắc Quá hạn (`isTaskOverdue`)

```ts
function isTaskOverdue(task, referenceDate = new Date()): boolean {
  if (task.archivedAt !== null) return false;
  if (task.status === 'Hoàn thành') return false;
  if (!task.dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(task.dueDate)) return false;

  // So sánh theo ngày địa phương (YYYY-MM-DD), KHÔNG so sánh giờ UTC
  const todayStr = formatLocalYYYYMMDD(referenceDate);
  return task.dueDate < todayStr;
}
```
- **Biên (Edge cases)**:
  - `dueDate === todayStr` (đến hạn hôm nay) → **chưa quá hạn** (`false`).
  - `dueDate < todayStr` và `status === 'Hoàn thành'` → **không quá hạn** (`false`).
  - `dueDate < todayStr` và `status === 'Tạm dừng'` hoặc `status === null` → **có tính quá hạn** (`true`).

---

## D.5. Phân giải Người thực hiện & Tên chính thức (`resolveTaskAssignees`)

`[Quyết định thiết kế]`: Hệ thống áp dụng nguyên tắc **Single Official Project Display Name** — mọi tên người trong toàn ứng dụng (Overview, TasksView, MyTasksView, Drawer, Documents, CSV, MCP) phải đi qua cùng một bộ phân giải dựa trên `memberDirectory` (hoặc danh sách thành viên) theo `UID`.

**Thứ tự ưu tiên phân giải cho một task**:
1. Với mỗi `uid` trong `task.assigneeUids`:
   - Tìm `displayName` chính thức từ `memberDirectory` (ưu tiên) hoặc `members` theo `uid`.
   - Nếu `uid` tồn tại và `isActive === false` → vẫn hiển thị tên chính thức (có thể gắn chú thích `(đã khóa)` khi cần rà soát), **không** để mất dấu lịch sử.
   - Loại trùng tên (case-insensitive).
2. Giữ lại các nhãn tập thể đặc biệt từ `task.assignees` (ở hệ thống nguồn là `'Nhóm'`; ở hệ thống đích `[Đề xuất tái triển khai]` nên thay bằng thực thể/tag phòng ban hoặc nhóm CTV rõ ràng).
3. Nếu `task.assigneeUids` rỗng nhưng `task.assignees` có tên chữ tự do (dữ liệu di trú cũ chưa gắn tài khoản): hiển thị tên chữ kèm cờ cảnh báo chưa liên kết tài khoản (`hasUnlinkedTextAssignees = true`).
4. Nếu cả hai đều rỗng → hiển thị `"Chưa gán"`.

**Ví dụ I/O giả lập**:
- Input: `assigneeUids = ['uid_01']`, `assignees = ['Tên cũ trong Excel', 'Nhóm']`, `memberDirectory['uid_01'] = { displayName: 'Nguyễn Minh Anh', isActive: true }`.
- Output: `officialNames = ['Nguyễn Minh Anh']`, `collectiveLabels = ['Nhóm']`, `displayText = 'Nguyễn Minh Anh, Nhóm'`, `isCollective = true`.

---

## D.6. Quy tắc Phê duyệt & Bàn giao (`canUserApproveTask`, `canUserEditTask`, `canUserCreateSubtaskInParent`)

Mọi hàm kiểm tra quyền đều phải được **thực thi trùng khớp 100% ở cả Backend/DB Rules và Frontend UI**:

```ts
// 1. Điều phối/Quản trị
isTaskManagerRole(user) := user.isActive && (user.role === 'admin' || user.role === 'moderator')

// 2. Quyền chỉnh sửa công việc
canUserEditTask(user, task) :=
  user.isActive &&
  task.archivedAt === null &&
  (
    isTaskManagerRole(user) ||
    (user.role === 'member' && task.assigneeUids.includes(user.uid))
  )

// 3. Quyền tạo việc con trong một việc cha cụ thể
canUserCreateSubtaskInParent(user, parentTask) :=
  user.isActive &&
  parentTask.parentId === null &&
  parentTask.archivedAt === null &&
  (
    isTaskManagerRole(user) ||
    (user.role === 'member' && parentTask.assigneeUids.includes(user.uid))
  )

// 4. Quyền phê duyệt chuyển sang 'Hoàn thành'
canUserApproveTask(user, task) :=
  user.isActive &&
  (
    user.role === 'admin' ||
    user.role === 'moderator' ||
    (
      user.role === 'member' &&
      user.canApprove === true &&
      Array.isArray(task.approverUids) &&
      task.approverUids.includes(user.uid)
    )
  )
```

**Ràng buộc trường khi `member` cập nhật task** (không phải Manager):
- `member` **chỉ được sửa** các trường tác nghiệp: `status`, `nextStep`, `notes`, `referenceLinks`, `resultLinks`, `dueDate` (theo rules hiện hành kiểm tra whitelist trường thay đổi), `version` (+1), `updatedAt`, `updatedBy`, `updatedByUid`.
- `member` **KHÔNG được sửa**: `parentId`, `displayCode`, `sortOrder`, `categoryId`, `category`, `assigneeUids`, `assignees`, `approverUids`, `archivedAt`, `archivedBy`, `reviewFlags`.
- `member` **KHÔNG được đổi `status` thành `'Hoàn thành'`** trừ khi `canUserApproveTask(user, task) === true`.
- `member` khi tạo **Việc con**:
  - `parentId` bắt buộc thuộc một việc cha mà `member.uid ∈ parent.assigneeUids`.
  - `assigneeUids` bắt buộc bằng đúng `[member.uid]` (chỉ tự gán cho chính mình, không được gán hộ người khác).
  - `status` khởi tạo **không được là `'Hoàn thành'`**.

---

## D.7. Bảng điều khiển cá nhân — Việc của tôi (`partitionMyWorkTasks`, `evaluateMyWorkAttention`, `compareTasksForMyWork`)

### 1. Phân tách Việc cá nhân vs Việc chung (`partitionMyWorkTasks`)
- Chỉ lấy công việc đang hoạt động (`archivedAt === null`, không phải bản ghi test).
- **`directTasks` (Việc được giao trực tiếp)**: `task.assigneeUids.includes(currentUser.uid)`.
- **`groupTasks` (Việc chung của nhóm)**: `!task.assigneeUids.includes(currentUser.uid)` VÀ `task.assignees` có nhãn tập thể (`'Nhóm'`).
- **Quy tắc bất biến**: 4 chỉ số KPI đầu màn `Việc của tôi` (`Đang làm`, `Chờ duyệt`, `Tạm dừng`, `Cần chú ý`) **CHỈ tính trên `directTasks`**, không bao giờ gộp `groupTasks` để tránh phồng số liệu cá nhân.

### 2. Đánh giá tín hiệu Cần chú ý (`evaluateMyWorkAttention`)
Một công việc cá nhân được gắn cờ chú ý dựa trên các tín hiệu thực tế (chống ồn cảnh báo theo V2.3):
- `isOverdue`: `isTaskOverdue(task)` (mức nghiêm trọng cao nhất).
- `isMissingStatus`: `task.status === null`.
- `isMissingNextStep`: `task.status === 'Đang làm' && !trim(task.nextStep)`.
- `isPendingApproval`: `task.status === 'Chờ duyệt'`.
- `hasDataReview`: `getTaskDataReviewSummary(task).dataFlags.length > 0`.
- `needsAttention` (đếm vào KPI `Cần chú ý`): `isOverdue || isMissingStatus || isMissingNextStep || hasDataReview`.
- **Quy tắc thẩm mỹ V2.3**: `isMissingNextStep` **CHỈ** hiển thị chip nhỏ tại vùng Bước tiếp theo, **không** nhuộm vàng nền cả thẻ công việc.

### 3. Thứ tự sắp xếp tất định (`compareTasksForMyWork`)
Khi ở chế độ mặc định `'priority'`, xếp theo thứ tự ưu tiên từ cao xuống thấp:
1. Quá hạn (`isOverdue` = true) lên đầu tiên.
2. `status === null` (Thiếu trạng thái).
3. `status === 'Chờ duyệt'`.
4. `status === 'Đang làm'` (ưu tiên việc có `dueDate` gần hơn trước).
5. `status === 'Tạm dừng'`.
6. `status === 'Chưa bắt đầu'`.
7. `status === 'Hoàn thành'` xuống cuối cùng.
- Tie-breaker: `dueDate` tăng dần (`null` xuống sau) → `sortOrder` tăng dần → `displayCode` tự nhiên (`localeCompare(..., { numeric: true })`).

---

## D.8. Thống kê Tổng quan & Watchlist chống trùng (`computeOverviewStats`, `buildOverviewWatchlist`)

### 1. Bộ chỉ số Tổng quan (`computeOverviewStats`)
Chỉ tính trên tập công việc hoạt động (`activeTasks = tasks.filter(t => !t.archivedAt && !isTestRecord)`):
- `totalTasks`: tổng số `activeTasks`.
- `parentCount` / `childCount`: số việc cha / việc con.
- `statusCounts`: đầy đủ 5 trạng thái (`inProgress`, `pendingApproval`, `paused`, `completed`, `notStarted`) + `missingStatus` (`status === null`).
- `overdueCount`: số việc `isTaskOverdue(t) === true`.
- `needsReviewCount`: số việc `getTaskDataReviewSummary(t).hasAnyReviewIssue === true`.
- `overallProgressPercent`: `totalTasks === 0 ? 0 : Math.round((completed / totalTasks) * 100)`.
- `overlapOverdueAndPendingCount`: số việc **vừa quá hạn vừa `Chờ duyệt`** (dùng để hiển thị chú thích minh bạch cho người điều hành).

### 2. Watchlist chống đếm trùng & chuẩn RBAC (`buildOverviewWatchlist`)
`[Quyết định thiết kế]`: Tránh sai lầm hiển thị 1 công việc 2 lần (một lần ở mục Quá hạn, một lần ở mục Chờ duyệt).

- **Điều kiện vào Watchlist**: `isOverdue || task.status === 'Chờ duyệt'`.
- **Mỗi công việc xuất hiện ĐÚNG 1 LẦN** kèm mảng `reasons`:
  - Nếu vừa quá hạn vừa Chờ duyệt → `reasons = ['overdue', 'pending_approval']`, xếp ưu tiên **hạng 1**.
  - Nếu chỉ quá hạn → `reasons = ['overdue']`, xếp ưu tiên **hạng 2**.
  - Nếu chỉ Chờ duyệt → `reasons = ['pending_approval']`, xếp ưu tiên **hạng 3**.
- **Nhãn duyệt an toàn theo RBAC**:
  - Nếu `task.status === 'Chờ duyệt'` và `canUserApproveTask(currentUser, task) === true` → `canCurrentUserApprove = true`, nhãn hành động là **`Cần bạn duyệt`**.
  - Nếu `task.status === 'Chờ duyệt'` nhưng `canUserApproveTask(currentUser, task) === false` (Member thường hoặc Viewer) → `canCurrentUserApprove = false`, nhãn trung tính là **`Đang chờ duyệt`** (không đánh lừa người dùng rằng họ có quyền bấm duyệt).

**Ví dụ I/O giả lập**:
- Có 2 việc: Task A (`status = 'Chờ duyệt'`, `dueDate = '2026-06-01'`, hôm nay `'2026-06-15'`) và Task B (`status = 'Chờ duyệt'`, `dueDate = '2026-07-01'`).
- Output:
  - `overdueCount = 1`, `statusCounts.pendingApproval = 2`, `overlapOverdueAndPendingCount = 1`.
  - `watchlist.length = 2` (KHÔNG phải 3!).
  - Phần tử 1 = Task A (`reasons: ['overdue', 'pending_approval']`); Phần tử 2 = Task B (`reasons: ['pending_approval']`).
  - Với Admin: cả 2 mang nhãn `'Cần bạn duyệt'`; với Member thường: cả 2 mang nhãn `'Đang chờ duyệt'`.

---

## D.9. Điều hướng Cha–Con thông minh (`summarizeChildAttention`, `resolveParentExpandedState`)

### 1. Tóm tắt cảnh báo việc con khi thẻ cha đang thu gọn (`summarizeChildAttention`)
Khi một việc cha đang ở trạng thái thu gọn, hệ thống tính 3 bộ đếm từ tập con đang hoạt động:
- `overdueCount`: số con quá hạn.
- `pendingApprovalCount`: số con `Chờ duyệt`.
- `dataReviewCount`: số con có `hasAnyReviewIssue` (thiếu trạng thái hoặc có `reviewFlags`).
- **Quy tắc hiển thị UI**: Trên thẻ cha thu gọn chỉ hiển thị **tối đa 2 tín hiệu quan trọng nhất** theo thứ tự ưu tiên: `Quá hạn` → `Chờ duyệt` → `Cần rà soát`, để giữ thẻ gọn sạch.

### 2. Quy tắc ưu tiên Xổ/Thu gọn khi đang lọc (`resolveParentExpandedState`)
```ts
// Khi người dùng bật bộ lọc / tìm kiếm khiến có việc con khớp điều kiện:
// Mặc định tự động xổ cha chứa việc con khớp, NHƯNG tôn trọng thao tác bấm tay của người dùng (manualOverrides).
function resolveParentExpandedState(parentId, { hasActiveFilter, hasMatchingChildren, expandedIds, filterCollapsedOverrides }): boolean {
  if (hasActiveFilter && hasMatchingChildren) {
    return !filterCollapsedOverrides.has(parentId);
  }
  return expandedIds.has(parentId);
}
```
> `[Quyết định thiết kế]`: Tránh lỗi UX phổ biến khi bộ lọc "khóa cứng" trạng thái mở khiến người dùng bấm thu gọn một nhóm nhưng không thu gọn được.

---

## D.10. Quản lý Tài liệu Tham khảo vs Kết quả & Trung tâm Tài liệu

### 1. Tách nhóm nghiêm ngặt & Giới hạn
- Mỗi công việc có 2 mảng tách biệt hoàn toàn: `referenceLinks` (Tham khảo / Đầu vào) và `resultLinks` (Kết quả / Đầu ra).
- Giới hạn an toàn: `MAX_LINKS_PER_GROUP = 20` liên kết cho mỗi nhóm trên 1 công việc.

### 2. Kiểm tra URL & Chuẩn hóa so sánh trùng lặp
- **`validateHttpUrl(rawUrl)`**:
  - Trim khoảng trắng; chỉ chấp nhận giao thức `http:` hoặc `https:` (chặn `javascript:`, `data:`, `file:` — chống XSS).
  - Cho phép lưu liên kết thiếu URL (`url = null`, `needsUrlExtraction = true`) khi cần ghi nhận tên tài liệu trước.
- **`normalizeLinkUrlForComparison(url)`**:
  - Lowercase host, loại bỏ dấu `/` thừa ở cuối path, loại bỏ query tracking phổ biến (`utm_*`), giữ nguyên các tham số định danh tài liệu (như `id=` của Drive).
- **`hasDuplicateUrlInGroup(links, candidateUrl, excludeLinkId)`**:
  - Nếu trùng URL trong cùng nhóm → **cảnh báo mềm** cho người dùng biết, **không chặn lưu** trừ trường hợp URL sai định dạng.

### 3. Phát hiện tên tài liệu chung chung (`isGenericDocumentLabel`)
- Các nhãn mờ nghĩa như `"link"`, `"tài liệu"`, `"file"`, `"drive"`, `"doc"`, `"xem tại đây"`, `"url"` (hoặc trùng đúng chuỗi URL) bị gắn cờ `isGenericLabel = true` trong Trung tâm Tài liệu để nhắc người dùng đặt tên rõ nghĩa.
- **`getDocumentSourceLabel(url)`**: Tự nhận diện nguồn hiển thị (`Google Docs`, `Google Sheets`, `Google Slides`, `Google Drive`, `Notion`, `PDF`, `Figma`, hoặc hostname rút gọn).

### 4. Tổng hợp Trung tâm Tài liệu (`buildProjectDocumentEntries`)
- Duyệt toàn bộ công việc **chưa lưu trữ** và **không phải test record** → trải phẳng `referenceLinks` và `resultLinks` thành danh sách `ProjectDocumentEntry`.
- Tính `duplicateUrlCount` xuyên suốt toàn dự án (phát hiện 1 URL xuất hiện trên nhiều task hoặc trùng nhóm).
- Phân loại `needsReview = (!entry.hasValidUrl || entry.isGenericLabel || entry.needsUrlExtraction)` để phục vụ chip lọc `Cần rà soát`.
- Các hàm tạo patch bất biến (`buildTaskLinkAddPatch`, `buildTaskLinkUpdatePatch`, `buildTaskLinkRemovePatch`) hỗ trợ cả thao tác **chuyển 1 tài liệu từ Tham khảo sang Kết quả (và ngược lại)** mà vẫn giữ nguyên `id` và metadata.

---

## D.11. Tính nguyên tử (Atomicity), Kiểm soát Xung đột Phiên bản & Bảo toàn Bản nháp

### 1. Mọi ghi dữ liệu đều nguyên tử cùng `activityLogs`
| Thao tác | Cơ chế nguyên tử nguồn | Payload `activityLogs` đi kèm |
| :--- | :--- | :--- |
| Tạo công việc | `writeBatch` (`tasks/{id}` + `activityLogs/{logId}`) | `action: 'create'` |
| Cập nhật công việc | `runTransaction` (đọc `tasks/{id}` → check `version` → update `version + 1` → tạo `activityLogs/{logId}`) | `'approve'` nếu đổi sang `Hoàn thành`; `'status_change'` nếu đổi trạng thái; ngược lại `'update'` |
| Lưu trữ / Khôi phục | `runTransaction` (check `version` → cập nhật `archivedAt/archivedBy` + `version + 1` → tạo `activityLogs`) | `'archive'` hoặc `'restore'` |
| Thêm góp ý | `writeBatch` (`comments/{cmtId}` + `activityLogs/{cmtId}` dùng chung ID) | `action: 'comment'`, tóm tắt nội dung cắt gọn |

### 2. Xử lý xung đột phiên bản (`CONFLICT:`) & Bảo toàn bản nháp
```text
1. Client mở Drawer / Inline Edit -> ghi nhớ expectedVersion = task.version (VD: v3).
2. Trong lúc người A đang sửa, người B lưu thay đổi -> DB nâng lên v4.
3. Người A bấm Lưu -> Transaction đọc DB thấy currentVersion (4) !== expectedVersion (3).
4. Transaction ném lỗi chuẩn hóa: "CONFLICT:<currentVersion>:<updatedBy>".
5. UI bắt lỗi CONFLICT:
   - TUYỆT ĐỐI KHÔNG reset hay xóa các trường người A đang nhập (bảo toàn 100% draft).
   - Hiển thị banner cảnh báo xung đột ngay trong drawer/modal kèm nút "Tải bản mới nhất (v4)".
   - Nếu là lỗi mạng / lỗi quyền -> giữ nguyên draft và hiện thông báo lỗi rõ ràng để thử lại.
```

---

## D.12. Xuất dữ liệu (CSV & JSON) `[Hiện trạng mã nguồn]`

- **Xuất CSV (`exportTasksToCSV`)**:
  - Bắt đầu bằng UTF-8 BOM (`\uFEFF`) để Excel mở đúng tiếng Việt có dấu.
  - Chỉ xuất công việc hoạt động (loại bỏ `archivedAt !== null` và bản ghi test).
  - Các cột: Mã, Loại (Việc chính / Việc con), Mã việc cha, Tên công việc, Hạng mục (đã kế thừa), Người thực hiện (đã phân giải theo tên chính thức), Trạng thái (hiển thị `"Thiếu trạng thái"` nếu `null`), Bước tiếp theo, Hạn hoàn thành, Tài liệu tham khảo (URLs), Tài liệu kết quả (URLs), Ghi chú, Cờ rà soát, Cập nhật lần cuối.
  - Chống CSV Injection (`=`, `+`, `-`, `@` ở đầu ô nên được escape/prefix an toàn khi tái triển khai `[Đề xuất tái triển khai]`).
- **Xuất JSON (chỉ Admin)**: Xuất bản chụp đầy đủ `categories` và `tasks` phục vụ sao lưu định kỳ.
