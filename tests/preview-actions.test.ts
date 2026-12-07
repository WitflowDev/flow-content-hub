import { beforeEach, expect, test, vi } from 'vitest'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { requireAdmin } from '@/lib/auth/admin'
import { stopPreview } from '@/lib/preview/actions'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
}))
vi.mock('@/lib/auth/admin', () => ({
  requireAdmin: vi.fn(),
}))
vi.mock('@/lib/firebase/profile', () => ({
  readUserProfile: vi.fn(),
}))
vi.mock('@/lib/preview', () => ({
  PREVIEW_COOKIE: 'flow_preview',
}))

beforeEach(() => {
  vi.clearAllMocks()
})

test('stopPreview sends a non-admin to /login without clearing the preview cookie', async () => {
  vi.mocked(requireAdmin).mockResolvedValue(null)
  vi.mocked(redirect).mockImplementation((path: string) => {
    throw new Error(`REDIRECT:${path}`)
  })

  await expect(stopPreview()).rejects.toThrow('REDIRECT:/login')
  expect(cookies).not.toHaveBeenCalled()
})

test('stopPreview clears the preview cookie for an admin and returns to /admin', async () => {
  vi.mocked(requireAdmin).mockResolvedValue({ uid: 'admin1234567', email: 'admin@example.com' })
  const deleteCookie = vi.fn()
  vi.mocked(cookies).mockResolvedValue({ delete: deleteCookie } as never)
  vi.mocked(redirect).mockImplementation((path: string) => {
    throw new Error(`REDIRECT:${path}`)
  })

  await expect(stopPreview()).rejects.toThrow('REDIRECT:/admin')
  expect(deleteCookie).toHaveBeenCalledWith('flow_preview')
})
