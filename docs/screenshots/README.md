# Screenshots

Desktop ship captures below are **1440×900** from headless Chrome (CDP `:9222`) against the app on **`:3001`** (`AUTH_URL=http://localhost:3001`). Theme proof is `data-theme` on `<html>` plus the Upload button’s computed colour — classic Upload is blue, tropical is teal. Phone-width sets name the CSS viewport in the filename and in their section.

## Mobile polish — phone-width layout

Phone CSS viewports **360×800** and **390×844** under [`td-mobile-polish/`](td-mobile-polish/). Covers the itinerary name/stat wrap, header search icon (opens the command palette under 480px), map filter chip touch targets, export radio row tap targets, and the Inbox upload-sheet TikTok WebP download hint.

| File stem | What it shows |
|-----------|---------------|
| `{viewport}-itinerary.png` | Collection itinerary: place names wrap; stat labels stay readable |
| `{viewport}-header.png` | Signed-in header: search is an icon (not a squeezed “Search p…” field) |
| `{viewport}-map-chips.png` | Map filter chips at a ~44px touch height on small screens |
| `{viewport}-export-row-tap.png` | Export scope radios: the whole row is the tap target |
| `{viewport}-inbox-webp-hint.png` | Upload sheet hint: TikTok long-press → Download → Select all |

**Unit-tested, not screenshoted:** WebP register acceptance and sheet hint + WebP upload (`src/__tests__/mass-upload/`); itinerary wrap, header search icon, export row tap, and map chip height (`itinerary-place-name-wrap`, `header-mobile-search`, `scope-selector-mobile`, `map-filter-chips-touch`).

## Inbox dock clearance — phone width

Phone CSS viewport **390×844** under [`td-inbox-dock/`](td-inbox-dock/). Covers the fixed “Review N places” bar on the Inbox at 390px: the caption-retry `Try again` control stays above it, and a finished TikTok photo import drops the stale “N photos imported and queued to read.” line.

| File | What it shows |
|------|---------------|
| `inbox-dock-before-390.png` | Before: the Review bar covers the caption-retry form, so `Try again` is unreachable |
| `inbox-dock-after-390.png` | After: the measured dock clearance keeps `Try again` above the bar |
| `inbox-copy-before-390.png` | Before: a finished TikTok import shows both “2 photos imported and queued to read.” and “Photos read.” |
| `inbox-copy-after-390.png` | After: only the “Photos read.” line remains once reading finishes |

**Unit-tested:** retry-button clearance and the import copy (`src/__tests__/inbox/inbox-bottom-clearance.test.tsx`, `src/__tests__/inbox/tiktok-photo-import-button.test.tsx`).

## Activity bell — ship 2

Header bell beside the profile avatar. Terminal mass-upload jobs persist in `localStorage` until dismissed. Regenerate: `node scripts/capture-activity-bell-screenshots.mjs`.

Theme log from the capture run: [`activity-bell-theme-log.json`](activity-bell-theme-log.json).

| File | Theme proof | What it shows |
|------|-------------|---------------|
| `activity-bell-rest-classic.png` | `data-theme` absent, Upload `rgb(37, 99, 235)` | Bell at rest — no indicator |
| `activity-bell-rest-tropical.png` | `data-theme=tropical`, Upload `rgb(41, 142, 139)` | Same rest state in tropical |
| `activity-bell-active-classic.png` | classic blue Upload | Bell with active-work dot |
| `activity-bell-active-tropical.png` | tropical teal Upload | Active-work dot on tropical tokens |
| `activity-bell-popover-active-classic.png` | classic | Popover: `Processing 183 of 500 · 42 places found` |
| `activity-bell-popover-active-tropical.png` | tropical | Same active popover; shell accents differ |
| `activity-bell-popover-complete-classic.png` | classic | Completed job: `487 processed · 9 failed · 4 still trying · 118 places found`, View results / Dismiss |
| `activity-bell-popover-complete-tropical.png` | tropical | Same completed popover in tropical |
| `activity-bell-photo-import-before.png` | classic | Before: Inbox card shows `Importing photos…` while the bell popover says `No background activity` |
| `activity-bell-photo-import-after.png` | classic | After: bell carries the active dot and `TikTok photo import · Reading 2 of 8 photos` while the import runs |

The `activity-bell-photo-import-*` pair captures the optimistic TikTok photo-import job (classic theme) before its first `/api/mass-upload/status` poll; it is not produced by the capture script above.

**Exercised live:** authenticated `/library` shell, theme cookie round-trip, bell indicator, and rendered popover copy and action controls. Active counts came from an in-page `fetch` mock of `/api/mass-upload/status` after login; completed jobs were hydrated from the signed-in user's `td:activity-jobs:v1:<userId>` key the same way a reload would.

**Unit-tested, not screenshoted:** provider toast-once + persist-across-remount, acknowledge clears storage, poll-paused copy, session list `userId` scope, 404-then-403 on GET/PATCH, and the optimistic photo-import job surviving its handoff to the real session.

**Reasoned:** in-page Inbox upload card (mass-upload processing/complete screens retired); `toastWithNavigate` / View results href via `uploadResultsHref` (provider unit test covers the call). Stalled rows surface as "still trying" (AGENTS.md Mass-upload queue).

## Notification triage

Evidence for the notification cleanup: visible validation stays inline, an already-visible create success is silent, and an interrupting export success remains a toast. Regenerate both themes with `node scripts/capture-notification-triage-screenshots.mjs`.

Theme and toast-count proof from the capture run: [`notify-triage-theme-log.json`](notify-triage-theme-log.json).

| Files | What they show |
|-------|----------------|
| `notify-triage-inline-error-{classic,tropical}.png` | Empty collection names show “Collection name is required” beside the field with no toast |
| `notify-triage-silent-success-{classic,tropical}.png` | A created collection is visible in the page with no redundant success toast |
| `notify-triage-toast-survived-{classic,tropical}.png` | The retained “Data exported successfully” toast is visibly rendered |

## Toast notifications — ship 1

Sonner is mounted in `(app)/layout.tsx` via `AppToaster`. Capture script: `node scripts/capture-toast-screenshots.mjs`.
