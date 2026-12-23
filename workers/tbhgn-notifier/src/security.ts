/**
 * Security utilities for `tbhgn-notifier-worker`:
 * - HMAC-SHA256 signing & constant-time verification using Web Crypto API
 *   (compatible with both Cloudflare Workers and Node.js 22+).
 * - Timestamp window check & replay-nonce canonical payload.
 * - Privacy-preserving destination fingerprinting (avoids storing raw chat IDs in SQLite/logs).
 */

export const HMAC_MAX_SKEW_SECONDS = 300; // 5 minutes
export const HMAC_NONCE_TTL_SECONDS = 600; // 10 minutes
export const HEADER_TIMESTAMP = 'x-tbhgn-timestamp';
export const HEADER_NONCE = 'x-tbhgn-nonce';
export const HEADER_SIGNATURE = 'x-tbhgn-signature';

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function buildHmacCanonicalPayload(params: {
  timestamp: string;
  nonce: string;
  method: string;
  pathname: string;
  bodyText: string;
}): string {
  return [
    params.timestamp,
    params.nonce,
    params.method.toUpperCase(),
    params.pathname,
    params.bodyText,
  ].join('.');
}

export async function signHmacSha256Hex(
  secret: string,
  canonicalPayload: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    textEncoder.encode(canonicalPayload)
  );
  return bytesToHex(new Uint8Array(sigBuffer));
}

export interface HmacVerificationResult {
  ok: boolean;
  status: number;
  errorCode?: string;
  nonce?: string;
  timestampSeconds?: number;
}

export async function verifyAdminHmacRequest(params: {
  secret: string | undefined;
  method: string;
  pathname: string;
  bodyText: string;
  headers: Headers;
  nowMs: number;
  consumeNonce: (nonce: string, expiresAtMs: number) => Promise<boolean>;
}): Promise<HmacVerificationResult> {
  const secret = (params.secret ?? '').trim();
  if (secret.length < 16) {
    return { ok: false, status: 503, errorCode: 'ADMIN_HMAC_NOT_CONFIGURED' };
  }

  const timestampRaw = (params.headers.get(HEADER_TIMESTAMP) ?? '').trim();
  const nonce = (params.headers.get(HEADER_NONCE) ?? '').trim();
  const providedSignature = (params.headers.get(HEADER_SIGNATURE) ?? '').trim().toLowerCase();

  if (!timestampRaw || !nonce || !providedSignature) {
    return { ok: false, status: 401, errorCode: 'MISSING_HMAC_HEADERS' };
  }

  if (!/^\d{10,13}$/.test(timestampRaw)) {
    return { ok: false, status: 401, errorCode: 'INVALID_TIMESTAMP_FORMAT' };
  }

  if (nonce.length < 16 || nonce.length > 128 || !/^[A-Za-z0-9._-]+$/.test(nonce)) {
    return { ok: false, status: 401, errorCode: 'INVALID_NONCE_FORMAT' };
  }

  if (!/^[0-9a-f]{64}$/.test(providedSignature)) {
    return { ok: false, status: 401, errorCode: 'INVALID_SIGNATURE_FORMAT' };
  }

  const timestampSeconds = Number.parseInt(timestampRaw, 10);
  const nowSeconds = Math.floor(params.nowMs / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > HMAC_MAX_SKEW_SECONDS) {
    return { ok: false, status: 401, errorCode: 'TIMESTAMP_OUT_OF_WINDOW' };
  }

  const canonical = buildHmacCanonicalPayload({
    timestamp: timestampRaw,
    nonce,
    method: params.method,
    pathname: params.pathname,
    bodyText: params.bodyText,
  });

  const expectedSignature = await signHmacSha256Hex(secret, canonical);
  if (!constantTimeEqualHex(providedSignature, expectedSignature)) {
    return { ok: false, status: 401, errorCode: 'INVALID_SIGNATURE' };
  }

  const expiresAtMs = params.nowMs + HMAC_NONCE_TTL_SECONDS * 1000;
  const freshNonce = await params.consumeNonce(nonce, expiresAtMs);
  if (!freshNonce) {
    return { ok: false, status: 409, errorCode: 'NONCE_REPLAYED' };
  }

  return { ok: true, status: 200, nonce, timestampSeconds };
}

/**
 * Produces a deterministic, non-reversible fingerprint of a notification destination
 * (e.g., Telegram chatId + optional threadId) so delivery keys remain destination-scoped
 * without persisting raw Chat IDs in Durable Object SQLite or operational logs.
 */
export async function computeDestinationKey(
  channel: string,
  chatId: string,
  threadId?: string
): Promise<string> {
  const normalized = `${channel}:${chatId.trim()}:${(threadId ?? '').trim()}`;
  const hashBuffer = await crypto.subtle.digest('SHA-256', textEncoder.encode(normalized));
  const hex = bytesToHex(new Uint8Array(hashBuffer));
  return `${channel}_${hex.slice(0, 16)}`;
}

export function buildDeliveryKey(
  eventId: string,
  channel: string,
  destinationKey: string
): string {
  return `${eventId}::${channel}::${destinationKey}`;
}
