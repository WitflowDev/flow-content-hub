import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, test } from 'vitest'

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-flow-content-hub',
    firestore: {
      rules: readFileSync(resolve('firestore.rules'), 'utf8'),
    },
  })
})

afterAll(async () => {
  await env.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
})

const CLOSED_PATHS = [
  'requests/req1',
  'contentDayRequests/req1',
  'contentDayReservations/2026-12-07',
  'shares/abcdefghijklmnopqrstuvwxyz0123456789ABCDE',
  'libraryIndex/folder1234567890',
  'libraryIndex/folder1234567890/parts/part0',
  'libraryIndex/folder1234567890/thumbs/file1234567890',
  'jobs/sync_folder1234567890',
  'download_events/event1',
  'system/admin_guard',
] as const

test('a signed-in user cannot change their role or Drive folder', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'users/alice'), {
      role: 'client',
      name: 'Alice',
      driveFolderId: 'folder1234567890',
      onboardingDone: true,
    })
  })

  const alice = env.authenticatedContext('alice').firestore()
  await assertFails(updateDoc(doc(alice, 'users/alice'), { role: 'admin' }))
  await assertFails(updateDoc(doc(alice, 'users/alice'), { driveFolderId: 'otherfolder123' }))
  await assertSucceeds(updateDoc(doc(alice, 'users/alice'), { name: 'Alice Studio' }))
})

test('server-only collections reject client reads and writes, including from an admin', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore()
    await setDoc(doc(db, 'users/admin'), { role: 'admin', name: 'Admin', onboardingDone: true })
    for (const path of CLOSED_PATHS) await setDoc(doc(db, path), { secret: true })
  })

  const alice = env.authenticatedContext('alice').firestore()
  const admin = env.authenticatedContext('admin').firestore()
  for (const path of CLOSED_PATHS) {
    await assertFails(getDoc(doc(alice, path)))
    await assertFails(setDoc(doc(alice, path), { secret: false }))
    await assertFails(getDoc(doc(admin, path)))
    await assertFails(setDoc(doc(admin, path), { secret: false }))
  }
})

test('a collection is readable by its owner and hidden from another signed-in client', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore()
    await setDoc(doc(db, 'users/alice'), { role: 'client', name: 'Alice', onboardingDone: true })
    await setDoc(doc(db, 'collections/folder1234567890'), { profileId: 'alice', title: 'Studio' })
  })

  const alice = env.authenticatedContext('alice').firestore()
  const bob = env.authenticatedContext('bob').firestore()
  await assertSucceeds(getDoc(doc(alice, 'collections/folder1234567890')))
  await assertFails(getDoc(doc(bob, 'collections/folder1234567890')))
  await assertFails(updateDoc(doc(alice, 'collections/folder1234567890'), { title: 'Hijack' }))
})

test('assets are readable by an admin and hidden from a client', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore()
    await setDoc(doc(db, 'users/admin'), { role: 'admin', name: 'Admin', onboardingDone: true })
    await setDoc(doc(db, 'users/alice'), { role: 'client', name: 'Alice', onboardingDone: true })
    await setDoc(doc(db, 'assets/file1234567890'), { profileId: 'alice' })
  })

  const admin = env.authenticatedContext('admin').firestore()
  const alice = env.authenticatedContext('alice').firestore()
  await assertSucceeds(getDoc(doc(admin, 'assets/file1234567890')))
  await assertFails(getDoc(doc(alice, 'assets/file1234567890')))
  await assertFails(setDoc(doc(admin, 'assets/file1234567890'), { profileId: 'admin' }))
})
