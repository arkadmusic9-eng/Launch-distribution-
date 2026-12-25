# SOTA 325 — Free-Tier Cloudflare Pages + Turso + R2 Deployment Guide

**Important:** Do **not** deploy or publish this application to Google Cloud Run.
The temporary `*.run.app` URL inside Google AI Studio is only the built-in editor preview sandbox while you build—your real live platform deploys directly to **Cloudflare Pages** on a free `*.pages.dev` address with **Turso Cloud** and **Cloudflare R2** so you avoid Google Cloud Run billing.

---

## Step 1: Create Your Free Turso Database (SQLite/LibSQL)
1. Sign up free at **turso.tech** (Starter free tier).
2. Create a database named `sota325`.
3. Copy your **Database URL** (`libsql://sota325-...turso.io`) and generate an **Auth Token**.

## Step 2: Create Your Free Cloudflare R2 Bucket
1. Sign up free at **cloudflare.com**.
2. Go to **R2 Object Storage** → **Create bucket** → name it `sota-325-private-media` (keep it **private** — do not enable public access).
   - Free tier includes 10 GB storage/month and zero egress fees.

## Step 3: Deploy Frontend + API Worker to Cloudflare Pages (`*.pages.dev`)
From the project folder (or by connecting your GitHub repository in **Cloudflare Dashboard → Workers & Pages → Create → Pages**):
- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Functions directory:** `functions/` (detected automatically — uses `functions/api/[[path]].ts`!)
- Or run via CLI:
  ```bash
  npm run deploy:cloudflare
  ```

## Step 4: Bind R2 & Add Encrypted Secrets in Cloudflare Pages
In **Cloudflare Dashboard → Pages → `sota-325` → Settings**:
1. Under **Functions → R2 bucket bindings**, add:
   - Variable name: `SOTA_MEDIA_BUCKET`
   - Bucket: `sota-325-private-media`
2. Under **Environment variables (Encrypted / Secrets)**, add:
   - `TURSO_DATABASE_URL` = your `libsql://...` URL
   - `TURSO_AUTH_TOKEN` = your Turso auth token
   - `SOTA_SESSION_SECRET` = a long random string
   - *(Optional)* `SOTA_PRIMARY_ADMIN_EMAIL` & `SOTA_PRIMARY_ADMIN_PASSCODE`

## Step 5: Open Your Free Live Address
Your site is live at `https://sota-325.pages.dev` — no domain purchase or Google Cloud Run required.
Open **Sign In → First-Run Setup: Claim Primary Admin Account** to create your owner account (locks permanently once claimed).

## Step 6: Note on Route Coverage Between Local Preview & Edge Worker
- The full local development server (`server.ts`) implements **every** SOTA 325 feature against Turso/LibSQL (`@libsql/client`) and a private R2-compatible vault.
- `functions/api/[[path]].ts` provides the native Cloudflare Pages Functions entry point for production auth, public bootstrap, R2 resumable chunk uploads, signed private file streaming, ZIP bundle downloads, notifications, and Admin overview/storage telemetry directly on Cloudflare's free edge runtime. Extend additional endpoints in that file as needed when rolling out full edge-only workflows.

## Step 7: Cost Guardrails
- Stay within free quotas: Cloudflare Pages (unlimited static bandwidth, generous free Worker requests), Cloudflare R2 (10 GB free), and Turso Starter (free tier).
- Never enable paid add-ons or custom domains until you approve the spend.
