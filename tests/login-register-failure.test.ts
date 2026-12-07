import { beforeEach, expect, test, vi } from 'vitest'
import { endSession } from '@/lib/firebase/browser-session'
import { handleRegisterResult } from '@/components/screens/LoginScreen'

vi.mock('@/lib/auth/register', () => ({
  registerAccount: vi.fn(),
}))

vi.mock('@/lib/firebase/browser-session', () => ({
  endSession: vi.fn().mockResolvedValue(undefined),
  establishSession: vi.fn(),
}))

vi.mock('@/lib/firebase', () => ({
  auth: vi.fn(),
}))

vi.mock('firebase/auth', () => ({
  createUserWithEmailAndPassword: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}))

beforeEach(() => {
  vi.clearAllMocks()
})

test('a failed signup clears the session before the error is returned', async () => {
  const message = await handleRegisterResult({
    status: 'error',
    message: 'Your content folder could not be created. Try again in a moment.',
  })

  expect(endSession).toHaveBeenCalledTimes(1)
  expect(message).toBe('Your content folder could not be created. Try again in a moment.')
})

test('a completed signup leaves the session in place', async () => {
  const message = await handleRegisterResult({ status: 'session' })

  expect(endSession).not.toHaveBeenCalled()
  expect(message).toBeNull()
})
