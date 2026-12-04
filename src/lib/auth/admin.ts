import 'server-only'
import { cache } from 'react'
import { parseRole } from '@/lib/auth'
import { adminDb } from '@/lib/firebase/admin'
import { readCachedUserProfile } from '@/lib/firebase/profile'
import { getFastSessionUser, getSessionUser, type SessionUser } from '@/lib/firebase/session'

export async function requireAdmin(): Promise<SessionUser | null> {
  const user = await getSessionUser()
  if (!user) return null
  const profile = await readCachedUserProfile(user.uid)
  if (!profile || parseRole(profile.role) !== 'admin') return null
  return user
}

export async function requireFastAdmin(): Promise<SessionUser | null> {
  const user = await getFastSessionUser()
  if (!user) return null
  const profile = await readCachedUserProfile(user.uid)
  if (!profile || parseRole(profile.role) !== 'admin') return null
  return user
}

export const isOwnedClientFolder = cache(async function isOwnedClientFolder(folderId: string): Promise<boolean> {
  const owner = await adminDb().collection('users').where('driveFolderId', '==', folderId).limit(1).select().get()
  return !owner.empty
})
