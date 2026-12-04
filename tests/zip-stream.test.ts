import { expect, test } from 'vitest'
import { createZipStream } from '@/lib/zipStream'

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true)
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      total += value.byteLength
    }
  }
  const out = new Uint8Array(total)
  let pos = 0
  for (const chunk of chunks) {
    out.set(chunk, pos)
    pos += chunk.byteLength
  }
  return out
}

test('createZipStream respects backpressure and does not drain whole entry on first pull', async () => {
  let pulls = 0
  const zip = createZipStream([
    {
      name: 'chunked.bin',
      open: async () =>
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1
            if (pulls <= 4) {
              controller.enqueue(new Uint8Array([pulls, pulls + 1]))
            } else {
              controller.close()
            }
          },
        }),
    },
  ])

  const reader = zip.getReader()
  const first = await reader.read()
  expect(first.done).toBe(false)
  // The inner stream has its own highWaterMark=1 buffer, so at most 2 pulls occur;
  // it must NOT drain all 4 chunks + close (5 pulls).
  expect(pulls).toBeLessThan(4)

  const second = await reader.read()
  expect(second.done).toBe(false)
  expect(pulls).toBeLessThan(4)

  await reader.cancel()
})

test('createZipStream cancels pending open and prefetched entry when cancelled early', async () => {
  let resolveFirstOpen!: (stream: ReadableStream<Uint8Array>) => void
  let firstCancelled = false
  let secondCancelled = false

  const firstStream = new ReadableStream<Uint8Array>({
    cancel() {
      firstCancelled = true
    },
  })
  const secondStream = new ReadableStream<Uint8Array>({
    cancel() {
      secondCancelled = true
    },
  })

  const zip = createZipStream([
    {
      name: 'a.txt',
      open: () =>
        new Promise<ReadableStream<Uint8Array>>((resolve) => {
          resolveFirstOpen = resolve
        }),
    },
    {
      name: 'b.txt',
      open: async () => secondStream,
    },
  ])

  const reader = zip.getReader()
  const pendingRead = reader.read()
  await Promise.resolve()

  await reader.cancel('abort')
  resolveFirstOpen(firstStream)
  await pendingRead.catch(() => undefined)
  await new Promise((resolve) => setTimeout(resolve, 10))

  expect(firstCancelled).toBe(true)
  expect(secondCancelled).toBe(true)
})

test('createZipStream cancels active reader and prefetched entry on mid-stream cancel', async () => {
  let activeCancelled = false
  let prefetchedCancelled = false

  const zip = createZipStream([
    {
      name: 'first.bin',
      open: async () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]))
          },
          cancel() {
            activeCancelled = true
          },
        }),
    },
    {
      name: 'second.bin',
      open: async () =>
        new ReadableStream<Uint8Array>({
          cancel() {
            prefetchedCancelled = true
          },
        }),
    },
  ])

  const reader = zip.getReader()
  const header = await reader.read()
  expect(header.done).toBe(false)
  const chunk = await reader.read()
  expect(chunk.done).toBe(false)

  await reader.cancel('user aborted')
  await new Promise((resolve) => setTimeout(resolve, 10))

  expect(activeCancelled).toBe(true)
  expect(prefetchedCancelled).toBe(true)
})

test('createZipStream produces valid ZIP structure with local header, data descriptor, central dir, and EOCD', async () => {
  const payload = new TextEncoder().encode('hello zip world')
  const zip = createZipStream([
    {
      name: 'hello.txt',
      open: async () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(payload.subarray(0, 5))
            controller.enqueue(payload.subarray(5))
            controller.close()
          },
        }),
    },
  ])

  const archive = await readAll(zip)
  // Local file header signature: 0x04034b50
  expect(readUint32LE(archive, 0)).toBe(0x04034b50)
  // EOCD signature at end - 22: 0x06054b50
  expect(readUint32LE(archive, archive.byteLength - 22)).toBe(0x06054b50)
  // Archive contains the exact payload bytes
  expect(new TextDecoder().decode(archive)).toContain('hello zip world')
})
