'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { markNotificationsRead } from '@/lib/notifications/actions'
import type { AccountNotice } from '@/lib/notifications/types'
import { useApp } from '@/state/AppState'

type NotificationsContextValue = {
  notices: AccountNotice[]
  unread: boolean
  marking: boolean
  markAllRead: () => Promise<void>
}

const NotificationsContext = createContext<NotificationsContextValue | null>(null)
const NotificationsSyncContext = createContext<((notices: AccountNotice[]) => void) | null>(null)

export function NotificationsProvider({
  notices = [],
  children,
}: {
  notices?: AccountNotice[]
  children: ReactNode
}) {
  const { toast } = useApp()
  const [items, setItems] = useState(notices)
  const [marking, setMarking] = useState(false)
  const inFlightRef = useRef(false)
  const itemsRef = useRef(items)
  itemsRef.current = items

  useEffect(() => {
    setItems(notices)
  }, [notices])

  const hydrateNotices = useCallback((next: AccountNotice[]) => {
    setItems(next)
  }, [])

  const markAllRead = useCallback(async () => {
    if (inFlightRef.current) return
    if (!itemsRef.current.some((notice) => notice.unread)) return
    inFlightRef.current = true
    setMarking(true)
    try {
      const result = await markNotificationsRead()
      if (!result.ok) {
        toast(result.message)
        return
      }
      setItems((current) => current.map((notice) => ({ ...notice, unread: false })))
    } catch {
      toast('Notifications could not be updated.')
    } finally {
      inFlightRef.current = false
      setMarking(false)
    }
  }, [toast])

  const value = useMemo<NotificationsContextValue>(
    () => ({
      notices: items,
      unread: items.some((notice) => notice.unread),
      marking,
      markAllRead,
    }),
    [items, marking, markAllRead],
  )

  return (
    <NotificationsSyncContext.Provider value={hydrateNotices}>
      <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>
    </NotificationsSyncContext.Provider>
  )
}

export function NotificationsSync({ notices }: { notices: AccountNotice[] }) {
  const hydrate = useContext(NotificationsSyncContext)
  useEffect(() => {
    hydrate?.(notices)
  }, [hydrate, notices])
  return null
}

export function useNotices(): NotificationsContextValue {
  const value = useContext(NotificationsContext)
  if (!value) throw new Error('useNotices must be used within NotificationsProvider')
  return value
}
