import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { drainPendingJobs } from '@/lib/jobs/loop'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim() ?? ''
  if (!secret) {
    return NextResponse.json({ ok: false, error: 'Cron secret is not configured.' }, { status: 503 })
  }

  const provided = request.headers.get('authorization') ?? ''
  const expected = `Bearer ${secret}`
  if (!constantTimeEquals(provided, expected)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  const summary = await drainPendingJobs({ maxJobs: 8, timeBudgetMs: 20_000 })
  return NextResponse.json({ ok: true, ...summary })
}

function constantTimeEquals(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest()
  const hashB = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(hashA, hashB) && a.length === b.length
}
