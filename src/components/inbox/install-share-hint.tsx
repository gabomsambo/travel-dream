'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

type Hint = 'hidden' | 'install' | 'ios'

function isAppleMobile(userAgent: string, maxTouchPoints: number): boolean {
  if (/iPad|iPhone|iPod/.test(userAgent)) return true
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1
}

export function InstallShareHint() {
  const [hint, setHint] = useState<Hint>('hidden')

  useEffect(() => {
    const standalone = (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches)
      || Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
    if (standalone) return
    setHint(isAppleMobile(navigator.userAgent, navigator.maxTouchPoints ?? 0) ? 'ios' : 'install')
  }, [])

  if (hint === 'hidden') return null
  return (
    <p className="mb-4 rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
      {hint === 'ios' ? (
        <>
          On iPhone, set up the{' '}
          <Link href="/share-from-phone" className="font-semibold text-primary underline">
            share Shortcut
          </Link>{' '}
          to send TikTok posts straight to your Inbox.
        </>
      ) : (
        'Install Tabi Dreams from your browser menu to share TikTok posts straight to your Inbox.'
      )}
    </p>
  )
}
