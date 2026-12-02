'use client'

import { useId, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/adapters/button'

export function InboxLinkCaptionRetry({ url }: { url: string }) {
  const router = useRouter()
  const fieldId = useId()
  const [caption, setCaption] = useState('')
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const cleanedCaption = caption.trim()
    if (!cleanedCaption) return

    setPending(true)
    setMessage(null)
    setError(null)
    try {
      const response = await fetch('/api/inbox/links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, caption: cleanedCaption }),
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const apiMessage = payload && typeof payload === 'object' && 'message' in payload && typeof payload.message === 'string'
          ? payload.message
          : 'Could not retry this link. Try again.'
        setError(apiMessage)
        return
      }

      setMessage('Caption saved. Reading the post again…')
      setCaption('')
      router.refresh()
    } catch {
      setError('Could not reach Tabi Dreams. Check your connection and try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 scroll-mb-[var(--inbox-dock-clearance)] space-y-2 rounded-xl border border-border bg-background p-3">
      <label htmlFor={fieldId} className="block text-sm font-semibold">
        Add caption to retry
      </label>
      <textarea
        id={fieldId}
        value={caption}
        onChange={(event) => setCaption(event.target.value)}
        maxLength={8_000}
        rows={3}
        required
        placeholder="Paste or type the post caption"
        className="scroll-mb-[var(--inbox-dock-clearance)] min-h-20 w-full resize-y rounded-lg border border-input bg-card px-3 py-2 text-sm outline-none ring-offset-background placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
      />
      <Button type="submit" size="sm" disabled={pending || !caption.trim()} className="scroll-mb-[var(--inbox-dock-clearance)]">
        {pending ? 'Saving caption…' : 'Try again'}
      </Button>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  )
}
