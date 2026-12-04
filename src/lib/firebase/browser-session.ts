import { onAuthStateChanged, signOut, type User } from 'firebase/auth'
import { auth } from '@/lib/firebase'

let generation = 0
let inFlight: { uid: string; generation: number; promise: Promise<void> } | null = null
let ending = false
let clearInFlight: Promise<void> | null = null

export function whenSignedIn(): Promise<User> {
  const existing = auth().currentUser
  if (existing) return Promise.resolve(existing)
  return new Promise((resolve, reject) => {
    const stop = onAuthStateChanged(auth(), (user) => {
      stop()
      if (user) resolve(user)
      else reject(new Error('Not signed in'))
    })
  })
}

export function establishSession(user: User): Promise<void> {
  if (inFlight && inFlight.uid === user.uid && inFlight.generation === generation) {
    return inFlight.promise
  }
  if (inFlight) {
    generation += 1
  }
  const current = generation
  const promise = writeSession(user, current).finally(() => {
    if (inFlight?.promise === promise) inFlight = null
  })
  inFlight = { uid: user.uid, generation: current, promise }
  return promise
}

async function writeSession(user: User, current: number): Promise<void> {
  const idToken = await user.getIdToken()
  if (current !== generation) return
  const response = await fetch('/api/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken }),
  })
  if (current !== generation) {
    if (!ending && !inFlight) {
      await clearSessionCookie().catch(() => undefined)
    }
    return
  }
  if (!response.ok) throw new Error('The session could not be saved.')
}

export async function endSession(): Promise<void> {
  ending = true
  generation += 1
  const pending = inFlight?.promise ?? null
  inFlight = null
  try {
    try {
      await signOut(auth())
    } catch {
      // Always clear the server session cookie even if Firebase client signOut fails.
    }
    await pending?.catch(() => undefined)
    await clearSessionCookie().catch(() => undefined)
  } finally {
    ending = false
  }
}

async function clearSessionCookie(): Promise<void> {
  if (clearInFlight) return clearInFlight
  const pending = fetch('/api/auth/session', { method: 'DELETE' })
    .then(() => undefined)
    .finally(() => {
      if (clearInFlight === pending) clearInFlight = null
    })
  clearInFlight = pending
  return pending
}
