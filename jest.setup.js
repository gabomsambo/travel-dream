import { TextDecoder, TextEncoder } from 'util'
import '@testing-library/jest-dom'
import dotenv from 'dotenv'
import path from 'path'

// jsdom does not provide the encoding globals. Jest resolves `react-dom/server`
// to the browser build, which constructs a TextEncoder while the module loads.
if (typeof globalThis.TextEncoder !== 'function') {
  globalThis.TextEncoder = TextEncoder
}
if (typeof globalThis.TextDecoder !== 'function') {
  globalThis.TextDecoder = TextDecoder
}

// Test API keys for modules with module-level singletons
process.env.GOOGLE_PLACES_API_KEY = process.env.GOOGLE_PLACES_API_KEY || 'test-api-key';
process.env.GOOGLE_GENERATIVE_AI_API_KEY = process.env.GOOGLE_GENERATIVE_AI_API_KEY || 'test-api-key';

dotenv.config({ path: path.join(process.cwd(), '.env') })

// Mock Next.js router
jest.mock('next/navigation', () => ({
  useRouter() {
    return {
      push: jest.fn(),
      replace: jest.fn(),
      prefetch: jest.fn(),
      back: jest.fn(),
      forward: jest.fn(),
      refresh: jest.fn(),
    }
  },
  useSearchParams() {
    return new URLSearchParams()
  },
  usePathname() {
    return ''
  },
}))

// Mock notify facade (wraps sonner at call sites)
jest.mock('@/lib/notify', () => ({
  NOTIFY_DURATION: {
    success: 4000,
    info: 6000,
    warning: 10000,
    error: 10000,
    persistent: Infinity,
    clipboard: 3000,
  },
  notify: {
    success: jest.fn(),
    error: jest.fn(),
    errorPersistent: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
    loading: jest.fn(),
    dismiss: jest.fn(),
  },
}))

// Mock fetch globally
global.fetch = jest.fn()

// Mock IntersectionObserver
global.IntersectionObserver = jest.fn().mockImplementation((callback) => ({
  observe: jest.fn(),
  unobserve: jest.fn(),
  disconnect: jest.fn(),
}))

// Mock ResizeObserver
global.ResizeObserver = jest.fn().mockImplementation(() => ({
  observe: jest.fn(),
  unobserve: jest.fn(),
  disconnect: jest.fn(),
}))

// Mock window.matchMedia (only in jsdom environment)
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: jest.fn().mockImplementation(query => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  })
}

// Mock crypto.randomUUID
Object.defineProperty(global, 'crypto', {
  value: {
    randomUUID: jest.fn(() => 'test-uuid-1234'),
  },
})

// Mock Next.js Request and Response for API routes
class MockRequest {
  constructor(url, options = {}) {
    this.url = url
    this.method = options.method || 'GET'
    this.headers = new Map(Object.entries(options.headers || {}))
    this.body = options.body
    this.nextUrl = new URL(url)
  }

  async json() {
    return JSON.parse(this.body)
  }
}

class MockResponse {
  constructor(body, options = {}) {
    this.body = body
    this.status = options.status || 200
    this.headers = new Map(Object.entries(options.headers || {}))
    this.ok = this.status >= 200 && this.status < 300
  }

  async json() {
    return typeof this.body === 'string' ? JSON.parse(this.body) : this.body
  }

  async text() {
    return typeof this.body === 'string' ? this.body : JSON.stringify(this.body)
  }

  static json(data, options = {}) {
    return new MockResponse(JSON.stringify(data), {
      status: options.status || 200,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers
      }
    })
  }
}

global.Request = MockRequest
global.Response = MockResponse

// Mock Next.js NextRequest and NextResponse
jest.mock('next/server', () => ({
  NextRequest: MockRequest,
  NextResponse: MockResponse
}))

// Mock next/cache — unstable_cache passes through (test the underlying query
// directly), revalidateTag is a no-op spy. Individual tests can override.
jest.mock('next/cache', () => ({
  unstable_cache: (fn) => fn,
  revalidateTag: jest.fn(),
  revalidatePath: jest.fn(),
}))

// Suppress console warnings in tests
const originalConsoleWarn = console.warn
beforeEach(() => {
  console.warn = jest.fn()
})

afterEach(() => {
  console.warn = originalConsoleWarn
  jest.clearAllMocks()
})