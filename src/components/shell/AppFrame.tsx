'use client'

import type { ReactNode } from 'react'
import { SessionKeeper } from '@/components/auth/SessionKeeper'
import { Shell } from '@/components/shell/Shell'
import type { Collection, MediaItem } from '@/data/types'
import type { AccountNotice } from '@/lib/notifications/types'
import { CatalogProvider } from '@/state/Catalog'
import { FavoritesProvider } from '@/state/Favorites'
import { NotificationsProvider } from '@/state/Notifications'
import { SessionProvider, type SessionProfile } from '@/state/Session'

export function AppFrame({
  profile,
  notices = [],
  media = [],
  collections = [],
  favoriteFileIds,
  preparing = false,
  noticesSlot,
  children,
}: {
  profile: SessionProfile
  notices?: AccountNotice[]
  media?: MediaItem[]
  collections?: Collection[]
  favoriteFileIds: string[]
  preparing?: boolean
  noticesSlot?: ReactNode
  children: ReactNode
}) {
  return (
    <SessionProvider profile={profile}>
      <SessionKeeper />
      <CatalogProvider media={media} collections={collections} preparing={preparing}>
        <FavoritesProvider fileIds={favoriteFileIds}>
          <NotificationsProvider notices={notices}>
            {noticesSlot}
            <Shell>{children}</Shell>
          </NotificationsProvider>
        </FavoritesProvider>
      </CatalogProvider>
    </SessionProvider>
  )
}
