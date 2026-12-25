import { createClient, type Client } from '@libsql/client';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const tursoUrl = process.env.TURSO_DATABASE_URL?.trim();
const tursoAuthToken = process.env.TURSO_AUTH_TOKEN?.trim();

export const isRemoteTurso = Boolean(tursoUrl && tursoUrl.startsWith('libsql://'));

export const db: Client = createClient(
  tursoUrl
    ? { url: tursoUrl, authToken: tursoAuthToken || undefined }
    : { url: `file:${path.join(DATA_DIR, 'sota325.db')}` }
);

export async function initDatabase(): Promise<void> {
  const statements = [
    `PRAGMA foreign_keys = ON`,
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      sota_id TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      phone TEXT DEFAULT '',
      full_name TEXT NOT NULL,
      stage_name TEXT DEFAULT '',
      role TEXT NOT NULL CHECK(role IN ('primary_admin','admin','artist','listener','label')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','suspended')),
      password_hash TEXT,
      bio TEXT DEFAULT '',
      city TEXT DEFAULT '',
      country TEXT DEFAULT 'Zambia',
      genre TEXT DEFAULT '',
      avatar_url TEXT DEFAULT '',
      birthday TEXT DEFAULT '',
      verified INTEGER NOT NULL DEFAULT 0,
      verification_comment TEXT DEFAULT '',
      promo_code TEXT UNIQUE,
      permissions_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS registration_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      last_active_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS password_recovery_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Code Issued','Used','Expired','Rejected')),
      reset_code_hash TEXT,
      reset_expires_at TEXT,
      issued_by_admin_id TEXT,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS platform_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS packages (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('distribution','artwork','promotional','bundle','subscription','custom')),
      billing_cycle TEXT NOT NULL DEFAULT 'one_time' CHECK(billing_cycle IN ('one_time','monthly','quarterly','annual')),
      price_zmw REAL NOT NULL,
      description TEXT NOT NULL,
      features_json TEXT NOT NULL DEFAULT '[]',
      tier TEXT DEFAULT '',
      discount_percent REAL NOT NULL DEFAULT 0,
      visible INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS releases (
      id TEXT PRIMARY KEY,
      artist_user_id TEXT NOT NULL,
      sota_id TEXT NOT NULL,
      title TEXT NOT NULL,
      release_type TEXT NOT NULL CHECK(release_type IN ('Single','EP','Album')),
      main_artist TEXT NOT NULL,
      featured_artists TEXT DEFAULT '',
      genre TEXT DEFAULT '',
      language TEXT DEFAULT 'English',
      explicit INTEGER NOT NULL DEFAULT 0,
      release_date TEXT DEFAULT '',
      upc TEXT DEFAULT '',
      is_existing_catalog INTEGER NOT NULL DEFAULT 0,
      already_paid INTEGER NOT NULL DEFAULT 0,
      is_sample INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Unpaid Draft',
      upload_status TEXT NOT NULL DEFAULT 'Upload In Progress',
      payment_status TEXT NOT NULL DEFAULT 'Awaiting Payment',
      quoted_price_zmw REAL NOT NULL DEFAULT 200,
      pricing_snapshot_json TEXT DEFAULT '{}',
      artwork_file_id TEXT DEFAULT '',
      artwork_preview_url TEXT DEFAULT '',
      streaming_links_json TEXT DEFAULT '{}',
      admin_notes TEXT DEFAULT '',
      artist_feedback TEXT DEFAULT '',
      timer_elapsed_seconds INTEGER DEFAULT 0,
      submitted_at TEXT,
      downloaded_by_admin_id TEXT,
      downloaded_at TEXT,
      ready_for_processing_at TEXT,
      live_verified_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (artist_user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS tracks (
      id TEXT PRIMARY KEY,
      release_id TEXT NOT NULL,
      track_number INTEGER NOT NULL,
      title TEXT NOT NULL,
      featured_artists TEXT DEFAULT '',
      songwriters TEXT DEFAULT '',
      producers TEXT DEFAULT '',
      contributors TEXT DEFAULT '',
      isrc TEXT DEFAULT '',
      explicit INTEGER NOT NULL DEFAULT 0,
      audio_file_id TEXT DEFAULT '',
      audio_filename TEXT DEFAULT '',
      audio_size_bytes INTEGER DEFAULT 0,
      duration_seconds INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (release_id) REFERENCES releases(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      sota_id TEXT NOT NULL,
      release_id TEXT DEFAULT '',
      artwork_request_id TEXT DEFAULT '',
      category TEXT NOT NULL CHECK(category IN ('audio_master','artwork','payment_proof','deliverable','inspiration','document','avatar')),
      original_name TEXT NOT NULL,
      storage_key TEXT UNIQUE NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256_hash TEXT NOT NULL,
      access_mode TEXT NOT NULL DEFAULT 'VIEW_ONLY' CHECK(access_mode IN ('VIEW_ONLY','DOWNLOADABLE')),
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS chunk_uploads (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      sota_id TEXT NOT NULL,
      release_id TEXT DEFAULT '',
      category TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      total_size INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL,
      received_chunks_json TEXT NOT NULL DEFAULT '[]',
      temp_dir TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'in_progress',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS download_logs (
      id TEXT PRIMARY KEY,
      file_id TEXT,
      release_id TEXT,
      admin_user_id TEXT NOT NULL,
      download_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Download Initiated',
      confirmed_at TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      sota_id TEXT NOT NULL,
      release_id TEXT DEFAULT '',
      package_id TEXT DEFAULT '',
      purpose TEXT NOT NULL,
      amount_zmw REAL NOT NULL,
      original_amount_zmw REAL NOT NULL,
      discount_zmw REAL NOT NULL DEFAULT 0,
      promo_code_used TEXT DEFAULT '',
      currency TEXT NOT NULL DEFAULT 'ZMW',
      exchange_rate_usd_zmw REAL NOT NULL DEFAULT 27.0,
      payment_method TEXT NOT NULL DEFAULT 'Airtel Money',
      payment_reference TEXT DEFAULT '',
      proof_file_id TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Awaiting Payment' CHECK(status IN ('Awaiting Payment','Under Review','Confirmed','Rejected')),
      admin_notes TEXT DEFAULT '',
      verified_by_admin_id TEXT,
      verified_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS promo_transactions (
      id TEXT PRIMARY KEY,
      referrer_user_id TEXT NOT NULL,
      buyer_user_id TEXT,
      payment_id TEXT,
      promo_code TEXT NOT NULL,
      tx_type TEXT NOT NULL CHECK(tx_type IN ('commission_pending','commission_earned','withdrawal','adjustment')),
      sale_amount_zmw REAL NOT NULL DEFAULT 0,
      discount_zmw REAL NOT NULL DEFAULT 0,
      commission_zmw REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Pending',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS artwork_requests (
      id TEXT PRIMARY KEY,
      artist_user_id TEXT NOT NULL,
      sota_id TEXT NOT NULL,
      release_title TEXT NOT NULL,
      package_tier TEXT NOT NULL DEFAULT 'Basic',
      artist_names TEXT NOT NULL,
      instructions TEXT DEFAULT '',
      references_text TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Submitted',
      versions_json TEXT NOT NULL DEFAULT '[]',
      comments_json TEXT NOT NULL DEFAULT '[]',
      approved_version INTEGER,
      deliverable_file_id TEXT DEFAULT '',
      timer_elapsed_seconds INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS inspiration_items (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      image_url TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'public_inspiration' CHECK(visibility IN ('public_inspiration','private_portfolio','internal_only')),
      favourite INTEGER NOT NULL DEFAULT 0,
      sha256_hash TEXT DEFAULT '',
      created_by TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS social_posts (
      id TEXT PRIMARY KEY,
      author_user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      post_type TEXT NOT NULL DEFAULT 'update' CHECK(post_type IN ('update','story','release_share')),
      media_url TEXT DEFAULT '',
      likes_json TEXT NOT NULL DEFAULT '[]',
      hidden INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS social_comments (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      author_user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      hidden INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS follows (
      follower_id TEXT NOT NULL,
      following_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (follower_id, following_id)
    )`,
    `CREATE TABLE IF NOT EXISTS verification_applications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      sota_id TEXT NOT NULL,
      form_title TEXT NOT NULL DEFAULT 'Creator Verification Application',
      answers_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Approved','Rejected','Revoked')),
      public_comment TEXT DEFAULT '',
      reviewed_by_admin_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'system',
      link_tab TEXT DEFAULT 'overview',
      read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      sender_user_id TEXT NOT NULL,
      recipient_user_id TEXT NOT NULL,
      subject TEXT DEFAULT '',
      body TEXT NOT NULL,
      read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS earnings_records (
      id TEXT PRIMARY KEY,
      artist_user_id TEXT NOT NULL,
      sota_id TEXT NOT NULL,
      bucket TEXT NOT NULL CHECK(bucket IN ('PAY TRACK','CAREER','PROMO')),
      period TEXT NOT NULL,
      streams INTEGER NOT NULL DEFAULT 0,
      listeners INTEGER NOT NULL DEFAULT 0,
      sales_count INTEGER NOT NULL DEFAULT 0,
      amount_usd REAL NOT NULL DEFAULT 0,
      exchange_rate_usd_zmw REAL NOT NULL DEFAULT 27.0,
      amount_zmw REAL NOT NULL DEFAULT 0,
      source TEXT DEFAULT 'CSV Import',
      is_sample INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS withdrawals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      sota_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('EARNINGS','PROMO')),
      amount_zmw REAL NOT NULL,
      amount_usd_equivalent REAL NOT NULL,
      exchange_rate_usd_zmw REAL NOT NULL,
      payout_details TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Under Review','Paid','Rejected')),
      admin_notes TEXT DEFAULT '',
      processed_by_admin_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS promo_templates (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      occasion TEXT NOT NULL,
      headline TEXT NOT NULL,
      subline TEXT NOT NULL,
      bg_style TEXT NOT NULL DEFAULT 'charcoal',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      sota_id TEXT NOT NULL,
      category TEXT NOT NULL,
      subject TEXT NOT NULL,
      description TEXT NOT NULL,
      attachment_file_id TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Open' CHECK(status IN ('Open','In Progress','Awaiting Artist','Resolved','Closed')),
      replies_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      previous_value_json TEXT DEFAULT '',
      new_value_json TEXT DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS public_showcase (
      id TEXT PRIMARY KEY,
      section TEXT NOT NULL CHECK(section IN ('featured_artist','latest_release','out_now','distribution_work','whos_on')),
      title TEXT NOT NULL,
      subtitle TEXT DEFAULT '',
      body TEXT DEFAULT '',
      image_url TEXT DEFAULT '',
      link_url TEXT DEFAULT '',
      verified INTEGER NOT NULL DEFAULT 0,
      is_sample INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      visible INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    )`,
  ];

  for (const sql of statements) {
    await db.execute(sql);
  }

  // Seed default platform settings if missing
  const now = new Date().toISOString();
  const defaultSettings: Record<string, unknown> = {
    pricing: {
      singlePriceZmw: 200,
      epBaseTracks: 2,
      epBasePriceZmw: 200,
      additionalTrackPriceZmw: 85,
    },
    paymentInstructions: {
      method: 'Airtel Money',
      accountNumber: '0976151102',
      accountName: 'Joshua Silubonde',
      notes: 'Use your SOTA ID as the payment reference. Upload your receipt screenshot for manual Admin verification.',
    },
    promoRules: {
      buyerDiscountPercent: 15,
      referrerCommissionPercent: 15,
      maxUsesPerBuyerPerCode: 5,
    },
    earnings: {
      withdrawalThresholdUsd: 50,
      exchangeRateUsdZmw: 27.0,
    },
    workflowTimer: {
      enabled: true,
      milestoneSeconds: 205, // 3 minutes 25 seconds
    },
    helpDesk: {
      whatsapp: '+260976151102',
      email: 'support@sota325.com',
      hours: 'Monday – Saturday, 08:00 – 18:00 CAT',
      faqs: [
        {
          q: 'How is music distribution priced?',
          a: 'A single (1 track) is K200. An EP or Album starts at K200 covering the first two tracks, plus K85 for each additional track.',
        },
        {
          q: 'Does uploading a payment screenshot automatically confirm my payment?',
          a: 'No. Every payment proof is reviewed and manually confirmed by a SOTA 325 Administrator.',
        },
        {
          q: 'How long do password reset codes remain valid?',
          a: 'Reset codes are account-specific, single-use, and expire exactly 30 minutes after an Administrator issues them.',
        },
      ],
    },
    brandLogos: {
      sotaLogoUrl: '',
      arkadLogoUrl: '',
    },
  };

  for (const [key, value] of Object.entries(defaultSettings)) {
    await db.execute({
      sql: `INSERT OR IGNORE INTO platform_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)`,
      args: [key, JSON.stringify(value), 'system', now],
    });
  }

  // Seed default packages if table empty
  const pkgCountRes = await db.execute(`SELECT COUNT(*) as c FROM packages`);
  if (Number(pkgCountRes.rows[0]?.c ?? 0) === 0) {
    const seedPackages = [
      {
        id: 'pkg-single',
        name: 'Single Distribution',
        category: 'distribution',
        billing_cycle: 'one_time',
        price_zmw: 200,
        description: 'Global digital distribution for a 1-track single with full metadata handling and ISRC assignment.',
        features: ['1 Audio Master (WAV / lossless)', 'Cover Artwork Submission', 'Journey Progress Tracking', 'Admin Verification & Delivery'],
        tier: 'Standard',
      },
      {
        id: 'pkg-ep-base',
        name: 'EP / Album Base (First 2 Tracks)',
        category: 'distribution',
        billing_cycle: 'one_time',
        price_zmw: 200,
        description: 'Covers the first two tracks of any EP or album release. Each additional track is K85.',
        features: ['First 2 Tracks Included', '+K85 per additional track', 'UPC & Contributor Credits', 'Priority Release Review'],
        tier: 'Flexible',
      },
      {
        id: 'pkg-art-basic',
        name: 'Basic Artwork',
        category: 'artwork',
        billing_cycle: 'one_time',
        price_zmw: 150,
        description: 'Clean typographic release cover formatted to streaming-platform specifications.',
        features: ['1 Initial Concept', '1 Revision Round', '3000x3000px Final PNG/JPG'],
        tier: 'Basic',
      },
      {
        id: 'pkg-art-premium',
        name: 'Premium Artwork',
        category: 'artwork',
        billing_cycle: 'one_time',
        price_zmw: 350,
        description: 'Editorial art-directed sleeve design using artist photography and custom compositing.',
        features: ['2 Creative Concepts', '3 Revision Rounds', '3000x3000px Master + Social Kit'],
        tier: 'Premium',
      },
      {
        id: 'pkg-art-custom',
        name: 'Custom Artwork Direction',
        category: 'artwork',
        billing_cycle: 'one_time',
        price_zmw: 650,
        description: 'Bespoke campaign artwork suite for flagship singles, EPs, and full album rollouts.',
        features: ['Full Creative Direction', 'Campaign Posters & Teasers', 'Source Deliverable Archive'],
        tier: 'Custom',
      },
    ];
    for (const p of seedPackages) {
      await db.execute({
        sql: `INSERT INTO packages (id, name, category, billing_cycle, price_zmw, description, features_json, tier, discount_percent, visible, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`,
        args: [p.id, p.name, p.category, p.billing_cycle, p.price_zmw, p.description, JSON.stringify(p.features), p.tier, now, now],
      });
    }
  }

  // Seed default public editorial showcase (explicitly labeled as sample showcase entries per Part 4 & Part 31)
  const showcaseCount = await db.execute(`SELECT COUNT(*) as c FROM public_showcase`);
  if (Number(showcaseCount.rows[0]?.c ?? 0) === 0) {
    const items = [
      {
        id: 'sc-fa-1',
        section: 'featured_artist',
        title: 'Editorial Spotlight — Vocalist Profile',
        subtitle: 'Sample Showcase · Lusaka, Zambia',
        body: 'Replace or publish verified roster portraits directly from the Admin Public Website Content panel.',
        image_url: '/src/assets/images/artist_portrait_one_1798241507156.jpg',
        sort_order: 1,
      },
      {
        id: 'sc-fa-2',
        section: 'featured_artist',
        title: 'Editorial Spotlight — Producer Profile',
        subtitle: 'Sample Showcase · Southern Africa',
        body: 'Showcase artist biographies, confirmed streaming links, and creator verification badges once approved.',
        image_url: '/src/assets/images/artist_portrait_two_1798241508643.jpg',
        sort_order: 2,
      },
      {
        id: 'sc-lr-1',
        section: 'latest_release',
        title: 'Nocturne 325 — Editorial Sleeve',
        subtitle: 'Sample Showcase · Single Artwork Concept',
        body: 'Admin-curated release highlights appear in Latest Releases and Out Now after live verification.',
        image_url: '/src/assets/images/release_cover_editorial_1798241507593.jpg',
        sort_order: 1,
      },
      {
        id: 'sc-dw-1',
        section: 'distribution_work',
        title: 'From Master File to Global Delivery',
        subtitle: 'Distribution Workflow Preview',
        body: 'Controlled metadata validation, private master storage, manual review, and verified delivery milestones.',
        image_url: '/src/assets/images/live_performance_feature_1798241508803.jpg',
        sort_order: 1,
      },
    ];
    for (const s of items) {
      await db.execute({
        sql: `INSERT INTO public_showcase (id, section, title, subtitle, body, image_url, link_url, verified, is_sample, sort_order, visible, created_at)
              VALUES (?, ?, ?, ?, ?, ?, '', 0, 1, ?, 1, ?)`,
        args: [s.id, s.section, s.title, s.subtitle, s.body, s.image_url, s.sort_order, now],
      });
    }
  }

  // Seed default promotional templates
  const tplCount = await db.execute(`SELECT COUNT(*) as c FROM promo_templates`);
  if (Number(tplCount.rows[0]?.c ?? 0) === 0) {
    const tpls = [
      { id: 'tpl-nmonth', title: 'Happy New Month', occasion: 'Monthly Greeting', headline: 'HAPPY NEW MONTH', subline: '3 minutes 25 seconds ichalo chonse.', bg_style: 'charcoal' },
      { id: 'tpl-xmas', title: 'Christmas Edition', occasion: 'Christmas', headline: 'MERRY CHRISTMAS', subline: 'Warm wishes from SOTA 325.', bg_style: 'crimson' },
      { id: 'tpl-nyear', title: 'New Year Edition', occasion: 'New Year', headline: 'HAPPY NEW YEAR', subline: 'Engineered for your biggest year yet.', bg_style: 'charcoal' },
      { id: 'tpl-farmers', title: 'Farmers Day Zambia', occasion: 'Zambian Public Holiday', headline: 'HAPPY FARMERS DAY', subline: 'Celebrating growth across Zambia.', bg_style: 'white' },
      { id: 'tpl-milestone', title: 'Release Milestone', occasion: 'Music Milestone', headline: 'OUT NOW', subline: 'Get heard. Get paid.', bg_style: 'crimson' },
      { id: 'tpl-payout', title: 'First Payout Celebration', occasion: 'First Payout', headline: 'FIRST PAYOUT MILESTONE', subline: 'Built for reliability. Designed for predictability.', bg_style: 'charcoal' },
    ];
    for (const t of tpls) {
      await db.execute({
        sql: `INSERT INTO promo_templates (id, title, occasion, headline, subline, bg_style, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        args: [t.id, t.title, t.occasion, t.headline, t.subline, t.bg_style, now],
      });
    }
  }

  // Seed sample inspiration library items (clearly tagged)
  const inspCount = await db.execute(`SELECT COUNT(*) as c FROM inspiration_items`);
  if (Number(inspCount.rows[0]?.c ?? 0) === 0) {
    const insp = [
      { id: 'insp-1', title: 'Monochrome Studio Portrait', description: 'Sample reference — charcoal wall with subtle crimson edge light.', tags: ['editorial', 'portrait', 'crimson'], url: '/src/assets/images/artist_portrait_one_1798241507156.jpg' },
      { id: 'insp-2', title: 'Minimalist Turntable Study', description: 'Sample reference — brushed metallic vinyl sleeve composition.', tags: ['minimal', 'vinyl', 'dark'], url: '/src/assets/images/release_cover_editorial_1798241507593.jpg' },
      { id: 'insp-3', title: 'Concrete Stage Atmosphere', description: 'Sample reference — live performance lighting study.', tags: ['live', 'concert', 'editorial'], url: '/src/assets/images/live_performance_feature_1798241508803.jpg' },
    ];
    for (const i of insp) {
      await db.execute({
        sql: `INSERT INTO inspiration_items (id, title, description, tags_json, image_url, visibility, favourite, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'public_inspiration', 1, 'system', ?)`,
        args: [i.id, i.title, i.description, JSON.stringify(i.tags), i.url, now],
      });
    }
  }
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const res = await db.execute({ sql: `SELECT value_json FROM platform_settings WHERE key = ?`, args: [key] });
  if (res.rows.length === 0) return fallback;
  try {
    return JSON.parse(String(res.rows[0].value_json)) as T;
  } catch {
    return fallback;
  }
}

export async function setSetting(key: string, value: unknown, actorId: string): Promise<void> {
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO platform_settings (key, value_json, updated_by, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    args: [key, JSON.stringify(value), actorId, now],
  });
}

export async function writeAuditLog(params: {
  actorUserId: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  previousValue?: unknown;
  newValue?: unknown;
}): Promise<void> {
  const id = `aud-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db.execute({
    sql: `INSERT INTO audit_logs (id, actor_user_id, actor_name, action, entity_type, entity_id, previous_value_json, new_value_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      params.actorUserId,
      params.actorName,
      params.action,
      params.entityType,
      params.entityId,
      params.previousValue !== undefined ? JSON.stringify(params.previousValue) : '',
      params.newValue !== undefined ? JSON.stringify(params.newValue) : '',
      new Date().toISOString(),
    ],
  });
}

export async function createNotification(params: {
  userId: string;
  title: string;
  body: string;
  category?: string;
  linkTab?: string;
}): Promise<void> {
  const id = `ntf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db.execute({
    sql: `INSERT INTO notifications (id, user_id, title, body, category, link_tab, read, created_at)
          VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    args: [
      id,
      params.userId,
      params.title,
      params.body,
      params.category ?? 'system',
      params.linkTab ?? 'overview',
      new Date().toISOString(),
    ],
  });
}

export async function notifyAdmins(title: string, body: string, category: string, linkTab: string): Promise<void> {
  const admins = await db.execute(`SELECT id FROM users WHERE role IN ('primary_admin','admin') AND status = 'active'`);
  for (const row of admins.rows) {
    await createNotification({
      userId: String(row.id),
      title,
      body,
      category,
      linkTab,
    });
  }
}
