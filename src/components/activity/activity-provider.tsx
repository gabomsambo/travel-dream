'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { toastWithNavigate } from '@/lib/toast-navigate'
import {
  readPersistedJobs,
  toActivityJob,
  writePersistedJobs,
  type ActivityConnectionState,
  type ActivityJob,
  type ActivityJobKind,
} from '@/lib/activity-jobs'
import { anythingLeftInUpload, type UploadLeftoverRows } from '@/lib/upload-sheet'
import {
  computeEta,
  isSessionComplete,
  emptyMassUploadCounts,
  normalizeCounts,
  type EtaTiming,
  type MassUploadStatusPayload,
} from '@/lib/mass-upload/status-view'

const POLL_INTERVAL_MS = 5000
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000
const DISCOVER_LIMIT = 5

interface SessionRow {
  id: string
  status: string
  startedAt?: string
  meta?: { uploadedFiles?: string[]; activityKind?: ActivityJobKind } | null
}

interface ActivityJobsContextValue {
  jobs: ActivityJob[]
  connectionState: ActivityConnectionState
  observeSession: (sessionId: string, kind?: ActivityJobKind, replacingJobId?: string) => void
  startPhotoImport: () => string
  dismissActivity: (jobId: string) => void
  acknowledge: (sessionId: string) => void
}

const ActivityJobsContext = createContext<ActivityJobsContextValue>({
  jobs: [],
  connectionState: 'idle',
  observeSession: () => {},
  startPhotoImport: () => '',
  dismissActivity: () => {},
  acknowledge: () => {},
})

export function useActivityJobs(): ActivityJobsContextValue {
  return useContext(ActivityJobsContext)
}

function isDiscoverableSession(session: SessionRow, nowMs: number): boolean {
  const uploadedFiles = session.meta?.uploadedFiles || []
  if (session.status !== 'active' || uploadedFiles.length === 0) return false
  if (session.startedAt) {
    const ageMs = nowMs - new Date(session.startedAt).getTime()
    if (ageMs > SESSION_MAX_AGE_MS) return false
  }
  return true
}

function completionToast(job: ActivityJob): void {
  const stalled = job.counts.stalled
  const failed = job.counts.failed
  const actionLabel = job.href === '/library' ? 'View library' : 'View results'
  if (job.kind === 'tiktok-photo-import') {
    if (stalled > 0) {
      toastWithNavigate(
        `Photo import finished · ${job.counts.completed} read · ${stalled} still trying.`,
        job.href,
        { type: 'warning', actionLabel },
      )
      return
    }
    if (failed > 0 && job.counts.completed === 0) {
      toastWithNavigate(
        `Photo import finished · ${failed} ${failed === 1 ? 'photo' : 'photos'} failed.`,
        job.href,
        { type: 'error', actionLabel },
      )
      return
    }
    toastWithNavigate(
      `Photo import complete! ${job.counts.completed} of ${job.total} photos read.`,
      job.href,
      { actionLabel },
    )
    return
  }
  if (stalled > 0) {
    toastWithNavigate(
`Processing finished · ${job.counts.completed} processed · ${stalled} still trying.`,
      job.href,
      { type: 'warning', actionLabel }
    )
    return
  }
  if (failed > 0 && job.counts.completed === 0) {
    toastWithNavigate(
      `Processing finished · ${failed} screenshot${failed === 1 ? '' : 's'} failed.`,
      job.href,
      { type: 'error', actionLabel }
    )
    return
  }
  toastWithNavigate(
    `Processing complete! ${job.placesCreated} places found from ${job.counts.completed} screenshots.`,
    job.href,
    { actionLabel }
  )
}

async function readAnythingLeft(sessionId: string): Promise<boolean> {
  try {
    const res = await fetch('/api/inbox/uploads')
    if (!res.ok) return true
    const data = await res.json() as {
      uploads?: Array<{ sessionId: string; rows: UploadLeftoverRows }>
    }
    return anythingLeftInUpload(data.uploads?.find(upload => upload.sessionId === sessionId))
  } catch {
    return true
  }
}

function markSessionCompleted(sessionId: string): void {
  fetch(`/api/upload/sessions?sessionId=${sessionId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'completed' }),
  }).catch(() => {})
}

export function ActivityProvider({ children, ownerUserId }: { children: ReactNode; ownerUserId: string }) {
  const [jobs, setJobs] = useState<ActivityJob[]>([])
  const [connectionState, setConnectionState] = useState<ActivityConnectionState>('idle')
  const jobsRef = useRef<ActivityJob[]>([])
  const sessionIdsRef = useRef<Set<string>>(new Set())
  const sessionKindsRef = useRef<Map<string, ActivityJobKind>>(new Map())
  const etaRef = useRef<Map<string, EtaTiming>>(new Map())
  const announcedRef = useRef<Set<string>>(new Set())
  const pollGenerationRef = useRef<Map<string, number>>(new Map())

  jobsRef.current = jobs

  const commitJobs = useCallback((next: ActivityJob[]) => {
    jobsRef.current = next
    setJobs(next)
    writePersistedJobs(next, ownerUserId)
  }, [ownerUserId])

  const acknowledge = useCallback((sessionId: string) => {
    sessionIdsRef.current.delete(sessionId)
    etaRef.current.delete(sessionId)
    pollGenerationRef.current.delete(sessionId)
    commitJobs(jobsRef.current.filter(job => job.id !== sessionId))
  }, [commitJobs])

  const pollOneRef = useRef<(sessionId: string) => Promise<void>>(async () => {})

  const observeSession = useCallback((
    sessionId: string,
    kind: ActivityJobKind = 'mass-upload',
    replacingJobId?: string,
  ) => {
    if (!sessionId) return
    if (replacingJobId) {
      if (jobsRef.current.some(job => job.id === sessionId)) {
        commitJobs(jobsRef.current.filter(job => job.id !== replacingJobId))
      } else {
        const now = new Date().toISOString()
        let replaced = false
        const next = jobsRef.current.map(job => {
          if (job.id !== replacingJobId) return job
          replaced = true
          return { ...job, id: sessionId, updatedAt: now }
        })
        if (replaced) commitJobs(next)
      }
    }
    sessionKindsRef.current.set(sessionId, kind)
    sessionIdsRef.current.add(sessionId)
    void pollOneRef.current(sessionId)
  }, [commitJobs])

  const startPhotoImport = useCallback(() => {
    const id = `tiktok-photo-import-pending:${Date.now()}:${Math.random().toString(36).slice(2)}`
    const now = new Date().toISOString()
    const job: ActivityJob = {
      id,
      kind: 'tiktok-photo-import',
      phase: 'active',
      summary: 'Importing photos…',
      href: '/inbox',
      counts: emptyMassUploadCounts,
      total: 0,
      placesCreated: 0,
      estimatedMinutesRemaining: null,
      announced: false,
      anythingLeft: true,
      updatedAt: now,
    }
    commitJobs([...jobsRef.current, job])
    return id
  }, [commitJobs])

  const dismissActivity = useCallback((jobId: string) => {
    if (!jobId) return
    commitJobs(jobsRef.current.filter(job => job.id !== jobId))
  }, [commitJobs])

  const applyPayload = useCallback((sessionId: string, data: MassUploadStatusPayload) => {
    const counts = normalizeCounts(data.counts)
    const total = data.total || 0
    const placesCreated = data.placesCreated || 0
    const previous = jobsRef.current.find(job => job.id === sessionId)
    const timing = etaRef.current.get(sessionId) ?? { startMs: null, initialCompleted: 0 }
    const eta = computeEta(counts, total, timing, Date.now())
    etaRef.current.set(sessionId, eta.timing)

    const complete = isSessionComplete(counts, total)
    const alreadyAnnounced = announcedRef.current.has(sessionId) || Boolean(previous?.announced)
    const nextJob = toActivityJob(
      sessionId,
      counts,
      total,
      placesCreated,
      eta.estimatedMinutesRemaining,
      complete ? true : alreadyAnnounced,
      undefined,
      true,
      undefined,
      sessionKindsRef.current.get(sessionId) ?? 'mass-upload',
    )

    const others = jobsRef.current.filter(job => job.id !== sessionId)
    commitJobs([...others, nextJob])

    if (complete) {
      sessionIdsRef.current.delete(sessionId)
      etaRef.current.delete(sessionId)
      if (!alreadyAnnounced) {
        announcedRef.current.add(sessionId)
        const updatedAt = nextJob.updatedAt
        void readAnythingLeft(sessionId).then((left) => {
          markSessionCompleted(sessionId)
          if (!jobsRef.current.some(job => job.id === sessionId)) return
          const announcedJob = toActivityJob(
            sessionId,
            counts,
            total,
            placesCreated,
            null,
            true,
            updatedAt,
            left,
            undefined,
            sessionKindsRef.current.get(sessionId) ?? 'mass-upload',
          )
          commitJobs([...jobsRef.current.filter(job => job.id !== sessionId), announcedJob])
          completionToast(announcedJob)
        })
      }
    }
  }, [commitJobs])

  useEffect(() => {
    jobsRef.current = []
    sessionIdsRef.current.clear()
    sessionKindsRef.current.clear()
    etaRef.current.clear()
    announcedRef.current.clear()
    pollGenerationRef.current.clear()
    setJobs([])
    const persisted = readPersistedJobs(ownerUserId)
    if (persisted.length > 0) {
      for (const job of persisted) {
        if (job.announced) announcedRef.current.add(job.id)
      }
      jobsRef.current = persisted
      setJobs(persisted)
    }

    let stopped = false
    const controller = new AbortController()

    const discover = async () => {
      const res = await fetch(`/api/upload/sessions?status=active&hasUploads=true&limit=${DISCOVER_LIMIT}`, {
        signal: controller.signal,
      })
      if (stopped) return
      if (res.status === 401 || res.status === 403) {
        sessionIdsRef.current.clear()
        throw new Error('Authentication required')
      }
      if (!res.ok) throw new Error(`Session discovery failed: ${res.status}`)
      const data = await res.json() as { status?: string; sessions?: SessionRow[] }
      if (stopped) return
      if (data.status !== 'success' || !data.sessions) return
      const nowMs = Date.now()
      for (const session of data.sessions) {
        if (isDiscoverableSession(session, nowMs) && !announcedRef.current.has(session.id)) {
          sessionKindsRef.current.set(session.id, session.meta?.activityKind ?? 'mass-upload')
          sessionIdsRef.current.add(session.id)
        }
      }
    }

    const pollSession = async (sessionId: string) => {
      const requestGeneration = (pollGenerationRef.current.get(sessionId) ?? 0) + 1
      pollGenerationRef.current.set(sessionId, requestGeneration)
      const res = await fetch(`/api/mass-upload/status?sessionId=${sessionId}`, {
        signal: controller.signal,
      })
      if (stopped || pollGenerationRef.current.get(sessionId) !== requestGeneration) return
      if (res.status === 401 || res.status === 403) {
        sessionIdsRef.current.delete(sessionId)
        return
      }
      if (!res.ok) throw new Error(`Status request failed: ${res.status}`)
      const data = await res.json() as MassUploadStatusPayload & { status?: string; message?: string }
      if (stopped || pollGenerationRef.current.get(sessionId) !== requestGeneration) return
      if (data.status !== 'success') {
        throw new Error(data.message || 'Failed to get status')
      }
      applyPayload(sessionId, data)
    }
    pollOneRef.current = async (sessionId: string) => {
      try {
        await pollSession(sessionId)
      } catch {
        if (!stopped) setConnectionState('paused')
      }
    }

    const tick = async () => {
      try {
        await discover()
        const ids = Array.from(sessionIdsRef.current)
        await Promise.all(ids.map(pollSession))
        if (!stopped) setConnectionState('live')
      } catch {
        if (!stopped) setConnectionState('paused')
      }
    }

    void tick()
    const interval = setInterval(() => { void tick() }, POLL_INTERVAL_MS)
    return () => {
      stopped = true
      controller.abort()
      clearInterval(interval)
    }
  }, [applyPayload, ownerUserId])

  return (
    <ActivityJobsContext.Provider value={{ jobs, connectionState, observeSession, startPhotoImport, dismissActivity, acknowledge }}>
      {children}
    </ActivityJobsContext.Provider>
  )
}
