import { expect, test } from 'vitest'
import { LIBRARY_STILL_PREPARING, libraryRefreshDecision, nextLibraryServerErrors } from '@/components/shell/LibraryRefresh'

test('LibraryRefresh expires after MAX_POLLS instead of polling forever', () => {
  expect(libraryRefreshDecision(23, false)).toBe('poll')
  expect(libraryRefreshDecision(24, false)).toBe('expired')
  expect(libraryRefreshDecision(24, true)).toBe('paused')
  expect(LIBRARY_STILL_PREPARING).toBe('Your library is still preparing.')
})

test('consecutive 500 and 503 responses give up instead of polling forever', () => {
  const first = nextLibraryServerErrors(0, 500)
  expect(first).toEqual({ consecutive: 1, giveUp: false })
  const second = nextLibraryServerErrors(first.consecutive, 503)
  expect(second).toEqual({ consecutive: 2, giveUp: false })
  expect(nextLibraryServerErrors(second.consecutive, 500)).toEqual({ consecutive: 3, giveUp: true })
  expect(nextLibraryServerErrors(2, 404)).toEqual({ consecutive: 0, giveUp: false })
})
