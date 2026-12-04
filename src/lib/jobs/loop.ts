import 'server-only'
import { syncLibraryFolder } from '@/lib/drive/library'
import { reportError } from '@/lib/observe'
import { claimJob, claimSpecificJob, completeJob, enqueueJob, failJob, requeueJob, type JobRecord } from '@/lib/jobs/queue'
import { warmFolderThumbnails } from '@/lib/jobs/warm'
import { buildPressKit } from '@/lib/jobs/press-kit'
import { buildCollectionZip } from '@/lib/jobs/zip'

let started = false
let draining = false

export function startJobLoop(): void {
  if (started) return
  // On Vercel serverless, background work is executed via Next.js after() rather than setInterval.
  if (process.env.VERCEL === '1') return
  started = true
  setInterval(() => {
    void drainOne()
  }, 4000)
}

export async function drainJob(jobId?: string): Promise<void> {
  if (jobId) {
    for (let pass = 0; pass < 2; pass += 1) {
      let job: JobRecord | null = null
      try {
        job = await claimSpecificJob(jobId)
        if (!job) return
        const rerunQueued = await executeClaimedJob(job)
        if (!rerunQueued) return
      } catch (error) {
        reportError('jobs', error)
        if (job) {
          await failJob(job.id, job.leaseToken, job.attempts, error).catch((failure: unknown) =>
            reportError('jobs', failure),
          )
        }
        return
      }
    }
    return
  }
  await drainOne()
}

export async function drainPendingJobs(options?: {
  maxJobs?: number
  timeBudgetMs?: number
}): Promise<{ processed: number; succeeded: number; failed: number; exhausted: boolean }> {
  const maxJobs = Math.max(1, options?.maxJobs ?? 8)
  const timeBudgetMs = Math.max(1000, options?.timeBudgetMs ?? 20_000)
  const startedAt = Date.now()
  let processed = 0
  let succeeded = 0
  let failed = 0
  let exhausted = false

  while (processed < maxJobs && Date.now() - startedAt < timeBudgetMs) {
    let job: JobRecord | null = null
    try {
      job = await claimJob()
      if (!job) {
        exhausted = true
        break
      }
      processed += 1
      await executeClaimedJob(job)
      succeeded += 1
    } catch (error) {
      reportError('jobs', error)
      if (job) {
        failed += 1
        await failJob(job.id, job.leaseToken, job.attempts, error).catch((failure: unknown) =>
          reportError('jobs', failure),
        )
      }
    }
  }

  return { processed, succeeded, failed, exhausted }
}

async function drainOne(): Promise<void> {
  if (draining) return
  draining = true
  let job: JobRecord | null = null
  try {
    job = await claimJob()
    if (!job) return
    await executeClaimedJob(job)
  } catch (error) {
    reportError('jobs', error)
    if (job) {
      await failJob(job.id, job.leaseToken, job.attempts, error).catch((failure: unknown) =>
        reportError('jobs', failure),
      )
    }
  } finally {
    draining = false
  }
}

async function executeClaimedJob(job: JobRecord): Promise<boolean> {
  const outcome = await runJob(job)
  if (outcome.requeue) {
    await requeueJob(job.id, job.leaseToken, 1000, outcome.warmCursor)
    return false
  }
  const completed = await completeJob(job.id, job.leaseToken, outcome.filePath)
  return completed.rerunQueued
}

async function runJob(job: JobRecord): Promise<{ filePath: string; requeue?: boolean; warmCursor?: number }> {
  switch (job.kind) {
    case 'sync-library': {
      await syncLibraryFolder(job.folderId)
      const warmed = await warmFolderThumbnails(job.folderId, 0)
      if (warmed.more) {
        await enqueueJob({
          kind: 'warm-thumbnails',
          folderId: job.folderId,
          uid: job.uid,
          warmCursor: warmed.nextCursor,
        })
      }
      return { filePath: '' }
    }
    case 'warm-thumbnails': {
      const warmed = await warmFolderThumbnails(job.folderId, job.warmCursor)
      return { filePath: '', requeue: warmed.more, warmCursor: warmed.nextCursor }
    }
    case 'collection-zip':
      return { filePath: await buildCollectionZip(job.id, job.folderId, job.fileIds) }
    case 'press-kit':
      return { filePath: await buildPressKit(job.id, job.folderId, job.fileIds[0] ?? '') }
    default: {
      const unexpected: never = job.kind
      throw new Error(`Unknown job ${unexpected}`)
    }
  }
}
