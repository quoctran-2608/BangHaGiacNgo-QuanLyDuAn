# `tbhgn-notifier-worker` — TBHGN Phase 2 (Lunar Reminder Service)

Cloudflare Worker độc lập cho tính năng **tự động nhắc sáng ngày 14 & 28 âm lịch** của dự án TBHGN.

- **Cô lập hoàn toàn** khỏi Worker hiện hữu `zoom-su-phu-giang` (chỉ dùng chung Bot qua API `sendMessage`, tuyệt đối không gọi `setWebhook`, `deleteWebhook` hay `getUpdates`).
- **Hoạt động độc lập** với phiên đăng nhập Firebase, trình duyệt, App TBHGN, Express backend, VPS và MCP Server.
- **Tái sử dụng trực tiếp** lõi lịch âm Việt Nam `../../shared/lunarCalendar.ts` (không nhân bản thuật toán, không kéo theo React/Express/Firebase).

## Cấu trúc mã nguồn

- `wrangler.toml` — Cấu hình Worker, Cron Trigger `0 0-5 * * *` (6 lượt/ngày theo UTC `00:00–05:00` = `07:00, 08:00, 09:00, 10:00, 11:00, 12:00` giờ Việt Nam), SQLite-backed Durable Object (`LunarReminderCoordinator`, migration `v1` với `new_sqlite_classes`), biến mặc định không nhạy cảm (`LUNAR_REMINDER_ENABLED="false"`, `LUNAR_REMINDER_HOUR="7"`, `ADMIN_TEST_SEND_ENABLED="false"`).
- `package.json` & `package-lock.json` — Bộ dependencies & lockfile riêng của Worker (`wrangler`, `typescript`, `@cloudflare/workers-types`), tách biệt hoàn toàn với `package.json`/`package-lock.json` gốc của App TBHGN.
- `src/cfTypes.ts` — Kiểu runtime Cloudflare Workers và bộ phân tích cấu hình an toàn.
- `src/scheduler.ts` — Đánh giá lịch nhắc theo **thời gian thực thi thực tế** (`Asia/Ho_Chi_Minh`, UTC+7), cửa sổ sáng **`07:00:00–12:00:59`** (từ `12:01:00` trở đi là hết cửa sổ), định dạng thông báo & nút deep link `/?view=calendar`, và bản xem trước dry-run.
- `src/deliveryStore.ts` — SQLite-backed Durable Object (`LunarReminderCoordinator`) dùng chính thức `storage.transactionSync(...)` (không dùng `BEGIN`/`COMMIT` thô, không gọi `fetch` trong transaction), quản lý 7 trạng thái (`pending`, `sending`, `sent`, `retry_pending`, `delivery_unknown`, `failed`, `expired`), atomic claim, kiểm tra lại thời gian thực ngay trước khi gọi Telegram, khôi phục lease treo (`STALE_SENDING_LEASE_RECOVERED`), retry giới hạn cho `429`, lưu trữ 400 ngày, chống replay nonce và truy vấn trạng thái chỉ đọc `getOperationalStatus`.
- `src/adapters/telegram.ts` — Adapter chỉ gọi `sendMessage`, timeout, phân loại bảo thủ (`200 ok=true` → `sent`, `429` → `retryable_error`, `4xx`/`200 ok=false` → `permanent_error`, **HTTP `5xx`/timeout/network drop/JSON lỗi → `delivery_unknown`**, không tự retry mù quáng), và bộ lọc ẩn token/chatId/secret.
- `src/security.ts` — Xác thực chữ ký HMAC-SHA256 (Web Crypto), kiểm tra trượt thời gian ±300s, và hàm băm định danh đích gửi (không lưu `TELEGRAM_CHAT_ID` thô trong SQLite).
- `src/index.ts` — Entrypoint Worker:
  - Public read-only (tối giản, không lộ secret/chatId/DO rows): `GET /health`, `GET /preview`.
  - Admin HMAC-SHA256 + timestamp + nonce replay protection: `POST /admin/dry-run`, `POST /admin/status`, `POST /admin/test-send`.
  - Scheduled Cron handler: `controller.scheduledTime` chỉ dùng làm metadata; thời gian thực tế quyết định ngày Việt Nam, cửa sổ gửi, retry và expiration.
- `tests/worker.test.ts` — Bộ kiểm thử tự động Scheduler, Actual-Time Safety, Durable Object SQLite thật (`node:sqlite`), Telegram mock HTTP, Bảo mật HMAC và `/admin/status`.
- `tests/workerd.runtime.test.mjs` — Bộ kiểm thử Cloudflare Native Runtime (`workerd` + Miniflare v5 + `wrangler dev --test-scheduled`), chạy trên máy phát triển có hỗ trợ `workerd` (Linux/macOS không bị gVisor chặn `SIGILL`).

## Nguyên tắc vận hành & Giới hạn (Phase 2)

1. **Liên kết nút `📅 XEM LỊCH ÂM – DƯƠNG`:** Trỏ trực tiếp tới `https://duan.banghadengiacngo.io.vn/?view=calendar`. App TBHGN chỉ chấp nhận giá trị allowlist `?view=calendar`, bảo toàn route qua quá trình đăng nhập Google và tuyệt đối không bypass `AuthGate` hay mở rộng RBAC.
2. **Ranh giới cửa sổ gửi (Asia/Ho_Chi_Minh):** Cửa sổ mặc định từ `07:00:00` đến hết phút `12:00` (`12:00:59+07:00`). Từ `12:01:00+07:00` trở đi: mọi Cron trễ đều bị chặn (`after_send_window`), retry quá hạn chuyển sang `expired`, và không bao giờ gửi bù ngày cũ.
3. **Chính sách `delivery_unknown`:** Khi gặp timeout, rớt mạng, HTTP 5xx, phản hồi 200 lỗi JSON hoặc Worker dừng giữa trạng thái `sending`, hệ thống đánh dấu `delivery_unknown` và **không tự gửi lại** để tránh gửi trùng vào nhóm. Quản trị viên kiểm tra bằng `POST /admin/status` có chữ ký HMAC.
4. **Cloudflare Cron (6 lượt/ngày):** Chạy theo lịch `0 0-5 * * *` (UTC `00:00–05:00` = `07:00` gửi chính; `08:00–11:00` dự phòng/retry; `12:00` lượt cuối cùng trong cửa sổ sáng `Asia/Ho_Chi_Minh`). Khi Telegram trả về `HTTP 429` (`retry_pending`), hệ thống sẽ chờ lượt Cron tiếp theo (tối đa khoảng 1 giờ trong điều kiện thông thường) để gửi lại nếu `nextRetryAt` đã đến hạn và vẫn còn trong cửa sổ sáng (giới hạn tối đa 3 lần thử). Không cam kết đúng chính xác từng giây.

## Lệnh kiểm thử trên máy phát triển

```bash
# 1. Từ thư mục gốc repo: kiểm thử unit/integration (Node 22+ với node:sqlite)
TZ=UTC npx tsx --test workers/tbhgn-notifier/tests/worker.test.ts
TZ=Asia/Ho_Chi_Minh npx tsx --test workers/tbhgn-notifier/tests/worker.test.ts

# 2. Kiểm thử cài đặt, typecheck, dry-run bundle và Cloudflare native runtime (workerd)
cd workers/tbhgn-notifier
npm ci
npm run typecheck
npm run deploy:dry-run
npm run test:runtime

# 3. Chạy thử local server có hỗ trợ /__scheduled
npx wrangler dev --test-scheduled
```

Xem quy trình 13 bước triển khai Cloudflare, staging Telegram, kiểm tra trạng thái HMAC, kích hoạt production, tạm dừng và rollback tại `docs/NOTIFICATION_LUNAR_V1_SETUP.md`.
