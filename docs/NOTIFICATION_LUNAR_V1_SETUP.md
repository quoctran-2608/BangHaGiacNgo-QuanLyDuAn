# Hướng dẫn Cài đặt & Vận hành — TBHGN Notification & Lunar Calendar V1.0 (Phase 1 & Phase 2)

> **Phạm vi tài liệu:** Tài liệu này hướng dẫn cài đặt, kiểm thử staging, kích hoạt production, tạm dừng và rollback cho **Phase 2 — Cloudflare Worker Lunar Reminder (`tbhgn-notifier-worker`)**, cùng tài liệu nguồn tham chiếu & attribution cho lõi lịch âm Việt Nam (`shared/lunarCalendar.ts`).  
> **Chưa triển khai trong tài liệu này:** Task Notification Outbox (Phase 3), Bình chọn/Poll (Phase 4) và Zoom API Integration (Phase 5).

---

## 1. Nguồn tham chiếu, Attribution & Phạm vi kiểm chứng Lịch Âm Việt Nam

- **Tệp dùng chung (App TBHGN + Worker):** `shared/lunarCalendar.ts`
- **Cơ sở thiên văn học:** Jean Meeus, *Astronomical Algorithms* (1998, Willmann-Bell) — tính thời điểm Sóc (New Moon) và kinh độ hoàng đạo Mặt Trời (Trung khí / Đông chí).
- **Thuật toán lịch âm Việt Nam (UTC+7, kinh tuyến 105° Đông):** Kế thừa và chuyển thể sang TypeScript thuần từ thuật toán **Âm lịch Việt Nam của TS. Hồ Ngọc Đức** (2004, `https://www.informatik.uni-leipzig.de/~duc/amlich/`).
- **Điều kiện sử dụng:** Sử dụng cho mục đích cộng đồng, quản lý dự án phi thương mại trong nội bộ TBHGN và ghi nhận đầy đủ nguồn gốc tác giả trong mã nguồn lẫn tài liệu.
- **Phạm vi năm tính toán và giới hạn kiểm chứng:**
  - Hàm tính toán cho phép đầu vào từ năm `1900` đến `2100`.
  - Bộ kiểm thử tự động hiện tại (`shared/lunarCalendar.test.ts`) đã đối chiếu độc lập **48 mốc lịch Việt Nam (1985–2035)** (gồm các năm nhuận `2025`, `2028`, `2031`, `2033`, các mốc lệch múi giờ Việt Nam UTC+7 so với Trung Quốc UTC+8 như `1985`, `2006`, `2007`, `2030`) và kiểm tra quy đổi hai chiều từng ngày giai đoạn `2025–2028` và `2033–2034`.
  - **Không tuyên bố độ chính xác thiên văn tuyệt đối cho toàn bộ 201 năm (1900–2100)** khi chưa đối chiếu bổ sung sai số Delta-T dài hạn ở các thập kỷ xa hơn.

---

## 2. Tổng quan Kiến trúc Phase 2 (`tbhgn-notifier-worker`)

- **Worker riêng biệt:** `tbhgn-notifier-worker` (đặt tại `workers/tbhgn-notifier/`), tách biệt hoàn toàn với Worker đang vận hành `zoom-su-phu-giang`.
- **Độc lập hoàn toàn với hạ tầng App:** Không phụ thuộc Firebase Auth, trình duyệt, Express backend, VPS hay MCP Server.
- **Thành phần trên Cloudflare:**
  1. **Cron Trigger (`*/5 * * * *`):** Kích hoạt 5 phút/lần theo UTC; mã nguồn tự quy đổi chính xác sang ngày/giờ `Asia/Ho_Chi_Minh` (UTC+7).
  2. **SQLite-backed Durable Object (`LunarReminderCoordinator`):** Lưu trạng thái giao nhận bền vững trong bảng `lunar_deliveries` và bảng `hmac_nonces` (chống replay).
  3. **Telegram Adapter (`sendMessage` only):** Gửi tin vào nhóm bằng Bot hiện có; tuyệt đối không gọi `setWebhook`, `deleteWebhook`, `getUpdates`.
- **Hạn chế liên kết Calendar:** Do App TBHGN Phase 1 điều hướng Lịch bằng React state (`AppRoute`) chưa có deep link URL trực tiếp, nút `📅 XEM LỊCH ÂM – DƯƠNG` trỏ về URL gốc hợp lệ `TBHGN_APP_URL` (`https://duan.banghadengiacngo.io.vn`).

---

## 3. Biến môi trường & Secrets (KHÔNG lưu giá trị thật trong Git)

### 3.1. Biến cấu hình không nhạy cảm (`[vars]` trong `workers/tbhgn-notifier/wrangler.toml`)

| Biến | Giá trị mặc định | Ý nghĩa |
|---|---|---|
| `SERVICE_NAME` | `tbhgn-notifier-worker` | Tên dịch vụ trả về ở `/health` |
| `SERVICE_VERSION` | `2.0.0-phase2` | Phiên bản Worker |
| `LUNAR_REMINDER_ENABLED` | `false` | Công tắc bật/tắt gửi tự động (mặc định **TẮT**) |
| `LUNAR_REMINDER_HOUR` | `6` | Giờ bắt đầu gửi theo `Asia/Ho_Chi_Minh` |
| `LUNAR_REMINDER_MINUTE` | `0` | Phút bắt đầu gửi theo `Asia/Ho_Chi_Minh` |
| `LUNAR_REMINDER_WINDOW_END_HOUR` | `12` | Giờ kết thúc cửa sổ gửi bù buổi sáng |
| `LUNAR_REMINDER_WINDOW_END_MINUTE` | `0` | Phút kết thúc cửa sổ gửi bù buổi sáng |
| `LUNAR_REMINDER_INCLUDE_LEAP_MONTHS` | `true` | Có nhắc ngày 14 & 28 của tháng nhuận hay không |
| `LUNAR_REMINDER_RETENTION_DAYS` | `400` | Số ngày lưu bản ghi SQLite trước khi dọn cũ (> 1 năm âm lịch + tháng nhuận) |
| `TBHGN_APP_URL` | `https://duan.banghadengiacngo.io.vn` | URL gốc hợp lệ gắn vào nút Xem Lịch |
| `ADMIN_TEST_SEND_ENABLED` | `false` | Bật/tắt endpoint `POST /admin/test-send` (mặc định **TẮT**) |

### 3.2. Cloudflare Secrets (CHỈ nạp bằng `wrangler secret put`)

| Secret | Bắt buộc | Ghi chú |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Bắt buộc khi gửi tin | Token của Bot hiện hữu (KHÔNG sửa webhook của Bot) |
| `TELEGRAM_CHAT_ID` | Bắt buộc khi gửi tin | Chat ID nhóm staging khi test, sau đó đổi sang nhóm chính thức khi nghiệm thu |
| `TELEGRAM_THREAD_ID` | Tùy chọn | ID chủ đề (Forum Topic) nếu nhóm Telegram bật Topics |
| `ADMIN_HMAC_SECRET` | Tùy chọn (khuyến nghị >= 32 ký tự ngẫu nhiên) | Khóa ký HMAC-SHA256 cho `POST /admin/dry-run` và `POST /admin/test-send` |

---

## 4. Hướng dẫn tạo Worker, Durable Object Binding & Secrets trên Cloudflare

Thực hiện trên máy phát triển (ví dụ `/home/quoc/GIACNGO/app`) sau khi đã pull mã nguồn Phase 2:

```bash
cd workers/tbhgn-notifier
npm install

# 1. Đăng nhập tài khoản Cloudflare
npx wrangler login

# 2. Kiểm tra type & dry-run bundle (không deploy lên mạng)
npm run typecheck
npm run deploy:dry-run

# 3. Kiểm thử runtime Cloudflare Workers + SQLite Durable Object cục bộ
npx wrangler dev --test-scheduled
```

Trong cửa sổ terminal thứ 2 khi `wrangler dev --test-scheduled` đang chạy (mặc định cổng `8787`):

```bash
# Kiểm tra /health (không lộ secret)
curl -s http://127.0.0.1:8787/health | jq .

# Kiểm tra /preview cho ngày 14 tháng 6 nhuận 2025
curl -s "http://127.0.0.1:8787/preview?date=2025-08-07&count=6" | jq .

# Kích hoạt thủ công sự kiện Cron cục bộ (khi LUNAR_REMINDER_ENABLED=false sẽ trả về skipped)
curl -s "http://127.0.0.1:8787/__scheduled?cron=*/5+*+*+*+*"
```

Khi đã sẵn sàng tạo Worker mới trên Cloudflare (lưu ý: `LUNAR_REMINDER_ENABLED` vẫn đang là `"false"` nên chưa gửi tin tự động):

```bash
# 4. Deploy lần đầu (Cloudflare tự áp migration v1 tạo SQLite Durable Object `LunarReminderCoordinator`)
npx wrangler deploy

# 5. Nạp Secrets (KHÔNG lưu vào file hay Git)
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
# Tùy chọn nếu dùng Forum Topic:
# npx wrangler secret put TELEGRAM_THREAD_ID
# Tùy chọn tạo khóa HMAC mạnh (tối thiểu 32 ký tự hex):
# openssl rand -hex 32  (dùng output để nạp vào lệnh dưới)
npx wrangler secret put ADMIN_HMAC_SECRET
```

---

## 5. Hướng dẫn kiểm thử bằng nhóm Telegram Staging

1. Tạo một **nhóm Telegram thử nghiệm (staging)** riêng, thêm Bot hiện có vào nhóm và lấy `chat_id` của nhóm staging (chỉ lấy bằng nhóm thử nghiệm, **không thay đổi webhook của Bot**).
2. Nạp `TELEGRAM_CHAT_ID` bằng ID của **nhóm staging** qua `npx wrangler secret put TELEGRAM_CHAT_ID`.
3. Tạm bật `ADMIN_TEST_SEND_ENABLED = "true"` trên bản staging (hoặc dùng `wrangler.toml` môi trường staging) và deploy lại.
4. Gọi `POST /admin/test-send` kèm chữ ký HMAC-SHA256 hợp lệ (`X-TBHGN-Timestamp`, `X-TBHGN-Nonce`, `X-TBHGN-Signature`):
   - Xác nhận tin nhắn `[KIỂM THỬ] THÔNG BÁO NHẮC LỊCH ÂM` hiển thị đúng định dạng tiếng Việt, ngày dương/âm, và nút `📅 XEM LỊCH ÂM – DƯƠNG` mở đúng `https://duan.banghadengiacngo.io.vn`.
   - Thử gọi lại **cùng nonce** lần thứ 2 → xác nhận nhận `409 NONCE_REPLAYED`.
   - Thử truyền `{ "chatId": "..." }` → xác nhận nhận `400 FORBIDDEN_OVERRIDE_FIELD`.
5. Xác nhận Worker `zoom-su-phu-giang` vẫn nhận lệnh/webhook bình thường, không bị ảnh hưởng.
6. Đặt lại `ADMIN_TEST_SEND_ENABLED = "false"` sau khi kiểm thử staging hoàn tất.

---

## 6. Hướng dẫn kích hoạt Production sau khi nghiệm thu

Chỉ thực hiện sau khi AI kiến trúc sư nghiệm thu kết quả staging:

1. Cập nhật secret `TELEGRAM_CHAT_ID` sang Chat ID của nhóm chính thức **BĂNG HÀ đến GIÁC NGỘ**:
   ```bash
   npx wrangler secret put TELEGRAM_CHAT_ID
   ```
2. Đảm bảo `ADMIN_TEST_SEND_ENABLED = "false"` và `LUNAR_REMINDER_ENABLED = "true"` trong `workers/tbhgn-notifier/wrangler.toml`.
3. Deploy Worker:
   ```bash
   npx wrangler deploy
   ```
4. Kiểm tra lại:
   ```bash
   curl -s https://<your-worker-subdomain>.workers.dev/health
   # Kỳ vọng: ok=true, schedulerConfigured=true, enabled=true, timezone="Asia/Ho_Chi_Minh"
   ```

---

## 7. Hướng dẫn Tạm dừng lịch nhắc & Rollback Worker

### Tạm dừng khẩn cấp (không xóa dữ liệu Durable Object)
- Đổi `LUNAR_REMINDER_ENABLED = "false"` trong `wrangler.toml` (hoặc trên Cloudflare Dashboard → Worker `tbhgn-notifier-worker` → Settings → Variables and Secrets) và chạy `npx wrangler deploy` (hoặc Save trên Dashboard).
- Cron vẫn có thể chạy nhưng sẽ bỏ qua ngay ở bước đầu (`reason: "disabled"`), toàn bộ trạng thái `sent` trong SQLite Durable Object vẫn được giữ nguyên.

### Rollback phiên bản Worker
```bash
# Xem lịch sử bản triển khai gần nhất
npx wrangler deployments list

# Quay về phiên bản trước đó (không xóa SQLite Durable Object)
npx wrangler rollback
```

> **Lưu ý về xử lý `delivery_unknown`:** Nếu có sự cố mạng/timeout làm bản ghi chuyển sang trạng thái `delivery_unknown`, hệ thống **chủ động không tự gửi lại** để tránh gửi trùng vào nhóm. Quản trị viên chỉ cần kiểm tra trực tiếp nhóm Telegram sáng hôm đó; nếu chưa thấy tin có thể nhắc thủ công 1 lần mà không cần can thiệp database.

---

## 8. Chi phí dự kiến & Giới hạn Cloudflare Workers Free Plan cần đối chiếu

Với quy mô 1 Cron Trigger `*/5 * * * *` (= **288 lượt/ngày**, ~8.640 lượt/tháng) và chỉ gọi Durable Object vào buổi sáng 2 ngày/tháng (ngày 14 và 28 âm lịch):

- **Workers Requests:** ~8.640 req/tháng (hạn mức Free Plan tham chiếu: ~100.000 req/ngày — sử dụng < 0,3%).
- **SQLite-backed Durable Objects (Free Plan):** Chỉ ~144 lượt gọi DO/tháng (vào 2 buổi sáng 14 & 28 âm lịch, mỗi buổi sáng 06:00–12:00 khoảng 72 tick) và ~24–26 bản ghi/năm (< 100 KB dung lượng SQLite).
- **Cần tự đối chiếu trên Cloudflare Dashboard trước khi kích hoạt production:**
  - Số lượng Cron Triggers còn trống trên tài khoản Cloudflare hiện tại (Free Plan giới hạn tổng số Cron Triggers trên toàn tài khoản — cần kiểm tra xem `zoom-su-phu-giang` và các Worker khác đang dùng bao nhiêu).
  - Xác nhận tài khoản Cloudflare hiện hỗ trợ `new_sqlite_classes` trên Workers Free Plan (theo chính sách Cloudflare 2025+, SQLite-backed Durable Objects khả dụng trên Free Plan với hạn mức miễn phí hằng ngày; nếu tài khoản chưa bật quyền Durable Objects sẽ cần kích hoạt trong mục Workers & Pages).
  - Dự kiến chi phí phát sinh: **$0/tháng** trong phạm vi hạn mức Free Plan.
