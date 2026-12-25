import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import {
  db,
  initDatabase,
  isRemoteTurso,
  getSetting,
  setSetting,
  writeAuditLog,
  createNotification,
  notifyAdmins,
} from './server/db.ts';
import {
  hashPassword,
  verifyPassword,
  hashToken,
  generateRandomCode,
  generateSotaId,
  generatePromoCode,
  signDownloadToken,
  verifyDownloadToken,
  rateLimit,
  createSession,
  requireAuth,
  requireRole,
  isAdminRole,
  sanitizeUser,
  RESET_CODE_EXPIRY_MS,
  type AuthedRequest,
} from './server/security.ts';
import {
  validateFileExtension,
  resolveSafeChunkDir,
  writePrivateFile,
  readPrivateFile,
  getStorageStats,
  isR2Configured,
} from './server/storage.ts';
import {
  calculateDistributionPrice,
  isValidStatusTransition,
  type PricingRules,
} from './server/pricing.ts';

const app = express();
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Security headers (no X-Frame-Options to preserve iframe preview compatibility)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const uid = (prefix: string) => `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

// ──────────────────────────────────────────────────────────────
// PUBLIC ENDPOINTS (Website Content, Pricing, Packages, Showcase)
// ──────────────────────────────────────────────────────────────

app.get('/api/health', async (_req: Request, res: Response) => {
  res.json({
    ok: true,
    database: isRemoteTurso ? 'turso-cloud' : 'turso-libsql-local',
    storage: isR2Configured ? 'cloudflare-r2' : 'private-local-r2-vault',
  });
});

app.get('/api/public/bootstrap', async (_req: Request, res: Response) => {
  try {
    const [pricing, paymentInstructions, promoRules, earnings, workflowTimer, helpDesk, brandLogos] =
      await Promise.all([
        getSetting('pricing', { singlePriceZmw: 200, epBaseTracks: 2, epBasePriceZmw: 200, additionalTrackPriceZmw: 85 }),
        getSetting('paymentInstructions', { method: 'Airtel Money', accountNumber: '0976151102', accountName: 'Joshua Silubonde', notes: '' }),
        getSetting('promoRules', { buyerDiscountPercent: 15, referrerCommissionPercent: 15, maxUsesPerBuyerPerCode: 5 }),
        getSetting('earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 }),
        getSetting('workflowTimer', { enabled: true, milestoneSeconds: 205 }),
        getSetting('helpDesk', { whatsapp: '+260976151102', email: 'support@sota325.com', hours: 'Mon–Sat 08:00–18:00 CAT', faqs: [] }),
        getSetting('brandLogos', { sotaLogoUrl: '', arkadLogoUrl: '' }),
      ]);

    const packagesRes = await db.execute(`SELECT * FROM packages WHERE visible = 1 ORDER BY price_zmw ASC`);
    const showcaseRes = await db.execute(`SELECT * FROM public_showcase WHERE visible = 1 ORDER BY sort_order ASC, created_at DESC`);
    const inspRes = await db.execute(`SELECT id, title, description, tags_json, image_url, favourite, created_at FROM inspiration_items WHERE visibility = 'public_inspiration' ORDER BY created_at DESC LIMIT 24`);
    const creatorsRes = await db.execute(`SELECT id, sota_id, full_name, stage_name, city, country, genre, bio, avatar_url, verified, verification_comment FROM users WHERE role = 'artist' AND status = 'active' ORDER BY verified DESC, created_at DESC LIMIT 24`);

    res.json({
      settings: { pricing, paymentInstructions, promoRules, earnings, workflowTimer, helpDesk, brandLogos },
      packages: packagesRes.rows.map((p) => ({
        ...p,
        features: safeJson(p.features_json, []),
      })),
      showcase: showcaseRes.rows,
      inspiration: inspRes.rows.map((i) => ({ ...i, tags: safeJson(i.tags_json, []) })),
      creators: creatorsRes.rows.map((c) => ({ ...c, verified: Boolean(Number(c.verified || 0)) })),
    });
  } catch {
    res.status(500).json({ error: 'Failed to load public platform content.' });
  }
});

// ──────────────────────────────────────────────────────────────
// AUTHENTICATION, FIRST-RUN ADMIN CLAIM, REGISTRATION & RECOVERY
// ──────────────────────────────────────────────────────────────

app.get('/api/auth/setup-status', async (_req: Request, res: Response) => {
  const adminCountRes = await db.execute(`SELECT COUNT(*) as c FROM users WHERE role = 'primary_admin'`);
  const envPasscodeSet = Boolean(process.env.SOTA_PRIMARY_ADMIN_PASSCODE?.trim());
  res.json({
    needsAdminClaim: Number(adminCountRes.rows[0]?.c ?? 0) === 0 && !envPasscodeSet,
    envPasscodeConfigured: envPasscodeSet,
  });
});

// Atomic one-time first-run Primary Admin claim (locks permanently once claimed)
app.post('/api/auth/claim-admin', rateLimit('claim-admin', 5, 15 * 60 * 1000), async (req: Request, res: Response) => {
  try {
    if (process.env.SOTA_PRIMARY_ADMIN_PASSCODE?.trim()) {
      res.status(403).json({ error: 'Primary Admin credentials are managed via server environment variables.' });
      return;
    }
    const existing = await db.execute(`SELECT COUNT(*) as c FROM users WHERE role = 'primary_admin'`);
    if (Number(existing.rows[0]?.c ?? 0) > 0) {
      res.status(409).json({ error: 'Primary Administrator account has already been claimed.' });
      return;
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const fullName = String(req.body?.fullName || '').trim();
    const password = String(req.body?.password || '');
    const phone = String(req.body?.phone || '').trim();

    if (!email.includes('@') || fullName.length < 2 || password.length < 8) {
      res.status(400).json({ error: 'Provide a valid email, full name, and a password of at least 8 characters.' });
      return;
    }

    const id = uid('usr');
    const sotaId = 'SOTA-000001';
    const now = new Date().toISOString();
    const pwHash = hashPassword(password);
    const allPerms = { all: true, users: true, distribution: true, payments: true, pricing: true, artwork: true, content: true, security: true, audit: true };

    await db.execute({
      sql: `INSERT INTO users (id, sota_id, email, phone, full_name, stage_name, role, status, password_hash, promo_code, verified, verification_comment, permissions_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'primary_admin', 'active', ?, ?, 1, 'Official SOTA 325 Primary Administrator', ?, ?, ?)`,
      args: [id, sotaId, email, phone, fullName, 'SOTA 325 Founder', pwHash, generatePromoCode('SOTA'), JSON.stringify(allPerms), now, now],
    });

    await writeAuditLog({
      actorUserId: id,
      actorName: fullName,
      action: 'PRIMARY_ADMIN_CLAIMED',
      entityType: 'user',
      entityId: id,
      newValue: { email, sotaId },
    });

    const token = await createSession(id, req);
    const userRes = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [id] });
    res.status(201).json({
      token,
      user: sanitizeUser(userRes.rows[0] as unknown as Record<string, unknown>),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error && err.message.includes('UNIQUE') ? 'An account with that email already exists.' : 'Failed to claim Primary Administrator account.';
    res.status(400).json({ error: msg });
  }
});

// Registration Step 1: submit info & generate unique private registration code
app.post('/api/auth/register', rateLimit('register', 10, 15 * 60 * 1000), async (req: Request, res: Response) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const fullName = String(req.body?.fullName || '').trim();
    const stageName = String(req.body?.stageName || fullName).trim();
    const phone = String(req.body?.phone || '').trim();
    const roleRaw = String(req.body?.role || 'artist');
    const role = ['artist', 'listener', 'label'].includes(roleRaw) ? roleRaw : 'artist';
    const city = String(req.body?.city || '').trim();
    const country = String(req.body?.country || 'Zambia').trim();
    const genre = String(req.body?.genre || '').trim();

    if (!email.includes('@') || fullName.length < 2) {
      res.status(400).json({ error: 'Please enter a valid full name and email address.' });
      return;
    }

    const exists = await db.execute({ sql: `SELECT id, status FROM users WHERE email = ?`, args: [email] });
    if (exists.rows.length > 0) {
      if (String(exists.rows[0].status) === 'pending') {
        const userId = String(exists.rows[0].id);
        const rawCode = generateRandomCode('REG', 4);
        await db.execute({ sql: `UPDATE registration_codes SET used = 1 WHERE user_id = ? AND used = 0`, args: [userId] });
        await db.execute({
          sql: `INSERT INTO registration_codes (id, user_id, code_hash, used, created_at) VALUES (?, ?, ?, 0, ?)`,
          args: [uid('rc'), userId, hashToken(rawCode), new Date().toISOString()],
        });
        res.json({
          userId,
          registrationCode: rawCode,
          notice: 'This confirmation code is shown privately for completing registration. It does not independently verify ownership of your email address or phone number.',
        });
        return;
      }
      res.status(409).json({ error: 'An account with this email address already exists. Please sign in.' });
      return;
    }

    const id = uid('usr');
    let sotaId = generateSotaId();
    for (let i = 0; i < 5; i++) {
      const check = await db.execute({ sql: `SELECT id FROM users WHERE sota_id = ?`, args: [sotaId] });
      if (check.rows.length === 0) break;
      sotaId = generateSotaId();
    }
    const now = new Date().toISOString();
    const rawCode = generateRandomCode('REG', 4);
    const promoCode = generatePromoCode(stageName);

    await db.execute({
      sql: `INSERT INTO users (id, sota_id, email, phone, full_name, stage_name, role, status, city, country, genre, promo_code, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
      args: [id, sotaId, email, phone, fullName, stageName, role, city, country, genre, promoCode, now, now],
    });
    await db.execute({
      sql: `INSERT INTO registration_codes (id, user_id, code_hash, used, created_at) VALUES (?, ?, ?, 0, ?)`,
      args: [uid('rc'), id, hashToken(rawCode), now],
    });

    res.status(201).json({
      userId: id,
      sotaId,
      registrationCode: rawCode,
      notice: 'This confirmation code is displayed privately so you can complete account activation. It does not independently verify ownership of your email or phone number.',
    });
  } catch {
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

// Registration Step 2: confirm registration code + set permanent password
app.post('/api/auth/complete-registration', rateLimit('complete-reg', 10, 15 * 60 * 1000), async (req: Request, res: Response) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim().toUpperCase();
    const password = String(req.body?.password || '');

    if (!email || !code || password.length < 8) {
      res.status(400).json({ error: 'Enter your email, confirmation code, and a password of at least 8 characters.' });
      return;
    }

    const userRes = await db.execute({ sql: `SELECT * FROM users WHERE email = ?`, args: [email] });
    if (userRes.rows.length === 0) {
      res.status(404).json({ error: 'Pending registration not found.' });
      return;
    }
    const userRow = userRes.rows[0] as unknown as Record<string, unknown>;
    const userId = String(userRow.id);

    const codeRes = await db.execute({
      sql: `SELECT * FROM registration_codes WHERE user_id = ? AND code_hash = ? AND used = 0 ORDER BY created_at DESC LIMIT 1`,
      args: [userId, hashToken(code)],
    });
    if (codeRes.rows.length === 0) {
      res.status(400).json({ error: 'Invalid or already used registration confirmation code.' });
      return;
    }

    const now = new Date().toISOString();
    await db.execute({ sql: `UPDATE registration_codes SET used = 1 WHERE id = ?`, args: [String(codeRes.rows[0].id)] });
    await db.execute({
      sql: `UPDATE users SET password_hash = ?, status = 'active', updated_at = ? WHERE id = ?`,
      args: [hashPassword(password), now, userId],
    });

    await createNotification({
      userId,
      title: 'Welcome to SOTA 325',
      body: `Your account (${String(userRow.sota_id)}) is now active. Complete your profile or start your first release in Your Journey.`,
      category: 'account',
      linkTab: 'journey',
    });

    await notifyAdmins(
      'New Account Activated',
      `${String(userRow.full_name)} (${String(userRow.sota_id)}) activated a ${String(userRow.role)} account.`,
      'users',
      'users'
    );

    const token = await createSession(userId, req);
    const updatedUser = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [userId] });
    res.json({
      token,
      user: sanitizeUser(updatedUser.rows[0] as unknown as Record<string, unknown>),
    });
  } catch {
    res.status(500).json({ error: 'Could not activate account.' });
  }
});

// Login (supports env-configured Primary Admin override)
app.post('/api/auth/login', rateLimit('login', 15, 15 * 60 * 1000), async (req: Request, res: Response) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const envEmail = process.env.SOTA_PRIMARY_ADMIN_EMAIL?.trim().toLowerCase();
    const envPass = process.env.SOTA_PRIMARY_ADMIN_PASSCODE?.trim();

    if (envEmail && envPass && email === envEmail && password === envPass) {
      let existing = await db.execute({ sql: `SELECT * FROM users WHERE email = ?`, args: [email] });
      let userId: string;
      const now = new Date().toISOString();
      if (existing.rows.length === 0) {
        userId = uid('usr');
        const allPerms = { all: true, users: true, distribution: true, payments: true, pricing: true, artwork: true, content: true, security: true, audit: true };
        await db.execute({
          sql: `INSERT INTO users (id, sota_id, email, full_name, stage_name, role, status, password_hash, promo_code, verified, verification_comment, permissions_json, created_at, updated_at)
                VALUES (?, 'SOTA-000001', ?, 'Primary Administrator', 'SOTA 325 HQ', 'primary_admin', 'active', ?, ?, 1, 'Official SOTA 325 Primary Administrator', ?, ?, ?)`,
          args: [userId, email, hashPassword(password), generatePromoCode('SOTA'), JSON.stringify(allPerms), now, now],
        });
        existing = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [userId] });
      } else {
        userId = String(existing.rows[0].id);
      }
      const token = await createSession(userId, req);
      res.json({ token, user: sanitizeUser(existing.rows[0] as unknown as Record<string, unknown>) });
      return;
    }

    const userRes = await db.execute({ sql: `SELECT * FROM users WHERE email = ?`, args: [email] });
    if (userRes.rows.length === 0) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const row = userRes.rows[0] as unknown as Record<string, unknown>;
    if (String(row.status) === 'pending') {
      res.status(403).json({ error: 'Your account activation is pending. Please complete registration with your confirmation code.' });
      return;
    }
    if (String(row.status) === 'suspended') {
      res.status(403).json({ error: 'Your account has been suspended. Please contact the Help Desk.' });
      return;
    }
    if (!verifyPassword(password, String(row.password_hash || ''))) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = await createSession(String(row.id), req);
    res.json({ token, user: sanitizeUser(row) });
  } catch {
    res.status(500).json({ error: 'Sign in failed.' });
  }
});

app.post('/api/auth/logout', requireAuth, async (req: AuthedRequest, res: Response) => {
  if (req.sessionId) {
    await db.execute({ sql: `DELETE FROM sessions WHERE id = ?`, args: [req.sessionId] });
  }
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, async (req: AuthedRequest, res: Response) => {
  res.json({ user: req.user });
});

// Password recovery request (Artist -> Admin)
app.post('/api/auth/recovery-request', rateLimit('recovery-req', 8, 15 * 60 * 1000), async (req: Request, res: Response) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const phone = String(req.body?.phone || '').trim();
    if (!email.includes('@') || phone.length < 6) {
      res.status(400).json({ error: 'Please provide your registered email address and phone number.' });
      return;
    }
    const userRes = await db.execute({ sql: `SELECT id, full_name, sota_id FROM users WHERE email = ?`, args: [email] });
    const userId = userRes.rows.length > 0 ? String(userRes.rows[0].id) : null;
    const now = new Date().toISOString();
    const id = uid('rec');
    await db.execute({
      sql: `INSERT INTO password_recovery_requests (id, user_id, email, phone, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'Pending', ?, ?)`,
      args: [id, userId, email, phone, now, now],
    });
    await notifyAdmins(
      'Password Recovery Request',
      `Recovery request received for ${email} (${phone}). Verify identity before issuing a 30-minute reset code.`,
      'security',
      'recovery'
    );
    res.status(201).json({
      ok: true,
      requestId: id,
      message: 'Your recovery request has been sent to the SOTA 325 Administrator team for identity verification.',
    });
  } catch {
    res.status(500).json({ error: 'Could not submit recovery request.' });
  }
});

// Password reset with Admin-issued single-use 30-minute code
app.post('/api/auth/reset-password', rateLimit('reset-pw', 10, 15 * 60 * 1000), async (req: Request, res: Response) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim().toUpperCase();
    const newPassword = String(req.body?.newPassword || '');

    if (!email || !code || newPassword.length < 8) {
      res.status(400).json({ error: 'Provide your email, reset code, and a new password of at least 8 characters.' });
      return;
    }

    const userRes = await db.execute({ sql: `SELECT id, full_name FROM users WHERE email = ?`, args: [email] });
    if (userRes.rows.length === 0) {
      res.status(400).json({ error: 'Invalid email or reset code.' });
      return;
    }
    const userId = String(userRes.rows[0].id);

    const reqRes = await db.execute({
      sql: `SELECT * FROM password_recovery_requests
            WHERE user_id = ? AND reset_code_hash = ? AND status = 'Code Issued'
            ORDER BY updated_at DESC LIMIT 1`,
      args: [userId, hashToken(code)],
    });
    if (reqRes.rows.length === 0) {
      res.status(400).json({ error: 'Invalid, revoked, or already used reset code.' });
      return;
    }
    const recRow = reqRes.rows[0] as unknown as Record<string, unknown>;
    const expiresAt = new Date(String(recRow.reset_expires_at)).getTime();
    if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
      await db.execute({
        sql: `UPDATE password_recovery_requests SET status = 'Expired', updated_at = ? WHERE id = ?`,
        args: [new Date().toISOString(), String(recRow.id)],
      });
      res.status(400).json({ error: 'This reset code has expired (codes are valid for 30 minutes). Please submit a new recovery request.' });
      return;
    }

    const now = new Date().toISOString();
    await db.execute({
      sql: `UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`,
      args: [hashPassword(newPassword), now, userId],
    });
    await db.execute({
      sql: `UPDATE password_recovery_requests SET status = 'Used', updated_at = ? WHERE id = ?`,
      args: [now, String(recRow.id)],
    });
    await db.execute({ sql: `DELETE FROM sessions WHERE user_id = ?`, args: [userId] });

    await createNotification({
      userId,
      title: 'Password Updated',
      body: 'Your password was changed using an Admin-issued reset code. All previous sessions were signed out.',
      category: 'security',
      linkTab: 'settings',
    });

    res.json({ ok: true, message: 'Password updated successfully. You may now sign in with your new password.' });
  } catch {
    res.status(500).json({ error: 'Password reset failed.' });
  }
});

// ──────────────────────────────────────────────────────────────
// PROFILE & SETTINGS
// ──────────────────────────────────────────────────────────────

app.put('/api/profile', requireAuth, async (req: AuthedRequest, res: Response) => {
  try {
    const user = req.user!;
    const fullName = String(req.body?.fullName ?? user.full_name).trim();
    const stageName = String(req.body?.stageName ?? user.stage_name).trim();
    const phone = String(req.body?.phone ?? user.phone).trim();
    const bio = String(req.body?.bio ?? user.bio).trim();
    const city = String(req.body?.city ?? user.city).trim();
    const country = String(req.body?.country ?? user.country).trim();
    const genre = String(req.body?.genre ?? user.genre).trim();
    const birthday = String(req.body?.birthday ?? user.birthday).trim();
    const avatarUrl = String(req.body?.avatarUrl ?? user.avatar_url).trim();
    const safeAvatar = avatarUrl === '' || avatarUrl.startsWith('/') || avatarUrl.startsWith('https://') || avatarUrl.startsWith('data:image/')
      ? avatarUrl
      : user.avatar_url;

    const now = new Date().toISOString();
    await db.execute({
      sql: `UPDATE users SET full_name = ?, stage_name = ?, phone = ?, bio = ?, city = ?, country = ?, genre = ?, birthday = ?, avatar_url = ?, updated_at = ? WHERE id = ?`,
      args: [fullName, stageName, phone, bio, city, country, genre, birthday, safeAvatar, now, user.id],
    });
    const refreshed = await db.execute({ sql: `SELECT * FROM users WHERE id = ?`, args: [user.id] });
    res.json({ user: sanitizeUser(refreshed.rows[0] as unknown as Record<string, unknown>) });
  } catch {
    res.status(500).json({ error: 'Could not update profile.' });
  }
});

// ──────────────────────────────────────────────────────────────
// CHUNKED / RESUMABLE PRIVATE UPLOADS (R2-Compatible)
// ──────────────────────────────────────────────────────────────

app.post('/api/uploads/init', requireAuth, async (req: AuthedRequest, res: Response) => {
  try {
    const user = req.user!;
    const filename = String(req.body?.filename || '').trim();
    const mimeType = String(req.body?.mimeType || 'application/octet-stream').trim();
    const totalSize = Number(req.body?.totalSize || 0);
    const totalChunks = Math.max(1, Number(req.body?.totalChunks || 1));
    const category = String(req.body?.category || 'document');
    const releaseId = String(req.body?.releaseId || '');

    const validCategories = ['audio_master', 'artwork', 'payment_proof', 'deliverable', 'inspiration', 'document', 'avatar'];
    if (!validCategories.includes(category)) {
      res.status(400).json({ error: 'Invalid upload category.' });
      return;
    }
    if (!validateFileExtension(filename)) {
      res.status(400).json({ error: 'Unsupported file type. Allowed: WAV, FLAC, MP3, M4A, AIFF, OGG, JPG, PNG, WEBP, PDF, CSV, ZIP.' });
      return;
    }
    if (totalSize > 250 * 1024 * 1024) {
      res.status(400).json({ error: 'File exceeds the 250 MB upload limit.' });
      return;
    }

    const uploadId = uid('upl');
    const tempDir = resolveSafeChunkDir(uploadId);
    fs.mkdirSync(tempDir, { recursive: true });

    await db.execute({
      sql: `INSERT INTO chunk_uploads (id, owner_user_id, sota_id, release_id, category, original_name, mime_type, total_size, total_chunks, received_chunks_json, temp_dir, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 'in_progress', ?)`,
      args: [uploadId, user.id, user.sota_id, releaseId, category, filename, mimeType, totalSize, totalChunks, tempDir, new Date().toISOString()],
    });

    res.status(201).json({ uploadId, totalChunks });
  } catch {
    res.status(500).json({ error: 'Failed to initialize upload.' });
  }
});

app.post('/api/uploads/:uploadId/chunk', requireAuth, async (req: AuthedRequest, res: Response) => {
  try {
    const user = req.user!;
    const uploadId = String(req.params.uploadId);
    const chunkIndex = Number(req.body?.chunkIndex);
    const dataBase64 = String(req.body?.dataBase64 || '');

    const upRes = await db.execute({ sql: `SELECT * FROM chunk_uploads WHERE id = ?`, args: [uploadId] });
    if (upRes.rows.length === 0) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    const up = upRes.rows[0] as unknown as Record<string, unknown>;
    if (String(up.owner_user_id) !== user.id && !isAdminRole(user.role)) {
      res.status(403).json({ error: 'You do not own this upload session.' });
      return;
    }

    const tempDir = resolveSafeChunkDir(uploadId);
    const chunkPath = path.join(tempDir, `chunk-${chunkIndex}.part`);
    const buf = Buffer.from(dataBase64, 'base64');
    fs.writeFileSync(chunkPath, buf);

    const received = safeJson<number[]>(up.received_chunks_json, []);
    if (!received.includes(chunkIndex)) received.push(chunkIndex);
    received.sort((a, b) => a - b);

    await db.execute({
      sql: `UPDATE chunk_uploads SET received_chunks_json = ? WHERE id = ?`,
      args: [JSON.stringify(received), uploadId],
    });

    res.json({
      ok: true,
      receivedCount: received.length,
      totalChunks: Number(up.total_chunks),
      progressPercent: Math.round((received.length / Number(up.total_chunks)) * 100),
    });
  } catch {
    res.status(500).json({ error: 'Failed to save upload chunk. Retry is supported.' });
  }
});

app.post('/api/uploads/:uploadId/complete', requireAuth, async (req: AuthedRequest, res: Response) => {
  try {
    const user = req.user!;
    const uploadId = String(req.params.uploadId);
    const artworkRequestId = String(req.body?.artworkRequestId || '');

    const upRes = await db.execute({ sql: `SELECT * FROM chunk_uploads WHERE id = ?`, args: [uploadId] });
    if (upRes.rows.length === 0) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }
    const up = upRes.rows[0] as unknown as Record<string, unknown>;
    if (String(up.owner_user_id) !== user.id && !isAdminRole(user.role)) {
      res.status(403).json({ error: 'You do not own this upload session.' });
      return;
    }

    const totalChunks = Number(up.total_chunks);
    const tempDir = resolveSafeChunkDir(uploadId);
    const buffers: Buffer[] = [];
    for (let i = 0; i < totalChunks; i++) {
      const partPath = path.join(tempDir, `chunk-${i}.part`);
      if (!fs.existsSync(partPath)) {
        res.status(400).json({ error: `Missing chunk ${i + 1} of ${totalChunks}. Please retry uploading.` });
        return;
      }
      buffers.push(fs.readFileSync(partPath));
    }

    const fullBuffer = Buffer.concat(buffers);
    const ext = path.extname(String(up.original_name)).toLowerCase();
    const fileId = uid('file');
    const storageKey = `${String(up.category)}/${String(up.sota_id)}/${fileId}${ext}`;
    const { sha256, size } = writePrivateFile(storageKey, fullBuffer);

    // Duplicate detection check
    const dupRes = await db.execute({
      sql: `SELECT id, original_name FROM files WHERE owner_user_id = ? AND sha256_hash = ? LIMIT 1`,
      args: [String(up.owner_user_id), sha256],
    });
    const duplicateWarning = dupRes.rows.length > 0 ? `Identical file already uploaded as "${String(dupRes.rows[0].original_name)}"` : null;

    await db.execute({
      sql: `INSERT INTO files (id, owner_user_id, sota_id, release_id, artwork_request_id, category, original_name, storage_key, mime_type, size_bytes, sha256_hash, access_mode, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        fileId,
        String(up.owner_user_id),
        String(up.sota_id),
        String(up.release_id || ''),
        artworkRequestId,
        String(up.category),
        String(up.original_name),
        storageKey,
        String(up.mime_type),
        size,
        sha256,
        up.category === 'deliverable' ? 'DOWNLOADABLE' : 'VIEW_ONLY',
        new Date().toISOString(),
      ],
    });

    await db.execute({ sql: `UPDATE chunk_uploads SET status = 'completed' WHERE id = ?`, args: [uploadId] });
    fs.rmSync(tempDir, { recursive: true, force: true });

    const downloadToken = signDownloadToken(fileId, user.id, 3600);
    res.status(201).json({
      fileId,
      originalName: String(up.original_name),
      sizeBytes: size,
      sha256,
      duplicateWarning,
      previewUrl: `/api/files/${fileId}/content?token=${encodeURIComponent(downloadToken)}`,
    });
  } catch {
    res.status(500).json({ error: 'Could not finalize upload.' });
  }
});

// Signed download URL generator
app.post('/api/files/:fileId/sign', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const fileId = String(req.params.fileId);
  const fRes = await db.execute({ sql: `SELECT * FROM files WHERE id = ?`, args: [fileId] });
  if (fRes.rows.length === 0) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const f = fRes.rows[0] as unknown as Record<string, unknown>;
  const isOwner = String(f.owner_user_id) === user.id;
  if (!isOwner && !isAdminRole(user.role)) {
    res.status(403).json({ error: 'You are not authorized to access this private file.' });
    return;
  }
  const token = signDownloadToken(fileId, user.id, 300);
  const isDownload = Boolean(req.body?.download);
  if (isDownload && !isAdminRole(user.role) && String(f.access_mode) !== 'DOWNLOADABLE' && String(f.category) !== 'deliverable') {
    res.status(403).json({ error: 'This asset is set to View Only by Administration.' });
    return;
  }
  if (isDownload && isAdminRole(user.role)) {
    await db.execute({
      sql: `INSERT INTO download_logs (id, file_id, release_id, admin_user_id, download_type, status, created_at) VALUES (?, ?, ?, ?, 'individual', 'Download Initiated', ?)`,
      args: [uid('dl'), fileId, String(f.release_id || ''), user.id, new Date().toISOString()],
    });
  }
  res.json({
    url: `/api/files/${fileId}/content?token=${encodeURIComponent(token)}${isDownload ? '&download=1' : ''}`,
    expiresInSeconds: 300,
  });
});

// Serve private file strictly via signed token
app.get('/api/files/:fileId/content', async (req: Request, res: Response) => {
  const fileId = String(req.params.fileId);
  const token = String(req.query.token || '');
  const verified = verifyDownloadToken(token);
  if (!verified || verified.fileId !== fileId) {
    res.status(403).json({ error: 'Download link is invalid or expired.' });
    return;
  }
  const fRes = await db.execute({ sql: `SELECT * FROM files WHERE id = ?`, args: [fileId] });
  if (fRes.rows.length === 0) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const f = fRes.rows[0] as unknown as Record<string, unknown>;
  const buf = readPrivateFile(String(f.storage_key));
  if (!buf) {
    res.status(404).json({ error: 'File payload missing from private storage.' });
    return;
  }
  res.setHeader('Content-Type', String(f.mime_type || 'application/octet-stream'));
  res.setHeader('Cache-Control', 'private, max-age=120');
  if (req.query.download === '1') {
    const safeName = String(f.original_name || 'file').replace(/[^\w.\- ]/g, '_');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  }
  res.send(buf);
});

// ──────────────────────────────────────────────────────────────
// RELEASES, AUTOSAVE DRAFTS & DISTRIBUTION WORKFLOW
// ──────────────────────────────────────────────────────────────

app.get('/api/releases/mine', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const relRes = await db.execute({
    sql: `SELECT * FROM releases WHERE artist_user_id = ? ORDER BY updated_at DESC`,
    args: [user.id],
  });
  const releases = await attachTracksToReleases(relRes.rows as unknown as Record<string, unknown>[]);
  res.json({ releases });
});

app.post('/api/releases', requireAuth, async (req: AuthedRequest, res: Response) => {
  try {
    const user = req.user!;
    const pricing = await getSetting<PricingRules>('pricing', { singlePriceZmw: 200, epBaseTracks: 2, epBasePriceZmw: 200, additionalTrackPriceZmw: 85 });
    const title = String(req.body?.title || 'Untitled Release').trim();
    const releaseType = (['Single', 'EP', 'Album'].includes(String(req.body?.releaseType)) ? String(req.body?.releaseType) : 'Single') as 'Single' | 'EP' | 'Album';
    const tracks = Array.isArray(req.body?.tracks) && req.body.tracks.length > 0 ? req.body.tracks : [{ title: title || 'Track 1' }];
    const calc = calculateDistributionPrice(releaseType, tracks.length, pricing);

    const id = uid('rel');
    const now = new Date().toISOString();
    await db.execute({
      sql: `INSERT INTO releases (id, artist_user_id, sota_id, title, release_type, main_artist, featured_artists, genre, language, explicit, release_date, upc, status, upload_status, payment_status, quoted_price_zmw, pricing_snapshot_json, artwork_file_id, artwork_preview_url, timer_elapsed_seconds, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Unpaid Draft', 'Upload In Progress', 'Awaiting Payment', ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        user.id,
        user.sota_id,
        title,
        releaseType,
        String(req.body?.mainArtist || user.stage_name || user.full_name),
        String(req.body?.featuredArtists || ''),
        String(req.body?.genre || user.genre || ''),
        String(req.body?.language || 'English'),
        req.body?.explicit ? 1 : 0,
        String(req.body?.releaseDate || ''),
        String(req.body?.upc || ''),
        calc.amountZmw,
        JSON.stringify({ ...pricing, breakdown: calc.breakdown, trackCount: tracks.length }),
        String(req.body?.artworkFileId || ''),
        String(req.body?.artworkPreviewUrl || ''),
        Number(req.body?.timerElapsedSeconds || 0),
        now,
        now,
      ],
    });

    await saveReleaseTracks(id, tracks);
    const full = await getReleaseWithTracks(id);
    res.status(201).json({ release: full });
  } catch {
    res.status(500).json({ error: 'Could not create draft release.' });
  }
});

// Autosave endpoint for unpaid drafts
app.put('/api/releases/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  try {
    const user = req.user!;
    const id = String(req.params.id);
    const existing = await db.execute({ sql: `SELECT * FROM releases WHERE id = ?`, args: [id] });
    if (existing.rows.length === 0) {
      res.status(404).json({ error: 'Release not found.' });
      return;
    }
    const row = existing.rows[0] as unknown as Record<string, unknown>;
    if (String(row.artist_user_id) !== user.id && !isAdminRole(user.role)) {
      res.status(403).json({ error: 'You do not own this release.' });
      return;
    }

    const pricing = await getSetting<PricingRules>('pricing', { singlePriceZmw: 200, epBaseTracks: 2, epBasePriceZmw: 200, additionalTrackPriceZmw: 85 });
    const releaseType = (['Single', 'EP', 'Album'].includes(String(req.body?.releaseType)) ? String(req.body?.releaseType) : String(row.release_type)) as 'Single' | 'EP' | 'Album';
    const tracks = Array.isArray(req.body?.tracks) ? req.body.tracks : null;
    const trackCount = tracks ? Math.max(1, tracks.length) : 1;
    const calc = calculateDistributionPrice(releaseType, trackCount, pricing);

    // Keep historic price intact if already paid/confirmed
    const keepOldPrice = String(row.payment_status) === 'Confirmed' || Boolean(Number(row.already_paid || 0));
    const quotedPrice = keepOldPrice ? Number(row.quoted_price_zmw) : calc.amountZmw;

    const now = new Date().toISOString();
    await db.execute({
      sql: `UPDATE releases SET title = ?, release_type = ?, main_artist = ?, featured_artists = ?, genre = ?, language = ?, explicit = ?, release_date = ?, upc = ?, quoted_price_zmw = ?, pricing_snapshot_json = ?, artwork_file_id = ?, artwork_preview_url = ?, timer_elapsed_seconds = ?, updated_at = ? WHERE id = ?`,
      args: [
        String(req.body?.title ?? row.title),
        releaseType,
        String(req.body?.mainArtist ?? row.main_artist),
        String(req.body?.featuredArtists ?? row.featured_artists),
        String(req.body?.genre ?? row.genre),
        String(req.body?.language ?? row.language),
        req.body?.explicit !== undefined ? (req.body.explicit ? 1 : 0) : Number(row.explicit || 0),
        String(req.body?.releaseDate ?? row.release_date),
        String(req.body?.upc ?? row.upc),
        quotedPrice,
        JSON.stringify({ ...pricing, breakdown: calc.breakdown, trackCount }),
        String(req.body?.artworkFileId ?? row.artwork_file_id),
        String(req.body?.artworkPreviewUrl ?? row.artwork_preview_url),
        Number(req.body?.timerElapsedSeconds ?? row.timer_elapsed_seconds ?? 0),
        now,
        id,
      ],
    });

    if (tracks) await saveReleaseTracks(id, tracks);
    const full = await getReleaseWithTracks(id);
    res.json({ release: full, savedAt: now });
  } catch {
    res.status(500).json({ error: 'Autosave failed. Please retry.' });
  }
});

// Submit release into Admin NEW MUSIC SUBMISSIONS queue
app.post('/api/releases/:id/submit', requireAuth, async (req: AuthedRequest, res: Response) => {
  try {
    const user = req.user!;
    const id = String(req.params.id);
    const full = await getReleaseWithTracks(id);
    if (!full) {
      res.status(404).json({ error: 'Release not found.' });
      return;
    }
    if (String(full.artist_user_id) !== user.id) {
      res.status(403).json({ error: 'You do not own this release.' });
      return;
    }
    if (!String(full.title || '').trim() || !String(full.genre || '').trim() || !String(full.release_date || '').trim()) {
      res.status(400).json({ error: 'Please complete Release Title, Genre, and Release Date before submitting.' });
      return;
    }
    if (!Array.isArray(full.tracks) || full.tracks.length === 0) {
      res.status(400).json({ error: 'Add at least one track before submitting.' });
      return;
    }

    const now = new Date().toISOString();
    const timerElapsed = Number(req.body?.timerElapsedSeconds ?? full.timer_elapsed_seconds ?? 0);
    const nextStatus = Boolean(full.already_paid) || full.payment_status === 'Confirmed' ? 'Under Review' : 'Awaiting Payment';
    const nextUploadStatus = full.artwork_file_id || full.tracks.some((t: Record<string, unknown>) => t.audio_file_id)
      ? 'Awaiting Admin Download'
      : 'Upload Complete';

    await db.execute({
      sql: `UPDATE releases SET status = ?, upload_status = ?, submitted_at = ?, timer_elapsed_seconds = ?, updated_at = ? WHERE id = ?`,
      args: [nextStatus, nextUploadStatus, now, timerElapsed, now, id],
    });

    await createNotification({
      userId: user.id,
      title: 'Release Submitted for Processing',
      body: `"${String(full.title)}" has been submitted for distribution processing (status: ${nextStatus}).`,
      category: 'distribution',
      linkTab: 'releases',
    });

    await notifyAdmins(
      'New Music Submission',
      `${user.stage_name || user.full_name} (${user.sota_id}) submitted "${String(full.title)}".`,
      'submissions',
      'submissions'
    );

    const updated = await getReleaseWithTracks(id);
    res.json({
      release: updated,
      message: 'Your project has been submitted for distribution processing.',
      elapsedSeconds: timerElapsed,
    });
  } catch {
    res.status(500).json({ error: 'Could not submit release.' });
  }
});

// ──────────────────────────────────────────────────────────────
// YOUR JOURNEY PROGRESSION TRACKER (Calculated from Real Records)
// ──────────────────────────────────────────────────────────────

app.get('/api/journey', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const relRes = await db.execute({ sql: `SELECT * FROM releases WHERE artist_user_id = ? ORDER BY updated_at DESC`, args: [user.id] });
  const payRes = await db.execute({ sql: `SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC`, args: [user.id] });
  const artRes = await db.execute({ sql: `SELECT * FROM artwork_requests WHERE artist_user_id = ?`, args: [user.id] });

  const latestRelease = relRes.rows[0] as unknown as Record<string, unknown> | undefined;
  const latestTracksRes = latestRelease
    ? await db.execute({ sql: `SELECT * FROM tracks WHERE release_id = ?`, args: [String(latestRelease.id)] })
    : { rows: [] };

  const hasProfile = Boolean(user.stage_name && user.bio && user.city && user.genre);
  const hasRelease = relRes.rows.length > 0;
  const hasMetadata = Boolean(latestRelease && latestRelease.title && latestRelease.genre && latestRelease.release_date && latestTracksRes.rows.length > 0);
  const hasAudio = Boolean(latestTracksRes.rows.some((t) => Boolean(t.audio_file_id)));
  const hasArtwork = Boolean(latestRelease && latestRelease.artwork_file_id);
  const isPaid = Boolean(
    latestRelease && (Boolean(Number(latestRelease.already_paid || 0)) || String(latestRelease.payment_status) === 'Confirmed')
  ) || payRes.rows.some((p) => String(p.status) === 'Confirmed');
  const paymentPendingReview = payRes.rows.some((p) => String(p.status) === 'Under Review');
  const isSubmitted = Boolean(latestRelease && latestRelease.submitted_at);
  const isReviewed = Boolean(latestRelease && ['Approved', 'Processing', 'Submitted', 'Under Streaming-Platform Review', 'Delivered', 'Live'].includes(String(latestRelease.status)));
  const isLive = Boolean(latestRelease && String(latestRelease.status) === 'Live');

  const steps = [
    { key: 'registration', title: 'Account Registration', status: 'Completed', owner: 'completed', detail: `SOTA ID ${user.sota_id} activated.` },
    { key: 'profile', title: 'Profile Setup', status: hasProfile ? 'Completed' : 'Action Required', owner: hasProfile ? 'completed' : 'artist', detail: hasProfile ? 'Stage name, bio, city, and genre saved.' : 'Complete your stage name, bio, city, and genre in My Profile.' },
    { key: 'project', title: 'Distribution Project Creation', status: hasRelease ? 'Completed' : 'Action Required', owner: hasRelease ? 'completed' : 'artist', detail: hasRelease ? `${relRes.rows.length} project(s) created.` : 'Start your first Single, EP, or Album draft.' },
    { key: 'metadata', title: 'Release Metadata & Credits', status: hasMetadata ? 'Completed' : hasRelease ? 'In Progress' : 'Action Required', owner: hasMetadata ? 'completed' : 'artist', detail: hasMetadata ? 'Core title, genre, date, and tracklist saved.' : 'Add release date, genre, and songwriter/producer credits.' },
    { key: 'audio', title: 'Audio Master Upload', status: hasAudio ? 'Completed' : 'Action Required', owner: hasAudio ? 'completed' : 'artist', detail: hasAudio ? 'Audio master attached in private vault.' : 'Upload WAV or lossless audio master files.' },
    { key: 'artwork', title: 'Cover Artwork Upload', status: hasArtwork ? 'Completed' : 'Action Required', owner: hasArtwork ? 'completed' : 'artist', detail: hasArtwork ? 'Cover artwork attached to release.' : 'Upload JPG/PNG cover artwork or request Artwork Services.' },
    { key: 'payment', title: 'Payment Verification', status: isPaid ? 'Completed' : paymentPendingReview ? 'Under Review' : 'Awaiting Payment', owner: isPaid ? 'completed' : paymentPendingReview ? 'admin' : 'artist', detail: isPaid ? 'Payment confirmed by Administration.' : paymentPendingReview ? 'Proof uploaded. Waiting for Admin manual confirmation.' : 'Complete Airtel Money payment and upload proof.' },
    { key: 'review', title: 'Admin Review & Processing', status: isReviewed ? 'Completed' : isSubmitted ? 'Awaiting Admin' : 'Blocked', owner: isReviewed ? 'completed' : isSubmitted ? 'admin' : 'artist', detail: isReviewed ? `Status: ${String(latestRelease?.status)}` : isSubmitted ? 'Submission is in the Admin review queue.' : 'Submit your release once files and metadata are ready.' },
    { key: 'live', title: 'Verified Live Delivery', status: isLive ? 'Successful' : isReviewed ? 'In Progress' : 'Blocked', owner: isLive ? 'completed' : 'admin', detail: isLive ? 'Release verified Live on streaming platforms.' : 'Marked Live only after Administration verifies delivery.' },
  ];

  const doneCount = steps.filter((s) => s.status === 'Completed' || s.status === 'Successful').length;
  const percent = Math.round((doneCount / steps.length) * 100);
  const currentStep = steps.find((s) => s.status !== 'Completed' && s.status !== 'Successful') || steps[steps.length - 1];

  res.json({
    percent,
    completedCount: doneCount,
    totalCount: steps.length,
    currentStep,
    responsibleParty: currentStep.owner,
    artworkRequestsCount: artRes.rows.length,
    steps,
  });
});

// ──────────────────────────────────────────────────────────────
// PAYMENTS, PROMO CODES & PROMO WALLET
// ──────────────────────────────────────────────────────────────

app.get('/api/payments/mine', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const payRes = await db.execute({ sql: `SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC`, args: [user.id] });
  const instructions = await getSetting('paymentInstructions', { method: 'Airtel Money', accountNumber: '0976151102', accountName: 'Joshua Silubonde', notes: '' });
  res.json({ payments: payRes.rows, instructions });
});

app.post('/api/payments', requireAuth, async (req: AuthedRequest, res: Response) => {
  try {
    const user = req.user!;
    const releaseId = String(req.body?.releaseId || '');
    const packageId = String(req.body?.packageId || '');
    const promoCodeInput = String(req.body?.promoCode || '').trim().toUpperCase();
    const paymentReference = String(req.body?.paymentReference || '').trim();
    const proofFileId = String(req.body?.proofFileId || '').trim();

    const promoRules = await getSetting('promoRules', { buyerDiscountPercent: 15, referrerCommissionPercent: 15, maxUsesPerBuyerPerCode: 5 });
    const earningsCfg = await getSetting('earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 });

    let purpose = String(req.body?.purpose || 'Music Distribution');
    let originalAmount = Number(req.body?.amountZmw || 200);

    if (releaseId) {
      const rRes = await db.execute({ sql: `SELECT * FROM releases WHERE id = ? AND artist_user_id = ?`, args: [releaseId, user.id] });
      if (rRes.rows.length === 0) {
        res.status(404).json({ error: 'Selected release not found.' });
        return;
      }
      originalAmount = Number(rRes.rows[0].quoted_price_zmw);
      purpose = `Distribution — ${String(rRes.rows[0].title)}`;
    } else if (packageId) {
      const pRes = await db.execute({ sql: `SELECT * FROM packages WHERE id = ?`, args: [packageId] });
      if (pRes.rows.length > 0) {
        originalAmount = Number(pRes.rows[0].price_zmw);
        purpose = `Package — ${String(pRes.rows[0].name)}`;
      }
    }

    let discountZmw = 0;
    let appliedCode = '';
    let referrerId: string | null = null;

    if (promoCodeInput) {
      const refUser = await db.execute({ sql: `SELECT id, status FROM users WHERE promo_code = ?`, args: [promoCodeInput] });
      if (refUser.rows.length === 0 || String(refUser.rows[0].status) !== 'active') {
        res.status(400).json({ error: 'Invalid or suspended promo code.' });
        return;
      }
      if (String(refUser.rows[0].id) === user.id) {
        res.status(400).json({ error: 'You cannot use your own promo code (self-referral is prohibited).' });
        return;
      }
      const usageCountRes = await db.execute({
        sql: `SELECT COUNT(*) as c FROM payments WHERE user_id = ? AND promo_code_used = ? AND status != 'Rejected'`,
        args: [user.id, promoCodeInput],
      });
      if (Number(usageCountRes.rows[0]?.c ?? 0) >= Number(promoRules.maxUsesPerBuyerPerCode)) {
        res.status(400).json({ error: `Promo code usage limit reached (max ${promoRules.maxUsesPerBuyerPerCode} uses per buyer).` });
        return;
      }
      discountZmw = Math.round(originalAmount * (Number(promoRules.buyerDiscountPercent) / 100) * 100) / 100;
      appliedCode = promoCodeInput;
      referrerId = String(refUser.rows[0].id);
    }

    const finalAmount = Math.max(0, Math.round((originalAmount - discountZmw) * 100) / 100);
    const id = uid('pay');
    const now = new Date().toISOString();
    const status = proofFileId ? 'Under Review' : 'Awaiting Payment';

    await db.execute({
      sql: `INSERT INTO payments (id, user_id, sota_id, release_id, package_id, purpose, amount_zmw, original_amount_zmw, discount_zmw, promo_code_used, currency, exchange_rate_usd_zmw, payment_method, payment_reference, proof_file_id, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ZMW', ?, 'Airtel Money', ?, ?, ?, ?, ?)`,
      args: [id, user.id, user.sota_id, releaseId, packageId, purpose, finalAmount, originalAmount, discountZmw, appliedCode, Number(earningsCfg.exchangeRateUsdZmw), paymentReference, proofFileId, status, now, now],
    });

    if (referrerId) {
      const pendingCommission = Math.round(finalAmount * (Number(promoRules.referrerCommissionPercent) / 100) * 100) / 100;
      await db.execute({
        sql: `INSERT INTO promo_transactions (id, referrer_user_id, buyer_user_id, payment_id, promo_code, tx_type, sale_amount_zmw, discount_zmw, commission_zmw, status, notes, created_at)
              VALUES (?, ?, ?, ?, ?, 'commission_pending', ?, ?, ?, 'Pending', 'Awaiting Admin payment confirmation', ?)`,
        args: [uid('ptx'), referrerId, user.id, id, appliedCode, finalAmount, discountZmw, pendingCommission, now],
      });
    }

    await notifyAdmins(
      'Payment Submitted for Review',
      `${user.full_name} (${user.sota_id}) submitted payment evidence for ${purpose} (K${finalAmount}). Manual confirmation required.`,
      'payments',
      'payments'
    );

    const created = await db.execute({ sql: `SELECT * FROM payments WHERE id = ?`, args: [id] });
    res.status(201).json({ payment: created.rows[0] });
  } catch {
    res.status(500).json({ error: 'Could not record payment.' });
  }
});

app.get('/api/promo/wallet', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const rules = await getSetting('promoRules', { buyerDiscountPercent: 15, referrerCommissionPercent: 15, maxUsesPerBuyerPerCode: 5 });
  const txRes = await db.execute({
    sql: `SELECT * FROM promo_transactions WHERE referrer_user_id = ? ORDER BY created_at DESC`,
    args: [user.id],
  });
  let earned = 0;
  let pending = 0;
  let withdrawn = 0;
  let salesTotal = 0;
  let referrals = new Set<string>();
  for (const row of txRes.rows) {
    if (row.buyer_user_id) referrals.add(String(row.buyer_user_id));
    if (row.tx_type === 'commission_pending' && row.status === 'Pending') pending += Number(row.commission_zmw || 0);
    if (row.tx_type === 'commission_earned') {
      earned += Number(row.commission_zmw || 0);
      salesTotal += Number(row.sale_amount_zmw || 0);
    }
    if (row.tx_type === 'withdrawal' && row.status !== 'Rejected') withdrawn += Number(row.commission_zmw || 0);
  }
  res.json({
    promoCode: user.promo_code,
    rules,
    summary: {
      referralCount: referrals.size,
      salesTotalZmw: salesTotal,
      earnedCommissionZmw: earned,
      pendingCommissionZmw: pending,
      availableBalanceZmw: Math.max(0, earned - withdrawn),
    },
    transactions: txRes.rows,
  });
});

// ──────────────────────────────────────────────────────────────
// ARTWORK SERVICES
// ──────────────────────────────────────────────────────────────

app.get('/api/artwork/mine', requireAuth, async (req: AuthedRequest, res: Response) => {
  const artRes = await db.execute({
    sql: `SELECT * FROM artwork_requests WHERE artist_user_id = ? ORDER BY updated_at DESC`,
    args: [req.user!.id],
  });
  res.json({
    requests: artRes.rows.map((r) => ({
      ...r,
      versions: safeJson(r.versions_json, []),
      comments: safeJson(r.comments_json, []),
    })),
  });
});

app.post('/api/artwork', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const releaseTitle = String(req.body?.releaseTitle || '').trim();
  if (!releaseTitle) {
    res.status(400).json({ error: 'Release title is required for artwork requests.' });
    return;
  }
  const id = uid('art');
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO artwork_requests (id, artist_user_id, sota_id, release_title, package_tier, artist_names, instructions, references_text, status, versions_json, comments_json, timer_elapsed_seconds, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', '[]', '[]', ?, ?, ?)`,
    args: [
      id,
      user.id,
      user.sota_id,
      releaseTitle,
      String(req.body?.packageTier || 'Basic'),
      String(req.body?.artistNames || user.stage_name || user.full_name),
      String(req.body?.instructions || ''),
      String(req.body?.referencesText || ''),
      Number(req.body?.timerElapsedSeconds || 0),
      now,
      now,
    ],
  });
  await notifyAdmins('New Artwork Request', `${user.stage_name || user.full_name} requested ${String(req.body?.packageTier || 'Basic')} artwork for "${releaseTitle}".`, 'artwork', 'artwork');
  res.status(201).json({
    id,
    message: 'Your artwork request has been submitted to the design team.',
  });
});

app.post('/api/artwork/:id/approve', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const id = String(req.params.id);
  const version = Number(req.body?.version || 1);
  const artRes = await db.execute({ sql: `SELECT * FROM artwork_requests WHERE id = ?`, args: [id] });
  if (artRes.rows.length === 0) {
    res.status(404).json({ error: 'Artwork request not found.' });
    return;
  }
  if (String(artRes.rows[0].artist_user_id) !== user.id) {
    res.status(403).json({ error: 'Not authorized.' });
    return;
  }
  const now = new Date().toISOString();
  await db.execute({
    sql: `UPDATE artwork_requests SET status = 'Approved', approved_version = ?, updated_at = ? WHERE id = ?`,
    args: [version, now, id],
  });
  await notifyAdmins('Artwork Approved by Artist', `${user.stage_name || user.full_name} explicitly approved version ${version}.`, 'artwork', 'artwork');
  res.json({ ok: true });
});

app.post('/api/artwork/:id/comment', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const id = String(req.params.id);
  const text = String(req.body?.text || '').trim();
  const requestRevision = Boolean(req.body?.requestRevision);
  if (!text) {
    res.status(400).json({ error: 'Comment text is required.' });
    return;
  }
  const artRes = await db.execute({ sql: `SELECT * FROM artwork_requests WHERE id = ?`, args: [id] });
  if (artRes.rows.length === 0) {
    res.status(404).json({ error: 'Artwork request not found.' });
    return;
  }
  const row = artRes.rows[0] as unknown as Record<string, unknown>;
  if (String(row.artist_user_id) !== user.id && !isAdminRole(user.role)) {
    res.status(403).json({ error: 'Not authorized.' });
    return;
  }
  const comments = safeJson<Record<string, unknown>[]>(row.comments_json, []);
  comments.push({
    id: uid('ac'),
    author: user.stage_name || user.full_name,
    role: user.role,
    text,
    requestRevision,
    createdAt: new Date().toISOString(),
  });
  const nextStatus = requestRevision ? 'Revision Requested' : String(row.status);
  await db.execute({
    sql: `UPDATE artwork_requests SET comments_json = ?, status = ?, updated_at = ? WHERE id = ?`,
    args: [JSON.stringify(comments), nextStatus, new Date().toISOString(), id],
  });
  res.json({ comments, status: nextStatus });
});

// ──────────────────────────────────────────────────────────────
// SOCIAL, CREATOR VERIFICATION, NOTIFICATIONS & MESSAGING
// ──────────────────────────────────────────────────────────────

app.get('/api/social/feed', requireAuth, async (req: AuthedRequest, res: Response) => {
  const postsRes = await db.execute(`
    SELECT p.*, u.full_name, u.stage_name, u.sota_id, u.avatar_url, u.verified, u.verification_comment, u.role
    FROM social_posts p
    JOIN users u ON u.id = p.author_user_id
    WHERE p.hidden = 0 OR ? = 1
    ORDER BY p.created_at DESC
    LIMIT 50
  `.replace('?', isAdminRole(req.user!.role) ? '1' : '0'));

  const posts = [];
  for (const p of postsRes.rows) {
    const commentsRes = await db.execute({
      sql: `SELECT c.*, u.full_name, u.stage_name, u.verified FROM social_comments c JOIN users u ON u.id = c.author_user_id WHERE c.post_id = ? AND (c.hidden = 0 OR ? = 1) ORDER BY c.created_at ASC`,
      args: [String(p.id), isAdminRole(req.user!.role) ? 1 : 0],
    });
    const likes = safeJson<string[]>(p.likes_json, []);
    posts.push({
      ...p,
      verified: Boolean(Number(p.verified || 0)),
      likesCount: likes.length,
      likedByMe: likes.includes(req.user!.id),
      comments: commentsRes.rows.map((c) => ({ ...c, verified: Boolean(Number(c.verified || 0)) })),
    });
  }
  const followingRes = await db.execute({ sql: `SELECT following_id FROM follows WHERE follower_id = ?`, args: [req.user!.id] });
  res.json({
    posts,
    followingIds: followingRes.rows.map((r) => String(r.following_id)),
  });
});

app.post('/api/social/posts', requireAuth, async (req: AuthedRequest, res: Response) => {
  const content = String(req.body?.content || '').trim();
  const postType = ['update', 'story', 'release_share'].includes(String(req.body?.postType)) ? String(req.body?.postType) : 'update';
  if (!content) {
    res.status(400).json({ error: 'Post content cannot be empty.' });
    return;
  }
  const id = uid('pst');
  await db.execute({
    sql: `INSERT INTO social_posts (id, author_user_id, content, post_type, media_url, likes_json, hidden, created_at) VALUES (?, ?, ?, ?, '', '[]', 0, ?)`,
    args: [id, req.user!.id, content, postType, new Date().toISOString()],
  });
  res.status(201).json({ id });
});

app.post('/api/social/posts/:id/like', requireAuth, async (req: AuthedRequest, res: Response) => {
  const id = String(req.params.id);
  const pRes = await db.execute({ sql: `SELECT likes_json FROM social_posts WHERE id = ?`, args: [id] });
  if (pRes.rows.length === 0) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  const likes = new Set(safeJson<string[]>(pRes.rows[0].likes_json, []));
  if (likes.has(req.user!.id)) likes.delete(req.user!.id);
  else likes.add(req.user!.id);
  await db.execute({ sql: `UPDATE social_posts SET likes_json = ? WHERE id = ?`, args: [JSON.stringify([...likes]), id] });
  res.json({ likesCount: likes.size, likedByMe: likes.has(req.user!.id) });
});

app.post('/api/social/posts/:id/comments', requireAuth, async (req: AuthedRequest, res: Response) => {
  const postId = String(req.params.id);
  const content = String(req.body?.content || '').trim();
  if (!content) {
    res.status(400).json({ error: 'Comment cannot be empty.' });
    return;
  }
  const id = uid('cmt');
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO social_comments (id, post_id, author_user_id, content, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)`,
    args: [id, postId, req.user!.id, content, now, now],
  });
  res.status(201).json({ id });
});

app.delete('/api/social/comments/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const id = String(req.params.id);
  const cRes = await db.execute({ sql: `SELECT * FROM social_comments WHERE id = ?`, args: [id] });
  if (cRes.rows.length === 0) {
    res.status(404).json({ error: 'Comment not found.' });
    return;
  }
  if (String(cRes.rows[0].author_user_id) !== req.user!.id && !isAdminRole(req.user!.role)) {
    res.status(403).json({ error: 'You can only delete your own comments.' });
    return;
  }
  await db.execute({ sql: `DELETE FROM social_comments WHERE id = ?`, args: [id] });
  res.json({ ok: true });
});

app.post('/api/social/follow/:userId', requireAuth, async (req: AuthedRequest, res: Response) => {
  const target = String(req.params.userId);
  if (target === req.user!.id) {
    res.status(400).json({ error: 'Cannot follow yourself.' });
    return;
  }
  const existing = await db.execute({
    sql: `SELECT * FROM follows WHERE follower_id = ? AND following_id = ?`,
    args: [req.user!.id, target],
  });
  if (existing.rows.length > 0) {
    await db.execute({ sql: `DELETE FROM follows WHERE follower_id = ? AND following_id = ?`, args: [req.user!.id, target] });
    res.json({ following: false });
  } else {
    await db.execute({
      sql: `INSERT INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)`,
      args: [req.user!.id, target, new Date().toISOString()],
    });
    res.json({ following: true });
  }
});

// Creator Verification Application
app.post('/api/verification/apply', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const id = uid('ver');
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO verification_applications (id, user_id, sota_id, answers_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Pending', ?, ?)`,
    args: [id, user.id, user.sota_id, JSON.stringify(req.body?.answers || {}), now, now],
  });
  await notifyAdmins('Verification Application', `${user.stage_name || user.full_name} (${user.sota_id}) applied for Creator Verification.`, 'verification', 'verification');
  res.status(201).json({ id });
});

app.get('/api/verification/mine', requireAuth, async (req: AuthedRequest, res: Response) => {
  const vRes = await db.execute({ sql: `SELECT * FROM verification_applications WHERE user_id = ? ORDER BY created_at DESC`, args: [req.user!.id] });
  res.json({ applications: vRes.rows });
});

// Notifications (polled every ~30s)
app.get('/api/notifications', requireAuth, async (req: AuthedRequest, res: Response) => {
  const nRes = await db.execute({
    sql: `SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 60`,
    args: [req.user!.id],
  });
  const unreadCount = nRes.rows.filter((n) => Number(n.read) === 0).length;
  res.json({ notifications: nRes.rows.map((n) => ({ ...n, read: Boolean(Number(n.read)) })), unreadCount });
});

app.post('/api/notifications/:id/read', requireAuth, async (req: AuthedRequest, res: Response) => {
  await db.execute({
    sql: `UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?`,
    args: [String(req.params.id), req.user!.id],
  });
  res.json({ ok: true });
});

app.post('/api/notifications/read-all', requireAuth, async (req: AuthedRequest, res: Response) => {
  await db.execute({ sql: `UPDATE notifications SET read = 1 WHERE user_id = ?`, args: [req.user!.id] });
  res.json({ ok: true });
});

// Private Messages
app.get('/api/messages', requireAuth, async (req: AuthedRequest, res: Response) => {
  const uidSelf = req.user!.id;
  const mRes = await db.execute({
    sql: `SELECT m.*, s.full_name as sender_name, s.role as sender_role, r.full_name as recipient_name
          FROM messages m
          JOIN users s ON s.id = m.sender_user_id
          JOIN users r ON r.id = m.recipient_user_id
          WHERE m.sender_user_id = ? OR m.recipient_user_id = ?
          ORDER BY m.created_at DESC LIMIT 100`,
    args: [uidSelf, uidSelf],
  });
  res.json({ messages: mRes.rows });
});

app.post('/api/messages', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  let recipientId = String(req.body?.recipientUserId || '').trim();
  const subject = String(req.body?.subject || 'Message').trim();
  const body = String(req.body?.body || '').trim();
  if (!body) {
    res.status(400).json({ error: 'Message text is required.' });
    return;
  }
  if (!recipientId && !isAdminRole(user.role)) {
    const admin = await db.execute(`SELECT id FROM users WHERE role IN ('primary_admin','admin') ORDER BY role DESC LIMIT 1`);
    if (admin.rows.length > 0) recipientId = String(admin.rows[0].id);
  }
  if (!recipientId) {
    res.status(400).json({ error: 'Select a valid recipient.' });
    return;
  }
  const id = uid('msg');
  await db.execute({
    sql: `INSERT INTO messages (id, sender_user_id, recipient_user_id, subject, body, read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)`,
    args: [id, user.id, recipientId, subject, body, new Date().toISOString()],
  });
  await createNotification({
    userId: recipientId,
    title: `New Message from ${user.stage_name || user.full_name}`,
    body: subject,
    category: 'message',
    linkTab: 'messages',
  });
  res.status(201).json({ id });
});

// ──────────────────────────────────────────────────────────────
// EARNINGS, WITHDRAWALS, PROMO GRAPHICS & HELP DESK
// ──────────────────────────────────────────────────────────────

app.get('/api/earnings/mine', requireAuth, async (req: AuthedRequest, res: Response) => {
  const cfg = await getSetting('earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 });
  const recRes = await db.execute({ sql: `SELECT * FROM earnings_records WHERE artist_user_id = ? ORDER BY created_at DESC`, args: [req.user!.id] });
  const wRes = await db.execute({ sql: `SELECT * FROM withdrawals WHERE user_id = ? ORDER BY created_at DESC`, args: [req.user!.id] });
  const buckets = { 'PAY TRACK': 0, CAREER: 0, PROMO: 0 };
  let totalStreams = 0;
  let totalListeners = 0;
  for (const r of recRes.rows) {
    const b = String(r.bucket) as keyof typeof buckets;
    if (buckets[b] !== undefined) buckets[b] += Number(r.amount_zmw || 0);
    totalStreams += Number(r.streams || 0);
    totalListeners += Number(r.listeners || 0);
  }
  const totalEarnedZmw = buckets['PAY TRACK'] + buckets.CAREER + buckets.PROMO;
  const totalWithdrawnZmw = wRes.rows
    .filter((w) => String(w.status) !== 'Rejected')
    .reduce((sum, w) => sum + Number(w.amount_zmw || 0), 0);

  res.json({
    config: cfg,
    buckets,
    totalStreams,
    totalListeners,
    totalEarnedZmw,
    availableZmw: Math.max(0, totalEarnedZmw - totalWithdrawnZmw),
    thresholdZmw: Number(cfg.withdrawalThresholdUsd) * Number(cfg.exchangeRateUsdZmw),
    records: recRes.rows,
    withdrawals: wRes.rows,
  });
});

app.post('/api/withdrawals', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const source = String(req.body?.source || 'EARNINGS') === 'PROMO' ? 'PROMO' : 'EARNINGS';
  const amountZmw = Number(req.body?.amountZmw || 0);
  const payoutDetails = String(req.body?.payoutDetails || '').trim();
  const cfg = await getSetting('earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 });
  const minZmw = Number(cfg.withdrawalThresholdUsd) * Number(cfg.exchangeRateUsdZmw);

  if (!payoutDetails || !Number.isFinite(amountZmw) || amountZmw < minZmw) {
    res.status(400).json({ error: `Minimum withdrawal is USD $${cfg.withdrawalThresholdUsd} equivalent (K${minZmw.toFixed(0)} at K${cfg.exchangeRateUsdZmw}/USD).` });
    return;
  }

  // Verify actual balance server-side (prevent fraudulent withdrawal)
  if (source === 'EARNINGS') {
    const recRes = await db.execute({ sql: `SELECT COALESCE(SUM(amount_zmw),0) as s FROM earnings_records WHERE artist_user_id = ?`, args: [user.id] });
    const wRes = await db.execute({ sql: `SELECT COALESCE(SUM(amount_zmw),0) as s FROM withdrawals WHERE user_id = ? AND source = 'EARNINGS' AND status != 'Rejected'`, args: [user.id] });
    const avail = Number(recRes.rows[0]?.s || 0) - Number(wRes.rows[0]?.s || 0);
    if (amountZmw > avail) {
      res.status(400).json({ error: `Insufficient available balance (K${Math.max(0, avail).toFixed(2)}).` });
      return;
    }
  } else {
    const eRes = await db.execute({ sql: `SELECT COALESCE(SUM(commission_zmw),0) as s FROM promo_transactions WHERE referrer_user_id = ? AND tx_type = 'commission_earned'`, args: [user.id] });
    const wRes = await db.execute({ sql: `SELECT COALESCE(SUM(commission_zmw),0) as s FROM promo_transactions WHERE referrer_user_id = ? AND tx_type = 'withdrawal' AND status != 'Rejected'`, args: [user.id] });
    const avail = Number(eRes.rows[0]?.s || 0) - Number(wRes.rows[0]?.s || 0);
    if (amountZmw > avail) {
      res.status(400).json({ error: `Insufficient Promo Wallet balance (K${Math.max(0, avail).toFixed(2)}).` });
      return;
    }
  }

  const now = new Date().toISOString();
  const id = uid('wdr');
  await db.execute({
    sql: `INSERT INTO withdrawals (id, user_id, sota_id, source, amount_zmw, amount_usd_equivalent, exchange_rate_usd_zmw, payout_details, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
    args: [id, user.id, user.sota_id, source, amountZmw, amountZmw / Number(cfg.exchangeRateUsdZmw), Number(cfg.exchangeRateUsdZmw), payoutDetails, now, now],
  });
  await notifyAdmins('New Withdrawal Request', `${user.stage_name || user.full_name} requested K${amountZmw.toFixed(2)} from ${source}.`, 'earnings', 'earnings');
  res.status(201).json({ id });
});

app.get('/api/promo-templates', requireAuth, async (_req: AuthedRequest, res: Response) => {
  const tRes = await db.execute(`SELECT * FROM promo_templates WHERE active = 1 ORDER BY created_at DESC`);
  res.json({ templates: tRes.rows });
});

app.get('/api/tickets/mine', requireAuth, async (req: AuthedRequest, res: Response) => {
  const tRes = await db.execute({ sql: `SELECT * FROM support_tickets WHERE user_id = ? ORDER BY updated_at DESC`, args: [req.user!.id] });
  res.json({ tickets: tRes.rows.map((t) => ({ ...t, replies: safeJson(t.replies_json, []) })) });
});

app.post('/api/tickets', requireAuth, async (req: AuthedRequest, res: Response) => {
  const subject = String(req.body?.subject || '').trim();
  const description = String(req.body?.description || '').trim();
  if (!subject || !description) {
    res.status(400).json({ error: 'Subject and description are required.' });
    return;
  }
  const id = uid('tkt');
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO support_tickets (id, user_id, sota_id, category, subject, description, status, replies_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'Open', '[]', ?, ?)`,
    args: [id, req.user!.id, req.user!.sota_id, String(req.body?.category || 'General'), subject, description, now, now],
  });
  await notifyAdmins('New Help Desk Ticket', `${req.user!.full_name} opened ticket: ${subject}`, 'helpdesk', 'helpdesk');
  res.status(201).json({ id });
});

// ──────────────────────────────────────────────────────────────
// ADMIN CONTROL CENTRE (Strict Server-Side Role Checks)
// ──────────────────────────────────────────────────────────────

const adminGuard = [requireAuth, requireRole('primary_admin', 'admin')];

app.get('/api/admin/overview', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const [users, releases, payments, recovery, artwork, tickets, verification] = await Promise.all([
    db.execute(`SELECT COUNT(*) as c FROM users`),
    db.execute(`SELECT COUNT(*) as c FROM releases`),
    db.execute(`SELECT COUNT(*) as c FROM payments WHERE status = 'Under Review'`),
    db.execute(`SELECT COUNT(*) as c FROM password_recovery_requests WHERE status = 'Pending'`),
    db.execute(`SELECT COUNT(*) as c FROM artwork_requests WHERE status IN ('Submitted','Revision Requested')`),
    db.execute(`SELECT COUNT(*) as c FROM support_tickets WHERE status IN ('Open','In Progress')`),
    db.execute(`SELECT COUNT(*) as c FROM verification_applications WHERE status = 'Pending'`),
  ]);
  res.json({
    metrics: {
      totalUsers: Number(users.rows[0]?.c ?? 0),
      totalReleases: Number(releases.rows[0]?.c ?? 0),
      pendingPayments: Number(payments.rows[0]?.c ?? 0),
      pendingRecoveries: Number(recovery.rows[0]?.c ?? 0),
      activeArtwork: Number(artwork.rows[0]?.c ?? 0),
      openTickets: Number(tickets.rows[0]?.c ?? 0),
      pendingVerifications: Number(verification.rows[0]?.c ?? 0),
    },
    storage: getStorageStats(),
  });
});

app.get('/api/admin/users', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT * FROM users ORDER BY created_at DESC`);
  res.json({ users: rows.rows.map((u) => sanitizeUser(u as unknown as Record<string, unknown>)) });
});

// Primary Admin creates additional Admin or existing Artist accounts
app.post('/api/admin/users', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const role = String(req.body?.role || 'artist');
  if (role === 'primary_admin') {
    res.status(403).json({ error: 'Cannot create or replace Primary Administrator.' });
    return;
  }
  if (role === 'admin' && actor.role !== 'primary_admin') {
    res.status(403).json({ error: 'Only the Primary Administrator can create additional Admin accounts.' });
    return;
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  const fullName = String(req.body?.fullName || '').trim();
  const tempPassword = String(req.body?.password || '');
  if (!email.includes('@') || !fullName || tempPassword.length < 8) {
    res.status(400).json({ error: 'Provide email, full name, and initial password (min 8 chars).' });
    return;
  }
  const id = uid('usr');
  const sotaId = generateSotaId();
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO users (id, sota_id, email, phone, full_name, stage_name, role, status, password_hash, city, country, genre, promo_code, permissions_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      sotaId,
      email,
      String(req.body?.phone || ''),
      fullName,
      String(req.body?.stageName || fullName),
      role,
      hashPassword(tempPassword),
      String(req.body?.city || ''),
      String(req.body?.country || 'Zambia'),
      String(req.body?.genre || ''),
      generatePromoCode(fullName),
      JSON.stringify(req.body?.permissions || {}),
      now,
      now,
    ],
  });
  await writeAuditLog({
    actorUserId: actor.id,
    actorName: actor.full_name,
    action: 'ADMIN_USER_CREATED',
    entityType: 'user',
    entityId: id,
    newValue: { email, role, sotaId },
  });
  res.status(201).json({ id, sotaId });
});

app.put('/api/admin/users/:id/status', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const targetId = String(req.params.id);
  const tRes = await db.execute({ sql: `SELECT role, status, full_name FROM users WHERE id = ?`, args: [targetId] });
  if (tRes.rows.length === 0) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (String(tRes.rows[0].role) === 'primary_admin' && actor.role !== 'primary_admin') {
    res.status(403).json({ error: 'Cannot modify Primary Administrator.' });
    return;
  }
  const nextStatus = ['active', 'suspended', 'pending'].includes(String(req.body?.status)) ? String(req.body?.status) : 'active';
  await db.execute({ sql: `UPDATE users SET status = ?, updated_at = ? WHERE id = ?`, args: [nextStatus, new Date().toISOString(), targetId] });
  await writeAuditLog({ actorUserId: actor.id, actorName: actor.full_name, action: 'USER_STATUS_UPDATED', entityType: 'user', entityId: targetId, previousValue: { status: tRes.rows[0].status }, newValue: { status: nextStatus } });
  res.json({ ok: true });
});

// Password Recovery Requests Admin Queue
app.get('/api/admin/recovery-requests', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT id, user_id, email, phone, status, reset_expires_at, issued_by_admin_id, notes, created_at, updated_at FROM password_recovery_requests ORDER BY created_at DESC`);
  res.json({ requests: rows.rows });
});

app.post('/api/admin/recovery-requests/:id/issue-code', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const id = String(req.params.id);
  const rRes = await db.execute({ sql: `SELECT * FROM password_recovery_requests WHERE id = ?`, args: [id] });
  if (rRes.rows.length === 0) {
    res.status(404).json({ error: 'Recovery request not found.' });
    return;
  }
  const rec = rRes.rows[0] as unknown as Record<string, unknown>;
  if (!rec.user_id) {
    res.status(400).json({ error: 'No matching registered account found for this email.' });
    return;
  }
  const userId = String(rec.user_id);

  // Revoke any previous unused reset codes for this account
  await db.execute({
    sql: `UPDATE password_recovery_requests SET status = 'Expired', updated_at = ? WHERE user_id = ? AND status = 'Code Issued'`,
    args: [new Date().toISOString(), userId],
  });

  const resetCode = generateRandomCode('RST', 4);
  const expiresAt = new Date(Date.now() + RESET_CODE_EXPIRY_MS).toISOString();
  await db.execute({
    sql: `UPDATE password_recovery_requests SET status = 'Code Issued', reset_code_hash = ?, reset_expires_at = ?, issued_by_admin_id = ?, notes = ?, updated_at = ? WHERE id = ?`,
    args: [hashToken(resetCode), expiresAt, actor.id, String(req.body?.notes || 'Identity verified by Admin'), new Date().toISOString(), id],
  });

  await writeAuditLog({ actorUserId: actor.id, actorName: actor.full_name, action: 'PASSWORD_RESET_CODE_ISSUED', entityType: 'password_recovery_request', entityId: id, newValue: { expiresAt } });
  res.json({ resetCode, expiresAt, note: 'Share this single-use code privately with the verified user. It expires in exactly 30 minutes.' });
});

// Releases & New Music Submissions
app.get('/api/admin/releases', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const relRes = await db.execute(`SELECT * FROM releases ORDER BY updated_at DESC`);
  const releases = await attachTracksToReleases(relRes.rows as unknown as Record<string, unknown>[]);
  res.json({ releases });
});

// Assign existing catalog project to an artist (no double-payment required)
app.post('/api/admin/releases/existing', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const artistUserId = String(req.body?.artistUserId || '');
  const title = String(req.body?.title || '').trim();
  const uRes = await db.execute({ sql: `SELECT sota_id, full_name, stage_name FROM users WHERE id = ?`, args: [artistUserId] });
  if (uRes.rows.length === 0 || !title) {
    res.status(400).json({ error: 'Select a valid artist and provide a release title.' });
    return;
  }
  const id = uid('rel');
  const now = new Date().toISOString();
  const alreadyPaid = req.body?.alreadyPaid !== false;
  await db.execute({
    sql: `INSERT INTO releases (id, artist_user_id, sota_id, title, release_type, main_artist, genre, release_date, is_existing_catalog, already_paid, status, upload_status, payment_status, quoted_price_zmw, admin_notes, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'Ready for Processing', ?, ?, ?, ?, ?)`,
    args: [
      id,
      artistUserId,
      String(uRes.rows[0].sota_id),
      title,
      ['Single', 'EP', 'Album'].includes(String(req.body?.releaseType)) ? String(req.body?.releaseType) : 'Single',
      String(uRes.rows[0].stage_name || uRes.rows[0].full_name),
      String(req.body?.genre || ''),
      String(req.body?.releaseDate || ''),
      alreadyPaid ? 1 : 0,
      String(req.body?.status || 'Live'),
      alreadyPaid ? 'Confirmed' : 'Awaiting Payment',
      Number(req.body?.historicalPriceZmw || 0),
      String(req.body?.adminNotes || 'Assigned existing catalog project'),
      now,
      now,
    ],
  });
  await saveReleaseTracks(id, Array.isArray(req.body?.tracks) && req.body.tracks.length > 0 ? req.body.tracks : [{ title }]);
  await createNotification({ userId: artistUserId, title: 'Existing Release Assigned', body: `"${title}" has been added to your account.`, category: 'distribution', linkTab: 'releases' });
  await writeAuditLog({ actorUserId: actor.id, actorName: actor.full_name, action: 'EXISTING_RELEASE_ASSIGNED', entityType: 'release', entityId: id, newValue: { artistUserId, title, alreadyPaid } });
  res.status(201).json({ id });
});

app.put('/api/admin/releases/:id/status', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const id = String(req.params.id);
  const existing = await db.execute({ sql: `SELECT * FROM releases WHERE id = ?`, args: [id] });
  if (existing.rows.length === 0) {
    res.status(404).json({ error: 'Release not found.' });
    return;
  }
  const row = existing.rows[0] as unknown as Record<string, unknown>;
  const nextStatus = String(req.body?.status || row.status);
  const nextUploadStatus = String(req.body?.uploadStatus || row.upload_status);

  if (nextStatus !== row.status && !isValidStatusTransition(String(row.status), nextStatus)) {
    res.status(400).json({ error: `Invalid status transition from "${String(row.status)}" to "${nextStatus}".` });
    return;
  }

  const now = new Date().toISOString();
  const readyAt = nextUploadStatus === 'Ready for Processing' ? now : row.ready_for_processing_at;
  const liveAt = nextStatus === 'Live' ? now : row.live_verified_at;

  await db.execute({
    sql: `UPDATE releases SET status = ?, upload_status = ?, admin_notes = ?, artist_feedback = ?, ready_for_processing_at = ?, live_verified_at = ?, updated_at = ? WHERE id = ?`,
    args: [
      nextStatus,
      nextUploadStatus,
      String(req.body?.adminNotes ?? row.admin_notes),
      String(req.body?.artistFeedback ?? row.artist_feedback),
      readyAt ? String(readyAt) : null,
      liveAt ? String(liveAt) : null,
      now,
      id,
    ],
  });

  await createNotification({
    userId: String(row.artist_user_id),
    title: `Release Update: ${String(row.title)}`,
    body: `Distribution status is now "${nextStatus}" · Upload status: "${nextUploadStatus}".`,
    category: 'distribution',
    linkTab: 'releases',
  });
  await writeAuditLog({ actorUserId: actor.id, actorName: actor.full_name, action: 'RELEASE_STATUS_CHANGED', entityType: 'release', entityId: id, previousValue: { status: row.status, uploadStatus: row.upload_status }, newValue: { status: nextStatus, uploadStatus: nextUploadStatus } });
  res.json({ ok: true });
});

// Download entire release submission bundle as real ZIP (audio + artwork + metadata.json)
app.get('/api/admin/releases/:id/download-zip', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  try {
    const actor = req.user!;
    const id = String(req.params.id);
    const rel = await getReleaseWithTracks(id);
    if (!rel) {
      res.status(404).json({ error: 'Release not found.' });
      return;
    }

    const zip = new JSZip();
    zip.file('metadata.json', JSON.stringify(rel, null, 2));

    const filesRes = await db.execute({ sql: `SELECT * FROM files WHERE release_id = ?`, args: [id] });
    for (const f of filesRes.rows) {
      const buf = readPrivateFile(String(f.storage_key));
      if (buf) {
        const folder = f.category === 'artwork' ? 'artwork' : 'audio';
        zip.file(`${folder}/${String(f.original_name)}`, buf);
      }
    }

    const now = new Date().toISOString();
    await db.execute({
      sql: `INSERT INTO download_logs (id, release_id, admin_user_id, download_type, status, confirmed_at, created_at) VALUES (?, ?, ?, 'zip_bundle', 'Downloaded by Admin', ?, ?)`,
      args: [uid('dl'), id, actor.id, now, now],
    });
    await db.execute({
      sql: `UPDATE releases SET upload_status = 'Downloaded by Admin', downloaded_by_admin_id = ?, downloaded_at = ?, updated_at = ? WHERE id = ?`,
      args: [actor.id, now, now, id],
    });

    const zipBuf = await zip.generateAsync({ type: 'nodebuffer' });
    const safeTitle = String(rel.title).replace(/[^\w\- ]/g, '_');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${String(rel.sota_id)}-${safeTitle}.zip"`);
    res.send(zipBuf);
  } catch {
    res.status(500).json({ error: 'Failed to generate submission ZIP bundle.' });
  }
});

// Admin Payments verification (ONLY Admin confirms payment)
app.get('/api/admin/payments', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT p.*, u.full_name, u.stage_name FROM payments p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC`);
  res.json({ payments: rows.rows });
});

app.put('/api/admin/payments/:id/verify', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const id = String(req.params.id);
  const outcome = String(req.body?.status);
  if (!['Confirmed', 'Rejected', 'Under Review'].includes(outcome)) {
    res.status(400).json({ error: 'Invalid payment verification status.' });
    return;
  }
  const pRes = await db.execute({ sql: `SELECT * FROM payments WHERE id = ?`, args: [id] });
  if (pRes.rows.length === 0) {
    res.status(404).json({ error: 'Payment not found.' });
    return;
  }
  const p = pRes.rows[0] as unknown as Record<string, unknown>;
  const now = new Date().toISOString();
  await db.execute({
    sql: `UPDATE payments SET status = ?, admin_notes = ?, verified_by_admin_id = ?, verified_at = ?, updated_at = ? WHERE id = ?`,
    args: [outcome, String(req.body?.adminNotes || ''), actor.id, now, now, id],
  });

  if (outcome === 'Confirmed') {
    if (p.release_id) {
      await db.execute({
        sql: `UPDATE releases SET payment_status = 'Confirmed', status = CASE WHEN status = 'Awaiting Payment' OR status = 'Unpaid Draft' THEN 'Paid' ELSE status END, updated_at = ? WHERE id = ?`,
        args: [now, String(p.release_id)],
      });
    }
    // Convert pending promo commission into payable earned commission (prevent duplicates)
    const pendingTx = await db.execute({
      sql: `SELECT * FROM promo_transactions WHERE payment_id = ? AND tx_type = 'commission_pending' AND status = 'Pending'`,
      args: [id],
    });
    for (const tx of pendingTx.rows) {
      await db.execute({ sql: `UPDATE promo_transactions SET status = 'Converted' WHERE id = ?`, args: [String(tx.id)] });
      await db.execute({
        sql: `INSERT INTO promo_transactions (id, referrer_user_id, buyer_user_id, payment_id, promo_code, tx_type, sale_amount_zmw, discount_zmw, commission_zmw, status, notes, created_at)
              VALUES (?, ?, ?, ?, ?, 'commission_earned', ?, ?, ?, 'Confirmed', 'Commission earned after Admin payment confirmation', ?)`,
        args: [uid('ptx'), String(tx.referrer_user_id), String(tx.buyer_user_id), id, String(tx.promo_code), Number(tx.sale_amount_zmw), Number(tx.discount_zmw), Number(tx.commission_zmw), now],
      });
      await createNotification({
        userId: String(tx.referrer_user_id),
        title: 'Promo Commission Earned',
        body: `K${Number(tx.commission_zmw).toFixed(2)} has been credited to your Promo Wallet.`,
        category: 'promo',
        linkTab: 'promo',
      });
    }
  }

  await createNotification({
    userId: String(p.user_id),
    title: `Payment ${outcome}`,
    body: `Your payment of K${Number(p.amount_zmw).toFixed(2)} for ${String(p.purpose)} was marked "${outcome}".`,
    category: 'payments',
    linkTab: 'payments',
  });
  await writeAuditLog({ actorUserId: actor.id, actorName: actor.full_name, action: 'PAYMENT_VERIFIED', entityType: 'payment', entityId: id, previousValue: { status: p.status }, newValue: { status: outcome } });
  res.json({ ok: true });
});

// Admin Artwork Queue
app.get('/api/admin/artwork', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT a.*, u.full_name, u.stage_name FROM artwork_requests a JOIN users u ON u.id = a.artist_user_id ORDER BY a.updated_at DESC`);
  res.json({
    requests: rows.rows.map((r) => ({ ...r, versions: safeJson(r.versions_json, []), comments: safeJson(r.comments_json, []) })),
  });
});

app.put('/api/admin/artwork/:id', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const id = String(req.params.id);
  const existing = await db.execute({ sql: `SELECT * FROM artwork_requests WHERE id = ?`, args: [id] });
  if (existing.rows.length === 0) {
    res.status(404).json({ error: 'Artwork request not found.' });
    return;
  }
  const row = existing.rows[0] as unknown as Record<string, unknown>;
  const nextStatus = String(req.body?.status || row.status);
  const versions = safeJson<Record<string, unknown>[]>(row.versions_json, []);
  if (req.body?.newVersionUrl) {
    versions.push({ version: versions.length + 1, url: String(req.body.newVersionUrl), note: String(req.body.versionNote || 'Preview draft'), uploadedAt: new Date().toISOString() });
  }
  await db.execute({
    sql: `UPDATE artwork_requests SET status = ?, versions_json = ?, deliverable_file_id = ?, updated_at = ? WHERE id = ?`,
    args: [nextStatus, JSON.stringify(versions), String(req.body?.deliverableFileId ?? row.deliverable_file_id), new Date().toISOString(), id],
  });
  await createNotification({ userId: String(row.artist_user_id), title: `Artwork Update: ${String(row.release_title)}`, body: `Status updated to "${nextStatus}".`, category: 'artwork', linkTab: 'artwork' });
  res.json({ ok: true });
});

// Admin Settings, Packages, Showcase, Verification, Earnings CSV Import, Tickets, Audit, Backup
app.get('/api/admin/settings', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT key, value_json, updated_at FROM platform_settings`);
  const map: Record<string, unknown> = {};
  for (const r of rows.rows) map[String(r.key)] = safeJson(r.value_json, {});
  res.json({ settings: map });
});

app.put('/api/admin/settings/:key', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const key = String(req.params.key);
  const allowedKeys = ['pricing', 'paymentInstructions', 'promoRules', 'earnings', 'workflowTimer', 'helpDesk', 'brandLogos'];
  if (!allowedKeys.includes(key)) {
    res.status(400).json({ error: 'Unknown settings key.' });
    return;
  }
  const prev = await getSetting(key, {});
  await setSetting(key, req.body?.value ?? {}, actor.id);
  await writeAuditLog({ actorUserId: actor.id, actorName: actor.full_name, action: 'SETTINGS_UPDATED', entityType: 'setting', entityId: key, previousValue: prev, newValue: req.body?.value });
  res.json({ ok: true });
});

app.get('/api/admin/packages', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT * FROM packages ORDER BY category ASC, price_zmw ASC`);
  res.json({ packages: rows.rows.map((p) => ({ ...p, features: safeJson(p.features_json, []) })) });
});

app.post('/api/admin/packages', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const now = new Date().toISOString();
  const id = uid('pkg');
  await db.execute({
    sql: `INSERT INTO packages (id, name, category, billing_cycle, price_zmw, description, features_json, tier, discount_percent, visible, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    args: [
      id,
      String(req.body?.name || 'New Package'),
      String(req.body?.category || 'distribution'),
      String(req.body?.billingCycle || 'one_time'),
      Number(req.body?.priceZmw || 0),
      String(req.body?.description || ''),
      JSON.stringify(Array.isArray(req.body?.features) ? req.body.features : []),
      String(req.body?.tier || ''),
      Number(req.body?.discountPercent || 0),
      now,
      now,
    ],
  });
  res.status(201).json({ id });
});

app.get('/api/admin/verifications', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT v.*, u.full_name, u.stage_name, u.email FROM verification_applications v JOIN users u ON u.id = v.user_id ORDER BY v.created_at DESC`);
  res.json({ applications: rows.rows });
});

app.put('/api/admin/verifications/:id', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const id = String(req.params.id);
  const status = String(req.body?.status);
  const publicComment = String(req.body?.publicComment || '');
  const vRes = await db.execute({ sql: `SELECT * FROM verification_applications WHERE id = ?`, args: [id] });
  if (vRes.rows.length === 0) {
    res.status(404).json({ error: 'Application not found.' });
    return;
  }
  const v = vRes.rows[0] as unknown as Record<string, unknown>;
  const now = new Date().toISOString();
  await db.execute({
    sql: `UPDATE verification_applications SET status = ?, public_comment = ?, reviewed_by_admin_id = ?, updated_at = ? WHERE id = ?`,
    args: [status, publicComment, actor.id, now, id],
  });
  if (status === 'Approved') {
    await db.execute({ sql: `UPDATE users SET verified = 1, verification_comment = ?, updated_at = ? WHERE id = ?`, args: [publicComment || 'Verified SOTA 325 Creator', now, String(v.user_id)] });
  } else if (status === 'Revoked' || status === 'Rejected') {
    await db.execute({ sql: `UPDATE users SET verified = 0, verification_comment = '', updated_at = ? WHERE id = ?`, args: [now, String(v.user_id)] });
  }
  await createNotification({ userId: String(v.user_id), title: `Creator Verification ${status}`, body: publicComment || `Your verification status is now ${status}.`, category: 'verification', linkTab: 'profile' });
  await writeAuditLog({ actorUserId: actor.id, actorName: actor.full_name, action: 'VERIFICATION_REVIEWED', entityType: 'verification', entityId: id, newValue: { status, publicComment } });
  res.json({ ok: true });
});

app.get('/api/admin/earnings', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const [recs, withdrawals] = await Promise.all([
    db.execute(`SELECT e.*, u.full_name, u.stage_name FROM earnings_records e JOIN users u ON u.id = e.artist_user_id ORDER BY e.created_at DESC LIMIT 200`),
    db.execute(`SELECT w.*, u.full_name, u.stage_name FROM withdrawals w JOIN users u ON u.id = w.user_id ORDER BY w.created_at DESC`),
  ]);
  res.json({ records: recs.rows, withdrawals: withdrawals.rows });
});

// CSV earnings import (validated rows, locked historical FX rate)
app.post('/api/admin/earnings/import', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const cfg = await getSetting('earnings', { withdrawalThresholdUsd: 50, exchangeRateUsdZmw: 27.0 });
  const rate = Number(cfg.exchangeRateUsdZmw);
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  let imported = 0;
  const now = new Date().toISOString();
  for (const r of rows) {
    const sotaId = String(r.sotaId || '').trim();
    const uRes = await db.execute({ sql: `SELECT id FROM users WHERE sota_id = ?`, args: [sotaId] });
    if (uRes.rows.length === 0) continue;
    const amountUsd = Number(r.amountUsd || 0);
    const bucket = ['PAY TRACK', 'CAREER', 'PROMO'].includes(String(r.bucket)) ? String(r.bucket) : 'PAY TRACK';
    await db.execute({
      sql: `INSERT INTO earnings_records (id, artist_user_id, sota_id, bucket, period, streams, listeners, sales_count, amount_usd, exchange_rate_usd_zmw, amount_zmw, source, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CSV Import', ?)`,
      args: [uid('ern'), String(uRes.rows[0].id), sotaId, bucket, String(r.period || '2026-12'), Number(r.streams || 0), Number(r.listeners || 0), Number(r.sales || 0), amountUsd, rate, Math.round(amountUsd * rate * 100) / 100, now],
    });
    imported += 1;
  }
  await writeAuditLog({ actorUserId: actor.id, actorName: actor.full_name, action: 'EARNINGS_CSV_IMPORTED', entityType: 'earnings', entityId: 'batch', newValue: { imported, exchangeRateUsdZmw: rate } });
  res.json({ imported });
});

app.put('/api/admin/withdrawals/:id', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const id = String(req.params.id);
  const status = String(req.body?.status);
  if (!['Pending', 'Under Review', 'Paid', 'Rejected'].includes(status)) {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }
  await db.execute({
    sql: `UPDATE withdrawals SET status = ?, admin_notes = ?, processed_by_admin_id = ?, updated_at = ? WHERE id = ?`,
    args: [status, String(req.body?.adminNotes || ''), actor.id, new Date().toISOString(), id],
  });
  res.json({ ok: true });
});

app.get('/api/admin/tickets', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT t.*, u.full_name, u.stage_name FROM support_tickets t JOIN users u ON u.id = t.user_id ORDER BY t.updated_at DESC`);
  res.json({ tickets: rows.rows.map((t) => ({ ...t, replies: safeJson(t.replies_json, []) })) });
});

app.put('/api/admin/tickets/:id', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const id = String(req.params.id);
  const tRes = await db.execute({ sql: `SELECT * FROM support_tickets WHERE id = ?`, args: [id] });
  if (tRes.rows.length === 0) {
    res.status(404).json({ error: 'Ticket not found.' });
    return;
  }
  const t = tRes.rows[0] as unknown as Record<string, unknown>;
  const replies = safeJson<Record<string, unknown>[]>(t.replies_json, []);
  if (req.body?.replyText) {
    replies.push({ author: actor.full_name, role: actor.role, text: String(req.body.replyText), createdAt: new Date().toISOString() });
  }
  const nextStatus = String(req.body?.status || t.status);
  await db.execute({
    sql: `UPDATE support_tickets SET status = ?, replies_json = ?, updated_at = ? WHERE id = ?`,
    args: [nextStatus, JSON.stringify(replies), new Date().toISOString(), id],
  });
  await createNotification({ userId: String(t.user_id), title: `Support Ticket Update`, body: `"${String(t.subject)}" is now ${nextStatus}.`, category: 'helpdesk', linkTab: 'helpdesk' });
  res.json({ ok: true });
});

app.get('/api/admin/showcase', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT * FROM public_showcase ORDER BY section ASC, sort_order ASC`);
  res.json({ showcase: rows.rows });
});

app.post('/api/admin/showcase', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const id = uid('sc');
  await db.execute({
    sql: `INSERT INTO public_showcase (id, section, title, subtitle, body, image_url, link_url, verified, is_sample, sort_order, visible, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?)`,
    args: [
      id,
      String(req.body?.section || 'featured_artist'),
      String(req.body?.title || ''),
      String(req.body?.subtitle || ''),
      String(req.body?.body || ''),
      String(req.body?.imageUrl || '/src/assets/images/artist_portrait_one_1798241507156.jpg'),
      String(req.body?.linkUrl || ''),
      req.body?.verified ? 1 : 0,
      Number(req.body?.sortOrder || 10),
      new Date().toISOString(),
    ],
  });
  res.status(201).json({ id });
});

app.delete('/api/admin/showcase/:id', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  await db.execute({ sql: `DELETE FROM public_showcase WHERE id = ?`, args: [String(req.params.id)] });
  res.json({ ok: true });
});

app.get('/api/admin/audit-logs', ...adminGuard, async (_req: AuthedRequest, res: Response) => {
  const rows = await db.execute(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200`);
  res.json({ logs: rows.rows });
});

app.get('/api/admin/backup', ...adminGuard, async (req: AuthedRequest, res: Response) => {
  const actor = req.user!;
  const tables = ['users', 'platform_settings', 'packages', 'releases', 'tracks', 'payments', 'promo_transactions', 'artwork_requests', 'earnings_records', 'withdrawals', 'support_tickets', 'public_showcase', 'audit_logs'];
  const dump: Record<string, unknown[]> = {};
  for (const tbl of tables) {
    const r = await db.execute(`SELECT * FROM ${tbl}`);
    // Strip password hashes from downloadable backup JSON
    dump[tbl] = r.rows.map((row) => {
      const obj = { ...(row as unknown as Record<string, unknown>) };
      delete obj.password_hash;
      delete obj.reset_code_hash;
      return obj;
    });
  }
  await writeAuditLog({ actorUserId: actor.id, actorName: actor.full_name, action: 'DATABASE_BACKUP_EXPORTED', entityType: 'system', entityId: 'backup' });
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="sota325-backup-${Date.now()}.json"`);
  res.send(JSON.stringify({ exportedAt: new Date().toISOString(), database: isRemoteTurso ? 'turso-cloud' : 'turso-libsql-local', tables: dump }, null, 2));
});

// ──────────────────────────────────────────────────────────────
// HELPERS
// ──────────────────────────────────────────────────────────────

function safeJson<T>(val: unknown, fallback: T): T {
  if (typeof val !== 'string' || !val) return fallback;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

async function saveReleaseTracks(releaseId: string, tracks: Record<string, unknown>[]): Promise<void> {
  await db.execute({ sql: `DELETE FROM tracks WHERE release_id = ?`, args: [releaseId] });
  const now = new Date().toISOString();
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i] || {};
    await db.execute({
      sql: `INSERT INTO tracks (id, release_id, track_number, title, featured_artists, songwriters, producers, contributors, isrc, explicit, audio_file_id, audio_filename, audio_size_bytes, duration_seconds, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        uid('trk'),
        releaseId,
        i + 1,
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

async function attachTracksToReleases(rows: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
  const results: Record<string, unknown>[] = [];
  for (const r of rows) {
    const tRes = await db.execute({
      sql: `SELECT * FROM tracks WHERE release_id = ? ORDER BY track_number ASC`,
      args: [String(r.id)],
    });
    results.push({
      ...r,
      explicit: Boolean(Number(r.explicit || 0)),
      already_paid: Boolean(Number(r.already_paid || 0)),
      is_existing_catalog: Boolean(Number(r.is_existing_catalog || 0)),
      pricing_snapshot: safeJson(r.pricing_snapshot_json, {}),
      tracks: tRes.rows.map((t) => ({ ...t, explicit: Boolean(Number(t.explicit || 0)) })),
    });
  }
  return results;
}

async function getReleaseWithTracks(id: string): Promise<Record<string, unknown> | null> {
  const res = await db.execute({ sql: `SELECT * FROM releases WHERE id = ?`, args: [id] });
  if (res.rows.length === 0) return null;
  const attached = await attachTracksToReleases(res.rows as unknown as Record<string, unknown>[]);
  return attached[0] || null;
}

// ──────────────────────────────────────────────────────────────
// VITE MIDDLEWARE (DEV) OR STATIC DIST (PROD)
// ──────────────────────────────────────────────────────────────

async function start() {
  await initDatabase();

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SOTA 325 server listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start SOTA 325 server:', err);
  process.exit(1);
});
