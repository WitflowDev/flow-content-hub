import type { Metadata } from 'next'
import Link from 'next/link'
import { StatusScreen } from '@/components/shell/StatusScreen'

export const metadata: Metadata = {
  title: 'Page not found — Flow Content Hub',
  robots: { index: false, follow: false },
}

export default function NotFound() {
  return (
    <StatusScreen
      eyebrow="404"
      title="This page is not available."
      message="The address may be wrong, or the page may have moved."
    >
      <Link className="btn primary" href="/home">
        Go to the library
      </Link>
      <Link className="btn ghost" href="/login">
        Sign in
      </Link>
    </StatusScreen>
  )
}
