'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  CircleOff,
  Library,
  Repeat2,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { InboxActions, ThumbStrip } from '@/components/inbox/inbox-actions'
import { AddLookRight, CancelRemaining, InboxFirstDrop, InboxLiveRefresh, InboxSaveLinkButton, ReviewEnterKey } from '@/components/inbox/inbox-behaviors'
import { InboxUploadDetail } from '@/components/inbox/inbox-upload-detail'
import { PrivateImage } from '@/components/private-image'
import { cn } from '@/lib/utils'
import type {
  InboxHero,
  InboxLink,
  InboxOutcomeRow,
  InboxRowTone,
  InboxScreenModel,
  InboxUploadCard,
} from '@/lib/inbox-page-model'
import type { InboxLinkItem } from '@/lib/inbox-link-items'
import { TikTokPhotoImportButton } from '@/components/inbox/tiktok-photo-import-button'
import { isLinkPlaceSetPending, isLinkStillProcessing } from '@/lib/link-import/tiktok-photo-import'
import { InboxLinkControls } from '@/components/inbox/inbox-link-controls'
import { InboxLinkCaptionRetry } from '@/components/inbox/inbox-link-caption-retry'
import { InstallShareHint } from '@/components/inbox/install-share-hint'
import { inboxLinkAnchorId, type ShareNotice } from '@/lib/link-import/shared-url'

const TONE_ICON: Record<InboxRowTone, LucideIcon> = {
  new: Sparkles,
  ok: Library,
  info: Repeat2,
  quiet: CircleOff,
  check: AlertTriangle,
}

const TONE_CLASS: Record<InboxRowTone, string> = {
  new: 'bg-primary/10 text-primary',
  ok: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200',
  info: 'bg-primary/10 text-primary',
  quiet: 'bg-muted text-muted-foreground',
  check: 'border border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
}

function pluralScreenshots(count: number): string {
  return `${count} screenshot${count === 1 ? '' : 's'}`
}

function Dock({
  dock,
  sub,
  onHeightChange,
}: {
  dock: InboxLink | null
  sub?: InboxLink
  onHeightChange: (height: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const present = Boolean(dock || sub)

  useEffect(() => {
    const element = ref.current
    if (!element) {
      onHeightChange(0)
      return
    }
    const report = () => onHeightChange(element.offsetHeight)
    report()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [present, onHeightChange])

  if (!present) return null
  return (
    <div
      ref={ref}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden"
    >
      {sub && (
        <Link href={sub.href} className="mb-2 block text-center text-sm font-medium text-primary">
          {sub.label}
        </Link>
      )}
      {dock && (
        <Link
          href={dock.href}
          className="flex h-12 w-full items-center justify-center rounded-2xl bg-primary px-4 text-base font-semibold text-primary-foreground"
        >
          {dock.label}
        </Link>
      )}
    </div>
  )
}

function PageTitle({ title, description }: { title: string; description?: string }) {
  return (
    <header className="mb-5">
      <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
      {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
    </header>
  )
}

function SectionLabel({ children }: { children: string }) {
  return (
    <h2 className="mb-3 mt-8 text-[11.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
      {children}
    </h2>
  )
}

function OutcomeList({ rows }: { rows: InboxOutcomeRow[] }) {
  return (
    <ul className="border-t border-border">
      {rows.map((row) => {
        const Icon = TONE_ICON[row.tone]
        return (
          <li
            key={row.id}
            className={cn(
              'grid grid-cols-[28px_minmax(0,1fr)] items-center gap-3 border-t border-dashed border-border px-3.5 py-3 first:border-t-0 md:grid-cols-[28px_minmax(0,1fr)_auto] md:px-5',
              row.tone === 'check' && 'border-solid border-amber-200 bg-amber-50/80 dark:border-amber-900 dark:bg-amber-950/30'
            )}
          >
            <span className={cn('grid h-7 w-7 place-items-center rounded-lg', TONE_CLASS[row.tone])}>
              <Icon className="h-3.5 w-3.5" aria-hidden />
            </span>
            <div className="min-w-0">
              <div className="font-semibold">
                <span className="tabular-nums">{row.count}</span> {row.label}
              </div>
              {row.detail && (
                <p className="text-sm text-muted-foreground md:truncate">
                  {row.detail}
                  {row.note && (
                    <span className="ml-1.5 inline-flex rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                      {row.note}
                    </span>
                  )}
                </p>
              )}
            </div>
            <div className="col-start-2 md:col-start-auto">
              <InboxActions actions={row.actions} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function UploadCardView({ card }: { card: InboxUploadCard }) {
  return (
    <article className="overflow-hidden rounded-2xl border border-border bg-card">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 px-3.5 py-4 md:grid-cols-[auto_minmax(0,1fr)_auto] md:gap-4 md:px-5">
        <ThumbStrip thumbs={card.thumbs} variant="card" />
        <div className="min-w-0">
          <h3 className="font-semibold">{card.heading}</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">{card.meta}</p>
        </div>
        {card.pill && (
          <span className={cn('col-span-2 inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold md:col-span-1', TONE_CLASS[card.pill.tone])}>
            {card.pill.tone === 'check' && <AlertTriangle className="h-3.5 w-3.5" aria-hidden />}
            {card.pill.label}
          </span>
        )}
      </div>
      {card.rows.length > 0 && <OutcomeList rows={card.rows} />}
      <div className="flex items-center border-t border-border px-3.5 py-2.5 md:px-5">
        <Link href={card.showAllHref} className="inline-flex items-center gap-1 text-sm font-medium text-primary">
          Show all {pluralScreenshots(card.screenshotCount)}
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Link>
        {card.lookRight && <AddLookRight label={card.lookRight.label} placeIds={card.lookRight.placeIds} />}
      </div>
    </article>
  )
}

function HeroView({ hero }: { hero: InboxHero }) {
  if (hero.kind === 'first') {
    return (
      <section className="rounded-[20px] border border-dashed border-border bg-card px-6 py-10 text-center md:px-8 md:py-14">
        <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Start here</p>
        <h2 className="mt-2 font-editorial text-4xl leading-tight tracking-tight md:text-5xl">Drop your travel screenshots</h2>
        <p className="mx-auto mt-2 max-w-lg text-sm text-muted-foreground">
          TikToks, reels, blog lists. We find the places in them and bring them back here for you to check.
        </p>
        <InboxFirstDrop />
        <div className="mx-auto mt-7 grid max-w-3xl gap-3 text-left md:grid-cols-3">
          <div className="rounded-2xl border border-border bg-background p-4">
            <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">1</p>
            <p className="mt-1 font-semibold">Upload</p>
            <p className="text-sm text-muted-foreground">Drop as many as you like and walk away.</p>
          </div>
          <div className="rounded-2xl border border-border bg-background p-4">
            <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">2</p>
            <p className="mt-1 font-semibold">We read them</p>
            <p className="text-sm text-muted-foreground">Each screenshot reports back here: new places, ones you already have, and any we couldn&apos;t read.</p>
          </div>
          <div className="rounded-2xl border border-border bg-background p-4">
            <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">3</p>
            <p className="mt-1 font-semibold">You review</p>
            <p className="text-sm text-muted-foreground">One place at a time, with your screenshot beside it. Then it&apos;s in your Library.</p>
          </div>
        </div>
      </section>
    )
  }

  if (hero.kind === 'caught-up') {
    return (
      <section className="rounded-[20px] border border-dashed border-border bg-card px-6 py-12 text-center md:px-8">
        <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">All caught up</p>
        <h2 className="mt-2 font-editorial text-4xl leading-tight tracking-tight">{hero.title}</h2>
        <p className="mx-auto mt-2 max-w-xl text-sm text-muted-foreground">{hero.line}</p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {hero.library && (
            <Link href={hero.library.href} className="inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground">
              {hero.library.label}
            </Link>
          )}
          <Link href={hero.upload.href} className="inline-flex h-10 items-center rounded-xl border border-border bg-background px-4 text-sm font-medium">
            {hero.upload.label}
          </Link>
        </div>
      </section>
    )
  }

  if (hero.kind === 'attention') {
    return (
      <section className="rounded-[20px] border border-border bg-card px-5 py-6 md:px-7">
        <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Still here</p>
        <h2 className="mt-1 font-editorial text-3xl leading-tight md:text-4xl">{hero.title}</h2>
        <p className="mt-1 max-w-xl text-sm text-muted-foreground">{hero.line}</p>
      </section>
    )
  }

  const progress = hero.kind === 'reading' ? (hero.total > 0 ? Math.round((hero.read / hero.total) * 100) : 0) : 0
  const actions = hero.kind === 'reading'
    ? (hero.cta ? { cta: hero.cta, sub: undefined } : null)
    : { cta: hero.cta, sub: hero.sub }

  return (
    <section className="grid grid-cols-1 items-center gap-4 rounded-[20px] bg-[linear-gradient(120deg,#2b2bb5,#5b3fd8)] px-5 py-5 text-white dark:bg-[linear-gradient(120deg,#22238a,#3f2aa6)] md:grid-cols-[auto_minmax(0,1fr)_auto] md:gap-6 md:px-7 md:py-6">
      <ThumbStrip thumbs={hero.images} variant="hero" />
      <div className="min-w-0">
        <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-white/75">
          {hero.kind === 'reading' ? 'Reading your screenshots' : 'Up next'}
        </p>
        <h2 className="mt-1 font-editorial text-4xl leading-none md:text-5xl">{hero.title}</h2>
        {hero.kind === 'reading' && (
          <div
            className="mt-3 h-2 max-w-md overflow-hidden rounded-full bg-white/25"
            role="progressbar"
            aria-valuenow={hero.read}
            aria-valuemin={0}
            aria-valuemax={hero.total}
            aria-label={hero.title}
          >
            <div className="h-full rounded-full bg-white" style={{ width: `${progress}%` }} />
          </div>
        )}
        <p className="mt-2 text-sm text-white/85">{hero.line}</p>
        {hero.kind === 'reading' && <CancelRemaining sessionId={hero.sessionId} />}
      </div>
      {actions && (
        <div className="hidden flex-col items-end gap-2 md:flex">
          <Link
            href={actions.cta.href}
            className="inline-flex h-12 items-center gap-2 rounded-2xl bg-white px-5 text-base font-semibold text-neutral-900"
          >
            {actions.cta.label}
            <kbd className="rounded border border-neutral-900/30 px-1.5 font-mono text-[11px] text-neutral-900" aria-hidden>
              ↵
            </kbd>
          </Link>
          {actions.sub && (
            <Link href={actions.sub.href} className="text-sm text-white/85 underline underline-offset-4">
              {actions.sub.label}
            </Link>
          )}
        </div>
      )}
    </section>
  )
}

const LINK_KIND_LABEL: Record<InboxLinkItem['kind'], string> = {
  'tiktok-video': 'TikTok · video',
  'tiktok-photo': 'TikTok · photo carousel',
  'tiktok-place': 'TikTok · place',
  'tiktok-short': 'TikTok · shared link',
  'instagram-share': 'Instagram · shared link',
  'instagram-post': 'Instagram · post',
  'instagram-reel': 'Instagram · reel',
  'instagram-video': 'Instagram · video',
}

const SHARE_NOTICE: Record<ShareNotice, { text: string; tone: 'ok' | 'warn' }> = {
  saved: { text: 'Saved to your Inbox. We will read the link and look for places in it.', tone: 'ok' },
  duplicate: { text: 'That link was already in your Inbox.', tone: 'ok' },
  missing: { text: 'Nothing was saved: the share did not include a link.', tone: 'warn' },
  unsupported: { text: 'Nothing was saved: only TikTok and Instagram links can be saved for now.', tone: 'warn' },
  failed: { text: 'Could not save that link. Try sharing it again.', tone: 'warn' },
  busy: { text: 'Too many shares in a row. Wait a minute, then share again.', tone: 'warn' },
}

function ShareNoticeBanner({ notice }: { notice: ShareNotice }) {
  const { text, tone } = SHARE_NOTICE[notice]
  return (
    <p
      role="status"
      className={cn(
        'mb-4 rounded-xl border px-4 py-3 text-sm',
        tone === 'ok'
          ? 'border-primary/30 bg-primary/5 text-foreground'
          : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100',
      )}
    >
      {text}
    </p>
  )
}

function LinkItemsSection({ items, highlightId }: { items: InboxLinkItem[]; highlightId?: string }) {
  if (items.length === 0) return null
  return (
    <section className="mt-8">
      <SectionLabel>Saved links</SectionLabel>
      <div className="space-y-3">
        {items.map((item) => {
          const reviewPlaces = item.places.filter((place) => place.status === 'inbox')
          const processing = isLinkStillProcessing(item.processingStatus)
          const showReaderMessage = Boolean(
            item.readerMessage &&
            !processing &&
            item.processingStatus !== 'stalled' &&
            item.places.length === 0
          )
          const placeSetPending = isLinkPlaceSetPending(item.processingStatus)
          const statusLine = reviewPlaces.length > 0
            ? `From ${item.platform === 'tiktok' ? 'TikTok' : 'Instagram'} link · ${reviewPlaces.length} ${reviewPlaces.length === 1 ? 'place' : 'places'} ready to review.`
            : processing
              ? item.platform === 'instagram' ? 'Reading Instagram post…' : 'Reading the link and its saved text.'
              : item.processingStatus === 'stalled'
                ? 'Still trying to read this link. It will retry automatically.'
                : item.processingStatus === 'failed'
                  ? 'We could not finish processing this link.'
                  : item.libraryPlaces.length > 0
                    ? `Also linked to ${item.libraryPlaces.length} ${item.libraryPlaces.length === 1 ? 'place' : 'places'} already in your Library: ${item.libraryPlaces.map((place) => place.name).join(', ')}.`
                    : item.places.length > 0
                    ? `Found ${item.places.map((place) => place.name).join(', ')}.`
                    : item.removedPlaceCount > 0
                      ? `${item.removedPlaceCount} ${item.removedPlaceCount === 1 ? 'place was' : 'places were'} removed.`
                    : 'No places found yet.'
          return (
            <article
              key={item.id}
              id={inboxLinkAnchorId(item.id)}
              aria-current={item.id === highlightId ? 'true' : undefined}
              className={cn(
                'scroll-mt-20 scroll-mb-[var(--inbox-dock-clearance)] rounded-2xl border border-border bg-card p-4 md:p-5',
                item.id === highlightId && 'border-primary ring-2 ring-primary/30',
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                    {LINK_KIND_LABEL[item.kind]}
                  </span>
                  <h3 className="mt-2 truncate font-semibold">{item.title || item.placeName || item.author || (showReaderMessage ? item.url : 'Saved social link')}</h3>
                  {item.author && item.title && <p className="mt-0.5 text-sm text-muted-foreground">{item.author}</p>}
                </div>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-10 shrink-0 items-center rounded-lg border border-border px-3 text-sm font-medium text-primary"
                >
                  Open link
                </a>
              </div>
              <p className="mt-3 text-sm text-muted-foreground">{statusLine}</p>
              {reviewPlaces.length > 0 && item.libraryPlaces.length > 0 && (
                <p className="mt-1 text-sm text-muted-foreground">
                  Also linked to {item.libraryPlaces.length} {item.libraryPlaces.length === 1 ? 'place' : 'places'} already in your Library: {item.libraryPlaces.map((place) => place.name).join(', ')}.
                </p>
              )}
              {showReaderMessage && <p className="mt-1 text-sm text-muted-foreground">{item.readerMessage}</p>}
              {showReaderMessage && item.platform === 'instagram' && (
                <InboxLinkCaptionRetry url={item.url} />
              )}
              {(!item.hasHelpfulContext || showReaderMessage) && (
                <p className="mt-1 text-sm text-muted-foreground">{item.platform === 'tiktok' ? 'We read TikTok captions automatically. Add photos from your gallery if they show more places.' : 'We read Instagram captions automatically. Add photos from the post if they show more places.'}</p>
              )}
              {item.contentKind === 'photo' && (
                <TikTokPhotoImportButton
                  sourceId={item.id}
                  status={item.photoImportStatus ?? null}
                  requestedAt={item.photoImportRequestedAt ?? null}
                  sessionId={item.photoImportSessionId ?? null}
                  count={item.photoImportCount}
                  readCompleted={item.photoReadCompleted}
                  readFailed={item.photoReadFailed}
                  readTotal={item.photoReadTotal}
                  removed={item.photoImportRemoved}
                  placeSetPending={placeSetPending}
                />
              )}
              {item.resolutionStatus === 'unresolved' && (
                <p className="mt-1 text-xs text-muted-foreground">This short link could not be expanded, but it is saved.</p>
              )}
              {reviewPlaces[0] && (
                <Link href={`/review?placeId=${encodeURIComponent(reviewPlaces[0].id)}`} className="mt-3 inline-flex min-h-10 items-center text-sm font-semibold text-primary">
                  Review {reviewPlaces[0].name}
                </Link>
              )}
              <InboxLinkControls sourceId={item.id} photoSourceIds={item.photoSourceIds} />
            </article>
          )
        })}
      </div>
    </section>
  )
}

function HomeView({
  model,
  linkItems,
  highlightLinkId,
  shareNotice,
}: {
  model: Extract<InboxScreenModel, { view: 'home' }>
  linkItems: InboxLinkItem[]
  highlightLinkId?: string
  shareNotice?: ShareNotice
}) {
  return (
    <>
      <InstallShareHint />
      <PageTitle title="Inbox" description={model.description} />
      {shareNotice && <ShareNoticeBanner notice={shareNotice} />}
      <div className="mb-4 flex justify-end"><InboxSaveLinkButton /></div>
      {!(model.hero.kind === 'first' && linkItems.length > 0) && <HeroView hero={model.hero} />}
      <LinkItemsSection items={linkItems} highlightId={highlightLinkId} />
      {model.reading && (
        <>
          <SectionLabel>{model.reading.heading}</SectionLabel>
          <article className="overflow-hidden rounded-2xl border border-border bg-card">
            <div className="grid grid-cols-3 gap-3 p-3.5 md:grid-cols-6 md:p-5">
              {model.reading.tiles.map((tile) => (
                <div key={tile.id} className="relative overflow-hidden rounded-xl border border-border">
                  {tile.imageUrl ? (
                    <PrivateImage
                      src={tile.imageUrl}
                      alt={tile.alt}
                      className={cn('aspect-[9/14] w-full object-cover object-top', tile.waiting && 'opacity-50 grayscale')}
                    />
                  ) : (
                    <div className={cn('grid aspect-[9/14] place-items-center bg-muted text-xs text-muted-foreground', tile.waiting && 'opacity-60')}>
                      {tile.alt}
                    </div>
                  )}
                  <span className="absolute inset-x-1.5 bottom-1.5 flex items-center gap-1 rounded-lg bg-white/95 px-1.5 py-1 text-[11px] font-semibold text-neutral-900">
                    {tile.spinning && (
                      <span className="h-3 w-3 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" aria-hidden />
                    )}
                    {tile.label}
                  </span>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t border-border px-3.5 py-2.5 text-sm text-muted-foreground md:px-5">
              <span>{model.reading.footer}</span>
              <Link href={model.reading.showAllHref} className="ml-auto inline-flex items-center gap-1 font-medium text-primary">
                Show all
                <ChevronRight className="h-4 w-4" aria-hidden />
              </Link>
            </div>
          </article>
        </>
      )}
      {model.uploadsHeading && model.uploads.length > 0 && (
        <>
          <SectionLabel>{model.uploadsHeading}</SectionLabel>
          <div className="space-y-3.5">
            {model.uploads.map((card) => (
              <UploadCardView key={card.sessionId} card={card} />
            ))}
          </div>
        </>
      )}
      {model.addedAnotherWay && (
        <article className="mt-6 flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[11.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Added another way</p>
            <p className="mt-0.5 font-semibold">
              {model.addedAnotherWay.count} {model.addedAnotherWay.count === 1 ? 'place' : 'places'}
            </p>
            <p className="text-sm text-muted-foreground">{model.addedAnotherWay.names}</p>
          </div>
          <Link href={model.addedAnotherWay.href} className="inline-flex h-8 items-center rounded-lg border border-border px-2.5 text-xs font-medium">
            Review
          </Link>
        </article>
      )}
      {model.earlierHeading && model.earlier.length > 0 && (
        <>
          <SectionLabel>{model.earlierHeading}</SectionLabel>
          <article className="overflow-hidden rounded-2xl border border-border bg-card">
            {model.earlier.map((line) => (
              <div
                key={line.sessionId}
                className="grid grid-cols-1 items-center gap-3 border-t border-border px-3.5 py-3 first:border-t-0 md:grid-cols-[auto_minmax(0,1fr)_auto] md:px-5"
              >
                <ThumbStrip thumbs={line.thumbs} variant="mini" />
                <p className="text-sm text-muted-foreground">
                  <span className="font-semibold text-foreground">{line.when ? `${line.when} · ` : ''}{pluralScreenshots(line.screenshotCount)}</span>
                  {' · '}
                  {line.summary}
                </p>
                <Link href={line.href} className="text-sm font-medium text-primary">
                  View
                </Link>
              </div>
            ))}
          </article>
        </>
      )}
    </>
  )
}

function DetailView({ model }: { model: Extract<InboxScreenModel, { view: 'detail' }> }) {
  return (
    <>
      <Link href="/inbox" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Inbox
      </Link>
      <PageTitle title={model.title} description={model.subtitle} />
      <InboxUploadDetail chips={model.chips} rows={model.rows} dismissedCount={model.dismissedCount} />
    </>
  )
}

export function InboxScreen({
  model,
  linkItems = [],
  highlightLinkId,
  shareNotice,
}: {
  model: InboxScreenModel
  linkItems?: InboxLinkItem[]
  highlightLinkId?: string
  shareNotice?: ShareNotice
}) {
  const dock = model.dock
  const sub = model.view === 'home' && model.hero.kind === 'review' ? model.hero.sub : undefined
  const [dockHeight, setDockHeight] = useState<number | null>(null)
  const handleDockHeight = useCallback((height: number) => {
    setDockHeight((previous) => (previous === height ? previous : height))
  }, [])
  // Clearance equal to the fixed dock's own height plus the bottom safe-area
  // inset, so the last row and any inline form never sit under the bar.
  const dockClearance = dockHeight !== null && dockHeight > 0 ? `calc(${dockHeight}px + env(safe-area-inset-bottom))` : '6rem'
  return (
    <div
      className="mx-auto max-w-[1080px] pb-[var(--inbox-dock-clearance)] md:pb-8"
      style={{ '--inbox-dock-clearance': dockClearance } as CSSProperties}
    >
      <InboxLiveRefresh active={model.live || linkItems.some((item) => isLinkPlaceSetPending(item.processingStatus))} />
      <ReviewEnterKey href={model.enterHref} />
      {model.view === 'detail' ? <DetailView model={model} /> : <HomeView model={model} linkItems={linkItems} highlightLinkId={highlightLinkId} shareNotice={shareNotice} />}
      <Dock dock={dock} sub={sub} onHeightChange={handleDockHeight} />
    </div>
  )
}
