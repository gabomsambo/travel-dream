# Travel Dreams Collection

A purpose-built application to capture, structure, and retrieve travel inspirations using Next.js 15, Drizzle ORM, and Turso SQLite database.

## Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Set Up Environment
```bash
cp .env.example .env.local
```
Then fill in `.env.local`. Sign-up and sign-in need Upstash Redis credentials;
without them auth requests are refused with 429. See `.env.example` for the
full list and the rate-limit rules.

### 3. Configure Turso Database
Create a Turso database and copy its URL and token into `.env.local`:
1. Install Turso CLI: `curl -sSfL https://get.tur.so/install.sh | bash`
2. Login: `turso auth login`
3. Create database: `turso db create travel-dreams`
4. Get URL: `turso db show travel-dreams --url`
5. Create token: `turso db tokens create travel-dreams -e none`
6. Update `.env.local` with your actual values

### 4. Generate and Apply Database Schema
```bash
npm run db:generate
npm run db:migrate
```

### 5. Start Development Server
```bash
npm run dev
```

## Database Scripts

- `npm run db:generate` - Generate migrations from schema changes
- `npm run db:migrate` - Apply migrations to database
- `npm run db:push` - Push schema directly (development only)
- `npm run db:studio` - Open Drizzle Studio (database GUI)
- `npm run db:drop` - Drop database tables

## Docker Development (Alternative Setup)

Prefer containerized development? Use Docker:

```bash
# Initial setup
cp .env.docker .env.local
# Edit .env.local with your credentials

# Start all services (app + redis + db)
npm run docker:dev:build

# View logs
npm run docker:logs

# Check health
npm run docker:health

# Stop services
npm run docker:down
```

**Features included in Docker setup:**
- ✅ Next.js app with hot reload
- ✅ Local Redis service (the app uses Upstash for rate limiting and spend protection — see [DOCKER.md](./DOCKER.md))
- ✅ All image processing dependencies (Sharp, VIPS)
- ✅ Tesseract OCR pre-installed

See **[DOCKER.md](./DOCKER.md)** for detailed Docker setup guide.

## Project Structure

```
src/
├── app/                    # Next.js 15 App Router
│   ├── layout.tsx
│   ├── page.tsx
│   └── api/                # API Routes
├── db/
│   ├── index.ts            # Database connection
│   ├── schema/             # Schema definitions
│   └── migrations/         # Generated migrations
├── lib/
│   ├── db-queries.ts      # Database query functions
│   └── db-mutations.ts    # Database mutation functions
└── types/
    └── database.ts         # Inferred TypeScript types
```

## Core Entities

- **Sources**: Where travel ideas originate (screenshots, URLs, notes)
- **Places**: Canonical travel destinations with taxonomy and metadata
- **Collections**: Curated lists of places for trip planning

## Development

This project follows the Travel Dreams Collection domain model with support for:
- Capturing travel ideas from Inbox screenshots or saved TikTok/Instagram links
- OCR / text extraction and LLM structuring into places
- Deduplication and canonicalization
- Flexible tagging and categorization
- Performance-optimized queries with proper indexing

## Sharing from a phone

TikTok and Instagram links can be saved straight from a phone's share sheet.
The in-app setup page is `/share-from-phone` (linked from Settings → Share from your phone).

- **iPhone and iPad — Shortcut.** The user creates a personal share token in Settings
  (only its SHA-256 is stored; the raw token is shown once) and builds a Shortcut that
  POSTs the shared URL to `POST /api/share/links` with `Authorization: Bearer <token>`.
  The response is JSON with a `message` to show and an `inboxUrl` deep link. Tokens are
  scoped to link import only, record when they were last used, and can be revoked.
  There is no importable `.shortcut` file: iOS only imports shortcut files that were
  signed on a Mac or shared through iCloud, so the page gives step-by-step instructions.
- **Android and desktop Chrome — install the web app.** `src/app/manifest.ts` serves
  `/manifest.webmanifest` with icons and a `share_target` that opens
  `GET /share-target/app?title=…&text=…&url=…` after installation. The route saves the
  first TikTok or Instagram URL it finds (Android usually sends it in `text`) and lands on it in
  the Inbox. A launch saves in one step only when it carries the installed-app path marker
  (`/share-target/app`, or the legacy `src=pwa` query) *and* its `Sec-Fetch-Site` header is
  `none` (cold start) or `same-origin` (app already open, including the return from login); the
  marker alone does not authorize a write. Everything else gets a one-tap confirm page whose
  button POSTs back to `/share-target`. Safari does not support share
  targets. There is no service worker, and authenticated pages are never cached offline.

All three ways in (Inbox form, Shortcut, share target) save through `saveSocialLink` in
`src/lib/link-import/save-link.ts`. Regenerate the icons from `public/icons/icon.svg`
with `node scripts/generate-pwa-icons.mjs`.
