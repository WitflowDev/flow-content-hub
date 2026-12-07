'use client'

import { useState } from 'react'
import { Icon } from '@/components/icons'
import { downloadDriveFiles } from '@/lib/downloadDriveFiles'
import { useApp, useSelected, useSelectionActions } from '@/state/AppState'
import { useLibrary } from '@/state/Catalog'

export function BulkBar() {
  const selected = useSelected()
  const { toast } = useApp()
  const { clearSelected } = useSelectionActions()
  const { getMedia } = useLibrary()
  const [preparing, setPreparing] = useState(false)
  if (selected.size === 0) return null

  async function downloadSelected() {
    if (preparing) return
    const items = [...selected].flatMap((id) => {
      const item = getMedia(id)
      return item ? [item] : []
    })
    setPreparing(true)
    try {
      await downloadDriveFiles(items, toast, 'Flow_Content_Selection')
    } finally {
      setPreparing(false)
    }
  }

  return (
    <div className="bulk-bar">
      <span>
        <b>{selected.size}</b> selected
      </span>
      <button type="button" className="btn soft" disabled={preparing} aria-busy={preparing} onClick={() => void downloadSelected()}>
        <Icon name="download" /> {preparing ? 'Preparing…' : 'Download'}
      </button>
      <button type="button" className="btn ghost" onClick={clearSelected}>
        Clear
      </button>
    </div>
  )
}

export function EmptyState({ onClear }: { onClear: () => void }) {
  return (
    <div className="empty-state card">
      <div className="empty-icon">
        <Icon name="search" />
      </div>
      <h3>No content found.</h3>
      <p>Try a different search or clear the current filters.</p>
      <button type="button" className="btn soft" onClick={onClear}>
        Clear filters
      </button>
    </div>
  )
}
