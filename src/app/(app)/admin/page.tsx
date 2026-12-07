import { redirect } from 'next/navigation'
import { AdminScreen } from '@/components/screens/AdminScreen'
import { listDownloadEvents } from '@/lib/admin/downloads'
import { loadAdminOverview } from '@/lib/admin/overview'
import { parseRole } from '@/lib/auth'
import { listConfirmedContentDays, listRequestedContentDays } from '@/lib/content-day-requests'
import { readCachedUserProfile } from '@/lib/firebase/profile'
import { readMetrics } from '@/lib/observe'
import { getSessionUser } from '@/lib/firebase/session'
import { readPreviewTarget } from '@/lib/preview'

export default async function AdminPage() {
  const user = await getSessionUser()
  if (!user) redirect('/login')
  if (await readPreviewTarget()) redirect('/home')

  const profile = await readCachedUserProfile(user.uid)
  if (!profile || parseRole(profile.role) !== 'admin') redirect('/home')

  const [overview, contentDays, confirmedContentDays, downloads] = await Promise.all([
    loadAdminOverview(),
    listRequestedContentDays(),
    listConfirmedContentDays(),
    listDownloadEvents(),
  ])
  return (
    <AdminScreen
      {...overview}
      contentDays={contentDays}
      confirmedContentDays={confirmedContentDays}
      downloads={downloads}
      metrics={readMetrics()}
    />
  )
}
