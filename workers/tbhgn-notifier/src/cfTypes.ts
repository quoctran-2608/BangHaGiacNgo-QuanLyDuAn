/**
 * Minimal Cloudflare Workers & SQLite Durable Object ambient interfaces.
 * Keeps `workers/tbhgn-notifier` type-safe under both root `tsc --noEmit`
 * (without adding root dependencies) and Cloudflare Wrangler builds.
 */

export interface SqlStorageCursor<T = Record<string, unknown>> {
  toArray(): T[];
  one(): T;
  readonly rowsRead: number;
  readonly rowsWritten: number;
}

export interface SqlStorage {
  exec<T = Record<string, unknown>>(
    query: string,
    ...bindings: unknown[]
  ): SqlStorageCursor<T>;
}

export interface DurableObjectStorageLike {
  readonly sql: SqlStorage;
  transactionSync?<T>(closure: () => T): T;
}

export interface DurableObjectStateLike {
  readonly storage: DurableObjectStorageLike;
  blockConcurrencyWhile?<T>(callback: () => Promise<T>): Promise<T>;
}

export interface DurableObjectStubLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

export interface ScheduledControllerLike {
  readonly cron: string;
  readonly scheduledTime: number;
  noRetry?(): void;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface WorkerEnv {
  LUNAR_REMINDER_DO: DurableObjectNamespaceLike;

  // Non-secret runtime vars
  SERVICE_NAME?: string;
  SERVICE_VERSION?: string;
  LUNAR_REMINDER_ENABLED?: string;
  LUNAR_REMINDER_HOUR?: string;
  LUNAR_REMINDER_MINUTE?: string;
  LUNAR_REMINDER_WINDOW_END_HOUR?: string;
  LUNAR_REMINDER_WINDOW_END_MINUTE?: string;
  LUNAR_REMINDER_INCLUDE_LEAP_MONTHS?: string;
  LUNAR_REMINDER_RETENTION_DAYS?: string;
  TBHGN_APP_URL?: string;
  ADMIN_TEST_SEND_ENABLED?: string;
  TASK_NOTIFICATIONS_ENABLED?: string;

  // Cloudflare Secrets (NEVER stored in wrangler.toml, frontend, Git, or logs)
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  TELEGRAM_THREAD_ID?: string;
  ADMIN_HMAC_SECRET?: string;
  TASK_NOTIFY_HMAC_SECRET?: string;
}

export interface WorkerConfig {
  serviceName: string;
  serviceVersion: string;
  enabled: boolean;
  reminderHourVN: number;
  reminderMinuteVN: number;
  windowEndHourVN: number;
  windowEndMinuteVN: number;
  includeLeapMonths: boolean;
  retentionDays: number;
  appUrl: string;
  adminTestSendEnabled: boolean;
  taskNotificationsEnabled: boolean;
  reminderDays: readonly number[];
}

const DEFAULT_APP_URL = 'https://duan.banghadengiacngo.io.vn';

function parseBool(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === '') return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return defaultValue;
}

function parseIntInRange(
  value: string | undefined,
  min: number,
  max: number,
  defaultValue: number
): number {
  if (value === undefined || value.trim() === '') return defaultValue;
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return defaultValue;
  }
  return parsed;
}

export function sanitizeHttpsAppUrl(raw: string | undefined): string {
  const candidate = (raw ?? '').trim();
  if (!candidate) return DEFAULT_APP_URL;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') {
      return DEFAULT_APP_URL;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host === '169.254.169.254'
    ) {
      return DEFAULT_APP_URL;
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return DEFAULT_APP_URL;
  }
}

export function parseWorkerConfig(env: Partial<WorkerEnv>): WorkerConfig {
  const reminderHourVN = parseIntInRange(env.LUNAR_REMINDER_HOUR, 0, 23, 7);
  const reminderMinuteVN = parseIntInRange(env.LUNAR_REMINDER_MINUTE, 0, 59, 0);
  const rawEndHour = parseIntInRange(env.LUNAR_REMINDER_WINDOW_END_HOUR, 0, 23, 12);
  const rawEndMinute = parseIntInRange(env.LUNAR_REMINDER_WINDOW_END_MINUTE, 0, 59, 0);

  const startTotal = reminderHourVN * 60 + reminderMinuteVN;
  const endTotal = rawEndHour * 60 + rawEndMinute;
  const windowEndHourVN = endTotal >= startTotal ? rawEndHour : reminderHourVN;
  const windowEndMinuteVN = endTotal >= startTotal ? rawEndMinute : Math.min(59, reminderMinuteVN + 30);

  return {
    serviceName: (env.SERVICE_NAME ?? 'tbhgn-notifier-worker').trim() || 'tbhgn-notifier-worker',
    serviceVersion: (env.SERVICE_VERSION ?? '2.0.0-phase2').trim() || '2.0.0-phase2',
    enabled: parseBool(env.LUNAR_REMINDER_ENABLED, false),
    reminderHourVN,
    reminderMinuteVN,
    windowEndHourVN,
    windowEndMinuteVN,
    includeLeapMonths: parseBool(env.LUNAR_REMINDER_INCLUDE_LEAP_MONTHS, true),
    retentionDays: parseIntInRange(env.LUNAR_REMINDER_RETENTION_DAYS, 35, 3650, 400),
    appUrl: sanitizeHttpsAppUrl(env.TBHGN_APP_URL),
    adminTestSendEnabled: parseBool(env.ADMIN_TEST_SEND_ENABLED, false),
    taskNotificationsEnabled: parseBool(env.TASK_NOTIFICATIONS_ENABLED, false),
    reminderDays: [14, 28] as const,
  };
}
