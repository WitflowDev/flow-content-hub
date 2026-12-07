import { Suspense, type ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { AppFrame } from '@/components/shell/AppFrame'
import { ensureUserProfile, type AccountProfile } from '@/lib/firebase/profile'
import { getSessionUser } from '@/lib/firebase/session'
import { loadAccountNotices } from '@/lib/notifications/sync'
import { readPreviewTarget } from '@/lib/preview'
import { resolvePalette, suggestedFlowLogo } from '@/lib/theme-palette'
import { NotificationsSync } from '@/state/Notifications'
import type { SessionProfile } from '@/state/Session'

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser()
  if (!user) redirect('/api/auth/expired')

  const [profile, previewTarget] = await Promise.all([ensureUserProfile(user), readPreviewTarget()])
  const viewed = previewTarget ?? profile
  const session = toSession(viewed, previewTarget !== null, previewTarget ? viewed.email : (user.email ?? profile.email))

  return (
    <AppFrame
      profile={session}
      favoriteFileIds={viewed.favoriteFileIds}
      noticesSlot={
        previewTarget ? null : (
          <Suspense fallback={null}>
            <AccountNotices />
          </Suspense>
        )
      }
    >
      {children}
    </AppFrame>
  )
}

function toSession(profile: AccountProfile, preview: boolean, email: string): SessionProfile {
  const palette = resolvePalette(profile.interfaceTheme, profile.themeColors)
  return {
    id: profile.id,
    name: profile.name.trim() || profile.companyName.trim() || '',
    email,
    companyName: profile.companyName.trim() || '',
    role: profile.role,
    onboardingDone: profile.onboardingDone,
    interfaceTheme: profile.interfaceTheme,
    flowLogo: profile.flowLogo ?? suggestedFlowLogo(profile.interfaceTheme, palette.background),
    logoFileId: profile.logoFileId,
    bannerFileId: profile.bannerFileId,
    palette,
    preview,
  }
}

async function AccountNotices() {
  const notices = await loadAccountNotices().catch(() => [])
  return <NotificationsSync notices={notices} />
}
