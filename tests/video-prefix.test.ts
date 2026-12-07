import { expect, test, vi } from 'vitest'
import { openClientVideo } from '@/lib/drive/client'
import { fillVideoPrefix } from '@/lib/drive/prefix'
import { VIDEO_PREFIX_CAP } from '@/lib/drive/prefix-budget'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>) => () => fn(),
  revalidateTag: vi.fn(),
}))
vi.mock('@/lib/drive/client', () => ({
  openClientVideo: vi.fn(),
}))

const FOLDER_ID = 'folder1234567890'
const FILE_ID = 'file1234567890'

test('reads a video prefix without buffering past the cap', async () => {
  const payload = new Uint8Array([1, 2, 3, 4])
  vi.mocked(openClientVideo).mockResolvedValueOnce({
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    status: 206,
    body: streamFrom(payload),
    contentLength: '4',
    contentRange: 'bytes 0-3/400',
  })

  const prefix = await fillVideoPrefix(FOLDER_ID, FILE_ID, 'v1', payload.byteLength - 1)
  expect(prefix.mimeType).toBe('video/mp4')
  expect(prefix.total).toBe(400)
  expect(Array.from(prefix.bytes)).toEqual([1, 2, 3, 4])
})

test('cancels a Drive stream that exceeds the 8 MiB prefix cap', async () => {
  const chunkSize = 1024 * 1024
  const source = endlessChunks(chunkSize)
  vi.mocked(openClientVideo).mockResolvedValueOnce({
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    status: 200,
    body: source.stream,
    contentLength: null,
    contentRange: null,
  })

  await expect(fillVideoPrefix(FOLDER_ID, `${FILE_ID}cap`, 'v1', VIDEO_PREFIX_CAP - 1)).rejects.toThrow('prefix')
  expect(source.cancelled()).toBe(true)
  expect(source.pulled()).toBeGreaterThan(VIDEO_PREFIX_CAP)
  expect(source.pulled()).toBeLessThanOrEqual(VIDEO_PREFIX_CAP + chunkSize * 2)
})

function streamFrom(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

function endlessChunks(chunkSize: number): { stream: ReadableStream<Uint8Array>; pulled: () => number; cancelled: () => boolean } {
  let pulled = 0
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (cancelled) {
        controller.close()
        return
      }
      controller.enqueue(new Uint8Array(chunkSize))
      pulled += chunkSize
    },
    cancel() {
      cancelled = true
    },
  })
  return {
    stream,
    pulled: () => pulled,
    cancelled: () => cancelled,
  }
}
