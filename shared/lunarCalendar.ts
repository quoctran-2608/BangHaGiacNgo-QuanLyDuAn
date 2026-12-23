/**
 * Vietnamese Lunar–Solar Calendar Core (UTC+7 / Asia/Ho_Chi_Minh)
 *
 * Pure TypeScript astronomical implementation with zero external dependencies
 * and zero reliance on `Intl` Chinese calendar or OS local timezone.
 *
 * Attribution & Algorithm Source:
 * - Astronomical lunisolar calendar algorithm for Vietnam (UTC+7, meridian 105°E)
 *   adapted from Dr. Hồ Ngọc Đức's Vietnamese Lunar Calendar algorithm (2004,
 *   https://www.informatik.uni-leipzig.de/~duc/amlich/), based on Jean Meeus,
 *   "Astronomical Algorithms" (1998, Willmann-Bell).
 * - Usage terms: Used for non-commercial community & project coordination within
 *   TBHGN with explicit attribution to the original authors.
 *
 * Supported calculation range: 1900–2100 (inclusive).
 * Verification note: Independent automated fixtures currently verify 48 historical
 * and future Vietnamese reference milestones across 1985–2035 (including leap months
 * 2025/2028/2031/2033 and Vietnam UTC+7 vs China UTC+8 divergence dates) plus daily
 * round-trip consistency across 2025–2028 and 2033–2034. Absolute astronomical
 * accuracy across every year in 1900–2100 is not claimed without additional
 * multi-decade Delta-T verification.
 */

export const VIETNAM_TIMEZONE = 'Asia/Ho_Chi_Minh' as const;
export const VIETNAM_UTC_OFFSET_HOURS = 7;
export const VIETNAM_UTC_OFFSET_MS = VIETNAM_UTC_OFFSET_HOURS * 60 * 60 * 1000;

export const SUPPORTED_MIN_YEAR = 1900;
export const SUPPORTED_MAX_YEAR = 2100;

export const DEFAULT_REMINDER_DAYS = [14, 28] as const;
export const DEFAULT_REMINDER_HOUR_VN = 6;
export const DEFAULT_REMINDER_MINUTE_VN = 0;

export const HEAVENLY_STEMS = [
  'Giáp',
  'Ất',
  'Bính',
  'Đinh',
  'Mậu',
  'Kỷ',
  'Canh',
  'Tân',
  'Nhâm',
  'Quý',
] as const;

export const EARTHLY_BRANCHES = [
  'Tý',
  'Sửu',
  'Dần',
  'Mão',
  'Thìn',
  'Tỵ',
  'Ngọ',
  'Mùi',
  'Thân',
  'Dậu',
  'Tuất',
  'Hợi',
] as const;

export const WEEKDAY_NAMES_VI = [
  'Thứ Hai',
  'Thứ Ba',
  'Thứ Tư',
  'Thứ Năm',
  'Thứ Sáu',
  'Thứ Bảy',
  'Chủ Nhật',
] as const;

export const WEEKDAY_SHORT_VI = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'] as const;

export interface SolarDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export interface LunarDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..30
  isLeapMonth: boolean;
  monthType: 'regular' | 'leap';
  monthLength: 29 | 30;
  isFullMonth: boolean;
  isLunarNewYearEve: boolean;
  isTetDay1: boolean;
  isMung1: boolean;
  isRam: boolean;
  isReminderDay: boolean;
  julianDayNumber: number;
}

export interface CanChiInfo {
  year: string;
  month: string;
  day: string;
}

export interface LunarCalendarDayInfo {
  solar: SolarDate;
  solarIso: string; // YYYY-MM-DD
  /** Monday = 0 .. Sunday = 6 */
  weekdayIndex: number;
  weekdayName: string;
  lunar: LunarDate;
  canChi: CanChiInfo;
  specialLabel: string | null;
}

export interface LunarReminderOccurrence {
  eventKey: string;
  lunar: LunarDate;
  solar: SolarDate;
  solarIso: string;
  weekdayName: string;
  reminderDay: number;
  scheduledTimeVN: string; // e.g. "06:00"
  timezone: typeof VIETNAM_TIMEZONE;
  daysUntil: number;
  label: string;
}

export interface UpcomingReminderOptions {
  count?: number;
  includeLeapMonths?: boolean;
  reminderDays?: readonly number[];
  hourVN?: number;
  minuteVN?: number;
  maxSearchDays?: number;
}

export class LunarCalendarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LunarCalendarError';
  }
}

const PI = Math.PI;

function INT(value: number): number {
  return Math.floor(value);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

export function isGregorianLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function getDaysInGregorianMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new LunarCalendarError(`Tháng dương lịch không hợp lệ: ${year}-${month}`);
  }
  const days = [31, isGregorianLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1];
}

export function assertValidSolarDate(solar: SolarDate): void {
  if (
    !solar ||
    !Number.isInteger(solar.year) ||
    !Number.isInteger(solar.month) ||
    !Number.isInteger(solar.day)
  ) {
    throw new LunarCalendarError('Ngày dương lịch phải là các số nguyên hợp lệ.');
  }
  if (solar.year < SUPPORTED_MIN_YEAR || solar.year > SUPPORTED_MAX_YEAR) {
    throw new LunarCalendarError(
      `Năm dương lịch ${solar.year} nằm ngoài phạm vi hỗ trợ (${SUPPORTED_MIN_YEAR}–${SUPPORTED_MAX_YEAR}).`
    );
  }
  if (solar.month < 1 || solar.month > 12) {
    throw new LunarCalendarError(`Tháng dương lịch không hợp lệ: ${solar.month}.`);
  }
  const maxDay = getDaysInGregorianMonth(solar.year, solar.month);
  if (solar.day < 1 || solar.day > maxDay) {
    throw new LunarCalendarError(
      `Ngày dương lịch không hợp lệ: ${solar.day}/${solar.month}/${solar.year}.`
    );
  }
}

export function formatSolarIso(solar: SolarDate): string {
  assertValidSolarDate(solar);
  return `${pad4(solar.year)}-${pad2(solar.month)}-${pad2(solar.day)}`;
}

export function parseSolarIso(iso: string): SolarDate {
  if (typeof iso !== 'string') {
    throw new LunarCalendarError('Chuỗi ngày dương lịch phải có dạng YYYY-MM-DD.');
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) {
    throw new LunarCalendarError(`Định dạng ngày dương lịch không hợp lệ: "${iso}".`);
  }
  const solar: SolarDate = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
  assertValidSolarDate(solar);
  return solar;
}

/**
 * Returns the calendar date (YYYY-MM-DD) in Asia/Ho_Chi_Minh (fixed UTC+7, no DST),
 * completely independent of the host OS or JS runtime timezone.
 */
export function getVietnamDateParts(referenceDate: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  isoDate: string;
} {
  const timeMs = referenceDate.getTime();
  if (!Number.isFinite(timeMs)) {
    throw new LunarCalendarError('Đối tượng Date không hợp lệ.');
  }
  const vn = new Date(timeMs + VIETNAM_UTC_OFFSET_MS);
  const year = vn.getUTCFullYear();
  const month = vn.getUTCMonth() + 1;
  const day = vn.getUTCDate();
  const hour = vn.getUTCHours();
  const minute = vn.getUTCMinutes();
  const second = vn.getUTCSeconds();
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    isoDate: `${pad4(year)}-${pad2(month)}-${pad2(day)}`,
  };
}

export function getVietnamToday(referenceDate: Date = new Date()): SolarDate {
  const { year, month, day } = getVietnamDateParts(referenceDate);
  return { year, month, day };
}

export function getVietnamDateIso(referenceDate: Date = new Date()): string {
  return getVietnamDateParts(referenceDate).isoDate;
}

/**
 * Computes Julian Day Number (JDN) for a Gregorian date.
 */
export function jdFromDate(day: number, month: number, year: number): number {
  const a = INT((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  let jd =
    day +
    INT((153 * m + 2) / 5) +
    365 * y +
    INT(y / 4) -
    INT(y / 100) +
    INT(y / 400) -
    32045;
  if (jd < 2299161) {
    jd = day + INT((153 * m + 2) / 5) + 365 * y + INT(y / 4) - 32083;
  }
  return jd;
}

/**
 * Converts a Julian Day Number (JDN) back to a Gregorian SolarDate.
 */
export function jdToDate(jd: number): SolarDate {
  let a: number;
  let b: number;
  let c: number;
  if (jd > 2299160) {
    a = jd + 32044;
    b = INT((4 * a + 3) / 146097);
    c = a - INT((b * 146097) / 4);
  } else {
    b = 0;
    c = jd + 32082;
  }
  const d = INT((4 * c + 3) / 1461);
  const e = c - INT((1461 * d) / 4);
  const m = INT((5 * e + 2) / 153);
  const day = e - INT((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * INT(m / 10);
  const year = b * 100 + d - 4800 + INT(m / 10);
  return { year, month, day };
}

/**
 * Computes the time of the k-th new moon after the new moon of 1900-01-01 13:51 GMT.
 * Returns Julian Day Number of the day containing the new moon in the given timeZone.
 * Algorithm: Jean Meeus, Astronomical Algorithms (1998), adapted by Hồ Ngọc Đức.
 */
function getNewMoonDay(k: number, timeZone: number): number {
  const T = k / 1236.85;
  const T2 = T * T;
  const T3 = T2 * T;
  const dr = PI / 180;
  let Jd1 = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3;
  Jd1 = Jd1 + 0.00033 * Math.sin((166.56 + 132.87 * T - 0.009173 * T2) * dr);
  const M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3;
  const Mpr = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3;
  const F = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3;
  let C1 = (0.1734 - 0.000393 * T) * Math.sin(M * dr) + 0.0021 * Math.sin(2 * dr * M);
  C1 = C1 - 0.4068 * Math.sin(Mpr * dr) + 0.0161 * Math.sin(dr * 2 * Mpr);
  C1 = C1 - 0.0004 * Math.sin(dr * 3 * Mpr);
  C1 = C1 + 0.0104 * Math.sin(dr * 2 * F) - 0.0051 * Math.sin(dr * (M + Mpr));
  C1 = C1 - 0.0074 * Math.sin(dr * (M - Mpr)) + 0.0004 * Math.sin(dr * (2 * F + M));
  C1 = C1 - 0.0004 * Math.sin(dr * (2 * F - M)) - 0.0006 * Math.sin(dr * (2 * F + Mpr));
  C1 = C1 + 0.001 * Math.sin(dr * (2 * F - Mpr)) + 0.0005 * Math.sin(dr * (2 * Mpr + M));
  let deltat: number;
  if (T < -11) {
    deltat = 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3;
  } else {
    deltat = -0.000278 + 0.000265 * T + 0.000262 * T2;
  }
  const JdNew = Jd1 + C1 - deltat;
  return INT(JdNew + 0.5 + timeZone / 24);
}

/**
 * Computes the Sun's ecliptic longitude sector (0..11, each 30°) at 00:00 local time of dayNumber.
 * Sector 0 = Spring Equinox (0°..30°), Sector 9 = Winter Solstice (270°..300°).
 */
function getSunLongitudeSector(dayNumber: number, timeZone: number): number {
  const jdn = dayNumber - 0.5 - timeZone / 24;
  const T = (jdn - 2451545.0) / 36525;
  const T2 = T * T;
  const dr = PI / 180;
  const M = 357.5291 + 35999.0503 * T - 0.0001559 * T2 - 0.00000048 * T * T2;
  const L0 = 280.46645 + 36000.76983 * T + 0.0003032 * T2;
  let DL = (1.9146 - 0.004817 * T - 0.000014 * T2) * Math.sin(dr * M);
  DL = DL + (0.019993 - 0.000101 * T) * Math.sin(dr * 2 * M) + 0.00029 * Math.sin(dr * 3 * M);
  let L = L0 + DL;
  L = L * dr;
  L = L - PI * 2 * INT(L / (PI * 2));
  return INT((L / PI) * 6);
}

/**
 * Finds the JDN of the start of lunar month 11 (which contains Winter Solstice) for Gregorian year yy.
 */
function getLunarMonth11(yy: number, timeZone: number): number {
  const off = jdFromDate(31, 12, yy) - 2415021;
  const k = INT(off / 29.530588853);
  let nm = getNewMoonDay(k, timeZone);
  const sunLong = getSunLongitudeSector(nm, timeZone);
  if (sunLong >= 9) {
    nm = getNewMoonDay(k - 1, timeZone);
  }
  return nm;
}

/**
 * Finds the offset (1..12) of the leap month following lunar month 11 starting at JDN a11.
 */
function getLeapMonthOffset(a11: number, timeZone: number): number {
  const k = INT((a11 - 2415021.076998695) / 29.530588853 + 0.5);
  let last = 0;
  let i = 1;
  let arc = getSunLongitudeSector(getNewMoonDay(k + i, timeZone), timeZone);
  do {
    last = arc;
    i++;
    arc = getSunLongitudeSector(getNewMoonDay(k + i, timeZone), timeZone);
  } while (arc !== last && i < 14);
  return i - 1;
}

interface RawLunarConversion {
  lunarDay: number;
  lunarMonth: number;
  lunarYear: number;
  isLeapMonth: boolean;
  monthStartJdn: number;
  nextMonthStartJdn: number;
  dayNumber: number;
}

function convertSolarJdnToRawLunar(
  dayNumber: number,
  solarYear: number,
  timeZone: number
): RawLunarConversion {
  const k = INT((dayNumber - 2415021.076998695) / 29.530588853);
  let monthStart = getNewMoonDay(k + 1, timeZone);
  let monthIndexK = k + 1;
  if (monthStart > dayNumber) {
    monthStart = getNewMoonDay(k, timeZone);
    monthIndexK = k;
  }
  const nextMonthStart = getNewMoonDay(monthIndexK + 1, timeZone);

  let a11 = getLunarMonth11(solarYear, timeZone);
  let b11 = a11;
  let lunarYear: number;
  if (a11 >= monthStart) {
    lunarYear = solarYear;
    a11 = getLunarMonth11(solarYear - 1, timeZone);
  } else {
    lunarYear = solarYear + 1;
    b11 = getLunarMonth11(solarYear + 1, timeZone);
  }

  const lunarDay = dayNumber - monthStart + 1;
  const diff = INT((monthStart - a11) / 29);
  let isLeapMonth = false;
  let lunarMonth = diff + 11;

  if (b11 - a11 > 365) {
    const leapMonthDiff = getLeapMonthOffset(a11, timeZone);
    if (diff >= leapMonthDiff) {
      lunarMonth = diff + 10;
      if (diff === leapMonthDiff) {
        isLeapMonth = true;
      }
    }
  }

  if (lunarMonth > 12) {
    lunarMonth = lunarMonth - 12;
  }
  if (lunarMonth >= 11 && diff < 4) {
    lunarYear -= 1;
  }

  return {
    lunarDay,
    lunarMonth,
    lunarYear,
    isLeapMonth,
    monthStartJdn: monthStart,
    nextMonthStartJdn: nextMonthStart,
    dayNumber,
  };
}

/**
 * Converts a Gregorian SolarDate into Vietnamese LunarDate (UTC+7).
 */
export function solarToLunarVN(solar: SolarDate): LunarDate {
  assertValidSolarDate(solar);
  const dayNumber = jdFromDate(solar.day, solar.month, solar.year);
  const raw = convertSolarJdnToRawLunar(dayNumber, solar.year, VIETNAM_UTC_OFFSET_HOURS);

  const length = raw.nextMonthStartJdn - raw.monthStartJdn;
  if (length !== 29 && length !== 30) {
    throw new LunarCalendarError(
      `Độ dài tháng âm lịch bất thường (${length} ngày) tại ${formatSolarIso(solar)}.`
    );
  }
  const monthLength: 29 | 30 = length;
  const isFullMonth = monthLength === 30;
  const isTetDay1 = raw.lunarMonth === 1 && !raw.isLeapMonth && raw.lunarDay === 1;

  // Giao thừa is strictly the final day of the lunar year (day before 01/01 of next lunar year).
  // Even in the hypothetical edge case of a leap 12th month, checking the next day's lunar date
  // guarantees exact Lunar New Year Eve detection (29 Tết or 30 Tết).
  const nextSolar = jdToDate(dayNumber + 1);
  const nextRaw = convertSolarJdnToRawLunar(
    dayNumber + 1,
    nextSolar.year,
    VIETNAM_UTC_OFFSET_HOURS
  );
  const isLunarNewYearEve =
    nextRaw.lunarMonth === 1 && !nextRaw.isLeapMonth && nextRaw.lunarDay === 1;

  return {
    year: raw.lunarYear,
    month: raw.lunarMonth,
    day: raw.lunarDay,
    isLeapMonth: raw.isLeapMonth,
    monthType: raw.isLeapMonth ? 'leap' : 'regular',
    monthLength,
    isFullMonth,
    isLunarNewYearEve,
    isTetDay1,
    isMung1: raw.lunarDay === 1,
    isRam: raw.lunarDay === 15,
    isReminderDay: raw.lunarDay === 14 || raw.lunarDay === 28,
    julianDayNumber: dayNumber,
  };
}

/**
 * Returns the leap month number (1..12) of a Vietnamese lunar year, or null if not a leap year.
 */
export function getLunarLeapMonthVN(lunarYear: number): number | null {
  if (!Number.isInteger(lunarYear) || lunarYear < SUPPORTED_MIN_YEAR || lunarYear > SUPPORTED_MAX_YEAR) {
    throw new LunarCalendarError(
      `Năm âm lịch ${lunarYear} nằm ngoài phạm vi hỗ trợ (${SUPPORTED_MIN_YEAR}–${SUPPORTED_MAX_YEAR}).`
    );
  }
  // Check the sui starting at lunar month 11 of (lunarYear - 1) and the sui starting at month 11 of lunarYear
  const prevA11 = getLunarMonth11(lunarYear - 1, VIETNAM_UTC_OFFSET_HOURS);
  const currA11 = getLunarMonth11(lunarYear, VIETNAM_UTC_OFFSET_HOURS);
  const nextA11 = getLunarMonth11(lunarYear + 1, VIETNAM_UTC_OFFSET_HOURS);

  // Months 1..10 belong to sui [prevA11, currA11)
  if (currA11 - prevA11 > 365) {
    const leapOff = getLeapMonthOffset(prevA11, VIETNAM_UTC_OFFSET_HOURS);
    if (leapOff >= 3) {
      return leapOff - 2;
    }
  }

  // Months 11..12 belong to sui [currA11, nextA11)
  if (nextA11 - currA11 > 365) {
    const leapOff = getLeapMonthOffset(currA11, VIETNAM_UTC_OFFSET_HOURS);
    if (leapOff === 1) {
      return 11;
    }
    if (leapOff === 2) {
      return 12;
    }
  }

  return null;
}

/**
 * Converts a Vietnamese Lunar date back to a Gregorian SolarDate (UTC+7).
 * Strictly validates that the requested leap month exists and that the lunar day
 * does not exceed the actual month length (29 or 30 days).
 */
export function lunarToSolarVN(input: {
  year: number;
  month: number;
  day: number;
  isLeapMonth?: boolean;
}): SolarDate {
  const { year, month, day, isLeapMonth = false } = input;
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new LunarCalendarError('Ngày âm lịch phải là các số nguyên hợp lệ.');
  }
  if (year < SUPPORTED_MIN_YEAR || year > SUPPORTED_MAX_YEAR) {
    throw new LunarCalendarError(
      `Năm âm lịch ${year} nằm ngoài phạm vi hỗ trợ (${SUPPORTED_MIN_YEAR}–${SUPPORTED_MAX_YEAR}).`
    );
  }
  if (month < 1 || month > 12) {
    throw new LunarCalendarError(`Tháng âm lịch không hợp lệ: ${month}.`);
  }
  if (day < 1 || day > 30) {
    throw new LunarCalendarError(`Ngày âm lịch không hợp lệ: ${day}.`);
  }

  let a11: number;
  let b11: number;
  if (month < 11) {
    a11 = getLunarMonth11(year - 1, VIETNAM_UTC_OFFSET_HOURS);
    b11 = getLunarMonth11(year, VIETNAM_UTC_OFFSET_HOURS);
  } else {
    a11 = getLunarMonth11(year, VIETNAM_UTC_OFFSET_HOURS);
    b11 = getLunarMonth11(year + 1, VIETNAM_UTC_OFFSET_HOURS);
  }

  const k = INT(0.5 + (a11 - 2415021.076998695) / 29.530588853);
  let off = month - 11;
  if (off < 0) {
    off += 12;
  }

  if (b11 - a11 > 365) {
    const leapOff = getLeapMonthOffset(a11, VIETNAM_UTC_OFFSET_HOURS);
    let leapMonth = leapOff - 2;
    if (leapMonth <= 0) {
      leapMonth += 12;
    }
    if (isLeapMonth && month !== leapMonth) {
      throw new LunarCalendarError(
        `Năm âm lịch ${year} không có tháng ${month} nhuận.`
      );
    }
    if (isLeapMonth || off >= leapOff) {
      off += 1;
    }
  } else if (isLeapMonth) {
    throw new LunarCalendarError(`Năm âm lịch ${year} không phải năm nhuận.`);
  }

  const monthStart = getNewMoonDay(k + off, VIETNAM_UTC_OFFSET_HOURS);
  const nextMonthStart = getNewMoonDay(k + off + 1, VIETNAM_UTC_OFFSET_HOURS);
  const monthLength = nextMonthStart - monthStart;

  if (day > monthLength) {
    throw new LunarCalendarError(
      `Tháng ${month}${isLeapMonth ? ' nhuận' : ''} năm ${year} là tháng thiếu (${monthLength} ngày), không có ngày ${day}.`
    );
  }

  const solar = jdToDate(monthStart + day - 1);

  // Self-consistency guard: round-trip verify output within supported range
  if (solar.year >= SUPPORTED_MIN_YEAR && solar.year <= SUPPORTED_MAX_YEAR) {
    const verify = solarToLunarVN(solar);
    if (
      verify.year !== year ||
      verify.month !== month ||
      verify.day !== day ||
      verify.isLeapMonth !== isLeapMonth
    ) {
      throw new LunarCalendarError(
        `Không thể xác nhận quy đổi âm lịch ${day}/${month}${isLeapMonth ? 'N' : ''}/${year}.`
      );
    }
  }

  return solar;
}

/**
 * Returns the Can Chi (Sexagenary cycle) name of a lunar year (e.g. 2026 -> "Bính Ngọ").
 */
export function getCanChiYear(lunarYear: number): string {
  if (!Number.isInteger(lunarYear) || lunarYear < SUPPORTED_MIN_YEAR || lunarYear > SUPPORTED_MAX_YEAR) {
    throw new LunarCalendarError(
      `Năm âm lịch ${lunarYear} nằm ngoài phạm vi hỗ trợ (${SUPPORTED_MIN_YEAR}–${SUPPORTED_MAX_YEAR}).`
    );
  }
  const stem = HEAVENLY_STEMS[((lunarYear + 6) % 10 + 10) % 10];
  const branch = EARTHLY_BRANCHES[((lunarYear + 8) % 12 + 12) % 12];
  return `${stem} ${branch}`;
}

/**
 * Returns the Can Chi name of a lunar month (Ngũ Hổ Độn rule).
 */
export function getCanChiMonth(lunarYear: number, lunarMonth: number): string {
  if (!Number.isInteger(lunarMonth) || lunarMonth < 1 || lunarMonth > 12) {
    throw new LunarCalendarError(`Tháng âm lịch không hợp lệ: ${lunarMonth}.`);
  }
  const stem = HEAVENLY_STEMS[((lunarYear * 12 + lunarMonth + 3) % 10 + 10) % 10];
  const branch = EARTHLY_BRANCHES[(lunarMonth + 1) % 12];
  return `${stem} ${branch}`;
}

/**
 * Returns the Can Chi name of a calendar day from its Julian Day Number.
 */
export function getCanChiDay(julianDayNumber: number): string {
  if (!Number.isInteger(julianDayNumber)) {
    throw new LunarCalendarError('Julian Day Number phải là số nguyên.');
  }
  const stem = HEAVENLY_STEMS[((julianDayNumber + 9) % 10 + 10) % 10];
  const branch = EARTHLY_BRANCHES[((julianDayNumber + 1) % 12 + 12) % 12];
  return `${stem} ${branch}`;
}

export function getWeekdayIndexFromJdn(jdn: number): number {
  // JDN 0 was Monday, so (jdn % 7) gives Monday = 0 .. Sunday = 6
  return ((jdn % 7) + 7) % 7;
}

export function getLunarSpecialLabel(lunar: LunarDate): string | null {
  if (lunar.isTetDay1) return 'Mùng 1 Tết';
  if (lunar.isLunarNewYearEve) return `Giao thừa (${lunar.day} Tết)`;
  if (!lunar.isLeapMonth && lunar.month === 1 && lunar.day === 2) return 'Mùng 2 Tết';
  if (!lunar.isLeapMonth && lunar.month === 1 && lunar.day === 3) return 'Mùng 3 Tết';
  if (!lunar.isLeapMonth && lunar.month === 1 && lunar.day === 15) return 'Rằm tháng Giêng';
  if (!lunar.isLeapMonth && lunar.month === 4 && lunar.day === 15) return 'Phật Đản';
  if (!lunar.isLeapMonth && lunar.month === 7 && lunar.day === 15) return 'Vu Lan';
  if (!lunar.isLeapMonth && lunar.month === 8 && lunar.day === 15) return 'Trung Thu';
  if (lunar.day === 1) {
    return lunar.isLeapMonth ? `Mùng 1/${lunar.month} (Nhuận)` : `Mùng 1/${lunar.month}`;
  }
  if (lunar.day === 15) {
    return lunar.isLeapMonth ? `Rằm/${lunar.month} (Nhuận)` : `Rằm/${lunar.month}`;
  }
  return null;
}

export function getCalendarDayInfo(solar: SolarDate): LunarCalendarDayInfo {
  assertValidSolarDate(solar);
  const lunar = solarToLunarVN(solar);
  const weekdayIndex = getWeekdayIndexFromJdn(lunar.julianDayNumber);
  return {
    solar: { ...solar },
    solarIso: formatSolarIso(solar),
    weekdayIndex,
    weekdayName: WEEKDAY_NAMES_VI[weekdayIndex],
    lunar,
    canChi: {
      year: getCanChiYear(lunar.year),
      month: getCanChiMonth(lunar.year, lunar.month),
      day: getCanChiDay(lunar.julianDayNumber),
    },
    specialLabel: getLunarSpecialLabel(lunar),
  };
}

/**
 * Formats a concise Vietnamese lunar date label for calendar cells or badges.
 */
export function formatLunarShort(lunar: LunarDate, forceMonth = false): string {
  const showMonth = forceMonth || lunar.day === 1;
  if (!showMonth) {
    return String(lunar.day);
  }
  return lunar.isLeapMonth
    ? `${lunar.day}/${lunar.month}N`
    : `${lunar.day}/${lunar.month}`;
}

export function formatLunarFull(lunar: LunarDate): string {
  const monthText =
    lunar.month === 1 && !lunar.isLeapMonth
      ? 'tháng Giêng'
      : lunar.month === 12 && !lunar.isLeapMonth
      ? 'tháng Chạp'
      : `tháng ${lunar.month}${lunar.isLeapMonth ? ' nhuận' : ''}`;
  const dayPrefix = lunar.day <= 10 ? `Mùng ${lunar.day}` : `Ngày ${lunar.day}`;
  return `${dayPrefix} ${monthText} năm ${getCanChiYear(lunar.year)} (${lunar.year})`;
}

export function formatSolarDisplayVN(solar: SolarDate): string {
  assertValidSolarDate(solar);
  return `${pad2(solar.day)}/${pad2(solar.month)}/${solar.year}`;
}

export function buildLunarReminderEventKey(lunar: Pick<LunarDate, 'year' | 'month' | 'day' | 'isLeapMonth'>): string {
  const leapFlag = lunar.isLeapMonth ? 'L' : 'N';
  return `evt_lunar_${lunar.year}_${pad2(lunar.month)}_${leapFlag}_${pad2(lunar.day)}`;
}

/**
 * Builds the 42-cell (6-week, Monday-first) Gregorian month grid enriched with Vietnamese lunar data.
 */
export function buildSolarMonthGrid(
  year: number,
  month: number
): Array<LunarCalendarDayInfo & { inCurrentMonth: boolean }> {
  assertValidSolarDate({ year, month, day: 1 });
  const firstJdn = jdFromDate(1, month, year);
  const firstWeekday = getWeekdayIndexFromJdn(firstJdn); // Monday = 0 .. Sunday = 6
  const startJdn = firstJdn - firstWeekday;

  const daysInMonth = getDaysInGregorianMonth(year, month);
  const totalCells = firstWeekday + daysInMonth > 35 ? 42 : 35;

  const cells: Array<LunarCalendarDayInfo & { inCurrentMonth: boolean }> = [];
  for (let i = 0; i < totalCells; i++) {
    const solar = jdToDate(startJdn + i);
    const info = getCalendarDayInfo(solar);
    cells.push({
      ...info,
      inCurrentMonth: solar.year === year && solar.month === month,
    });
  }
  return cells;
}

/**
 * Returns the upcoming Vietnamese lunar reminder dates (default: 14th and 28th of every lunar month,
 * including leap months by default) starting from `fromSolar` (inclusive).
 */
export function getUpcomingLunarReminders(
  fromSolar: SolarDate,
  options: UpcomingReminderOptions = {}
): LunarReminderOccurrence[] {
  assertValidSolarDate(fromSolar);
  const count = options.count ?? 4;
  const includeLeapMonths = options.includeLeapMonths ?? true;
  const reminderDays = options.reminderDays ?? DEFAULT_REMINDER_DAYS;
  const hourVN = options.hourVN ?? DEFAULT_REMINDER_HOUR_VN;
  const minuteVN = options.minuteVN ?? DEFAULT_REMINDER_MINUTE_VN;

  if (!Number.isInteger(count) || count < 0) {
    throw new LunarCalendarError('Số lượng ngày nhắc (count) phải là số nguyên không âm.');
  }
  if (!Number.isInteger(hourVN) || hourVN < 0 || hourVN > 23) {
    throw new LunarCalendarError('Giờ nhắc (hourVN) phải nằm trong khoảng 0–23.');
  }
  if (!Number.isInteger(minuteVN) || minuteVN < 0 || minuteVN > 59) {
    throw new LunarCalendarError('Phút nhắc (minuteVN) phải nằm trong khoảng 0–59.');
  }
  if (count === 0 || reminderDays.length === 0) {
    return [];
  }

  const reminderDaySet = new Set(reminderDays);
  const startJdn = jdFromDate(fromSolar.day, fromSolar.month, fromSolar.year);
  const maxSearchDays = options.maxSearchDays ?? Math.max(400, count * 25);
  const scheduledTimeVN = `${pad2(hourVN)}:${pad2(minuteVN)}`;

  const results: LunarReminderOccurrence[] = [];
  for (let offset = 0; offset <= maxSearchDays && results.length < count; offset++) {
    const currentJdn = startJdn + offset;
    const solar = jdToDate(currentJdn);
    if (solar.year > SUPPORTED_MAX_YEAR) {
      break;
    }
    const lunar = solarToLunarVN(solar);
    if (!reminderDaySet.has(lunar.day)) {
      continue;
    }
    if (!includeLeapMonths && lunar.isLeapMonth) {
      continue;
    }
    const weekdayName = WEEKDAY_NAMES_VI[getWeekdayIndexFromJdn(currentJdn)];
    const monthSuffix = lunar.isLeapMonth ? ' (nhuận)' : '';
    results.push({
      eventKey: buildLunarReminderEventKey(lunar),
      lunar,
      solar,
      solarIso: formatSolarIso(solar),
      weekdayName,
      reminderDay: lunar.day,
      scheduledTimeVN,
      timezone: VIETNAM_TIMEZONE,
      daysUntil: offset,
      label: `Ngày ${lunar.day}/${lunar.month}${monthSuffix} âm lịch`,
    });
  }

  return results;
}
