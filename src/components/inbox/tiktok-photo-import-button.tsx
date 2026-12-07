'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { isTikTokPhotoImportStale } from '@/lib/link-import/tiktok-photo-import'
import { useActivityJobs } from '@/components/activity/activity-provider'

export function TikTokPhotoImportButton({
  sourceId,
  sessionId = null,
  status,
  requestedAt = null,
  count = 0,
  readCompleted = 0,
  readFailed = 0,
  readTotal = 0,
  removed = false,
  placeSetPending = false,
}: {
  sourceId: string
  sessionId?: string | null
  status: 'importing' | 'imported' | 'failed' | null
  requestedAt?: string | null
  count?: number
  readCompleted?: number
  readFailed?: number
  readTotal?: number
  removed?: boolean
  placeSetPending?: boolean
}) {
  const router = useRouter()
  const { observeSession, startPhotoImport, dismissActivity } = useActivityJobs()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [imported, setImported] = useState<number | null>(status === 'imported' ? count : null)

  // An import that never recorded an outcome would otherwise disable this
  // button for good; past the route's own staleness window it can be retried.
  const importing = pending || (status === 'importing' && !isTikTokPhotoImportStale(requestedAt, Date.now()))
  // The route records `imported` on the saved link, so a card mounted while the
  // import was already running learns the outcome from its props, not from a
  // local state that only the click that started it would have set.
  useEffect(() => {
    if (status !== 'imported') setImported(null)
  }, [status])
  const importedCount = imported ?? (status === 'imported' ? count : null)
  const settled = readCompleted + readFailed
  const readingPhotos = readTotal > 0 && settled < readTotal

  useEffect(() => {
    if (!importing && !(importedCount !== null && readingPhotos)) return
    const timer = window.setInterval(() => router.refresh(), 4_000)
    return () => window.clearInterval(timer)
  }, [importing, importedCount, readingPhotos, router])

  async function importPhotos() {
    const pendingActivityId = startPhotoImport()
    setPending(true)
    setError(null)
    try {
      const response = await fetch(`/api/inbox/links/${encodeURIComponent(sourceId)}/import-photos`, {
        method: 'POST',
      })
      const payload = await response.json() as { error?: string; imported?: number; sessionId?: string }
      if (!response.ok) throw new Error(payload.error || 'Could not import these photos.')
      setImported(payload.imported ?? 0)
      const activitySessionId = payload.sessionId ?? sessionId
      if (activitySessionId) observeSession(activitySessionId, 'tiktok-photo-import', pendingActivityId)
      else dismissActivity(pendingActivityId)
      router.refresh()
    } catch (cause) {
      dismissActivity(pendingActivityId)
      setError(cause instanceof Error ? cause.message : 'Could not import these photos.')
    } finally {
      setPending(false)
    }
  }

  if (importedCount !== null) {
    if (removed) return <p className="mt-3 text-sm text-muted-foreground">Imported photos removed from your Inbox. Places keep any photos already added to them.</p>
    const total = readTotal || count
    const reading = total > 0 && settled < total
    const progress = reading ? Math.min(settled + 1, total) : total
    return (
      <div className="mt-3 space-y-1 text-sm text-muted-foreground">
        {reading && (
          <p>{`${importedCount} ${importedCount === 1 ? 'photo' : 'photos'} imported and queued to read.`}</p>
        )}
        {reading
          ? <p role="status">Reading photo {progress} of {total}…</p>
          : readFailed > 0
            ? <p role="status">{`${readFailed} ${readFailed === 1 ? 'photo' : 'photos'} could not be read and ${readFailed === 1 ? 'was' : 'were'} not attached to any place.`}</p>
            : <p>Photos read. They are attached to the places found in this TikTok post.</p>}
      </div>
    )
  }

  if (placeSetPending && !importing) {
    return (
      <div className="mt-3">
        <button
          type="button"
          disabled
          className="inline-flex min-h-10 items-center rounded-lg border border-border px-3 text-sm font-semibold text-primary disabled:cursor-wait disabled:opacity-60"
        >
          Still reading this post…
        </button>
      </div>
    )
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={importPhotos}
        disabled={importing}
        className="inline-flex min-h-10 items-center rounded-lg border border-border px-3 text-sm font-semibold text-primary disabled:cursor-wait disabled:opacity-60"
      >
        {importing ? 'Importing photos…' : 'Import photos to find places'}
      </button>
      {error && <p role="status" className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  )
}
