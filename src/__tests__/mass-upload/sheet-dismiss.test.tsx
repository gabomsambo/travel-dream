import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { upload } from '@vercel/blob/client'
import { MassUploadSheet } from '@/components/mass-upload/mass-upload-page'
import { resetUnstartedUploadsForTests } from '@/lib/unstarted-upload'

const mockPush = jest.fn()
const mockRefresh = jest.fn()
const mockObserveSession = jest.fn()

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: jest.fn(),
    prefetch: jest.fn(),
    back: jest.fn(),
    forward: jest.fn(),
    refresh: mockRefresh,
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '',
}))

jest.mock('@/components/activity/activity-provider', () => ({
  useActivityJobs: () => ({
    jobs: [],
    connectionState: 'idle',
    observeSession: mockObserveSession,
    acknowledge: jest.fn(),
  }),
}))

jest.mock('@vercel/blob/client', () => ({ upload: jest.fn() }))
jest.mock('@/lib/blob-upload-client', () => ({
  prefixUserBlobPathname: jest.fn(async (pathname: string) => `u/${'a'.repeat(64)}/${pathname}`),
}))

const fetchMock = global.fetch as jest.Mock
const uploadMock = upload as jest.Mock

function callsTo(url: string, method: string) {
  return fetchMock.mock.calls.filter((call) => call[0] === url && (call[1]?.method ?? 'GET') === method)
}

function shot(): File {
  return new File(['pixels'], 'coast.jpg', { type: 'image/jpeg' })
}

describe('upload sheet dismiss', () => {
  beforeAll(() => {
    if (typeof URL.createObjectURL !== 'function') {
      URL.createObjectURL = jest.fn(() => 'blob:preview')
    }
    if (typeof URL.revokeObjectURL !== 'function') {
      URL.revokeObjectURL = jest.fn()
    }
  })

  beforeEach(() => {
    fetchMock.mockReset()
    uploadMock.mockReset()
    mockPush.mockReset()
    mockRefresh.mockReset()
    mockObserveSession.mockReset()
    resetUnstartedUploadsForTests()
    uploadMock.mockResolvedValue({
      url: 'https://teststore.public.blob.vercel-storage.com/coast.jpg',
    })
  })

  it('accepts a TikTok WebP photo and shows the download hint', async () => {
    const webp = new File(['pixels'], 'tiktok-photo.webp', { type: 'image/webp' })
    const registerBodies: Array<{ originalName?: string; mimeType?: string }> = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_webp' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        registerBodies.push(JSON.parse(String(init?.body)))
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', sourceId: 'src_webp' }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })
    uploadMock.mockResolvedValue({
      url: 'https://teststore.public.blob.vercel-storage.com/tiktok-photo.webp',
    })

    render(<MassUploadSheet open onOpenChange={jest.fn()} initialFiles={[webp]} />)

    expect(screen.getByText(/long-press a photo post/i)).toBeInTheDocument()
    await waitFor(() => expect(registerBodies).toHaveLength(1))
    expect(uploadMock).toHaveBeenCalledWith(
      expect.stringMatching(/^u\/a{64}\/screenshots\/ses_webp\/.*\.webp$/),
      webp,
      expect.anything(),
    )
    expect(registerBodies[0]).toMatchObject({
      originalName: 'tiktok-photo.webp',
      mimeType: 'image/webp',
    })
    expect(registerBodies).toHaveLength(1)
  })

  it('aborts registration and cancels uploaded screenshots when closed before Start', async () => {
    const order: string[] = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_abandon' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { blobUrl?: string; sessionId?: string }
        if (init?.signal) {
          order.push('register')
          return new Promise((_resolve, reject) => {
            const fail = () => {
              order.push('register-abort')
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
            }
            if (init.signal?.aborted) {
              fail()
              return
            }
            init.signal?.addEventListener('abort', fail, { once: true })
          })
        }
        order.push('register-closed')
        expect(body).toMatchObject({
          sessionId: 'ses_abandon',
          blobUrl: 'https://teststore.public.blob.vercel-storage.com/coast.jpg',
          originalName: 'coast.jpg',
        })
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ status: 'error', message: 'Upload session was closed' }),
        })
      }
      if (url === '/api/mass-upload/cancel' && method === 'POST') {
        order.push('cancel')
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', cancelled: 1 }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const files = [shot()]
    const onOpenChange = jest.fn()
    const { rerender } = render(
      <MassUploadSheet open onOpenChange={onOpenChange} initialFiles={files} />,
    )
    await waitFor(() => expect(order).toContain('register'))

    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    rerender(<MassUploadSheet open={false} onOpenChange={onOpenChange} initialFiles={files} />)

    await waitFor(() => expect(order).toEqual(['register', 'cancel', 'register-abort', 'register-closed']))
    const cancel = callsTo('/api/mass-upload/cancel', 'POST')
    expect(JSON.parse(String(cancel[0][1].body))).toEqual({ sessionId: 'ses_abandon' })
    expect(callsTo('/api/mass-upload/start', 'POST')).toHaveLength(0)
  })

  it('registers a blob that finished uploading as the sheet closed', async () => {
    const blobUrl = 'https://teststore.public.blob.vercel-storage.com/late.jpg'
    let finishUpload: (value: { url: string }) => void = () => {}
    uploadMock.mockImplementation(() => new Promise((resolve) => {
      finishUpload = resolve
    }))
    const order: string[] = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_late' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        order.push('register')
        const body = JSON.parse(String(init?.body)) as { blobUrl?: string; sessionId?: string }
        expect(init?.signal).toBeUndefined()
        expect(body).toMatchObject({ sessionId: 'ses_late', blobUrl })
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ status: 'error' }),
        })
      }
      if (url === '/api/mass-upload/cancel' && method === 'POST') {
        order.push('cancel')
        return Promise.resolve({ ok: true, json: async () => ({ status: 'success', cancelled: 0 }) })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const onOpenChange = jest.fn()
    const { rerender } = render(
      <MassUploadSheet open onOpenChange={onOpenChange} initialFiles={[shot()]} />,
    )
    await waitFor(() => expect(uploadMock).toHaveBeenCalled())
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }))
    rerender(<MassUploadSheet open={false} onOpenChange={onOpenChange} initialFiles={[shot()]} />)
    finishUpload({ url: blobUrl })

    await waitFor(() => expect(order).toEqual(['cancel', 'register']))
    expect(callsTo('/api/mass-upload/start', 'POST')).toHaveLength(0)
  })

  it('keeps a failed hand-over visible after close so leave can retry', async () => {
    const blobUrl = 'https://teststore.public.blob.vercel-storage.com/retry.jpg'
    let finishUpload: (value: { url: string }) => void = () => {}
    let registerAttempts = 0
    uploadMock.mockImplementation(() => new Promise((resolve) => {
      finishUpload = resolve
    }))
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_handover_fail' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        registerAttempts += 1
        if (registerAttempts === 1) {
          return Promise.resolve({
            ok: false,
            status: 500,
            json: async () => ({ status: 'error' }),
          })
        }
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ status: 'error' }),
        })
      }
      if (url === '/api/mass-upload/cancel' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', cancelled: 0 }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const onOpenChange = jest.fn()
    const { rerender } = render(
      <MassUploadSheet open onOpenChange={onOpenChange} initialFiles={[shot()]} />,
    )
    await waitFor(() => expect(uploadMock).toHaveBeenCalled())
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }))
    rerender(<MassUploadSheet open={false} onOpenChange={onOpenChange} initialFiles={[shot()]} />)
    await act(async () => {
      finishUpload({ url: blobUrl })
    })
    await waitFor(() => expect(registerAttempts).toBe(1))

    window.dispatchEvent(new Event('pagehide'))
    await waitFor(() => expect(registerAttempts).toBe(2))
    expect(
      callsTo('/api/mass-upload/register', 'POST').filter((call) => call[1]?.keepalive),
    ).toHaveLength(1)
  })

  it('does not register abandoned blobs when cancel fails', async () => {
    const order: string[] = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_cancel_failed' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        if (init?.signal) {
          order.push('register')
          return new Promise((_resolve, reject) => {
            const fail = () => {
              order.push('register-abort')
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
            }
            if (init.signal?.aborted) {
              fail()
              return
            }
            init.signal?.addEventListener('abort', fail, { once: true })
          })
        }
        order.push('register-closed')
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ status: 'error' }),
        })
      }
      if (url === '/api/mass-upload/cancel' && method === 'POST') {
        order.push('cancel')
        return Promise.resolve({
          ok: false,
          status: 500,
          json: async () => ({ status: 'error', message: 'Cancel failed' }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const files = [shot()]
    const onOpenChange = jest.fn()
    const { rerender } = render(
      <MassUploadSheet open onOpenChange={onOpenChange} initialFiles={files} />,
    )
    await waitFor(() => expect(order).toContain('register'))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }))
    rerender(<MassUploadSheet open={false} onOpenChange={onOpenChange} initialFiles={files} />)

    await waitFor(() => expect(order).toEqual(['register', 'cancel', 'register-abort']))
    expect(order).not.toContain('register-closed')
    expect(
      callsTo('/api/mass-upload/register', 'POST').filter((call) => !call[1]?.signal),
    ).toHaveLength(0)
  })

  it('retries cancel on pagehide after a failed close when every screenshot already registered', async () => {
    let cancelAttempts = 0
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_empty_failed_cancel' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', sourceId: 'src_empty' }),
        })
      }
      if (url === '/api/mass-upload/cancel' && method === 'POST') {
        cancelAttempts += 1
        if (cancelAttempts === 1) {
          return Promise.resolve({
            ok: false,
            status: 500,
            json: async () => ({ status: 'error', message: 'Cancel failed' }),
          })
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', cancelled: 1 }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const files = [shot()]
    const onOpenChange = jest.fn()
    const { rerender } = render(
      <MassUploadSheet open onOpenChange={onOpenChange} initialFiles={files} />,
    )
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Continue to Review' }))
    expect(screen.getByRole('button', { name: /Start Processing/ })).toBeInTheDocument()
    expect(callsTo('/api/mass-upload/register', 'POST').length).toBeGreaterThan(0)

    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }))
    rerender(<MassUploadSheet open={false} onOpenChange={onOpenChange} initialFiles={files} />)
    await waitFor(() => expect(cancelAttempts).toBe(1))
    const registersAfterClose = callsTo('/api/mass-upload/register', 'POST').length

    window.dispatchEvent(new Event('pagehide'))
    await waitFor(() => expect(cancelAttempts).toBe(2))
    expect(callsTo('/api/mass-upload/register', 'POST')).toHaveLength(registersAfterClose)
  })

  it('leaves the session alone after Start has queued it', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_started' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', sourceId: 'src_started' }),
        })
      }
      if (url === '/api/mass-upload/start' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', queued: 1 }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const files = [shot()]
    const onOpenChange = jest.fn()
    const { rerender } = render(
      <MassUploadSheet open onOpenChange={onOpenChange} initialFiles={files} />,
    )
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Continue to Review' }))
    await user.click(screen.getByRole('button', { name: /Start Processing/ }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))

    rerender(<MassUploadSheet open={false} onOpenChange={onOpenChange} initialFiles={files} />)
    await waitFor(() => expect(callsTo('/api/mass-upload/start', 'POST')).toHaveLength(1))
    expect(callsTo('/api/mass-upload/cancel', 'POST')).toHaveLength(0)
    expect(mockObserveSession).toHaveBeenCalledWith('ses_started')
    expect(mockPush).toHaveBeenCalledWith('/inbox')
    expect(mockRefresh).toHaveBeenCalled()
  })

  it('registers pending blobs into the open session after Start without cancelling', async () => {
    const okUrl = 'https://teststore.public.blob.vercel-storage.com/ok.jpg'
    const pendingUrl = 'https://teststore.public.blob.vercel-storage.com/pending.jpg'
    uploadMock.mockImplementation(async (_filename: string, body: File) => ({
      url: body.name === 'pending.jpg' ? pendingUrl : okUrl,
    }))
    let started = false
    const registerCalls: Array<{ blobUrl: string; afterStart: boolean; keepalive: boolean }> = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_pending_start' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        const parsed = JSON.parse(String(init?.body)) as { blobUrl?: string }
        const blobUrl = parsed.blobUrl ?? ''
        registerCalls.push({
          blobUrl,
          afterStart: started,
          keepalive: init?.keepalive === true,
        })
        if (blobUrl === pendingUrl) {
          if (!started) {
            return Promise.resolve({
              ok: false,
              status: 500,
              json: async () => ({ status: 'error' }),
            })
          }
          return Promise.resolve({
            ok: true,
            json: async () => ({ status: 'success', sourceId: 'src_pending' }),
          })
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', sourceId: 'src_ok' }),
        })
      }
      if (url === '/api/mass-upload/start' && method === 'POST') {
        started = true
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', queued: 1 }),
        })
      }
      if (url === '/api/mass-upload/cancel' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', cancelled: 0 }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const files = [
      new File(['ok'], 'ok.jpg', { type: 'image/jpeg' }),
      new File(['pending'], 'pending.jpg', { type: 'image/jpeg' }),
    ]
    const onOpenChange = jest.fn()
    const { rerender } = render(
      <MassUploadSheet open onOpenChange={onOpenChange} initialFiles={files} />,
    )
    const user = userEvent.setup()
    await waitFor(() => {
      expect(registerCalls.some((call) => call.blobUrl === okUrl)).toBe(true)
      expect(
        registerCalls.some((call) => call.blobUrl === pendingUrl && !call.afterStart),
      ).toBe(true)
    })
    await user.click(await screen.findByRole('button', { name: 'Continue to Review' }))
    await user.click(screen.getByRole('button', { name: /Start Processing/ }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))

    rerender(
      <MassUploadSheet open={false} onOpenChange={onOpenChange} initialFiles={files} />,
    )
    await waitFor(() => {
      expect(
        registerCalls.some(
          (call) => call.blobUrl === pendingUrl && call.afterStart && call.keepalive,
        ),
      ).toBe(true)
    })
    // Register itself queues late rows into a started session — no second start hop.
    expect(callsTo('/api/mass-upload/start', 'POST')).toHaveLength(1)
    expect(callsTo('/api/mass-upload/cancel', 'POST')).toHaveLength(0)
    expect(mockObserveSession).toHaveBeenCalledWith('ses_pending_start')
  })

  it('leaves a queued session and the sheet opened after that Start began', async () => {
    let finishStart: () => void = () => {}
    let sessions = 0
    const order: string[] = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        sessions += 1
        const id = sessions === 1 ? 'ses_first' : 'ses_second'
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', sourceId: 'src_started' }),
        })
      }
      if (url === '/api/mass-upload/start' && method === 'POST') {
        return new Promise((resolve) => {
          finishStart = () => resolve({
            ok: true,
            json: async () => {
              order.push('start-ok')
              return { status: 'success', queued: 1 }
            },
          })
        })
      }
      if (url === '/api/mass-upload/cancel' && method === 'POST') {
        order.push('cancel')
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', cancelled: 0 }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const files = [shot()]
    const onOpenChange = jest.fn()
    const { rerender } = render(
      <MassUploadSheet open onOpenChange={onOpenChange} initialFiles={files} />,
    )
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Continue to Review' }))
    await user.click(screen.getByRole('button', { name: /Start Processing/ }))
    await waitFor(() => expect(callsTo('/api/mass-upload/start', 'POST')).toHaveLength(1))

    await user.click(screen.getByRole('button', { name: 'Close' }))
    onOpenChange.mockClear()
    rerender(<MassUploadSheet open={false} onOpenChange={onOpenChange} initialFiles={files} />)
    rerender(<MassUploadSheet open onOpenChange={onOpenChange} />)
    await waitFor(() => expect(callsTo('/api/upload/sessions', 'POST')).toHaveLength(2))
    expect(await screen.findByRole('heading', { name: 'Add to Inbox' })).toBeInTheDocument()

    await act(async () => {
      finishStart()
    })
    await waitFor(() => expect(order).toContain('start-ok'))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(mockObserveSession).toHaveBeenCalledWith('ses_first')
    expect(mockPush).toHaveBeenCalledWith('/inbox')
    expect(mockRefresh).toHaveBeenCalled()
    expect(callsTo('/api/mass-upload/cancel', 'POST')).toHaveLength(0)
    expect(screen.getByRole('heading', { name: 'Add to Inbox' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Close' }))
    rerender(<MassUploadSheet open={false} onOpenChange={onOpenChange} />)
    await waitFor(() => expect(callsTo('/api/mass-upload/cancel', 'POST')).toHaveLength(1))
    expect(JSON.parse(String(callsTo('/api/mass-upload/cancel', 'POST')[0][1].body))).toEqual({
      sessionId: 'ses_second',
    })
    expect(JSON.parse(String(callsTo('/api/mass-upload/start', 'POST')[0][1].body))).toEqual({
      sessionId: 'ses_first',
    })
  })

  it('opens the Inbox when Start finishes after the sheet closed', async () => {
    let finishStart: () => void = () => {}
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_closed' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', sourceId: 'src_closed' }),
        })
      }
      if (url === '/api/mass-upload/start' && method === 'POST') {
        return new Promise((resolve) => {
          finishStart = () => resolve({
            ok: true,
            json: async () => ({ status: 'success', queued: 1 }),
          })
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const onOpenChange = jest.fn()
    const { rerender } = render(
      <MassUploadSheet open onOpenChange={onOpenChange} initialFiles={[shot()]} />,
    )
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Continue to Review' }))
    await user.click(screen.getByRole('button', { name: /Start Processing/ }))
    await waitFor(() => expect(callsTo('/api/mass-upload/start', 'POST')).toHaveLength(1))

    await user.click(screen.getByRole('button', { name: 'Close' }))
    onOpenChange.mockClear()
    rerender(<MassUploadSheet open={false} onOpenChange={onOpenChange} initialFiles={[shot()]} />)

    await act(async () => {
      finishStart()
    })

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/inbox'))
    expect(mockRefresh).toHaveBeenCalled()
    expect(mockObserveSession).toHaveBeenCalledWith('ses_closed')
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(callsTo('/api/mass-upload/cancel', 'POST')).toHaveLength(0)
  })

  it('cancels an open sheet when it unmounts', async () => {
    const order: string[] = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_unmount' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        if (init?.signal) {
          order.push('register')
          return new Promise((_resolve, reject) => {
            const fail = () => {
              order.push('register-abort')
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
            }
            if (init.signal?.aborted) {
              fail()
              return
            }
            init.signal?.addEventListener('abort', fail, { once: true })
          })
        }
        order.push('register-closed')
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ status: 'error' }),
        })
      }
      if (url === '/api/mass-upload/cancel' && method === 'POST') {
        order.push('cancel')
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', cancelled: 1 }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const { unmount } = render(
      <MassUploadSheet open onOpenChange={jest.fn()} initialFiles={[shot()]} />,
    )
    await waitFor(() => expect(order).toContain('register'))
    unmount()

    await waitFor(() => expect(order).toEqual(['register', 'cancel', 'register-abort', 'register-closed']))
    expect(JSON.parse(String(callsTo('/api/mass-upload/cancel', 'POST')[0][1].body))).toEqual({
      sessionId: 'ses_unmount',
    })
    expect(callsTo('/api/mass-upload/cancel', 'POST')).toHaveLength(1)
  })

  it('does not cancel a closed sheet again when it unmounts', async () => {
    const order: string[] = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === '/api/upload/sessions' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', session: { id: 'ses_once' } }),
        })
      }
      if (url === '/api/mass-upload/register' && method === 'POST') {
        if (init?.signal) {
          order.push('register')
          return new Promise((_resolve, reject) => {
            const fail = () => {
              order.push('register-abort')
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
            }
            if (init.signal?.aborted) {
              fail()
              return
            }
            init.signal?.addEventListener('abort', fail, { once: true })
          })
        }
        order.push('register-closed')
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ status: 'error' }),
        })
      }
      if (url === '/api/mass-upload/cancel' && method === 'POST') {
        order.push('cancel')
        return Promise.resolve({
          ok: true,
          json: async () => ({ status: 'success', cancelled: 1 }),
        })
      }
      return Promise.resolve({ ok: true, json: async () => ({ status: 'success' }) })
    })

    const { rerender, unmount } = render(
      <MassUploadSheet open onOpenChange={jest.fn()} initialFiles={[shot()]} />,
    )
    await waitFor(() => expect(order).toContain('register'))
    rerender(<MassUploadSheet open={false} onOpenChange={jest.fn()} initialFiles={[shot()]} />)
    await waitFor(() => expect(order).toEqual(['register', 'cancel', 'register-abort', 'register-closed']))

    unmount()
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(order).toEqual(['register', 'cancel', 'register-abort', 'register-closed'])
    expect(callsTo('/api/mass-upload/cancel', 'POST')).toHaveLength(1)
  })
})
