import { NextResponse } from 'next/server'
import { completeAdminUpload } from '@/lib/admin/uploads'
import { parseCompleteUploadRequest } from '@/lib/admin/upload-validation'
import { requireAdmin } from '@/lib/auth/admin'
import { reportError } from '@/lib/observe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const admin = await requireAdmin()
  if (!admin) return NextResponse.json({ error: 'Only an admin can upload.' }, { status: 403 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'The file could not be saved to Drive.' }, { status: 400 })
  }

  const parsed = parseCompleteUploadRequest(body)
  if (!parsed) {
    return NextResponse.json({ error: 'The file could not be saved to Drive.' }, { status: 400 })
  }

  try {
    const savedId = await completeAdminUpload(admin.uid, parsed.ticket, parsed.fileId, parsed.frames)
    return NextResponse.json({ ok: true, fileId: savedId })
  } catch (error) {
    reportError('uploads.complete', error)
    const message = error instanceof Error ? error.message : ''
    return NextResponse.json(
      { error: message && message.length <= 180 ? message : 'The file could not be saved to Drive.' },
      { status: 400 },
    )
  }
}
