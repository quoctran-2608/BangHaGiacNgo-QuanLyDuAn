# `tbhgn-notifier-worker` — TBHGN Phase 2 (Lunar Reminder Service)

Cloudflare Worker độc lập cho tính năng **tự động nhắc sáng ngày 14 & 28 âm lịch** của dự án TBHGN.

- **Cô lập hoàn toàn** khỏi Worker hiện hữu `zoom-su-phu-giang` (chỉ dùng chung Bot qua API `sendMessage`, tuyệt đối không gọi `setWebhook`, `deleteWebhook` hay `getUpdates`).
- **Hoạt động độc lập** với phiên đăng nhập Firebase, trình duyệt, App TBHGN, Express backend, VPS và MCP Server.
- **Tái sử dụng trực tiếp** lõi lịch âm Việt Nam `../../shared/lunarCalendar.ts` (không nhân bản thuật toán, không kéo theo React/Express/Firebase).

## Cấu trúc mã nguồn

- `wrangler.toml` — Cấu hình Worker, Cron Trigger `*/5 * * * *`, SQLite-backed Durable Object (`LunarReminderCoordinator`), biến mặc định không nhạy cảm (`LUNAR_REMINDER_ENABLED="false"`).
- `src/cfTypes.ts` — Kiểu runtime Cloudflare Workers và bộ phân tích cấu hình an toàn.
- `src/scheduler.ts` — Đánh giá lịch nhắc theo giờ Việt Nam (`Asia/Ho_Chi_Minh`, UTC+7), cửa sổ sáng `06:00–12:00`, định dạng thông báo & bản xem trước dry-run.
- `src/deliveryStore.ts` — SQLite-backed Durable Object (`LunarReminderCoordinator`) quản lý 7 trạng thái giao nhận (`pending`, `sending`, `sent`, `retry_pending`, `delivery_unknown`, `failed`, `expired`), atomic claim, khôi phục sự cố, retry giới hạn, chính sách lưu trữ 400 ngày và lưu nonce chống replay.
- `src/adapters/telegram.ts` — Adapter chỉ gọi `sendMessage`, timeout, phân loại lỗi 429/401/403/5xx/`delivery_unknown` và tự động ẩn bí mật token.
- `src/security.ts` — Xác thực chữ ký HMAC-SHA256 (Web Crypto), kiểm tra trượt thời gian ±300s, và hàm băm định danh đích gửi (không lưu `TELEGRAM_CHAT_ID` thô trong SQLite).
- `src/index.ts` — Entrypoint Worker (`GET /health`, `GET /preview`, `POST /admin/dry-run`, `POST /admin/test-send`, `scheduled`).
- `tests/` — Bộ kiểm thử tự động Scheduler, Durable Object SQLite thật (`node:sqlite`), Telegram mock HTTP và Bảo mật HMAC.

## Giới hạn cần biết (Phase 2)

1. **Liên kết nút `📅 XEM LỊCH ÂM – DƯƠNG`:** Ứng dụng TBHGN Phase 1 điều hướng Lịch bằng React state (`AppRoute`) và chưa có URL deep link riêng. Do đó nút trỏ về URL gốc hợp lệ `TBHGN_APP_URL` (`https://duan.banghadengiacngo.io.vn`).
2. **Đảm bảo gửi tin:** Durable Object chống gửi trùng đồng thời bằng atomic claim trên SQLite. Nếu Telegram đã nhận tin nhưng mạng rớt/timeout hoặc Worker dừng trước khi ghi `sent`, bản ghi chuyển sang `delivery_unknown` để kiểm tra thủ công (không cam kết exactly-once tuyệt đối, không retry mù quáng gây spam).
3. **Cloudflare Cron:** Chạy mỗi 5 phút (`*/5 * * * *`) theo UTC và đánh giá theo `Asia/Ho_Chi_Minh`. Không cam kết đúng chính xác từng giây; cho phép gửi bù trong cửa sổ buổi sáng (`06:00–12:00` giờ VN) cùng ngày và không gửi bù sang ngày khác.

## Lệnh kiểm thử trên máy phát triển

```bash
# 1. Từ thư mục gốc repo: chạy toàn bộ unit/integration tests (Node 22+ với node:sqlite)
npx tsx --test workers/tbhgn-notifier/tests/worker.test.ts

# 2. Kiểm tra bundle Worker (chỉ gồm Worker + shared/lunarCalendar.ts)
npx esbuild workers/tbhgn-notifier/src/index.ts --bundle --format=esm --platform=neutral --target=es2022 --outfile=/tmp/tbhgn-notifier.mjs

# 3. Kiểm thử runtime Cloudflare Workers cục bộ (trên máy đã cài Wrangler)
cd workers/tbhgn-notifier
npm install
npm run typecheck
npm run deploy:dry-run
npm run dev -- --test-scheduled
```

Xem hướng dẫn cài đặt đầy đủ, staging Telegram, kích hoạt production và rollback tại `docs/NOTIFICATION_LUNAR_V1_SETUP.md`.
