import type { ReactNode } from 'react'
import { ResponsiveImage } from '@/components/media/ResponsiveImage'
import { LOGO_BLACK } from '@/components/shell/Logo'

export function StatusScreen({
  eyebrow,
  title,
  message,
  children,
}: {
  eyebrow: string
  title: string
  message: string
  children: ReactNode
}) {
  return (
    <div className="landing day-landing">
      <main className="container legal-main">
        <div className="legal-head">
          <ResponsiveImage src={LOGO_BLACK} alt="Flow Productions" sizes="148px" priority />
          <span className="eyebrow">{eyebrow}</span>
          <h1>{title}</h1>
          <p className="legal-lead">{message}</p>
          <div className="head-actions">{children}</div>
        </div>
      </main>
    </div>
  )
}
