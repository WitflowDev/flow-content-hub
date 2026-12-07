import 'server-only'
import { busyContentDayKeys } from '@/lib/calendar/content-day'

const CACHE_TTL_MS = 2 * 60 * 1000
const MAX_CACHE_ENTRIES = 64

const availabilityCache = new Map<string, { busy: string[]; expiresAt: number }>()
const availabilityInflight = new Map<string, Promise<string[]>>()
let availabilityEpoch = 0

export async function getCachedBusyContentDayKeys(from: string, to: string): Promise<string[]> {
  const key = `${from}:${to}`
  const cached = availabilityCache.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.busy
  }

  const epoch = availabilityEpoch
  let pending = availabilityInflight.get(key)
  if (!pending) {
    pending = busyContentDayKeys(from, to).finally(() => {
      availabilityInflight.delete(key)
    })
    availabilityInflight.set(key, pending)
  }
  const busy = await pending
  if (epoch !== availabilityEpoch) return busy
  if (availabilityCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = availabilityCache.keys().next().value
    if (oldest !== undefined) availabilityCache.delete(oldest)
  }
  availabilityCache.set(key, { busy, expiresAt: Date.now() + CACHE_TTL_MS })
  return busy
}

export function invalidateContentDayAvailabilityCache(): void {
  availabilityEpoch += 1
  availabilityCache.clear()
  availabilityInflight.clear()
}
