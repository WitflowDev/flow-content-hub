import { expect, test } from 'vitest'
import { GET } from '@/app/api/auth/expired/route'
import { SESSION_COOKIE } from '@/lib/firebase/config'

test('GET /api/auth/expired clears the session cookie and redirects to login', async () => {
  const response = GET(new Request('http://localhost/api/auth/expired'))

  expect(response.status).toBe(307)
  expect(response.headers.get('location')).toBe('http://localhost/login')

  const setCookie = response.headers.get('set-cookie') ?? ''
  expect(setCookie).toContain(`${SESSION_COOKIE}=`)
  expect(setCookie.toLowerCase()).toContain('max-age=0')
})
