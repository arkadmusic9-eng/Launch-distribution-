import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { db } from './db.ts';

// Ephemeral fallback strictly in memory when SOTA_SESSION_SECRET is not set
const RUNTIME_SIGNING_SECRET =
  process.env.SOTA_SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

export const SESSION_INACTIVITY_MS = 30 * 60 * 1000; // 30 minutes
export const RESET_CODE_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(keyHex, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateRandomCode(prefix: string, bytes = 4): string {
  return `${prefix}-${crypto.randomBytes(bytes).toString('hex').toUpperCase()}`;
}

export function generateSotaId(): string {
  const digits = crypto.randomInt(100000, 999999);
  return `SOTA-${digits}`;
}

export function generatePromoCode(name: string): string {
  const cleaned = (name || 'SOTA').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 5) || 'SOTA';
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${cleaned}325${suffix}`;
}

export function signDownloadToken(fileId: string, userId: string, ttlSeconds = 300): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${fileId}.${userId}.${exp}`;
  const sig = crypto.createHmac('sha256', RUNTIME_SIGNING_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifyDownloadToken(token: string): { fileId: string; userId: string } | null {
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [fileId, userId, expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return null;
  const payload = `${fileId}.${userId}.${expStr}`;
  const expected = crypto.createHmac('sha256', RUNTIME_SIGNING_SECRET).update(payload).digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { fileId, userId };
}

// Simple in-memory rate limiter for auth and sensitive endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(keyPrefix: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (bucket.count >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
      return;
    }
    bucket.count += 1;
    next();
  };
}

export interface AuthUser {
  id: string;
  sota_id: string;
  email: string;
  phone: string;
  full_name: string;
  stage_name: string;
  role: 'primary_admin' | 'admin' | 'artist' | 'listener' | 'label';
  status: 'pending' | 'active' | 'suspended';
  bio: string;
  city: string;
  country: string;
  genre: string;
  avatar_url: string;
  birthday: string;
  verified: boolean;
  verification_comment: string;
  promo_code: string;
  permissions: Record<string, boolean>;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  sessionId?: string;
}

export function sanitizeUser(row: Record<string, unknown>): AuthUser {
  let permissions: Record<string, boolean> = {};
  try {
    permissions = JSON.parse(String(row.permissions_json || '{}'));
  } catch {
    permissions = {};
  }
  return {
    id: String(row.id),
    sota_id: String(row.sota_id),
    email: String(row.email),
    phone: String(row.phone || ''),
    full_name: String(row.full_name),
    stage_name: String(row.stage_name || ''),
    role: row.role as AuthUser['role'],
    status: row.status as AuthUser['status'],
    bio: String(row.bio || ''),
    city: String(row.city || ''),
    country: String(row.country || 'Zambia'),
    genre: String(row.genre || ''),
    avatar_url: String(row.avatar_url || ''),
    birthday: String(row.birthday || ''),
    verified: Boolean(Number(row.verified || 0)),
    verification_comment: String(row.verification_comment || ''),
    promo_code: String(row.promo_code || ''),
    permissions,
  };
}

export async function createSession(userId: string, req: Request): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const id = `ses-${crypto.randomBytes(12).toString('hex')}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_INACTIVITY_MS);
  await db.execute({
    sql: `INSERT INTO sessions (id, user_id, token_hash, ip_address, user_agent, created_at, last_active_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      userId,
      tokenHash,
      String(req.ip || '').slice(0, 64),
      String(req.headers['user-agent'] || '').slice(0, 200),
      now.toISOString(),
      now.toISOString(),
      expiresAt.toISOString(),
    ],
  });
  return token;
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    const tokenHash = hashToken(token);
    const sesRes = await db.execute({
      sql: `SELECT s.id, s.user_id, s.last_active_at, s.expires_at, u.*
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ?`,
      args: [tokenHash],
    });
    if (sesRes.rows.length === 0) {
      res.status(401).json({ error: 'Session not found. Please sign in again.' });
      return;
    }
    const row = sesRes.rows[0] as unknown as Record<string, unknown>;
    const lastActive = new Date(String(row.last_active_at)).getTime();
    if (Date.now() - lastActive > SESSION_INACTIVITY_MS) {
      await db.execute({ sql: `DELETE FROM sessions WHERE id = ?`, args: [String(row.id)] });
      res.status(401).json({ error: 'Session expired after 30 minutes of inactivity. Please sign in again.' });
      return;
    }
    if (String(row.status) !== 'active') {
      res.status(403).json({ error: 'Account is not active.' });
      return;
    }

    const now = new Date();
    const newExpiry = new Date(now.getTime() + SESSION_INACTIVITY_MS);
    await db.execute({
      sql: `UPDATE sessions SET last_active_at = ?, expires_at = ? WHERE id = ?`,
      args: [now.toISOString(), newExpiry.toISOString(), String(row.id)],
    });

    req.sessionId = String(row.id);
    req.user = sanitizeUser(row);
    next();
  } catch {
    res.status(500).json({ error: 'Authentication check failed.' });
  }
}

export function requireRole(...roles: AuthUser['role'][]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this action.' });
      return;
    }
    next();
  };
}

export function isAdminRole(role: AuthUser['role']): boolean {
  return role === 'primary_admin' || role === 'admin';
}
