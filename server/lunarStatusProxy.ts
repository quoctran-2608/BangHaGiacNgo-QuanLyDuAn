import express, { type Request, type Response } from 'express';

export const DEFAULT_LUNAR_WORKER_HEALTH_URL =
  'https://tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev/health';

export const EXPECTED_LUNAR_WORKER_SERVICE = 'tbhgn-notifier-worker';
export const EXPECTED_LUNAR_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const DEFAULT_CACHE_TTL_MS = 60_000;
export const DEFAULT_STALE_MAX_AGE_MS = 30 * 60_000;
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 5_000;
export const DEFAULT_FAILURE_COOLDOWN_MS = 5_000;
export const MAX_UPSTREAM_BODY_BYTES = 16_384;

const SCHEDULE_WINDOW_REGEX = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export interface VerifiedLunarHealthData {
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

export type LunarStatusReasonCode =
  | 'OK'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_HTTP_ERROR'
  | 'UPSTREAM_NETWORK_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_SCHEMA';

export interface LunarStatusProxyResponse {
  freshness: 'fresh' | 'stale' | 'unknown';
  verifiedAt: string | null;
  checkedAt: string;
  cacheAgeSec: number | null;
  health: VerifiedLunarHealthData | null;
  reasonCode: LunarStatusReasonCode;
}

export interface VerifiedCaller {
  uid: string;
  email?: string;
}

export interface LunarStatusProxyOptions {
  verifyFirebaseIdToken: (idToken: string) => Promise<VerifiedCaller>;
  upstreamUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  cacheTtlMs?: number;
  staleMaxAgeMs?: number;
  upstreamTimeoutMs?: number;
  failureCooldownMs?: number;
  rateLimitWindowMs?: number;
  maxRequestsPerUidPerWindow?: number;
  maxRequestsPerIpPerWindow?: number;
}

interface CacheEntry {
  health: VerifiedLunarHealthData;
  verifiedAtMs: number;
}

interface RateBucket {
  count: number;
  resetAtMs: number;
}

const MAX_RATE_BUCKETS = 2000;

/**
 * Validates that an upstream health URL is strictly HTTPS and points to the
 * allowlisted Cloudflare Workers domain (prevents SSRF via misconfiguration).
 */
export function validateUpstreamHealthUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid lunar worker health URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Lunar worker health URL must use HTTPS.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Lunar worker health URL must not include credentials.');
  }

  const host = parsed.hostname.toLowerCase();
  const isAllowedHost =
    host === 'tbhgn-notifier-worker.tieuphongdaonhan01051974.workers.dev' ||
    (host.endsWith('.workers.dev') && host.length > '.workers.dev'.length);

  if (!isAllowedHost) {
    throw new Error('Lunar worker health URL host is not allowlisted.');
  }

  if (parsed.pathname !== '/health') {
    throw new Error('Lunar worker health URL path must be /health.');
  }

  return parsed.toString();
}

/**
 * Strictly validates and whitelists the upstream /health JSON payload.
 * Drops all extra/unknown fields so no accidental debug or secret fields can leak.
 */
export function validateWorkerHealthPayload(
  raw: unknown
): VerifiedLunarHealthData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const obj = raw as Record<string, unknown>;

  if (obj.ok !== true) return null;
  if (obj.service !== EXPECTED_LUNAR_WORKER_SERVICE) return null;
  if (
    typeof obj.version !== 'string' ||
    obj.version.trim().length === 0 ||
    obj.version.length > 32
  ) {
    return null;
  }
  if (typeof obj.schedulerConfigured !== 'boolean') return null;
  if (typeof obj.enabled !== 'boolean') return null;
  if (obj.timezone !== EXPECTED_LUNAR_TIMEZONE) return null;
  if (typeof obj.includeLeapMonths !== 'boolean') return null;

  if (
    typeof obj.scheduleWindowVN !== 'string' ||
    !SCHEDULE_WINDOW_REGEX.test(obj.scheduleWindowVN)
  ) {
    return null;
  }

  if (
    !Array.isArray(obj.reminderDays) ||
    obj.reminderDays.length === 0 ||
    obj.reminderDays.length > 10
  ) {
    return null;
  }

  const reminderDays: number[] = [];
  for (const day of obj.reminderDays) {
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 30) {
      return null;
    }
    if (!reminderDays.includes(day)) {
      reminderDays.push(day);
    }
  }
  reminderDays.sort((a, b) => a - b);

  // Return strictly whitelisted properties only.
  return {
    ok: true,
    service: EXPECTED_LUNAR_WORKER_SERVICE,
    version: obj.version.trim(),
    schedulerConfigured: obj.schedulerConfigured,
    enabled: obj.enabled,
    timezone: EXPECTED_LUNAR_TIMEZONE,
    reminderDays,
    scheduleWindowVN: obj.scheduleWindowVN,
    includeLeapMonths: obj.includeLeapMonths,
  };
}

class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, RateBucket>();

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number,
    private readonly now: () => number
  ) {}

  check(key: string): { allowed: boolean; retryAfterSec: number } {
    const currentMs = this.now();
    const existing = this.buckets.get(key);

    if (!existing || currentMs >= existing.resetAtMs) {
      if (this.buckets.size >= MAX_RATE_BUCKETS) {
        this.evictExpired(currentMs);
      }
      this.buckets.set(key, {
        count: 1,
        resetAtMs: currentMs + this.windowMs,
      });
      return { allowed: true, retryAfterSec: 0 };
    }

    if (existing.count >= this.maxRequests) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((existing.resetAtMs - currentMs) / 1000)
      );
      return { allowed: false, retryAfterSec };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }

  private evictExpired(currentMs: number): void {
    for (const [key, bucket] of this.buckets.entries()) {
      if (currentMs >= bucket.resetAtMs) {
        this.buckets.delete(key);
      }
    }
    // If still full, evict oldest entries
    if (this.buckets.size >= MAX_RATE_BUCKETS) {
      const overflow = this.buckets.size - Math.floor(MAX_RATE_BUCKETS * 0.75);
      let removed = 0;
      for (const key of this.buckets.keys()) {
        this.buckets.delete(key);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }
}

export class LunarStatusProxyService {
  private readonly upstreamUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly cacheTtlMs: number;
  private readonly staleMaxAgeMs: number;
  private readonly upstreamTimeoutMs: number;
  private readonly failureCooldownMs: number;

  private lastVerified: CacheEntry | null = null;
  private lastFailureAtMs: number | null = null;
  private lastFailureReason: LunarStatusReasonCode = 'UPSTREAM_NETWORK_ERROR';
  private inFlight: Promise<LunarStatusProxyResponse> | null = null;

  constructor(
    options: Pick<
      LunarStatusProxyOptions,
      | 'upstreamUrl'
      | 'fetchImpl'
      | 'now'
      | 'cacheTtlMs'
      | 'staleMaxAgeMs'
      | 'upstreamTimeoutMs'
      | 'failureCooldownMs'
    > = {}
  ) {
    this.upstreamUrl = validateUpstreamHealthUrl(
      options.upstreamUrl ?? DEFAULT_LUNAR_WORKER_HEALTH_URL
    );
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.staleMaxAgeMs = options.staleMaxAgeMs ?? DEFAULT_STALE_MAX_AGE_MS;
    this.upstreamTimeoutMs = options.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
    this.failureCooldownMs = options.failureCooldownMs ?? DEFAULT_FAILURE_COOLDOWN_MS;
  }

  async getStatus(): Promise<LunarStatusProxyResponse> {
    const currentMs = this.now();

    // 1. Serve fresh cached verification within TTL
    if (this.lastVerified) {
      const ageMs = Math.max(0, currentMs - this.lastVerified.verifiedAtMs);
      if (ageMs < this.cacheTtlMs) {
        return {
          freshness: 'fresh',
          verifiedAt: new Date(this.lastVerified.verifiedAtMs).toISOString(),
          checkedAt: new Date(currentMs).toISOString(),
          cacheAgeSec: Math.floor(ageMs / 1000),
          health: this.lastVerified.health,
          reasonCode: 'OK',
        };
      }
    }

    // 2. Short cooldown right after an upstream failure to prevent upstream storms
    if (
      this.lastFailureAtMs !== null &&
      currentMs - this.lastFailureAtMs < this.failureCooldownMs
    ) {
      return this.buildFailureResponse(currentMs, this.lastFailureReason);
    }

    // 3. Single-flight coalescing across concurrent requests
    if (this.inFlight) {
      return this.inFlight;
    }

    const promise = this.fetchAndUpdate().finally(() => {
      this.inFlight = null;
    });
    this.inFlight = promise;
    return promise;
  }

  private async fetchAndUpdate(): Promise<LunarStatusProxyResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.upstreamTimeoutMs);

    let reasonCode: LunarStatusReasonCode = 'UPSTREAM_NETWORK_ERROR';

    try {
      // Zero client headers/cookies/secrets forwarded; redirect disabled against SSRF.
      const response = await this.fetchImpl(this.upstreamUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
        redirect: 'error',
        signal: controller.signal,
      });

      if (!response.ok) {
        reasonCode = 'UPSTREAM_HTTP_ERROR';
        return this.recordFailure(reasonCode);
      }

      const rawText = await response.text();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_UPSTREAM_BODY_BYTES) {
        reasonCode = 'INVALID_SCHEMA';
        return this.recordFailure(reasonCode);
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        reasonCode = 'INVALID_JSON';
        return this.recordFailure(reasonCode);
      }

      const validated = validateWorkerHealthPayload(parsed);
      if (!validated) {
        reasonCode = 'INVALID_SCHEMA';
        return this.recordFailure(reasonCode);
      }

      const verifiedAtMs = this.now();
      this.lastVerified = {
        health: validated,
        verifiedAtMs,
      };
      this.lastFailureAtMs = null;

      return {
        freshness: 'fresh',
        verifiedAt: new Date(verifiedAtMs).toISOString(),
        checkedAt: new Date(verifiedAtMs).toISOString(),
        cacheAgeSec: 0,
        health: validated,
        reasonCode: 'OK',
      };
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        reasonCode = 'UPSTREAM_TIMEOUT';
      } else {
        reasonCode = 'UPSTREAM_NETWORK_ERROR';
      }
      return this.recordFailure(reasonCode);
    } finally {
      clearTimeout(timer);
    }
  }

  private recordFailure(reasonCode: LunarStatusReasonCode): LunarStatusProxyResponse {
    const nowMs = this.now();
    this.lastFailureAtMs = nowMs;
    this.lastFailureReason = reasonCode;
    return this.buildFailureResponse(nowMs, reasonCode);
  }

  private buildFailureResponse(
    nowMs: number,
    reasonCode: LunarStatusReasonCode
  ): LunarStatusProxyResponse {
    if (this.lastVerified) {
      const ageMs = Math.max(0, nowMs - this.lastVerified.verifiedAtMs);
      if (ageMs <= this.staleMaxAgeMs) {
        return {
          freshness: 'stale',
          verifiedAt: new Date(this.lastVerified.verifiedAtMs).toISOString(),
          checkedAt: new Date(nowMs).toISOString(),
          cacheAgeSec: Math.floor(ageMs / 1000),
          health: this.lastVerified.health,
          reasonCode,
        };
      }
    }

    return {
      freshness: 'unknown',
      verifiedAt: null,
      checkedAt: new Date(nowMs).toISOString(),
      cacheAgeSec: null,
      health: null,
      reasonCode,
    };
  }
}

function getClientIp(req: Request): string {
  const ip = typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim() : 'unknown';
  return ip;
}

export function createLunarStatusHandler(options: LunarStatusProxyOptions) {
  const now = options.now ?? (() => Date.now());
  const windowMs = options.rateLimitWindowMs ?? 60_000;
  const uidLimiter = new SlidingWindowRateLimiter(
    windowMs,
    options.maxRequestsPerUidPerWindow ?? 30,
    now
  );
  const ipLimiter = new SlidingWindowRateLimiter(
    windowMs,
    options.maxRequestsPerIpPerWindow ?? 60,
    now
  );

  const service = new LunarStatusProxyService(options);

  return async function handleLunarStatus(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const ipKey = getClientIp(req);
    const ipCheck = ipLimiter.check(ipKey);
    if (!ipCheck.allowed) {
      res.setHeader('Retry-After', String(ipCheck.retryAfterSec));
      res.status(429).json({
        error: 'Quá nhiều yêu cầu kiểm tra trạng thái. Vui lòng thử lại sau.',
      });
      return;
    }

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({
        error: 'Yêu cầu đăng nhập để xem trạng thái lịch nhắc.',
      });
      return;
    }

    let caller: VerifiedCaller;
    try {
      caller = await options.verifyFirebaseIdToken(token);
    } catch {
      res.status(401).json({
        error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
      });
      return;
    }

    const uidCheck = uidLimiter.check(caller.uid);
    if (!uidCheck.allowed) {
      res.setHeader('Retry-After', String(uidCheck.retryAfterSec));
      res.status(429).json({
        error: 'Quá nhiều yêu cầu kiểm tra trạng thái. Vui lòng thử lại sau.',
      });
      return;
    }

    const result = await service.getStatus();
    res.status(200).json(result);
  };
}

export function mountLunarStatusProxy(
  app: express.Express,
  options: LunarStatusProxyOptions
): void {
  const handler = createLunarStatusHandler(options);
  app.get('/api/lunar-reminder/status', handler);
}
