import type { Metadata } from 'next'
import { ContentDayScreen } from '@/components/screens/ContentDayScreen'
import { listAccountContentDays } from '@/lib/content-day-requests'
import { getSessionUser } from '@/lib/firebase/session'
import { readPreviewTarget } from '@/lib/preview'

export const metadata: Metadata = {
  title: 'Book a Content Day',
  description: 'Request a Content Day with Flow Productions. Video, photography and posts in one production day.',
}

export default async function ContentDayPage() {
  const previewProfile = await readPreviewTarget().catch(() => null)
  const sessionUser = previewProfile ? null : await getSessionUser().catch(() => null)
  const accountId = previewProfile?.id || sessionUser?.uid || ''
  const initialRequests = accountId ? await listAccountContentDays(accountId).catch(() => []) : []
  return <ContentDayScreen initialRequests={initialRequests} />
}
