import { expect, test } from 'vitest'
import {
  applyOptimisticToggle,
  reconcileFavoriteRollback,
  reconcileFavoriteSuccess,
} from '@/state/favorites-reconcile'

test('late response from older toggle does not clobber newer optimistic state on another file', () => {
  // Initial: []
  let state = applyOptimisticToggle([], 'file-a', false) // seq 1 -> ['file-a']
  state = applyOptimisticToggle(state, 'file-b', false) // seq 2 -> ['file-a', 'file-b']

  // Server responds to seq 1 (file-a) before seq 2 finishes; server only knows ['file-a'] so far
  state = reconcileFavoriteSuccess(state, 'file-a', ['file-a'], 1, 2, 1)
  expect(state).toEqual(['file-a', 'file-b'])

  // Server responds to seq 2 (file-b) with authoritative ['file-a', 'file-b']
  state = reconcileFavoriteSuccess(state, 'file-b', ['file-a', 'file-b'], 2, 2, 2)
  expect(state).toEqual(['file-a', 'file-b'])
})

test('stale rollback does not undo a newer mutation on the same file', () => {
  const afterSecond = ['file-a']
  // seq 1 failed, but seq 2 on file-a is already newer
  const next = reconcileFavoriteRollback(afterSecond, 'file-a', true, 1, 2)
  expect(next).toEqual(['file-a'])

  // Matching seq 2 rollback reverts file-a
  const reverted = reconcileFavoriteRollback(afterSecond, 'file-a', true, 2, 2)
  expect(reverted).toEqual(['file-a'])
  const removed = reconcileFavoriteRollback(['file-a'], 'file-a', false, 2, 2)
  expect(removed).toEqual([])
})
