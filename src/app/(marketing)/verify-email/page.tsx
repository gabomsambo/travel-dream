"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { signIn } from "next-auth/react"
import { Button } from "@/components/landing/ui/button"

interface VerificationLink {
  email: string
  token: string
}

/**
 * The mailed link carries email and token in the URL fragment, which never
 * reaches a server log. Read it once, then drop it from the address bar so it
 * does not linger in history.
 */
function readLinkFromFragment(): VerificationLink | null {
  const params = new URLSearchParams(window.location.hash.slice(1))
  const email = params.get("email") ?? ""
  const token = params.get("token") ?? ""
  if (window.location.hash) {
    window.history.replaceState(null, "", window.location.pathname)
  }
  return email && token ? { email, token } : null
}

export default function VerifyEmailPage() {
  const router = useRouter()
  const [link, setLink] = useState<VerificationLink | null>(null)
  const [ready, setReady] = useState(false)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState("")
  const [verified, setVerified] = useState(false)

  useEffect(() => {
    setLink(readLinkFromFragment())
    setReady(true)
  }, [])

  const handleVerify = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!link) return
    const password = new FormData(e.currentTarget).get("password") as string
    setLoading(true)
    setMessage("")
    try {
      const response = await fetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: link.email, token: link.token, password }),
      })
      const result = await response.json()
      if (!response.ok) {
        setMessage(result.error || "This verification link is invalid or expired.")
        setLoading(false)
        return
      }

      setVerified(true)
      const signInResult = await signIn("credentials", { email: link.email, password, redirect: false })
      if (signInResult?.ok && !signInResult.error) {
        router.push("/inbox")
        return
      }
      setLoading(false)
    } catch {
      setMessage("Something went wrong. Please try again.")
      setLoading(false)
    }
  }

  return (
    <main className="min-h-screen bg-landing-background flex items-center justify-center p-4">
      <section className="w-full max-w-md bg-white/70 backdrop-blur-xl border border-white/40 shadow-glass rounded-3xl p-8 md:p-10 text-center">
        <Link href="/" className="inline-block text-2xl font-heading font-extrabold text-landing-primary mb-4">
          Tabi Dreams
        </Link>
        <h1 className="text-2xl font-bold text-landing-secondary">Verify your email</h1>
        {verified ? (
          <>
            <p className="text-landing-secondary/80 text-sm mt-3">
              {loading ? "Your email is verified. Signing you in..." : "Your email is verified. You can now log in."}
            </p>
            {!loading && (
              <Button asChild className="w-full mt-6 bg-landing-accent text-white rounded-xl h-12 font-semibold">
                <Link href="/login?verified=1">Continue to log in</Link>
              </Button>
            )}
          </>
        ) : !ready ? null : link ? (
          <form className="mt-3 space-y-4 text-left" onSubmit={handleVerify}>
            <p className="text-landing-secondary/80 text-sm text-center">
              Enter the password you chose when signing up as <span className="font-semibold">{link.email}</span> to
              confirm this address and log in.
            </p>
            {message && (
              <div className="p-3 bg-red-100 border border-red-200 text-red-700 rounded-xl text-sm">
                {message}
              </div>
            )}
            <div className="space-y-2">
              <label htmlFor="password" className="text-sm font-medium text-landing-secondary ml-1">Password</label>
              <input
                id="password"
                name="password"
                type="password"
                required
                maxLength={128}
                autoComplete="current-password"
                className="w-full px-4 py-3 rounded-xl bg-white/50 border border-white/60 focus:outline-none focus:ring-2 focus:ring-landing-accent/50 focus:bg-white transition-all text-landing-primary"
              />
            </div>
            <Button
              type="submit"
              disabled={loading}
              className="w-full bg-landing-accent text-white rounded-xl h-12 font-semibold disabled:opacity-50"
            >
              {loading ? "Verifying..." : "Confirm email and log in"}
            </Button>
          </form>
        ) : (
          <p className="text-landing-secondary/80 text-sm mt-3">This verification link is incomplete.</p>
        )}
        {!verified && ready && (
          <p className="text-sm text-landing-secondary mt-6">
            Need another link? <Link href="/login" className="font-semibold text-landing-accent hover:underline">Go to log in</Link>.
          </p>
        )}
      </section>
    </main>
  )
}
