import { NextResponse } from 'next/server'
import { openAdminUpload, prepareAdminUpload } from '@/lib/admin/uploads'
import { parsePrepareUploadRequest, parseStartUploadRequest } from '@/lib/admin/upload-validation'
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
    return NextResponse.json({ error: 'The upload could not be started.' }, { status: 400 })
  }

  if (body && typeof body === 'object' && !Array.isArray(body) && (body as Record<string, unknown>).prepare === true) {
    const prepared = parsePrepareUploadRequest(body)
    if (!prepared) {
      return NextResponse.json({ error: 'The upload could not be started.' }, { status: 400 })
    }
    try {
      const session = await prepareAdminUpload(admin.uid, prepared)
      return NextResponse.json(session)
    } catch (error) {
      reportError('uploads.prepare', error)
      return NextResponse.json({ error: publicMessage(error, 'The upload could not be started.') }, { status: 400 })
    }
  }

  const parsed = parseStartUploadRequest(body)
  if (!parsed) return NextResponse.json({ error: 'Check the file and the client account.' }, { status: 400 })

  try {
    const session = await openAdminUpload(admin.uid, { ...parsed, origin: requestOrigin(request) })
    return NextResponse.json(session)
  } catch (error) {
    reportError('uploads.start', error)
    return NextResponse.json({ error: publicMessage(error, 'The upload could not be started.') }, { status: 400 })
  }
}

function requestOrigin(request: Request): string {
  const urlOrigin = new URL(request.url).origin
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https'
  const expected = forwardedHost ? `${forwardedProto}://${forwardedHost}` : urlOrigin
  const origin = request.headers.get('origin') ?? ''
  if (origin === expected || origin === urlOrigin) return origin
  return expected
}

function publicMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : ''
  if (!message || message.length > 180) return fallback
  return message
}
