import { expect, test } from 'vitest'
import { LIBRARY_STILL_PREPARING, libraryRefreshDecision } from '@/components/shell/LibraryRefresh'

test('LibraryRefresh expires after MAX_POLLS instead of polling forever', () => {
  expect(libraryRefreshDecision(23, false)).toBe('poll')
  expect(libraryRefreshDecision(24, false)).toBe('expired')
  expect(libraryRefreshDecision(24, true)).toBe('paused')
  expect(LIBRARY_STILL_PREPARING).toBe('Your library is still preparing.')
})
