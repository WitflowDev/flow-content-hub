import { expect, test } from 'vitest'
import { embargoActive } from '@/lib/press'

test('embargo stays active through the Europe/Lisbon calendar day', () => {
  const lisbonNextDay = new Date('2026-07-01T23:30:00.000Z')
  expect(embargoActive('2026-07-02', lisbonNextDay)).toBe(true)
  expect(embargoActive('2026-07-01', lisbonNextDay)).toBe(false)

  const lisbonSameDay = new Date('2026-07-01T12:00:00.000Z')
  expect(embargoActive('2026-07-01', lisbonSameDay)).toBe(true)
  expect(embargoActive('2026-06-30', lisbonSameDay)).toBe(false)
})
