/**
 * Lunar Reminder Scheduler & Message Formatter
 *
 * Directly imports and reuses `shared/lunarCalendar.ts` (Phase 1 core) so
 * the TBHGN web app and Cloudflare Worker share the exact same Vietnamese
 * lunar conversion, leap-month rules, and Asia/Ho_Chi_Minh (UTC+7) semantics.
 */

import {
  buildLunarReminderEventKey,
  formatSolarDisplayVN,
  getCanChiYear,
  getUpcomingLunarReminders,
  getVietnamDateParts,
  LunarDate,
  SolarDate,
  solarToLunarVN,
  VIETNAM_TIMEZONE,
  WEEKDAY_NAMES_VI,
  getWeekdayIndexFromJdn,
} from '../../../shared/lunarCalendar.js';
import type { WorkerConfig } from './cfTypes.js';

export type ScheduleSkipReason =
  | 'disabled'
  | 'not_reminder_day'
  | 'leap_month_excluded'
  | 'before_scheduled_time'
  | 'after_send_window';

export interface LunarReminderEventPayload {
  eventId: string;
  lunarYear: number;
  lunarMonth: number;
  lunarDay: number;
  isLeapMonth: boolean;
  solarDate: SolarDate;
  solarIso: string;
  weekdayName: string;
  canChiYear: string;
  /** ISO-8601 timestamp with +07:00 offset representing configured reminder start time */
  scheduledAt: string;
  /** ISO-8601 timestamp with +07:00 offset representing end of same-day send window */
  windowExpiresAt: string;
  timezone: typeof VIETNAM_TIMEZONE;
}

export interface ScheduleEvaluationResult {
  shouldDispatch: boolean;
  reason: 'eligible' | ScheduleSkipReason;
  evaluatedAtUtc: string;
  vietnamDateIso: string;
  vietnamTime: string;
  lunar: LunarDate;
  event: LunarReminderEventPayload | null;
}

export interface TelegramFormattedMessage {
  text: string;
  buttonText: string;
  buttonUrl: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatVnIsoTimestamp(solar: SolarDate, hour: number, minute: number, second: number): string {
  return `${String(solar.year).padStart(4, '0')}-${pad2(solar.month)}-${pad2(solar.day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}+07:00`;
}

/**
 * Evaluates whether a Cloudflare Cron invocation at `now` should dispatch
 * a Vietnamese lunar reminder (14th or 28th lunar day) within the configured
 * Asia/Ho_Chi_Minh morning send window (default 06:00–12:00).
 *
 * Guarantees:
 * - Never sends before the configured hour/minute in Asia/Ho_Chi_Minh.
 * - Allows catch-up within the same-day morning window if Cron is delayed.
 * - Never backfills previous lunar days once the day/window has passed.
 * - Independent of host/runtime UTC or local timezone.
 */
export function evaluateLunarReminderSchedule(
  now: Date,
  config: WorkerConfig
): ScheduleEvaluationResult {
  const vn = getVietnamDateParts(now);
  const solar: SolarDate = { year: vn.year, month: vn.month, day: vn.day };
  const lunar = solarToLunarVN(solar);
  const vietnamTime = `${pad2(vn.hour)}:${pad2(vn.minute)}`;
  const evaluatedAtUtc = now.toISOString();

  if (!config.enabled) {
    return {
      shouldDispatch: false,
      reason: 'disabled',
      evaluatedAtUtc,
      vietnamDateIso: vn.isoDate,
      vietnamTime,
      lunar,
      event: null,
    };
  }

  if (!config.reminderDays.includes(lunar.day)) {
    return {
      shouldDispatch: false,
      reason: 'not_reminder_day',
      evaluatedAtUtc,
      vietnamDateIso: vn.isoDate,
      vietnamTime,
      lunar,
      event: null,
    };
  }

  if (lunar.isLeapMonth && !config.includeLeapMonths) {
    return {
      shouldDispatch: false,
      reason: 'leap_month_excluded',
      evaluatedAtUtc,
      vietnamDateIso: vn.isoDate,
      vietnamTime,
      lunar,
      event: null,
    };
  }

  const currentMinutes = vn.hour * 60 + vn.minute;
  const startMinutes = config.reminderHourVN * 60 + config.reminderMinuteVN;
  const windowEndMinutes = config.windowEndHourVN * 60 + config.windowEndMinuteVN;

  if (currentMinutes < startMinutes) {
    return {
      shouldDispatch: false,
      reason: 'before_scheduled_time',
      evaluatedAtUtc,
      vietnamDateIso: vn.isoDate,
      vietnamTime,
      lunar,
      event: null,
    };
  }

  if (currentMinutes > windowEndMinutes) {
    return {
      shouldDispatch: false,
      reason: 'after_send_window',
      evaluatedAtUtc,
      vietnamDateIso: vn.isoDate,
      vietnamTime,
      lunar,
      event: null,
    };
  }

  const weekdayName = WEEKDAY_NAMES_VI[getWeekdayIndexFromJdn(lunar.julianDayNumber)];
  const event: LunarReminderEventPayload = {
    eventId: buildLunarReminderEventKey(lunar),
    lunarYear: lunar.year,
    lunarMonth: lunar.month,
    lunarDay: lunar.day,
    isLeapMonth: lunar.isLeapMonth,
    solarDate: solar,
    solarIso: vn.isoDate,
    weekdayName,
    canChiYear: getCanChiYear(lunar.year),
    scheduledAt: formatVnIsoTimestamp(
      solar,
      config.reminderHourVN,
      config.reminderMinuteVN,
      0
    ),
    windowExpiresAt: formatVnIsoTimestamp(
      solar,
      config.windowEndHourVN,
      config.windowEndMinuteVN,
      59
    ),
    timezone: VIETNAM_TIMEZONE,
  };

  return {
    shouldDispatch: true,
    reason: 'eligible',
    evaluatedAtUtc,
    vietnamDateIso: vn.isoDate,
    vietnamTime,
    lunar,
    event,
  };
}

/**
 * Builds the validated Calendar deep link (`/?view=calendar`) from the sanitized App root URL.
 */
export function buildCalendarDeepLinkUrl(appUrl: string): string {
  try {
    const parsed = new URL(appUrl);
    parsed.pathname = '/';
    parsed.searchParams.set('view', 'calendar');
    return parsed.toString();
  } catch {
    return 'https://duan.banghadengiacngo.io.vn/?view=calendar';
  }
}

/**
 * Formats the default Vietnamese lunar reminder Telegram message and button.
 *
 * Points the inline button to the validated TBHGN Calendar deep link (`/?view=calendar`).
 * TBHGN preserves the requested `calendar` route through Firebase AuthGate without
 * bypassing authentication or expanding RBAC access.
 */
export function formatLunarReminderMessage(
  event: Pick<
    LunarReminderEventPayload,
    'solarDate' | 'weekdayName' | 'lunarDay' | 'lunarMonth' | 'lunarYear' | 'isLeapMonth' | 'canChiYear'
  >,
  appUrl: string,
  options?: { isStagingTest?: boolean }
): TelegramFormattedMessage {
  const solarLabel = `${event.weekdayName}, ${formatSolarDisplayVN(event.solarDate)}`;
  const lunarBase = `${pad2(event.lunarDay)}/${pad2(event.lunarMonth)}/${event.lunarYear} (${event.canChiYear})`;
  const leapMonthLabel = event.isLeapMonth ? ' (Tháng nhuận)' : '';
  const lunarLine = `🌙 Âm lịch: ${lunarBase}${leapMonthLabel}`;

  const headerLine = options?.isStagingTest
    ? '🔔 [KIỂM THỬ] THÔNG BÁO NHẮC LỊCH ÂM'
    : '🔔 THÔNG BÁO NHẮC LỊCH ÂM';

  const text = [
    headerLine,
    '',
    '🙏 Nam mô Bổn Sư Thích Ca Mâu Ni Phật.',
    '',
    `📅 Dương lịch: ${solarLabel}`,
    lunarLine,
    '',
    'Hệ thống xin gửi lời nhắc đến quý huynh đệ để chủ động sắp xếp thời gian sinh hoạt và tham gia nghe buổi giảng Pháp của Sư Phụ vào tối 19h30 định kỳ ạ.',
    '',
    'Kính chúc quý huynh đệ an lành và tinh tấn.',
  ].join('\n');

  return {
    text,
    buttonText: '📅 XEM LỊCH ÂM – DƯƠNG',
    buttonUrl: buildCalendarDeepLinkUrl(appUrl),
  };
}

/**
 * Builds a side-effect-free preview payload of upcoming lunar reminders and sample message
 * for dry-run inspection without touching Telegram or Durable Object delivery state.
 */
export function buildReminderPreview(
  referenceDate: Date,
  config: WorkerConfig,
  upcomingCount = 6
) {
  const safeCount = Math.min(12, Math.max(1, Math.floor(upcomingCount)));
  const vn = getVietnamDateParts(referenceDate);
  const solar: SolarDate = { year: vn.year, month: vn.month, day: vn.day };
  const todayLunar = solarToLunarVN(solar);
  const evaluation = evaluateLunarReminderSchedule(referenceDate, config);
  const upcoming = getUpcomingLunarReminders(solar, {
    count: safeCount,
    includeLeapMonths: config.includeLeapMonths,
    reminderDays: config.reminderDays,
    hourVN: config.reminderHourVN,
    minuteVN: config.reminderMinuteVN,
  });

  const next = upcoming[0] ?? null;
  const sampleEvent = evaluation.event ?? (next
    ? {
        solarDate: next.solar,
        weekdayName: next.weekdayName,
        lunarDay: next.lunar.day,
        lunarMonth: next.lunar.month,
        lunarYear: next.lunar.year,
        isLeapMonth: next.lunar.isLeapMonth,
        canChiYear: getCanChiYear(next.lunar.year),
      }
    : null);

  return {
    timezone: VIETNAM_TIMEZONE,
    referenceDateUtc: referenceDate.toISOString(),
    vietnamDate: vn.isoDate,
    vietnamTime: `${pad2(vn.hour)}:${pad2(vn.minute)}`,
    todayLunar: {
      year: todayLunar.year,
      month: todayLunar.month,
      day: todayLunar.day,
      isLeapMonth: todayLunar.isLeapMonth,
      canChiYear: getCanChiYear(todayLunar.year),
    },
    schedulerDecision: {
      shouldDispatch: evaluation.shouldDispatch,
      reason: evaluation.reason,
      eventId: evaluation.event?.eventId ?? null,
    },
    scheduleConfig: {
      enabled: config.enabled,
      hourVN: config.reminderHourVN,
      minuteVN: config.reminderMinuteVN,
      windowEndHourVN: config.windowEndHourVN,
      windowEndMinuteVN: config.windowEndMinuteVN,
      includeLeapMonths: config.includeLeapMonths,
      reminderDays: [...config.reminderDays],
    },
    upcomingReminders: upcoming.map((item) => ({
      eventId: item.eventKey,
      solarIso: item.solarIso,
      weekdayName: item.weekdayName,
      lunarDay: item.lunar.day,
      lunarMonth: item.lunar.month,
      lunarYear: item.lunar.year,
      isLeapMonth: item.lunar.isLeapMonth,
      scheduledTimeVN: item.scheduledTimeVN,
      daysUntil: item.daysUntil,
      label: item.label,
    })),
    sampleMessage: sampleEvent
      ? formatLunarReminderMessage(sampleEvent, config.appUrl)
      : null,
  };
}
