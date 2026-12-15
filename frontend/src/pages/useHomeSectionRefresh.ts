import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchConditionSection, type ConditionSectionResponse, type MainConditionResponse } from '../api/conditionApi'
import { getStoredToken } from '../contexts/AuthContext'
import { isConditionDateOnly } from '../lib/conditionPresentation'
import { parseCalendarDate } from '../lib/memberTier'

type Snapshot = MainConditionResponse | null
type SectionState = {
  feed: Snapshot
  pending: boolean
  data?: ConditionSectionResponse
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
  if (section.sourceStatus === 'PULLBACK_WAITING' || section.sourceStatus === 'DATA_UNAVAILABLE') {
    return !section.signals.length && (day == null || !!parseCalendarDate(day))
  }
  if (!parseCalendarDate(day)) return false
  if (section.sourceStatus === 'PULLBACK_EMPTY') return !section.signals.length
  if (section.sourceStatus !== 'PULLBACK_PARTIAL' && section.sourceStatus !== 'PULLBACK_DAILY') return false
  return (section.sourceStatus === 'PULLBACK_PARTIAL' || section.signals.length > 0)
    && section.signals.every(signal => signal.capturedAt === day)
}

/** Independent requests per card. A new /main snapshot invalidates previous manual requests. */
export function useHomeSectionRefresh(feed: Snapshot, canRefreshPullback = false) {
  const [cards, setCards] = useState<Record<string, SectionState>>({})
  const active = useRef(new Map<string, symbol>())

  useEffect(() => {
    const pending = active.current
    setCards(previous => Object.keys(previous).length ? {} : previous)
    return () => pending.clear()
  }, [feed])

  const refresh = useCallback(async (slug: string) => {
    if (active.current.has(slug)) return
    const request = Symbol(slug)
    active.current.set(slug, request)
    setCards(previous => ({
      ...previous, [slug]: { feed, pending: true, data: previous[slug]?.data },
    }))

    let latest: ConditionSectionResponse | undefined
    try {
      const response = await fetchConditionSection(slug, getStoredToken() || undefined)
      if (response.slug === slug && Array.isArray(response.signals) && response.sourceStatus !== 'DATA_UNAVAILABLE'
        && (slug !== 'pullback' || validPullback(response))) {
        latest = response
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
        [slug]: { feed, pending: false, data: keep ? last : latest, failed: keep },
      }
    })
  }, [feed])

  // On a cold cache, give the completed daily scan two chances before normal /main polling.
  const retries = useRef(0)
  const pullback = cards.pullback?.feed === feed ? cards.pullback : undefined
  useEffect(() => {
    if (!canRefreshPullback || !feed || pullback?.pending || pullback?.failed || retries.current >= 2) return
    const section = pullback?.data ?? feed.sections.pullback
    if (section?.sourceStatus !== 'PULLBACK_WAITING' || !validPullback(section)) return
    const timer = window.setTimeout(() => {
      if (document.hidden) return
      retries.current += 1
      void refresh('pullback')
    }, retries.current === 0 ? 5_000 : 10_000)
    return () => window.clearTimeout(timer)
  }, [canRefreshPullback, feed, pullback, refresh])

  return { cards, refresh }
}
