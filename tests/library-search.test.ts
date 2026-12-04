import { expect, test } from 'vitest'
import type { MediaItem } from '@/data/types'
import { filteredMedia, normalizeText } from '@/lib/library'

function makeItem(overrides: Partial<MediaItem> & { id: string; title: string }): MediaItem {
  return {
    type: 'Photography',
    file: `${overrides.id}.jpg`,
    size: '1.2 MB',
    src: `/api/drive/files/${overrides.id}/thumbnail`,
    channel: 'Website',
    tags: ['Website'],
    orientation: 'Landscape',
    collection: 'Summer Campaign',
    position: '50% 50%',
    description: '',
    ...overrides,
  }
}

const SAMPLE_MEDIA: MediaItem[] = [
  makeItem({
    id: 'a1',
    title: 'Ação de Verão na Praia',
    collection: 'Verão Algarve',
    description: 'Sessão fotográfica ao pôr do sol',
    tags: ['Website', 'Ads'],
    year: 2026,
    exports: ['instagram-post'],
  }),
  makeItem({
    id: 'a2',
    title: 'Estúdio Minimalista',
    collection: 'Retratos Corporativos',
    description: 'Iluminação suave em estúdio',
    tags: ['Design'],
    year: 2025,
    exports: ['story'],
  }),
  makeItem({
    id: 'a3',
    title: 'Campanha Outono',
    collection: 'Campanha Outono',
    type: 'Video',
    description: 'Vídeo promocional para redes sociais',
    tags: ['Ads'],
    year: 2026,
  }),
]

test('normalizeText strips diacritics and lowercases consistently', () => {
  expect(normalizeText('Ação de Verão · Évora')).toBe('acao de verao · evora')
})

test('filteredMedia matches diacritic-insensitive exact queries', () => {
  const result = filteredMedia(SAMPLE_MEDIA, {
    search: 'acao de verao',
    contentType: 'All',
    channel: 'All',
    sort: 'Newest',
  })
  expect(result.closeness).toBe('exact')
  expect(result.items.map((item) => item.id)).toEqual(['a1'])
})

test('filteredMedia handles typos and adjacent transpositions without matching unrelated items', () => {
  const transposed = filteredMedia(SAMPLE_MEDIA, {
    search: 'praai',
    contentType: 'All',
    channel: 'All',
    sort: 'Newest',
  })
  expect(transposed.closeness).toBe('half')
  expect(transposed.items[0]?.id).toBe('a1')

  const typo = filteredMedia(SAMPLE_MEDIA, {
    search: 'fotogrfica',
    contentType: 'All',
    channel: 'All',
    sort: 'Newest',
  })
  expect(typo.items.map((item) => item.id)).toEqual(['a1'])

  const unrelated = filteredMedia(SAMPLE_MEDIA, {
    search: 'zzzzzzzzzz',
    contentType: 'All',
    channel: 'All',
    sort: 'Newest',
  })
  expect(unrelated.items).toEqual([])
})

test('filteredMedia combines filters and sorts A-Z deterministically', () => {
  const filtered = filteredMedia(SAMPLE_MEDIA, {
    search: '',
    contentType: 'Photography',
    channel: 'All',
    sort: 'A–Z',
    year: '2026',
    format: 'Post',
  })
  expect(filtered.items.map((item) => item.id)).toEqual(['a1'])

  const sorted = filteredMedia(SAMPLE_MEDIA, {
    search: '',
    contentType: 'All',
    channel: 'All',
    sort: 'A–Z',
  })
  expect(sorted.items.map((item) => item.id)).toEqual(['a1', 'a3', 'a2'])
})
