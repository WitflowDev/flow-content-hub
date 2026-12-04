import { mediaTags, tagClass } from '@/lib/library'
import type { MediaItem } from '@/data/types'

export function AssetTags({ item }: { item: MediaItem }) {
  const tags = mediaTags(item)
  if (!item.collection && tags.length === 0) return null
  return (
    <div className="asset-tag-row">
      {item.collection ? (
        <span className="tag collection" title={item.collection}>
          <small>Collection</small>
          <span className="tag-text">{item.collection}</span>
        </span>
      ) : null}
      {tags.map((tag) => {
        const tone = tagClass(tag)
        return (
          <span key={tag} className={tone ? `tag ${tone}` : 'tag'} title={tag}>
            <span className="tag-text">{tag}</span>
          </span>
        )
      })}
    </div>
  )
}
