import type { SafeUser } from './types.ts';

export const SESSION_INACTIVITY_MS = 30 * 60 * 1000;
export const RESET_CODE_EXPIRY_MS = 30 * 60 * 1000;

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomHex(byteLen = 16): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function uid(prefix: string): string {
  return `${prefix}-${Date.now()}-${randomHex(4)}`;
}

export function generateRandomCode(prefix: string, bytes = 4): string {
  return `${prefix}-${randomHex(bytes).toUpperCase()}`;
}

export function generateSotaId(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const digits = 100000 + (buf[0] % 900000);
  return `SOTA-${digits}`;
}

export function generatePromoCode(name: string): string {
  const cleaned = (name || 'SOTA').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 5) || 'SOTA';
  return `${cleaned}325${randomHex(2).toUpperCase()}`;
}

export async function sha256Hex(input: string | ArrayBuffer | Uint8Array): Promise<string> {
  const data =
    typeof input === 'string'
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
      ? input
      : new Uint8Array(input);
  const digest = await crypto.subtle.digest('SHA-256', data as unknown as BufferSource);
  return toHex(digest);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomHex(16);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: fromHex(salt) as unknown as BufferSource,
      iterations: 100000,
      hash: 'SHA-256',
    },
    key,
    256
  );
  return `pbkdf2:${salt}:${toHex(bits)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored || !stored.startsWith('pbkdf2:')) return false;
  const [, salt, expected] = stored.split(':');
  if (!salt || !expected) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: fromHex(salt) as unknown as BufferSource,
      iterations: 100000,
      hash: 'SHA-256',
    },
    key,
    256
  );
  const derived = toHex(bits);
  if (derived.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < derived.length; i++) {
    diff |= derived.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export async function signDownloadToken(
  fileId: string,
  userId: string,
  secret: string,
  ttlSeconds = 300
): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${fileId}.${userId}.${exp}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${toHex(sig)}`;
}

export async function verifyDownloadToken(
  token: string,
  secret: string
): Promise<{ fileId: string; userId: string } | null> {
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [fileId, userId, expStr, sigHex] = parts;
  if (Number(expStr) < Math.floor(Date.now() / 1000)) return null;
  const payload = `${fileId}.${userId}.${expStr}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const expectedBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  const expected = toHex(expectedBuf);
  if (expected.length !== sigHex.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ sigHex.charCodeAt(i);
  }
  return diff === 0 ? { fileId, userId } : null;
}

const ALLOWED_EXTENSIONS = new Set([
  '.wav', '.flac', '.mp3', '.m4a', '.aiff', '.ogg',
  '.jpg', '.jpeg', '.png', '.webp',
  '.pdf', '.txt', '.csv', '.zip',
]);

export function validateFileExtension(filename: string): boolean {
  const match = (filename || '').toLowerCase().match(/\.[a-z0-9]+$/);
  return Boolean(match && ALLOWED_EXTENSIONS.has(match[0]));
}

export function safeJson<T>(val: unknown, fallback: T): T {
  if (typeof val !== 'string' || !val) return fallback;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

export function sanitizeUser(row: Record<string, unknown>): SafeUser {
  return {
    id: String(row.id),
    sota_id: String(row.sota_id),
    email: String(row.email),
    phone: String(row.phone || ''),
    full_name: String(row.full_name),
    stage_name: String(row.stage_name || ''),
    role: row.role as SafeUser['role'],
    status: row.status as SafeUser['status'],
    bio: String(row.bio || ''),
    city: String(row.city || ''),
    country: String(row.country || 'Zambia'),
    genre: String(row.genre || ''),
    avatar_url: String(row.avatar_url || ''),
    birthday: String(row.birthday || ''),
    verified: Boolean(Number(row.verified || 0)),
    verification_comment: String(row.verification_comment || ''),
    promo_code: String(row.promo_code || ''),
    permissions: safeJson(row.permissions_json, {}),
  };
}

// Per-isolate sliding-window rate limiter for auth endpoints
const buckets = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(request: Request, prefix: string, maxRequests: number, windowMs: number): boolean {
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';
  const key = `${prefix}:${ip}`;
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || entry.resetAt < now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}
