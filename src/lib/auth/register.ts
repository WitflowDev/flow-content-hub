'use server'

import type { DocumentReference } from 'firebase-admin/firestore'
import { companyFolderName, createClientDriveFolder, ownerAccessConfigured } from '@/lib/drive/owner'
import { adminDb } from '@/lib/firebase/admin'
import { getSessionUser } from '@/lib/firebase/session'
import { syncAccountNotices } from '@/lib/notifications/sync'
import { reportError } from '@/lib/observe'

type RegisterResult = { status: 'session' } | { status: 'error'; message: string }

export type SignupDetails = {
  companyName: string
  taxNumber: string
  address: string
  postalCode: string
}

const PROVISION_LOCK_MS = 2 * 60 * 1000

export async function registerAccount(details: SignupDetails): Promise<RegisterResult> {
  const validated = validateSignupDetails(details)
  if (!validated.ok) return { status: 'error', message: validated.message }

  const { companyName, taxNumber, address, postalCode } = validated.value

  const user = await getSessionUser()
  if (!user?.email) return { status: 'error', message: 'The account could not be saved.' }

  const ref = adminDb().collection('users').doc(user.uid)
  const claimed = await adminDb().runTransaction(async (tx) => {
    const existing = await tx.get(ref)
    const savedFolder = existing.get('driveFolderId')
    if (typeof savedFolder === 'string' && savedFolder) {
      return { state: 'ready' as const, savedName: existing.get('name'), role: existing.get('role'), onboardingDone: existing.get('onboardingDone') }
    }
    const lockUntil = existing.get('folderProvisioningUntil')
    if (typeof lockUntil === 'number' && lockUntil > Date.now()) {
      return { state: 'locked' as const, savedName: existing.get('name'), role: existing.get('role'), onboardingDone: existing.get('onboardingDone') }
    }
    tx.set(ref, { folderProvisioningUntil: Date.now() + PROVISION_LOCK_MS }, { merge: true })
    return { state: 'provision' as const, savedName: existing.get('name'), role: existing.get('role'), onboardingDone: existing.get('onboardingDone') }
  })

  if (claimed.state === 'ready') return { status: 'session' }
  if (claimed.state === 'locked') {
    return { status: 'error', message: 'Your account is still being set up. Try again in a moment.' }
  }

  if (!ownerAccessConfigured()) {
    await discardIncompleteAccount(ref)
    reportError('register.folder', new Error('Google Drive owner access is not configured.'))
    return { status: 'error', message: 'Your content folder could not be created. Try again in a moment.' }
  }

  let driveFolderId = ''
  try {
    driveFolderId = (await createClientDriveFolder(companyName)).id
  } catch (error) {
    await discardIncompleteAccount(ref)
    reportError('register.folder', error)
    return { status: 'error', message: 'Your content folder could not be created. Try again in a moment.' }
  }
  if (!driveFolderId) {
    await discardIncompleteAccount(ref)
    reportError('register.folder', new Error('Google Drive did not return a client folder.'))
    return { status: 'error', message: 'Your content folder could not be created. Try again in a moment.' }
  }

  try {
    await ref.set(
      {
        email: user.email,
        name: typeof claimed.savedName === 'string' && claimed.savedName.trim() ? claimed.savedName.trim() : companyName,
        companyName,
        taxNumber,
        address,
        postalCode,
        driveFolderId,
        folderProvisioningUntil: 0,
        role: claimed.role === 'admin' ? 'admin' : 'client',
        onboardingDone: claimed.onboardingDone === true,
      },
      { merge: true },
    )
  } catch (error) {
    const patch: { folderProvisioningUntil: number; driveFolderId?: string } = { folderProvisioningUntil: 0 }
    if (driveFolderId) patch.driveFolderId = driveFolderId
    await ref.set(patch, { merge: true }).catch(() => undefined)
    console.error(error instanceof Error ? error.message : 'The account could not be saved.')
    return { status: 'error', message: 'The account could not be saved.' }
  }

  if (driveFolderId) {
    try {
      await syncAccountNotices(user.uid, { fileIds: [], folderName: companyName, hasFolder: true })
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'The library notice could not be saved.')
    }
  }

  return { status: 'session' }
}

async function releaseProvisionLock(ref: DocumentReference): Promise<void> {
  await ref.set({ folderProvisioningUntil: 0 }, { merge: true }).catch(() => undefined)
}

async function discardIncompleteAccount(ref: DocumentReference): Promise<void> {
  try {
    await adminDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref)
      if (!snap.exists) return
      if (accountIsUsable(snap)) {
        tx.set(ref, { folderProvisioningUntil: 0 }, { merge: true })
        return
      }
      tx.delete(ref)
    })
  } catch {
    await releaseProvisionLock(ref)
  }
}

function accountIsUsable(snap: { get: (field: string) => unknown }): boolean {
  const folder = snap.get('driveFolderId')
  if (typeof folder === 'string' && folder.trim()) return true
  const company = snap.get('companyName')
  if (typeof company === 'string' && company.trim()) return true
  const email = snap.get('email')
  if (typeof email === 'string' && email.trim()) return true
  if (snap.get('onboardingDone') === true) return true
  if (snap.get('role') === 'admin') return true
  return false
}

function validateSignupDetails(
  input: unknown,
): { ok: true; value: SignupDetails } | { ok: false; message: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, message: 'Invalid account details.' }
  }
  const record = input as Record<string, unknown>
  if (
    typeof record.companyName !== 'string' ||
    typeof record.taxNumber !== 'string' ||
    typeof record.address !== 'string' ||
    typeof record.postalCode !== 'string'
  ) {
    return { ok: false, message: 'Invalid account details.' }
  }
  const companyName = companyFolderName(record.companyName)
  if (!companyName || companyName.length > 120) {
    return { ok: false, message: 'Enter a valid company name.' }
  }
  return {
    ok: true,
    value: {
      companyName,
      taxNumber: cleanDetail(record.taxNumber, 40),
      address: cleanDetail(record.address, 200),
      postalCode: cleanDetail(record.postalCode, 30),
    },
  }
}

function cleanDetail(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength)
}
