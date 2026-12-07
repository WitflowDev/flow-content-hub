'use client'

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import {
  canRequestContentDay,
  clearContentDayDraft,
  contentDayPlans,
  dateKey,
  firstContentDay,
  formatContentDay,
  isContentDayPlan,
  parseDateKey,
  readContentDayDraft,
  sameContentDay,
  saveContentDayDraft,
  type ContentDayDraft,
  type ContentDayPlanId,
  type ContentDayRequest,
} from '@/lib/content-day'
import { useDialog } from '@/lib/use-dialog'

const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' })

function nextOpenDay(busy: ReadonlySet<string>, minDate: Date, fallback: Date): Date {
  const cursor = new Date(minDate)
  for (let index = 0; index < 370; index += 1) {
    if (canRequestContentDay(cursor, minDate, busy)) return new Date(cursor)
    cursor.setDate(cursor.getDate() + 1)
  }
  return fallback
}

function isAvailability(value: unknown): value is { configured: boolean; busy: string[] } {
  if (!value || typeof value !== 'object') return false
  const body = value as Record<string, unknown>
  return typeof body.configured === 'boolean' && Array.isArray(body.busy) && body.busy.every((item) => typeof item === 'string')
}

function readSavedRequest(value: unknown): ContentDayRequest | null {
  if (!value || typeof value !== 'object' || !('request' in value)) return null
  const req = (value as { request?: unknown }).request
  if (!req || typeof req !== 'object') return null
  const item = req as Record<string, unknown>
  if (typeof item.id !== 'string' || typeof item.date !== 'string' || typeof item.plan !== 'string' || !isContentDayPlan(item.plan)) {
    return null
  }
  if (typeof item.name !== 'string' || typeof item.email !== 'string' || typeof item.company !== 'string') return null
  return {
    id: item.id,
    accountId: typeof item.accountId === 'string' ? item.accountId : '',
    name: item.name,
    email: item.email,
    company: item.company,
    plan: item.plan,
    date: item.date,
    status: 'requested',
    updatedAtMs: typeof item.updatedAtMs === 'number' ? item.updatedAtMs : Date.now(),
  }
}

function messageFrom(value: unknown): string {
  if (!value || typeof value !== 'object' || !('error' in value)) return 'The request could not be saved.'
  const error = (value as { error?: unknown }).error
  return typeof error === 'string' && error ? error : 'The request could not be saved.'
}

function cap(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function Arrow() {
  return (
    <svg className="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12h14m-5-5 5 5-5 5" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg className="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  )
}

export function ContentDayBooking({
  mode,
  plan: planProp,
  onPlanChange,
  onRequestSaved,
}: {
  mode: 'ask' | 'send'
  plan?: ContentDayPlanId
  onPlanChange?: (plan: ContentDayPlanId) => void
  onRequestSaved?: (request: ContentDayRequest) => void
}) {
  const router = useRouter()
  const containerRef = useRef<HTMLDivElement>(null)
  const [loadAvailability, setLoadAvailability] = useState(false)
  const [saved, setSaved] = useState<ContentDayDraft | null>(null)
  const [localPlan, setLocalPlan] = useState<ContentDayPlanId>('quarterly')
  const plan = mode === 'ask' ? (planProp ?? 'quarterly') : localPlan
  const [month, setMonth] = useState<Date | null>(null)
  const [selected, setSelected] = useState<Date | null>(null)
  const [lastMonth, setLastMonth] = useState<Date | null>(null)
  const [opening, setOpening] = useState<ReturnType<typeof firstContentDay> | null>(null)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [company, setCompany] = useState('')

  useEffect(() => {
    const next = firstContentDay()
    const horizon = new Date()
    setOpening(next)
    setLastMonth(new Date(horizon.getFullYear(), horizon.getMonth() + 12, 1))
    if (mode === 'send') {
      const draft = readContentDayDraft()
      if (draft) {
        const date = parseDateKey(draft.date)
        setSaved(draft)
        setLocalPlan(draft.plan)
        setName(draft.name)
        setEmail(draft.email)
        setCompany(draft.company)
        if (date) {
          setSelected(date)
          setMonth(new Date(date.getFullYear(), date.getMonth(), 1))
          return
        }
      }
    }
    setSelected(next.date)
    setMonth(new Date(next.date.getFullYear(), next.date.getMonth(), 1))
  }, [mode])

  useEffect(() => {
    if (loadAvailability) return undefined
    const node = containerRef.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setLoadAvailability(true)
      return undefined
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        setLoadAvailability(true)
        observer.disconnect()
      },
      { rootMargin: '200px 0px', threshold: 0.01 },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [loadAvailability])

  useEffect(() => {
    if (!loadAvailability || !opening) return undefined
    const end = new Date()
    end.setMonth(end.getMonth() + 12)
    const from = dateKey(opening.minDate)
    const to = dateKey(end)
    const controller = new AbortController()
    let active = true
    void fetch(`/api/content-day/availability?from=${from}&to=${to}`, { signal: controller.signal })
      .then(async (response) => {
        const body: unknown = await response.json().catch(() => null)
        if (!active) return
        if (!response.ok || !isAvailability(body)) {
          setCalendarError(true)
          return
        }
        if (!body.configured) return
        const next = new Set(body.busy)
        setBlocked(next)
        setSelected((current) => {
          if (current && canRequestContentDay(current, opening.minDate, next)) return current
          return nextOpenDay(next, opening.minDate, opening.date)
        })
      })
      .catch((error: unknown) => {
        if (!active) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        setCalendarError(true)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [loadAvailability, opening])

  const [invalid, setInvalid] = useState<'name' | 'email' | 'company' | null>(null)
  const [blocked, setBlocked] = useState<ReadonlySet<string>>(new Set())
  const [calendarError, setCalendarError] = useState(false)
  const [message, setMessage] = useState(
    mode === 'ask'
      ? 'We ask you to create an account before this request is finished. Nothing is charged.'
      : 'The date is added to the Flow calendar only after we confirm it.',
  )
  const [messageError, setMessageError] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [savedRequest, setSavedRequest] = useState<ContentDayDraft | null>(null)
  const [ready, setReady] = useState<ContentDayDraft | null>(null)
  const confirmRef = useDialog<HTMLDivElement>(ready !== null, () => setReady(null), false)
  const minDate = opening?.minDate ?? null
  const firstMonth = opening ? new Date(opening.date.getFullYear(), opening.date.getMonth(), 1) : null
  const cells = useMemo(() => {
    if (!month) return []
    const year = month.getFullYear()
    const monthIndex = month.getMonth()
    const lead = (new Date(year, monthIndex, 1).getDay() + 6) % 7
    const days = new Date(year, monthIndex + 1, 0).getDate()
    const items: Array<Date | null> = []
    for (let index = 0; index < lead; index += 1) items.push(null)
    for (let day = 1; day <= days; day += 1) items.push(new Date(year, monthIndex, day))
    return items
  }, [month])

  function resetSaved() {
    if (!savedRequest) return
    setSavedRequest(null)
    setMessageError(false)
    setMessage(
      mode === 'ask'
        ? 'We ask you to create an account before this request is finished. Nothing is charged.'
        : 'The date is added to the Flow calendar only after we confirm it.',
    )
  }

  function setPlan(next: ContentDayPlanId) {
    resetSaved()
    if (mode === 'ask') onPlanChange?.(next)
    else setLocalPlan(next)
  }

  function shiftMonth(diff: number) {
    if (!month || !firstMonth || !lastMonth) return
    const next = new Date(month.getFullYear(), month.getMonth() + diff, 1)
    if (next < firstMonth || next > lastMonth) return
    setMonth(next)
  }

  function collect(): ContentDayDraft | null {
    const cleanName = name.trim()
    const cleanEmail = email.trim()
    const cleanCompany = company.trim()
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)
    const bad = !cleanName ? 'name' : !emailOk ? 'email' : !cleanCompany ? 'company' : null
    if (!selected || bad) {
      setInvalid(bad)
      setMessageError(true)
      setMessage(selected ? 'Add your name, a valid email and your company.' : 'Choose a date on the calendar.')
      return null
    }
    setInvalid(null)
    setMessageError(false)
    return { plan, date: dateKey(selected), name: cleanName, email: cleanEmail, company: cleanCompany }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || savedRequest || !selected || !minDate) return
    const next = collect()
    if (!next || !selected) return
    if (calendarError || !canRequestContentDay(selected, minDate, blocked)) {
      setMessageError(true)
      setMessage(calendarError ? 'The calendar could not be checked. Try again in a moment.' : 'Choose an available date.')
      return
    }
    if (mode === 'ask') {
      setReady(next)
      setMessage('Check the details, then create an account or sign in to finish.')
      return
    }
    setSubmitting(true)
    setMessage('Saving the request.')
    try {
      const response = await fetch('/api/content-day/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      })
      const body: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        setMessageError(true)
        setMessage(messageFrom(body))
        return
      }
      clearContentDayDraft()
      setSavedRequest(next)
      setMessageError(false)
      setMessage('')
      const created = readSavedRequest(body) ?? {
        id: `local-${next.date}-${Date.now()}`,
        accountId: '',
        ...next,
        status: 'requested' as const,
        updatedAtMs: Date.now(),
      }
      onRequestSaved?.(created)
    } catch {
      setMessageError(true)
      setMessage('The request could not be saved. Try again in a moment.')
    } finally {
      setSubmitting(false)
    }
  }

  function continueToAccount(signup: boolean) {
    if (!ready) return
    saveContentDayDraft(ready)
    router.push(signup ? '/login?mode=signup' : '/login')
  }

  const chosen = contentDayPlans[plan]

  function dayIsOpen(date: Date): boolean {
    if (!minDate) return false
    return !calendarError && canRequestContentDay(date, minDate, blocked)
  }

  if (!opening || !month || !selected || !minDate || !firstMonth || !lastMonth) {
    return <div ref={containerRef} className="booking-grid" aria-busy="true" />
  }

  return (
    <>
    <div
      ref={containerRef}
      className="booking-grid"
      onFocusCapture={() => setLoadAvailability(true)}
      onPointerDownCapture={() => setLoadAvailability(true)}
    >
      <div className="calendar-card">
        <div className="calendar-top">
          <div>
            <span className="eyebrow">PREFERRED DATE</span>
            <h3>{cap(monthFormat.format(month))}</h3>
          </div>
          <div className="calendar-nav">
            <button type="button" aria-label="Previous month" disabled={month <= firstMonth} onClick={() => shiftMonth(-1)}>
              <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <button type="button" aria-label="Next month" disabled={month >= lastMonth} onClick={() => shiftMonth(1)}>
              <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
          </div>
        </div>
        <div className="weekdays" aria-hidden="true">
          <span>Mon</span>
          <span>Tue</span>
          <span>Wed</span>
          <span>Thu</span>
          <span>Fri</span>
          <span>Sat</span>
          <span>Sun</span>
        </div>
        <div className="calendar-grid" aria-label="Calendar for the first session date">
          {cells.map((date, index) =>
            date ? (
              <button
                key={date.toISOString()}
                type="button"
                disabled={!dayIsOpen(date)}
                className={dayIsOpen(date) ? (sameContentDay(date, selected) ? 'selectable selected' : 'selectable') : undefined}
                aria-pressed={sameContentDay(date, selected)}
                onClick={() => {
                  if (!sameContentDay(date, selected)) resetSaved()
                  setSelected(date)
                }}
              >
                {date.getDate()}
              </button>
            ) : (
              <span key={`empty-${index}`} aria-hidden="true" />
            ),
          )}
        </div>
        <p className="calendar-hint">
          {calendarError ? (
            'The calendar could not be checked. Try again in a moment.'
          ) : (
            <>
              The selection is an <strong>availability request</strong>. It is not a confirmed booking.
            </>
          )}
        </p>
      </div>
      <div className="booking-card">
        <span className="eyebrow">CONTENT DAY REQUEST</span>
        {saved ? <p className="form-message">These details are the ones you entered before creating the account.</p> : null}
        <div className="booking-summary">
          <div>
            <small>First Content Day</small>
            <strong>{formatContentDay(selected)}</strong>
          </div>
          <div>
            <small>Hours</small>
            <strong>09:00 to 18:00</strong>
          </div>
        </div>
        <form className="booking-form" noValidate onSubmit={(event) => void submit(event)}>
          <div className="field">
            <label htmlFor={`${mode}-plan`}>Plan</label>
            <select
              id={`${mode}-plan`}
              value={plan}
              onChange={(event) => {
                if (isContentDayPlan(event.target.value)) setPlan(event.target.value)
              }}
            >
              <option value="monthly">Monthly, 890 € per month</option>
              <option value="quarterly">Quarterly, 850 € per month</option>
              <option value="semiannual">Half year, 800 € per month</option>
            </select>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor={`${mode}-name`}>Name</label>
              <input id={`${mode}-name`} value={name} autoComplete="name" placeholder="Your name" aria-invalid={invalid === 'name'} onChange={(event) => { resetSaved(); setName(event.target.value) }} required />
            </div>
            <div className="field">
              <label htmlFor={`${mode}-email`}>Email</label>
              <input id={`${mode}-email`} type="email" value={email} autoComplete="email" placeholder="name@company.com" aria-invalid={invalid === 'email'} onChange={(event) => { resetSaved(); setEmail(event.target.value) }} required />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`${mode}-company`}>Company</label>
            <input id={`${mode}-company`} value={company} autoComplete="organization" placeholder="Company name" aria-invalid={invalid === 'company'} onChange={(event) => { resetSaved(); setCompany(event.target.value) }} required />
          </div>
          <button type="submit" className={savedRequest ? 'btn btn-primary booking-submit is-saved' : 'btn btn-primary booking-submit'} disabled={calendarError || submitting || Boolean(savedRequest)} aria-busy={submitting}>
            {submitting ? 'Saving…' : savedRequest ? 'Request saved' : mode === 'ask' ? 'Continue' : 'Request availability'} {submitting ? null : savedRequest ? <CheckIcon /> : <Arrow />}
          </button>
          {savedRequest ? (
            <div className="booking-saved-banner" role="status" aria-live="polite">
              <span className="booking-saved-icon" aria-hidden="true">
                <CheckIcon />
              </span>
              <div>
                <strong>Availability request saved</strong>
                <p>
                  Your request for {formatContentDay(parseDateKey(savedRequest.date) ?? selected)} (09:00 to 18:00 · {contentDayPlans[savedRequest.plan].name} plan) is registered and waiting for confirmation from the Flow team.
                </p>
              </div>
            </div>
          ) : (
            <p className={messageError ? 'form-message error' : 'form-message'} role="status">
              {message}
            </p>
          )}
        </form>
      </div>
    </div>
      {ready ? (
        <div className="booking-confirm" onClick={() => setReady(null)}>
          <div
            ref={confirmRef}
            className="booking-confirm-card"
            role="dialog"
            aria-modal="true"
            aria-label="Finish the Content Day request"
            tabIndex={-1}
            onClick={(event) => event.stopPropagation()}
          >
            <span className="eyebrow">BEFORE THIS IS FINISHED</span>
            <h3>Create an account to keep this request.</h3>
            <p>
              {formatContentDay(selected)} with the {chosen.name} plan for {ready.company}. The same details will be waiting on your Content Day page.
            </p>
            <div className="booking-confirm-actions">
              <button type="button" className="btn btn-primary" onClick={() => continueToAccount(true)}>
                Create an account <Arrow />
              </button>
              <button type="button" className="btn btn-outline" onClick={() => continueToAccount(false)}>
                I already have an account
              </button>
              <button type="button" className="btn btn-outline" onClick={() => setReady(null)}>
                Keep editing
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
