'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { ChannelFilter, Collection, ContentTypeFilter, MediaItem, SortMode } from '@/data/types'
import { filteredMedia, findCollection, type ArchiveFormat } from '@/lib/library'

type CatalogValue = {
  media: MediaItem[]
  collections: Collection[]
  mediaById: Map<string, MediaItem>
  preparing: boolean
}

type CatalogSnapshotInput = {
  media: MediaItem[]
  collections: Collection[]
  preparing: boolean
}

const CatalogContext = createContext<CatalogValue | null>(null)
const CatalogSyncContext = createContext<((next: CatalogSnapshotInput | null) => void) | null>(null)

export function CatalogProvider({
  media = [],
  collections = [],
  preparing = false,
  children,
}: {
  media?: MediaItem[]
  collections?: Collection[]
  preparing?: boolean
  children: ReactNode
}) {
  const parentSync = useContext(CatalogSyncContext)
  const [override, setOverride] = useState<CatalogSnapshotInput | null>(null)

  const syncCatalog = useCallback((next: CatalogSnapshotInput | null) => {
    setOverride(next)
  }, [])

  useEffect(() => {
    if (!parentSync) return undefined
    parentSync({ media, collections, preparing })
    return () => {
      parentSync(null)
    }
  }, [parentSync, media, collections, preparing])

  const activeMedia = !parentSync && override ? override.media : media
  const activeCollections = !parentSync && override ? override.collections : collections
  const activePreparing = !parentSync && override ? override.preparing : preparing

  const value = useMemo<CatalogValue>(() => {
    const mediaById = new Map(activeMedia.map((item) => [item.id, item]))
    return {
      media: activeMedia,
      collections: activeCollections,
      mediaById,
      preparing: activePreparing,
    }
  }, [activeMedia, activeCollections, activePreparing])

  if (parentSync) {
    return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
  }

  return (
    <CatalogSyncContext.Provider value={syncCatalog}>
      <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
    </CatalogSyncContext.Provider>
  )
}

export function useLibrary() {
  const catalog = useContext(CatalogContext)
  if (!catalog) throw new Error('useLibrary must be used within CatalogProvider')
  const { media, collections, mediaById, preparing } = catalog

  return useMemo(() => {
    const itemsFor = (collection: Collection) =>
      collection.ids.flatMap((id) => {
        const item = mediaById.get(id)
        return item ? [item] : []
      })

    return {
      media,
      collections,
      preparing,
      getMedia: (id: string) => mediaById.get(id) ?? null,
      getCollection: (slug: string) => findCollection(collections, slug),
      filteredMedia: (options: {
        search: string
        contentType: ContentTypeFilter
        channel: ChannelFilter
        sort: SortMode
        year?: string
        collection?: string
        format?: ArchiveFormat
      }) => filteredMedia(media, options),
      collectionItems: itemsFor,
      collectionGridItems: itemsFor,
    }
  }, [media, collections, mediaById, preparing])
}
