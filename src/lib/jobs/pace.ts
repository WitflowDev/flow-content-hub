import 'server-only'
import { renewJobLease } from '@/lib/jobs/queue'

export const JOB_YIELD_SLACK_MS = 15_000
const LEASE_RENEW_INTERVAL_MS = 45_000

export type JobPace = {
  beat: (cursor?: number) => Promise<boolean>
}

export class JobYield extends Error {
  readonly warmCursor?: number

  constructor(warmCursor?: number) {
    super('Paused before the time budget.')
    this.name = 'JobYield'
    this.warmCursor = warmCursor
  }
}

export function withinJobBudget(deadlineMs: number, now = Date.now()): boolean {
  return now + JOB_YIELD_SLACK_MS < deadlineMs
}

export function createJobPace(job: { id: string; leaseToken: string }, deadlineMs: number): JobPace {
  let lastRenew = 0
  return {
    async beat(cursor?: number) {
      const now = Date.now()
      if (now - lastRenew >= LEASE_RENEW_INTERVAL_MS) {
        lastRenew = now
        const extra = typeof cursor === 'number' && cursor >= 0 ? { warmCursor: cursor } : undefined
        const renewed = await renewJobLease(job.id, job.leaseToken, extra)
        if (!renewed) return false
      }
      return withinJobBudget(deadlineMs, now)
    },
  }
}
