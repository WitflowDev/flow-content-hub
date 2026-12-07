import { expect, test } from 'vitest'
import { thumbnailFetchPlan } from '@/lib/drive/thumbnail-url'

test('thumbnailFetchPlan allows Google thumbnail hosts and authorizes only www.googleapis.com', () => {
  expect(thumbnailFetchPlan('https://lh3.googleusercontent.com/drive-storage/thumb=s220')).toEqual({
    href: 'https://lh3.googleusercontent.com/drive-storage/thumb=s220',
    authorize: false,
  })
  const api = thumbnailFetchPlan('https://www.googleapis.com/drive/v3/files/file1234567890?alt=media')
  expect(api?.authorize).toBe(true)
  expect(api?.href).toBe('https://www.googleapis.com/drive/v3/files/file1234567890?alt=media')
})

test('thumbnailFetchPlan rejects non-https and unlisted hosts before a fetch', () => {
  expect(thumbnailFetchPlan('http://lh3.googleusercontent.com/thumb')).toBeNull()
  expect(thumbnailFetchPlan('https://evil.example/thumb')).toBeNull()
  expect(thumbnailFetchPlan('https://lh3.googleusercontent.com.evil.example/thumb')).toBeNull()
  expect(thumbnailFetchPlan('https://firestore.googleapis.com/v1/projects/demo')).toBeNull()
  expect(thumbnailFetchPlan('https://user:pass@lh3.googleusercontent.com/thumb')).toBeNull()
  expect(thumbnailFetchPlan('not a url')).toBeNull()
})
