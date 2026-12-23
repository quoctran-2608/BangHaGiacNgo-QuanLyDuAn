import {
  DEFAULT_REMINDER_HOUR_VN,
  DEFAULT_REMINDER_MINUTE_VN,
  VIETNAM_TIMEZONE,
} from '../../shared/lunarCalendar';

export interface LunarHealthSnapshot {
  ok: true;
  service: 'tbhgn-notifier-worker';
  version: string;
  schedulerConfigured: boolean;
  enabled: boolean;
  timezone: 'Asia/Ho_Chi_Minh';
  reminderDays: number[];
  scheduleWindowVN: string;
  includeLeapMonths: boolean;
}

export type LunarProxyFreshness = 'fresh' | 'stale' | 'unknown';

export interface LunarStatusApiPayload {
  freshness: LunarProxyFreshness;
  verifiedAt: string | null;
  checkedAt: string;
  cacheAgeSec: number | null;
  health: LunarHealthSnapshot | null;
  reasonCode?: string;
}

export type LunarReminderDisplayState =
  | 'loading'
  | 'active'
  | 'disabled'
  | 'not_configured'
  | 'unknown';

export interface ScheduleWindowInfo {
  primaryTime: string;
  endTime: string;
  backupRangeLabel: string | null;
}

export interface LunarReminderStatusUiModel {
  state: LunarReminderDisplayState;
  isStale: boolean;
  headline: string;
  detail: string;
  secondaryNote: string | null;
  staleNotice: string | null;
  scheduleMismatchNotice: string | null;
  verifiedAtVN: string | null;
  runtimePrimaryTime: string | null;
  runtimeScheduleWindow: string | null;
  runtimeReminderDays: number[] | null;
  includeLeapMonths: boolean | null;
}

const SCHEDULE_WINDOW_REGEX = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export const CLIENT_STATUS_ENDPOINT = '/api/lunar-reminder/status';
export const CLIENT_STATUS_TIMEOUT_MS = 6_000;

export function getExpectedPreviewTimeVN(): string {
  return `${String(DEFAULT_REMINDER_HOUR_VN).padStart(2, '0')}:${String(
    DEFAULT_REMINDER_MINUTE_VN
  ).padStart(2, '0')}`;
}

export function parseScheduleWindowVN(
  windowStr: string
): ScheduleWindowInfo | null {
  const match = SCHEDULE_WINDOW_REGEX.exec(windowStr);
  if (!match) return null;

  const startHour = Number(match[1]);
  const startMinute = Number(match[2]);
  const endHour = Number(match[3]);
  const endMinute = Number(match[4]);

  const primaryTime = `${match[1]}:${match[2]}`;
  const endTime = `${match[3]}:${match[4]}`;

  let backupRangeLabel: string | null = null;
  const startTotal = startHour * 60 + startMinute;
  const endTotal = endHour * 60 + endMinute;
  if (endTotal >= startTotal + 60 && startHour < 23) {
    const nextBackupHour = `${String(startHour + 1).padStart(2, '0')}:${match[2]}`;
    backupRangeLabel = `${nextBackupHour}–${endTime}`;
  } else if (endTotal > startTotal) {
    backupRangeLabel = `${primaryTime}–${endTime}`;
  }

  return {
    primaryTime,
    endTime,
    backupRangeLabel,
  };
}

export function formatReminderDaysVi(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 0) return '14 và 28';
  if (sorted.length === 1) return String(sorted[0]);
  if (sorted.length === 2) return `${sorted[0]} và ${sorted[1]}`;
  return `${sorted.slice(0, -1).join(', ')} và ${sorted[sorted.length - 1]}`;
}

export function formatTimestampVN(isoString: string | null): string | null {
  if (!isoString) return null;
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return null;

  try {
    const formatter = new Intl.DateTimeFormat('vi-VN', {
      timeZone: VIETNAM_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour12: false,
    });
    return formatter.format(parsed);
  } catch {
    return parsed.toISOString();
  }
}

/**
 * Validates the JSON structure returned by the same-origin /api/lunar-reminder/status proxy.
 */
export function parseLunarStatusApiPayload(
  raw: unknown
): LunarStatusApiPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const obj = raw as Record<string, unknown>;
  if (
    obj.freshness !== 'fresh' &&
    obj.freshness !== 'stale' &&
    obj.freshness !== 'unknown'
  ) {
    return null;
  }

  if (typeof obj.checkedAt !== 'string') {
    return null;
  }

  const verifiedAt =
    typeof obj.verifiedAt === 'string'
      ? obj.verifiedAt
      : obj.verifiedAt === null
        ? null
        : undefined;
  if (verifiedAt === undefined) return null;

  const cacheAgeSec =
    typeof obj.cacheAgeSec === 'number' && Number.isFinite(obj.cacheAgeSec)
      ? obj.cacheAgeSec
      : obj.cacheAgeSec === null
        ? null
        : undefined;
  if (cacheAgeSec === undefined) return null;

  let health: LunarHealthSnapshot | null = null;
  if (obj.health !== null) {
    if (!obj.health || typeof obj.health !== 'object' || Array.isArray(obj.health)) {
      return null;
    }
    const h = obj.health as Record<string, unknown>;
    if (
      h.ok !== true ||
      h.service !== 'tbhgn-notifier-worker' ||
      typeof h.version !== 'string' ||
      typeof h.schedulerConfigured !== 'boolean' ||
      typeof h.enabled !== 'boolean' ||
      h.timezone !== VIETNAM_TIMEZONE ||
      typeof h.includeLeapMonths !== 'boolean' ||
      typeof h.scheduleWindowVN !== 'string' ||
      !SCHEDULE_WINDOW_REGEX.test(h.scheduleWindowVN) ||
      !Array.isArray(h.reminderDays) ||
      h.reminderDays.length === 0 ||
      !h.reminderDays.every(
        (d) => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 30
      )
    ) {
      return null;
    }

    health = {
      ok: true,
      service: 'tbhgn-notifier-worker',
      version: h.version,
      schedulerConfigured: h.schedulerConfigured,
      enabled: h.enabled,
      timezone: VIETNAM_TIMEZONE,
      reminderDays: [...h.reminderDays],
      scheduleWindowVN: h.scheduleWindowVN,
      includeLeapMonths: h.includeLeapMonths,
    };
  }

  // Fresh or stale must carry verified health; otherwise treat payload as invalid.
  if ((obj.freshness === 'fresh' || obj.freshness === 'stale') && !health) {
    return null;
  }

  return {
    freshness: obj.freshness,
    verifiedAt,
    checkedAt: obj.checkedAt,
    cacheAgeSec,
    health,
    reasonCode: typeof obj.reasonCode === 'string' ? obj.reasonCode : undefined,
  };
}

export type LunarStatusInput =
  | { kind: 'loading' }
  | { kind: 'loaded'; payload: LunarStatusApiPayload }
  | { kind: 'error' };

/**
 * Pure deterministic UI state resolver for all 6 Lunar Reminder states:
 * LOADING, ACTIVE, DISABLED, NOT_CONFIGURED, UNKNOWN, plus STALE indicator
 * and schedule hour mismatch detection.
 */
export function resolveLunarReminderUiModel(
  input: LunarStatusInput,
  expectedPreviewTimeVN: string = getExpectedPreviewTimeVN()
): LunarReminderStatusUiModel {
  if (input.kind === 'loading') {
    return {
      state: 'loading',
      isStale: false,
      headline: 'Đang kiểm tra trạng thái lịch nhắc...',
      detail:
        'Lịch âm – dương và danh sách hạn công việc vẫn sẵn sàng trong khi đối chiếu dịch vụ.',
      secondaryNote: null,
      staleNotice: null,
      scheduleMismatchNotice: null,
      verifiedAtVN: null,
      runtimePrimaryTime: null,
      runtimeScheduleWindow: null,
      runtimeReminderDays: null,
      includeLeapMonths: null,
    };
  }

  const payload = input.kind === 'loaded' ? input.payload : null;
  const health =
    payload && payload.freshness !== 'unknown' ? payload.health : null;

  if (!payload || !health) {
    return {
      state: 'unknown',
      isStale: false,
      headline: 'Chưa xác minh được trạng thái lịch nhắc.',
      detail:
        'Tạm thời không đọc được trạng thái từ dịch vụ nhắc lịch. Chưa xác minh được dịch vụ đang bật hay tắt; lịch xem trước âm – dương vẫn hoạt động bình thường.',
      secondaryNote: null,
      staleNotice: null,
      scheduleMismatchNotice: null,
      verifiedAtVN: null,
      runtimePrimaryTime: null,
      runtimeScheduleWindow: null,
      runtimeReminderDays: null,
      includeLeapMonths: null,
    };
  }

  const isStale = payload.freshness === 'stale';
  const verifiedAtVN = formatTimestampVN(payload.verifiedAt);
  const windowInfo = parseScheduleWindowVN(health.scheduleWindowVN);
  const primaryTime = windowInfo?.primaryTime ?? expectedPreviewTimeVN;
  const daysLabel = formatReminderDaysVi(health.reminderDays);

  const scheduleMismatchNotice =
    windowInfo && windowInfo.primaryTime !== expectedPreviewTimeVN
      ? `Cấu hình giờ gửi trên dịch vụ (${windowInfo.primaryTime}) đang khác giờ xem trước trên lịch (${expectedPreviewTimeVN}) — cần đồng bộ cấu hình.`
      : null;

  const staleNotice = isStale
    ? verifiedAtVN
      ? `Dữ liệu lưu tạm — xác minh lần cuối lúc ${verifiedAtVN} (hiện chưa kết nối lại được dịch vụ).`
      : 'Dữ liệu lưu tạm từ lần xác minh gần nhất (hiện chưa kết nối lại được dịch vụ).'
    : null;

  if (!health.schedulerConfigured) {
    return {
      state: 'not_configured',
      isStale,
      headline: 'Dịch vụ nhắc lịch chưa được cấu hình đầy đủ.',
      detail:
        'Cần hoàn tất cấu hình trên dịch vụ nhắc lịch trước khi bật gửi tự động qua Telegram.',
      secondaryNote: 'Danh sách bên dưới là lịch xem trước để đối chiếu ngày âm – dương.',
      staleNotice,
      scheduleMismatchNotice,
      verifiedAtVN,
      runtimePrimaryTime: primaryTime,
      runtimeScheduleWindow: health.scheduleWindowVN,
      runtimeReminderDays: health.reminderDays,
      includeLeapMonths: health.includeLeapMonths,
    };
  }

  if (!health.enabled) {
    return {
      state: 'disabled',
      isStale,
      headline: 'Lịch nhắc tự động đang tắt.',
      detail:
        'Danh sách bên dưới là lịch xem trước để đối chiếu ngày âm – dương. Gửi tự động qua Telegram hiện chưa bật.',
      secondaryNote: null,
      staleNotice,
      scheduleMismatchNotice,
      verifiedAtVN,
      runtimePrimaryTime: primaryTime,
      runtimeScheduleWindow: health.scheduleWindowVN,
      runtimeReminderDays: health.reminderDays,
      includeLeapMonths: health.includeLeapMonths,
    };
  }

  const backupNote = windowInfo?.backupRangeLabel
    ? `Các lượt dự phòng: ${windowInfo.backupRangeLabel} (${VIETNAM_TIMEZONE}) nếu lượt chính gặp gián đoạn.`
    : `Khung giờ dịch vụ: ${health.scheduleWindowVN} (${VIETNAM_TIMEZONE}).`;

  const leapNote = health.includeLeapMonths
    ? 'Áp dụng cho cả tháng nhuận.'
    : 'Không bao gồm tháng nhuận.';

  return {
    state: 'active',
    isStale,
    headline: 'Lịch nhắc Telegram đã được bật.',
    detail: `Giờ gửi dự kiến: ${primaryTime} vào ngày ${daysLabel} âm lịch.`,
    secondaryNote: `${backupNote} ${leapNote} Tích hợp Zoom chưa triển khai.`,
    staleNotice,
    scheduleMismatchNotice,
    verifiedAtVN,
    runtimePrimaryTime: primaryTime,
    runtimeScheduleWindow: health.scheduleWindowVN,
    runtimeReminderDays: health.reminderDays,
    includeLeapMonths: health.includeLeapMonths,
  };
}

export interface FetchLunarStatusOptions {
  getAuthToken: () => Promise<string | null>;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  endpoint?: string;
  timeoutMs?: number;
}

/**
 * Fetches runtime lunar reminder status from the authenticated same-origin Express proxy.
 * Never throws; maps timeouts, network errors, HTTP errors, and schema errors cleanly to `{ kind: 'error' }`.
 */
export async function fetchLunarReminderStatus(
  options: FetchLunarStatusOptions
): Promise<LunarStatusInput> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = options.endpoint ?? CLIENT_STATUS_ENDPOINT;
  const timeoutMs = options.timeoutMs ?? CLIENT_STATUS_TIMEOUT_MS;

  let token: string | null = null;
  try {
    token = await options.getAuthToken();
  } catch {
    return { kind: 'error' };
  }

  if (!token) {
    return { kind: 'error' };
  }

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      return { kind: 'error' };
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!response.ok) {
      return { kind: 'error' };
    }

    const raw = await response.json();
    const parsed = parseLunarStatusApiPayload(raw);
    if (!parsed) {
      return { kind: 'error' };
    }

    return {
      kind: 'loaded',
      payload: parsed,
    };
  } catch {
    return { kind: 'error' };
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
