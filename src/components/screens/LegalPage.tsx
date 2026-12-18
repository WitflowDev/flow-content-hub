import Link from 'next/link'
import type { ReactNode } from 'react'
import { ResponsiveImage } from '@/components/media/ResponsiveImage'
import { LOGO_BLACK } from '@/components/shell/Logo'

type LegalPageProps = {
  eyebrow: string
  title: string
  lead: string
  updatedAt: string
  current: 'privacy' | 'terms'
  children: ReactNode
}

export function LegalPage({ eyebrow, title, lead, updatedAt, current, children }: LegalPageProps) {
  return (
    <div className="landing day-landing">
      <a className="skip-link" href="#legal-content">
        Skip to content
      </a>
      <header className="site-header">
        <div className="container header-inner">
          <Link className="brand" href="/" aria-label="Flow Productions home">
            <ResponsiveImage src={LOGO_BLACK} alt="Flow Productions" sizes="125px" priority />
          </Link>
          <div className="legal-header-actions">
            <Link href="/" className="btn btn-outline">
              Back to home
            </Link>
          </div>
        </div>
      </header>

      <main id="legal-content" className="container legal-main">
        <div className="legal-head">
          <span className="eyebrow">
            <i className="eyebrow-dot" /> {eyebrow}
          </span>
          <h1>{title}</h1>
          <p className="legal-lead">{lead}</p>
          <p className="legal-meta">Last updated: {updatedAt}</p>
        </div>
        <article className="legal-card">{children}</article>
      </main>

      <footer className="site-footer">
        <div className="container footer-inner">
          <span>Flow Productions ©. All Rights Reserved.</span>
          <nav className="legal-footer-links" aria-label="Legal navigation">
            <Link href="/privacy" aria-current={current === 'privacy' ? 'page' : undefined}>
              Privacy Policy
            </Link>
            <Link href="/terms" aria-current={current === 'terms' ? 'page' : undefined}>
              Terms of Service
            </Link>
            <Link href="/">Back to home</Link>
          </nav>
        </div>
      </footer>
    </div>
  )
}
