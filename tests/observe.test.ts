import { afterEach, expect, test, vi } from 'vitest'
import { reportError } from '@/lib/observe'

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.SENTRY_DSN
})

test('reportError redacts tokens, emails and passwords and truncates the stack', () => {
  delete process.env.SENTRY_DSN
  const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const error = new Error(
    'user ada@example.com password=secret ya29.ABCDEF refresh_token=1//token BEGIN PRIVATE KEY',
  )
  error.stack = ['Error: secret', ...Array.from({ length: 20 }, (_, index) => `    at frame${index}`)].join('\n')

  reportError('uploads.complete', error)

  const logged = String(spy.mock.calls[0]?.[0])
  const payload = JSON.parse(logged) as { message: string; stack: string }
  expect(logged).not.toContain('ada@example.com')
  expect(logged).not.toContain('ya29.')
  expect(logged).not.toContain('password=secret')
  expect(logged).not.toContain('1//token')
  expect(logged).not.toContain('PRIVATE')
  expect(payload.stack).toContain('frame0')
  expect(payload.stack).not.toContain('frame19')
  expect(payload.stack.split('\n').length).toBeLessThanOrEqual(12)
})
