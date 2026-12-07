'use server'

import { adminDb } from '@/lib/firebase/admin'
import { getSessionUser } from '@/lib/firebase/session'
import { readPreviewTarget } from '@/lib/preview'

type NotificationPrefs = {
  newContent: boolean
  collectionReady: boolean
  flowTips: boolean
}

const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  newContent: true,
  collectionReady: true,
  flowTips: false,
}

function parseNotificationPrefs(value: unknown): NotificationPrefs {
  if (!value || typeof value !== 'object') return DEFAULT_NOTIFICATION_PREFS
  const record = value as Partial<NotificationPrefs>
  return {
    newContent: typeof record.newContent === 'boolean' ? record.newContent : DEFAULT_NOTIFICATION_PREFS.newContent,
    collectionReady:
      typeof record.collectionReady === 'boolean' ? record.collectionReady : DEFAULT_NOTIFICATION_PREFS.collectionReady,
    flowTips: typeof record.flowTips === 'boolean' ? record.flowTips : DEFAULT_NOTIFICATION_PREFS.flowTips,
  }
}

export async function readNotificationPrefs(): Promise<NotificationPrefs> {
  const user = await getSessionUser()
  if (!user) return DEFAULT_NOTIFICATION_PREFS
  try {
    const snap = await adminDb().collection('users').doc(user.uid).get()
    return parseNotificationPrefs(snap.get('notificationPrefs'))
  } catch {
    return DEFAULT_NOTIFICATION_PREFS
  }
}

export async function saveNotificationPrefs(prefs: NotificationPrefs): Promise<boolean> {
  const user = await getSessionUser()
  if (!user || (await readPreviewTarget())) return false
  const next = parseNotificationPrefs(prefs)
  try {
    await adminDb().collection('users').doc(user.uid).set({ notificationPrefs: next }, { merge: true })
    return true
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Notification preferences could not be saved.')
    return false
  }
}

export async function saveAccountName(name: string): Promise<boolean> {
  const user = await getSessionUser()
  const nextName = name.trim()
  if (!user || !nextName || nextName.length > 120 || (await readPreviewTarget())) return false
  try {
    await adminDb().collection('users').doc(user.uid).update({ name: nextName })
    return true
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'The profile could not be saved.')
    return false
  }
}
