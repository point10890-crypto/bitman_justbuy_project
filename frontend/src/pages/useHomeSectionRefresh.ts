import { useEffect, useRef, useState } from 'react'
import { fetchConditionSection, type ConditionSectionResponse, type MainConditionResponse } from '../api/conditionApi'
import { getStoredToken } from '../contexts/AuthContext'
import { isConditionDateOnly } from '../lib/conditionPresentation'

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

/** Independent requests per card. A new /main snapshot invalidates previous manual requests. */
export function useHomeSectionRefresh(feed: Snapshot) {
  const [cards, setCards] = useState<Record<string, SectionState>>({})
  const active = useRef(new Map<string, symbol>())

  useEffect(() => {
    const pending = active.current
    setCards(previous => Object.keys(previous).length ? {} : previous)
    return () => pending.clear()
  }, [feed])

  const refresh = async (slug: string) => {
    if (active.current.has(slug)) return
    const request = Symbol(slug)
    active.current.set(slug, request)
    setCards(previous => ({
      ...previous, [slug]: { feed, pending: true, data: previous[slug]?.data },
    }))

    let latest: ConditionSectionResponse | undefined
    try {
      const response = await fetchConditionSection(slug, getStoredToken() || undefined)
      if (response.slug === slug && Array.isArray(response.signals) && response.sourceStatus !== 'DATA_UNAVAILABLE') {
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
      const keep = !latest || (Number.isFinite(lastTime) && (!Number.isFinite(nextTime) || nextTime < lastTime))
      return {
        ...previous,
        [slug]: { feed, pending: false, data: keep ? last : latest, failed: keep },
      }
    })
  }

  return { cards, refresh }
}
