'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import type { MediaItem } from '@/data/types'
import { useLibrary } from '@/state/Catalog'
import { useSession } from '@/state/Session'

const warmed = new Set<string>()
const MAX_WARMED_URLS = 200
const LIGHT_CONCURRENCY = 2
const START_DELAY_MS = 1500
const MAX_PREFETCH_THUMBS = 8
const MAX_PREFETCH_PREVIEWS = 2

let activeAccountId = ''

type NetworkInformation = {
  saveData?: boolean
  effectiveType?: string
}

type Job = {
  kind: 'image'
  url: string
  heavy: boolean
}

function recordWarmedUrl(url: string) {
  if (warmed.has(url)) return
  if (warmed.size >= MAX_WARMED_URLS) {
    const oldest = warmed.values().next().value
    if (oldest !== undefined) warmed.delete(oldest)
  }
  warmed.add(url)
}

export function markThumbLoaded(url: string) {
  if (url) recordWarmedUrl(url)
}

function isGalleryRoute(pathname: string): boolean {
  return pathname.startsWith('/content') || pathname.startsWith('/collection/')
}

export function LibraryPrefetch() {
  const { media } = useLibrary()
  const { id: accountId } = useSession()
  const pathname = usePathname()
  const gallery = isGalleryRoute(pathname)
  const sources = gallery ? queueSignature(media) : ''

  useEffect(() => {
    if (accountId !== activeAccountId) {
      warmed.clear()
      activeAccountId = accountId
    }
  }, [accountId])

  useEffect(() => {
    if (!gallery || shouldSkip() || sources.length === 0) return
    const pending = sources
      .split('\n')
      .map(parseJob)
      .filter((job): job is Job => job !== null && !warmed.has(job.url))
    if (pending.length === 0) return

    let stopped = false
    let cancelWait = () => {}
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void pump()
    }, START_DELAY_MS)

    async function pump() {
      while (!stopped && pending.length > 0) {
        if (document.hidden) await waitUntilVisible()
        if (stopped) return
        await Promise.all(takeBatch(pending).map((job) => warm(job, controller.signal)))
      }
    }

    function waitUntilVisible(): Promise<void> {
      if (!document.hidden) return Promise.resolve()
      return new Promise((resolve) => {
        const finish = () => {
          document.removeEventListener('visibilitychange', finish)
          resolve()
        }
        cancelWait = finish
        document.addEventListener('visibilitychange', finish)
      })
    }

    return () => {
      stopped = true
      controller.abort()
      window.clearTimeout(timer)
      cancelWait()
    }
  }, [gallery, pathname, accountId, sources])

  return null
}

function queueSignature(items: MediaItem[]): string {
  const thumbs: string[] = []
  const photos: string[] = []
  for (const item of items) {
    if (!item.src.includes('/api/drive/files/') || !item.src.includes('/thumbnail')) continue
    if (thumbs.length < MAX_PREFETCH_THUMBS) {
      thumbs.push(`image\t${item.src}\tlight`)
    }
    if (item.type === 'Photography' && photos.length < MAX_PREFETCH_PREVIEWS) {
      photos.push(`image\t${item.src.replace('/thumbnail', '/preview')}\theavy`)
    }
    if (thumbs.length >= MAX_PREFETCH_THUMBS && photos.length >= MAX_PREFETCH_PREVIEWS) {
      break
    }
  }
  return [...thumbs, ...photos].join('\n')
}

function parseJob(line: string): Job | null {
  const [kind, url, extra] = line.split('\t')
  if (!url || kind !== 'image') return null
  if (extra === 'light' || extra === 'heavy') return { kind: 'image', url, heavy: extra === 'heavy' }
  return null
}

function takeBatch(pending: Job[]): Job[] {
  const first = pending[0]
  if (!first) return []
  if (first.heavy) {
    const job = pending.shift()
    return job ? [job] : []
  }
  const batch: Job[] = []
  while (batch.length < LIGHT_CONCURRENCY) {
    const next = pending[0]
    if (!next || next.heavy) break
    const job = pending.shift()
    if (!job) break
    batch.push(job)
  }
  return batch
}

function warm(job: Job, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  if (warmed.has(job.url)) return Promise.resolve()
  recordWarmedUrl(job.url)
  return warmImage(job.url, signal).then((loaded) => {
    if (!loaded) warmed.delete(job.url)
  })
}

function warmImage(url: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const image = new Image()
    const onAbort = () => {
      image.src = ''
      resolve(false)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    image.decoding = 'async'
    image.fetchPriority = 'low'
    image.onload = () => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }
    image.onerror = () => {
      signal.removeEventListener('abort', onAbort)
      resolve(false)
    }
    image.src = url
  })
}

function shouldSkip(): boolean {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection
  if (!connection) return false
  if (connection.saveData) return true
  return connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g' || connection.effectiveType === '3g'
}
