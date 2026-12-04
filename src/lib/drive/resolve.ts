import 'server-only'
import { cache } from 'react'
import { readFolderName } from '@/lib/drive/client'
import { readCachedUserProfile } from '@/lib/firebase/profile'
import { getFastSessionUser } from '@/lib/firebase/session'
import { readPreviewTarget } from '@/lib/preview'

export type DriveFolder = {
  id: string
  name: string
}

const resolveDriveFolder = cache(async function resolveDriveFolder(
  userId: string,
  knownFolderId?: string | null,
): Promise<DriveFolder | null> {
  const folderId = knownFolderId === undefined ? await savedFolderId(userId) : knownFolderId
  if (!folderId) return null
  try {
    const name = await readFolderName(folderId)
    return { id: folderId, name }
  } catch {
    return null
  }
})

export async function driveFolderForUser(
  userId: string,
  _email: string | null | undefined,
  knownFolderId?: string | null,
): Promise<DriveFolder | null> {
  return resolveDriveFolder(userId, knownFolderId)
}

async function savedFolderId(userId: string): Promise<string | null> {
  const profile = await readCachedUserProfile(userId)
  return profile?.driveFolderId ?? null
}

export async function driveFolderForCurrentUser(): Promise<DriveFolder | null> {
  const user = await getFastSessionUser()
  if (!user) return null
  const preview = await readPreviewTarget()
  if (preview) return driveFolderForUser(preview.id, preview.email, preview.driveFolderId)
  return driveFolderForUser(user.uid, user.email)
}
