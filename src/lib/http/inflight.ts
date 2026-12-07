const counts = new Map<string, number>()

export function tryAcquireInflight(key: string, max: number): boolean {
  const current = counts.get(key) ?? 0
  if (current >= max) return false
  counts.set(key, current + 1)
  return true
}

export function releaseInflight(key: string): void {
  const current = counts.get(key) ?? 0
  if (current <= 1) counts.delete(key)
  else counts.set(key, current - 1)
}

export function streamHoldingInflight(key: string, source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let released = false
  const release = () => {
    if (released) return
    released = true
    releaseInflight(key)
  }
  const reader = source.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read()
        if (next.done) {
          release()
          controller.close()
          return
        }
        controller.enqueue(next.value)
      } catch (error) {
        release()
        controller.error(error)
      }
    },
    cancel(reason) {
      release()
      return reader.cancel(reason)
    },
  })
}
