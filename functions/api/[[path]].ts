/**
 * SOTA 325 — Complete Native Cloudflare Pages Functions API
 * Full 1:1 route parity with server.ts. Zero Google Cloud Run dependency.
 *
 * Runtime: Cloudflare Pages Functions (Workers)
 * Database: Turso Cloud (@libsql/client/web) with automatic idempotent schema setup
 * Storage: Cloudflare R2 native binding (env.SOTA_MEDIA_BUCKET)
 */
import { createClient, type Client } from '@libsql/client/web';
import JSZip from 'jszip';
import type { CfContext, SafeUser, WorkerEnv } from '../lib/types.ts';
import {
  SESSION_INACTIVITY_MS,
  RESET_CODE_EXPIRY_MS,
  uid,
  randomHex,
  generateRandomCode,
  generateSotaId,
  generatePromoCode,
  sha256Hex,
  hashPassword,
  verifyPassword,
  signDownloadToken,
  verifyDownloadToken,
  validateFileExtension,
  safeJson,
  sanitizeUser,
  checkRateLimit,
} from '../lib/crypto.ts';
import { calculateDistributionPrice, isValidStatusTransition, type PricingRules } from '../lib/pricing.ts';
import { ensureSchema, getSetting, setSetting, writeAuditLog, createNotification, notifyAdmins } from '../lib/schema.ts';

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

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function getDb(env: WorkerEnv): Client {
  if (!env.TURSO_DATABASE_URL?.trim()) {
    throw new Error('TURSO_DATABASE_URL secret is not configured in Cloudflare Pages.');
  }
  return createClient({
    url: env.TURSO_DATABASE_URL.trim(),
    authToken: env.TURSO_AUTH_TOKEN?.trim() || undefined,
  });
}

function isAdminRole(role: string): boolean {
  return role === 'primary_admin' || role === 'admin';
}

async function createSession(db: Client, userId: string, request: Request): Promise<string> {
  const token = randomHex(32);
  const now = new Date();
  await db.execute({
    sql: `INSERT INTO sessions (id, user_id, token_hash, ip_address, user_agent, created_at, last_active_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      uid('ses'),
      userId,
      await sha256Hex(token),
      (request.headers.get('CF-Connecting-IP') || '').slice(0, 64),
      (request.headers.get('User-Agent') || '').slice(0, 200),
      now.toISOString(),
      now.toISOString(),
      new Date(now.getTime() + SESSION_INACTIVITY_MS).toISOString(),
    ],
  });
  return token;
}

async function getAuth(request: Request, db: Client): Promise<{ user: SafeUser; sessionId: string } | null> {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  const res = await db.execute({
    sql: `SELECT s.id as session_id, s.last_active_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    args: [await sha256Hex(token)],
  });
  if (res.rows.length === 0) return null;
  const row = res.rows[0] as unknown as Record<string, unknown>;
  if (Date.now() - new Date(String(row.last_active_at)).getTime() > SESSION_INACTIVITY_MS) {
    await db.execute({ sql: `DELETE FROM sessions WHERE id = ?`, args: [String(row.session_id)] });
    return null;
  }
  if (String(row.status) !== 'active') return null;
  const now = new Date();
  await db.execute({
    sql: `UPDATE sessions SET last_active_at = ?, expires_at = ? WHERE id = ?`,
    args: [now.toISOString(), new Date(now.getTime() + SESSION_INACTIVITY_MS).toISOString(), String(row.session_id)],
  });
  return { user: sanitizeUser(row), sessionId: String(row.session_id) };
}

async function saveReleaseTracks(db: Client, releaseId: string, tracks: Record<string, unknown>[]): Promise<void> {
  await db.execute({ sql: `DELETE FROM tracks WHERE release_id = ?`, args: [releaseId] });
  const now = new Date().toISOString();
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i] || {};
    await db.execute({
      sql: `INSERT INTO tracks (id, release_id, track_number, title, featured_artists, songwriters, producers, contributors, isrc, explicit, audio_file_id, audio_filename, audio_size_bytes, duration_seconds, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        uid('trk'), releaseId, i + 1,
        String(t.title || `Track ${i + 1}`),
        String(t.featuredArtists || t.featured_artists || ''),
        String(t.songwriters || ''),
        String(t.producers || ''),
        String(t.contributors || ''),
        String(t.isrc || ''),
        t.explicit ? 1 : 0,
        String(t.audioFileId || t.audio_file_id || ''),
        String(t.audioFilename || t.audio_filename || ''),
        Number(t.audioSizeBytes || t.audio_size_bytes || 0),
        Number(t.durationSeconds || t.duration_seconds || 0),
        now,
      ],
    });
  }
}

async function attachTracks(db: Client, rows: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const r of rows) {
    const tRes = await db.execute({ sql: `SELECT * FROM tracks WHERE release_id = ? ORDER BY track_number ASC`, args: [String(r.id)] });
    out.push({
      ...r,
      explicit: Boolean(Number(r.explicit || 0)),
      already_paid: Boolean(Number(r.already_paid || 0)),
      is_existing_catalog: Boolean(Number(r.is_existing_catalog || 0)),
      pricing_snapshot: safeJson(r.pricing_snapshot_json, {}),
      tracks: tRes.rows.map((t) => ({ ...t, explicit: Boolean(Number(t.explicit || 0)) })),
    });
  }
  return out;
}

async function getReleaseWithTracks(db: Client, id: string): Promise<Record<string, unknown> | null> {
  const res = await db.execute({ sql: `SELECT * FROM releases WHERE id = ?`, args: [id] });
  if (res.rows.length === 0) return null;
  const list = await attachTracks(db, res.rows as unknown as Record<string, unknown>[]);
  return list[0] || null;
}

export async function onRequest(context: CfContext): Promise<Response> {
  const { request, env } = context;
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') return new Response(null, { status: 204 });

  let db: Client;
  try {
    db = getDb(env);
    await ensureSchema(db);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Database initialization failed.' }, 500);
  }

  const signingSecret = env.SOTA_SESSION_SECRET?.trim() || (await sha256Hex(env.TURSO_AUTH_TOKEN || 'sota325-edge-key'));

  try {
    // ── PUBLIC ────────────────────────────────────────────────
    if (pathname === '/api/health' && method === 'GET') {
      return json({
        ok: true,
        runtime: 'cloudflare-pages-functions',
        database: 'turso-cloud',
        storage: env.SOTA_MEDIA_BUCKET ? 'cloudflare-r2' : 'r2-binding-missing',
      });
    }

    if (pathname === '/api/public/bootstrap' && method === 'GET') {
      const [pricing, paymentInstructions, promoRules, earnings, workflowTimer, helpDesk, brandLogos] = await Promise.all([
        getSetting(db, 'pricing', { singlePriceZmw: 200, epBaseTracks: 2, epBasePriceZmw: 200, additionalTrackPriceZmw: 85 }),
        getSetting(db, 'paymentInstructions', { method: 'Airtel Money', accountNumber: '0976151102', accountName: 'Joshua Silubonde', notes: '' }),
        getSetting(db, 'promoRules', { buyerDiscountPercent: 15, referrerCommissionPercent: 15, maxUsesPerBuyerPerCode: 5 }),
        getSetting(db, 'earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 }),
        getSetting(db, 'workflowTimer', { enabled: true, milestoneSeconds: 205 }),
        getSetting(db, 'helpDesk', { whatsapp: '+260976151102', email: 'support@sota325.com', hours: 'Mon–Sat 08:00–18:00 CAT', faqs: [] }),
        getSetting(db, 'brandLogos', { sotaLogoUrl: '', arkadLogoUrl: '' }),
      ]);
      const [pkgs, showcase, insp, creators] = await Promise.all([
        db.execute(`SELECT * FROM packages WHERE visible = 1 ORDER BY price_zmw ASC`),
        db.execute(`SELECT * FROM public_showcase WHERE visible = 1 ORDER BY sort_order ASC, created_at DESC`),
        db.execute(`SELECT id, title, description, tags_json, image_url, favourite, created_at FROM inspiration_items WHERE visibility = 'public_inspiration' ORDER BY created_at DESC LIMIT 24`),
        db.execute(`SELECT id, sota_id, full_name, stage_name, city, country, genre, bio, avatar_url, verified, verification_comment FROM users WHERE role = 'artist' AND status = 'active' ORDER BY verified DESC, created_at DESC LIMIT 24`),
      ]);
      return json({
        settings: { pricing, paymentInstructions, promoRules, earnings, workflowTimer, helpDesk, brandLogos },
        packages: pkgs.rows.map((p) => ({ ...p, features: safeJson(p.features_json, []) })),
        showcase: showcase.rows,
        inspiration: insp.rows.map((i) => ({ ...i, tags: safeJson(i.tags_json, []) })),
        creators: creators.rows.map((c) => ({ ...c, verified: Boolean(Number(c.verified || 0)) })),
      });
    }

    // ── AUTHENTICATION ────────────────────────────────────────
    if (pathname === '/api/auth/setup-status' && method === 'GET') {
      const r = await db.execute(`SELECT COUNT(*) as c FROM users WHERE role = 'primary_admin'`);
      const envSet = Boolean(env.SOTA_PRIMARY_ADMIN_PASSCODE?.trim());
      return json({ needsAdminClaim: Number(r.rows[0]?.c ?? 0) === 0 && !envSet, envPasscodeConfigured: envSet });
    }

    if (pathname === '/api/auth/claim-admin' && method === 'POST') {
      if (!checkRateLimit(request, 'claim', 5, 15 * 60 * 1000)) return json({ error: 'Too many attempts. Please wait.' }, 429);
      if (env.SOTA_PRIMARY_ADMIN_PASSCODE?.trim()) return json({ error: 'Primary Admin credentials are managed via Cloudflare Secrets.' }, 403);
      const existing = await db.execute(`SELECT COUNT(*) as c FROM users WHERE role = 'primary_admin'`);
      if (Number(existing.rows[0]?.c ?? 0) > 0) return json({ error: 'Primary Administrator account has already been claimed.' }, 409);
      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const fullName = String(body.fullName || '').trim();
      const password = String(body.password || '');
      if (!email.includes('@') || fullName.length < 2 || password.length < 8) {
        return json({ error: 'Provide a valid email, full name, and a password of at least 8 characters.' }, 400);
      }
      const id = uid('usr');
      const now = new Date().toISOString();
      const allPerms = { all: true, users: true, distribution: true, payments: true, pricing: true, artwork: true, content: true, security: true, audit: true };
      await db.execute({
        sql: `INSERT INTO users (id, sota_id, email, phone, full_name, stage_name, role, status, password_hash, promo_code, verified, verification_comment, permissions_json, created_at, updated_at)
              VALUES (?, 'SOTA-000001', ?, ?, ?, 'SOTA 325 Founder', 'primary_admin', 'active', ?, ?, 1, 'Official SOTA 325 Primary Administrator', ?, ?, ?)`,
        args: [id, email, String(body.phone || ''), fullName, await hashPassword(password), generatePromoCode('SOTA'), JSON.stringify(allPerms), now, now],
      });
      await writeAuditLog(db, { actorUserId: id, actorName: fullName, action: 'PRIMARY_ADMIN_CLAIMED', entityType: 'user', entityId: id, newValue: { email } });
      const token = await createSession(db, id, request);
      const userRes = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [id] });
      return json({ token, user: sanitizeUser(userRes.rows[0] as unknown as Record<string, unknown>) }, 201);
    }

    if (pathname === '/api/auth/register' && method === 'POST') {
      if (!checkRateLimit(request, 'register', 10, 15 * 60 * 1000)) return json({ error: 'Too many requests.' }, 429);
      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const fullName = String(body.fullName || '').trim();
      const stageName = String(body.stageName || fullName).trim();
      const role = ['artist', 'listener', 'label'].includes(String(body.role)) ? String(body.role) : 'artist';
      if (!email.includes('@') || fullName.length < 2) return json({ error: 'Valid full name and email required.' }, 400);

      const exists = await db.execute({ sql: `SELECT id, status FROM users WHERE email = ?`, args: [email] });
      if (exists.rows.length > 0) {
        if (String(exists.rows[0].status) === 'pending') {
          const userId = String(exists.rows[0].id);
          const rawCode = generateRandomCode('REG', 4);
          await db.execute({ sql: `UPDATE registration_codes SET used = 1 WHERE user_id = ? AND used = 0`, args: [userId] });
          await db.execute({ sql: `INSERT INTO registration_codes (id, user_id, code_hash, used, created_at) VALUES (?, ?, ?, 0, ?)`, args: [uid('rc'), userId, await sha256Hex(rawCode), new Date().toISOString()] });
          return json({
            userId, registrationCode: rawCode,
            notice: 'This confirmation code is shown privately for completing registration. It does not independently verify ownership of your email address or phone number.',
          });
        }
        return json({ error: 'An account with this email already exists. Please sign in.' }, 409);
      }
      const id = uid('usr');
      let sotaId = generateSotaId();
      for (let i = 0; i < 5; i++) {
        const chk = await db.execute({ sql: `SELECT id FROM users WHERE sota_id = ?`, args: [sotaId] });
        if (chk.rows.length === 0) break;
        sotaId = generateSotaId();
      }
      const now = new Date().toISOString();
      const rawCode = generateRandomCode('REG', 4);
      await db.execute({
        sql: `INSERT INTO users (id, sota_id, email, phone, full_name, stage_name, role, status, city, country, genre, promo_code, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
        args: [id, sotaId, email, String(body.phone || ''), fullName, stageName, role, String(body.city || ''), String(body.country || 'Zambia'), String(body.genre || ''), generatePromoCode(stageName), now, now],
      });
      await db.execute({ sql: `INSERT INTO registration_codes (id, user_id, code_hash, used, created_at) VALUES (?, ?, ?, 0, ?)`, args: [uid('rc'), id, await sha256Hex(rawCode), now] });
      return json({
        userId: id, sotaId, registrationCode: rawCode,
        notice: 'This confirmation code is displayed privately so you can complete account activation. It does not independently verify ownership of your email or phone number.',
      }, 201);
    }

    if (pathname === '/api/auth/complete-registration' && method === 'POST') {
      if (!checkRateLimit(request, 'complete-reg', 10, 15 * 60 * 1000)) return json({ error: 'Too many requests.' }, 429);
      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').trim().toUpperCase();
      const password = String(body.password || '');
      if (!email || !code || password.length < 8) return json({ error: 'Email, code, and 8+ character password required.' }, 400);
      const userRes = await db.execute({ sql: `SELECT * FROM users WHERE email = ?`, args: [email] });
      if (userRes.rows.length === 0) return json({ error: 'Pending registration not found.' }, 404);
      const row = userRes.rows[0] as unknown as Record<string, unknown>;
      const userId = String(row.id);
      const codeRes = await db.execute({
        sql: `SELECT id FROM registration_codes WHERE user_id = ? AND code_hash = ? AND used = 0 ORDER BY created_at DESC LIMIT 1`,
        args: [userId, await sha256Hex(code)],
      });
      if (codeRes.rows.length === 0) return json({ error: 'Invalid or already used registration code.' }, 400);
      const now = new Date().toISOString();
      await db.execute({ sql: `UPDATE registration_codes SET used = 1 WHERE id = ?`, args: [String(codeRes.rows[0].id)] });
      await db.execute({ sql: `UPDATE users SET password_hash = ?, status = 'active', updated_at = ? WHERE id = ?`, args: [await hashPassword(password), now, userId] });
      await createNotification(db, { userId, title: 'Welcome to SOTA 325', body: `Your account (${String(row.sota_id)}) is now active.`, category: 'account', linkTab: 'journey' });
      await notifyAdmins(db, 'New Account Activated', `${String(row.full_name)} (${String(row.sota_id)}) activated a ${String(row.role)} account.`, 'users', 'users');
      const token = await createSession(db, userId, request);
      const updated = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [userId] });
      return json({ token, user: sanitizeUser(updated.rows[0] as unknown as Record<string, unknown>) });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (!checkRateLimit(request, 'login', 15, 15 * 60 * 1000)) return json({ error: 'Too many sign-in attempts. Please wait.' }, 429);
      const body = await readBody(request);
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
            args: [userId, email, await hashPassword(password), generatePromoCode('SOTA'), now, now],
          });
          ex = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [userId] });
        } else {
          userId = String(ex.rows[0].id);
        }
        return json({ token: await createSession(db, userId, request), user: sanitizeUser(ex.rows[0] as unknown as Record<string, unknown>) });
      }

      const uRes = await db.execute({ sql: `SELECT * FROM users WHERE email = ?`, args: [email] });
      if (uRes.rows.length === 0) return json({ error: 'Invalid email or password.' }, 401);
      const row = uRes.rows[0] as unknown as Record<string, unknown>;
      if (String(row.status) === 'pending') return json({ error: 'Account activation pending. Complete registration first.' }, 403);
      if (String(row.status) === 'suspended') return json({ error: 'Account suspended. Contact Help Desk.' }, 403);
      if (!(await verifyPassword(password, String(row.password_hash || '')))) return json({ error: 'Invalid email or password.' }, 401);
      return json({ token: await createSession(db, String(row.id), request), user: sanitizeUser(row) });
    }

    if (pathname === '/api/auth/recovery-request' && method === 'POST') {
      if (!checkRateLimit(request, 'recovery', 8, 15 * 60 * 1000)) return json({ error: 'Too many requests.' }, 429);
      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const phone = String(body.phone || '').trim();
      if (!email.includes('@') || phone.length < 6) return json({ error: 'Provide registered email and phone number.' }, 400);
      const uRes = await db.execute({ sql: `SELECT id FROM users WHERE email = ?`, args: [email] });
      const userId = uRes.rows.length > 0 ? String(uRes.rows[0].id) : null;
      const now = new Date().toISOString();
      const id = uid('rec');
      await db.execute({
        sql: `INSERT INTO password_recovery_requests (id, user_id, email, phone, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Pending', ?, ?)`,
        args: [id, userId, email, phone, now, now],
      });
      await notifyAdmins(db, 'Password Recovery Request', `Recovery request for ${email} (${phone}). Verify identity before issuing a 30-min reset code.`, 'security', 'recovery');
      return json({ ok: true, requestId: id, message: 'Recovery request sent to Administration for identity verification.' }, 201);
    }

    if (pathname === '/api/auth/reset-password' && method === 'POST') {
      if (!checkRateLimit(request, 'reset', 10, 15 * 60 * 1000)) return json({ error: 'Too many attempts.' }, 429);
      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').trim().toUpperCase();
      const newPassword = String(body.newPassword || '');
      if (!email || !code || newPassword.length < 8) return json({ error: 'Email, reset code, and 8+ character password required.' }, 400);
      const uRes = await db.execute({ sql: `SELECT id FROM users WHERE email = ?`, args: [email] });
      if (uRes.rows.length === 0) return json({ error: 'Invalid email or reset code.' }, 400);
      const userId = String(uRes.rows[0].id);
      const rRes = await db.execute({
        sql: `SELECT * FROM password_recovery_requests WHERE user_id = ? AND reset_code_hash = ? AND status = 'Code Issued' ORDER BY updated_at DESC LIMIT 1`,
        args: [userId, await sha256Hex(code)],
      });
      if (rRes.rows.length === 0) return json({ error: 'Invalid, revoked, or already used reset code.' }, 400);
      const rec = rRes.rows[0] as unknown as Record<string, unknown>;
      if (Date.now() > new Date(String(rec.reset_expires_at)).getTime()) {
        await db.execute({ sql: `UPDATE password_recovery_requests SET status = 'Expired', updated_at = ? WHERE id = ?`, args: [new Date().toISOString(), String(rec.id)] });
        return json({ error: 'Reset code expired (valid for 30 minutes). Submit a new request.' }, 400);
      }
      const now = new Date().toISOString();
      await db.execute({ sql: `UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`, args: [await hashPassword(newPassword), now, userId] });
      await db.execute({ sql: `UPDATE password_recovery_requests SET status = 'Used', updated_at = ? WHERE id = ?`, args: [now, String(rec.id)] });
      await db.execute({ sql: `DELETE FROM sessions WHERE user_id = ?`, args: [userId] });
      await createNotification(db, { userId, title: 'Password Updated', body: 'Password updated with Admin reset code.', category: 'security', linkTab: 'settings' });
      return json({ ok: true, message: 'Password updated successfully.' });
    }

    // Signed private R2 content read
    if (pathname.startsWith('/api/files/') && pathname.endsWith('/content') && method === 'GET') {
      const fileId = pathname.split('/')[3];
      const token = url.searchParams.get('token') || '';
      const verified = await verifyDownloadToken(token, signingSecret);
      if (!verified || verified.fileId !== fileId) return json({ error: 'Download link invalid or expired.' }, 403);
      const fRes = await db.execute({ sql: `SELECT * FROM files WHERE id = ?`, args: [fileId] });
      if (fRes.rows.length === 0) return json({ error: 'File not found.' }, 404);
      const f = fRes.rows[0] as unknown as Record<string, unknown>;
      const obj = await env.SOTA_MEDIA_BUCKET.get(String(f.storage_key));
      if (!obj) return json({ error: 'File missing from R2 storage.' }, 404);
      const headers: Record<string, string> = { 'Content-Type': String(f.mime_type || 'application/octet-stream'), 'Cache-Control': 'private, max-age=120' };
      if (url.searchParams.get('download') === '1') {
        headers['Content-Disposition'] = `attachment; filename="${String(f.original_name).replace(/[^\w.\- ]/g, '_')}"`;
      }
      return new Response(await obj.arrayBuffer(), { status: 200, headers });
    }

    // ── AUTHENTICATED ROUTES ──────────────────────────────────
    const auth = await getAuth(request, db);
    if (!auth) return json({ error: 'Authentication required. Please sign in.' }, 401);
    const { user, sessionId } = auth;
    const isAdmin = isAdminRole(user.role);

    if (pathname === '/api/auth/logout' && method === 'POST') {
      await db.execute({ sql: `DELETE FROM sessions WHERE id = ?`, args: [sessionId] });
      return json({ ok: true });
    }
    if (pathname === '/api/auth/me' && method === 'GET') return json({ user });

    if (pathname === '/api/profile' && method === 'PUT') {
      const b = await readBody(request);
      const avatar = String(b.avatarUrl ?? user.avatar_url).trim();
      const safeAvatar = avatar === '' || avatar.startsWith('/') || avatar.startsWith('https://') || avatar.startsWith('data:image/') ? avatar : user.avatar_url;
      await db.execute({
        sql: `UPDATE users SET full_name=?, stage_name=?, phone=?, bio=?, city=?, country=?, genre=?, birthday=?, avatar_url=?, updated_at=? WHERE id=?`,
        args: [String(b.fullName ?? user.full_name), String(b.stageName ?? user.stage_name), String(b.phone ?? user.phone), String(b.bio ?? user.bio), String(b.city ?? user.city), String(b.country ?? user.country), String(b.genre ?? user.genre), String(b.birthday ?? user.birthday), safeAvatar, new Date().toISOString(), user.id],
      });
      const r = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [user.id] });
      return json({ user: sanitizeUser(r.rows[0] as unknown as Record<string, unknown>) });
    }

    // ── R2 CHUNKED RESUMABLE UPLOADS ──────────────────────────
    if (pathname === '/api/uploads/init' && method === 'POST') {
      const b = await readBody(request);
      const filename = String(b.filename || '');
      const category = String(b.category || 'document');
      const totalSize = Number(b.totalSize || 0);
      if (!['audio_master', 'artwork', 'payment_proof', 'deliverable', 'inspiration', 'document', 'avatar'].includes(category)) return json({ error: 'Invalid category.' }, 400);
      if (!validateFileExtension(filename)) return json({ error: 'Unsupported file type.' }, 400);
      if (totalSize > 250 * 1024 * 1024) return json({ error: 'File exceeds 250 MB limit.' }, 400);
      const uploadId = uid('upl');
      const totalChunks = Math.max(1, Number(b.totalChunks || 1));
      await db.execute({
        sql: `INSERT INTO chunk_uploads (id, owner_user_id, sota_id, release_id, category, original_name, mime_type, total_size, total_chunks, received_chunks_json, temp_dir, status, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 'in_progress', ?)`,
        args: [uploadId, user.id, user.sota_id, String(b.releaseId || ''), category, filename, String(b.mimeType || 'application/octet-stream'), totalSize, totalChunks, `chunks/${uploadId}`, new Date().toISOString()],
      });
      return json({ uploadId, totalChunks }, 201);
    }

    const chunkMatch = pathname.match(/^\/api\/uploads\/([^/]+)\/chunk$/);
    if (chunkMatch && method === 'POST') {
      const uploadId = chunkMatch[1];
      const b = await readBody(request);
      const upRes = await db.execute({ sql: `SELECT * FROM chunk_uploads WHERE id = ?`, args: [uploadId] });
      if (upRes.rows.length === 0) return json({ error: 'Upload session not found.' }, 404);
      const up = upRes.rows[0] as unknown as Record<string, unknown>;
      if (String(up.owner_user_id) !== user.id && !isAdmin) return json({ error: 'Unauthorized.' }, 403);
      const idx = Number(b.chunkIndex);
      const bin = atob(String(b.dataBase64 || ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      await env.SOTA_MEDIA_BUCKET.put(`chunks/${uploadId}/${idx}.part`, bytes);
      const received = safeJson<number[]>(up.received_chunks_json, []);
      if (!received.includes(idx)) received.push(idx);
      await db.execute({ sql: `UPDATE chunk_uploads SET received_chunks_json = ? WHERE id = ?`, args: [JSON.stringify(received), uploadId] });
      return json({ ok: true, receivedCount: received.length, totalChunks: Number(up.total_chunks) });
    }

    const completeMatch = pathname.match(/^\/api\/uploads\/([^/]+)\/complete$/);
    if (completeMatch && method === 'POST') {
      const uploadId = completeMatch[1];
      const b = await readBody(request);
      const upRes = await db.execute({ sql: `SELECT * FROM chunk_uploads WHERE id = ?`, args: [uploadId] });
      if (upRes.rows.length === 0) return json({ error: 'Upload session not found.' }, 404);
      const up = upRes.rows[0] as unknown as Record<string, unknown>;
      if (String(up.owner_user_id) !== user.id && !isAdmin) return json({ error: 'Unauthorized.' }, 403);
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
      let off = 0;
      for (const p of parts) { combined.set(p, off); off += p.byteLength; }
      const fileId = uid('file');
      const extMatch = String(up.original_name).toLowerCase().match(/\.[a-z0-9]+$/);
      const storageKey = `${String(up.category)}/${String(up.sota_id)}/${fileId}${extMatch ? extMatch[0] : ''}`;
      await env.SOTA_MEDIA_BUCKET.put(storageKey, combined, { httpMetadata: { contentType: String(up.mime_type) } });
      const hash = await sha256Hex(combined);
      const dup = await db.execute({ sql: `SELECT original_name FROM files WHERE owner_user_id = ? AND sha256_hash = ? LIMIT 1`, args: [String(up.owner_user_id), hash] });
      const duplicateWarning = dup.rows.length > 0 ? `Identical file already uploaded as "${String(dup.rows[0].original_name)}"` : null;
      await db.execute({
        sql: `INSERT INTO files (id, owner_user_id, sota_id, release_id, artwork_request_id, category, original_name, storage_key, mime_type, size_bytes, sha256_hash, access_mode, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [fileId, String(up.owner_user_id), String(up.sota_id), String(up.release_id || ''), String(b.artworkRequestId || ''), String(up.category), String(up.original_name), storageKey, String(up.mime_type), totalBytes, hash, up.category === 'deliverable' ? 'DOWNLOADABLE' : 'VIEW_ONLY', new Date().toISOString()],
      });
      for (let i = 0; i < total; i++) await env.SOTA_MEDIA_BUCKET.delete(`chunks/${uploadId}/${i}.part`);
      await db.execute({ sql: `UPDATE chunk_uploads SET status = 'completed' WHERE id = ?`, args: [uploadId] });
      const previewToken = await signDownloadToken(fileId, user.id, signingSecret, 3600);
      return json({ fileId, originalName: String(up.original_name), sizeBytes: totalBytes, sha256: hash, duplicateWarning, previewUrl: `/api/files/${fileId}/content?token=${encodeURIComponent(previewToken)}` }, 201);
    }

    const signFileMatch = pathname.match(/^\/api\/files\/([^/]+)\/sign$/);
    if (signFileMatch && method === 'POST') {
      const fileId = signFileMatch[1];
      const b = await readBody(request);
      const fRes = await db.execute({ sql: `SELECT * FROM files WHERE id = ?`, args: [fileId] });
      if (fRes.rows.length === 0) return json({ error: 'File not found.' }, 404);
      const f = fRes.rows[0] as unknown as Record<string, unknown>;
      if (String(f.owner_user_id) !== user.id && !isAdmin) return json({ error: 'Unauthorized.' }, 403);
      const isDl = Boolean(b.download);
      if (isDl && !isAdmin && f.access_mode !== 'DOWNLOADABLE' && f.category !== 'deliverable') return json({ error: 'Asset is set to View Only.' }, 403);
      if (isDl && isAdmin) {
        await db.execute({ sql: `INSERT INTO download_logs (id, file_id, release_id, admin_user_id, download_type, status, created_at) VALUES (?, ?, ?, ?, 'individual', 'Download Initiated', ?)`, args: [uid('dl'), fileId, String(f.release_id || ''), user.id, new Date().toISOString()] });
      }
      const tok = await signDownloadToken(fileId, user.id, signingSecret, 300);
      return json({ url: `/api/files/${fileId}/content?token=${encodeURIComponent(tok)}${isDl ? '&download=1' : ''}`, expiresInSeconds: 300 });
    }

    // ── RELEASES & JOURNEY ────────────────────────────────────
    if (pathname === '/api/releases/mine' && method === 'GET') {
      const relRes = await db.execute({ sql: `SELECT * FROM releases WHERE artist_user_id = ? ORDER BY updated_at DESC`, args: [user.id] });
      return json({ releases: await attachTracks(db, relRes.rows as unknown as Record<string, unknown>[]) });
    }

    if (pathname === '/api/releases' && method === 'POST') {
      const b = await readBody(request);
      const pricing = await getSetting<PricingRules>(db, 'pricing', { singlePriceZmw: 200, epBaseTracks: 2, epBasePriceZmw: 200, additionalTrackPriceZmw: 85 });
      const title = String(b.title || 'Untitled Release').trim();
      const releaseType = (['Single', 'EP', 'Album'].includes(String(b.releaseType)) ? String(b.releaseType) : 'Single') as 'Single' | 'EP' | 'Album';
      const tracks = Array.isArray(b.tracks) && b.tracks.length > 0 ? (b.tracks as Record<string, unknown>[]) : [{ title }];
      const calc = calculateDistributionPrice(releaseType, tracks.length, pricing);
      const id = uid('rel');
      const now = new Date().toISOString();
      await db.execute({
        sql: `INSERT INTO releases (id, artist_user_id, sota_id, title, release_type, main_artist, featured_artists, genre, language, explicit, release_date, upc, status, upload_status, payment_status, quoted_price_zmw, pricing_snapshot_json, artwork_file_id, artwork_preview_url, timer_elapsed_seconds, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Unpaid Draft', 'Upload In Progress', 'Awaiting Payment', ?, ?, ?, ?, ?, ?, ?)`,
        args: [id, user.id, user.sota_id, title, releaseType, String(b.mainArtist || user.stage_name || user.full_name), String(b.featuredArtists || ''), String(b.genre || user.genre || ''), String(b.language || 'English'), b.explicit ? 1 : 0, String(b.releaseDate || ''), String(b.upc || ''), calc.amountZmw, JSON.stringify({ ...pricing, breakdown: calc.breakdown, trackCount: tracks.length }), String(b.artworkFileId || ''), String(b.artworkPreviewUrl || ''), Number(b.timerElapsedSeconds || 0), now, now],
      });
      await saveReleaseTracks(db, id, tracks);
      return json({ release: await getReleaseWithTracks(db, id) }, 201);
    }

    const relSubmitMatch = pathname.match(/^\/api\/releases\/([^/]+)\/submit$/);
    if (relSubmitMatch && method === 'POST') {
      const id = relSubmitMatch[1];
      const b = await readBody(request);
      const full = await getReleaseWithTracks(db, id);
      if (!full) return json({ error: 'Release not found.' }, 404);
      if (String(full.artist_user_id) !== user.id) return json({ error: 'Unauthorized.' }, 403);
      if (!String(full.title || '').trim() || !String(full.genre || '').trim() || !String(full.release_date || '').trim()) {
        return json({ error: 'Complete Release Title, Genre, and Release Date before submitting.' }, 400);
      }
      const now = new Date().toISOString();
      const nextStatus = Boolean(full.already_paid) || full.payment_status === 'Confirmed' ? 'Under Review' : 'Awaiting Payment';
      const tracks = (full.tracks as Record<string, unknown>[]) || [];
      const nextUpload = full.artwork_file_id || tracks.some((t) => Boolean(t.audio_file_id)) ? 'Awaiting Admin Download' : 'Upload Complete';
      await db.execute({ sql: `UPDATE releases SET status=?, upload_status=?, submitted_at=?, timer_elapsed_seconds=?, updated_at=? WHERE id=?`, args: [nextStatus, nextUpload, now, Number(b.timerElapsedSeconds ?? full.timer_elapsed_seconds ?? 0), now, id] });
      await createNotification(db, { userId: user.id, title: 'Release Submitted for Processing', body: `"${String(full.title)}" submitted (status: ${nextStatus}).`, category: 'distribution', linkTab: 'releases' });
      await notifyAdmins(db, 'New Music Submission', `${user.stage_name || user.full_name} (${user.sota_id}) submitted "${String(full.title)}".`, 'submissions', 'submissions');
      return json({ release: await getReleaseWithTracks(db, id), message: 'Your project has been submitted for distribution processing.' });
    }

    const relIdMatch = pathname.match(/^\/api\/releases\/([^/]+)$/);
    if (relIdMatch && method === 'PUT') {
      const id = relIdMatch[1];
      const b = await readBody(request);
      const ex = await db.execute({ sql: `SELECT * FROM releases WHERE id = ?`, args: [id] });
      if (ex.rows.length === 0) return json({ error: 'Release not found.' }, 404);
      const row = ex.rows[0] as unknown as Record<string, unknown>;
      if (String(row.artist_user_id) !== user.id && !isAdmin) return json({ error: 'Unauthorized.' }, 403);
      const pricing = await getSetting<PricingRules>(db, 'pricing', { singlePriceZmw: 200, epBaseTracks: 2, epBasePriceZmw: 200, additionalTrackPriceZmw: 85 });
      const releaseType = (['Single', 'EP', 'Album'].includes(String(b.releaseType)) ? String(b.releaseType) : String(row.release_type)) as 'Single' | 'EP' | 'Album';
      const tracks = Array.isArray(b.tracks) ? (b.tracks as Record<string, unknown>[]) : null;
      const calc = calculateDistributionPrice(releaseType, tracks ? tracks.length : 1, pricing);
      const keepOld = String(row.payment_status) === 'Confirmed' || Boolean(Number(row.already_paid || 0));
      const now = new Date().toISOString();
      await db.execute({
        sql: `UPDATE releases SET title=?, release_type=?, main_artist=?, featured_artists=?, genre=?, language=?, explicit=?, release_date=?, upc=?, quoted_price_zmw=?, pricing_snapshot_json=?, artwork_file_id=?, artwork_preview_url=?, timer_elapsed_seconds=?, updated_at=? WHERE id=?`,
        args: [String(b.title ?? row.title), releaseType, String(b.mainArtist ?? row.main_artist), String(b.featuredArtists ?? row.featured_artists), String(b.genre ?? row.genre), String(b.language ?? row.language), b.explicit !== undefined ? (b.explicit ? 1 : 0) : Number(row.explicit || 0), String(b.releaseDate ?? row.release_date), String(b.upc ?? row.upc), keepOld ? Number(row.quoted_price_zmw) : calc.amountZmw, JSON.stringify({ ...pricing, breakdown: calc.breakdown }), String(b.artworkFileId ?? row.artwork_file_id), String(b.artworkPreviewUrl ?? row.artwork_preview_url), Number(b.timerElapsedSeconds ?? row.timer_elapsed_seconds ?? 0), now, id],
      });
      if (tracks) await saveReleaseTracks(db, id, tracks);
      return json({ release: await getReleaseWithTracks(db, id), savedAt: now });
    }

    if (pathname === '/api/journey' && method === 'GET') {
      const [relRes, payRes, artRes] = await Promise.all([
        db.execute({ sql: `SELECT * FROM releases WHERE artist_user_id = ? ORDER BY updated_at DESC`, args: [user.id] }),
        db.execute({ sql: `SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC`, args: [user.id] }),
        db.execute({ sql: `SELECT id FROM artwork_requests WHERE artist_user_id = ?`, args: [user.id] }),
      ]);
      const latest = relRes.rows[0] as unknown as Record<string, unknown> | undefined;
      const latestTracks = latest ? (await db.execute({ sql: `SELECT * FROM tracks WHERE release_id = ?`, args: [String(latest.id)] })).rows : [];
      const hasProfile = Boolean(user.stage_name && user.bio && user.city && user.genre);
      const hasRelease = relRes.rows.length > 0;
      const hasMeta = Boolean(latest && latest.title && latest.genre && latest.release_date && latestTracks.length > 0);
      const hasAudio = Boolean(latestTracks.some((t) => Boolean(t.audio_file_id)));
      const hasArt = Boolean(latest && latest.artwork_file_id);
      const isPaid = Boolean(latest && (Number(latest.already_paid || 0) || latest.payment_status === 'Confirmed')) || payRes.rows.some((p) => p.status === 'Confirmed');
      const payReview = payRes.rows.some((p) => p.status === 'Under Review');
      const submitted = Boolean(latest && latest.submitted_at);
      const reviewed = Boolean(latest && ['Approved', 'Processing', 'Submitted', 'Under Streaming-Platform Review', 'Delivered', 'Live'].includes(String(latest.status)));
      const isLive = Boolean(latest && latest.status === 'Live');
      const steps = [
        { key: 'registration', title: 'Account Registration', status: 'Completed', owner: 'completed', detail: `SOTA ID ${user.sota_id} activated.` },
        { key: 'profile', title: 'Profile Setup', status: hasProfile ? 'Completed' : 'Action Required', owner: hasProfile ? 'completed' : 'artist', detail: hasProfile ? 'Stage name, bio, city, and genre saved.' : 'Complete My Profile.' },
        { key: 'project', title: 'Distribution Project Creation', status: hasRelease ? 'Completed' : 'Action Required', owner: hasRelease ? 'completed' : 'artist', detail: hasRelease ? `${relRes.rows.length} project(s) created.` : 'Start your first release draft.' },
        { key: 'metadata', title: 'Release Metadata & Credits', status: hasMeta ? 'Completed' : hasRelease ? 'In Progress' : 'Action Required', owner: hasMeta ? 'completed' : 'artist', detail: hasMeta ? 'Core metadata saved.' : 'Add release date, genre, and credits.' },
        { key: 'audio', title: 'Audio Master Upload', status: hasAudio ? 'Completed' : 'Action Required', owner: hasAudio ? 'completed' : 'artist', detail: hasAudio ? 'Audio attached in private R2 vault.' : 'Upload WAV or lossless audio master.' },
        { key: 'artwork', title: 'Cover Artwork Upload', status: hasArt ? 'Completed' : 'Action Required', owner: hasArt ? 'completed' : 'artist', detail: hasArt ? 'Cover artwork uploaded.' : 'Upload JPG/PNG cover artwork.' },
        { key: 'payment', title: 'Payment Verification', status: isPaid ? 'Completed' : payReview ? 'Under Review' : 'Awaiting Payment', owner: isPaid ? 'completed' : payReview ? 'admin' : 'artist', detail: isPaid ? 'Confirmed by Admin.' : payReview ? 'Awaiting Admin review.' : 'Pay via Airtel Money & upload proof.' },
        { key: 'review', title: 'Admin Review & Processing', status: reviewed ? 'Completed' : submitted ? 'Awaiting Admin' : 'Blocked', owner: reviewed ? 'completed' : submitted ? 'admin' : 'artist', detail: reviewed ? `Status: ${String(latest?.status)}` : submitted ? 'In Admin review queue.' : 'Submit release when ready.' },
        { key: 'live', title: 'Verified Live Delivery', status: isLive ? 'Successful' : reviewed ? 'In Progress' : 'Blocked', owner: isLive ? 'completed' : 'admin', detail: isLive ? 'Release verified Live.' : 'Marked Live only after verification.' },
      ];
      const done = steps.filter((s) => s.status === 'Completed' || s.status === 'Successful').length;
      const currentStep = steps.find((s) => s.status !== 'Completed' && s.status !== 'Successful') || steps[steps.length - 1];
      return json({ percent: Math.round((done / steps.length) * 100), completedCount: done, totalCount: steps.length, currentStep, responsibleParty: currentStep.owner, artworkRequestsCount: artRes.rows.length, steps });
    }

    // ── PAYMENTS & PROMO WALLET ───────────────────────────────
    if (pathname === '/api/payments/mine' && method === 'GET') {
      const [payRes, instructions] = await Promise.all([
        db.execute({ sql: `SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC`, args: [user.id] }),
        getSetting(db, 'paymentInstructions', { method: 'Airtel Money', accountNumber: '0976151102', accountName: 'Joshua Silubonde', notes: '' }),
      ]);
      return json({ payments: payRes.rows, instructions });
    }

    if (pathname === '/api/payments' && method === 'POST') {
      const b = await readBody(request);
      const releaseId = String(b.releaseId || '');
      const packageId = String(b.packageId || '');
      const promoInput = String(b.promoCode || '').trim().toUpperCase();
      const promoRules = await getSetting(db, 'promoRules', { buyerDiscountPercent: 15, referrerCommissionPercent: 15, maxUsesPerBuyerPerCode: 5 });
      const earningsCfg = await getSetting(db, 'earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 });
      let purpose = String(b.purpose || 'Music Distribution');
      let original = Number(b.amountZmw || 200);
      if (releaseId) {
        const rRes = await db.execute({ sql: `SELECT title, quoted_price_zmw FROM releases WHERE id = ? AND artist_user_id = ?`, args: [releaseId, user.id] });
        if (rRes.rows.length === 0) return json({ error: 'Release not found.' }, 404);
        original = Number(rRes.rows[0].quoted_price_zmw);
        purpose = `Distribution — ${String(rRes.rows[0].title)}`;
      } else if (packageId) {
        const pRes = await db.execute({ sql: `SELECT name, price_zmw FROM packages WHERE id = ?`, args: [packageId] });
        if (pRes.rows.length > 0) { original = Number(pRes.rows[0].price_zmw); purpose = `Package — ${String(pRes.rows[0].name)}`; }
      }
      let discount = 0, appliedCode = '', referrerId: string | null = null;
      if (promoInput) {
        const ru = await db.execute({ sql: `SELECT id, status FROM users WHERE promo_code = ?`, args: [promoInput] });
        if (ru.rows.length === 0 || ru.rows[0].status !== 'active') return json({ error: 'Invalid promo code.' }, 400);
        if (String(ru.rows[0].id) === user.id) return json({ error: 'Self-referral is prohibited.' }, 400);
        const cnt = await db.execute({ sql: `SELECT COUNT(*) as c FROM payments WHERE user_id = ? AND promo_code_used = ? AND status != 'Rejected'`, args: [user.id, promoInput] });
        if (Number(cnt.rows[0]?.c ?? 0) >= Number(promoRules.maxUsesPerBuyerPerCode)) return json({ error: 'Promo code usage limit reached.' }, 400);
        discount = Math.round(original * (Number(promoRules.buyerDiscountPercent) / 100) * 100) / 100;
        appliedCode = promoInput;
        referrerId = String(ru.rows[0].id);
      }
      const finalAmt = Math.max(0, Math.round((original - discount) * 100) / 100);
      const id = uid('pay');
      const now = new Date().toISOString();
      const proofFileId = String(b.proofFileId || '');
      await db.execute({
        sql: `INSERT INTO payments (id, user_id, sota_id, release_id, package_id, purpose, amount_zmw, original_amount_zmw, discount_zmw, promo_code_used, currency, exchange_rate_usd_zmw, payment_method, payment_reference, proof_file_id, status, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ZMW', ?, 'Airtel Money', ?, ?, ?, ?, ?)`,
        args: [id, user.id, user.sota_id, releaseId, packageId, purpose, finalAmt, original, discount, appliedCode, Number(earningsCfg.exchangeRateUsdZmw), String(b.paymentReference || ''), proofFileId, proofFileId ? 'Under Review' : 'Awaiting Payment', now, now],
      });
      if (referrerId) {
        await db.execute({
          sql: `INSERT INTO promo_transactions (id, referrer_user_id, buyer_user_id, payment_id, promo_code, tx_type, sale_amount_zmw, discount_zmw, commission_zmw, status, notes, created_at)
                VALUES (?, ?, ?, ?, ?, 'commission_pending', ?, ?, ?, 'Pending', 'Awaiting Admin payment confirmation', ?)`,
          args: [uid('ptx'), referrerId, user.id, id, appliedCode, finalAmt, discount, Math.round(finalAmt * (Number(promoRules.referrerCommissionPercent) / 100) * 100) / 100, now],
        });
      }
      await notifyAdmins(db, 'Payment Submitted for Review', `${user.full_name} submitted payment evidence for ${purpose} (K${finalAmt}).`, 'payments', 'payments');
      const created = await db.execute({ sql: `SELECT * FROM payments WHERE id = ?`, args: [id] });
      return json({ payment: created.rows[0] }, 201);
    }

    if (pathname === '/api/promo/wallet' && method === 'GET') {
      const rules = await getSetting(db, 'promoRules', { buyerDiscountPercent: 15, referrerCommissionPercent: 15, maxUsesPerBuyerPerCode: 5 });
      const txRes = await db.execute({ sql: `SELECT * FROM promo_transactions WHERE referrer_user_id = ? ORDER BY created_at DESC`, args: [user.id] });
      let earned = 0, pending = 0, withdrawn = 0, salesTotal = 0;
      const refs = new Set<string>();
      for (const r of txRes.rows) {
        if (r.buyer_user_id) refs.add(String(r.buyer_user_id));
        if (r.tx_type === 'commission_pending' && r.status === 'Pending') pending += Number(r.commission_zmw || 0);
        if (r.tx_type === 'commission_earned') { earned += Number(r.commission_zmw || 0); salesTotal += Number(r.sale_amount_zmw || 0); }
        if (r.tx_type === 'withdrawal' && r.status !== 'Rejected') withdrawn += Number(r.commission_zmw || 0);
      }
      return json({ promoCode: user.promo_code, rules, summary: { referralCount: refs.size, salesTotalZmw: salesTotal, earnedCommissionZmw: earned, pendingCommissionZmw: pending, availableBalanceZmw: Math.max(0, earned - withdrawn) }, transactions: txRes.rows });
    }

    // ── ARTWORK SERVICES ──────────────────────────────────────
    if (pathname === '/api/artwork/mine' && method === 'GET') {
      const r = await db.execute({ sql: `SELECT * FROM artwork_requests WHERE artist_user_id = ? ORDER BY updated_at DESC`, args: [user.id] });
      return json({ requests: r.rows.map((x) => ({ ...x, versions: safeJson(x.versions_json, []), comments: safeJson(x.comments_json, []) })) });
    }
    if (pathname === '/api/artwork' && method === 'POST') {
      const b = await readBody(request);
      if (!String(b.releaseTitle || '').trim()) return json({ error: 'Release title required.' }, 400);
      const id = uid('art');
      const now = new Date().toISOString();
      await db.execute({
        sql: `INSERT INTO artwork_requests (id, artist_user_id, sota_id, release_title, package_tier, artist_names, instructions, references_text, status, versions_json, comments_json, timer_elapsed_seconds, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', '[]', '[]', ?, ?, ?)`,
        args: [id, user.id, user.sota_id, String(b.releaseTitle).trim(), String(b.packageTier || 'Basic'), String(b.artistNames || user.stage_name || user.full_name), String(b.instructions || ''), String(b.referencesText || ''), Number(b.timerElapsedSeconds || 0), now, now],
      });
      await notifyAdmins(db, 'New Artwork Request', `${user.stage_name || user.full_name} requested artwork for "${String(b.releaseTitle)}".`, 'artwork', 'artwork');
      return json({ id, message: 'Artwork request submitted to the design team.' }, 201);
    }
    const artAppMatch = pathname.match(/^\/api\/artwork\/([^/]+)\/approve$/);
    if (artAppMatch && method === 'POST') {
      const b = await readBody(request);
      const r = await db.execute({ sql: `SELECT artist_user_id FROM artwork_requests WHERE id = ?`, args: [artAppMatch[1]] });
      if (r.rows.length === 0) return json({ error: 'Not found.' }, 404);
      if (String(r.rows[0].artist_user_id) !== user.id) return json({ error: 'Unauthorized.' }, 403);
      await db.execute({ sql: `UPDATE artwork_requests SET status = 'Approved', approved_version = ?, updated_at = ? WHERE id = ?`, args: [Number(b.version || 1), new Date().toISOString(), artAppMatch[1]] });
      return json({ ok: true });
    }
    const artCmtMatch = pathname.match(/^\/api\/artwork\/([^/]+)\/comment$/);
    if (artCmtMatch && method === 'POST') {
      const b = await readBody(request);
      const r = await db.execute({ sql: `SELECT * FROM artwork_requests WHERE id = ?`, args: [artCmtMatch[1]] });
      if (r.rows.length === 0) return json({ error: 'Not found.' }, 404);
      const row = r.rows[0] as unknown as Record<string, unknown>;
      if (String(row.artist_user_id) !== user.id && !isAdmin) return json({ error: 'Unauthorized.' }, 403);
      const comments = safeJson<Record<string, unknown>[]>(row.comments_json, []);
      comments.push({ id: uid('ac'), author: user.stage_name || user.full_name, role: user.role, text: String(b.text || ''), requestRevision: Boolean(b.requestRevision), createdAt: new Date().toISOString() });
      const nextStatus = b.requestRevision ? 'Revision Requested' : String(row.status);
      await db.execute({ sql: `UPDATE artwork_requests SET comments_json = ?, status = ?, updated_at = ? WHERE id = ?`, args: [JSON.stringify(comments), nextStatus, new Date().toISOString(), artCmtMatch[1]] });
      return json({ comments, status: nextStatus });
    }

    // ── SOCIAL & VERIFICATION ─────────────────────────────────
    if (pathname === '/api/social/feed' && method === 'GET') {
      const postsRes = await db.execute({
        sql: `SELECT p.*, u.full_name, u.stage_name, u.sota_id, u.avatar_url, u.verified, u.verification_comment, u.role
              FROM social_posts p JOIN users u ON u.id = p.author_user_id WHERE p.hidden = 0 OR ? = 1 ORDER BY p.created_at DESC LIMIT 50`,
        args: [isAdmin ? 1 : 0],
      });
      const posts = [];
      for (const p of postsRes.rows) {
        const cRes = await db.execute({
          sql: `SELECT c.*, u.full_name, u.stage_name, u.verified FROM social_comments c JOIN users u ON u.id = c.author_user_id WHERE c.post_id = ? AND (c.hidden = 0 OR ? = 1) ORDER BY c.created_at ASC`,
          args: [String(p.id), isAdmin ? 1 : 0],
        });
        const likes = safeJson<string[]>(p.likes_json, []);
        posts.push({ ...p, verified: Boolean(Number(p.verified || 0)), likesCount: likes.length, likedByMe: likes.includes(user.id), comments: cRes.rows.map((c) => ({ ...c, verified: Boolean(Number(c.verified || 0)) })) });
      }
      const fRes = await db.execute({ sql: `SELECT following_id FROM follows WHERE follower_id = ?`, args: [user.id] });
      return json({ posts, followingIds: fRes.rows.map((r) => String(r.following_id)) });
    }
    if (pathname === '/api/social/posts' && method === 'POST') {
      const b = await readBody(request);
      if (!String(b.content || '').trim()) return json({ error: 'Empty post.' }, 400);
      const id = uid('pst');
      await db.execute({ sql: `INSERT INTO social_posts (id, author_user_id, content, post_type, media_url, likes_json, hidden, created_at) VALUES (?, ?, ?, ?, '', '[]', 0, ?)`, args: [id, user.id, String(b.content).trim(), ['update', 'story', 'release_share'].includes(String(b.postType)) ? String(b.postType) : 'update', new Date().toISOString()] });
      return json({ id }, 201);
    }
    const likeMatch = pathname.match(/^\/api\/social\/posts\/([^/]+)\/like$/);
    if (likeMatch && method === 'POST') {
      const pRes = await db.execute({ sql: `SELECT likes_json FROM social_posts WHERE id = ?`, args: [likeMatch[1]] });
      if (pRes.rows.length === 0) return json({ error: 'Not found.' }, 404);
      const likes = new Set(safeJson<string[]>(pRes.rows[0].likes_json, []));
      if (likes.has(user.id)) likes.delete(user.id); else likes.add(user.id);
      await db.execute({ sql: `UPDATE social_posts SET likes_json = ? WHERE id = ?`, args: [JSON.stringify([...likes]), likeMatch[1]] });
      return json({ likesCount: likes.size, likedByMe: likes.has(user.id) });
    }
    const cmtPostMatch = pathname.match(/^\/api\/social\/posts\/([^/]+)\/comments$/);
    if (cmtPostMatch && method === 'POST') {
      const b = await readBody(request);
      if (!String(b.content || '').trim()) return json({ error: 'Empty comment.' }, 400);
      const id = uid('cmt');
      const now = new Date().toISOString();
      await db.execute({ sql: `INSERT INTO social_comments (id, post_id, author_user_id, content, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)`, args: [id, cmtPostMatch[1], user.id, String(b.content).trim(), now, now] });
      return json({ id }, 201);
    }
    const delCmtMatch = pathname.match(/^\/api\/social\/comments\/([^/]+)$/);
    if (delCmtMatch && method === 'DELETE') {
      const cRes = await db.execute({ sql: `SELECT author_user_id FROM social_comments WHERE id = ?`, args: [delCmtMatch[1]] });
      if (cRes.rows.length === 0) return json({ error: 'Not found.' }, 404);
      if (String(cRes.rows[0].author_user_id) !== user.id && !isAdmin) return json({ error: 'Unauthorized.' }, 403);
      await db.execute({ sql: `DELETE FROM social_comments WHERE id = ?`, args: [delCmtMatch[1]] });
      return json({ ok: true });
    }
    const followMatch = pathname.match(/^\/api\/social\/follow\/([^/]+)$/);
    if (followMatch && method === 'POST') {
      const target = followMatch[1];
      if (target === user.id) return json({ error: 'Cannot follow yourself.' }, 400);
      const ex = await db.execute({ sql: `SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?`, args: [user.id, target] });
      if (ex.rows.length > 0) {
        await db.execute({ sql: `DELETE FROM follows WHERE follower_id = ? AND following_id = ?`, args: [user.id, target] });
        return json({ following: false });
      }
      await db.execute({ sql: `INSERT INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)`, args: [user.id, target, new Date().toISOString()] });
      return json({ following: true });
    }

    if (pathname === '/api/verification/apply' && method === 'POST') {
      const b = await readBody(request);
      const id = uid('ver');
      const now = new Date().toISOString();
      await db.execute({ sql: `INSERT INTO verification_applications (id, user_id, sota_id, answers_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Pending', ?, ?)`, args: [id, user.id, user.sota_id, JSON.stringify(b.answers || {}), now, now] });
      await notifyAdmins(db, 'Verification Application', `${user.stage_name || user.full_name} applied for Creator Verification.`, 'verification', 'verification');
      return json({ id }, 201);
    }
    if (pathname === '/api/verification/mine' && method === 'GET') {
      const r = await db.execute({ sql: `SELECT * FROM verification_applications WHERE user_id = ? ORDER BY created_at DESC`, args: [user.id] });
      return json({ applications: r.rows });
    }

    // ── NOTIFICATIONS & MESSAGES ──────────────────────────────
    if (pathname === '/api/notifications' && method === 'GET') {
      const nRes = await db.execute({ sql: `SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 60`, args: [user.id] });
      return json({ notifications: nRes.rows.map((n) => ({ ...n, read: Boolean(Number(n.read)) })), unreadCount: nRes.rows.filter((n) => Number(n.read) === 0).length });
    }
    if (pathname === '/api/notifications/read-all' && method === 'POST') {
      await db.execute({ sql: `UPDATE notifications SET read = 1 WHERE user_id = ?`, args: [user.id] });
      return json({ ok: true });
    }
    const ntfReadMatch = pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
    if (ntfReadMatch && method === 'POST') {
      await db.execute({ sql: `UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?`, args: [ntfReadMatch[1], user.id] });
      return json({ ok: true });
    }
    if (pathname === '/api/messages' && method === 'GET') {
      const mRes = await db.execute({
        sql: `SELECT m.*, s.full_name as sender_name, s.role as sender_role, r.full_name as recipient_name
              FROM messages m JOIN users s ON s.id = m.sender_user_id JOIN users r ON r.id = m.recipient_user_id
              WHERE m.sender_user_id = ? OR m.recipient_user_id = ? ORDER BY m.created_at DESC LIMIT 100`,
        args: [user.id, user.id],
      });
      return json({ messages: mRes.rows });
    }
    if (pathname === '/api/messages' && method === 'POST') {
      const b = await readBody(request);
      let recipientId = String(b.recipientUserId || '').trim();
      if (!recipientId && !isAdmin) {
        const adm = await db.execute(`SELECT id FROM users WHERE role IN ('primary_admin','admin') ORDER BY role DESC LIMIT 1`);
        if (adm.rows.length > 0) recipientId = String(adm.rows[0].id);
      }
      if (!recipientId || !String(b.body || '').trim()) return json({ error: 'Recipient and message body required.' }, 400);
      const id = uid('msg');
      await db.execute({ sql: `INSERT INTO messages (id, sender_user_id, recipient_user_id, subject, body, read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)`, args: [id, user.id, recipientId, String(b.subject || 'Message'), String(b.body).trim(), new Date().toISOString()] });
      await createNotification(db, { userId: recipientId, title: `New Message from ${user.stage_name || user.full_name}`, body: String(b.subject || 'Message'), category: 'message', linkTab: 'messages' });
      return json({ id }, 201);
    }

    // ── EARNINGS, WITHDRAWALS, TEMPLATES & TICKETS ────────────
    if (pathname === '/api/earnings/mine' && method === 'GET') {
      const cfg = await getSetting(db, 'earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 });
      const [recRes, wRes] = await Promise.all([
        db.execute({ sql: `SELECT * FROM earnings_records WHERE artist_user_id = ? ORDER BY created_at DESC`, args: [user.id] }),
        db.execute({ sql: `SELECT * FROM withdrawals WHERE user_id = ? ORDER BY created_at DESC`, args: [user.id] }),
      ]);
      const buckets: Record<string, number> = { 'PAY TRACK': 0, CAREER: 0, PROMO: 0 };
      let totalStreams = 0, totalListeners = 0;
      for (const r of recRes.rows) {
        if (buckets[String(r.bucket)] !== undefined) buckets[String(r.bucket)] += Number(r.amount_zmw || 0);
        totalStreams += Number(r.streams || 0);
        totalListeners += Number(r.listeners || 0);
      }
      const totalEarned = buckets['PAY TRACK'] + buckets.CAREER + buckets.PROMO;
      const withdrawn = wRes.rows.filter((w) => w.status !== 'Rejected').reduce((s, w) => s + Number(w.amount_zmw || 0), 0);
      return json({ config: cfg, buckets, totalStreams, totalListeners, totalEarnedZmw: totalEarned, availableZmw: Math.max(0, totalEarned - withdrawn), thresholdZmw: Number(cfg.withdrawalThresholdUsd) * Number(cfg.exchangeRateUsdZmw), records: recRes.rows, withdrawals: wRes.rows });
    }
    if (pathname === '/api/withdrawals' && method === 'POST') {
      const b = await readBody(request);
      const source = b.source === 'PROMO' ? 'PROMO' : 'EARNINGS';
      const amountZmw = Number(b.amountZmw || 0);
      const cfg = await getSetting(db, 'earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 });
      const minZmw = Number(cfg.withdrawalThresholdUsd) * Number(cfg.exchangeRateUsdZmw);
      if (!String(b.payoutDetails || '').trim() || !Number.isFinite(amountZmw) || amountZmw < minZmw) {
        return json({ error: `Minimum withdrawal is USD $${cfg.withdrawalThresholdUsd} (K${minZmw.toFixed(0)}).` }, 400);
      }
      if (source === 'EARNINGS') {
        const e = await db.execute({ sql: `SELECT COALESCE(SUM(amount_zmw),0) as s FROM earnings_records WHERE artist_user_id = ?`, args: [user.id] });
        const w = await db.execute({ sql: `SELECT COALESCE(SUM(amount_zmw),0) as s FROM withdrawals WHERE user_id = ? AND source = 'EARNINGS' AND status != 'Rejected'`, args: [user.id] });
        if (amountZmw > Number(e.rows[0]?.s || 0) - Number(w.rows[0]?.s || 0)) return json({ error: 'Insufficient earnings balance.' }, 400);
      } else {
        const e = await db.execute({ sql: `SELECT COALESCE(SUM(commission_zmw),0) as s FROM promo_transactions WHERE referrer_user_id = ? AND tx_type = 'commission_earned'`, args: [user.id] });
        const w = await db.execute({ sql: `SELECT COALESCE(SUM(commission_zmw),0) as s FROM promo_transactions WHERE referrer_user_id = ? AND tx_type = 'withdrawal' AND status != 'Rejected'`, args: [user.id] });
        if (amountZmw > Number(e.rows[0]?.s || 0) - Number(w.rows[0]?.s || 0)) return json({ error: 'Insufficient promo balance.' }, 400);
      }
      const now = new Date().toISOString();
      const id = uid('wdr');
      await db.execute({
        sql: `INSERT INTO withdrawals (id, user_id, sota_id, source, amount_zmw, amount_usd_equivalent, exchange_rate_usd_zmw, payout_details, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
        args: [id, user.id, user.sota_id, source, amountZmw, amountZmw / Number(cfg.exchangeRateUsdZmw), Number(cfg.exchangeRateUsdZmw), String(b.payoutDetails).trim(), now, now],
      });
      await notifyAdmins(db, 'New Withdrawal Request', `${user.stage_name || user.full_name} requested K${amountZmw.toFixed(2)} (${source}).`, 'earnings', 'earnings');
      return json({ id }, 201);
    }
    if (pathname === '/api/promo-templates' && method === 'GET') {
      const r = await db.execute(`SELECT * FROM promo_templates WHERE active = 1 ORDER BY created_at DESC`);
      return json({ templates: r.rows });
    }
    if (pathname === '/api/tickets/mine' && method === 'GET') {
      const r = await db.execute({ sql: `SELECT * FROM support_tickets WHERE user_id = ? ORDER BY updated_at DESC`, args: [user.id] });
      return json({ tickets: r.rows.map((t) => ({ ...t, replies: safeJson(t.replies_json, []) })) });
    }
    if (pathname === '/api/tickets' && method === 'POST') {
      const b = await readBody(request);
      if (!String(b.subject || '').trim() || !String(b.description || '').trim()) return json({ error: 'Subject and description required.' }, 400);
      const id = uid('tkt');
      const now = new Date().toISOString();
      await db.execute({ sql: `INSERT INTO support_tickets (id, user_id, sota_id, category, subject, description, status, replies_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'Open', '[]', ?, ?)`, args: [id, user.id, user.sota_id, String(b.category || 'General'), String(b.subject).trim(), String(b.description).trim(), now, now] });
      await notifyAdmins(db, 'New Help Desk Ticket', `${user.full_name} opened ticket: ${String(b.subject)}`, 'helpdesk', 'helpdesk');
      return json({ id }, 201);
    }

    // ── ADMIN CONTROL CENTRE ──────────────────────────────────
    if (pathname.startsWith('/api/admin/')) {
      if (!isAdmin) return json({ error: 'Administrator permissions required.' }, 403);

      if (pathname === '/api/admin/overview' && method === 'GET') {
        const r2List = await env.SOTA_MEDIA_BUCKET.list();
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
          metrics: { totalUsers: Number(u.rows[0]?.c ?? 0), totalReleases: Number(rel.rows[0]?.c ?? 0), pendingPayments: Number(pay.rows[0]?.c ?? 0), pendingRecoveries: Number(rec.rows[0]?.c ?? 0), activeArtwork: Number(art.rows[0]?.c ?? 0), openTickets: Number(tkt.rows[0]?.c ?? 0), pendingVerifications: Number(ver.rows[0]?.c ?? 0) },
          storage: { fileCount: r2List.objects.length, totalBytes: r2List.objects.reduce((s, o) => s + o.size, 0), mode: 'Cloudflare R2 Native Bucket' },
        });
      }

      if (pathname === '/api/admin/users' && method === 'GET') {
        const r = await db.execute(`SELECT * FROM users ORDER BY created_at DESC`);
        return json({ users: r.rows.map((u) => sanitizeUser(u as unknown as Record<string, unknown>)) });
      }
      if (pathname === '/api/admin/users' && method === 'POST') {
        const b = await readBody(request);
        const role = String(b.role || 'artist');
        if (role === 'primary_admin') return json({ error: 'Cannot create or replace Primary Admin.' }, 403);
        if (role === 'admin' && user.role !== 'primary_admin') return json({ error: 'Only Primary Admin creates Admins.' }, 403);
        const email = String(b.email || '').trim().toLowerCase();
        const pw = String(b.password || '');
        if (!email.includes('@') || !String(b.fullName || '').trim() || pw.length < 8) return json({ error: 'Email, name, and 8+ char password required.' }, 400);
        const id = uid('usr');
        const sotaId = generateSotaId();
        const now = new Date().toISOString();
        await db.execute({
          sql: `INSERT INTO users (id, sota_id, email, phone, full_name, stage_name, role, status, password_hash, city, country, genre, promo_code, permissions_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [id, sotaId, email, String(b.phone || ''), String(b.fullName).trim(), String(b.stageName || b.fullName), role, await hashPassword(pw), String(b.city || ''), String(b.country || 'Zambia'), String(b.genre || ''), generatePromoCode(String(b.fullName)), JSON.stringify(b.permissions || {}), now, now],
        });
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'ADMIN_USER_CREATED', entityType: 'user', entityId: id, newValue: { email, role, sotaId } });
        return json({ id, sotaId }, 201);
      }
      const uStatMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/status$/);
      if (uStatMatch && method === 'PUT') {
        const b = await readBody(request);
        const target = await db.execute({ sql: `SELECT role, status FROM users WHERE id = ?`, args: [uStatMatch[1]] });
        if (target.rows.length === 0) return json({ error: 'Not found.' }, 404);
        if (target.rows[0].role === 'primary_admin' && user.role !== 'primary_admin') return json({ error: 'Cannot modify Primary Admin.' }, 403);
        const nextStatus = ['active', 'suspended', 'pending'].includes(String(b.status)) ? String(b.status) : 'active';
        await db.execute({ sql: `UPDATE users SET status = ?, updated_at = ? WHERE id = ?`, args: [nextStatus, new Date().toISOString(), uStatMatch[1]] });
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'USER_STATUS_UPDATED', entityType: 'user', entityId: uStatMatch[1], previousValue: { status: target.rows[0].status }, newValue: { status: nextStatus } });
        return json({ ok: true });
      }

      if (pathname === '/api/admin/recovery-requests' && method === 'GET') {
        const r = await db.execute(`SELECT id, user_id, email, phone, status, reset_expires_at, issued_by_admin_id, notes, created_at, updated_at FROM password_recovery_requests ORDER BY created_at DESC`);
        return json({ requests: r.rows });
      }
      const recIssueMatch = pathname.match(/^\/api\/admin\/recovery-requests\/([^/]+)\/issue-code$/);
      if (recIssueMatch && method === 'POST') {
        const b = await readBody(request);
        const rRes = await db.execute({ sql: `SELECT * FROM password_recovery_requests WHERE id = ?`, args: [recIssueMatch[1]] });
        if (rRes.rows.length === 0) return json({ error: 'Not found.' }, 404);
        const rec = rRes.rows[0] as unknown as Record<string, unknown>;
        if (!rec.user_id) return json({ error: 'No registered user matched this email.' }, 400);
        await db.execute({ sql: `UPDATE password_recovery_requests SET status = 'Expired', updated_at = ? WHERE user_id = ? AND status = 'Code Issued'`, args: [new Date().toISOString(), String(rec.user_id)] });
        const resetCode = generateRandomCode('RST', 4);
        const expiresAt = new Date(Date.now() + RESET_CODE_EXPIRY_MS).toISOString();
        await db.execute({
          sql: `UPDATE password_recovery_requests SET status = 'Code Issued', reset_code_hash = ?, reset_expires_at = ?, issued_by_admin_id = ?, notes = ?, updated_at = ? WHERE id = ?`,
          args: [await sha256Hex(resetCode), expiresAt, user.id, String(b.notes || 'Identity verified by Admin'), new Date().toISOString(), recIssueMatch[1]],
        });
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'PASSWORD_RESET_CODE_ISSUED', entityType: 'password_recovery_request', entityId: recIssueMatch[1], newValue: { expiresAt } });
        return json({ resetCode, expiresAt, note: 'Single-use code valid for exactly 30 minutes.' });
      }

      if (pathname === '/api/admin/releases' && method === 'GET') {
        const r = await db.execute(`SELECT * FROM releases ORDER BY updated_at DESC`);
        return json({ releases: await attachTracks(db, r.rows as unknown as Record<string, unknown>[]) });
      }
      if (pathname === '/api/admin/releases/existing' && method === 'POST') {
        const b = await readBody(request);
        const uRes = await db.execute({ sql: `SELECT sota_id, full_name, stage_name FROM users WHERE id = ?`, args: [String(b.artistUserId || '')] });
        if (uRes.rows.length === 0 || !String(b.title || '').trim()) return json({ error: 'Valid artist and title required.' }, 400);
        const id = uid('rel');
        const now = new Date().toISOString();
        const paid = b.alreadyPaid !== false;
        await db.execute({
          sql: `INSERT INTO releases (id, artist_user_id, sota_id, title, release_type, main_artist, genre, release_date, is_existing_catalog, already_paid, status, upload_status, payment_status, quoted_price_zmw, admin_notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'Ready for Processing', ?, ?, ?, ?, ?)`,
          args: [id, String(b.artistUserId), String(uRes.rows[0].sota_id), String(b.title).trim(), ['Single', 'EP', 'Album'].includes(String(b.releaseType)) ? String(b.releaseType) : 'Single', String(uRes.rows[0].stage_name || uRes.rows[0].full_name), String(b.genre || ''), String(b.releaseDate || ''), paid ? 1 : 0, String(b.status || 'Live'), paid ? 'Confirmed' : 'Awaiting Payment', Number(b.historicalPriceZmw || 0), String(b.adminNotes || 'Assigned existing catalog project'), now, now],
        });
        await saveReleaseTracks(db, id, Array.isArray(b.tracks) && b.tracks.length ? (b.tracks as Record<string, unknown>[]) : [{ title: String(b.title) }]);
        await createNotification(db, { userId: String(b.artistUserId), title: 'Existing Release Assigned', body: `"${String(b.title)}" added to your account.`, category: 'distribution', linkTab: 'releases' });
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'EXISTING_RELEASE_ASSIGNED', entityType: 'release', entityId: id, newValue: { artistUserId: b.artistUserId, title: b.title } });
        return json({ id }, 201);
      }
      const relStatMatch = pathname.match(/^\/api\/admin\/releases\/([^/]+)\/status$/);
      if (relStatMatch && method === 'PUT') {
        const b = await readBody(request);
        const ex = await db.execute({ sql: `SELECT * FROM releases WHERE id = ?`, args: [relStatMatch[1]] });
        if (ex.rows.length === 0) return json({ error: 'Not found.' }, 404);
        const row = ex.rows[0] as unknown as Record<string, unknown>;
        const nextStatus = String(b.status || row.status);
        const nextUpload = String(b.uploadStatus || row.upload_status);
        if (nextStatus !== row.status && !isValidStatusTransition(String(row.status), nextStatus)) {
          return json({ error: `Invalid transition from "${String(row.status)}" to "${nextStatus}".` }, 400);
        }
        const now = new Date().toISOString();
        await db.execute({
          sql: `UPDATE releases SET status=?, upload_status=?, admin_notes=?, artist_feedback=?, ready_for_processing_at=?, live_verified_at=?, updated_at=? WHERE id=?`,
          args: [nextStatus, nextUpload, String(b.adminNotes ?? row.admin_notes), String(b.artistFeedback ?? row.artist_feedback), nextUpload === 'Ready for Processing' ? now : (row.ready_for_processing_at ? String(row.ready_for_processing_at) : null), nextStatus === 'Live' ? now : (row.live_verified_at ? String(row.live_verified_at) : null), now, relStatMatch[1]],
        });
        await createNotification(db, { userId: String(row.artist_user_id), title: `Release Update: ${String(row.title)}`, body: `Status: "${nextStatus}" · Upload: "${nextUpload}".`, category: 'distribution', linkTab: 'releases' });
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'RELEASE_STATUS_CHANGED', entityType: 'release', entityId: relStatMatch[1], previousValue: { status: row.status }, newValue: { status: nextStatus, uploadStatus: nextUpload } });
        return json({ ok: true });
      }
      const zipMatch = pathname.match(/^\/api\/admin\/releases\/([^/]+)\/download-zip$/);
      if (zipMatch && method === 'GET') {
        const rel = await getReleaseWithTracks(db, zipMatch[1]);
        if (!rel) return json({ error: 'Not found.' }, 404);
        const zip = new JSZip();
        zip.file('metadata.json', JSON.stringify(rel, null, 2));
        const fRes = await db.execute({ sql: `SELECT * FROM files WHERE release_id = ?`, args: [zipMatch[1]] });
        for (const f of fRes.rows) {
          const obj = await env.SOTA_MEDIA_BUCKET.get(String(f.storage_key));
          if (obj) zip.file(`${f.category === 'artwork' ? 'artwork' : 'audio'}/${String(f.original_name)}`, await obj.arrayBuffer());
        }
        const now = new Date().toISOString();
        await db.execute({ sql: `INSERT INTO download_logs (id, release_id, admin_user_id, download_type, status, confirmed_at, created_at) VALUES (?, ?, ?, 'zip_bundle', 'Downloaded by Admin', ?, ?)`, args: [uid('dl'), zipMatch[1], user.id, now, now] });
        await db.execute({ sql: `UPDATE releases SET upload_status = 'Downloaded by Admin', downloaded_by_admin_id = ?, downloaded_at = ?, updated_at = ? WHERE id = ?`, args: [user.id, now, now, zipMatch[1]] });
        const out = await zip.generateAsync({ type: 'uint8array' });
        return new Response(out as unknown as BodyInit, { status: 200, headers: { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${String(rel.sota_id)}-${String(rel.title).replace(/[^\w\- ]/g, '_')}.zip"` } });
      }

      if (pathname === '/api/admin/payments' && method === 'GET') {
        const r = await db.execute(`SELECT p.*, u.full_name, u.stage_name FROM payments p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC`);
        return json({ payments: r.rows });
      }
      const payVerMatch = pathname.match(/^\/api\/admin\/payments\/([^/]+)\/verify$/);
      if (payVerMatch && method === 'PUT') {
        const b = await readBody(request);
        const outcome = String(b.status);
        if (!['Confirmed', 'Rejected', 'Under Review'].includes(outcome)) return json({ error: 'Invalid status.' }, 400);
        const pRes = await db.execute({ sql: `SELECT * FROM payments WHERE id = ?`, args: [payVerMatch[1]] });
        if (pRes.rows.length === 0) return json({ error: 'Not found.' }, 404);
        const p = pRes.rows[0] as unknown as Record<string, unknown>;
        const now = new Date().toISOString();
        await db.execute({ sql: `UPDATE payments SET status=?, admin_notes=?, verified_by_admin_id=?, verified_at=?, updated_at=? WHERE id=?`, args: [outcome, String(b.adminNotes || ''), user.id, now, now, payVerMatch[1]] });
        if (outcome === 'Confirmed') {
          if (p.release_id) {
            await db.execute({ sql: `UPDATE releases SET payment_status='Confirmed', status=CASE WHEN status IN ('Awaiting Payment','Unpaid Draft') THEN 'Paid' ELSE status END, updated_at=? WHERE id=?`, args: [now, String(p.release_id)] });
          }
          const pend = await db.execute({ sql: `SELECT * FROM promo_transactions WHERE payment_id = ? AND tx_type = 'commission_pending' AND status = 'Pending'`, args: [payVerMatch[1]] });
          for (const tx of pend.rows) {
            await db.execute({ sql: `UPDATE promo_transactions SET status='Converted' WHERE id=?`, args: [String(tx.id)] });
            await db.execute({
              sql: `INSERT INTO promo_transactions (id, referrer_user_id, buyer_user_id, payment_id, promo_code, tx_type, sale_amount_zmw, discount_zmw, commission_zmw, status, notes, created_at) VALUES (?, ?, ?, ?, ?, 'commission_earned', ?, ?, ?, 'Confirmed', 'Commission earned after Admin confirmation', ?)`,
              args: [uid('ptx'), String(tx.referrer_user_id), String(tx.buyer_user_id), payVerMatch[1], String(tx.promo_code), Number(tx.sale_amount_zmw), Number(tx.discount_zmw), Number(tx.commission_zmw), now],
            });
            await createNotification(db, { userId: String(tx.referrer_user_id), title: 'Promo Commission Earned', body: `K${Number(tx.commission_zmw).toFixed(2)} credited to your Promo Wallet.`, category: 'promo', linkTab: 'promo' });
          }
        }
        await createNotification(db, { userId: String(p.user_id), title: `Payment ${outcome}`, body: `Payment of K${Number(p.amount_zmw).toFixed(2)} marked "${outcome}".`, category: 'payments', linkTab: 'payments' });
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'PAYMENT_VERIFIED', entityType: 'payment', entityId: payVerMatch[1], previousValue: { status: p.status }, newValue: { status: outcome } });
        return json({ ok: true });
      }

      if (pathname === '/api/admin/artwork' && method === 'GET') {
        const r = await db.execute(`SELECT a.*, u.full_name, u.stage_name FROM artwork_requests a JOIN users u ON u.id = a.artist_user_id ORDER BY a.updated_at DESC`);
        return json({ requests: r.rows.map((x) => ({ ...x, versions: safeJson(x.versions_json, []), comments: safeJson(x.comments_json, []) })) });
      }
      const admArtMatch = pathname.match(/^\/api\/admin\/artwork\/([^/]+)$/);
      if (admArtMatch && method === 'PUT') {
        const b = await readBody(request);
        const ex = await db.execute({ sql: `SELECT * FROM artwork_requests WHERE id = ?`, args: [admArtMatch[1]] });
        if (ex.rows.length === 0) return json({ error: 'Not found.' }, 404);
        const row = ex.rows[0] as unknown as Record<string, unknown>;
        const versions = safeJson<Record<string, unknown>[]>(row.versions_json, []);
        if (b.newVersionUrl) versions.push({ version: versions.length + 1, url: String(b.newVersionUrl), note: String(b.versionNote || 'Preview draft'), uploadedAt: new Date().toISOString() });
        await db.execute({ sql: `UPDATE artwork_requests SET status=?, versions_json=?, deliverable_file_id=?, updated_at=? WHERE id=?`, args: [String(b.status || row.status), JSON.stringify(versions), String(b.deliverableFileId ?? row.deliverable_file_id), new Date().toISOString(), admArtMatch[1]] });
        await createNotification(db, { userId: String(row.artist_user_id), title: `Artwork Update: ${String(row.release_title)}`, body: `Status: "${String(b.status || row.status)}".`, category: 'artwork', linkTab: 'artwork' });
        return json({ ok: true });
      }

      if (pathname === '/api/admin/settings' && method === 'GET') {
        const r = await db.execute(`SELECT key, value_json FROM platform_settings`);
        const map: Record<string, unknown> = {};
        for (const row of r.rows) map[String(row.key)] = safeJson(row.value_json, {});
        return json({ settings: map });
      }
      const setMatch = pathname.match(/^\/api\/admin\/settings\/([^/]+)$/);
      if (setMatch && method === 'PUT') {
        const key = setMatch[1];
        if (!['pricing', 'paymentInstructions', 'promoRules', 'earnings', 'workflowTimer', 'helpDesk', 'brandLogos'].includes(key)) return json({ error: 'Unknown settings key.' }, 400);
        const b = await readBody(request);
        const prev = await getSetting(db, key, {});
        await setSetting(db, key, b.value ?? {}, user.id);
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'SETTINGS_UPDATED', entityType: 'setting', entityId: key, previousValue: prev, newValue: b.value });
        return json({ ok: true });
      }

      if (pathname === '/api/admin/packages' && method === 'GET') {
        const r = await db.execute(`SELECT * FROM packages ORDER BY category ASC, price_zmw ASC`);
        return json({ packages: r.rows.map((p) => ({ ...p, features: safeJson(p.features_json, []) })) });
      }
      if (pathname === '/api/admin/packages' && method === 'POST') {
        const b = await readBody(request);
        const id = uid('pkg');
        const now = new Date().toISOString();
        await db.execute({
          sql: `INSERT INTO packages (id, name, category, billing_cycle, price_zmw, description, features_json, tier, discount_percent, visible, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          args: [id, String(b.name || 'New Package'), String(b.category || 'distribution'), String(b.billingCycle || 'one_time'), Number(b.priceZmw || 0), String(b.description || ''), JSON.stringify(Array.isArray(b.features) ? b.features : []), String(b.tier || ''), Number(b.discountPercent || 0), now, now],
        });
        return json({ id }, 201);
      }

      if (pathname === '/api/admin/verifications' && method === 'GET') {
        const r = await db.execute(`SELECT v.*, u.full_name, u.stage_name, u.email FROM verification_applications v JOIN users u ON u.id = v.user_id ORDER BY v.created_at DESC`);
        return json({ applications: r.rows });
      }
      const verMatch = pathname.match(/^\/api\/admin\/verifications\/([^/]+)$/);
      if (verMatch && method === 'PUT') {
        const b = await readBody(request);
        const status = String(b.status);
        const comment = String(b.publicComment || '');
        const vRes = await db.execute({ sql: `SELECT user_id FROM verification_applications WHERE id = ?`, args: [verMatch[1]] });
        if (vRes.rows.length === 0) return json({ error: 'Not found.' }, 404);
        const now = new Date().toISOString();
        await db.execute({ sql: `UPDATE verification_applications SET status=?, public_comment=?, reviewed_by_admin_id=?, updated_at=? WHERE id=?`, args: [status, comment, user.id, now, verMatch[1]] });
        if (status === 'Approved') await db.execute({ sql: `UPDATE users SET verified=1, verification_comment=?, updated_at=? WHERE id=?`, args: [comment || 'Verified SOTA 325 Creator', now, String(vRes.rows[0].user_id)] });
        else if (status === 'Revoked' || status === 'Rejected') await db.execute({ sql: `UPDATE users SET verified=0, verification_comment='', updated_at=? WHERE id=?`, args: [now, String(vRes.rows[0].user_id)] });
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'VERIFICATION_REVIEWED', entityType: 'verification', entityId: verMatch[1], newValue: { status, comment } });
        return json({ ok: true });
      }

      if (pathname === '/api/admin/earnings' && method === 'GET') {
        const [recs, w] = await Promise.all([
          db.execute(`SELECT e.*, u.full_name, u.stage_name FROM earnings_records e JOIN users u ON u.id = e.artist_user_id ORDER BY e.created_at DESC LIMIT 200`),
          db.execute(`SELECT w.*, u.full_name, u.stage_name FROM withdrawals w JOIN users u ON u.id = w.user_id ORDER BY w.created_at DESC`),
        ]);
        return json({ records: recs.rows, withdrawals: w.rows });
      }
      if (pathname === '/api/admin/earnings/import' && method === 'POST') {
        const b = await readBody(request);
        const cfg = await getSetting(db, 'earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 });
        const rate = Number(cfg.exchangeRateUsdZmw);
        const rows = Array.isArray(b.rows) ? (b.rows as Record<string, unknown>[]) : [];
        let imported = 0;
        const now = new Date().toISOString();
        for (const r of rows) {
          const uRes = await db.execute({ sql: `SELECT id FROM users WHERE sota_id = ?`, args: [String(r.sotaId || '').trim()] });
          if (uRes.rows.length === 0) continue;
          const usd = Number(r.amountUsd || 0);
          const bucket = ['PAY TRACK', 'CAREER', 'PROMO'].includes(String(r.bucket)) ? String(r.bucket) : 'PAY TRACK';
          await db.execute({
            sql: `INSERT INTO earnings_records (id, artist_user_id, sota_id, bucket, period, streams, listeners, sales_count, amount_usd, exchange_rate_usd_zmw, amount_zmw, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CSV Import', ?)`,
            args: [uid('ern'), String(uRes.rows[0].id), String(r.sotaId), bucket, String(r.period || '2026-12'), Number(r.streams || 0), Number(r.listeners || 0), Number(r.sales || 0), usd, rate, Math.round(usd * rate * 100) / 100, now],
          });
          imported += 1;
        }
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'EARNINGS_CSV_IMPORTED', entityType: 'earnings', entityId: 'batch', newValue: { imported, rate } });
        return json({ imported });
      }
      const wdrMatch = pathname.match(/^\/api\/admin\/withdrawals\/([^/]+)$/);
      if (wdrMatch && method === 'PUT') {
        const b = await readBody(request);
        if (!['Pending', 'Under Review', 'Paid', 'Rejected'].includes(String(b.status))) return json({ error: 'Invalid status.' }, 400);
        await db.execute({ sql: `UPDATE withdrawals SET status=?, admin_notes=?, processed_by_admin_id=?, updated_at=? WHERE id=?`, args: [String(b.status), String(b.adminNotes || ''), user.id, new Date().toISOString(), wdrMatch[1]] });
        return json({ ok: true });
      }

      if (pathname === '/api/admin/tickets' && method === 'GET') {
        const r = await db.execute(`SELECT t.*, u.full_name, u.stage_name FROM support_tickets t JOIN users u ON u.id = t.user_id ORDER BY t.updated_at DESC`);
        return json({ tickets: r.rows.map((t) => ({ ...t, replies: safeJson(t.replies_json, []) })) });
      }
      const tktMatch = pathname.match(/^\/api\/admin\/tickets\/([^/]+)$/);
      if (tktMatch && method === 'PUT') {
        const b = await readBody(request);
        const ex = await db.execute({ sql: `SELECT * FROM support_tickets WHERE id = ?`, args: [tktMatch[1]] });
        if (ex.rows.length === 0) return json({ error: 'Not found.' }, 404);
        const t = ex.rows[0] as unknown as Record<string, unknown>;
        const replies = safeJson<Record<string, unknown>[]>(t.replies_json, []);
        if (b.replyText) replies.push({ author: user.full_name, role: user.role, text: String(b.replyText), createdAt: new Date().toISOString() });
        const nextStatus = String(b.status || t.status);
        await db.execute({ sql: `UPDATE support_tickets SET status=?, replies_json=?, updated_at=? WHERE id=?`, args: [nextStatus, JSON.stringify(replies), new Date().toISOString(), tktMatch[1]] });
        await createNotification(db, { userId: String(t.user_id), title: 'Support Ticket Update', body: `"${String(t.subject)}" is now ${nextStatus}.`, category: 'helpdesk', linkTab: 'helpdesk' });
        return json({ ok: true });
      }

      if (pathname === '/api/admin/showcase' && method === 'GET') {
        const r = await db.execute(`SELECT * FROM public_showcase ORDER BY section ASC, sort_order ASC`);
        return json({ showcase: r.rows });
      }
      if (pathname === '/api/admin/showcase' && method === 'POST') {
        const b = await readBody(request);
        const id = uid('sc');
        await db.execute({
          sql: `INSERT INTO public_showcase (id, section, title, subtitle, body, image_url, link_url, verified, is_sample, sort_order, visible, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?)`,
          args: [id, String(b.section || 'featured_artist'), String(b.title || ''), String(b.subtitle || ''), String(b.body || ''), String(b.imageUrl || ''), String(b.linkUrl || ''), b.verified ? 1 : 0, Number(b.sortOrder || 10), new Date().toISOString()],
        });
        return json({ id }, 201);
      }
      const scDelMatch = pathname.match(/^\/api\/admin\/showcase\/([^/]+)$/);
      if (scDelMatch && method === 'DELETE') {
        await db.execute({ sql: `DELETE FROM public_showcase WHERE id = ?`, args: [scDelMatch[1]] });
        return json({ ok: true });
      }

      if (pathname === '/api/admin/audit-logs' && method === 'GET') {
        const r = await db.execute(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200`);
        return json({ logs: r.rows });
      }

      if (pathname === '/api/admin/backup' && method === 'GET') {
        const tables = ['users', 'platform_settings', 'packages', 'releases', 'tracks', 'payments', 'promo_transactions', 'artwork_requests', 'earnings_records', 'withdrawals', 'support_tickets', 'public_showcase', 'audit_logs'];
        const dump: Record<string, unknown[]> = {};
        for (const tbl of tables) {
          const r = await db.execute(`SELECT * FROM ${tbl}`);
          dump[tbl] = r.rows.map((row) => {
            const obj = { ...(row as unknown as Record<string, unknown>) };
            delete obj.password_hash;
            delete obj.reset_code_hash;
            return obj;
          });
        }
        await writeAuditLog(db, { actorUserId: user.id, actorName: user.full_name, action: 'DATABASE_BACKUP_EXPORTED', entityType: 'system', entityId: 'backup' });
        return new Response(JSON.stringify({ exportedAt: new Date().toISOString(), database: 'turso-cloud', tables: dump }, null, 2), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="sota325-backup-${Date.now()}.json"` },
        });
      }
    }

    return json({ error: `Route ${method} ${pathname} not found.` }, 404);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Internal Worker error.' }, 500);
  }
}
