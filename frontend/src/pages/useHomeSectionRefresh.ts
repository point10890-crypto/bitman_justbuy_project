import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchConditionSection, type ConditionSectionResponse, type MainConditionResponse } from '../api/conditionApi'
import { getStoredToken } from '../contexts/AuthContext'
import { isConditionDateOnly } from '../lib/conditionPresentation'
import { parseCalendarDate, todayKst } from '../lib/memberTier'

type Snapshot = MainConditionResponse | null
type SectionState = {
  feed: Snapshot
  pending: boolean
  data?: ConditionSectionResponse
  dataDay?: string
  failed?: boolean
}

export function snapshotTime(value?: string | null) {
  if (!value) return NaN
  return Date.parse(isConditionDateOnly(value) ? value + 'T00:00:00+09:00' : value)
}

/** A pullback observation is a completed trading day, never a quote or capture timestamp. */
export function validPullback(section: ConditionSectionResponse) {
  if (section.slug !== 'pullback' || section.mode !== 'PULLBACK_REBOUND' || !Array.isArray(section.signals)) return false
  const day = section.asOf
  if (day != null && day >= todayKst()) return false
  if (section.sourceStatus === 'PULLBACK_WAITING' || section.sourceStatus === 'DATA_UNAVAILABLE') {
    return !section.signals.length && (day == null || !!parseCalendarDate(day))
  }
  if (!parseCalendarDate(day)) return false
  if (section.sourceStatus === 'PULLBACK_EMPTY') return !section.signals.length
  if (section.sourceStatus !== 'PULLBACK_PARTIAL' && section.sourceStatus !== 'PULLBACK_DAILY') return false
  return (section.sourceStatus === 'PULLBACK_PARTIAL' || section.signals.length > 0)
    && section.signals.every(signal => signal.capturedAt === day)
}

/** The old daily feed used the same mode but did not verify the rebound candle. */
export function confirmedPullback(section: ConditionSectionResponse): ConditionSectionResponse {
  const signals = section.signals.filter(signal => {
    if (signal.mode !== 'PULLBACK_REBOUND' || !Array.isArray(signal.conditionChecks)) return false
    const candles = signal.conditionChecks.filter(check => check.id === 'technical.3')
    const candle = candles[0]
    if (candles.length !== 1 || candle.category !== 'technical' || candle.status !== 'PASS'
      || candle.observedAt !== section.asOf) return false
    // KIS verifies the numeric prices. Display punctuation and currency formatting may change.
    return typeof candle.observedValue === 'string' && !!candle.observedValue.trim()
  })
  if (signals.length === section.signals.length) return section
  return { ...section, signals, sourceStatus: signals.length ? 'PULLBACK_PARTIAL' : 'PULLBACK_UNVERIFIED' }
}

/** Independent requests per card. A new /main snapshot invalidates previous manual requests. */
export function useHomeSectionRefresh(feed: Snapshot, canRefreshPullback = false) {
  const [cards, setCards] = useState<Record<string, SectionState>>({})
  const active = useRef(new Map<string, symbol>())

  useEffect(() => {
    const pending = active.current
    setCards((previous): Record<string, SectionState> => {
      if (!Object.keys(previous).length) return previous
      const last = previous.pullback
      const incoming = feed?.sections.pullback
      // A poll can start before a successful card GET and still return WAITING afterwards.
      if (feed && !feed.preview && (!feed.tier || feed.tier === 'ACTIVE')
        && last?.dataDay === todayKst() && last.data?.signals.length && incoming
        && incoming.asOf === last.data.asOf
        && (incoming.sourceStatus === 'PULLBACK_WAITING' || incoming.sourceStatus === 'DATA_UNAVAILABLE')) {
        return { pullback: { ...last, feed, pending: false, failed: true } }
      }
      return {}
    })
    return () => pending.clear()
  }, [feed])

  const refresh = useCallback(async (slug: string) => {
    if (active.current.has(slug)) return
    const request = Symbol(slug)
    const requestedOn = todayKst()
    active.current.set(slug, request)
    setCards(previous => ({
      ...previous, [slug]: { feed, pending: true, data: previous[slug]?.data, dataDay: previous[slug]?.dataDay },
    }))

    let latest: ConditionSectionResponse | undefined
    try {
      const response = await fetchConditionSection(slug, getStoredToken() || undefined)
      if (response.slug === slug && Array.isArray(response.signals) && response.sourceStatus !== 'DATA_UNAVAILABLE'
        && (slug !== 'pullback' || validPullback(response))) {
        const checked = slug === 'pullback' ? confirmedPullback(response) : response
        if (checked.sourceStatus !== 'PULLBACK_UNVERIFIED') latest = checked
      }
    } catch {
      // Keep the previous observation and show a local retry, never raw exception text.
    }
    if (active.current.get(slug) !== request) return
    active.current.delete(slug)
    setCards(previous => {
      const last = previous[slug]?.data
      const lastTime = snapshotTime(last?.asOf)
      const nextTime = snapshotTime(latest?.asOf)
      const previousPullback = slug === 'pullback' ? last ?? feed?.sections.pullback : undefined
      const waitingAgain = latest?.sourceStatus === 'PULLBACK_WAITING'
        && !!previousPullback?.signals?.length && previousPullback.asOf === latest.asOf
      const keep = !latest || waitingAgain || (Number.isFinite(lastTime) && (!Number.isFinite(nextTime) || nextTime < lastTime))
      return {
        ...previous,
        [slug]: { feed, pending: false, data: keep ? last : latest, dataDay: keep ? previous[slug]?.dataDay : requestedOn, failed: keep },
      }
    })
  }, [feed])

  // On a cold cache, give the completed daily scan two chances before normal /main polling.
  const retries = useRef({ day: '', attempts: 0 })
  const pullback = cards.pullback?.feed === feed ? cards.pullback : undefined
  useEffect(() => {
    if (!canRefreshPullback || !feed || pullback?.pending || pullback?.failed) return
    const section = pullback?.data ?? feed.sections.pullback
    if (section?.sourceStatus !== 'PULLBACK_WAITING' || !validPullback(section)) return
    const day = section.asOf ?? todayKst()
    if (retries.current.day !== day) retries.current = { day, attempts: 0 }
    if (retries.current.attempts >= 2) return
    const timer = window.setTimeout(() => {
      if (document.hidden) return
      retries.current.attempts += 1
      void refresh('pullback')
    }, retries.current.attempts === 0 ? 5_000 : 10_000)
    return () => window.clearTimeout(timer)
  }, [canRefreshPullback, feed, pullback, refresh])

  return { cards, refresh }
}
