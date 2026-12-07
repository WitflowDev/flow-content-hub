import 'server-only'
import type { CollectionReference, Firestore } from 'firebase-admin/firestore'

const PAGE = 200
const MAX_ROUNDS = 50

export async function purgeAccountData(db: Firestore, userId: string, driveFolderId: string): Promise<void> {
  const user = db.collection('users').doc(userId)
  await deleteSubcollection(db, user.collection('notifications'))
  await deleteSubcollection(db, user.collection('drive_downloads'))
  await deleteMatching(db, 'requests', 'userId', userId)
  await deleteContentDays(db, userId)
  await deleteCollections(db, userId)
  await deleteMatching(db, 'assets', 'profileId', userId)
  if (driveFolderId) await deleteLibraryIndex(db, driveFolderId)
}

async function deleteContentDays(db: Firestore, accountId: string): Promise<void> {
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const snap = await db.collection('contentDayRequests').where('accountId', '==', accountId).limit(PAGE).get()
    if (snap.empty) return
    const batch = db.batch()
    for (const doc of snap.docs) {
      const date = doc.get('date')
      if (typeof date === 'string' && date) {
        const reservation = await db.collection('contentDayReservations').doc(date).get()
        if (reservation.exists && reservation.get('requestId') === doc.id) batch.delete(reservation.ref)
      }
      batch.delete(doc.ref)
    }
    await batch.commit()
    if (snap.size < PAGE) return
  }
  throw new Error('The account could not be deleted.')
}

async function deleteCollections(db: Firestore, accountId: string): Promise<void> {
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const snap = await db.collection('collections').where('profileId', '==', accountId).limit(PAGE).get()
    if (snap.empty) return
    const batch = db.batch()
    for (const doc of snap.docs) {
      const token = doc.get('shareToken')
      if (typeof token === 'string' && token) batch.delete(db.collection('shares').doc(token))
      batch.delete(doc.ref)
    }
    await batch.commit()
    if (snap.size < PAGE) return
  }
  throw new Error('The account could not be deleted.')
}

async function deleteMatching(db: Firestore, collection: string, field: string, value: string): Promise<void> {
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const snap = await db.collection(collection).where(field, '==', value).limit(PAGE).get()
    if (snap.empty) return
    const batch = db.batch()
    for (const doc of snap.docs) batch.delete(doc.ref)
    await batch.commit()
    if (snap.size < PAGE) return
  }
  throw new Error('The account could not be deleted.')
}

async function deleteLibraryIndex(db: Firestore, folderId: string): Promise<void> {
  const index = db.collection('libraryIndex').doc(folderId)
  await deleteSubcollection(db, index.collection('parts'))
  await deleteSubcollection(db, index.collection('thumbs'))
  await index.delete()
}

async function deleteSubcollection(db: Firestore, collection: CollectionReference): Promise<void> {
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const snap = await collection.limit(PAGE).get()
    if (snap.empty) return
    const batch = db.batch()
    for (const doc of snap.docs) batch.delete(doc.ref)
    await batch.commit()
    if (snap.size < PAGE) return
  }
  throw new Error('The account could not be deleted.')
}
