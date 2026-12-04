import 'server-only'
import { formatVariantId } from '@/data/exports'
import { validatePhotoFrames } from '@/lib/admin/photo-frames-validation'
import { parseRole } from '@/lib/auth'
import { isDriveFileId, readDirectChildFolder, readUploadedMedia } from '@/lib/drive/client'
import { saveAssetFrames } from '@/lib/drive/tags'
import { readUserProfile } from '@/lib/firebase/profile'

export type VerifiedPhotoMedia = {
  id: string
  name: string
  parentId: string
  mimeType: string
}

export async function persistPhotoFrames(input: {
  accountId: string
  fileId: string
  formats: unknown
  crops: unknown
  customs: unknown
  verifiedMedia?: VerifiedPhotoMedia
}): Promise<{ ok: true; fileId: string; clientFolderId: string } | { ok: false; message: string }> {
  if (!isDriveFileId(input.fileId)) return { ok: false, message: 'That photo could not be found.' }

  const validated = validatePhotoFrames({
    formats: input.formats,
    crops: input.crops,
    customs: input.customs,
  })
  if (!validated.ok) return validated

  const profile = await readUserProfile(input.accountId)
  const clientFolderId = profile?.driveFolderId ?? ''
  if (!profile || !clientFolderId || parseRole(profile.role) !== 'client') {
    return { ok: false, message: 'This account has no Drive folder.' }
  }

  const media = input.verifiedMedia ?? (await readUploadedMedia(input.fileId))
  if (!media || !media.mimeType.startsWith('image/') || formatVariantId(media.name)) {
    return { ok: false, message: 'That photo could not be found.' }
  }

  if (media.parentId !== clientFolderId) {
    const parent = await readDirectChildFolder(clientFolderId, media.parentId)
    if (!parent) return { ok: false, message: 'That photo could not be found.' }
  }

  try {
    await saveAssetFrames(
      media.id,
      input.accountId,
      validated.value.formats,
      validated.value.crops,
      validated.value.customs,
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    return {
      ok: false,
      message: message && message.length <= 180 ? message : 'The photo formats could not be saved.',
    }
  }

  return { ok: true, fileId: media.id, clientFolderId }
}
