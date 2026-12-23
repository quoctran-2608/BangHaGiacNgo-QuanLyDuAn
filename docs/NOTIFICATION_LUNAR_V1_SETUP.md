# Hướng dẫn Cài đặt & Vận hành — TBHGN Notification & Lunar Calendar V1.0 (Phase 1 & Phase 2)

> **Phạm vi tài liệu:** Hướng dẫn đầy đủ (13 bước vận hành) cho **Phase 2 — Cloudflare Worker Lunar Reminder (`tbhgn-notifier-worker`)** sau vòng **Phase 2 Final Acceptance**, cùng tài liệu nguồn tham chiếu & attribution cho lõi lịch âm Việt Nam (`shared/lunarCalendar.ts`).  
> **Chưa triển khai trong tài liệu này:** Task Notification Outbox (Phase 3), Bình chọn/Poll (Phase 4) và Zoom API Integration (Phase 5).

---

## 1. Nguồn tham chiếu, Attribution & Phạm vi kiểm chứng Lịch Âm Việt Nam

- **Tệp dùng chung (App TBHGN + Worker):** `shared/lunarCalendar.ts`
- **Cơ sở thiên văn học:** Jean Meeus, *Astronomical Algorithms* (1998, Willmann-Bell) — tính thời điểm Sóc (New Moon) và kinh độ hoàng đạo Mặt Trời (Trung khí / Đông chí).
- **Thuật toán lịch âm Việt Nam (UTC+7, kinh tuyến 105° Đông):** Kế thừa và chuyển thể sang TypeScript thuần từ thuật toán **Âm lịch Việt Nam của TS. Hồ Ngọc Đức** (2004, `https://www.informatik.uni-leipzig.de/~duc/amlich/`).
- **Điều kiện sử dụng:** Sử dụng cho mục đích cộng đồng, quản lý dự án phi thương mại trong nội bộ TBHGN và ghi nhận đầy đủ nguồn gốc tác giả trong mã nguồn lẫn tài liệu.
- **Phạm vi năm tính toán và giới hạn kiểm chứng:**
  - Hàm tính toán cho phép đầu vào từ năm `1900` đến `2100`.
  - Bộ kiểm thử tự động (`shared/lunarCalendar.test.ts`) đã đối chiếu độc lập **48 mốc lịch Việt Nam (1985–2035)** (gồm các năm nhuận `2025`, `2028`, `2031`, `2033`, các mốc lệch múi giờ Việt Nam UTC+7 so với Trung Quốc UTC+8 như `1985`, `2006`, `2007`, `2030`) và kiểm tra quy đổi hai chiều từng ngày giai đoạn `2025–2028` và `2033–2034`.
  - **Không tuyên bố độ chính xác thiên văn tuyệt đối cho toàn bộ 201 năm (1900–2100)** khi chưa đối chiếu bổ sung sai số Delta-T dài hạn ở các thập kỷ xa hơn.

---

## 2. Tổng quan Kiến trúc & Quy tắc An toàn Phase 2 (`tbhgn-notifier-worker`)

- **Worker riêng biệt:** `tbhgn-notifier-worker` (tại `workers/tbhgn-notifier/`), tách biệt hoàn toàn với Worker đang vận hành `zoom-su-phu-giang`.
- **Độc lập hoàn toàn với hạ tầng App:** Không phụ thuộc Firebase Auth, trình duyệt, Express backend, VPS hay MCP Server.
- **Thành phần trên Cloudflare:**
  1. **Cron Trigger (`0 0-5 * * *` — 6 lượt/ngày):** Kích hoạt 6 lượt/ngày vào các khung giờ UTC `00:00–05:00`, tương ứng giờ Việt Nam (`Asia/Ho_Chi_Minh`, UTC+7): **`07:00`** (lượt gửi chính), **`08:00`, `09:00`, `10:00`, `11:00`** (lượt dự phòng / retry), và **`12:00`** (lượt cuối trước khi đóng cửa sổ). `controller.scheduledTime` chỉ dùng làm metadata; **thời gian thực thi thực tế** quyết định ngày nghiệp vụ `Asia/Ho_Chi_Minh`, cửa sổ gửi, retry và expiration.
  2. **Ranh giới cửa sổ gửi:** Mặc định từ **`07:00:00` đến hết phút `12:00` (`12:00:59+07:00`)** trong cùng ngày 14 hoặc 28 âm lịch. Từ **`12:01:00+07:00`** trở đi: mọi Cron trễ bị chặn (`after_send_window`), mọi retry đến hạn chuyển sang `expired`, và hệ thống kiểm tra lại thời gian thực ngay trước khi gọi mạng gửi Telegram (`PRE_SEND_WINDOW_EXPIRED`). Không bao giờ gửi bù ngày cũ.
  3. **SQLite-backed Durable Object (`LunarReminderCoordinator`):** Dùng API giao dịch chính thức `storage.transactionSync(...)` (không gọi `BEGIN`/`COMMIT` thô, không gọi `fetch` trong transaction) để Atomic Claim trước khi gửi Telegram, lưu bảng `lunar_deliveries` và `hmac_nonces`.
  4. **Telegram Adapter (`sendMessage` only):** Gửi tin bằng Bot hiện có; tuyệt đối không gọi `setWebhook`, `deleteWebhook`, `getUpdates`.
     - `200` + `ok: true` + `message_id` hợp lệ → `sent`
     - `429` (rate limit từ chối trước khi gửi) → `retry_pending` (tối đa 3 lần, backoff 60s/300s/900s hoặc theo `retry_after`, giới hạn trong cửa sổ cùng ngày). Với lịch Cron mỗi giờ (`0 0-5 * * *`), lượt retry sẽ chờ đến lượt Cron kế tiếp trong buổi sáng (tối đa khoảng 1 giờ trong điều kiện thông thường).
     - `4xx` khác / `200 ok: false` → `failed` (không retry)
     - **HTTP `5xx` (500/502/503/504), timeout, lỗi mạng, JSON 200 hỏng, hoặc stale `sending` lease** → **`delivery_unknown`** (không tự retry để tránh gửi trùng vào nhóm)
  5. **Liên kết Calendar (`/?view=calendar`):** Nút `📅 XEM LỊCH ÂM – DƯƠNG` mở `https://duan.banghadengiacngo.io.vn/?view=calendar`. App TBHGN chỉ chấp nhận giá trị allowlist `calendar`, bảo toàn route qua quá trình đăng nhập Google và không bypass `AuthGate` hay mở rộng RBAC.
  6. **Giám sát vận hành tối giản (`POST /admin/status`):** Bảo vệ bằng HMAC-SHA256 + timestamp ±300s + nonce chống replay trong DO SQLite; trả về trạng thái (`sent`, `retry_pending`, `delivery_unknown`, `failed`, `expired`), số lần thử, `updatedAt` và mã lỗi đã lọc sạch dữ liệu nhạy cảm. Không công khai qua `GET /health` và không tự retry `delivery_unknown`.

---

## 3. Biến môi trường & Secrets (KHÔNG lưu giá trị thật trong Git)

### 3.1. Biến cấu hình không nhạy cảm (`[vars]` trong `workers/tbhgn-notifier/wrangler.toml`)

| Biến | Giá trị mặc định | Ý nghĩa |
|---|---|---|
| `SERVICE_NAME` | `tbhgn-notifier-worker` | Tên dịch vụ trả về ở `/health` |
| `SERVICE_VERSION` | `2.0.0-phase2` | Phiên bản Worker |
| `LUNAR_REMINDER_ENABLED` | `false` | Công tắc bật/tắt gửi tự động (mặc định **TẮT**) |
| `LUNAR_REMINDER_HOUR` | `7` | Giờ bắt đầu gửi theo `Asia/Ho_Chi_Minh` (`07:00`) |
| `LUNAR_REMINDER_MINUTE` | `0` | Phút bắt đầu gửi theo `Asia/Ho_Chi_Minh` |
| `LUNAR_REMINDER_WINDOW_END_HOUR` | `12` | Giờ kết thúc cửa sổ gửi bù (hết phút `12:00`, tức `12:00:59+07:00`) |
| `LUNAR_REMINDER_WINDOW_END_MINUTE` | `0` | Phút kết thúc cửa sổ gửi bù buổi sáng |
| `LUNAR_REMINDER_INCLUDE_LEAP_MONTHS` | `true` | Có nhắc ngày 14 & 28 của tháng nhuận hay không |
| `LUNAR_REMINDER_RETENTION_DAYS` | `400` | Số ngày lưu bản ghi SQLite trước khi dọn cũ (> 1 năm âm lịch + tháng nhuận) |
| `TBHGN_APP_URL` | `https://duan.banghadengiacngo.io.vn` | URL gốc hợp lệ (nút Telegram tự nối `/?view=calendar`) |
| `ADMIN_TEST_SEND_ENABLED` | `false` | Bật/tắt endpoint `POST /admin/test-send` (mặc định **TẮT**) |

### 3.2. Cloudflare Secrets (CHỈ nạp bằng `wrangler secret put`)

| Secret | Bắt buộc | Ghi chú |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Bắt buộc khi gửi tin | Token của Bot hiện hữu (KHÔNG sửa webhook của Bot) |
| `TELEGRAM_CHAT_ID` | Bắt buộc khi gửi tin | Chat ID nhóm staging khi test, sau đó đổi sang nhóm chính thức khi được phê duyệt |
| `TELEGRAM_THREAD_ID` | Tùy chọn | ID chủ đề (Forum Topic) nếu nhóm Telegram bật Topics |
| `ADMIN_HMAC_SECRET` | Khuyến nghị (>= 32 ký tự ngẫu nhiên) | Khóa ký HMAC-SHA256 cho `POST /admin/dry-run`, `POST /admin/status`, `POST /admin/test-send` |

---

## 4. Quy trình 13 bước Kiểm thử Cục bộ & Triển khai Cloudflare

> **Lưu ý:** Thực hiện kiểm thử cục bộ trên máy phát triển (ví dụ `/home/quoc/GIACNGO/app`) với Node.js `>= 22`. Không cài dịch vụ hệ thống mới lên VPS production và chỉ triển khai production sau khi được phê duyệt.

### Bước 1 — Kiểm tra Cloudflare Free Plan và quota
Đăng nhập Cloudflare Dashboard → **Workers & Pages** và kiểm tra trước khi tạo Worker:
- Tổng số **Cron Triggers** đang dùng trên toàn tài khoản (gồm `zoom-su-phu-giang` và các Worker khác) vẫn còn trống ít nhất **1** Cron Trigger.
- Tài khoản hỗ trợ **SQLite-backed Durable Objects** (`new_sqlite_classes` trên Workers Free Plan).
- Mức sử dụng dự kiến của `tbhgn-notifier-worker`: **6 lượt Cron/ngày** (~180 req/tháng, giảm 97,9% so với mức 288 lượt/ngày cũ; < 0,006% hạn mức Free Plan 100.000 req/ngày), ~12 lượt gọi DO/tháng (vào 2 buổi sáng 14 & 28 âm lịch), ~24–26 dòng SQLite/năm (< 100 KB). Chi phí dự kiến: **$0/tháng** trong phạm vi Free Plan.

### Bước 2 — Xác minh Worker độc lập & kiểm thử Cloudflare Native Runtime cục bộ
```bash
cd workers/tbhgn-notifier
npm ci
npm run typecheck
npm run deploy:dry-run

# Chạy bộ kiểm thử native Cloudflare workerd (SQLite DO, transactionSync, concurrency, restart, crash recovery, Telegram mock)
npm run test:runtime

# Hoặc chạy local server thủ công để kiểm tra /health, /preview, /__scheduled
npx wrangler dev --test-scheduled
```
Trong terminal thứ 2 khi `wrangler dev --test-scheduled` đang chạy (mặc định cổng `8787`):
```bash
curl -s http://127.0.0.1:8787/health | jq .
curl -s "http://127.0.0.1:8787/preview?date=2025-08-07&count=6" | jq .
curl -s "http://127.0.0.1:8787/__scheduled?cron=0+0-5+*+*+*"
```

### Bước 3 — Đăng nhập Cloudflare & kiểm tra SQLite Durable Object migration (`v1`)
```bash
npx wrangler login
npx wrangler whoami
```
Xác nhận trong `workers/tbhgn-notifier/wrangler.toml`:
- `name = "tbhgn-notifier-worker"` (không trùng `zoom-su-phu-giang`)
- `[[migrations]]` có `tag = "v1"` và `new_sqlite_classes = ["LunarReminderCoordinator"]`
- `LUNAR_REMINDER_ENABLED = "false"` và `ADMIN_TEST_SEND_ENABLED = "false"`

### Bước 4 — Xác nhận Cron Trigger (`0 0-5 * * *`)
Xác nhận khối `[triggers]` trong `wrangler.toml` khai báo `crons = ["0 0-5 * * *"]` (6 lượt/ngày: `07:00–12:00` giờ Việt Nam) và `LUNAR_REMINDER_HOUR = "7"`.

### Bước 5 — Nạp Secrets (KHÔNG ghi vào file, Git hay chat)
Nếu Worker chưa tồn tại trên tài khoản, chạy Bước 6 trước để tạo Worker (với `LUNAR_REMINDER_ENABLED = "false"`), sau đó nạp Secrets:
```bash
# Tạo khóa HMAC mạnh cục bộ (copy output vào lệnh secret put, không lưu vào repo)
openssl rand -hex 32

npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID       # Dùng Chat ID nhóm STAGING trước
# Nếu nhóm dùng Forum Topic:
# npx wrangler secret put TELEGRAM_THREAD_ID
npx wrangler secret put ADMIN_HMAC_SECRET
```

### Bước 6 — Deploy lần đầu với `LUNAR_REMINDER_ENABLED=false`
```bash
npx wrangler deploy
```
Kiểm tra `GET /health` trên URL Worker vừa triển khai:
```bash
curl -s https://<worker-subdomain>.workers.dev/health | jq .
# Kỳ vọng: ok=true, service="tbhgn-notifier-worker", enabled=false, schedulerConfigured=true, timezone="Asia/Ho_Chi_Minh"
```

### Bước 7 — Thiết lập nhóm Telegram Staging
1. Tạo một **nhóm Telegram thử nghiệm (staging)** riêng, thêm Bot hiện có vào nhóm và cấp quyền gửi tin.
2. Lấy `chat_id` của nhóm staging (tuyệt đối **không** gọi `setWebhook`/`deleteWebhook`/`getUpdates` làm ảnh hưởng `zoom-su-phu-giang`).
3. Đảm bảo `TELEGRAM_CHAT_ID` đang trỏ tới nhóm staging (Bước 5).

### Bước 8 — Kiểm thử gửi tin có chữ ký HMAC (`POST /admin/test-send`)
1. Tạm đổi `ADMIN_TEST_SEND_ENABLED = "true"` (giữ nguyên `LUNAR_REMINDER_ENABLED = "false"`) và `npx wrangler deploy`.
2. Gửi request có chữ ký HMAC-SHA256 hợp lệ từ máy quản trị (không đưa secret vào lịch sử lệnh hoặc repo; truyền qua biến môi trường phiên shell `ADMIN_HMAC_SECRET`):
```bash
WORKER_URL="https://<worker-subdomain>.workers.dev" node -e '
const crypto = require("crypto");
const secret = process.env.ADMIN_HMAC_SECRET;
const pathname = "/admin/test-send";
const body = JSON.stringify({});
const ts = String(Math.floor(Date.now() / 1000));
const nonce = crypto.randomBytes(16).toString("hex");
const sig = crypto.createHmac("sha256", secret)
  .update(`${ts}.${nonce}.POST.${pathname}.${body}`)
  .digest("hex");
fetch(process.env.WORKER_URL + pathname, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-tbhgn-timestamp": ts,
    "x-tbhgn-nonce": nonce,
    "x-tbhgn-signature": sig,
  },
  body,
}).then(async (r) => console.log(r.status, await r.text()));
'
```
3. Kiểm tra trên nhóm staging:
   - Tin nhắn hiển thị tiêu đề `[KIỂM THỬ] THÔNG BÁO NHẮC LỊCH ÂM`, đúng ngày dương/âm, nút `📅 XEM LỊCH ÂM – DƯƠNG` mở đúng `https://duan.banghadengiacngo.io.vn/?view=calendar`.
   - Mở liên kết từ Telegram: xác nhận đi qua `AuthGate` (không bypass đăng nhập) và sau khi đăng nhập mở đúng màn hình **Lịch Âm – Dương**.
   - Xác nhận Worker `zoom-su-phu-giang` vẫn hoạt động bình thường.

### Bước 9 — Kiểm tra trạng thái giao nhận bằng HMAC (`POST /admin/status`)
Sử dụng cùng cơ chế ký HMAC để truy vấn trạng thái chỉ đọc (`sent`, `retry_pending`, `delivery_unknown`, `failed`, `expired`, `attempts`, `updatedAt`, `lastErrorCode` đã lọc nhạy cảm):
```bash
WORKER_URL="https://<worker-subdomain>.workers.dev" node -e '
const crypto = require("crypto");
const secret = process.env.ADMIN_HMAC_SECRET;
const pathname = "/admin/status";
const body = JSON.stringify({ limit: 10 });
const ts = String(Math.floor(Date.now() / 1000));
const nonce = crypto.randomBytes(16).toString("hex");
const sig = crypto.createHmac("sha256", secret)
  .update(`${ts}.${nonce}.POST.${pathname}.${body}`)
  .digest("hex");
fetch(process.env.WORKER_URL + pathname, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-tbhgn-timestamp": ts,
    "x-tbhgn-nonce": nonce,
    "x-tbhgn-signature": sig,
  },
  body,
}).then(async (r) => console.log(r.status, await r.text()));
'
```
- Hỗ trợ lọc tùy chọn: `{ "status": "delivery_unknown", "limit": 10 }` hoặc `{ "eventId": "evt_lunar_2026_01_N_14" }`.
- Endpoint này chỉ đọc, **không** trả về Chat ID / Token / Secret / chữ ký và **không** tự retry `delivery_unknown`.

### Bước 10 — Tắt chế độ test (`ADMIN_TEST_SEND_ENABLED=false`)
Ngay sau khi staging đạt yêu cầu:
1. Đặt lại `ADMIN_TEST_SEND_ENABLED = "false"` trong `workers/tbhgn-notifier/wrangler.toml`.
2. Deploy lại (`npx wrangler deploy`) và xác nhận gọi lại `POST /admin/test-send` trả về `403 ADMIN_TEST_SEND_DISABLED`.

### Bước 11 — Quy trình chuyển sang nhóm Production (**BĂNG HÀ đến GIÁC NGỘ**)
Chỉ thực hiện sau khi AI kiến trúc sư và Quản trị viên phê duyệt chuyển sang production:
1. Cập nhật secret `TELEGRAM_CHAT_ID` sang Chat ID nhóm chính thức **BĂNG HÀ đến GIÁC NGỘ** (và `TELEGRAM_THREAD_ID` nếu nhóm dùng Forum Topic):
   ```bash
   npx wrangler secret put TELEGRAM_CHAT_ID
   ```
   *(Lưu ý: Khóa `delivery_key` có chứa hàm băm đích gửi `destination_key`, nên bản ghi đã gửi ở nhóm staging không va chạm với nhóm production.)*
2. Kiểm tra lại `ADMIN_TEST_SEND_ENABLED = "false"`.

### Bước 12 — Quy trình kích hoạt lịch nhắc tự động (`LUNAR_REMINDER_ENABLED=true`)
1. Đổi `LUNAR_REMINDER_ENABLED = "true"` trong `workers/tbhgn-notifier/wrangler.toml`.
2. Chạy `npx wrangler deploy`.
3. Xác minh lại `GET /health`:
   ```bash
   curl -s https://<worker-subdomain>.workers.dev/health | jq .
   # Kỳ vọng: ok=true, schedulerConfigured=true, enabled=true, scheduleWindowVN="07:00-12:00", includeLeapMonths=true
   ```
4. Sau sáng ngày 14 hoặc 28 âm lịch đầu tiên, gọi `POST /admin/status` để xác nhận trạng thái `sent` và `telegramMessageId`.

### Bước 13 — Tạm dừng (Pause) và Rollback

#### Tạm dừng khẩn cấp (không xóa dữ liệu SQLite Durable Object)
- Đổi `LUNAR_REMINDER_ENABLED = "false"` trong `wrangler.toml` rồi chạy `npx wrangler deploy` (hoặc chỉnh trực tiếp trên Cloudflare Dashboard → Worker `tbhgn-notifier-worker` → Settings → Variables and Secrets → Save).
- Cron sẽ bỏ qua ngay (`reason: "disabled"`), toàn bộ lịch sử `sent` trong SQLite Durable Object được bảo toàn.

#### Rollback phiên bản Worker
```bash
npx wrangler deployments list
npx wrangler rollback
```
*(Rollback không xóa SQLite Durable Object và không ảnh hưởng Worker `zoom-su-phu-giang`.)*

> **Quy trình khi thấy trạng thái `delivery_unknown` trong `POST /admin/status`:** Hệ thống chủ động không tự retry để tránh spam trùng. Quản trị viên mở trực tiếp nhóm Telegram sáng hôm đó kiểm tra; nếu tin chưa vào nhóm thì gửi nhắc thủ công 1 lần mà không cần can thiệp SQLite.
