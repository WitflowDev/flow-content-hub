import { expect, test, vi } from 'vitest'
import { maxDuration as adminStreamDuration } from '@/app/api/admin/files/[fileId]/stream/route'
import { maxDuration as downloadZipDuration } from '@/app/api/drive/download-zip/route'
import { maxDuration as driveFileDuration } from '@/app/api/drive/files/[fileId]/route'
import { maxDuration as driveStreamDuration } from '@/app/api/drive/files/[fileId]/stream/route'
import { maxDuration as shareFileDuration } from '@/app/api/share/[token]/files/[fileId]/route'
import { maxDuration as shareStreamDuration } from '@/app/api/share/[token]/files/[fileId]/stream/route'

vi.mock('server-only', () => ({}))

test('file and stream proxies share the download-zip maxDuration', () => {
  expect(downloadZipDuration).toBe(300)
  expect(driveFileDuration).toBe(downloadZipDuration)
  expect(driveStreamDuration).toBe(downloadZipDuration)
  expect(adminStreamDuration).toBe(downloadZipDuration)
  expect(shareFileDuration).toBe(downloadZipDuration)
  expect(shareStreamDuration).toBe(downloadZipDuration)
})
