'use client'

import { StatusScreen } from '@/components/shell/StatusScreen'
import '../../styles.css'
import '../components/screens/day-landing.css'

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <StatusScreen
          eyebrow="Error"
          title="This page could not be opened."
          message="Something went wrong while loading this page. Try again in a moment."
        >
          <button className="btn primary" type="button" onClick={() => reset()}>
            Tentar novamente
          </button>
        </StatusScreen>
      </body>
    </html>
  )
}
