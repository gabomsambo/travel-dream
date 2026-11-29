"use client"

import Link from "next/link"
import { Suspense, useState } from "react"
import { useSearchParams } from "next/navigation"
import { Button } from "@/components/landing/ui/button"

function VerifyEmailForm() {
  const searchParams = useSearchParams()
  const email = searchParams.get('email') ?? ''
  const token = searchParams.get('token') ?? ''
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [verified, setVerified] = useState(false)

  const handleVerify = async () => {
    setLoading(true)
    setMessage('')
    try {
      const response = await fetch('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, token }),
      })
      const result = await response.json()
      if (!response.ok) {
        setMessage(result.error || 'This verification link is invalid or expired.')
      } else {
        setVerified(true)
      }
    } catch {
      setMessage('Something went wrong. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const hasLink = Boolean(email && token)

  return (
    <main className="min-h-screen bg-landing-background flex items-center justify-center p-4">
      <section className="w-full max-w-md bg-white/70 backdrop-blur-xl border border-white/40 shadow-glass rounded-3xl p-8 md:p-10 text-center">
        <Link href="/" className="inline-block text-2xl font-heading font-extrabold text-landing-primary mb-4">
          Tabi Dreams
        </Link>
        <h1 className="text-2xl font-bold text-landing-secondary">Verify your email</h1>
        {verified ? (
          <>
            <p className="text-landing-secondary/80 text-sm mt-3">Your email is verified. You can now log in.</p>
            <Button asChild className="w-full mt-6 bg-landing-accent text-white rounded-xl h-12 font-semibold">
              <Link href="/login?verified=1">Continue to log in</Link>
            </Button>
          </>
        ) : (
          <>
            <p className="text-landing-secondary/80 text-sm mt-3">
              {hasLink ? 'Confirm that you can access this email address to finish creating your account.' : 'This verification link is incomplete.'}
            </p>
            {message && (
              <div className="mt-4 p-3 bg-red-100 border border-red-200 text-red-700 rounded-xl text-sm">
                {message}
              </div>
            )}
            {hasLink && (
              <Button
                type="button"
                onClick={handleVerify}
                disabled={loading}
                className="w-full mt-6 bg-landing-accent text-white rounded-xl h-12 font-semibold disabled:opacity-50"
              >
                {loading ? 'Verifying...' : 'Verify email'}
              </Button>
            )}
            <p className="text-sm text-landing-secondary mt-6">
              Need another link? <Link href="/login" className="font-semibold text-landing-accent hover:underline">Go to log in</Link>.
            </p>
          </>
        )}
      </section>
    </main>
  )
}

export default function VerifyEmailPage() {
  return <Suspense fallback={<main className="min-h-screen bg-landing-background" />}><VerifyEmailForm /></Suspense>
}
