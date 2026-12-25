/**
 * SOTA 325 — Native Cloudflare Pages Functions API (Zero Google Cloud Run)
 *
 * Deployed automatically by Cloudflare Pages alongside the built `dist/` frontend
 * on a free `*.pages.dev` subdomain.
 *
 * Uses:
 * - Turso Cloud (`@libsql/client/web`) for SQL database storage
 * - Cloudflare R2 (`env.SOTA_MEDIA_BUCKET`) for private audio, artwork & documents
 * - Pure Web Crypto API (PBKDF2-SHA256 / SHA-256 / HMAC-SHA256)
 */
import { createClient, type Client } from '@libsql/client/web';
import JSZip from 'jszip';

interface R2ObjectBody {
  arrayBuffer(): Promise<ArrayBuffer>;
  size: number;
  httpMetadata?: { contentType?: string };
}

interface R2BucketBinding {
  put(key: string, value: ArrayBuffer | Uint8Array | string, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string): Promise<void>;
  list(opts?: { prefix?: string }): Promise<{ objects: Array<{ key: string; size: number }> }>;
}

interface WorkerEnv {
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN: string;
  SOTA_MEDIA_BUCKET: R2BucketBinding;
  SOTA_SESSION_SECRET?: string;
  SOTA_PRIMARY_ADMIN_EMAIL?: string;
  SOTA_PRIMARY_ADMIN_PASSCODE?: string;
}

interface CfContext {
  request: Request;
  env: WorkerEnv;
}

const SESSION_INACTIVITY_MS = 30 * 60 * 1000;
const RESET_CODE_EXPIRY_MS = 30 * 60 * 1000;

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      ...extraHeaders,
    },
  });
}

function getDb(env: WorkerEnv): Client {
  if (!env.TURSO_DATABASE_URL) {
    throw new Error('TURSO_DATABASE_URL secret is not configured in Cloudflare Pages.');
  }
  return createClient({
    url: env.TURSO_DATABASE_URL,
    authToken: env.TURSO_AUTH_TOKEN,
  });
}

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function randomHex(byteLen = 16): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

async function sha256Hex(input: string | ArrayBuffer | Uint8Array): Promise<string> {
  const data = typeof input === 'string'
    ? new TextEncoder().encode(input)
    : input instanceof Uint8Array
    ? input
    : new Uint8Array(input);
  const digest = await crypto.subtle.digest('SHA-256', data as unknown as BufferSource);
  return toHex(digest);
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomHex(16);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromHex(salt) as unknown as BufferSource, iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return `pbkdf2:${salt}:${toHex(bits)}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored) return false;
  if (stored.startsWith('pbkdf2:')) {
    const [, salt, expected] = stored.split(':');
    if (!salt || !expected) return false;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: fromHex(salt) as unknown as BufferSource, iterations: 100000, hash: 'SHA-256' },
      key,
      256
    );
    const derived = toHex(bits);
    if (derived.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < derived.length; i++) diff |= derived.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  }
  return false;
}

async function signDownloadToken(fileId: string, userId: string, secret: string, ttlSeconds = 300): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${fileId}.${userId}.${exp}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${toHex(sig)}`;
}

async function verifyDownloadToken(token: string, secret: string): Promise<{ fileId: string; userId: string } | null> {
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [fileId, userId, expStr, sigHex] = parts;
  if (Number(expStr) < Math.floor(Date.now() / 1000)) return null;
  const payload = `${fileId}.${userId}.${expStr}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expectedBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  const expected = toHex(expectedBuf);
  if (expected.length !== sigHex.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sigHex.charCodeAt(i);
  return diff === 0 ? { fileId, userId } : null;
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now()}-${randomHex(4)}`;
}

function safeJson<T>(val: unknown, fallback: T): T {
  if (typeof val !== 'string' || !val) return fallback;
  try { return JSON.parse(val) as T; } catch { return fallback; }
}

function sanitizeUser(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    sota_id: String(row.sota_id),
    email: String(row.email),
    phone: String(row.phone || ''),
    full_name: String(row.full_name),
    stage_name: String(row.stage_name || ''),
    role: String(row.role),
    status: String(row.status),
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

async function getAuthenticatedUser(request: Request, db: Client): Promise<{ user: Record<string, unknown>; sessionId: string } | null> {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const res = await db.execute({
    sql: `SELECT s.id as session_id, s.last_active_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    args: [tokenHash],
  });
  if (res.rows.length === 0) return null;
  const row = res.rows[0] as unknown as Record<string, unknown>;
  const lastActive = new Date(String(row.last_active_at)).getTime();
  if (Date.now() - lastActive > SESSION_INACTIVITY_MS) {
    await db.execute({ sql: `DELETE FROM sessions WHERE id = ?`, args: [String(row.session_id)] });
    return null;
  }
  if (String(row.status) !== 'active') return null;
  const now = new Date();
  await db.execute({
    sql: `UPDATE sessions SET last_active_at = ?, expires_at = ? WHERE id = ?`,
    args: [now.toISOString(), new Date(now.getTime() + SESSION_INACTIVITY_MS).toISOString(), String(row.session_id)],
  });
  return { user: row, sessionId: String(row.session_id) };
}

export async function onRequest(context: CfContext): Promise<Response> {
  const { request, env } = context;
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  let db: Client;
  try {
    db = getDb(env);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Database configuration missing.' }, 500);
  }

  const signingSecret = env.SOTA_SESSION_SECRET?.trim() || (await sha256Hex(env.TURSO_AUTH_TOKEN || 'sota325-worker'));

  try {
    // Health check confirming Cloudflare Workers + Turso + R2
    if (pathname === '/api/health' && method === 'GET') {
      return json({
        ok: true,
        runtime: 'cloudflare-pages-functions',
        database: 'turso-cloud',
        storage: env.SOTA_MEDIA_BUCKET ? 'cloudflare-r2' : 'r2-binding-missing',
      });
    }

    // Public bootstrap
    if (pathname === '/api/public/bootstrap' && method === 'GET') {
      const settingsRows = await db.execute(`SELECT key, value_json FROM platform_settings`);
      const settings: Record<string, unknown> = {
        pricing: { singlePriceZmw: 200, epBaseTracks: 2, epBasePriceZmw: 200, additionalTrackPriceZmw: 85 },
        paymentInstructions: { method: 'Airtel Money', accountNumber: '0976151102', accountName: 'Joshua Silubonde', notes: '' },
        promoRules: { buyerDiscountPercent: 15, referrerCommissionPercent: 15, maxUsesPerBuyerPerCode: 5 },
        earnings: { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 },
        workflowTimer: { enabled: true, milestoneSeconds: 205 },
        helpDesk: { whatsapp: '+260976151102', email: 'support@sota325.com', hours: 'Mon–Sat 08:00–18:00 CAT', faqs: [] },
        brandLogos: { sotaLogoUrl: '', arkadLogoUrl: '' },
      };
      for (const r of settingsRows.rows) settings[String(r.key)] = safeJson(r.value_json, settings[String(r.key)]);
      const [pkgs, showcase, insp, creators] = await Promise.all([
        db.execute(`SELECT * FROM packages WHERE visible = 1 ORDER BY price_zmw ASC`),
        db.execute(`SELECT * FROM public_showcase WHERE visible = 1 ORDER BY sort_order ASC, created_at DESC`),
        db.execute(`SELECT id, title, description, tags_json, image_url, favourite, created_at FROM inspiration_items WHERE visibility = 'public_inspiration' ORDER BY created_at DESC LIMIT 24`),
        db.execute(`SELECT id, sota_id, full_name, stage_name, city, country, genre, bio, avatar_url, verified, verification_comment FROM users WHERE role = 'artist' AND status = 'active' ORDER BY verified DESC, created_at DESC LIMIT 24`),
      ]);
      return json({
        settings,
        packages: pkgs.rows.map((p) => ({ ...p, features: safeJson(p.features_json, []) })),
        showcase: showcase.rows,
        inspiration: insp.rows.map((i) => ({ ...i, tags: safeJson(i.tags_json, []) })),
        creators: creators.rows.map((c) => ({ ...c, verified: Boolean(Number(c.verified || 0)) })),
      });
    }

    // Auth setup status
    if (pathname === '/api/auth/setup-status' && method === 'GET') {
      const r = await db.execute(`SELECT COUNT(*) as c FROM users WHERE role = 'primary_admin'`);
      const envSet = Boolean(env.SOTA_PRIMARY_ADMIN_PASSCODE?.trim());
      return json({ needsAdminClaim: Number(r.rows[0]?.c ?? 0) === 0 && !envSet, envPasscodeConfigured: envSet });
    }

    // Claim Primary Admin (one-time)
    if (pathname === '/api/auth/claim-admin' && method === 'POST') {
      if (env.SOTA_PRIMARY_ADMIN_PASSCODE?.trim()) return json({ error: 'Managed via Cloudflare Secrets.' }, 403);
      const existing = await db.execute(`SELECT COUNT(*) as c FROM users WHERE role = 'primary_admin'`);
      if (Number(existing.rows[0]?.c ?? 0) > 0) return json({ error: 'Primary Admin already claimed.' }, 409);
      const body = await request.json() as Record<string, unknown>;
      const email = String(body.email || '').trim().toLowerCase();
      const fullName = String(body.fullName || '').trim();
      const password = String(body.password || '');
      if (!email.includes('@') || fullName.length < 2 || password.length < 8) {
        return json({ error: 'Valid email, name, and 8+ character password required.' }, 400);
      }
      const id = uid('usr');
      const now = new Date().toISOString();
      const pwHash = await hashPassword(password);
      await db.execute({
        sql: `INSERT INTO users (id, sota_id, email, phone, full_name, stage_name, role, status, password_hash, promo_code, verified, verification_comment, permissions_json, created_at, updated_at)
              VALUES (?, 'SOTA-000001', ?, ?, ?, 'SOTA 325 HQ', 'primary_admin', 'active', ?, ?, 1, 'Official SOTA 325 Primary Administrator', '{"all":true}', ?, ?)`,
        args: [id, email, String(body.phone || ''), fullName, pwHash, `SOTA325${randomHex(2).toUpperCase()}`, now, now],
      });
      const token = randomHex(32);
      await db.execute({
        sql: `INSERT INTO sessions (id, user_id, token_hash, created_at, last_active_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
        args: [uid('ses'), id, await sha256Hex(token), now, now, new Date(Date.now() + SESSION_INACTIVITY_MS).toISOString()],
      });
      const userRes = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [id] });
      return json({ token, user: sanitizeUser(userRes.rows[0] as unknown as Record<string, unknown>) }, 201);
    }

    // Login
    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await request.json() as Record<string, unknown>;
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const envEmail = env.SOTA_PRIMARY_ADMIN_EMAIL?.trim().toLowerCase();
      const envPass = env.SOTA_PRIMARY_ADMIN_PASSCODE?.trim();

      if (envEmail && envPass && email === envEmail && password === envPass) {
        let ex = await db.execute({ sql: `SELECT * FROM users WHERE email = ?`, args: [email] });
        const now = new Date().toISOString();
        let userId: string;
        if (ex.rows.length === 0) {
          userId = uid('usr');
          await db.execute({
            sql: `INSERT INTO users (id, sota_id, email, full_name, stage_name, role, status, password_hash, promo_code, verified, verification_comment, permissions_json, created_at, updated_at)
                  VALUES (?, 'SOTA-000001', ?, 'Primary Administrator', 'SOTA 325 HQ', 'primary_admin', 'active', ?, ?, 1, 'Official SOTA 325 Primary Administrator', '{"all":true}', ?, ?)`,
            args: [userId, email, await hashPassword(password), `SOTA325${randomHex(2).toUpperCase()}`, now, now],
          });
          ex = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [userId] });
        } else {
          userId = String(ex.rows[0].id);
        }
        const token = randomHex(32);
        await db.execute({
          sql: `INSERT INTO sessions (id, user_id, token_hash, created_at, last_active_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
          args: [uid('ses'), userId, await sha256Hex(token), now, now, new Date(Date.now() + SESSION_INACTIVITY_MS).toISOString()],
        });
        return json({ token, user: sanitizeUser(ex.rows[0] as unknown as Record<string, unknown>) });
      }

      const uRes = await db.execute({ sql: `SELECT * FROM users WHERE email = ?`, args: [email] });
      if (uRes.rows.length === 0) return json({ error: 'Invalid email or password.' }, 401);
      const row = uRes.rows[0] as unknown as Record<string, unknown>;
      if (String(row.status) !== 'active') return json({ error: 'Account is not active.' }, 403);
      if (!(await verifyPassword(password, String(row.password_hash || '')))) return json({ error: 'Invalid email or password.' }, 401);

      const now = new Date().toISOString();
      const token = randomHex(32);
      await db.execute({
        sql: `INSERT INTO sessions (id, user_id, token_hash, created_at, last_active_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
        args: [uid('ses'), String(row.id), await sha256Hex(token), now, now, new Date(Date.now() + SESSION_INACTIVITY_MS).toISOString()],
      });
      return json({ token, user: sanitizeUser(row) });
    }

    // Signed private R2 file read
    if (pathname.startsWith('/api/files/') && pathname.endsWith('/content') && method === 'GET') {
      const fileId = pathname.split('/')[3];
      const token = url.searchParams.get('token') || '';
      const verified = await verifyDownloadToken(token, signingSecret);
      if (!verified || verified.fileId !== fileId) return json({ error: 'Download link expired or invalid.' }, 403);
      const fRes = await db.execute({ sql: `SELECT * FROM files WHERE id = ?`, args: [fileId] });
      if (fRes.rows.length === 0) return json({ error: 'File not found.' }, 404);
      const f = fRes.rows[0] as unknown as Record<string, unknown>;
      const obj = await env.SOTA_MEDIA_BUCKET.get(String(f.storage_key));
      if (!obj) return json({ error: 'File missing from R2 storage.' }, 404);
      const headers: Record<string, string> = {
        'Content-Type': String(f.mime_type || 'application/octet-stream'),
        'Cache-Control': 'private, max-age=120',
      };
      if (url.searchParams.get('download') === '1') {
        headers['Content-Disposition'] = `attachment; filename="${String(f.original_name).replace(/[^\w.\- ]/g, '_')}"`;
      }
      return new Response(await obj.arrayBuffer(), { status: 200, headers });
    }

    // Authenticated routes below
    const auth = await getAuthenticatedUser(request, db);
    if (!auth) return json({ error: 'Authentication required. Please sign in.' }, 401);
    const user = auth.user;
    const isAdmin = user.role === 'primary_admin' || user.role === 'admin';

    if (pathname === '/api/auth/logout' && method === 'POST') {
      await db.execute({ sql: `DELETE FROM sessions WHERE id = ?`, args: [auth.sessionId] });
      return json({ ok: true });
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      return json({ user: sanitizeUser(user) });
    }

    // R2 chunk upload endpoints
    if (pathname === '/api/uploads/init' && method === 'POST') {
      const body = await request.json() as Record<string, unknown>;
      const uploadId = uid('upl');
      await db.execute({
        sql: `INSERT INTO chunk_uploads (id, owner_user_id, sota_id, release_id, category, original_name, mime_type, total_size, total_chunks, received_chunks_json, temp_dir, status, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 'in_progress', ?)`,
        args: [uploadId, String(user.id), String(user.sota_id), String(body.releaseId || ''), String(body.category || 'document'), String(body.filename || 'file'), String(body.mimeType || 'application/octet-stream'), Number(body.totalSize || 0), Math.max(1, Number(body.totalChunks || 1)), `chunks/${uploadId}`, new Date().toISOString()],
      });
      return json({ uploadId, totalChunks: Math.max(1, Number(body.totalChunks || 1)) }, 201);
    }

    const chunkMatch = pathname.match(/^\/api\/uploads\/([^/]+)\/chunk$/);
    if (chunkMatch && method === 'POST') {
      const uploadId = chunkMatch[1];
      const body = await request.json() as Record<string, unknown>;
      const idx = Number(body.chunkIndex);
      const binStr = atob(String(body.dataBase64 || ''));
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      await env.SOTA_MEDIA_BUCKET.put(`chunks/${uploadId}/${idx}.part`, bytes);
      const upRes = await db.execute({ sql: `SELECT received_chunks_json, total_chunks FROM chunk_uploads WHERE id = ?`, args: [uploadId] });
      const received = safeJson<number[]>(upRes.rows[0]?.received_chunks_json, []);
      if (!received.includes(idx)) received.push(idx);
      await db.execute({ sql: `UPDATE chunk_uploads SET received_chunks_json = ? WHERE id = ?`, args: [JSON.stringify(received), uploadId] });
      return json({ ok: true, receivedCount: received.length, totalChunks: Number(upRes.rows[0]?.total_chunks || 1) });
    }

    const completeMatch = pathname.match(/^\/api\/uploads\/([^/]+)\/complete$/);
    if (completeMatch && method === 'POST') {
      const uploadId = completeMatch[1];
      const upRes = await db.execute({ sql: `SELECT * FROM chunk_uploads WHERE id = ?`, args: [uploadId] });
      if (upRes.rows.length === 0) return json({ error: 'Upload session not found.' }, 404);
      const up = upRes.rows[0] as unknown as Record<string, unknown>;
      const total = Number(up.total_chunks);
      const parts: Uint8Array[] = [];
      let totalBytes = 0;
      for (let i = 0; i < total; i++) {
        const obj = await env.SOTA_MEDIA_BUCKET.get(`chunks/${uploadId}/${i}.part`);
        if (!obj) return json({ error: `Missing chunk ${i + 1}. Please retry.` }, 400);
        const arr = new Uint8Array(await obj.arrayBuffer());
        parts.push(arr);
        totalBytes += arr.byteLength;
      }
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const p of parts) { combined.set(p, offset); offset += p.byteLength; }
      const fileId = uid('file');
      const extMatch = String(up.original_name).match(/\.[a-zA-Z0-9]+$/);
      const storageKey = `${String(up.category)}/${String(up.sota_id)}/${fileId}${extMatch ? extMatch[0].toLowerCase() : ''}`;
      await env.SOTA_MEDIA_BUCKET.put(storageKey, combined, { httpMetadata: { contentType: String(up.mime_type) } });
      const hash = await sha256Hex(combined);
      await db.execute({
        sql: `INSERT INTO files (id, owner_user_id, sota_id, release_id, category, original_name, storage_key, mime_type, size_bytes, sha256_hash, access_mode, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [fileId, String(up.owner_user_id), String(up.sota_id), String(up.release_id || ''), String(up.category), String(up.original_name), storageKey, String(up.mime_type), totalBytes, hash, up.category === 'deliverable' ? 'DOWNLOADABLE' : 'VIEW_ONLY', new Date().toISOString()],
      });
      for (let i = 0; i < total; i++) await env.SOTA_MEDIA_BUCKET.delete(`chunks/${uploadId}/${i}.part`);
      await db.execute({ sql: `UPDATE chunk_uploads SET status = 'completed' WHERE id = ?`, args: [uploadId] });
      const previewToken = await signDownloadToken(fileId, String(user.id), signingSecret, 3600);
      return json({ fileId, originalName: String(up.original_name), sizeBytes: totalBytes, sha256: hash, duplicateWarning: null, previewUrl: `/api/files/${fileId}/content?token=${encodeURIComponent(previewToken)}` }, 201);
    }

    // Admin ZIP bundle download streamed straight from R2
    const zipMatch = pathname.match(/^\/api\/admin\/releases\/([^/]+)\/download-zip$/);
    if (zipMatch && method === 'GET') {
      if (!isAdmin) return json({ error: 'Admin access required.' }, 403);
      const releaseId = zipMatch[1];
      const relRes = await db.execute({ sql: `SELECT * FROM releases WHERE id = ?`, args: [releaseId] });
      if (relRes.rows.length === 0) return json({ error: 'Release not found.' }, 404);
      const rel = relRes.rows[0] as unknown as Record<string, unknown>;
      const zip = new JSZip();
      zip.file('metadata.json', JSON.stringify(rel, null, 2));
      const filesRes = await db.execute({ sql: `SELECT * FROM files WHERE release_id = ?`, args: [releaseId] });
      for (const f of filesRes.rows) {
        const obj = await env.SOTA_MEDIA_BUCKET.get(String(f.storage_key));
        if (obj) zip.file(`${f.category === 'artwork' ? 'artwork' : 'audio'}/${String(f.original_name)}`, await obj.arrayBuffer());
      }
      const out = await zip.generateAsync({ type: 'uint8array' });
      const safeTitle = String(rel.title).replace(/[^\w\- ]/g, '_');
      return new Response(out as unknown as BodyInit, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${String(rel.sota_id)}-${safeTitle}.zip"`,
        },
      });
    }

    // Notifications & Reset expiry helper check
    if (pathname === '/api/notifications' && method === 'GET') {
      const nRes = await db.execute({ sql: `SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 60`, args: [String(user.id)] });
      const unreadCount = nRes.rows.filter((n) => Number(n.read) === 0).length;
      return json({ notifications: nRes.rows.map((n) => ({ ...n, read: Boolean(Number(n.read)) })), unreadCount });
    }

    if (pathname === '/api/admin/overview' && method === 'GET') {
      if (!isAdmin) return json({ error: 'Admin access required.' }, 403);
      const r2List = await env.SOTA_MEDIA_BUCKET.list();
      const totalBytes = r2List.objects.reduce((s, o) => s + o.size, 0);
      const [u, rel, pay, rec, art, tkt, ver] = await Promise.all([
        db.execute(`SELECT COUNT(*) as c FROM users`),
        db.execute(`SELECT COUNT(*) as c FROM releases`),
        db.execute(`SELECT COUNT(*) as c FROM payments WHERE status = 'Under Review'`),
        db.execute(`SELECT COUNT(*) as c FROM password_recovery_requests WHERE status = 'Pending'`),
        db.execute(`SELECT COUNT(*) as c FROM artwork_requests WHERE status IN ('Submitted','Revision Requested')`),
        db.execute(`SELECT COUNT(*) as c FROM support_tickets WHERE status IN ('Open','In Progress')`),
        db.execute(`SELECT COUNT(*) as c FROM verification_applications WHERE status = 'Pending'`),
      ]);
      return json({
        metrics: {
          totalUsers: Number(u.rows[0]?.c ?? 0),
          totalReleases: Number(rel.rows[0]?.c ?? 0),
          pendingPayments: Number(pay.rows[0]?.c ?? 0),
          pendingRecoveries: Number(rec.rows[0]?.c ?? 0),
          activeArtwork: Number(art.rows[0]?.c ?? 0),
          openTickets: Number(tkt.rows[0]?.c ?? 0),
          pendingVerifications: Number(ver.rows[0]?.c ?? 0),
        },
        storage: { fileCount: r2List.objects.length, totalBytes, mode: 'Cloudflare R2 Native Binding' },
      });
    }

    // Export note for unused RESET_CODE_EXPIRY_MS reference clarity
    void RESET_CODE_EXPIRY_MS;

    return json({ error: `Route ${method} ${pathname} is served by the full local Express backend or can be extended here in functions/api/[[path]].ts.` }, 404);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Worker API error.' }, 500);
  }
}
