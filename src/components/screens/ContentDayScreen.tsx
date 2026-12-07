'use client'

import { useEffect, useState } from 'react'
import { ContentDayBooking } from '@/components/content-day/ContentDayBooking'
import {
  clientContentDayStatus,
  contentDayPlans,
  formatContentDay,
  parseDateKey,
  type ContentDayRequest,
} from '@/lib/content-day'

export function ContentDayScreen({ initialRequests = [] }: { initialRequests?: ContentDayRequest[] }) {
  const [requests, setRequests] = useState<ContentDayRequest[]>(initialRequests)
  const needsPoll = requests.some((item) => item.status === 'requested' || item.status === 'confirming')

  useEffect(() => {
    setRequests(initialRequests)
  }, [initialRequests])

  useEffect(() => {
    if (!needsPoll) return undefined
    let cancelled = false
    const tick = () => {
      if (cancelled || document.hidden) return
      void fetch('/api/content-day/requests', { cache: 'no-store' })
        .then(async (response) => {
          if (!response.ok) return null
          return (await response.json()) as { requests?: ContentDayRequest[] }
        })
        .then((body) => {
          if (!cancelled && Array.isArray(body?.requests)) setRequests(body.requests)
        })
        .catch(() => undefined)
    }
    const timer = window.setInterval(tick, 15_000)
    const onVisibility = () => {
      if (!document.hidden) tick()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [needsPoll])

  function handleRequestSaved(saved: ContentDayRequest) {
    setRequests((current) => [saved, ...current.filter((item) => item.id !== saved.id)])
  }

  const latest = requests[0] ?? null
  const latestStatus = latest ? clientContentDayStatus(latest.status) : null
  const latestDate = latest ? parseDateKey(latest.date) : null
  const history = requests.slice(1, 5)

  return (
    <div className="page content-day-page">
      <header className="page-head">
        <div className="page-title">
          <div className="eyebrow">Content Day</div>
          <h1>Book a Content Day.</h1>
          <p>Choose the first day. We confirm it with you before it is booked.</p>
        </div>
      </header>
      <div className="day-landing content-day-embed">
        <div className="package-inclusions">
          <span className="package-intro">IN EACH CONTENT DAY</span>
          <span>09:00 to 18:00</span>
          <span>Up to 5 reels*</span>
          <span>Up to 40 photographs</span>
          <span>Posts, covers and Hub</span>
        </div>
        <div className={latest ? 'content-day-layout has-status' : 'content-day-layout'}>
          <div className="content-day-main">
            <ContentDayBooking mode="send" onRequestSaved={handleRequestSaved} />
          </div>
          {latest && latestStatus ? (
            <aside className="content-day-status-card" aria-label="Content Day request status">
              <span className="eyebrow">YOUR REQUEST</span>
              <span className={`content-day-status-badge is-${latestStatus.tone}`}>{latestStatus.label}</span>
              <p className="content-day-status-lead">
                You have requested a Content Day for{' '}
                <strong>{latestDate ? formatContentDay(latestDate) : latest.date}</strong>
              </p>
              <p className="content-day-status-meta">
                09:00 to 18:00 · {contentDayPlans[latest.plan].name} plan · {latest.company}
              </p>
              {history.length > 0 ? (
                <div className="content-day-status-history">
                  <span className="content-day-status-history-label">Previous requests</span>
                  {history.map((item) => {
                    const info = clientContentDayStatus(item.status)
                    const date = parseDateKey(item.date)
                    return (
                      <div className="content-day-status-item" key={item.id}>
                        <div>
                          <span>{date ? formatContentDay(date) : item.date}</span>
                          <small>{contentDayPlans[item.plan].name} plan</small>
                        </div>
                        <span className={`content-day-status-badge is-${info.tone}`}>{info.label}</span>
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </aside>
          ) : null}
        </div>
        <p className="plan-note">
          *Up to 5 edited reels or 1 short horizontal video per session, and up to 40 edited photographs. Simple covers, ideas and post materials are agreed in the brief. Publishing, social management and ads are not included. Hub access is for viewing and downloading the delivered files.
        </p>
      </div>
    </div>
  )
}
