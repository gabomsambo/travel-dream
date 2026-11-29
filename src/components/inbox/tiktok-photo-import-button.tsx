'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { isTikTokPhotoImportStale } from '@/lib/link-import/tiktok-photo-import'

export function TikTokPhotoImportButton({
  sourceId,
  status,
  requestedAt = null,
  count = 0,
  readCompleted = 0,
  readTotal = 0,
  removed = false,
}: {
  sourceId: string
  status: 'importing' | 'imported' | 'failed' | null
  requestedAt?: string | null
  count?: number
  readCompleted?: number
  readTotal?: number
  removed?: boolean
}) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [imported, setImported] = useState<number | null>(status === 'imported' ? count : null)

  useEffect(() => {
    if (imported === null || readTotal === 0 || readCompleted >= readTotal) return
    const timer = window.setInterval(() => router.refresh(), 4_000)
    return () => window.clearInterval(timer)
  }, [imported, readCompleted, readTotal, router])

  async function importPhotos() {
    setPending(true)
    setError(null)
    try {
      const response = await fetch(`/api/inbox/links/${encodeURIComponent(sourceId)}/import-photos`, {
        method: 'POST',
      })
      const payload = await response.json() as { error?: string; imported?: number }
      if (!response.ok) throw new Error(payload.error || 'Could not import these photos.')
      setImported(payload.imported ?? 0)
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not import these photos.')
    } finally {
      setPending(false)
    }
  }

  // An import that never recorded an outcome would otherwise disable this
  // button for good; past the route's own staleness window it can be retried.
  const importing = pending || (status === 'importing' && !isTikTokPhotoImportStale(requestedAt, Date.now()))

  if (imported !== null) {
    if (removed) return <p className="mt-3 text-sm text-muted-foreground">Imported photos removed.</p>
    const total = readTotal || count
    const reading = total > 0 && readCompleted < total
    const progress = reading ? Math.min(readCompleted + 1, total) : total
    return (
      <div className="mt-3 space-y-1 text-sm text-muted-foreground">
        <p>{`${imported} ${imported === 1 ? 'photo' : 'photos'} imported and queued to read.`}</p>
        {reading
          ? <p role="status">Reading photo {progress} of {total}…</p>
          : <p>Photos read. They are attached to the places found in this TikTok post.</p>}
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
