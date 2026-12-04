'use client'

import { memo, type MouseEvent } from 'react'
import { Icon } from '@/components/icons'
import { useIsSelected, useSelectionActions } from '@/state/AppState'

export const SelectBox = memo(function SelectBox({
  id,
  title,
  variant = 'card',
}: {
  id: string
  title?: string
  variant?: 'card' | 'list'
}) {
  const isSelected = useIsSelected(id)
  const { toggleSelected } = useSelectionActions()
  const className =
    variant === 'list'
      ? isSelected
        ? 'select-box list-select on'
        : 'select-box list-select'
      : isSelected
        ? 'select-box on'
        : 'select-box'

  function onSelect(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    toggleSelected(id)
  }

  return (
    <button
      type="button"
      className={className}
      data-select={id}
      aria-label={title ? `Select ${title}` : 'Select'}
      aria-pressed={isSelected}
      onClick={onSelect}
    >
      {isSelected ? <Icon name="check" /> : null}
    </button>
  )
})
