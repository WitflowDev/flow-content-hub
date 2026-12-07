'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

const DELAYS_MS = [3000, 5000, 8000, 12000, 18000]
const MAX_POLLS = 24

export const LIBRARY_STILL_PREPARING = 'Your library is still preparing.'
export const LIBRARY_SERVER_ERROR_LIMIT = 3

export function libraryRefreshDecision(attempts: number, hidden: boolean): 'poll' | 'expired' | 'paused' {
  if (hidden) return 'paused'
  if (attempts >= MAX_POLLS) return 'expired'
  return 'poll'
}

export function nextLibraryServerErrors(consecutive: number, status: number): { consecutive: number; giveUp: boolean } {
  if (status !== 500 && status !== 503) return { consecutive: 0, giveUp: false }
  const next = consecutive + 1
  return { consecutive: next, giveUp: next >= LIBRARY_SERVER_ERROR_LIMIT }
}

type StatusResponse = {
  status?: 'ready' | 'preparing' | 'failed'
  version?: number
  error?: string
}

export function LibraryRefresh({ active, version = 0 }: { active: boolean; version?: number }) {
  const router = useRouter()
  const [failedError, setFailedError] = useState('')
  const [retrying, setRetrying] = useState(false)
  const inFlightRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const timerRef = useRef<number | undefined>(undefined)
  const attemptsRef = useRef(0)
  const serverErrorsRef = useRef(0)
  const mountedRef = useRef(true)

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
  }, [])

  const abortInFlight = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    inFlightRef.current = false
  }, [])

  const checkStatus = useCallback(
    async (retry = false): Promise<'done' | 'continue' | 'failed'> => {
      if (inFlightRef.current) return 'continue'
      inFlightRef.current = true
      const controller = new AbortController()
      abortRef.current = controller
      try {
        const url = retry ? '/api/library/status?retry=1' : '/api/library/status'
        const response = await fetch(url, {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) {
          const noted = nextLibraryServerErrors(serverErrorsRef.current, response.status)
          serverErrorsRef.current = noted.consecutive
          if (noted.giveUp) {
            setFailedError('Your library could not be prepared.')
            return 'failed'
          }
          return 'continue'
        }
        serverErrorsRef.current = 0
        const data = (await response.json()) as StatusResponse
        if (!mountedRef.current) return 'done'

        if (data.status === 'failed') {
          setFailedError(data.error || 'Your library could not be prepared.')
          return 'failed'
        }
        if (data.status === 'ready' || (typeof data.version === 'number' && data.version > version)) {
          setFailedError('')
          router.refresh()
          return 'done'
        }
        return 'continue'
      } catch {
        return 'continue'
      } finally {
        if (abortRef.current === controller) abortRef.current = null
        inFlightRef.current = false
      }
    },
    [router, version],
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!active) {
      clearTimer()
      abortInFlight()
      setFailedError('')
      return undefined
    }

    attemptsRef.current = 0
    serverErrorsRef.current = 0
    let stopped = false

    const scheduleNext = () => {
      clearTimer()
      if (stopped) return
      const decision = libraryRefreshDecision(attemptsRef.current, document.hidden)
      if (decision === 'paused') return
      if (decision === 'expired') {
        stopped = true
        setFailedError(LIBRARY_STILL_PREPARING)
        return
      }
      const delay = DELAYS_MS[Math.min(attemptsRef.current, DELAYS_MS.length - 1)] ?? 18000
      timerRef.current = window.setTimeout(async () => {
        if (stopped || document.hidden) return
        attemptsRef.current += 1
        const outcome = await checkStatus(false)
        if (outcome === 'continue' && !stopped) scheduleNext()
        else if (outcome !== 'continue') stopped = true
      }, delay)
    }

    const onVisibility = () => {
      if (document.hidden) {
        clearTimer()
        abortInFlight()
      } else if (!stopped && libraryRefreshDecision(attemptsRef.current, false) === 'expired') {
        stopped = true
        setFailedError(LIBRARY_STILL_PREPARING)
      } else if (!stopped) {
        void checkStatus(false).then((outcome) => {
          if (outcome === 'continue' && !stopped) scheduleNext()
          else if (outcome !== 'continue') stopped = true
        })
      }
    }

    scheduleNext()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stopped = true
      clearTimer()
      abortInFlight()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [active, abortInFlight, checkStatus, clearTimer])

  async function onRetry() {
    if (retrying) return
    setRetrying(true)
    setFailedError('')
    attemptsRef.current = 0
    serverErrorsRef.current = 0
    try {
      const outcome = await checkStatus(true)
      if (outcome === 'continue' && !document.hidden) {
        clearTimer()
        timerRef.current = window.setTimeout(() => {
          void checkStatus(false)
        }, DELAYS_MS[0])
      }
    } finally {
      if (mountedRef.current) setRetrying(false)
    }
  }

  if (failedError) {
    return (
      <div className="collection-empty">
        <p>{failedError}</p>
        <button type="button" className="btn ghost" disabled={retrying} onClick={() => void onRetry()}>
          {retrying ? 'Retrying…' : 'Try again'}
        </button>
      </div>
    )
  }

  if (active) {
    return <p className="collection-empty">Preparing your library…</p>
  }

  return null
}
