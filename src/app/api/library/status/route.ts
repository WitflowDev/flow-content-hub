import { NextResponse } from 'next/server'
import { readLibraryStatus } from '@/lib/drive/library'
import { driveFolderForUser } from '@/lib/drive/resolve'
import { ensureUserProfile } from '@/lib/firebase/profile'
import { getFastSessionUser } from '@/lib/firebase/session'
import { readPreviewTarget } from '@/lib/preview'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' }

export async function GET(request: Request) {
  const user = await getFastSessionUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE_HEADERS })
  }

  const [profile, previewTarget] = await Promise.all([ensureUserProfile(user), readPreviewTarget()])
  const viewed = previewTarget ?? profile
  const folder = await driveFolderForUser(viewed.id, viewed.email, viewed.driveFolderId)
  if (!folder) {
    return NextResponse.json({ status: 'ready', version: 0, error: '' }, { headers: NO_STORE_HEADERS })
  }

  const retry =
    new URL(request.url).searchParams.get('retry') === '1' && request.headers.get('sec-fetch-site') !== 'cross-site'
  const status = await readLibraryStatus(folder.id, { retry, uid: viewed.id })
  return NextResponse.json(status, { headers: NO_STORE_HEADERS })
}
