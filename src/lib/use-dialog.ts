'use client'

import { useEffect, useRef, type RefObject } from 'react'

let scrollLocks = 0
let previousOverflow = ''

export function lockPageScroll(): () => void {
  if (scrollLocks === 0) {
    previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  scrollLocks += 1
  return () => {
    scrollLocks = Math.max(0, scrollLocks - 1)
    if (scrollLocks === 0) document.body.style.overflow = previousOverflow
  }
}

export function resetPageScrollLockForTests(): void {
  scrollLocks = 0
  previousOverflow = ''
}

export function useDialog<T extends HTMLElement>(active: boolean, onClose: () => void, busy = false): RefObject<T | null> {
  const panelRef = useRef<T | null>(null)
  const onCloseRef = useRef(onClose)
  const busyRef = useRef(busy)
  onCloseRef.current = onClose
  busyRef.current = busy

  useEffect(() => {
    if (!active) return undefined
    const unlock = lockPageScroll()
    const panel = panelRef.current
    const focusTarget = panel?.querySelector<HTMLElement>(
      'button:not(.danger):not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)',
    )
    if (focusTarget) focusTarget.focus()
    else panel?.focus()

    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || busyRef.current) return
      event.preventDefault()
      onCloseRef.current()
    }

    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      unlock()
    }
  }, [active])

  return panelRef
}
