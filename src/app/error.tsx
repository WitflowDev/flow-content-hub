'use client'

import { StatusScreen } from '@/components/shell/StatusScreen'

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <StatusScreen
      eyebrow="Error"
      title="This page could not be opened."
      message="Something went wrong while loading this page. Try again in a moment."
    >
      <button className="btn primary" type="button" onClick={() => reset()}>
        Tentar novamente
      </button>
    </StatusScreen>
  )
}
