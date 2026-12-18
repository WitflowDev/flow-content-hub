'use client'

import { useEffect, useRef, useState } from 'react'
import type { FormEvent, MouseEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AdminUsers } from '@/components/admin/AdminUsers'
import { UploadDialog } from '@/components/admin/UploadDialog'
import { Icon } from '@/components/icons'
import { AdminCollectionBoard } from '@/components/screens/AdminCollectionBoard'
import { confirmContentDay, deleteContentDay, rejectContentDay } from '@/lib/admin/content-day'
import { deleteAdminCollection } from '@/lib/admin/content'
import { setCollectionPublished, setRequestStatus } from '@/lib/admin/actions'
import {
  contentDayPlans,
  formatContentDay,
  parseDateKey,
  type ContentDayRequest,
  type ContentDayRequestStatus,
} from '@/lib/content-day'
import { useDialog } from '@/lib/use-dialog'
import type { DownloadEvent } from '@/lib/admin/downloads'
import type { AdminAccount, AdminCollectionRow, AdminUser, ServiceRequestRow, ServiceRequestStatus } from '@/lib/admin/types'
import type { MetricReading } from '@/lib/observe'
import { isServiceRequestStatus } from '@/lib/admin/types'
import { sendPromotion } from '@/lib/notifications/actions'
import { useApp } from '@/state/AppState'

const PREVIEW_COUNT = 4

type RequestFilter = 'all' | ServiceRequestStatus

const REQUEST_FILTERS: Array<{ id: RequestFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'new', label: 'New' },
  { id: 'open', label: 'Open' },
  { id: 'done', label: 'Done' },
]

function metricLine(metrics: MetricReading[]): string {
  const list = metrics.find((metric) => metric.name === 'drive.list.ms')
  const rejected = metrics.find((metric) => metric.name === 'auth.rejected')
  const hits = metrics.find((metric) => metric.name === 'library.index.hit')
  const misses = metrics.find((metric) => metric.name === 'library.index.miss')
  const average = list && list.count > 0 ? Math.round(list.total / list.count) : 0
  return `Drive list ${average} ms average · ${rejected?.count ?? 0} rejected sessions · index ${hits?.count ?? 0} hits / ${misses?.count ?? 0} misses`
}

export function confirmedContentDayBadge(status: ContentDayRequestStatus): {
  label: 'Cancelling' | 'Confirmed'
  className: string
} {
  switch (status) {
    case 'cancelling':
      return { label: 'Cancelling', className: 'status open' }
    case 'requested':
    case 'confirming':
    case 'confirmed':
    case 'rejected':
    case 'cancelled':
      return { label: 'Confirmed', className: 'status published' }
    default: {
      const unexpected: never = status
      return unexpected
    }
  }
}

function StatCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="stat-card card">
      <span>{label}</span>
      <b>{value}</b>
      <small>{sub}</small>
    </div>
  )
}

export function AdminScreen({
  clientCount,
  publishedAssets,
  draftCollections,
  openRequests,
  accounts,
  collections,
  requests,
  initialUsers,
  initialUserPageCount,
  contentDays,
  confirmedContentDays = [],
  downloads,
  metrics,
}: {
  clientCount: number
  publishedAssets: number
  draftCollections: number
  openRequests: number
  accounts: AdminAccount[]
  collections: AdminCollectionRow[]
  requests: ServiceRequestRow[]
  initialUsers?: AdminUser[]
  initialUserPageCount?: number
  contentDays: ContentDayRequest[]
  confirmedContentDays?: ContentDayRequest[]
  downloads: DownloadEvent[]
  metrics: MetricReading[]
}) {
  const { toast } = useApp()
  const router = useRouter()
  const uploadClients = accounts.filter((account) => account.role === 'client' && account.hasFolder)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [openedId, setOpenedId] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [clientId, setClientId] = useState('all')
  const [requestFilter, setRequestFilter] = useState<RequestFilter>('all')
  const [savingRequests, setSavingRequests] = useState<Set<string>>(() => new Set())
  const [confirmingDays, setConfirmingDays] = useState<Set<string>>(() => new Set())
  const [pendingRejectDay, setPendingRejectDay] = useState('')
  const [rejectingDays, setRejectingDays] = useState<Set<string>>(() => new Set())
  const [deleteDayTarget, setDeleteDayTarget] = useState<ContentDayRequest | null>(null)
  const [deletingDayId, setDeletingDayId] = useState('')
  const cancelDayRef = useDialog<HTMLDivElement>(
    deleteDayTarget !== null,
    () => setDeleteDayTarget(null),
    Boolean(deletingDayId),
  )
  const opened = openedId ? (collections.find((collection) => collection.id === openedId) ?? null) : null
  const clientCollections = clientId === 'all' ? collections : collections.filter((collection) => collection.accountId === clientId)
  const visibleCollections = showAll ? clientCollections : clientCollections.slice(0, PREVIEW_COUNT)
  const visibleRequests = requestFilter === 'all' ? requests : requests.filter((request) => request.status === requestFilter)
  const clients = accounts.filter((account) => account.role === 'client')
  const preparingClients = clients.filter((account) => account.preparing)
  const selectedPreparing = clientId !== 'all' && preparingClients.some((account) => account.id === clientId)

  async function onStatus(id: string, status: string) {
    if (!isServiceRequestStatus(status) || savingRequests.has(id)) return
    setSavingRequests((current) => new Set(current).add(id))
    const result = await setRequestStatus({ id, status })
    setSavingRequests((current) => {
      const next = new Set(current)
      next.delete(id)
      return next
    })
    if (!result.ok) {
      toast(result.message)
      return
    }
    router.refresh()
  }

  async function onConfirmDay(id: string) {
    if (confirmingDays.has(id)) return
    setConfirmingDays((current) => new Set(current).add(id))
    const result = await confirmContentDay({ id })
    setConfirmingDays((current) => {
      const next = new Set(current)
      next.delete(id)
      return next
    })
    if (!result.ok) {
      toast(result.message)
      return
    }
    toast('Content Day added to the calendar', 'success')
    router.refresh()
  }

  async function onRejectDay(id: string) {
    if (rejectingDays.has(id)) return
    setRejectingDays((current) => new Set(current).add(id))
    const result = await rejectContentDay({ id })
    setRejectingDays((current) => {
      const next = new Set(current)
      next.delete(id)
      return next
    })
    setPendingRejectDay('')
    if (!result.ok) {
      toast(result.message)
      return
    }
    toast('Content Day request rejected', 'success')
    router.refresh()
  }

  async function onDeleteConfirmedDay(id: string) {
    if (deletingDayId) return
    setDeletingDayId(id)
    const result = await deleteContentDay({ id })
    setDeletingDayId('')
    if (!result.ok) {
      toast(result.message)
      return
    }
    setDeleteDayTarget(null)
    toast('Content Day cancelled and removed from calendar', 'success')
    router.refresh()
  }

  async function onPublished(row: AdminCollectionRow, published: boolean) {
    const result = await setCollectionPublished({ accountId: row.accountId, folderId: row.id, published })
    if (!result.ok) {
      toast(result.message)
      return
    }
    toast(published ? 'Collection published' : 'Collection moved to draft', 'success')
    router.refresh()
  }

  async function onDeleteCollection(row: AdminCollectionRow) {
    const result = await deleteAdminCollection({ accountId: row.accountId, folderId: row.id })
    if (!result.ok) {
      toast(result.message)
      return
    }
    toast('Collection deleted', 'success')
    router.refresh()
  }

  return (
    <div className="page admin-page">
      <header className="page-head">
        <div className="page-title">
          <div className="eyebrow">Flow Admin</div>
          <h1>Content operations</h1>
          <p>Upload files into a client folder on Google Drive, then publish the collection when it is ready.</p>
        </div>
        <button type="button" className="btn primary" onClick={() => setUploadOpen(true)}>
          <Icon name="upload" /> Upload assets
        </button>
      </header>
      {opened ? <AdminCollectionBoard collection={opened} onBack={() => setOpenedId(null)} /> : null}
      {opened ? null : (
      <>
      <div className="admin-stats">
        <StatCard label="Active clients" value={String(clientCount)} sub="Profiles" />
        <StatCard label="Published assets" value={String(publishedAssets)} sub="Live in the library" />
        <StatCard label="Open requests" value={String(openRequests)} sub="Talk to Flow" />
        <StatCard label="Draft collections" value={String(draftCollections)} sub="Awaiting publish" />
      </div>
      <section className="card admin-panel block-card">
        <div className="panel-head">
          <div>
            <div className="eyebrow">Downloads</div>
            <h2>Who took a file</h2>
          </div>
        </div>
        <p className="admin-empty">{metricLine(metrics)}</p>
        {downloads.length === 0 ? <p className="admin-empty">No downloads yet.</p> : null}
        {downloads.map((event) => {
          const account = accounts.find((item) => item.id === event.uid)
          const collectionLabel = event.collectionId
            ? (collections.find((item) => item.id === event.collectionId)?.title ?? event.collectionId)
            : ''
          return (
            <div className="request-row download-row" key={event.id}>
              <div>
                <b>{event.name || event.fileId}</b>
                <small>
                  {account?.label || event.uid}
                  {event.at ? ` · ${event.at}` : ''}
                  {collectionLabel ? ` · ${collectionLabel}` : ''}
                </small>
              </div>
            </div>
          )
        })}
      </section>
      <PromotionPanel accounts={accounts} />
      <section className="card admin-panel">
        <div className="panel-head">
          <div>
            <div className="eyebrow">Content Day</div>
            <h2>Pending requests</h2>
          </div>
        </div>
        {contentDays.length === 0 ? <p className="admin-empty">No Content Day requests yet.</p> : null}
        {contentDays.map((day) => {
          const date = parseDateKey(day.date)
          const confirming = confirmingDays.has(day.id)
          const rejecting = rejectingDays.has(day.id)
          const askingReject = pendingRejectDay === day.id
          return (
            <div className="request-row day-request" key={day.id}>
              <div>
                <b>{day.company}</b>
                <small>
                  {date ? formatContentDay(date) : day.date} · {contentDayPlans[day.plan].name} · {day.name} · {day.email}
                </small>
              </div>
              <div className="day-request-actions">
                {askingReject ? (
                  <>
                    <button type="button" className="btn danger" disabled={rejecting} onClick={() => void onRejectDay(day.id)}>
                      {rejecting ? 'Rejecting…' : 'Confirm reject'}
                    </button>
                    <button type="button" className="btn" disabled={rejecting} onClick={() => setPendingRejectDay('')}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="btn primary" disabled={confirming || rejecting} onClick={() => void onConfirmDay(day.id)}>
                      {confirming ? 'Confirming' : 'Confirm'}
                    </button>
                    <button type="button" className="btn danger" disabled={confirming || rejecting} onClick={() => setPendingRejectDay(day.id)}>
                      Reject
                    </button>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </section>
      <section className="card admin-panel">
        <div className="panel-head">
          <div>
            <div className="eyebrow">Content Day</div>
            <h2>Confirmed Content Days</h2>
          </div>
        </div>
        {confirmedContentDays.length === 0 ? <p className="admin-empty">No confirmed Content Days yet.</p> : null}
        {confirmedContentDays.map((day) => {
          const date = parseDateKey(day.date)
          const deleting = deletingDayId === day.id
          const badge = confirmedContentDayBadge(day.status)
          return (
            <div className="request-row day-request" key={day.id}>
              <div>
                <b>{day.company}</b>
                <small>
                  {date ? formatContentDay(date) : day.date} (09:00 to 18:00) · {contentDayPlans[day.plan].name} · {day.name} · {day.email}
                </small>
              </div>
              <div className="day-request-actions">
                <span className={badge.className}>{badge.label}</span>
                <button type="button" className="btn danger" disabled={deleting} onClick={() => setDeleteDayTarget(day)}>
                  Cancel / Delete
                </button>
              </div>
            </div>
          )
        })}
      </section>
      <div className="admin-layout">
        <section className="card admin-panel">
          <div className="panel-head">
            <div>
              <div className="eyebrow">Recent projects</div>
              <h2>Client collections</h2>
            </div>
            <div className="panel-tools">
              <select
                className="sort-select"
                aria-label="Filter collections by client"
                value={clientId}
                onChange={(event) => {
                  setClientId(event.target.value)
                  setShowAll(false)
                }}
              >
                <option value="all">All clients</option>
                {clients.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.label}
                  </option>
                ))}
              </select>
              {clientCollections.length > PREVIEW_COUNT ? (
                <button type="button" className="link" onClick={() => setShowAll((current) => !current)}>
                  {showAll ? 'Show less' : 'View all'}
                </button>
              ) : null}
            </div>
          </div>
          {preparingClients.length > 0 && (clientId === 'all' || selectedPreparing) ? (
            <p className="admin-empty">
              {selectedPreparing
                ? 'This client library is preparing in the background. Refresh in a moment.'
                : `${preparingClients.length} client ${preparingClients.length === 1 ? 'library is' : 'libraries are'} preparing in the background.`}
            </p>
          ) : null}
          {visibleCollections.length === 0 ? (
            <p className="admin-empty">{clientId === 'all' ? 'No collections in client folders yet.' : 'No collections for this client.'}</p>
          ) : null}
          {visibleCollections.map((collection) => (
            <div
              className="admin-row"
              key={collection.id}
              role="button"
              tabIndex={0}
              onClick={() => setOpenedId(collection.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setOpenedId(collection.id)
                }
              }}
            >
              <div className="admin-thumb">
                {collection.coverFileId ? (
                  <img
                    src={`/api/admin/files/${collection.coverFileId}/thumbnail?folder=${collection.clientFolderId}`}
                    alt=""
                    width={162}
                    height={100}
                    loading="lazy"
                    decoding="async"
                  />
                ) : null}
              </div>
              <div>
                <b>{collection.title}</b>
                <small>
                  {collection.accountLabel} · {collection.count} assets
                </small>
              </div>
              <span className={collection.published ? 'status published' : 'status'}>{collection.published ? 'Published' : 'Draft'}</span>
              {collection.id === collection.clientFolderId ? null : (
                <CollectionMenu
                  collection={collection}
                  onPublished={(published) => onPublished(collection, published)}
                  onDelete={() => onDeleteCollection(collection)}
                />
              )}
            </div>
          ))}
        </section>
        <section className="card admin-panel">
          <div className="panel-head">
            <div>
              <div className="eyebrow">Service requests</div>
              <h2>Talk to Flow</h2>
            </div>
          </div>
          <div className="admin-filters" role="group" aria-label="Filter requests by status">
            {REQUEST_FILTERS.map((filter) => (
              <button
                key={filter.id}
                type="button"
                className={requestFilter === filter.id ? 'active' : undefined}
                aria-pressed={requestFilter === filter.id}
                onClick={() => setRequestFilter(filter.id)}
              >
                {filter.label}
              </button>
            ))}
          </div>
          {requests.length === 0 ? <p className="admin-empty">No service requests yet.</p> : null}
          {requests.length > 0 && visibleRequests.length === 0 ? (
            <p className="admin-empty">No {requestFilter} requests.</p>
          ) : null}
          {visibleRequests.map((request) => (
            <div className="request-row" key={request.id}>
              <span className="request-avatar">{request.person}</span>
              <div>
                <b>{request.service}</b>
                <small className="request-copy">{request.message}</small>
                {request.assetHref ? (
                  <Link className="request-asset" href={request.assetHref}>
                    {request.assetTitle || 'Open asset'}
                  </Link>
                ) : null}
                {request.phone ? <small>{request.phone}</small> : null}
                <small>{request.meta}</small>
              </div>
              <select
                className={`status ${request.status}`}
                aria-label={`Status for ${request.service}`}
                value={request.status}
                disabled={savingRequests.has(request.id)}
                onChange={(event) => void onStatus(request.id, event.target.value)}
              >
                <option value="new">New</option>
                <option value="open">Open</option>
                <option value="done">Done</option>
              </select>
            </div>
          ))}
        </section>
      </div>
      <AdminUsers initialUsers={initialUsers} initialPageCount={initialUserPageCount} />
      </>
      )}
      {uploadOpen ? (
        <UploadDialog
          accounts={uploadClients}
          collections={collections}
          onClose={() => setUploadOpen(false)}
          onUploaded={() => {
            setUploadOpen(false)
            toast('Assets saved to Drive', 'success')
            router.refresh()
          }}
        />
      ) : null}
      {deleteDayTarget ? (
        <div
          className="admin-confirm-backdrop"
          onClick={() => {
            if (!deletingDayId) setDeleteDayTarget(null)
          }}
        >
          <div
            ref={cancelDayRef}
            className="admin-confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Cancel confirmed Content Day"
            tabIndex={-1}
            onClick={(event) => event.stopPropagation()}
          >
            <span className="eyebrow">Content Day</span>
            <h3>Cancel confirmed Content Day?</h3>
            <p>
              This removes <strong>{deleteDayTarget.company}</strong> on{' '}
              <strong>{formatContentDay(parseDateKey(deleteDayTarget.date) ?? new Date())}</strong> from Google Calendar, frees the date for new requests, and marks the client&apos;s request as Cancelled.
            </p>
            <div className="admin-confirm-actions">
              <button
                type="button"
                className="btn"
                disabled={Boolean(deletingDayId)}
                onClick={() => setDeleteDayTarget(null)}
              >
                Keep booking
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={Boolean(deletingDayId)}
                onClick={() => void onDeleteConfirmedDay(deleteDayTarget.id)}
              >
                {deletingDayId ? 'Cancelling…' : 'Cancel / Delete'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function PromotionPanel({ accounts }: { accounts: AdminAccount[] }) {
  const { toast } = useApp()
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [audience, setAudience] = useState('all')
  const [sending, setSending] = useState(false)

  async function onSendPromotion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSending(true)
    const result = await sendPromotion({ title, message, audience })
    setSending(false)
    if (!result.ok) {
      toast(result.message)
      return
    }
    setTitle('')
    setMessage('')
    setAudience('all')
    toast('Promotion sent', 'success')
  }

  return (
      <section className="card admin-panel promotion-panel">
        <div className="panel-head">
          <div>
            <div className="eyebrow">Promotion</div>
            <h2>Send a notice</h2>
          </div>
        </div>
        <form className="promotion-form" onSubmit={(event) => void onSendPromotion(event)}>
          <div className="field">
            <label htmlFor="promotion-title">Title</label>
            <input id="promotion-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} />
          </div>
          <div className="field">
            <label htmlFor="promotion-message">Message</label>
            <textarea id="promotion-message" value={message} onChange={(event) => setMessage(event.target.value)} maxLength={500} />
          </div>
          <div className="field">
            <label htmlFor="promotion-audience">Account</label>
            <select id="promotion-audience" value={audience} onChange={(event) => setAudience(event.target.value)}>
              <option value="all">All accounts</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.label}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="btn primary" disabled={sending}>
            Send
          </button>
        </form>
      </section>
  )
}

function CollectionMenu({
  collection,
  onPublished,
  onDelete,
}: {
  collection: AdminCollectionRow
  onPublished: (published: boolean) => Promise<void>
  onDelete: () => Promise<void>
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [place, setPlace] = useState<{ top: number; left: number; above: boolean } | null>(null)
  const [pending, setPending] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    if (!open) return
    function closeOnOutside(event: PointerEvent) {
      const target = event.target
      const wrap = buttonRef.current?.parentElement
      if (target instanceof Node && wrap?.contains(target)) return
      setOpen(false)
      setConfirmDelete(false)
    }
    function closeOnKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
        setConfirmDelete(false)
      }
    }
    document.addEventListener('pointerdown', closeOnOutside)
    document.addEventListener('keydown', closeOnKey)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside)
      document.removeEventListener('keydown', closeOnKey)
    }
  }, [open])

  function toggle(event: MouseEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const above = window.innerHeight - rect.bottom < 120
    setPlace({ top: above ? rect.top - 8 : rect.bottom + 8, left: rect.right, above })
    setOpen((current) => !current)
  }

  async function choose(published: boolean) {
    setPending(true)
    setOpen(false)
    setConfirmDelete(false)
    await onPublished(published)
    setPending(false)
  }

  async function remove() {
    setPending(true)
    setOpen(false)
    setConfirmDelete(false)
    await onDelete()
    setPending(false)
  }

  const nextPublished = !collection.published

  return (
    <div className="kebab-wrap" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <button
        ref={buttonRef}
        type="button"
        className="kebab"
        aria-label={`Actions for ${collection.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={pending}
        onClick={toggle}
      >
        •••
      </button>
      {open && place ? (
        <div
          className="kebab-menu"
          role="menu"
          style={{
            top: place.top,
            left: place.left,
            transform: place.above ? 'translate(-100%, -100%)' : 'translateX(-100%)',
          }}
        >
          <button type="button" role="menuitem" onClick={() => void choose(nextPublished)}>
            {collection.published ? 'Move to draft' : 'Publish'}
          </button>
          {confirmDelete ? (
            <button type="button" role="menuitem" className="danger" onClick={() => void remove()}>
              Confirm delete
            </button>
          ) : (
            <button type="button" role="menuitem" className="danger" onClick={() => setConfirmDelete(true)}>
              Delete
            </button>
          )}
              </div>
      ) : null}
    </div>
  )
}
