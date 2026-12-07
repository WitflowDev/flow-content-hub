import { expect, test, vi } from 'vitest'
import { adminDb } from '@/lib/firebase/admin'
import { readAssetCopy } from '@/lib/drive/tags'
import { sharedFileAllowed } from '@/lib/share/media'
import { parseShareDays, resolveSharedFolder } from '@/lib/share/policy'
import { readShare } from '@/lib/share/store'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/drive/tags', () => ({
  readAssetCopy: vi.fn(),
}))

const token = 'a'.repeat(43)
const otherToken = 'b'.repeat(43)
const folderId = 'folder1234567890'
const nowMs = 1_700_000_000_000

test('readShare keeps a folder only when the token, publication and expiry all match', () => {
  expect(
    resolveSharedFolder({
      token,
      shareFolderId: folderId,
      collectionToken: token,
      published: true,
      expiresAtMs: nowMs + 1_000,
      nowMs,
    }),
  ).toBe(folderId)

  expect(
    resolveSharedFolder({
      token,
      shareFolderId: folderId,
      collectionToken: otherToken,
      published: true,
      expiresAtMs: nowMs + 1_000,
      nowMs,
    }),
  ).toBeNull()

  expect(
    resolveSharedFolder({
      token,
      shareFolderId: 'other-folder-123456',
      collectionToken: token,
      published: true,
      expiresAtMs: nowMs + 1_000,
      nowMs,
    }),
  ).toBe('other-folder-123456')

  expect(
    resolveSharedFolder({
      token,
      shareFolderId: folderId,
      collectionToken: token,
      published: true,
      expiresAtMs: nowMs,
      nowMs,
    }),
  ).toBeNull()

  expect(
    resolveSharedFolder({
      token,
      shareFolderId: folderId,
      collectionToken: token,
      published: false,
      expiresAtMs: nowMs + 1_000,
      nowMs,
    }),
  ).toBeNull()

  expect(
    resolveSharedFolder({
      token,
      shareFolderId: folderId,
      collectionToken: token,
      published: true,
      expiresAtMs: null,
      nowMs,
    }),
  ).toBe(folderId)

  expect(parseShareDays(3)).toBe(3)
  expect(parseShareDays(7)).toBe(7)
  expect(parseShareDays(14)).toBe(14)
  expect(parseShareDays(31)).toBe(31)
  expect(parseShareDays(62)).toBe(62)
  expect(parseShareDays(63)).toBeNull()
  expect(parseShareDays(1.5)).toBeNull()
})

test('readShare reflects collection unpublication immediately without stale in-memory cache', async () => {
  let published = true
  const dbMock = {
    collection: (name: string) => ({
      doc: () => ({
        get: async () => {
          if (name === 'shares') {
            return {
              exists: true,
              get: (field: string) => (field === 'folderId' ? folderId : null),
            }
          }
          return {
            exists: true,
            get: (field: string) => {
              if (field === 'shareToken') return token
              if (field === 'published') return published
              if (field === 'profileId') return 'owner123456'
              return undefined
            },
          }
        },
      }),
    }),
  }
  vi.mocked(adminDb).mockReturnValue(dbMock as unknown as ReturnType<typeof adminDb>)

  const first = await readShare(token)
  expect(first?.folderId).toBe(folderId)

  published = false
  const second = await readShare(token)
  expect(second).toBeNull()
})

test('readShare accepts a plain seconds and nanoseconds expiry', async () => {
  const seconds = Math.floor(Date.now() / 1000) + 86_400
  const dbMock = {
    collection: (name: string) => ({
      doc: () => ({
        get: async () => ({
          exists: true,
          get: (field: string) => {
            if (name === 'shares') {
              if (field === 'folderId') return folderId
              if (field === 'expiresAt') return { seconds, nanoseconds: 0 }
            }
            if (field === 'shareToken') return 'c'.repeat(43)
            if (field === 'published') return true
            if (field === 'profileId') return 'owner123456'
            return undefined
          },
        }),
      }),
    }),
  }
  vi.mocked(adminDb).mockReturnValue(dbMock as unknown as ReturnType<typeof adminDb>)
  const share = await readShare('c'.repeat(43))
  expect(share?.folderId).toBe(folderId)
  expect(share?.expiresAtMs).toBe(seconds * 1000)
})

test('sharedFileAllowed blocks files under active embargo', async () => {
  const futureDate = '2099-12-31'
  vi.mocked(readAssetCopy).mockResolvedValue(
    new Map([
      [
        'file1234567890',
        {
          tags: [],
          suggestedUse: '',
          exports: [],
          variants: {},
          customVariants: [],
          crops: {},
          customCrops: [],
          press: { credit: 'Flow', license: 'credit', captionApproved: true, embargoUntil: futureDate },
        },
      ],
    ]),
  )
  expect(await sharedFileAllowed('file1234567890')).toBe(false)

  vi.mocked(readAssetCopy).mockResolvedValue(new Map())
  expect(await sharedFileAllowed('file1234567890')).toBe(true)
})
