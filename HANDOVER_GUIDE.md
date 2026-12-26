# SOTA 325 — Free-Tier Cloudflare Pages + Turso + R2 Launch Checklist

Do **not** use Google AI Studio's **Publish** button (it deploys to Google Cloud Run). Everything needed to deploy independently on free tiers is already built into this repository (`functions/api/[[path]].ts` has full 1:1 API parity with `server.ts` and creates all Turso database tables automatically on first request).

## 1. Export This Project to GitHub
Click the **GitHub** button in Google AI Studio and push the project to a new repository.

## 2. Create Free Turso Cloud Database
1. Sign up free at **turso.tech**.
2. Create a database named `sota325`.
3. Copy your **Database URL** (`libsql://...`) and generate an **Auth Token**.

## 3. Create Free Cloudflare Account & Private R2 Bucket
1. Sign up free at **cloudflare.com**.
2. Open **R2 Object Storage → Create bucket** → name it `sota-325-private-media` (keep public access **off**).

## 4. Deploy on Cloudflare Pages (Free `*.pages.dev` URL)
1. Go to **Workers & Pages → Create → Pages → Connect to Git**.
2. Pick your exported GitHub repo.
3. Build settings:
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - *(Cloudflare automatically detects `functions/api/[[path]].ts`.)*
4. Click **Save and Deploy**.

## 5. Attach R2 & Secrets
In **Pages → `sota-325` → Settings**:
- **Functions → R2 bucket bindings:** variable name `SOTA_MEDIA_BUCKET` → bucket `sota-325-private-media`.
- **Environment variables (Encrypted / Secrets):**
  - `TURSO_DATABASE_URL`
  - `TURSO_AUTH_TOKEN`
  - `SOTA_SESSION_SECRET` (random 32+ character string)
  - *(Optional)* `SOTA_PRIMARY_ADMIN_EMAIL` and `SOTA_PRIMARY_ADMIN_PASSCODE`
- Trigger one quick redeploy so secrets and the R2 binding take effect.

## 6. Go Live & Claim Admin
Open your free `https://<project>.pages.dev` address, click **Sign In → First-Run Setup: Claim Primary Admin Account**, and create your owner account (it locks permanently once claimed).
