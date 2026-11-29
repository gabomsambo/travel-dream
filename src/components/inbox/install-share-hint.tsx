'use client'

import { useEffect, useState } from 'react'

export function InstallShareHint() {
  const [installed, setInstalled] = useState(true)

  useEffect(() => {
    const standalone = (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches)
      || Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
    setInstalled(standalone)
  }, [])

  if (installed) return null
  return (
    <p className="mb-4 rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
      Install Tabi Dreams from your browser menu to share TikTok posts straight to your Inbox.
    </p>
  )
}
