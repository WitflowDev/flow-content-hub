import { afterEach, expect, test, vi } from 'vitest'
import { lockPageScroll, resetPageScrollLockForTests } from '@/lib/use-dialog'

const style = { overflow: '' }

vi.stubGlobal('document', { body: { style } })

afterEach(() => {
  style.overflow = ''
  resetPageScrollLockForTests()
})

test('page scroll lock restores the previous overflow', () => {
  style.overflow = 'auto'
  const unlock = lockPageScroll()
  expect(style.overflow).toBe('hidden')
  unlock()
  expect(style.overflow).toBe('auto')
})

test('nested page scroll locks stay hidden until the last dialog closes', () => {
  style.overflow = ''
  const outer = lockPageScroll()
  const inner = lockPageScroll()
  inner()
  expect(style.overflow).toBe('hidden')
  outer()
  expect(style.overflow).toBe('')
})
