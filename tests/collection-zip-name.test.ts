import { expect, test, vi } from 'vitest'
import { collectionZipFileName } from '@/lib/jobs/zip'

vi.mock('server-only', () => ({}))

test('collection zip file names include the lease token', () => {
  const first = collectionZipFileName('job1', 'token-a')
  const second = collectionZipFileName('job1', 'token-b')
  expect(first).toBe('job1-token-a.zip')
  expect(second).toBe('job1-token-b.zip')
  expect(first).not.toBe(second)
})
