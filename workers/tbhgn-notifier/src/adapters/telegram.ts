/**
 * Telegram Bot API Adapter (sendMessage ONLY)
 *
 * Strictly uses `POST https://api.telegram.org/bot<TOKEN>/sendMessage`.
 * NEVER calls `setWebhook`, `deleteWebhook`, or `getUpdates` so the existing
 * `zoom-su-phu-giang` Worker sharing the same Telegram Bot is completely unaffected.
 *
 * Security & Reliability:
 * - Never includes `botToken` or raw Telegram API URL in errors, logs, or return values.
 * - Distinguishes `sent`, `retryable_error` (429 rate-limit rejection only),
 *   `permanent_error` (400 / 401 / 403 / 404 / 200 ok=false), and
 *   `delivery_unknown` (timeout, network drop, HTTP 5xx ambiguous server responses,
 *   truncated/invalid 200 response) so ambiguous outcomes are never blindly retried
 *   into duplicate messages.
 */

export type TelegramSendOutcome =
  | 'sent'
  | 'retryable_error'
  | 'permanent_error'
  | 'delivery_unknown';

export interface TelegramSendResult {
  outcome: TelegramSendOutcome;
  httpStatus: number | null;
  telegramMessageId: number | null;
  errorCode: string | null;
  retryAfterSeconds: number | null;
}

export interface TelegramSendRequest {
  botToken: string;
  chatId: string;
  threadId?: string;
  text: string;
  buttonText?: string;
  buttonUrl?: string;
  timeoutMs?: number;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
const DEFAULT_TIMEOUT_MS = 8000;

/**
 * Scrubs any accidental occurrence of the Telegram Bot Token or `/bot<token>` URL segment.
 */
export function redactTelegramSecrets(input: string, botToken?: string): string {
  let out = input.replace(/\/bot[^/\s]+/gi, '/bot[REDACTED]');
  if (botToken && botToken.length >= 6) {
    out = out.split(botToken).join('[REDACTED]');
  }
  return out;
}

/**
 * Ensures any persisted or returned operational error code is strictly a safe symbolic
 * code with zero tokens, chat IDs, URLs, or free-form secret fragments.
 */
export function sanitizeOperationalErrorCode(
  code: string | null | undefined,
  secrets: Array<string | undefined> = []
): string | null {
  if (!code) return null;
  let cleaned = redactTelegramSecrets(code);
  for (const s of secrets) {
    if (s && s.trim().length >= 4) {
      cleaned = cleaned.split(s.trim()).join('[REDACTED]');
    }
  }
  const normalized = cleaned
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 64);
  return normalized || 'REDACTED_ERROR';
}

function parseRetryAfter(
  bodyRetryAfter: unknown,
  headerValue: string | null
): number | null {
  if (typeof bodyRetryAfter === 'number' && Number.isFinite(bodyRetryAfter) && bodyRetryAfter > 0) {
    return Math.min(3600, Math.max(1, Math.ceil(bodyRetryAfter)));
  }
  if (headerValue) {
    const parsed = Number.parseInt(headerValue.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(3600, Math.max(1, parsed));
    }
  }
  return null;
}

function parseOptionalThreadId(threadId: string | undefined): number | undefined {
  if (!threadId || !threadId.trim()) return undefined;
  const parsed = Number.parseInt(threadId.trim(), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return undefined;
  }
  return parsed;
}

export async function sendTelegramReminder(
  req: TelegramSendRequest
): Promise<TelegramSendResult> {
  const token = req.botToken.trim();
  const chatId = req.chatId.trim();
  if (!token || !chatId) {
    return {
      outcome: 'permanent_error',
      httpStatus: null,
      telegramMessageId: null,
      errorCode: 'TELEGRAM_CONFIG_MISSING',
      retryAfterSeconds: null,
    };
  }

  const fetchFn = req.fetchImpl ?? fetch;
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const apiBase = (req.apiBaseUrl ?? DEFAULT_TELEGRAM_API_BASE).replace(/\/$/, '');

  // Endpoint is strictly `sendMessage` only
  const endpoint = `${apiBase}/bot${token}/sendMessage`;

  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text: req.text,
    disable_web_page_preview: true,
  };

  const threadId = parseOptionalThreadId(req.threadId);
  if (threadId !== undefined) {
    payload.message_thread_id = threadId;
  }

  if (req.buttonText && req.buttonUrl) {
    payload.reply_markup = {
      inline_keyboard: [[{ text: req.buttonText, url: req.buttonUrl }]],
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const isAbort =
      (err instanceof Error && err.name === 'AbortError') ||
      (typeof err === 'object' &&
        err !== null &&
        'name' in err &&
        (err as { name?: unknown }).name === 'AbortError');

    // Request may already have reached Telegram before timeout/network drop.
    // Classify as `delivery_unknown` to avoid blind duplicate retries.
    return {
      outcome: 'delivery_unknown',
      httpStatus: null,
      telegramMessageId: null,
      errorCode: isAbort ? 'TELEGRAM_TIMEOUT_UNKNOWN' : 'TELEGRAM_NETWORK_UNKNOWN',
      retryAfterSeconds: null,
    };
  } finally {
    clearTimeout(timer);
  }

  const httpStatus = response.status;
  const retryAfterHeader = response.headers.get('Retry-After');

  let rawText = '';
  try {
    rawText = await response.text();
  } catch {
    return {
      outcome: 'delivery_unknown',
      httpStatus,
      telegramMessageId: null,
      errorCode: 'TELEGRAM_RESPONSE_READ_UNKNOWN',
      retryAfterSeconds: null,
    };
  }

  let parsedBody: Record<string, unknown> | null = null;
  if (rawText.trim().length > 0) {
    try {
      const candidate = JSON.parse(rawText);
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsedBody = candidate as Record<string, unknown>;
      }
    } catch {
      parsedBody = null;
    }
  }

  // Case 1: HTTP 200
  if (httpStatus === 200) {
    if (!parsedBody) {
      return {
        outcome: 'delivery_unknown',
        httpStatus,
        telegramMessageId: null,
        errorCode: 'TELEGRAM_INVALID_JSON_200',
        retryAfterSeconds: null,
      };
    }

    if (parsedBody.ok === true) {
      const resultObj = parsedBody.result as Record<string, unknown> | undefined;
      const messageId = resultObj?.message_id;
      if (typeof messageId === 'number' && Number.isInteger(messageId) && messageId > 0) {
        return {
          outcome: 'sent',
          httpStatus,
          telegramMessageId: messageId,
          errorCode: null,
          retryAfterSeconds: null,
        };
      }
      return {
        outcome: 'delivery_unknown',
        httpStatus,
        telegramMessageId: null,
        errorCode: 'TELEGRAM_MISSING_MESSAGE_ID',
        retryAfterSeconds: null,
      };
    }

    // Valid JSON response with ok === false on 200 -> explicit API rejection
    const apiCode =
      typeof parsedBody.error_code === 'number' ? parsedBody.error_code : 200;
    return {
      outcome: 'permanent_error',
      httpStatus,
      telegramMessageId: null,
      errorCode: `TELEGRAM_API_ERROR_${apiCode}`,
      retryAfterSeconds: null,
    };
  }

  // Case 2: HTTP 429 Too Many Requests (explicitly not delivered -> retryable with retry_after)
  if (httpStatus === 429) {
    const params = parsedBody?.parameters as Record<string, unknown> | undefined;
    const retryAfterSeconds = parseRetryAfter(params?.retry_after, retryAfterHeader) ?? 60;
    return {
      outcome: 'retryable_error',
      httpStatus,
      telegramMessageId: null,
      errorCode: 'TELEGRAM_RATE_LIMITED_429',
      retryAfterSeconds,
    };
  }

  // Case 3: HTTP 4xx client/auth errors (400/401/403/404) -> permanent, do not retry
  if (httpStatus >= 400 && httpStatus < 500) {
    return {
      outcome: 'permanent_error',
      httpStatus,
      telegramMessageId: null,
      errorCode: `TELEGRAM_HTTP_${httpStatus}`,
      retryAfterSeconds: null,
    };
  }

  // Case 4: HTTP 5xx server errors on non-idempotent POST /sendMessage -> delivery_unknown
  // Because an upstream proxy or Telegram backend may have committed the message before
  // returning 500/502/503/504, treat 5xx conservatively as unknown delivery (never auto-retry).
  if (httpStatus >= 500) {
    return {
      outcome: 'delivery_unknown',
      httpStatus,
      telegramMessageId: null,
      errorCode: `TELEGRAM_HTTP_${httpStatus}_UNKNOWN`,
      retryAfterSeconds: null,
    };
  }

  return {
    outcome: 'delivery_unknown',
    httpStatus,
    telegramMessageId: null,
    errorCode: `TELEGRAM_UNEXPECTED_HTTP_${httpStatus}`,
    retryAfterSeconds: null,
  };
}
