import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { confirmedContentDayBadge, AdminScreen } from '@/components/screens/AdminScreen'
import type { ContentDayRequest } from '@/lib/content-day'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => createElement('a', { href }, children),
}))

vi.mock('@/state/AppState', () => ({
  useApp: () => ({ toast: vi.fn() }),
}))

vi.mock('@/components/admin/AdminUsers', () => ({
  AdminUsers: () => null,
}))

vi.mock('@/components/admin/UploadDialog', () => ({
  UploadDialog: () => null,
}))

vi.mock('@/components/screens/AdminCollectionBoard', () => ({
  AdminCollectionBoard: () => null,
}))

vi.mock('@/lib/admin/content-day', () => ({
  confirmContentDay: vi.fn(),
  deleteContentDay: vi.fn(),
  rejectContentDay: vi.fn(),
}))

vi.mock('@/lib/admin/content', () => ({
  deleteAdminCollection: vi.fn(),
}))

vi.mock('@/lib/admin/actions', () => ({
  setCollectionPublished: vi.fn(),
  setRequestStatus: vi.fn(),
}))

vi.mock('@/lib/notifications/actions', () => ({
  sendPromotion: vi.fn(),
}))

function day(status: ContentDayRequest['status']): ContentDayRequest {
  return {
    id: 'day-1',
    accountId: 'acct-1',
    name: 'Ada',
    email: 'ada@example.com',
    company: 'Client Co',
    plan: 'monthly',
    date: '2027-06-23',
    status,
  }
}

function screen(status: ContentDayRequest['status']): string {
  return renderToStaticMarkup(
    createElement(AdminScreen, {
      clientCount: 0,
      publishedAssets: 0,
      draftCollections: 0,
      openRequests: 0,
      accounts: [],
      collections: [],
      requests: [],
      contentDays: [],
      confirmedContentDays: [day(status)],
      downloads: [],
      metrics: [],
    }),
  )
}

test('a cancelling Content Day shows a Cancelling badge and keeps the cancel button', () => {
  expect(confirmedContentDayBadge('cancelling')).toEqual({ label: 'Cancelling', className: 'status open' })

  const html = screen('cancelling')
  expect(html).toContain('class="status open"')
  expect(html).toContain('>Cancelling<')
  expect(html).toContain('Cancel / Delete')
  expect(html).not.toContain('class="status published"')
})

test('a confirmed Content Day keeps the Confirmed badge', () => {
  expect(confirmedContentDayBadge('confirmed')).toEqual({ label: 'Confirmed', className: 'status published' })

  const html = screen('confirmed')
  expect(html).toContain('class="status published"')
  expect(html).toContain('>Confirmed<')
  expect(html).toContain('Cancel / Delete')
})
