'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

export function InboxLinkControls({ sourceId, photoSourceIds = [] }: { sourceId: string; photoSourceIds?: string[] }) {
  const router = useRouter()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function remove(ids: string[]) {
    setWorking(true)
    setError(null)
    try {
      for (const id of ids) {
        const response = await fetch(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' })
        if (!response.ok && response.status !== 404) throw new Error('Could not remove this item. Try again.')
      }
      router.refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not remove this item. Try again.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <button
        type="button"
        disabled={working}
        onClick={() => void remove([...photoSourceIds, sourceId])}
        className="min-h-10 text-sm font-medium text-muted-foreground underline underline-offset-2 disabled:opacity-60"
      >
        {photoSourceIds.length > 0 ? 'Remove link and imported photos' : 'Remove link'}
      </button>
      {photoSourceIds.length > 0 && (
        <button
          type="button"
          disabled={working}
          onClick={() => void remove(photoSourceIds)}
          className="min-h-10 text-sm font-medium text-muted-foreground underline underline-offset-2 disabled:opacity-60"
        >
          Remove imported photos
        </button>
      )}
      {error && <p role="status" className="text-sm text-destructive">{error}</p>}
    </div>
  )
}
