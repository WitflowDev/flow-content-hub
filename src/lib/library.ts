import type { ChannelFilter, Collection, ContentTypeFilter, MediaItem, SortMode } from '@/data/types'

export function findCollection(collections: Collection[], slug: string): Collection | null {
  return collections.find((item) => item.slug === slug) ?? null
}

export function tagClass(channel: string): string {
  switch (channel) {
    case 'Website':
      return 'blue'
    case 'Ads':
      return 'orange'
    case 'Design':
      return 'green'
    default:
      return ''
  }
}

export function mediaTags(item: MediaItem): string[] {
  if (Array.isArray(item.tags)) return item.tags
  if (item.driveFileId) return []
  return item.channel ? [item.channel] : []
}

export type SearchCloseness = 'exact' | 'half' | 'quarter'

export const ARCHIVE_FORMATS = ['All', 'Post', 'Story', 'Banner'] as const
export type ArchiveFormat = (typeof ARCHIVE_FORMATS)[number]

const searchIndexMemo = new WeakMap<MediaItem, { text: string; tokens: string[] }>()

let scratchPrevPrev = new Int32Array(64)
let scratchPrev = new Int32Array(64)
let scratchCurr = new Int32Array(64)

export function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function indexedSearch(item: MediaItem): { text: string; tokens: string[] } {
  const cached = searchIndexMemo.get(item)
  if (cached) return cached
  const text = normalizeText(
    [
      item.title,
      item.collection,
      item.type,
      item.description,
      item.credit,
      item.year ? String(item.year) : '',
      ...mediaTags(item),
    ].join(' '),
  )
  const tokens = text.split(/[^a-z0-9]+/).filter((token) => token.length > 0)
  const entry = { text, tokens }
  searchIndexMemo.set(item, entry)
  return entry
}

export function filteredMedia(
  media: MediaItem[],
  options: {
    search: string
    contentType: ContentTypeFilter
    channel: ChannelFilter
    sort: SortMode
    year?: string
    collection?: string
    format?: ArchiveFormat
  },
): { items: MediaItem[]; closeness: SearchCloseness } {
  let pool = media
  if (options.contentType !== 'All') {
    pool = pool.filter((item) => item.type === options.contentType)
  }
  if (options.year && options.year !== 'All') {
    const year = Number(options.year)
    pool = pool.filter((item) => item.year === year)
  }
  if (options.collection && options.collection !== 'All') {
    pool = pool.filter((item) => item.collection === options.collection)
  }
  const format = options.format ?? 'All'
  if (format !== 'All') pool = pool.filter((item) => formatMatches(item, format))
  if (options.channel !== 'All') {
    const wanted = normalizeText(options.channel)
    pool = pool.filter((item) => mediaTags(item).some((tag) => normalizeText(tag) === wanted))
  }
  const query = normalizeText(options.search).trim()
  let closeness: SearchCloseness = 'exact'
  let results = pool
  if (query) {
    const exact = pool.filter((item) => indexedSearch(item).text.includes(query))
    if (exact.length > 0) {
      results = exact
    } else {
      const words = query.split(/[^a-z0-9]+/).filter((word) => word.length > 0)
      const scored = pool.map((item) => ({ item, score: textScore(words, item) }))
      const half = scored.filter((entry) => entry.score >= 0.5)
      const loose = half.length > 0 ? half : scored.filter((entry) => entry.score >= 0.35)
      closeness = half.length > 0 ? 'half' : 'quarter'
      results = loose.sort((left, right) => right.score - left.score).map((entry) => entry.item)
    }
  }
  if (options.sort === 'A\u2013Z') {
    results = [...results].sort(
      (left, right) => left.title.localeCompare(right.title) || left.id.localeCompare(right.id),
    )
  }
  return { items: results, closeness }
}

function formatMatches(item: MediaItem, format: ArchiveFormat): boolean {
  const formats = item.exports ?? []
  switch (format) {
    case 'All':
      return true
    case 'Post':
      return formats.includes('instagram-post')
    case 'Story':
      return formats.includes('story')
    case 'Banner':
      return formats.includes('facebook-banner')
    default: {
      const unexpected: never = format
      return unexpected
    }
  }
}

function textScore(words: string[], item: MediaItem): number {
  const { tokens } = indexedSearch(item)
  if (words.length === 0 || tokens.length === 0) return 0
  let total = 0
  for (const word of words) {
    let best = 0
    for (const token of tokens) {
      best = Math.max(best, tokenScore(word, token))
      if (best === 1) break
    }
    total += best
  }
  return total / words.length
}

function tokenScore(word: string, token: string): number {
  if (word === token) return 1
  const longest = Math.max(word.length, token.length)
  if (token.includes(word) || word.includes(token)) return Math.min(word.length, token.length) / longest
  const maxDistance = Math.min(2, Math.max(1, Math.floor(word.length * 0.45)))
  if (Math.abs(word.length - token.length) > maxDistance) return 0
  const distance = editDistance(word, token, maxDistance)
  if (distance > maxDistance) return 0
  return 1 - distance / longest
}

function ensureScratch(len: number): void {
  if (scratchCurr.length >= len) return
  const nextLen = Math.max(len, scratchCurr.length * 2)
  scratchPrevPrev = new Int32Array(nextLen)
  scratchPrev = new Int32Array(nextLen)
  scratchCurr = new Int32Array(nextLen)
}

function editDistance(left: string, right: string, maxDistance: number): number {
  const m = left.length
  const n = right.length
  if (Math.abs(m - n) > maxDistance) return maxDistance + 1
  ensureScratch(n + 1)

  for (let j = 0; j <= n; j += 1) scratchPrev[j] = j
  for (let i = 1; i <= m; i += 1) {
    scratchCurr[0] = i
    let rowMin = i
    const leftCode = left.charCodeAt(i - 1)
    for (let j = 1; j <= n; j += 1) {
      const rightCode = right.charCodeAt(j - 1)
      const cost = leftCode === rightCode ? 0 : 1
      let best = Math.min(scratchCurr[j - 1] + 1, scratchPrev[j] + 1, scratchPrev[j - 1] + cost)
      if (
        i > 1 &&
        j > 1 &&
        leftCode === right.charCodeAt(j - 2) &&
        left.charCodeAt(i - 2) === rightCode
      ) {
        best = Math.min(best, scratchPrevPrev[j - 2] + 1)
      }
      scratchCurr[j] = best
      if (best < rowMin) rowMin = best
    }
    if (rowMin > maxDistance) return maxDistance + 1
    const tmp = scratchPrevPrev
    scratchPrevPrev = scratchPrev
    scratchPrev = scratchCurr
    scratchCurr = tmp
  }
  return scratchPrev[n]
}

export function collectionItems(media: MediaItem[], collection: Collection): MediaItem[] {
  const mediaById = new Map(media.map((item) => [item.id, item]))
  return collection.ids.flatMap((id) => {
    const item = mediaById.get(id)
    return item ? [item] : []
  })
}

export function collectionGridItems(media: MediaItem[], collection: Collection): MediaItem[] {
  return collectionItems(media, collection)
}

export function assetFormat(orientation: MediaItem['orientation']): string {
  if (orientation === 'Vertical') return '1080 \u00d7 1920 (9:16)'
  if (orientation === 'Square') return '1080 \u00d7 1080 (1:1)'
  return '1920 \u00d7 1080 (16:9)'
}

export function routeParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}
