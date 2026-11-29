import {
  ACTIVITY_JOBS_STORAGE_KEY,
  activityJobsStorageKey,
  formatActiveSummary,
  formatCompleteSummary,
  formatPhotoImportActiveSummary,
  formatPhotoImportCompleteSummary,
  parsePersistedJobs,
  persistableJobs,
  readPersistedJobs,
  toActivityJob,
  writePersistedJobs,
} from '@/lib/activity-jobs'
import { emptyMassUploadCounts } from '@/lib/mass-upload/status-view'

const finished = {
  ...emptyMassUploadCounts,
  completed: 487,
  failed: 9,
}

const counts = {
  ...finished,
  stalled: 4,
}

describe('activity job copy', () => {
  it('formats an in-flight mass-upload summary with ETA', () => {
    expect(
      formatActiveSummary({
        counts: { ...emptyMassUploadCounts, completed: 183, queued: 300, extracting: 17 },
        total: 500,
        placesCreated: 42,
        estimatedMinutesRemaining: 6,
      })
    ).toBe('Processing 183 of 500 · 42 places found · ~6 min')
  })

  it('names still-trying screenshots in the active summary', () => {
    expect(
      formatActiveSummary({
        counts,
        total: 500,
        placesCreated: 118,
        estimatedMinutesRemaining: null,
      })
    ).toBe('Processing 496 of 500 · 4 still trying · 118 places found')
  })

  it('formats a terminal summary with failed and still-trying counts', () => {
    expect(
      formatCompleteSummary({
        counts,
        placesCreated: 118,
      })
    ).toBe('487 processed · 9 failed · 4 still trying · 118 places found')
  })

  it('omits zero failed/retry buckets on a clean finish', () => {
    expect(
      formatCompleteSummary({
        counts: { ...emptyMassUploadCounts, completed: 500 },
        placesCreated: 1,
      })
    ).toBe('500 processed · 1 place found')
  })

  it('uses photo-specific summaries and keeps photo jobs linked to the Inbox', () => {
    expect(formatPhotoImportActiveSummary({
      counts: { ...emptyMassUploadCounts, completed: 2, queued: 6 },
      total: 8,
    })).toBe('Reading 2 of 8 photos')
    expect(formatPhotoImportCompleteSummary({
      counts: { ...emptyMassUploadCounts, completed: 7, failed: 1 },
      total: 8,
    })).toBe('7 of 8 photos read · 1 failed')
    const job = toActivityJob(
      'session_photos',
      { ...emptyMassUploadCounts, queued: 6, completed: 2 },
      8,
      1,
      null,
      false,
      undefined,
      true,
      undefined,
      'tiktok-photo-import',
    )
    expect(job).toMatchObject({ kind: 'tiktok-photo-import', href: '/inbox' })
  })
})

describe('activity job persistence', () => {
  it('stays in progress while any screenshot is still trying', () => {
    const waiting = toActivityJob('ses_stalled', counts, 500, 118, null, false)
    expect(waiting.phase).toBe('active')
    expect(waiting.summary).toBe('Processing 496 of 500 · 4 still trying · 118 places found')
    expect(persistableJobs([waiting], 'user_a')).toEqual([])
  })

  it('round-trips complete jobs and drops in-flight ones', () => {
    const complete = toActivityJob('ses_done', finished, 496, 118, null, true)
    const active = toActivityJob(
      'ses_live',
      { ...emptyMassUploadCounts, queued: 3, completed: 1 },
      4,
      1,
      2,
      false
    )
    expect(active.phase).toBe('active')
    expect(complete.phase).toBe('complete')

    const stored = persistableJobs([active, complete], 'user_a')
    expect(stored).toHaveLength(1)
    expect(stored[0].id).toBe('ses_done')

    const revived = parsePersistedJobs(JSON.stringify(stored), 'user_a')
    expect(revived).toHaveLength(1)
    expect(revived[0].id).toBe('ses_done')
    expect(revived[0].phase).toBe('complete')
    expect(revived[0].summary).toContain('487 processed')
    expect(revived[0].announced).toBe(true)
  })

  it('keeps announced pre-deploy complete+stalled snapshots complete', () => {
    const stored = [
      {
        id: 'ses_old',
        ownerUserId: 'user_a',
        kind: 'mass-upload',
        counts,
        total: 500,
        placesCreated: 118,
        announced: true,
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ]

    const revived = parsePersistedJobs(JSON.stringify(stored), 'user_a')
    expect(revived).toHaveLength(1)
    expect(revived[0].phase).toBe('complete')
    expect(revived[0].summary).toBe(
      '487 processed · 9 failed · 4 still trying · 118 places found'
    )
    expect(revived[0].announced).toBe(true)
    expect(toActivityJob('ses_old', counts, 500, 118, null, true).phase).toBe('active')
  })

  it('ignores corrupt storage instead of throwing', () => {
    expect(parsePersistedJobs('not-json', 'user_a')).toEqual([])
    expect(parsePersistedJobs(JSON.stringify([{ id: 1 }]), 'user_a')).toEqual([])
  })

  it('does not revive another user\'s persisted jobs', () => {
    const stored = persistableJobs([toActivityJob('ses_done', finished, 496, 118, null, true)], 'user_a')
    expect(parsePersistedJobs(JSON.stringify(stored), 'user_b')).toEqual([])
  })

  it('uses a stable localStorage key', () => {
    expect(ACTIVITY_JOBS_STORAGE_KEY).toBe('td:activity-jobs:v1')
    expect(activityJobsStorageKey('user_a')).toBe('td:activity-jobs:v1:user_a')
  })

  it('keeps each user\'s persisted jobs in an independent namespace', () => {
    window.localStorage.clear()
    const userAJob = toActivityJob('ses_a', finished, 496, 118, null, true)
    const userBJob = toActivityJob('ses_b', finished, 496, 118, null, true)

    writePersistedJobs([userAJob], 'user_a')
    writePersistedJobs([userBJob], 'user_b')

    expect(readPersistedJobs('user_a').map(job => job.id)).toEqual(['ses_a'])
    expect(readPersistedJobs('user_b').map(job => job.id)).toEqual(['ses_b'])
    expect(window.localStorage.getItem(activityJobsStorageKey('user_a'))).toContain('ses_a')
  })
})
