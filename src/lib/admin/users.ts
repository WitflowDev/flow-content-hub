'use server'

import { FieldValue } from 'firebase-admin/firestore'
import type { AppRole } from '@/lib/auth'
import { parseRole } from '@/lib/auth'
import { parseInterfaceTheme, readFlowLogo, readInterfaceTheme, type FlowLogo, type InterfaceTheme } from '@/lib/interface-theme'
import type { AdminUser } from '@/lib/admin/types'
import { ADMIN_USER_PAGE_SIZE, mapAdminUser } from '@/lib/admin/user-map'
import { requireAdmin } from '@/lib/auth/admin'
import { purgeAccountData } from '@/lib/admin/account-cleanup'
import { companyFolderName, createClientDriveFolder, ownerAccessConfigured, trashOwnedItem } from '@/lib/drive/owner'
import { adminAuth, adminDb } from '@/lib/firebase/admin'
import { reportError } from '@/lib/observe'
import { readStoredPalette, type ThemePalette } from '@/lib/theme-palette'

type UserInput = {
  name: string
  email: string
  companyName: string
  role: string
  password: string
  interfaceTheme: string
  flowLogo: string
  themeColors: ThemePalette
}

type SavedUser = {
  name: string
  email: string
  companyName: string
  role: AppRole
  password: string
  interfaceTheme: InterfaceTheme
  flowLogo: FlowLogo
  themeColors: Partial<ThemePalette>
}

type Result = { ok: true; id?: string } | { ok: false; message: string }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ADMIN_GUARD_COL = 'system'
const ADMIN_GUARD_DOC = 'admin_guard'

export async function loadAdminUsersPage(page: number): Promise<
  { ok: true; users: AdminUser[]; page: number; pageCount: number } | { ok: false; message: string }
> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, message: 'Only an admin can view accounts.' }
  if (!Number.isInteger(page) || page < 1 || page > 10000) {
    return { ok: false, message: 'That page of accounts could not be opened.' }
  }
  const query = adminDb().collection('users').orderBy('email')
  const total = (await query.count().get()).data().count
  const pageCount = Math.max(1, Math.ceil(total / ADMIN_USER_PAGE_SIZE))
  const safePage = Math.min(page, pageCount)
  const snap = await query.offset((safePage - 1) * ADMIN_USER_PAGE_SIZE).limit(ADMIN_USER_PAGE_SIZE).get()
  return {
    ok: true,
    page: safePage,
    pageCount,
    users: snap.docs.map((item) => mapAdminUser(item.id, item.data())),
  }
}

export async function createAdminUser(input: UserInput): Promise<Result> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, message: 'Only an admin can add a user.' }
  const saved = readUser(input, true)
  if (!saved.ok) return saved

  const folderResult = await createFolderForUser(saved.role, saved.companyName)
  if (!folderResult.ok) return folderResult
  const driveFolderId = folderResult.folderId

  let uid = ''
  try {
    const created = await adminAuth().createUser({
      email: saved.email,
      password: saved.password,
      displayName: saved.name || undefined,
    })
    uid = created.uid
  } catch (error) {
    if (driveFolderId) await trashOwnedItem(driveFolderId).catch(() => undefined)
    return { ok: false, message: authFailure(error, 'The account could not be created.') }
  }

  try {
    const db = adminDb()
    const userRef = db.collection('users').doc(uid)
    const guardRef = db.collection(ADMIN_GUARD_COL).doc(ADMIN_GUARD_DOC)
    const docData = {
      email: saved.email,
      name: saved.name,
      companyName: saved.companyName,
      driveFolderId,
      role: saved.role,
      onboardingDone: true,
      interfaceTheme: saved.interfaceTheme,
      flowLogo: saved.flowLogo,
      ...(Object.keys(saved.themeColors).length > 0 ? { themeColors: saved.themeColors } : {}),
    }
    if (saved.role === 'admin') {
      await db.runTransaction(async (tx) => {
        await tx.get(guardRef)
        const adminsSnap = await tx.get(db.collection('users').where('role', '==', 'admin'))
        const adminCount = adminsSnap.docs.filter((doc) => doc.id !== uid).length + 1
        tx.set(userRef, docData)
        tx.set(guardRef, { adminCount, updatedAt: Date.now() }, { merge: true })
      })
    } else {
      await userRef.set(docData)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'The account could not be saved.')
    await adminAuth().deleteUser(uid).catch(() => undefined)
    if (driveFolderId) await trashOwnedItem(driveFolderId).catch(() => undefined)
    return { ok: false, message: 'The account could not be saved.' }
  }
  return { ok: true, id: uid }
}

export async function updateAdminUser(input: UserInput & { id: string }): Promise<Result> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, message: 'Only an admin can edit a user.' }
  const id = input && typeof input === 'object' ? (input as { id?: unknown }).id : undefined
  if (!isDocId(id)) return { ok: false, message: 'That account could not be updated.' }
  const saved = readUser(input, false)
  if (!saved.ok) return saved
  if (admin.uid === id && saved.role !== 'admin') {
    return { ok: false, message: 'You cannot change your own role.' }
  }

  try {
    await adminAuth().getUser(id)
  } catch (error) {
    if (authCode(error) === 'auth/user-not-found') {
      return { ok: false, message: 'That account was not found in authentication.' }
    }
    return { ok: false, message: authFailure(error, 'The account could not be updated.') }
  }

  const db = adminDb()
  const ref = db.collection('users').doc(id)
  const existingSnap = await ref.get()
  if (!existingSnap.exists) return { ok: false, message: 'That account could not be updated.' }

  const currentFolder = existingSnap.get('driveFolderId')
  let driveFolderId = typeof currentFolder === 'string' && currentFolder ? currentFolder : ''
  let createdFolderId = ''
  if (!driveFolderId) {
    const folderResult = await createFolderForUser(saved.role, saved.companyName)
    if (!folderResult.ok) return folderResult
    driveFolderId = folderResult.folderId
    createdFolderId = folderResult.folderId
  }

  const guardRef = db.collection(ADMIN_GUARD_COL).doc(ADMIN_GUARD_DOC)
  const txResult = await db.runTransaction(async (tx) => {
    await tx.get(guardRef)
    const current = await tx.get(ref)
    if (!current.exists) {
      return { ok: false as const, message: 'That account could not be updated.' }
    }
    const adminsSnap = await tx.get(db.collection('users').where('role', '==', 'admin'))
    const wasAdmin = parseRole(current.get('role')) === 'admin'
    const otherAdmins = adminsSnap.docs.filter((item) => item.id !== id).length
    if (wasAdmin && saved.role !== 'admin' && otherAdmins === 0) {
      return { ok: false as const, message: 'Keep at least one admin.' }
    }
    const nextAdminCount = otherAdmins + (saved.role === 'admin' ? 1 : 0)
    tx.set(
      ref,
      {
        email: saved.email,
        name: saved.name,
        companyName: saved.companyName,
        driveFolderId,
        role: saved.role,
        interfaceTheme: saved.interfaceTheme,
        flowLogo: saved.flowLogo,
        themeColors: Object.keys(saved.themeColors).length > 0 ? saved.themeColors : FieldValue.delete(),
      },
      { merge: true },
    )
    tx.set(guardRef, { adminCount: nextAdminCount, updatedAt: Date.now() }, { merge: true })
    const previousAdminCount = otherAdmins + (wasAdmin ? 1 : 0)
    return { ok: true as const, previousData: current.data() ?? {}, wasAdmin, previousAdminCount }
  })

  if (!txResult.ok) {
    if (createdFolderId) await trashOwnedItem(createdFolderId).catch(() => undefined)
    return { ok: false, message: txResult.message }
  }

  try {
    await adminAuth().updateUser(id, {
      email: saved.email,
      displayName: saved.name || undefined,
      ...(saved.password ? { password: saved.password } : {}),
    })
  } catch (error) {
    await db
      .runTransaction(async (tx) => {
        tx.set(ref, txResult.previousData)
        tx.set(guardRef, { adminCount: txResult.previousAdminCount, updatedAt: Date.now() }, { merge: true })
      })
      .catch(() => undefined)
    if (createdFolderId) await trashOwnedItem(createdFolderId).catch(() => undefined)
    if (authCode(error) === 'auth/user-not-found') {
      return { ok: false, message: 'That account was not found in authentication.' }
    }
    return { ok: false, message: authFailure(error, 'The account could not be updated.') }
  }

  if ((txResult.wasAdmin && saved.role !== 'admin') || saved.password) {
    try {
      await adminAuth().revokeRefreshTokens(id)
    } catch (error) {
      try {
        await adminAuth().revokeRefreshTokens(id)
      } catch (retryError) {
        reportError('admin.revoke', retryError)
        return { ok: false, message: 'The account was updated, but existing sessions could not be signed out.' }
      }
      reportError('admin.revoke', error)
    }
  }
  return { ok: true }
}

export async function deleteAdminUser(id: string): Promise<Result> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, message: 'Only an admin can delete a user.' }
  if (!isDocId(id)) return { ok: false, message: 'That account could not be deleted.' }
  if (admin.uid === id) return { ok: false, message: 'You cannot delete your own account.' }

  const db = adminDb()
  const ref = db.collection('users').doc(id)
  const guardRef = db.collection(ADMIN_GUARD_COL).doc(ADMIN_GUARD_DOC)
  const txResult = await db.runTransaction(async (tx) => {
    await tx.get(guardRef)
    const current = await tx.get(ref)
    if (!current.exists) {
      return { ok: false as const, message: 'That account could not be deleted.' }
    }
    const adminsSnap = await tx.get(db.collection('users').where('role', '==', 'admin'))
    const wasAdmin = parseRole(current.get('role')) === 'admin'
    const otherAdmins = adminsSnap.docs.filter((item) => item.id !== id).length
    if (wasAdmin && otherAdmins === 0) {
      return { ok: false as const, message: 'Keep at least one admin.' }
    }
    tx.delete(ref)
    tx.set(guardRef, { adminCount: otherAdmins, updatedAt: Date.now() }, { merge: true })
    const folder = current.get('driveFolderId')
    return {
      ok: true as const,
      previousData: current.data() ?? {},
      driveFolderId: typeof folder === 'string' ? folder : '',
    }
  })

  if (!txResult.ok) return { ok: false, message: txResult.message }

  try {
    await purgeAccountData(db, id, txResult.driveFolderId)
  } catch (error) {
    await ref.set(txResult.previousData).catch(() => undefined)
    console.error(error instanceof Error ? error.message : 'The account could not be deleted.')
    return { ok: false, message: 'The account could not be deleted.' }
  }

  try {
    await adminAuth().deleteUser(id)
  } catch (error) {
    if (authCode(error) !== 'auth/user-not-found') {
      await ref.set(txResult.previousData).catch(() => undefined)
      return { ok: false, message: authFailure(error, 'The account could not be deleted.') }
    }
  }
  return { ok: true }
}

async function createFolderForUser(
  role: AppRole,
  companyName: string,
): Promise<{ ok: true; folderId: string } | { ok: false; message: string }> {
  if (role !== 'client' || !companyName || !ownerAccessConfigured()) return { ok: true, folderId: '' }
  try {
    return { ok: true, folderId: (await createClientDriveFolder(companyName)).id }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'The client folder could not be created.')
    return { ok: false, message: 'The client folder could not be created.' }
  }
}

function readUser(input: unknown, creating: boolean): ({ ok: true } & SavedUser) | { ok: false; message: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, message: 'Enter valid account details.' }
  }
  const raw = input as Record<string, unknown>
  if (
    typeof raw.name !== 'string' ||
    typeof raw.email !== 'string' ||
    typeof raw.companyName !== 'string' ||
    typeof raw.role !== 'string' ||
    typeof raw.password !== 'string' ||
    typeof raw.interfaceTheme !== 'string' ||
    typeof raw.flowLogo !== 'string'
  ) {
    return { ok: false, message: 'Enter valid account details.' }
  }
  const name = raw.name.trim().slice(0, 80)
  const email = raw.email.trim().toLowerCase()
  const role = readRole(raw.role)
  const password = raw.password
  if (!role) return { ok: false, message: 'Choose a role.' }
  if (!EMAIL.test(email) || email.length > 120) return { ok: false, message: 'Enter a valid email.' }
  if (password.length > 128) return { ok: false, message: 'Use a shorter password.' }
  if (creating && password.length < 6) return { ok: false, message: 'Use a password of at least 6 characters.' }
  if (!creating && password.length > 0 && password.length < 6) {
    return { ok: false, message: 'Use a password of at least 6 characters.' }
  }
  const company = raw.companyName.trim()
  if (role === 'client' && !company) return { ok: false, message: 'Enter a company name.' }
  const companyName = company ? companyFolderName(company) : ''
  if (company && !companyName) return { ok: false, message: 'Enter a company name.' }
  const interfaceTheme = readInterfaceTheme(raw.interfaceTheme)
  if (!interfaceTheme) return { ok: false, message: 'Choose an interface.' }
  const flowLogo = readFlowLogo(raw.flowLogo)
  if (!flowLogo) return { ok: false, message: 'Choose a black or white Flow logo.' }
  const themeColors = readStoredPalette(raw.themeColors, interfaceTheme)
  return { ok: true, name, email, companyName: companyName ?? '', role, password, interfaceTheme, flowLogo, themeColors }
}

function readRole(value: string): AppRole | null {
  switch (value) {
    case 'admin':
    case 'client':
      return value
    default:
      return null
  }
}

function authFailure(error: unknown, fallback: string): string {
  switch (authCode(error)) {
    case 'auth/email-already-exists':
      return 'That email already has an account.'
    case 'auth/invalid-email':
      return 'Enter a valid email.'
    case 'auth/invalid-password':
    case 'auth/weak-password':
      return 'Use a password of at least 6 characters.'
    default:
      console.error(error instanceof Error ? error.message : fallback)
      return fallback
  }
}

function authCode(error: unknown): string {
  if (!error || typeof error !== 'object' || !('code' in error)) return ''
  return typeof error.code === 'string' ? error.code : ''
}

function isDocId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9]{10,128}$/.test(value)
}
